"use client";

import { ArrowUpRight, CalendarDays, ChevronLeft, ChevronRight, ListFilter, Plus } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { addDays, byStart, isoWeek, LIST_DAYS, loadRange, parseDay, sameDay, shift, startOfDay, upcoming, viewDays, viewTitle, type CalendarView as View } from "@/lib/calendar";
import type { CalendarData, CalendarEvent, EventInput } from "@/lib/types";
import { api, cn } from "@/lib/utils";
import { Button, EmptyState, IconButton, Modal, primaryClass, Segmented, selectClass } from "../ui";
import { retime } from "./actions";
import { Agenda } from "./agenda";
import "./calendar.css";
import { EventDetails } from "./event-details";
import { EventDialog, type Draft } from "./event-dialog";
import { MonthGrid } from "./month-grid";
import { CalendarChecks, closing, Popover, REACH, useIsPhone, useNow, type OpenEvent, type Point } from "./parts";
import { PhoneMonth, WeekStrip } from "./phone";
import { ReminderMenu } from "./reminder-menu";
import { SidePanel } from "./side-panel";
import { CalendarSkeleton } from "./skeletons";
import { TimeGrid } from "./time-grid";

const REFRESH_MS = 60_000;
const HIDDEN_KEY = "lamio.calendar.hidden";
const VIEW_KEY = "lamio.calendar.view";
/** The side panel shows when the tab is at least this wide: the views keep some 740 px beside it. */
const PANEL_MIN_PX = 990;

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

/**
 * Whether something that has the keyboard is open over the view: a dialog, a menu, a popover. A
 * window that only floats in a corner (a call that was reduced) does not count, unless the focus is in it.
 */
function overlayOpen() {
  return [...document.querySelectorAll<HTMLElement>('[role="dialog"], [role="menu"], [role="listbox"]')].some((el) => el.matches('[aria-modal], [data-popover], [role="menu"], [role="listbox"]') || el.contains(document.activeElement) || el.offsetWidth * el.offsetHeight > (window.innerWidth * window.innerHeight) / 2);
}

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
  /** The day the view is on; on a phone, the selected day. A link to a day starts there: the month of today is not read for nothing. */
  const [anchor, setAnchor] = useState(() => parseDay(params.get("d") ?? "") ?? startOfDay(new Date()));
  /** What was last read from Alfred, the period it covers and which read it was. */
  const [data, setData] = useState<CalendarData | null>(null);
  const [loaded, setLoaded] = useState<{ key: string; read: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  /** Calendars hidden in this browser. Null: nothing chosen here, Alfred's own choice is used. */
  const [hidden, setHidden] = useState<string[] | null>(() => readStored(HIDDEN_KEY, isIds));
  const [draft, setDraft] = useState<Draft | null>(null);
  /** The event whose details are open, what was clicked to open them and where. */
  const [details, setDetails] = useState<{ event: CalendarEvent; from: HTMLElement | null; point: Point | null } | null>(null);
  /** The list of calendars, open from the toolbar (a narrow window, a phone): its button. */
  const [filter, setFilter] = useState<HTMLElement | null>(null);
  /** The events of the next seven days, for "À venir": the main view can be on another period. Null until read, "failed" when the first read did not come. */
  const [soon, setSoon] = useState<CalendarEvent[] | "failed" | null>(null);
  /** Bumped when the main view is told where to go: the mini month comes back to it, even when the day is the same. */
  const [follow, setFollow] = useState(0);
  /** Wide enough for the side panel (the tab is measured, not the window: the app's own sidebar can be folded). */
  const root = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const measure = () => setWide(el.clientWidth >= PANEL_MIN_PX);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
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
    // "À venir" is in the side panel: nothing to read when it does not show.
    if (!wide) return;
    const read = async () => {
      const from = startOfDay(new Date());
      try {
        setSoon((await api<CalendarData>(`/api/calendar?${new URLSearchParams({ start: from.toISOString(), end: addDays(from, 7).toISOString() })}`)).events);
      } catch {
        // The main view says when Alfred does not answer; what was read before stays.
        setSoon((s) => s ?? "failed");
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
  }, [wide, turn]);

  const calendars = useMemo(() => data?.calendars ?? [], [data]);
  const hiddenIds = useMemo(() => new Set(hidden ?? calendars.filter((c) => !c.visible).map((c) => c.id)), [hidden, calendars]);
  const calendarById = useMemo(() => new Map(calendars.map((c) => [c.id, c])), [calendars]);
  const events = useMemo(() => (data?.events ?? []).filter((e) => !hiddenIds.has(e.calendarId)).sort(byStart), [data, hiddenIds]);
  const writableCalendars = calendars.filter((c) => !c.readOnly);
  const canWrite = !!data?.writable && writableCalendars.length > 0;
  /** Where a new event goes unless the form says otherwise: the first calendar that shows and can be written. */
  const newCalendar = writableCalendars.find((c) => !hiddenIds.has(c.id)) ?? writableCalendars[0];
  const alfredUrl = data?.alfredUrl ?? "";
  /** The period on screen is not read yet: what shows comes from the one before, and may not cover it. */
  const pending = loaded?.key !== rangeKey;
  /** The period the main view reads (asked for, or read already) and its events once read: the mini month takes its dots from them. */
  const main = useMemo(() => ({ start: new Date(rangeKey.split("/")[0]), end: new Date(rangeKey.split("/")[1]), events: pending ? null : events }), [rangeKey, pending, events]);
  const next = useMemo(() => (Array.isArray(soon) ? upcoming(soon.filter((e) => !hiddenIds.has(e.calendarId)), now) : soon), [soon, hiddenIds, now]);

  /** The events of another period, for the dots of the mini month when it browses away. */
  const readEvents = useCallback(async (start: Date, end: Date) => (await api<CalendarData>(`/api/calendar?${new URLSearchParams({ start: start.toISOString(), end: end.toISOString() })}`)).events, []);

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
  const goTo = useCallback((day: Date) => {
    setAnchor(startOfDay(day));
    setFollow((n) => n + 1);
  }, []);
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

  const open = useCallback<OpenEvent>((event, from, at) => {
    // An event being saved has no id yet: nothing to show or to edit. A press on the event whose details are open has just closed them.
    if (!event.id || closing(from)) return;
    setDetails({ event, from: from ?? null, point: at ?? null });
  }, []);

  /**
   * Other hours for a single event (a drag in the grid): shown at once, saved, and put back with
   * a word when Alfred refuses. `said`: what the toast says, with a way back; null for the way back itself.
   */
  const change = async (event: CalendarEvent, start: Date, end: Date, said: string | null) => {
    const show = (s: string, e: string) => patch((list) => list.map((x) => (x.key === event.key ? { ...x, start: s, end: e } : x)));
    // Its details, if they were open, are next to where it was.
    setDetails(null);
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
    if (day) goTo(day);
    if (linkEvent) {
      setDraft(null);
      setDetails(null);
      setWanted({ key: linkEvent, after: request.current });
      // Read again: the event may be newer than what is on screen.
      setTurn((t) => t + 1);
    }
    router.replace("/calendar");
  }, [linkDay, linkEvent, router, goTo]);

  useEffect(() => {
    if (!wanted || !data) return;
    const event = data.events.find((e) => e.key === wanted.key);
    if (event) {
      // Next to the event when the view shows it, in the middle of the window otherwise.
      const el = document.querySelector<HTMLElement>(`[data-event="${CSS.escape(event.key)}"]`);
      el?.scrollIntoView({ block: "center" });
      // Two frames later: the grid has scrolled and the popover opens where the event now is.
      // The link is only forgotten then: forgetting it now would run this cleanup and cancel the frames.
      let frame = requestAnimationFrame(
        () =>
          (frame = requestAnimationFrame(() => {
            setWanted(null);
            setDetails({ event, from: el, point: null });
          })),
      );
      return () => cancelAnimationFrame(frame);
    } else if (loaded && loaded.key === rangeKey && loaded.read > wanted.after) {
      // Read since the link came, and it is not there: the event does not exist any more.
      setWanted(null);
    }
  }, [wanted, data, loaded, rangeKey]);

  const today = useCallback(() => goTo(new Date()), [goTo]);
  const step = useCallback((by: -1 | 1) => setAnchor((a) => shift(view, a, by)), [view]);
  // On a phone the anchor is the selected day, whatever the view.
  const add = useCallback(() => create(defaultStart(phone ? "day" : view, anchor)), [create, phone, view, anchor]);

  // Keyboard: T today, J S M L the views, the arrows, N a new event. Never while typing, with a
  // modifier key, or while a dialog, a menu or a popover is open.
  const busy = !!draft || !!details || !!filter;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (busy || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      const target = e.target as HTMLElement | null;
      // A box that is ticked is not a field one types in: the keys stay the view's after a calendar is shown or hidden.
      if (target?.closest('input:not([type="checkbox"]):not([type="radio"]), textarea, select, [contenteditable]') || overlayOpen()) return;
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
    <Agenda from={anchor} days={1} events={events} calendars={calendarById} now={now} alfredUrl={alfredUrl} pending={pending} onOpen={open} phone onCreate={canWrite ? add : undefined} />
  ) : view === "list" ? (
    <Agenda from={anchor} days={LIST_DAYS} events={events} calendars={calendarById} now={now} alfredUrl={alfredUrl} pending={pending} onOpen={open} phone={phone} onCreate={canWrite ? add : undefined} />
  ) : (
    <TimeGrid days={viewDays(view, anchor)} events={events} calendars={calendarById} now={now} canWrite={canWrite} alfredUrl={alfredUrl} phone={phone} onOpen={open} onDay={openDay} onCreate={create} onDraw={(start, end) => void draw(start, end)} drawColor={newCalendar?.color} onMove={(e, start) => void change(e, start, new Date(start.getTime() + Date.parse(e.end) - Date.parse(e.start)), "Événement déplacé")} onResize={(e, end) => void change(e, new Date(e.start), end, "Durée modifiée")} />
  );

  const trouble = error && data && <p className="shrink-0 border-t border-line bg-[color-mix(in_oklab,var(--danger)_8%,transparent)] px-5 py-2 text-[12.5px] text-danger max-md:px-4 max-md:text-[13.5px]">{error}</p>;
  const checks = <CalendarChecks calendars={calendars} hidden={hiddenIds} onToggle={toggleCalendar} />;
  // A press on the button of the open list has just closed it.
  const toggleFilter = (e: React.MouseEvent<HTMLElement>) => !closing(e.currentTarget) && setFilter(filter ? null : e.currentTarget);
  /** Until the first read says otherwise, the controls that write keep their place: nothing moves when the events arrive. */
  const mayWrite = !data || canWrite;
  const reading = data && !canWrite;

  return (
    <>
      <div ref={root} className={cn("flex min-h-0 flex-1", phone && "flex-col")}>
        {phone ? (
          <>
            <header className="@container shrink-0 px-4 pt-3 pb-2.5">
              <div className="flex min-h-10 items-center gap-1.5">
                <h1 className="min-w-0 flex-1 truncate font-display text-[31px] leading-[1.05] tracking-[-0.01em] first-letter:uppercase" aria-live="polite">
                  {anchor.toLocaleDateString("fr-CH", { month: "long" })} <span className="text-ink-3">{anchor.getFullYear()}</span>
                </h1>
                {loading && <span className="mr-1 size-1.5 shrink-0 animate-pulse rounded-full bg-accent" role="status" aria-label="Chargement" />}
                {reading && <span className="shrink-0 rounded-full border border-line-strong px-2.5 py-1 text-[13px] text-ink-2">en lecture</span>}
                <ReminderMenu />
                {mayWrite && (
                  <button onClick={add} disabled={!data} aria-label="Nouvel événement" className={cn("press ml-1 flex size-10 shrink-0 items-center justify-center rounded-full disabled:opacity-40", REACH, primaryClass)}>
                    <Plus className="size-5" strokeWidth={2.4} />
                  </button>
                )}
              </div>
              <div className="mt-3 flex min-h-10 items-center gap-2">
                <Segmented label="Vue" value={view} onChange={pickView} options={PHONE_VIEWS} className="shrink-0 flex-nowrap [&>button]:relative [&>button]:h-9 [&>button]:px-3 [&>button]:text-[14px] [&>button]:before:absolute [&>button]:before:inset-x-0 [&>button]:before:-inset-y-1 @max-[334px]:[&>button]:px-2.5 @max-[322px]:[&>button]:px-2" />
                <span className="flex-1" />
                {!sameDay(anchor, now) && (
                  <button onClick={today} aria-label="Aujourd'hui" className={cn("press h-9 shrink-0 rounded-full bg-accent-soft px-3 text-[14px] font-medium text-accent @max-[334px]:px-2.5", REACH)}>
                    <span className="@max-[300px]:hidden">Aujourd&apos;hui</span>
                    <span className="hidden @max-[300px]:inline">Auj.</span>
                  </button>
                )}
                <IconButton label="Calendriers" active={!!filter} disabled={!calendars.length} onClick={toggleFilter} className={cn("size-10 rounded-full", REACH)}>
                  <ListFilter className="size-[19px]" />
                </IconButton>
              </div>
            </header>
            {/* Both browse without the events (their dots come with them): they are there from the first frame. */}
            {view === "month" ? <PhoneMonth anchor={anchor} now={now} events={events} calendars={calendarById} onPick={goTo} /> : <WeekStrip anchor={anchor} now={now} events={events} onPick={goTo} />}
            {body}
            {trouble}
          </>
        ) : (
          <>
            {wide && <SidePanel anchor={anchor} follow={follow} view={view} now={now} main={main} read={readEvents} stamp={turn} onPick={goTo} calendars={data ? calendars : null} failed={!data && !!error} calendarById={calendarById} hidden={hiddenIds} onToggle={toggleCalendar} soon={next} alfredUrl={alfredUrl} onOpen={open} />}
            <div className="@container flex min-w-0 flex-1 flex-col">
              {/* One row whatever the width, the title always whole: as the room goes, the button loses its words, the title takes its short form, the views become a menu. The widths leave room for the bell of the reminders. */}
              <div className="flex h-[60px] shrink-0 items-center gap-2 border-b border-line px-4 @max-[560px]:gap-1.5 @max-[560px]:px-3">
                <Button onClick={today} aria-label="Aujourd'hui" data-tip="Aujourd'hui (T)" className="h-8 shrink-0 px-3 text-[13px] @max-[640px]:px-2.5">
                  <span className="@max-[640px]:hidden">Aujourd&apos;hui</span>
                  <span className="hidden @max-[640px]:inline">Auj.</span>
                </Button>
                <div className="flex shrink-0 items-center">
                  <IconButton label="Précédent" shortcut="←" onClick={() => step(-1)}>
                    <ChevronLeft className="size-[18px]" />
                  </IconButton>
                  <IconButton label="Suivant" shortcut="→" onClick={() => step(1)}>
                    <ChevronRight className="size-[18px]" />
                  </IconButton>
                </div>
                <h1 className="min-w-0 truncate font-display text-[24px] leading-none tracking-[-0.01em] first-letter:uppercase @max-[860px]:text-[21px] @max-[560px]:text-[20px]" aria-live="polite">
                  {/* Without the side panel the button of the calendars is in the row too: the short form comes sooner. */}
                  <span className={wide ? "@max-[766px]:hidden" : "@max-[812px]:hidden"}>{viewTitle(view, anchor)}</span>
                  <span className={cn("hidden", wide ? "@max-[766px]:inline" : "@max-[812px]:inline")}>{viewTitle(view, anchor, true)}</span>
                </h1>
                {(view === "week" || view === "day") && (
                  <span className="tabular mt-0.5 shrink-0 rounded-md bg-ink/[0.055] px-1.5 py-[3px] text-[11.5px] leading-none font-medium text-ink-2 @max-[640px]:hidden" aria-label={`Semaine ${isoWeek(anchor)}`}>
                    S. {isoWeek(anchor)}
                  </span>
                )}
                {/* The sign of a read on its way sits in the free room of the row: it never pushes the title. */}
                <span className="flex min-w-0 flex-1 items-center overflow-hidden">{loading && <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-accent" role="status" aria-label="Chargement" />}</span>
                {reading && (
                  <span className="shrink-0 rounded-full border border-line px-2 py-0.5 text-[11.5px] text-ink-3" data-tip="Lamio ne peut pas écrire dans Alfred">
                    en lecture
                  </span>
                )}
                <ReminderMenu />
                {!wide && (
                  <IconButton label="Calendriers" active={!!filter} disabled={!calendars.length} onClick={toggleFilter}>
                    <ListFilter className="size-4" />
                  </IconButton>
                )}
                <div data-tip="Changer de vue (J S M L)" className="shrink-0 @max-[760px]:hidden">
                  <Segmented label="Vue" value={view} onChange={pickView} options={VIEWS} className="flex-nowrap [&>button]:h-[26px] [&>button]:px-2 [&>button]:text-[12.5px]" />
                </div>
                <select aria-label="Vue" value={view} onChange={(e) => isView(e.target.value) && pickView(e.target.value)} className={cn(selectClass, "hidden !h-8 !w-auto shrink-0 !pr-7 !pl-2.5 !text-[13px] font-medium @max-[760px]:block")}>
                  {VIEWS.map((v) => (
                    <option key={v.value} value={v.value}>
                      {v.label}
                    </option>
                  ))}
                </select>
                {mayWrite && (
                  <Button variant="primary" onClick={add} disabled={!data} aria-label="Nouvel événement" data-tip="Nouvel événement (N)" className={cn("h-8 shrink-0 text-[13px]", wide ? "px-3 @max-[925px]:w-8 @max-[925px]:px-0" : "w-8 !px-0")}>
                    <Plus className="size-4" strokeWidth={2.4} />
                    {wide && <span className="@max-[925px]:hidden">Nouvel événement</span>}
                  </Button>
                )}
              </div>
              {body}
              {trouble}
            </div>
          </>
        )}
      </div>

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
          <Popover from={filter} under label="Calendriers" onClose={() => setFilter(null)} className="w-[250px] p-1.5">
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
          from={details.from}
          point={details.point}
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
