"use client";

import { ArrowUpRight, ChevronRight, KeyRound } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ModulePicto } from "@/components/module-icon";
import { Avatar, Card, Modal, PageHeader, Switch } from "@/components/ui";
import { useApp } from "@/lib/store";
import type { ModuleInfo } from "@/lib/types";
import { api, APP_NAME, cn, moduleLink } from "@/lib/utils";

const STATUS: Record<ModuleInfo["status"], { label: string; className: string }> = {
  core: { label: "Actif", className: "bg-accent-soft text-accent" },
  linked: { label: "Branché", className: "bg-[color-mix(in_oklab,var(--ok)_14%,transparent)] text-ok" },
  soon: { label: "Bientôt", className: "bg-ink/[0.06] text-ink-3" },
};

export default function ModulesPage() {
  const { me, modules } = useApp();
  const [accessFor, setAccessFor] = useState<string | null>(null);
  const editing = modules.find((m) => m.id === accessFor && (m.sso || m.embedded));

  // Sent back here by the single sign-on when a tool is not open to this person.
  useEffect(() => {
    const refused = new URLSearchParams(window.location.search).get("refus");
    if (!refused) return;
    toast.error(`Tu n'as pas accès à ${refused.slice(0, 40)}.`, { description: "Demande à un administrateur de te l'ouvrir." });
    window.history.replaceState(null, "", "/modules");
  }, []);

  return (
    <>
      <MobileModules onAccess={setAccessFor} />
      <div className="contents max-md:hidden">
        <PageHeader title="Modules" subtitle={`${APP_NAME} est la base. Les autres outils de la suite viennent s'y brancher un par un.`} />
      </div>
      <div className="scroll-thin flex-1 overflow-y-auto p-7 max-md:hidden">
        <div className="mx-auto grid max-w-[900px] gap-4 sm:grid-cols-2">
          {modules.map((m, i) => {
            const status = STATUS[m.status];
            const link = moduleLink(m);
            const inner = (
              <Card
                className={cn(
                  "rise flex h-full flex-col gap-3 transition-[transform,box-shadow,border-color] duration-200",
                  m.status === "soon" ? "border-dashed bg-surface/50 shadow-none" : "hover:-translate-y-0.5 hover:border-line-strong hover:shadow-pop",
                )}
                style={{ animationDelay: `${i * 40}ms` }}
              >
                <div className="flex items-start gap-3">
                  <span className={cn("flex size-12 shrink-0 items-center justify-center rounded-[14px] border border-line bg-surface-2 shadow-soft", m.status === "soon" && "opacity-50 grayscale")}>
                    <ModulePicto icon={m.icon} className="size-8" />
                  </span>
                  <div className="min-w-0 flex-1 pt-0.5">
                    <h2 className="font-display text-[22px] leading-none tracking-[-0.01em]">{m.name}</h2>
                    <p className="mt-1 text-[12.5px] leading-tight text-ink-3">{m.role}</p>
                  </div>
                  <span className={cn("flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium", status.className)}>
                    {m.status !== "soon" && <span className="size-1.5 rounded-full bg-current" />}
                    {status.label}
                  </span>
                </div>
                <p className="text-[13px] leading-relaxed text-ink-2">{m.description}</p>
                {m.url && (
                  <div className="mt-auto flex items-center gap-3 border-t border-line pt-3 text-[12.5px] font-medium">
                    {link ? (
                      <a href={link} target="_blank" rel="noreferrer" className="group/open flex items-center gap-1 text-accent">
                        Ouvrir {m.name}
                        <ArrowUpRight className="size-3.5 transition-transform group-hover/open:translate-x-0.5 group-hover/open:-translate-y-0.5" />
                      </a>
                    ) : (
                      <span className="font-normal text-ink-3">Réservé : demande l&apos;accès à un administrateur.</span>
                    )}
                    {(m.sso || m.embedded) && me.role === "admin" && (
                      <button onClick={() => setAccessFor(m.id)} className="press ml-auto flex h-7 items-center gap-1.5 rounded-lg border border-line-strong bg-surface px-2 text-ink-2 shadow-soft hover:text-ink">
                        <KeyRound className="size-3.5" />
                        Accès
                      </button>
                    )}
                  </div>
                )}
              </Card>
            );
            return m.href ? (
              <Link key={m.id} href={m.href}>
                {inner}
              </Link>
            ) : (
              <div key={m.id}>{inner}</div>
            );
          })}
        </div>
        {me.role === "admin" && (
          <p className="mx-auto mt-6 max-w-[900px] rounded-xl border border-line bg-surface-2/50 px-4 py-3 text-[12.5px] leading-relaxed text-ink-3">
            Pour brancher un outil, indique son adresse dans le fichier .env (CAIRN_URL, METRICOVE_URL, ALFRED_URL, NINO_URL, TICKUP_URL). Avec un secret partagé en plus (CAIRN_SSO_SECRET), on y entre avec son compte {APP_NAME}, sans autre mot de passe.
          </p>
        )}
      </div>
      {editing && <AccessDialog module={editing} onClose={() => setAccessFor(null)} />}
    </>
  );
}

/** Who may open a tool with their account. Admins always may. */
function AccessDialog({ module, onClose }: { module: ModuleInfo; onClose: () => void }) {
  const { users } = useApp();
  const allowed = new Set(module.allowedIds);
  /** What was just ticked, shown at once, before the server confirms. */
  const [ticked, setTicked] = useState<Record<string, boolean>>({});

  const toggle = async (userId: string, on: boolean) => {
    setTicked((t) => ({ ...t, [userId]: on }));
    try {
      await api(`/api/modules/${module.id}/access`, { method: "PUT", json: { userId, allowed: on } });
    } catch (err) {
      setTicked((t) => ({ ...t, [userId]: !on }));
      toast.error((err as Error).message);
    }
  };

  return (
    <Modal title={`Accès à ${module.name}`} description={`${module.sso ? `Les personnes choisies ouvrent ${module.name} avec leur compte ${APP_NAME}.` : `Les personnes choisies voient l'onglet Calendrier, qui affiche l'agenda de ${module.name}.`} Les administrateurs y ont toujours accès.`} onClose={onClose}>
      <ul className="scroll-thin -mx-2 flex max-h-[46vh] flex-col overflow-y-auto">
        {users.map((u) => {
          const admin = u.role === "admin";
          return (
            <li key={u.id}>
              <div className={cn("flex items-center gap-2.5 rounded-lg px-2 py-1.5", !admin && "hover:bg-ink/[0.03]")}>
                <Avatar id={u.id} name={u.name} size="sm" />
                <span className="min-w-0 flex-1 truncate text-[13.5px]">{u.name}</span>
                {admin && <span className="text-[12px] text-ink-3">Administrateur</span>}
                <Switch checked={admin || (ticked[u.id] ?? allowed.has(u.id))} disabled={admin} onChange={(on) => void toggle(u.id, on)} label={`Ouvrir ${module.name} à ${u.name}`} />
              </div>
            </li>
          );
        })}
      </ul>
    </Modal>
  );
}

/** The phone's Modules, as a list on the iPhone's home: the tools grouped by state, one tap to open. */
function MobileModules({ onAccess }: { onAccess: (id: string) => void }) {
  const { me, modules } = useApp();
  const groups: { title: string; list: ModuleInfo[] }[] = [
    { title: "Dans " + APP_NAME, list: modules.filter((m) => m.status === "core") },
    { title: "Branchés", list: modules.filter((m) => m.status === "linked") },
    { title: "Bientôt", list: modules.filter((m) => m.status === "soon") },
  ];
  const row = (m: ModuleInfo) => {
    const link = moduleLink(m);
    const soon = m.status === "soon";
    const body = (
      <>
        <span className={cn("flex size-11 shrink-0 items-center justify-center rounded-[12px] border border-line bg-surface-2", soon && "opacity-50 grayscale")}>
          <ModulePicto icon={m.icon} className="size-7" />
        </span>
        <span className="flex min-h-[64px] min-w-0 flex-1 items-center gap-2 border-b border-line py-2 pr-3">
          <span className="min-w-0 flex-1">
            <span className={cn("block truncate text-[16px] font-medium", soon && "text-ink-3")}>{m.name}</span>
            <span className="block truncate text-[13px] text-ink-3">{m.url && !link && !m.href ? "Réservé : demande l'accès" : m.role}</span>
          </span>
          {(m.sso || m.embedded) && me.role === "admin" && (
            <button onClick={(e) => (e.preventDefault(), e.stopPropagation(), onAccess(m.id))} aria-label={`Accès à ${m.name}`} className="press flex size-9 items-center justify-center rounded-full text-ink-3 active:bg-ink/[0.06]">
              <KeyRound className="size-[17px]" />
            </button>
          )}
          {m.href ? <ChevronRight className="size-[18px] text-ink-3" /> : link ? <ArrowUpRight className="size-[18px] text-accent" /> : null}
        </span>
      </>
    );
    const cls = "flex items-center gap-3 pl-3 active:bg-ink/[0.05]";
    if (m.href)
      return (
        <Link key={m.id} href={m.href} className={cls}>
          {body}
        </Link>
      );
    if (link && !soon)
      return (
        <a key={m.id} href={link} target="_blank" rel="noreferrer" className={cls}>
          {body}
        </a>
      );
    return (
      <div key={m.id} className={cls}>
        {body}
      </div>
    );
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-6 md:hidden">
      <h1 className="px-4 pt-12 font-display text-[34px] leading-none">Modules</h1>
      <p className="px-4 pt-1.5 text-[13.5px] text-ink-3">Les outils de la suite, branchés sur {APP_NAME}.</p>
      {groups
        .filter((g) => g.list.length)
        .map((g) => (
          <section key={g.title} className="mt-5">
            <h2 className="px-5 pb-1.5 text-[13px] font-semibold tracking-wide text-ink-3 uppercase">{g.title}</h2>
            <div className="mx-3 overflow-hidden rounded-2xl border border-line bg-surface shadow-soft [&>*:last-child>span:last-child]:border-0">{g.list.map(row)}</div>
          </section>
        ))}
    </div>
  );
}
