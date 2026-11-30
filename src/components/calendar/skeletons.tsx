"use client";

import type { CalendarView } from "@/lib/calendar";
import { cn } from "@/lib/utils";
import { Skeleton } from "../ui";

/** Where the placeholder blocks sit in a column of the time grid: [top, height] in percent. */
const BLOCKS: [number, number][][] = [
  [[14, 12], [48, 18]],
  [[22, 20]],
  [[10, 10], [34, 14], [66, 12]],
  [[40, 22]],
  [[16, 14], [58, 16]],
  [[30, 12]],
  [[52, 20]],
];

/** The first load: the shape of the view that is coming, so that nothing jumps when it arrives. */
export function CalendarSkeleton({ view, phone }: { view: CalendarView; phone?: boolean }) {
  if (view === "list" || (phone && view === "month")) {
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-hidden px-5 pt-4 max-md:px-3" aria-hidden>
        {/* Under the month of a phone there is one day only. */}
        {(view === "month" ? [3] : [3, 2, 3]).map((rows, g) => (
          <div key={g} className="flex flex-col gap-3">
            <Skeleton className="h-6 w-44 !rounded-full" />
            {Array.from({ length: rows }, (_, i) => (
              <div key={i} className="flex items-center gap-3 px-3 max-md:h-[46px]">
                <Skeleton className="h-3.5 w-[84px] max-md:w-[46px]" />
                <Skeleton className="h-8 w-[3px] max-md:h-10" />
                <Skeleton className="h-3.5" style={{ width: `${[38, 52, 30, 46][(g + i) % 4]}%` }} />
              </div>
            ))}
          </div>
        ))}
      </div>
    );
  }
  if (view === "month") {
    return (
      <div className="grid min-h-0 flex-1 grid-cols-7 grid-rows-6 pl-8" aria-hidden>
        {Array.from({ length: 42 }, (_, i) => (
          <div key={i} className={cn("flex flex-col gap-1.5 border-l border-line p-1.5", i >= 7 && "border-t")}>
            <Skeleton className="size-5 !rounded-full" />
            {i % 3 !== 1 && <Skeleton className="h-3.5" style={{ width: `${[70, 88, 56][i % 3]}%` }} />}
            {i % 4 === 0 && <Skeleton className="h-3.5 w-1/2" />}
          </div>
        ))}
      </div>
    );
  }
  const columns = view === "day" ? 1 : 7;
  return (
    <div className="flex min-h-0 flex-1 flex-col" aria-hidden>
      {!phone && (
        <div className="flex shrink-0 border-b border-line">
          <div className="w-14 shrink-0" />
          <div className="grid flex-1" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
            {Array.from({ length: columns }, (_, i) => (
              <div key={i} className="flex h-[45px] items-center gap-2 border-l border-line px-2.5">
                <Skeleton className="h-3 w-7" />
                <Skeleton className="size-6 !rounded-full" />
              </div>
            ))}
          </div>
        </div>
      )}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="flex w-14 shrink-0 flex-col items-end gap-[35px] pt-10 pr-2 max-md:w-12">
          {Array.from({ length: 14 }, (_, i) => (
            <Skeleton key={i} className="h-2.5 w-7" />
          ))}
        </div>
        <div className="grid flex-1" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
          {Array.from({ length: columns }, (_, i) => (
            <div key={i} className="relative border-l border-line">
              {BLOCKS[i % BLOCKS.length].map(([top, height]) => (
                <Skeleton key={top} className="absolute right-2.5 left-0.5 !rounded-[7px]" style={{ top: `${top}%`, height: `${height}%` }} />
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
