"use client";

import { ConnectionState, DisconnectReason, facingModeFromLocalTrack, Room, RoomEvent, supportsAudioOutputSelection, Track, type LocalVideoTrack, type Participant } from "livekit-client";
import { Check, ChevronUp, Maximize2, Mic, MicOff, Minimize2, MonitorUp, PhoneOff, Play, SwitchCamera, Users, Video, VideoOff, Volume2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";
import { useApp, type OpenCall } from "@/lib/store";
import type { CallStatus } from "@/lib/types";
import { api, callName, cn, ofName } from "@/lib/utils";
import { Face } from "./face";
import { createRoom, deviceProblem, entryProblem, flipCamera, newOpening, openDevice, releaseDevices, shareProblem, type Device, type Opening } from "./livekit";
import { cue, startTone } from "./ring";
import { RING_MS } from "./rules";

type Phase = "connecting" | "live" | "reconnecting" | "failed";

/**
 * Why the other person of a direct call is no longer in the room. `left`: they hung up. `lost`:
 * their connection dropped. `mine`: mine did, and they were not there when I came back.
 */
type Away = "left" | "lost" | "mine";
const AWAY: Record<Away, string> = {
  left: "A quitté l'appel.",
  lost: "A perdu la connexion. On l'attend un instant…",
  mine: "N'est plus dans l'appel. On l'attend un instant…",
};
/**
 * How long "A quitté l'appel." stays before the call closes for me too. An app that reconnects from
 * scratch announces itself as a hang-up and needs a moment to be back; not longer, my microphone is
 * open meanwhile.
 */
const LEFT_MS = 4_000;
/** How long someone whose connection dropped is waited for. */
const LOST_MS = 30_000;
/** Someone who is back this soon never left (their app reconnected): no note is played for it. */
const BACK_MS = 1_500;

const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(h ? 2 : 1, "0");
  return `${h ? `${h}:` : ""}${mm}:${String(s % 60).padStart(2, "0")}`;
};

/** A video of a track, kept attached to it. Sound never comes from here (see Sound). */
function Picture({ track, mirror, fit = "cover", className }: { track: Track; mirror?: boolean; fit?: "cover" | "contain"; className?: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  // Shown once it has a picture: a camera takes a moment to start, and a black box meanwhile looks broken.
  const [ready, setReady] = useState(false);
  // A portrait picture (a phone held upright) in a box wider than tall is shown whole, on black:
  // filling the box would keep a third of it, forehead and chin cut off.
  const [whole, setWhole] = useState(false);
  const measure = useCallback(() => {
    const el = ref.current;
    if (el) setWhole(el.videoHeight > el.videoWidth && el.clientWidth > el.clientHeight);
  }, []);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    track.attach(el);
    // Not every browser says when the first picture of a live stream is there: shown anyway after a moment.
    const timer = window.setTimeout(() => setReady(true), 1200);
    // The box changes without the picture changing: the window is resized, the grid gets a column.
    const box = new ResizeObserver(measure);
    box.observe(el);
    return () => {
      window.clearTimeout(timer);
      box.disconnect();
      track.detach(el);
    };
  }, [track, measure]);
  return (
    <video
      ref={ref}
      // No `autoPlay`: the library starts the picture itself, and leaves the attribute out where it
      // would draw a play button over the faces (WebKit in Low Power Mode).
      playsInline
      muted
      onLoadedMetadata={measure}
      onResize={measure}
      onLoadedData={() => setReady(true)}
      onPlaying={() => setReady(true)}
      className={cn("size-full bg-black transition-opacity duration-300", ready ? "opacity-100" : "opacity-0", fit === "cover" && !whole ? "object-cover" : "object-contain", mirror && "call-mirror", className)}
    />
  );
}

/** The voice of someone else (or the sound of a shared screen). */
function Sound({ track }: { track: Track }) {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    track.attach(el);
    return () => void track.detach(el);
  }, [track]);
  return <audio ref={ref} autoPlay />;
}

const cameraOf = (p: Participant) => {
  const pub = p.getTrackPublication(Track.Source.Camera);
  return pub?.track && !pub.isMuted ? pub.track : undefined;
};
const screenOf = (p: Participant) => {
  const pub = p.getTrackPublication(Track.Source.ScreenShare);
  return pub?.track && !pub.isMuted ? pub.track : undefined;
};

type Person = { p: Participant; id: string; name: string; me: boolean };

/**
 * One person of the call: their camera, or their initials when it is off.
 * `hero`: the only other person of the call, on the whole stage (their name under their initials).
 * `flat`: no rounded corners of its own (it fills a frame that has them).
 */
function Tile({ person, mirror, className, compact, label = true, flat, hero }: { person: Person; mirror?: boolean; className?: string; compact?: boolean; label?: boolean; flat?: boolean; hero?: boolean }) {
  const track = cameraOf(person.p);
  const muted = !person.p.isMicrophoneEnabled;
  const speaking = person.p.isSpeaking && !muted;
  return (
    <div className={cn("relative overflow-hidden bg-surface transition-shadow duration-200", !flat && "rounded-2xl", speaking && !hero && "call-speaking", className)}>
      {track ? (
        <Picture track={track} mirror={mirror} />
      ) : (
        <div className="flex size-full flex-col items-center justify-center gap-5 bg-[radial-gradient(60%_60%_at_50%_40%,var(--surface-2),var(--surface))]">
          <Face id={person.id} name={person.name} solid={hero} className={cn("transition-shadow duration-200", compact ? "size-11 text-[15px]" : hero ? "size-32 text-[40px] max-md:size-28 max-md:text-[36px]" : "size-24 text-[30px] max-md:size-20 max-md:text-[26px]", hero && speaking && "call-speaking")} />
          {hero && (
            <div className="px-6 text-center">
              <p className="font-display text-[30px] leading-tight">{person.name}</p>
              {muted && (
                <p className="mt-1.5 flex items-center justify-center gap-1.5 text-[13.5px] text-ink-2">
                  <MicOff className="size-3.5 text-[#ff8a80]" />
                  Micro coupé
                </p>
              )}
            </div>
          )}
        </div>
      )}
      {label && !(hero && !track) && (
        <span className={cn("absolute bottom-2 left-2 flex max-w-[calc(100%-16px)] items-center gap-1.5 rounded-full bg-black/55 py-1 pr-2.5 pl-2 text-[12px] font-medium text-white", compact && "bottom-1.5 left-1.5 py-0.5 pr-2 pl-1.5 text-[11px]")}>
          {muted ? <MicOff className="size-3 shrink-0 text-[#ff8a80]" /> : <Mic className="size-3 shrink-0 opacity-80" />}
          <span className="truncate">{person.me ? "Toi" : person.name}</span>
        </span>
      )}
    </div>
  );
}

/**
 * A round button of the call's bar. `on` false: the thing is off (white on dark becomes dark on white).
 * Its label says what a press does and changes with the state: nothing "pressed" on top of it.
 * `expanded`: the button opens a menu, which is open or not.
 */
function Control({ label, on = true, danger, onClick, children, disabled, expanded }: { label: string; on?: boolean; danger?: boolean; onClick: () => void; children: React.ReactNode; disabled?: boolean; expanded?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      data-tip={label}
      aria-haspopup={expanded === undefined ? undefined : "menu"}
      aria-expanded={expanded}
      data-menu-toggle={expanded === undefined ? undefined : ""}
      className={cn(
        "press flex size-12 shrink-0 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-40 max-md:size-[54px]",
        danger ? "w-[68px] bg-danger text-white hover:brightness-110 max-md:w-[72px]" : on ? "bg-white/[0.12] text-white hover:bg-white/20" : "bg-white text-[#181715] hover:bg-white/90",
      )}
    >
      {children}
    </button>
  );
}

type Devices = { audioinput: MediaDeviceInfo[]; videoinput: MediaDeviceInfo[]; audiooutput: MediaDeviceInfo[] };

/** Which microphone, camera and speaker the call uses (on a computer: a phone has its own switch). */
function DeviceMenu({ room, onClose }: { room: Room; onClose: () => void }) {
  const [devices, setDevices] = useState<Devices | null>(null);
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let stop = false;
    const read = async () => {
      const [audioinput, videoinput, audiooutput] = await Promise.all([Room.getLocalDevices("audioinput", false), Room.getLocalDevices("videoinput", false), supportsAudioOutputSelection() ? Room.getLocalDevices("audiooutput", false) : Promise.resolve([])]).catch(() => [[], [], []] as MediaDeviceInfo[][]);
      if (!stop) setDevices({ audioinput, videoinput, audiooutput });
    };
    void read();
    room.on(RoomEvent.MediaDevicesChanged, read);
    // A press on the button that opened the menu is that button's business: closed here first, its click would open the menu again.
    const onDown = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && !(e.target as Element).closest?.("[data-menu-toggle]") && onClose();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      stop = true;
      room.off(RoomEvent.MediaDevicesChanged, read);
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [room, onClose]);

  const group = (kind: keyof Devices, title: string, Icon: typeof Mic) => {
    const list = devices?.[kind].filter((d) => d.deviceId) ?? [];
    if (!list.length) return null;
    const active = room.getActiveDevice(kind) ?? "default";
    return (
      <div className="py-1">
        <p className="flex items-center gap-1.5 px-2.5 pt-1 pb-1.5 text-[11px] font-medium tracking-wide text-ink-3 uppercase">
          <Icon className="size-3" />
          {title}
        </p>
        {list.map((d, i) => {
          const chosen = d.deviceId === active || (active === "default" && i === 0);
          return (
            <button
              key={d.deviceId}
              type="button"
              role="menuitemradio"
              aria-checked={chosen}
              onClick={() => void room.switchActiveDevice(kind, d.deviceId).then(refresh, () => toast.error("Impossible de changer d'appareil."))}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] hover:bg-white/[0.07]"
            >
              <span className="min-w-0 flex-1 truncate">{d.label || `${title} ${i + 1}`}</span>
              {chosen && <Check className="size-3.5 shrink-0 text-accent" />}
            </button>
          );
        })}
      </div>
    );
  };

  return (
    <div ref={ref} role="menu" aria-label="Appareils de l'appel" className="dialog-popup absolute bottom-[calc(100%+12px)] left-1/2 z-10 max-h-[60vh] w-[300px] -translate-x-1/2 divide-y divide-line overflow-y-auto rounded-2xl border border-line-strong bg-surface p-1.5 shadow-[0_24px_60px_-20px_rgba(0,0,0,0.7)]">
      {devices === null ? <p className="px-2.5 py-2 text-[13px] text-ink-3">Recherche des appareils…</p> : (
        <>
          {group("audioinput", "Micro", Mic)}
          {group("videoinput", "Caméra", Video)}
          {group("audiooutput", "Haut-parleur", Volume2)}
        </>
      )}
    </div>
  );
}

type Corner = "tl" | "tr" | "bl" | "br";
const CORNER_KEY = "lamio.call.corner";
// Clear of the page's header at the top; at the bottom, of the field where one writes (the reduced
// call is there to keep writing while talking) and of the phone's tab bar. `--vv-top` and
// `--vv-bottom`: how far the keyboard of a touch device pushed what is visible (see useCorner).
const CORNERS: Record<Corner, string> = {
  tl: "top-[calc(98px+var(--vv-top,0px))] left-5 max-md:top-[calc(env(safe-area-inset-top)+58px+var(--vv-top,0px))] max-md:left-3",
  tr: "top-[calc(98px+var(--vv-top,0px))] right-5 max-md:top-[calc(env(safe-area-inset-top)+58px+var(--vv-top,0px))] max-md:right-3",
  bl: "bottom-[calc(116px+var(--vv-bottom,0px))] left-5 max-md:bottom-[calc(env(safe-area-inset-bottom)+92px+var(--vv-bottom,0px))] max-md:left-3",
  br: "bottom-[calc(116px+var(--vv-bottom,0px))] right-5 max-md:bottom-[calc(env(safe-area-inset-bottom)+92px+var(--vv-bottom,0px))] max-md:right-3",
};

/** What is visible of the page on a touch device (the keyboard hides the rest); null on a computer. */
const visibleView = () => (typeof window !== "undefined" && window.matchMedia("(hover: none)").matches ? window.visualViewport : null);

/**
 * The reduced call sits in a corner of the window and is dragged to another one, like the
 * picture-in-picture of a phone: wherever it is dropped, it glides to the nearest corner, and it
 * comes back there the next time. `shown`: the call is reduced right now.
 */
function useCorner(shown: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const [corner, setCorner] = useState<Corner>("tr");
  /** A drag has just ended: the click that comes with it must not enlarge the call. */
  const dragged = useRef(false);

  useEffect(() => {
    try {
      const stored = localStorage.getItem(CORNER_KEY);
      if (stored && stored in CORNERS) setCorner(stored as Corner);
    } catch {}
  }, []);

  // The keyboard of a touch device does not shrink the page: the browser slides the page up to show
  // the field, and a fixed box goes up with it, off the screen. The box follows what is visible
  // instead. The two variables are set on the page itself: the toasts step aside with them (call.css).
  useEffect(() => {
    const view = visibleView();
    if (!shown || !view) return;
    const root = document.documentElement;
    const follow = () => {
      root.style.setProperty("--vv-top", `${Math.max(0, Math.round(view.offsetTop))}px`);
      root.style.setProperty("--vv-bottom", `${Math.max(0, Math.round(root.clientHeight - view.offsetTop - view.height))}px`);
    };
    follow();
    view.addEventListener("resize", follow);
    view.addEventListener("scroll", follow);
    return () => {
      view.removeEventListener("resize", follow);
      view.removeEventListener("scroll", follow);
      root.style.removeProperty("--vv-top");
      root.style.removeProperty("--vv-bottom");
    };
  }, [shown]);

  const onPointerDown = (e: React.PointerEvent) => {
    const el = ref.current;
    if (!el || e.button !== 0) return;
    const x0 = e.clientX;
    const y0 = e.clientY;
    let moved = false;
    dragged.current = false;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - x0;
      const dy = ev.clientY - y0;
      // A finger rolls a little while it taps: that is not a drag (the tap's click would be swallowed).
      if (!moved && Math.hypot(dx, dy) < (ev.pointerType === "touch" ? 12 : 6)) return;
      moved = true;
      dragged.current = true;
      el.style.transition = "none";
      el.style.transform = `translate(${dx}px, ${dy}px)`;
    };
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      if (!moved) return;
      const from = el.getBoundingClientRect();
      // The nearest corner of what is visible: with the keyboard open, that is not the whole window.
      const view = visibleView();
      const midX = view ? view.offsetLeft + view.width / 2 : window.innerWidth / 2;
      const midY = view ? view.offsetTop + view.height / 2 : window.innerHeight / 2;
      const next = `${from.top + from.height / 2 < midY ? "t" : "b"}${from.left + from.width / 2 < midX ? "l" : "r"}` as Corner;
      flushSync(() => setCorner(next));
      // From where it was dropped to its corner, in one glide.
      el.style.transform = "";
      const to = el.getBoundingClientRect();
      el.style.transform = `translate(${from.left - to.left}px, ${from.top - to.top}px)`;
      void el.offsetWidth;
      el.style.transition = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "none" : "transform 280ms cubic-bezier(0.23, 1, 0.32, 1)";
      el.style.transform = "";
      try {
        localStorage.setItem(CORNER_KEY, next);
      } catch {}
      setTimeout(() => (dragged.current = false), 300);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };
  const onClickCapture = (e: React.MouseEvent) => {
    if (!dragged.current) return;
    dragged.current = false;
    e.preventDefault();
    e.stopPropagation();
  };
  return { ref, corner, onPointerDown, onClickCapture };
}

/**
 * Lamio's call screen: the people of the call, their cameras and a shared screen, with the usual
 * controls. Large over the app, or small in a corner to keep writing while talking.
 *
 * The room itself lives in Alfred's video server (LiveKit): this screen talks to it directly, with
 * the entry the server asked Alfred for (see callEntry in server/alfred.ts).
 * `onMounted`: the screen is there (what breaks before that is a screen that could not open).
 */
export default function CallRoom({ call, onLeave, onMounted }: { call: OpenCall; onLeave: () => void; onMounted?: () => void }) {
  const { me, users, userById, listen, conversations, titleOf, registerCallScreen } = useApp();
  const [room, setRoom] = useState<Room | null>(null);
  const [phase, setPhase] = useState<Phase>("connecting");
  const [problem, setProblem] = useState("");
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  const [small, setSmall] = useState(false);
  const [since, setSince] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  /** Someone else has been in the call at some point: it is no longer "ringing". */
  const [answered, setAnswered] = useState(false);
  const [declinedBy, setDeclinedBy] = useState<string[]>([]);
  const [away, setAway] = useState<Away>("lost");
  const [startedAt] = useState(() => Date.now());
  const [busy, setBusy] = useState<"mic" | "camera" | "screen" | "flip" | null>(null);
  const [devicesOpen, setDevicesOpen] = useState(false);
  const closeDevices = useCallback(() => setDevicesOpen(false), []);
  const pip = useCorner(small);
  // In a conversation the call bears its name as I see it: the other person, not both of us.
  const conversation = call.conversationId ? conversations.find((c) => c.id === call.conversationId) : undefined;
  const title = conversation ? titleOf(conversation) : call.title;
  /** A call between two people: it ends when the other one leaves, like a phone call. */
  const direct = conversation?.kind === "dm";
  const otherId = direct ? conversation?.otherUserId : undefined;

  // Hanging up (or closing the page) before anyone answered: the call stops ringing for them at once.
  const waiting = useRef(false);
  const calledOff = useRef(false);
  const callOff = useCallback(() => {
    if (!waiting.current || calledOff.current) return;
    calledOff.current = true;
    const url = `/api/calls/${encodeURIComponent(call.slug)}/cancel`;
    // A beacon still leaves when the page is going away.
    if (!navigator.sendBeacon?.(url)) void fetch(url, { method: "POST", keepalive: true }).catch(() => {});
  }, [call.slug]);
  const leave = useRef(onLeave);
  leave.current = () => {
    callOff();
    onLeave();
  };
  // "Raccrocher et accepter" on another call that rings: the store hangs this one up the same way.
  useEffect(() => registerCallScreen(() => leave.current()), [registerCallScreen]);
  useEffect(() => onMounted?.(), [onMounted]);

  // My microphone and my camera are opened here, by the first start and by the buttons alike (see
  // openDevice). The room I am in and what is being opened in it: emptied when the screen goes
  // away, before the room is left, so that a device that opens after that is released at once.
  const session = useRef<{ room: Room; opening: Opening } | null>(null);
  const open = useCallback((device: Device) => {
    const here = session.current;
    return here ? openDevice(here.room, device, here.opening, () => session.current !== here) : Promise.resolve();
  }, []);

  // Entering the room, and leaving it when the screen goes away.
  useEffect(() => {
    const r = createRoom(call.entry.quality);
    const here = (session.current = { room: r, opening: newOpening() });
    const gone = () => session.current !== here;
    /** In the room. Before that, a disconnection is an entry that failed: connect() says why below. */
    let entered = false;
    const changed = () => !gone() && refresh();
    for (const e of [RoomEvent.TrackSubscribed, RoomEvent.TrackUnsubscribed, RoomEvent.TrackMuted, RoomEvent.TrackUnmuted, RoomEvent.TrackPublished, RoomEvent.TrackUnpublished, RoomEvent.LocalTrackPublished, RoomEvent.LocalTrackUnpublished, RoomEvent.ActiveSpeakersChanged, RoomEvent.AudioPlaybackStatusChanged, RoomEvent.VideoPlaybackStatusChanged, RoomEvent.ParticipantNameChanged, RoomEvent.ActiveDeviceChanged] as const) r.on(e, changed);

    // The notes of people coming and going. None while I am reconnecting nor in the second after
    // (the room empties and fills again by itself). And the note of a departure waits a moment:
    // someone who is back by then (their app reconnected, or moved to another device) never left.
    let quietUntil = 0;
    const quiet = () => r.state !== ConnectionState.Connected || Date.now() < quietUntil;
    const leaving = new Map<string, number>();
    r.on(RoomEvent.ParticipantConnected, (p) => {
      if (gone()) return;
      const who = p.name || p.identity;
      const pending = leaving.get(who);
      if (pending !== undefined) {
        window.clearTimeout(pending);
        leaving.delete(who);
      } else if (!quiet()) cue("join");
      setAnswered(true);
      refresh();
    });
    r.on(RoomEvent.ParticipantDisconnected, (p, reason) => {
      if (gone()) return;
      const who = p.name || p.identity;
      window.clearTimeout(leaving.get(who));
      leaving.set(
        who,
        window.setTimeout(() => {
          leaving.delete(who);
          if (!gone() && !quiet()) cue("leave");
        }, BACK_MS),
      );
      // A hang-up comes with its reason; anything else, or nothing, is a connection that dropped.
      setAway(reason === DisconnectReason.CLIENT_INITIATED ? "left" : "lost");
      refresh();
    });
    // My own connection: the people the room takes away while it reconnects did not go anywhere.
    const reconnecting = () => {
      if (gone()) return;
      setPhase("reconnecting");
      setAway("mine");
    };
    r.on(RoomEvent.Reconnecting, reconnecting);
    r.on(RoomEvent.SignalReconnecting, reconnecting);
    r.on(RoomEvent.Reconnected, () => {
      if (gone()) return;
      quietUntil = Date.now() + 1000;
      setPhase("live");
    });
    r.on(RoomEvent.Disconnected, (reason?: DisconnectReason) => {
      if (gone() || !entered) return;
      // The room let go of me: say why, and close the screen. Whatever the reason: this screen did
      // not ask for it (the library also leaves by itself, as if I had hung up, when the browser
      // freezes the page).
      const why =
        reason === DisconnectReason.DUPLICATE_IDENTITY ? "Tu as rejoint cet appel sur un autre appareil."
        : reason === DisconnectReason.ROOM_DELETED || reason === DisconnectReason.ROOM_CLOSED ? "L'appel a été fermé."
        : reason === DisconnectReason.PARTICIPANT_REMOVED ? "Tu as été retiré de l'appel."
        : "La connexion à l'appel est perdue.";
      toast(why);
      cue("leave");
      // On my other device the call goes on: it moved, it did not end. Nothing to call off.
      if (reason === DisconnectReason.DUPLICATE_IDENTITY) calledOff.current = true;
      leave.current();
    });

    // The page really goes away (closed, reloaded, another site): the room is left and the screen
    // closed without a word. A page the browser keeps and shows again must not show a dead call.
    const bye = () => {
      session.current = null;
      void r.disconnect();
      leave.current();
    };
    window.addEventListener("pagehide", bye);

    void (async () => {
      try {
        await r.connect(call.entry.url, call.entry.token);
      } catch (err) {
        if (gone()) return;
        setPhase("failed");
        setProblem(entryProblem(err));
        // My own call may be ringing people: nobody must be rung into a call its caller cannot enter.
        callOff();
        return;
      }
      if (gone()) return void r.disconnect();
      entered = true;
      setRoom(r);
      setPhase("live");
      // The clock of a call that rings starts when someone answers (see below).
      if (!call.rings.length || r.remoteParticipants.size) setSince(Date.now());
      if (r.remoteParticipants.size) setAnswered(true);
      // The microphone, then the camera: each may be refused, the call goes on without it.
      try {
        await open(Track.Source.Microphone);
      } catch (err) {
        if (!gone()) toast.error(deviceProblem("micro", err), { id: "call-mic", duration: 9000 });
      }
      if (call.video && !gone()) {
        try {
          await open(Track.Source.Camera);
        } catch (err) {
          if (!gone()) toast.error(deviceProblem("caméra", err), { id: "call-camera", duration: 9000 });
        }
      }
      if (!gone()) refresh();
    })();

    return () => {
      if (session.current === here) session.current = null;
      window.removeEventListener("pagehide", bye);
      leaving.forEach((timer) => window.clearTimeout(timer));
      releaseDevices(here.opening);
      r.removeAllListeners();
      void r.disconnect();
    };
  }, [call.slug, call.entry.url, call.entry.token, call.entry.quality, call.video, call.rings.length, callOff, open]);

  // The clock of the call, and "Pas de réponse" once it has rung long enough.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  // My call rang: its clock counts from the first answer, not from the first ring.
  useEffect(() => {
    if (answered) setSince((at) => at ?? Date.now());
  }, [answered]);

  // The screen stays awake during a call (a phone would lock in the middle of a sentence).
  useEffect(() => {
    type Lock = { release: () => Promise<void> };
    const nav = navigator as Navigator & { wakeLock?: { request: (type: "screen") => Promise<Lock> } };
    let lock: Lock | null = null;
    const take = () => !document.hidden && nav.wakeLock?.request("screen").then((l) => (lock = l), () => undefined);
    void take();
    document.addEventListener("visibilitychange", take);
    return () => {
      document.removeEventListener("visibilitychange", take);
      void lock?.release().catch(() => {});
    };
  }, []);

  const rung = useMemo(() => call.rings.map((id) => userById(id)).filter((u): u is NonNullable<typeof u> => !!u), [call.rings, userById]);
  const everyoneDeclined = rung.length > 0 && rung.every((u) => declinedBy.includes(u.id));
  const ringing = phase === "live" && rung.length > 0 && !answered && !everyoneDeclined && now - startedAt < RING_MS;
  const noAnswer = rung.length > 0 && !answered && !everyoneDeclined && now - startedAt >= RING_MS;
  // Nobody came (it still rings somewhere, or everyone declined): leaving now ends the call for
  // everyone, even if I could not get in myself. Its card then says so at once.
  waiting.current = call.rings.length > 0 && !answered;

  // What the caller hears while it rings.
  useEffect(() => (ringing ? startTone("outgoing") : undefined), [ringing]);

  // "Refuser" on the other side. And the person who called hung up at the very second I answered:
  // nobody is coming, the screen closes. The live events say it at once; what was said before this
  // screen was there, or during a cut of the events, is not said again: the server remembers it for
  // as long as the call can ring, and is asked when the screen opens and after a cut. Then only:
  // the names are read through a ref, because the store makes `userById` anew at each of its
  // changes (a message received anywhere is one), and the server would be asked at each of them.
  const alone = useRef(true);
  const starter = useRef(otherId);
  starter.current = otherId;
  const names = useRef(userById);
  names.current = userById;
  useEffect(() => {
    // The screen is gone, or it has said that the caller hung up: nothing more is said or closed
    // from here. The server's answer may come back seconds later (it waits for Alfred): by then
    // the caller's hang-up has been heard live, and the call that is open may be another one.
    let over = false;
    const first = (id: string | undefined) => names.current(id)?.name.split(" ")[0];
    const refused = (ids: string[]) =>
      setDeclinedBy((known) => {
        const more = ids.filter((id) => id !== me.id && !known.includes(id));
        return more.length ? [...known, ...more] : known;
      });
    const hungUp = (who: string) => {
      over = true;
      toast(`${who} a raccroché.`);
      leave.current();
    };
    const ask = () =>
      api<CallStatus>(`/api/calls/${encodeURIComponent(call.slug)}`).then((s) => {
        if (over) return;
        refused(s.declined ?? []);
        // `cancelled`, not "ended": a call is also said to be ended while the first person who answered is still on the way in.
        if (s.cancelled && alone.current && !calledOff.current) hungUp(first(starter.current) ?? "La personne qui appelait");
      }, () => undefined);
    const stop = listen((event) => {
      if (over) return;
      if (event.type === "resync") return void (call.conversationId && ask());
      if (event.type !== "call" || event.slug !== call.slug || event.userId === me.id) return;
      if (event.action === "declined") refused([event.userId]);
      else if (event.action === "cancelled" && alone.current) hungUp(first(event.userId) ?? "L'autre personne");
    });
    // The room of an event of the calendar is no call of a conversation: nothing rings, nothing to ask.
    if (call.conversationId) void ask();
    return () => {
      over = true;
      stop();
    };
  }, [listen, call.slug, call.conversationId, me.id]);
  // Called one person, who declined: nothing left to wait for.
  useEffect(() => {
    if (!everyoneDeclined || answered) return;
    cue("leave");
    const timer = setTimeout(() => leave.current(), 2600);
    return () => clearTimeout(timer);
  }, [everyoneDeclined, answered]);

  // People enter a call under their name as Alfred accepts it (callName): who is who is found by that same name.
  const idOf = useCallback((name: string, fallback: string) => users.find((u) => callName(u.name) === name)?.id ?? fallback, [users]);

  const people: Person[] = room
    ? [{ p: room.localParticipant, id: me.id, name: me.name, me: true }, ...[...room.remoteParticipants.values()].map((p) => ({ p: p as Participant, id: idOf(p.name ?? "", p.identity), name: p.name || "Invité", me: false }))]
    : [];
  const mine = people[0];
  const others = people.slice(1);
  alone.current = others.length === 0;
  // The other person of a direct call is gone. They hung up: said for a moment, then the call is
  // over for me too. Their connection dropped (or mine did, and I came back to an empty call): they
  // get the time to come back, and the call simply goes on when they do. Never while I am
  // reconnecting myself: the room is empty then, and says nothing about them.
  const left = direct && answered && phase === "live" && others.length === 0;
  useEffect(() => {
    if (!left) return;
    const timer = setTimeout(() => leave.current(), away === "left" ? LEFT_MS : LOST_MS);
    return () => clearTimeout(timer);
  }, [left, away]);
  const sharing = people.find((x) => screenOf(x.p));
  const local = room?.localParticipant;
  const micOn = !!local?.isMicrophoneEnabled;
  const cameraOn = !!local?.isCameraEnabled;
  const screenOn = !!local?.isScreenShareEnabled;
  const cameraTrack = local?.getTrackPublication(Track.Source.Camera)?.videoTrack as LocalVideoTrack | undefined;
  const front = !cameraTrack || facingModeFromLocalTrack(cameraTrack).facingMode !== "environment";
  const touch = typeof window !== "undefined" && window.matchMedia("(hover: none)").matches;
  const canShare = !touch && typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getDisplayMedia === "function";

  // `onError`: what to say, or nothing ("") when there is nothing to say. Said once per thing: a key
  // pressed while the microphone opens waits for that same opening, and would say its failure again.
  const run = async (what: NonNullable<typeof busy>, fn: () => Promise<unknown>, onError: (err: unknown) => string) => {
    if (busy) return;
    setBusy(what);
    try {
      await fn();
    } catch (err) {
      const text = onError(err);
      if (text) toast.error(text, { id: `call-${what}`, duration: 8000 });
    } finally {
      setBusy(null);
      refresh();
    }
  };
  // The first time, the device is opened (and a key pressed while it opens waits for it); after that it is muted and unmuted.
  const toggleMic = () => local && run("mic", () => (local.getTrackPublication(Track.Source.Microphone) ? local.setMicrophoneEnabled(!micOn) : open(Track.Source.Microphone)), (e) => deviceProblem("micro", e));
  const toggleCamera = () => local && run("camera", () => (local.getTrackPublication(Track.Source.Camera) ? local.setCameraEnabled(!cameraOn) : open(Track.Source.Camera)), (e) => deviceProblem("caméra", e));
  const toggleScreen = () => {
    const asked = Date.now();
    return local && run("screen", () => local.setScreenShareEnabled(!screenOn, { audio: true }), (e) => (screenOn ? deviceProblem("partage d'écran", e) : shareProblem(e, Date.now() - asked)));
  };
  const flip = () => cameraTrack && run("flip", () => flipCamera(cameraTrack, front ? "environment" : "user", call.entry.quality), () => "Impossible de changer de caméra.");
  const hangUp = () => {
    cue("leave");
    leave.current();
  };
  // The browser will not play the voices or the pictures before a touch of the page: this is that
  // touch, and what it brings back ("" when nothing is held back).
  const blocked = !room || (room.canPlaybackAudio && room.canPlaybackVideo) ? "" : room.canPlaybackAudio ? "Activer l'image" : "Activer le son";
  const Blocked = blocked === "Activer l'image" ? Play : Volume2;
  const unblock = () => room && void Promise.allSettled([room.startAudio(), room.startVideo()]).then(refresh);

  // M and V, as in every call app, when not typing.
  const keys = useRef({ toggleMic, toggleCamera });
  keys.current = { toggleMic, toggleCamera };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.metaKey || e.ctrlKey || e.altKey || t?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t?.tagName ?? "")) return;
      if (e.key.toLowerCase() === "m") void keys.current.toggleMic();
      else if (e.key.toLowerCase() === "v") void keys.current.toggleCamera();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Large, the call covers the app: it takes the focus (M, V and Tab are for it, not for the message
  // field hidden behind) and what it covers cannot be reached. Reduced or closed, the focus goes
  // back where it was. The toasts, a call that rings and the command menu stay within reach.
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = dialog.current;
    if (small || !el) return;
    const before = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    el.focus({ preventScroll: true });
    const shell = el.parentElement;
    const covered = new Set<HTMLElement>();
    const cover = () =>
      shell?.querySelectorAll<HTMLElement>(":scope > main, :scope > aside, :scope > [role=separator]").forEach((x) => {
        if (x.inert) return;
        x.inert = true;
        covered.add(x);
      });
    cover();
    // The sidebar folds and unfolds (⌘\): it is another element each time.
    const watch = new MutationObserver(cover);
    if (shell) watch.observe(shell, { childList: true });
    return () => {
      watch.disconnect();
      covered.forEach((x) => (x.inert = false));
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, [small]);

  // The words are read out when they change; the clock is not (it would be read every second).
  const words =
    phase === "connecting" ? "Connexion…"
    : phase === "failed" ? "Appel impossible"
    : phase === "reconnecting" ? "Reconnexion…"
    : everyoneDeclined && !answered ? "Appel refusé"
    : ringing ? "Sonnerie…"
    : noAnswer && !others.length ? "Pas de réponse"
    : left ? (away === "left" ? "A quitté l'appel" : "En attente…")
    : "";
  const time = !words && since ? clock(now - since) : "";

  // Small, in a corner: the person who talks (or me), and the two buttons that matter.
  const reduced = () => {
    const shown = others.find((x) => x.p.isSpeaking) ?? others[0] ?? mine;
    const screen = sharing && screenOf(sharing.p);
    return (
      <div ref={pip.ref} data-call="small" data-corner={pip.corner} onPointerDown={pip.onPointerDown} onClickCapture={pip.onClickCapture} className={cn("fixed z-50 touch-none", CORNERS[pip.corner])}>
        <div role="dialog" aria-label={`Appel ${title}, réduit`} className="call-dark call-in relative h-[190px] w-[300px] overflow-hidden rounded-2xl border border-line-strong bg-bg shadow-[0_24px_60px_-18px_rgba(0,0,0,0.6)] max-md:h-[176px] max-md:w-[124px]">
          <button type="button" onClick={() => setSmall(false)} aria-label="Agrandir l'appel" className="absolute inset-0 cursor-grab active:cursor-grabbing">
            {screen ? <Picture track={screen} fit="contain" /> : shown ? <Tile person={shown} mirror={shown.me && front} compact label={false} flat className="size-full" /> : <span className="flex size-full items-center justify-center px-3 text-center text-[12px] text-ink-2">{words}</span>}
          </button>
          <span className="pointer-events-none absolute top-2 left-2 flex max-w-[calc(100%-52px)] items-center gap-1.5 rounded-full bg-black/55 px-2 py-0.5 text-[11px] font-medium text-white">
            <span className={cn("size-1.5 shrink-0 rounded-full", phase === "live" ? "bg-ok" : "bg-warn")} />
            <span className="tabular truncate">{words || time || title}</span>
          </span>
          <button type="button" onClick={() => setSmall(false)} aria-label="Agrandir l'appel" data-tip="Agrandir" className="press absolute top-1.5 right-1.5 flex size-7 items-center justify-center rounded-full bg-black/55 text-white hover:bg-black/75">
            <Maximize2 className="size-3.5" />
          </button>
          {blocked && (
            <button type="button" onClick={unblock} aria-label={blocked} data-tip={blocked} className="press absolute inset-0 m-auto flex size-10 items-center justify-center rounded-full bg-white text-[#181715] shadow-lg">
              <Blocked className="size-[18px]" />
            </button>
          )}
          <div className="absolute inset-x-0 bottom-2 flex items-center justify-center gap-2">
            <button type="button" onClick={() => void toggleMic()} aria-label={micOn ? "Couper le micro" : "Rétablir le micro"} className={cn("press flex size-9 items-center justify-center rounded-full", micOn ? "bg-black/55 text-white hover:bg-black/75" : "bg-white text-[#181715]")}>
              {micOn ? <Mic className="size-4" /> : <MicOff className="size-4" />}
            </button>
            <button type="button" onClick={hangUp} aria-label="Quitter l'appel" className="press flex size-9 items-center justify-center rounded-full bg-danger text-white hover:brightness-110">
              <PhoneOff className="size-4" />
            </button>
          </div>
        </div>
      </div>
    );
  };

  // My own picture, in a corner of the stage (top right on a phone, like every call app there).
  const selfView = mine && cameraOf(mine.p) && (
    <div className="absolute right-3 bottom-3 h-[150px] w-[220px] overflow-hidden rounded-2xl border border-white/15 bg-surface-2 shadow-[0_12px_32px_-10px_rgba(0,0,0,0.7)] max-md:top-3 max-md:right-3 max-md:bottom-auto max-md:h-[168px] max-md:w-[112px]">
      <Tile person={mine} mirror={front} compact label={false} flat className="size-full" />
    </div>
  );

  const stage = () => {
    if (phase === "failed") {
      return (
        <div className="flex size-full flex-col items-center justify-center gap-4 p-8 text-center">
          <span className="flex size-14 items-center justify-center rounded-full bg-white/[0.08]">
            <PhoneOff className="size-6 text-ink-2" />
          </span>
          <p className="max-w-[360px] text-[14.5px] text-ink-2">{problem}</p>
          <a href={call.entry.page} target="_blank" rel="noreferrer" className="text-[13px] font-medium text-accent hover:underline">
            Ouvrir l&apos;appel dans le navigateur
          </a>
        </div>
      );
    }
    if (!room || !mine) {
      return (
        <div className="flex size-full flex-col items-center justify-center gap-3 text-ink-2">
          <span className="call-dots text-accent" aria-hidden>
            <span />
            <span />
            <span />
          </span>
          <p className="text-[14px]">Connexion à l&apos;appel…</p>
        </div>
      );
    }
    // A shared screen takes the stage, the people line up beside it.
    if (sharing) {
      return (
        <div className="flex size-full gap-2 max-md:flex-col">
          <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden rounded-2xl bg-black">
            <Picture track={screenOf(sharing.p)!} fit="contain" />
            <span className="absolute top-2 left-2 flex items-center gap-1.5 rounded-full bg-black/60 px-2.5 py-1 text-[12px] font-medium text-white">
              <MonitorUp className="size-3.5" />
              {sharing.me ? "Tu partages ton écran" : `Écran ${ofName(sharing.name)}`}
            </span>
          </div>
          <div className="scroll-thin flex w-[200px] shrink-0 flex-col gap-2 overflow-y-auto max-md:h-[104px] max-md:w-full max-md:flex-row max-md:overflow-x-auto">
            {people.map((x) => (
              <Tile key={x.p.identity} person={x} mirror={x.me && front} compact className="aspect-video w-full shrink-0 max-md:h-full max-md:w-[150px]" />
            ))}
          </div>
        </div>
      );
    }
    // Alone for now: who I am waiting for, and my own picture in its corner already (it stays there
    // when the other person arrives).
    if (!others.length) {
      const other = otherId ? userById(otherId) : undefined;
      const faces = rung.length ? rung : other && other.id !== me.id ? [other] : [];
      return (
        <div className="relative size-full overflow-hidden rounded-2xl bg-[radial-gradient(60%_60%_at_50%_40%,var(--surface-2),var(--surface))]">
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-5 p-6 text-center">
            {faces.length > 0 && (
              <div className="flex items-center justify-center -space-x-3">
                {faces.slice(0, 4).map((u) => (
                  <span key={u.id} className="relative">
                    {ringing && (
                      <>
                        <span className="call-ripple" />
                        <span className="call-ripple" />
                        <span className="call-ripple" />
                      </>
                    )}
                    <Face id={u.id} name={u.name} solid className={cn("relative ring-4 ring-surface", faces.length > 1 ? "size-24 text-[30px] max-md:size-[88px]" : "size-32 text-[40px] max-md:size-28 max-md:text-[36px]")} />
                  </span>
                ))}
              </div>
            )}
            <div>
              <p className="font-display text-[30px] leading-tight">{faces.length > 1 ? faces.map((u) => u.name.split(" ")[0]).join(", ") : (faces[0]?.name ?? title)}</p>
              <p className="mt-1.5 text-[14.5px] text-ink-2">
                {everyoneDeclined
                  ? faces.length > 1 ? "Tout le monde a refusé l'appel." : "A refusé l'appel."
                  : ringing ? (
                    <>
                      Sonnerie
                      <span className="call-dots ml-1" aria-hidden>
                        <span />
                        <span />
                        <span />
                      </span>
                    </>
                  )
                  : left ? AWAY[away]
                  : phase === "reconnecting" ? "Reconnexion à l'appel…"
                  : noAnswer ? "Pas de réponse. L'invitation reste dans la conversation."
                  : answered ? "Tu es seul dans l'appel."
                  : "En attente des autres. L'invitation est dans la conversation."}
              </p>
            </div>
          </div>
          {selfView}
        </div>
      );
    }
    // Two people: the other one fills the screen, I am a small picture in the corner.
    if (others.length === 1) {
      return (
        <div className="relative size-full">
          <Tile person={others[0]} hero className="size-full" />
          {selfView}
        </div>
      );
    }
    // More: everyone the same size.
    return (
      <div className={cn("grid size-full auto-rows-fr gap-2", people.length <= 4 ? "grid-cols-2" : "grid-cols-3 max-md:grid-cols-2")}>
        {people.map((x) => (
          <Tile key={x.p.identity} person={x} mirror={x.me && front} className="min-h-0" />
        ))}
      </div>
    );
  };

  const large = () => (
    <div ref={dialog} tabIndex={-1} role="dialog" aria-label={`Appel ${title}`} data-call="large" className="call-dark call-in fixed inset-3 z-50 flex flex-col overflow-hidden rounded-[22px] border border-line-strong bg-bg shadow-[0_30px_80px_-20px_rgba(0,0,0,0.6)] outline-none max-md:inset-0 max-md:rounded-none max-md:border-0 max-md:pt-[env(safe-area-inset-top)] max-md:pb-[env(safe-area-inset-bottom)]">
      <header className="flex h-12 shrink-0 items-center gap-2.5 px-4 max-md:h-11 max-md:px-3">
        <span className={cn("size-2 shrink-0 rounded-full", phase === "live" ? "bg-ok" : phase === "failed" ? "bg-danger" : "animate-pulse bg-warn")} aria-hidden />
        <span className="min-w-0 truncate text-[14px] font-medium">{title}</span>
        <span className="flex shrink-0 text-[13px] text-ink-2">
          <span aria-live="polite">{words}</span>
          {time && <span className="tabular">{time}</span>}
        </span>
        <span className="flex-1" />
        {people.length > 1 && (
          <span className="flex items-center gap-1 rounded-full bg-white/[0.08] px-2.5 py-1 text-[12px] font-medium text-ink-2" title={people.map((x) => (x.me ? "Toi" : x.name)).join(", ")}>
            <Users className="size-3.5" />
            {people.length}
          </span>
        )}
        <button type="button" onClick={() => setSmall(true)} aria-label="Réduire l'appel" data-tip="Réduire l'appel" className="press flex size-8 items-center justify-center rounded-full text-ink-2 hover:bg-white/10 hover:text-ink">
          <Minimize2 className="size-4" />
        </button>
      </header>

      <div className="relative min-h-0 flex-1 px-2 max-md:px-1.5">{stage()}</div>

      {blocked && (
        <button type="button" data-call-sound="" onClick={unblock} className="press absolute top-16 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-full bg-white px-4 py-2 text-[13px] font-medium text-[#181715] shadow-lg max-md:top-[calc(env(safe-area-inset-top)+60px)] max-md:left-4 max-md:translate-x-0">
          <Blocked className="size-4" />
          {blocked}
        </button>
      )}

      <footer className="relative flex shrink-0 items-center justify-center gap-2.5 px-3 py-3 max-md:gap-3 max-md:pt-3.5 max-md:pb-3">
        {devicesOpen && room && <DeviceMenu room={room} onClose={closeDevices} />}
        <Control label={micOn ? "Couper le micro (M)" : "Rétablir le micro (M)"} on={micOn} onClick={() => void toggleMic()} disabled={!room}>
          {micOn ? <Mic className="size-5" /> : <MicOff className="size-5" />}
        </Control>
        <Control label={cameraOn ? "Couper la caméra (V)" : "Allumer la caméra (V)"} on={cameraOn} onClick={() => void toggleCamera()} disabled={!room}>
          {cameraOn ? <Video className="size-5" /> : <VideoOff className="size-5" />}
        </Control>
        {touch && cameraOn && (
          <Control label="Changer de caméra" onClick={() => void flip()}>
            <SwitchCamera className="size-5" />
          </Control>
        )}
        {canShare && (
          <Control label={screenOn ? "Arrêter le partage d'écran" : "Partager mon écran"} on={!screenOn} onClick={() => void toggleScreen()} disabled={!room}>
            <MonitorUp className="size-5" />
          </Control>
        )}
        {!touch && (
          <Control label="Micro, caméra et haut-parleur" expanded={devicesOpen} onClick={() => setDevicesOpen((o) => !o)} disabled={!room}>
            <ChevronUp className={cn("size-5 transition-transform", devicesOpen && "rotate-180")} />
          </Control>
        )}
        <Control label="Quitter l'appel" danger onClick={hangUp}>
          <PhoneOff className="size-5" />
        </Control>
      </footer>
    </div>
  );

  return (
    <>
      {small ? reduced() : large()}
      {/* The voices, once, at a place that does not change between the large and the reduced call: moved, each would be cut for an instant at every switch. */}
      <div hidden>{others.flatMap((x) => [...x.p.audioTrackPublications.values()].map((pub) => pub.track && <Sound key={pub.trackSid} track={pub.track} />))}</div>
    </>
  );
}
