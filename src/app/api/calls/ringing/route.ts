import { NextResponse } from "next/server";
import { callsConfigured } from "@/server/alfred";
import { currentUser } from "@/server/auth";
import { stillRings } from "@/server/calls";
import { ringingCalls } from "@/server/db";
import { unauthorized } from "@/server/http";

export const dynamic = "force-dynamic";

/**
 * The calls ringing for me right now. Asked when the app opens or comes back to the front (from the
 * iPhone's notification, for instance): the live event of the call was sent before the page was there.
 * A call the caller gave up, or that I answered or declined on another device, does not ring again.
 */
export async function GET() {
  const me = await currentUser();
  if (!me) return unauthorized();
  return NextResponse.json({ calls: callsConfigured() ? ringingCalls(me.id).filter((r) => stillRings(r.call.slug, me.id)) : [] });
}
