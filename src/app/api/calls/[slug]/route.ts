import { NextResponse } from "next/server";
import { AlfredError, callStatus, validSlug } from "@/server/alfred";
import { currentUser } from "@/server/auth";
import { callCancelled, callDeclined, callOver } from "@/server/calls";
import { mayJoinCall } from "@/server/db";
import { fail, unauthorized } from "@/server/http";
import type { CallStatus } from "@/lib/types";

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
  if (callCancelled(slug)) return NextResponse.json({ status: "ended", live: 0, cancelled: true, declined: callDeclined(slug) } satisfies CallStatus);
  try {
    const status = await callStatus(slug);
    // Answered, then left by everyone: over, although its room stays open in Alfred. What Lamio
    // remembers is read after the wait: a hang-up or a refusal that came meanwhile is said too.
    return NextResponse.json({ ...(callOver(slug, status.live) ? { status: "ended", live: 0 } : status), cancelled: callCancelled(slug), declined: callDeclined(slug) } satisfies CallStatus);
  } catch (err) {
    if (err instanceof AlfredError) return fail(err.message, err.status);
    throw err;
  }
}
