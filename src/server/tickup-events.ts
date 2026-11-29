import "server-only";
import crypto from "node:crypto";
import { slugify } from "@/lib/utils";
import { addMessage, addTickupChannel, tickupBot, tickupChannel } from "@/server/db";
import { publish } from "@/server/events";
import { MAX_NAME } from "@/server/http";
import { webhookText } from "@/server/webhook";

/**
 * TickUp, the project tool of the suite, posts its events here (POST /api/hooks/tickup), with
 * "Authorization: Bearer <TICKUP_WEBHOOK_TOKEN>" (SUITE_WEBHOOK_TOKEN on TickUp's side).
 * Each project gets its own public channel, #projet-<name>, opened by its first message. TickUp writes
 * the sentence itself (`text`, null when there is nothing to say), Lamio only puts it in the right channel.
 * See "Les événements" in TickUp's README for the shape of an event.
 */

export const MIN_TICKUP_TOKEN = 24;

/** The shared secret, or null when the link is not configured (the address then answers 404). */
export function tickupToken(env: Record<string, string | undefined> = process.env): string | null {
  const token = (env.TICKUP_WEBHOOK_TOKEN ?? "").trim();
  return token.length >= MIN_TICKUP_TOKEN ? token : null;
}

/** Why the link is off, said so that whoever reads it in TickUp knows what to fix. */
export function tickupTokenProblem(env: Record<string, string | undefined> = process.env): string {
  return (env.TICKUP_WEBHOOK_TOKEN ?? "").trim()
    ? `TICKUP_WEBHOOK_TOKEN est trop court dans le .env de Lamio : ${MIN_TICKUP_TOKEN} caractères au moins (le même que SUITE_WEBHOOK_TOKEN dans TickUp)`
    : `Lien avec TickUp non configuré : définis TICKUP_WEBHOOK_TOKEN (${MIN_TICKUP_TOKEN} caractères au moins) dans le .env de Lamio`;
}

const sha256 = (value: string) => crypto.createHash("sha256").update(value).digest();

/** "Bearer <token>", compared in constant time. */
export function validBearer(expected: string, header: string | null): boolean {
  if (!header?.startsWith("Bearer ")) return false;
  return crypto.timingSafeEqual(sha256(header.slice(7).trim()), sha256(expected));
}

export type TickupProject = { id: string; key: string; name: string; archived: boolean; url: string | null };

/** A project as TickUp sends it, or null when it does not look like one. */
export function readProject(v: unknown): TickupProject | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const p = v as Record<string, unknown>;
  const id = typeof p.id === "string" ? p.id.trim() : "";
  const key = typeof p.key === "string" ? p.key.trim() : "";
  const name = typeof p.name === "string" ? p.name.trim().slice(0, MAX_NAME) : "";
  if (!id || id.length > 64 || !/^[A-Za-z0-9]{1,12}$/.test(key) || !name) return null;
  const url = typeof p.url === "string" && /^https?:\/\/\S+$/.test(p.url) && p.url.length <= 500 ? p.url : null;
  return { id, key, name, archived: p.archived === true, url };
}

/** The names to try for a project's channel: #projet-<name>, else #projet-<key>, else numbered. */
export function channelNames(p: Pick<TickupProject, "key" | "name">): string[] {
  const byName = slugify(`projet ${p.name}`);
  const byKey = slugify(`projet ${p.key}`);
  const numbered = Array.from({ length: 98 }, (_, i) => `${byName.slice(0, 36).replace(/-+$/, "")}-${i + 2}`);
  return [...new Set([byName, byKey, ...numbered])];
}

/** The first message of a project's channel. */
export function introText(p: TickupProject): string {
  return `Ce canal suit le projet ${p.name} (${p.key}) de TickUp : les tickets créés, terminés, déplacés, attribués et commentés s'affichent ici.${p.url ? `\n${p.url}` : ""}`;
}

/**
 * TickUp's account writes in a channel. Its @names mention nobody in Lamio: they were written for
 * TickUp, which already told the people concerned (and "@tous" means nothing there).
 */
const say = (conversationId: string, body: string) => addMessage({ conversationId, userId: tickupBot().id, body, fileIds: [], mentions: false });

/**
 * The channel of this project, opened with its first message if it had none. Null if no name is free.
 * Nothing is published: the caller tells the clients, once, when it is done.
 */
function projectChannel(p: TickupProject): { id: string; created: boolean } | null {
  const existing = tickupChannel(p.id);
  if (existing) return { id: existing, created: false };
  const channel = addTickupChannel({ projectId: p.id, names: channelNames(p), topic: `Le projet ${p.name} dans TickUp`.slice(0, 200), botId: tickupBot().id });
  if (!channel) return null;
  say(channel.id, introText(p));
  return { id: channel.id, created: true };
}

/**
 * Posts one of TickUp's sentences in the channel of its project. A channel opened just now is told
 * with a single "refresh" (the sidebar reloads with its unread messages), not as messages: a client
 * that does not know the conversation yet would take them for direct messages and pop them up.
 */
export function postInProject(p: TickupProject, text: string) {
  const channel = projectChannel(p);
  if (!channel) return null;
  const message = say(channel.id, text);
  if (channel.created) publish({ type: "refresh" }, "all");
  else if (message) publish({ type: "message", message }, "all");
  return message;
}

/** The sentence of an event, as Lamio shows it (plain text, cut if too long). */
export const eventText = (v: unknown) => (typeof v === "string" ? webhookText({ text: v }) : null);

/** « Synchroniser » in TickUp: opens the channels of the active projects that have none yet. */
export function syncProjects(list: unknown): { created: number; existing: number; message: string } {
  const projects = (Array.isArray(list) ? list : []).slice(0, 500).map(readProject).filter((p): p is TickupProject => !!p && !p.archived);
  let created = 0;
  let existing = 0;
  for (const p of projects) {
    const channel = projectChannel(p);
    if (channel?.created) created++;
    else if (channel) existing++;
  }
  // The new channels (and maybe the TickUp account) appear in every sidebar at once.
  if (created) publish({ type: "refresh" }, "all");
  const message = !projects.length
    ? "Aucun projet actif à relier."
    : created
      ? `${created} ${created > 1 ? "canaux créés" : "canal créé"}${existing ? `, ${existing} déjà là` : ""}.`
      : existing > 1
        ? `Les ${existing} canaux sont déjà là.`
        : "Le canal du projet est déjà là.";
  return { created, existing, message };
}
