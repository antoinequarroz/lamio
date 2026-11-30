import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as eventDoor } from "@/app/api/calendar/video/[slug]/join/route";
import { POST as start } from "@/app/api/conversations/[id]/call/route";
import type { CallEntry, CallStatus, RingingCall, ServerEvent, StartedCall } from "@/lib/types";
import { stillRings } from "@/server/calls";
import * as store from "@/server/db";
import { subscribe } from "@/server/events";
import { pushAlert } from "@/server/push/alert";
import { POST as cancel } from "./[slug]/cancel/route";
import { POST as decline } from "./[slug]/decline/route";
import { POST as join } from "./[slug]/join/route";
import { GET as state } from "./[slug]/route";
import { GET as ringing } from "./ringing/route";

/*
 * The routes of the calls, driven as Next drives them: the real handlers, the real database and the
 * real ring state. Three things are stand-ins: the session's cookie, Alfred (a fetch that answers as
 * its /api/v1 and the public door of its rooms do) and the notifications to the iPhones.
 */

// Who is asking: the cookie is read when the request arrives, like the one of a real request.
const session = vi.hoisted(() => ({ token: null as string | null }));
vi.mock("next/headers", () => ({
  cookies: async () => {
    const token = session.token;
    return { get: (name: string) => (name === "app_session" && token ? { name, value: token } : undefined), delete() {} };
  },
}));
vi.mock("@/server/push/alert", () => ({ pushAlert: vi.fn(async () => []) }));

const ALFRED = "https://alfred.exemple.ch";
const TOKEN = "alfw_" + "x".repeat(43);
const T0 = Date.parse("2026-11-29T10:00:00Z");

// ---- Alfred

type Asked = "rooms" | "passes" | "room" | "door" | "calendar";
type Forced = { status?: number; body: unknown } | "down";
const alfred = {
  /** How many people the video server counts in a room. */
  live: 0 as number | null,
  /** An answer to give instead of the usual one ("down": Alfred cannot be reached). */
  forced: {} as Partial<Record<Asked, Forced>>,
  /** Requests of this kind wait here until the test lets them through. */
  gate: null as { on: Asked; wait: Promise<void> } | null,
  held: 0,
  /** The passes Alfred remembers: all forgotten when it restarts. */
  known: new Set<string>(),
  events: [] as unknown[],
  asked: [] as { what: Asked; slug?: string; body?: Record<string, unknown> }[],
};
// Rooms and passes are never the same twice in a run: the ring state and the kept passes outlive a test.
let rooms = 0;
let passes = 0;
const LETTERS = "abcdefghijkmnpqrstuvwxyz";
const newSlug = () => `rte${LETTERS[++rooms % 24]}-${LETTERS[Math.floor(rooms / 24) % 24]}bbb-cc22`;
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const fakeAlfred = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const address = String(input).replace(ALFRED, "");
  const sent = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
  const room = /^\/api\/v1\/video\/rooms(?:\/([a-z0-9-]+)(\/passes)?)?$/.exec(address);
  const door = /^\/api\/public\/video\/rooms\/([a-z0-9-]+)\/join$/.exec(address);
  const what: Asked = door ? "door" : !room ? "calendar" : room[2] ? "passes" : room[1] ? "room" : "rooms";
  const slug = (door ?? room)?.[1];
  alfred.asked.push({ what, slug, body: sent });
  if (alfred.gate?.on === what) {
    alfred.held++;
    await alfred.gate.wait;
    alfred.held--;
  }
  const forced = alfred.forced[what];
  if (forced === "down") throw new Error("injoignable");
  if (forced) return answer(forced.body, forced.status);
  if (what === "rooms") return answer({ slug: newSlug(), title: sent?.title }, 201);
  if (what === "passes") {
    // Alfred's rule for a name (cleanGuestName in its server/video/service.ts): 1 to 50 characters, neither < nor >.
    const name = sent?.name;
    if (typeof name !== "string" || !name.trim() || name.length > 50 || /[<>]/.test(name)) return answer({ error: "Nom de la personne : 50 caractères au plus", code: "invalid" }, 400);
    const pass = `p${++passes}`;
    alfred.known.add(pass);
    return answer({ url: `${ALFRED}/v/${slug}?pass=${pass}` }, 201);
  }
  if (what === "room") return answer({ slug, title: "Appel", status: "open", live: alfred.live });
  // The door: the token names the pass it was given for (for Alfred, one pass is one participant). Unknown pass: a guest, asked for a name.
  if (what === "door") return typeof sent?.pass === "string" && alfred.known.has(sent.pass) ? answer({ url: "wss://visio.exemple.ch", token: `aaa.${sent.pass}.ccc`, quality: "standard" }) : answer({ error: "Indiquez votre nom (50 caractères au plus)", code: "invalid" }, 400);
  if (address === "/api/v1/calendars") return answer([{ id: "c1", name: "Perso", color: "#123456", source: "local", visible: true, readOnly: false }]);
  if (address.startsWith("/api/v1/events?")) return answer(alfred.events);
  if (address.startsWith("/api/v1/bookings?")) return answer([]);
  return answer({ error: "inconnu" }, 404);
}) as typeof fetch;

const asks = (what: Asked) => alfred.asked.filter((a) => a.what === what);

/** Holds Alfred's answers of one kind; the function returned lets them go. */
function hold(on: Asked) {
  let open!: () => void;
  alfred.gate = { on, wait: new Promise<void>((done) => (open = done)) };
  return () => {
    alfred.gate = null;
    open();
  };
}

// ---- The people, and what they are told

type Person = { id: string; name: string };
const names = new Map<string, string>();
const hearing: (() => void)[] = [];

function person(name: string, first = false): Person {
  const account = { email: `${name.replace(/\W/g, "").toLowerCase()}@exemple.ch`, name, salt: "s", hash: "h" };
  const user = first ? store.createFirstUser(account)! : store.createUser({ ...account, role: "member" })!;
  store.addSession(crypto.createHash("sha256").update(`tok-${user.id}`).digest("hex"), user.id, new Date(Date.now() + 86_400_000).toISOString());
  names.set(user.id, name);
  return user;
}

/** Ana and Bob, and their direct conversation. */
function direct() {
  const a = person("Ana", true);
  const b = person("Bob");
  return { a, b, dm: store.openDm(a.id, b.id).id };
}

/** A private channel #equipe of this many people; the first one is Ana. */
function group(size: number) {
  const people = ["Ana", "Bob", "Cleo", "Dan", "Eve", "Fay", "Gus", "Hal", "Ida"].slice(0, size).map((name, i) => person(name, i === 0));
  const id = store.createChannel({ name: "equipe", private: true, createdBy: people[0].id })!;
  for (const p of people.slice(1)) store.addMember(id, p.id);
  return { people, id };
}

/** The live events these people receive, as "Ana: cancelled" (the action of a call event, else its type). */
function hear(...people: Person[]) {
  const heard: string[] = [];
  for (const p of people) hearing.push(subscribe(p.id, (event: ServerEvent) => heard.push(`${p.name}: ${event.type === "call" ? event.action : event.type}`)));
  return heard;
}

/** What went to the iPhones, in order. */
const alerts = () => vi.mocked(pushAlert).mock.calls.map(([ids, alert]) => ({ to: ids.map((id) => names.get(id)).sort().join(", "), ...alert }));
const told = () => alerts().map((a) => `${a.title} → ${a.to}`);

// ---- The requests

const as = (who: Person | null) => void (session.token = who && `tok-${who.id}`);
const post = (body?: unknown) => new Request("http://localhost/x", { method: "POST", ...(body !== undefined && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
const at = (slug: string) => ({ params: Promise.resolve({ slug }) });
const read = async <T = Record<string, unknown>>(res: Response | Promise<Response>) => {
  const r = await res;
  return { status: r.status, body: (await r.json()) as T };
};

type Handler = (req: Request, ctx: { params: Promise<{ slug: string }> }) => Promise<Response>;
function ask<T = Record<string, unknown>>(who: Person | null, handler: Handler, slug: string) {
  as(who);
  return read<T>(handler(post(), at(slug)));
}
function startCall(who: Person | null, conversationId: string, video?: boolean) {
  as(who);
  return read<StartedCall>(start(post(video === undefined ? {} : { video }), { params: Promise.resolve({ id: conversationId }) }));
}
async function ringingFor(who: Person) {
  as(who);
  return (await read<{ calls: RingingCall[] }>(ringing())).body.calls;
}
const stateFor = async (who: Person, slug: string) => (await ask<CallStatus>(who, state, slug)).body;
function door(who: Person | null, slug: string, when: unknown = "2026-11-30T10:00:00.000Z") {
  as(who);
  return read<CallEntry & { error?: string }>(eventDoor(post({ at: when }), at(slug)));
}

/** Lets the requests under way go as far as they can: to the end, or to an answer of Alfred that is held. */
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done));
};
/** Time passes: the clock moves, and what was set for later runs (the 45 seconds of a ring). */
const wait = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await settle();
};
const freshDatabase = () => void (process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "app-test-")));

beforeEach(() => {
  freshDatabase();
  process.env.ALFRED_URL = ALFRED;
  process.env.ALFRED_API_TOKEN = TOKEN;
  Object.assign(alfred, { live: 0, forced: {}, gate: null, held: 0, known: new Set<string>(), events: [], asked: [] });
  session.token = null;
  vi.mocked(pushAlert).mockClear();
  vi.stubGlobal("fetch", fakeAlfred);
  // No real timer is ever set: a ring's 45 seconds pass when a test says so.
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(T0);
});

afterEach(() => {
  for (const off of hearing.splice(0)) off();
  vi.useRealTimers();
});

afterAll(() => {
  delete process.env.ALFRED_URL;
  delete process.env.ALFRED_API_TOKEN;
});

describe("appels : qui peut quoi", () => {
  it("sans session : 401 sur chaque route", async () => {
    const { a, dm } = direct();
    const { slug } = (await startCall(a, dm)).body.call;
    expect((await startCall(null, dm)).status).toBe(401);
    for (const handler of [join, decline, cancel, state]) expect((await ask(null, handler, slug)).status).toBe(401);
    as(null);
    expect((await ringing()).status).toBe(401);
    expect((await door(null, slug)).status).toBe(401);
  });

  it("hors de la conversation, ou pour une salle inconnue : 404, et rien ne bouge", async () => {
    const { people, id } = group(3);
    const [a, b] = people;
    const z = person("Zoé");
    const { slug } = (await startCall(a, id)).body.call;
    const heard = hear(a, b, z);
    const before = { told: told(), asked: alfred.asked.length };
    for (const handler of [state, join, decline, cancel]) expect(await ask(z, handler, slug)).toEqual({ status: 404, body: { error: "Appel introuvable" } });
    expect(await startCall(z, id)).toEqual({ status: 404, body: { error: "Conversation introuvable" } });
    for (const unknown of ["zzzz-zzzz-zzzz", "x", "Pas Une Salle"]) for (const handler of [state, join, decline, cancel]) expect((await ask(a, handler, unknown)).status).toBe(404);
    // Only the person who started a call calls it off.
    expect(await ask(b, cancel, slug)).toEqual({ status: 404, body: { error: "Appel introuvable" } });
    expect(heard).toEqual([]);
    expect(told()).toEqual(before.told);
    expect(alfred.asked.length).toBe(before.asked);
    expect((await ringingFor(b)).map((r) => r.call.slug)).toEqual([slug]);
    expect(await ringingFor(z)).toEqual([]);
  });

  it("appels pas branchés (pas de jeton, ou un jeton qui ne fait que lire) : pas d'appel, et rien ne sonne", async () => {
    const { a, b, dm } = direct();
    await startCall(a, dm);
    expect(await ringingFor(b)).toHaveLength(1);
    for (const token of [undefined, "alf_" + "y".repeat(43)]) {
      if (token) process.env.ALFRED_API_TOKEN = token;
      else delete process.env.ALFRED_API_TOKEN;
      expect(await startCall(a, dm)).toEqual({ status: 404, body: { error: "Les appels ne sont pas branchés" } });
      expect(await ringingFor(b)).toEqual([]);
    }
  });
});

describe("lancer un appel", () => {
  it("répond l'appel, ceux qu'il fait sonner et l'entrée de celui qui appelle, déjà prise ; cette entrée n'est pas une réponse", async () => {
    const { a, b, dm } = direct();
    const heard = hear(a, b);
    const started = await startCall(a, dm, false);
    const { slug } = started.body.call;
    expect(started).toEqual({
      status: 200,
      body: { call: { slug, title: "Ana · Bob", video: false }, rings: [b.id], entry: { url: "wss://visio.exemple.ch", token: expect.stringMatching(/^aaa\.p\d+\.ccc$/), quality: "standard", page: expect.stringContaining(`${ALFRED}/v/${slug}?pass=p`) } },
    });
    // Alfred in this order: the room, my pass, the door. Only then the card, its live event and the ring.
    expect(alfred.asked.map((x) => x.what)).toEqual(["rooms", "passes", "door"]);
    expect(store.listMessages(dm).messages.map((m) => m.call?.slug)).toEqual([slug]);
    expect(heard).toEqual(["Ana: message", "Bob: message"]);
    expect(alerts()).toEqual([{ to: "Bob", id: `call-${slug}`, title: "Ana t'appelle", body: "Appel audio dans Lamio. Touche pour répondre.", url: `/c/${dm}`, thread: "call", urgent: true, expiresAt: T0 + 45_000 }]);
    expect(await ringingFor(b)).toEqual([{ call: started.body.call, conversationId: dm, messageId: expect.any(Number), fromId: a.id, at: new Date(T0).toISOString(), ringsFor: 45_000 }]);
    expect(await ringingFor(a)).toEqual([]);
    // For the ring, the caller has dealt with the call from its start: settled, like someone who took it. But not an answer:
    expect(stillRings(slug, a.id)).toBe(false);
    // The room counts nobody yet (the caller is still connecting): were that entry an answer, the call would read "ended" four seconds later.
    await wait(10_000);
    expect(await stateFor(b, slug)).toEqual({ status: "open", live: 0, cancelled: false, declined: [] });
    // Coming back into my own call (a reload, another device) is not an answer either, while it rings or after.
    for (const until of [20_000, 50_000]) {
      await wait(T0 + until - Date.now());
      expect((await ask<CallEntry>(a, join, slug)).body.token).toBe(started.body.entry.token);
      await wait(5_000);
      expect(await stateFor(b, slug)).toMatchObject({ status: "open", live: 0 });
    }
  });

  it("pas de carte, pas de sonnerie, pas de notification quand celui qui appelle ne peut pas entrer", async () => {
    const { a, b, dm } = direct();
    const heard = hear(a, b);
    const refusals: [Partial<Record<Asked, Forced>>, number, string][] = [
      // The video server down, the room full, too many entries: Alfred's door says those to a visitor ("Réessayez…"), Lamio in its own words.
      [{ door: { status: 503, body: { error: "Le serveur de visio ne répond pas. Réessayez dans un instant.", code: "server_unavailable" } } }, 503, "Le serveur de visio ne répond pas. Réessaie dans un instant."],
      [{ door: { status: 409, body: { error: "Cette visio est complète (4 participants au plus).", code: "full" } } }, 409, "Cet appel est complet. Réessaie quand quelqu'un l'aura quitté."],
      [{ door: { status: 429, body: { error: "Trop de demandes. Réessayez un peu plus tard.", code: "rate_limited" } } }, 429, "Trop d'entrées dans des appels en peu de temps. Réessaie dans quelques minutes."],
      // Its other refusals are said as they are.
      [{ door: { status: 503, body: { error: "La visio n'est pas disponible pour le moment.", code: "unavailable" } } }, 503, "La visio n'est pas disponible pour le moment."],
      [{ door: "down" }, 502, "Alfred ne répond pas pour l'instant"],
      // And when Alfred gives no pass, or no room.
      [{ passes: { status: 503, body: { error: "La visio n'est pas disponible pour le moment." } } }, 502, "La visio n'est pas disponible pour le moment."],
      [{ rooms: { status: 500, body: { error: "panne" } } }, 502, "panne"],
    ];
    // Ana and Bob in turn: one person starts six calls a minute at most.
    for (const [i, [forced, status, error]] of refusals.entries()) {
      alfred.forced = forced;
      expect(await startCall(i % 2 ? b : a, dm)).toEqual({ status, body: { error } });
    }
    expect(store.listMessages(dm).messages).toEqual([]);
    expect(heard).toEqual([]);
    expect(told()).toEqual([]);
    for (const who of [a, b]) expect(await ringingFor(who)).toEqual([]);
    await wait(46_000);
    expect(told()).toEqual([]);
  });

  it("un nom qu'Alfred refuserait est nettoyé avant de lui être donné", async () => {
    const lea = person("Léa  <3", true);
    const bob = person("Bob");
    expect((await startCall(lea, store.openDm(lea.id, bob.id).id)).status).toBe(200);
    expect(asks("passes").map((x) => x.body)).toEqual([{ name: "Léa 3" }]);
  });

  it("un appel vidéo, sauf quand l'audio seul est demandé", async () => {
    const { a, dm } = direct();
    // Nothing said, or video asked: a video call, whose card says nothing more. Only { video: false } makes an audio call, and its card says so.
    for (const video of [undefined, true]) expect((await startCall(a, dm, video)).body.call).not.toHaveProperty("video");
    expect((await startCall(a, dm, false)).body.call.video).toBe(false);
    expect(store.listMessages(dm).messages.map((m) => m.call?.video)).toEqual([undefined, undefined, false]);
    expect(alerts().map((x) => x.body)).toEqual(["Appel vidéo dans Lamio. Touche pour répondre.", "Appel vidéo dans Lamio. Touche pour répondre.", "Appel audio dans Lamio. Touche pour répondre."]);
  });

  it("pas plus de six appels lancés par minute et par personne : le septième n'est pas demandé à Alfred", async () => {
    const { a, dm } = direct();
    for (let i = 0; i < 6; i++) expect((await startCall(a, dm)).status).toBe(200);
    const asked = alfred.asked.length;
    expect(await startCall(a, dm)).toEqual({ status: 429, body: { error: "Trop d'appels en peu de temps. Réessaie dans une minute." } });
    expect(alfred.asked.length).toBe(asked);
    expect(told()).toEqual(Array(6).fill("Ana t'appelle → Bob"));
    await wait(60_001);
    expect((await startCall(a, dm)).status).toBe(200);
  });
});

describe("lancer un appel là où un autre sonne déjà pour moi", () => {
  it("« Appeler » prend cet appel au lieu d'appeler en travers : une carte, une salle, et rien ne sonne dans l'autre sens", async () => {
    const { a, b, dm } = direct();
    const first = (await startCall(a, dm)).body;
    await wait(10_000);
    const heard = hear(a, b);
    const back = await startCall(b, dm);
    expect(back).toEqual({ status: 200, body: { call: first.call, rings: [], entry: expect.objectContaining({ token: expect.stringMatching(/^aaa\.p\d+\.ccc$/), page: expect.stringContaining(`/v/${first.call.slug}?pass=`) }) } });
    expect(back.body.entry.token).not.toBe(first.entry.token);
    expect(store.listMessages(dm).messages.filter((m) => m.call)).toHaveLength(1);
    expect(asks("rooms")).toHaveLength(1);
    // The same bookkeeping as "Accepter": Bob's devices stop ringing, his iPhone says he answered, and the call is answered.
    expect(heard).toEqual(["Bob: answered"]);
    expect(told()).toEqual(["Ana t'appelle → Bob", "Appel d'Ana → Bob"]);
    expect(await ringingFor(b)).toEqual([]);
    alfred.live = 0;
    await wait(4_000);
    expect(await stateFor(a, first.call.slug)).toMatchObject({ status: "ended", cancelled: false });
  });

  it("raccroché pendant qu'on interroge Alfred : rien ne sonne plus ici, c'est un nouvel appel", async () => {
    const { a, b, dm } = direct();
    const first = (await startCall(a, dm)).body;
    const open = hold("passes");
    as(b);
    const pending = read<StartedCall>(start(post({}), { params: Promise.resolve({ id: dm }) }));
    await settle();
    expect(alfred.held).toBe(1);
    expect((await ask(a, cancel, first.call.slug)).status).toBe(200);
    open();
    const mine = await pending;
    expect(mine).toMatchObject({ status: 200, body: { call: { title: "Bob · Ana" }, rings: [a.id] } });
    expect(mine.body.call.slug).not.toBe(first.call.slug);
    expect(store.listMessages(dm).messages.map((m) => m.call?.slug)).toEqual([first.call.slug, mine.body.call.slug]);
    expect(told()).toEqual(["Ana t'appelle → Bob", "Appel manqué d'Ana → Bob", "Bob t'appelle → Ana"]);
  });

  it("deux personnes s'appellent au même instant : une seule carte, l'une prend l'appel de l'autre", async () => {
    const { a, b, dm } = direct();
    const open = hold("passes");
    as(a);
    const one = read<StartedCall>(start(post({}), { params: Promise.resolve({ id: dm }) }));
    as(b);
    const two = read<StartedCall>(start(post({}), { params: Promise.resolve({ id: dm }) }));
    await settle();
    // Both have their room and wait for their pass: neither call is posted yet.
    expect(alfred.held).toBe(2);
    expect(store.listMessages(dm).messages).toEqual([]);
    open();
    const answers = [await one, await two];
    expect(answers.map((x) => x.status)).toEqual([200, 200]);
    const cards = store.listMessages(dm).messages.filter((m) => m.call);
    expect(cards).toHaveLength(1);
    const caller = answers.find((x) => x.body.rings.length)!;
    const other = answers.find((x) => x !== caller)!;
    expect(caller.body.call.slug).toBe(cards[0].call!.slug);
    expect(other.body).toMatchObject({ call: { slug: caller.body.call.slug }, rings: [] });
    expect(other.body.entry.page).toContain(`/v/${caller.body.call.slug}?pass=`);
    // One ring, one way. The second room stays in Alfred, empty.
    expect(told().filter((t) => t.includes("t'appelle"))).toHaveLength(1);
    expect(asks("rooms")).toHaveLength(2);
  });

  it("un appel qui sonne ailleurs, ou qui est déjà fini ici, n'y change rien : c'est un nouvel appel", async () => {
    const { people, id } = group(3);
    const [a, b, c] = people;
    // Ana's call rings Cleo in their direct conversation: Cleo's call in the channel is another call.
    await startCall(a, store.openDm(a.id, c.id).id);
    const there = (await startCall(c, id)).body;
    expect(there.rings.map((x) => names.get(x)).sort()).toEqual(["Ana", "Bob"]);
    // Bob answers at 3 s, then everyone leaves. At 20 s that call is young enough to ring Ana, but it is over.
    await wait(3_000);
    await ask(b, join, there.call.slug);
    await wait(17_000);
    alfred.live = 0;
    const again = (await startCall(a, id)).body;
    expect(again.call.slug).not.toBe(there.call.slug);
    expect(again.rings.map((x) => names.get(x)).sort()).toEqual(["Bob", "Cleo"]);
  });
});

describe("répondre", () => {
  it("« Accepter » : mon entrée, dite à mes appareils seulement, et mon iPhone ne dit plus « t'appelle »", async () => {
    const { a, b, dm } = direct();
    const started = (await startCall(a, dm)).body;
    const { slug } = started.call;
    const heard = hear(a, b);
    const mine = await ask<CallEntry>(b, join, slug);
    expect(mine).toEqual({ status: 200, body: { url: "wss://visio.exemple.ch", token: expect.stringMatching(/^aaa\.p\d+\.ccc$/), quality: "standard", page: expect.stringContaining(`${ALFRED}/v/${slug}?pass=p`) } });
    expect(heard).toEqual(["Bob: answered"]);
    expect(alerts()[1]).toEqual({ to: "Bob", id: `call-${slug}`, title: "Appel d'Ana", body: "Tu as répondu.", url: `/c/${dm}`, thread: "call", quiet: true });
    expect(await ringingFor(b)).toEqual([]);
    // Nothing more at the 45th second: nobody is left for whom it rings.
    await wait(46_000);
    expect(told()).toEqual(["Ana t'appelle → Bob", "Appel d'Ana → Bob"]);
    // A late "Rejoindre" says nothing to the iPhone.
    await ask(b, join, slug);
    expect(told()).toHaveLength(2);
  });

  it("un passage par personne et par appel : la même personne garde son identité, deux personnes en ont deux", async () => {
    const { people, id } = group(3);
    const [a, b, c] = people;
    const started = (await startCall(a, id)).body;
    const { slug } = started.call;
    const tokens = { a: started.entry.token, b: (await ask<CallEntry>(b, join, slug)).body.token, c: (await ask<CallEntry>(c, join, slug)).body.token };
    expect(new Set(Object.values(tokens)).size).toBe(3);
    // A retry, a reload, another device: the same pass again, so the same participant for Alfred.
    expect((await ask<CallEntry>(b, join, slug)).body.token).toBe(tokens.b);
    expect((await ask<CallEntry>(a, join, slug)).body.token).toBe(tokens.a);
    expect(asks("passes")).toHaveLength(3);
    expect(asks("door")).toHaveLength(5);
    // Alfred restarts and forgets its passes: a new one is asked, once, and kept in turn.
    alfred.known.clear();
    const after = (await ask<CallEntry>(b, join, slug)).body.token;
    expect(after).not.toBe(tokens.b);
    expect((await ask<CallEntry>(b, join, slug)).body.token).toBe(after);
    expect(asks("passes")).toHaveLength(4);
  });

  it("l'entrée qui croise le raccroché : 410, pas une réponse, et « Appel manqué » sur mon iPhone", async () => {
    const { a, b, dm } = direct();
    const { slug } = (await startCall(a, dm)).body.call;
    const heard = hear(a, b);
    const open = hold("passes");
    as(b);
    const pending = read(join(post(), at(slug)));
    await settle();
    expect(alfred.held).toBe(1);
    // Ana, who still hears it ring, hangs up while Alfred is asked for Bob's entry.
    expect(await ask(a, cancel, slug)).toEqual({ status: 200, body: { ok: true } });
    expect(heard).toEqual(["Ana: cancelled", "Bob: cancelled"]);
    expect(told()).toEqual(["Ana t'appelle → Bob"]);
    open();
    expect(await pending).toEqual({ status: 410, body: { error: "L'appel est terminé." } });
    expect(heard).toHaveLength(2);
    expect(await stateFor(b, slug)).toEqual({ status: "ended", live: 0, cancelled: true, declined: [] });
    expect(await ask(b, join, slug)).toEqual({ status: 410, body: { error: "L'appel est terminé." } });
    // Bob counted as answering when the others would have been told: his iPhone learns it now, once.
    expect(told()).toEqual(["Ana t'appelle → Bob", "Appel manqué d'Ana → Bob"]);
    await wait(46_000);
    expect(told()).toHaveLength(2);
  });

  it("la 45e seconde passe pendant que j'entre : pas d'« Appel manqué » pour moi", async () => {
    const { a, b, dm } = direct();
    const { slug } = (await startCall(a, dm)).body.call;
    await wait(44_900);
    const open = hold("passes");
    as(b);
    const pending = read(join(post(), at(slug)));
    await settle();
    expect(alfred.held).toBe(1);
    await wait(200);
    expect(told()).toEqual(["Ana t'appelle → Bob"]);
    open();
    expect((await pending).status).toBe(200);
    expect(told()).toEqual(["Ana t'appelle → Bob", "Appel d'Ana → Bob"]);
  });

  it("entrée refusée (salle pleine, Alfred illisible) : je n'ai pas répondu, ça sonne encore, et c'est un appel manqué à la fin", async () => {
    const { a, b, dm } = direct();
    const { slug } = (await startCall(a, dm)).body.call;
    const heard = hear(a, b);
    await wait(20_000);
    alfred.forced = { door: { status: 409, body: { error: "Cette visio est complète (4 participants au plus)." } } };
    expect(await ask(b, join, slug)).toEqual({ status: 409, body: { error: "Cet appel est complet. Réessaie quand quelqu'un l'aura quitté." } });
    // A 200 that is not Alfred speaking (an empty answer, the page of a proxy): an error said, not a crash.
    alfred.forced = { door: { body: null } };
    expect(await ask(b, join, slug)).toEqual({ status: 502, body: { error: "Réponse d'Alfred illisible" } });
    expect(heard).toEqual([]);
    expect((await ringingFor(b)).map((r) => r.call.slug)).toEqual([slug]);
    expect(await stateFor(a, slug)).toEqual({ status: "open", live: 0, cancelled: false, declined: [] });
    await wait(25_000);
    expect(told()).toEqual(["Ana t'appelle → Bob", "Appel manqué d'Ana → Bob"]);
  });

  it("entrée refusée alors que la 45e seconde est passée : sa minuterie m'avait laissé de côté, mon iPhone apprend l'appel manqué", async () => {
    const { a, b, dm } = direct();
    const { slug } = (await startCall(a, dm)).body.call;
    await wait(44_900);
    alfred.forced = { door: "down" };
    const open = hold("door");
    as(b);
    const pending = read(join(post(), at(slug)));
    await settle();
    expect(alfred.held).toBe(1);
    // The ring ends while Bob is entering: its timer says nothing to someone who counts as answering.
    await wait(200);
    expect(told()).toEqual(["Ana t'appelle → Bob"]);
    open();
    expect(await pending).toEqual({ status: 502, body: { error: "Alfred ne répond pas pour l'instant" } });
    // He did not get in, and nothing is left to tell him later: said now, once.
    expect(alerts().slice(1)).toEqual([{ to: "Bob", id: `call-${slug}`, title: "Appel manqué d'Ana", body: "Touche pour ouvrir la conversation et rappeler.", url: `/c/${dm}`, thread: "call", quiet: true }]);
    await wait(60_000);
    expect(told()).toHaveLength(2);
  });

  it("… et quand l'appel se poursuit sans moi (salle pleine) : « Appel en cours », comme pour ceux qui n'ont pas bougé", async () => {
    const { people, id } = group(4);
    const [a, b, , d] = people;
    const { slug } = (await startCall(a, id)).body.call;
    await ask(b, join, slug);
    alfred.live = 2;
    await wait(44_900);
    alfred.forced = { door: { status: 409, body: { error: "Cette visio est complète (4 participants au plus).", code: "full" } } };
    const open = hold("door");
    as(d);
    const pending = read(join(post(), at(slug)));
    await settle();
    expect(alfred.held).toBe(1);
    await wait(200);
    expect(told().slice(2)).toEqual(["Appel en cours → Cleo"]);
    open();
    expect((await pending).status).toBe(409);
    await settle();
    expect(told().slice(2)).toEqual(["Appel en cours → Cleo", "Appel en cours → Dan"]);
    expect(alerts()[3]).toEqual({ to: "Dan", id: `call-${slug}`, title: "Appel en cours", body: "Ana est en appel dans #equipe. Touche pour rejoindre.", url: `/c/${id}`, thread: "call", quiet: true });
    // Refused a moment later, he is not told a second time: the ring is over, and its word has been said.
    expect((await ask(d, join, slug)).status).toBe(409);
    await wait(60_000);
    expect(told()).toHaveLength(4);
  });

  it("deux de mes appareils acceptent au même instant, l'un est refusé et l'autre entre : mon iPhone apprend que j'ai répondu", async () => {
    const { a, b, dm } = direct();
    const { slug } = (await startCall(a, dm)).body.call;
    const heard = hear(a, b);
    const open = hold("door");
    as(b);
    const refused = read(join(post(), at(slug)));
    await settle();
    expect(alfred.held).toBe(1);
    // Only that first request stays held, and Alfred will refuse it: the second device gets in meanwhile.
    alfred.gate = null;
    expect((await ask(b, join, slug)).status).toBe(200);
    expect(heard).toEqual(["Bob: answered"]);
    // Not said by this one: the call no longer rang for Bob when it came, he was entering on the first device.
    expect(told()).toEqual(["Ana t'appelle → Bob"]);
    alfred.forced = { door: "down" };
    open();
    expect((await refused).status).toBe(502);
    expect(alerts().slice(1)).toEqual([{ to: "Bob", id: `call-${slug}`, title: "Appel d'Ana", body: "Tu as répondu.", url: `/c/${dm}`, thread: "call", quiet: true }]);
    expect(await ringingFor(b)).toEqual([]);
    await wait(46_000);
    expect(told()).toHaveLength(2);
  });
});

describe("refuser", () => {
  it("dit à ceux que l'appel faisait sonner et à celui qui appelle ; mon iPhone ne dit plus « t'appelle »", async () => {
    const { people, id } = group(3);
    const [a, b, c] = people;
    const { slug } = (await startCall(a, id)).body.call;
    const heard = hear(a, b, c);
    expect(await ask(b, decline, slug)).toEqual({ status: 200, body: { ok: true } });
    expect(heard).toEqual(["Ana: declined", "Bob: declined", "Cleo: declined"]);
    expect(alerts()[1]).toEqual({ to: "Bob", id: `call-${slug}`, title: "Appel d'Ana", body: "Tu as refusé cet appel.", url: `/c/${id}`, thread: "call", quiet: true });
    expect(await stateFor(a, slug)).toEqual({ status: "open", live: 0, cancelled: false, declined: [b.id] });
    expect(await ringingFor(b)).toEqual([]);
    expect((await ringingFor(c)).map((r) => r.call.slug)).toEqual([slug]);
    // Said twice (two devices): the iPhone is told once.
    await ask(b, decline, slug);
    expect(told()).toEqual(["Ana t'appelle → Bob, Cleo", "Appel d'Ana → Bob"]);
    // At the 45th second it is a missed call for Cleo alone.
    await wait(45_000);
    expect(told()).toEqual(["Ana t'appelle → Bob, Cleo", "Appel d'Ana → Bob", "Appel manqué d'Ana → Cleo"]);
  });

  it("« Refuser » sur un appareil pendant qu'un autre des miens demande à entrer : mon iPhone apprend le refus quand cette entrée échoue", async () => {
    const { a, b, dm } = direct();
    const { slug } = (await startCall(a, dm)).body.call;
    alfred.forced = { door: "down" };
    const open = hold("door");
    as(b);
    const entering = read(join(post(), at(slug)));
    await settle();
    expect(alfred.held).toBe(1);
    // The refusal finds Bob entering: nothing rings for him then, and nothing is said to his iPhone yet.
    expect(await ask(b, decline, slug)).toEqual({ status: 200, body: { ok: true } });
    expect(told()).toEqual(["Ana t'appelle → Bob"]);
    open();
    expect((await entering).status).toBe(502);
    expect(alerts().slice(1)).toEqual([{ to: "Bob", id: `call-${slug}`, title: "Appel d'Ana", body: "Tu as refusé cet appel.", url: `/c/${dm}`, thread: "call", quiet: true }]);
    expect(await stateFor(a, slug)).toEqual({ status: "open", live: 0, cancelled: false, declined: [b.id] });
    await wait(46_000);
    expect(told()).toHaveLength(2);
  });

  it("la sonnerie et le refus comptent les mêmes personnes : canal privé de 7, 8 et 9", async () => {
    for (const [size, rung] of [[7, 6], [8, 7], [9, 0]]) {
      freshDatabase();
      vi.mocked(pushAlert).mockClear();
      const { people, id } = group(size);
      const started = (await startCall(people[0], id)).body;
      expect(started.rings).toHaveLength(rung);
      expect((await ringingFor(people[1])).length).toBe(rung ? 1 : 0);
      const heard = hear(people[0], people[2]);
      expect((await ask(people[1], decline, started.call.slug)).status).toBe(200);
      // Told exactly when it rang: the caller, and the others it rang.
      expect(heard).toEqual(rung ? ["Ana: declined", "Cleo: declined"] : []);
      expect(told().map((t) => t.split(" → ")[0])).toEqual(rung ? ["Ana t'appelle", "Appel d'Ana"] : []);
      expect(alerts()[0]?.to.split(", ").length ?? 0).toBe(rung);
    }
  });
});

describe("raccrocher avant que quelqu'un réponde", () => {
  it("seulement par celui qui a lancé l'appel, dit une seule fois, « Appel manqué » à ceux pour qui il sonnait encore", async () => {
    const { people, id } = group(4);
    const [a, b, , d] = people;
    const { slug } = (await startCall(a, id)).body.call;
    await ask(b, decline, slug);
    const heard = hear(...people);
    expect((await ask(b, cancel, slug)).status).toBe(404);
    expect(heard).toEqual([]);
    expect(await ask(a, cancel, slug)).toEqual({ status: 200, body: { ok: true } });
    expect(heard).toEqual(["Ana: cancelled", "Bob: cancelled", "Cleo: cancelled", "Dan: cancelled"]);
    expect(told()).toEqual(["Ana t'appelle → Bob, Cleo, Dan", "Appel d'Ana → Bob", "Appel manqué d'Ana → Cleo, Dan"]);
    expect(alerts()[2]).toMatchObject({ id: `call-${slug}`, quiet: true, url: `/c/${id}` });
    // The page says it twice when it closes (the button, then the page going away): once is enough.
    expect(await ask(a, cancel, slug)).toEqual({ status: 200, body: { ok: true } });
    expect(heard).toHaveLength(4);
    expect(told()).toHaveLength(3);
    // Over for everyone, and Alfred was never asked about the room.
    expect(await stateFor(d, slug)).toEqual({ status: "ended", live: 0, cancelled: true, declined: [b.id] });
    expect(await ask(d, join, slug)).toEqual({ status: 410, body: { error: "L'appel est terminé." } });
    expect(await ringingFor(d)).toEqual([]);
    expect(asks("room")).toEqual([]);
    await wait(46_000);
    expect(told()).toHaveLength(3);
  });

  it("sans effet quand deux personnes sont dans l'appel : elles le gardent, et il peut encore être rejoint", async () => {
    const { people, id } = group(4);
    const [a, b, c, d] = people;
    const { slug } = (await startCall(a, id)).body.call;
    await ask(b, join, slug);
    await ask(c, join, slug);
    alfred.live = 2;
    const heard = hear(...people);
    const before = told();
    expect(await ask(a, cancel, slug)).toEqual({ status: 200, body: { ok: true } });
    expect(heard).toEqual([]);
    expect(told()).toEqual(before);
    expect(await stateFor(d, slug)).toEqual({ status: "open", live: 2, cancelled: false, declined: [] });
    expect((await ringingFor(d)).map((r) => r.call.slug)).toEqual([slug]);
    // For Dan it rings its time, then the call is on, not missed. And he can still join.
    await wait(45_000);
    expect(told().slice(before.length)).toEqual(["Appel en cours → Dan"]);
    expect((await ask(d, join, slug)).status).toBe(200);
  });

  it("une seule personne a répondu, ou Alfred ne sait pas dire : l'appel est fini comme avant", async () => {
    for (const inRoom of [1, 0, null, "down"] as const) {
      freshDatabase();
      vi.mocked(pushAlert).mockClear();
      const { people, id } = group(4);
      const [a, b, , d] = people;
      const { slug } = (await startCall(a, id)).body.call;
      await ask(b, join, slug);
      if (inRoom === "down") alfred.forced = { room: "down" };
      else alfred.live = inRoom;
      const heard = hear(...people);
      expect(await ask(a, cancel, slug)).toEqual({ status: 200, body: { ok: true } });
      expect(heard).toEqual(["Ana: cancelled", "Bob: cancelled", "Cleo: cancelled", "Dan: cancelled"]);
      expect(told().at(-1)).toBe("Appel manqué d'Ana → Cleo, Dan");
      expect(await stateFor(d, slug)).toEqual({ status: "ended", live: 0, cancelled: true, declined: [] });
      expect((await ask(d, join, slug)).status).toBe(410);
      alfred.forced = {};
    }
  });

  it("après la sonnerie (« Pas de réponse », puis celui qui appelle s'en va) : la carte l'apprend, sans second « Appel manqué »", async () => {
    const { a, b, dm } = direct();
    const { slug } = (await startCall(a, dm)).body.call;
    await wait(60_000);
    expect(told()).toEqual(["Ana t'appelle → Bob", "Appel manqué d'Ana → Bob"]);
    const heard = hear(a, b);
    expect((await ask(a, cancel, slug)).status).toBe(200);
    expect(heard).toEqual(["Ana: cancelled", "Bob: cancelled"]);
    expect(told()).toHaveLength(2);
    expect(await stateFor(b, slug)).toMatchObject({ status: "ended", cancelled: true });
    // A minute and a half after its start, a call is no longer called off.
    await wait(31_000);
    expect((await ask(a, cancel, slug)).status).toBe(404);
  });
});

describe("à la 45e seconde", () => {
  it("« Appel manqué » à ceux pour qui il sonne encore, sans rien demander à Alfred ; rien quand tout le monde a répondu ou refusé", async () => {
    const { people, id } = group(4);
    const [a, b, c, d] = people;
    const first = (await startCall(a, id)).body.call.slug;
    await wait(44_999);
    expect(told()).toEqual(["Ana t'appelle → Bob, Cleo, Dan"]);
    await wait(1);
    expect(told()).toEqual(["Ana t'appelle → Bob, Cleo, Dan", "Appel manqué d'Ana → Bob, Cleo, Dan"]);
    expect(alerts()[1]).toEqual({ to: "Bob, Cleo, Dan", id: `call-${first}`, title: "Appel manqué d'Ana", body: "Touche pour ouvrir la conversation et rappeler.", url: `/c/${id}`, thread: "call", quiet: true });
    expect(asks("room")).toEqual([]);
    expect(await ringingFor(b)).toEqual([]);

    const second = (await startCall(a, id)).body.call.slug;
    await ask(b, join, second);
    await ask(c, decline, second);
    await ask(d, join, second);
    vi.mocked(pushAlert).mockClear();
    const asked = alfred.asked.length;
    await wait(45_000);
    expect(told()).toEqual([]);
    expect(alfred.asked.length).toBe(asked);
  });

  it("« Appel en cours » quand d'autres ont répondu et y sont ; « Appel manqué » si la salle est vide ou si Alfred ne dit rien", async () => {
    for (const [inRoom, title] of [[2, "Appel en cours"], [1, "Appel en cours"], [0, "Appel manqué d'Ana"], [null, "Appel manqué d'Ana"], ["down", "Appel manqué d'Ana"]] as const) {
      freshDatabase();
      const { people, id } = group(4);
      const [a, b, c] = people;
      const { slug } = (await startCall(a, id)).body.call;
      await ask(b, join, slug);
      await ask(c, decline, slug);
      if (inRoom === "down") alfred.forced = { room: "down" };
      else alfred.live = inRoom;
      vi.mocked(pushAlert).mockClear();
      await wait(45_000);
      expect(told()).toEqual([`${title} → Dan`]);
      if (title === "Appel en cours") expect(alerts()[0]).toEqual({ to: "Dan", id: `call-${slug}`, title, body: "Ana est en appel dans #equipe. Touche pour rejoindre.", url: `/c/${id}`, thread: "call", quiet: true });
      alfred.forced = {};
    }
  });

  it("celui qui répond pendant qu'on interroge Alfred n'est plus prévenu", async () => {
    const { people, id } = group(3);
    const [a, b, c] = people;
    const { slug } = (await startCall(a, id)).body.call;
    await ask(b, join, slug);
    alfred.live = 2;
    vi.mocked(pushAlert).mockClear();
    const open = hold("room");
    await wait(45_000);
    expect(alfred.held).toBe(1);
    expect((await ask(c, join, slug)).status).toBe(200);
    open();
    await settle();
    expect(told()).toEqual([]);
  });

  it("celui qui appelle raccroche pendant qu'on interroge Alfred : « Appel manqué » à ceux pour qui il sonnait jusque-là, pas « Appel en cours »", async () => {
    const { people, id } = group(4);
    const [a, b] = people;
    const { slug } = (await startCall(a, id)).body.call;
    await ask(b, join, slug);
    alfred.live = 1;
    vi.mocked(pushAlert).mockClear();
    const heard = hear(...people);
    const open = hold("room");
    await wait(45_000);
    expect(alfred.held).toBe(1);
    // Only the timer's question stays held: the cancel route asks Alfred too (Bob answered), and is answered.
    alfred.gate = null;
    expect(await ask(a, cancel, slug)).toEqual({ status: 200, body: { ok: true } });
    expect(heard).toEqual(["Ana: cancelled", "Bob: cancelled", "Cleo: cancelled", "Dan: cancelled"]);
    // The call has rung its time: the cancel route tells no iPhone, it leaves that to the timer.
    expect(told()).toEqual([]);
    open();
    await settle();
    expect(alerts()).toEqual([{ to: "Cleo, Dan", id: `call-${slug}`, title: "Appel manqué d'Ana", body: "Touche pour ouvrir la conversation et rappeler.", url: `/c/${id}`, thread: "call", quiet: true }]);
    expect(await stateFor(b, slug)).toEqual({ status: "ended", live: 0, cancelled: true, declined: [] });
  });

  it("celui qui entrait est refusé pendant qu'on interroge Alfred : son entrée le lui dit, la minuterie ne le redit pas", async () => {
    const { people, id } = group(4);
    const [a, b, , d] = people;
    const { slug } = (await startCall(a, id)).body.call;
    await ask(b, join, slug);
    alfred.live = 2;
    await wait(44_900);
    vi.mocked(pushAlert).mockClear();
    // Dan is entering when the ring ends: its timer leaves him out, and its question to Alfred is held in turn.
    const refuse = hold("door");
    as(d);
    const pending = read(join(post(), at(slug)));
    await settle();
    const resume = hold("room");
    await wait(200);
    expect(alfred.held).toBe(2);
    expect(told()).toEqual([]);
    alfred.forced = { door: { status: 409, body: { error: "Cette visio est complète (4 participants au plus).", code: "full" } } };
    // His own question to Alfred, after the refusal, is not held: only the timer's still is.
    refuse();
    expect((await pending).status).toBe(409);
    await settle();
    expect(told()).toEqual(["Appel en cours → Dan"]);
    resume();
    await settle();
    expect(told()).toEqual(["Appel en cours → Dan", "Appel en cours → Cleo"]);
  });
});

describe("l'état d'un appel", () => {
  it("dit toujours s'il est annulé et qui l'a refusé, avec ce qu'Alfred dit de la salle", async () => {
    const { people, id } = group(3);
    const [a, b, c] = people;
    const { slug } = (await startCall(a, id)).body.call;
    alfred.live = 1;
    expect(await stateFor(c, slug)).toEqual({ status: "open", live: 1, cancelled: false, declined: [] });
    await ask(b, decline, slug);
    expect(await stateFor(a, slug)).toEqual({ status: "open", live: 1, cancelled: false, declined: [b.id] });
    alfred.forced = { room: { body: { status: "ended", live: null } } };
    expect(await stateFor(a, slug)).toEqual({ status: "ended", live: null, cancelled: false, declined: [b.id] });
    // Alfred's refusals and its unreadable answers are errors said, never a crash.
    alfred.forced = { room: { body: null } };
    expect(await ask(a, state, slug)).toEqual({ status: 502, body: { error: "Réponse d'Alfred illisible" } });
    alfred.forced = { room: { status: 404, body: { error: "Visio introuvable" } } };
    expect(await ask(a, state, slug)).toEqual({ status: 404, body: { error: "Visio introuvable" } });
    alfred.forced = { room: "down" };
    expect(await ask(a, state, slug)).toEqual({ status: 502, body: { error: "Alfred ne répond pas pour l'instant" } });
    // Answered, then left by everyone: over four seconds after the answer, although the room stays open in Alfred.
    alfred.forced = {};
    alfred.live = 0;
    await ask(c, join, slug);
    await wait(3_999);
    expect(await stateFor(a, slug)).toEqual({ status: "open", live: 0, cancelled: false, declined: [b.id] });
    await wait(1);
    expect(await stateFor(a, slug)).toEqual({ status: "ended", live: 0, cancelled: false, declined: [b.id] });
  });

  it("raccroché pendant qu'on interroge Alfred : dit quand même", async () => {
    const { a, b, dm } = direct();
    const { slug } = (await startCall(a, dm)).body.call;
    alfred.live = 1;
    const open = hold("room");
    as(b);
    const pending = read<CallStatus>(state(post(), at(slug)));
    await settle();
    expect(alfred.held).toBe(1);
    await ask(a, cancel, slug);
    open();
    expect((await pending).body).toEqual({ status: "ended", live: 0, cancelled: true, declined: [] });
  });
});

describe("ce qui sonne pour moi", () => {
  it("avec le temps qu'il reste, compté par le serveur ; plus rien après 45 secondes", async () => {
    const { a, b, dm } = direct();
    const { slug } = (await startCall(a, dm)).body.call;
    await wait(10_000);
    expect(await ringingFor(b)).toMatchObject([{ call: { slug }, fromId: a.id, at: new Date(T0).toISOString(), ringsFor: 35_000 }]);
    await wait(34_999);
    expect(await ringingFor(b)).toMatchObject([{ ringsFor: 1 }]);
    await wait(1);
    expect(await ringingFor(b)).toEqual([]);
    // Nobody had answered: Alfred was not asked.
    expect(asks("room")).toEqual([]);
  });

  it("un appel pris puis quitté par tout le monde ne sonne plus ; celui où l'on se parle sonne encore", async () => {
    const { people, id } = group(3);
    const [a, b, c] = people;
    const { slug } = (await startCall(a, id)).body.call;
    await wait(3_000);
    await ask(b, join, slug);
    await wait(17_000);
    alfred.live = 2;
    expect(await ringingFor(c)).toMatchObject([{ call: { slug }, ringsFor: 25_000 }]);
    alfred.forced = { room: "down" };
    expect(await ringingFor(c)).toHaveLength(1);
    alfred.forced = {};
    alfred.live = 0;
    expect(await ringingFor(c)).toEqual([]);
    expect(await stateFor(c, slug)).toEqual({ status: "ended", live: 0, cancelled: false, declined: [] });
    // Only the call that had an answer was asked of Alfred, once each time.
    expect(asks("room").map((x) => x.slug)).toEqual([slug, slug, slug, slug]);
  });
});

describe("la porte de la salle d'un événement", () => {
  const eventWith = (slug: string) => ({ id: "e1", occurrenceId: null, calendarId: "c1", title: "Point", start: "2026-11-30T10:00:00.000Z", end: "2026-11-30T11:00:00.000Z", allDay: false, location: "", description: `${ALFRED}/v/${slug}`, recurring: false });

  it("refuse la salle d'un appel de conversation, même écrite dans un événement", async () => {
    const { a, b, dm } = direct();
    const z = person("Zoé");
    for (const u of [b, z]) store.setModuleAccess("agenda", u.id, true);
    const { slug } = (await startCall(a, dm)).body.call;
    alfred.events = [eventWith(slug)];
    const asked = alfred.asked.length;
    // Zoé does not read that conversation. Its own people do not enter this way either: their door is the call's.
    for (const who of [z, b, a]) expect(await door(who, slug)).toEqual({ status: 404, body: { error: "Visio introuvable" } });
    expect(alfred.asked.length).toBe(asked);
    expect((await ask(z, join, slug)).status).toBe(404);
  });

  it("ouvre la salle d'un événement, avec le même passage gardé par personne ; une date impossible répond 404", async () => {
    const a = person("Ana", true);
    const b = person("Bob");
    const c = person("Cleo");
    store.setModuleAccess("agenda", c.id, true);
    const slug = "evnt-room-2345";
    alfred.events = [eventWith(slug)];
    const one = await door(a, slug);
    expect(one).toEqual({ status: 200, body: { url: "wss://visio.exemple.ch", token: expect.stringMatching(/^aaa\.p\d+\.ccc$/), quality: "standard", page: expect.stringContaining(`${ALFRED}/v/${slug}?pass=p`) } });
    expect((await door(a, slug)).body.token).toBe(one.body.token);
    expect(asks("passes")).toHaveLength(1);
    expect(asks("door")).toHaveLength(2);
    // Someone else has their own pass: for Alfred two participants, and neither takes the other's place in the room.
    const other = await door(c, slug);
    expect(other.status).toBe(200);
    expect(other.body.token).not.toBe(one.body.token);
    expect((await door(c, slug)).body.token).toBe(other.body.token);
    expect(asks("passes").map((x) => x.body)).toEqual([{ name: "Ana" }, { name: "Cleo" }]);
    // Who has no access to the calendar does not get in.
    expect((await door(b, slug)).status).toBe(403);
    const asked = alfred.asked.length;
    for (const when of ["+275760-09-13T00:00:00.000Z", "-271821-04-20T00:00:00.000Z", "n'importe quand", 12, null]) expect(await door(a, slug, when)).toEqual({ status: 404, body: { error: "Visio introuvable" } });
    expect(alfred.asked.length).toBe(asked);
    alfred.events = [];
    expect((await door(a, slug)).status).toBe(404);
  });
});
