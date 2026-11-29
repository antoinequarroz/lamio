import { NextResponse } from "next/server";
import { AlfredError, callEntry, callsConfigured, createCallRoom } from "@/server/alfred";
import { currentUser } from "@/server/auth";
import { missedCallAlert, settleCall, stillRings } from "@/server/calls";
import { accessTo, addMessage, audienceOf, callTitle, RING_MS, ringAudience } from "@/server/db";
import { publish } from "@/server/events";
import { body, fail, unauthorized } from "@/server/http";
import { pushAlert } from "@/server/push/alert";
import type { StartedCall } from "@/lib/types";

type Params = { params: Promise<{ id: string }> };

/**
 * Starts a call in a conversation, audio or video ({ video: false } for audio): Alfred creates the
 * room, and a message with the call's card goes to the conversation, so everyone in it can join.
 * In a direct conversation or a small private channel it rings, on the iPhone too.
 *
 * The caller's entry into the room is taken first and comes back with the answer: a call that its
 * caller cannot enter must not ring anyone.
 */
export async function POST(req: Request, { params }: Params) {
  const me = await currentUser();
  if (!me) return unauthorized();
  if (!callsConfigured()) return fail("Les appels ne sont pas branchés", 404);
  const { id } = await params;
  if (!accessTo(id, me.id)) return fail("Conversation introuvable", 404);
  const video = (await body(req)).video !== false;
  try {
    const room = await createCallRoom(callTitle(id, me.id));
    const entry = await callEntry(room.slug, me.name);
    const message = addMessage({ conversationId: id, userId: me.id, body: "", fileIds: [], call: { ...room, video } });
    if (!message?.call) return fail("Appel impossible", 500);
    // Entering my own call is not an answer.
    settleCall(room.slug, me.id);
    publish({ type: "message", message }, audienceOf(id));
    const ring = ringAudience(id, me.id);
    if (ring.length) {
      void pushAlert(ring, {
        id: `call-${room.slug}`,
        title: `${me.name} t'appelle`,
        body: video ? "Appel vidéo dans Lamio. Touche pour répondre." : "Appel audio dans Lamio. Touche pour répondre.",
        url: `/c/${id}`,
        thread: "call",
        urgent: true,
        expiresAt: Date.now() + RING_MS,
      });
      // Nobody answered in time: on the iPhones it still rang for, "t'appelle" becomes "Appel manqué".
      // (When the caller hangs up first, the cancel route has said so already, and nothing rings any more.)
      setTimeout(() => void pushAlert(ring.filter((userId) => stillRings(room.slug, userId)), missedCallAlert(room.slug, id, me.name)), RING_MS).unref();
    }
    // `rings`: who hears it ring, so the caller's screen says "Sonnerie" and not just "en attente".
    return NextResponse.json({ call: message.call, rings: ring, entry } satisfies StartedCall);
  } catch (err) {
    if (err instanceof AlfredError) return fail(err.message, err.status);
    throw err;
  }
}
