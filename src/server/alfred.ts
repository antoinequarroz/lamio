import "server-only";
import { videoRoom } from "@/lib/calendar";
import type { CalendarBooking, CalendarData, CalendarEvent, CalendarSource, EventInput, RepeatRule } from "@/lib/types";
import { callName } from "@/lib/utils";

/**
 * The calendar of Alfred, shown inside Lamio without copying it.
 *
 * Alfred stays its own product: it keeps the events and exposes them through its read API
 * (/api/v1, see docs/API.md in the Alfred repository). Lamio's server reads that API with an
 * access token created in Alfred (Réglages › Accès à l'agenda) and hands the result to the
 * Calendrier tab. The browser never talks to Alfred and never sees the token.
 *
 *   ALFRED_URL        public address of Alfred (also used for the "Ouvrir dans Alfred" links)
 *   ALFRED_API_TOKEN  an access token of Alfred: "alfw_…" (read and write, the Calendrier tab
 *                     creates and edits events) or "alf_…" (read only)
 *   ALFRED_API_URL    optional: where Lamio's server reaches Alfred, when it is not ALFRED_URL
 *                     (for instance http://alfred:3200 on the same Docker network)
 */

const TIMEOUT_MS = 8_000;

const cleanUrl = (value: string | undefined) => (value && /^https?:\/\//.test(value) ? value.replace(/\/+$/, "") : undefined);

export function alfredConfig(env: Record<string, string | undefined> = process.env) {
  const url = cleanUrl(env.ALFRED_URL);
  const token = env.ALFRED_API_TOKEN?.trim();
  if (!url || !token || !/^alfw?_[A-Za-z0-9_-]{20,200}$/.test(token)) return null;
  return { url, apiUrl: cleanUrl(env.ALFRED_API_URL) ?? url, token, writable: token.startsWith("alfw_") };
}

export const calendarConfigured = (env: Record<string, string | undefined> = process.env) => alfredConfig(env) !== null;

export class AlfredError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

type Fetcher = typeof fetch;

async function call<T>(path: string, fetcher: Fetcher, env: Record<string, string | undefined>, method = "GET", body?: unknown): Promise<T> {
  const config = alfredConfig(env);
  if (!config) throw new AlfredError("Le calendrier n'est pas branché", 503);
  let res: Response;
  try {
    res = await fetcher(config.apiUrl + path, {
      method,
      headers: { Authorization: `Bearer ${config.token}`, Accept: "application/json", "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new AlfredError("Alfred ne répond pas pour l'instant", 502);
  }
  if (res.status === 401) throw new AlfredError("Alfred refuse le jeton d'accès : crée-en un nouveau dans Alfred, Réglages › Accès à l'agenda", 502);
  const data = (await res.json().catch(() => null)) as T | { error?: string } | null;
  if (res.status === 405) throw new AlfredError("Le jeton d'Alfred ne permet que la lecture : crée un jeton « API en lecture et écriture » dans Alfred", 403);
  if (!res.ok) {
    const error = data && typeof data === "object" && "error" in data && typeof data.error === "string" ? data.error : `Alfred a répondu ${res.status}`;
    // Alfred's own refusals (bad input, read-only calendar, unknown event, conflict with iCloud) are passed on as they are.
    throw new AlfredError(error, [400, 403, 404, 409].includes(res.status) ? res.status : 502);
  }
  // Every answer of Alfred's API is an object or a list: anything else (an empty answer, the page of a proxy in front of it) is not Alfred speaking.
  if (data === null || typeof data !== "object") throw new AlfredError("Réponse d'Alfred illisible", 502);
  return data as T;
}

type RawCalendar = { id: string; name: string; color: string; source: string; visible: boolean; readOnly: boolean };
type RawEvent = {
  id: string;
  repeat?: string;
  occurrenceId: string | null;
  calendarId: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location: string;
  description: string;
  recurring: boolean;
};

/** A booking of Alfred (GET /api/v1/bookings): only what the Calendrier tab shows of it. */
type RawBooking = { status?: unknown; typeName?: unknown; name?: unknown; email?: unknown; phone?: unknown; eventId?: unknown; videoUrl?: unknown };

const SOURCES: CalendarSource[] = ["local", "caldav"];
const REPEATS: RepeatRule[] = ["none", "daily", "weekly", "monthly", "yearly", "custom"];
const str = (v: unknown, max = 4000) => (typeof v === "string" ? v.slice(0, max) : "");
const color = (v: unknown) => (typeof v === "string" && /^#[0-9a-f]{3,8}$/i.test(v) ? v : "#6f42e6");

/** Calendars and events of a period, as the Calendrier tab shows them. Only what it needs, checked. */
export async function readCalendar(start: Date, end: Date, fetcher: Fetcher = fetch, env: Record<string, string | undefined> = process.env): Promise<CalendarData> {
  const config = alfredConfig(env);
  const q = new URLSearchParams({ start: start.toISOString(), end: end.toISOString() });
  const [calendars, events, bookings] = await Promise.all([
    call<RawCalendar[]>("/api/v1/calendars", fetcher, env),
    call<RawEvent[]>(`/api/v1/events?${q}`, fetcher, env),
    // Who took an appointment: a detail of some events. The calendar shows without it.
    call<RawBooking[]>(`/api/v1/bookings?${q}`, fetcher, env).catch(() => []),
  ]);
  if (!Array.isArray(calendars) || !Array.isArray(events)) throw new AlfredError("Réponse d'Alfred illisible", 502);
  const booked = new Map<string, CalendarBooking>();
  for (const b of Array.isArray(bookings) ? bookings : []) {
    if (!b || typeof b.eventId !== "string" || b.status === "cancelled") continue;
    const videoUrl = typeof b.videoUrl === "string" && config && b.videoUrl.startsWith(`${config.url}/v/`) ? b.videoUrl.slice(0, 300) : null;
    booked.set(b.eventId, { typeName: str(b.typeName, 120), name: str(b.name, 120), email: str(b.email, 200), phone: str(b.phone, 60), videoUrl });
  }
  return {
    alfredUrl: config?.url ?? "",
    writable: !!config?.writable,
    video: !!config?.writable,
    calendars: calendars.map((c) => ({
      id: str(c.id, 200),
      name: str(c.name, 120) || "Calendrier",
      color: color(c.color),
      source: SOURCES.includes(c.source as CalendarSource) ? (c.source as CalendarSource) : "local",
      visible: c.visible !== false,
      readOnly: !!c.readOnly,
    })),
    events: events
      .filter((e) => typeof e.start === "string" && typeof e.end === "string")
      .map(
        (e): CalendarEvent => ({
          key: `${str(e.id, 200)}|${e.occurrenceId ?? ""}`,
          id: str(e.id, 200),
          occurrenceId: typeof e.occurrenceId === "string" ? e.occurrenceId.slice(0, 100) : null,
          repeat: REPEATS.includes(e.repeat as RepeatRule) ? (e.repeat as RepeatRule) : "none",
          calendarId: str(e.calendarId, 200),
          title: str(e.title, 300) || "(sans titre)",
          start: e.start,
          end: e.end,
          allDay: !!e.allDay,
          location: str(e.location, 500),
          description: str(e.description),
          recurring: !!e.recurring,
          ...(booked.has(e.id) && { booking: booked.get(e.id) }),
        }),
      ),
  };
}

/** Writing goes to Alfred, which keeps the event (and writes it to iCloud when the calendar is there). Lamio stores nothing. */
export async function createEvent(input: EventInput, fetcher: Fetcher = fetch, env: Record<string, string | undefined> = process.env) {
  return call<{ id: string }>("/api/v1/events", fetcher, env, "POST", input);
}

export async function updateEvent(id: string, input: EventInput, scope: "this" | "all", occurrenceId: string | null, fetcher: Fetcher = fetch, env: Record<string, string | undefined> = process.env) {
  return call<{ id: string }>(`/api/v1/events/${encodeURIComponent(id)}`, fetcher, env, "PUT", { event: input, scope, occurrenceId });
}

export async function deleteEvent(id: string, scope: "this" | "all", occurrenceId: string | null, fetcher: Fetcher = fetch, env: Record<string, string | undefined> = process.env) {
  const q = new URLSearchParams({ scope, ...(occurrenceId && { occurrenceId }) });
  return call<{ ok: true }>(`/api/v1/events/${encodeURIComponent(id)}?${q}`, fetcher, env, "DELETE");
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** An event sent by the browser, checked before it goes to Alfred. Null when it is not acceptable. */
export function parseEventInput(value: unknown): EventInput | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const s = (k: string, max: number) => (typeof v[k] === "string" && (v[k] as string).length <= max ? (v[k] as string) : null);
  const calendarId = s("calendarId", 200);
  const title = s("title", 500)?.trim();
  const start = s("start", 40);
  const end = s("end", 40);
  const allDay = v.allDay === true;
  const repeat = v.repeat === undefined ? "none" : REPEATS.includes(v.repeat as RepeatRule) ? (v.repeat as RepeatRule) : null;
  const location = v.location === undefined ? "" : s("location", 1000);
  const description = v.description === undefined ? "" : s("description", 20_000);
  if (!calendarId || !title || !start || !end || repeat === null || location === null || description === null) return null;
  if (allDay ? !DATE.test(start) || !DATE.test(end) || end <= start : Number.isNaN(Date.parse(start)) || Number.isNaN(Date.parse(end)) || Date.parse(end) < Date.parse(start)) return null;
  return { calendarId, title, start: allDay ? start : new Date(start).toISOString(), end: allDay ? end : new Date(end).toISOString(), allDay, location, description, repeat };
}

// ---- Video calls (ALFRED-313): the room is Alfred's, Lamio shows it in its call window.

const SLUG = /^[a-z0-9-]{6,64}$/;
export const validSlug = (slug: string) => SLUG.test(slug);

/** Calls work with a token that may write (creating a room is a write). */
export const callsConfigured = (env: Record<string, string | undefined> = process.env) => !!alfredConfig(env)?.writable;

export async function createCallRoom(title: string, fetcher: Fetcher = fetch, env: Record<string, string | undefined> = process.env) {
  const room = await call<{ slug: string; title: string }>("/api/v1/video/rooms", fetcher, env, "POST", { title: title.slice(0, 120) });
  if (!room || typeof room.slug !== "string" || !validSlug(room.slug)) throw new AlfredError("Réponse d'Alfred illisible", 502);
  return { slug: room.slug, title: typeof room.title === "string" ? room.title : title };
}

/**
 * A video room for an event of the calendar ("Ajouter une visio"), as Alfred's own event form does:
 * with the event's hours, so the room does not expire like the room of an instant call. Its link
 * goes into the event (its place, or its notes), where Alfred and Lamio both find it again.
 */
export async function createEventRoom(title: string, start: string, end: string, fetcher: Fetcher = fetch, env: Record<string, string | undefined> = process.env) {
  const config = alfredConfig(env);
  const room = await call<{ slug: string; url: string }>("/api/v1/video/rooms", fetcher, env, "POST", { title: title.slice(0, 120), start, end });
  if (!config || !room || typeof room.slug !== "string" || !validSlug(room.slug) || room.url !== `${config.url}/v/${room.slug}`) throw new AlfredError("Réponse d'Alfred illisible", 502);
  return { slug: room.slug, url: room.url };
}

/**
 * Whether a video room belongs to an event of the calendar around this instant: what lets someone
 * who sees the calendar enter the room from Lamio's call screen, without the waiting room.
 */
export async function eventHasRoom(slug: string, at: Date, fetcher: Fetcher = fetch, env: Record<string, string | undefined> = process.env) {
  const config = alfredConfig(env);
  if (!config) return false;
  const DAY = 86_400_000;
  // Two days each way: an all-day event is a date, read in the browser's time zone.
  const start = new Date(at.getTime() - 2 * DAY);
  const end = new Date(at.getTime() + 2 * DAY);
  // No calendar holds an event outside the years written with four digits (and near its own limits Date has no such days to give): no room there.
  if (!(start.getUTCFullYear() >= 1 && end.getUTCFullYear() <= 9999)) return false;
  const { events } = await readCalendar(start, end, fetcher, env);
  return events.some((e) => videoRoom(e, config.url)?.slug === slug);
}

export async function callStatus(slug: string, fetcher: Fetcher = fetch, env: Record<string, string | undefined> = process.env) {
  const r = await call<{ status: string; live: number | null }>(`/api/v1/video/rooms/${encodeURIComponent(slug)}`, fetcher, env);
  return { status: typeof r.status === "string" ? r.status : "unavailable", live: typeof r.live === "number" ? r.live : null };
}

/**
 * The address of the call for one person, in Alfred's room page, entering without waiting room.
 * It must be on Alfred's public address: it is what "Ouvrir dans le navigateur" opens when Lamio's
 * own call screen cannot be used. The name goes there the way Alfred accepts one (see callName).
 */
export async function callPass(slug: string, name: string, fetcher: Fetcher = fetch, env: Record<string, string | undefined> = process.env) {
  const config = alfredConfig(env);
  const r = await call<{ url: string }>(`/api/v1/video/rooms/${encodeURIComponent(slug)}/passes`, fetcher, env, "POST", { name: callName(name) });
  if (!config || typeof r.url !== "string" || !r.url.startsWith(`${config.url}/v/`)) throw new AlfredError("Réponse d'Alfred illisible", 502);
  return { url: r.url };
}

/*
 * One pass per person and call, kept in memory. For Alfred a pass is one participant: shown again
 * (a retry, a reload, another device), it takes the place of the earlier connection and keeps its
 * seat, where a new pass each time put the same person in the call twice. A pass carries the name
 * the person had when it was asked. Kept a little less long than Alfred keeps it (12 hours, in its
 * own memory: all are forgotten when it restarts).
 */
type KeptPass = { page: Promise<string>; until: number };
const globalForPasses = globalThis as unknown as { __callPasses?: Map<string, KeptPass> };
const passes = (globalForPasses.__callPasses ??= new Map<string, KeptPass>());
const PASS_MS = 11 * 3_600_000;
const PASS_MAX = 2000;

const passKey = (slug: string, userId: string) => `${slug}:${userId}`;
const passOf = (page: string) => new URL(page).searchParams.get("pass");

/** This person's pass for this call (its page in Alfred): the one kept, or a new one. Two requests at the same time ask Alfred once. */
function keptPass(slug: string, person: { id: string; name: string }, fetcher: Fetcher, env: Record<string, string | undefined>): Promise<string> {
  const key = passKey(slug, person.id);
  const nowMs = Date.now();
  const kept = passes.get(key);
  if (kept && kept.until > nowMs) return kept.page;
  for (const [k, p] of passes) if (p.until <= nowMs) passes.delete(k);
  const page = callPass(slug, person.name, fetcher, env).then(({ url }) => {
    if (!passOf(url)) throw new AlfredError("Réponse d'Alfred illisible", 502);
    return url;
  });
  passes.set(key, { page, until: nowMs + PASS_MS });
  // Bounded: beyond that the oldest goes, and its person simply gets a new pass.
  if (passes.size > PASS_MAX) passes.delete(passes.keys().next().value as string);
  // Alfred gave none: nothing to keep, the next request asks again.
  page.catch(() => forgetPass(key, page));
  return page;
}

/** Forgets a pass, unless another request has put a newer one in its place meanwhile. */
function forgetPass(key: string, page: Promise<string>) {
  if (passes.get(key)?.page === page) passes.delete(key);
}

/** What Lamio's call screen needs to enter the room itself: the video server and a short-lived entry token. */
export type CallEntry = { url: string; token: string; quality: "standard" | "eco"; page: string };

/** Alfred's refusals at the door of a room, said as they are: unknown, ended or closed, video switched off. */
const ENTRY_REFUSALS = [403, 404, 410, 503];

/**
 * Trades a pass at the room's public door for what Alfred's own room page gets. Null when Alfred
 * does not know the pass: whoever knocks is then a guest to it, asked for a name (400, Lamio sends
 * none) or given a place in the waiting room.
 */
async function tradePass(slug: string, page: string, fetcher: Fetcher, env: Record<string, string | undefined>): Promise<Omit<CallEntry, "page"> | null> {
  const config = alfredConfig(env);
  if (!config) throw new AlfredError("Le calendrier n'est pas branché", 503);
  let res: Response;
  try {
    // The room's public door: the pass is what opens it, Lamio's own token is not sent there.
    res = await fetcher(`${config.apiUrl}/api/public/video/rooms/${encodeURIComponent(slug)}/join`, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ pass: passOf(page) }),
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new AlfredError("Alfred ne répond pas pour l'instant", 502);
  }
  const data = (await res.json().catch(() => null)) as { url?: unknown; token?: unknown; quality?: unknown; error?: unknown; code?: unknown; waiting?: unknown } | null;
  // Alfred counts the entries by address, and every entry of Lamio comes from Lamio's server: said in Lamio's own words.
  if (res.status === 429) throw new AlfredError("Trop d'entrées dans des appels en peu de temps. Réessaie dans quelques minutes.", 429);
  // How many seats a room has is Alfred's setting, which Lamio does not know: no number here.
  if (res.status === 409) throw new AlfredError("Cet appel est complet. Réessaie quand quelqu'un l'aura quitté.", 409);
  // Its video server is down: the door says so to a visitor ("Réessayez…"). The same sentence, the way Lamio speaks to its people.
  if (res.status === 503 && data?.code === "server_unavailable") throw new AlfredError("Le serveur de visio ne répond pas. Réessaie dans un instant.", 503);
  if (res.status === 400 || (res.ok && data?.waiting === true)) return null;
  if (!res.ok) throw new AlfredError(typeof data?.error === "string" ? data.error : `Alfred a répondu ${res.status}`, ENTRY_REFUSALS.includes(res.status) ? res.status : 502);
  if (!data || typeof data.url !== "string" || !/^wss?:\/\/[^\s/]+/.test(data.url) || typeof data.token !== "string" || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(data.token)) throw new AlfredError("Réponse d'Alfred illisible", 502);
  return { url: data.url.replace(/\/+$/, ""), token: data.token, quality: data.quality === "eco" ? "eco" : "standard" };
}

/**
 * Entering a call from Lamio's own call screen (no page of Alfred in between).
 *
 * Alfred keeps the engine: Lamio asks it for this person's pass (once per call, see above), then
 * trades the pass for what Alfred's own room page gets — the address of the video server (LiveKit)
 * and an entry token that lasts two minutes, under the person's Lamio name and without waiting room.
 * The browser then talks to the video server directly; Lamio's token of Alfred never leaves the server.
 */
export async function callEntry(slug: string, person: { id: string; name: string }, fetcher: Fetcher = fetch, env: Record<string, string | undefined> = process.env): Promise<CallEntry> {
  const asked = keptPass(slug, person, fetcher, env);
  let page = await asked;
  let entry = await tradePass(slug, page, fetcher, env);
  if (!entry) {
    // Alfred has forgotten this pass (it restarted): a new one, traded once. Never more: what the door says to a guest is not for the call screen.
    forgetPass(passKey(slug, person.id), asked);
    page = await keptPass(slug, person, fetcher, env);
    entry = await tradePass(slug, page, fetcher, env);
  }
  if (!entry) throw new AlfredError("Réponse d'Alfred illisible", 502);
  return { ...entry, page };
}
