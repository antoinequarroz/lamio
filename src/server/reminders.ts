import "server-only";
import { createHash } from "node:crypto";
import { videoRoom } from "@/lib/calendar";
import type { CalendarEvent, EventReminder, ReminderPrefs, ServerEvent } from "@/lib/types";
import { alfredConfig, readCalendar } from "./alfred";
import { db, listUsers, mayOpenModule } from "./db";
import { publish } from "./events";
import { pushAlert, type PushAlert } from "./push/alert";

/*
 * Reminders before an event of the calendar, like a calendar app: a little before it starts, the
 * person is told in the open app (a live event, see components/calendar/reminder-notifier.tsx) and
 * on their iPhones (a push).
 *
 * Lamio keeps no event. A pass every 30 seconds reads Alfred once for everybody, decides who is due
 * what (dueReminders, a pure function), and only remembers which reminders it sent, so that nobody
 * is told twice: not by two passes, not after a restart.
 */

const ZONE = "Europe/Zurich";
const MIN_MS = 60_000;
const DAY_MS = 86_400_000;
const TICK_MS = 30_000;
/** "À l'heure": how long after the start the event is still announced (a pass may come a little late). */
const ON_TIME_MS = 2 * MIN_MS;
/** All-day events are announced in the morning of their first day, from 8:00 to noon in Zurich. */
const MORNING = { from: 8, until: 12 };
/** A delay replaced sooner than this was only passed through in the menu. */
const SETTLE_MS = MIN_MS;
/** How long a sent reminder is remembered. Must stay longer than the longest lead (a day). */
export const FORGET_MS = 7 * DAY_MS;

// ---- My choices

/** Minutes before a timed event (0: when it starts, 1440: the day before). */
export const LEADS = [0, 5, 10, 15, 30, 60, 120, 1440];

/** For someone who never chose: ten minutes before, like most calendars. */
const USUAL_LEAD = 10;
export const DEFAULT_PREFS: ReminderPrefs = { lead: USUAL_LEAD, allDay: false, muted: [] };

/** The choices sent by the menu, checked. Null when they are not acceptable. */
export function parsePrefs(value: unknown): ReminderPrefs | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { lead, allDay, muted } = value as Record<string, unknown>;
  if (lead !== null && !(typeof lead === "number" && LEADS.includes(lead))) return null;
  if (typeof allDay !== "boolean") return null;
  if (!Array.isArray(muted) || muted.length > 100 || !muted.every((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 200)) return null;
  return { lead: lead as number | null, allDay, muted: [...new Set(muted)] };
}

/**
 * My choices as the pass reads them, with what it takes to change the delay without surprise:
 * `since`, when the delay was chosen (0: always had it), and `before`, the delay it replaced.
 * An event already inside a longer delay when I choose it keeps the one I had (see dueWindow).
 */
export type Choice = ReminderPrefs & { since?: number; before?: number | null };

type PrefsRow = { user_id: string; lead: number | null; all_day: number; muted: string; lead_since: string | null; lead_before: number | null };

function fromRow(r: PrefsRow | undefined): ReminderPrefs {
  if (!r) return { ...DEFAULT_PREFS, muted: [] };
  let muted: unknown = [];
  try {
    muted = JSON.parse(r.muted);
  } catch {}
  return {
    lead: r.lead === null ? null : LEADS.includes(r.lead) ? r.lead : DEFAULT_PREFS.lead,
    allDay: !!r.all_day,
    muted: Array.isArray(muted) ? muted.filter((id): id is string => typeof id === "string") : [],
  };
}

const choiceOf = (r: PrefsRow | undefined): Choice => ({ ...fromRow(r), since: (r?.lead_since && Date.parse(r.lead_since)) || 0, before: r?.lead_before ?? null });

const rowOf = (userId: string) => db().prepare("select * from calendar_prefs where user_id = ?").get(userId) as PrefsRow | undefined;

export const getPrefs = (userId: string) => fromRow(rowOf(userId));

/**
 * The delay left to the events already inside the one chosen at `now`: the delay being replaced
 * (`old`), unless the one before it still is what those events wait for.
 */
export function leadBefore(old: Choice, now: number): number {
  const { lead, since = 0, before = null } = old;
  // After "Jamais" nothing was told: the usual ten minutes, or the shorter delay I had.
  if (lead === null) return Math.min(before ?? USUAL_LEAD, USUAL_LEAD);
  // A choice that lasted a moment never counted (the menu saves each one I go through).
  if (before !== null && now - since < SETTLE_MS) return before;
  // A longer delay replaced before its own length has passed: events inside it still wait on the one before.
  return before !== null && before < lead && now < since + lead * MIN_MS ? before : lead;
}

export function setPrefs(userId: string, prefs: ReminderPrefs, now = Date.now()): ReminderPrefs {
  const row = rowOf(userId);
  const old = choiceOf(row);
  // Only a change of the delay is remembered: the switches of the menu leave it as it was chosen.
  const same = old.lead === prefs.lead;
  db()
    .prepare("insert into calendar_prefs (user_id, lead, all_day, muted, updated_at, lead_since, lead_before) values (?, ?, ?, ?, ?, ?, ?) on conflict (user_id) do update set lead = excluded.lead, all_day = excluded.all_day, muted = excluded.muted, updated_at = excluded.updated_at, lead_since = excluded.lead_since, lead_before = excluded.lead_before")
    .run(userId, prefs.lead, prefs.allDay ? 1 : 0, JSON.stringify(prefs.muted), new Date(now).toISOString(), same ? (row?.lead_since ?? null) : new Date(now).toISOString(), same ? (row?.lead_before ?? null) : leadBefore(old, now));
  return getPrefs(userId);
}

/** Who gets reminders: the people who may see the calendar and did not choose "Jamais". */
export function wanting(): { userId: string; prefs: Choice }[] {
  const rows = new Map((db().prepare("select * from calendar_prefs").all() as PrefsRow[]).map((r) => [r.user_id, r]));
  return listUsers()
    .filter((u) => mayOpenModule("agenda", u))
    .map((u) => ({ userId: u.id, prefs: choiceOf(rows.get(u.id)) }))
    .filter((p) => p.prefs.lead !== null);
}

// ---- When a reminder is due

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T/;
/** A day that exists: "2026-11-31" (read as 1 December) and "2026-13-45" (read as nothing) do not. */
function validDay(day: string) {
  if (!DATE.test(day)) return false;
  const t = Date.parse(`${day}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === day;
}

/** "2026-11-29": the day of an instant on the clocks of a time zone. */
const dayOf = (t: number, timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(t);

/** The day after a day ("2026-11-30" → "2026-12-01"). */
const dayAfter = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);

const zurichClock = new Intl.DateTimeFormat("en-US", { timeZone: ZONE, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" });

/** The instant at which Zurich's clocks show this hour of this day (an hour of the morning: the clocks change at night). */
export function zurichTime(day: string, hour: number): number {
  const guess = Date.parse(`${day}T${String(hour).padStart(2, "0")}:00:00Z`);
  // What Zurich's clocks show at `guess`, read as if it were UTC: the difference is Zurich's offset.
  const p = Object.fromEntries(zurichClock.formatToParts(guess).map((x) => [x.type, Number(x.value)]));
  return guess - (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - guess);
}

/**
 * One reminder per person and per occurrence at a given start: an event moved to another time is
 * announced again, the same instant written another way is not.
 */
export const sentKey = (e: Pick<CalendarEvent, "key" | "start" | "allDay">) => `${e.key}@${e.allDay ? e.start : new Date(e.start).toISOString()}`;

/**
 * When the reminder of an event may be sent to someone: from `from`, and no later than `until`
 * (excluded). Null when the event gets none: reminders off, a muted calendar, an event Alfred
 * returned without a valid start or that ends before it starts.
 *
 *  - a timed event, lead L > 0: from L minutes before the start, until the start. An event created
 *    five minutes before it starts is announced at once; one that already started never is (the
 *    server was down: too late to be useful);
 *  - "à l'heure" (L = 0): from the start, for two minutes;
 *  - an all-day event, when asked: the morning of its first day, in Zurich.
 *
 * A delay counts for the events whose moment was still to come when it was chosen. An event that
 * was already inside it keeps the shorter delay I had before: told at once, "La veille" tried in
 * the menu would announce the whole day ahead, and nothing would be left to say at the delay I go
 * back to; never told, I would miss the event that starts in an hour.
 */
export function dueWindow(e: CalendarEvent, prefs: Choice): { from: number; until: number } | null {
  if (prefs.lead === null || prefs.muted.includes(e.calendarId)) return null;
  if (e.allDay) {
    if (!prefs.allDay || !validDay(e.start) || !validDay(e.end) || e.end < e.start) return null;
    return { from: zurichTime(e.start, MORNING.from), until: zurichTime(e.start, MORNING.until) };
  }
  if (!INSTANT.test(e.start) || !INSTANT.test(e.end)) return null;
  const start = Date.parse(e.start);
  const end = Date.parse(e.end);
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return null;
  const { before = null, since = 0 } = prefs;
  const lead = before !== null && before < prefs.lead && start - prefs.lead * MIN_MS < since ? before : prefs.lead;
  return lead === 0 ? { from: start, until: start + ON_TIME_MS } : { from: start - lead * MIN_MS, until: start };
}

export type Due = {
  event: CalendarEvent;
  /** What is remembered once it is sent (sentKey). */
  key: string;
  /** Whole minutes left before the start, rounded up. 0: it starts now (or lasts the whole day). */
  minutes: number;
};

/**
 * The reminders to send to one person now: a pure function of what Alfred returned, the person's
 * choices, the time and what was already sent to them.
 */
export function dueReminders(events: CalendarEvent[], prefs: Choice, now: number, sent: ReadonlySet<string>): Due[] {
  const due: Due[] = [];
  for (const event of events) {
    const window = dueWindow(event, prefs);
    if (!window || now < window.from || now >= window.until) continue;
    const key = sentKey(event);
    // The second test: Alfred returning the same occurrence twice.
    if (sent.has(key) || due.some((d) => d.key === key)) continue;
    due.push({ event, key, minutes: event.allDay ? 0 : Math.max(0, Math.ceil((Date.parse(event.start) - now) / MIN_MS)) });
  }
  return due;
}

/** The first instant after `now`, and no later than `before`, at which a reminder becomes due for one of these people. */
export function nextDue(events: CalendarEvent[], people: Choice[], now: number, before: number): number | null {
  let next: number | null = null;
  for (const prefs of people) {
    for (const event of events) {
      const from = dueWindow(event, prefs)?.from;
      if (from !== undefined && from > now && from <= before && (next === null || from < next)) next = from;
    }
  }
  return next;
}

/**
 * The period to read in Alfred for these people at this time: the smallest that holds every event
 * a reminder may be due for before the next pass. An all-day event of today is in any period that
 * holds now.
 */
export function readWindow(people: ReminderPrefs[], now: number): { start: number; end: number } {
  const longest = Math.max(0, ...people.map((p) => p.lead ?? 0));
  return { start: now - ON_TIME_MS, end: now + longest * MIN_MS + TICK_MS + 5_000 };
}

// ---- What is said

/** A link to a video room, whoever hosts it: never shown as a place. */
const ROOM_LINKS = /https?:\/\/[^\s<>"']+\/v\/[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}(?![a-z0-9-])/g;

/** The place of an event as a notification prints it: one short line, without the link of a video room. */
export function placeOf(location: string): string {
  const place = location
    .replace(ROOM_LINKS, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s,;:·|–-]+|[\s,;:·|–-]+$/g, "");
  return place.length > 80 ? `${place.slice(0, 79)}…` : place;
}

/** What is sent to the person: the event, how long is left, and its video room if it has one. */
export function toReminder(e: CalendarEvent, minutes: number, alfredUrl: string): EventReminder {
  const room = videoRoom(e, alfredUrl)?.slug ?? null;
  const place = placeOf(e.location);
  // "Visio" typed as the place of an event that has a room would be said twice.
  return { key: e.key, id: e.id, calendarId: e.calendarId, title: e.title, start: e.start, end: e.end, allDay: e.allDay, location: room && /^visio$/i.test(place) ? "" : place, minutes, room };
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * The line under the title: « Dans 10 min · 14:00 – 15:00 · Studio, Rue du Rhône 12 »,
 * « Maintenant · 14:00 – 15:00 · Visio », « Demain · 09:00 – 10:00 », « Aujourd'hui · toute la journée ».
 * The server writes it for Zurich (the push); the open app writes the same line on its own clock
 * (reminderLine in components/calendar/reminder-notifier.tsx: change the two together).
 */
export function reminderBody(r: EventReminder, now: number, timeZone = ZONE): string {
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

/**
 * Where the notification opens the app: the calendar on the event's day (in Zurich), on this event.
 * The iPhone app only opens what looks like a page of Lamio (PAGE in lib/native.ts: a few
 * characters, 300 at most), so the event is left out when its key would not pass: the day still opens.
 */
export function reminderUrl(r: EventReminder): string {
  const day = `/calendar?d=${r.allDay ? r.start : dayOf(Date.parse(r.start), ZONE)}`;
  const url = `${day}&e=${encodeURIComponent(r.key).replace(/[!*'()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
  return url.length <= 300 ? url : day;
}

/** The push for the iPhones. `key` (sentKey) gives its id: a later copy would replace it, never add to it. */
export function reminderAlert(r: EventReminder, key: string, now: number): PushAlert {
  return {
    // APNs takes 64 bytes at most, an event's key can be longer.
    id: `rappel-${createHash("sha256").update(key).digest("hex").slice(0, 32)}`,
    title: r.title,
    body: reminderBody(r, now),
    url: reminderUrl(r),
    thread: "calendar",
    urgent: true,
    // A phone that was off is not told about an event long after it started.
    expiresAt: r.allDay ? zurichTime(r.start, MORNING.until) : Date.parse(r.start) + 5 * MIN_MS,
  };
}

// ---- What was sent

const sentTo = (userId: string) => new Set((db().prepare("select key from calendar_reminded where user_id = ?").all(userId) as { key: string }[]).map((r) => r.key));

/** Written before anything is sent, and only once: of two passes that see the same reminder, one sends it. */
export const claim = (userId: string, key: string, now: number) => db().prepare("insert or ignore into calendar_reminded (user_id, key, sent_at) values (?, ?, ?)").run(userId, key, new Date(now).toISOString()).changes === 1;

const forget = (now: number) => db().prepare("delete from calendar_reminded where sent_at < ?").run(new Date(now - FORGET_MS).toISOString());

// ---- The pass

export type Deps = {
  /** Alfred's address when the calendar is plugged in, null otherwise. */
  alfredUrl: () => string | null;
  read: (start: Date, end: Date) => Promise<{ events: CalendarEvent[] }>;
  publish: (event: ServerEvent, audience: string[]) => void;
  push: (userIds: string[], alert: PushAlert) => Promise<unknown>;
  clock: () => number;
  /** Runs something a little later (a reminder that falls due between two passes). */
  later: (run: () => void, ms: number) => void;
};

const defaults: Deps = {
  alfredUrl: () => alfredConfig()?.url ?? null,
  read: (start, end) => readCalendar(start, end),
  publish,
  push: (userIds, alert) => pushAlert(userIds, alert),
  clock: () => Date.now(),
  later: (run, ms) => void setTimeout(run, ms).unref?.(),
};

/** Sends what is due now among these events. Returns the people it read the choices of. */
function announce(events: CalendarEvent[], alfredUrl: string, deps: Deps): Choice[] {
  const people = wanting();
  const now = deps.clock();
  for (const { userId, prefs } of people) {
    let due: Due[] = [];
    try {
      due = dueReminders(events, prefs, now, sentTo(userId));
    } catch {}
    for (const { event, key, minutes } of due) {
      // An event that cannot be told, or a send that fails, never silences the ones after it.
      try {
        const reminder = toReminder(event, minutes, alfredUrl);
        const alert = reminderAlert(reminder, key, now);
        if (!claim(userId, key, now)) continue;
        deps.publish({ type: "reminder", reminder }, [userId]);
        void deps.push([userId], alert).catch(() => {});
      } catch {}
    }
  }
  return people.map((p) => p.prefs);
}

/**
 * One pass: reads Alfred once for everybody and sends what is due. Nothing is read when the
 * calendar is not plugged in or nobody wants reminders. Never throws: Alfred out of reach is
 * tried again at the next pass, and a reminder is due until its event starts.
 */
export async function tick(deps: Deps = defaults): Promise<void> {
  try {
    const alfredUrl = deps.alfredUrl();
    if (alfredUrl === null) return;
    const asked = wanting().map((p) => p.prefs);
    if (!asked.length) return;
    const started = deps.clock();
    forget(started);
    const { start, end } = readWindow(asked, started);
    const { events } = await deps.read(new Date(start), new Date(end));
    // What falls due before the next pass is sent on time, from the same reading of Alfred.
    const follow = (people: Choice[]) => {
      const now = deps.clock();
      const next = nextDue(events, people, now, started + TICK_MS);
      if (next === null) return;
      deps.later(() => {
        try {
          follow(announce(events, alfredUrl, deps));
        } catch {}
      }, Math.max(1, next - now));
    };
    follow(announce(events, alfredUrl, deps));
  } catch {}
}

const globalForReminders = globalThis as unknown as { __calendarReminders?: ReturnType<typeof setInterval> };

/** Started once with the server (instrumentation.ts). The timer survives hot reloads. */
export function startReminders() {
  if (globalForReminders.__calendarReminders) return;
  globalForReminders.__calendarReminders = setInterval(() => void tick(), TICK_MS);
  globalForReminders.__calendarReminders.unref?.();
  setTimeout(() => void tick(), 5000).unref?.();
}
