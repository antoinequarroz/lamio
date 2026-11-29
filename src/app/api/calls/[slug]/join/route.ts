import { NextResponse } from "next/server";
import { AlfredError, callEntry, validSlug } from "@/server/alfred";
import { currentUser } from "@/server/auth";
import { answerCall, callCancelled, settleCall } from "@/server/calls";
import { callStartedBy, mayJoinCall } from "@/server/db";
import { publish } from "@/server/events";
import { fail, unauthorized } from "@/server/http";

/**
 * Joining a call: Alfred gives this person an entry into the room (the video server and a token
 * that lasts two minutes), under their Lamio name and without waiting room. Lamio's call screen
 * connects with it. My other devices stop ringing.
 */
export async function POST(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const me = await currentUser();
  if (!me) return unauthorized();
  const { slug } = await params;
  if (!validSlug(slug) || !mayJoinCall(slug, me.id)) return fail("Appel introuvable", 404);
  // The person who called hung up a moment ago: nobody is waiting in that room.
  if (callCancelled(slug)) return fail("L'appel est terminé.", 410);
  try {
    const entry = await callEntry(slug, me.name);
    // The hang-up may have crossed this answer while Alfred was asked: nobody is coming.
    if (callCancelled(slug)) return fail("L'appel est terminé.", 410);
    // The person who started the call enters it this way too, and that is not an answer.
    if (callStartedBy(slug, me.id)) settleCall(slug, me.id);
    else answerCall(slug, me.id);
    publish({ type: "call", slug, action: "answered", userId: me.id }, [me.id]);
    return NextResponse.json(entry);
  } catch (err) {
    if (err instanceof AlfredError) return fail(err.message, err.status);
    throw err;
  }
}
