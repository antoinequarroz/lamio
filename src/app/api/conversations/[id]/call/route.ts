import { NextResponse } from "next/server";
import { AlfredError, callEntry, callsConfigured, callStatus, createCallRoom } from "@/server/alfred";
import { currentUser } from "@/server/auth";
import { enterCall, ringingNow } from "@/server/call-entry";
import { callAnswered, missedCallAlert, ongoingCallAlert, settleCall, stillRings } from "@/server/calls";
import { accessTo, addMessage, audienceOf, callTitle, RING_MS, ringAudience, ringingCalls } from "@/server/db";
import { publish } from "@/server/events";
import { body, fail, unauthorized } from "@/server/http";
import { pushAlert } from "@/server/push/alert";
import { withinRate } from "@/server/webhook";
import type { RingingCall, StartedCall } from "@/lib/types";

type Params = { params: Promise<{ id: string }> };

/**
 * Starts a call in a conversation, audio or video ({ video: false } for audio): Alfred creates the
 * room, and a message with the call's card goes to the conversation, so everyone in it can join.
 * In a direct conversation or a small private channel it rings, on the iPhone too.
 *
 * The caller's entry into the room is taken first and comes back with the answer: a call that its
 * caller cannot enter must not ring anyone. And when a call already rings for me in this
 * conversation, the answer is that call: I answer it instead of calling across it.
 */
export async function POST(req: Request, { params }: Params) {
  const me = await currentUser();
  if (!me) return unauthorized();
  if (!callsConfigured()) return fail("Les appels ne sont pas branchés", 404);
  const { id } = await params;
  const kind = accessTo(id, me.id);
  if (!kind) return fail("Conversation introuvable", 404);
  // Each call makes a room in Alfred and rings an iPhone with its sound: not in a loop.
  if (!withinRate(`call:${me.id}`, 6)) return fail("Trop d'appels en peu de temps. Réessaie dans une minute.", 429);
  const video = (await body(req)).video !== false;
  try {
    const lookedAt = Date.now();
    const ringing = (await ringingNow(me.id)).find((r) => r.conversationId === id);
    const theirs = ringing && (await answer(ringing, me));
    if (theirs) return NextResponse.json(theirs);
    const title = callTitle(id, me.id);
    const room = await createCallRoom(title);
    // Refused here, the call does not exist for anyone. Its room stays in Alfred, empty: no route of Alfred deletes one.
    const entry = await callEntry(room.slug, me);
    // Two people who call each other at the same moment: a call posted here while Alfred was asked
    // rings for me now, and I answer it (the room made above stays empty). Nothing is awaited between
    // this look and my own card when nothing rings: one of the two always sees the other's call.
    const crossing = ringingCalls(me.id).find((r) => r.conversationId === id && Date.parse(r.at) >= lookedAt && stillRings(r.call.slug, me.id));
    const crossed = crossing && (await answer(crossing, me));
    if (crossed) return NextResponse.json(crossed);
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
      setTimeout(() => void rangOut(room.slug, id, me.name, kind === "dm" ? null : title, ring).catch(() => undefined), RING_MS).unref();
    }
    // `rings`: who hears it ring, so the caller's screen says "Sonnerie" and not just "en attente".
    return NextResponse.json({ call: message.call, rings: ring, entry } satisfies StartedCall);
  } catch (err) {
    if (err instanceof AlfredError) return fail(err.message, err.status);
    throw err;
  }
}

/**
 * A call rings for me in the conversation where I am starting one: I answer it. Null when it was
 * called off while Alfred was asked: nothing rings here any more, and mine is a new call.
 */
async function answer(ringing: RingingCall, me: { id: string; name: string }): Promise<StartedCall | null> {
  const entry = await enterCall(ringing.call.slug, me);
  return entry && { call: ringing.call, rings: [], entry };
}

/**
 * The call has rung its time. On the iPhones it still rang for, "… t'appelle" becomes "Appel manqué",
 * or "Appel en cours" when others answered it and are in it: that one can still be joined.
 * (When the caller hangs up first, the cancel route has said so already, and nothing rings any more.)
 */
async function rangOut(slug: string, conversationId: string, callerName: string, where: string | null, ring: string[]) {
  const waiting = () => ring.filter((userId) => stillRings(slug, userId));
  if (!waiting().length) return;
  // Alfred does not say: not known, a missed call.
  const on = callAnswered(slug) && ((await callStatus(slug).catch(() => null))?.live ?? 0) > 0;
  // Read again: someone may have answered while Alfred was asked.
  const still = waiting();
  if (still.length) void pushAlert(still, on ? ongoingCallAlert(slug, conversationId, callerName, where) : missedCallAlert(slug, conversationId, callerName));
}
