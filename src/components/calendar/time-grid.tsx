"use client";

import { Video } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { addDays, atMinutes, dayKey, eventLabel, hhmm, isPast, layoutBars, layoutDay, MIN_BLOCK_MIN, onDay as happensOn, sameDay, startOfDay, type Bar, type Placed } from "@/lib/calendar";
import type { CalendarEvent } from "@/lib/types";
import { cn } from "@/lib/utils";
import { colorOf, EventMarks, tinted, whereOf, type CalendarLookup, type OpenEvent } from "./parts";

/** Height of one hour, in pixels: a little taller on a phone, where a finger aims at a slot. */
const HOUR_PX = 48;
const HOUR_PX_PHONE = 58;
const SNAP_MIN = 15;
/** All-day bars: how many lanes show before "+ n", and the height of one. */
const ALL_DAY_LANES = 3;
const LANE_PX = 22;

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
const clockText = (minutes: number) => `${String(Math.floor(minutes / 60) % 24).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

/** What the mouse is doing in the grid: moving an event, pulling its end, or drawing a new one. Minutes from midnight of `dayIndex`. */
type Drag = { kind: "move" | "resize" | "draw"; key: string | null; dayIndex: number; top: number; height: number };

type Props = {
  days: Date[];
  events: CalendarEvent[];
  calendars: CalendarLookup;
  now: Date;
  canWrite: boolean;
  alfredUrl: string;
  phone?: boolean;
  onOpen: OpenEvent;
  onDay: (d: Date) => void;
  /** A click on an empty slot: the form opens on an hour there, or on the whole day. */
  onCreate: (start: Date, allDay?: boolean) => void;
  /** A drag on empty space: an event of that length. `drawColor`: the colour it will have (its calendar's). */
  onDraw: (start: Date, end: Date) => void;
  drawColor?: string;
  onMove: (e: CalendarEvent, start: Date) => void;
  onResize: (e: CalendarEvent, end: Date) => void;
};

/** The hours of one day or of a week, with the all-day events in a row of bars above. */
export function TimeGrid({ days, events, calendars, now, canWrite, alfredUrl, phone, onOpen, onDay, onCreate, onDraw, drawColor = "var(--accent)", onMove, onResize }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const columns = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  /** A drag ends with a click on whatever is under the mouse: that one must not open anything. */
  const skipClick = useRef(false);
  const hour = phone ? HOUR_PX_PHONE : HOUR_PX;
  const px = (minutes: number) => (minutes * hour) / 60;

  // Opens an hour before now when today is shown, at 7:00 otherwise.
  const showsToday = days.some((d) => sameDay(d, now));
  useEffect(() => {
    // A little higher than the hour's line, so that its label shows whole.
    scroller.current?.scrollTo({ top: (showsToday ? Math.max(new Date().getHours() - 1, 0) : 7) * hour - 14 });
  }, [showsToday, days.length, hour]);

  const placed = days.map((d) => layoutDay(events, d));
  const single = days.length === 1;
  const editable = (e: CalendarEvent) => canWrite && !e.recurring && !calendars.get(e.calendarId)?.readOnly;

  const minutesAt = (clientY: number) => ((clientY - columns.current!.getBoundingClientRect().top) / hour) * 60;
  const snap = (minutes: number) => Math.round(minutes / SNAP_MIN) * SNAP_MIN;
  const dayAt = (clientX: number) => {
    const rect = columns.current!.getBoundingClientRect();
    return clamp(Math.floor(((clientX - rect.left) / rect.width) * days.length), 0, days.length - 1);
  };

  /**
   * Follows the mouse from a press to its release. Nothing happens before it has really moved (a
   * click stays a click); Escape gives up. `done` runs when the button is released after a drag.
   */
  const follow = (e: React.PointerEvent, step: (ev: PointerEvent) => void, done: () => void) => {
    const from = { x: e.clientX, y: e.clientY };
    let moved = false;
    let cancelled = false;
    const onMove = (ev: PointerEvent) => {
      if (cancelled || (!moved && Math.abs(ev.clientX - from.x) + Math.abs(ev.clientY - from.y) < 6)) return;
      moved = true;
      // Near the top or the bottom of what shows, the grid follows.
      const box = scroller.current?.getBoundingClientRect();
      if (box && ev.clientY > box.bottom - 28) scroller.current!.scrollBy({ top: 12 });
      else if (box && ev.clientY < box.top + 28) scroller.current!.scrollBy({ top: -12 });
      step(ev);
    };
    const stop = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", stop);
      window.removeEventListener("keydown", onKey, true);
      setDrag(null);
    };
    const onUp = () => {
      stop();
      if (!moved) return;
      skipClick.current = true;
      window.setTimeout(() => (skipClick.current = false));
      if (!cancelled) done();
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape" || !moved) return;
      ev.stopPropagation();
      cancelled = true;
      setDrag(null);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", stop);
    window.addEventListener("keydown", onKey, true);
  };

  /** Drag a single event to another time or day. Only with a mouse: a finger scrolls. */
  const startMove = (e: React.PointerEvent, p: Placed, dayIndex: number) => {
    if (e.pointerType !== "mouse" || e.button !== 0 || !editable(p.event)) return;
    const start = new Date(p.event.start);
    const length = Math.round((Date.parse(p.event.end) - start.getTime()) / 60_000);
    // Where it really starts, seen from this column: before midnight for the second day of a night event.
    const from = start < days[dayIndex] ? -Math.round((days[dayIndex].getTime() - start.getTime()) / 60_000) : p.top;
    const grab = minutesAt(e.clientY) - from;
    let target = { dayIndex, top: from };
    follow(
      e,
      (ev) => {
        target = { dayIndex: dayAt(ev.clientX), top: clamp(snap(minutesAt(ev.clientY) - grab), SNAP_MIN - length, 24 * 60 - SNAP_MIN) };
        setDrag({ kind: "move", key: p.event.key, ...target, height: length });
      },
      () => {
        const next = atMinutes(days[target.dayIndex], target.top);
        if (next.getTime() !== start.getTime()) onMove(p.event, next);
      },
    );
  };

  /** Pull the bottom edge of a single event to change when it ends. */
  const startResize = (e: React.PointerEvent, p: Placed, dayIndex: number) => {
    if (e.pointerType !== "mouse" || e.button !== 0) return;
    e.stopPropagation();
    let end = p.top + p.height;
    follow(
      e,
      (ev) => {
        end = clamp(snap(minutesAt(ev.clientY)), p.top + SNAP_MIN, 24 * 60);
        setDrag({ kind: "resize", key: p.event.key, dayIndex, top: p.top, height: end - p.top });
      },
      () => {
        const next = atMinutes(days[dayIndex], end);
        if (next.getTime() !== Date.parse(p.event.end)) onResize(p.event, next);
      },
    );
  };

  /** Drag on empty space: a new event from where the mouse went down to where it is. */
  const startDraw = (e: React.PointerEvent, dayIndex: number) => {
    if (!canWrite || e.pointerType !== "mouse" || e.button !== 0 || e.target !== e.currentTarget) return;
    const from = clamp(Math.floor(minutesAt(e.clientY) / SNAP_MIN) * SNAP_MIN, 0, 24 * 60 - SNAP_MIN);
    let range = { top: from, height: SNAP_MIN };
    follow(
      e,
      (ev) => {
        const to = clamp(snap(minutesAt(ev.clientY)), 0, 24 * 60);
        range = to > from ? { top: from, height: to - from } : { top: Math.min(to, from), height: Math.max(from + SNAP_MIN - to, SNAP_MIN) };
        setDrag({ kind: "draw", key: null, dayIndex, ...range });
      },
      () => onDraw(atMinutes(days[dayIndex], range.top), atMinutes(days[dayIndex], range.top + range.height)),
    );
  };

  const clickEmpty = (e: React.MouseEvent, dayIndex: number) => {
    if (!canWrite || skipClick.current || e.target !== e.currentTarget) return;
    // The half hour under the pointer.
    onCreate(atMinutes(days[dayIndex], clamp(Math.floor(minutesAt(e.clientY) / 30) * 30, 0, 24 * 60 - 30)));
  };

  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const template = { gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` };
  const gutter = "w-14 shrink-0 max-md:w-12";
  const dragged = drag?.key ? placed.flat().find((p) => p.event.key === drag.key) : null;
  const allDay = events.filter((e) => e.allDay && days.some((d) => happensOn(e, d)));

  return (
    <div className="cal-in flex min-h-0 flex-1 flex-col">
      {/* Day names and all-day events */}
      {(!phone || allDay.length > 0) && (
        <div className="cal-gutter flex shrink-0 overflow-hidden border-b border-line">
          <div className={cn(gutter, "flex items-end justify-end pr-2 pb-[7px] text-[10px] leading-none text-ink-3")}>{allDay.length > 0 && <span className="max-md:hidden">journée</span>}</div>
          <div className="min-w-0 flex-1">
            {!phone && (
              <div className="grid" style={template}>
                {days.map((d) => {
                  const isToday = sameDay(d, now);
                  const label = d.toLocaleDateString("fr-CH", { weekday: "long", day: "numeric", month: "long" });
                  const inner = (
                    <>
                      <span className={cn("text-[11px] font-medium tracking-[0.04em] uppercase", isToday ? "text-accent" : "text-ink-3")}>{d.toLocaleDateString("fr-CH", { weekday: "short" }).replace(".", "")}</span>
                      <span className={cn("tabular flex size-7 items-center justify-center rounded-full text-[15px] leading-none font-medium", isToday ? "bg-accent text-accent-ink" : "text-ink")}>{d.getDate()}</span>
                    </>
                  );
                  return (
                    <div key={dayKey(d)} className="flex min-w-0 border-l border-line px-1.5 pt-1.5 pb-1">
                      {single ? (
                        <div className="flex items-center gap-1.5 px-1">{inner}</div>
                      ) : (
                        <button onClick={() => onDay(d)} aria-label={label} data-tip="Voir la journée" className="press flex items-center gap-1.5 rounded-lg px-1 hover:bg-ink/[0.05]">
                          {inner}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            <AllDayRow days={days} events={allDay} calendars={calendars} now={now} canWrite={canWrite} onOpen={onOpen} onDay={onDay} onCreate={(d) => onCreate(d, true)} />
          </div>
        </div>
      )}

      {/* Hours */}
      <div ref={scroller} className="cal-gutter relative min-h-0 flex-1 overflow-y-auto overscroll-contain" style={{ scrollbarColor: "var(--line-strong) transparent" }}>
        <div className="relative flex" style={{ height: 24 * hour }}>
          <div className={cn(gutter, "relative")} aria-hidden>
            {Array.from({ length: 23 }, (_, i) => i + 1).map((h) => (
              <span key={h} className={cn("tabular absolute right-2 -translate-y-1/2 text-[10.5px] leading-none text-ink-3", showsToday && Math.abs(h * 60 - nowMinutes) < 22 && "opacity-0")} style={{ top: h * hour }}>
                {String(h).padStart(2, "0")}:00
              </span>
            ))}
            {showsToday && (
              <span className="tabular absolute right-1.5 -translate-y-1/2 rounded-[5px] bg-danger px-1 py-[2.5px] text-[10px] leading-none font-semibold text-white" style={{ top: clamp(px(nowMinutes), 7, 24 * hour - 7) }}>
                {hhmm(now)}
              </span>
            )}
          </div>
          <div ref={columns} className="relative grid flex-1 select-none" style={{ ...template, ["--hour" as string]: `${hour}px` }}>
            {days.map((d, i) => {
              const isToday = sameDay(d, now);
              const weekend = d.getDay() === 0 || d.getDay() === 6;
              return (
                <div key={dayKey(d)} data-day={dayKey(d)} onPointerDown={(e) => startDraw(e, i)} onClick={(e) => clickEmpty(e, i)} className={cn("cal-hours relative border-l border-line", isToday ? "bg-accent/[0.045]" : weekend && !single && "bg-ink/[0.018]")}>
                  <div className="pointer-events-none absolute inset-y-0 right-2.5 left-0 max-md:right-1.5">
                    {placed[i].map((p) => {
                      const live = drag?.kind === "resize" && drag.key === p.event.key && drag.dayIndex === i ? drag.height : p.height;
                      const endsHere = Date.parse(p.event.end) <= addDays(startOfDay(d), 1).getTime();
                      return (
                        <button
                          key={p.event.key}
                          data-event={p.event.key}
                          aria-label={eventLabel(p.event)}
                          onPointerDown={(e) => startMove(e, p, i)}
                          onClick={(e) => !skipClick.current && onOpen(p.event, e.currentTarget)}
                          className={cn("cal-tint @container pointer-events-auto absolute overflow-hidden rounded-[7px] text-left transition-opacity duration-150", isPast(p.event, now) && "opacity-60", drag?.kind === "move" && drag.key === p.event.key && "opacity-30")}
                          style={{ ...tinted(colorOf(calendars, p.event)), top: px(p.top) + 1, height: px(live) - 2, left: `calc(${(p.column / p.columns) * 100}% + 2px)`, width: `calc(${100 / p.columns}% - 3px)` }}
                        >
                          <BlockText event={p.event} height={px(live) - 2} alfredUrl={alfredUrl} end={live === p.height ? undefined : clockText(p.top + live)} />
                          {editable(p.event) && endsHere && <span onPointerDown={(e) => startResize(e, p, i)} className="absolute inset-x-0 bottom-0 h-[7px] cursor-ns-resize max-md:hidden" aria-hidden />}
                        </button>
                      );
                    })}
                    {drag && drag.kind !== "resize" && drag.dayIndex === i && (
                      <div className="cal-tint cal-ghost absolute right-0 left-0.5 z-20 overflow-hidden rounded-[7px]" style={{ ...tinted(dragged ? colorOf(calendars, dragged.event) : drawColor), top: px(Math.max(drag.top, 0)) + 1, height: px(Math.max(Math.min(drag.top + drag.height, 24 * 60) - Math.max(drag.top, 0), MIN_BLOCK_MIN)) - 2 }}>
                        <span className="absolute inset-y-0 left-0 w-[3px] bg-[var(--c)]" />
                        <span className="block truncate pt-[3px] pr-1 pl-2 text-[12px] leading-[1.25] font-medium text-ink">{dragged ? dragged.event.title : "Nouvel événement"}</span>
                        <span className="tabular block truncate pr-1 pl-2 text-[11px] leading-[1.3] text-ink-2">
                          {clockText((drag.top + 24 * 60) % (24 * 60))} – {clockText((drag.top + drag.height + 24 * 60) % (24 * 60))}
                        </span>
                      </div>
                    )}
                  </div>
                  {isToday && (
                    <div className="pointer-events-none absolute inset-x-0 z-10 flex -translate-y-1/2 items-center" style={{ top: px(nowMinutes) }}>
                      <span className="-ml-[4.5px] size-[9px] shrink-0 rounded-full bg-danger" />
                      <span className="h-[1.5px] flex-1 bg-danger" />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

/** What a block says, by the room it has: the title, then the time, then the place. */
function BlockText({ event, height, alfredUrl, end }: { event: CalendarEvent; height: number; alfredUrl: string; end?: string }) {
  const { place, visio } = whereOf(event, alfredUrl);
  const bar = <span className="absolute inset-y-0 left-0 w-[3px] bg-[var(--c)]" />;
  if (height < 30) {
    return (
      <>
        {bar}
        <span className="flex h-full items-center gap-1.5 pr-1 pl-2 text-[11.5px] leading-none">
          <span className="truncate font-medium text-ink">{event.title}</span>
          {/* In a narrow column the title comes first: the time is said by where the block sits. */}
          <span className="tabular shrink-0 text-[10.5px] text-ink-2 @max-[150px]:hidden">{hhmm(event.start)}</span>
          <EventMarks event={event} visio={visio} className="text-ink-2" />
        </span>
      </>
    );
  }
  const roomy = height >= 74;
  return (
    <>
      {bar}
      <span className="flex h-full flex-col pt-[3px] pr-1 pl-2 text-[12px] leading-[1.25]">
        <span className={cn("font-medium text-ink", height >= 58 ? "line-clamp-2" : "truncate")}>{event.title}</span>
        <span className="flex min-w-0 items-center gap-1 text-[11px] leading-[1.35] text-ink-2">
          <span className="tabular truncate">
            {hhmm(event.start)} – {end ?? hhmm(event.end)}
            {!roomy && place && !visio && ` · ${place}`}
          </span>
          <EventMarks event={event} visio={!roomy && visio} className="text-ink-2" />
        </span>
        {roomy && place && (
          <span className="flex min-w-0 items-center gap-1 text-[11px] leading-[1.35] text-ink-2">
            {visio && <Video className="size-3 shrink-0" strokeWidth={2.2} aria-hidden />}
            <span className="truncate">{place}</span>
          </span>
        )}
      </span>
    </>
  );
}

/**
 * The all-day events of the days shown: bars that span the days they cover, in lanes. Beyond three
 * lanes a "+ n" under the day opens it, and a day alone shows them all (that is where "+ n" leads).
 * An empty spot creates an all-day event that day.
 */
function AllDayRow({ days, events, calendars, now, canWrite, onOpen, onDay, onCreate }: { days: Date[]; events: CalendarEvent[]; calendars: CalendarLookup; now: Date; canWrite: boolean; onOpen: OpenEvent; onDay: (d: Date) => void; onCreate: (d: Date) => void }) {
  const bars = layoutBars(events, days);
  const lanes = bars.reduce((n, b) => Math.max(n, b.lane + 1), 0);
  const n = days.length;
  const shown = n === 1 ? lanes : ALL_DAY_LANES;
  const more = days.map((_, i) => bars.filter((b) => b.lane >= shown && b.column <= i && i < b.column + b.span).length);
  const rows = Math.min(lanes, shown) + (more.some((n) => n > 0) ? 1 : 0);
  return (
    <div className="relative" style={{ height: rows ? rows * LANE_PX + 5 : 8 }}>
      <div className="absolute inset-0 grid" style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}>
        {days.map((d, i) => (
          <div key={dayKey(d)} className="relative border-l border-line">
            {canWrite && <button onClick={() => onCreate(d)} aria-label={`Nouvel événement sur toute la journée du ${d.toLocaleDateString("fr-CH", { weekday: "long", day: "numeric", month: "long" })}`} className="absolute inset-0 hover:bg-ink/[0.035]" />}
            {more[i] > 0 && (
              <button onClick={() => onDay(d)} className="tabular absolute inset-x-1 rounded-md px-1.5 text-left text-[11.5px] font-medium text-ink-2 hover:bg-ink/[0.06] hover:text-ink" style={{ top: shown * LANE_PX + 1, height: LANE_PX - 2 }} aria-label={`${more[i]} de plus, voir la journée`}>
                + {more[i]}
              </button>
            )}
          </div>
        ))}
      </div>
      {bars.filter((b) => b.lane < shown).map((b) => (
        <BarChip key={b.event.key} bar={b} columns={n} top={b.lane * LANE_PX + 1} color={colorOf(calendars, b.event)} past={isPast(b.event, now)} onOpen={onOpen} />
      ))}
    </div>
  );
}

/**
 * One bar over the days an event covers (`columns`: how many days the row has). An end that is cut
 * by the edge of the row is flat and goes to the edge.
 */
export function BarChip({ bar, columns, top, color, past, onOpen, from = bar.column, span = bar.span }: { bar: Bar; columns: number; top: number; color: string; past: boolean; onOpen: OpenEvent; from?: number; span?: number }) {
  const cutStart = bar.cutStart || from > bar.column;
  const cutEnd = bar.cutEnd || from + span < bar.column + bar.span;
  return (
    <button
      data-event={bar.event.key}
      aria-label={eventLabel(bar.event)}
      onClick={(e) => onOpen(bar.event, e.currentTarget)}
      className={cn("cal-tint absolute flex h-5 items-center overflow-hidden text-left text-[11.5px] font-medium text-ink", cutStart ? "rounded-l-none" : "rounded-l-[6px]", cutEnd ? "rounded-r-none" : "rounded-r-[6px]", past && "opacity-55")}
      style={{ ...tinted(color), top, left: `calc(${(from / columns) * 100}% + ${cutStart ? 0 : 3}px)`, width: `calc(${(span / columns) * 100}% - ${(cutStart ? 0 : 3) + (cutEnd ? 0 : 3)}px)` }}
    >
      {!cutStart && <span className="absolute inset-y-0 left-0 w-[3px] bg-[var(--c)]" />}
      <span className="truncate pr-1.5 pl-2">{bar.event.title}</span>
    </button>
  );
}
