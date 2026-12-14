import { describe, expect, it, vi } from "vitest";
import { createTenantId } from "../domain/tenant-context";
import { createPrismaNotificationRepository } from "./prisma-notification";

function tenantContext(value: string) {
  const tenantId = createTenantId(value);
  if (!tenantId.ok) throw new Error(tenantId.error.message);
  return { tenantId: tenantId.value };
}

describe("Prisma notification repository", () => {
  it("does not reclaim a delivery that is already pending", async () => {
    const findUnique = vi.fn().mockResolvedValue({ status: "PENDING" });
    const create = vi.fn();
    const updateMany = vi.fn();
    const executeRaw = vi.fn().mockResolvedValue(1);

    const transaction = vi.fn(async (operation: (tx: unknown) => Promise<unknown>) =>
      operation({
        $executeRaw: executeRaw,
        notificationDelivery: { findUnique, create, updateMany },
      }),
    );

    const repository = createPrismaNotificationRepository({
      $transaction: transaction as never,
    });

    const result = await repository.claim(tenantContext("tenant-a"), {
      appointmentId: "appointment-1",
      eventType: "APPOINTMENT_CONFIRMED",
      channel: "WHATSAPP",
      recipientProfileId: "customer-1",
      templateKey: "appointment-confirmed-customer",
    });

    expect(result).toBe("already_pending");
    expect(findUnique).toHaveBeenCalledOnce();
    expect(create).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
    expect(executeRaw).toHaveBeenCalledOnce();
  });

  it("does not reclaim an UNKNOWN delivery to prevent duplicate sends", async () => {
    const findUnique = vi.fn().mockResolvedValue({ status: "UNKNOWN" });
    const create = vi.fn();
    const updateMany = vi.fn();
    const executeRaw = vi.fn().mockResolvedValue(1);

    const transaction = vi.fn(async (operation: (tx: unknown) => Promise<unknown>) =>
      operation({
        $executeRaw: executeRaw,
        notificationDelivery: { findUnique, create, updateMany },
      }),
    );

    const repository = createPrismaNotificationRepository({
      $transaction: transaction as never,
    });

    const result = await repository.claim(tenantContext("tenant-a"), {
      appointmentId: "appointment-1",
      eventType: "APPOINTMENT_CONFIRMED",
      channel: "WHATSAPP",
      recipientProfileId: "customer-1",
      templateKey: "appointment-confirmed-customer",
    });

    expect(result).toBe("already_unknown");
    expect(findUnique).toHaveBeenCalledOnce();
    expect(create).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
    expect(executeRaw).toHaveBeenCalledOnce();
  });
  it("reclaims a failed delivery for another attempt", async () => {
    const findUnique = vi.fn().mockResolvedValue({ status: "FAILED" });
    const create = vi.fn();
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const executeRaw = vi.fn().mockResolvedValue(1);

    const transaction = vi.fn(async (operation: (tx: unknown) => Promise<unknown>) =>
      operation({
        $executeRaw: executeRaw,
        notificationDelivery: { findUnique, create, updateMany },
      }),
    );

    const repository = createPrismaNotificationRepository({
      $transaction: transaction as never,
    });

    const result = await repository.claim(tenantContext("tenant-a"), {
      appointmentId: "appointment-1",
      eventType: "APPOINTMENT_CONFIRMED",
      channel: "WHATSAPP",
      recipientProfileId: "customer-1",
      templateKey: "appointment-confirmed-customer",
    });

    expect(result).toBe("claimed");
    expect(create).not.toHaveBeenCalled();
    expect(updateMany).toHaveBeenCalledOnce();
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        tenantId: "tenant-a",
        appointmentId: "appointment-1",
        eventType: "APPOINTMENT_CONFIRMED",
        eventKey: "",
        channel: "WHATSAPP",
        recipientProfileId: "customer-1",
      },
      data: { status: "PENDING" },
    });
  });

  describe("eventKey (APPOINTMENT_RESCHEDULED idempotency)", () => {
    function setupDelivery(existing: { status: string } | null) {
      const findUnique = vi.fn().mockResolvedValue(existing);
      const create = vi.fn().mockResolvedValue({});
      const updateMany = vi.fn().mockResolvedValue({ count: 1 });
      const transaction = vi.fn(async (operation: (tx: unknown) => Promise<unknown>) =>
        operation({ $executeRaw: vi.fn().mockResolvedValue(1), notificationDelivery: { findUnique, create, updateMany } }),
      );
      return { repository: createPrismaNotificationRepository({ $transaction: transaction as never }), findUnique, create, updateMany };
    }
    const target = { appointmentId: "appointment-1", eventType: "APPOINTMENT_RESCHEDULED" as const, channel: "WHATSAPP" as const, recipientProfileId: "customer-1" };

    it("looks up and creates the delivery under the per-reschedule key", async () => {
      const { repository, findUnique, create } = setupDelivery(null);
      await expect(repository.claim(tenantContext("tenant-a"), { ...target, eventKey: "k1", templateKey: "appointment-rescheduled-customer" })).resolves.toBe("claimed");
      expect(findUnique).toHaveBeenCalledWith({ where: { tenantId_appointmentId_eventType_channel_recipientProfileId_eventKey: { tenantId: "tenant-a", ...target, eventKey: "k1" } } });
      expect(create).toHaveBeenCalledWith({ data: expect.objectContaining({ tenantId: "tenant-a", eventType: "APPOINTMENT_RESCHEDULED", eventKey: "k1", status: "PENDING" }) });
    });

    it("defaults a missing eventKey to '' (one-off events keep their old idempotency)", async () => {
      const { repository, findUnique, create } = setupDelivery(null);
      await repository.claim(tenantContext("tenant-a"), { ...target, eventType: "APPOINTMENT_CONFIRMED", templateKey: "appointment-confirmed-customer" });
      expect(findUnique.mock.calls[0][0].where.tenantId_appointmentId_eventType_channel_recipientProfileId_eventKey.eventKey).toBe("");
      expect(create.mock.calls[0][0].data.eventKey).toBe("");
    });

    it("marks only the row of this reschedule", async () => {
      const { repository, updateMany } = setupDelivery(null);
      await repository.markFailed(tenantContext("tenant-a"), { ...target, eventKey: "k2", errorCode: "WHATSAPP_TEMPLATE_NOT_CONFIGURED" });
      await repository.markSent(tenantContext("tenant-a"), { ...target, eventKey: "k2", providerMessageId: "wamid.1" });
      await repository.markUnknown(tenantContext("tenant-a"), { ...target, eventKey: "k2", errorCode: "PROVIDER_OUTCOME_UNKNOWN" });
      expect(updateMany).toHaveBeenCalledTimes(3);
      for (const call of updateMany.mock.calls) {
        expect(call[0].where).toEqual({ tenantId: "tenant-a", ...target, eventKey: "k2" });
      }
    });
  });

  describe("recipients()", () => {
    const appointmentRow = {
      startAt: new Date("2026-11-10T11:00:00.000Z"),
      status: "PENDING" as "PENDING" | "CONFIRMED",
      customerProfile: { id: "customer-1", displayName: "Customer", phone: "+905559999999" },
      staff: { profile: { id: "staff-1", displayName: "Staff", phone: "+905550000001" } },
      service: { name: "Kesim" },
      // WP-10: customer WhatsApp uses only the booking contact snapshot with an active opt-in.
      contact: { phone: "+905550000002", whatsappOptIn: true, optOutAt: null as Date | null } as { phone: string | null; whatsappOptIn: boolean; optOutAt: Date | null } | null,
    };

    function adminMembership(profileId: string, phone: string | null) {
      return { profileId, profile: { id: profileId, displayName: `Admin ${profileId}`, phone } };
    }

    function setup(memberships: ReturnType<typeof adminMembership>[], row: typeof appointmentRow = appointmentRow) {
      const findMany = vi.fn().mockResolvedValue(memberships);
      const transaction = vi.fn(async (operation: (tx: unknown) => Promise<unknown>) =>
        operation({
          $executeRaw: vi.fn().mockResolvedValue(1),
          appointment: { findUnique: vi.fn().mockResolvedValue(row) },
          tenant: { findUnique: vi.fn().mockResolvedValue({ timezone: "Europe/Istanbul", name: "Salon A" }) },
          tenantMembership: { findMany },
          notificationDelivery: { findUnique: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
        }),
      );
      const repository = createPrismaNotificationRepository({ $transaction: transaction as never });
      return { repository, findMany };
    }

    it("returns staff, customer, then tenant admins for APPOINTMENT_CREATED", async () => {
      const { repository } = setup([adminMembership("admin-1", "+905550000011"), adminMembership("admin-2", "+905550000012")]);
      const result = await repository.recipients(tenantContext("tenant-a"), "appointment-1", "APPOINTMENT_CREATED");
      expect(result.map((r) => r.profileId)).toEqual(["staff-1", "customer-1", "admin-1", "admin-2"]);
      expect(result.map((r) => r.templateKey)).toEqual([
        "appointment-created-staff",
        "appointment-created-customer",
        "appointment-created-staff",
        "appointment-created-staff",
      ]);
    });

    it("auto-confirmed booking: staff/admins get the 'new appointment' text, the customer the confirmed message (owner decision 2026-12-14)", async () => {
      const { repository } = setup([adminMembership("admin-1", "+905550000011")], { ...appointmentRow, status: "CONFIRMED" });
      const result = await repository.recipients(tenantContext("tenant-a"), "appointment-1", "APPOINTMENT_CREATED");
      expect(result.map((r) => r.profileId)).toEqual(["staff-1", "customer-1", "admin-1"]);
      expect(result.map((r) => r.templateKey)).toEqual([
        "appointment-booked-staff",
        "appointment-confirmed-customer",
        "appointment-booked-staff",
      ]);
      expect(result[0].body).toBe("Salon A: yeni randevu: Customer — Kesim — 10.11.2026 14:00.");
      expect(result[0].body).not.toMatch(/onay bekliyor/i);
      expect(result[1].body).toMatch(/^Salon A: randevunuz onaylandı\./);
      expect(result[1].templateParameters).toEqual(["Salon A", "Kesim", "10.11.2026 14:00", "Staff"]);
      expect(result[2].templateParameters).toEqual(result[0].templateParameters);
    });

    it("auto-confirmed booking without a customer opt-in still notifies only staff/admins", async () => {
      const { repository } = setup([], { ...appointmentRow, status: "CONFIRMED", contact: { phone: "+905550000002", whatsappOptIn: false, optOutAt: null } });
      const result = await repository.recipients(tenantContext("tenant-a"), "appointment-1", "APPOINTMENT_CREATED");
      expect(result.map((r) => [r.profileId, r.templateKey])).toEqual([["staff-1", "appointment-booked-staff"]]);
    });

    it("queries TENANT_ADMIN memberships with the tenant id from the tenant context", async () => {
      const { repository, findMany } = setup([]);
      await repository.recipients(tenantContext("tenant-a"), "appointment-1", "APPOINTMENT_CREATED");
      expect(findMany).toHaveBeenCalledOnce();
      expect(findMany).toHaveBeenCalledWith({
        where: { tenantId: "tenant-a", role: "TENANT_ADMIN" },
        include: { profile: true },
        orderBy: { profileId: "asc" },
      });
    });

    it("gives admins the staff template, body and parameters", async () => {
      const { repository } = setup([adminMembership("admin-1", "+905550000011")]);
      const result = await repository.recipients(tenantContext("tenant-a"), "appointment-1", "APPOINTMENT_CREATED");
      const staffEntry = result[0];
      const adminEntry = result[2];
      expect(adminEntry).toMatchObject({
        profileId: "admin-1",
        displayName: "Admin admin-1",
        phone: "+905550000011",
        templateKey: "appointment-created-staff",
        body: staffEntry.body,
      });
      expect(adminEntry.templateParameters).toEqual(staffEntry.templateParameters);
      // Owner decision 2026-11-06: {{1}} is always the salon name.
      expect(adminEntry.templateParameters[0]).toBe("Salon A");
      expect(adminEntry.templateParameters[1]).toBe("Customer");
      expect(adminEntry.templateParameters[2]).toBe("Kesim");
    });

    it("omits admins with a null or blank phone", async () => {
      const { repository } = setup([
        adminMembership("admin-null", null),
        adminMembership("admin-blank", "  "),
        adminMembership("admin-ok", "+905550000011"),
      ]);
      const result = await repository.recipients(tenantContext("tenant-a"), "appointment-1", "APPOINTMENT_CREATED");
      expect(result.map((r) => r.profileId)).toEqual(["staff-1", "customer-1", "admin-ok"]);
    });

    it("sends one WhatsApp to an admin who is also the appointment's staff (owner decision 2026-11-05)", async () => {
      const adminStaffRow = { ...appointmentRow, staff: { profile: { id: "admin-1", displayName: "Admin Staff", phone: "+905550000011" } } };
      const { repository } = setup([adminMembership("admin-1", "+905550000011"), adminMembership("admin-2", "+905550000012")], adminStaffRow);
      const result = await repository.recipients(tenantContext("tenant-a"), "appointment-1", "APPOINTMENT_CREATED");
      expect(result.map((r) => r.profileId)).toEqual(["admin-1", "customer-1", "admin-2"]);
      expect(result.filter((r) => r.profileId === "admin-1")).toHaveLength(1);
      expect(result[0].templateKey).toBe("appointment-created-staff");
    });

    it("dedupes admins by profile and internal phone but not by customer phone", async () => {
      const { repository } = setup([
        adminMembership("staff-1", "+905550000001"),
        adminMembership("customer-1", "+905550000002"),
        adminMembership("admin-a", "+90 555 000 00 01"),
        adminMembership("admin-b", "+90 555 000 00 11"),
        adminMembership("admin-c", "905550000011"),
        adminMembership("admin-d", "905550000002"),
      ]);
      const result = await repository.recipients(tenantContext("tenant-a"), "appointment-1", "APPOINTMENT_CREATED");
      expect(result.map((r) => r.profileId)).toEqual(["staff-1", "customer-1", "admin-b", "admin-d"]);
      expect(result[0].templateKey).toBe("appointment-created-staff");
      expect(result[1].templateKey).toBe("appointment-created-customer");
    });

    it.each(["APPOINTMENT_CONFIRMED", "APPOINTMENT_REJECTED"] as const)(
      "returns only the customer for %s without querying admins",
      async (eventType) => {
        const { repository, findMany } = setup([adminMembership("admin-1", "+905550000011")]);
        const result = await repository.recipients(tenantContext("tenant-a"), "appointment-1", eventType);
        expect(result.map((r) => r.profileId)).toEqual(["customer-1"]);
        expect(findMany).not.toHaveBeenCalled();
      },
    );

    it("names the customer by the booking contact snapshot in staff/admin messages (WP-10 follow-up)", async () => {
      const contact = { ...appointmentRow.contact, displayName: "Ayşe (randevu)" } as unknown as typeof appointmentRow.contact;
      const { repository } = setup([adminMembership("admin-1", "+905550000011")], { ...appointmentRow, contact });
      const created = await repository.recipients(tenantContext("tenant-a"), "appointment-1", "APPOINTMENT_CREATED");
      const staffEntry = created.find((r) => r.profileId === "staff-1");
      const adminEntry = created.find((r) => r.profileId === "admin-1");
      expect(staffEntry?.templateParameters[1]).toBe("Ayşe (randevu)");
      expect(staffEntry?.body).toContain("Ayşe (randevu)");
      expect(adminEntry?.templateParameters[1]).toBe("Ayşe (randevu)");
      // Recipients and routing are unchanged: same profiles, customer still on the snapshot phone.
      expect(created.map((r) => r.profileId)).toEqual(["staff-1", "customer-1", "admin-1"]);
      expect(created.find((r) => r.profileId === "customer-1")?.phone).toBe("+905550000002");
    });

    it("sends the customer message to the contact-snapshot phone, never Profile.phone (WP-10)", async () => {
      const { repository } = setup([]);
      const created = await repository.recipients(tenantContext("tenant-a"), "appointment-1", "APPOINTMENT_CREATED");
      expect(created.find((r) => r.profileId === "customer-1")?.phone).toBe("+905550000002");
      const confirmed = await repository.recipients(tenantContext("tenant-a"), "appointment-1", "APPOINTMENT_CONFIRMED");
      expect(confirmed).toEqual([expect.objectContaining({ profileId: "customer-1", phone: "+905550000002" })]);
      expect(JSON.stringify([created, confirmed])).not.toContain("+905559999999");
    });

    it("routes a STAFF-recorded (verbal) opt-in exactly like a public-form opt-in: snapshot phone only (WP-10)", async () => {
      const staffContact = {
        source: "STAFF", phone: "+905550000077", whatsappOptIn: true, optOutAt: null, optInRecordedByProfileId: "staff-1",
      } as unknown as typeof appointmentRow.contact;
      const { repository } = setup([], { ...appointmentRow, contact: staffContact });
      const created = await repository.recipients(tenantContext("tenant-a"), "appointment-1", "APPOINTMENT_CREATED");
      expect(created.map((r) => [r.profileId, r.phone])).toEqual([["staff-1", "+905550000001"], ["customer-1", "+905550000077"]]);
      await expect(repository.recipients(tenantContext("tenant-a"), "appointment-1", "APPOINTMENT_REJECTED"))
        .resolves.toEqual([expect.objectContaining({ profileId: "customer-1", phone: "+905550000077", templateKey: "appointment-rejected-customer" })]);
    });

    it("STAFF-source opt-out also suppresses the customer (WP-10)", async () => {
      const staffContact = {
        source: "STAFF", phone: "+905550000077", whatsappOptIn: true, optOutAt: new Date("2026-11-10T09:00:00.000Z"),
      } as unknown as typeof appointmentRow.contact;
      const { repository } = setup([], { ...appointmentRow, contact: staffContact });
      await expect(repository.recipients(tenantContext("tenant-a"), "appointment-1", "APPOINTMENT_CONFIRMED")).resolves.toEqual([]);
    });

    it("APPOINTMENT_RESCHEDULED goes to the opted-in customer only, with the new time (owner decision 2026-11-05)", async () => {
      const { repository, findMany } = setup([adminMembership("admin-1", "+905550000011")]);
      const result = await repository.recipients(tenantContext("tenant-a"), "appointment-1", "APPOINTMENT_RESCHEDULED");
      expect(result).toEqual([{
        profileId: "customer-1",
        displayName: "Customer",
        phone: "+905550000002",
        templateKey: "appointment-rescheduled-customer",
        body: expect.stringContaining("Kesim"),
        templateParameters: ["Salon A", "Kesim", expect.stringContaining("14:00"), "Staff"],
      }]);
      expect(findMany).not.toHaveBeenCalled();
    });

    it.each([
      ["no contact row (pre-WP-10 booking)", null],
      ["opt-in with empty-string phone", { phone: "", whatsappOptIn: true, optOutAt: null }],
      ["no opt-in", { phone: "+905550000002", whatsappOptIn: false, optOutAt: null }],
      ["opted out", { phone: "+905550000002", whatsappOptIn: true, optOutAt: new Date("2026-11-10T09:00:00.000Z") }],
      ["opt-in without phone", { phone: null, whatsappOptIn: true, optOutAt: null }],
    ])("%s -> no customer recipient; staff/admin routing unchanged (WP-10)", async (_label, contact) => {
      const { repository } = setup([adminMembership("admin-1", "+905550000011")], { ...appointmentRow, contact });
      const created = await repository.recipients(tenantContext("tenant-a"), "appointment-1", "APPOINTMENT_CREATED");
      expect(created.map((r) => r.profileId)).toEqual(["staff-1", "admin-1"]);
      await expect(repository.recipients(tenantContext("tenant-a"), "appointment-1", "APPOINTMENT_CONFIRMED")).resolves.toEqual([]);
      await expect(repository.recipients(tenantContext("tenant-a"), "appointment-1", "APPOINTMENT_REJECTED")).resolves.toEqual([]);
      await expect(repository.recipients(tenantContext("tenant-a"), "appointment-1", "APPOINTMENT_RESCHEDULED")).resolves.toEqual([]);
    });
  });
});
