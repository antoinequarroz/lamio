import { NextResponse } from "next/server";
import { callStatus, validSlug } from "@/server/alfred";
import { currentUser } from "@/server/auth";
import { callAnswered, cancelCall, missedCallAlert, stillRings } from "@/server/calls";
import { callStartedBy, RING_MS, ringAudience } from "@/server/db";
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
  // Also a little after it stopped ringing ("Pas de réponse", then the caller leaves): its card says so at once.
  const conversationId = validSlug(slug) ? callStartedBy(slug, me.id, Date.now(), 2 * RING_MS) : null;
  if (!conversationId) return fail("Appel introuvable", 404);
  // The caller's screen may say this without having seen anyone (it never got into the room) while
  // others answered and talk: two people who have each other keep their call, its starter merely
  // left it. Alone in it, or when Alfred cannot say, the call is over as below: nobody is coming.
  if (callAnswered(slug) && ((await callStatus(slug).catch(() => null))?.live ?? 0) >= 2) return NextResponse.json({ ok: true });
  const ring = ringAudience(conversationId, me.id);
  // Who had neither answered nor declined while it rang: for them it is a missed call. (Once it has
  // rung its time, telling them is for the timer set when the call started: it has told them, or it
  // is still asking Alfred and will see this hang-up.)
  const waiting = callStartedBy(slug, me.id) ? ring.filter((id) => stillRings(slug, id)) : [];
  // Said twice when the page closes (the button, then the page going away): once is enough.
  if (cancelCall(slug)) {
    publish({ type: "call", slug, action: "cancelled", userId: me.id }, [me.id, ...ring]);
    if (waiting.length) void pushAlert(waiting, missedCallAlert(slug, conversationId, me.name));
  }
  return NextResponse.json({ ok: true });
}
