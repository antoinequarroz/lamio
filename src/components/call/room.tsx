"use client";

import { DisconnectReason, facingModeFromLocalTrack, Room, RoomEvent, supportsAudioOutputSelection, Track, VideoPresets, type LocalVideoTrack, type Participant } from "livekit-client";
import { Check, ChevronUp, Maximize2, Mic, MicOff, Minimize2, MonitorUp, PhoneOff, SwitchCamera, Users, Video, VideoOff, Volume2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";
import { useApp, type OpenCall } from "@/lib/store";
import { cn, ofName } from "@/lib/utils";
import { Face } from "./face";
import { cue, startTone } from "./ring";

/** How long my call rings before it reads "Pas de réponse" (the server's RING_MS). */
const RING_MS = 45_000;

type Phase = "connecting" | "live" | "reconnecting" | "failed";

/** What went wrong with the microphone or the camera, said so that it can be fixed. */
function deviceProblem(what: "micro" | "caméra" | "partage d'écran", err: unknown): string {
  const name = (err as { name?: string })?.name ?? "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return what === "partage d'écran" ? "Partage d'écran refusé." : `Lamio n'a pas accès à ${what === "micro" ? "ton micro" : "ta caméra"}. Autorise-${what === "micro" ? "le" : "la"} pour Lamio dans les réglages de l'appareil, puis réessaie.`;
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") return what === "micro" ? "Aucun micro trouvé sur cet appareil." : "Aucune caméra trouvée sur cet appareil.";
  if (name === "NotReadableError") return `${what === "micro" ? "Le micro" : "La caméra"} est déjà pris par une autre application.`;
  return `Impossible d'ouvrir ${what === "micro" ? "le micro" : what === "caméra" ? "la caméra" : "le partage d'écran"}.`;
}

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
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    track.attach(el);
    // Not every browser says when the first picture of a live stream is there: shown anyway after a moment.
    const timer = window.setTimeout(() => setReady(true), 1200);
    return () => {
      window.clearTimeout(timer);
      track.detach(el);
    };
  }, [track]);
  return (
    <video
      ref={ref}
      autoPlay
      playsInline
      muted
      onLoadedData={() => setReady(true)}
      onPlaying={() => setReady(true)}
      className={cn("size-full bg-black transition-opacity duration-300", ready ? "opacity-100" : "opacity-0", fit === "cover" ? "object-cover" : "object-contain", mirror && "call-mirror", className)}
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

/** A round button of the call's bar. `on` false: the thing is off (white on dark becomes dark on white). */
function Control({ label, on = true, danger, onClick, children, disabled }: { label: string; on?: boolean; danger?: boolean; onClick: () => void; children: React.ReactNode; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      aria-pressed={danger ? undefined : on}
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
    const onDown = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && onClose();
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
// call is there to keep writing while talking) and of the phone's tab bar.
const CORNERS: Record<Corner, string> = {
  tl: "top-[98px] left-5 max-md:top-[calc(env(safe-area-inset-top)+58px)] max-md:left-3",
  tr: "top-[98px] right-5 max-md:top-[calc(env(safe-area-inset-top)+58px)] max-md:right-3",
  bl: "bottom-[116px] left-5 max-md:bottom-[calc(env(safe-area-inset-bottom)+92px)] max-md:left-3",
  br: "bottom-[116px] right-5 max-md:bottom-[calc(env(safe-area-inset-bottom)+92px)] max-md:right-3",
};

/**
 * The reduced call sits in a corner of the window and is dragged to another one, like the
 * picture-in-picture of a phone: wherever it is dropped, it glides to the nearest corner, and it
 * comes back there the next time.
 */
function useCorner() {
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
      if (!moved && Math.abs(dx) + Math.abs(dy) < 8) return;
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
      const next = `${from.top + from.height / 2 < window.innerHeight / 2 ? "t" : "b"}${from.left + from.width / 2 < window.innerWidth / 2 ? "l" : "r"}` as Corner;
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
 */
export default function CallRoom({ call, onLeave }: { call: OpenCall; onLeave: () => void }) {
  const { me, users, userById, listen, conversations, titleOf } = useApp();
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
  const [startedAt] = useState(() => Date.now());
  const [busy, setBusy] = useState<"mic" | "camera" | "screen" | "flip" | null>(null);
  const [devicesOpen, setDevicesOpen] = useState(false);
  const closeDevices = useCallback(() => setDevicesOpen(false), []);
  const pip = useCorner();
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
  useEffect(() => {
    window.addEventListener("pagehide", callOff);
    return () => window.removeEventListener("pagehide", callOff);
  }, [callOff]);
  const leave = useRef(onLeave);
  leave.current = () => {
    callOff();
    onLeave();
  };

  // Entering the room, and leaving it when the screen goes away.
  useEffect(() => {
    let gone = false;
    const eco = call.entry.quality === "eco";
    const r = new Room({
      adaptiveStream: true,
      dynacast: true,
      audioCaptureDefaults: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      videoCaptureDefaults: { resolution: (eco ? VideoPresets.h360 : VideoPresets.h720).resolution, facingMode: "user" },
      publishDefaults: { simulcast: true, dtx: true, red: true, videoEncoding: (eco ? VideoPresets.h360 : VideoPresets.h720).encoding, videoSimulcastLayers: eco ? [VideoPresets.h180] : [VideoPresets.h180, VideoPresets.h360] },
    });
    const changed = () => !gone && refresh();
    for (const e of [RoomEvent.TrackSubscribed, RoomEvent.TrackUnsubscribed, RoomEvent.TrackMuted, RoomEvent.TrackUnmuted, RoomEvent.TrackPublished, RoomEvent.TrackUnpublished, RoomEvent.LocalTrackPublished, RoomEvent.LocalTrackUnpublished, RoomEvent.ActiveSpeakersChanged, RoomEvent.AudioPlaybackStatusChanged, RoomEvent.ParticipantNameChanged, RoomEvent.ActiveDeviceChanged] as const) r.on(e, changed);
    r.on(RoomEvent.ParticipantConnected, () => {
      if (gone) return;
      cue("join");
      setAnswered(true);
      refresh();
    });
    r.on(RoomEvent.ParticipantDisconnected, () => {
      if (gone) return;
      cue("leave");
      refresh();
    });
    r.on(RoomEvent.Reconnecting, () => !gone && setPhase("reconnecting"));
    r.on(RoomEvent.SignalReconnecting, () => !gone && setPhase("reconnecting"));
    r.on(RoomEvent.Reconnected, () => !gone && setPhase("live"));
    r.on(RoomEvent.Disconnected, (reason?: DisconnectReason) => {
      if (gone || reason === DisconnectReason.CLIENT_INITIATED) return;
      // The room let go of me: say why, and close the screen.
      const why =
        reason === DisconnectReason.DUPLICATE_IDENTITY ? "Tu as rejoint cet appel sur un autre appareil."
        : reason === DisconnectReason.ROOM_DELETED || reason === DisconnectReason.ROOM_CLOSED ? "L'appel a été fermé."
        : reason === DisconnectReason.PARTICIPANT_REMOVED ? "Tu as été retiré de l'appel."
        : "La connexion à l'appel est perdue.";
      toast(why);
      cue("leave");
      leave.current();
    });

    void (async () => {
      try {
        await r.connect(call.entry.url, call.entry.token);
      } catch (err) {
        if (gone) return;
        setPhase("failed");
        setProblem(/token|401|403|unauthor/i.test(String((err as Error)?.message)) ? "L'entrée dans l'appel a expiré. Ferme et rejoins à nouveau." : "Impossible de joindre le serveur d'appel. Vérifie ta connexion.");
        return;
      }
      if (gone) return void r.disconnect();
      setRoom(r);
      setPhase("live");
      setSince(Date.now());
      if (r.remoteParticipants.size) setAnswered(true);
      // The microphone, then the camera: each may be refused, the call goes on without it.
      try {
        await r.localParticipant.setMicrophoneEnabled(true);
      } catch (err) {
        if (!gone) toast.error(deviceProblem("micro", err), { duration: 9000 });
      }
      if (call.video && !gone) {
        try {
          await r.localParticipant.setCameraEnabled(true);
        } catch (err) {
          if (!gone) toast.error(deviceProblem("caméra", err), { duration: 9000 });
        }
      }
      if (!gone) refresh();
    })();

    return () => {
      gone = true;
      r.removeAllListeners();
      void r.disconnect();
    };
  }, [call.slug, call.entry.url, call.entry.token, call.entry.quality, call.video]);

  // The clock of the call, and "Pas de réponse" once it has rung long enough.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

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
  // nobody is coming, the screen closes.
  const alone = useRef(true);
  useEffect(
    () =>
      listen((event) => {
        if (event.type !== "call" || event.slug !== call.slug || event.userId === me.id) return;
        if (event.action === "declined") setDeclinedBy((ids) => (ids.includes(event.userId) ? ids : [...ids, event.userId]));
        else if (event.action === "cancelled" && alone.current) {
          toast(`${userById(event.userId)?.name.split(" ")[0] ?? "L'autre personne"} a raccroché.`);
          leave.current();
        }
      }),
    [listen, call.slug, me.id, userById],
  );
  // Called one person, who declined: nothing left to wait for.
  useEffect(() => {
    if (!everyoneDeclined || answered) return;
    cue("leave");
    const timer = setTimeout(() => leave.current(), 2600);
    return () => clearTimeout(timer);
  }, [everyoneDeclined, answered]);

  const idOf = useCallback((name: string, fallback: string) => users.find((u) => u.name === name)?.id ?? fallback, [users]);

  const people: Person[] = room
    ? [{ p: room.localParticipant, id: me.id, name: me.name, me: true }, ...[...room.remoteParticipants.values()].map((p) => ({ p: p as Participant, id: idOf(p.name ?? "", p.identity), name: p.name || "Invité", me: false }))]
    : [];
  const mine = people[0];
  const others = people.slice(1);
  alone.current = others.length === 0;
  // The other person of a direct call left: said for a moment, then the call is over for me too.
  const left = direct && answered && phase === "live" && others.length === 0;
  useEffect(() => {
    if (!left) return;
    const timer = setTimeout(() => leave.current(), 2600);
    return () => clearTimeout(timer);
  }, [left]);
  const sharing = people.find((x) => screenOf(x.p));
  const local = room?.localParticipant;
  const micOn = !!local?.isMicrophoneEnabled;
  const cameraOn = !!local?.isCameraEnabled;
  const screenOn = !!local?.isScreenShareEnabled;
  const cameraTrack = local?.getTrackPublication(Track.Source.Camera)?.videoTrack as LocalVideoTrack | undefined;
  const front = !cameraTrack || facingModeFromLocalTrack(cameraTrack).facingMode !== "environment";
  const touch = typeof window !== "undefined" && window.matchMedia("(hover: none)").matches;
  const canShare = !touch && typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getDisplayMedia === "function";

  const run = async (what: NonNullable<typeof busy>, fn: () => Promise<unknown>, onError: (err: unknown) => string) => {
    if (busy) return;
    setBusy(what);
    try {
      await fn();
    } catch (err) {
      toast.error(onError(err), { duration: 8000 });
    } finally {
      setBusy(null);
      refresh();
    }
  };
  const toggleMic = () => local && run("mic", () => local.setMicrophoneEnabled(!micOn), (e) => deviceProblem("micro", e));
  const toggleCamera = () => local && run("camera", () => local.setCameraEnabled(!cameraOn), (e) => deviceProblem("caméra", e));
  const toggleScreen = () => local && run("screen", () => local.setScreenShareEnabled(!screenOn, { audio: true }), (e) => deviceProblem("partage d'écran", e));
  const flip = () => cameraTrack && run("flip", () => cameraTrack.restartTrack({ facingMode: front ? "environment" : "user" }), () => "Impossible de changer de caméra.");
  const hangUp = () => {
    cue("leave");
    leave.current();
  };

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

  const status =
    phase === "connecting" ? "Connexion…"
    : phase === "failed" ? "Appel impossible"
    : phase === "reconnecting" ? "Reconnexion…"
    : everyoneDeclined && !answered ? "Appel refusé"
    : ringing ? "Sonnerie…"
    : noAnswer && !others.length ? "Pas de réponse"
    : since ? clock(now - since) : "";

  // Small, in a corner: the person who talks (or me), and the two buttons that matter.
  if (small) {
    const shown = others.find((x) => x.p.isSpeaking) ?? others[0] ?? mine;
    const screen = sharing && screenOf(sharing.p);
    return (
      <div ref={pip.ref} data-call="small" onPointerDown={pip.onPointerDown} onClickCapture={pip.onClickCapture} className={cn("fixed z-50 touch-none", CORNERS[pip.corner])}>
        <div role="dialog" aria-label={`Appel ${title}, réduit`} className="call-dark call-in relative h-[190px] w-[300px] overflow-hidden rounded-2xl border border-line-strong bg-bg shadow-[0_24px_60px_-18px_rgba(0,0,0,0.6)] max-md:h-[176px] max-md:w-[124px]">
          <button type="button" onClick={() => setSmall(false)} aria-label="Agrandir l'appel" className="absolute inset-0 cursor-grab active:cursor-grabbing">
            {screen ? <Picture track={screen} fit="contain" /> : shown ? <Tile person={shown} mirror={shown.me && front} compact label={false} flat className="size-full" /> : <span className="flex size-full items-center justify-center px-3 text-center text-[12px] text-ink-2">{status}</span>}
          </button>
          <span className="pointer-events-none absolute top-2 left-2 flex max-w-[calc(100%-52px)] items-center gap-1.5 rounded-full bg-black/55 px-2 py-0.5 text-[11px] font-medium text-white">
            <span className={cn("size-1.5 shrink-0 rounded-full", phase === "live" ? "bg-ok" : "bg-warn")} />
            <span className="tabular truncate">{status || title}</span>
          </span>
          <button type="button" onClick={() => setSmall(false)} aria-label="Agrandir l'appel" title="Agrandir" className="press absolute top-1.5 right-1.5 flex size-7 items-center justify-center rounded-full bg-black/55 text-white hover:bg-black/75">
            <Maximize2 className="size-3.5" />
          </button>
          <div className="absolute inset-x-0 bottom-2 flex items-center justify-center gap-2">
            <button type="button" onClick={() => void toggleMic()} aria-label={micOn ? "Couper le micro" : "Rétablir le micro"} aria-pressed={micOn} className={cn("press flex size-9 items-center justify-center rounded-full", micOn ? "bg-black/55 text-white hover:bg-black/75" : "bg-white text-[#181715]")}>
              {micOn ? <Mic className="size-4" /> : <MicOff className="size-4" />}
            </button>
            <button type="button" onClick={hangUp} aria-label="Quitter l'appel" className="press flex size-9 items-center justify-center rounded-full bg-danger text-white hover:brightness-110">
              <PhoneOff className="size-4" />
            </button>
          </div>
          {others.map((x) => [...x.p.audioTrackPublications.values()].map((pub) => pub.track && <Sound key={pub.trackSid} track={pub.track} />))}
        </div>
      </div>
    );
  }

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
                  : left ? "A quitté l'appel."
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

  const muted = room && !room.canPlaybackAudio;

  return (
    <div role="dialog" aria-label={`Appel ${title}`} data-call="large" className="call-dark call-in fixed inset-3 z-50 flex flex-col overflow-hidden rounded-[22px] border border-line-strong bg-bg shadow-[0_30px_80px_-20px_rgba(0,0,0,0.6)] max-md:inset-0 max-md:rounded-none max-md:border-0 max-md:pt-[env(safe-area-inset-top)] max-md:pb-[env(safe-area-inset-bottom)]">
      <header className="flex h-12 shrink-0 items-center gap-2.5 px-4 max-md:h-11 max-md:px-3">
        <span className={cn("size-2 shrink-0 rounded-full", phase === "live" ? "bg-ok" : phase === "failed" ? "bg-danger" : "animate-pulse bg-warn")} aria-hidden />
        <span className="min-w-0 truncate text-[14px] font-medium">{title}</span>
        <span className="tabular shrink-0 text-[13px] text-ink-2" aria-live="polite">
          {status}
        </span>
        <span className="flex-1" />
        {people.length > 1 && (
          <span className="flex items-center gap-1 rounded-full bg-white/[0.08] px-2.5 py-1 text-[12px] font-medium text-ink-2" title={people.map((x) => (x.me ? "Toi" : x.name)).join(", ")}>
            <Users className="size-3.5" />
            {people.length}
          </span>
        )}
        <button type="button" onClick={() => setSmall(true)} aria-label="Réduire l'appel" title="Réduire l'appel" className="press flex size-8 items-center justify-center rounded-full text-ink-2 hover:bg-white/10 hover:text-ink">
          <Minimize2 className="size-4" />
        </button>
      </header>

      <div className="relative min-h-0 flex-1 px-2 max-md:px-1.5">{stage()}</div>

      {muted && (
        <button type="button" onClick={() => void room.startAudio().then(refresh)} className="press absolute top-16 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-full bg-white px-4 py-2 text-[13px] font-medium text-[#181715] shadow-lg max-md:top-[calc(env(safe-area-inset-top)+60px)] max-md:left-4 max-md:translate-x-0">
          <Volume2 className="size-4" />
          Activer le son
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
          <Control label="Micro, caméra et haut-parleur" onClick={() => setDevicesOpen((o) => !o)} disabled={!room}>
            <ChevronUp className={cn("size-5 transition-transform", devicesOpen && "rotate-180")} />
          </Control>
        )}
        <Control label="Quitter l'appel" danger onClick={hangUp}>
          <PhoneOff className="size-5" />
        </Control>
      </footer>

      {others.map((x) => [...x.p.audioTrackPublications.values()].map((pub) => pub.track && <Sound key={pub.trackSid} track={pub.track} />))}
    </div>
  );
}

