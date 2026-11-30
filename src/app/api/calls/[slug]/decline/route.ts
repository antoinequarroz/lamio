import { NextResponse } from "next/server";
import { validSlug } from "@/server/alfred";
import { currentUser } from "@/server/auth";
import { ringingFor, tellSettled } from "@/server/call-entry";
import { declineCall } from "@/server/calls";
import { callConversations, mayJoinCall, ringAudience } from "@/server/db";
import { publish } from "@/server/events";
import { fail, unauthorized } from "@/server/http";

/** "Refuser" on a call that rings: the people it rang and its caller are told, and my other devices stop ringing. */
export async function POST(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const me = await currentUser();
  if (!me) return unauthorized();
  const { slug } = await params;
  if (!validSlug(slug) || !mayJoinCall(slug, me.id)) return fail("Appel introuvable", 404);
  const ringing = ringingFor(slug, me.id);
  declineCall(slug, me.id);
  // Only where calls ring (direct, small private channel): the people who heard it, and the caller.
  // Counted from me, a member like the caller: the same number of others as the ring counted.
  const audience = new Set([me.id]);
  for (const id of callConversations(slug)) for (const userId of ringAudience(id, me.id)) audience.add(userId);
  publish({ type: "call", slug, action: "declined", userId: me.id }, [...audience]);
  if (ringing) tellSettled(me.id, ringing, "declined");
  return NextResponse.json({ ok: true });
}
