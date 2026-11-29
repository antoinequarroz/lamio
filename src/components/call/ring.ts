"use client";

/*
 * The sounds of a call, made on the spot (no audio file to load): the ringtone of an incoming call,
 * the ringback the caller hears while it rings, and the short notes of someone joining or leaving.
 * A browser only lets a page play sound after the person has touched it: before that, these stay silent.
 */

type AudioWindow = Window & { webkitAudioContext?: typeof AudioContext };

let shared: AudioContext | null = null;

function context(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctor = window.AudioContext ?? (window as AudioWindow).webkitAudioContext;
  if (!Ctor) return null;
  try {
    shared ??= new Ctor();
    if (shared.state === "suspended") void shared.resume().catch(() => {});
    return shared;
  } catch {
    return null;
  }
}

/** One soft note: a sine with a quick attack and a slow release, so it never clicks. */
function note(ctx: AudioContext, out: AudioNode, freq: number, at: number, length: number, peak: number) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(peak, at + 0.025);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
  osc.connect(gain).connect(out);
  osc.start(at);
  osc.stop(at + length + 0.05);
}

export type Tone = "incoming" | "outgoing";

/** The notes of one round of each tone ([Hz, start in s, length in s]) and how often it repeats. */
export const TONES: Record<Tone, { every: number; peak: number; notes: [number, number, number][] }> = {
  // Three rising notes, twice, then a breath: clearly a call, never an alarm.
  incoming: { every: 2.6, peak: 0.16, notes: [[659.25, 0, 0.32], [783.99, 0.16, 0.32], [987.77, 0.32, 0.5], [659.25, 0.9, 0.32], [783.99, 1.06, 0.32], [987.77, 1.22, 0.6]] },
  // The ringback heard in Switzerland: one long low tone, then silence.
  outgoing: { every: 4, peak: 0.05, notes: [[425, 0, 1]] },
};

/** Starts a tone that repeats until the returned function is called. */
export function startTone(tone: Tone): () => void {
  const ctx = context();
  if (!ctx) return () => {};
  const out = ctx.createGain();
  out.connect(ctx.destination);
  const { every, peak, notes } = TONES[tone];
  const round = () => {
    // Silent while the page may not play yet; the next round tries again.
    if (ctx.state !== "running") return void ctx.resume().catch(() => {});
    const t = ctx.currentTime + 0.05;
    for (const [freq, at, length] of notes) note(ctx, out, freq, t + at, length, peak);
  };
  round();
  const timer = setInterval(round, every * 1000);
  // A phone in a pocket: it buzzes too, where the browser can (only after a first touch of the page:
  // before that the browser refuses, and says so in the console at each try).
  const touched = () => (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation?.hasBeenActive !== false;
  const buzz = tone === "incoming" && typeof navigator !== "undefined" && "vibrate" in navigator ? setInterval(() => touched() && navigator.vibrate?.([350, 150, 350]), every * 1000) : null;
  return () => {
    clearInterval(timer);
    if (buzz) {
      clearInterval(buzz);
      if (touched()) navigator.vibrate?.(0);
    }
    try {
      out.gain.setTargetAtTime(0, ctx.currentTime, 0.03);
      setTimeout(() => out.disconnect(), 300);
    } catch {}
  };
}

/** A short cue: someone joined (rising), someone left or the call ended (falling). */
export function cue(kind: "join" | "leave") {
  const ctx = context();
  if (!ctx || ctx.state !== "running") return;
  const t = ctx.currentTime + 0.02;
  const [a, b] = kind === "join" ? [523.25, 783.99] : [659.25, 440];
  note(ctx, ctx.destination, a, t, 0.18, 0.07);
  note(ctx, ctx.destination, b, t + 0.12, 0.26, 0.07);
}

/** To call from a click or a key press: lets the sounds play later (an incoming call, minutes after). */
export function unlockSound() {
  context();
}
