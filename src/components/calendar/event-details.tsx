"use client";

import { ArrowUpRight, Copy, Mail, MapPin, Pencil, Phone, Repeat, Text, Trash2, UserRound, Video, X } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { bookingNotes, dayTitle, linkParts, placeLabel, splitRoom, startDay, timeLabel } from "@/lib/calendar";
import { useApp } from "@/lib/store";
import type { CalendarEvent, CalendarInfo } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Button, IconButton, Modal } from "../ui";
import { removeEvent, repeatLabel } from "./actions";
import { Popover, type Point } from "./parts";

/** A text with its http(s) links as links (React nodes: nothing of the event is ever read as HTML). */
function Linked({ text }: { text: string }) {
  return (
    <>
      {linkParts(text).map((p, i) =>
        p.href ? (
          <a key={i} href={p.href} target="_blank" rel="noreferrer" className="break-all text-accent underline decoration-accent/30 underline-offset-2 hover:decoration-accent">
            {p.text}
          </a>
        ) : (
          p.text
        ),
      )}
    </>
  );
}

/**
 * The notes of an event. On a computer long notes scroll in their own height, and their edges fade
 * to say there is more (only then: short notes are not dimmed); on a phone the sheet itself scrolls.
 */
function Notes({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [more, setMore] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setMore(el.scrollHeight > el.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [text]);
  return (
    <p ref={ref} className={cn("scroll-thin max-h-[28vh] min-w-0 flex-1 overflow-y-auto text-[13px] leading-relaxed break-words whitespace-pre-wrap max-md:max-h-none max-md:overflow-visible max-md:text-[15px]", more && "fade-y -my-2.5 pt-2.5 pb-[18px]")}>
      <Linked text={text} />
    </p>
  );
}

type Props = {
  event: CalendarEvent;
  calendar: CalendarInfo | undefined;
  alfredUrl: string;
  /** Calls are plugged in: the room of an event opens in Lamio's call screen. */
  video: boolean;
  /** Lamio may write and the event's calendar too. */
  editable: boolean;
  onClose: () => void;
  onEdit: () => void;
  /** The event (or its occurrence) was deleted. */
  onDeleted: () => void;
};

/**
 * The details of an event: next to the event that was clicked on a computer (`from`, and `point`
 * where on it; null puts them in the middle of the window), a sheet from the bottom on a phone.
 */
export function EventDetails({ phone, from, point, ...props }: Props & { phone: boolean; from: HTMLElement | null; point?: Point | null }) {
  if (phone) {
    return (
      <Modal title={props.event.title} onClose={props.onClose}>
        <Details {...props} sheet />
      </Modal>
    );
  }
  return (
    <Popover from={from} point={point} label={props.event.title} onClose={props.onClose} className="w-[348px] p-4">
      <Details {...props} />
    </Popover>
  );
}

function Details({ event, calendar, alfredUrl, video, editable, onClose, onEdit, onDeleted, sheet }: Props & { sheet?: boolean }) {
  const { joinCall } = useApp();
  const [joining, setJoining] = useState(false);
  /** Deleting asks a second click: nothing in Lamio can bring the event back. */
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const { location, description: text, room } = splitRoom(event, alfredUrl);
  const booking = event.booking;
  // The block "Rendez-vous" names the person: the notes do not say it a second time.
  const description = bookingNotes(text, booking);
  // The person who booked waits in Alfred's waiting room, and only Alfred's account lets them in.
  const joinable = !!room && !booking?.videoUrl;

  const join = async () => {
    if (!room) return;
    setJoining(true);
    const joined = await joinCall({ slug: room.slug, title: event.title, video: true }, { eventAt: event.start });
    setJoining(false);
    if (joined) onClose();
  };

  const copy = async () => {
    if (!room) return;
    try {
      await navigator.clipboard.writeText(room.url);
      toast.success("Lien copié");
    } catch {
      toast.error("Impossible de copier le lien");
    }
  };

  const remove = async (scope: "this" | "all") => {
    setBusy(true);
    try {
      await removeEvent(event, scope);
      onDeleted();
    } catch (err) {
      toast.error((err as Error).message);
      setBusy(false);
    }
  };

  const row = "flex items-start gap-2.5 text-ink-2 [&>svg]:mt-[3px] [&>svg]:size-3.5 [&>svg]:shrink-0 [&>svg]:text-ink-3";
  // On a phone the e-mail and the number are things one touches: a row of 44 px each.
  const phoneRow = "max-md:items-center max-md:[&>svg]:mt-0";
  const phoneLink = "max-md:flex max-md:min-h-11 max-md:flex-1 max-md:items-center";

  return (
    <div className={cn("flex flex-col gap-2.5 text-[13.5px]", sheet && "gap-3 text-[15px]")}>
      <div className="flex items-center gap-2 text-[12.5px] text-ink-2 max-md:text-[14px]">
        <span className="size-2.5 shrink-0 rounded-full" style={{ background: calendar?.color ?? "var(--accent)" }} />
        <span className="min-w-0 truncate">{calendar?.name ?? "Calendrier"}</span>
        {calendar?.readOnly && <span className="shrink-0 text-ink-3">· lecture seule</span>}
        {!sheet && (
          <IconButton label="Fermer" size="sm" onClick={onClose} className="-my-1 -mr-1.5 ml-auto">
            <X className="size-4" />
          </IconButton>
        )}
      </div>
      {!sheet && <h2 className="font-display text-[23px] leading-[1.1] tracking-[-0.01em] break-words">{event.title}</h2>}
      <p className="first-letter:uppercase">
        {dayTitle(startDay(event))}
        <span className="text-ink-2"> · {timeLabel(event)}</span>
      </p>
      {event.recurring && (
        <p className={row}>
          <Repeat />
          {repeatLabel(event.repeat)}
        </p>
      )}
      {location && (
        <p className={row}>
          <MapPin />
          <span className="min-w-0 break-words">
            {/^https?:\/\/\S+$/.test(location.trim()) ? (
              <a href={location.trim()} target="_blank" rel="noreferrer" className="text-accent underline decoration-accent/30 underline-offset-2 hover:decoration-accent">
                {placeLabel(location)}
              </a>
            ) : (
              <Linked text={location} />
            )}
          </span>
        </p>
      )}

      {joinable && video && (
        <div className="mt-1 flex items-center gap-1.5">
          <Button variant="primary" onClick={() => void join()} disabled={joining} className="flex-1 max-md:h-12 max-md:rounded-xl max-md:text-[16px]">
            <Video className="size-4 max-md:size-5" />
            {joining ? "Connexion…" : "Rejoindre la visio"}
          </Button>
          <IconButton label="Copier le lien" onClick={() => void copy()} className="size-9 border border-line-strong bg-surface text-ink-2 shadow-soft max-md:size-12 max-md:rounded-xl">
            <Copy className="size-4" />
          </IconButton>
        </div>
      )}
      {joinable && !video && (
        <a href={room.url} target="_blank" rel="noreferrer" className="flex items-center gap-2 self-start font-medium text-accent hover:underline">
          <Video className="size-4" />
          Ouvrir la visio
          <ArrowUpRight className="size-3.5" />
        </a>
      )}

      {booking && (
        <div className="mt-1 flex flex-col gap-1.5 rounded-xl border border-line bg-surface-2 p-3 max-md:gap-0 max-md:pb-3.5">
          <p className="text-[11px] font-semibold tracking-[0.06em] text-ink-3 uppercase">Rendez-vous · {booking.typeName}</p>
          {booking.name && (
            <p className={cn(row, phoneRow, "font-medium text-ink max-md:min-h-10")}>
              <UserRound />
              {booking.name}
            </p>
          )}
          {booking.email && (
            <p className={cn(row, phoneRow)}>
              <Mail />
              <a href={`mailto:${booking.email}`} className={cn("min-w-0 break-all hover:text-ink hover:underline", phoneLink)}>
                {booking.email}
              </a>
            </p>
          )}
          {booking.phone && (
            <p className={cn(row, phoneRow)}>
              <Phone />
              <a href={`tel:${booking.phone.replace(/\s+/g, "")}`} className={cn("tabular hover:text-ink hover:underline", phoneLink)}>
                {booking.phone}
              </a>
            </p>
          )}
          {booking.videoUrl && (
            <a href={booking.videoUrl} target="_blank" rel="noreferrer" className="press mt-1.5 flex h-9 items-center max-md:mt-2 justify-center gap-1.5 rounded-lg border border-line-strong bg-surface px-3 text-[13.5px] font-medium shadow-soft hover:border-ink/20 max-md:h-12 max-md:rounded-xl max-md:text-[16px]">
              <Video className="size-4" />
              Ouvrir la visio dans Alfred
              <ArrowUpRight className="size-3.5 text-ink-3" />
            </a>
          )}
        </div>
      )}

      {description.trim() && (
        <div className={cn(row, "mt-0.5")}>
          <Text />
          <Notes text={description.trim()} />
        </div>
      )}

      <div className={cn("mt-2 flex flex-wrap items-center gap-2 border-t border-line pt-3", sheet && "mt-3 pt-4")}>
        {confirming ? (
          <>
            <p className="basis-full text-[13px] text-ink-2 max-md:text-[15px]">{event.recurring ? "Supprimer seulement cette occurrence, ou toute la série ?" : "Supprimer cet événement ? Il ne pourra pas être récupéré ici."}</p>
            <span className="flex-1" />
            <Button size={sheet ? "md" : "sm"} variant="ghost" onClick={() => setConfirming(false)} disabled={busy} className="max-md:h-11 max-md:text-[15px]">
              Annuler
            </Button>
            {event.recurring ? (
              <>
                <Button size={sheet ? "md" : "sm"} variant="danger" onClick={() => void remove("this")} disabled={busy} className="max-md:h-11 max-md:text-[15px]">
                  Cette occurrence
                </Button>
                <Button size={sheet ? "md" : "sm"} variant="danger" onClick={() => void remove("all")} disabled={busy} className="max-md:h-11 max-md:text-[15px]">
                  Toute la série
                </Button>
              </>
            ) : (
              <Button size={sheet ? "md" : "sm"} variant="danger" onClick={() => void remove("all")} disabled={busy} autoFocus className="max-md:h-11 max-md:text-[15px]">
                <Trash2 className="size-3.5" />
                Supprimer
              </Button>
            )}
          </>
        ) : (
          <>
            {alfredUrl && (
              <a href={alfredUrl} target="_blank" rel="noreferrer" className="flex items-center gap-1 rounded-md text-[12.5px] font-medium text-ink-3 hover:text-ink max-md:h-11 max-md:text-[14px]">
                Alfred
                <ArrowUpRight className="size-3.5" />
              </a>
            )}
            <span className="flex-1" />
            {editable && (
              <>
                <Button size={sheet ? "md" : "sm"} variant="ghost" onClick={() => setConfirming(true)} className="!text-danger hover:!bg-danger/[0.07] max-md:h-11 max-md:text-[15px]">
                  <Trash2 className="size-3.5" />
                  Supprimer
                </Button>
                <Button size={sheet ? "md" : "sm"} variant="secondary" onClick={onEdit} className="max-md:h-11 max-md:text-[15px]">
                  <Pencil className="size-3.5" />
                  Modifier
                </Button>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
