import { NextResponse } from "next/server";
import { callsConfigured } from "@/server/alfred";
import { currentUser } from "@/server/auth";
import { ringingNow } from "@/server/call-entry";
import { unauthorized } from "@/server/http";

export const dynamic = "force-dynamic";

/**
 * The calls ringing for me right now. Asked when the app opens or comes back to the front (from the
 * iPhone's notification, for instance): the live event of the call was sent before the page was there.
 * A call the caller gave up, that I answered or declined on another device, or that others answered
 * and left already, does not ring again. Each says how long it still rings (`ringsFor`), counted here:
 * the clock of a device may be off.
 */
export async function GET() {
  const me = await currentUser();
  if (!me) return unauthorized();
  return NextResponse.json({ calls: callsConfigured() ? await ringingNow(me.id) : [] });
}
