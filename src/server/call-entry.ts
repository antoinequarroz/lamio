import "server-only";
import type { CallEntry, RingingCall } from "@/lib/types";
import { callEntry, callStatus } from "./alfred";
import { answerCall, callAnswered, callCancelled, callDeclined, callOver, missedCallAlert, ongoingCallAlert, settleCall, settledCallAlert, stillRings, unsettleCall } from "./calls";
import { accessTo, callStartedBy, callTitle, getUser, RING_MS, ringingCalls } from "./db";
import { publish } from "./events";
import { pushAlert } from "./push/alert";

/*
 * What rings for a person, their entry into a call and what the end of a ring tells the iPhones,
 * written once for the routes that share them: "Accepter" and "Rejoindre" (the join route), and
 * starting a call (the start route), which answers the call that already rings for me there.
 */

/** How long the room of a call lives in Alfred: that far back, the person who started a call is still the one who started it. */
const ROOM_MS = 12 * 3_600_000;

/**
 * The call, when it is ringing for this person at this moment: started by someone else a moment ago,
 * neither answered nor declined by them, not called off. Read it before their answer or their refusal
 * is recorded: their iPhone is then showing "… t'appelle".
 */
export function ringingFor(slug: string, userId: string): RingingCall | undefined {
  return stillRings(slug, userId) ? ringingCalls(userId).find((r) => r.call.slug === slug) : undefined;
}

/**
 * The calls ringing for this person right now. A call someone else answered may be over already
 * while it still rings here (answered, then left by everyone): its room says so, and it is not
 * listed. The others are not asked of Alfred.
 */
export async function ringingNow(userId: string): Promise<RingingCall[]> {
  const rings = () => ringingCalls(userId).filter((r) => stillRings(r.call.slug, userId));
  const first = rings();
  const answered = first.filter((r) => callAnswered(r.call.slug));
  if (!answered.length) return first;
  const over = new Set<string>();
  await Promise.all(
    answered.map(async ({ call }) => {
      // Alfred does not answer: not known, it rings on.
      const live = (await callStatus(call.slug).catch(() => null))?.live ?? null;
      if (callOver(call.slug, live)) over.add(call.slug);
    }),
  );
  // Read again after the wait: the time left to ring is the server's, and something may have happened meanwhile.
  return rings().filter((r) => !over.has(r.call.slug));
}

const nameOf = (userId: string) => getUser(userId)?.name ?? "quelqu'un";

/**
 * The call has rung its time. On the iPhones it still rang for, "… t'appelle" becomes "Appel manqué",
 * or "Appel en cours" when others answered it and are in it: that one can still be joined.
 * (When the caller hangs up first, the cancel route has said so already, and nothing rings any more.)
 * `ring`: the people it rang, for the timer set when the call started; or the one of them this timer
 * left out because they were entering, once their entry is refused (see enterCall): each is told once.
 */
export async function rangOut(slug: string, conversationId: string, callerId: string, ring: string[]) {
  const waiting = (among: string[]) => among.filter((userId) => stillRings(slug, userId));
  const rang = waiting(ring);
  if (!rang.length) return;
  // Alfred does not say: not known, a missed call.
  const on = callAnswered(slug) && ((await callStatus(slug).catch(() => null))?.live ?? 0) > 0;
  // The caller hung up while Alfred was asked: nobody is coming, a missed call for everyone it rang
  // until now. Said here: once a call has rung its time, the cancel route leaves the telling to this.
  const off = callCancelled(slug);
  // Otherwise read them again: someone may have answered while Alfred was asked.
  const still = off ? rang : waiting(rang);
  if (!still.length) return;
  // The channel as its people name it ("#clients"); a direct conversation has no name of its own.
  const where = accessTo(conversationId, callerId) === "dm" ? null : callTitle(conversationId, callerId);
  void pushAlert(still, on && !off ? ongoingCallAlert(slug, conversationId, nameOf(callerId), where) : missedCallAlert(slug, conversationId, nameOf(callerId)));
}

/**
 * On this person's iPhones, "… t'appelle" gives way to what they did with the call on another
 * device. `ringing`: the call as ringingFor gave it before that.
 */
export function tellSettled(userId: string, ringing: RingingCall, how: "answered" | "declined") {
  void pushAlert([userId], settledCallAlert(ringing.call.slug, ringing.conversationId, nameOf(ringing.fromId), how));
}

/**
 * This person enters a call of a conversation they read: Alfred gives them their entry into the
 * room, and their other devices stop ringing. Null when the person who started it called it off, a
 * moment ago or while Alfred was asked (the hang-up crossed the answer: nobody is coming). Alfred's
 * refusals are thrown as they are (AlfredError).
 */
export async function enterCall(slug: string, me: { id: string; name: string }): Promise<CallEntry | null> {
  if (callCancelled(slug)) return null;
  // The person who started the call enters it this way too (a reload, another device), and that is not an answer.
  const starter = callStartedBy(slug, me.id, Date.now(), ROOM_MS) !== null;
  // The call while it is young enough to ring its people, me among them, and whether it does for me: my iPhones then show "… t'appelle".
  const young = ringingCalls(me.id).find((r) => r.call.slug === slug);
  const rang = stillRings(slug, me.id);
  const ringing = rang ? young : undefined;
  // Said before Alfred is asked: when the ring ends meanwhile, my iPhone must not read "Appel manqué" while I am entering.
  settleCall(slug, me.id);
  // Not in after all: I have not answered, and it rings on for me. Unless something happened while I
  // counted as answering: whoever spoke to the iPhones then left mine out, and they would keep
  // "… t'appelle". They are told now what they were not told then: "Appel manqué" when the caller hung
  // up (the cancel route); what I did with the call when another request of mine entered or declined
  // it (it found me entering, and said nothing); the word of the ring's timer when the call rang its time.
  const notIn = () => {
    if (rang) unsettleCall(slug, me.id);
    if (!ringing) return;
    if (callCancelled(slug)) void pushAlert([me.id], missedCallAlert(slug, ringing.conversationId, nameOf(ringing.fromId)));
    else if (!stillRings(slug, me.id)) tellSettled(me.id, ringing, callDeclined(slug).includes(me.id) ? "declined" : "answered");
    else if (Date.parse(ringing.at) + RING_MS <= Date.now()) void rangOut(slug, ringing.conversationId, ringing.fromId, [me.id]).catch(() => undefined);
  };
  let entry: CallEntry;
  try {
    entry = await callEntry(slug, me);
  } catch (err) {
    notIn();
    throw err;
  }
  if (callCancelled(slug)) {
    notIn();
    return null;
  }
  // It rang for me when this request came. Or it does again now: another request of mine was entering
  // then, Alfred has refused it since, and this one is my answer.
  const answering = ringing ?? (stillRings(slug, me.id) ? young : undefined);
  if (!starter) answerCall(slug, me.id);
  publish({ type: "call", slug, action: "answered", userId: me.id }, [me.id]);
  if (answering) tellSettled(me.id, answering, "answered");
  return entry;
}
