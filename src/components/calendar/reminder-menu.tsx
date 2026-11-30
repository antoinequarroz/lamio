"use client";

import { Bell, BellOff, Check } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { setNotifications, useNotificationState } from "@/lib/notifications";
import type { ReminderPrefs } from "@/lib/types";
import { api, cn } from "@/lib/utils";
import { Button, IconButton, Modal, Skeleton, Switch } from "../ui";

const ENDPOINT = "/api/calendar/reminders";

/** The delays the server knows (LEADS in server/reminders.ts), as the menu says them. */
const LEADS: { value: number | null; label: string }[] = [
  { value: null, label: "Jamais" },
  { value: 0, label: "À l'heure" },
  { value: 5, label: "5 min avant" },
  { value: 10, label: "10 min avant" },
  { value: 15, label: "15 min avant" },
  { value: 30, label: "30 min avant" },
  { value: 60, label: "1 h avant" },
  { value: 120, label: "2 h avant" },
  { value: 1440, label: "La veille" },
];

type Calendar = { id: string; name: string; color: string };
type Loaded = { prefs: ReminderPrefs; calendars: Calendar[] };

const PHONE = "(max-width: 767px)";

/** The popover's width, in pixels (w-[272px] below). */
const WIDTH = 272;

/** What the popover must stay inside: the nearest box that cuts what leaves it (the page's rounded card), or the window. */
function frameOf(el: HTMLElement): DOMRect {
  for (let parent = el.parentElement; parent; parent = parent.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(parent);
    if (overflowX !== "visible" || overflowY !== "visible") return parent.getBoundingClientRect();
  }
  return new DOMRect(0, 0, window.innerWidth, window.innerHeight);
}

/** A phone gets a sheet, a computer a popover under the bell: decided by the width, as the rest of the layout. */
function usePhone() {
  return useSyncExternalStore(
    (fn) => {
      const query = window.matchMedia(PHONE);
      query.addEventListener("change", fn);
      return () => query.removeEventListener("change", fn);
    },
    () => window.matchMedia(PHONE).matches,
    () => false,
  );
}

/**
 * The bell of the Calendrier tab: my reminders (how long before an event, the all-day events, the
 * calendars left out). The choices are kept by the server, so they follow me from the Mac to the
 * iPhone; each one is saved as soon as it is made.
 */
export function ReminderMenu() {
  const phone = usePhone();
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  /** Where the popover goes, measured when it opens: which side of the bell, and how tall at most. */
  const [place, setPlace] = useState({ left: false, maxHeight: 560 });
  const wrapper = useRef<HTMLDivElement>(null);
  const bell = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  /** What the server holds, to come back to when it refuses a change. */
  const saved = useRef<ReminderPrefs | null>(null);
  /** What the menu shows: the last choice made, saved or on its way. */
  const shown = useRef<ReminderPrefs | null>(null);
  /** How many choices were made: a read that started before the last one does not undo it. */
  const changes = useRef(0);
  const queue = useRef<Promise<void>>(Promise.resolve());

  const show = useCallback((prefs: ReminderPrefs) => {
    shown.current = prefs;
    setData((d) => d && { ...d, prefs });
  }, []);

  const load = useCallback(async () => {
    // The saves on their way land first: read before them, the server would answer the choice they replace.
    let pending: Promise<void> | undefined;
    while (pending !== queue.current) await (pending = queue.current);
    const before = changes.current;
    try {
      const next = await api<Loaded>(ENDPOINT);
      setError("");
      // A choice made while this was on its way wins over what was read before it.
      if (changes.current !== before && shown.current) return setData({ calendars: next.calendars, prefs: shown.current });
      saved.current = shown.current = next.prefs;
      setData(next);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  // Read once for the bell (crossed out when reminders are off), and again each time the menu opens:
  // the choice may have been changed on another device.
  useEffect(() => void load(), [load]);

  /** Shown at once, then saved; if the server refuses, back to what it holds, and I am told. */
  const change = useCallback(
    (patch: Partial<ReminderPrefs>) => {
      if (!shown.current) return;
      const next = { ...shown.current, ...patch };
      show(next);
      changes.current++;
      // One at a time and in order, so the server ends on the last choice. A choice already replaced is not sent.
      queue.current = queue.current.then(async () => {
        try {
          if (shown.current === next) saved.current = await api<ReminderPrefs>(ENDPOINT, { method: "PUT", json: next });
        } catch (err) {
          if (shown.current === next && saved.current) show(saved.current);
          toast.error((err as Error).message || "Le réglage n'a pas pu être enregistré");
        }
      });
    },
    [show],
  );

  const close = useCallback((refocus = false) => {
    setOpen(false);
    if (refocus) bell.current?.focus();
  }, []);

  const toggle = () => {
    if (open) return close();
    if (bell.current) {
      // Opens under the bell, towards the side that has the room, and no taller than what is left under it.
      const box = bell.current.getBoundingClientRect();
      const frame = frameOf(bell.current);
      setPlace({ left: box.right - frame.left < WIDTH + 8, maxHeight: Math.max(240, Math.min(frame.bottom, window.innerHeight) - box.bottom - 18) });
    }
    setOpen(true);
    void load();
  };

  // The popover of a computer closes on a click outside, on Escape, and when the keyboard leaves it.
  const popover = open && !phone;
  useEffect(() => {
    if (!popover) return;
    const onDown = (e: PointerEvent) => !wrapper.current?.contains(e.target as Node) && close();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close(true);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [popover, close]);

  // The keyboard goes into the popover: on the chosen delay, the arrows change it.
  useEffect(() => {
    if (popover) (panel.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]') ?? panel.current)?.focus();
  }, [popover]);

  const off = data?.prefs.lead === null;
  const content = <Choices data={data} error={error} onChange={change} onRetry={() => void load()} />;

  return (
    <div ref={wrapper} className="relative" onBlur={(e) => popover && e.relatedTarget instanceof Node && !e.currentTarget.contains(e.relatedTarget) && close()}>
      <IconButton ref={bell} label="Rappels" aria-haspopup="dialog" aria-expanded={open} onClick={toggle} className={cn(open && "bg-ink/[0.06] text-ink")}>
        {off ? <BellOff className="size-4" /> : <Bell className="size-4" />}
      </IconButton>
      {popover && (
        <div ref={panel} role="dialog" aria-label="Rappels" data-popover tabIndex={-1} style={{ maxHeight: place.maxHeight }} className={cn("pop-in scroll-thin absolute top-[calc(100%+6px)] z-30 w-[272px] overflow-y-auto rounded-xl border border-line-strong bg-surface p-1.5 shadow-pop outline-none", place.left ? "left-0" : "right-0")}>
          {content}
        </div>
      )}
      {open && phone && (
        <Modal title="Rappels" onClose={() => close(true)}>
          <div className="-mx-2.5">{content}</div>
        </Modal>
      )}
    </div>
  );
}

const heading = "px-2.5 pt-2 pb-1 text-[11px] font-semibold tracking-[0.06em] text-ink-3 uppercase max-md:pb-1.5 max-md:text-[12px]";
/** The switches of the popover are a little smaller than those of a settings page; a phone keeps them full size. When "Jamais" dims the section, they are not dimmed twice. */
const switchClass = "disabled:opacity-100 md:origin-right md:scale-[0.84]";
const row = "flex min-h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] max-md:min-h-11 max-md:text-[15px]";

function Choices({ data, error, onChange, onRetry }: { data: Loaded | null; error: string; onChange: (patch: Partial<ReminderPrefs>) => void; onRetry: () => void }) {
  const leadId = useId();
  const calendarsId = useId();
  const device = useNotificationState();

  if (!data) {
    if (error) {
      return (
        <div className="flex flex-col items-start gap-2.5 px-2.5 py-2">
          <p className="text-[13px] leading-snug text-ink-2">{error}</p>
          <Button size="sm" onClick={onRetry}>
            Réessayer
          </Button>
        </div>
      );
    }
    return (
      <div aria-busy aria-label="Chargement des rappels" className="flex flex-col gap-[14px] px-2.5 py-2.5 max-md:gap-5">
        <Skeleton className="h-2.5 w-20" />
        {[52, 44, 60, 64, 58, 40].map((width, i) => (
          <Skeleton key={i} className="h-3" style={{ width: `${width}%` }} />
        ))}
      </div>
    );
  }

  const { prefs, calendars } = data;
  const off = prefs.lead === null;

  // A radio group: the arrows move to the next choice and take it, Tab leaves the group.
  const onArrow = (e: React.KeyboardEvent<HTMLButtonElement>, i: number) => {
    const to = e.key === "ArrowDown" || e.key === "ArrowRight" ? (i + 1) % LEADS.length : e.key === "ArrowUp" || e.key === "ArrowLeft" ? (i + LEADS.length - 1) % LEADS.length : e.key === "Home" ? 0 : e.key === "End" ? LEADS.length - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    onChange({ lead: LEADS[to].value });
    (e.currentTarget.parentElement?.children[to] as HTMLElement | undefined)?.focus();
  };

  return (
    <div className="divide-y divide-line">
      <div className="pb-1.5">
        <p id={leadId} className={heading}>
          Me prévenir
        </p>
        <div role="radiogroup" aria-labelledby={leadId}>
          {LEADS.map((l, i) => {
            const chosen = prefs.lead === l.value;
            return (
              <button key={l.label} type="button" role="radio" aria-checked={chosen} tabIndex={chosen ? 0 : -1} onClick={() => onChange({ lead: l.value })} onKeyDown={(e) => onArrow(e, i)} className={cn(row, "tabular hover:bg-ink/[0.045]", chosen ? "font-medium text-ink" : "text-ink-2 hover:text-ink")}>
                <span className="min-w-0 flex-1 truncate">{l.label}</span>
                {chosen && <Check className="size-4 shrink-0 text-accent" strokeWidth={2.4} />}
              </button>
            );
          })}
        </div>
      </div>

      {/* With "Jamais" nothing is sent: what follows waits, as it was left. */}
      <div className={cn("py-1.5 transition-opacity duration-200", off && "opacity-45")}>
        <label className={cn(row, "py-1.5", !off && "cursor-pointer")}>
          <span className="min-w-0 flex-1">
            <span className="block">Journées entières</span>
            <span className="block text-[11.5px] leading-snug text-ink-3 max-md:text-[13px]">Le matin à 8 h</span>
          </span>
          <Switch checked={prefs.allDay} onChange={(allDay) => onChange({ allDay })} label="Journées entières, le matin à 8 h" disabled={off} className={switchClass} />
        </label>
      </div>

      <div className={cn("py-1.5 transition-opacity duration-200", off && "opacity-45")}>
        <p id={calendarsId} className={heading}>
          Calendriers
        </p>
        {calendars.length === 0 ? (
          <p className="px-2.5 pt-0.5 pb-1.5 text-[12.5px] leading-snug text-ink-3 max-md:text-[14px]">Alfred ne répond pas pour l&apos;instant : ses calendriers reviendront ici.</p>
        ) : (
          <div role="group" aria-labelledby={calendarsId}>
            {calendars.map((c) => {
              const on = !prefs.muted.includes(c.id);
              return (
                <label key={c.id} className={cn(row, !off && "cursor-pointer hover:bg-ink/[0.045]")}>
                  <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: c.color }} />
                  <span className={cn("min-w-0 flex-1 truncate", !on && "text-ink-3")}>{c.name}</span>
                  <Switch checked={on} onChange={(next) => onChange({ muted: next ? prefs.muted.filter((id) => id !== c.id) : [...prefs.muted, c.id] })} label={`Rappels du calendrier ${c.name}`} disabled={off} className={switchClass} />
                </label>
              );
            })}
          </div>
        )}
      </div>

      {/* Where the reminders arrive on this device. The iPhone app has no say here: it gets a push. */}
      {device !== "unsupported" && (
        <div className="px-2.5 pt-2.5 pb-1.5 text-[12px] leading-snug text-ink-3 max-md:text-[13.5px]">
          {device === "on" ? (
            <p>Sur cet appareil : notifications activées.</p>
          ) : device === "blocked" ? (
            <p>Les notifications sont bloquées pour Lamio dans les réglages de l&apos;appareil.</p>
          ) : (
            <button type="button" onClick={() => void setNotifications(true)} className="press -mx-1 rounded-md px-1 py-0.5 text-left font-medium text-accent hover:bg-accent-soft">
              Activer les notifications sur cet appareil
            </button>
          )}
        </div>
      )}
    </div>
  );
}
