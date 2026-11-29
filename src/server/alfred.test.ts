import { afterEach, describe, expect, it, vi } from "vitest";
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

// One person per case: a pass is kept per person and call, for the whole run.
const lea = (id: string) => ({ id, name: "Léa" });

/**
 * Alfred's passes and the public door of its rooms, as server/video/service.ts of Alfred behaves: a
 * pass is known until Alfred restarts, and with an unknown one the door takes whoever knocks for a
 * guest (asked for a name with a 400, since Lamio sends none). The token names the pass it was given
 * for. `amnesic`: an Alfred that forgets every pass at once.
 */
function fakeDoor({ guest = { status: 400, body: { error: "Indiquez votre nom (50 caractères au plus)", code: "invalid", fields: { name: "Indiquez votre nom (50 caractères au plus)" } } }, amnesic = false }: { guest?: { status?: number; body: unknown }; amnesic?: boolean } = {}) {
  const known = new Set<string>();
  const asked: { path: string; body: { name?: string; pass?: string } }[] = [];
  let issued = 0;
  let down = false;
  const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetcher = (async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    const body = JSON.parse(init.body as string) as { name?: string; pass?: string };
    asked.push({ path, body });
    const room = /^\/api\/v1\/video\/rooms\/([a-z0-9-]+)\/passes$/.exec(path);
    if (room) {
      if (down) return answer({ error: "La visio n'est pas disponible pour le moment." }, 503);
      const pass = `p${++issued}`;
      if (!amnesic) known.add(pass);
      return answer({ url: `https://alfred.exemple.ch/v/${room[1]}?pass=${pass}` }, 201);
    }
    return body.pass && known.has(body.pass) ? answer({ url: "wss://visio.exemple.ch", token: `aaa.${body.pass}.ccc`, quality: "standard" }) : answer(guest.body, guest.status);
  }) as unknown as typeof fetch;
  const count = (end: "/passes" | "/join") => asked.filter((a) => a.path.endsWith(end)).length;
  return { fetcher, asked, count, restart: () => known.clear(), setDown: (value: boolean) => void (down = value) };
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
    // Alfred refuse un nom avec < ou >, un caractère de contrôle ou plus de 50 caractères : il part nettoyé.
    await callPass("abcd-efgh-2345", "  Léa\t<3 ", fetcher, ENV);
    expect(JSON.parse(calls[2].init.body as string)).toEqual({ name: "Léa 3" });
    await callPass("abcd-efgh-2345", "x".repeat(80), fetcher, ENV);
    expect(JSON.parse(calls[3].init.body as string).name).toHaveLength(50);

    const elsewhere = fakeFetch({ "POST /api/v1/video/rooms/abcd-efgh-2345/passes": { status: 201, body: { url: "https://ailleurs.example/v/x" } } });
    await expect(callPass("abcd-efgh-2345", "Léa", elsewhere.fetcher, ENV)).rejects.toMatchObject({ status: 502 });
    const off = fakeFetch({ "POST /api/v1/video/rooms": { status: 503, body: { error: "Le serveur de visio n'est pas encore installé." } } });
    await expect(createCallRoom("x", off.fetcher, ENV)).rejects.toMatchObject({ status: 502, message: "Le serveur de visio n'est pas encore installé." });
  });

  it("un 200 qui n'est pas d'Alfred (vide, ou la page d'un proxy) est une réponse illisible, jamais une erreur de programme", async () => {
    const empty = fakeFetch({
      "GET /api/v1/video/rooms/abcd-efgh-2345": { body: null },
      "POST /api/v1/video/rooms/abcd-efgh-2345/passes": { body: null },
      "POST /api/v1/video/rooms": { body: "ok" },
      "GET /api/v1/calendars": { body: null },
      "GET /api/v1/events": { body: null },
    });
    await expect(callStatus("abcd-efgh-2345", empty.fetcher, ENV)).rejects.toMatchObject({ status: 502, message: "Réponse d'Alfred illisible" });
    await expect(callPass("abcd-efgh-2345", "Léa", empty.fetcher, ENV)).rejects.toMatchObject({ status: 502, message: "Réponse d'Alfred illisible" });
    await expect(createCallRoom("x", empty.fetcher, ENV)).rejects.toMatchObject({ status: 502, message: "Réponse d'Alfred illisible" });
    await expect(readCalendar(new Date("2026-11-23T00:00:00Z"), new Date("2026-11-30T00:00:00Z"), empty.fetcher, ENV)).rejects.toMatchObject({ status: 502, message: "Réponse d'Alfred illisible" });
    const page = (async () => new Response("<html>Maintenance</html>", { status: 200, headers: { "content-type": "text/html" } })) as unknown as typeof fetch;
    await expect(callStatus("abcd-efgh-2345", page, ENV)).rejects.toMatchObject({ status: 502, message: "Réponse d'Alfred illisible" });
    await expect(callEntry("abcd-efgh-2345", lea("page"), page, ENV)).rejects.toMatchObject({ status: 502, message: "Réponse d'Alfred illisible" });
  });
});

const JWT = "aaa.bbb.ccc";
const event = (over: Record<string, unknown>) => ({ id: "e1", occurrenceId: null, calendarId: "local:1", title: "Point", start: "2026-11-30T13:00:00.000Z", end: "2026-11-30T14:00:00.000Z", allDay: false, location: "", description: "", recurring: false, repeat: "none", ...over });

describe("Alfred : entrer dans une salle depuis l'écran d'appel de Lamio", () => {
  const PASS = { "POST /api/v1/video/rooms/abcd-efgh-2345/passes": { status: 201, body: { url: "https://alfred.exemple.ch/v/abcd-efgh-2345?pass=xyz" } } };

  it("demande un passage au nom de la personne, puis l'échange à la porte publique contre l'entrée, sans y montrer le jeton de Lamio", async () => {
    const { fetcher, calls } = fakeFetch({ ...PASS, "POST /api/public/video/rooms/abcd-efgh-2345/join": { body: { url: "wss://visio.exemple.ch/", token: JWT, identity: "g1", isHost: false, quality: "eco" } } });
    expect(await callEntry("abcd-efgh-2345", lea("u1"), fetcher, ENV)).toEqual({ url: "wss://visio.exemple.ch", token: JWT, quality: "eco", page: "https://alfred.exemple.ch/v/abcd-efgh-2345?pass=xyz" });
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ name: "Léa" });
    expect(calls[1].url).toBe("https://alfred.exemple.ch/api/public/video/rooms/abcd-efgh-2345/join");
    expect(JSON.parse(calls[1].init.body as string)).toEqual({ pass: "xyz" });
    expect(JSON.stringify(calls[1].init.headers)).not.toContain(TOKEN);
  });

  it("passe par l'adresse interne d'Alfred quand il y en a une, et prend la qualité standard par défaut", async () => {
    const { fetcher, calls } = fakeFetch({ ...PASS, "POST /api/public/video/rooms/abcd-efgh-2345/join": { body: { url: "ws://127.0.0.1:7880", token: JWT } } });
    const entry = await callEntry("abcd-efgh-2345", lea("u2"), fetcher, { ...ENV, ALFRED_API_URL: "http://alfred:3200" });
    expect(entry).toMatchObject({ url: "ws://127.0.0.1:7880", quality: "standard" });
    expect(calls[1].url).toBe("http://alfred:3200/api/public/video/rooms/abcd-efgh-2345/join");
  });

  it("rend les refus d'Alfred avec ses mots, et n'accepte ni une adresse ni un jeton qui n'en sont pas", async () => {
    const closed = fakeFetch({ ...PASS, "POST /api/public/video/rooms/abcd-efgh-2345/join": { status: 410, body: { error: "Cette visio est terminée." } } });
    await expect(callEntry("abcd-efgh-2345", lea("u3"), closed.fetcher, ENV)).rejects.toMatchObject({ status: 410, message: "Cette visio est terminée." });
    // Alfred compte les entrées par adresse, et toutes celles de Lamio viennent de son serveur : dit avec les mots de Lamio.
    const tooMany = fakeFetch({ ...PASS, "POST /api/public/video/rooms/abcd-efgh-2345/join": { status: 429, body: { error: "Trop de demandes. Réessayez un peu plus tard.", code: "rate_limited" } } });
    await expect(callEntry("abcd-efgh-2345", lea("u4"), tooMany.fetcher, ENV)).rejects.toMatchObject({ status: 429, message: "Trop d'entrées dans des appels en peu de temps. Réessaie dans quelques minutes." });
    // Salle pleine : le nombre de places est un réglage d'Alfred, Lamio ne le répète pas.
    const full = fakeFetch({ ...PASS, "POST /api/public/video/rooms/abcd-efgh-2345/join": { status: 409, body: { error: "Cette visio est complète (4 participants au plus).", code: "full" } } });
    await expect(callEntry("abcd-efgh-2345", lea("u5"), full.fetcher, ENV)).rejects.toMatchObject({ status: 409, message: "Cet appel est complet. Réessaie quand quelqu'un l'aura quitté." });
    // Son serveur de visio est en panne : la porte le dit à un visiteur (« Réessayez… »), Lamio le dit à sa façon, en tutoyant.
    const engineDown = fakeFetch({ ...PASS, "POST /api/public/video/rooms/abcd-efgh-2345/join": { status: 503, body: { error: "Le serveur de visio ne répond pas. Réessayez dans un instant.", code: "server_unavailable" } } });
    await expect(callEntry("abcd-efgh-2345", lea("u9"), engineDown.fetcher, ENV)).rejects.toMatchObject({ status: 503, message: "Le serveur de visio ne répond pas. Réessaie dans un instant." });
    // Un autre 503 (la visio coupée dans Alfred) garde ses mots et son statut.
    const off = fakeFetch({ ...PASS, "POST /api/public/video/rooms/abcd-efgh-2345/join": { status: 503, body: { error: "La visio n'est pas disponible pour le moment.", code: "unavailable" } } });
    await expect(callEntry("abcd-efgh-2345", lea("u10"), off.fetcher, ENV)).rejects.toMatchObject({ status: 503, message: "La visio n'est pas disponible pour le moment." });
    const down = fakeFetch(PASS);
    await expect(callEntry("abcd-efgh-2345", lea("u6"), down.fetcher, ENV)).rejects.toMatchObject({ status: 502, message: "Alfred ne répond pas pour l'instant" });
    for (const [i, body] of [{ url: "https://visio.exemple.ch", token: JWT }, { url: "wss://visio.exemple.ch", token: "pas un jeton" }, { url: "wss://", token: JWT }, { waiting: true }].entries()) {
      const odd = fakeFetch({ ...PASS, "POST /api/public/video/rooms/abcd-efgh-2345/join": { body } });
      await expect(callEntry("abcd-efgh-2345", lea(`u7-${i}`), odd.fetcher, ENV)).rejects.toMatchObject({ status: 502, message: "Réponse d'Alfred illisible" });
    }
    const noPass = fakeFetch({ "POST /api/v1/video/rooms/abcd-efgh-2345/passes": { status: 201, body: { url: "https://alfred.exemple.ch/v/abcd-efgh-2345" } } });
    await expect(callEntry("abcd-efgh-2345", lea("u8"), noPass.fetcher, ENV)).rejects.toMatchObject({ status: 502, message: "Réponse d'Alfred illisible" });
    // Sans passage dedans, rien n'a été présenté à la porte.
    expect(noPass.calls).toHaveLength(1);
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

describe("Alfred : un passage par personne et par appel", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("la même personne deux fois : un seul passage demandé, donc la même identité dans la salle ; deux personnes, deux passages", async () => {
    const alfred = fakeDoor();
    const first = await callEntry("pass-aaaa-2345", { id: "lea", name: "Léa" }, alfred.fetcher, ENV);
    const again = await callEntry("pass-aaaa-2345", { id: "lea", name: "Léa" }, alfred.fetcher, ENV);
    expect(alfred.count("/passes")).toBe(1);
    expect(alfred.count("/join")).toBe(2);
    expect(again).toEqual(first);
    const marc = await callEntry("pass-aaaa-2345", { id: "marc", name: "Marc" }, alfred.fetcher, ENV);
    expect(alfred.count("/passes")).toBe(2);
    expect(marc.page).not.toBe(first.page);
    expect(marc.token).not.toBe(first.token);
    // Le passage vaut pour un appel : dans une autre salle, la même personne en demande un autre.
    const elsewhere = await callEntry("pass-bbbb-2345", { id: "lea", name: "Léa" }, alfred.fetcher, ENV);
    expect(alfred.count("/passes")).toBe(3);
    expect(elsewhere.page).toContain("/v/pass-bbbb-2345?pass=");
  });

  it("deux demandes en même temps pour la même personne ne demandent qu'un passage à Alfred", async () => {
    const alfred = fakeDoor();
    const [mac, iphone] = await Promise.all([callEntry("pass-cccc-2345", lea("lea"), alfred.fetcher, ENV), callEntry("pass-cccc-2345", lea("lea"), alfred.fetcher, ENV)]);
    expect(alfred.count("/passes")).toBe(1);
    expect(alfred.count("/join")).toBe(2);
    expect(mac.page).toBe(iphone.page);
  });

  it("Alfred a redémarré et ne connaît plus le passage : un nouveau, échangé une seule fois", async () => {
    const alfred = fakeDoor();
    const before = await callEntry("pass-dddd-2345", lea("lea"), alfred.fetcher, ENV);
    alfred.restart();
    const after = await callEntry("pass-dddd-2345", lea("lea"), alfred.fetcher, ENV);
    // L'ancien passage présenté une fois, refusé, puis un nouveau demandé et présenté.
    expect(alfred.count("/passes")).toBe(2);
    expect(alfred.count("/join")).toBe(3);
    expect(after.page).not.toBe(before.page);
    expect(after.token).toBe(`aaa.${new URL(after.page).searchParams.get("pass")}.ccc`);
    // Le nouveau est gardé à son tour.
    expect(await callEntry("pass-dddd-2345", lea("lea"), alfred.fetcher, ENV)).toEqual(after);
    expect(alfred.count("/passes")).toBe(2);
  });

  it("deux demandes qui tombent ensemble sur un passage oublié en redemandent un seul", async () => {
    const alfred = fakeDoor();
    await callEntry("pass-eeee-2345", lea("lea"), alfred.fetcher, ENV);
    alfred.restart();
    const [a, b] = await Promise.all([callEntry("pass-eeee-2345", lea("lea"), alfred.fetcher, ENV), callEntry("pass-eeee-2345", lea("lea"), alfred.fetcher, ENV)]);
    expect(alfred.count("/passes")).toBe(2);
    expect(a.page).toBe(b.page);
  });

  it("jamais de boucle, et jamais la salle d'attente ni la question du nom pour l'écran d'appel", async () => {
    // Un Alfred qui ne reconnaît aucun passage, de l'une et l'autre façon dont sa porte répond à un invité.
    for (const [i, guest] of [undefined, { body: { waiting: true, ticket: "t1", hostPresent: false } }].entries()) {
      const alfred = fakeDoor({ guest, amnesic: true });
      const steps = () => alfred.asked.map((a) => a.path.split("/").pop());
      await expect(callEntry("pass-ffff-2345", lea(`perdue-${i}`), alfred.fetcher, ENV)).rejects.toMatchObject({ status: 502, message: "Réponse d'Alfred illisible" });
      // Un passage, la porte, un second passage, la porte, et c'est tout.
      expect(steps()).toEqual(["passes", "join", "passes", "join"]);
      // À la demande suivante : le passage gardé, la porte, un seul autre passage, la porte.
      await expect(callEntry("pass-ffff-2345", lea(`perdue-${i}`), alfred.fetcher, ENV)).rejects.toMatchObject({ status: 502, message: "Réponse d'Alfred illisible" });
      expect(steps().slice(4)).toEqual(["join", "passes", "join"]);
    }
  });

  it("un passage qu'Alfred n'a pas donné n'est pas gardé, un refus à la porte ne fait pas perdre le passage", async () => {
    const alfred = fakeDoor();
    alfred.setDown(true);
    await expect(callEntry("pass-gggg-2345", lea("lea"), alfred.fetcher, ENV)).rejects.toMatchObject({ status: 502, message: "La visio n'est pas disponible pour le moment." });
    alfred.setDown(false);
    const entry = await callEntry("pass-gggg-2345", lea("lea"), alfred.fetcher, ENV);
    expect(alfred.count("/passes")).toBe(2);
    // Salle pleine au retour : c'est le même passage qui sera présenté plus tard, donc la même place.
    const full = fakeFetch({ "POST /api/public/video/rooms/pass-gggg-2345/join": { status: 409, body: { error: "Cette visio est complète (4 participants au plus).", code: "full" } } });
    await expect(callEntry("pass-gggg-2345", lea("lea"), full.fetcher, ENV)).rejects.toMatchObject({ status: 409 });
    expect(JSON.parse(full.calls[0].init.body as string)).toEqual({ pass: new URL(entry.page).searchParams.get("pass") });
    expect(await callEntry("pass-gggg-2345", lea("lea"), alfred.fetcher, ENV)).toEqual(entry);
    expect(alfred.count("/passes")).toBe(2);
  });

  it("gardé onze heures (Alfred l'oublie au bout de douze), et jamais plus de 2000 à la fois", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const T0 = Date.parse("2026-11-29T10:00:00Z");
    vi.setSystemTime(T0);
    const alfred = fakeDoor();
    const first = await callEntry("pass-hhhh-2345", lea("lea"), alfred.fetcher, ENV);
    vi.setSystemTime(T0 + 11 * 3_600_000 - 1000);
    expect((await callEntry("pass-hhhh-2345", lea("lea"), alfred.fetcher, ENV)).page).toBe(first.page);
    vi.setSystemTime(T0 + 11 * 3_600_000);
    const later = await callEntry("pass-hhhh-2345", lea("lea"), alfred.fetcher, ENV);
    expect(later.page).not.toBe(first.page);
    expect(alfred.count("/passes")).toBe(2);

    // 2000 autres personnes après elle : son passage est le plus ancien, il part ; celui de la suivante reste.
    for (let i = 0; i < 2000; i++) await callEntry("pass-hhhh-2345", lea(`p${i}`), alfred.fetcher, ENV);
    expect(alfred.count("/passes")).toBe(2002);
    await callEntry("pass-hhhh-2345", lea("p0"), alfred.fetcher, ENV);
    expect(alfred.count("/passes")).toBe(2002);
    expect((await callEntry("pass-hhhh-2345", lea("lea"), alfred.fetcher, ENV)).page).not.toBe(later.page);
    expect(alfred.count("/passes")).toBe(2003);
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

  it("une date qu'aucun calendrier ne porte n'a pas de salle, et Alfred n'est pas dérangé pour elle", async () => {
    const answers = {
      "GET /api/v1/calendars": { body: [] },
      "GET /api/v1/events": { body: [event({ location: "https://alfred.exemple.ch/v/abcd-efgh-2345" })] },
    };
    // Les limites de Date (les deux jours autour n'existent pas), au-delà des années à quatre chiffres, et pas une date du tout.
    for (const at of ["+275760-09-13T00:00:00.000Z", "-271821-04-20T00:00:00.000Z", "+275760-09-10T00:00:00.000Z", "+010000-01-01T00:00:00.000Z", "-000001-06-01T00:00:00.000Z", "pas une date"]) {
      const { fetcher, calls } = fakeFetch(answers);
      expect(await eventHasRoom("abcd-efgh-2345", new Date(at), fetcher, ENV)).toBe(false);
      expect(calls).toHaveLength(0);
    }
    // Aux bords de ce qui s'écrit avec quatre chiffres, la question est encore posée.
    for (const at of ["0001-01-03T00:00:00.000Z", "9999-12-29T00:00:00.000Z"]) expect(await eventHasRoom("abcd-efgh-2345", new Date(at), fakeFetch(answers).fetcher, ENV)).toBe(true);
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

