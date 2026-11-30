"use client";

import { ArrowUpRight, ChevronLeft, ChevronRight, Video } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { addDays, addMonths, dayKey, eventLabel, hhmm, monthDays, nearDay, onDay as happensOn, sameDay, startOfWeek, type AgendaDay, type CalendarView } from "@/lib/calendar";
import type { CalendarEvent, CalendarInfo } from "@/lib/types";
import { cn } from "@/lib/utils";
import { IconButton, Skeleton } from "../ui";
import { CalendarChecks, colorOf, tinted, whereOf, type CalendarLookup, type OpenEvent } from "./parts";

/** The period the main view reads, and its events once they are read (null while they are on their way). */
export type MainPeriod = { start: Date; end: Date; events: CalendarEvent[] | null };

/**
 * A compact month: six weeks from Monday, today filled, the day (or the week) the main view shows
 * marked, a dot under the days that have events. It follows the main view (`follow` is bumped when
 * that one is told where to go, even to the day it is on), and browses on its own with its arrows.
 * Its dots come from what the main view reads when that covers its six weeks; otherwise it asks for
 * its own events (`read`, again when `stamp` changes: something was written).
 */
export function MiniMonth({ anchor, follow, view, now, main, read, stamp, hidden, onPick }: { anchor: Date; follow: number; view: CalendarView; now: Date; main: MainPeriod; read: (start: Date, end: Date) => Promise<CalendarEvent[]>; stamp: number; hidden: Set<string>; onPick: (d: Date) => void }) {
  // The month it was browsed to with its arrows holds as long as the main view stays where it was.
  // Read while rendering, not set by an effect: the month of the day before is never asked for by mistake.
  const anchorTime = anchor.getTime();
  const [own, setOwn] = useState<{ month: Date; at: number; follow: number } | null>(null);
  const browsed = own && own.at === anchorTime && own.follow === follow ? own.month : null;
  const month = useMemo(() => browsed ?? addMonths(new Date(anchorTime), 0), [browsed, anchorTime]);
  const browse = (step: -1 | 1) => setOwn({ month: addMonths(month, step), at: anchorTime, follow });

  const days = useMemo(() => monthDays(month), [month]);
  const from = days[0].getTime();
  // Asked for by the main view is enough: reading the same days a second time would bring nothing more.
  const covered = main.start.getTime() <= from && addDays(days[0], 42).getTime() <= main.end.getTime();
  const [extra, setExtra] = useState<{ from: number; events: CalendarEvent[] } | null>(null);
  useEffect(() => {
    if (covered) return;
    let stale = false;
    const start = new Date(from);
    read(start, addDays(start, 42)).then(
      (events) => !stale && setExtra({ from, events }),
      // The dots are a nicety: without them the month still browses.
      () => {},
    );
    return () => {
      stale = true;
    };
  }, [covered, from, read, stamp]);

  const busy = useMemo(() => {
    const events = covered ? (main.events ?? []) : extra?.from === from ? extra.events.filter((e) => !hidden.has(e.calendarId)) : [];
    return new Set(days.filter((d) => events.some((e) => happensOn(e, d))).map(dayKey));
  }, [covered, main, extra, from, days, hidden]);

  const week = view === "week" ? startOfWeek(anchor).getTime() : null;

  return (
    <div>
      <div className="flex items-center pr-0.5 pb-1.5 pl-2">
        <p className="flex-1 text-[13.5px] font-semibold tracking-[-0.01em] first-letter:uppercase" aria-live="polite">
          {month.toLocaleDateString("fr-CH", { month: "long", year: "numeric" })}
        </p>
        <IconButton label="Mois précédent" size="sm" onClick={() => browse(-1)}>
          <ChevronLeft className="size-4" />
        </IconButton>
        <IconButton label="Mois suivant" size="sm" onClick={() => browse(1)}>
          <ChevronRight className="size-4" />
        </IconButton>
      </div>
      <div className="grid grid-cols-7 pb-0.5 text-center text-[10.5px] font-medium text-ink-3" aria-hidden>
        {days.slice(0, 7).map((d) => (
          <span key={d.getDay()}>{d.toLocaleDateString("fr-CH", { weekday: "narrow" })}</span>
        ))}
      </div>
      <div className="grid grid-cols-7">
        {days.map((d, i) => {
          const isToday = sameDay(d, now);
          const other = d.getMonth() !== month.getMonth();
          const chosen = (view === "day" || view === "list") && sameDay(d, anchor);
          const inWeek = week !== null && startOfWeek(d).getTime() === week;
          return (
            <button
              key={dayKey(d)}
              onClick={() => onPick(d)}
              aria-label={d.toLocaleDateString("fr-CH", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}
              aria-current={isToday ? "date" : undefined}
              aria-pressed={chosen || undefined}
              className={cn("group relative flex h-8 items-start justify-center pt-px outline-none!", inWeek && "bg-ink/[0.06]", inWeek && i % 7 === 0 && "rounded-l-full", inWeek && i % 7 === 6 && "rounded-r-full")}
            >
              <span
                className={cn(
                  "tabular flex size-[26px] items-center justify-center rounded-full text-[12px] leading-none transition-colors duration-100 group-focus-visible:outline group-focus-visible:outline-2 group-focus-visible:outline-offset-1 group-focus-visible:outline-[var(--ring)]",
                  isToday ? "bg-accent font-semibold text-accent-ink" : chosen ? "bg-ink/[0.1] font-semibold text-ink" : cn("group-hover:bg-ink/[0.07]", other ? "text-ink-3/70" : "text-ink"),
                  isToday && chosen && "ring-2 ring-accent/30 ring-offset-1 ring-offset-surface",
                )}
              >
                {d.getDate()}
              </span>
              {busy.has(dayKey(d)) && <span className={cn("absolute bottom-[1.5px] size-[3px] rounded-full", isToday ? "bg-accent" : other ? "bg-ink-3/50" : "bg-ink-3")} aria-hidden />}
            </button>
          );
        })}
      </div>
    </div>
  );
}

const SectionTitle = ({ children }: { children: React.ReactNode }) => <h3 className="px-2 pb-1.5 text-[11px] font-semibold tracking-[0.06em] text-ink-3 uppercase">{children}</h3>;

/** "À venir": what comes next, grouped by day. */
export function Upcoming({ days, calendars, now, alfredUrl, onOpen }: { days: AgendaDay[] | "failed" | null; calendars: CalendarLookup; now: Date; alfredUrl: string; onOpen: OpenEvent }) {
  if (days === "failed") return <p className="px-2 text-[12.5px] text-ink-3">Indisponible pour l&apos;instant</p>;
  if (!days) {
    return (
      <div className="flex flex-col gap-2.5 px-2 pt-1" aria-hidden>
        {[70, 52, 64].map((w) => (
          <Skeleton key={w} className="h-4" style={{ width: `${w}%` }} />
        ))}
      </div>
    );
  }
  if (!days.length) return <p className="px-2 text-[12.5px] text-ink-3">Rien de prévu</p>;
  return (
    <div className="flex flex-col gap-2">
      {days.map(({ day, events }) => (
        <div key={day.getTime()}>
          <p className={cn("px-2 pb-0.5 text-[11.5px] font-medium first-letter:uppercase", sameDay(day, now) ? "text-accent" : "text-ink-2")}>{nearDay(day, now)}</p>
          {events.map((e) => (
            <button key={e.key} onClick={(ev) => onOpen(e, ev.currentTarget)} aria-label={eventLabel(e)} className="cal-row flex h-[30px] w-full items-center gap-2 rounded-lg pr-2 pl-2 text-left text-[13px] hover:bg-ink/[0.045]" style={tinted(colorOf(calendars, e))}>
              <span className="h-[18px] w-[3px] shrink-0 rounded-full bg-[var(--c)]" />
              <span className="min-w-0 flex-1 truncate">{e.title}</span>
              {whereOf(e, alfredUrl).visio && <Video className="size-3.5 shrink-0 text-ink-3" strokeWidth={2} aria-label="Visio" />}
              <span className="tabular shrink-0 text-[11.5px] text-ink-3">{e.allDay ? "journée" : Date.parse(e.start) <= now.getTime() ? "en cours" : hhmm(e.start)}</span>
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

type Props = {
  anchor: Date;
  follow: number;
  view: CalendarView;
  now: Date;
  main: MainPeriod;
  read: (start: Date, end: Date) => Promise<CalendarEvent[]>;
  stamp: number;
  onPick: (d: Date) => void;
  /** Null while the first read is on its way. */
  calendars: CalendarInfo[] | null;
  /** The first read did not come: the main view says so, the panel shows no list that would seem to load for ever. */
  failed: boolean;
  calendarById: CalendarLookup;
  hidden: Set<string>;
  onToggle: (id: string) => void;
  soon: AgendaDay[] | "failed" | null;
  alfredUrl: string;
  onOpen: OpenEvent;
};

/** The left of the tab on a wide window: the mini month, the calendars, what comes next. */
export function SidePanel({ anchor, follow, view, now, main, read, stamp, onPick, calendars, failed, calendarById, hidden, onToggle, soon, alfredUrl, onOpen }: Props) {
  return (
    <aside aria-label="Calendriers et à venir" className="scroll-thin flex w-[252px] shrink-0 flex-col gap-5 overflow-y-auto border-r border-line px-3 pt-4 pb-3">
      <MiniMonth anchor={anchor} follow={follow} view={view} now={now} main={main} read={read} stamp={stamp} hidden={hidden} onPick={onPick} />
      {!failed && (
        <>
          <section>
            <SectionTitle>Calendriers</SectionTitle>
            {calendars ? (
              <CalendarChecks calendars={calendars} hidden={hidden} onToggle={onToggle} />
            ) : (
              <div className="flex flex-col gap-2.5 px-2 pt-1" aria-hidden>
                {[58, 44, 62, 40].map((w) => (
                  <Skeleton key={w} className="h-4" style={{ width: `${w}%` }} />
                ))}
              </div>
            )}
          </section>
          <section>
            <SectionTitle>À venir</SectionTitle>
            <Upcoming days={soon} calendars={calendarById} now={now} alfredUrl={alfredUrl} onOpen={onOpen} />
          </section>
        </>
      )}
      <span className="flex-1" />
      {alfredUrl && (
        <a href={alfredUrl} target="_blank" rel="noreferrer" className="flex items-center gap-1 self-start rounded-lg px-2 py-1 text-[12.5px] font-medium text-ink-3 hover:bg-ink/[0.045] hover:text-ink">
          Ouvrir Alfred
          <ArrowUpRight className="size-3.5" />
        </a>
      )}
    </aside>
  );
}
