import { describe, expect, it } from "vitest";
import { alfredConfig, AlfredError, callEntry, callPass, callsConfigured, callStatus, createCallRoom, createEvent, createEventRoom, deleteEvent, eventHasRoom, parseEventInput, readCalendar, validSlug } from "./alfred";

const TOKEN = "alfw_" + "x".repeat(43);
const ENV = { ALFRED_URL: "https://alfred.exemple.ch/", ALFRED_API_TOKEN: TOKEN };

type Call = { url: string; init: RequestInit };
function fakeFetch(answers: Record<string, { status?: number; body: unknown }>) {
  const calls: Call[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const path = new URL(url).pathname;
    const answer = answers[`${init.method ?? "GET"} ${path}`];
    if (!answer) throw new Error("injoignable");
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { fetcher, calls };
}

describe("Alfred : réglages", () => {
  it("demande une adresse et un vrai jeton ; alfw_ permet d'écrire, alf_ seulement de lire", () => {
    expect(alfredConfig({})).toBeNull();
    expect(alfredConfig({ ALFRED_URL: "https://a.ch" })).toBeNull();
    expect(alfredConfig({ ALFRED_URL: "https://a.ch", ALFRED_API_TOKEN: "court" })).toBeNull();
    expect(alfredConfig({ ALFRED_URL: "https://a.ch", ALFRED_API_TOKEN: "alfcal_" + "x".repeat(43) })).toBeNull();
    expect(alfredConfig(ENV)).toEqual({ url: "https://alfred.exemple.ch", apiUrl: "https://alfred.exemple.ch", token: TOKEN, writable: true });
    expect(alfredConfig({ ...ENV, ALFRED_API_TOKEN: "alf_" + "y".repeat(43), ALFRED_API_URL: "http://alfred:3200" })).toMatchObject({ apiUrl: "http://alfred:3200", writable: false });
  });
});

describe("Alfred : lecture", () => {
  it("lit les calendriers et les événements avec le jeton, et ne garde que ce qu'il faut", async () => {
    const { fetcher, calls } = fakeFetch({
      "GET /api/v1/calendars": { body: [{ id: "local:1", name: "Perso", color: "#2f7cf6", source: "local", visible: true, readOnly: false, blocksBooking: true }, { id: "caldav:2", name: "Fériés", color: "javascript:x", source: "caldav", visible: false, readOnly: true }] },
      "GET /api/v1/events": { body: [{ id: "e1", address: "media://alfred/event/u1", occurrenceId: "2026-11-23T08:00:00.000Z", calendarId: "local:1", title: "Cours", start: "2026-11-23T08:00:00.000Z", end: "2026-11-23T09:00:00.000Z", allDay: false, location: "", description: "", recurring: true, repeat: "weekly" }] },
    });
    const data = await readCalendar(new Date("2026-11-23T00:00:00Z"), new Date("2026-11-30T00:00:00Z"), fetcher, ENV);
    expect(calls[0].init.headers).toMatchObject({ Authorization: `Bearer ${TOKEN}` });
    expect(calls[1].url).toBe("https://alfred.exemple.ch/api/v1/events?start=2026-11-23T00%3A00%3A00.000Z&end=2026-11-30T00%3A00%3A00.000Z");
    expect(data.writable).toBe(true);
    expect(data.alfredUrl).toBe("https://alfred.exemple.ch");
    expect(data.calendars[1]).toEqual({ id: "caldav:2", name: "Fériés", color: "#6f42e6", source: "caldav", visible: false, readOnly: true });
    expect(data.events).toEqual([expect.objectContaining({ key: "e1|2026-11-23T08:00:00.000Z", id: "e1", title: "Cours", recurring: true, repeat: "weekly" })]);
    expect(JSON.stringify(data)).not.toContain("media://");
  });

  it("dit clairement quand Alfred ne répond pas ou refuse le jeton", async () => {
    const down = fakeFetch({});
    await expect(readCalendar(new Date(), new Date(Date.now() + 1000), down.fetcher, ENV)).rejects.toMatchObject({ status: 502, message: "Alfred ne répond pas pour l'instant" });
    const refused = fakeFetch({ "GET /api/v1/calendars": { status: 401, body: { error: "Jeton invalide" } }, "GET /api/v1/events": { status: 401, body: {} } });
    await expect(readCalendar(new Date(), new Date(Date.now() + 1000), refused.fetcher, ENV)).rejects.toBeInstanceOf(AlfredError);
  });
});

describe("Alfred : écriture", () => {
  it("transmet la création et la suppression, et rend les refus d'Alfred tels quels", async () => {
    const { fetcher, calls } = fakeFetch({
      "POST /api/v1/events": { status: 201, body: { id: "e9" } },
      "DELETE /api/v1/events/e9": { body: { ok: true } },
    });
    const input = parseEventInput({ calendarId: "local:1", title: " Tournage ", start: "2026-11-25T09:00:00+01:00", end: "2026-11-25T11:00:00+01:00" })!;
    expect(await createEvent(input, fetcher, ENV)).toEqual({ id: "e9" });
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ calendarId: "local:1", title: "Tournage", start: "2026-11-25T08:00:00.000Z", end: "2026-11-25T10:00:00.000Z", allDay: false, location: "", description: "", repeat: "none" });
    await deleteEvent("e9", "this", "2026-11-25T08:00:00.000Z", fetcher, ENV);
    expect(calls[1].url).toBe("https://alfred.exemple.ch/api/v1/events/e9?scope=this&occurrenceId=2026-11-25T08%3A00%3A00.000Z");

    const readOnly = fakeFetch({ "POST /api/v1/events": { status: 403, body: { error: "Ce calendrier est en lecture seule" } } });
    await expect(createEvent(input, readOnly.fetcher, ENV)).rejects.toMatchObject({ status: 403, message: "Ce calendrier est en lecture seule" });
    const reader = fakeFetch({ "POST /api/v1/events": { status: 405, body: { error: "API en lecture seule" } } });
    await expect(createEvent(input, reader.fetcher, ENV)).rejects.toMatchObject({ status: 403 });
  });

  it("refuse un événement incomplet ou à l'envers avant de l'envoyer", () => {
    const base = { calendarId: "local:1", title: "A", start: "2026-11-25T09:00:00Z", end: "2026-11-25T10:00:00Z" };
    expect(parseEventInput(base)).not.toBeNull();
    expect(parseEventInput({ ...base, title: "  " })).toBeNull();
    expect(parseEventInput({ ...base, end: "2026-11-25T08:00:00Z" })).toBeNull();
    expect(parseEventInput({ ...base, start: "demain" })).toBeNull();
    expect(parseEventInput({ ...base, repeat: "hourly" })).toBeNull();
    expect(parseEventInput({ ...base, allDay: true })).toBeNull();
    expect(parseEventInput({ ...base, allDay: true, start: "2026-11-25", end: "2026-11-26" })).toMatchObject({ allDay: true, start: "2026-11-25", end: "2026-11-26" });
    expect(parseEventInput({ ...base, allDay: true, start: "2026-11-25", end: "2026-11-25" })).toBeNull();
    expect(parseEventInput(null)).toBeNull();
  });
});

describe("Alfred : appels", () => {
  it("crée la salle et demande l'entrée d'une personne, sur l'adresse publique d'Alfred seulement", async () => {
    expect(callsConfigured(ENV)).toBe(true);
    expect(callsConfigured({ ...ENV, ALFRED_API_TOKEN: "alf_" + "y".repeat(43) })).toBe(false);
    const { fetcher, calls } = fakeFetch({
      "POST /api/v1/video/rooms": { status: 201, body: { id: "r1", slug: "abcd-efgh-2345", title: "#general", url: "https://alfred.exemple.ch/v/abcd-efgh-2345" } },
      "POST /api/v1/video/rooms/abcd-efgh-2345/passes": { status: 201, body: { url: "https://alfred.exemple.ch/v/abcd-efgh-2345?pass=xyz", expiresAt: "" } },
    });
    expect(await createCallRoom("#general", fetcher, ENV)).toEqual({ slug: "abcd-efgh-2345", title: "#general" });
    expect(await callPass("abcd-efgh-2345", "Léa", fetcher, ENV)).toEqual({ url: "https://alfred.exemple.ch/v/abcd-efgh-2345?pass=xyz" });
    expect(JSON.parse(calls[1].init.body as string)).toEqual({ name: "Léa" });

    const elsewhere = fakeFetch({ "POST /api/v1/video/rooms/abcd-efgh-2345/passes": { status: 201, body: { url: "https://ailleurs.example/v/x" } } });
    await expect(callPass("abcd-efgh-2345", "Léa", elsewhere.fetcher, ENV)).rejects.toMatchObject({ status: 502 });
    const off = fakeFetch({ "POST /api/v1/video/rooms": { status: 503, body: { error: "Le serveur de visio n'est pas encore installé." } } });
    await expect(createCallRoom("x", off.fetcher, ENV)).rejects.toMatchObject({ status: 502, message: "Le serveur de visio n'est pas encore installé." });
  });
});

const JWT = "aaa.bbb.ccc";
const event = (over: Record<string, unknown>) => ({ id: "e1", occurrenceId: null, calendarId: "local:1", title: "Point", start: "2026-11-30T13:00:00.000Z", end: "2026-11-30T14:00:00.000Z", allDay: false, location: "", description: "", recurring: false, repeat: "none", ...over });

describe("Alfred : entrer dans une salle depuis l'écran d'appel de Lamio", () => {
  const PASS = { "POST /api/v1/video/rooms/abcd-efgh-2345/passes": { status: 201, body: { url: "https://alfred.exemple.ch/v/abcd-efgh-2345?pass=xyz" } } };

  it("demande un passage au nom de la personne, puis l'échange à la porte publique contre l'entrée, sans y montrer le jeton de Lamio", async () => {
    const { fetcher, calls } = fakeFetch({ ...PASS, "POST /api/public/video/rooms/abcd-efgh-2345/join": { body: { url: "wss://visio.exemple.ch/", token: JWT, identity: "g1", isHost: false, quality: "eco" } } });
    expect(await callEntry("abcd-efgh-2345", "Léa", fetcher, ENV)).toEqual({ url: "wss://visio.exemple.ch", token: JWT, quality: "eco", page: "https://alfred.exemple.ch/v/abcd-efgh-2345?pass=xyz" });
    expect(calls[1].url).toBe("https://alfred.exemple.ch/api/public/video/rooms/abcd-efgh-2345/join");
    expect(JSON.parse(calls[1].init.body as string)).toEqual({ pass: "xyz" });
    expect(JSON.stringify(calls[1].init.headers)).not.toContain(TOKEN);
  });

  it("passe par l'adresse interne d'Alfred quand il y en a une, et prend la qualité standard par défaut", async () => {
    const { fetcher, calls } = fakeFetch({ ...PASS, "POST /api/public/video/rooms/abcd-efgh-2345/join": { body: { url: "ws://127.0.0.1:7880", token: JWT } } });
    const entry = await callEntry("abcd-efgh-2345", "Léa", fetcher, { ...ENV, ALFRED_API_URL: "http://alfred:3200" });
    expect(entry).toMatchObject({ url: "ws://127.0.0.1:7880", quality: "standard" });
    expect(calls[1].url).toBe("http://alfred:3200/api/public/video/rooms/abcd-efgh-2345/join");
  });

  it("rend les refus d'Alfred avec ses mots, et n'accepte ni une adresse ni un jeton qui n'en sont pas", async () => {
    const closed = fakeFetch({ ...PASS, "POST /api/public/video/rooms/abcd-efgh-2345/join": { status: 410, body: { error: "Cette visio est terminée." } } });
    await expect(callEntry("abcd-efgh-2345", "Léa", closed.fetcher, ENV)).rejects.toMatchObject({ message: "Cette visio est terminée." });
    // Alfred compte les entrées par adresse, et toutes celles de Lamio viennent de son serveur : dit avec les mots de Lamio.
    const tooMany = fakeFetch({ ...PASS, "POST /api/public/video/rooms/abcd-efgh-2345/join": { status: 429, body: { error: "Trop de demandes. Réessayez un peu plus tard.", code: "rate_limited" } } });
    await expect(callEntry("abcd-efgh-2345", "Léa", tooMany.fetcher, ENV)).rejects.toMatchObject({ status: 429, message: "Trop d'entrées dans des appels en peu de temps. Réessaie dans quelques minutes." });
    const down = fakeFetch(PASS);
    await expect(callEntry("abcd-efgh-2345", "Léa", down.fetcher, ENV)).rejects.toMatchObject({ status: 502, message: "Alfred ne répond pas pour l'instant" });
    for (const body of [{ url: "https://visio.exemple.ch", token: JWT }, { url: "wss://visio.exemple.ch", token: "pas un jeton" }, { url: "wss://", token: JWT }, { waiting: true }]) {
      const odd = fakeFetch({ ...PASS, "POST /api/public/video/rooms/abcd-efgh-2345/join": { body } });
      await expect(callEntry("abcd-efgh-2345", "Léa", odd.fetcher, ENV)).rejects.toMatchObject({ status: 502, message: "Réponse d'Alfred illisible" });
    }
    const noPass = fakeFetch({ "POST /api/v1/video/rooms/abcd-efgh-2345/passes": { status: 201, body: { url: "https://alfred.exemple.ch/v/abcd-efgh-2345" } } });
    await expect(callEntry("abcd-efgh-2345", "Léa", noPass.fetcher, ENV)).rejects.toMatchObject({ status: 502 });
  });

  it("dit où en est un appel pour sa carte, sans rien inventer", async () => {
    const { fetcher } = fakeFetch({ "GET /api/v1/video/rooms/abcd-efgh-2345": { body: { slug: "abcd-efgh-2345", title: "x", status: "open", live: 2 } } });
    expect(await callStatus("abcd-efgh-2345", fetcher, ENV)).toEqual({ status: "open", live: 2 });
    const odd = fakeFetch({ "GET /api/v1/video/rooms/abcd-efgh-2345": { body: { status: 4, live: "2" } } });
    expect(await callStatus("abcd-efgh-2345", odd.fetcher, ENV)).toEqual({ status: "unavailable", live: null });
    expect(validSlug("abcd-efgh-2345")).toBe(true);
    expect(validSlug("../../etc")).toBe(false);
    expect(validSlug("abc")).toBe(false);
  });
});

describe("Alfred : la visio d'un événement", () => {
  it("crée la salle de l'événement et n'accepte qu'un lien de cet Alfred", async () => {
    const { fetcher, calls } = fakeFetch({ "POST /api/v1/video/rooms": { status: 201, body: { slug: "abcd-efgh-2345", url: "https://alfred.exemple.ch/v/abcd-efgh-2345", kind: "event" } } });
    expect(await createEventRoom("Point hebdo ".repeat(20), "2026-11-30T13:00:00.000Z", "2026-11-30T14:00:00.000Z", fetcher, ENV)).toEqual({ slug: "abcd-efgh-2345", url: "https://alfred.exemple.ch/v/abcd-efgh-2345" });
    const sent = JSON.parse(calls[0].init.body as string);
    expect(sent).toMatchObject({ start: "2026-11-30T13:00:00.000Z", end: "2026-11-30T14:00:00.000Z" });
    expect(sent.title).toHaveLength(120);
    for (const body of [{ slug: "abcd-efgh-2345", url: "https://ailleurs.example/v/abcd-efgh-2345" }, { slug: "../x", url: "https://alfred.exemple.ch/v/../x" }, {}]) {
      const odd = fakeFetch({ "POST /api/v1/video/rooms": { status: 201, body } });
      await expect(createEventRoom("x", "2026-11-30T13:00:00.000Z", "2026-11-30T14:00:00.000Z", odd.fetcher, ENV)).rejects.toMatchObject({ status: 502 });
    }
  });

  it("n'ouvre une salle à qui voit le calendrier que si un événement de ces jours-là la porte", async () => {
    const answers = {
      "GET /api/v1/calendars": { body: [{ id: "local:1", name: "Perso", color: "#2f7cf6", source: "local", visible: true, readOnly: false }] },
      "GET /api/v1/events": {
        body: [
          event({ id: "e1", location: "https://alfred.exemple.ch/v/abcd-efgh-2345" }),
          event({ id: "e2", location: "Studio", description: "Ordre du jour\nVisio : https://alfred.exemple.ch/v/wxyz-wxyz-2345" }),
          event({ id: "e3", location: "https://ailleurs.example/v/hhhh-hhhh-2345" }),
        ],
      },
    };
    const at = new Date("2026-11-30T13:00:00.000Z");
    const { fetcher, calls } = fakeFetch(answers);
    expect(await eventHasRoom("abcd-efgh-2345", at, fetcher, ENV)).toBe(true);
    // Two days each way around the event's start.
    expect(calls.find((c) => c.url.includes("/api/v1/events"))!.url).toBe("https://alfred.exemple.ch/api/v1/events?start=2026-11-28T13%3A00%3A00.000Z&end=2026-12-02T13%3A00%3A00.000Z");
    expect(await eventHasRoom("wxyz-wxyz-2345", at, fakeFetch(answers).fetcher, ENV)).toBe(true);
    // A link to another site that looks like a room, and a room no event carries: no.
    expect(await eventHasRoom("hhhh-hhhh-2345", at, fakeFetch(answers).fetcher, ENV)).toBe(false);
    expect(await eventHasRoom("zzzz-zzzz-2345", at, fakeFetch(answers).fetcher, ENV)).toBe(false);
    expect(await eventHasRoom("abcd-efgh-2345", at, fakeFetch(answers).fetcher, {})).toBe(false);
  });

  it("joint à un événement le rendez-vous pris en ligne, sans les annulés, et ne garde sa visio que si elle est chez cet Alfred", async () => {
    const { fetcher } = fakeFetch({
      "GET /api/v1/calendars": { body: [{ id: "local:1", name: "Perso", color: "#2f7cf6", source: "local", visible: true, readOnly: false }] },
      "GET /api/v1/events": { body: [event({ id: "e1" }), event({ id: "e2" }), event({ id: "e3" }), event({ id: "e4" })] },
      "GET /api/v1/bookings": {
        body: [
          { id: "b1", status: "confirmed", typeName: "Premier contact", name: "Camille Rey", email: "camille@exemple.ch", phone: "+41 79 000 00 00", eventId: "e1", videoUrl: "https://alfred.exemple.ch/v/abcd-efgh-2345" },
          { id: "b2", status: "cancelled", typeName: "Premier contact", name: "Annulé", email: "", phone: "", eventId: "e2", videoUrl: null },
          { id: "b3", status: "confirmed", typeName: "Séance", name: "Noé", email: "", phone: "", eventId: "e3", videoUrl: "https://ailleurs.example/v/abcd-efgh-2345" },
          { id: "b4", status: "confirmed", typeName: "Sans événement", name: "X", email: "", phone: "" },
        ],
      },
    });
    const data = await readCalendar(new Date("2026-11-30T00:00:00Z"), new Date("2026-12-01T00:00:00Z"), fetcher, ENV);
    expect(data.video).toBe(true);
    expect(data.events.map((e) => e.booking)).toEqual([
      { typeName: "Premier contact", name: "Camille Rey", email: "camille@exemple.ch", phone: "+41 79 000 00 00", videoUrl: "https://alfred.exemple.ch/v/abcd-efgh-2345" },
      undefined,
      { typeName: "Séance", name: "Noé", email: "", phone: "", videoUrl: null },
      undefined,
    ]);
  });

  it("montre le calendrier même si Alfred ne donne pas les rendez-vous, et sans visio quand le jeton ne permet que de lire", async () => {
    const { fetcher } = fakeFetch({ "GET /api/v1/calendars": { body: [] }, "GET /api/v1/events": { body: [event({ id: "e1" })] }, "GET /api/v1/bookings": { status: 403, body: { error: "Jeton en lecture" } } });
    const data = await readCalendar(new Date("2026-11-30T00:00:00Z"), new Date("2026-12-01T00:00:00Z"), fetcher, { ...ENV, ALFRED_API_TOKEN: "alf_" + "y".repeat(43) });
    expect(data.events).toHaveLength(1);
    expect(data.events[0].booking).toBeUndefined();
    expect(data.video).toBe(false);
    expect(data.writable).toBe(false);
  });
});

