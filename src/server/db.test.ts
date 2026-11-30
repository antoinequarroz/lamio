import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as store from "./db";

const account = (n: string) => ({ email: `${n}@exemple.ch`, name: n, salt: "s", hash: "h" });

// A fresh database for every test.
beforeEach(() => {
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "app-test-"));
});

function team() {
  const ana = store.createFirstUser(account("Ana"))!;
  const bob = store.createUser({ ...account("Bob"), role: "member" })!;
  const cleo = store.createUser({ ...account("Cleo"), role: "member" })!;
  const general = store.listConversations(ana.id)[0];
  return { ana, bob, cleo, general };
}

describe("comptes", () => {
  it("le premier compte est admin et crée #general, une seule fois", () => {
    const first = store.createFirstUser(account("Ana"))!;
    expect(first.role).toBe("admin");
    expect(store.listConversations(first.id).map((c) => c.name)).toEqual(["general"]);
    expect(store.createFirstUser(account("Intrus"))).toBeNull();
    expect(store.countUsers()).toBe(1);
  });

  it("refuse deux comptes avec le même e-mail, sans tenir compte de la casse", () => {
    store.createFirstUser(account("Ana"));
    expect(store.createUser({ ...account("Ana"), email: "ANA@exemple.ch", role: "member" })).toBeNull();
    expect(store.getCredentials(" Ana@Exemple.ch ")?.user.name).toBe("Ana");
  });

  it("changer de mot de passe ferme toutes les sessions", () => {
    const { ana } = team();
    store.addSession("t1", ana.id, new Date(Date.now() + 60_000).toISOString());
    expect(store.sessionUser("t1")?.id).toBe(ana.id);
    store.setUserPassword(ana.id, "s2", "h2");
    expect(store.sessionUser("t1")).toBeNull();
  });

  it("une session expirée ne vaut plus rien", () => {
    const { ana } = team();
    store.addSession("vieux", ana.id, new Date(Date.now() - 1000).toISOString());
    expect(store.sessionUser("vieux")).toBeNull();
  });
});

describe("Compte Postmelo", () => {
  it("retrouve la personne par son identifiant, puis par son e-mail, et suit le nom et le rôle du compte", () => {
    const { ana, bob } = team();
    expect(store.userFromAccount({ id: ana.id, name: "Ana Maria", email: "ana@exemple.ch", role: "admin" })).toMatchObject({ id: ana.id, name: "Ana Maria", role: "admin" });
    expect(store.userFromAccount({ id: "autre-id", name: "Bob", email: "BOB@exemple.ch", role: "admin" })).toMatchObject({ id: bob.id, role: "admin" });
    expect(store.countUsers()).toBe(3);
  });

  it("crée la personne inconnue, sans mot de passe Lamio", () => {
    team();
    const dan = store.userFromAccount({ id: "dan-id", name: "Dan", email: "dan@exemple.ch", role: "member" });
    expect(dan).toMatchObject({ id: "dan-id", role: "member" });
    expect(store.getCredentials("dan@exemple.ch")?.hash).toBe("");
  });

  it("sur un Lamio vide, la première personne arrive avec #general", () => {
    const first = store.userFromAccount({ id: "a1", name: "Ana", email: "ana@exemple.ch", role: "admin" });
    expect(store.listConversations(first.id).map((c) => c.name)).toEqual(["general"]);
  });

  it("ne prend pas l'e-mail de quelqu'un d'autre", () => {
    const { ana } = team();
    expect(store.userFromAccount({ id: ana.id, name: "Ana", email: "bob@exemple.ch", role: "admin" }).email).toBe("ana@exemple.ch");
  });

  it("la session garde le jeton du compte et le rend à la fermeture", () => {
    const { ana } = team();
    store.addSession("t-compte", ana.id, new Date(Date.now() + 60_000).toISOString(), "jeton");
    store.addSession("t-local", ana.id, new Date(Date.now() + 60_000).toISOString());
    expect(store.removeSession("t-compte")).toBe("jeton");
    expect(store.removeSession("t-local")).toBeNull();
    expect(store.sessionUser("t-compte")).toBeNull();
  });
});

describe("conversations", () => {
  it("un nom de canal est unique", () => {
    const { ana } = team();
    expect(store.createChannel({ name: "projets", createdBy: ana.id })).toBeTruthy();
    expect(store.createChannel({ name: "projets", createdBy: ana.id })).toBeNull();
  });

  it("un message direct est le même dans les deux sens, et fermé aux autres", () => {
    const { ana, bob, cleo } = team();
    const dm = store.openDm(ana.id, bob.id);
    expect(dm.created).toBe(true);
    expect(store.openDm(bob.id, ana.id)).toEqual({ id: dm.id, created: false });

    expect(store.accessTo(dm.id, ana.id)).toBe("dm");
    expect(store.accessTo(dm.id, cleo.id)).toBeNull();
    expect([...store.audienceOf(dm.id)].sort()).toEqual([ana.id, bob.id].sort());
    expect(store.listConversations(cleo.id).some((c) => c.id === dm.id)).toBe(false);
    expect(store.listConversations(bob.id).find((c) => c.id === dm.id)?.otherUserId).toBe(ana.id);
  });

  it("on peut s'écrire à soi-même", () => {
    const { ana } = team();
    const dm = store.openDm(ana.id, ana.id);
    expect(store.listConversations(ana.id).find((c) => c.id === dm.id)?.otherUserId).toBe(ana.id);
  });

  it("tout le monde lit les canaux", () => {
    const { cleo, general } = team();
    expect(store.accessTo(general.id, cleo.id)).toBe("channel");
    expect(store.audienceOf(general.id)).toBe("all");
    expect(store.accessTo("inconnu", cleo.id)).toBeNull();
  });
});

describe("messages", () => {
  it("compte les non lus des autres, pas les siens, et les remet à zéro à la lecture", () => {
    const { ana, bob, general } = team();
    const unread = (userId: string) => store.listConversations(userId).find((c) => c.id === general.id)!.unread;
    store.addMessage({ conversationId: general.id, userId: ana.id, body: "Salut", fileIds: [] });
    const last = store.addMessage({ conversationId: general.id, userId: ana.id, body: "Ça va ?", fileIds: [] })!;
    expect(unread(ana.id)).toBe(0);
    expect(unread(bob.id)).toBe(2);
    store.markRead(bob.id, general.id, last.id);
    expect(unread(bob.id)).toBe(0);
    // Reading never goes backwards.
    store.markRead(bob.id, general.id, 0);
    expect(unread(bob.id)).toBe(0);
  });

  it("donne les messages par pages, du plus ancien au plus récent", () => {
    const { ana, general } = team();
    for (let i = 1; i <= store.PAGE + 5; i++) store.addMessage({ conversationId: general.id, userId: ana.id, body: `n°${i}`, fileIds: [] });
    const latest = store.listMessages(general.id);
    expect(latest.hasMore).toBe(true);
    expect(latest.messages).toHaveLength(store.PAGE);
    expect(latest.messages.at(-1)?.body).toBe(`n°${store.PAGE + 5}`);
    const older = store.listMessages(general.id, latest.messages[0].id);
    expect(older.hasMore).toBe(false);
    expect(older.messages.map((m) => m.body)).toEqual(["n°1", "n°2", "n°3", "n°4", "n°5"]);
  });

  it("n'attache que les fichiers de l'auteur, une seule fois", () => {
    const { ana, bob, general } = team();
    store.addFile({ id: "f-ana", userId: ana.id, name: "plan.pdf", mime: "application/pdf", size: 10 });
    store.addFile({ id: "f-bob", userId: bob.id, name: "secret.pdf", mime: "application/pdf", size: 10 });

    const sent = store.addMessage({ conversationId: general.id, userId: ana.id, body: "", fileIds: ["f-ana", "f-bob"] })!;
    expect(sent.files.map((f) => f.id)).toEqual(["f-ana"]);
    // Someone else's file, or one already sent, is not enough to make a message.
    expect(store.addMessage({ conversationId: general.id, userId: ana.id, body: "", fileIds: ["f-bob"] })).toBeNull();
    expect(store.addMessage({ conversationId: general.id, userId: ana.id, body: "", fileIds: ["f-ana"] })).toBeNull();
    expect(store.getFile("f-ana")?.conversationId).toBe(general.id);
    expect(store.getFile("f-bob")?.conversationId).toBeNull();
  });

  it("supprimer un message rend ses fichiers à effacer", () => {
    const { ana, general } = team();
    store.addFile({ id: "f1", userId: ana.id, name: "a.png", mime: "image/png", size: 1 });
    const m = store.addMessage({ conversationId: general.id, userId: ana.id, body: "voilà", fileIds: ["f1"] })!;
    expect(store.deleteMessage(m.id)).toEqual(["f1"]);
    expect(store.getMessage(m.id)).toBeNull();
    expect(store.getFile("f1")).toBeUndefined();
  });
});

describe("modifier, réagir, répondre", () => {
  it("modifier un message garde sa place et note qu'il a changé", () => {
    const { ana, general } = team();
    const m = store.addMessage({ conversationId: general.id, userId: ana.id, body: "Rdv à 14h", fileIds: [] })!;
    expect(m.editedAt).toBeNull();
    const edited = store.editMessage(m.id, "Rdv à 15h")!;
    expect(edited).toMatchObject({ id: m.id, body: "Rdv à 15h", createdAt: m.createdAt });
    expect(edited.editedAt).toBeTruthy();
  });

  it("une réaction s'ajoute puis s'enlève, et se regroupe par emoji", () => {
    const { ana, bob, general } = team();
    const m = store.addMessage({ conversationId: general.id, userId: ana.id, body: "Livré !", fileIds: [] })!;
    store.toggleReaction(m.id, ana.id, "🎉");
    store.toggleReaction(m.id, bob.id, "🎉");
    expect(store.toggleReaction(m.id, bob.id, "👍")!.reactions).toEqual([
      { emoji: "🎉", userIds: [ana.id, bob.id] },
      { emoji: "👍", userIds: [bob.id] },
    ]);
    expect(store.toggleReaction(m.id, ana.id, "🎉")!.reactions[0]).toEqual({ emoji: "🎉", userIds: [bob.id] });
  });

  it("refuse trop de réactions différentes sur un même message", () => {
    const { ana, general } = team();
    const m = store.addMessage({ conversationId: general.id, userId: ana.id, body: "x", fileIds: [] })!;
    for (let i = 0; i < store.MAX_REACTIONS; i++) store.toggleReaction(m.id, ana.id, `e${i}`);
    expect(store.toggleReaction(m.id, ana.id, "de-trop")).toBeNull();
    // Removing one of mine still works.
    expect(store.toggleReaction(m.id, ana.id, "e0")!.reactions).toHaveLength(store.MAX_REACTIONS - 1);
  });

  it("les réponses vont dans le fil, pas dans la conversation, mais comptent comme non lues", () => {
    const { ana, bob, general } = team();
    const start = store.addMessage({ conversationId: general.id, userId: ana.id, body: "Qui vient lundi ?", fileIds: [] })!;
    const reply = store.addMessage({ conversationId: general.id, userId: bob.id, body: "Moi", fileIds: [], parentId: start.id })!;
    expect(reply.parentId).toBe(start.id);

    expect(store.listMessages(general.id).messages.map((m) => m.id)).toEqual([start.id]);
    expect(store.listMessages(general.id).messages[0]).toMatchObject({ replyCount: 1, lastReplyAt: reply.createdAt });
    expect(store.listReplies(start.id).map((m) => m.body)).toEqual(["Moi"]);
    expect(store.listConversations(ana.id).find((c) => c.id === general.id)).toMatchObject({ unread: 1, lastMessageId: reply.id });
  });

  it("pas de fil dans un fil, ni de réponse à un message d'une autre conversation", () => {
    const { ana, bob, general } = team();
    const start = store.addMessage({ conversationId: general.id, userId: ana.id, body: "a", fileIds: [] })!;
    const reply = store.addMessage({ conversationId: general.id, userId: bob.id, body: "b", fileIds: [], parentId: start.id })!;
    expect(store.addMessage({ conversationId: general.id, userId: ana.id, body: "c", fileIds: [], parentId: reply.id })).toBeNull();
    const dm = store.openDm(ana.id, bob.id);
    expect(store.addMessage({ conversationId: dm.id, userId: ana.id, body: "d", fileIds: [], parentId: start.id })).toBeNull();
    expect(store.addMessage({ conversationId: general.id, userId: ana.id, body: "e", fileIds: [], parentId: 9999 })).toBeNull();
  });

  it("supprimer le premier message supprime tout son fil, fichiers compris", () => {
    const { ana, bob, general } = team();
    const start = store.addMessage({ conversationId: general.id, userId: ana.id, body: "a", fileIds: [] })!;
    store.addFile({ id: "f-reply", userId: bob.id, name: "r.pdf", mime: "application/pdf", size: 1 });
    const reply = store.addMessage({ conversationId: general.id, userId: bob.id, body: "", fileIds: ["f-reply"], parentId: start.id })!;
    expect(store.deleteMessage(start.id)).toEqual(["f-reply"]);
    expect(store.getMessage(reply.id)).toBeNull();
  });
});

describe("canaux privés", () => {
  it("seuls les membres le voient, le lisent et reçoivent ses messages", () => {
    const { ana, bob, cleo } = team();
    const id = store.createChannel({ name: "direction", private: true, createdBy: ana.id })!;
    expect(store.accessTo(id, ana.id)).toBe("private");
    expect(store.accessTo(id, bob.id)).toBeNull();
    expect(store.listConversations(bob.id).some((c) => c.id === id)).toBe(false);
    expect(store.audienceOf(id)).toEqual([ana.id]);

    expect(store.addMember(id, bob.id)).toBe(true);
    expect(store.addMember(id, bob.id)).toBe(false);
    expect(store.accessTo(id, bob.id)).toBe("private");
    expect(store.accessTo(id, cleo.id)).toBeNull();
    const seen = store.listConversations(bob.id).find((c) => c.id === id)!;
    expect(seen.private).toBe(true);
    expect([...seen.memberIds!].sort()).toEqual([ana.id, bob.id].sort());
  });

  it("un nom pris par un canal privé reste pris", () => {
    const { ana, bob } = team();
    store.createChannel({ name: "direction", private: true, createdBy: ana.id });
    expect(store.createChannel({ name: "direction", createdBy: bob.id })).toBeNull();
  });

  it("quitter retire l'accès ; quand le dernier membre part, le canal disparaît avec ses fichiers", () => {
    const { ana, bob } = team();
    const id = store.createChannel({ name: "direction", private: true, createdBy: ana.id })!;
    store.addMember(id, bob.id);
    store.addFile({ id: "f-priv", userId: ana.id, name: "budget.pdf", mime: "application/pdf", size: 1 });
    store.addMessage({ conversationId: id, userId: ana.id, body: "", fileIds: ["f-priv"] });

    expect(store.removeMember(id, ana.id)).toEqual([]);
    expect(store.accessTo(id, ana.id)).toBeNull();
    expect(store.accessTo(id, bob.id)).toBe("private");

    expect(store.removeMember(id, bob.id)).toEqual(["f-priv"]);
    expect(store.getFile("f-priv")).toBeUndefined();
    expect(store.createChannel({ name: "direction", createdBy: bob.id })).toBeTruthy();
  });
});

describe("mentions et notifications", () => {
  it("compte à part les messages qui me mentionnent, jusqu'à ce que je les lise", () => {
    const { ana, bob, cleo, general } = team();
    const of = (userId: string) => store.listConversations(userId).find((c) => c.id === general.id)!;
    store.addMessage({ conversationId: general.id, userId: ana.id, body: "Bonjour", fileIds: [] });
    const m = store.addMessage({ conversationId: general.id, userId: ana.id, body: "@Bob tu peux regarder ?", fileIds: [] })!;
    expect(m.mentionIds).toEqual([bob.id]);
    expect(of(bob.id)).toMatchObject({ unread: 2, mentions: 1 });
    expect(of(cleo.id)).toMatchObject({ unread: 2, mentions: 0 });
    store.markRead(bob.id, general.id, m.id);
    expect(of(bob.id)).toMatchObject({ unread: 0, mentions: 0 });
  });

  it("@tous prévient tout le monde sauf l'auteur", () => {
    const { ana, bob, cleo, general } = team();
    store.addMessage({ conversationId: general.id, userId: ana.id, body: "@tous on démarre", fileIds: [] });
    const mentions = (userId: string) => store.listConversations(userId).find((c) => c.id === general.id)!.mentions;
    expect([mentions(ana.id), mentions(bob.id), mentions(cleo.id)]).toEqual([0, 1, 1]);
  });

  it("modifier un message refait ses mentions", () => {
    const { ana, bob, cleo, general } = team();
    const m = store.addMessage({ conversationId: general.id, userId: ana.id, body: "@Bob ?", fileIds: [] })!;
    expect(store.editMessage(m.id, "@Cleo ?")!.mentionIds).toEqual([cleo.id]);
    expect(store.editMessage(m.id, "personne")!.mentionIds).toEqual([]);
    expect(store.listConversations(bob.id).find((c) => c.id === general.id)!.mentions).toBe(0);
  });

  it("dans un canal privé, on ne mentionne que ses membres", () => {
    const { ana, bob, cleo } = team();
    const id = store.createChannel({ name: "direction", private: true, createdBy: ana.id })!;
    store.addMember(id, bob.id);
    expect(store.addMessage({ conversationId: id, userId: ana.id, body: "@Bob et @Cleo", fileIds: [] })!.mentionIds).toEqual([bob.id]);
    expect(store.addMessage({ conversationId: id, userId: ana.id, body: "@tous", fileIds: [] })!.mentionIds.sort()).toEqual([ana.id, bob.id].sort());
    expect(cleo.id).toBeTruthy();
  });
});

describe("gérer un canal", () => {
  it("seuls son créateur et les admins peuvent le gérer", () => {
    const { ana, bob, cleo } = team();
    const id = store.createChannel({ name: "projets", createdBy: bob.id })!;
    expect(store.canManage(id, bob)).toBe(true);
    expect(store.canManage(id, ana)).toBe(true);
    expect(store.canManage(id, cleo)).toBe(false);
    expect(store.listConversations(bob.id, bob.role).find((c) => c.id === id)!.canManage).toBe(true);
    expect(store.listConversations(cleo.id, cleo.role).find((c) => c.id === id)!.canManage).toBe(false);
  });

  it("un admin ne gère pas un canal privé dont il n'est pas membre", () => {
    const { ana, bob } = team();
    const id = store.createChannel({ name: "secret", private: true, createdBy: bob.id })!;
    expect(store.canManage(id, ana)).toBe(false);
  });

  it("renommer garde les messages, et refuse un nom déjà pris", () => {
    const { ana, general } = team();
    const id = store.createChannel({ name: "projets", createdBy: ana.id })!;
    store.addMessage({ conversationId: id, userId: ana.id, body: "un message", fileIds: [] });
    expect(store.updateChannel(id, { name: "chantiers", topic: "Les chantiers en cours" })).toBe(true);
    expect(store.listConversations(ana.id).find((c) => c.id === id)).toMatchObject({ name: "chantiers", topic: "Les chantiers en cours" });
    expect(store.listMessages(id).messages).toHaveLength(1);
    expect(store.updateChannel(id, { name: "general" })).toBe(false);
    // Only the description: the name stays.
    expect(store.updateChannel(general.id, { topic: "Tout le monde" })).toBe(true);
    expect(store.listConversations(ana.id).find((c) => c.id === general.id)).toMatchObject({ name: "general", topic: "Tout le monde" });
  });
});

describe("recherche", () => {
  it("trouve les messages par mots, y compris dans les fils, les plus récents d'abord", () => {
    const { ana, bob, general } = team();
    const start = store.addMessage({ conversationId: general.id, userId: ana.id, body: "Le budget du projet Alpha", fileIds: [] })!;
    const reply = store.addMessage({ conversationId: general.id, userId: bob.id, body: "Budget validé pour Alpha", fileIds: [], parentId: start.id })!;
    store.addMessage({ conversationId: general.id, userId: bob.id, body: "Rien à voir", fileIds: [] });
    expect(store.searchMessages(ana.id, "alpha budget").map((h) => h.id)).toEqual([reply.id, start.id]);
    expect(store.searchMessages(ana.id, "alpha budget")[0].parentId).toBe(start.id);
    expect(store.searchMessages(ana.id, "   ")).toEqual([]);
  });

  it("ne montre jamais un message d'une conversation fermée à la personne", () => {
    const { ana, bob, cleo } = team();
    const priv = store.createChannel({ name: "direction", private: true, createdBy: ana.id })!;
    store.addMessage({ conversationId: priv, userId: ana.id, body: "salaire confidentiel", fileIds: [] });
    const dm = store.openDm(ana.id, bob.id);
    store.addMessage({ conversationId: dm.id, userId: ana.id, body: "confidentiel entre nous", fileIds: [] });
    expect(store.searchMessages(ana.id, "confidentiel")).toHaveLength(2);
    expect(store.searchMessages(bob.id, "confidentiel")).toHaveLength(1);
    expect(store.searchMessages(cleo.id, "confidentiel")).toHaveLength(0);
  });

  it("prend % et _ pour du texte, pas pour des jokers", () => {
    const { ana, general } = team();
    store.addMessage({ conversationId: general.id, userId: ana.id, body: "Remise de 20% accordée", fileIds: [] });
    store.addMessage({ conversationId: general.id, userId: ana.id, body: "Remise de 200 francs", fileIds: [] });
    expect(store.searchMessages(ana.id, "20%").map((h) => h.body)).toEqual(["Remise de 20% accordée"]);
    expect(store.searchMessages(ana.id, "2_0")).toEqual([]);
  });
});

describe("connexion unique", () => {
  const later = () => new Date(Date.now() + 60_000).toISOString();

  it("un code ne sert qu'une fois, et seulement pour l'outil prévu", () => {
    const { ana } = team();
    store.addSsoCode("h1", "cairn", ana.id, later());
    expect(store.takeSsoCode("h1", "metricove")).toBeNull();
    expect(store.takeSsoCode("h1", "cairn")).toBeNull();
    store.addSsoCode("h2", "cairn", ana.id, later());
    expect(store.takeSsoCode("h2", "cairn")?.id).toBe(ana.id);
    expect(store.takeSsoCode("h2", "cairn")).toBeNull();
  });

  it("un code expiré est refusé", () => {
    const { ana } = team();
    store.addSsoCode("h3", "cairn", ana.id, new Date(Date.now() - 1000).toISOString());
    expect(store.takeSsoCode("h3", "cairn")).toBeNull();
  });

  it("un outil est ouvert aux administrateurs, et aux membres qu'on y ajoute", () => {
    const { ana, bob } = team();
    expect(store.mayOpenModule("notes", ana)).toBe(true);
    expect(store.mayOpenModule("notes", bob)).toBe(false);
    store.setModuleAccess("notes", bob.id, true);
    expect(store.mayOpenModule("notes", bob)).toBe(true);
    expect(store.mayOpenModule("publication", bob)).toBe(false);
    expect(store.moduleAccess()).toEqual({ notes: [bob.id] });
    store.setModuleAccess("notes", bob.id, false);
    expect(store.mayOpenModule("notes", bob)).toBe(false);
  });
});

describe("anciennes bases", () => {
  it("une base de la v0.1 reçoit les nouvelles colonnes sans perdre ses messages", async () => {
    const Database = (await import("better-sqlite3")).default;
    const dir = process.env.DATA_DIR!;
    const old = new Database(path.join(dir, "app.db"));
    old.exec(`
      create table users (id text primary key, email text not null unique, name text not null, role text not null default 'member', salt text not null, password_hash text not null, created_at text not null);
      create table conversations (id text primary key, kind text not null, name text not null default '', topic text not null default '', dm_key text unique, created_by text, created_at text not null);
      create table messages (id integer primary key autoincrement, conversation_id text not null, user_id text not null, body text not null default '', created_at text not null);
      insert into users values ('u1', 'ana@exemple.ch', 'Ana', 'admin', 's', 'h', '2026-11-17T08:00:00.000Z');
      insert into conversations values ('c1', 'channel', 'general', '', null, 'u1', '2026-11-17T08:00:00.000Z');
      insert into messages (conversation_id, user_id, body, created_at) values ('c1', 'u1', 'Ancien message', '2026-11-17T08:01:00.000Z');
    `);
    old.close();

    expect(store.listConversations("u1")[0]).toMatchObject({ name: "general", private: false });
    expect(store.listMessages("c1").messages[0]).toMatchObject({ body: "Ancien message", parentId: null, editedAt: null, replyCount: 0, reactions: [] });
  });
});

describe("appels", () => {
  it("un message d'appel garde sa salle, et seuls ceux qui lisent la conversation peuvent rejoindre", () => {
    const { ana, bob, cleo, general } = team();
    const secret = store.createChannel({ name: "secret", private: true, createdBy: ana.id })!;
    const m = store.addMessage({ conversationId: secret, userId: ana.id, body: "", fileIds: [], call: { slug: "abcd-efgh-2345", title: "#secret" } })!;
    expect(m.call).toEqual({ slug: "abcd-efgh-2345", title: "#secret" });
    expect(store.getMessage(m.id)?.call).toEqual({ slug: "abcd-efgh-2345", title: "#secret" });
    expect(store.mayJoinCall("abcd-efgh-2345", ana.id)).toBe(true);
    expect(store.mayJoinCall("abcd-efgh-2345", bob.id)).toBe(false);
    expect(store.mayJoinCall("inconnu-0000", ana.id)).toBe(false);
    // Un message ordinaire n'a pas d'appel ; un message vide sans appel est refusé.
    expect(store.addMessage({ conversationId: general.id, userId: cleo.id, body: "salut", fileIds: [] })?.call).toBeNull();
    expect(store.addMessage({ conversationId: general.id, userId: cleo.id, body: "", fileIds: [] })).toBeNull();
    expect(store.callTitle(general.id, ana.id)).toBe("#general");
  });

  it("sonne dans une conversation directe ou un petit canal privé, jamais dans un canal public", () => {
    const { ana, bob, cleo, general } = team();
    const dm = store.openDm(ana.id, bob.id).id;
    const secret = store.createChannel({ name: "secret", private: true, createdBy: ana.id })!;
    expect(store.ringAudience(dm, ana.id)).toEqual([bob.id]);
    expect(store.ringAudience(dm, bob.id)).toEqual([ana.id]);
    expect(store.ringAudience(general.id, ana.id)).toEqual([]);
    // Seule dans son canal privé : personne à faire sonner. À deux, il sonne chez l'autre.
    expect(store.ringAudience(secret, ana.id)).toEqual([]);
    store.addMember(secret, bob.id);
    expect(store.ringAudience(secret, ana.id)).toEqual([bob.id]);
    expect(store.ringAudience("inconnue", ana.id)).toEqual([]);
    expect(store.callTitle(dm, ana.id)).toBe("Ana · Bob");
    expect(cleo.id).not.toBe(bob.id);
  });

  it("un canal privé sonne jusqu'à sept autres personnes, plus au-delà, et qui refuse compte les mêmes que la sonnerie", () => {
    const { ana } = team();
    const secret = store.createChannel({ name: "secret", private: true, createdBy: ana.id })!;
    const others = Array.from({ length: 8 }, (_, i) => store.createUser({ ...account(`Membre${i}`), role: "member" })!);
    const ids = (n: number) => others.slice(0, n).map((p) => p.id).sort();
    for (const p of others.slice(0, 6)) store.addMember(secret, p.id);
    // À 7 dans le canal : les 6 autres.
    expect(store.ringAudience(secret, ana.id).sort()).toEqual(ids(6));
    // À 8 : les 7 autres, c'est le plus grand canal qui sonne.
    store.addMember(secret, others[6].id);
    expect(store.ringAudience(secret, ana.id).sort()).toEqual(ids(7));
    // Vu de quelqu'un qu'il a fait sonner (celui qui refuse) : le même nombre, et celle qui appelle en est.
    const told = store.ringAudience(secret, others[0].id);
    expect(told).toHaveLength(7);
    expect(told).toContain(ana.id);
    const m = store.addMessage({ conversationId: secret, userId: ana.id, body: "", fileIds: [], call: { slug: "eeee-eeee-2222", title: "#secret" } })!;
    expect(store.ringingCalls(others[6].id, Date.parse(m.createdAt) + 1000).map((r) => r.call.slug)).toEqual(["eeee-eeee-2222"]);
    // À 9 : il ne sonne plus pour personne, l'appel n'est qu'une invitation dans le canal.
    store.addMember(secret, others[7].id);
    expect(store.ringAudience(secret, ana.id)).toEqual([]);
    expect(store.ringAudience(secret, others[0].id)).toEqual([]);
    expect(store.ringingCalls(others[6].id, Date.parse(m.createdAt) + 1000)).toEqual([]);
  });

  it("un appel sonne pour celui qu'on appelle pendant RING_MS, et seul le dernier d'une conversation sonne", () => {
    const { ana, bob, cleo, general } = team();
    const dm = store.openDm(ana.id, bob.id).id;
    const first = store.addMessage({ conversationId: dm, userId: ana.id, body: "", fileIds: [], call: { slug: "aaaa-aaaa-2222", title: "Ana · Bob", video: false } })!;
    const now = Date.parse(first.createdAt);
    expect(store.ringingCalls(bob.id, now + 1000)).toEqual([{ call: { slug: "aaaa-aaaa-2222", title: "Ana · Bob", video: false }, conversationId: dm, messageId: first.id, fromId: ana.id, at: first.createdAt, ringsFor: store.RING_MS - 1000 }]);
    // Le temps qu'il lui reste à sonner est compté par le serveur (l'horloge d'un appareil peut être fausse), jamais négatif.
    expect(store.ringingCalls(bob.id, now + store.RING_MS - 1)[0].ringsFor).toBe(1);
    // Pas pour celle qui appelle, ni pour quelqu'un d'autre.
    expect(store.ringingCalls(ana.id, now + 1000)).toEqual([]);
    expect(store.ringingCalls(cleo.id, now + 1000)).toEqual([]);
    // Un appel dans un canal public ne sonne pour personne.
    store.addMessage({ conversationId: general.id, userId: ana.id, body: "", fileIds: [], call: { slug: "bbbb-bbbb-2222", title: "#general" } });
    expect(store.ringingCalls(bob.id, now + 1000).map((r) => r.call.slug)).toEqual(["aaaa-aaaa-2222"]);
    // Elle raccroche et rappelle : seul le second appel sonne.
    const second = store.addMessage({ conversationId: dm, userId: ana.id, body: "", fileIds: [], call: { slug: "cccc-cccc-2222", title: "Ana · Bob" } })!;
    expect(store.ringingCalls(bob.id, Date.parse(second.createdAt) + 1000).map((r) => r.call.slug)).toEqual(["cccc-cccc-2222"]);
    // Passé le temps de la sonnerie, plus rien ne sonne.
    expect(store.ringingCalls(bob.id, Date.parse(second.createdAt) + store.RING_MS + 1000)).toEqual([]);
  });

  it("seul celui qui a lancé l'appel peut l'annuler, et tant qu'il peut encore sonner", () => {
    const { ana, bob } = team();
    const dm = store.openDm(ana.id, bob.id).id;
    const m = store.addMessage({ conversationId: dm, userId: ana.id, body: "", fileIds: [], call: { slug: "dddd-dddd-2222", title: "Ana · Bob" } })!;
    const now = Date.parse(m.createdAt);
    expect(store.callStartedBy("dddd-dddd-2222", ana.id, now + 5000)).toBe(dm);
    expect(store.callStartedBy("dddd-dddd-2222", bob.id, now + 5000)).toBeNull();
    expect(store.callStartedBy("zzzz-zzzz-2222", ana.id, now + 5000)).toBeNull();
    expect(store.callStartedBy("dddd-dddd-2222", ana.id, now + store.RING_MS + 5000)).toBeNull();
    // Raccrocher un peu après la fin de la sonnerie : la route d'annulation regarde deux fois plus loin.
    expect(store.callStartedBy("dddd-dddd-2222", ana.id, now + store.RING_MS + 5000, 2 * store.RING_MS)).toBe(dm);
    expect(store.callStartedBy("dddd-dddd-2222", ana.id, now + 2 * store.RING_MS + 5000, 2 * store.RING_MS)).toBeNull();
    // Sur la vie de la salle (12 heures) : qui a lancé l'appel et y revient plus tard reste celle qui l'a lancé.
    expect(store.callStartedBy("dddd-dddd-2222", ana.id, now + 3_600_000, 12 * 3_600_000)).toBe(dm);
    expect(store.callStartedBy("dddd-dddd-2222", bob.id, now + 3_600_000, 12 * 3_600_000)).toBeNull();
  });

  it("retrouve un appel par sa salle, et les appels assez jeunes pour sonner, sans lire tous les messages", () => {
    const { ana, bob } = team();
    const dm = store.openDm(ana.id, bob.id).id;
    store.addMessage({ conversationId: dm, userId: ana.id, body: "", fileIds: [], call: { slug: "ffff-ffff-2222", title: "Ana · Bob" } });
    // Les requêtes telles que les fonctions les posent, et le plan que SQLite en fait.
    const prepare = vi.spyOn(store.db(), "prepare");
    const plansOf = (ask: () => unknown) => {
      prepare.mockClear();
      ask();
      const asked = prepare.mock.calls.map(([sql]) => sql).filter((sql) => sql.includes("from messages where call is not null"));
      return asked.map((sql) => (store.db().prepare(`explain query plan ${sql}`).all(...Array.from({ length: sql.split("?").length - 1 }, () => "x")) as { detail: string }[]).map((r) => r.detail).join(" / "));
    };
    const bySlug = [plansOf(() => store.mayJoinCall("ffff-ffff-2222", bob.id)), plansOf(() => store.callConversations("ffff-ffff-2222")), plansOf(() => store.callStartedBy("ffff-ffff-2222", ana.id))];
    for (const plans of bySlug) {
      expect(plans).toHaveLength(1);
      expect(plans[0]).toContain("USING INDEX messages_call_slug");
    }
    const byAge = plansOf(() => store.ringingCalls(bob.id));
    expect(byAge).toHaveLength(1);
    expect(byAge[0]).toContain("USING INDEX messages_call_at");
    prepare.mockRestore();
    // Et les index ne changent rien à ce qu'elles trouvent.
    expect(store.mayJoinCall("ffff-ffff-2222", bob.id)).toBe(true);
    expect(store.callConversations("ffff-ffff-2222")).toEqual([dm]);
    expect(store.ringingCalls(bob.id).map((r) => r.call.slug)).toEqual(["ffff-ffff-2222"]);
  });
});
