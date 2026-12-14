"use client";

import { useRef, useState, useTransition, type ReactNode } from "react";
import { AppointmentDeleteButton } from "../_ui/appointment-delete-button";
import { listStaffBusy } from "./actions";
import { busyItems, isBusyItemId } from "../_ui/calendar-busy";
import { completeStaffAppointment, deleteStaffAppointment, createStaffAppointment, getStaffCreateOptions, listStaffAppointments, listStaffSlots, rescheduleStaffAppointment } from "./actions";
import { MoveStepButtons, useAppointmentMove } from "../_ui/appointment-move";
import { CreateAppointmentDialog, type CreateRequest } from "../create-appointment-dialog";
import { CalendarHeader, OverflowMenu } from "../_ui/calendar-header";
import { appointmentStatusBadge, badgeBase, statusNote, appointmentStatusLabel } from "../_ui/styles";
import { useMinuteClock, AppointmentSheet, DayTimeline, DetailList, formatTimeRange, useCalendarData, useCalendarView } from "../_ui/day-timeline";
import { WeekView } from "../_ui/week-view";
import { MonthView } from "../_ui/month-view";
import { DayAgenda, WeekAgenda } from "../_ui/agenda-list";
import { dateInZone } from "../_ui/timeline-layout";
import { formatDayLabel } from "../_ui/date-format";
import { ConfirmButton } from "../_ui/confirm-button";
import { Button } from "@/components/ui/button";

// Staff create for themselves only (staffId derived server-side), guest customer only.
const createVariant = { kind: "staff", loadOptions: getStaffCreateOptions, listSlots: listStaffSlots, create: createStaffAppointment } as const;
import { decideAndNotify } from "./decide";
import { BookingContactSummary } from "../booking-contact-summary";
import { WhatsAppMessageActions } from "../whatsapp-message-actions";
import { haptic } from "@/lib/haptics";
import { liveAppointmentDates } from "../_ui/calendar-marks";

type Props = {
  initialDate: string;
  /** Inclusive range `initialData` covers (the server loads the anchor's week). */
  initialRange: Readonly<{ startDate: string; endDate: string }>;
  initialData: Awaited<ReturnType<typeof listStaffAppointments>>;
  bell?: ReactNode;
  /** Appointment to open on load (deep link from a notification); UI selection only. */
  initialSelectedId?: string | null;
};

/** The staff view is always the signed-in staff member's own day: a single column. */
const SELF_COLUMN = [{ id: "self", label: "Randevularım" }] as const;
const NO_CLOSURES: ReadonlySet<string> = new Set();
const NO_BUSY = { status: "ok", busy: [] } as const;

export function StaffCalendar({ initialDate, initialRange, initialData, bell, initialSelectedId = null }: Props) {
  const [date, setDate] = useState(initialDate);
  const [view, setView] = useCalendarView();
  // Own appointments only: the loader derives the staff member from the session.
  const { data, stale, busy: loading, refresh } = useCalendarData(listStaffAppointments, view, date, { ...initialRange, data: initialData });
  // ADR-045: busy time from the connected phone calendar (grey "Dolu" blocks; loads after the page).
  const { data: busyData } = useCalendarData(listStaffBusy, view, date, { startDate: "", endDate: "", data: NO_BUSY });
  const [acting, startTransition] = useTransition();
  const busy = loading || acting;
  const [feedback, setFeedback] = useState("");
  const nowMs = useMinuteClock();
  const [selectedId, setSelectedId] = useState<string | null>(initialSelectedId);
  const sheetTrigger = useRef<HTMLElement | null>(null);
  const [createRequest, setCreateRequest] = useState<CreateRequest | null>(null);
  const move = useAppointmentMove({
    reschedule: rescheduleStaffAppointment,
    onDone: (message) => { setFeedback(message); refresh(); },
  });

  function changeDate(nextDate: string) {
    setSelectedId(null);
    setFeedback("");
    setDate(nextDate);
  }

  function openDay(nextDate: string) {
    changeDate(nextDate);
    setView("day");
  }

  function onCreated(created: { date: string; notified: boolean }) {
    setDate(created.date);
    refresh();
    setFeedback(created.notified ? "Randevu oluşturuldu ve onaylandı. Müşteri bildirimi gönderime alındı." : "Randevu oluşturuldu ve onaylandı.");
  }

  function complete(appointmentId: string) {
    haptic("selection");
    startTransition(async () => {
      const result = await completeStaffAppointment(appointmentId);
      haptic(result.status === "updated" ? "success" : "error");
      const messages: Record<string, string> = {
        updated: "Randevu tamamlandı.",
        NOT_STARTED: "Randevu başlamadan tamamlandı olarak işaretlenemez.",
        UNAUTHORIZED: "Bu randevu için yetkiniz yok.",
        NOT_FOUND: "Randevu bulunamadı. Liste yenilendi.",
        INVALID_TRANSITION: "Bu randevu artık tamamlanamaz. Liste yenilendi.",
      };
      setFeedback(messages[result.status] ?? "İşlem gerçekleştirilemedi.");
      if (result.status !== "UNAUTHORIZED") refresh();
    });
  }

  function afterDelete() {
    setSelectedId(null);
    setFeedback("Randevu silindi.");
    refresh();
  }

  function decide(appointmentId: string, to: "CONFIRMED" | "REJECTED") {
    haptic(to === "REJECTED" ? "warning" : "selection");
    startTransition(async () => {
      const result = await decideAndNotify(appointmentId, to);
      haptic(result.status === "updated" ? (to === "CONFIRMED" ? "success" : "light") : "error");
      if (result.status === "updated") {
        setFeedback(to === "CONFIRMED" ? "Randevu onaylandı." : "Randevu reddedildi.");
        refresh();
      } else if (result.status === "INVALID_TRANSITION") {
        setFeedback("Bu randevu için karar artık geçerli değil. Liste yenilendi.");
        refresh();
      } else if (result.status === "NOT_FOUND") {
        setFeedback("Randevu bulunamadı. Liste yenilendi.");
        refresh();
      } else if (result.status === "UNAUTHORIZED") {
        setFeedback("Bu randevu için yetkiniz yok.");
      } else {
        setFeedback("İşlem gerçekleştirilemedi.");
      }
    });
  }

  if (data.status === "UNAUTHORIZED") return <main className="mx-auto w-full max-w-5xl px-4 py-10 sm:px-6"><h1 className="text-title">Yetkisiz erişim</h1></main>;
  const appointments = data.status === "ok" ? data.appointments : [];
  const loadError = data.status !== "ok" ? "Randevular yüklenemedi." : "";
  // Day and list show only the anchor date (data may still hold a wider range while reloading).
  const dayAppointments = appointments.filter((a) => dateInZone(a.startAt) === date);
  const busyBlocks = busyData.status === "ok" ? busyData.busy : [];
  const select = (id: string, trigger: HTMLElement) => { if (isBusyItemId(id)) return; sheetTrigger.current = trigger; setFeedback(""); setSelectedId(id); };
  const selected = selectedId ? appointments.find((a) => a.id === selectedId) ?? null : null;
  const customerOf = (a: (typeof appointments)[number]) => a.bookingContact?.displayName ?? a.customerName;
  const agendaItems = appointments.map((a) => ({ id: a.id, startAt: a.startAt, endAt: a.endAt, status: a.status, customer: customerOf(a), service: a.serviceName }));
  const movableOf = (a: (typeof appointments)[number]) => ({ id: a.id, startAt: a.startAt, endAt: a.endAt, title: customerOf(a), detail: a.serviceName });

  return <main className="min-h-screen bg-canvas">
    <CalendarHeader
      title="Takvim"
      view={view}
      onViewChange={(next) => { setSelectedId(null); setView(next); }}
      date={date}
      onDateChange={changeDate}
      marked={liveAppointmentDates(appointments)}
      disabled={busy}
      busy={loading}
      accessory={bell}
      menu={<OverflowMenu actions={[{ label: loading ? "Yükleniyor…" : "Yenile", onSelect: refresh, disabled: busy }]} />}
    />
    <CreateAppointmentDialog variant={createVariant} initialDate={date} onCreated={onCreated} trigger="fab" request={createRequest} />
    <div className="mx-auto max-w-5xl px-4 pb-28 pt-4 sm:px-6">
      {(feedback || loadError) && <p role="status" className={`${statusNote} mb-4`}>{feedback || loadError}</p>}
      <div aria-busy={stale} className={stale ? "opacity-60 transition-opacity duration-150" : undefined}>
      {view === "month" ? <><MonthView date={date} selected={date} items={appointments} closedDates={NO_CLOSURES} onOpenDay={changeDate} /><DayAgenda date={date} items={agendaItems} onSelect={select} onOpenDay={openDay} /></> :
        view === "week" ? <WeekView
          date={date}
          perStaffColors={false}
          items={[...appointments.map((a) => ({ id: a.id, staffId: "self", staffName: "", startAt: a.startAt, endAt: a.endAt, status: a.status, customer: customerOf(a), service: a.serviceName })), ...busyItems(busyBlocks, () => "self").map((b) => ({ ...b, staffId: "self", staffName: "" }))]}
          onSelect={select}
          onOpenDay={openDay}
        /> :
        view === "day" ? <DayTimeline
          date={date}
          rows={SELF_COLUMN}
          items={[...dayAppointments.map((a) => move.preview({ id: a.id, rowId: "self", startAt: a.startAt, endAt: a.endAt, status: a.status, customer: customerOf(a), service: a.serviceName })), ...busyItems(busyBlocks.filter((b) => dateInZone(b.startAt) === date), () => "self")]}
          onSelect={select}
          onCreateAt={(_rowId, minute) => setCreateRequest({ key: Date.now(), date, minute })}
          pendingId={move.pendingId}
          onMove={(id, deltaMinutes) => {
            const a = dayAppointments.find((candidate) => candidate.id === id);
            if (a) move.propose(movableOf(a), deltaMinutes);
          }}
        /> :
        <WeekAgenda date={date} items={agendaItems} onSelect={select} />}
      </div>
    </div>

    <AppointmentSheet
      open={selected !== null}
      title={selected ? `${formatDayLabel(selected.startAt)} · ${formatTimeRange(selected.startAt, selected.endAt)}` : ""}
      onClose={() => { setSelectedId(null); sheetTrigger.current?.focus(); }}
    >
      {selected && <div className="space-y-4">
        <span className={`${badgeBase} ${appointmentStatusBadge[selected.status] ?? "bg-surface-muted text-ink"}`}>{appointmentStatusLabel[selected.status] ?? selected.status}</span>
        <DetailList entries={[
          { label: "Müşteri", value: customerOf(selected) },
          { label: "Hizmet", value: selected.serviceName },
        ]} />
        <BookingContactSummary contact={selected.bookingContact} profile={{ displayName: customerOf(selected) }} />
        <WhatsAppMessageActions contact={selected.bookingContact} status={selected.status} startAt={selected.startAt} serviceName={selected.serviceName} nowMs={nowMs} />
        {feedback && <p role="status" className="text-subhead text-ink">{feedback}</p>}
        {(selected.status === "PENDING" || selected.status === "CONFIRMED") && <MoveStepButtons
          disabled={busy || move.saving}
          onStep={(deltaMinutes) => { const target = selected; setSelectedId(null); move.propose(movableOf(target), deltaMinutes); }}
        />}
        {selected.status === "PENDING" ? <div className="flex flex-col gap-2 sm:flex-row">
          <Button type="button" disabled={busy} onClick={() => decide(selected.id, "CONFIRMED")} variant="primary" className="sm:flex-1">Onayla</Button>
          <ConfirmButton label="Reddet" question="Talep reddedilsin mi?" detail="Bu işlem geri alınamaz. Müşteri bildirim izni verdiyse bilgilendirilir." confirmLabel="Evet, reddet" disabled={busy} onConfirm={() => decide(selected.id, "REJECTED")} className="sm:flex-1" />
        </div> : selected.status === "CONFIRMED" && nowMs !== null && new Date(selected.startAt).getTime() <= nowMs ? <div className="flex flex-col gap-2">
          <Button type="button" disabled={busy} onClick={() => complete(selected.id)} variant="primary">Tamamlandı</Button>
          <p className="text-footnote text-ink-muted">İptal işlemini işletme yöneticisi yapar.</p>
        </div> : <p className="text-subhead text-ink-muted">{selected.status === "CONFIRMED" ? "Randevu başlayınca tamamlandı olarak işaretleyebilirsiniz. İptal işlemini işletme yöneticisi yapar." : "Bu randevu için başka işlem yok."}</p>}
        <AppointmentDeleteButton actor="ASSIGNED_STAFF" status={selected.status} appointmentId={selected.id} summary={`${customerOf(selected)} · ${selected.serviceName}`} run={deleteStaffAppointment} onDeleted={afterDelete} disabled={busy} className="w-full sm:w-auto" />
      </div>}
    </AppointmentSheet>
    {move.sheet}
  </main>;
}
