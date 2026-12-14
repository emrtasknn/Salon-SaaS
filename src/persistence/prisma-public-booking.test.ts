import { describe, expect, it, vi } from "vitest";
import { createPrismaPublicBookingRepository } from "./prisma-public-booking";
import type { PrismaTenantClient } from "./prisma-tenant-context";
import { localWallTimeToUtc } from "../domain/availability";
import { CUSTOMER_NOTICE, WHATSAPP_OPTIN, customerNoticeHash, whatsAppOptInHash } from "../domain/legal-notice";

function nextMondayIso(): string {
  const date = new Date();
  date.setUTCHours(0, 0, 0, 0);
  const daysUntilMonday = (8 - date.getUTCDay()) % 7 || 7;
  date.setUTCDate(date.getUTCDate() + daysUntilMonday);
  return date.toISOString().slice(0, 10);
}

const legalTenant = {
  id: "tenant-a", timezone: "Europe/Istanbul", name: "Salon A", contactPhone: null,
  legalName: "Salon A Ltd. Şti.", legalAddress: "Moda Cd. 1, Kadıköy", kvkkContactEmail: "kvkk@salon-a.example",
};

function makeTransaction(overrides: Readonly<{
  service?: unknown;
  staff?: unknown;
  profile?: unknown;
  tenantStatus?: string | null;
  closures?: string[];
  tenant?: Record<string, unknown>;
  /** ADR-045 phase B: busy time from the staff member's connected Google calendar. */
  busy?: Array<{ startAt: Date; endAt: Date }>;
}> = {}) {
  const tenantStatus = overrides.tenantStatus !== undefined ? overrides.tenantStatus : "ACTIVE";
  return {
    $executeRaw: vi.fn().mockResolvedValue(0),
    $queryRaw: vi.fn().mockResolvedValue(tenantStatus === null ? [] : [{ status: tenantStatus }]),
    tenantMembership: { findUnique: vi.fn() },
    tenant: { findUnique: vi.fn().mockResolvedValue({ ...legalTenant, autoConfirmBookings: false, ...(overrides.tenant ?? {}) }) },
    workingHours: { findMany: vi.fn().mockResolvedValue([{ id: "wh", tenantId: "tenant-a", dayOfWeek: 1, openMinute: 540, closeMinute: 1080 }]) },
    staffService: { findMany: vi.fn().mockResolvedValue([]) },
    service: {
      findUnique: vi.fn().mockResolvedValue(overrides.service !== undefined ? overrides.service : { id: "svc-a", durationMinutes: 60, bufferMinutes: 15, active: true }),
      findMany: vi.fn().mockResolvedValue([]),
    },
    appointmentService: { createMany: vi.fn().mockResolvedValue({ count: 0 }) },
    staff: { findUnique: vi.fn().mockResolvedValue(overrides.staff !== undefined ? overrides.staff : { id: "staff-a", status: "ACTIVE" }) },
    profile: { findUnique: vi.fn().mockResolvedValue(overrides.profile !== undefined ? overrides.profile : { id: "c" }), create: vi.fn() },
    appointment: { findMany: vi.fn().mockResolvedValue([]), create: vi.fn().mockResolvedValue({ id: "a" }) },
    appointmentAccessToken: { create: vi.fn().mockResolvedValue({ id: "t" }) },
    appointmentContact: { create: vi.fn().mockResolvedValue({ id: "ac" }) },
    closureDate: { findMany: vi.fn().mockResolvedValue((overrides.closures ?? []).map((d) => ({ date: new Date(`${d}T00:00:00.000Z`) }))) },
    externalBusyBlock: { findMany: vi.fn().mockResolvedValue(overrides.busy ?? []) },
    phoneCalendarEvent: { findMany: vi.fn().mockResolvedValue([]) },
  };
}

function makePrisma(transaction: ReturnType<typeof makeTransaction>) {
  const prisma = { $transaction: vi.fn() } as unknown as PrismaTenantClient;
  vi.spyOn(prisma, "$transaction").mockImplementation(async (callback) => callback(transaction as never));
  return prisma;
}

const validInput = {
  shownNoticeHash: customerNoticeHash(legalTenant),
  serviceId: "svc-a",
  staffId: "staff-a",
  startAt: localWallTimeToUtc(nextMondayIso(), 9 * 60, "Europe/Istanbul"),
  displayName: "Customer",
  email: "c@example.com",
  phone: null,
  accessTokenHash: "a".repeat(64),
};

describe("public booking auto-confirm (owner decision 2026-12-14)", () => {
  it("creates a CONFIRMED appointment when the tenant auto-confirms bookings", async () => {
    const transaction = makeTransaction({ tenant: { autoConfirmBookings: true } });
    await expect(createPrismaPublicBookingRepository(makePrisma(transaction)).create({ tenantId: "tenant-a" as never }, validInput))
      .resolves.toEqual({ status: "created", appointmentId: "a", appointmentStatus: "CONFIRMED" });
    expect(transaction.appointment.create.mock.calls[0][0].data.status).toBe("CONFIRMED");
  });

  it("keeps the manual approval flow (PENDING) when auto-confirm is off", async () => {
    const transaction = makeTransaction({ tenant: { autoConfirmBookings: false } });
    await expect(createPrismaPublicBookingRepository(makePrisma(transaction)).create({ tenantId: "tenant-a" as never }, validInput))
      .resolves.toEqual({ status: "created", appointmentId: "a", appointmentStatus: "PENDING" });
    expect(transaction.appointment.create.mock.calls[0][0].data.status).toBe("PENDING");
  });

  it("does not create anything for a rejected slot even when auto-confirm is on", async () => {
    const transaction = makeTransaction({ tenant: { autoConfirmBookings: true } });
    transaction.appointment.findMany.mockResolvedValue([{ id: "x", tenantId: "tenant-a", staffId: "staff-a", serviceId: "svc-a", customerProfileId: "p", startAt: validInput.startAt, endAt: new Date(validInput.startAt.getTime() + 3_600_000), status: "CONFIRMED" }]);
    await expect(createPrismaPublicBookingRepository(makePrisma(transaction)).create({ tenantId: "tenant-a" as never }, validInput)).resolves.toBe("slot_unavailable");
    expect(transaction.appointment.create).not.toHaveBeenCalled();
  });
});

describe("public booking repository", () => {
  it("uses tenant context, advisory lock and creates a pending appointment", async () => {
    const transaction = makeTransaction();
    await expect(createPrismaPublicBookingRepository(makePrisma(transaction)).create({ tenantId: "tenant-a" as never }, validInput)).resolves.toEqual({ status: "created", appointmentId: "a", appointmentStatus: "PENDING" });
    expect(transaction.$executeRaw).toHaveBeenCalled();
  });

  it("stores only the access-token hash, expiring 7 days after endAt, in the booking transaction", async () => {
    const transaction = makeTransaction();
    await createPrismaPublicBookingRepository(makePrisma(transaction)).create({ tenantId: "tenant-a" as never }, validInput);
    const endAt = new Date(validInput.startAt.getTime() + 75 * 60_000);
    expect(transaction.appointmentAccessToken.create).toHaveBeenCalledWith({
      data: { tenantId: "tenant-a", appointmentId: "a", tokenHash: "a".repeat(64), expiresAt: new Date(endAt.getTime() + 7 * 24 * 60 * 60_000) },
      select: { id: true },
    });
  });

  it("fails the booking when the token insert fails", async () => {
    const transaction = makeTransaction();
    transaction.appointmentAccessToken.create.mockRejectedValueOnce(new Error("check violation"));
    await expect(createPrismaPublicBookingRepository(makePrisma(transaction)).create({ tenantId: "tenant-a" as never }, validInput)).resolves.toBe("persistence_failure");
  });

  it("inserts exactly one token, after the appointment, inside the same tenant-context transaction", async () => {
    const transaction = makeTransaction();
    const prisma = makePrisma(transaction);
    await createPrismaPublicBookingRepository(prisma).create({ tenantId: "tenant-a" as never }, validInput);
    expect(prisma.$transaction).toHaveBeenCalledOnce();
    expect(transaction.appointmentAccessToken.create).toHaveBeenCalledOnce();
    expect(transaction.appointment.create.mock.invocationCallOrder[0])
      .toBeLessThan(transaction.appointmentAccessToken.create.mock.invocationCallOrder[0]);
    const tenantGuc = transaction.$executeRaw.mock.calls.find((call) => String(call[0]).includes("app.tenant_id"));
    expect(tenantGuc?.[1]).toBe("tenant-a");
  });

  it("does not insert a token when the slot is unavailable or the resource is foreign", async () => {
    const conflict = makeTransaction();
    conflict.appointment.findMany.mockResolvedValueOnce([{
      id: "x", tenantId: "tenant-a", staffId: "staff-a", serviceId: "svc-a", customerProfileId: "c",
      startAt: validInput.startAt, endAt: new Date(validInput.startAt.getTime() + 75 * 60_000), status: "PENDING" as const,
    }]);
    await expect(createPrismaPublicBookingRepository(makePrisma(conflict)).create({ tenantId: "tenant-a" as never }, validInput)).resolves.toBe("slot_unavailable");
    expect(conflict.appointmentAccessToken.create).not.toHaveBeenCalled();

    const foreign = makeTransaction({ service: null });
    await expect(createPrismaPublicBookingRepository(makePrisma(foreign)).create({ tenantId: "tenant-a" as never }, validInput)).resolves.toBe("invalid_resource");
    expect(foreign.appointmentAccessToken.create).not.toHaveBeenCalled();
  });

  it("uses one lock for overlapping appointments with different start times", async () => {
    const transaction = makeTransaction();
    const existingAppointment = {
      id: "a", tenantId: "tenant-a", staffId: "staff-a", serviceId: "svc-a", customerProfileId: "c",
      startAt: validInput.startAt, endAt: new Date(validInput.startAt.getTime() + 75 * 60_000), status: "PENDING" as const,
    };
    transaction.appointment.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([existingAppointment]);

    const repository = createPrismaPublicBookingRepository(makePrisma(transaction));
    await expect(repository.create({ tenantId: "tenant-a" as never }, validInput)).resolves.toEqual({ status: "created", appointmentId: "a", appointmentStatus: "PENDING" });
    await expect(repository.create({ tenantId: "tenant-a" as never }, {
      ...validInput,
      startAt: new Date(validInput.startAt.getTime() + 15 * 60_000),
      email: "other@example.com",
    })).resolves.toBe("slot_unavailable");

    const lockKeys = transaction.$executeRaw.mock.calls
      .filter((call) => String(call[0]).includes("pg_advisory_xact_lock"))
      .map((call) => call[1]);
    expect(lockKeys).toEqual(["tenant-a:staff-a", "tenant-a:staff-a"]);
    expect(transaction.appointment.create).toHaveBeenCalledOnce();
  });

  it("rejects past booking times before profile or appointment persistence", async () => {
    const transaction = makeTransaction();
    const previousMonday = new Date(`${nextMondayIso()}T00:00:00.000Z`);
    previousMonday.setUTCDate(previousMonday.getUTCDate() - 7);
    const pastStartAt = localWallTimeToUtc(previousMonday.toISOString().slice(0, 10), 9 * 60, "Europe/Istanbul");
    await expect(createPrismaPublicBookingRepository(makePrisma(transaction)).create({ tenantId: "tenant-a" as never }, {
      ...validInput,
      startAt: pastStartAt,
    })).resolves.toBe("slot_unavailable");
    expect(transaction.profile.create).not.toHaveBeenCalled();
    expect(transaction.appointment.create).not.toHaveBeenCalled();
  });

  it("rejects a directly supplied resource identifier that is not owned by the tenant", async () => {
    const transaction = makeTransaction({
      service: null,
      staff: null,
    });
    await expect(createPrismaPublicBookingRepository(makePrisma(transaction)).create({ tenantId: "tenant-a" as never }, {
      ...validInput,
      serviceId: "tenant-b-service-id",
      staffId: "tenant-b-staff-id",
    })).resolves.toBe("invalid_resource");
    expect(transaction.appointment.create).not.toHaveBeenCalled();
    expect(transaction.profile.create).not.toHaveBeenCalled();
  });

  it("rejects inactive staff even when the identifier is supplied directly", async () => {
    const transaction = makeTransaction({
      staff: { id: "staff-a", status: "INACTIVE" },
    });
    await expect(createPrismaPublicBookingRepository(makePrisma(transaction)).create({ tenantId: "tenant-a" as never }, validInput)).resolves.toBe("invalid_resource");
    expect(transaction.appointment.create).not.toHaveBeenCalled();
  });

  it("blocks booking when an overlapping appointment is CONFIRMED", async () => {
    const transaction = makeTransaction();
    const confirmedAppointment = {
      id: "a-confirmed", tenantId: "tenant-a", staffId: "staff-a", serviceId: "svc-a", customerProfileId: "c",
      startAt: validInput.startAt, endAt: new Date(validInput.startAt.getTime() + 75 * 60_000), status: "CONFIRMED" as const,
    };
    transaction.appointment.findMany.mockResolvedValueOnce([confirmedAppointment]);

    const repository = createPrismaPublicBookingRepository(makePrisma(transaction));
    await expect(repository.create({ tenantId: "tenant-a" as never }, validInput)).resolves.toBe("slot_unavailable");
    expect(transaction.appointment.create).not.toHaveBeenCalled();
  });

  it("blocks booking when the staff member's connected Google calendar is busy (ADR-045 phase B)", async () => {
    const transaction = makeTransaction({
      busy: [{ startAt: new Date(validInput.startAt.getTime() + 30 * 60_000), endAt: new Date(validInput.startAt.getTime() + 45 * 60_000) }],
    });
    const repository = createPrismaPublicBookingRepository(makePrisma(transaction));
    await expect(repository.create({ tenantId: "tenant-a" as never }, validInput)).resolves.toBe("slot_unavailable");
    expect(transaction.externalBusyBlock.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ tenantId: "tenant-a", staffId: "staff-a", connection: expect.objectContaining({ status: "ACTIVE" }) }),
    }));
    expect(transaction.appointment.create).not.toHaveBeenCalled();
  });

  it("allows booking when overlapping appointments are CANCELLED or REJECTED", async () => {
    const transaction = makeTransaction();
    const inactiveAppointments = [
      {
        id: "a-cancelled", tenantId: "tenant-a", staffId: "staff-a", serviceId: "svc-a", customerProfileId: "c1",
        startAt: validInput.startAt, endAt: new Date(validInput.startAt.getTime() + 75 * 60_000), status: "CANCELLED" as const,
      },
      {
        id: "a-rejected", tenantId: "tenant-a", staffId: "staff-a", serviceId: "svc-a", customerProfileId: "c2",
        startAt: validInput.startAt, endAt: new Date(validInput.startAt.getTime() + 75 * 60_000), status: "REJECTED" as const,
      },
    ];
    transaction.appointment.findMany.mockResolvedValueOnce(inactiveAppointments);

    const repository = createPrismaPublicBookingRepository(makePrisma(transaction));
    await expect(repository.create({ tenantId: "tenant-a" as never }, validInput)).resolves.toEqual({ status: "created", appointmentId: "a", appointmentStatus: "PENDING" });
    expect(transaction.appointment.create).toHaveBeenCalledOnce();
  });

  describe("tenant status gate (WP-07)", () => {
    it("returns tenant_inactive from the in-tx FOR SHARE read before conflict checks or inserts", async () => {
      const transaction = makeTransaction({ tenantStatus: "INACTIVE" });
      await expect(createPrismaPublicBookingRepository(makePrisma(transaction)).create({ tenantId: "tenant-a" as never }, validInput)).resolves.toBe("tenant_inactive");
      expect(transaction.appointment.findMany).not.toHaveBeenCalled();
      expect(transaction.profile.create).not.toHaveBeenCalled();
      expect(transaction.appointment.create).not.toHaveBeenCalled();
      expect(transaction.appointmentAccessToken.create).not.toHaveBeenCalled();
    });

    it("reads Tenant.status FOR SHARE with the context tenant id, after the advisory lock", async () => {
      const transaction = makeTransaction();
      await createPrismaPublicBookingRepository(makePrisma(transaction)).create({ tenantId: "tenant-a" as never }, validInput);
      expect(transaction.$queryRaw).toHaveBeenCalledOnce();
      const [sql, tenantId] = transaction.$queryRaw.mock.calls[0];
      expect(String((sql as TemplateStringsArray).join("?"))).toMatch(/FROM "Tenant" WHERE "id" = \? FOR SHARE/);
      expect(tenantId).toBe("tenant-a");
      const lockCall = transaction.$executeRaw.mock.calls.findIndex((call) => String(call[0]).includes("pg_advisory_xact_lock"));
      expect(transaction.$executeRaw.mock.invocationCallOrder[lockCall]).toBeLessThan(transaction.$queryRaw.mock.invocationCallOrder[0]);
      expect(transaction.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(transaction.appointment.findMany.mock.invocationCallOrder[0]);
    });

    it("treats a missing tenant row as invalid_resource, distinct from tenant_inactive", async () => {
      const transaction = makeTransaction({ tenantStatus: null });
      await expect(createPrismaPublicBookingRepository(makePrisma(transaction)).create({ tenantId: "tenant-a" as never }, validInput)).resolves.toBe("invalid_resource");
      expect(transaction.appointment.create).not.toHaveBeenCalled();
    });
  });

  describe("closed dates (WP-08)", () => {
    it("rejects a booking on a closed date as slot_unavailable, before conflict reads or inserts", async () => {
      const transaction = makeTransaction({ closures: [nextMondayIso()] });
      await expect(createPrismaPublicBookingRepository(makePrisma(transaction)).create({ tenantId: "tenant-a" as never }, validInput)).resolves.toBe("slot_unavailable");
      expect(transaction.appointment.findMany).not.toHaveBeenCalled();
      expect(transaction.profile.create).not.toHaveBeenCalled();
      expect(transaction.appointment.create).not.toHaveBeenCalled();
      expect(transaction.appointmentAccessToken.create).not.toHaveBeenCalled();
    });

    it("reads closures after the FOR SHARE tenant read, on the same tenant-context tx", async () => {
      const transaction = makeTransaction();
      await createPrismaPublicBookingRepository(makePrisma(transaction)).create({ tenantId: "tenant-a" as never }, validInput);
      expect(transaction.closureDate.findMany).toHaveBeenCalledOnce();
      expect(transaction.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(transaction.closureDate.findMany.mock.invocationCallOrder[0]);
      expect(transaction.closureDate.findMany.mock.invocationCallOrder[0]).toBeLessThan(transaction.appointment.findMany.mock.invocationCallOrder[0]);
      expect(transaction.closureDate.findMany.mock.calls[0][0].where).toMatchObject({ tenantId: "tenant-a", OR: [{ staffId: null }, { staffId: "staff-a" }] });
    });

    it("does not read closures for an inactive tenant", async () => {
      const transaction = makeTransaction({ tenantStatus: "INACTIVE" });
      await createPrismaPublicBookingRepository(makePrisma(transaction)).create({ tenantId: "tenant-a" as never }, validInput);
      expect(transaction.closureDate.findMany).not.toHaveBeenCalled();
    });
  });
});

// QA (WP-08): public bookings stay PENDING; buffer crossing into a closed date is rejected in-tx.
describe("public booking QA additions (WP-08)", () => {
  it("inserts public bookings as PENDING (on-behalf CONFIRMED does not leak into the public path)", async () => {
    const transaction = makeTransaction();
    await createPrismaPublicBookingRepository(makePrisma(transaction)).create({ tenantId: "tenant-a" as never }, validInput);
    expect(transaction.appointment.create.mock.calls[0][0].data.status).toBe("PENDING");
  });

  it("rejects in-tx when the buffer crosses local midnight into a closed next date", async () => {
    const monday = nextMondayIso();
    const tuesday = new Date(Date.parse(`${monday}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10);
    const transaction = makeTransaction({ closures: [tuesday] });
    transaction.workingHours.findMany.mockResolvedValue([{ id: "wh", tenantId: "tenant-a", dayOfWeek: 1, openMinute: 540, closeMinute: 1440 }]);
    const startAt = localWallTimeToUtc(monday, 23 * 60, "Europe/Istanbul");
    await expect(createPrismaPublicBookingRepository(makePrisma(transaction)).create({ tenantId: "tenant-a" as never }, { ...validInput, startAt })).resolves.toBe("slot_unavailable");
    expect(transaction.appointment.create).not.toHaveBeenCalled();
    expect(transaction.appointmentAccessToken.create).not.toHaveBeenCalled();
  });
});

describe("WP-10 contact snapshot and notice record", () => {
  it("returns tenant_legal_incomplete (no writes) when a legal field is missing in the tx re-read", async () => {
    for (const missing of ["legalName", "legalAddress", "kvkkContactEmail"]) {
      const transaction = makeTransaction({ tenant: { [missing]: null } });
      await expect(createPrismaPublicBookingRepository(makePrisma(transaction)).create({ tenantId: "tenant-a" as never }, validInput))
        .resolves.toBe("tenant_legal_incomplete");
      expect(transaction.profile.create).not.toHaveBeenCalled();
      expect(transaction.appointment.create).not.toHaveBeenCalled();
      expect(transaction.appointmentContact.create).not.toHaveBeenCalled();
    }
  });

  it("re-reads the tenant after the FOR SHARE status read", async () => {
    const transaction = makeTransaction();
    await createPrismaPublicBookingRepository(makePrisma(transaction)).create({ tenantId: "tenant-a" as never }, validInput);
    expect(transaction.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(transaction.tenant.findUnique.mock.invocationCallOrder[0]);
  });

  it("inserts a PUBLIC_FORM contact with the current notice version/hash and no opt-in by default", async () => {
    const transaction = makeTransaction();
    await createPrismaPublicBookingRepository(makePrisma(transaction)).create({ tenantId: "tenant-a" as never }, validInput);
    expect(transaction.appointmentContact.create).toHaveBeenCalledOnce();
    const { data } = transaction.appointmentContact.create.mock.calls[0][0];
    expect(data).toMatchObject({
      tenantId: "tenant-a", appointmentId: "a", source: "PUBLIC_FORM",
      displayName: "Customer", email: "c@example.com", phone: null,
      noticeVersion: CUSTOMER_NOTICE.version, noticeHash: customerNoticeHash(legalTenant),
      whatsappOptIn: false, optInVersion: null, optInHash: null, optInAt: null,
    });
    expect(data.noticeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(data.noticeShownAt).toBeInstanceOf(Date);
    expect(data).not.toHaveProperty("optInRecordedByProfileId");
    expect(transaction.appointment.create.mock.invocationCallOrder[0]).toBeLessThan(transaction.appointmentContact.create.mock.invocationCallOrder[0]);
  });

  it("records the WhatsApp opt-in with version, hash and time when opted in", async () => {
    const transaction = makeTransaction();
    await createPrismaPublicBookingRepository(makePrisma(transaction)).create({ tenantId: "tenant-a" as never }, { ...validInput, phone: "+905551112233", whatsappOptIn: true, shownOptInHash: whatsAppOptInHash(legalTenant) });
    const { data } = transaction.appointmentContact.create.mock.calls[0][0];
    expect(data).toMatchObject({ phone: "+905551112233", whatsappOptIn: true, optInVersion: WHATSAPP_OPTIN.version, optInHash: whatsAppOptInHash(legalTenant) });
    expect(data.optInAt).toEqual(data.noticeShownAt);
  });

  it("never updates an existing profile from public input", async () => {
    const transaction = makeTransaction({ profile: { id: "existing" } });
    (transaction.profile as Record<string, unknown>).update = vi.fn();
    await createPrismaPublicBookingRepository(makePrisma(transaction)).create({ tenantId: "tenant-a" as never }, { ...validInput, displayName: "Someone Else", phone: "+905559999999" });
    expect(transaction.profile.create).not.toHaveBeenCalled();
    expect((transaction.profile as Record<string, ReturnType<typeof vi.fn>>).update).not.toHaveBeenCalled();
    expect(transaction.appointment.create.mock.calls[0][0].data.customerProfileId).toBe("existing");
    expect(transaction.appointmentContact.create.mock.calls[0][0].data).toMatchObject({ displayName: "Someone Else", phone: "+905559999999" });
  });

  it("fails the whole booking when the contact insert fails", async () => {
    const transaction = makeTransaction();
    transaction.appointmentContact.create.mockRejectedValueOnce(new Error("check violation"));
    await expect(createPrismaPublicBookingRepository(makePrisma(transaction)).create({ tenantId: "tenant-a" as never }, validInput)).resolves.toBe("persistence_failure");
  });

  it("returns notice_stale (no writes) when the shown notice hash differs: same version, legal field changed since page load", async () => {
    const shownBeforeEdit = customerNoticeHash({ ...legalTenant, legalAddress: "Eski adres 1" });
    const transaction = makeTransaction();
    await expect(createPrismaPublicBookingRepository(makePrisma(transaction)).create({ tenantId: "tenant-a" as never }, { ...validInput, shownNoticeHash: shownBeforeEdit }))
      .resolves.toBe("notice_stale");
    expect(transaction.profile.create).not.toHaveBeenCalled();
    expect(transaction.appointment.create).not.toHaveBeenCalled();
    expect(transaction.appointmentContact.create).not.toHaveBeenCalled();
  });

  it("returns notice_stale for a missing shown notice hash", async () => {
    const transaction = makeTransaction();
    const { shownNoticeHash: _omit, ...withoutHash } = validInput;
    void _omit;
    await expect(createPrismaPublicBookingRepository(makePrisma(transaction)).create({ tenantId: "tenant-a" as never }, withoutHash)).resolves.toBe("notice_stale");
    expect(transaction.appointment.create).not.toHaveBeenCalled();
  });

  it("returns notice_stale when opted in with an outdated opt-in hash (salon name changed)", async () => {
    const transaction = makeTransaction();
    await expect(createPrismaPublicBookingRepository(makePrisma(transaction)).create({ tenantId: "tenant-a" as never }, {
      ...validInput, phone: "+905551112233", whatsappOptIn: true, shownOptInHash: whatsAppOptInHash({ name: "Old Salon Name" }),
    })).resolves.toBe("notice_stale");
    expect(transaction.appointmentContact.create).not.toHaveBeenCalled();
  });
});

describe("public booking staff–service mapping (owner decision 2026-11-06)", () => {
  it("refuses a staff member mapped to other services, inside the booking transaction, without writing", async () => {
    const transaction = makeTransaction();
    transaction.staffService.findMany.mockResolvedValue([{ staffId: "staff-a", serviceId: "svc-other" }]);

    await expect(createPrismaPublicBookingRepository(makePrisma(transaction)).create({ tenantId: "tenant-a" as never }, validInput)).resolves.toBe("invalid_resource");
    expect(transaction.appointment.create).not.toHaveBeenCalled();
    expect(transaction.appointmentAccessToken.create).not.toHaveBeenCalled();
  });
});

describe("public booking multi-service (owner decision 2026-11-06)", () => {
  it("books the full time of all services and stores the ordered list in the same transaction", async () => {
    const transaction = makeTransaction();
    transaction.service.findMany.mockResolvedValue([{ id: "svc-b", durationMinutes: 30, bufferMinutes: 0, active: true }]);

    await expect(createPrismaPublicBookingRepository(makePrisma(transaction)).create({ tenantId: "tenant-a" as never }, { ...validInput, extraServiceIds: ["svc-b"] }))
      .resolves.toEqual({ status: "created", appointmentId: "a", appointmentStatus: "PENDING" });

    // 60 + 15 (svc-a) + 30 + 0 (svc-b) = 105 minutes.
    const created = transaction.appointment.create.mock.calls[0][0].data;
    expect(created.serviceId).toBe("svc-a");
    expect(created.endAt.getTime() - created.startAt.getTime()).toBe(105 * 60_000);
    expect(transaction.appointmentService.createMany).toHaveBeenCalledWith({
      data: [
        { tenantId: "tenant-a", appointmentId: "a", serviceId: "svc-a", position: 0 },
        { tenantId: "tenant-a", appointmentId: "a", serviceId: "svc-b", position: 1 },
      ],
    });
  });

  it("writes no service rows for a single-service booking", async () => {
    const transaction = makeTransaction();
    await createPrismaPublicBookingRepository(makePrisma(transaction)).create({ tenantId: "tenant-a" as never }, validInput);
    expect(transaction.appointmentService.createMany).not.toHaveBeenCalled();
  });

  it("refuses an extra service the staff member does not perform, before any write", async () => {
    const transaction = makeTransaction();
    transaction.staffService.findMany.mockResolvedValue([{ staffId: "staff-a", serviceId: "svc-a" }]);
    transaction.service.findMany.mockResolvedValue([{ id: "svc-b", durationMinutes: 30, bufferMinutes: 0, active: true }]);

    await expect(createPrismaPublicBookingRepository(makePrisma(transaction)).create({ tenantId: "tenant-a" as never }, { ...validInput, extraServiceIds: ["svc-b"] }))
      .resolves.toBe("invalid_resource");
    expect(transaction.appointment.create).not.toHaveBeenCalled();
  });
});
