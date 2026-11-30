import { cn } from "@/lib/utils";

/** The kinds of file I tell apart, each with its hue (oklch) and its short label. */
const KINDS: { test: RegExp; label: (ext: string) => string; hue: number }[] = [
  { test: /^application\/pdf$|\.pdf$/i, label: () => "PDF", hue: 25 },
  { test: /^image\/|\.(png|jpe?g|gif|webp|heic|svg|avif)$/i, label: (e) => e || "IMG", hue: 250 },
  { test: /^video\/|\.(mp4|mov|m4v|webm|mkv|avi)$/i, label: (e) => e || "VID", hue: 300 },
  { test: /^audio\/|\.(mp3|wav|m4a|aac|flac|ogg)$/i, label: (e) => e || "SON", hue: 330 },
  { test: /spreadsheet|excel|csv|\.(xlsx?|csv|numbers|ods)$/i, label: (e) => e || "XLS", hue: 150 },
  { test: /presentation|powerpoint|\.(pptx?|key|odp)$/i, label: (e) => e || "PPT", hue: 55 },
  { test: /word|opendocument\.text|rtf|\.(docx?|pages|odt|rtf)$/i, label: (e) => e || "DOC", hue: 235 },
  { test: /zip|compressed|tar|\.(zip|rar|7z|gz|tgz)$/i, label: (e) => e || "ZIP", hue: 80 },
  { test: /\.(psd|ai|indd|fig|sketch|xd|aep|prproj|drp)$/i, label: (e) => e, hue: 200 },
];

/** "PDF", "PNG"…, and a hue to colour the badge. Neutral grey for anything else. */
export function fileKind(name: string, mime = "") {
  const ext = (name.split(".").pop() ?? "").slice(0, 4).toUpperCase();
  const known = name.includes(".") ? ext : "";
  for (const k of KINDS) if (k.test.test(mime) || k.test.test(name)) return { label: k.label(known), hue: k.hue as number | null };
  return { label: known || "FICH", hue: null };
}

/** A small coloured tile with the file's type, as on a desktop: red PDF, blue image, green sheet… */
export function FileBadge({ name, mime, size = "md", className }: { name: string; mime?: string; size?: "sm" | "md"; className?: string }) {
  const { label, hue } = fileKind(name, mime);
  return (
    <span
      aria-hidden
      className={cn(
        "relative flex shrink-0 items-end justify-center overflow-hidden font-mono font-semibold tracking-tight",
        size === "sm" ? "h-8 w-[26px] rounded-[6px] pb-[5px] text-[7.5px]" : "h-10 w-8 rounded-[7px] pb-1.5 text-[8.5px]",
        className,
      )}
      style={
        hue === null
          ? { background: "color-mix(in oklab, var(--ink) 8%, var(--surface))", color: "var(--ink-2)", boxShadow: "inset 0 0 0 1px var(--line-strong)" }
          : {
              background: `linear-gradient(160deg, oklch(0.7 0.15 ${hue}), oklch(0.56 0.17 ${hue}))`,
              color: "white",
              boxShadow: `inset 0 0 0 1px oklch(0.45 0.15 ${hue} / 0.35), 0 1px 2px oklch(0.4 0.1 ${hue} / 0.25)`,
            }
      }
    >
      {/* The folded corner. */}
      <span className="absolute top-0 right-0 size-2.5 rounded-bl-[4px] bg-white/35" />
      {label}
    </span>
  );
}
