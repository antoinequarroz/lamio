"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { byStart, dayKey, dayTitle, eventLabel, hhmm, isoWeek, isPast, layoutBars, monthDays, onDay as happensOn, sameDay, spansDays, timeLabel } from "@/lib/calendar";
import type { CalendarEvent } from "@/lib/types";
import { cn } from "@/lib/utils";
import { closing, colorOf, dismissing, EventMarks, Popover, tinted, whereOf, type CalendarLookup, type OpenEvent } from "./parts";
import { BarChip } from "./time-grid";

/** Height of the day number's row and of one line of events, in pixels. */
const HEAD_PX = 30;
const LINE_PX = 22;

type Props = {
  anchor: Date;
  events: CalendarEvent[];
  calendars: CalendarLookup;
  now: Date;
  alfredUrl: string;
  onOpen: OpenEvent;
  onDay: (d: Date) => void;
  /** A click on an empty day; absent when Lamio cannot write. */
  onCreate?: (d: Date) => void;
};

/** The month: six weeks, bars for what lasts whole days, a dot, the title and the time for the rest. */
export function MonthGrid({ anchor, events, calendars, now, alfredUrl, onOpen, onDay, onCreate }: Props) {
  const days = monthDays(anchor);
  const weeks = Array.from({ length: 6 }, (_, w) => days.slice(w * 7, w * 7 + 7));
  const box = useRef<HTMLDivElement>(null);
  /** How many lines of events fit under a day's number: as many as the window gives. */
  const [lines, setLines] = useState(3);
  /** The day whose "+ n autres" is open, and where its button is. */
  const [more, setMore] = useState<{ day: Date; el: HTMLElement } | null>(null);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setLines(Math.max(1, Math.floor((el.clientHeight / 6 - HEAD_PX - 2) / LINE_PX)));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="cal-in flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 border-b border-line">
        <div className="w-8 shrink-0" />
        <div className="grid min-w-0 flex-1 grid-cols-7">
          {days.slice(0, 7).map((d) => (
            <div key={d.getDay()} className="truncate border-l border-line px-2.5 py-2 text-[11px] font-medium tracking-[0.04em] text-ink-3 uppercase">
              {d.toLocaleDateString("fr-CH", { weekday: "short" }).replace(".", "")}
            </div>
          ))}
        </div>
      </div>
      <div ref={box} className="grid min-h-0 flex-1 grid-rows-6">
        {weeks.map((week, w) => (
          <Week key={dayKey(week[0])} week={week} first={w === 0} anchor={anchor} events={events} calendars={calendars} now={now} lines={lines} onOpen={onOpen} onDay={onDay} onCreate={onCreate} onMore={(day, el) => !closing(el) && setMore({ day, el })} />
        ))}
      </div>
      {more && (
        <DayList
          day={more.day}
          anchor={more.el}
          events={events.filter((e) => happensOn(e, more.day)).sort(byStart)}
          calendars={calendars}
          now={now}
          alfredUrl={alfredUrl}
          onClose={() => setMore(null)}
          onOpen={(e) => {
            // The details take the place of the list, next to the same day.
            setMore(null);
            onOpen(e, more.el);
          }}
        />
      )}
    </div>
  );
}

function Week({ week, first, anchor, events, calendars, now, lines, onOpen, onDay, onCreate, onMore }: Omit<Props, "alfredUrl"> & { week: Date[]; first: boolean; lines: number; onMore: (day: Date, el: HTMLElement) => void }) {
  const bars = layoutBars(events, week);
  const perDay = week.map((_, c) => bars.filter((b) => b.column <= c && c < b.column + b.span));
  // A day with more events than lines gives its last line to "+ n autres".
  const limit = perDay.map((list) => (list.some((b) => b.lane >= lines) ? lines - 1 : lines));
  const hidden = perDay.map((list, c) => list.filter((b) => b.lane >= limit[c]).length);

  return (
    <div className={cn("flex min-h-0", !first && "border-t border-line")}>
      <div className="tabular w-8 shrink-0 pt-[9px] text-center text-[10px] leading-none text-ink-3" data-tip={`Semaine ${isoWeek(week[0])}`}>
        {isoWeek(week[0])}
      </div>
      <div className="relative min-w-0 flex-1">
        <div className="absolute inset-0 grid grid-cols-7">
          {week.map((d, c) => {
            const other = d.getMonth() !== anchor.getMonth();
            const isToday = sameDay(d, now);
            return (
              // A click that closes a popover is not a click on the day.
              <div key={dayKey(d)} onClick={(e) => e.target === e.currentTarget && !dismissing() && onCreate?.(d)} className={cn("relative min-w-0 border-l border-line", other && "bg-ink/[0.022]")}>
                <button
                  onClick={() => onDay(d)}
                  aria-label={dayTitle(d, { year: false })}
                  data-tip="Voir la journée"
                  className={cn("press tabular absolute top-[3px] left-1 flex h-6 min-w-6 items-center justify-center rounded-full px-1.5 text-[12.5px] leading-none", isToday ? "bg-accent font-semibold text-accent-ink" : cn("hover:bg-ink/[0.06]", other ? "text-ink-3" : "text-ink-2"))}
                >
                  {d.getDate() === 1 && !isToday ? d.toLocaleDateString("fr-CH", { day: "numeric", month: "short" }) : d.getDate()}
                </button>
                {hidden[c] > 0 && (
                  <button onClick={(e) => onMore(d, e.currentTarget)} className="tabular absolute inset-x-1 truncate rounded-md px-1.5 text-left text-[11.5px] font-medium text-ink-3 hover:bg-ink/[0.06] hover:text-ink" style={{ top: HEAD_PX + limit[c] * LINE_PX, height: LINE_PX - 2 }}>
                    + {hidden[c]} {hidden[c] > 1 ? "autres" : "autre"}
                  </button>
                )}
              </div>
            );
          })}
        </div>
        {bars.map((b) => {
          const color = colorOf(calendars, b.event);
          const past = isPast(b.event, now);
          if (!spansDays(b.event)) {
            if (b.lane >= limit[b.column]) return null;
            return (
              <button
                key={b.event.key}
                data-event={b.event.key}
                aria-label={eventLabel(b.event)}
                onClick={(e) => onOpen(b.event, e.currentTarget)}
                className="cal-row @container absolute flex h-5 items-center gap-1.5 rounded-md px-1.5 text-left text-[11.5px] hover:bg-ink/[0.06]"
                style={{ ...tinted(color), top: HEAD_PX + b.lane * LINE_PX, left: `calc(${(b.column / 7) * 100}% + 3px)`, width: `calc(${100 / 7}% - 6px)` }}
              >
                {/* What is over is said by a paler dot and title; its hour stays as readable as the others. */}
                <span className={cn("size-[7px] shrink-0 rounded-full bg-[var(--c)]", past && "opacity-45")} />
                <span className={cn("min-w-0 flex-1 truncate", past ? "text-ink-2" : "font-medium text-ink")}>{b.event.title}</span>
                {/* The title first: a month is read by its titles. The hour follows when the day is wide enough for both. */}
                <span className="tabular shrink-0 text-[11px] text-ink-3 @max-[150px]:hidden">{hhmm(b.event.start)}</span>
              </button>
            );
          }
          // A bar shows on the days where its lane does; cut in pieces around a day that hides it.
          const runs: { from: number; span: number }[] = [];
          for (let c = b.column; c < b.column + b.span; c++) {
            if (b.lane >= limit[c]) continue;
            const last = runs[runs.length - 1];
            if (last && last.from + last.span === c) last.span++;
            else runs.push({ from: c, span: 1 });
          }
          return runs.map((r) => <BarChip key={`${b.event.key}:${r.from}`} bar={b} columns={7} from={r.from} span={r.span} top={HEAD_PX + b.lane * LINE_PX} color={color} past={past} onOpen={onOpen} />);
        })}
      </div>
    </div>
  );
}

/** "+ n autres": everything that day, in a small list next to it. */
function DayList({ day, anchor, events, calendars, now, alfredUrl, onClose, onOpen }: { day: Date; anchor: HTMLElement; events: CalendarEvent[]; calendars: CalendarLookup; now: Date; alfredUrl: string; onClose: () => void; onOpen: (e: CalendarEvent) => void }) {
  return (
    <Popover from={anchor} label={`Événements du ${dayTitle(day, { year: false })}`} onClose={onClose} className="w-[272px] p-1.5">
      <p className="px-2 pt-1.5 pb-2 text-[13px] font-medium first-letter:uppercase">{dayTitle(day, { year: false })}</p>
      {events.map((e) => (
        <button key={e.key} onClick={() => onOpen(e)} className={cn("flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-ink/[0.05]", isPast(e, now) && "opacity-55")} style={tinted(colorOf(calendars, e))}>
          <span className="h-8 w-[3px] shrink-0 rounded-full bg-[var(--c)]" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-medium">{e.title}</span>
            <span className="flex items-center gap-1.5 text-[11.5px] text-ink-3">
              <span className="tabular truncate">{e.allDay ? "Toute la journée" : timeLabel(e)}</span>
              <EventMarks event={e} visio={whereOf(e, alfredUrl).visio} />
            </span>
          </span>
        </button>
      ))}
    </Popover>
  );
}
