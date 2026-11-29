import { NextResponse } from "next/server";
import { validSlug } from "@/server/alfred";
import { currentUser } from "@/server/auth";
import { cancelCall, missedCallAlert, stillRings } from "@/server/calls";
import { callStartedBy, ringAudience } from "@/server/db";
import { publish } from "@/server/events";
import { fail, unauthorized } from "@/server/http";
import { pushAlert } from "@/server/push/alert";

/**
 * The person who started a call hangs up before anyone answered: it stops ringing everywhere at
 * once, like a phone, instead of ringing on until the people called find the room empty. On the
 * iPhone the notification of the call becomes "Appel manqué", without a sound.
 */
export async function POST(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const me = await currentUser();
  if (!me) return unauthorized();
  const { slug } = await params;
  const conversationId = validSlug(slug) ? callStartedBy(slug, me.id) : null;
  if (!conversationId) return fail("Appel introuvable", 404);
  const ring = ringAudience(conversationId, me.id);
  // Who had neither answered nor declined: for them it is a missed call.
  const waiting = ring.filter((id) => stillRings(slug, id));
  // Said twice when the page closes (the button, then the page going away): once is enough.
  if (cancelCall(slug)) {
    publish({ type: "call", slug, action: "cancelled", userId: me.id }, [me.id, ...ring]);
    void pushAlert(waiting, missedCallAlert(slug, conversationId, me.name));
  }
  return NextResponse.json({ ok: true });
}
