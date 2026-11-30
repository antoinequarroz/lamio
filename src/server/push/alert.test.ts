import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import * as users from "@/server/db";
import * as devices from "@/server/mail/store";
import { alertMessages, pushAlert, reachesPhone, type PushAlert } from "./alert";
import type { ApnsConfig, ApnsMessage } from "./apns";

const CONFIG: ApnsConfig = { key: "k", keyId: "id", teamId: "team", topic: "ch.exemple.app", host: "api.sandbox.push.apple.com" };
const CALL: PushAlert = { id: "call-abcd-efgh-2345", title: "Léa t'appelle", body: "Appel vidéo dans Lamio. Touche pour répondre.", url: "/c/c1", thread: "call", urgent: true, expiresAt: 1_800_000_000_000 };

beforeEach(() => {
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "alert-test-"));
});

describe("notification sur l'iPhone", () => {
  it("porte le titre, la page à ouvrir à côté de aps, l'identifiant qui remplace et l'échéance", () => {
    const [m, other] = alertMessages(["t1", "t2"], CALL, 3);
    expect(m).toEqual({
      token: "t1",
      collapseId: "call-abcd-efgh-2345",
      expiresAt: 1_800_000_000_000,
      payload: { aps: { alert: { title: "Léa t'appelle", body: "Appel vidéo dans Lamio. Touche pour répondre." }, badge: 3, sound: "default", "thread-id": "call", "interruption-level": "time-sensitive" }, url: "/c/c1" },
    });
    expect(other.token).toBe("t2");
  });

  it("sans son quand elle ne fait que remplacer la précédente, et sans échéance ni urgence si on n'en donne pas", () => {
    const [m] = alertMessages(["t1"], { id: "call-x", title: "Appel manqué de Léa", body: "Touche pour rappeler.", url: "/c/c1", thread: "call", quiet: true }, 0);
    expect(m.payload).toEqual({ aps: { alert: { title: "Appel manqué de Léa", body: "Touche pour rappeler." }, badge: 0, "thread-id": "call" }, url: "/c/c1" });
    expect(m).not.toHaveProperty("expiresAt");
  });

  it("coupe ce qui est trop long, et montre un sous-titre quand il y en a un", () => {
    const [m] = alertMessages(["t1"], { ...CALL, title: "x".repeat(300), subtitle: "Studio", body: "y".repeat(500) }, 0);
    const alert = (m.payload as { aps: { alert: { title: string; subtitle: string; body: string } } }).aps.alert;
    expect(alert.title).toHaveLength(120);
    expect(alert.title.endsWith("…")).toBe(true);
    expect(alert.subtitle).toBe("Studio");
    expect(alert.body).toHaveLength(180);
  });

  it("va sur les iPhone des personnes voulues, une fois chacune, avec leur pastille, et oublie les appareils morts", async () => {
    const ana = users.createFirstUser({ email: "ana@exemple.ch", name: "Ana", salt: "s", hash: "h" })!;
    const bob = users.createUser({ email: "bob@exemple.ch", name: "Bob", salt: "s", hash: "h", role: "member" })!;
    devices.savePushDevice(ana.id, "aa11", "ios");
    devices.savePushDevice(ana.id, "aa22", "ios");
    devices.savePushDevice(bob.id, "bb11", "ios");
    const sent: ApnsMessage[][] = [];
    const send = async (_c: ApnsConfig, messages: ApnsMessage[]) => {
      sent.push(messages);
      return messages.map((m) => (m.token === "aa22" ? { token: m.token, status: 410 } : { token: m.token, status: 200 }));
    };
    const results = await pushAlert([ana.id, ana.id], CALL, { config: CONFIG, send });
    expect(sent).toHaveLength(1);
    expect(sent[0].map((m) => m.token).sort()).toEqual(["aa11", "aa22"]);
    expect(results).toHaveLength(2);
    // The dead one is forgotten: the next alert only goes to the phone that is left.
    await pushAlert([ana.id], CALL, { config: CONFIG, send });
    expect(sent[1].map((m) => m.token)).toEqual(["aa11"]);
  });

  it("sait si une notification peut atteindre quelqu'un : la clé d'Apple est là et l'un de ses iPhone est connu", () => {
    const ana = users.createFirstUser({ email: "ana@exemple.ch", name: "Ana", salt: "s", hash: "h" })!;
    const bob = users.createUser({ email: "bob@exemple.ch", name: "Bob", salt: "s", hash: "h", role: "member" })!;
    expect(reachesPhone(ana.id, CONFIG)).toBe(false);
    devices.savePushDevice(ana.id, "aa11", "ios");
    expect(reachesPhone(ana.id, CONFIG)).toBe(true);
    expect(reachesPhone(bob.id, CONFIG)).toBe(false);
    expect(reachesPhone(ana.id, null)).toBe(false);
  });

  it("sans la clé d'Apple, sans personne ou sans iPhone : rien n'est envoyé, et jamais d'erreur", async () => {
    const ana = users.createFirstUser({ email: "ana@exemple.ch", name: "Ana", salt: "s", hash: "h" })!;
    let calls = 0;
    const send = async () => {
      calls++;
      throw new Error("Apple ne répond pas");
    };
    expect(await pushAlert([ana.id], CALL, { config: null, send })).toEqual([]);
    expect(await pushAlert([], CALL, { config: CONFIG, send })).toEqual([]);
    expect(await pushAlert([ana.id], CALL, { config: CONFIG, send })).toEqual([]);
    expect(calls).toBe(0);
    devices.savePushDevice(ana.id, "aa11", "ios");
    expect(await pushAlert([ana.id], CALL, { config: CONFIG, send })).toEqual([]);
    expect(calls).toBe(1);
  });
});
