import { readCalendar } from "@/server/alfred";
import { ok, withCalendar } from "@/server/calendar-route";
import { body, fail } from "@/server/http";
import { getPrefs, parsePrefs, setPrefs } from "@/server/reminders";

export const dynamic = "force-dynamic";

/**
 * My reminders, and Alfred's calendars for the bell's menu (which ones stay silent). When Alfred
 * does not answer, the choices still come, with no calendar.
 */
export async function GET() {
  return withCalendar(async (me) => {
    const now = Date.now();
    // The shortest period: only the calendars are wanted.
    const calendars = await readCalendar(new Date(now), new Date(now + 60_000)).then(
      (data) => data.calendars.map(({ id, name, color }) => ({ id, name, color })),
      () => [],
    );
    return ok({ prefs: getPrefs(me.id), calendars });
  });
}

/** Saves my reminders: { lead, allDay, muted }. They are kept here, so they follow me from the Mac to the iPhone. */
export async function PUT(req: Request) {
  return withCalendar(async (me) => {
    const prefs = parsePrefs(await body(req));
    if (!prefs) return fail("Ces réglages de rappel ne sont pas valables");
    return ok(setPrefs(me.id, prefs));
  });
}
