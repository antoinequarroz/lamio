import { NextResponse } from "next/server";
import { validSlug } from "@/server/alfred";
import { currentUser } from "@/server/auth";
import { declineCall } from "@/server/calls";
import { callConversations, mayJoinCall, ringAudience } from "@/server/db";
import { publish } from "@/server/events";
import { fail, unauthorized } from "@/server/http";

/** "Refuser" on a call that rings: the people of the conversation are told, and my other devices stop ringing. */
export async function POST(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const me = await currentUser();
  if (!me) return unauthorized();
  const { slug } = await params;
  if (!validSlug(slug) || !mayJoinCall(slug, me.id)) return fail("Appel introuvable", 404);
  declineCall(slug, me.id);
  // Only where calls ring (direct, small private channel): the people who heard it, and the caller.
  const audience = new Set([me.id]);
  for (const id of callConversations(slug)) for (const userId of ringAudience(id, "")) audience.add(userId);
  publish({ type: "call", slug, action: "declined", userId: me.id }, [...audience]);
  return NextResponse.json({ ok: true });
}
