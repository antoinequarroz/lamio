"use client";

import { CalendarClock } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { bringToFront } from "@/lib/native";
import { deviceNotify } from "@/lib/notifications";
import { useApp } from "@/lib/store";
import type { EventReminder } from "@/lib/types";

const DAY_MS = 86_400_000;

/** How long the toast stays: long enough to be seen coming back to the screen, gone before the next one. */
const TOAST_MS = 30_000;

/** How long after its start an event is still worth a reminder (as "à l'heure" on the server). */
const LATE_MS = 2 * 60_000;

/** "2026-11-29": the day of an instant on the clocks of a time zone (this device's when none is given). */
const dayOf = (t: number, timeZone?: string) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(t);
const dayAfter = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * The line under the title: « Dans 10 min · 14:00 – 15:00 · Studio, Rue du Rhône 12 »,
 * « Maintenant · 14:00 – 15:00 · Visio », « Demain · 09:00 – 10:00 », « Aujourd'hui · toute la journée ».
 * The same line as the iPhone's notification (reminderBody in server/reminders.ts, written for
 * Zurich), on this device's own clock: change the two together.
 */
export function reminderLine(r: EventReminder, now: number, timeZone?: string): string {
  const parts: string[] = [];
  if (r.allDay) {
    const days = Math.round((Date.parse(r.end) - Date.parse(r.start)) / DAY_MS);
    // Dates have no time zone: read and written as UTC days. The end is excluded.
    parts.push("Aujourd'hui", days > 1 ? `jusqu'au ${new Date(Date.parse(r.end) - DAY_MS).toLocaleDateString("fr-CH", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" })}` : "toute la journée");
  } else {
    const start = Date.parse(r.start);
    const end = Date.parse(r.end);
    const time = (t: number) => new Date(t).toLocaleTimeString("fr-CH", { hour: "2-digit", minute: "2-digit", timeZone });
    const today = dayOf(now, timeZone);
    const day = dayOf(start, timeZone);
    const m = r.minutes;
    if (m <= 0) parts.push("Maintenant");
    else if (m < 60) parts.push(`Dans ${m} min`);
    else if (m <= 120 || day === today) parts.push(`Dans ${Math.floor(m / 60)} h${m % 60 ? ` ${String(m % 60).padStart(2, "0")}` : ""}`);
    else if (day === dayAfter(today)) parts.push("Demain");
    else parts.push(capital(new Date(start).toLocaleDateString("fr-CH", { weekday: "long", day: "numeric", month: "long", timeZone })));
    // An event that runs over several days says on which day it ends.
    parts.push(end === start ? time(start) : end - start <= DAY_MS ? `${time(start)} – ${time(end)}` : `${time(start)} – ${new Date(end).toLocaleDateString("fr-CH", { day: "numeric", month: "short", timeZone })} ${time(end)}`);
  }
  if (r.location) parts.push(r.location);
  if (r.room) parts.push("Visio");
  return parts.join(" · ");
}

/** Until when a reminder is still true: a little after the start, or the end of the day (on this device) of an event that lasts the whole day. */
function lastMoment(r: EventReminder): number {
  if (!r.allDay) return Date.parse(r.start) + LATE_MS;
  const [year, month, day] = r.start.split("-").map(Number);
  return new Date(year, month - 1, day + 1).getTime();
}

/** The reminder as it reads later than it was sent: with the minutes really left. */
const later = (r: EventReminder, now: number): EventReminder => (r.allDay ? r : { ...r, minutes: Math.max(0, Math.min(r.minutes, Math.ceil((Date.parse(r.start) - now) / 60_000))) });

/** The calendar on the event's day (as this device sees it), on this event. */
export const reminderPath = (r: EventReminder) => `/calendar?d=${r.allDay ? r.start : dayOf(Date.parse(r.start))}&e=${encodeURIComponent(r.key)}`;

/**
 * Tells me that an event of the calendar is about to start, wherever I am in the app: a toast, and
 * a notification of the device when Lamio is not in front. The server decides when (see
 * server/reminders.ts) and sends it once; the iPhone gets a push of its own.
 */
export function ReminderNotifier() {
  const router = useRouter();
  const { listen, joinCall, calls } = useApp();
  /** The reminders on screen, and those heard while Lamio was hidden, which wait for me to come back: by toast id. */
  const live = useRef(new Map<string, EventReminder>());

  useEffect(() => {
    const reminders = live.current;
    // An event with a video room opens Lamio's own call screen (when calls are plugged in); the others, the calendar on the event.
    const open = (r: EventReminder) => {
      const room = calls ? r.room : null;
      if (room) void joinCall({ slug: room, title: r.title, video: true }, { eventAt: r.start });
      else router.push(reminderPath(r));
    };
    const gone = (id: string) => void reminders.delete(id);
    const show = (id: string, r: EventReminder) => {
      // On a phone it comes down from the top, like a notification: at the bottom it would cover the tab bar for half a minute.
      const position = window.matchMedia("(max-width: 767px)").matches ? "top-center" : undefined;
      const onClick = () => {
        gone(id);
        open(r);
      };
      const action = { label: calls && r.room ? "Rejoindre" : "Voir", onClick };
      toast(r.title, { id, description: reminderLine(r, Date.now()), icon: <CalendarClock className="size-4" />, duration: TOAST_MS, position, action, onDismiss: () => gone(id), onAutoClose: () => gone(id) });
    };

    const stop = listen((event) => {
      if (event.type !== "reminder") return;
      const r = event.reminder;
      // One per occurrence at a given start, as on the server: two tabs, or the same reminder heard twice, show one.
      const id = `reminder:${r.key}@${r.start}`;
      reminders.set(id, r);
      // A toast's time does not run while the page is hidden: shown now, it would still say « Dans 10 min »
      // when I come back hours later. It waits, and is shown then if it is still true.
      if (!document.hidden) show(id, r);
      if (document.hidden || !document.hasFocus()) {
        deviceNotify(r.title, reminderLine(r, Date.now()), id, () => {
          bringToFront();
          gone(id);
          toast.dismiss(id);
          open(r);
        });
      }
    });

    // Back in Lamio: what started meanwhile goes away, the rest says how long is really left.
    const onVisible = () => {
      if (document.hidden) return;
      const now = Date.now();
      for (const [id, r] of reminders) {
        if (now < lastMoment(r)) show(id, later(r, now));
        else {
          gone(id);
          toast.dismiss(id);
        }
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [listen, joinCall, router, calls]);
  return null;
}
