import "server-only";
import type { CallEntry, RingingCall } from "@/lib/types";
import { callEntry, callStatus } from "./alfred";
import { answerCall, callAnswered, callCancelled, callOver, missedCallAlert, settleCall, settledCallAlert, stillRings, unsettleCall } from "./calls";
import { callStartedBy, getUser, ringingCalls } from "./db";
import { publish } from "./events";
import { pushAlert } from "./push/alert";

/*
 * What rings for a person, and their entry into a call, written once for the routes that share
 * them: "Accepter" and "Rejoindre" (the join route), and starting a call where one already rings
 * for me, which answers it (the start route).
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

const callerName = (ringing: RingingCall) => getUser(ringing.fromId)?.name ?? "quelqu'un";

/**
 * On this person's iPhones, "… t'appelle" gives way to what they did with the call on another
 * device. `ringing`: the call as ringingFor gave it before that.
 */
export function tellSettled(userId: string, ringing: RingingCall, how: "answered" | "declined") {
  void pushAlert([userId], settledCallAlert(ringing.call.slug, ringing.conversationId, callerName(ringing), how));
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
  const ringing = ringingFor(slug, me.id);
  const rang = stillRings(slug, me.id);
  // Said before Alfred is asked: when the ring ends meanwhile, my iPhone must not read "Appel manqué" while I am entering.
  settleCall(slug, me.id);
  // Not in after all: I have not answered, and it rings on for me. Unless it was called off meanwhile:
  // the people it still rang were told "Appel manqué" at that moment, when I counted as answering. My
  // iPhones are told now, or they would keep "… t'appelle".
  const notIn = () => {
    if (rang) unsettleCall(slug, me.id);
    if (ringing && callCancelled(slug)) void pushAlert([me.id], missedCallAlert(slug, ringing.conversationId, callerName(ringing)));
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
  if (!starter) answerCall(slug, me.id);
  publish({ type: "call", slug, action: "answered", userId: me.id }, [me.id]);
  if (ringing) tellSettled(me.id, ringing, "answered");
  return entry;
}
