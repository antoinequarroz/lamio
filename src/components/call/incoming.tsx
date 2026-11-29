"use client";

import { Phone, PhoneOff, Video } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { askAttention, bringToFront, stopAttention } from "@/lib/native";
import { deviceNotify } from "@/lib/notifications";
import { useApp } from "@/lib/store";
import type { CallStatus, RingingCall } from "@/lib/types";
import { api, cn, ofName } from "@/lib/utils";
import { Face } from "./face";
import { startTone, unlockSound } from "./ring";

/** How long a call rings (the server's RING_MS), and when to start asking whether the caller is still there. */
const RING_MS = 45_000;
const GRACE_MS = 8_000;
const STATUS_MS = 4_000;

/**
 * Incoming calls. A call started in a direct conversation or a small private channel rings here like
 * a phone: who calls, a ringtone, "Refuser" and "Accepter" (the whole screen on a phone, a card in
 * the corner on a computer). A call started in a public channel only shows an invitation.
 *
 * The server decides what rings (ringingCalls in server/db.ts): this asks it when a call's message
 * arrives, and each time the app comes back to the front, because the iPhone's notification of a
 * call opens the app after the live event was sent.
 */
export function CallRinger() {
  const { me, calls, call: open, listen, joinCall, startCall, userById, conversations, titleOf } = useApp();
  const [ringing, setRinging] = useState<RingingCall[]>([]);
  /** Calls I answered, declined or let ring out on this device: never shown again. */
  const done = useRef(new Set<string>());
  const latest = useRef({ conversations, titleOf, userById, open, ringing });
  latest.current = { conversations, titleOf, userById, open, ringing };

  const drop = useCallback((slug: string) => {
    done.current.add(slug);
    setRinging((list) => list.filter((r) => r.call.slug !== slug));
  }, []);

  const check = useCallback(async () => {
    try {
      const { calls: list } = await api<{ calls: RingingCall[] }>("/api/calls/ringing");
      const fresh = list.filter((r) => !done.current.has(r.call.slug) && latest.current.open?.slug !== r.call.slug);
      setRinging(fresh);
      return fresh;
    } catch {
      return [];
    }
  }, []);

  // The first touch of the page lets the ringtone play later.
  useEffect(() => {
    const unlock = () => unlockSound();
    window.addEventListener("pointerdown", unlock, { once: true });
    window.addEventListener("keydown", unlock, { once: true });
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, []);

  // When the app opens or comes back to the front: is something ringing?
  useEffect(() => {
    if (!calls) return;
    void check();
    const onVisible = () => !document.hidden && void check();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [calls, check]);

  const accept = useCallback(
    async (r: RingingCall, video: boolean) => {
      drop(r.call.slug);
      await joinCall(r.call, { video, conversationId: r.conversationId });
    },
    [drop, joinCall],
  );
  const decline = useCallback(
    (r: RingingCall) => {
      drop(r.call.slug);
      api(`/api/calls/${encodeURIComponent(r.call.slug)}/decline`, { method: "POST" }).catch(() => {});
    },
    [drop],
  );
  /** It stopped ringing before I answered: it stays as a missed call, one touch away from calling back. */
  const missed = useCallback(
    (r: RingingCall) => {
      drop(r.call.slug);
      const title = `Appel manqué ${ofName(latest.current.userById(r.fromId)?.name ?? "quelqu'un")}`;
      const back = () => void startCall(r.conversationId, r.call.video !== false);
      toast(title, { id: `missed:${r.call.slug}`, duration: 12_000, action: { label: "Rappeler", onClick: back } });
      // Lamio behind other windows: the notification that said "t'appelle" now says what happened.
      if (document.hidden) deviceNotify(title, "Ouvre Lamio pour rappeler.", `call${r.call.slug}`, bringToFront);
    },
    [drop, startCall],
  );

  useEffect(
    () =>
      listen((event) => {
        if (event.type === "call") {
          // The caller hung up before I answered: it stops ringing at once.
          if (event.action === "cancelled" && event.userId !== me.id) {
            const r = latest.current.ringing.find((x) => x.call.slug === event.slug);
            if (r) missed(r);
            // Not on screen yet (its message is on its way): it will not ring when it arrives.
            else done.current.add(event.slug);
          }
          // Answered or declined on another of my devices: this one stops ringing.
          else if (event.userId === me.id) drop(event.slug);
          return;
        }
        if (event.type === "resync") return void check();
        if (event.type !== "message" || !event.message.call || event.message.userId === me.id) return;
        const m = event.message;
        const info = m.call!;
        void check().then((list) => {
          const author = latest.current.userById(m.userId)?.name ?? "Quelqu'un";
          const conversation = latest.current.conversations.find((c) => c.id === m.conversationId);
          const where = conversation ? latest.current.titleOf(conversation) : "";
          const rings = list.find((r) => r.call.slug === info.slug);
          const kind = info.video === false ? "Appel audio" : "Appel vidéo";
          if (rings) {
            // It rings on screen; when Lamio is behind other windows, the Mac says so too.
            if (document.hidden || !document.hasFocus()) {
              askAttention();
              deviceNotify(`${author} t'appelle`, `${kind} dans Lamio`, `call${info.slug}`, () => {
                bringToFront();
                void accept(rings, info.video !== false);
              });
            }
            return;
          }
          // A public channel: an invitation, nothing rings.
          const join = () => void joinCall(info, { conversationId: m.conversationId });
          if (document.hidden) deviceNotify(`${author} lance un appel`, where, `call${info.slug}`, join);
          else toast(`${author} lance un ${kind.toLowerCase()}`, { id: `call:${info.slug}`, description: where, duration: 30_000, action: { label: "Rejoindre", onClick: join } });
        });
      }),
    [listen, me.id, check, drop, missed, accept, joinCall],
  );

  // A call stops ringing by itself: the caller hung up, or nobody answered in time.
  useEffect(() => {
    if (!ringing.length) return;
    const timer = setInterval(() => {
      for (const r of ringing) {
        const age = Date.now() - Date.parse(r.at);
        if (age >= RING_MS) missed(r);
        else if (age >= GRACE_MS) {
          api<CallStatus>(`/api/calls/${encodeURIComponent(r.call.slug)}`).then(
            (s) => (s.live === 0 || (s.status !== "open" && s.status !== "upcoming")) && !done.current.has(r.call.slug) && missed(r),
            () => undefined,
          );
        }
      }
    }, STATUS_MS);
    return () => clearInterval(timer);
  }, [ringing, missed]);

  // The ringtone, as long as something rings and I am not already talking to someone.
  const sounding = ringing.length > 0 && !open;
  useEffect(() => {
    if (!sounding) return;
    const stop = startTone("incoming");
    return () => {
      stop();
      stopAttention();
    };
  }, [sounding]);

  if (!ringing.length) return null;

  return (
    <div className="md:fixed md:top-4 md:right-4 md:z-[60] md:flex md:flex-col md:gap-2">
      {ringing.map((r) => {
        const from = userById(r.fromId);
        const name = from?.name ?? "Quelqu'un";
        const conversation = conversations.find((c) => c.id === r.conversationId);
        const video = r.call.video !== false;
        const where = conversation?.kind === "channel" ? ` · ${titleOf(conversation)}` : "";
        return (
          <div
            key={r.call.slug}
            role="alertdialog"
            aria-label={`${name} t'appelle`}
            data-call={open ? undefined : "ringing"}
            // A phone shows the call on the whole screen (unless I am in a call already); a computer, as a card in the corner.
            className={cn(
              "call-dark call-in flex border border-line-strong bg-bg shadow-[0_30px_80px_-20px_rgba(0,0,0,0.65)] max-md:fixed max-md:z-[60]",
              "md:w-[360px] md:items-center md:gap-3.5 md:rounded-[22px] md:p-3.5",
              open
                ? "max-md:inset-x-2 max-md:top-[calc(env(safe-area-inset-top)+8px)] max-md:items-center max-md:gap-3 max-md:rounded-[22px] max-md:p-3"
                : "max-md:inset-0 max-md:flex-col max-md:items-center max-md:border-0 max-md:bg-[radial-gradient(90%_60%_at_50%_30%,#2a2147,#0f0f0e_70%)] max-md:px-8 max-md:pt-[calc(env(safe-area-inset-top)+72px)] max-md:pb-[calc(env(safe-area-inset-bottom)+44px)]",
            )}
          >
            <span className={cn("relative shrink-0", open ? "[--ripple:1.4]" : "max-md:mb-7 md:[--ripple:1.4]")}>
              <span className="call-ripple" />
              <span className="call-ripple" />
              <span className="call-ripple" />
              <Face id={from?.id ?? r.fromId} name={name} solid className={cn("size-12 text-[16px]", !open && "max-md:size-[124px] max-md:text-[42px]")} />
            </span>
            <div className={cn("min-w-0 flex-1", !open && "max-md:flex-none max-md:text-center")}>
              <p className={cn("truncate text-[15px] font-semibold", !open && "max-md:font-display max-md:text-[36px] max-md:leading-tight max-md:font-normal")}>{name}</p>
              <p className={cn("flex items-center gap-1.5 truncate text-[12.5px] text-ink-2", !open && "max-md:mt-2 max-md:justify-center max-md:text-[16px]")}>
                {video ? <Video className="size-3.5 shrink-0" /> : <Phone className="size-3.5 shrink-0" />}
                {video ? "Appel vidéo Lamio" : "Appel audio Lamio"}
                {where}
              </p>
            </div>
            {!open && <span className="flex-1 md:hidden" />}
            {video && !open && (
              <button type="button" onClick={() => void accept(r, false)} className="press mb-9 rounded-full bg-white/10 px-4 py-2 text-[14px] font-medium text-white md:hidden">
                Répondre sans la caméra
              </button>
            )}
            <div className={cn("flex shrink-0 items-center gap-2", !open && "max-md:w-full max-md:justify-between max-md:px-4")}>
              <RingButton label="Refuser" tone="decline" big={!open} onClick={() => decline(r)}>
                <PhoneOff className={cn("size-[18px]", !open && "max-md:size-7")} />
              </RingButton>
              <RingButton label="Accepter" tone="accept" big={!open} onClick={() => void accept(r, video)}>
                {video ? <Video className={cn("size-[18px]", !open && "max-md:size-7")} /> : <Phone className={cn("size-[18px]", !open && "max-md:size-7")} />}
              </RingButton>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function RingButton({ label, tone, big, onClick, children }: { label: string; tone: "accept" | "decline"; big: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} title={label} className={cn("press group flex flex-col items-center gap-2 outline-none", big && "max-md:w-[84px]")}>
      <span
        className={cn(
          "flex size-11 items-center justify-center rounded-full text-white group-focus-visible:ring-2 group-focus-visible:ring-white",
          tone === "accept" ? "call-nudge bg-ok hover:brightness-110" : "bg-danger hover:brightness-110",
          big && "max-md:size-[72px]",
        )}
      >
        {children}
      </span>
      {big && <span className="text-[13.5px] text-white/80 md:hidden">{label}</span>}
    </button>
  );
}
