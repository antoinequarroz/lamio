import "server-only";
import { ofName } from "@/lib/utils";
import { RING_MS } from "./db";
import type { PushAlert } from "./push/alert";

/*
 * What happened to the calls that ring, kept in memory for as long as they can ring: the person who
 * started one hung up before anyone answered, someone answered it or declined it. The live events
 * tell the open apps at once; this is for what asks later (an iPhone opened from the notification of
 * the call, a page reloaded, the call's card): it must not ring again for a call that is over.
 *
 * Nothing to store: after RING_MS a call does not ring anyway, and a restart of the server during
 * those seconds only means a call may ring a little longer.
 */

type Ring = { until: number; cancelled: boolean; done: Set<string>; declined: Set<string>; answered: Set<string>; answeredAt: number | null };
const globalForCalls = globalThis as unknown as { __rings?: Map<string, Ring> };
const rings = (globalForCalls.__rings ??= new Map<string, Ring>());

/** Twice the time a call rings: a clock that is a little off on a phone does not bring it back. */
const KEEP_MS = 2 * RING_MS;

function ringOf(slug: string, nowMs: number): Ring {
  for (const [s, r] of rings) if (r.until <= nowMs) rings.delete(s);
  let ring = rings.get(slug);
  if (!ring) rings.set(slug, (ring = { until: nowMs + KEEP_MS, cancelled: false, done: new Set(), declined: new Set(), answered: new Set(), answeredAt: null }));
  return ring;
}

/**
 * The caller hung up without having seen anyone in the call. False when it was known already (the
 * page says it twice when it closes). Someone may have answered at that very second: the call is
 * over all the same (nobody is coming): the entry they were taking is refused, and a call screen
 * already open is told and closes. The cancel route does not come here when two people or more are
 * in the call: those keep it.
 */
export function cancelCall(slug: string, nowMs = Date.now()): boolean {
  const ring = ringOf(slug, nowMs);
  if (ring.cancelled) return false;
  ring.cancelled = true;
  return true;
}

export function callCancelled(slug: string, nowMs = Date.now()): boolean {
  const ring = rings.get(slug);
  return !!ring && ring.until > nowMs && ring.cancelled;
}

/** This person answered the call or declined it, on one of their devices: it stops ringing on the others. */
export function settleCall(slug: string, userId: string, nowMs = Date.now()) {
  ringOf(slug, nowMs).done.add(userId);
}

/**
 * Takes back a settleCall: this person was entering the call and Alfred did not let them in. They
 * have not answered: it rings on for them, and it is a missed call if nobody lets them in before it
 * stops. Unless they got in or declined on another device meanwhile: that stands.
 */
export function unsettleCall(slug: string, userId: string) {
  const ring = rings.get(slug);
  if (ring && !ring.answered.has(userId) && !ring.declined.has(userId)) ring.done.delete(userId);
}

/** This person declined the call: remembered for the caller's screen, which may ask after the event went by. */
export function declineCall(slug: string, userId: string, nowMs = Date.now()) {
  const ring = ringOf(slug, nowMs);
  ring.done.add(userId);
  ring.declined.add(userId);
}

/** Who declined a call that can still ring. */
export function callDeclined(slug: string, nowMs = Date.now()): string[] {
  const ring = rings.get(slug);
  return ring && ring.until > nowMs ? [...ring.declined] : [];
}

/** This person entered the call: it has been answered. */
export function answerCall(slug: string, userId: string, nowMs = Date.now()) {
  const ring = ringOf(slug, nowMs);
  ring.done.add(userId);
  ring.answered.add(userId);
  ring.answeredAt ??= nowMs;
}

/** Whether someone other than the person who started it has entered a call that can still ring. */
export function callAnswered(slug: string, nowMs = Date.now()): boolean {
  const ring = rings.get(slug);
  return !!ring && ring.until > nowMs && ring.answeredAt !== null;
}

/**
 * The time someone who answers needs to appear in the room. It only matters when the person who
 * called is not in it either (still connecting, or gone): an empty room says nothing until then.
 */
const ENTER_MS = 4_000;

/**
 * Whether a call that can still ring is over already, given how many people are in its room:
 * called off by the person who started it, or answered and then left by everyone. Without this its
 * card would read "Sonnerie…" until the call is a minute old.
 */
export function callOver(slug: string, live: number | null, nowMs = Date.now()): boolean {
  const ring = rings.get(slug);
  if (!ring || ring.until <= nowMs) return false;
  return ring.cancelled || (live === 0 && ring.answeredAt !== null && nowMs - ring.answeredAt >= ENTER_MS);
}

/** Whether a call that is young enough to ring still rings for this person. */
export function stillRings(slug: string, userId: string, nowMs = Date.now()): boolean {
  const ring = rings.get(slug);
  return !ring || ring.until <= nowMs || (!ring.cancelled && !ring.done.has(userId));
}

/**
 * What takes the place of "… t'appelle" on an iPhone once the call stopped ringing there: same id,
 * so the phone swaps one notification for the other, and no sound a second time.
 */
export const missedCallAlert = (slug: string, conversationId: string, callerName: string): PushAlert => ({
  id: `call-${slug}`,
  title: `Appel manqué ${ofName(callerName)}`,
  body: "Touche pour ouvrir la conversation et rappeler.",
  url: `/c/${conversationId}`,
  thread: "call",
  quiet: true,
});

/**
 * The same swap when the call stopped ringing but goes on: others answered it and are talking. Not a
 * missed call, one that can still be joined. `where`: the channel as its people name it ("#clients").
 */
export const ongoingCallAlert = (slug: string, conversationId: string, callerName: string, where: string | null): PushAlert => ({
  id: `call-${slug}`,
  title: "Appel en cours",
  body: `${callerName.trim().split(/\s+/)[0]} est en appel dans ${where || "Lamio"}. Touche pour rejoindre.`,
  url: `/c/${conversationId}`,
  thread: "call",
  quiet: true,
});

/**
 * And when the person answered or declined on another device: the iPhone in the pocket would keep
 * "… t'appelle" on its lock screen for good. It says what became of that call instead.
 */
export const settledCallAlert = (slug: string, conversationId: string, callerName: string, how: "answered" | "declined"): PushAlert => ({
  id: `call-${slug}`,
  title: `Appel ${ofName(callerName)}`,
  body: how === "answered" ? "Tu as répondu." : "Tu as refusé cet appel.",
  url: `/c/${conversationId}`,
  thread: "call",
  quiet: true,
});
