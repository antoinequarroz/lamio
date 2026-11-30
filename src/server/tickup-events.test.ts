import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as hook } from "@/app/api/hooks/tickup/route";
import * as store from "./db";
import { publish } from "./events";
import { channelNames, readProject, tickupToken, validBearer } from "./tickup-events";

vi.mock("./events", () => ({ publish: vi.fn(), subscribe: vi.fn() }));

const TOKEN = "jeton-de-test-assez-long-pour-servir";

beforeEach(() => {
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lamio-tickup-"));
  process.env.TICKUP_WEBHOOK_TOKEN = TOKEN;
  vi.mocked(publish).mockClear();
});

afterEach(() => {
  delete process.env.TICKUP_WEBHOOK_TOKEN;
});

const cairn = { id: "p_cairn", key: "CAIRN", name: "Cairn", archived: false, url: "https://tickup.postmelo.ch/p/CAIRN" };

/** What TickUp sends when a ticket is finished (see suite.ts in TickUp). */
const done = (project: Record<string, unknown> = cairn, ref = "CAIRN-160") => ({
  source: "tickup",
  event: "issue.updated",
  at: "2026-11-29T10:00:00.000Z",
  appUrl: "https://tickup.postmelo.ch",
  project,
  actor: { id: "u1", name: "Antoine" },
  url: `https://tickup.postmelo.ch/p/CAIRN?issue=${ref}`,
  text: `✅ Antoine a terminé ${ref} · Refaire la page d'accueil\nhttps://tickup.postmelo.ch/p/CAIRN?issue=${ref}`,
  data: { issue: { ref }, changed: ["statusId"], previous: {} },
});

const post = (data: unknown, token: string | null = TOKEN) =>
  hook(new Request("http://localhost/api/hooks/tickup", { method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(data) }));

function team() {
  const ana = store.createFirstUser({ email: "ana@exemple.ch", name: "Ana", salt: "s", hash: "h" })!;
  return { ana };
}

const channelOf = (userId: string, name: string, role: "admin" | "member" = "admin") => store.listConversations(userId, role).find((c) => c.name === name);

describe("jeton", () => {
  it("sans TICKUP_WEBHOOK_TOKEN (ou trop court), l'adresse n'existe pas, et dit pourquoi", async () => {
    team();
    delete process.env.TICKUP_WEBHOOK_TOKEN;
    const missing = await post(done());
    expect(missing.status).toBe(404);
    expect((await missing.json()).error).toContain("définis TICKUP_WEBHOOK_TOKEN (24 caractères au moins)");
    process.env.TICKUP_WEBHOOK_TOKEN = "court";
    const short = await post(done(), "court");
    expect(short.status).toBe(404);
    expect((await short.json()).error).toContain("TICKUP_WEBHOOK_TOKEN est trop court");
    expect(tickupToken({ TICKUP_WEBHOOK_TOKEN: "court" })).toBeNull();
    expect(tickupToken({ TICKUP_WEBHOOK_TOKEN: ` ${TOKEN} ` })).toBe(TOKEN);
  });

  it("refuse un jeton absent ou faux", async () => {
    team();
    expect((await post(done(), null)).status).toBe(401);
    expect((await post(done(), "un-autre-jeton-tout-aussi-long-que-lui")).status).toBe(401);
    expect(validBearer(TOKEN, `Bearer ${TOKEN}`)).toBe(true);
    expect(validBearer(TOKEN, TOKEN)).toBe(false);
  });

  it("refuse ce qui ne vient pas de TickUp", async () => {
    team();
    expect((await post({ text: "coucou" })).status).toBe(400);
  });
});

describe("un canal par projet", () => {
  it("un ticket terminé apparaît dans le canal du projet, ouvert au premier message", async () => {
    const { ana } = team();
    const res = await post(done());
    expect(res.status).toBe(200);
    const answer = await res.json();
    expect(answer).toMatchObject({ ok: true, posted: true });

    const channel = channelOf(ana.id, "projet-cairn")!;
    expect(channel).toMatchObject({ kind: "channel", private: false, topic: "Le projet Cairn dans TickUp", canManage: true });
    // Public: the whole team sees it; only admins manage it (TickUp's account opened it).
    const bob = store.createUser({ email: "bob@exemple.ch", name: "Bob", role: "member", salt: "s", hash: "h" })!;
    expect(channelOf(bob.id, "projet-cairn", "member")).toMatchObject({ canManage: false });
    expect(answer.conversationId).toBe(channel.id);
    const { messages } = store.listMessages(channel.id);
    expect(messages.map((m) => m.body)).toEqual([
      "Ce canal suit le projet Cairn (CAIRN) de TickUp : les tickets créés, terminés, déplacés, attribués et commentés s'affichent ici.\nhttps://tickup.postmelo.ch/p/CAIRN",
      "✅ Antoine a terminé CAIRN-160 · Refaire la page d'accueil\nhttps://tickup.postmelo.ch/p/CAIRN?issue=CAIRN-160",
    ]);
    // Written by the TickUp account, which is not a person and cannot sign in.
    const bot = store.listBots().find((b) => b.name === "TickUp")!;
    expect(messages.every((m) => m.userId === bot.id)).toBe(true);
    expect(store.listUsers().map((u) => u.name)).toEqual(["Ana", "Bob"]);
    expect(store.getCredentialsById(bot.id)).toBeNull();
    // Unread for the team. A new channel is told with one refresh, never as messages: a tab that does
    // not know the conversation yet would pop them up as direct messages.
    expect(channelOf(ana.id, "projet-cairn")!.unread).toBe(2);
    expect(vi.mocked(publish).mock.calls).toEqual([[{ type: "refresh" }, "all"]]);
    // Once the channel exists, its messages arrive live.
    vi.mocked(publish).mockClear();
    const next = await (await post(done(cairn, "CAIRN-161"))).json();
    expect(vi.mocked(publish).mock.calls).toEqual([[{ type: "message", message: expect.objectContaining({ id: next.id }) }, "all"]]);
  });

  it("les @ d'un texte de TickUp ne mentionnent personne dans Lamio", async () => {
    const { ana } = team();
    const text = "💬 Bob a commenté CAIRN-160 · Accueil\n« @tous relisez, et @Ana valide »";
    await post(done());
    await post({ ...done(), event: "issue.commented", text });
    const channel = channelOf(ana.id, "projet-cairn")!;
    expect(store.listMessages(channel.id).messages.at(-1)).toMatchObject({ body: text, mentionIds: [] });
    expect(channel).toMatchObject({ unread: 3, mentions: 0 });
  });

  it("les messages suivants vont dans le même canal, même si on l'a renommé", async () => {
    const { ana } = team();
    await post(done());
    const channel = channelOf(ana.id, "projet-cairn")!;
    store.updateChannel(channel.id, { name: "cairn" });
    await post(done(cairn, "CAIRN-161"));
    expect(store.listMessages(channel.id).messages).toHaveLength(3);
    expect(store.listConversations(ana.id).filter((c) => c.name.includes("cairn"))).toHaveLength(1);
    expect(store.listBots()).toHaveLength(1);
  });

  it("chaque projet a le sien", async () => {
    const { ana } = team();
    await post(done());
    await post(done({ id: "p_tickup", key: "TICKUP", name: "TickUp", archived: false, url: null }, "TICKUP-3"));
    expect(channelOf(ana.id, "projet-tickup")).toBeDefined();
    // Without a link from TickUp, the first message has none either.
    expect(store.listMessages(channelOf(ana.id, "projet-tickup")!.id).messages[0].body.endsWith("s'affichent ici.")).toBe(true);
  });

  it("un nom déjà pris : la clé du projet, puis un numéro", async () => {
    const { ana } = team();
    store.createChannel({ name: "projet-site-web", createdBy: ana.id });
    store.createChannel({ name: "projet-web", createdBy: ana.id });
    await post(done({ id: "p_web", key: "WEB", name: "Site web", archived: false }));
    expect(channelOf(ana.id, "projet-site-web-2")).toBeDefined();
    expect(channelNames({ key: "WEB", name: "Site web" }).slice(0, 3)).toEqual(["projet-site-web", "projet-web", "projet-site-web-2"]);
    // Long names stay within the 40 characters of a channel name.
    expect(channelNames({ key: "LONG", name: "Un projet au nom vraiment beaucoup trop long" }).every((n) => n.length <= 40)).toBe(true);
  });

  it("supprimer le canal oublie le lien : le projet en rouvre un", async () => {
    const { ana } = team();
    await post(done());
    const first = channelOf(ana.id, "projet-cairn")!;
    store.db().prepare("delete from conversations where id = ?").run(first.id);
    await post(done());
    expect(channelOf(ana.id, "projet-cairn")!.id).not.toBe(first.id);
  });
});

describe("ce qui ne fait pas de message", () => {
  it("un événement sans phrase, ou sans projet", async () => {
    const { ana } = team();
    expect(await (await post({ ...done(), text: null })).json()).toEqual({ ok: true, posted: false });
    expect(await (await post({ ...done(), project: null })).json()).toEqual({ ok: true, posted: false });
    expect(await (await post({ ...done(), project: { id: "x", key: "pas une clé", name: "X" } })).json()).toEqual({ ok: true, posted: false });
    expect(store.listConversations(ana.id).map((c) => c.name)).toEqual(["general"]);
  });

  it("un projet supprimé sans canal n'en ouvre pas, avec canal il y est dit", async () => {
    const { ana } = team();
    const deleted = { ...done(), event: "project.deleted", text: "🗑️ Antoine a supprimé le projet Cairn (CAIRN)" };
    expect(await (await post(deleted)).json()).toEqual({ ok: true, posted: false });
    expect(channelOf(ana.id, "projet-cairn")).toBeUndefined();
    await post(done());
    expect((await (await post(deleted)).json()).posted).toBe(true);
    expect(store.listMessages(channelOf(ana.id, "projet-cairn")!.id).messages.at(-1)!.body).toBe("🗑️ Antoine a supprimé le projet Cairn (CAIRN)");
  });

  it("au-delà de 60 messages par minute pour un projet, Lamio dit d'attendre", async () => {
    team();
    const flood = { ...done(), project: { ...cairn, id: "p_flood" } };
    for (let i = 0; i < 60; i++) expect((await post(flood)).status).toBe(200);
    expect((await post(flood)).status).toBe(429);
    // The other projects are not held back.
    expect((await post(done())).status).toBe(200);
  });
});

describe("synchroniser", () => {
  const sync = (projects: unknown) => post({ source: "tickup", event: "projects.sync", text: null, project: null, data: { projects } });

  it("ouvre les canaux des projets actifs qui n'en ont pas, une seule fois", async () => {
    const { ana } = team();
    await post(done());
    const projects = [cairn, { id: "p_maya", key: "MAYA", name: "Maya", archived: false, url: null }, { id: "p_old", key: "OLD", name: "Ancien", archived: true, url: null }];
    vi.mocked(publish).mockClear();
    expect(await (await sync(projects)).json()).toEqual({ ok: true, created: 1, existing: 1, message: "1 canal créé, 1 déjà là." });
    expect(vi.mocked(publish).mock.calls).toEqual([[{ type: "refresh" }, "all"]]);
    expect(channelOf(ana.id, "projet-maya")).toBeDefined();
    expect(channelOf(ana.id, "projet-ancien")).toBeUndefined();
    vi.mocked(publish).mockClear();
    expect((await (await sync(projects)).json()).message).toBe("Les 2 canaux sont déjà là.");
    expect(publish).not.toHaveBeenCalled();
    expect((await (await sync([])).json()).message).toBe("Aucun projet actif à relier.");
    expect((await (await sync("pas une liste")).json()).message).toBe("Aucun projet actif à relier.");
  });
});

describe("lecture d'un projet", () => {
  it("garde ce qui sert, refuse le reste", () => {
    expect(readProject(cairn)).toEqual(cairn);
    expect(readProject({ ...cairn, url: "javascript:alert(1)" })!.url).toBeNull();
    expect(readProject({ ...cairn, name: "  " })).toBeNull();
    expect(readProject([cairn])).toBeNull();
    expect(readProject({ ...cairn, name: "x".repeat(200) })!.name).toHaveLength(80);
  });
});
