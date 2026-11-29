"use client";

import { useEffect, useLayoutEffect, useRef } from "react";
import { addDays, addMonths, dayKey, monthDays, onDay as happensOn, sameDay, startOfWeek, weekDays } from "@/lib/calendar";
import type { CalendarEvent } from "@/lib/types";
import { cn } from "@/lib/utils";
import { colorOf, type CalendarLookup } from "./parts";

/**
 * Three pages side by side (before, now, after) in a scroller that snaps to one page: the finger
 * slides it, the browser does the animation. When it rests on another page, `onShift` says which
 * way; the pages are then drawn again around the new one (`at` names it) and the scroller is put
 * back in the middle before the next paint, so it goes on for as long as one swipes.
 */
function Pager({ at, onShift, className, children }: { at: string; onShift: (step: -1 | 1) => void; className?: string; children: (offset: -1 | 0 | 1) => React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const touching = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const shift = useRef(onShift);
  shift.current = onShift;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const centre = () => (el.scrollLeft = el.clientWidth);
    centre();
    // The window turned or was resized: a page is as wide as the scroller.
    const observer = new ResizeObserver(centre);
    observer.observe(el);
    return () => observer.disconnect();
  }, [at]);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  /** Once the scroller has stopped on a page (and the finger is off), tells which one. */
  const settle = () => {
    const el = ref.current;
    if (!el || touching.current || !el.clientWidth) return;
    const page = Math.round(el.scrollLeft / el.clientWidth);
    if (page !== 1 && Math.abs(el.scrollLeft - page * el.clientWidth) < 2) shift.current(page < 1 ? -1 : 1);
  };
  const soon = () => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(settle, 80);
  };

  return (
    <div
      ref={ref}
      className={cn("cal-pager", className)}
      onScroll={soon}
      onTouchStart={() => (touching.current = true)}
      onTouchEnd={() => {
        touching.current = false;
        soon();
      }}
      onTouchCancel={() => {
        touching.current = false;
        soon();
      }}
    >
      {([-1, 0, 1] as const).map((offset) => (
        // The pages on the sides are only there to slide in: nothing in them takes the focus.
        <div key={offset} inert={offset !== 0} aria-hidden={offset !== 0}>
          {children(offset)}
        </div>
      ))}
    </div>
  );
}

const INITIALS = ["L", "M", "M", "J", "V", "S", "D"];

/**
 * The week of the selected day: its seven days, today in the accent colour, the selected one
 * filled, a dot under those that have events. Sliding it sideways changes week.
 */
export function WeekStrip({ anchor, now, events, onPick }: { anchor: Date; now: Date; events: CalendarEvent[]; onPick: (d: Date) => void }) {
  return (
    <Pager at={dayKey(startOfWeek(anchor))} onShift={(step) => onPick(addDays(anchor, 7 * step))} className="shrink-0 border-b border-line">
      {(offset) => (
        <div className="grid grid-cols-7 px-1.5 pb-1.5">
          {weekDays(addDays(anchor, 7 * offset)).map((d, i) => {
            const isToday = sameDay(d, now);
            const chosen = offset === 0 && sameDay(d, anchor);
            return (
              <button key={dayKey(d)} onClick={() => onPick(d)} aria-label={d.toLocaleDateString("fr-CH", { weekday: "long", day: "numeric", month: "long" })} aria-pressed={chosen} aria-current={isToday ? "date" : undefined} className="flex flex-col items-center gap-[3px] pt-1 pb-[7px] outline-none">
                <span className={cn("text-[11px] leading-none font-medium", isToday ? "text-accent" : i > 4 ? "text-ink-3/80" : "text-ink-3")}>{INITIALS[i]}</span>
                <span className={cn("tabular flex size-[38px] items-center justify-center rounded-full text-[17px] leading-none transition-colors duration-150", chosen ? (isToday ? "bg-accent font-semibold text-accent-ink" : "bg-ink font-semibold text-surface") : isToday ? "font-semibold text-accent" : "text-ink")}>{d.getDate()}</span>
                <span className={cn("size-1 rounded-full", events.some((e) => happensOn(e, d)) ? (isToday ? "bg-accent" : "bg-ink-3") : "bg-transparent")} aria-hidden />
              </button>
            );
          })}
        </div>
      )}
    </Pager>
  );
}

/**
 * The month on a phone: a compact grid, up to three dots of the calendars' colours under a day.
 * Touching a day selects it (its events are listed under the grid); sliding sideways changes month.
 */
export function PhoneMonth({ anchor, now, events, calendars, onPick }: { anchor: Date; now: Date; events: CalendarEvent[]; calendars: CalendarLookup; onPick: (d: Date) => void }) {
  return (
    <div className="shrink-0 border-b border-line pb-1">
      <div className="grid grid-cols-7 px-1.5 pb-1 text-center text-[11px] leading-none font-medium text-ink-3" aria-hidden>
        {INITIALS.map((l, i) => (
          <span key={i} className={cn(i > 4 && "text-ink-3/80")}>
            {l}
          </span>
        ))}
      </div>
      <Pager
        at={dayKey(addMonths(anchor, 0))}
        onShift={(step) => {
          // The same day number in the month before or after, or its last day when it is shorter.
          const month = addMonths(anchor, step);
          const last = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
          onPick(new Date(month.getFullYear(), month.getMonth(), Math.min(anchor.getDate(), last)));
        }}
      >
        {(offset) => {
          const month = addMonths(anchor, offset);
          return (
            <div className="grid grid-cols-7 px-1.5">
              {monthDays(month).map((d) => {
                const isToday = sameDay(d, now);
                const chosen = offset === 0 && sameDay(d, anchor);
                const other = d.getMonth() !== month.getMonth();
                const those = offset === 0 ? events.filter((e) => happensOn(e, d)).slice(0, 3) : [];
                return (
                  <button key={dayKey(d)} onClick={() => onPick(d)} aria-label={d.toLocaleDateString("fr-CH", { weekday: "long", day: "numeric", month: "long" })} aria-pressed={chosen} aria-current={isToday ? "date" : undefined} className="flex h-[46px] flex-col items-center gap-[3px] pt-[3px] outline-none">
                    <span className={cn("tabular flex size-8 items-center justify-center rounded-full text-[16px] leading-none transition-colors duration-150", chosen ? (isToday ? "bg-accent font-semibold text-accent-ink" : "bg-ink font-semibold text-surface") : isToday ? "font-semibold text-accent" : other ? "text-ink-3/60" : "text-ink")}>{d.getDate()}</span>
                    <span className={cn("flex h-[5px] items-center gap-[3px]", other && "opacity-45")} aria-hidden>
                      {those.map((e) => (
                        <span key={e.key} className="size-[5px] rounded-full" style={{ background: colorOf(calendars, e) }} />
                      ))}
                    </span>
                  </button>
                );
              })}
            </div>
          );
        }}
      </Pager>
    </div>
  );
}
