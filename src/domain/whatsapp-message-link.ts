// Owner decision 2026-12-14: one-tap WhatsApp messages from the salon's OWN WhatsApp (wa.me click-to-chat).
// The platform sends nothing: the link opens WhatsApp on the staff member's device with the text
// filled in, and a person presses send. This covers customers the Cloud API cannot reach yet
// (no Meta setup for the salon) and works the same on iPhone and Android.
// Shown only for a booking contact with an active WhatsApp opt-in (same consent rule as
// the automatic customer messages, WP-10); never for NONE or OPTED_OUT.

export type WhatsAppMessageKind = "CONFIRMED" | "REJECTED" | "CANCELLED" | "REMINDER";

export type WhatsAppMessageInput = Readonly<{
  kind: WhatsAppMessageKind;
  /** Name as entered for this booking. Only the first word is used ("Merhaba Ayşe"). */
  customerName: string;
  serviceName: string;
  /** Already formatted in the tenant time zone, e.g. "5 Kasım Perşembe 14:30". */
  when: string;
  staffName?: string | null;
}>;

/** Max text kept in the link; WhatsApp's own limit is far higher, this only bounds a pathological name. */
const MAX_TEXT_LENGTH = 600;
const E164 = /^\+[1-9]\d{7,14}$/;

function firstName(name: string): string {
  const first = name.trim().split(/\s+/)[0] ?? "";
  return first.slice(0, 60);
}

function oneLine(value: string): string {
  // No control characters or line breaks from stored values inside the prefilled text.
  return value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
}

export function buildWhatsAppMessageText(input: WhatsAppMessageInput): string {
  const name = firstName(oneLine(input.customerName));
  const hello = name ? `Merhaba ${name},` : "Merhaba,";
  const service = oneLine(input.serviceName);
  const when = oneLine(input.when);
  const staff = input.staffName ? oneLine(input.staffName) : "";
  const withStaff = staff ? ` (${staff})` : "";
  let text: string;
  switch (input.kind) {
    case "CONFIRMED":
      text = `${hello} ${when} tarihli ${service} randevunuz onaylandı${withStaff}. Görüşmek üzere!`;
      break;
    case "REMINDER":
      text = `${hello} ${when} tarihli ${service} randevunuzu hatırlatmak isteriz${withStaff}. Gelemeyecekseniz lütfen bize haber verin.`;
      break;
    case "REJECTED":
      text = `${hello} maalesef ${when} tarihli ${service} randevu talebinizi karşılayamıyoruz. Size uygun başka bir saat bulmak isterseniz yazabilirsiniz.`;
      break;
    case "CANCELLED":
      text = `${hello} ${when} tarihli ${service} randevunuz iptal edildi. Yeni bir randevu için bize yazabilirsiniz.`;
      break;
  }
  return text.slice(0, MAX_TEXT_LENGTH);
}

/**
 * https://wa.me/<digits>?text=<encoded>. Returns null unless the phone is E.164 (the stored
 * contact format), so a malformed value never produces a link to an unintended number.
 */
export function buildWhatsAppMessageUrl(phone: string | null | undefined, text: string): string | null {
  if (!phone || !E164.test(phone)) return null;
  return `https://wa.me/${phone.slice(1)}?text=${encodeURIComponent(text)}`;
}

/** Which prefilled messages fit an appointment in this status. */
export function whatsAppMessageKindsFor(
  status: string,
  options: Readonly<{ startsInFuture: boolean }>,
): ReadonlyArray<WhatsAppMessageKind> {
  if (status === "CONFIRMED") return options.startsInFuture ? ["CONFIRMED", "REMINDER"] : [];
  if (status === "REJECTED") return ["REJECTED"];
  if (status === "CANCELLED") return options.startsInFuture ? ["CANCELLED"] : [];
  return [];
}
