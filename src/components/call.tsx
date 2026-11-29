"use client";

import dynamic from "next/dynamic";
import { Phone, PhoneCall, PhoneMissed, Video } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useApp } from "@/lib/store";
import type { CallInfo, CallStatus } from "@/lib/types";
import { api, cn } from "@/lib/utils";
import { CallRinger } from "./call/incoming";
import { unlockSound } from "./call/ring";
import { Button } from "./ui";
import "./call/call.css";

// The call screen brings the video engine's client with it: loaded when a call opens, not with the app.
const CallRoom = dynamic(() => import("./call/room"), {
  ssr: false,
  loading: () => (
    <div className="call-dark fixed inset-3 z-50 flex items-center justify-center rounded-[22px] border border-line-strong bg-bg text-[14px] text-ink-2 max-md:inset-0 max-md:rounded-none">
      Connexion à l&apos;appel…
    </div>
  ),
});

/**
 * Calls, everywhere in the app: the call I am in (Lamio's own call screen, large or reduced to a
 * corner) and the calls that ring for me.
 */
export function CallWindow() {
  const { call, leaveCall } = useApp();
  return (
    <>
      <CallRinger />
      {call && <CallRoom key={call.slug} call={call} onLeave={leaveCall} />}
    </>
  );
}

/** How often a call card asks whether the call is still on: while it is, then now and then. */
const STATUS_MS = 20_000;
const QUIET_MS = 60_000;
/** A call nobody is in is over once it has had the time to ring. */
const RANG_MS = 60_000;
/** A call card older than this stops asking: the room of an instant call lasts 12 hours. */
const LIVE_FOR_MS = 12 * 3_600_000;

/** The card of a call in a conversation: audio or video, whether it is on, "Rejoindre" or "Rappeler". */
export function CallCard({ call, createdAt, conversationId, mine }: { call: CallInfo; createdAt: string; conversationId: string; mine?: boolean }) {
  const { joinCall, startCall, call: open, calls, listen } = useApp();
  const recent = Date.now() - Date.parse(createdAt) < LIVE_FOR_MS;
  const [status, setStatus] = useState<CallStatus | null>(recent ? null : { status: "ended", live: null });
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const here = open?.slug === call.slug;
  const video = call.video !== false;

  const young = now - Date.parse(createdAt) < RANG_MS;
  const roomOpen = status === null || status.status === "open" || status.status === "upcoming";
  // On: someone is in it, or it has just been started (it may still be ringing), or I am in it.
  const on = here || (roomOpen && (status === null || !!status.live || status.live === null || young));

  useEffect(() => {
    if (!recent) return;
    let stop = false;
    const read = () => {
      setNow(Date.now());
      if (!document.hidden) api<CallStatus>(`/api/calls/${encodeURIComponent(call.slug)}`).then((s) => !stop && setStatus(s), () => undefined);
    };
    read();
    const timer = setInterval(read, on ? STATUS_MS : QUIET_MS);
    return () => {
      stop = true;
      clearInterval(timer);
    };
  }, [call.slug, recent, on, here]);

  // I have just left this call: the room takes a moment to notice, so its card looks again shortly
  // after (else it would count me in until the next round).
  const wasHere = useRef(here);
  useEffect(() => {
    const left = wasHere.current && !here;
    wasHere.current = here;
    if (!left) return;
    const read = () => api<CallStatus>(`/api/calls/${encodeURIComponent(call.slug)}`).then(setStatus, () => undefined);
    const timers = [setTimeout(read, 1500), setTimeout(read, 5000)];
    return () => timers.forEach(clearTimeout);
  }, [here, call.slug]);

  // The caller hung up while it rang: over at once, without waiting for the next look at the room.
  useEffect(
    () =>
      listen((event) => {
        if (event.type === "call" && event.slug === call.slug && event.action === "cancelled") setStatus({ status: "ended", live: 0 });
      }),
    [listen, call.slug],
  );

  const label = here ? "Tu es dans l'appel" : !on ? (mine ? "Terminé" : "Appel terminé") : status?.live ? `En cours · ${status.live} ${status.live > 1 ? "personnes" : "personne"}` : young ? "Sonnerie…" : "Appel ouvert";
  const Icon = !on ? (mine ? Phone : PhoneMissed) : video ? Video : PhoneCall;

  return (
    <div className={cn("mt-1 mb-1 flex max-w-[420px] items-center gap-3 rounded-2xl border p-3 shadow-card", on ? "border-accent/25 bg-[color-mix(in_oklab,var(--accent)_6%,var(--surface))]" : "border-line bg-surface")}>
      <span className={cn("relative flex size-10 shrink-0 items-center justify-center rounded-full", on ? "bg-accent text-accent-ink" : "bg-ink/[0.06] text-ink-3")}>
        <Icon className="size-[18px]" strokeWidth={2.2} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13.5px] font-medium">{video ? "Appel vidéo" : "Appel audio"}</p>
        <p className={cn("flex items-center gap-1.5 text-[12px]", on && (status?.live || here) ? "text-ok" : "text-ink-3")}>
          {on && (!!status?.live || here) && <span className="size-1.5 animate-pulse rounded-full bg-ok" />}
          {label}
        </p>
      </div>
      {on ? (
        <Button
          size="sm"
          variant={here ? "secondary" : "primary"}
          disabled={busy || here || !!open}
          onClick={async (e) => {
            e.stopPropagation();
            unlockSound();
            setBusy(true);
            await joinCall(call, { conversationId });
            setBusy(false);
          }}
        >
          {here ? "En cours" : "Rejoindre"}
        </Button>
      ) : (
        calls && (
          <Button
            size="sm"
            disabled={busy || !!open}
            onClick={async (e) => {
              e.stopPropagation();
              unlockSound();
              setBusy(true);
              await startCall(conversationId, video);
              setBusy(false);
            }}
          >
            Rappeler
          </Button>
        )
      )}
    </div>
  );
}

/** In a conversation's header: start an audio call or a video call there, and enter it. */
export function CallButton({ conversationId }: { conversationId: string }) {
  const { calls, startCall, call } = useApp();
  const [busy, setBusy] = useState<"audio" | "video" | null>(null);
  if (!calls) return null;
  const start = async (video: boolean) => {
    unlockSound();
    setBusy(video ? "video" : "audio");
    await startCall(conversationId, video);
    setBusy(null);
  };
  const button = "press flex h-8 w-9 items-center justify-center text-ink-2 outline-none hover:bg-ink/[0.05] hover:text-ink focus-visible:bg-ink/[0.07] disabled:pointer-events-none disabled:opacity-40 max-md:h-10 max-md:w-10 max-md:text-accent";
  return (
    <div role="group" aria-label="Appeler" className="flex shrink-0 overflow-hidden rounded-lg border border-line-strong bg-surface shadow-card max-md:rounded-full max-md:border-0 max-md:bg-transparent max-md:shadow-none">
      <button type="button" className={button} disabled={!!busy || !!call} onClick={() => void start(false)} aria-label="Appel audio" title="Appel audio">
        <Phone className={cn("size-[15px] max-md:size-[21px]", busy === "audio" && "animate-pulse")} strokeWidth={2.1} />
      </button>
      <span className="w-px bg-line-strong max-md:hidden" aria-hidden />
      <button type="button" className={button} disabled={!!busy || !!call} onClick={() => void start(true)} aria-label="Appel vidéo" title="Appel vidéo">
        <Video className={cn("size-4 max-md:size-[23px]", busy === "video" && "animate-pulse")} strokeWidth={2.1} />
      </button>
    </div>
  );
}
