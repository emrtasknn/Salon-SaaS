# Session Handoff — Salon SaaS

## Date / Goal
2026-12-14 — Online bookings auto-confirmed by default (owner-approved booking change) + one-tap wa.me messages in the panel.

## State
- Branch: `claude/auto-confirm-and-wa-links` (PR to `main`)
- Environment touched: none (no database, no migration applied, no deploy, no Meta call; `DATABASE_URL` unset)

## Done
- `Tenant.autoConfirmBookings` (default true, all tenants) + migration `20261214100000_tenant_auto_confirm_bookings` (proposal; apply before deploy).
- Public booking is created CONFIRMED when the flag is on (read in the booking tx, tenant row locked FOR SHARE); off = old PENDING flow.
- APPOINTMENT_CREATED for an auto-confirmed booking: staff/admins `appointment-booked-staff` ("yeni randevu"), customer `appointment-confirmed-customer`; Web Push title "Yeni randevu". Booking success screen says "Randevunuz onaylandı".
- /admin/salon: "Online randevuları otomatik onayla" checkbox (TENANT_ADMIN only).
- Panel (admin calendar sheet, staff calendar sheet, staff list): wa.me links with prefilled text (confirmation, reminder, rejection, cancellation); only for OPTED_IN contacts with an E.164 phone. Platform sends nothing.
- Independent review (salon-saas-reviewer): blocker in WhatsApp consent integration test fixed; deploy-order note and bell behaviour documented.

## Validation
| Check | Command | Result |
|---|---|---|
| Lint | `npm run lint` | PASS (3 existing warnings) |
| Typecheck | `npx tsc --noEmit` | PASS except errors from the missing generated Prisma client (binaries.prisma.sh blocked in this sandbox) |
| Unit tests | `npx vitest run --exclude "**/*.integration.test.ts"` | 182/185 files pass; same 3 failures as on `main` here (Havana DST; 2 files need the generated client) |
| Integration | CI | not run here; updated for the new default |

## Decisions
- Auto-confirm default ON for every tenant — owner, 2026-12-14 — `docs/PROJECT_GOVERNANCE.md` §7.
- wa.me links follow the WP-10 opt-in rule (OPTED_IN only).

## Migration status
- Pilot: applied 2026-12-14 (manual method, owner-approved), verified; PR labelled `pilot-migrated`.
- Staging: NOT applied — DB unreachable (connection timeout) during the session. Apply when reachable.

## Open risks
- Meta template `appointment-booked-staff` does not exist yet: staff WhatsApp for auto-confirmed bookings is FAILED until it is created and added to `WHATSAPP_TEMPLATES_JSON` (Web Push still works).
- Staging app (deploys from main) needs the migration before it can take bookings.
- CREATED text is chosen from the status at send time (rare race if the appointment changes before publish).
- wa.me time uses the panel's fixed Europe/Istanbul zone (same as the rest of the panel).

## Next task
- Apply the migration on staging; create the Meta template `appointment-booked-staff`; optional "Bugünün hatırlatmaları" list.
