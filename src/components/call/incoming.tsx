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
import { declinedBy, GRACE_MS, RING_MS, ringEnd, ringLook, someoneIn, worthJoining } from "./rules";

/** How often a call that rings here looks at its room. */
const STATUS_MS = 4_000;

const look = (slug: string) => api<CallStatus>(`/api/calls/${encodeURIComponent(slug)}`);

/**
 * Incoming calls. A call started in a direct conversation or a small private channel rings here like
 * a phone: who calls, a ringtone, "Refuser" and "Accepter" (the whole screen on a phone, a card in
 * the corner on a computer). A call started in a public channel only shows an invitation.
 *
 * The server decides what rings (ringingCalls in server/db.ts): this asks it when a call's message
 * arrives, each time the app comes back to the front, because the iPhone's notification of a call
 * opens the app after the live event was sent, and after a cut of the live events.
 */
export function CallRinger() {
  const { me, calls, call: open, listen, joinCall, startCall, endCall, userById, conversations, titleOf } = useApp();
  const [ringing, setRinging] = useState<RingingCall[]>([]);
  /** Calls that are settled for this device (answered, declined, rung out, no longer ringing for me on the server): never shown again. */
  const done = useRef(new Set<string>());
  /**
   * When each call stops ringing, on this device's clock: counted from what the server says is left
   * when it answers (the clock of a device may be wrong, the pace at which it runs is not).
   */
  const ends = useRef(new Map<string, number>());
  /** How many looks in a row found the room of a call empty (see ringLook). */
  const empties = useRef(new Map<string, number>());
  /** The notification that says a call rings: taken away when it no longer does. */
  const notices = useRef(new Map<string, { close: () => void }>());
  /** The calls I am answering: a second press does nothing, and they neither show nor sound meanwhile. */
  const answering = useRef(new Set<string>());
  const [pending, setPending] = useState<string[]>([]);
  const latest = useRef({ conversations, titleOf, userById, open, ringing });
  latest.current = { conversations, titleOf, userById, open, ringing };

  const drop = useCallback((slug: string) => {
    done.current.add(slug);
    ends.current.delete(slug);
    empties.current.delete(slug);
    notices.current.get(slug)?.close();
    notices.current.delete(slug);
    setRinging((list) => (list.some((r) => r.call.slug === slug) ? list.filter((r) => r.call.slug !== slug) : list));
  }, []);

  /**
   * It stopped ringing before I answered: it stays as a missed call, one touch away from calling
   * back. `on`: others are talking in it (a channel where someone else answered): not missed, on,
   * and one touch away from joining it.
   */
  const missed = useCallback(
    (r: RingingCall, on = false) => {
      drop(r.call.slug);
      const { userById, conversations, titleOf } = latest.current;
      const conversation = conversations.find((c) => c.id === r.conversationId);
      const where = conversation ? titleOf(conversation) : "";
      const join = () => void joinCall(r.call, { conversationId: r.conversationId });
      // The person who called may still be waiting in the call: calling back joins it instead of
      // ringing them in another one. (A call that rings for me is answered by the server itself.)
      const back = async () => ((await look(r.call.slug).then(someoneIn, () => false)) ? join() : void startCall(r.conversationId, r.call.video !== false));
      const title = on ? "Appel en cours" : `Appel manqué ${ofName(userById(r.fromId)?.name ?? "quelqu'un")}`;
      toast(title, { id: `missed:${r.call.slug}`, description: on ? where : undefined, duration: 12_000, action: on ? { label: "Rejoindre", onClick: join } : { label: "Rappeler", onClick: () => void back() } });
      // Lamio behind other windows: the notification that said "t'appelle" now says what happened.
      if (document.hidden) deviceNotify(title, on ? [where, "Ouvre Lamio pour rejoindre."].filter(Boolean).join(" · ") : "Ouvre Lamio pour rappeler.", `call${r.call.slug}`, bringToFront);
    },
    [drop, joinCall, startCall],
  );

  /**
   * A call stops ringing here without an answer from this device: it rang its time, or the server no
   * longer lists it as ringing for me. Off the screen at once. What was said about it may never have
   * got here (a cut of the live events, a page that slept): its state says what it became.
   */
  const settle = useCallback(
    (r: RingingCall) => {
      const slug = r.call.slug;
      // What this device still counted for it: read before the ring is dropped.
      const left = (ends.current.get(slug) ?? 0) - Date.now();
      drop(slug);
      const say = (s: CallStatus | null) => {
        // Entered meanwhile by another way (its card in the conversation): nothing to say about the call I am in.
        if (latest.current.open?.slug === slug) return;
        const direct = latest.current.conversations.find((c) => c.id === r.conversationId)?.kind === "dm";
        const what = ringEnd(s, left, me.id, direct);
        if (what !== "quiet") missed(r, what === "on");
      };
      look(slug).then(say, () => say(null));
    },
    [drop, missed, me.id],
  );

  /** Asks the server what rings for me. Null when it could not be asked. */
  const check = useCallback(async () => {
    try {
      const { calls: list } = await api<{ calls: RingingCall[] }>("/api/calls/ringing");
      const fresh = list.filter((r) => !done.current.has(r.call.slug) && latest.current.open?.slug !== r.call.slug);
      // This answer and the call's message both got here a little after the truth: the earlier end is the nearer one.
      for (const r of fresh) ends.current.set(r.call.slug, Math.min(ends.current.get(r.call.slug) ?? Infinity, Date.now() + r.ringsFor));
      // What rang here and is no longer listed. Not the call I am answering: the server stops
      // ringing me while it takes my entry, and its card must come back if I do not get in.
      const gone = latest.current.ringing.filter((r) => !list.some((x) => x.call.slug === r.call.slug) && !done.current.has(r.call.slug) && !answering.current.has(r.call.slug));
      // The answer adds and refreshes, it takes nothing away by itself: a ring leaves the list by
      // `drop` alone (its notification goes with it), and what is no longer listed is not forgotten
      // without a word.
      setRinging((now) => [...fresh, ...now.filter((r) => !fresh.some((x) => x.call.slug === r.call.slug))]);
      for (const r of gone) settle(r);
      return fresh;
    } catch {
      return null;
    }
  }, [settle]);

  // Every touch of the page lets the ringtone play later. A finger that lands (pointerdown) is no
  // touch yet for a browser, the finger that lifts is; and the app's own handlers stop some of these
  // on their way up: heard on the way down.
  useEffect(() => {
    const unlock = () => unlockSound();
    const touches = ["pointerup", "touchend", "click", "keydown"] as const;
    for (const type of touches) window.addEventListener(type, unlock, { capture: true, passive: true });
    return () => {
      for (const type of touches) window.removeEventListener(type, unlock, { capture: true });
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

  // The call I am in is settled here, whichever way I got into it (its card in the conversation,
  // or my own call that the server answered with the one that rang for me): it rings no more, and
  // is not said "missed" when its ring time is over. The server says so too ("answered"), but that
  // event may be lost in a cut.
  const inSlug = open?.slug;
  useEffect(() => {
    if (inSlug) drop(inSlug);
  }, [inSlug, drop]);

  const accept = useCallback(
    async (r: RingingCall, video: boolean) => {
      const slug = r.call.slug;
      if (answering.current.has(slug)) return;
      answering.current.add(slug);
      setPending([...answering.current]);
      // Like a phone: taking this call hangs up the one I am in (its screen calls it off if it still rings people).
      if (latest.current.open) endCall();
      const ok = await joinCall(r.call, { video, conversationId: r.conversationId });
      answering.current.delete(slug);
      setPending([...answering.current]);
      // The ring is over once I am in, not before: when I could not get in, its card comes back (and
      // the next look at the call turns it into "Appel manqué" if it is over).
      if (ok) drop(slug);
    },
    [drop, endCall, joinCall],
  );
  const decline = useCallback(
    (r: RingingCall) => {
      drop(r.call.slug);
      api(`/api/calls/${encodeURIComponent(r.call.slug)}/decline`, { method: "POST" }).catch(() => {});
    },
    [drop],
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
        const heard = Date.now();
        // For all this device knows the call starts ringing now; the server says better when it answers.
        if (!ends.current.has(info.slug)) ends.current.set(info.slug, heard + RING_MS);
        void check().then((list) => {
          const author = latest.current.userById(m.userId)?.name ?? "Quelqu'un";
          const conversation = latest.current.conversations.find((c) => c.id === m.conversationId);
          const where = conversation ? latest.current.titleOf(conversation) : "";
          const rings = list?.find((r) => r.call.slug === info.slug);
          const kind = info.video === false ? "Appel audio" : "Appel vidéo";
          if (rings) {
            // It rings on screen; when Lamio is behind other windows, the Mac says so too.
            if (document.hidden || !document.hasFocus()) {
              askAttention();
              const notice = deviceNotify(`${author} t'appelle`, `${kind} dans Lamio`, `call${info.slug}`, () => {
                bringToFront();
                // The notification may be touched long after: it answers only a call that still rings
                // here, and never over a call I am in (the card says what accepting does then).
                const still = latest.current.ringing.find((x) => x.call.slug === info.slug);
                if (still && !latest.current.open) void accept(still, info.video !== false);
              });
              if (notice) notices.current.set(info.slug, notice);
            }
            return;
          }
          ends.current.delete(info.slug);
          // Nothing to invite to: settled on this device already, or read long after it was sent (a page that slept).
          if (done.current.has(info.slug) || Date.now() - Date.parse(m.createdAt) > RING_MS) return;
          // A direct call that the server says does not ring for me was answered or declined on
          // another of my devices. When the server could not be asked, the invitation is what is left
          // of the call: better than nothing at all.
          if (list && conversation?.kind === "dm") return;
          // A public channel: an invitation, nothing rings. Touched late (a notification stays for
          // hours), it leads nowhere when the call is over.
          const join = async () => {
            try {
              if (worthJoining(await look(info.slug), Date.now() - heard)) await joinCall(info, { conversationId: m.conversationId });
              else toast("L'appel est terminé.");
            } catch (err) {
              toast.error((err as Error).message);
            }
          };
          if (document.hidden) deviceNotify(`${author} lance un appel`, where, `call${info.slug}`, () => (bringToFront(), void join()));
          else toast(`${author} lance un ${kind.toLowerCase()}`, { id: `call:${info.slug}`, description: where, duration: 30_000, action: { label: "Rejoindre", onClick: () => void join() } });
        });
      }),
    [listen, me.id, check, drop, missed, accept, joinCall],
  );

  // A call stops ringing by itself: nobody answered in time, or its caller is gone.
  useEffect(() => {
    if (!ringing.length) return;
    const left = (r: RingingCall) => (ends.current.get(r.call.slug) ?? 0) - Date.now();
    const waiting = () => ringing.filter((r) => !done.current.has(r.call.slug) && !answering.current.has(r.call.slug));
    // Rung to its end. Others may have answered it meanwhile (a channel): the call's state says which.
    const end = () => {
      for (const r of waiting()) if (left(r) <= 0) settle(r);
    };
    const watch = () => {
      end();
      for (const r of waiting()) {
        const slug = r.call.slug;
        const rangFor = RING_MS - left(r);
        if (rangFor < GRACE_MS) continue;
        look(slug).then((s) => {
          if (done.current.has(slug) || answering.current.has(slug)) return;
          // Declined on another of my devices, and the event that said so was lost in a cut: it
          // rings no more here, and its caller hanging up after that makes no missed call of it.
          if (declinedBy(s, me.id)) return drop(slug);
          const seen = ringLook(s, rangFor, empties.current.get(slug) ?? 0);
          empties.current.set(slug, seen.empties);
          if (seen.over) missed(r);
        }, () => undefined);
      }
    };
    const timer = setInterval(watch, STATUS_MS);
    const last = setTimeout(end, Math.max(0, Math.min(...ringing.map(left))) + 100);
    return () => {
      clearInterval(timer);
      clearTimeout(last);
    };
  }, [ringing, settle, missed, drop, me.id]);

  const shown = ringing.filter((r) => !pending.includes(r.call.slug) && r.call.slug !== open?.slug);
  /** In a call already, or on my way into one: a call that rings is a small card, and makes no sound. */
  const busy = !!open || pending.length > 0;

  // The ringtone, as long as something rings and I am not already talking to someone.
  const sounding = shown.length > 0 && !busy;
  useEffect(() => {
    if (!sounding) return;
    const stop = startTone("incoming");
    return () => {
      stop();
      stopAttention();
    };
  }, [sounding]);

  // A call that appears takes the focus when nothing else has it: Tab then goes to "Refuser" and
  // "Accepter". The card, never a button: a key meant for something else must not answer.
  const card = useRef<HTMLDivElement>(null);
  const first = busy ? undefined : shown[0]?.call.slug;
  useEffect(() => {
    if (first && (!document.activeElement || document.activeElement === document.body)) card.current?.focus({ preventScroll: true });
  }, [first]);

  if (!shown.length) return null;

  return (
    <div className="md:fixed md:top-4 md:right-4 md:z-[60] md:flex md:flex-col md:gap-2">
      {shown.map((r, i) => {
        const from = userById(r.fromId);
        const name = from?.name ?? "Quelqu'un";
        const conversation = conversations.find((c) => c.id === r.conversationId);
        const video = r.call.video !== false;
        const where = conversation?.kind === "channel" ? ` · ${titleOf(conversation)}` : "";
        return (
          <div
            key={r.call.slug}
            ref={i === 0 ? card : undefined}
            tabIndex={-1}
            role="alertdialog"
            aria-label={`${name} t'appelle`}
            data-call={busy ? "banner" : "ringing"}
            // A phone shows the call on the whole screen (unless I am in a call already); a computer, as a card in the corner.
            className={cn(
              "call-dark call-in flex border border-line-strong bg-bg shadow-[0_30px_80px_-20px_rgba(0,0,0,0.65)] outline-none max-md:fixed max-md:z-[60]",
              "md:w-[360px] md:items-center md:gap-3.5 md:rounded-[22px] md:p-3.5",
              busy
                ? "max-md:inset-x-2 max-md:top-[calc(env(safe-area-inset-top)+8px)] max-md:items-center max-md:gap-3 max-md:rounded-[22px] max-md:p-3"
                : "max-md:inset-0 max-md:flex-col max-md:items-center max-md:border-0 max-md:bg-[radial-gradient(90%_60%_at_50%_30%,#2a2147,#0f0f0e_70%)] max-md:px-8 max-md:pt-[calc(env(safe-area-inset-top)+72px)] max-md:pb-[calc(env(safe-area-inset-bottom)+44px)]",
            )}
          >
            {/* Read out when the call appears: the card alone is only read once the focus is in it. */}
            <span role="alert" className="sr-only">
              {name} t&apos;appelle
            </span>
            <span className={cn("relative shrink-0", busy ? "[--ripple:1.4]" : "max-md:mb-7 md:[--ripple:1.4]")}>
              <span className="call-ripple" />
              <span className="call-ripple" />
              <span className="call-ripple" />
              <Face id={from?.id ?? r.fromId} name={name} solid className={cn("size-12 text-[16px]", !busy && "max-md:size-[124px] max-md:text-[42px]")} />
            </span>
            <div className={cn("min-w-0 flex-1", !busy && "max-md:flex-none max-md:text-center")}>
              <p className={cn("truncate text-[15px] font-semibold", !busy && "max-md:font-display max-md:text-[36px] max-md:leading-tight max-md:font-normal")}>{name}</p>
              {busy ? (
                // Like a phone: one call at a time, and the button says what it costs.
                <p className="text-[12.5px] leading-snug text-ink-2">Accepter met fin à l&apos;appel en cours</p>
              ) : (
                <p className="flex items-center gap-1.5 truncate text-[12.5px] text-ink-2 max-md:mt-2 max-md:justify-center max-md:text-[16px]">
                  {video ? <Video className="size-3.5 shrink-0" /> : <Phone className="size-3.5 shrink-0" />}
                  {video ? "Appel vidéo Lamio" : "Appel audio Lamio"}
                  {where}
                </p>
              )}
            </div>
            {!busy && <span className="flex-1 md:hidden" />}
            {video && !busy && (
              <button type="button" onClick={() => void accept(r, false)} className="press mb-9 rounded-full bg-white/10 px-4 py-2 text-[14px] font-medium text-white md:hidden">
                Répondre sans la caméra
              </button>
            )}
            <div className={cn("flex shrink-0 items-center gap-2", !busy && "max-md:w-full max-md:justify-between max-md:px-4")}>
              <RingButton label="Refuser" tone="decline" big={!busy} onClick={() => decline(r)}>
                <PhoneOff className={cn("size-[18px]", !busy && "max-md:size-7")} />
              </RingButton>
              <RingButton label={busy ? "Raccrocher et accepter" : "Accepter"} tone="accept" big={!busy} onClick={() => void accept(r, video)}>
                {video ? <Video className={cn("size-[18px]", !busy && "max-md:size-7")} /> : <Phone className={cn("size-[18px]", !busy && "max-md:size-7")} />}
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
    <button type="button" onClick={onClick} aria-label={label} data-tip={label} className={cn("press group flex flex-col items-center gap-2 outline-none", big && "max-md:w-[84px]")}>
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
