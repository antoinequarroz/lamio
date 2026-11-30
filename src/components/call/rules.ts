import type { CallStatus, Conversation } from "@/lib/types";

/*
 * The rules of the call screens that need no screen to be told: when a call that rings here is over,
 * what the card of a call shows, where calls ring.
 */

/** How long a call rings (the server's RING_MS). */
export const RING_MS = 45_000;
/** When the ringing screen starts asking whether the caller is still there. */
export const GRACE_MS = 8_000;
/** Before that, an empty room says nothing: the caller of a first call takes a moment to get in. */
export const EMPTY_MS = 15_000;

/**
 * A look at the state of a call that rings here: is it over? Called off by its caller, or a room
 * that is closed: at once. An empty room: only when two looks in a row found it so (`empties`
 * counts the looks before this one) and not in the first seconds, because the caller may still be
 * on the way in and the room counts people a second or two late.
 */
export function ringLook(status: CallStatus, rangFor: number, empties: number): { over: boolean; empties: number } {
  if (status.cancelled || (status.status !== "open" && status.status !== "upcoming")) return { over: true, empties: 0 };
  const seen = status.live === 0 ? empties + 1 : 0;
  return { over: seen >= 2 && rangFor >= EMPTY_MS, empties: seen };
}

/** Someone is in the call: calling back joins it instead of calling across it. */
export const someoneIn = (status: CallStatus | null) => !!status && !status.cancelled && (status.live ?? 0) > 0;

/**
 * A call that rang out for me while others talk in it (a channel where someone else answered) is
 * on, not missed. The person who called, alone and still waiting, is not a call that is on.
 */
export const othersTalk = (status: CallStatus | null) => !!status && !status.cancelled && (status.live ?? 0) > 1;

/**
 * An invitation (a public channel: nothing rings) is answered `after` it was heard: is the call worth
 * entering? Someone is in it; or it has just been started, its caller still on the way in. Not a
 * call that is over: its invitation may be touched hours later, in the notifications of the device.
 */
export const worthJoining = (status: CallStatus, after: number) => !status.cancelled && (status.status === "open" || status.status === "upcoming") && ((status.live ?? 0) > 0 || after < EMPTY_MS);

/**
 * This person declined the call, on any of their devices. When it is me, on another device, and what
 * said so never got here (a cut of the live events), the state of the call is what says it: it rings
 * no more on this device either, and is no call I missed.
 */
export const declinedBy = (status: CallStatus | null, id: string) => !!status?.declined?.includes(id);

/**
 * A device counts a ring a little longer than the server does (what was left to ring took a moment
 * to get here): a call the server no longer lists with this little left here, or less, rang its time.
 */
export const LAG_MS = 3_000;

/**
 * A call stopped ringing here before I answered it here: it rang its time, or the server no longer
 * lists it as ringing for me. What is there to say about it? `status`: its state, null when it could
 * not be read. `left`: what this device still counted for it. `direct`: a call between two people.
 * `missed`: a missed call. `on`: others talk in it, it can still be joined. `quiet`: nothing to say.
 */
export function ringEnd(status: CallStatus | null, left: number, meId: string, direct: boolean): "missed" | "on" | "quiet" {
  // Declined on another of my devices: not a call I missed.
  if (declinedBy(status, meId)) return "quiet";
  // Its caller gave up before anyone was there.
  if (status?.cancelled) return "missed";
  // It rang its time.
  if (left <= LAG_MS) return othersTalk(status) ? "on" : "missed";
  // The server stopped ringing me with time to spare. In a channel, others may have answered and
  // left already: its room is closed, and I missed it. Otherwise I took it on another device
  // (between two people nobody else can have), or nothing is known: nothing is concluded.
  return status && !direct && status.status !== "open" && status.status !== "upcoming" ? "missed" : "quiet";
}

/** Where a call rings (the server's ringAudience): a direct conversation, a private channel of 8 people at most. */
export const ringsIn = (c: Pick<Conversation, "kind" | "private" | "memberIds"> | undefined) => !!c && (c.kind === "dm" || (c.private && (c.memberIds?.length ?? 0) <= 8));

/**
 * What the card of a call is: the call I am in, a call that is on (someone is in it, or it has just
 * been started and may still ring), a call that is over, or one whose state is not known (not read
 * yet, or the reading failed). Unknown is neither on nor over: it offers nothing, where "Rejoindre"
 * would lead into an empty room and "Rappeler" would call across a call that is on.
 */
export function cardView(status: CallStatus | null, young: boolean, here: boolean): "here" | "on" | "over" | "unknown" {
  if (here) return "here";
  if (status === null) return young ? "on" : "unknown";
  const open = status.status === "open" || status.status === "upcoming";
  return open && (!!status.live || status.live === null || young) ? "on" : "over";
}
