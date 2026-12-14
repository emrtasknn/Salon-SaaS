// Owner decision 2026-12-14: one-tap WhatsApp messages from the salon's own WhatsApp (wa.me).
// Display only: opens WhatsApp with the text filled in; nothing is sent by the platform and no
// state changes. Shown only for a booking contact with an active WhatsApp opt-in (WP-10).

import { ButtonAnchor } from "@/components/ui/button";
import type { BookingContactView } from "./legal-consent-contract";
import { TIMELINE_TIME_ZONE } from "./_ui/timeline-layout";
import {
  buildWhatsAppMessageText,
  buildWhatsAppMessageUrl,
  whatsAppMessageKindsFor,
  type WhatsAppMessageKind,
} from "../domain/whatsapp-message-link";

const LABELS: Record<WhatsAppMessageKind, string> = {
  CONFIRMED: "Onay mesajı",
  REMINDER: "Hatırlatma",
  REJECTED: "Ret mesajı",
  CANCELLED: "İptal mesajı",
};

/** "5 Kasım Perşembe 14:30" in the timeline time zone used by the panel. */
export function formatWhatsAppWhen(startAt: string | Date, timeZone: string = TIMELINE_TIME_ZONE): string {
  const date = new Date(startAt);
  const day = new Intl.DateTimeFormat("tr-TR", { timeZone, day: "numeric", month: "long", weekday: "long" }).format(date);
  const time = new Intl.DateTimeFormat("tr-TR", { timeZone, hour: "2-digit", minute: "2-digit" }).format(date);
  return `${day} ${time}`;
}

export function WhatsAppMessageActions({
  contact,
  status,
  startAt,
  serviceName,
  staffName,
  nowMs,
  className,
}: {
  contact: BookingContactView | null | undefined;
  status: string;
  startAt: string | Date;
  serviceName: string;
  staffName?: string | null;
  /** Current time from the minute clock; null before hydration (nothing is shown then). */
  nowMs: number | null;
  className?: string;
}) {
  if (!contact || contact.whatsapp !== "OPTED_IN" || !contact.phone || nowMs === null) return null;
  const kinds = whatsAppMessageKindsFor(status, { startsInFuture: new Date(startAt).getTime() > nowMs });
  if (kinds.length === 0) return null;
  const when = formatWhatsAppWhen(startAt);
  const links = kinds
    .map((kind) => ({
      kind,
      url: buildWhatsAppMessageUrl(
        contact.phone,
        buildWhatsAppMessageText({ kind, customerName: contact.displayName, serviceName, when, staffName }),
      ),
    }))
    .filter((link): link is { kind: WhatsAppMessageKind; url: string } => link.url !== null);
  if (links.length === 0) return null;

  return (
    <div className={className}>
      <p className="text-xs text-ink-muted">WhatsApp&apos;tan müşteriye yaz (mesaj hazır açılır, siz gönderirsiniz):</p>
      <div className="mt-1.5 flex flex-wrap gap-2">
        {links.map((link) => (
          <ButtonAnchor
            key={link.kind}
            href={link.url}
            target="_blank"
            rel="noopener noreferrer"
            variant="secondary"
            aria-label={`${LABELS[link.kind]} — WhatsApp'ta aç`}
          >
            {LABELS[link.kind]}
          </ButtonAnchor>
        ))}
      </div>
    </div>
  );
}
