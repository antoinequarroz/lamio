import { NextResponse } from "next/server";
import { AlfredError, callStatus, validSlug } from "@/server/alfred";
import { currentUser } from "@/server/auth";
import { callCancelled, callDeclined, callOver } from "@/server/calls";
import { mayJoinCall } from "@/server/db";
import { fail, unauthorized } from "@/server/http";

export const dynamic = "force-dynamic";

/**
 * Whether a call is still on, and how many people are in it, for its card. With what Lamio remembers
 * while it can ring, for a call screen that was not there when it was said: called off by its
 * starter (`cancelled`), and who declined it.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const me = await currentUser();
  if (!me) return unauthorized();
  const { slug } = await params;
  if (!validSlug(slug) || !mayJoinCall(slug, me.id)) return fail("Appel introuvable", 404);
  // Called off while it rang: over, even if the room stays open in Alfred for hours.
  const declined = callDeclined(slug);
  if (callCancelled(slug)) return NextResponse.json({ status: "ended", live: 0, cancelled: true, declined });
  try {
    const status = await callStatus(slug);
    // Answered, then left by everyone: over, although its room stays open in Alfred.
    return NextResponse.json({ ...(callOver(slug, status.live) ? { status: "ended", live: 0 } : status), cancelled: false, declined });
  } catch (err) {
    if (err instanceof AlfredError) return fail(err.message, err.status);
    throw err;
  }
}
