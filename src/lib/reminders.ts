import type { EventReminder } from "./types";

const DAY_MS = 86_400_000;

/** "2026-11-29": the day of an instant on the clocks of a time zone (this device's when none is given). */
export const dayOf = (t: number, timeZone?: string) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(t);

/** The day after a day ("2026-11-30" → "2026-12-01"). */
const dayAfter = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * The line under the title of a reminder: « Dans 10 min · 14:00 – 15:00 · Studio, Rue du Rhône 12 »,
 * « Maintenant · 14:00 – 15:00 · Visio », « Demain · 09:00 – 10:00 », « Aujourd'hui · toute la journée ».
 * Written once for both: the server says it on Zurich's clocks (the iPhone's notification), the
 * open app on the clock of its device.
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
