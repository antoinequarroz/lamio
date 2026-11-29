"use client";

import { Check, Repeat, UserRound, Video } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { placeLabel, splitRoom } from "@/lib/calendar";
import type { CalendarEvent, CalendarInfo } from "@/lib/types";
import { cn } from "@/lib/utils";

/** What the views share: the colour of an event, its small signs, the popover, the list of calendars. */

export type CalendarLookup = Map<string, CalendarInfo>;

/** A place on screen: where the mouse was when it clicked. */
export type Point = { x: number; y: number };

/** Where a click was made, for what opens next to it. Null for a click made with the keyboard: it has no place. */
export const pointOf = (e: React.MouseEvent): Point | null => (e.detail > 0 ? { x: e.clientX, y: e.clientY } : null);

/** Opens the details of an event; `from` is what was clicked (the details open next to it), `at` where on it. */
export type OpenEvent = (event: CalendarEvent, from?: HTMLElement | null, at?: Point | null) => void;

/** The colour of an event: its calendar's (the accent when the calendar is unknown). */
export const colorOf = (calendars: CalendarLookup, e: CalendarEvent) => calendars.get(e.calendarId)?.color ?? "var(--accent)";

/** Sets --c, the colour the classes of calendar.css and the bars read. */
export const tinted = (color: string) => ({ "--c": color }) as React.CSSProperties;

/** What a block says about where: the place in a few words, never the room link ("Visio" says it). */
export function whereOf(e: CalendarEvent, alfredUrl: string) {
  const { location, room } = splitRoom(e, alfredUrl);
  const visio = !!room || !!e.booking?.videoUrl;
  return { place: placeLabel(location) || (visio ? "Visio" : ""), visio };
}

/**
 * On a phone, a control drawn smaller than a finger still answers on 44 px: an invisible margin of
 * 4 px around it (the control must not be positioned by itself).
 */
export const REACH = "max-md:relative max-md:before:absolute max-md:before:-inset-1";

const PHONE = "(max-width: 767px)";

/** The phone layout (below 768 px, like the `max-md:` classes), followed when the window is resized. */
export function useIsPhone() {
  const [phone, setPhone] = useState(() => typeof window !== "undefined" && window.matchMedia(PHONE).matches);
  useEffect(() => {
    const query = window.matchMedia(PHONE);
    const onChange = () => setPhone(query.matches);
    onChange();
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  return phone;
}

/** The current time, refreshed every minute: the line of "now", what is over. */
export function useNow() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const tick = () => setNow(new Date());
    const timer = setInterval(tick, 60_000);
    // A laptop that wakes up: the timer was asleep too.
    const onVisible = () => !document.hidden && tick();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  return now;
}

/** The small signs of an event: a series, an appointment taken online, a video room. */
export function EventMarks({ event, visio, className }: { event: CalendarEvent; visio?: boolean; className?: string }) {
  if (!event.recurring && !event.booking && !visio) return null;
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1 text-ink-3 [&_svg]:size-3", className)} aria-hidden>
      {visio && <Video strokeWidth={2.2} />}
      {event.booking && <UserRound strokeWidth={2.2} />}
      {event.recurring && <Repeat strokeWidth={2.2} />}
    </span>
  );
}

const MARGIN = 12;
const GAP = 8;
/** An anchor wider than this (a block of the day view, a row of the list) is too long to sit beside: the popover goes where the mouse clicked on it. */
const WIDE = 420;
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * A press outside a popover closes it. The same press must not also do what it would on the page
 * behind: an empty spot of a grid would make a new event (the grids ask `dismissing()` before they
 * create), and the button or the event that had opened the popover would open it again (they ask
 * `closing(themselves)`). Set from that press to the click that ends it.
 */
let dismissed: { trigger: HTMLElement | null } | null = null;
export const dismissing = () => !!dismissed;
export const closing = (el: HTMLElement | null | undefined) => !!el && dismissed?.trigger === el;
function dismiss(trigger: HTMLElement | null) {
  const mine = (dismissed = { trigger });
  const clear = () => {
    if (dismissed === mine) dismissed = null;
    window.removeEventListener("click", after, true);
    window.removeEventListener("pointerdown", clear, true);
  };
  // After the click has reached everything; or at the next press, when no click came (a finger that scrolled).
  const after = () => window.setTimeout(clear);
  window.addEventListener("click", after, true);
  window.addEventListener("pointerdown", clear, true);
}

/**
 * A small window next to what was clicked (`from`; null puts it in the middle). It stays inside the
 * window: to the right of its anchor when there is room, else to the left, else under or over it
 * (`under`: a menu, it opens under its button, their right edges aligned). On a long anchor it
 * opens where the mouse clicked (`point`). It follows its anchor when the page behind scrolls by
 * itself; a press outside, Escape, or the person scrolling something else closes it. The focus goes
 * in, stays in while it is open, and returns to `from` when it closes.
 */
export function Popover({ from, point, label, onClose, under, className, children }: { from: HTMLElement | null; point?: Point | null; label: string; onClose: () => void; under?: boolean; className?: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const close = useRef(onClose);
  close.current = onClose;
  /** Where the anchor was when the popover opened, and where it was last seen (it can leave the page). */
  const first = useRef<DOMRect | null>(null);
  const last = useRef<DOMRect | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    first.current = last.current = null;
    const place = () => {
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      const W = window.innerWidth;
      const H = window.innerHeight;
      const inside = (v: number, size: number, room: number) => Math.max(MARGIN, Math.min(v, room - MARGIN - size));
      if (from?.isConnected) last.current = from.getBoundingClientRect();
      const rect = last.current;
      if (!rect) return setAt({ left: inside((W - w) / 2, w, W), top: inside((H - h) / 2, h, H) });
      first.current ??= rect;
      if (under) return setAt({ left: inside(rect.right - w, w, W), top: inside(rect.bottom + GAP, h, H) });
      let anchor = rect;
      if (rect.width > WIDE) {
        // The click, moved by as much as the anchor has since; near the start of the anchor for a keyboard.
        const x = point ? point.x + rect.left - first.current.left : rect.left + 36;
        const y = point ? point.y + rect.top - first.current.top : rect.top + Math.min(rect.height, 32) / 2;
        // A row keeps showing whole, the popover hangs under it; a tall block has it beside the mouse.
        if (rect.height <= 72) {
          const below = rect.bottom + GAP + h <= H - MARGIN || rect.top - GAP - h < MARGIN;
          return setAt({ left: inside(x - 36, w, W), top: inside(below ? rect.bottom + GAP : rect.top - GAP - h, h, H) });
        }
        anchor = new DOMRect(x - 10, y - 14, 20, 28);
      }
      if (anchor.right + GAP + w <= W - MARGIN) return setAt({ left: anchor.right + GAP, top: inside(anchor.top - 6, h, H) });
      if (anchor.left - GAP - w >= MARGIN) return setAt({ left: anchor.left - GAP - w, top: inside(anchor.top - 6, h, H) });
      const below = anchor.bottom + GAP + h <= H - MARGIN || anchor.top - GAP - h < MARGIN;
      setAt({ left: inside(anchor.left + anchor.width / 2 - w / 2, w, W), top: inside(below ? anchor.bottom + GAP : anchor.top - GAP - h, h, H) });
    };
    place();
    // Its content can grow (the confirmation of a delete): it is placed again.
    const observer = new ResizeObserver(place);
    observer.observe(el);
    window.addEventListener("resize", place);
    // A grid that scrolls by itself (it opens on the current hour, a link brings its event into view) takes its popover along.
    window.addEventListener("scroll", place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [from, point, under]);

  useEffect(() => {
    const outside = (e: Event) => !ref.current?.contains(e.target as Node);
    const onDown = (e: PointerEvent) => {
      if (!outside(e)) return;
      dismiss(from?.contains(e.target as Node) ? from : null);
      close.current();
    };
    // The person scrolls what is behind: the popover would hide it, or be left behind.
    const onScroll = (e: Event) => outside(e) && close.current();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        return close.current();
      }
      const el = ref.current;
      if (e.key !== "Tab" || !el) return;
      // Tab turns inside: the page behind is not where the keyboard is.
      const stops = [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => x.getClientRects().length);
      const active = document.activeElement;
      const edge = e.shiftKey ? stops[0] : stops[stops.length - 1];
      if (stops.length && el.contains(active) && active !== edge && !(e.shiftKey && active === el)) return;
      e.preventDefault();
      (e.shiftKey ? stops[stops.length - 1] : stops[0])?.focus();
    };
    // Before anything under the pointer hears the press: a grid must know its press closed a popover.
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("wheel", onScroll, { capture: true, passive: true });
    window.addEventListener("touchmove", onScroll, { capture: true, passive: true });
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("wheel", onScroll, true);
      window.removeEventListener("touchmove", onScroll, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [from]);

  // What opened it shows as open for as long as it is.
  useEffect(() => {
    if (!from) return;
    from.setAttribute("data-open", "");
    from.setAttribute("aria-expanded", "true");
    return () => {
      from.removeAttribute("data-open");
      from.removeAttribute("aria-expanded");
    };
  }, [from]);

  // Once it is placed (it cannot take the focus before: it is still hidden).
  const placed = !!at;
  useEffect(() => {
    if (!placed) return;
    ref.current?.focus({ preventScroll: true });
    return () => {
      // Back to what opened it, unless something took the focus meanwhile (the form that "Modifier" opens).
      if (from?.isConnected && (!document.activeElement || document.activeElement === document.body)) from.focus({ preventScroll: true });
    };
  }, [placed, from]);

  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label={label}
      tabIndex={-1}
      data-popover
      className={cn("pop-in scroll-thin fixed z-40 max-h-[calc(100dvh-24px)] overflow-y-auto rounded-2xl border border-line-strong bg-surface shadow-pop outline-none!", className)}
      style={at ? { left: at.left, top: at.top } : { left: 0, top: 0, visibility: "hidden" }}
    >
      {children}
    </div>,
    document.body,
  );
}

/** One row per calendar: a round checkbox of its colour, its name, "lecture" when it cannot be written. */
export function CalendarChecks({ calendars, hidden, onToggle, className }: { calendars: CalendarInfo[]; hidden: Set<string>; onToggle: (id: string) => void; className?: string }) {
  return (
    <div className={cn("flex flex-col", className)}>
      {calendars.map((c) => {
        const on = !hidden.has(c.id);
        return (
          <label key={c.id} className="flex min-w-0 cursor-pointer items-center gap-2.5 rounded-lg px-2 py-[5px] text-[13px] hover:bg-ink/[0.045] max-md:gap-3 max-md:px-1 max-md:py-3 max-md:text-[16px]">
            <input type="checkbox" className="peer sr-only" checked={on} onChange={() => onToggle(c.id)} />
            <span className="flex size-4 shrink-0 items-center justify-center rounded-full border-[1.5px] transition-colors duration-150 peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--ring)] max-md:size-[22px]" style={{ borderColor: c.color, background: on ? c.color : "transparent" }} aria-hidden>
              {on && <Check className="size-2.5 text-white max-md:size-3.5" strokeWidth={3.5} />}
            </span>
            <span className={cn("min-w-0 flex-1 truncate", !on && "text-ink-3")}>{c.name}</span>
            {c.readOnly && <span className="shrink-0 text-[11px] text-ink-3 max-md:text-[13px]">lecture</span>}
          </label>
        );
      })}
    </div>
  );
}
