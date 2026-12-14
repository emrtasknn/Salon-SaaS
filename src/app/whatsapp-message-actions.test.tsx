import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { WhatsAppMessageActions, formatWhatsAppWhen } from "./whatsapp-message-actions";

const contact = { displayName: "Ayşe Yılmaz", phone: "+905551234567", email: null, whatsapp: "OPTED_IN" } as const;
const now = Date.parse("2026-12-14T09:00:00.000Z");
const future = "2026-12-17T11:30:00.000Z"; // 17 Aralık Perşembe 14:30 in Istanbul
const past = "2026-12-10T11:30:00.000Z";

function render(props: Partial<Parameters<typeof WhatsAppMessageActions>[0]> = {}) {
  return renderToStaticMarkup(
    <WhatsAppMessageActions contact={contact} status="CONFIRMED" startAt={future} serviceName="Saç kesimi" staffName="Burak" nowMs={now} {...props} />,
  );
}

describe("WhatsAppMessageActions (owner decision 2026-12-14)", () => {
  it("offers confirmation and reminder links to the opted-in contact phone for an upcoming confirmed appointment", () => {
    const html = render();
    expect(html).toContain("Onay mesajı");
    expect(html).toContain("Hatırlatma");
    expect(html.match(/href="https:\/\/wa\.me\/905551234567\?text=/g)).toHaveLength(2);
    expect(html).toContain(encodeURIComponent("Merhaba Ayşe, 17 Aralık Perşembe 14:30 tarihli Saç kesimi randevunuz onaylandı (Burak)."));
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it.each(["NONE", "OPTED_OUT"] as const)("renders nothing when the WhatsApp state is %s", (whatsapp) => {
    expect(render({ contact: { ...contact, whatsapp } })).toBe("");
  });

  it("renders nothing without a contact, without a phone, or before the clock is known", () => {
    expect(render({ contact: null })).toBe("");
    expect(render({ contact: { ...contact, phone: null } })).toBe("");
    expect(render({ nowMs: null })).toBe("");
  });

  it("renders nothing for a pending request or a past confirmed appointment", () => {
    expect(render({ status: "PENDING" })).toBe("");
    expect(render({ startAt: past })).toBe("");
  });

  it("offers only the rejection text for a rejected request and the cancellation text for an upcoming cancelled one", () => {
    const rejected = render({ status: "REJECTED" });
    expect(rejected).toContain("Ret mesajı");
    expect(rejected).not.toContain("Hatırlatma");
    expect(render({ status: "CANCELLED" })).toContain("İptal mesajı");
  });

  it("formats the time in the panel time zone", () => {
    expect(formatWhatsAppWhen(future)).toBe("17 Aralık Perşembe 14:30");
  });
});
