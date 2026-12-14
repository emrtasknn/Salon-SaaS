# Salon SaaS — Project Governance

This document is the consolidated repository-level source of truth while the detailed governance pack is progressively organized into this repository.

## 1. Product Mission

Build a multi-tenant SaaS platform for salons, barbers and beauty centers covering:
- premium public storefront
- online appointment booking
- guest booking (no customer account required; see P7)
- staff/availability management
- customer CRM
- WhatsApp communication
- owner/admin dashboard
- responsive web/PWA staff experience
- Web Push notification channel
- in-app notifications
- review/feedback funnel (post-MVP)

## 2. Technology Baseline

- Next.js App Router
- Tailwind CSS
- TypeScript
- Node.js Server Actions / Route Handlers
- PostgreSQL / Supabase
- Prisma
- PostgreSQL Row-Level Security (RLS)
- tenant_id-based data isolation

## 3. Actors

SUPER_ADMIN — platform owner.
TENANT_ADMIN — salon owner/manager.
STAFF — employee/specialist.
CUSTOMER — end user.

## 4. MVP Scope

MVP definition: a basic, working end-to-end appointment system (owner-approved 2026-11-03).

Must have:
- tenant creation and slug
- public storefront
- services and prices
- staff
- working hours
- availability engine
- appointment creation
- guest booking (no customer account required)
- appointment status lifecycle
- appointment notifications: in-app, Web Push (installed PWA), WhatsApp
- customer appointment-status link (ADR-044 accepted 2026-11-04), including customer self-cancel from that link
- owner dashboard
- staff appointment view
- staff/admin-created appointments from the calendar (same booking engine and re-check)
- customer history
- tenant settings, including tenant active/inactive status (inactive tenants accept no bookings)
- date-based closed days (holidays) on top of weekly working hours
- abuse/rate limiting on public surfaces (Postgres-backed)
- tenant isolation/RLS
- WhatsApp CTA (wa.me link on public storefront)
- WhatsApp via one shared platform Meta sender, informing staff, customers and tenant admins (MVP; per-tenant senders post-MVP)
- deployment-ready release proven on staging + pilot; production deployment is a separate, explicitly approved step after P9 (owner decision 2026-11-04)

Scope additions on 2026-11-04 (owner-approved C2: tenant status, closed days, customer self-cancel, staff/admin-created appointments, rate limiting, shared sender incl. admins) still go through their own C3 review where they change the tenant model, booking rules or notification routing. Work packages: `docs/tasks/`.

Post-MVP unless explicitly approved:
- review/feedback funnel
- payments
- subscriptions/billing automation
- loyalty
- inventory
- payroll
- accounting
- native iOS/Android apps as a conditional future expansion only
- advanced AI
- complex enterprise/multi-branch features

## 5. Core Architecture

Presentation:
- app/
- components/

Application:
- server actions
- route handlers
- use-case services

Domain:
- booking engine
- tenant resolution
- authorization
- business rules

Data:
- Prisma
- PostgreSQL/Supabase

Integrations:
- WhatsApp
- Google
- optional SMS

Rule: UI components must not own authoritative business logic.

## 6. Multi-Tenancy

Every tenant-owned record must be isolated by tenant context.

Server-side rules:
1. authenticate when required
2. resolve trusted tenant context
3. authorize role and membership
4. perform the operation
5. rely on RLS as defense in depth

Never authorize from a client-provided tenant_id alone.

## 7. Booking Rules

A bookable interval must satisfy:
- active tenant
- active service
- active staff
- staff working period
- service duration + buffer fits
- no conflicting non-cancelled appointment

Conflict condition:
newStart < existingEnd AND newEnd > existingStart

Availability is advisory. Final booking creation must re-check conflicts transactionally.

Appointment lifecycle:
PENDING → CONFIRMED → COMPLETED
PENDING → REJECTED
PENDING/CONFIRMED → CANCELLED

(REJECTED documents the existing implementation in `src/domain/appointment.ts`; no semantic change.)

Auto-confirm (owner decision 2026-12-14): when `Tenant.autoConfirmBookings` is true (the default
for every tenant), a public booking is created directly as CONFIRMED; the transition rules above
are unchanged. The flag is read in the booking transaction from the tenant row locked FOR SHARE.
False keeps the manual flow (public booking created PENDING, staff confirms/rejects). The
customer and staff are notified once through APPOINTMENT_CREATED, with "confirmed" texts
(customer: `appointment-confirmed-customer`; staff/admins: `appointment-booked-staff`).
Only a TENANT_ADMIN can change the flag (/admin/salon); existing appointments are not touched.
Known effect: an auto-confirmed booking never enters the "Onay bekleyen" list or the bell's
pending count; staff/admins learn of it from the Web Push / WhatsApp "Yeni randevu" message and
the calendar.

Invalid state transitions are rejected server-side.

Store timestamps in UTC and convert at the application/UI boundary using an explicit tenant timezone.

## 8. Security Priorities

Critical:
- cross-tenant data leakage
- authorization bypass
- appointment manipulation
- secret exposure
- unsafe database mutations

Mandatory:
- server-side authorization
- RLS
- input validation
- safe secret management
- controlled logging
- rate limiting for exposed public abuse surfaces

## 9. Definition of Done

A feature is not done until:
- implementation complete
- relevant tests pass
- typecheck/lint/build pass as applicable
- authorization is verified
- tenant impact is verified
- migration impact is handled
- acceptance criteria are met
- CI is green when applicable
- risks/deviations are recorded

## 10. Change Control

Any C2/C3 change must be explicitly reviewed.

Change questions:
WHY? WHAT? IMPACT? RISK? REQUIREMENT? ROLLBACK?

No silent scope expansion.

## 11. Decision Priority

security → data integrity → approved architecture → approved requirements → reliability → UX → visual polish → convenience

## 12. Mobile & Notification Distribution Strategy

The approved mobile strategy is **PWA-first**, not native-first.

Product distribution priority:
1. Responsive Web
2. PWA installability and app-like mobile UX
3. Web Push for supported installed PWAs
4. WhatsApp for customer-facing appointment communication
5. Native iOS/Android only if a validated product requirement cannot be met reliably by the web/PWA strategy

PWA is an official product/distribution strategy and must not be treated as a Phase 3 add-on.

Notification architecture remains provider-neutral:

```
Appointment Event
  → NotificationService
      → WhatsAppProvider
      → WebPushProvider
```

Any persistent push-subscription model, provider implementation, or notification-routing change requires architecture review before implementation. Tenant ownership, profile ownership, RLS, multiple devices, revoked subscriptions, inactive staff, and cleanup must be explicitly addressed.

## 13. Production/Pilot Boundary

The first physical-product milestone is a real salon operating the product with:
- a real tenant
- real staff using the mobile PWA
- real customer public booking
- staff receiving an actionable notification
- staff confirming/rejecting the appointment
- customer receiving the resulting WhatsApp notification
- admin calendar and customer history reflecting the lifecycle

CI-green status alone does not constitute pilot or production readiness.
