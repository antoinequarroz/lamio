"use client";

import { Trash2, Video } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { addDays, dayKey, joinRoom, parseDay, splitRoom } from "@/lib/calendar";
import type { CalendarEvent, CalendarInfo, EventInput, RepeatRule } from "@/lib/types";
import { api, cn } from "@/lib/utils";
import { Button, Field, inputClass, Modal, Segmented, selectClass, Switch } from "../ui";
import { removeEvent, REPEATS } from "./actions";
import { REACH } from "./parts";

/** `fresh`: the event was just drawn in the grid, its title is still to be typed. */
export type Draft = { mode: "new"; start: Date; end: Date; allDay: boolean; calendarId: string; title?: string; description?: string } | { mode: "edit"; event: CalendarEvent; fresh?: boolean };

/** The quick lengths under the end time. */
const LENGTHS = [
  { minutes: 30, label: "30 min" },
  { minutes: 60, label: "1 h" },
  { minutes: 90, label: "1 h 30" },
  { minutes: 120, label: "2 h" },
];

const hm = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
const day = (key: string) => parseDay(key) ?? new Date(NaN);
const at = (key: string, time: string) => {
  const [h, m] = time.split(":").map(Number);
  const d = day(key);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), h || 0, m || 0);
};

/** The form's starting values: a new event, or the occurrence that was clicked. The room link is kept apart: the place and the notes never show it. */
function initial(draft: Draft, alfredUrl: string) {
  if (draft.mode === "new") {
    return { title: draft.title ?? "", calendarId: draft.calendarId, allDay: draft.allDay, startDay: dayKey(draft.start), startTime: hm(draft.start), endDay: dayKey(draft.allDay ? addDays(draft.end, -1) : draft.end), endTime: hm(draft.end), repeat: "none" as RepeatRule, location: "", description: draft.description ?? "", room: null as string | null, wantsRoom: false };
  }
  const e = draft.event;
  const { location, description, room } = splitRoom(e, alfredUrl);
  const texts = { location, description, room: room?.url ?? null, wantsRoom: false };
  if (e.allDay) {
    // Alfred's end date is excluded; the form shows the last day.
    return { title: e.title, calendarId: e.calendarId, allDay: true, startDay: e.start, startTime: "09:00", endDay: dayKey(addDays(day(e.end), -1)), endTime: "10:00", repeat: e.repeat, ...texts };
  }
  const start = new Date(e.start);
  const end = new Date(e.end);
  return { title: e.title, calendarId: e.calendarId, allDay: false, startDay: dayKey(start), startTime: hm(start), endDay: dayKey(end), endTime: hm(end), repeat: e.repeat, ...texts };
}

/** Fields of the form: a little taller on a phone, and 16 px so that iOS does not zoom into them (the hour fields are wider there for it: "05:00 PM" on a 12-hour system must show whole). */
const field = cn(inputClass, "max-md:h-11 max-md:text-[16px]");
const select = cn(selectClass, "max-md:h-11 max-md:text-[16px]");
const big = "max-md:h-11 max-md:text-[15px]";

/**
 * "Nouvel événement" and "Modifier": the form of an event. `video`: calls are plugged in, the event
 * can be given a room. `writable` false: Lamio only reads Alfred, the form says so and saves nothing.
 */
export function EventDialog({ draft, calendars, alfredUrl, video = false, writable = true, onClose, onSaved }: { draft: Draft; calendars: CalendarInfo[]; alfredUrl: string; video?: boolean; writable?: boolean; onClose: () => void; onSaved: () => void }) {
  const event = draft.mode === "edit" ? draft.event : null;
  const [form, setForm] = useState(() => initial(draft, alfredUrl));
  const [scope, setScope] = useState<"this" | "all">("this");
  const [busy, setBusy] = useState(false);
  /** Deleting asks a second click: nothing in Lamio can bring the event back. */
  const [confirmDelete, setConfirmDelete] = useState(false);
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm((f) => ({ ...f, [key]: value }));
  const title = useRef<HTMLInputElement>(null);

  // An event just drawn in the grid: its placeholder title is selected, typing replaces it.
  const fresh = draft.mode === "edit" && !!draft.fresh;
  useEffect(() => {
    if (fresh) title.current?.select();
  }, [fresh]);

  const recurring = !!event?.recurring;
  const onlyThis = recurring && scope === "this";
  const choices = calendars.filter((c) => !c.readOnly);
  const color = calendars.find((c) => c.id === form.calendarId)?.color;

  const start = form.allDay ? day(form.startDay) : at(form.startDay, form.startTime);
  const end = form.allDay ? day(form.endDay) : at(form.endDay, form.endTime);
  const length = Math.round((end.getTime() - start.getTime()) / 60_000);
  /** Why the dates cannot be saved, said next to them. */
  const problem = Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) ? "Donne un début et une fin." : end < start ? "La fin est avant le début." : null;
  const hasRoom = !!form.room || form.wantsRoom;
  const roomProblem = form.wantsRoom && !form.room && !form.allDay && !problem && length <= 0 ? "Une visio a besoin d'une durée." : null;

  const save = async () => {
    const name = form.title.trim();
    if (!name) {
      title.current?.focus();
      return void toast.error("Donne un titre à l'événement.");
    }
    if (problem || roomProblem || !writable) return;
    setBusy(true);
    try {
      // The room is only created now: a form that is cancelled leaves nothing behind in Alfred.
      let room = form.room;
      if (form.wantsRoom && !room && !form.allDay) {
        room = (await api<{ url: string }>("/api/calendar/video", { method: "POST", json: { title: name, start: start.toISOString(), end: end.toISOString() } })).url;
        // Kept if the save fails: trying again does not create a second room.
        set("room", room);
      }
      const texts = joinRoom({ location: form.location, description: form.description, room }, event, alfredUrl);
      const value: EventInput = { calendarId: form.calendarId, title: name, start: form.allDay ? form.startDay : start.toISOString(), end: form.allDay ? dayKey(addDays(end, 1)) : end.toISOString(), allDay: form.allDay, ...texts, repeat: onlyThis ? "custom" : form.repeat };
      if (event) {
        await api(`/api/calendar/events/${encodeURIComponent(event.id)}`, { method: "PUT", json: { event: value, scope: recurring ? scope : "all", occurrenceId: event.occurrenceId } });
        if (!fresh) toast.success("Événement modifié");
      } else {
        await api("/api/calendar/events", { method: "POST", json: value });
        toast.success("Événement créé", { description: value.title });
      }
      onSaved();
    } catch (err) {
      toast.error((err as Error).message);
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!event) return;
    if (!confirmDelete) return setConfirmDelete(true);
    setBusy(true);
    try {
      await removeEvent(event, scope);
      onSaved();
    } catch (err) {
      toast.error((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <Modal title={event && !fresh ? "Modifier l'événement" : "Nouvel événement"} onClose={onClose} className="!max-w-[520px]">
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <input ref={title} autoFocus className={cn(inputClass, "h-12 text-[18px] font-medium tracking-[-0.01em]")} placeholder="Titre" value={form.title} maxLength={500} onChange={(e) => set("title", e.target.value)} aria-label="Titre" />

        {recurring && <Segmented label="Portée de la modification" value={scope} onChange={setScope} options={[{ value: "this", label: "Cette occurrence" }, { value: "all", label: "Toute la série" }]} className="w-full [&>button]:flex-1 [&>button]:justify-center max-md:[&>button]:h-10 max-md:[&>button]:text-[15px]" />}

        <div className={cn("grid gap-3", !onlyThis && "sm:grid-cols-2")}>
          <Field label="Calendrier">
            <span className="relative block">
              <span className="pointer-events-none absolute top-1/2 left-3 size-2.5 -translate-y-1/2 rounded-full" style={{ background: color ?? "var(--accent)" }} aria-hidden />
              <select className={cn(select, "!pl-[30px]")} value={form.calendarId} onChange={(e) => set("calendarId", e.target.value)} disabled={onlyThis}>
                {choices.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </span>
          </Field>
          {!onlyThis && (
            <Field label="Répétition">
              <select className={select} value={form.repeat} onChange={(e) => set("repeat", e.target.value as RepeatRule)}>
                {REPEATS.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label}
                  </option>
                ))}
                {form.repeat === "custom" && <option value="custom">Personnalisée (gardée telle quelle)</option>}
              </select>
            </Field>
          )}
        </div>

        <div className="relative grid gap-3">
          <div className="absolute top-[-5px] right-0 flex items-center gap-2 text-[12.5px] text-ink-2 max-md:top-[-7px] max-md:text-[14px]">
            Toute la journée
            <Switch checked={form.allDay} onChange={(v) => set("allDay", v)} label="Toute la journée" className="scale-[0.84] max-md:scale-100 max-md:before:absolute max-md:before:-inset-x-2 max-md:before:-inset-y-2.5" />
          </div>
          <Field label="Début">
            <div className="flex gap-1.5">
              <input
                type="date"
                className={cn(field, "min-w-0 px-2")}
                value={form.startDay}
                onChange={(e) => {
                  const v = e.target.value;
                  if (!parseDay(v)) return;
                  // Moving the start moves the end by as much.
                  const shiftDays = Math.round((day(v).getTime() - day(form.startDay).getTime()) / 86_400_000);
                  setForm((f) => ({ ...f, startDay: v, endDay: dayKey(addDays(day(f.endDay), shiftDays)) }));
                }}
                required
              />
              {!form.allDay && (
                <input
                  type="time"
                  step={300}
                  className={cn(field, "!w-[124px] shrink-0 px-2 max-md:!w-[142px]")}
                  value={form.startTime}
                  aria-label="Heure de début"
                  onChange={(e) => {
                    const v = e.target.value;
                    if (!v) return;
                    const next = new Date(at(form.startDay, v).getTime() + Math.max(length, 0) * 60_000);
                    setForm((f) => ({ ...f, startTime: v, endDay: dayKey(next), endTime: hm(next) }));
                  }}
                  required
                />
              )}
            </div>
          </Field>
          <div className="flex flex-col gap-1.5">
            <Field label="Fin">
              <div className="flex gap-1.5">
                <input type="date" className={cn(field, "min-w-0 px-2", problem && "!border-danger/60")} value={form.endDay} min={form.startDay} onChange={(e) => parseDay(e.target.value) && set("endDay", e.target.value)} aria-invalid={!!problem} aria-describedby={problem ? "event-end-problem" : undefined} required />
                {!form.allDay && <input type="time" step={300} className={cn(field, "!w-[124px] shrink-0 px-2 max-md:!w-[142px]", problem && "!border-danger/60")} value={form.endTime} aria-label="Heure de fin" aria-invalid={!!problem} onChange={(e) => e.target.value && set("endTime", e.target.value)} required />}
              </div>
            </Field>
            {problem && (
              <p id="event-end-problem" role="alert" className="text-[12.5px] text-danger">
                {problem}
              </p>
            )}
            {!form.allDay && (
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Durée">
                {LENGTHS.map((l) => {
                  const on = length === l.minutes;
                  return (
                    <button
                      key={l.minutes}
                      type="button"
                      aria-pressed={on}
                      onClick={() => {
                        const next = new Date(start.getTime() + l.minutes * 60_000);
                        setForm((f) => ({ ...f, endDay: dayKey(next), endTime: hm(next) }));
                      }}
                      className={cn("press tabular h-7 rounded-full px-2.5 text-[12px] font-medium max-md:h-9 max-md:px-3.5 max-md:text-[14px]", REACH, on ? "bg-accent-soft text-accent" : "bg-ink/[0.055] text-ink-2 hover:bg-ink/[0.09] hover:text-ink")}
                    >
                      {l.label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <Field label="Lieu">
          <input className={field} value={form.location} maxLength={1000} onChange={(e) => set("location", e.target.value)} placeholder="Adresse, salle…" />
        </Field>

        {/* An event that has a room shows it even where calls are not plugged in: it can be seen, and taken out. */}
        {(video || !!form.room) && !form.allDay && (
          <div className="flex flex-col gap-1.5">
            <span className="text-[12px] font-medium text-ink-2">Visio</span>
            <div className={cn("flex min-h-10 items-center gap-2.5 rounded-lg border px-3 py-1 text-[13.5px] max-md:min-h-11 max-md:text-[15px]", hasRoom ? "border-accent/30 bg-accent-soft" : "border-line-strong bg-surface")}>
              <Video className={cn("size-4 shrink-0", hasRoom ? "text-accent" : "text-ink-3")} />
              {hasRoom ? (
                <>
                  <span className="min-w-0 flex-1 truncate font-medium">{video ? "Visio Lamio ajoutée" : "Visio ajoutée"}</span>
                  <Button type="button" size="sm" variant="ghost" onClick={() => setForm((f) => ({ ...f, room: null, wantsRoom: false }))} className={cn("max-md:h-9 max-md:text-[14px]", REACH)}>
                    Retirer
                  </Button>
                </>
              ) : (
                <>
                  <span className="min-w-0 flex-1 truncate text-ink-3">Une salle pour se voir en ligne</span>
                  <Button type="button" size="sm" onClick={() => set("wantsRoom", true)} className={cn("max-md:h-9 max-md:text-[14px]", REACH)}>
                    Ajouter une visio
                  </Button>
                </>
              )}
            </div>
            {roomProblem && (
              <p role="alert" className="text-[12.5px] text-danger">
                {roomProblem}
              </p>
            )}
          </div>
        )}

        <Field label="Notes">
          <textarea className={cn(field, "h-auto min-h-[64px] py-2 max-md:h-auto")} value={form.description} maxLength={20_000} onChange={(e) => set("description", e.target.value)} rows={2} />
        </Field>

        {!writable && <p className="text-[12.5px] text-ink-3">Lamio lit Alfred sans pouvoir y écrire : rien ne peut être enregistré d&apos;ici.</p>}
        {/* On a phone the form can be taller than its sheet: its buttons stay in sight at the bottom, the fields scroll under them. */}
        <div className="mt-1 flex items-center gap-2 max-md:mt-4 max-md:sticky max-md:bottom-[calc(env(safe-area-inset-bottom)+20px)] max-md:z-10 max-md:-mx-5 max-md:border-t max-md:border-line max-md:bg-surface max-md:px-5 max-md:pt-3 max-md:after:absolute max-md:after:inset-x-0 max-md:after:top-full max-md:after:h-[calc(env(safe-area-inset-bottom)+21px)] max-md:after:bg-surface">
          {event && writable && (
            <Button type="button" variant="danger" onClick={() => void remove()} disabled={busy} className={big}>
              <Trash2 className="size-3.5" />
              {confirmDelete ? "Confirmer" : onlyThis ? "Supprimer celle-ci" : "Supprimer"}
            </Button>
          )}
          <span className="flex-1" />
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy} className={big}>
            {fresh ? "Fermer" : "Annuler"}
          </Button>
          <Button type="submit" variant="primary" disabled={busy || !writable || !!problem || !!roomProblem} className={big}>
            {busy ? "Enregistrement…" : event ? "Enregistrer" : "Créer"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
