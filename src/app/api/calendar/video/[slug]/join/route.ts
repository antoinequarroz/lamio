import { callEntry, callsConfigured, eventHasRoom, validSlug } from "@/server/alfred";
import { ok, withCalendar } from "@/server/calendar-route";
import { callConversations } from "@/server/db";
import { body, fail } from "@/server/http";

/**
 * Entering the video room of an event from Lamio's call screen: { at } is the start of the event
 * (an instant, or a date for an all-day event). Open to who sees the calendar, and only for a room
 * whose link is in one of its events around that time: knowing a room's name is not enough. Nor is
 * writing it into an event when the room is the call of a conversation: that one is entered through
 * its own door, by who reads the conversation.
 */
export async function POST(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  return withCalendar(async (me) => {
    if (!callsConfigured()) return fail("Les appels ne sont pas branchés", 404);
    const { slug } = await params;
    const { at } = await body(req);
    const when = typeof at === "string" && at.length <= 40 ? new Date(at) : new Date(NaN);
    if (!validSlug(slug) || Number.isNaN(when.getTime()) || callConversations(slug).length || !(await eventHasRoom(slug, when))) return fail("Visio introuvable", 404);
    return ok(await callEntry(slug, me));
  });
}
