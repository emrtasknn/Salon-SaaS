# Staging Runbook (WP-12)

Owner-executed. Agents prepare this runbook, `.github/workflows/staging-migrate.yml` and code; **agents never create branches, change env vars, run migrations or deploy.** Every step below is done by the owner, and each environment change is approved per `docs/P8_PRODUCTION_READINESS_CHECKLIST.md` → "Deployment authorization boundary".

Owner decisions (2026-11-04, `docs/tasks/WP-12.md`): hosting **Vercel**; staging DB **persistent Supabase branch of the pilot project**; monitoring **Vercel + Supabase built-in logs + simple uptime check** (no new dependency). Production deploy is approved separately.

> **Recorded deviation:** WP-12 scope / P8 §H originally said "new staging Supabase project". The owner chose a branch of the pilot project, which shares the org, billing and base auth settings. Owner to confirm acceptance in the WP-12 agent log.

Facts below were checked against vendor docs on 2026-11-04 (sources at the end). Items marked **(verify)** were not confirmed in docs; check them in the dashboard.

## 0. Rules for the whole runbook

- Never copy real pilot data into staging. Do **not** tick "Include data" when creating the branch.
- Migrations always go to staging first, then pilot.
- Staging credentials are separate from pilot and **never** go into a local `.env` / `DATABASE_URL`. Local integration tests write fixtures.
- Secret values live only in Vercel env vars and GitHub Environment secrets. `.env.example` lists names only.
- Do **not** install the Supabase ↔ Vercel Marketplace integration on this project. It writes Supabase env vars into Vercel on its own and could put pilot credentials into Preview/staging.
- Keep the Supabase GitHub integration (automatic branch migrations) **off**. It applies `supabase/migrations`, and we use Prisma's `prisma/migrations`.

## 1. Environment inventory (names only)

| Where | Name | Staging value source |
|---|---|---|
| Vercel (staging env) | `DATABASE_URL` | Staging branch, pooler URL (same pooler mode as pilot runtime) |
| Vercel (staging env) | `NEXT_PUBLIC_SUPABASE_URL` | Staging branch → Settings → API |
| Vercel (staging env) | `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Staging branch → Settings → API |
| Vercel (staging env) | `SUPABASE_SERVICE_ROLE_KEY` | Staging branch → Settings → API (server only) |
| Vercel (staging env) | `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_API_VERSION`, `WHATSAPP_TEMPLATES_JSON`, `WHATSAPP_APP_SECRET`, `WHATSAPP_WEBHOOK_VERIFY_TOKEN` | Meta test number/app only, or leave unset to keep WhatsApp off on staging |
| GitHub Environment `staging` | secret `STAGING_DATABASE_URL` | Staging branch **session pooler, port 5432** (GitHub runners are IPv4; the direct host is IPv6 unless the IPv4 add-on is on) |
| GitHub Environment `staging` | variable `STAGING_SUPABASE_PROJECT_REF` | Staging branch project ref |
| GitHub Environment `staging` | variable `PILOT_SUPABASE_PROJECT_REF` | Pilot project ref (used only to block the wrong target) |
| GitHub repo secret (existing) | `DATABASE_URL` | Pilot. Used only by `w11-4-pilot-supabase-migrate.yml`. Not touched here. |

Why `STAGING_DATABASE_URL` and not `DATABASE_URL`: if an Environment secret is missing, GitHub falls back to the repo secret with the same name, which is pilot.

## 2. Supabase staging database

**Owner decision 2026-11-05:** staging uses the existing, separate Supabase project **`salon-saas-test`** (ref `kocsusejhsagrrpwfdkn`, region eu-west-2, same org as pilot) instead of a pilot branch. No branch cost, and it shares nothing with pilot. Checked read-only on 2026-11-05: `public` schema has 0 tables, no migrations. Region differs from pilot (eu-west-1); acceptable for staging, not for latency measurements. Wherever this runbook says "staging branch", read "the `salon-saas-test` project". `staging-migrate.yml` works unchanged: its guard matches the ref inside the URL.

Steps 1–2 below are the branch alternative, kept for reference only; start at step 3.

1. (Alternative, not used) Supabase dashboard → pilot project → Branches → **Create branch** → name `staging`, type **persistent**. Leave "Include data" **off**. No GitHub integration.
2. (Alternative, not used) Wait until the branch status is healthy. Record its **project ref**. **(verify)** the branch has its own ref, DB password and pooler hosts.
3. Branch → Settings → Database → reset/set the DB password; keep it in your password manager only.
4. Copy the **session pooler** connection string (port 5432). The pooler username contains the branch ref (`postgres.<ref>`), which the workflow's guard checks.
5. **(verify)** the branch is empty before the first deploy: in the branch SQL editor, `select count(*) from information_schema.tables where table_schema = 'public';` returns 0 (no copied tables or data).
6. Cost note: persistent branches stay on and are billed by compute hours (Micro ≈ $0.01344/h ≈ $10/month).

Evidence to record: branch name, ref, region, created timestamp (no secrets).

## 3. GitHub Environment

1. Repo → Settings → Environments → **New environment** `staging`.
2. Required reviewers: owner. Deployment branches: `main` only (optionally also release branches).
3. Add secret `STAGING_DATABASE_URL` and variables `STAGING_SUPABASE_PROJECT_REF`, `PILOT_SUPABASE_PROJECT_REF` (section 1).

## 4. First migration on staging

1. Actions → **WP-12 Staging Supabase Migration** → Run workflow on `main`, mode **check**. Expected: the guard passes and `migrate status` reports pending migrations (the job fails in check mode while migrations are pending; that's expected on a fresh branch).
2. Run again, mode **deploy**, approve the environment gate. The job runs: guard → `migrate status` → `migrate deploy` → `migrate status` → drift check (`prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code`).
3. Expected: "No schema drift." in the job summary. Record the run URL, commit SHA and duration.
4. RLS parity (Prisma does not diff policies or grants). In the Supabase SQL editor of **staging and pilot**, run this read-only query and compare the two outputs (they must match):

```sql
select c.relname, c.relrowsecurity, c.relforcerowsecurity
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'r'
order by 1;

select tablename, policyname, cmd, roles, qual, with_check
from pg_policies where schemaname = 'public'
order by 1, 2;

-- Non-public objects created by migrations (e.g. private.resolve_whatsapp_tenant_id)
select n.nspname, p.proname, p.prosecdef, p.proacl::text
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'private'
order by 1, 2;
```

5. **Pre-rollout gate for SECURITY DEFINER resolvers** (W11.6 `private.resolve_whatsapp_tenant_id`, WP-02c `private.resolve_whatsapp_delivery_tenant_id`). They read FORCE-RLS tables, so their owner must bypass RLS, and CI (superuser) cannot prove this. On **staging and pilot**, read-only:

```sql
select r.rolname, r.rolsuper, r.rolbypassrls
from pg_proc p join pg_namespace n on n.oid = p.pronamespace join pg_roles r on r.oid = p.proowner
where n.nspname = 'private' and p.proname like 'resolve_whatsapp%';

select rolname, rolsuper, rolbypassrls from pg_roles where rolname = 'postgres';

-- Replace <runtime_role> with the role in the app's DATABASE_URL (staging/pilot).
select p.proname, has_function_privilege('<runtime_role>', p.oid, 'EXECUTE') as can_execute
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'private' and p.proname like 'resolve_whatsapp%';
```

   - Owner has `rolbypassrls` or `rolsuper` = true → resolvers can see rows. Record it.
   - If the **runtime** role the app connects with also bypasses RLS, tenant isolation relies on the explicit `tenantId` filters, not RLS — record this as a P8 risk for owner decision before pilot rollout.
   - If the owner lacks both, the resolvers always return NULL (webhook statuses never update): stop and escalate.
   - `can_execute` must be true for the runtime role; otherwise the webhook fails with 42501 / HTTP 500 and Meta keeps retrying: stop and escalate.

6. Every later migration: run **deploy** on staging first, smoke test (section 7), then run the pilot workflow (`w11-4-pilot-supabase-migrate.yml`) under the P8 approval sequence. Note: the pilot workflow has no GitHub Environment approval gate today; the owner's own approval is the only gate (follow-up: move it behind a `pilot` Environment with required reviewers). For each migration, write down a forward plan and a rollback plan (a new down migration; Prisma has no automatic rollback).

### 4.7 Runtime role cutover (salon_app)

Proposal (owner approval required; RLS architecture change). Finding 2026-11-05: on pilot and staging the app connects as `postgres` (`rolbypassrls = true`), so FORCE RLS never applies at runtime. Migration `20261107110000_salon_app_runtime_role` creates `salon_app` (NOLOGIN, NOSUPERUSER, NOBYPASSRLS) with DML on `public` (not `_prisma_migrations`) and EXECUTE on the three `private` SECURITY DEFINER functions (still owned by `postgres`). Nothing changes until `DATABASE_URL` is switched. Migrations (`staging-migrate.yml`, pilot workflow) keep using `postgres`.

Prerequisite: the app build that contains the pre-context fixes from the same PR (staff lookups and tenant provisioning run inside a tenant context) is deployed. Order: **staging first**, smoke test, then pilot under the P8 approval sequence.

Per environment:

1. Deploy the migration (section 4 steps 1–2 / step 6).
2. Supabase SQL editor (owner, manual; never commit or paste the secret anywhere else):

   ```sql
   ALTER ROLE salon_app WITH LOGIN PASSWORD '<generated 32+ char secret>';
   ```

3. Build the new URL from the existing pooled `DATABASE_URL`: only the user and password change. Supavisor needs the tenant-qualified user name **`salon_app.<project-ref>`** (same host, port and parameters as the current `postgres.<project-ref>` URL). URL-encode the password.
4. Vercel → project → Settings → Environment Variables → `DATABASE_URL` (that environment only) → new URL → Redeploy. Keep the old value in the password manager for rollback. Do not change the URL that migration workflows use: the GitHub secrets `STAGING_DATABASE_URL` (Environment `staging`) and the **repo secret `DATABASE_URL`** (pilot, read by `w11-4-pilot-supabase-migrate.yml`) must stay on `postgres`. `salon_app` has no DDL rights, so migrations run as it would fail.
5. Verify, read-only, in the SQL editor:

   ```sql
   select rolname, rolsuper, rolbypassrls, rolcanlogin from pg_roles where rolname = 'salon_app';
   -- expect: f, f, t

   select p.proname, has_function_privilege('salon_app', p.oid, 'EXECUTE') as can_execute
   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'private' order by 1;
   -- expect: true for rate_limit_hit, resolve_whatsapp_delivery_tenant_id, resolve_whatsapp_tenant_id

   select usename, count(*) from pg_stat_activity where datname = current_database() group by 1;
   -- after redeploy + traffic: app connections appear as salon_app
   ```

   Section 4 step 5 queries still apply: resolver owner must keep `rolbypassrls = true`; `<runtime_role>` is now `salon_app`.
6. Smoke test (section 7), in particular: admin login + calendar, staff login + own appointments, public booking by slug, status link, platform tenant list/provision (SUPER_ADMIN), a WhatsApp status webhook, push subscribe. A permissions error (`42501`) or an empty staff page means a path still queries an RLS table outside `withPrismaTenantContext`: roll back and report.

**Staging finding (2026-11-05):** new Supabase projects have an event trigger `public.rls_auto_enable()` that enables RLS (without policies) on every newly created `public` table. On `salon-saas-test` it had enabled RLS on `Tenant`, so under `salon_app` every tenant lookup returned 0 rows and the whole app failed closed ("Yetkisiz erişim", empty platform list, public 500). Fixed by `ALTER TABLE "Tenant" DISABLE ROW LEVEL SECURITY` (owner, SQL editor) and made permanent by migration `20261107120000_tenant_rls_state_explicit`. Before every cutover and after every migration, compare RLS flags across environments (read-only):

```sql
select c.relname, c.relrowsecurity, c.relforcerowsecurity,
       (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as policies
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'r' order by 1;
-- expect: Tenant f/f/0; every tenant-owned table t/t/>=1. A table with t and 0 policies is a red flag.
```

**Most common cutover mistake (happened on staging and pilot, 2026-11-05):** Supabase "Connect" always gives a `postgres.<ref>` URL; when only the password is replaced, the app logs in as `postgres` with the salon_app password → every request fails, the UI shows "Yetkisiz erişim" / "Salon listesi yüklenemedi" / public 500. Second mistake: URL password ≠ `ALTER ROLE` password (`password authentication failed for user "salon_app"`). Use a hex password (no URL-encoding), set it in both places in one go, redeploy. Repeated failures trip the Supavisor circuit breaker for a few minutes.

Also check that the pooler user is really `salon_app.<ref>`: Supabase logs → Supavisor should show no `password authentication failed for user "postgres"`, and `pg_stat_activity` should list `salon_app`.

Rollback: set Vercel `DATABASE_URL` back to the `postgres` URL and redeploy (no data change). Optionally `ALTER ROLE salon_app NOLOGIN;`. The role and grants can stay; removing them is listed in the migration header.

## 4.9 Merge order for PRs with a migration (2026-11-06)

main deploys to staging **and** the pilot on merge. A migration PR is merged only after:
1. the migration is applied to staging (`staging-migrate.yml`, or the manual method below), then
2. to the pilot (`w11-4-pilot-supabase-migrate.yml`), then
3. the label `pilot-migrated` is added. The `Migration gate` check (`.github/workflows/migration-gate.yml`) fails without it; make `migration-gate` a required status check on main.

Incident: #189 was merged before the pilot migration; the pilot booking page returned 404 for ~4 h until `20261109100000_service_category_price` was applied.

Manual method (used 2026-11-06 with owner approval, when the staging environment rule rejected a feature branch): run the exact `migration.sql` statements and the `_prisma_migrations` insert in **one** transaction as `postgres`, with `checksum` = sha256 of the file (same as `prisma migrate deploy` records), `applied_steps_count` = 1. Then verify RLS flags, policies and `salon_app` privileges on the new tables.

## 5. Vercel project and staging environment

**Done 2026-11-05 (agent, owner-approved):** dedicated Vercel project **`salon-saas-staging`** (`prj_Y64itnAWE3hNG9xkaBz9i34tc9sU`) linked to `emrtasknn/Salon-SaaS`, Framework Next.js, Node 24.x, function region `lhr1` (London, next to the `salon-saas-test` DB), Vercel Authentication on **all** deployments (only signed-in team members can open it). No env vars were set by the agent. Because this project is staging-only, put the section 1 "Vercel (staging env)" values in its **Production** scope (its production branch is `main`); the pilot later gets its own Vercel project. Until the env vars exist, builds fail at `postinstall` (`prisma generate` needs `DATABASE_URL` defined) — expected. After adding them, Deployments → Redeploy. Options A/B below are the alternative for a single shared project.

Choose one:

- **A. Custom environment `staging`** (Vercel Pro; 1 included per project). Project → Settings → Environments → Create `staging`, track branch `staging` (or `main`), attach a domain such as `staging.<your-domain>`.
- **B. Preview branch** (all plans). Set the env vars below with scope **Preview** + **branch `staging`** only, and assign a fixed domain to that branch.

Steps:

1. Import the GitHub repo into Vercel (Framework: Next.js, Node 24). Do not add the Supabase Marketplace integration.
2. Add every name from section 1 "Vercel (staging env)" **only** to the staging environment / `staging` branch scope. Do **not** use "import from Production". Keep pilot values only in Production scope.
3. Deploy the `staging` target. Record the deployment URL and commit.

## 6. Supabase Auth URLs (staging branch)

Auth settings are copied from the pilot project when the branch is created, so they must be changed on the branch.

1. Staging branch → Authentication → URL Configuration.
2. **Site URL**: `https://staging.<your-domain>` (or the fixed Vercel staging URL). Password-recovery emails land on the Site URL; `src/app/recovery-redirect.tsx` then moves the user to `/reset-password`.
3. **Redirect URLs**: add `https://staging.<your-domain>/**`. Only if Vercel previews must log in, add `https://*-<team-slug>.vercel.app/**`.
4. Check the pilot project's URL settings did **not** change.
5. Email: staging uses the default Supabase mailer or its own SMTP; never pilot customer addresses. Use test accounts only.

Evidence: screenshot of URL config (no keys), successful login and reset-password test (section 7).

## 7. Staging smoke checklist

Use test accounts and fake customer data only. Record date, commit, tester, pass/fail.

- [ ] `/` loads over HTTPS; PWA manifest and icons load.
- [ ] Login with a test tenant admin → dashboard.
- [ ] Logout → protected page redirects to login.
- [ ] Forgot password → email arrives → link opens the **staging** site → `/reset-password` → new password works.
- [ ] Owner: create service, staff, working hours.
- [ ] Staff login sees only own tenant data (tenant isolation: a second test tenant cannot see the first one's records).
- [ ] Public booking page: availability shows, booking created.
- [ ] Owner/staff: approve/decline the booking; history shows the decision.
- [ ] In-app notification appears for staff/admin.
- [ ] WhatsApp (only if configured with Meta test number and opted-in test recipients): message delivered or a clear FAILED/UNKNOWN status.
- [ ] Logs: open Vercel runtime logs for the smoke window and confirm no raw phone numbers, emails or tokens (section 9). Save a sample.
- [ ] Repeat the full checklist after WP-09 merges (final rehearsal).

## 8. Backup / restore rehearsal (timed)

Branch backup coverage is **not documented** (verify in the dashboard). Pro projects keep 7 daily backups; PITR is an add-on. Dashboard restores make the project unavailable while they run, so **never rehearse a restore on pilot**. Rehearse on staging only:

1. Put a small set of **test** data on staging (smoke run).
2. Start a timer. Dump staging from a trusted machine (owner laptop or a manual job), using the session pooler URL:
   `pg_dump --format=custom --no-owner --schema=public --schema=private "$STAGING_DATABASE_URL" -f staging.dump`
   (`private` holds `resolve_whatsapp_tenant_id`; privileges are kept on purpose because the migrations set grants.)
   (or `supabase db dump` for schema + `--data-only`.) Record time and file size. Store the file encrypted; delete it after the rehearsal.
3. Create a throwaway persistent branch `restore-test` (no data).
4. Restore: `pg_restore --no-owner --dbname "$RESTORE_TEST_DATABASE_URL" staging.dump`. Record time.
5. Verify: row counts for main tables match, all three queries from section 4 match, and `DATABASE_URL="$RESTORE_TEST_DATABASE_URL" npx prisma migrate status` shows up to date. Run this from a checkout **without** a `.env` file: `prisma.config.ts` loads `.env`, and without the explicit prefix it would use whatever local `.env` points at (possibly pilot).
6. Delete the `restore-test` branch. Record total time (RTO) and the backup age you would lose (RPO).

Also record: where pilot's daily backups are shown in the dashboard and who can trigger a pilot restore (owner only, with approval).

## 9. Logs and log masking

- App code logs through `logError` in `src/infrastructure/log-redaction.ts`. It masks emails (`a***@domain`), phone numbers (`***67`), and redacts tokens, JWTs, `Bearer` headers, secret query params (`access_token`, `hub.verify_token`, …), DB URL passwords and message content. Call sites should still log only ids and error codes. Known limits: any 10–15 digit run in free text (e.g. a millisecond timestamp) is masked like a phone number, and `code=` values in URLs are redacted; customer names are only redacted under content keys (`body`, `templateParameters`, `notes`).
- Prisma CLI output in the workflow can show the DB host; that is not a secret. GitHub masks secret values in logs.
- Retention: Vercel runtime logs: Hobby 1 hour, Pro 1 day (30 days with Observability Plus). Log drains need Vercel Pro. Supabase log retention per plan: **(verify)** in the dashboard. For incident evidence, export the relevant logs right away.
- Where to look: Vercel → Project → Logs (app errors, `notification_delivery_unknown`, `whatsapp_provider_*`); Supabase → Logs (Postgres, Auth, API).
- Manual check after incidents: `notification` rows in `UNKNOWN`/`PENDING` state must be reconciled by hand (no automatic retry).

## 10. Uptime check

No new dependency. Pick one:

- **Default:** a GitHub Actions scheduled workflow that `curl`s the staging and pilot home pages every 15 minutes and fails on non-2xx (GitHub emails the owner on failure). Limits: minimum 5-minute interval, UTC, can run late; scheduled workflows are disabled after 60 days without repo activity on public repos. This workflow is **not** added yet; ask an agent to draft it if wanted.
- An external monitor (UptimeRobot or similar) is a **new provider** and needs owner approval and `docs/AI_TOOLING.md` intake first.

## 11. Owners

| Area | Owner |
|---|---|
| Env changes, secrets, branch creation, migrations, deploys | Owner |
| Incident response, rollback decision | Owner |
| Log retention / export | Owner |
| Support contact for pilot salons | Owner |

## 12. Evidence log (fill in)

| Date | Step | Commit | Run / URL | Duration | Result | By |
|---|---|---|---|---|---|---|
| 2026-11-05 | Staging DB = project `salon-saas-test` (no branch) | — | Supabase ref `kocsusejhsagrrpwfdkn` | — | PASS (empty, read-only check) | agent |
| 2026-11-05 | GitHub Environment `staging` (reviewer = owner, `main` only, 2 vars) | — | — | — | PASS | agent; secret by owner |
| 2026-11-05 | Check mode (guard) | b5a0f1c | Actions run 42011440193 | ~1 min | PASS guard; 18 pending (expected fail) | agent, owner-approved |
| 2026-11-05 | First migrate (deploy) | b5a0f1c | Actions run 42012003023 | 1m 18s | PASS 18/18 applied; drift FAIL | agent, owner-approved |
| 2026-11-05 | Drift check | e9af05c..e6aaee5 | runs 42012967729 (diff found) → #160 fix → 42014257846 | — | PASS "No schema drift." (cause: hand-named FKs/index in early migrations; schema.prisma mapped, CI drift step added) | agent |
| 2026-11-05 | RLS parity / §4.5 | — | read-only SQL (Supabase connector) | — | PASS: 13 tenant tables RLS+FORCE; `private` fns owned by `postgres` (bypassrls) and executable by runtime. RISK: runtime role `postgres` bypasses RLS (owner decision pending: `salon_app` role). Staging keeps default anon grants + auto-RLS on `Tenant`/`_prisma_migrations`; pilot has grants revoked (parity item) | agent |
| 2026-11-05 | Vercel `salon-saas-staging` | e9af05c / 8c52168 | Vercel deploys | — | PASS (Node 24, `lhr1`, Vercel Auth all, previews off) | agent; env vars by owner |
| 2026-11-05 | Auth redirect test | — | — | — | PASS login/logout; reset email not verified (free mailer only reaches org members) | owner |
| 2026-11-05 | Smoke checklist | 8c52168 | staging | — | PASS: platform salon create, legal fields gate, KVKK short + full notice (TASLAK), wa.me CTA, opt-in checkbox disabled without phone, booking, status page + WhatsApp opt-out, staff temp-password login → /staff, staff approve, 2nd-tenant isolation. Fixed during test: #161 (staff password/invite/routing), #162 (opt-out button name). Not run: WhatsApp send (off on staging), push on device, log masking review (§9) | owner |
| 2026-11-05 | Migrations 20261107100000 (location) + 20261107110000 (salon_app) | e58b159, b6d6a21 | Actions runs 42023188307, 42023899124 | — | PASS, no drift; salon_app super=f bypass=f, EXECUTE on 3 private fns, no `_prisma_migrations` | agent, owner-approved |
| 2026-11-05 | Runtime cutover to salon_app (§4.7) | b6d6a21 | pg_stat_activity: 9 × salon_app via Supavisor | — | PASS after 2 fixes: (1) `Tenant` had auto-enabled RLS on staging → disabled (owner) + migration 20261107120000; (2) Vercel URL user was still `postgres` → corrected to `salon_app.<ref>` | owner + agent |
| 2026-11-05 | Smoke as salon_app | b6d6a21 | staging | — | PASS: admin + calendar, staff list/approve, public booking + status link, platform tenant list | owner |
| 2026-11-05 | **Pilot** migrations (10, additive) | 06a3db5 | pilot check run 42031301021, deploy run 42032277457 | — | PASS, no drift; data intact (5 tenants, 13 appointments, test data per owner); deployed **without backup by owner decision** (test-only data). RLS+FORCE on 14 tenant tables, Tenant off, salon_app ready | agent, owner-approved |
| 2026-11-05 | **Pilot** Vercel `salon-saas-pilot` + salon_app runtime | 06a3db5 | https://salon-saas-pilot-emre-361a.vercel.app | — | PASS: Node 24, `dub1`, public (no Vercel Auth), previews off; pg_stat_activity shows salon_app; public salon pages 200; owner: platform login OK. Two URL mistakes fixed (see cutover note) | agent + owner |
| 2026-12-14 | **Pilot** migration 20261214100000_tenant_auto_confirm_bookings (additive, manual method) | PR #218 | Supabase connector, one transaction + `_prisma_migrations` row (sha256 checksum) | — | PASS: column boolean NOT NULL default true; 6/6 tenants auto-confirm on; 22 appointments / 5 PENDING unchanged; Tenant RLS f/f; salon_app can read/update the column. **Staging not applied**: `salon-saas-test` DB timed out on every query (project status ACTIVE_HEALTHY) — apply there when reachable (manual method or `staging-migrate.yml` on main) | agent, owner-approved |
| 2026-12-14 | Staging migration 20261214100000_tenant_auto_confirm_bookings (manual method, after the pilot because staging was unreachable earlier) | ad33c64 | Supabase connector, one transaction + `_prisma_migrations` row | — | PASS: column boolean NOT NULL default true; 2/2 tenants auto-confirm on; Tenant RLS f/f; salon_app can read/update the column | agent, owner-approved |
| | Backup/restore rehearsal | | | | | |
| | Final rehearsal after WP-09 | | | | | |

## Sources (checked 2026-11-04)

- Supabase branching: https://supabase.com/docs/guides/deployment/branching/working-with-branches, https://supabase.com/docs/guides/deployment/branching/github-integration, https://supabase.com/docs/guides/deployment/branching/pricing
- Supabase connections: https://supabase.com/docs/guides/database/connecting-to-postgres
- Supabase backups: https://supabase.com/docs/guides/platform/backups
- Supabase redirect URLs: https://supabase.com/docs/guides/auth/redirect-urls
- Vercel environments and env vars: https://vercel.com/docs/deployments/environments, https://vercel.com/docs/environment-variables
- Vercel logs and drains: https://vercel.com/docs/logs/runtime, https://vercel.com/docs/drains
- Prisma 7 config: https://www.prisma.io/docs/orm/reference/prisma-config-reference
- GitHub scheduled workflows: https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows
