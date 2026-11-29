import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { CalendarEvent, EventReminder, ReminderPrefs, ServerEvent } from "@/lib/types";
import * as store from "./db";
import { savePushDevice } from "./mail/store";
import { pushAlert, type PushAlert } from "./push/alert";
import type { ApnsMessage } from "./push/apns";
import { claim, DEFAULT_PREFS, type Deps, dueReminders, dueWindow, FORGET_MS, getPrefs, LEADS, nextDue, parsePrefs, placeOf, readWindow, reminderAlert, reminderBody, reminderUrl, sentKey, setPrefs, tick, toReminder, wanting, zurichTime } from "./reminders";

const ALFRED = "https://alfred.exemple.ch";
const at = (iso: string) => Date.parse(iso);

/** Monday 30 November 2026, 14:00 – 15:00 in Zurich (UTC+1 in winter). */
const event = (over: Partial<CalendarEvent> = {}): CalendarEvent => ({ key: "e1|", id: "e1", occurrenceId: null, repeat: "none", calendarId: "local:travail", title: "Point équipe", start: "2026-11-30T13:00:00.000Z", end: "2026-11-30T14:00:00.000Z", allDay: false, location: "", description: "", recurring: false, ...over });
const allDay = (over: Partial<CalendarEvent> = {}) => event({ key: "j1|", id: "j1", title: "Salon", start: "2026-11-30", end: "2026-12-01", allDay: true, ...over });
const prefs = (over: Partial<ReminderPrefs> = {}): ReminderPrefs => ({ lead: 10, allDay: false, muted: [], ...over });
const none = new Set<string>();
const due = (events: CalendarEvent[], p: ReminderPrefs, now: string, sent: ReadonlySet<string> = none) => dueReminders(events, p, at(now), sent).map((d) => ({ key: d.event.key, minutes: d.minutes }));

describe("rappels : mes réglages", () => {
  beforeEach(() => {
    process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "app-test-"));
  });

  it("n'accepte que des réglages complets et connus", () => {
    expect(parsePrefs({ lead: 15, allDay: true, muted: ["local:1", "local:1", "caldav:2"] })).toEqual({ lead: 15, allDay: true, muted: ["local:1", "caldav:2"] });
    expect(parsePrefs({ lead: null, allDay: false, muted: [] })).toEqual({ lead: null, allDay: false, muted: [] });
    for (const lead of LEADS) expect(parsePrefs({ lead, allDay: false, muted: [] })?.lead).toBe(lead);
    expect(LEADS).toEqual([0, 5, 10, 15, 30, 60, 120, 1440]);

    for (const lead of [7, -5, 10.5, "10", undefined, true, NaN, Infinity, [10]]) expect(parsePrefs({ lead, allDay: false, muted: [] })).toBeNull();
    for (const all of [undefined, 1, "true", null]) expect(parsePrefs({ lead: 10, allDay: all, muted: [] })).toBeNull();
    for (const muted of [undefined, "local:1", [1], [""], ["x".repeat(201)], Array.from({ length: 101 }, (_, i) => `c${i}`), [null]]) expect(parsePrefs({ lead: 10, allDay: false, muted })).toBeNull();
    expect(parsePrefs({ lead: 10, allDay: false, muted: Array.from({ length: 100 }, (_, i) => `c${i}`).concat() })?.muted).toHaveLength(100);
    expect(parsePrefs({ lead: 10, allDay: false, muted: ["x".repeat(200)] })).not.toBeNull();
    for (const value of [null, undefined, "x", 10, [], [{ lead: 10, allDay: false, muted: [] }]]) expect(parsePrefs(value)).toBeNull();
  });

  it("qui n'a jamais choisi est prévenu dix minutes avant ; le choix est gardé par personne et part avec le compte", () => {
    const ana = store.createFirstUser({ email: "ana@exemple.ch", name: "Ana", salt: "s", hash: "h" })!;
    const bob = store.createUser({ email: "bob@exemple.ch", name: "Bob", role: "member", salt: "s", hash: "h" })!;
    expect(DEFAULT_PREFS).toEqual({ lead: 10, allDay: false, muted: [] });
    expect(getPrefs(ana.id)).toEqual(DEFAULT_PREFS);

    expect(setPrefs(ana.id, { lead: null, allDay: true, muted: ["local:famille"] })).toEqual({ lead: null, allDay: true, muted: ["local:famille"] });
    expect(setPrefs(ana.id, { lead: 0, allDay: true, muted: [] })).toEqual({ lead: 0, allDay: true, muted: [] });
    expect(getPrefs(ana.id)).toEqual({ lead: 0, allDay: true, muted: [] });
    expect(getPrefs(bob.id)).toEqual(DEFAULT_PREFS);
    // The defaults are never handed out by reference.
    getPrefs(bob.id).muted.push("x");
    expect(getPrefs(bob.id).muted).toEqual([]);

    setPrefs(bob.id, { lead: 30, allDay: false, muted: [] });
    store.db().prepare("delete from users where id = ?").run(bob.id);
    expect(store.db().prepare("select count(*) as n from calendar_prefs").get()).toEqual({ n: 1 });
  });

  it("seuls ceux qui voient le calendrier et veulent des rappels sont servis", () => {
    const ana = store.createFirstUser({ email: "ana@exemple.ch", name: "Ana", salt: "s", hash: "h" })!;
    const bob = store.createUser({ email: "bob@exemple.ch", name: "Bob", role: "member", salt: "s", hash: "h" })!;
    const cleo = store.createUser({ email: "cleo@exemple.ch", name: "Cleo", role: "member", salt: "s", hash: "h" })!;
    // Ana is an admin; Bob and Cleo were not given the calendar.
    expect(wanting().map((p) => p.userId)).toEqual([ana.id]);
    store.setModuleAccess("agenda", bob.id, true);
    store.setModuleAccess("agenda", cleo.id, true);
    setPrefs(cleo.id, { lead: null, allDay: true, muted: [] });
    expect(wanting()).toEqual([
      { userId: ana.id, prefs: DEFAULT_PREFS },
      { userId: bob.id, prefs: DEFAULT_PREFS },
    ]);
  });
});

describe("rappels : quand prévenir", () => {
  it("un événement à heure fixe : de L minutes avant jusqu'au début, jamais après", () => {
    const p = prefs({ lead: 10 });
    expect(due([event()], p, "2026-11-30T12:49:59.999Z")).toEqual([]);
    expect(due([event()], p, "2026-11-30T12:50:00.000Z")).toEqual([{ key: "e1|", minutes: 10 }]);
    expect(due([event()], p, "2026-11-30T12:59:59.999Z")).toEqual([{ key: "e1|", minutes: 1 }]);
    // It started: the server was down, telling now would be late.
    expect(due([event()], p, "2026-11-30T13:00:00.000Z")).toEqual([]);
    expect(due([event()], p, "2026-11-30T13:20:00.000Z")).toEqual([]);
  });

  it("un événement créé cinq minutes avant son début est annoncé tout de suite, avec le vrai temps restant, arrondi vers le haut", () => {
    const p = prefs({ lead: 10 });
    expect(due([event()], p, "2026-11-30T12:55:00.000Z")).toEqual([{ key: "e1|", minutes: 5 }]);
    expect(due([event()], p, "2026-11-30T12:55:00.001Z")).toEqual([{ key: "e1|", minutes: 5 }]);
    expect(due([event()], p, "2026-11-30T12:54:59.999Z")).toEqual([{ key: "e1|", minutes: 6 }]);
    expect(due([event()], p, "2026-11-30T12:50:20.000Z")).toEqual([{ key: "e1|", minutes: 10 }]);
  });

  it("chaque délai proposé, de cinq minutes à la veille", () => {
    for (const lead of LEADS.filter((l) => l > 0)) {
      const p = prefs({ lead });
      const from = at("2026-11-30T13:00:00.000Z") - lead * 60_000;
      expect(dueReminders([event()], p, from - 1, none)).toEqual([]);
      expect(dueReminders([event()], p, from, none)).toMatchObject([{ minutes: lead }]);
    }
    expect(due([event()], prefs({ lead: 1440 }), "2026-11-29T13:00:00.000Z")).toEqual([{ key: "e1|", minutes: 1440 }]);
  });

  it("à l'heure : du début à deux minutes après", () => {
    const p = prefs({ lead: 0 });
    expect(due([event()], p, "2026-11-30T12:59:59.999Z")).toEqual([]);
    expect(due([event()], p, "2026-11-30T13:00:00.000Z")).toEqual([{ key: "e1|", minutes: 0 }]);
    expect(due([event()], p, "2026-11-30T13:01:59.999Z")).toEqual([{ key: "e1|", minutes: 0 }]);
    expect(due([event()], p, "2026-11-30T13:02:00.000Z")).toEqual([]);
  });

  it("une journée entière : seulement si je l'ai demandé, le matin de son premier jour, de 8 h à midi à Zurich", () => {
    expect(due([allDay()], prefs(), "2026-11-30T08:00:00.000Z")).toEqual([]);
    const p = prefs({ allDay: true });
    // Winter: Zurich is UTC+1.
    expect(due([allDay()], p, "2026-11-30T06:59:59.999Z")).toEqual([]);
    expect(due([allDay()], p, "2026-11-30T07:00:00.000Z")).toEqual([{ key: "j1|", minutes: 0 }]);
    expect(due([allDay()], p, "2026-11-30T10:59:59.999Z")).toEqual([{ key: "j1|", minutes: 0 }]);
    expect(due([allDay()], p, "2026-11-30T11:00:00.000Z")).toEqual([]);
    // Summer: UTC+2.
    const summer = allDay({ start: "2026-07-15", end: "2026-07-16" });
    expect(due([summer], p, "2026-07-15T05:59:59.999Z")).toEqual([]);
    expect(due([summer], p, "2026-07-15T06:00:00.000Z")).toEqual([{ key: "j1|", minutes: 0 }]);
    expect(due([summer], p, "2026-07-15T09:59:59.999Z")).toEqual([{ key: "j1|", minutes: 0 }]);
    expect(due([summer], p, "2026-07-15T10:00:00.000Z")).toEqual([]);
    // Several days: the first morning only.
    const days = allDay({ start: "2026-11-28", end: "2026-12-01" });
    expect(due([days], p, "2026-11-28T08:00:00.000Z")).toEqual([{ key: "j1|", minutes: 0 }]);
    expect(due([days], p, "2026-11-29T08:00:00.000Z")).toEqual([]);
    expect(due([days], p, "2026-11-30T08:00:00.000Z")).toEqual([]);
    // The delay of timed events changes nothing for a whole day.
    expect(due([allDay()], prefs({ allDay: true, lead: 1440 }), "2026-11-29T08:00:00.000Z")).toEqual([]);
    expect(due([allDay()], prefs({ allDay: true, lead: 0 }), "2026-11-30T08:00:00.000Z")).toEqual([{ key: "j1|", minutes: 0 }]);
  });

  it("8 h à Zurich, été comme hiver, et les jours où l'heure change", () => {
    expect(new Date(zurichTime("2026-11-30", 8)).toISOString()).toBe("2026-11-30T07:00:00.000Z");
    expect(new Date(zurichTime("2026-07-15", 8)).toISOString()).toBe("2026-07-15T06:00:00.000Z");
    expect(new Date(zurichTime("2026-03-29", 8)).toISOString()).toBe("2026-03-29T06:00:00.000Z");
    expect(new Date(zurichTime("2026-03-29", 12)).toISOString()).toBe("2026-03-29T10:00:00.000Z");
    expect(new Date(zurichTime("2026-10-25", 8)).toISOString()).toBe("2026-10-25T07:00:00.000Z");
    expect(new Date(zurichTime("2026-10-25", 12)).toISOString()).toBe("2026-10-25T11:00:00.000Z");
  });

  it("jamais : rien, pas même les journées entières", () => {
    const p = prefs({ lead: null, allDay: true });
    expect(due([event(), allDay()], p, "2026-11-30T12:55:00.000Z")).toEqual([]);
    expect(due([event(), allDay()], p, "2026-11-30T08:00:00.000Z")).toEqual([]);
  });

  it("jamais pour un calendrier laissé de côté", () => {
    const events = [event(), event({ key: "e2|", id: "e2", calendarId: "local:famille" }), allDay({ calendarId: "local:feries" })];
    const p = prefs({ allDay: true, muted: ["local:famille", "local:feries"] });
    expect(due(events, p, "2026-11-30T12:55:00.000Z")).toEqual([{ key: "e1|", minutes: 5 }]);
    expect(due(events, p, "2026-11-30T08:00:00.000Z")).toEqual([]);
  });

  it("une seule fois par occurrence à un début donné ; déplacé, l'événement est annoncé de nouveau", () => {
    const p = prefs({ lead: 10 });
    const sent = new Set([sentKey(event())]);
    expect(sentKey(event())).toBe("e1|@2026-11-30T13:00:00.000Z");
    expect(due([event()], p, "2026-11-30T12:55:00.000Z", sent)).toEqual([]);
    // The same instant written with another offset is the same start.
    expect(due([event({ start: "2026-11-30T14:00:00+01:00" })], p, "2026-11-30T12:55:00.000Z", sent)).toEqual([]);
    // Moved half an hour later: told again, in time.
    const moved = event({ start: "2026-11-30T13:30:00.000Z", end: "2026-11-30T14:30:00.000Z" });
    expect(due([moved], p, "2026-11-30T12:55:00.000Z", sent)).toEqual([]);
    expect(due([moved], p, "2026-11-30T13:20:00.000Z", sent)).toEqual([{ key: "e1|", minutes: 10 }]);
    // Each occurrence of a series is its own.
    const next = event({ key: "e1|2026-12-07T13:00:00.000Z", occurrenceId: "2026-12-07T13:00:00.000Z", start: "2026-12-07T13:00:00.000Z", end: "2026-12-07T14:00:00.000Z" });
    expect(due([next], p, "2026-12-07T12:55:00.000Z", sent)).toEqual([{ key: "e1|2026-12-07T13:00:00.000Z", minutes: 5 }]);
    // Alfred returning the same occurrence twice gives one reminder.
    expect(due([event(), event()], p, "2026-11-30T12:55:00.000Z")).toEqual([{ key: "e1|", minutes: 5 }]);
    expect(sentKey(allDay())).toBe("j1|@2026-11-30");
  });

  it("ignore un événement sans début valable ou qui finit avant de commencer", () => {
    const p = prefs({ lead: 10, allDay: true });
    const now = "2026-11-30T12:55:00.000Z";
    expect(due([event({ start: "bientôt" })], p, now)).toEqual([]);
    expect(due([event({ start: "" })], p, now)).toEqual([]);
    expect(due([event({ start: "2026-11-30" })], p, now)).toEqual([]);
    expect(due([event({ start: "2026-13-45T13:00:00.000Z" })], p, now)).toEqual([]);
    expect(due([event({ end: "2026-11-30T12:59:00.000Z" })], p, now)).toEqual([]);
    expect(due([event({ end: "plus tard" })], p, now)).toEqual([]);
    // No length at all is still an event.
    expect(due([event({ end: "2026-11-30T13:00:00.000Z" })], p, now)).toEqual([{ key: "e1|", minutes: 5 }]);
    const morning = "2026-11-30T08:00:00.000Z";
    expect(due([allDay({ start: "2026-11-31" })], p, morning)).toEqual([]);
    expect(due([allDay({ start: "2026-11-30T00:00:00.000Z" })], p, morning)).toEqual([]);
    expect(due([allDay({ end: "2026-11-29" })], p, morning)).toEqual([]);
    expect(due([allDay({ end: "" })], p, morning)).toEqual([]);
    expect(dueWindow(event({ start: "x" }), p)).toBeNull();
  });

  it("le prochain rappel à venir avant la passe suivante, pour l'envoyer à l'heure", () => {
    const now = at("2026-11-30T12:49:40.000Z");
    const people = [prefs({ lead: 10 }), prefs({ lead: 0 }), prefs({ lead: null })];
    expect(nextDue([event()], people, now, now + 30_000)).toBe(at("2026-11-30T12:50:00.000Z"));
    expect(nextDue([event()], people, now, now + 19_999)).toBeNull();
    // Already due is not "next".
    expect(nextDue([event()], people, at("2026-11-30T12:50:00.000Z"), at("2026-11-30T12:50:30.000Z"))).toBeNull();
    expect(nextDue([event()], people, at("2026-11-30T12:59:45.000Z"), at("2026-11-30T13:00:15.000Z"))).toBe(at("2026-11-30T13:00:00.000Z"));
    expect(nextDue([event(), event({ key: "e2|", start: "2026-11-30T13:00:10.000Z" })], [prefs({ lead: 10 })], now, now + 30_000)).toBe(at("2026-11-30T12:50:00.000Z"));
    expect(nextDue([allDay()], [prefs({ allDay: true })], at("2026-11-30T06:59:45.000Z"), at("2026-11-30T07:00:15.000Z"))).toBe(at("2026-11-30T07:00:00.000Z"));
  });

  it("lit dans Alfred la plus petite période qui couvre le plus long délai choisi", () => {
    const now = at("2026-11-30T12:00:00.000Z");
    const span = (people: ReminderPrefs[]) => {
      const w = readWindow(people, now);
      return [(w.start - now) / 1000, (w.end - now) / 1000];
    };
    expect(span([prefs({ lead: 10 })])).toEqual([-120, 10 * 60 + 35]);
    expect(span([prefs({ lead: 10 }), prefs({ lead: 1440 }), prefs({ lead: 0 })])).toEqual([-120, 1440 * 60 + 35]);
    expect(span([prefs({ lead: 0, allDay: true })])).toEqual([-120, 35]);
    // What is remembered outlives the longest delay, or the day before would be told twice.
    expect(FORGET_MS).toBeGreaterThan(Math.max(...LEADS) * 60_000 * 2);
  });
});

describe("rappels : ce qui est dit", () => {
  const reminder = (over: Partial<EventReminder> = {}): EventReminder => ({ key: "e1|", id: "e1", calendarId: "local:travail", title: "Point équipe", start: "2026-11-30T13:00:00.000Z", end: "2026-11-30T14:00:00.000Z", allDay: false, location: "", minutes: 10, room: null, ...over });
  const now = at("2026-11-30T12:50:00.000Z");

  it("le temps restant, les heures à Zurich, le lieu", () => {
    expect(reminderBody(reminder({ location: "Studio, Rue du Rhône 12" }), now)).toBe("Dans 10 min · 14:00 – 15:00 · Studio, Rue du Rhône 12");
    expect(reminderBody(reminder({ minutes: 0 }), now)).toBe("Maintenant · 14:00 – 15:00");
    expect(reminderBody(reminder({ minutes: 1 }), now)).toBe("Dans 1 min · 14:00 – 15:00");
    expect(reminderBody(reminder({ minutes: 59 }), now)).toBe("Dans 59 min · 14:00 – 15:00");
    expect(reminderBody(reminder({ minutes: 60 }), now)).toBe("Dans 1 h · 14:00 – 15:00");
    expect(reminderBody(reminder({ minutes: 65 }), now)).toBe("Dans 1 h 05 · 14:00 – 15:00");
    expect(reminderBody(reminder({ minutes: 120 }), now)).toBe("Dans 2 h · 14:00 – 15:00");
    // Summer time: 13:00 UTC is 15:00 in Zurich.
    expect(reminderBody(reminder({ start: "2026-07-15T13:00:00.000Z", end: "2026-07-15T13:45:00.000Z" }), at("2026-07-15T12:50:00.000Z"))).toBe("Dans 10 min · 15:00 – 15:45");
    // No length: one time. Over midnight: still two times. Over several days: the day it ends.
    expect(reminderBody(reminder({ end: "2026-11-30T13:00:00.000Z" }), now)).toBe("Dans 10 min · 14:00");
    expect(reminderBody(reminder({ start: "2026-11-30T21:00:00.000Z", end: "2026-12-01T01:00:00.000Z" }), at("2026-11-30T20:50:00.000Z"))).toBe("Dans 10 min · 22:00 – 02:00");
    expect(reminderBody(reminder({ end: "2026-12-02T16:00:00.000Z" }), now)).toBe("Dans 10 min · 14:00 – 2 déc. 17:00");
  });

  it("la veille dit « Demain », le même jour dit les heures qui restent", () => {
    const eve = at("2026-11-29T13:00:00.000Z");
    expect(reminderBody(reminder({ start: "2026-11-30T08:00:00.000Z", end: "2026-11-30T09:00:00.000Z", minutes: 1140 }), eve)).toBe("Demain · 09:00 – 10:00");
    expect(reminderBody(reminder({ minutes: 1440 }), eve)).toBe("Demain · 14:00 – 15:00");
    // Created in the morning for the afternoon, with "la veille": it is today.
    expect(reminderBody(reminder({ minutes: 380 }), at("2026-11-30T06:40:00.000Z"))).toBe("Dans 6 h 20 · 14:00 – 15:00");
    // Close to midnight, two hours before is not "tomorrow" yet.
    expect(reminderBody(reminder({ start: "2026-11-30T00:00:00.000Z", end: "2026-11-30T01:00:00.000Z", minutes: 120 }), at("2026-11-29T22:00:00.000Z"))).toBe("Dans 2 h · 01:00 – 02:00");
    expect(reminderBody(reminder({ start: "2026-11-30T00:00:00.000Z", end: "2026-11-30T01:00:00.000Z", minutes: 180 }), at("2026-11-29T21:00:00.000Z"))).toBe("Demain · 01:00 – 02:00");
    // The night the clocks go forward, 24 hours before 00:30 is two days earlier on the calendar.
    expect(reminderBody(reminder({ start: "2026-03-29T22:30:00.000Z", end: "2026-03-29T23:30:00.000Z", minutes: 1440 }), at("2026-03-28T22:30:00.000Z"))).toBe("Lundi 30 mars · 00:30 – 01:30");
  });

  it("une journée entière, une visio, jamais le lien d'une salle comme lieu", () => {
    expect(reminderBody(reminder({ allDay: true, start: "2026-11-30", end: "2026-12-01", minutes: 0 }), now)).toBe("Aujourd'hui · toute la journée");
    expect(reminderBody(reminder({ allDay: true, start: "2026-11-30", end: "2026-12-03", minutes: 0, location: "Lausanne" }), now)).toBe("Aujourd'hui · jusqu'au mercredi 2 décembre · Lausanne");
    expect(reminderBody(reminder({ room: "abcd-efgh-2345" }), now)).toBe("Dans 10 min · 14:00 – 15:00 · Visio");
    expect(reminderBody(reminder({ room: "abcd-efgh-2345", location: "Studio" }), now)).toBe("Dans 10 min · 14:00 – 15:00 · Studio · Visio");

    expect(placeOf(`${ALFRED}/v/abcd-efgh-2345`)).toBe("");
    expect(placeOf(`Studio, Rue du Rhône 12 · ${ALFRED}/v/abcd-efgh-2345`)).toBe("Studio, Rue du Rhône 12");
    expect(placeOf(`Visio : https://autre.exemple.ch/v/abcd-efgh-2345\nSalle 2`)).toBe("Visio : Salle 2");
    expect(placeOf("  Brasserie\n du Grand-Pont ")).toBe("Brasserie du Grand-Pont");
    expect(placeOf("a".repeat(200))).toHaveLength(80);

    const withRoom = toReminder(event({ location: `${ALFRED}/v/abcd-efgh-2345` }), 10, ALFRED);
    expect(withRoom).toEqual(reminder({ room: "abcd-efgh-2345" }));
    // The link in the notes, a real place: both are said. "Visio" typed as the place is not said twice.
    expect(toReminder(event({ location: "Studio", description: `Lien : ${ALFRED}/v/abcd-efgh-2345` }), 10, ALFRED)).toMatchObject({ location: "Studio", room: "abcd-efgh-2345" });
    expect(toReminder(event({ location: "Visio", description: `${ALFRED}/v/abcd-efgh-2345` }), 10, ALFRED)).toMatchObject({ location: "", room: "abcd-efgh-2345" });
    expect(toReminder(event({ location: "Visio" }), 10, ALFRED)).toMatchObject({ location: "Visio", room: null });
    // A look-alike room of another site is not joined from Lamio, and its link is still not a place.
    expect(toReminder(event({ location: "https://autre.exemple.ch/v/abcd-efgh-2345" }), 10, ALFRED)).toMatchObject({ location: "", room: null });
    expect(JSON.stringify(withRoom)).not.toContain("http");
  });

  it("la notification de l'iPhone : où elle ouvre l'app, son identifiant court, sa fin de validité", () => {
    const r = reminder({ key: "e1|2026-11-30T13:00:00.000Z", location: "Studio" });
    const alert = reminderAlert(r, sentKey(r), now);
    expect(alert).toMatchObject({ title: "Point équipe", body: "Dans 10 min · 14:00 – 15:00 · Studio", url: "/calendar?d=2026-11-30&e=e1%7C2026-11-30T13%3A00%3A00.000Z", thread: "calendar", urgent: true, expiresAt: at("2026-11-30T13:05:00.000Z") });
    expect(Buffer.byteLength(alert.id)).toBeLessThanOrEqual(64);
    expect(reminderAlert(r, sentKey(r), now).id).toBe(alert.id);
    expect(reminderAlert(r, sentKey({ ...r, start: "2026-11-30T13:30:00.000Z" }), now).id).not.toBe(alert.id);
    const long = reminder({ key: `${"é".repeat(190)}|${"x".repeat(90)}` });
    expect(Buffer.byteLength(reminderAlert(long, sentKey(long), now).id)).toBeLessThanOrEqual(64);

    // The day is Zurich's: 23:30 UTC is already the next day there.
    expect(reminderUrl(reminder({ start: "2026-11-30T23:30:00.000Z", end: "2026-12-01T00:30:00.000Z" }))).toBe("/calendar?d=2026-12-01&e=e1%7C");
    // Only what the iPhone app accepts to open (PAGE in lib/native.ts); a key too long leaves the day.
    const PAGE = /^\/(?!\/)[\w\-./?=&%~+:@]{0,300}$/;
    expect(reminderUrl(reminder({ key: "a(b)'c!*|é à" }))).toMatch(PAGE);
    expect(reminderUrl(long)).toBe("/calendar?d=2026-11-30");
    for (const k of ["e1|", "local:1|2026-11-30T13:00:00.000Z", "a(b)'c!*|é à"]) expect(new URL(reminderUrl(reminder({ key: k })), "http://x").searchParams.get("e")).toBe(k);

    const day = reminder({ allDay: true, start: "2026-11-30", end: "2026-12-01", minutes: 0 });
    expect(reminderAlert(day, sentKey(day), at("2026-11-30T07:00:00.000Z"))).toMatchObject({ body: "Aujourd'hui · toute la journée", url: "/calendar?d=2026-11-30&e=e1%7C", expiresAt: at("2026-11-30T11:00:00.000Z") });
  });
});

describe("rappels : la passe", () => {
  type Sent = { userId: string; reminder: EventReminder };
  let ana: { id: string };
  let bob: { id: string };

  beforeEach(() => {
    process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "app-test-"));
    ana = store.createFirstUser({ email: "ana@exemple.ch", name: "Ana", salt: "s", hash: "h" })!;
    bob = store.createUser({ email: "bob@exemple.ch", name: "Bob", role: "member", salt: "s", hash: "h" })!;
  });

  /** Alfred, the open apps and the iPhones, as the pass sees them. */
  function world(events: CalendarEvent[], now: string) {
    const w = {
      events,
      now: at(now),
      plugged: true,
      down: false,
      reads: [] as { start: Date; end: Date }[],
      sent: [] as Sent[],
      pushes: [] as { userIds: string[]; alert: PushAlert }[],
      timers: [] as { run: () => void; ms: number }[],
      deps: {} as Deps,
      at: (iso: string) => void (w.now = at(iso)),
    };
    w.deps = {
      alfredUrl: () => (w.plugged ? ALFRED : null),
      read: async (start, end) => {
        w.reads.push({ start, end });
        if (w.down) throw new Error("Alfred ne répond pas pour l'instant");
        return { events: w.events };
      },
      publish: (e: ServerEvent, audience) => {
        if (e.type === "reminder") for (const userId of audience) w.sent.push({ userId, reminder: e.reminder });
      },
      push: async (userIds, alert) => void w.pushes.push({ userIds, alert }),
      clock: () => w.now,
      later: (run, ms) => void w.timers.push({ run, ms }),
    };
    return w;
  }

  it("prévient une fois, dans l'app et sur l'iPhone, puis plus jamais aux passes suivantes", async () => {
    const w = world([event({ location: `${ALFRED}/v/abcd-efgh-2345` })], "2026-11-30T12:50:10.000Z");
    await tick(w.deps);
    expect(w.sent).toEqual([{ userId: ana.id, reminder: { key: "e1|", id: "e1", calendarId: "local:travail", title: "Point équipe", start: "2026-11-30T13:00:00.000Z", end: "2026-11-30T14:00:00.000Z", allDay: false, location: "", minutes: 10, room: "abcd-efgh-2345" } }]);
    expect(w.pushes).toHaveLength(1);
    expect(w.pushes[0]).toMatchObject({ userIds: [ana.id], alert: { title: "Point équipe", body: "Dans 10 min · 14:00 – 15:00 · Visio", thread: "calendar", urgent: true } });
    expect(w.reads).toEqual([{ start: new Date("2026-11-30T12:48:10.000Z"), end: new Date("2026-11-30T13:00:45.000Z") }]);

    for (const t of ["2026-11-30T12:50:40.000Z", "2026-11-30T12:55:10.000Z", "2026-11-30T12:59:40.000Z", "2026-11-30T13:00:10.000Z"]) {
      w.at(t);
      await tick(w.deps);
    }
    expect(w.sent).toHaveLength(1);
    expect(w.pushes).toHaveLength(1);
  });

  it("deux passes en même temps n'envoient qu'une fois", async () => {
    const w = world([event()], "2026-11-30T12:50:10.000Z");
    await Promise.all([tick(w.deps), tick(w.deps), tick(w.deps)]);
    expect(w.sent).toHaveLength(1);
    expect(claim(ana.id, "autre", w.now)).toBe(true);
    expect(claim(ana.id, "autre", w.now)).toBe(false);
    expect(claim(bob.id, "autre", w.now)).toBe(true);
  });

  it("sur l'iPhone : ce qu'Apple reçoit pour un rappel", async () => {
    savePushDevice(ana.id, "a".repeat(64), "ios");
    savePushDevice(bob.id, "b".repeat(64), "ios");
    const apple: ApnsMessage[] = [];
    const w = world([event({ location: "Studio" })], "2026-11-30T12:50:10.000Z");
    w.deps.push = (userIds, alert) =>
      pushAlert(userIds, alert, {
        config: { key: "k", keyId: "K", teamId: "T", topic: "ch.exemple.lamio", host: "api.push.apple.com" },
        send: async (_config, messages) => {
          apple.push(...messages);
          return [];
        },
      });
    await tick(w.deps);
    // Ana's phone only: Bob does not see the calendar.
    expect(apple).toEqual([
      {
        token: "a".repeat(64),
        collapseId: expect.stringMatching(/^rappel-[0-9a-f]{32}$/),
        expiresAt: at("2026-11-30T13:05:00.000Z"),
        payload: {
          aps: { alert: { title: "Point équipe", body: "Dans 10 min · 14:00 – 15:00 · Studio" }, badge: 0, sound: "default", "thread-id": "calendar", "interruption-level": "time-sensitive" },
          url: "/calendar?d=2026-11-30&e=e1%7C",
        },
      },
    ]);
  });

  it("note l'envoi avant d'envoyer, et laisse ce qu'un autre a déjà pris", async () => {
    const second = event({ key: "e2|", id: "e2", title: "Appel" });
    const w = world([event(), second], "2026-11-30T12:50:10.000Z");
    const rows: unknown[] = [];
    const publish = w.deps.publish;
    w.deps.publish = (e, audience) => {
      // Already written when the reminder leaves.
      rows.push(store.db().prepare("select key from calendar_reminded order by key").all());
      // Meanwhile another process of the server takes the second reminder.
      expect(claim(ana.id, sentKey(second), w.now)).toBe(true);
      publish(e, audience);
    };
    await tick(w.deps);
    expect(rows).toEqual([[{ key: "e1|@2026-11-30T13:00:00.000Z" }]]);
    expect(w.sent.map((s) => s.reminder.title)).toEqual(["Point équipe"]);
    expect(w.pushes).toHaveLength(1);
  });

  it("ne lit pas Alfred quand le calendrier n'est pas branché ou que personne ne veut de rappel", async () => {
    const w = world([event()], "2026-11-30T12:50:10.000Z");
    w.plugged = false;
    await tick(w.deps);
    expect(w.reads).toEqual([]);
    w.plugged = true;
    setPrefs(ana.id, { lead: null, allDay: true, muted: [] });
    await tick(w.deps);
    expect(w.reads).toEqual([]);
    expect(w.sent).toEqual([]);
  });

  it("une lecture pour tout le monde ; chacun selon ses réglages, et seulement ceux qui voient le calendrier", async () => {
    const cleo = store.createUser({ email: "cleo@exemple.ch", name: "Cleo", role: "member", salt: "s", hash: "h" })!;
    store.setModuleAccess("agenda", bob.id, true);
    setPrefs(ana.id, { lead: 30, allDay: false, muted: [] });
    setPrefs(bob.id, { lead: 10, allDay: false, muted: ["local:famille"] });
    // Cleo wants reminders but was not given the calendar.
    setPrefs(cleo.id, { lead: 60, allDay: true, muted: [] });
    const family = event({ key: "e2|", id: "e2", calendarId: "local:famille", title: "Dîner" });
    const w = world([event(), family], "2026-11-30T12:30:05.000Z");
    await tick(w.deps);
    expect(w.reads).toHaveLength(1);
    // The longest delay in use (Ana's half hour) sets the period.
    expect(w.reads[0].end).toEqual(new Date("2026-11-30T13:00:40.000Z"));
    expect(w.sent.map((s) => [s.userId, s.reminder.title, s.reminder.minutes])).toEqual([[ana.id, "Point équipe", 30], [ana.id, "Dîner", 30]]);

    w.at("2026-11-30T12:50:05.000Z");
    await tick(w.deps);
    expect(w.reads).toHaveLength(2);
    expect(w.sent.slice(2).map((s) => [s.userId, s.reminder.title, s.reminder.minutes])).toEqual([[bob.id, "Point équipe", 10]]);
    expect(w.sent.some((s) => s.userId === cleo.id)).toBe(false);
  });

  it("déplacé après le rappel, l'événement est annoncé de nouveau à sa nouvelle heure", async () => {
    const w = world([event()], "2026-11-30T12:50:10.000Z");
    await tick(w.deps);
    w.events = [event({ start: "2026-11-30T15:00:00.000Z", end: "2026-11-30T16:00:00.000Z" })];
    w.at("2026-11-30T12:50:40.000Z");
    await tick(w.deps);
    expect(w.sent).toHaveLength(1);
    w.at("2026-11-30T14:50:10.000Z");
    await tick(w.deps);
    expect(w.sent.map((s) => [s.reminder.start, s.reminder.minutes])).toEqual([["2026-11-30T13:00:00.000Z", 10], ["2026-11-30T15:00:00.000Z", 10]]);
  });

  it("Alfred injoignable : rien ne casse, le rappel part dès qu'il répond, et jamais après le début", async () => {
    const w = world([event()], "2026-11-30T12:50:10.000Z");
    w.down = true;
    await expect(tick(w.deps)).resolves.toBeUndefined();
    expect(w.sent).toEqual([]);
    w.down = false;
    w.at("2026-11-30T12:53:10.000Z");
    await tick(w.deps);
    expect(w.sent.map((s) => s.reminder.minutes)).toEqual([7]);

    // The server was down over the whole delay: the event started, nobody is told late.
    const late = world([event({ key: "e3|", id: "e3" })], "2026-11-30T13:00:05.000Z");
    await tick(late.deps);
    expect(late.sent).toEqual([]);
  });

  it("après un redémarrage du serveur, ce qui a été dit n'est pas redit", async () => {
    const w = world([event()], "2026-11-30T12:50:10.000Z");
    await tick(w.deps);
    // A new process: nothing in memory, the same database.
    const again = world([event()], "2026-11-30T12:51:00.000Z");
    await tick(again.deps);
    expect(again.sent).toEqual([]);
    expect(store.db().prepare("select user_id, key from calendar_reminded").all()).toEqual([{ user_id: ana.id, key: "e1|@2026-11-30T13:00:00.000Z" }]);
  });

  it("ce qui tombe entre deux passes part à l'heure, sans relire Alfred", async () => {
    setPrefs(ana.id, { lead: 0, allDay: false, muted: [] });
    const second = event({ key: "e2|", id: "e2", title: "Appel", start: "2026-11-30T13:00:15.000Z", end: "2026-11-30T13:30:00.000Z" });
    const w = world([event(), second], "2026-11-30T12:59:50.000Z");
    await tick(w.deps);
    expect(w.sent).toEqual([]);
    expect(w.timers.map((t) => t.ms)).toEqual([10_000]);

    w.at("2026-11-30T13:00:00.000Z");
    w.timers[0].run();
    expect(w.sent.map((s) => [s.reminder.title, s.reminder.minutes])).toEqual([["Point équipe", 0]]);
    expect(w.pushes[0].alert.body).toBe("Maintenant · 14:00 – 15:00");
    // The next one of the same half minute follows.
    expect(w.timers.map((t) => t.ms)).toEqual([10_000, 15_000]);
    w.at("2026-11-30T13:00:15.000Z");
    w.timers[1].run();
    expect(w.sent.map((s) => s.reminder.title)).toEqual(["Point équipe", "Appel"]);
    expect(w.timers).toHaveLength(2);
    expect(w.reads).toHaveLength(1);

    // The pass after sees them sent.
    w.at("2026-11-30T13:00:20.000Z");
    await tick(w.deps);
    expect(w.sent).toHaveLength(2);
  });

  it("les journées entières le matin, pour qui les a demandées", async () => {
    setPrefs(ana.id, { lead: 10, allDay: true, muted: [] });
    const w = world([allDay({ location: "Lausanne" })], "2026-11-30T06:59:50.000Z");
    await tick(w.deps);
    expect(w.sent).toEqual([]);
    w.at("2026-11-30T07:00:20.000Z");
    await tick(w.deps);
    expect(w.sent.map((s) => s.reminder)).toMatchObject([{ title: "Salon", allDay: true, minutes: 0, location: "Lausanne" }]);
    expect(w.pushes[0].alert).toMatchObject({ body: "Aujourd'hui · toute la journée · Lausanne", expiresAt: at("2026-11-30T11:00:00.000Z") });
    w.at("2026-11-30T09:00:00.000Z");
    await tick(w.deps);
    expect(w.sent).toHaveLength(1);
  });

  it("oublie ce qui a été envoyé il y a plus d'une semaine, pas avant", async () => {
    const w = world([], "2026-11-30T12:00:00.000Z");
    claim(ana.id, "vieux", w.now - FORGET_MS - 1000);
    claim(ana.id, "récent", w.now - FORGET_MS + 60_000);
    await tick(w.deps);
    expect(store.db().prepare("select key from calendar_reminded").all()).toEqual([{ key: "récent" }]);
  });
});
