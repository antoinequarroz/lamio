"use client";

import { CalendarClock } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { toast } from "sonner";
import { bringToFront } from "@/lib/native";
import { deviceNotify } from "@/lib/notifications";
import { useApp } from "@/lib/store";
import type { EventReminder } from "@/lib/types";

const DAY_MS = 86_400_000;

/** How long the toast stays: long enough to be seen coming back to the screen, gone before the next one. */
const TOAST_MS = 30_000;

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

/** The calendar on the event's day (as this device sees it), on this event. */
export const reminderPath = (r: EventReminder) => `/calendar?d=${r.allDay ? r.start : dayOf(Date.parse(r.start))}&e=${encodeURIComponent(r.key)}`;

/**
 * Tells me that an event of the calendar is about to start, wherever I am in the app: a toast, and
 * a notification of the device when Lamio is not in front. The server decides when (see
 * server/reminders.ts) and sends it once; the iPhone gets a push of its own.
 */
export function ReminderNotifier() {
  const router = useRouter();
  const { listen, joinCall } = useApp();

  useEffect(
    () =>
      listen((event) => {
        if (event.type !== "reminder") return;
        const r = event.reminder;
        const room = r.room;
        // One per occurrence at a given start, as on the server: two tabs, or the same reminder heard twice, show one.
        const id = `reminder:${r.key}@${r.start}`;
        const line = reminderLine(r, Date.now());
        // An event with a video room opens Lamio's own call screen; the others, the calendar on the event.
        const open = room ? () => void joinCall({ slug: room, title: r.title, video: true }, { eventAt: r.start }) : () => router.push(reminderPath(r));
        // On a phone it comes down from the top, like a notification: at the bottom it would cover the tab bar for half a minute.
        const position = window.matchMedia("(max-width: 767px)").matches ? "top-center" : undefined;
        toast(r.title, { id, description: line, icon: <CalendarClock className="size-4" />, duration: TOAST_MS, position, action: { label: room ? "Rejoindre" : "Voir", onClick: open } });
        if (document.hidden || !document.hasFocus()) {
          deviceNotify(r.title, line, id, () => {
            bringToFront();
            toast.dismiss(id);
            open();
          });
        }
      }),
    [listen, joinCall, router],
  );
  return null;
}
