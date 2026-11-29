import { cn, initials } from "@/lib/utils";
import { tintOf } from "../ui";

/**
 * Someone's initials on the call screens (always dark), in the tint their avatar has everywhere else.
 * `solid`: drawn over a picture (my camera behind the person I am calling), so nothing shows through.
 */
export function Face({ id, name, solid, className }: { id: string; name: string; solid?: boolean; className?: string }) {
  const hue = tintOf(id);
  return (
    <span aria-hidden className={cn("relative flex shrink-0 select-none items-center justify-center rounded-full font-semibold tracking-wide", className)} style={solid ? { background: `oklch(0.42 0.1 ${hue})`, color: `oklch(0.92 0.06 ${hue})` } : { background: `oklch(0.62 0.13 ${hue} / 0.28)`, color: `oklch(0.86 0.09 ${hue})` }}>
      {initials(name)}
    </span>
  );
}
