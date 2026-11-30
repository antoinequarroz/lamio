"use client";

import { Bell, ChevronLeft, ChevronRight, KeyRound, LogOut, Mail, Monitor, Moon, Palette, Sun, UserRound, Users } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { MailSettings } from "@/components/mail-settings";
import { Avatar, Button, Card, CardTitle, Field, inputClass, PageHeader, Switch } from "@/components/ui";
import { setNotifications, useNotificationState } from "@/lib/notifications";
import { useApp } from "@/lib/store";
import { useSwipeBack } from "@/lib/swipe-back";
import { setTheme, type Theme, useTheme } from "@/lib/theme";
import { api, cn } from "@/lib/utils";

const THEMES: { value: Theme; label: string; Icon: typeof Sun }[] = [
  { value: "system", label: "Système", Icon: Monitor },
  { value: "light", label: "Clair", Icon: Sun },
  { value: "dark", label: "Sombre", Icon: Moon },
];

// `tint`: the square behind the icon in the phone's list, as in the iPhone's Settings.
const SECTIONS = [
  { id: "profil", label: "Profil", Icon: UserRound, tint: "#6f42e6" },
  { id: "apparence", label: "Apparence", Icon: Palette, tint: "#2f5bff" },
  { id: "notifications", label: "Notifications", Icon: Bell, tint: "#dc3a2f" },
  { id: "mails", label: "Mails", Icon: Mail, tint: "#0b7480" },
  { id: "mot-de-passe", label: "Mot de passe", Icon: KeyRound, tint: "#8c8880" },
  { id: "membres", label: "Membres", Icon: Users, tint: "#1f9d55", admin: true },
  { id: "session", label: "Session", Icon: LogOut, tint: "#c98a04" },
];

export default function SettingsPage() {
  const { me } = useApp();
  const scroller = useRef<HTMLDivElement>(null);
  const sections = SECTIONS.filter((x) => !x.admin || me.role === "admin");
  const [current, setCurrent] = useState(sections[0].id);

  // The contents follow the reading: the section at the top of the page is lit.
  useEffect(() => {
    const root = scroller.current;
    if (!root) return;
    const io = new IntersectionObserver(
      (entries) => {
        const top = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        if (top) setCurrent(top.target.id);
      },
      { root, rootMargin: "0px 0px -65% 0px" },
    );
    root.querySelectorAll("[data-section]").forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [me.role]);

  // On a phone, as the iPhone's Settings: a list first, then one screen per section (?s=…), back by the chevron or a swipe.
  const router = useRouter();
  const params = useSearchParams();
  const open = sections.find((x) => x.id === params.get("s")) ?? null;
  useSwipeBack(open ? () => router.replace("/settings", { scroll: false }) : null);
  const only = (id: string) => (open && open.id !== id ? "max-md:hidden" : undefined);

  return (
    <>
      <MobileSettings sections={sections} open={open} />
      <div className="max-md:hidden">
      <PageHeader title="Réglages" subtitle="Ton profil, l'apparence de Lamio, tes mails et ton équipe." />
      </div>
      <div ref={scroller} className={cn("scroll-thin flex-1 overflow-y-auto px-7 pt-6 pb-16 max-md:p-4", !open && "max-md:hidden")}>
        <div className="mx-auto flex max-w-[880px] gap-10">
          <nav aria-label="Sommaire des réglages" className="sticky top-0 flex h-fit w-[180px] shrink-0 flex-col gap-px max-lg:hidden">
            {sections.map(({ id, label, Icon }) => (
              <button
                key={id}
                onClick={() => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" })}
                aria-current={current === id ? "true" : undefined}
                className={cn("press flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-left text-[13.5px] transition-colors", current === id ? "bg-surface font-medium text-ink shadow-soft ring-1 ring-line" : "text-ink-2 hover:bg-ink/[0.04] hover:text-ink")}
              >
                <Icon className={cn("size-4", current === id ? "text-accent" : "text-ink-3")} />
                {label}
              </button>
            ))}
          </nav>
          <div className="flex min-w-0 max-w-[640px] flex-1 flex-col gap-4">
            <Section id="profil" className={only("profil")}>
              <Profile />
            </Section>
            <Section id="apparence" className={only("apparence")}>
              <Appearance />
            </Section>
            <Section id="notifications" className={only("notifications")}>
              <Notifications />
            </Section>
            <Section id="mails" className={only("mails")}>
              <MailSettings />
            </Section>
            <Section id="mot-de-passe" className={only("mot-de-passe")}>
              <Password />
            </Section>
            {me.role === "admin" && (
              <Section id="membres" className={only("membres")}>
                <Members />
              </Section>
            )}
            <Section id="session" className={only("session")}>
              <Session />
            </Section>
          </div>
        </div>
      </div>
    </>
  );
}

function Section({ id, className, children }: { id: string; className?: string; children: React.ReactNode }) {
  return (
    <section id={id} data-section className={cn("scroll-mt-2", className)}>
      {children}
    </section>
  );
}

/** The phone's Settings: a grouped list (me on top, then the sections), or the header of the open section. */
function MobileSettings({ sections, open }: { sections: typeof SECTIONS; open: (typeof SECTIONS)[number] | null }) {
  const { me } = useApp();
  if (open)
    return (
      <header className="flex h-12 shrink-0 items-center border-b border-line px-1 md:hidden">
        <Link href="/settings" replace className="press flex h-10 items-center rounded-lg pr-2 text-[16px] text-accent">
          <ChevronLeft className="size-7" strokeWidth={2.2} />
          Réglages
        </Link>
        <h1 className="pointer-events-none absolute inset-x-0 text-center text-[17px] font-semibold">{open.label}</h1>
      </header>
    );
  const row = (x: (typeof SECTIONS)[number]) => (
    <Link key={x.id} href={`/settings?s=${x.id}`} className="flex items-center gap-3 pl-3.5 active:bg-ink/[0.05]">
      <span className="flex size-[30px] shrink-0 items-center justify-center rounded-[8px] text-white" style={{ background: x.tint }}>
        <x.Icon className="size-[17px]" strokeWidth={2.2} />
      </span>
      <span className="flex min-h-[48px] flex-1 items-center gap-2 border-b border-line pr-3 group-last:border-0">
        <span className="flex-1 text-[16px]">{x.label}</span>
        <ChevronRight className="size-[18px] text-ink-3" />
      </span>
    </Link>
  );
  const groups = [sections.filter((x) => ["apparence", "notifications", "mails"].includes(x.id)), sections.filter((x) => ["mot-de-passe", "membres"].includes(x.id)), sections.filter((x) => x.id === "session")];
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-6 md:hidden">
      <h1 className="px-4 pt-12 pb-3 font-display text-[34px] leading-none">Réglages</h1>
      <Link href="/settings?s=profil" className="mx-3 flex items-center gap-3 rounded-2xl border border-line bg-surface p-3 shadow-soft active:bg-surface-2">
        <Avatar id={me.id} name={me.name} size="xl" className="size-14 text-[18px]" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[19px] font-semibold">{me.name}</span>
          <span className="block truncate text-[13.5px] text-ink-3">{me.email} · {me.role === "admin" ? "Administrateur" : "Membre"}</span>
        </span>
        <ChevronRight className="size-[18px] text-ink-3" />
      </Link>
      {groups
        .filter((g) => g.length)
        .map((g, i) => (
          <div key={i} className="mx-3 mt-6 overflow-hidden rounded-2xl border border-line bg-surface shadow-soft [&>a:last-child>span:last-child]:border-0">
            {g.map(row)}
          </div>
        ))}
    </div>
  );
}

function Profile() {
  const { me, reload } = useApp();
  const [name, setName] = useState(me.name);
  const [busy, setBusy] = useState(false);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api("/api/me", { method: "PATCH", json: { name } });
      await reload();
      toast("Nom enregistré");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="overflow-hidden !p-0">
      {/* A soft band in the accent colour, the face sitting on its edge. */}
      <div className="h-20 bg-[radial-gradient(120%_140%_at_0%_0%,color-mix(in_oklab,var(--accent)_30%,transparent),transparent_60%),radial-gradient(90%_120%_at_100%_0%,color-mix(in_oklab,var(--accent)_14%,transparent),transparent_70%)] bg-accent-soft/40" aria-hidden />
      <form onSubmit={save} className="flex flex-col gap-4 px-5 pb-5">
        <div className="-mt-8 flex items-end gap-4">
          <Avatar id={me.id} name={name || me.name} size="2xl" className="ring-4 ring-surface" />
          <div className="min-w-0 pb-1">
            <p className="truncate font-display text-[26px] leading-none">{name.trim() || me.name}</p>
            <p className="mt-1 truncate text-[13px] text-ink-3">
              {me.email} · {me.role === "admin" ? "Administrateur" : "Membre"}
            </p>
          </div>
        </div>
        <div className="flex items-end gap-2 max-sm:flex-col max-sm:items-stretch">
          <div className="min-w-0 flex-1">
            <Field label="Nom affiché">
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} className={inputClass} />
            </Field>
          </div>
          <Button variant="primary" className="h-10" disabled={busy || !name.trim() || name.trim() === me.name}>
            Enregistrer
          </Button>
        </div>
      </form>
    </Card>
  );
}

function Appearance() {
  const theme = useTheme();
  return (
    <Card className="flex flex-col gap-4">
      <CardTitle icon={<Palette />} hint="Clair, sombre, ou comme ton appareil.">
        Apparence
      </CardTitle>
      <div role="radiogroup" aria-label="Thème" className="grid grid-cols-3 gap-3 max-sm:gap-2">
        {THEMES.map(({ value, label, Icon }) => {
          const on = theme === value;
          return (
            <button key={value} role="radio" aria-checked={on} onClick={() => setTheme(value)} className="press group flex flex-col gap-2 text-left">
              <span className={cn("block overflow-hidden rounded-xl border-2 transition-colors", on ? "border-accent shadow-[0_0_0_3px_var(--accent-soft)]" : "border-line group-hover:border-line-strong")}>
                <ThemePreview kind={value} />
              </span>
              <span className={cn("flex items-center gap-1.5 px-0.5 text-[13px]", on ? "font-medium text-ink" : "text-ink-2")}>
                <Icon className={cn("size-3.5", on ? "text-accent" : "text-ink-3")} />
                {label}
              </span>
            </button>
          );
        })}
      </div>
    </Card>
  );
}

function Notifications() {
  const state = useNotificationState();
  const toggle = async () => {
    const next = await setNotifications(state !== "on");
    if (next === "on") toast("Notifications activées sur cet appareil");
    else if (next === "blocked") toast.error("Ton navigateur bloque les notifications pour ce site", { description: "Autorise-les dans les réglages du site, puis réessaie." });
  };
  return (
    <Card className="flex items-start gap-3">
      <div className="min-w-0 flex-1">
        <CardTitle
          icon={<Bell />}
          hint={
            state === "unsupported"
              ? "Ce navigateur ne sait pas afficher de notifications."
              : state === "blocked"
                ? "Ton navigateur les bloque pour ce site. Autorise-les dans les réglages du site."
                : "Quand on te mentionne ou qu'on t'écrit en privé et que l'app n'est pas à l'écran. Dans l'app, un message s'affiche toujours."
          }
        >
          Notifications
        </CardTitle>
      </div>
      {(state === "on" || state === "off") && <Switch checked={state === "on"} onChange={() => void toggle()} label="Notifications sur cet appareil" className="mt-1.5" />}
    </Card>
  );
}

function Password() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);

  const change = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api("/api/me/password", { method: "POST", json: { current, next } });
      setCurrent("");
      setNext("");
      toast("Mot de passe changé", { description: "Les autres appareils ont été déconnectés." });
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <form onSubmit={change} className="flex flex-col gap-3">
        <CardTitle icon={<KeyRound />} hint="Pour te connecter sans le Compte Postmelo.">
          Mot de passe
        </CardTitle>
        <Field label="Mot de passe actuel">
          <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} className={inputClass} />
        </Field>
        <Field label="Nouveau mot de passe" hint="Au moins 10 caractères.">
          <input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} className={inputClass} />
        </Field>
        <Button variant="primary" className="self-start" disabled={busy || next.length < 10 || !current}>
          {busy ? "Enregistrement…" : "Changer le mot de passe"}
        </Button>
      </form>
    </Card>
  );
}

function Members() {
  const { users, me, reload } = useApp();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api("/api/users", { method: "POST", json: { name, email, password } });
      await reload();
      toast(`${name} a maintenant un compte`, { description: "Transmets-lui son e-mail et ce mot de passe." });
      setName("");
      setEmail("");
      setPassword("");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="flex flex-col gap-4">
      <CardTitle icon={<Users />} hint="Chaque membre voit tous les canaux et peut écrire à tout le monde.">
        Membres <span className="tabular ml-1 text-[13px] font-normal text-ink-3">{users.length}</span>
      </CardTitle>
      <ul className="-mx-2 flex flex-col">
        {users.map((u) => (
          <li key={u.id} className="flex items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-ink/[0.025]">
            <Avatar id={u.id} name={u.name} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13.5px] font-medium leading-tight">
                {u.name}
                {u.id === me.id && <span className="font-normal text-ink-3"> (toi)</span>}
              </span>
              <span className="block truncate text-[12px] leading-tight text-ink-3">{u.email}</span>
            </span>
            <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-medium", u.role === "admin" ? "bg-accent-soft text-accent" : "bg-ink/[0.06] text-ink-2")}>{u.role === "admin" ? "Administrateur" : "Membre"}</span>
          </li>
        ))}
      </ul>
      <form onSubmit={add} className="flex flex-col gap-3 border-t border-line pt-4">
        <span className="text-[13.5px] font-semibold">Ajouter un membre</span>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Nom">
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} className={inputClass} />
          </Field>
          <Field label="E-mail">
            <input type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} className={inputClass} />
          </Field>
        </div>
        <Field label="Premier mot de passe" hint="Au moins 10 caractères. La personne pourra le changer dans ses réglages.">
          <input type="text" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} className={cn(inputClass, "font-mono text-[13px]")} />
        </Field>
        <Button className="self-start" disabled={busy || !name.trim() || !email.trim() || password.length < 10}>
          Créer le compte
        </Button>
      </form>
    </Card>
  );
}

function Session() {
  const logout = async () => {
    const res = await fetch("/api/auth/logout", { method: "POST" });
    const { signOut } = (await res.json().catch(() => ({}))) as { signOut?: string | null };
    // Signed in with the Compte Postmelo: close that session too, it then comes back here.
    window.location.href = signOut ?? "/login";
  };
  return (
    <Card className="flex items-center gap-3 max-sm:flex-col max-sm:items-stretch">
      <div className="min-w-0 flex-1">
        <CardTitle icon={<LogOut />} hint="Tu resteras connecté sur tes autres appareils.">
          Session
        </CardTitle>
      </div>
      <Button onClick={logout}>
        <LogOut className="size-4" />
        Se déconnecter
      </Button>
    </Card>
  );
}

/** A tiny window in each theme: the sidebar, a few lines, an accent button. */
function ThemePreview({ kind }: { kind: Theme }) {
  const light = { bg: "#efede8", panel: "#fbfaf7", line: "rgba(23,22,20,0.1)", ink: "rgba(23,22,20,0.55)", accent: "#6f42e6" };
  const dark = { bg: "#0f0f0e", panel: "#1a1918", line: "rgba(255,252,245,0.1)", ink: "rgba(243,241,236,0.5)", accent: "#a488ff" };
  const pane = (c: typeof light, clip?: string) => (
    <span className="absolute inset-0 flex gap-1.5 p-2" style={{ background: c.bg, clipPath: clip }}>
      <span className="flex w-[28%] flex-col gap-1 pt-1">
        <span className="h-1.5 w-3/4 rounded-full" style={{ background: c.accent }} />
        <span className="h-1 w-full rounded-full" style={{ background: c.ink, opacity: 0.5 }} />
        <span className="h-1 w-2/3 rounded-full" style={{ background: c.ink, opacity: 0.5 }} />
        <span className="h-1 w-4/5 rounded-full" style={{ background: c.ink, opacity: 0.5 }} />
      </span>
      <span className="flex flex-1 flex-col gap-1.5 rounded-md p-1.5" style={{ background: c.panel, boxShadow: `inset 0 0 0 1px ${c.line}` }}>
        <span className="h-1.5 w-1/2 rounded-full" style={{ background: c.ink }} />
        <span className="h-1 w-full rounded-full" style={{ background: c.ink, opacity: 0.45 }} />
        <span className="h-1 w-5/6 rounded-full" style={{ background: c.ink, opacity: 0.45 }} />
        <span className="mt-auto h-2.5 w-8 self-end rounded-[3px]" style={{ background: c.accent }} />
      </span>
    </span>
  );
  return (
    <span aria-hidden className="relative block aspect-[16/10] w-full">
      {kind === "dark" ? pane(dark) : pane(light)}
      {kind === "system" && pane(dark, "polygon(55% 0, 100% 0, 100% 100%, 45% 100%)")}
    </span>
  );
}
