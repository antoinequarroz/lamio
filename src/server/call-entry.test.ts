import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerEvent } from "@/lib/types";
import { AlfredError, callEntry, callStatus } from "./alfred";
import { enterCall, ringingFor, ringingNow, tellSettled } from "./call-entry";
import { callAnswered, cancelCall, declineCall, settleCall, stillRings } from "./calls";
import * as store from "./db";
import { subscribe } from "./events";
import { pushAlert } from "./push/alert";

// Alfred is not asked here: what it answers is decided by each case. The rest of the module stays real.
vi.mock("./alfred", async (original) => ({ ...(await original<typeof import("./alfred")>()), callEntry: vi.fn(), callStatus: vi.fn() }));
vi.mock("./push/alert", () => ({ pushAlert: vi.fn(async () => []) }));

const ENTRY = { url: "wss://visio.exemple.ch", token: "aaa.bbb.ccc", quality: "standard" as const, page: "https://alfred.exemple.ch/v/x?pass=p" };
const T0 = Date.parse("2026-11-29T10:00:00Z");
const HOUR = 3_600_000;

// The ring state lives for the whole run: one room per call, never the same twice.
let rooms = 0;
const LETTERS = "abcdefghijkmnpqrstuvwxyz";
const newSlug = () => `ent${LETTERS[++rooms % 24]}-${LETTERS[Math.floor(rooms / 24) % 24]}bbb-cc22`;

beforeEach(() => {
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "app-test-"));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  vi.mocked(pushAlert).mockClear();
  vi.mocked(callEntry).mockReset().mockResolvedValue(ENTRY);
  vi.mocked(callStatus).mockReset().mockResolvedValue({ status: "open", live: 1 });
});

afterEach(() => {
  vi.useRealTimers();
});

function team() {
  const ana = store.createFirstUser({ email: "ana@exemple.ch", name: "Ana", salt: "s", hash: "h" })!;
  const [bob, cleo] = ["Bob", "Cleo"].map((name) => store.createUser({ email: `${name}@exemple.ch`, name, salt: "s", hash: "h", role: "member" })!);
  const trio = store.createChannel({ name: "trio", private: true, createdBy: ana.id })!;
  for (const u of [bob, cleo]) store.addMember(trio, u.id);
  return { ana, bob, cleo, dm: store.openDm(ana.id, bob.id).id, trio, general: store.listConversations(ana.id).find((c) => c.name === "general")!.id };
}

/** A call as the start route leaves it: its card in the conversation, and its starter settled. */
function ring(conversationId: string, from: { id: string }) {
  const slug = newSlug();
  store.addMessage({ conversationId, userId: from.id, body: "", fileIds: [], call: { slug, title: "Appel", video: true } });
  settleCall(slug, from.id);
  return slug;
}

function held<T>() {
  let open!: (value: T) => void;
  let refuse!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => ((open = yes), (refuse = no)));
  return { promise, open, refuse };
}

function heardBy(...people: { id: string }[]) {
  const heard: { to: string; event: ServerEvent }[] = [];
  for (const p of people) subscribe(p.id, (event) => heard.push({ to: p.id, event }));
  return heard;
}

const pushes = () => vi.mocked(pushAlert).mock.calls.map(([ids, alert]) => ({ ids, id: alert.id, title: alert.title, body: alert.body, quiet: alert.quiet }));

describe("entrer dans un appel", () => {
  it("note que je réponds avant d'interroger Alfred, et la réponse une fois dedans seulement", async () => {
    const { ana, bob, dm } = team();
    const slug = ring(dm, ana);
    const heard = heardBy(ana, bob);
    const alfred = held<typeof ENTRY>();
    vi.mocked(callEntry).mockReturnValue(alfred.promise);
    const entering = enterCall(slug, bob);
    // While Alfred is asked: it no longer rings for Bob (the 45th second may pass), and nobody has answered yet.
    expect(vi.mocked(callEntry)).toHaveBeenCalledWith(slug, bob);
    expect(stillRings(slug, bob.id)).toBe(false);
    expect(callAnswered(slug)).toBe(false);
    expect(heard).toEqual([]);
    alfred.open(ENTRY);
    expect(await entering).toEqual(ENTRY);
    expect(callAnswered(slug)).toBe(true);
    // Told to Bob alone: his other devices stop ringing. And his iPhone no longer says "Ana t'appelle".
    expect(heard).toEqual([{ to: bob.id, event: { type: "call", slug, action: "answered", userId: bob.id } }]);
    expect(pushes()).toEqual([{ ids: [bob.id], id: `call-${slug}`, title: "Appel d'Ana", body: "Tu as répondu.", quiet: true }]);
  });

  it("refusé par Alfred : je n'ai pas répondu, ça sonne encore pour moi", async () => {
    const { ana, bob, dm } = team();
    const slug = ring(dm, ana);
    const heard = heardBy(ana, bob);
    vi.mocked(callEntry).mockRejectedValue(new AlfredError("Cet appel est complet. Réessaie quand quelqu'un l'aura quitté.", 409));
    await expect(enterCall(slug, bob)).rejects.toMatchObject({ status: 409, message: "Cet appel est complet. Réessaie quand quelqu'un l'aura quitté." });
    expect(stillRings(slug, bob.id)).toBe(true);
    expect(callAnswered(slug)).toBe(false);
    expect(ringingFor(slug, bob.id)?.call.slug).toBe(slug);
    expect(heard).toEqual([]);
    expect(pushes()).toEqual([]);
  });

  it("refusé alors que j'avais déjà répondu sur un autre appareil : cela reste dit", async () => {
    const { ana, bob, dm } = team();
    const slug = ring(dm, ana);
    await enterCall(slug, bob);
    vi.mocked(callEntry).mockRejectedValue(new AlfredError("Alfred ne répond pas pour l'instant", 502));
    await expect(enterCall(slug, bob)).rejects.toMatchObject({ status: 502 });
    expect(stillRings(slug, bob.id)).toBe(false);
    expect(callAnswered(slug)).toBe(true);
  });

  it("refusé à celui qui a lancé l'appel : son propre appel ne se met pas à sonner pour lui", async () => {
    const { ana, bob, dm } = team();
    const slug = ring(dm, ana);
    vi.mocked(callEntry).mockRejectedValue(new AlfredError("Cet appel est complet. Réessaie quand quelqu'un l'aura quitté.", 409));
    await expect(enterCall(slug, ana)).rejects.toMatchObject({ status: 409 });
    expect(stillRings(slug, ana.id)).toBe(false);
    expect(stillRings(slug, bob.id)).toBe(true);
    expect(pushes()).toEqual([]);
  });

  it("deux demandes de la même personne, la seconde refusée pendant que la première attend : elle est toujours en train d'entrer", async () => {
    const { ana, bob, dm } = team();
    const slug = ring(dm, ana);
    const first = held<typeof ENTRY>();
    const second = held<typeof ENTRY>();
    vi.mocked(callEntry).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const entering = enterCall(slug, bob);
    const again = enterCall(slug, bob);
    second.refuse(new AlfredError("Alfred ne répond pas pour l'instant", 502));
    await expect(again).rejects.toMatchObject({ status: 502 });
    // The refusal undoes nothing: it did not ring for Bob any more when that request came, the first one had said he was answering.
    expect(stillRings(slug, bob.id)).toBe(false);
    expect(callAnswered(slug)).toBe(false);
    first.open(ENTRY);
    expect(await entering).toEqual(ENTRY);
    expect(callAnswered(slug)).toBe(true);
    expect(pushes()).toEqual([{ ids: [bob.id], id: `call-${slug}`, title: "Appel d'Ana", body: "Tu as répondu.", quiet: true }]);
  });

  it("annulé avant : Alfred n'est pas interrogé ; annulé pendant l'attente : pas d'entrée, pas de réponse", async () => {
    const { ana, bob, dm } = team();
    const before = ring(dm, ana);
    cancelCall(before);
    expect(await enterCall(before, bob)).toBeNull();
    expect(vi.mocked(callEntry)).not.toHaveBeenCalled();

    vi.setSystemTime(T0 + 1_000);
    const slug = ring(dm, ana);
    const heard = heardBy(bob);
    const alfred = held<typeof ENTRY>();
    vi.mocked(callEntry).mockReturnValue(alfred.promise);
    const entering = enterCall(slug, bob);
    cancelCall(slug);
    alfred.open(ENTRY);
    expect(await entering).toBeNull();
    expect(callAnswered(slug)).toBe(false);
    expect(heard).toEqual([]);
    // The others were told "Appel manqué" when it was called off, and Bob counted as answering then: his iPhone is told now.
    const missed = { ids: [bob.id], id: `call-${slug}`, title: "Appel manqué d'Ana", body: "Touche pour ouvrir la conversation et rappeler.", quiet: true };
    expect(pushes()).toEqual([missed]);

    // The same when Alfred refused him meanwhile. Not for someone the call was not ringing for (here: a third call, joined late).
    vi.setSystemTime(T0 + 2_000);
    const refused = ring(dm, ana);
    const down = held<typeof ENTRY>();
    vi.mocked(callEntry).mockReturnValue(down.promise);
    const failing = enterCall(refused, bob);
    cancelCall(refused);
    down.refuse(new AlfredError("Alfred ne répond pas pour l'instant", 502));
    await expect(failing).rejects.toMatchObject({ status: 502 });
    expect(pushes()).toEqual([missed, { ...missed, id: `call-${refused}` }]);

    vi.setSystemTime(T0 + 3_000);
    const late = ring(dm, ana);
    vi.setSystemTime(T0 + 50_000);
    const slow = held<typeof ENTRY>();
    vi.mocked(callEntry).mockReturnValue(slow.promise);
    const joining = enterCall(late, bob);
    cancelCall(late);
    slow.open(ENTRY);
    expect(await joining).toBeNull();
    expect(pushes()).toHaveLength(2);
  });

  it("celui qui a lancé l'appel y rentre : jamais une réponse, tant que sa salle vit", async () => {
    const { ana, general } = team();
    const slug = ring(general, ana);
    for (const later of [20_000, 50_000, 11 * HOUR]) {
      vi.setSystemTime(T0 + later);
      expect(await enterCall(slug, ana)).toEqual(ENTRY);
      expect(callAnswered(slug)).toBe(false);
    }
    expect(pushes()).toEqual([]);
  });

  it("la notification discrète ne part que si l'appel sonnait pour moi", async () => {
    const { ana, bob, cleo, trio, general } = team();
    // A public channel rings nobody.
    await enterCall(ring(general, ana), bob);
    // A late "Rejoindre": the ring is over, the iPhone already says "Appel manqué".
    const late = ring(trio, ana);
    vi.setSystemTime(T0 + 46_000);
    await enterCall(late, bob);
    expect(callAnswered(late)).toBe(true);
    expect(pushes()).toEqual([]);
    // Already answered on another device: said once.
    const slug = ring(trio, ana);
    await enterCall(slug, cleo);
    await enterCall(slug, cleo);
    expect(pushes()).toEqual([{ ids: [cleo.id], id: `call-${slug}`, title: "Appel d'Ana", body: "Tu as répondu.", quiet: true }]);
  });
});

describe("ce qui sonne pour moi", () => {
  it("seulement tant que je n'ai ni répondu ni refusé, et jamais pour celui qui appelle", () => {
    const { ana, bob, cleo, trio } = team();
    const slug = ring(trio, ana);
    expect(ringingFor(slug, bob.id)).toMatchObject({ call: { slug }, conversationId: trio, fromId: ana.id, ringsFor: 45_000 });
    expect(ringingFor(slug, ana.id)).toBeUndefined();
    declineCall(slug, bob.id);
    expect(ringingFor(slug, bob.id)).toBeUndefined();
    expect(ringingFor(slug, cleo.id)?.call.slug).toBe(slug);
    vi.setSystemTime(T0 + 45_000);
    expect(ringingFor(slug, cleo.id)).toBeUndefined();
  });

  it("ne demande rien à Alfred tant que personne n'a répondu", async () => {
    const { ana, bob, cleo, dm, trio } = team();
    const direct = ring(dm, ana);
    const group = ring(trio, cleo);
    expect((await ringingNow(bob.id)).map((r) => r.call.slug).sort()).toEqual([direct, group].sort());
    cancelCall(direct);
    settleCall(group, bob.id);
    expect(await ringingNow(bob.id)).toEqual([]);
    expect(vi.mocked(callStatus)).not.toHaveBeenCalled();
  });

  it("l'appel pris puis quitté par tout le monde ne sonne plus ; celui où l'on se parle, ou dont Alfred ne dit rien, sonne encore", async () => {
    const { ana, bob, cleo, trio } = team();
    const slug = ring(trio, ana);
    vi.setSystemTime(T0 + 3_000);
    await enterCall(slug, bob);
    vi.setSystemTime(T0 + 20_000);
    vi.mocked(callStatus).mockResolvedValue({ status: "open", live: 2 });
    expect(await ringingNow(cleo.id)).toMatchObject([{ call: { slug }, ringsFor: 25_000 }]);
    vi.mocked(callStatus).mockRejectedValue(new AlfredError("Alfred ne répond pas pour l'instant", 502));
    expect((await ringingNow(cleo.id)).map((r) => r.call.slug)).toEqual([slug]);
    vi.mocked(callStatus).mockResolvedValue({ status: "open", live: 0 });
    expect(await ringingNow(cleo.id)).toEqual([]);
    expect(vi.mocked(callStatus)).toHaveBeenCalledTimes(3);
    expect(vi.mocked(callStatus)).toHaveBeenLastCalledWith(slug);
  });

  it("compte le temps qu'il reste après avoir attendu Alfred, et ce qui s'est passé pendant", async () => {
    const { ana, bob, cleo, trio } = team();
    const slug = ring(trio, ana);
    await enterCall(slug, bob);
    const alfred = held<{ status: string; live: number | null }>();
    vi.mocked(callStatus).mockReturnValue(alfred.promise);
    const asked = ringingNow(cleo.id);
    vi.setSystemTime(T0 + 5_000);
    alfred.open({ status: "open", live: 2 });
    expect(await asked).toMatchObject([{ call: { slug }, ringsFor: 40_000 }]);

    const again = held<{ status: string; live: number | null }>();
    vi.mocked(callStatus).mockReturnValue(again.promise);
    const second = ringingNow(cleo.id);
    declineCall(slug, cleo.id);
    again.open({ status: "open", live: 2 });
    expect(await second).toEqual([]);
  });

  it("dit à mon iPhone ce que j'ai fait de l'appel, sous le nom de celui qui appelait", () => {
    const { ana, bob, dm } = team();
    const slug = ring(dm, ana);
    tellSettled(bob.id, ringingFor(slug, bob.id)!, "declined");
    expect(pushes()).toEqual([{ ids: [bob.id], id: `call-${slug}`, title: "Appel d'Ana", body: "Tu as refusé cet appel.", quiet: true }]);
  });
});
