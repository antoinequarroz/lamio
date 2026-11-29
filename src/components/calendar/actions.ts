import { toast } from "sonner";
import type { CalendarEvent, EventInput, RepeatRule } from "@/lib/types";
import { api } from "@/lib/utils";

/** What the views and the form ask Lamio's server to change in Alfred. */

export const REPEATS: { id: RepeatRule; label: string }[] = [
  { id: "none", label: "Ne se répète pas" },
  { id: "daily", label: "Chaque jour" },
  { id: "weekly", label: "Chaque semaine" },
  { id: "monthly", label: "Chaque mois" },
  { id: "yearly", label: "Chaque année" },
];

export const repeatLabel = (rule: RepeatRule) => REPEATS.find((r) => r.id === rule && r.id !== "none")?.label ?? "Répétition personnalisée";

/** A single timed event at other hours, everything else as it is (a drag in the grid). */
export function retime(event: CalendarEvent, start: Date, end: Date) {
  const input: EventInput = { calendarId: event.calendarId, title: event.title, start: start.toISOString(), end: end.toISOString(), allDay: false, location: event.location, description: event.description, repeat: event.repeat };
  return api(`/api/calendar/events/${encodeURIComponent(event.id)}`, { method: "PUT", json: { event: input, scope: "all", occurrenceId: null } });
}

/** Deletes an event, or one occurrence of a series (`scope` "this"). Says so; throws when Alfred refuses. */
export async function removeEvent(event: CalendarEvent, scope: "this" | "all") {
  const only = event.recurring && scope === "this";
  const q = new URLSearchParams({ scope: event.recurring ? scope : "all", ...(event.occurrenceId && { occurrenceId: event.occurrenceId }) });
  await api(`/api/calendar/events/${encodeURIComponent(event.id)}?${q}`, { method: "DELETE" });
  toast.success(only ? "Occurrence supprimée" : "Événement supprimé", { description: event.title });
}
