"use client";

import { Command } from "cmdk";
import { Hash, LayoutGrid, Lock, Mail, Plus, Search, Settings, SquarePen } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useApp } from "@/lib/store";
import type { MailSummary, SearchHit } from "@/lib/types";
import { api, clock, dayLabel } from "@/lib/utils";
import { Avatar, Kbd } from "./ui";

export function CommandMenu() {
  const { conversations, users, me, commandOpen: open, setCommandOpen: setOpen, setDialog, reload, userById, titleOf } = useApp();
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [mails, setMails] = useState<MailSummary[]>([]);

  // Messages are searched on the server, a moment after typing stops.
  useEffect(() => {
    const q = query.trim();
    if (!open || q.length < 2) {
      setHits([]);
      setMails([]);
      return;
    }
    let current = true;
    const timer = setTimeout(() => {
      api<{ hits: SearchHit[] }>(`/api/search?q=${encodeURIComponent(q)}`).then(
        (r) => current && setHits(r.hits),
        () => {},
      );
      // The mails too, from the local copy of the mailbox (the Mails tab searches the server as well).
      api<{ messages: MailSummary[] }>(`/api/mail/search?q=${encodeURIComponent(q)}&limit=5`).then(
        (r) => current && setMails(r.messages),
        () => {},
      );
    }, 180);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query, open]);

  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);

  const run = (fn: () => void) => {
    setOpen(false);
    fn();
  };

  const openDm = async (userId: string) => {
    const { id } = await api<{ id: string }>("/api/conversations", { method: "POST", json: { kind: "dm", userId } });
    await reload();
    router.push(`/c/${id}`);
  };

  return (
    <Command.Dialog
      open={open}
      onOpenChange={setOpen}
      label="Recherche"
      overlayClassName="dialog-backdrop fixed inset-0 z-40 bg-scrim backdrop-blur-[3px]"
      contentClassName="fixed top-[14vh] left-1/2 z-50 w-[min(620px,calc(100vw-32px))] -translate-x-1/2 overflow-hidden rounded-[20px] border border-line-strong bg-surface shadow-dialog max-md:top-[calc(env(safe-area-inset-top)+8px)] max-md:w-[calc(100vw-16px)]"
    >
      <div className="flex items-center gap-3 border-b border-line px-4">
        <Search className="size-[18px] shrink-0 text-ink-3" strokeWidth={2.1} />
        <Command.Input value={query} onValueChange={setQuery} placeholder="Chercher un message, un mail, un canal, une personne…" className="h-14 min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-ink-3 max-md:text-[16px]" />
        <Kbd className="shrink-0 max-md:hidden">Échap</Kbd>
      </div>
      <Command.List className="scroll-thin max-h-[380px] overflow-y-auto p-2 max-md:max-h-[55dvh] [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-2.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[10.5px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:tracking-[0.06em] [&_[cmdk-group-heading]]:text-ink-3 [&_[cmdk-group-heading]]:uppercase">
        {/* The menu only counts its own matches: with messages found by the server, it is not empty. */}
        {!hits.length && !mails.length && <Command.Empty className="flex flex-col items-center gap-1 py-12 text-center">
            <span className="font-display text-[20px]">Rien trouvé</span>
            <span className="text-[12.5px] text-ink-3">Essaie un autre mot, ou une partie d&apos;un nom.</span>
          </Command.Empty>}
        <Command.Group heading="Canaux">
          {conversations
            .filter((c) => c.kind === "channel")
            .map((c) => (
              <Item key={c.id} value={`canal ${c.name} ${c.topic} ${c.id}`} onSelect={() => run(() => router.push(`/c/${c.id}`))} icon={c.private ? <Lock className="size-4" /> : <Hash className="size-4" />}>
                <span className="min-w-0 flex-1 truncate">{c.name}</span>
                {c.topic && <span className="max-w-[45%] shrink-0 truncate text-[11.5px] text-ink-3">{c.topic}</span>}
              </Item>
            ))}
        </Command.Group>
        <Command.Group heading="Personnes">
          {users.map((u) => (
            <Item key={u.id} value={`personne ${u.name} ${u.email} ${u.id}`} onSelect={() => run(() => openDm(u.id))} icon={<Avatar id={u.id} name={u.name} size="xs" />}>
              <span className="min-w-0 flex-1 truncate">{u.id === me.id ? `${u.name} (toi)` : u.name}</span>
              <span className="shrink-0 text-[11.5px] text-ink-3">{u.email}</span>
            </Item>
          ))}
        </Command.Group>
        {hits.length > 0 && (
          <Command.Group heading="Messages" forceMount>
            {hits.map((h) => {
              const conversation = conversations.find((c) => c.id === h.conversationId);
              return (
                // forceMount: the server already matched these, the menu's own filter must not hide them.
                <Command.Item
                  key={h.id}
                  forceMount
                  value={`message-${h.id}`}
                  onSelect={() => run(() => router.push(`/c/${h.conversationId}?m=${h.id}${h.parentId ? `&t=${h.parentId}` : ""}`))}
                  className="flex cursor-default items-start gap-2.5 rounded-[10px] px-2 py-2 text-[13.5px] text-ink-2 data-[selected=true]:bg-ink/[0.055] data-[selected=true]:text-ink"
                >
                  <Avatar id={h.userId} name={userById(h.userId)?.name ?? "?"} size="sm" className="mt-px" />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-1.5 text-[11.5px] text-ink-3">
                      <span className="truncate font-medium text-ink-2">{userById(h.userId)?.name ?? "Ancien membre"}</span>
                      <span className="truncate">{!conversation ? "" : conversation.kind === "dm" ? "message direct" : titleOf(conversation)}</span>
                      <span className="ml-auto shrink-0 first-letter:uppercase">
                        {dayLabel(h.createdAt)}, {clock(h.createdAt)}
                      </span>
                    </span>
                    <span className="line-clamp-2 [overflow-wrap:anywhere]">{h.body}</span>
                  </span>
                </Command.Item>
              );
            })}
          </Command.Group>
        )}
        {mails.length > 0 && (
          <Command.Group heading="Mails" forceMount>
            {mails.map((m) => (
              <Command.Item
                key={`${m.folder}|${m.uid}`}
                forceMount
                value={`mail-${m.folder}-${m.uid}`}
                onSelect={() => run(() => router.push(`/mail?${new URLSearchParams({ ...(m.folder !== "INBOX" && { f: m.folder }), m: String(m.uid) })}`))}
                className="flex cursor-default items-start gap-2.5 rounded-[10px] px-2 py-2 text-[13.5px] text-ink-2 data-[selected=true]:bg-ink/[0.055] data-[selected=true]:text-ink"
              >
                <Avatar id={(m.from.address || m.from.name).toLowerCase()} name={m.from.name || m.from.address} size="sm" className="mt-px" />
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline gap-1.5 text-[11.5px] text-ink-3">
                    <span className="truncate font-medium text-ink-2">{m.from.name || m.from.address}</span>
                    <span className="ml-auto shrink-0 first-letter:uppercase">
                      {dayLabel(m.date)}, {clock(m.date)}
                    </span>
                  </span>
                  <span className="block truncate">{m.subject || "(sans objet)"}</span>
                </span>
              </Command.Item>
            ))}
          </Command.Group>
        )}
        <Command.Group heading="Actions">
          <Item onSelect={() => run(() => setDialog("dm"))} icon={<SquarePen className="size-4" />}>
            Nouveau message
          </Item>
          <Item onSelect={() => run(() => setDialog("channel"))} icon={<Plus className="size-4" />}>
            Créer un canal
          </Item>
          <Item onSelect={() => run(() => router.push("/mail"))} icon={<Mail className="size-4" />}>
            Mails
          </Item>
          <Item onSelect={() => run(() => router.push("/modules"))} icon={<LayoutGrid className="size-4" />}>
            Modules
          </Item>
          <Item onSelect={() => run(() => router.push("/settings"))} icon={<Settings className="size-4" />}>
            Réglages
          </Item>
        </Command.Group>
      </Command.List>
      <div className="flex items-center gap-4 border-t border-line bg-surface-2/50 px-4 py-2 text-[11.5px] text-ink-3 max-md:hidden">
        <span className="flex items-center gap-1.5">
          <Kbd>↑</Kbd>
          <Kbd>↓</Kbd>
          naviguer
        </span>
        <span className="flex items-center gap-1.5">
          <Kbd>↵</Kbd>
          ouvrir
        </span>
        <span className="ml-auto flex items-center gap-1.5">
          <Kbd>⌘</Kbd>
          <Kbd>K</Kbd>
          ouvrir et fermer
        </span>
      </div>
    </Command.Dialog>
  );
}

function Item({ children, icon, onSelect, value }: { children: React.ReactNode; icon: React.ReactNode; onSelect: () => void; value?: string }) {
  return (
    <Command.Item value={value} onSelect={onSelect} className="group/item flex h-10 cursor-default items-center gap-2.5 rounded-[10px] px-2 text-[13.5px] text-ink-2 data-[selected=true]:bg-ink/[0.055] data-[selected=true]:text-ink">
      <span className="flex size-6 shrink-0 items-center justify-center text-ink-3 group-data-[selected=true]/item:text-accent">{icon}</span>
      {children}
    </Command.Item>
  );
}
