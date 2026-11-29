"use client";

import { CalendarDays, Video } from "lucide-react";
import { addDays, agenda, agendaTitle, eventLabel, hhmm, isPast, sameDay, startOfDay } from "@/lib/calendar";
import type { CalendarEvent } from "@/lib/types";
import { cn } from "@/lib/utils";
import { EmptyState, Skeleton } from "../ui";
import { colorOf, EventMarks, pointOf, REACH, tinted, whereOf, type CalendarLookup, type OpenEvent } from "./parts";
import { CalendarSkeleton } from "./skeletons";

/** The hours of an event on one of its days: "09:00" and "10:30", or what is left of it that day. */
function hoursOn(e: CalendarEvent, day: Date): [string, string] {
  if (e.allDay) return ["Journée", ""];
  const from = startOfDay(day).getTime();
  const to = addDays(startOfDay(day), 1).getTime();
  const before = Date.parse(e.start) < from;
  const after = Date.parse(e.end) > to;
  if (before && after) return ["Journée", ""];
  return [before ? "Suite" : hhmm(e.start), after ? "…" : hhmm(e.end)];
}

type Props = {
  from: Date;
  days: number;
  events: CalendarEvent[];
  calendars: CalendarLookup;
  now: Date;
  alfredUrl: string;
  /** The period is still being read: what shows comes from the one before, and a day without events may only be a day not read yet. */
  pending?: boolean;
  onOpen: OpenEvent;
  /** Phone: the first day is the one selected, it shows even when nothing happens that day. */
  phone?: boolean;
  onCreate?: () => void;
};

/** The Liste view: the days that have events, one after the other, each event a row. */
export function Agenda({ from, days, events, calendars, now, alfredUrl, pending, onOpen, phone, onCreate }: Props) {
  let list = agenda(events, from, days);
  // "Nothing planned" is only said of a period that has been read.
  if (!list.length && pending) return <CalendarSkeleton view="list" phone={phone} />;
  if (phone && !list.some((d) => sameDay(d.day, from))) list = [{ day: startOfDay(from), events: [] }, ...list];

  if (!list.length) {
    return (
      <div className="flex flex-1 items-center justify-center p-8">
        <EmptyState icon={<CalendarDays className="size-6" />} title="Rien de prévu">
          Aucun événement dans les six semaines qui suivent le {from.toLocaleDateString("fr-CH", { day: "numeric", month: "long" })}.
        </EmptyState>
      </div>
    );
  }

  return (
    <div className="cal-in scroll-thin min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-8 max-md:px-2 max-md:pb-6">
      {list.map(({ day, events: those }) => {
        const today = sameDay(day, now);
        return (
          <section key={day.getTime()} aria-label={agendaTitle(day, now)} className="pb-2">
            {/* The day's name stays in sight while its events scroll: a band across the list, so that a row goes under it whole. */}
            <h3 className={cn("sticky top-0 z-10 -mx-5 mb-1 border-b border-line bg-surface px-8 pt-3 pb-1.5 text-[12px] font-semibold first-letter:uppercase max-md:-mx-2 max-md:px-5 max-md:text-[13.5px]", today ? "text-accent" : "text-ink-2")}>{agendaTitle(day, now)}</h3>
            {!those.length &&
              (pending ? (
                <div className="flex h-[58px] items-center gap-3 px-3" aria-hidden>
                  <Skeleton className="h-3.5 w-[46px]" />
                  <Skeleton className="h-10 w-1" />
                  <Skeleton className="h-3.5 w-2/5" />
                </div>
              ) : (
                <div className="flex items-center gap-3 px-3 py-4 text-[15px] text-ink-3">
                  <span className="flex-1">Rien ce jour-là</span>
                  {onCreate && (
                    <button onClick={onCreate} className={cn("press h-9 rounded-full bg-ink/[0.06] px-3.5 text-[14px] font-medium text-ink-2", REACH)}>
                      Ajouter
                    </button>
                  )}
                </div>
              ))}
            {those.map((e) => {
              const [start, end] = hoursOn(e, day);
              const { place, visio } = whereOf(e, alfredUrl);
              const calendar = calendars.get(e.calendarId);
              return (
                <button
                  key={e.key}
                  data-event={e.key}
                  aria-label={eventLabel(e)}
                  onClick={(ev) => onOpen(e, ev.currentTarget, pointOf(ev))}
                  className={cn("cal-row flex w-full items-center gap-3 rounded-xl px-3 py-1.5 text-left hover:bg-ink/[0.04] max-md:min-h-[58px] max-md:gap-3 max-md:py-2 max-md:active:bg-ink/[0.05]", isPast(e, now) && "opacity-55")}
                  style={tinted(colorOf(calendars, e))}
                >
                  <span className="tabular w-[92px] shrink-0 text-[12.5px] text-ink-2 max-md:flex max-md:w-[50px] max-md:flex-col max-md:text-[13.5px] max-md:leading-tight">
                    <span className="max-md:font-medium max-md:text-ink">{start}</span>
                    {end && <span className="max-md:text-[12.5px] max-md:text-ink-3"><span className="max-md:hidden"> – </span>{end}</span>}
                  </span>
                  <span className="h-8 w-[3px] shrink-0 rounded-full bg-[var(--c)] max-md:h-10 max-md:w-1" />
                  <span className="flex min-w-0 flex-1 items-center gap-4 max-md:flex-col max-md:items-stretch max-md:gap-0.5">
                    <span className="flex min-w-0 flex-1 items-center gap-1.5 max-md:flex-none">
                      <span className="truncate text-[13.5px] font-medium max-md:text-[16px]">{e.title}</span>
                      <EventMarks event={e} />
                    </span>
                    {place && (
                      <span className="flex w-[34%] min-w-0 shrink-0 items-center gap-1.5 text-[12.5px] text-ink-2 max-md:w-auto max-md:text-[13.5px] max-md:text-ink-3">
                        {visio && <Video className="size-3.5 shrink-0" strokeWidth={2} aria-hidden />}
                        <span className="truncate">{place}</span>
                      </span>
                    )}
                    {!place && <span className="w-[34%] shrink-0 max-md:hidden" />}
                  </span>
                  <span className="w-[120px] shrink-0 truncate text-right text-[12px] text-ink-3 max-xl:hidden">{calendar?.name}</span>
                </button>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}
