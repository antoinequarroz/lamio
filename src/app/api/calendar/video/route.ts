import { callsConfigured, createEventRoom } from "@/server/alfred";
import { ok, withCalendar } from "@/server/calendar-route";
import { body, fail, text } from "@/server/http";

/**
 * "Ajouter une visio" on an event: Alfred creates a video room with the event's hours, and the
 * Calendrier tab writes its link into the event. { title, start, end } (ISO instants).
 */
export async function POST(req: Request) {
  return withCalendar(async () => {
    if (!callsConfigured()) return fail("Les appels ne sont pas branchés", 404);
    const data = await body(req);
    const title = text(data.title, 500) ?? "Visio";
    const start = typeof data.start === "string" ? Date.parse(data.start) : NaN;
    const end = typeof data.end === "string" ? Date.parse(data.end) : NaN;
    if (Number.isNaN(start) || Number.isNaN(end) || end <= start) return fail("Donne d'abord un début et une fin à l'événement");
    return ok(await createEventRoom(title, new Date(start).toISOString(), new Date(end).toISOString()), 201);
  }, true);
}
