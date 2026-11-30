"use client";

import dynamic from "next/dynamic";
import { Phone, PhoneCall, Video } from "lucide-react";
import { Component, useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { NO_CALL_SCREEN, useApp } from "@/lib/store";
import type { CallInfo, CallStatus } from "@/lib/types";
import { api, cn } from "@/lib/utils";
import { CallRinger } from "./call/incoming";
import { unlockSound } from "./call/ring";
import { cardView, ringsIn } from "./call/rules";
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
 * The call screen may break: its chunk did not load after all (Lamio was updated since this page was
 * opened), or something in it throws. Without this the whole app would be replaced by an error page.
 */
class CallBoundary extends Component<{ onError: () => void; children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.onError();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/**
 * Calls, everywhere in the app: the call I am in (Lamio's own call screen, large or reduced to a
 * corner) and the calls that ring for me.
 */
export function CallWindow() {
  const { call, leaveCall } = useApp();
  const slug = call?.slug;
  /** The call whose screen was there at some point. */
  const shown = useRef<string | undefined>(undefined);
  const onMounted = useCallback(() => void (shown.current = slug), [slug]);
  const failed = () => {
    if (!call) return;
    // My call rings people and its screen never opened: nobody must be rung into it. A screen that
    // breaks later says nothing to the server: people may be talking in the call, which goes on.
    if (call.rings.length && shown.current !== call.slug) api(`/api/calls/${encodeURIComponent(call.slug)}/cancel`, { method: "POST" }).catch(() => {});
    leaveCall();
    toast.error(NO_CALL_SCREEN);
  };
  return (
    <>
      <CallRinger />
      {call && (
        <CallBoundary key={call.slug} onError={failed}>
          <CallRoom call={call} onLeave={leaveCall} onMounted={onMounted} />
        </CallBoundary>
      )}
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

/**
 * The card of a call in a conversation: audio or video, whether it is on, "Rejoindre" or "Rappeler".
 * While its state is not known (not read yet, or the reading failed) it says nothing and offers
 * nothing (see cardView).
 */
export function CallCard({ call, createdAt, conversationId, mine }: { call: CallInfo; createdAt: string; conversationId: string; mine?: boolean }) {
  const { joinCall, startCall, call: open, calls, listen, conversations } = useApp();
  const recent = Date.now() - Date.parse(createdAt) < LIVE_FOR_MS;
  const [status, setStatus] = useState<CallStatus | null>(recent ? null : { status: "ended", live: null });
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const here = open?.slug === call.slug;
  const video = call.video !== false;

  const young = now - Date.parse(createdAt) < RANG_MS;
  const view = cardView(status, young, here);
  const on = view === "here" || view === "on";
  const over = view === "over";

  useEffect(() => {
    if (!recent) return;
    let stop = false;
    const read = () => {
      setNow(Date.now());
      if (!document.hidden) api<CallStatus>(`/api/calls/${encodeURIComponent(call.slug)}`).then((s) => !stop && setStatus(s), () => undefined);
    };
    read();
    const timer = setInterval(read, over ? QUIET_MS : STATUS_MS);
    // Nothing is read while the page is hidden: back on it, what the card says may be minutes old.
    document.addEventListener("visibilitychange", read);
    // Nor heard while the live events were cut: the caller may have hung up meanwhile (a call that is over has nothing left to hear).
    const unlisten = listen((event) => event.type === "resync" && !over && read());
    return () => {
      stop = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", read);
      unlisten();
    };
  }, [call.slug, recent, over, here, listen]);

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

  // "Sonnerie…" only where a call rings: in a public channel, or a large private one, it is just open.
  const rings = ringsIn(conversations.find((c) => c.id === conversationId));
  const label =
    here ? "Tu es dans l'appel"
    : view === "unknown" ? "…"
    : over ? (mine ? "Terminé" : "Appel terminé")
    : status?.live ? `En cours · ${status.live} ${status.live > 1 ? "personnes" : "personne"}`
    : young && rings ? "Sonnerie…"
    : "Appel ouvert";
  // The card cannot tell a call I missed from one I talked in: a call that is over is a plain phone.
  const Icon = !on ? Phone : video ? Video : PhoneCall;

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
        over &&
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
