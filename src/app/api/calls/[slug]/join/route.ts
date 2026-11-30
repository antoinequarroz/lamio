import { NextResponse } from "next/server";
import { AlfredError, validSlug } from "@/server/alfred";
import { currentUser } from "@/server/auth";
import { enterCall } from "@/server/call-entry";
import { mayJoinCall } from "@/server/db";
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
  try {
    const entry = await enterCall(slug, me);
    // The person who called hung up, a moment ago or while Alfred was asked: nobody is waiting in that room.
    return entry ? NextResponse.json(entry) : fail("L'appel est terminé.", 410);
  } catch (err) {
    if (err instanceof AlfredError) return fail(err.message, err.status);
    throw err;
  }
}
