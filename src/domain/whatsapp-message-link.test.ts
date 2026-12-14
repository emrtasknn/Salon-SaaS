import { describe, expect, it } from "vitest";
import { buildWhatsAppMessageText, buildWhatsAppMessageUrl, whatsAppMessageKindsFor } from "./whatsapp-message-link";

const base = { customerName: "Ayşe Yılmaz", serviceName: "Saç kesimi", when: "5 Kasım Perşembe 14:30", staffName: "Burak" };

describe("buildWhatsAppMessageText (owner decision 2026-12-14)", () => {
  it("writes a confirmation addressed by first name, with service, time and staff", () => {
    expect(buildWhatsAppMessageText({ ...base, kind: "CONFIRMED" }))
      .toBe("Merhaba Ayşe, 5 Kasım Perşembe 14:30 tarihli Saç kesimi randevunuz onaylandı (Burak). Görüşmek üzere!");
  });

  it.each([
    ["REMINDER", /hatırlatmak isteriz \(Burak\)\. Gelemeyecekseniz/],
    ["REJECTED", /randevu talebinizi karşılayamıyoruz/],
    ["CANCELLED", /randevunuz iptal edildi/],
  ] as const)("writes the %s text", (kind, pattern) => {
    const text = buildWhatsAppMessageText({ ...base, kind });
    expect(text).toMatch(/^Merhaba Ayşe, /);
    expect(text).toMatch(pattern);
    expect(text).toContain("5 Kasım Perşembe 14:30");
  });

  it("drops the staff part when there is no staff name and greets without a name when it is blank", () => {
    expect(buildWhatsAppMessageText({ ...base, customerName: "  ", staffName: null, kind: "CONFIRMED" }))
      .toBe("Merhaba, 5 Kasım Perşembe 14:30 tarihli Saç kesimi randevunuz onaylandı. Görüşmek üzere!");
  });

  it("flattens line breaks and control characters from stored values", () => {
    const text = buildWhatsAppMessageText({ ...base, serviceName: "Saç\nkesimi\u0007", kind: "CONFIRMED" });
    expect(text).not.toMatch(/[\u0000-\u001f]/);
    expect(text).toContain("Saç kesimi randevunuz");
  });

  it("bounds the text length", () => {
    expect(buildWhatsAppMessageText({ ...base, serviceName: "x".repeat(2000), kind: "CONFIRMED" }).length).toBeLessThanOrEqual(600);
  });
});

describe("buildWhatsAppMessageUrl", () => {
  it("builds a wa.me link with the digits and the encoded text", () => {
    expect(buildWhatsAppMessageUrl("+905551112233", "Merhaba Ayşe, 14:30 & sonra?"))
      .toBe("https://wa.me/905551112233?text=Merhaba%20Ay%C5%9Fe%2C%2014%3A30%20%26%20sonra%3F");
  });

  it.each([null, undefined, "", "05551112233", "+0555", "+90 555 111 22 33", "+905551112233/../x"])("returns null for %s", (phone) => {
    expect(buildWhatsAppMessageUrl(phone, "x")).toBeNull();
  });
});

describe("whatsAppMessageKindsFor", () => {
  it("offers confirmation and reminder for an upcoming confirmed appointment, nothing for a past one", () => {
    expect(whatsAppMessageKindsFor("CONFIRMED", { startsInFuture: true })).toEqual(["CONFIRMED", "REMINDER"]);
    expect(whatsAppMessageKindsFor("CONFIRMED", { startsInFuture: false })).toEqual([]);
  });

  it("offers the rejection text, the cancellation text only while upcoming, and nothing for PENDING/COMPLETED", () => {
    expect(whatsAppMessageKindsFor("REJECTED", { startsInFuture: false })).toEqual(["REJECTED"]);
    expect(whatsAppMessageKindsFor("CANCELLED", { startsInFuture: true })).toEqual(["CANCELLED"]);
    expect(whatsAppMessageKindsFor("CANCELLED", { startsInFuture: false })).toEqual([]);
    expect(whatsAppMessageKindsFor("PENDING", { startsInFuture: true })).toEqual([]);
    expect(whatsAppMessageKindsFor("COMPLETED", { startsInFuture: false })).toEqual([]);
  });
});
