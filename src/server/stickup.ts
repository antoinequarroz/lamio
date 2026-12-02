import "server-only";
import { addMessage, addTickupChannel, stickupBot, tickupChannel } from "@/server/db";
import { publish } from "@/server/events";

/**
 * StickUp, the whiteboard of the suite, posts its events here (POST /api/hooks/stickup), with
 * "Authorization: Bearer <STICKUP_WEBHOOK_TOKEN>" (SUITE_WEBHOOK_TOKEN on StickUp's side), in the same
 * shape as TickUp's. Its sentences (`text`: a board created, archived, put in the trash or restored, a
 * mention, a new version) go to one public channel, #tableaux, opened by the first one. StickUp leaves
 * `text` empty for boards kept to the people invited, so their names never reach the channel.
 */

export const MIN_STICKUP_TOKEN = 24;

/** The shared secret, or null when the link is not configured (the address then answers 404). */
export function stickupToken(env: Record<string, string | undefined> = process.env): string | null {
  const token = (env.STICKUP_WEBHOOK_TOKEN ?? "").trim();
  return token.length >= MIN_STICKUP_TOKEN ? token : null;
}

/** Why the link is off, said so that whoever reads it knows what to fix. */
export function stickupTokenProblem(env: Record<string, string | undefined> = process.env): string {
  return (env.STICKUP_WEBHOOK_TOKEN ?? "").trim()
    ? `STICKUP_WEBHOOK_TOKEN est trop court dans le .env de Lamio : ${MIN_STICKUP_TOKEN} caractères au moins (le même que SUITE_WEBHOOK_TOKEN dans StickUp)`
    : `Lien avec StickUp non configuré : définis STICKUP_WEBHOOK_TOKEN (${MIN_STICKUP_TOKEN} caractères au moins) dans le .env de Lamio`;
}

/** Where StickUp's channel is remembered, next to TickUp's projects. */
const KEY = "stickup:tableaux";
const NAMES = ["tableaux", "tableaux-stickup", "stickup", ...Array.from({ length: 20 }, (_, i) => `tableaux-${i + 2}`)];

export function introText(appUrl: string | null): string {
  return `Ce canal suit les tableaux de StickUp : ceux qui sont créés, archivés, mis à la corbeille ou restaurés, les mentions dans les commentaires et les nouvelles versions. Les tableaux réservés aux personnes invitées n'y apparaissent pas.${appUrl ? `\n${appUrl}` : ""}`;
}

const say = (conversationId: string, body: string) => addMessage({ conversationId, userId: stickupBot().id, body, fileIds: [], mentions: false });

/**
 * Posts one of StickUp's sentences in #tableaux, opening it first if needed. Null if no name is free.
 * A channel opened just now is announced with a single "refresh", as for TickUp's projects.
 */
export function postInBoards(text: string, appUrl: string | null) {
  let channel = tickupChannel(KEY);
  let created = false;
  if (!channel) {
    const opened = addTickupChannel({ projectId: KEY, names: NAMES, topic: "Les tableaux de StickUp", botId: stickupBot().id });
    if (!opened) return null;
    channel = opened.id;
    created = true;
    say(channel, introText(appUrl));
  }
  const message = say(channel, text);
  if (created) publish({ type: "refresh" }, "all");
  else if (message) publish({ type: "message", message }, "all");
  return message;
}

/** StickUp's own address, when the event gives one. */
export const readAppUrl = (v: unknown) => (typeof v === "string" && /^https?:\/\/\S+$/.test(v) && v.length <= 500 ? v.replace(/\/+$/, "") : null);
