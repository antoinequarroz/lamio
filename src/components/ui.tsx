"use client";

import { X } from "lucide-react";
import { forwardRef, useEffect } from "react";
import { cn, initials } from "@/lib/utils";

type ButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  /** "icon": a square button for a single icon (give it an aria-label, and a data-tip for its tooltip). */
  size?: "sm" | "md" | "icon";
};

/** The accent button: a light sheen on top, a coloured glow under it. */
export const primaryClass =
  "bg-accent bg-[linear-gradient(180deg,rgb(255_255_255/0.16),rgb(255_255_255/0)_55%)] text-accent-ink shadow-[0_1px_0_rgba(255,255,255,0.28)_inset,0_1px_2px_rgba(0,0,0,0.14),0_6px_16px_-6px_var(--accent)] hover:brightness-[1.07]";

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button({ variant = "secondary", size = "md", className, ...props }, ref) {
  return (
    <button
      ref={ref}
      className={cn(
        "press inline-flex select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-lg font-medium outline-none focus-visible:ring-2 focus-visible:ring-accent/50 focus-visible:ring-offset-1 focus-visible:ring-offset-surface disabled:pointer-events-none disabled:opacity-40",
        size === "sm" ? "h-7 px-2.5 text-[12.5px]" : size === "icon" ? "size-8 shrink-0" : "h-9 px-3.5 text-[13.5px]",
        variant === "primary" && primaryClass,
        variant === "secondary" && "border border-line-strong bg-surface text-ink shadow-soft hover:border-ink/20 hover:bg-surface-2",
        variant === "ghost" && "text-ink-2 hover:bg-ink/[0.05] hover:text-ink",
        variant === "danger" && "border border-line-strong bg-surface text-danger shadow-soft hover:border-danger/30 hover:bg-danger/[0.06]",
        className,
      )}
      {...props}
    />
  );
});

type IconButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  /** What it does: its accessible name and its tooltip. */
  label: string;
  /** The key that does the same, shown in the tooltip ("E", "⌘K"). */
  shortcut?: string;
  active?: boolean;
  size?: "sm" | "md";
};

/** A quiet button with one icon, and a tooltip that names it (with its shortcut). */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton({ label, shortcut, active, size = "md", className, children, ...props }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      aria-pressed={active}
      data-tip={shortcut ? `${label} (${shortcut})` : label}
      className={cn(
        "press flex shrink-0 items-center justify-center rounded-lg text-ink-3 hover:bg-ink/[0.06] hover:text-ink disabled:pointer-events-none disabled:opacity-40",
        size === "sm" ? "size-7" : "size-8",
        active && "bg-accent-soft text-accent hover:bg-accent-soft hover:text-accent",
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
});

export const inputClass =
  "h-10 w-full rounded-lg border border-line-strong bg-surface px-3 text-[14px] shadow-[0_1px_0_rgba(20,18,14,0.02)_inset] outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-ink-3 hover:border-ink/20 focus:border-accent/60 focus:shadow-[0_0_0_3px_var(--accent-soft)] focus:hover:border-accent/60";

/** A select styled like the fields, with the app's chevron. */
export const selectClass = cn(inputClass, "select pl-3");

export function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-[12px] font-medium text-ink-2">{label}</span>
      {children}
      {hint && <span className="text-[11.5px] leading-snug text-ink-3">{hint}</span>}
    </label>
  );
}

export function Kbd({ children, className }: { children: React.ReactNode; className?: string }) {
  return <kbd className={cn("inline-flex h-5 min-w-5 items-center justify-center rounded-[5px] border border-line-strong border-b-[1.5px] bg-surface px-1 font-mono text-[10.5px] text-ink-3", className)}>{children}</kbd>;
}

export function PageHeader({ title, subtitle, children }: { title: string; subtitle?: string; children?: React.ReactNode }) {
  return (
    <header className="flex items-end gap-3 border-b border-line px-7 py-5 max-md:px-4 max-md:pt-3 max-md:pb-4">
      <div className="min-w-0 flex-1">
        <h1 className="font-display text-[30px] leading-none tracking-[-0.01em] max-md:text-[34px]">{title}</h1>
        {subtitle && <p className="mt-1.5 text-[13px] text-ink-3">{subtitle}</p>}
      </div>
      {children}
    </header>
  );
}

export function Card({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("rounded-2xl border border-line bg-surface p-5 shadow-card", className)} {...props} />;
}

// Each person keeps the same quiet tint everywhere, derived from their id.
const TINTS = [265, 20, 150, 200, 330, 85, 235, 45];

const AVATAR_SIZES = {
  xs: "size-5 rounded-[6px] text-[9px]",
  sm: "size-7 rounded-lg text-[10.5px]",
  md: "size-8 rounded-[9px] text-[12px]",
  lg: "size-9 rounded-[10px] text-[13px]",
  xl: "size-11 rounded-full text-[14px]",
  "2xl": "size-16 rounded-[20px] text-[21px]",
};

/** The tint of a person, from their id: the same in every avatar. */
export function tintOf(id: string) {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return TINTS[h % TINTS.length];
}

export function Avatar({ id, name, size = "md", className }: { id: string; name: string; size?: keyof typeof AVATAR_SIZES; className?: string }) {
  const hue = tintOf(id);
  return (
    <span
      aria-hidden
      className={cn("flex shrink-0 select-none items-center justify-center font-semibold tracking-wide", AVATAR_SIZES[size], className)}
      style={{
        background: `linear-gradient(160deg, oklch(0.7 0.12 ${hue} / 0.24), oklch(0.58 0.13 ${hue} / 0.2))`,
        color: `color-mix(in oklab, oklch(0.6 0.14 ${hue}) 72%, var(--ink))`,
        boxShadow: `inset 0 0 0 1px oklch(0.6 0.13 ${hue} / 0.14)`,
      }}
    >
      {initials(name)}
    </span>
  );
}

/** The head of a settings card: its icon on a soft tile, a title, a sentence. */
export function CardTitle({ icon, children, hint, className }: { icon?: React.ReactNode; children: React.ReactNode; hint?: React.ReactNode; className?: string }) {
  return (
    <div className={cn("flex items-start gap-3", className)}>
      {icon && <span className="flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-accent-soft text-accent [&_svg]:size-[18px]">{icon}</span>}
      <div className="min-w-0 flex-1">
        <h2 className="text-[15px] leading-tight font-semibold tracking-[-0.01em]">{children}</h2>
        {hint && <p className="mt-1 text-[13px] leading-snug text-ink-3">{hint}</p>}
      </div>
    </div>
  );
}

/** A few faces side by side, then how many more. */
export function AvatarStack({ people, max = 3, size = "sm", className }: { people: { id: string; name: string }[]; max?: number; size?: "xs" | "sm"; className?: string }) {
  const shown = people.slice(0, max);
  const more = people.length - shown.length;
  return (
    <span className={cn("flex items-center", className)}>
      {shown.map((p, i) => (
        <Avatar key={p.id} id={p.id} name={p.name} size={size} className={cn("ring-2 ring-surface", i > 0 && (size === "xs" ? "-ml-1.5" : "-ml-2"))} />
      ))}
      {more > 0 && <span className={cn("tabular flex items-center justify-center bg-surface-2 font-semibold text-ink-2 ring-2 ring-surface", size === "xs" ? "-ml-1.5 h-5 min-w-5 rounded-[6px] px-1 text-[9.5px]" : "-ml-2 h-7 min-w-7 rounded-lg px-1.5 text-[11px]")}>+{more}</span>}
    </span>
  );
}

export function Modal({ title, description, onClose, children, className }: { title: string; description?: string; onClose: () => void; children: React.ReactNode; className?: string }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    // On a phone: a sheet that rises from the bottom, as on iOS.
    <div className={cn("fixed inset-0 z-40 flex items-start justify-center overflow-y-auto p-4 max-md:items-end max-md:overflow-hidden max-md:p-0 max-md:pt-[calc(env(safe-area-inset-top)+24px)]", className ? "pt-[8vh]" : "pt-[14vh]")}>
      <div className="dialog-backdrop absolute inset-0 bg-scrim backdrop-blur-[3px] max-md:bg-[rgba(15,14,12,0.4)] max-md:backdrop-blur-none" onClick={onClose} />
      <div role="dialog" aria-modal aria-label={title} className={cn("dialog-popup sheet relative w-full max-w-[440px] rounded-[20px] border border-line-strong bg-surface p-6 shadow-dialog max-md:max-h-full max-md:overflow-y-auto max-md:rounded-t-[26px] max-md:rounded-b-none max-md:border-x-0 max-md:border-b-0 max-md:px-5 max-md:pt-3 max-md:pb-[calc(env(safe-area-inset-bottom)+20px)]", className, "max-md:max-w-none")}>
        <div className="mx-auto mb-3 h-[5px] w-9 rounded-full bg-ink/15 md:hidden" aria-hidden />
        <div className={cn("flex items-start gap-3", description ? "mb-5" : "mb-4")}>
          <div className="min-w-0 flex-1">
            <h2 className="font-display text-[26px] leading-none tracking-[-0.01em]">{title}</h2>
            {description && <p className="mt-2 text-[13px] leading-snug text-ink-3">{description}</p>}
          </div>
          {/* On a phone, a 44 px target around a smaller drawn circle. */}
          <button onClick={onClose} aria-label="Fermer" className="press group/close -mt-1 -mr-1.5 flex size-8 shrink-0 items-center justify-center rounded-lg text-ink-3 hover:bg-ink/5 hover:text-ink max-md:-mt-2.5 max-md:-mr-3 max-md:size-11 max-md:rounded-full max-md:hover:bg-transparent">
            <span className="flex size-8 items-center justify-center rounded-full max-md:bg-ink/[0.07]">
              <X className="size-4" />
            </span>
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** Nothing to show yet: an icon on a soft tile, a title, a sentence, maybe a way forward. */
export function EmptyState({ icon, title, children, action, className }: { icon: React.ReactNode; title: string; children?: React.ReactNode; action?: React.ReactNode; className?: string }) {
  return (
    <div className={cn("rise flex flex-col items-center gap-1 px-6 text-center", className)}>
      <span className="relative mb-3 flex size-14 items-center justify-center rounded-2xl border border-line bg-surface text-accent shadow-card">
        <span className="absolute inset-0 rounded-2xl bg-[radial-gradient(circle_at_30%_20%,var(--accent-soft),transparent_70%)]" aria-hidden />
        <span className="relative">{icon}</span>
      </span>
      <p className="font-display text-[22px] leading-tight">{title}</p>
      {children && <div className="max-w-[34ch] text-[13px] leading-snug text-ink-3">{children}</div>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

export function Skeleton({ className, style }: { className?: string; style?: React.CSSProperties }) {
  return <span aria-hidden className={cn("skeleton block", className)} style={style} />;
}

/** An on/off switch, as in the system settings. */
export function Switch({ checked, onChange, label, disabled, className }: { checked: boolean; onChange: (next: boolean) => void; label: string; disabled?: boolean; className?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn("relative inline-flex h-[24px] w-[42px] shrink-0 items-center rounded-full p-[2px] transition-colors duration-200 disabled:opacity-40", checked ? "bg-accent" : "bg-ink/[0.16]", className)}
    >
      <span className={cn("size-5 rounded-full bg-white shadow-[0_1px_2px_rgba(0,0,0,0.2),0_2px_6px_-1px_rgba(0,0,0,0.18)] transition-transform duration-200 ease-[var(--ease-out)]", checked && "translate-x-[18px]")} />
    </button>
  );
}

/** A few exclusive choices side by side (a segmented control). */
export function Segmented<T extends string>({ value, options, onChange, label, className }: { value: T; options: { value: T; label: string; icon?: React.ReactNode }[]; onChange: (v: T) => void; label: string; className?: string }) {
  return (
    <div role="radiogroup" aria-label={label} className={cn("flex w-fit max-w-full flex-wrap gap-0.5 rounded-[10px] bg-ink/[0.055] p-[3px]", className)}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(o.value)}
            className={cn("press flex h-8 items-center gap-1.5 rounded-[8px] px-3 text-[13px] transition-[background-color,color,box-shadow] duration-150", on ? "bg-surface font-medium text-ink shadow-[0_1px_2px_rgba(20,18,14,0.08),0_0_0_1px_rgba(20,18,14,0.04)]" : "text-ink-2 hover:text-ink")}
          >
            {o.icon}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
