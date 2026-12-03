import { NextResponse } from "next/server";
import { body, fail } from "@/server/http";
import { postInBoards, readAppUrl, stickupToken, stickupTokenProblem } from "@/server/stickup";
import { eventText, validBearer } from "@/server/tickup-events";
import { withinRate } from "@/server/webhook";

export const dynamic = "force-dynamic";

/** At most this many messages per minute: an agent creating 100 boards must not flood the channel. */
const PER_MINUTE = 30;

/**
 * StickUp's events (SUITE_WEBHOOK_URL on its side), with "Authorization: Bearer <STICKUP_WEBHOOK_TOKEN>".
 *   { source: "stickup", event, board, text, … }   →   200 { ok, posted }
 * The sentence (`text`) goes to #tableaux, opened by the first one.
 */
export async function POST(req: Request) {
  const token = stickupToken();
  if (!token) return fail(stickupTokenProblem(), 404);
  if (!validBearer(token, req.headers.get("authorization"))) return fail("Jeton refusé", 401);
  const data = await body(req);
  if (data.source !== "stickup" || typeof data.event !== "string") return fail("Événement StickUp attendu");
  const text = eventText(data.text);
  // Nothing worth a message: a board renamed, or a board kept to the people invited.
  if (!text) return NextResponse.json({ ok: true, posted: false });
  if (!withinRate("stickup", PER_MINUTE)) return fail("Trop de messages de StickUp, réessaie dans une minute", 429);
  const message = postInBoards(text, readAppUrl(data.appUrl));
  if (!message) return fail("Aucun nom de canal libre pour les tableaux", 409);
  return NextResponse.json({ ok: true, posted: true, conversationId: message.conversationId, id: message.id });
}
