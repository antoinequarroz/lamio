"use client";

import { ArrowUpRight, CalendarDays, ChevronLeft, ChevronRight, ListFilter, Plus } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { addDays, byStart, isoWeek, LIST_DAYS, loadRange, parseDay, sameDay, shift, startOfDay, upcoming, viewDays, viewTitle, type CalendarView as View } from "@/lib/calendar";
import type { CalendarData, CalendarEvent, EventInput } from "@/lib/types";
import { api, cn } from "@/lib/utils";
import { Button, EmptyState, IconButton, Modal, primaryClass, Segmented } from "../ui";
import { retime } from "./actions";
import { Agenda } from "./agenda";
import "./calendar.css";
import { EventDetails } from "./event-details";
import { EventDialog, type Draft } from "./event-dialog";
import { MonthGrid } from "./month-grid";
import { CalendarChecks, Popover, REACH, useIsPhone, useNow } from "./parts";
import { PhoneMonth, WeekStrip } from "./phone";
import { ReminderMenu } from "./reminder-menu";
import { SidePanel } from "./side-panel";
import { CalendarSkeleton } from "./skeletons";
import { TimeGrid } from "./time-grid";

const REFRESH_MS = 60_000;
const HIDDEN_KEY = "lamio.calendar.hidden";
const VIEW_KEY = "lamio.calendar.view";

const VIEWS: { value: View; label: string; key: string }[] = [
  { value: "day", label: "Jour", key: "j" },
  { value: "week", label: "Semaine", key: "s" },
  { value: "month", label: "Mois", key: "m" },
  { value: "list", label: "Liste", key: "l" },
];
/** A phone has no week view: seven columns of hours do not fit. */
const PHONE_VIEWS = [VIEWS[3], VIEWS[0], VIEWS[2]];

function readStored<T>(key: string, check: (v: unknown) => v is T): T | null {
  try {
    const raw = localStorage.getItem(key);
    const value: unknown = raw ? JSON.parse(raw) : null;
    return check(value) ? value : null;
  } catch {
    return null;
  }
}
function store(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}
const isView = (v: unknown): v is View => VIEWS.some((x) => x.value === v);
const isIds = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/** Where "Nouvel événement" starts: the next round hour today, 9:00 on another day. */
function defaultStart(view: View, anchor: Date) {
  const now = new Date();
  const inView = view === "month" ? anchor.getMonth() === now.getMonth() && anchor.getFullYear() === now.getFullYear() : view === "list" ? sameDay(anchor, now) : viewDays(view, anchor).some((d) => sameDay(d, now));
  if (inView) return new Date(now.getFullYear(), now.getMonth(), now.getDate(), Math.min(now.getHours() + 1, 23));
  const day = view === "month" ? new Date(anchor.getFullYear(), anchor.getMonth(), 1) : viewDays(view, anchor)[0];
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), 9);
}

/** The Calendrier tab: Alfred's calendar, read and written through Lamio's server. */
export function CalendarView() {
  const phone = useIsPhone();
  const now = useNow();
  const router = useRouter();
  const params = useSearchParams();

  /** The view chosen on this device, kept in this browser. */
  const [chosen, setChosen] = useState<View | null>(() => readStored(VIEW_KEY, isView));
  // Nothing chosen yet: the list on a phone, the week on a computer. A week kept by a wide window shows as the list on a phone.
  const view: View = phone ? (chosen && chosen !== "week" ? chosen : "list") : (chosen ?? "week");
  /** The day the view is on; on a phone, the selected day. */
  const [anchor, setAnchor] = useState(() => startOfDay(new Date()));
  /** What was last read from Alfred, the period it covers and which read it was. */
  const [data, setData] = useState<CalendarData | null>(null);
  const [loaded, setLoaded] = useState<{ key: string; read: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  /** Calendars hidden in this browser. Null: nothing chosen here, Alfred's own choice is used. */
  const [hidden, setHidden] = useState<string[] | null>(() => readStored(HIDDEN_KEY, isIds));
  const [draft, setDraft] = useState<Draft | null>(null);
  const [details, setDetails] = useState<{ event: CalendarEvent; rect: DOMRect | null; from: HTMLElement | null } | null>(null);
  /** The list of calendars, open from the toolbar (a narrow window, a phone): where its button is. */
  const [filter, setFilter] = useState<{ rect: DOMRect; from: HTMLElement } | null>(null);
  /** The events of the next seven days, for "À venir": the main view can be on another period. */
  const [soon, setSoon] = useState<CalendarEvent[] | null>(null);
  /** An event to open once it is read (a reminder's link), and the read it must be newer than. */
  const [wanted, setWanted] = useState<{ key: string; after: number } | null>(null);
  /** Bumped to read everything again (after a change). */
  const [turn, setTurn] = useState(0);

  const range = loadRange(view, anchor);
  const rangeKey = `${range.start.toISOString()}/${range.end.toISOString()}`;
  const request = useRef(0);
  /** The periods already read: going back to one shows at once, then it is read again. */
  const cache = useRef(new Map<string, { data: CalendarData; read: number }>());

  const load = useCallback(
    async (quiet = false) => {
      const n = ++request.current;
      if (!quiet) setLoading(true);
      try {
        const [start, end] = rangeKey.split("/");
        const next = await api<CalendarData>(`/api/calendar?${new URLSearchParams({ start, end })}`);
        if (n !== request.current) return;
        cache.current.set(rangeKey, { data: next, read: n });
        setData(next);
        setLoaded({ key: rangeKey, read: n });
        setError(null);
      } catch (err) {
        if (n !== request.current) return;
        setError((err as Error).message);
      } finally {
        if (n === request.current) setLoading(false);
      }
    },
    [rangeKey],
  );

  useEffect(() => {
    // What is on screen stays while the period loads; a period seen before comes back at once.
    const kept = cache.current.get(rangeKey);
    if (kept) {
      setData(kept.data);
      setLoaded({ key: rangeKey, read: kept.read });
    }
    void load();
    const again = () => !document.hidden && void load(true);
    const timer = setInterval(again, REFRESH_MS);
    document.addEventListener("visibilitychange", again);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", again);
    };
  }, [load, rangeKey, turn]);

  useEffect(() => {
    // The side panel is not on a phone.
    if (phone) return;
    const read = async () => {
      const from = startOfDay(new Date());
      try {
        setSoon((await api<CalendarData>(`/api/calendar?${new URLSearchParams({ start: from.toISOString(), end: addDays(from, 7).toISOString() })}`)).events);
      } catch {
        // The main view says when Alfred does not answer.
      }
    };
    void read();
    const again = () => !document.hidden && void read();
    const timer = setInterval(again, REFRESH_MS);
    document.addEventListener("visibilitychange", again);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", again);
    };
  }, [phone, turn]);

  const calendars = useMemo(() => data?.calendars ?? [], [data]);
  const hiddenIds = useMemo(() => new Set(hidden ?? calendars.filter((c) => !c.visible).map((c) => c.id)), [hidden, calendars]);
  const calendarById = useMemo(() => new Map(calendars.map((c) => [c.id, c])), [calendars]);
  const events = useMemo(() => (data?.events ?? []).filter((e) => !hiddenIds.has(e.calendarId)).sort(byStart), [data, hiddenIds]);
  const writableCalendars = calendars.filter((c) => !c.readOnly);
  const canWrite = !!data?.writable && writableCalendars.length > 0;
  /** Where a new event goes unless the form says otherwise: the first calendar that shows and can be written. */
  const newCalendar = writableCalendars.find((c) => !hiddenIds.has(c.id)) ?? writableCalendars[0];
  const alfredUrl = data?.alfredUrl ?? "";
  const known = useMemo(() => (loaded?.key === rangeKey ? { start: new Date(rangeKey.split("/")[0]), end: new Date(rangeKey.split("/")[1]), events } : null), [loaded, rangeKey, events]);
  const next = useMemo(() => (soon ? upcoming(soon.filter((e) => !hiddenIds.has(e.calendarId)), now) : null), [soon, hiddenIds, now]);

  /** The events of another period, for the dots of the mini month when it browses away. */
  const readEvents = useCallback(async (start: Date, end: Date) => (await api<CalendarData>(`/api/calendar?${new URLSearchParams({ start: start.toISOString(), end: end.toISOString() })}`)).events.filter((e) => !hiddenIds.has(e.calendarId)), [hiddenIds]);

  /** Everything is read again; the other periods kept are forgotten, the change may touch them. */
  const refresh = useCallback(() => {
    cache.current.clear();
    setTurn((t) => t + 1);
  }, []);

  /** Shows a change at once. A read on its way would bring the old state back: it is dropped. */
  const patch = (change: (events: CalendarEvent[]) => CalendarEvent[]) => {
    request.current++;
    setData((d) => d && { ...d, events: change(d.events) });
  };

  const toggleCalendar = (id: string) => {
    const ids = new Set(hiddenIds);
    if (ids.has(id)) ids.delete(id);
    else ids.add(id);
    setHidden([...ids]);
    store(HIDDEN_KEY, [...ids]);
  };

  const pickView = useCallback((v: View) => {
    setChosen(v);
    store(VIEW_KEY, v);
  }, []);
  const goTo = useCallback((day: Date) => setAnchor(startOfDay(day)), []);
  const openDay = (day: Date) => {
    goTo(day);
    pickView("day");
  };

  /** A new event at this time (an hour), or on this day (all day): the form opens, nothing is saved yet. */
  const create = useCallback(
    (start: Date, allDay = false) => {
      if (!canWrite) return;
      setDetails(null);
      setDraft({ mode: "new", start, end: allDay ? addDays(start, 1) : new Date(start.getTime() + 3_600_000), allDay, calendarId: newCalendar.id });
    },
    [canWrite, newCalendar],
  );

  const open = useCallback((event: CalendarEvent, from?: HTMLElement | null) => {
    // An event being saved has no id yet: nothing to show or to edit.
    if (!event.id) return;
    setDetails({ event, rect: from?.getBoundingClientRect() ?? null, from: from ?? null });
  }, []);

  /**
   * Other hours for a single event (a drag in the grid): shown at once, saved, and put back with
   * a word when Alfred refuses. `said`: what the toast says, with a way back; null for the way back itself.
   */
  const change = async (event: CalendarEvent, start: Date, end: Date, said: string | null) => {
    const show = (s: string, e: string) => patch((list) => list.map((x) => (x.key === event.key ? { ...x, start: s, end: e } : x)));
    show(start.toISOString(), end.toISOString());
    try {
      await retime(event, start, end);
      if (said) {
        toast.success(said, {
          description: `${event.title} · ${start.toLocaleString("fr-CH", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} – ${end.toLocaleTimeString("fr-CH", { hour: "2-digit", minute: "2-digit" })}`,
          action: { label: "Annuler", onClick: () => void change({ ...event, start: start.toISOString(), end: end.toISOString() }, new Date(event.start), new Date(event.end), null) },
        });
      }
    } catch (err) {
      show(event.start, event.end);
      toast.error((err as Error).message);
    }
    refresh();
  };

  /** An event drawn in the grid: it is there at once, saved, and its form opens for its title. */
  const draw = async (start: Date, end: Date) => {
    if (!canWrite) return;
    const input: EventInput = { calendarId: newCalendar.id, title: "Nouvel événement", start: start.toISOString(), end: end.toISOString(), allDay: false, location: "", description: "", repeat: "none" };
    const drawn: CalendarEvent = { ...input, key: `drawn:${start.getTime()}`, id: "", occurrenceId: null, recurring: false };
    setDetails(null);
    patch((list) => [...list, drawn]);
    try {
      const { id } = await api<{ id: string }>("/api/calendar/events", { method: "POST", json: input });
      const saved = { ...drawn, id, key: `${id}|` };
      patch((list) => list.map((e) => (e.key === drawn.key ? saved : e)));
      setDraft({ mode: "edit", event: saved, fresh: true });
    } catch (err) {
      patch((list) => list.filter((e) => e.key !== drawn.key));
      toast.error((err as Error).message);
    }
    refresh();
  };

  // A reminder's link: /calendar?d=2026-12-02&e=<key>. The day is shown, the event waits for its read,
  // and the address is cleaned so that a reload does not open it again.
  const linkDay = params.get("d");
  const linkEvent = params.get("e");
  useEffect(() => {
    if (!linkDay && !linkEvent) return;
    const day = linkDay ? parseDay(linkDay) : null;
    if (day) setAnchor(day);
    if (linkEvent) {
      setDraft(null);
      setDetails(null);
      setWanted({ key: linkEvent, after: request.current });
      // Read again: the event may be newer than what is on screen.
      setTurn((t) => t + 1);
    }
    router.replace("/calendar");
  }, [linkDay, linkEvent, router]);

  useEffect(() => {
    if (!wanted || !data) return;
    const event = data.events.find((e) => e.key === wanted.key);
    if (event) {
      // Next to the event when the view shows it, in the middle of the window otherwise.
      const el = document.querySelector<HTMLElement>(`[data-event="${CSS.escape(event.key)}"]`);
      el?.scrollIntoView({ block: "center" });
      // Two frames later: the grid has scrolled, and its scroll does not close the popover that opens.
      // The link is only forgotten then: forgetting it now would run this cleanup and cancel the frames.
      let frame = requestAnimationFrame(
        () =>
          (frame = requestAnimationFrame(() => {
            setWanted(null);
            setDetails({ event, rect: el?.getBoundingClientRect() ?? null, from: el });
          })),
      );
      return () => cancelAnimationFrame(frame);
    } else if (loaded && loaded.key === rangeKey && loaded.read > wanted.after) {
      // Read since the link came, and it is not there: the event does not exist any more.
      setWanted(null);
    }
  }, [wanted, data, loaded, rangeKey]);

  const today = useCallback(() => setAnchor(startOfDay(new Date())), []);
  const step = useCallback((by: -1 | 1) => setAnchor((a) => shift(view, a, by)), [view]);
  // On a phone the anchor is the selected day, whatever the view.
  const add = useCallback(() => create(defaultStart(phone ? "day" : view, anchor)), [create, phone, view, anchor]);

  // Keyboard: T today, J S M L the views, the arrows, N a new event. Never while typing, with a
  // modifier key, or while a dialog, a menu or a popover is open.
  const busy = !!draft || !!details || !!filter;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (busy || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable]") || document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]')) return;
      const key = e.key.toLowerCase();
      const to = (phone ? PHONE_VIEWS : VIEWS).find((v) => v.key === key);
      if (to) pickView(to.value);
      else if (key === "t") today();
      else if (key === "n") add();
      else if (e.key === "ArrowLeft") step(-1);
      else if (e.key === "ArrowRight") step(1);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, phone, pickView, today, add, step]);

  // The details follow the event as it is read again (its hours after a drag), and close when it is gone.
  const shown = details && (data?.events.find((e) => e.key === details.event.key) ?? details.event);

  const body = !data ? (
    error ? (
      <Problem message={error} onRetry={refresh} />
    ) : (
      <CalendarSkeleton view={view} phone={phone} />
    )
  ) : view === "month" && !phone ? (
    <MonthGrid anchor={anchor} events={events} calendars={calendarById} now={now} alfredUrl={alfredUrl} onOpen={open} onDay={openDay} onCreate={canWrite ? (d) => create(new Date(d.getFullYear(), d.getMonth(), d.getDate(), 9)) : undefined} />
  ) : view === "month" ? (
    <Agenda from={anchor} days={1} events={events} calendars={calendarById} now={now} alfredUrl={alfredUrl} onOpen={open} phone onCreate={canWrite ? add : undefined} />
  ) : view === "list" ? (
    <Agenda from={anchor} days={LIST_DAYS} events={events} calendars={calendarById} now={now} alfredUrl={alfredUrl} onOpen={open} phone={phone} onCreate={canWrite ? add : undefined} />
  ) : (
    <TimeGrid days={viewDays(view, anchor)} events={events} calendars={calendarById} now={now} canWrite={canWrite} alfredUrl={alfredUrl} phone={phone} onOpen={open} onDay={openDay} onCreate={create} onDraw={(start, end) => void draw(start, end)} drawColor={newCalendar?.color} onMove={(e, start) => void change(e, start, new Date(start.getTime() + Date.parse(e.end) - Date.parse(e.start)), "Événement déplacé")} onResize={(e, end) => void change(e, new Date(e.start), end, "Durée modifiée")} />
  );

  const trouble = error && data && <p className="shrink-0 border-t border-line bg-[color-mix(in_oklab,var(--danger)_8%,transparent)] px-5 py-2 text-[12.5px] text-danger max-md:px-4 max-md:text-[13.5px]">{error}</p>;
  const checks = <CalendarChecks calendars={calendars} hidden={hiddenIds} onToggle={toggleCalendar} />;
  const toggleFilter = (e: React.MouseEvent<HTMLElement>) => setFilter(filter ? null : { rect: e.currentTarget.getBoundingClientRect(), from: e.currentTarget });

  return (
    <>
      {phone ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <header className="shrink-0 px-4 pt-3 pb-2.5">
            <div className="flex min-h-10 items-center gap-1.5">
              <h1 className="min-w-0 flex-1 truncate font-display text-[31px] leading-[1.05] tracking-[-0.01em] first-letter:uppercase" aria-live="polite">
                {anchor.toLocaleDateString("fr-CH", { month: "long" })} <span className="text-ink-3">{anchor.getFullYear()}</span>
              </h1>
              {loading && <span className="mr-1 size-1.5 animate-pulse rounded-full bg-accent" role="status" aria-label="Chargement" />}
              <ReminderMenu />
              {canWrite && (
                <button onClick={add} aria-label="Nouvel événement" className={cn("press ml-1 flex size-10 shrink-0 items-center justify-center rounded-full", REACH, primaryClass)}>
                  <Plus className="size-5" strokeWidth={2.4} />
                </button>
              )}
            </div>
            <div className="mt-3 flex min-h-10 items-center gap-2">
              <Segmented label="Vue" value={view} onChange={pickView} options={PHONE_VIEWS} className="shrink-0 flex-nowrap [&>button]:relative [&>button]:h-9 [&>button]:px-3 [&>button]:text-[14px] [&>button]:before:absolute [&>button]:before:inset-x-0 [&>button]:before:-inset-y-1" />
              <span className="flex-1" />
              {!sameDay(anchor, now) && (
                <button onClick={today} className={cn("press h-9 shrink-0 rounded-full bg-accent-soft px-3 text-[14px] font-medium text-accent", REACH)}>
                  Aujourd&apos;hui
                </button>
              )}
              {calendars.length > 0 && (
                <IconButton label="Calendriers" active={!!filter} onClick={toggleFilter} className={cn("size-10 rounded-full", REACH)}>
                  <ListFilter className="size-[19px]" />
                </IconButton>
              )}
            </div>
          </header>
          {/* Both browse without the events (their dots come with them): they are there from the first frame. */}
          {view === "month" ? <PhoneMonth anchor={anchor} now={now} events={events} calendars={calendarById} onPick={goTo} /> : <WeekStrip anchor={anchor} now={now} events={events} onPick={goTo} />}
          {body}
          {trouble}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          <SidePanel anchor={anchor} view={view} now={now} known={known} read={readEvents} onPick={goTo} calendars={data ? calendars : null} calendarById={calendarById} hidden={hiddenIds} onToggle={toggleCalendar} soon={next} alfredUrl={alfredUrl} onOpen={open} />
          <div className="@container flex min-w-0 flex-1 flex-col">
            <div className="flex h-[60px] shrink-0 items-center gap-2 border-b border-line pr-4 pl-4">
              <Button onClick={today} data-tip="Aujourd'hui (T)" className="h-8 px-3 text-[13px]">
                Aujourd&apos;hui
              </Button>
              <div className="flex items-center">
                <IconButton label="Précédent" shortcut="←" onClick={() => step(-1)}>
                  <ChevronLeft className="size-[18px]" />
                </IconButton>
                <IconButton label="Suivant" shortcut="→" onClick={() => step(1)}>
                  <ChevronRight className="size-[18px]" />
                </IconButton>
              </div>
              <h1 className="min-w-0 truncate font-display text-[25px] leading-none tracking-[-0.01em] first-letter:uppercase @max-[820px]:text-[21px]" aria-live="polite">
                {viewTitle(view, anchor)}
              </h1>
              {(view === "week" || view === "day") && (
                <span className="tabular mt-0.5 shrink-0 rounded-md bg-ink/[0.055] px-1.5 py-[3px] text-[11.5px] leading-none font-medium text-ink-2" aria-label={`Semaine ${isoWeek(anchor)}`}>
                  S. {isoWeek(anchor)}
                </span>
              )}
              {loading && <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-accent" role="status" aria-label="Chargement" />}
              <span className="flex-1" />
              {data && !canWrite && (
                <span className="shrink-0 rounded-full border border-line px-2 py-0.5 text-[11.5px] text-ink-3" data-tip="Lamio ne peut pas écrire dans Alfred">
                  en lecture
                </span>
              )}
              <ReminderMenu />
              {calendars.length > 0 && (
                <IconButton label="Calendriers" active={!!filter} onClick={toggleFilter} className="min-[1100px]:hidden">
                  <ListFilter className="size-4" />
                </IconButton>
              )}
              <div data-tip="Changer de vue (J S M L)" className="shrink-0">
                <Segmented label="Vue" value={view} onChange={pickView} options={VIEWS} className="flex-nowrap [&>button]:h-[26px] [&>button]:px-2.5 [&>button]:text-[12.5px]" />
              </div>
              {canWrite && (
                <Button variant="primary" onClick={add} aria-label="Nouvel événement" data-tip="Nouvel événement (N)" className="h-8 shrink-0 px-3 text-[13px] @max-[900px]:w-8 @max-[900px]:px-0">
                  <Plus className="size-4" strokeWidth={2.4} />
                  <span className="@max-[900px]:hidden">Nouvel événement</span>
                </Button>
              )}
            </div>
            {body}
            {trouble}
          </div>
        </div>
      )}

      {filter &&
        (phone ? (
          <Modal title="Calendriers" onClose={() => setFilter(null)}>
            {checks}
            <div className="mt-4 flex items-center gap-3 border-t border-line pt-4 text-[14px] text-ink-3">
              {!canWrite && <span>Lamio lit Alfred sans pouvoir y écrire.</span>}
              <span className="flex-1" />
              {alfredUrl && (
                <a href={alfredUrl} target="_blank" rel="noreferrer" className="flex h-11 items-center gap-1 font-medium text-ink-2">
                  Ouvrir Alfred
                  <ArrowUpRight className="size-4" />
                </a>
              )}
            </div>
          </Modal>
        ) : (
          <Popover anchor={filter.rect} restore={filter.from} under label="Calendriers" onClose={() => setFilter(null)} className="w-[250px] p-1.5">
            {checks}
            {alfredUrl && (
              <a href={alfredUrl} target="_blank" rel="noreferrer" className="mt-1 flex items-center gap-1 border-t border-line px-2 pt-2 pb-1 text-[12.5px] font-medium text-ink-3 hover:text-ink">
                Ouvrir Alfred
                <ArrowUpRight className="size-3.5" />
              </a>
            )}
          </Popover>
        ))}

      {shown && details && data && (
        <EventDetails
          key={shown.key}
          event={shown}
          calendar={calendarById.get(shown.calendarId)}
          alfredUrl={alfredUrl}
          video={data.video}
          editable={canWrite && !calendarById.get(shown.calendarId)?.readOnly}
          phone={phone}
          anchor={details.rect}
          restore={details.from}
          onClose={() => setDetails(null)}
          onEdit={() => {
            setDetails(null);
            setDraft({ mode: "edit", event: shown });
          }}
          onDeleted={() => {
            setDetails(null);
            patch((list) => list.filter((e) => e.key !== shown.key));
            refresh();
          }}
        />
      )}

      {draft && data && (
        <EventDialog
          draft={draft}
          calendars={calendars}
          alfredUrl={alfredUrl}
          video={data.video}
          onClose={() => setDraft(null)}
          onSaved={() => {
            setDraft(null);
            refresh();
          }}
        />
      )}
    </>
  );
}

function Problem({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="flex flex-1 items-center justify-center p-8">
      <EmptyState
        icon={<CalendarDays className="size-6" />}
        title="Calendrier indisponible"
        action={
          <Button size="sm" onClick={onRetry}>
            Réessayer
          </Button>
        }
      >
        {message}
      </EmptyState>
    </div>
  );
}
