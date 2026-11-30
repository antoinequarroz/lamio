import type { CalendarEvent } from "./types";

/** Date arithmetic, layout and texts for the Calendrier tab. Everything is in the browser's local time. */

export type CalendarView = "day" | "week" | "month" | "list";

const DAY_MS = 86_400_000;
/** How many days the Liste view covers from its first day, and how far its arrows move. */
export const LIST_DAYS = 42;
const LIST_STEP = 28;

export const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

/** Same time, n days later (calendar days, so a change to summer time keeps midnight at midnight). */
export const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes());

/** The first day of the month, n months later. */
export const addMonths = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth() + n, 1);

/** The Monday of the week (weeks start on Monday, as in Switzerland). */
export function startOfWeek(d: Date) {
  const day = startOfDay(d);
  return addDays(day, -((day.getDay() + 6) % 7));
}

/** "2026-11-25" in local time: the key of a day, comparable with the dates of all-day events. */
export const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** "2026-11-25" read as a local day. Null when it is not a date (a link someone typed by hand). */
export function parseDay(key: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return dayKey(d) === key ? d : null;
}

export const sameDay = (a: Date, b: Date) => dayKey(a) === dayKey(b);

/** A time of that day, in minutes from midnight on the clock (so 9:00 is 9:00 even the day the hour changes). */
export const atMinutes = (day: Date, minutes: number) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, minutes);

/** The ISO week number: weeks start on Monday, week 1 is the one with the year's first Thursday. */
export function isoWeek(d: Date) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  // The Thursday of this week decides which year the week belongs to.
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  const first = Date.UTC(t.getUTCFullYear(), 0, 1);
  return Math.ceil(((t.getTime() - first) / DAY_MS + 1) / 7);
}

/** The six full weeks around a month: what the month grid and the mini month show. */
export function monthDays(anchor: Date): Date[] {
  const first = startOfWeek(new Date(anchor.getFullYear(), anchor.getMonth(), 1));
  return Array.from({ length: 42 }, (_, i) => addDays(first, i));
}

export const weekDays = (anchor: Date): Date[] => Array.from({ length: 7 }, (_, i) => addDays(startOfWeek(anchor), i));

/** The days shown by a view. A month shows six full weeks, the list runs six weeks from its first day. */
export function viewDays(view: CalendarView, anchor: Date): Date[] {
  if (view === "day") return [startOfDay(anchor)];
  if (view === "week") return weekDays(anchor);
  if (view === "list") return Array.from({ length: LIST_DAYS }, (_, i) => addDays(startOfDay(anchor), i));
  return monthDays(anchor);
}

export function viewRange(view: CalendarView, anchor: Date) {
  const days = viewDays(view, anchor);
  return { start: days[0], end: addDays(days[days.length - 1], 1) };
}

/**
 * The period to read from Alfred for a view. Day, week and month all read the six weeks of the
 * anchor's month, so changing view or day inside a month needs no new read; the list reads from the
 * Monday of its first day, so picking another day of that week does not either.
 */
export function loadRange(view: CalendarView, anchor: Date) {
  if (view !== "list") return viewRange("month", anchor);
  const start = startOfWeek(anchor);
  return { start, end: addDays(start, LIST_DAYS + 7) };
}

/** The anchor of the previous or next page of a view. */
export function shift(view: CalendarView, anchor: Date, step: -1 | 1) {
  if (view === "day") return addDays(anchor, step);
  if (view === "week") return addDays(anchor, 7 * step);
  if (view === "list") return addDays(anchor, LIST_STEP * step);
  return addMonths(anchor, step);
}

/** "mercredi 2 décembre 2026": a day in words. fr-CH puts a comma after the weekday when the year follows, and none without it; the interface says it one way, without. `year` false leaves the year out, `short` shortens the words ("mer. 2 déc. 2026"). */
export function dayTitle(day: Date, { year = true, short = false }: { year?: boolean; short?: boolean } = {}) {
  const length = short ? "short" : "long";
  return `${day.toLocaleDateString("fr-CH", { weekday: length })} ${day.toLocaleDateString("fr-CH", { day: "numeric", month: length, year: year ? "numeric" : undefined })}`;
}

/** "23 – 29 novembre 2026", "30 nov. – 6 déc. 2026", "28 déc. 2026 – 3 janv. 2027". `short`: "23 – 29 nov. 2026", "28 déc. – 3 janv. 2027". */
function rangeTitle(a: Date, b: Date, short: boolean) {
  const end = b.toLocaleDateString("fr-CH", { day: "numeric", month: "short", year: "numeric" });
  if (a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear()) return `${a.getDate()} – ${short ? end : b.toLocaleDateString("fr-CH", { day: "numeric", month: "long", year: "numeric" })}`;
  return `${a.toLocaleDateString("fr-CH", { day: "numeric", month: "short", year: short || a.getFullYear() === b.getFullYear() ? undefined : "numeric" })} – ${end}`;
}

/**
 * Title of the page: "novembre 2026", "23 – 29 novembre 2026", "mercredi 25 novembre 2026".
 * `short`: the same in fewer letters, for a narrow window ("nov. 2026", "23 – 29 nov. 2026", "mer. 25 nov. 2026").
 */
export function viewTitle(view: CalendarView, anchor: Date, short = false) {
  if (view === "month") return anchor.toLocaleDateString("fr-CH", { month: short ? "short" : "long", year: "numeric" });
  if (view === "day") return dayTitle(anchor, { short });
  const days = viewDays(view, anchor);
  return rangeTitle(days[0], days[days.length - 1], short);
}

/** Whether an event takes place (in part) on this day. One that ends at midnight is not on the day that begins then, except when it has no length: it is on the day it starts. */
export function onDay(e: CalendarEvent, day: Date) {
  if (e.allDay) {
    const key = dayKey(day);
    return e.start <= key && key < e.end;
  }
  const from = startOfDay(day).getTime();
  const to = addDays(startOfDay(day), 1).getTime();
  const start = Date.parse(e.start);
  return start < to && (Date.parse(e.end) > from || start >= from);
}

/** Sorted the way a day lists them: all-day first, then by start, the longest first. */
export function byStart(a: CalendarEvent, b: CalendarEvent) {
  if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
  const sa = a.allDay ? a.start : new Date(a.start).toISOString();
  const sb = b.allDay ? b.start : new Date(b.start).toISOString();
  if (sa !== sb) return sa < sb ? -1 : 1;
  return Date.parse(b.end) - Date.parse(a.end);
}

/** Whether an event is over: its end has passed, or its last day for an all-day event. */
export function isPast(e: CalendarEvent, now: Date) {
  return e.allDay ? e.end <= dayKey(now) : Date.parse(e.end) <= now.getTime();
}

/** `cluster`: which group of overlapping events of the day it belongs to (they share the width; `columns` is how many stand side by side in it). */
export type Placed = { event: CalendarEvent; top: number; height: number; column: number; columns: number; cluster: number };

/** Shortest block drawn, in minutes, so a ten-minute event stays readable. */
export const MIN_BLOCK_MIN = 20;

/**
 * Where the timed events of one day go in its column: top and height in minutes from midnight,
 * and side by side when they overlap (a cluster of overlapping events shares the width).
 * Minutes are read on the clock, so the day the hour changes an event at 10:00 still sits at 10:00.
 */
export function layoutDay(events: CalendarEvent[], day: Date): Placed[] {
  const from = startOfDay(day).getTime();
  const to = addDays(startOfDay(day), 1).getTime();
  const clock = (d: Date) => d.getHours() * 60 + d.getMinutes();
  const spans = events
    .filter((e) => !e.allDay && onDay(e, day))
    .map((event) => {
      const start = new Date(event.start);
      const end = new Date(event.end);
      const top = start.getTime() <= from ? 0 : clock(start);
      const bottom = end.getTime() >= to ? 24 * 60 : clock(end);
      const height = Math.max(bottom - top, MIN_BLOCK_MIN);
      return { event, top: Math.min(top, 24 * 60 - MIN_BLOCK_MIN), height, column: 0, columns: 1, cluster: 0 };
    })
    .sort((a, b) => a.top - b.top || b.height - a.height);

  let cluster: Placed[] = [];
  let clusterEnd = -1;
  let ends: number[] = [];
  let clusters = 0;
  const close = () => {
    for (const p of cluster) {
      p.columns = ends.length;
      p.cluster = clusters;
    }
    if (cluster.length) clusters++;
    cluster = [];
    ends = [];
  };
  for (const p of spans) {
    if (p.top >= clusterEnd) close();
    let column = ends.findIndex((end) => end <= p.top);
    if (column === -1) column = ends.push(0) - 1;
    ends[column] = p.top + p.height;
    p.column = column;
    cluster.push(p);
    clusterEnd = Math.max(clusterEnd, p.top + p.height);
  }
  close();
  return spans;
}

/** Whether an event is drawn as a bar over its days: all-day, or a timed one that lasts a day or more. */
export const spansDays = (e: CalendarEvent) => e.allDay || Date.parse(e.end) - Date.parse(e.start) >= DAY_MS;

/**
 * An event in a row of days (a week of the month, the all-day row of the week): the first column it
 * covers, how many, and its lane. `cutStart` / `cutEnd`: it began before the row or goes on after
 * it, so that end is drawn flat.
 */
export type Bar = { event: CalendarEvent; column: number; span: number; lane: number; cutStart: boolean; cutEnd: boolean };

/**
 * Lays the events of a row of consecutive days in lanes. An event that spans days (see spansDays)
 * is one bar over the columns it covers, cut at the row's edges; any other event takes one cell,
 * the day it starts. Bars go first (the earliest, then the longest), then the others in the order
 * of the day, each in the first lane that is free on all its columns: the order is stable from one
 * read to the next.
 */
export function layoutBars(events: CalendarEvent[], days: Date[]): Bar[] {
  const keys = days.map(dayKey);
  const bars: Bar[] = [];
  for (const event of events) {
    if (spansDays(event)) {
      const first = days.findIndex((d) => onDay(event, d));
      if (first === -1) continue;
      let last = first;
      while (last + 1 < days.length && onDay(event, days[last + 1])) last++;
      bars.push({ event, column: first, span: last - first + 1, lane: 0, cutStart: onDay(event, addDays(days[0], -1)), cutEnd: onDay(event, addDays(days[days.length - 1], 1)) });
    } else {
      const column = keys.indexOf(dayKey(new Date(event.start)));
      if (column !== -1) bars.push({ event, column, span: 1, lane: 0, cutStart: false, cutEnd: false });
    }
  }
  const whole = (b: Bar) => (spansDays(b.event) ? 0 : 1);
  bars.sort((a, b) => whole(a) - whole(b) || a.column - b.column || (whole(a) === 0 ? b.span - a.span : 0) || byStart(a.event, b.event) || a.event.title.localeCompare(b.event.title, "fr") || (a.event.key < b.event.key ? -1 : a.event.key > b.event.key ? 1 : 0));

  /** taken[lane][column] */
  const taken: boolean[][] = [];
  for (const bar of bars) {
    let lane = 0;
    const free = (l: number) => !taken[l] || taken[l].slice(bar.column, bar.column + bar.span).every((t) => !t);
    while (!free(lane)) lane++;
    taken[lane] ??= days.map(() => false);
    for (let c = bar.column; c < bar.column + bar.span; c++) taken[lane][c] = true;
    bar.lane = lane;
  }
  return bars;
}

export type AgendaDay = { day: Date; events: CalendarEvent[] };

/**
 * The agenda: the days that have events, from a day over n days, each with its events in the order
 * of the day. An event that lasts several days is listed on each of them.
 */
export function agenda(events: CalendarEvent[], from: Date, days: number): AgendaDay[] {
  const list: AgendaDay[] = [];
  for (let i = 0; i < days; i++) {
    const day = addDays(startOfDay(from), i);
    const those = events.filter((e) => onDay(e, day)).sort(byStart);
    if (those.length) list.push({ day, events: those });
  }
  return list;
}

/**
 * What comes next ("À venir"): the events that are not over, today and the following days, at most
 * `max` of them. An event that lasts several days is listed once, the first day it shows.
 */
export function upcoming(events: CalendarEvent[], now: Date, max = 6, days = 7): AgendaDay[] {
  const seen = new Set<string>();
  const list: AgendaDay[] = [];
  let left = max;
  for (const { day, events: those } of agenda(events, now, days)) {
    if (left <= 0) break;
    const next = those.filter((e) => !isPast(e, now) && !seen.has(e.key)).slice(0, left);
    for (const e of next) seen.add(e.key);
    left -= next.length;
    if (next.length) list.push({ day, events: next });
  }
  return list;
}

/** "Aujourd'hui", "Demain", or the weekday ("mercredi"): how a day close to now is named. */
export function nearDay(day: Date, today: Date) {
  if (sameDay(day, today)) return "Aujourd'hui";
  if (sameDay(day, addDays(startOfDay(today), 1))) return "Demain";
  return day.toLocaleDateString("fr-CH", { weekday: "long" });
}

/** A day's header in the list: "Aujourd'hui · lundi 30 novembre", "mardi 1 décembre" (with the year when it is another one). */
export function agendaTitle(day: Date, today: Date) {
  const date = dayTitle(day, { year: day.getFullYear() !== today.getFullYear() });
  const near = nearDay(day, today);
  return near === "Aujourd'hui" || near === "Demain" ? `${near} · ${date}` : date;
}

/** The time on the clock, "09:05". */
export const hhmm = (d: Date | string) => new Date(d).toLocaleTimeString("fr-CH", { hour: "2-digit", minute: "2-digit" });

/** "09:00 – 10:30", or "Toute la journée". */
export function timeLabel(e: CalendarEvent) {
  if (e.allDay) {
    const days = Math.round((Date.parse(e.end) - Date.parse(e.start)) / DAY_MS);
    return days > 1 ? `Toute la journée · ${days} jours` : "Toute la journée";
  }
  const start = new Date(e.start);
  const end = new Date(e.end);
  if (sameDay(start, end) || (end.getTime() - start.getTime() <= DAY_MS && end.getHours() === 0 && end.getMinutes() === 0)) return `${hhmm(e.start)} – ${hhmm(e.end)}`;
  return `${start.toLocaleDateString("fr-CH", { day: "numeric", month: "short" })} ${hhmm(e.start)} – ${end.toLocaleDateString("fr-CH", { day: "numeric", month: "short" })} ${hhmm(e.end)}`;
}

/** The day an event starts, as a local date (an all-day event carries a date, not an instant). */
export const startDay = (e: CalendarEvent) => (e.allDay ? (parseDay(e.start) ?? new Date(e.start)) : startOfDay(new Date(e.start)));

/** What a screen reader says for an event in a grid: "Dentiste, jeudi 3 décembre, 12:00 – 13:00". */
export function eventLabel(e: CalendarEvent) {
  return `${e.title}, ${dayTitle(startDay(e), { year: false })}, ${timeLabel(e)}`;
}

/** A link to one of Alfred's video rooms, as Alfred writes it in an event ("…/v/abcd-efgh-ijkl"). */
const ROOM_LINK = /https?:\/\/[^\s<>"']+\/v\/([a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4})(?![a-z0-9-])/g;

/**
 * The video room of an event: the link Alfred (or Lamio's "Ajouter une visio") wrote in its place
 * or its notes. Only a room of this Alfred counts (`alfredUrl`): a look-alike link to another site
 * stays a plain link.
 */
export function videoRoom(e: Pick<CalendarEvent, "location" | "description">, alfredUrl: string): { url: string; slug: string } | null {
  const home = alfredUrl.replace(/\/+$/, "");
  if (!home) return null;
  for (const m of `${e.location}\n${e.description}`.matchAll(ROOM_LINK)) {
    if (m[0] === `${home}/v/${m[1]}`) return { url: m[0], slug: m[1] };
  }
  return null;
}

type Texts = Pick<CalendarEvent, "location" | "description">;

/** This exact room link in a text, and not the start of a longer one. */
const linkIn = (url: string, flags = "g") => new RegExp(`${url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9-])`, flags);
/** The line Alfred appends to the notes of an event that already has a place: "Visio : <lien>". */
const visioLine = (url: string) => new RegExp(`^[ \\t]*Visio[ \\t]*:[ \\t]*${linkIn(url, "").source}[ \\t]*$`, "i");

/**
 * The place and the notes of an event as a person reads them, and its room apart: the room link is
 * taken out of the place, and its line "Visio : <lien>" out of the notes (a button says it instead).
 */
export function splitRoom(e: Texts, alfredUrl: string): { location: string; description: string; room: { url: string; slug: string } | null } {
  const room = videoRoom(e, alfredUrl);
  if (!room) return { location: e.location, description: e.description, room: null };
  const location = linkIn(room.url).test(e.location) ? e.location.replace(linkIn(room.url), " ").replace(/\s+/g, " ").trim() : e.location;
  const lines = e.description.split("\n");
  const kept = lines.filter((line) => !visioLine(room.url).test(line.replace(/\r$/, "")));
  const description = kept.length === lines.length ? e.description : kept.join("\n").replace(/\s+$/, "");
  return { location, description, room };
}

/**
 * The place and the notes to save, from what the form shows (`shown`, with the link of the room the
 * event must carry, or null). `before`: the event as it was read, when editing one.
 *
 * A field nobody touched goes back as it came, so an event opened and saved as is keeps its place
 * and notes byte for byte. When the room was added, or lost the field it sat in, it is written the
 * way Alfred's own form does: in the place when the place is empty, otherwise as a last line
 * "Visio : <lien>" of the notes. Removing it takes its link out of both.
 */
export function joinRoom(shown: { location: string; description: string; room: string | null }, before: Texts | null, alfredUrl: string): Texts {
  const was = before ? splitRoom(before, alfredUrl) : null;
  const location = before && was && shown.location === was.location ? before.location : shown.location;
  const description = before && was && shown.description === was.description ? before.description : shown.description;
  if ((videoRoom({ location, description }, alfredUrl)?.url ?? null) === shown.room) return { location, description };

  // Start again from the plain texts, without the old link wherever it was written.
  const old = was?.room ? linkIn(was.room.url) : null;
  const plain = { location: shown.location, description: old ? shown.description.replace(old, "").replace(/\s+$/, "") : shown.description };
  if (!shown.room) return plain;
  if (!plain.location.trim()) return { location: shown.room, description: plain.description };
  const notes = plain.description.replace(/\s+$/, "");
  return { location: plain.location, description: notes ? `${notes}\nVisio : ${shown.room}` : `Visio : ${shown.room}` };
}

/**
 * The notes of an appointment taken online, without the lines that only repeat who booked it
 * ("Nom : Camille Rey", "E-mail : …", "Téléphone : …", as Alfred writes them): the details show the
 * person in a block of their own. Whatever else the notes say stays ("Message : …").
 */
export function bookingNotes(description: string, booking: { name: string; email: string; phone: string } | undefined) {
  if (!booking) return description;
  const flat = (v: string) => v.replace(/\s+/g, " ").trim().toLowerCase();
  const said = new Set([booking.name, booking.email, booking.phone].map(flat).filter(Boolean));
  const lines = description.split("\n");
  const kept = lines.filter((line) => {
    const m = /^[^:\n]{1,24}:(.*)$/.exec(line);
    return !(m && said.has(flat(m[1])));
  });
  return kept.length === lines.length ? description : kept.join("\n").trim();
}

/** A place in a few words for a block of the grid: the site's name when the place is only a link. */
export function placeLabel(location: string) {
  const text = location.trim();
  if (!/^https?:\/\/\S+$/.test(text)) return text;
  try {
    return new URL(text).host.replace(/^www\./, "");
  } catch {
    return text;
  }
}

/**
 * A text cut into plain parts and links (http and https only), to draw the links as links. The
 * punctuation that ends a sentence after a link stays out of it.
 */
export function linkParts(text: string): { text: string; href?: string }[] {
  const parts: { text: string; href?: string }[] = [];
  let at = 0;
  for (const m of text.matchAll(/https?:\/\/[^\s<>"']+/g)) {
    const href = m[0].replace(/[.,;:!?)\]]+$/, "");
    if (m.index > at) parts.push({ text: text.slice(at, m.index) });
    parts.push({ text: href, href });
    at = m.index + href.length;
  }
  if (at < text.length) parts.push({ text: text.slice(at) });
  return parts;
}
