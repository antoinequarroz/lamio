import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as hook } from "@/app/api/hooks/stickup/route";
import { POST as tickupHook } from "@/app/api/hooks/tickup/route";
import * as store from "./db";
import { publish } from "./events";
import { stickupToken } from "./stickup";

vi.mock("./events", () => ({ publish: vi.fn(), subscribe: vi.fn() }));

const TOKEN = "jeton-stickup-assez-long-pour-servir";

beforeEach(() => {
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lamio-stickup-"));
  process.env.STICKUP_WEBHOOK_TOKEN = TOKEN;
  vi.mocked(publish).mockClear();
});

afterEach(() => {
  delete process.env.STICKUP_WEBHOOK_TOKEN;
  delete process.env.TICKUP_WEBHOOK_TOKEN;
});

/** What StickUp sends when a board is created (see src/server/suite.ts in StickUp). */
const created = (name = "Rétro de novembre", text: string | null = `🟨 Antoine a créé le tableau « ${name} »\nhttps://stickup.postmelo.ch/b/b1`) => ({
  source: "stickup",
  event: "board.created",
  at: "2026-12-02T22:00:00.000Z",
  appUrl: "https://stickup.postmelo.ch",
  board: { id: "b1", name, archived: false, access: "edit", url: "https://stickup.postmelo.ch/b/b1" },
  actor: { id: "u1", name: "Antoine" },
  url: "https://stickup.postmelo.ch/b/b1",
  text,
  data: {},
});

const post = (data: unknown, token: string | null = TOKEN) =>
  hook(new Request("http://localhost/api/hooks/stickup", { method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(data) }));

const team = () => store.createFirstUser({ email: "ana@exemple.ch", name: "Ana", salt: "s", hash: "h" })!;
const channelOf = (userId: string, name: string) => store.listConversations(userId, "admin").find((c) => c.name === name);

describe("jeton", () => {
  it("sans STICKUP_WEBHOOK_TOKEN, l'adresse n'existe pas et dit pourquoi ; un mauvais jeton est refusé", async () => {
    team();
    delete process.env.STICKUP_WEBHOOK_TOKEN;
    const missing = await post(created());
    expect(missing.status).toBe(404);
    expect((await missing.json()).error).toContain("définis STICKUP_WEBHOOK_TOKEN");
    expect(stickupToken({ STICKUP_WEBHOOK_TOKEN: "court" })).toBeNull();
    process.env.STICKUP_WEBHOOK_TOKEN = TOKEN;
    expect((await post(created(), "jeton-faux-mais-assez-long-quand-meme")).status).toBe(401);
    expect((await post(created(), null)).status).toBe(401);
  });

  it("le jeton de TickUp n'ouvre pas l'adresse de StickUp", async () => {
    team();
    process.env.TICKUP_WEBHOOK_TOKEN = "jeton-tickup-assez-long-pour-servir";
    expect((await post(created(), "jeton-tickup-assez-long-pour-servir")).status).toBe(401);
  });
});

describe("#tableaux", () => {
  it("le premier tableau ouvre #tableaux, présenté puis annoncé par le compte StickUp", async () => {
    const ana = team();
    const res = await post(created());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, posted: true });
    const channel = channelOf(ana.id, "tableaux")!;
    expect(channel).toBeTruthy();
    const { messages } = store.listMessages(channel.id);
    expect(messages).toHaveLength(2);
    expect(messages[0].body).toContain("Ce canal suit les tableaux de StickUp");
    expect(messages[1]).toMatchObject({ body: "🟨 Antoine a créé le tableau « Rétro de novembre »\nhttps://stickup.postmelo.ch/b/b1", mentionIds: [] });
    expect(store.listBots().map((b) => b.name)).toEqual(["StickUp"]);
    expect(vi.mocked(publish)).toHaveBeenCalledWith({ type: "refresh" }, "all");
  });

  it("les suivants vont dans le même canal, en direct", async () => {
    const ana = team();
    await post(created("Un"));
    await post(created("Deux"));
    expect(store.listConversations(ana.id, "admin").filter((c) => c.name.startsWith("tableaux"))).toHaveLength(1);
    expect(store.listMessages(channelOf(ana.id, "tableaux")!.id).messages).toHaveLength(3);
    expect(vi.mocked(publish).mock.calls.at(-1)?.[0]).toMatchObject({ type: "message" });
  });

  it("sans phrase (tableau renommé, ou réservé aux invités), rien n'est publié ni ouvert", async () => {
    const ana = team();
    const res = await post(created("Secret", null));
    expect(await res.json()).toEqual({ ok: true, posted: false });
    expect(channelOf(ana.id, "tableaux")).toBeUndefined();
  });

  it("un #tableaux déjà pris par quelqu'un : le canal prend un autre nom", async () => {
    const ana = team();
    store.createChannel({ name: "tableaux", createdBy: ana.id });
    await post(created());
    expect(store.listMessages(channelOf(ana.id, "tableaux")!.id).messages).toHaveLength(0);
    expect(store.listMessages(channelOf(ana.id, "tableaux-stickup")!.id).messages).toHaveLength(2);
  });

  it("refuse ce qui ne vient pas de StickUp", async () => {
    team();
    expect((await post({ ...created(), source: "tickup" })).status).toBe(400);
  });

  it("le canal de TickUp et celui de StickUp ne se mélangent pas", async () => {
    const ana = team();
    process.env.TICKUP_WEBHOOK_TOKEN = "jeton-tickup-assez-long-pour-servir";
    await post(created());
    const project = { id: "p_cairn", key: "CAIRN", name: "Cairn", archived: false, url: null };
    await tickupHook(new Request("http://localhost/api/hooks/tickup", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer jeton-tickup-assez-long-pour-servir" }, body: JSON.stringify({ source: "tickup", event: "issue.created", project, text: "🆕 CAIRN-1" }) }));
    expect(channelOf(ana.id, "projet-cairn")).toBeTruthy();
    expect(store.listMessages(channelOf(ana.id, "tableaux")!.id).messages).toHaveLength(2);
    expect(store.listBots().map((b) => b.name).sort()).toEqual(["StickUp", "TickUp"]);
  });
});
