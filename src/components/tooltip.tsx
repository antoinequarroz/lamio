"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

type Tip = { text: string; keys: string | null; x: number; y: number; below: boolean };

/** "Répondre (R)" → the label, and the shortcut shown as a key beside it. */
function split(raw: string) {
  const m = raw.match(/^(.*\S)\s*\(([^()]{1,12})\)$/);
  return m ? { text: m[1], keys: m[2] } : { text: raw, keys: null };
}

const DELAY = 450;
// After a tooltip closes, the next one opens at once: sliding along a toolbar reads each button.
const GRACE = 300;

/**
 * One tooltip for the whole app, delegated: any element with a `data-tip` gets it on hover or
 * keyboard focus. A button or link that still has a native `title` is upgraded on the fly (its
 * title moves to `data-tip`), so the system's slow grey tooltip never shows. Nothing on touch.
 */
export function TooltipLayer() {
  const [tip, setTip] = useState<Tip | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const current = useRef<HTMLElement | null>(null);
  const closedAt = useRef(0);

  useEffect(() => {
    if (window.matchMedia("(hover: none)").matches) return;

    const target = (node: EventTarget | null): HTMLElement | null => {
      if (!(node instanceof Element)) return null;
      const titled = node.closest<HTMLElement>("button[title], a[title], [role=button][title]");
      if (titled && !titled.dataset.tip) {
        titled.dataset.tip = titled.title;
        titled.removeAttribute("title");
      }
      return node.closest<HTMLElement>("[data-tip]");
    };

    const show = (el: HTMLElement) => {
      const raw = el.dataset.tip;
      if (!raw || !el.isConnected) return;
      const r = el.getBoundingClientRect();
      const below = r.top < 44;
      setTip({ ...split(raw), x: r.left + r.width / 2, y: below ? r.bottom + 6 : r.top - 6, below });
    };
    const hide = () => {
      window.clearTimeout(timer.current);
      if (current.current) closedAt.current = Date.now();
      current.current = null;
      setTip(null);
    };
    const enter = (el: HTMLElement | null) => {
      if (el === current.current) return;
      window.clearTimeout(timer.current);
      if (!el) return hide();
      const quick = !!current.current || Date.now() - closedAt.current < GRACE;
      current.current = el;
      setTip(null);
      timer.current = window.setTimeout(() => show(el), quick ? 0 : DELAY);
    };

    const over = (e: PointerEvent) => e.pointerType !== "touch" && enter(target(e.target));
    const focus = (e: FocusEvent) => {
      const el = target(e.target);
      if (el && (e.target as Element).matches(":focus-visible")) enter(el);
    };
    const leave = (e: PointerEvent) => {
      if (!e.relatedTarget) hide();
    };
    window.addEventListener("pointerover", over);
    window.addEventListener("pointerdown", hide, true);
    window.addEventListener("focusin", focus);
    window.addEventListener("focusout", hide);
    document.addEventListener("pointerleave", leave);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("keydown", hide);
    window.addEventListener("blur", hide);
    return () => {
      window.clearTimeout(timer.current);
      window.removeEventListener("pointerover", over);
      window.removeEventListener("pointerdown", hide, true);
      window.removeEventListener("focusin", focus);
      window.removeEventListener("focusout", hide);
      document.removeEventListener("pointerleave", leave);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("keydown", hide);
      window.removeEventListener("blur", hide);
    };
  }, []);

  if (!tip) return null;
  return createPortal(<Bubble tip={tip} />, document.body);
}

function Bubble({ tip }: { tip: Tip }) {
  const ref = useRef<HTMLDivElement>(null);
  const [dx, setDx] = useState(0);
  // Kept inside the window: a tooltip of the right-most button shifts left.
  useEffect(() => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    const left = tip.x - r.width / 2;
    setDx(left < 8 ? 8 - left : left + r.width > window.innerWidth - 8 ? window.innerWidth - 8 - (left + r.width) : 0);
  }, [tip]);
  return (
    <div
      ref={ref}
      role="tooltip"
      className="tip"
      style={{
        left: tip.x + dx,
        top: tip.y,
        // `translate`, not `transform`: the entrance animation uses transform.
        translate: tip.below ? "-50% 0" : "-50% -100%",
        ["--tip-from" as string]: tip.below ? "-3px" : "3px",
      }}
    >
      {tip.text}
      {tip.keys && <kbd>{tip.keys}</kbd>}
    </div>
  );
}
