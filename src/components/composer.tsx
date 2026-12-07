"use client";

import { ArrowUp, Paperclip, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { EVERYONE } from "@/lib/mentions";
import { useApp } from "@/lib/store";
import type { FileInfo, Message } from "@/lib/types";
import { api, cn, fileSize } from "@/lib/utils";
import { FileBadge } from "./file-badge";
import { Avatar, Kbd, primaryClass } from "./ui";

/** The "@…" being typed just before the caret, if any. */
function mentionAt(text: string, caret: number) {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf("@");
  if (at === -1 || /[\p{L}\p{N}_]/u.test(before[at - 1] ?? "")) return null;
  const query = before.slice(at + 1);
  // A name has at most a few words; a line break or a long run means this "@" is not a mention.
  return query.length <= 30 && !query.includes("\n") && query.split(" ").length <= 3 ? { at, query: query.toLowerCase() } : null;
}

type Pending = { key: string; name: string; size: number; file?: FileInfo };

type Props = {
  conversationId: string;
  /** Set to reply in a thread. */
  parentId?: number;
  placeholder: string;
  onSent: (m: Message) => void;
  /** Narrow version, for the thread panel. */
  compact?: boolean;
};

export function Composer({ conversationId, parentId, placeholder, onSent, compact }: Props) {
  const [text, setText] = useState("");
  const [pending, setPending] = useState<Pending[]>([]);
  const [sending, setSending] = useState(false);
  const [dragging, setDragging] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);

  // Mentions: the people who can read this conversation, plus @tous in a channel.
  const { conversations, users, me } = useApp();
  const conversation = conversations.find((c) => c.id === conversationId);
  const [mention, setMention] = useState<{ at: number; query: string } | null>(null);
  const [choice, setChoice] = useState(0);
  const readers = !conversation ? [] : conversation.kind === "dm" ? users.filter((u) => u.id === conversation.otherUserId || u.id === me.id) : conversation.private ? users.filter((u) => conversation.memberIds?.includes(u.id)) : users;
  const suggestions = !mention
    ? []
    : [
        ...readers.filter((u) => u.id !== me.id && u.name.toLowerCase().split(/\s+/).some((word) => word.startsWith(mention.query) || u.name.toLowerCase().startsWith(mention.query))).map((u) => ({ key: u.id, name: u.name, hint: u.email, id: u.id as string | undefined })),
        ...(conversation?.kind === "channel" && EVERYONE.startsWith(mention.query) ? [{ key: EVERYONE, name: EVERYONE, hint: "Prévenir tout le monde ici", id: undefined }] : []),
      ].slice(0, 6);

  const track = (el: HTMLTextAreaElement) => {
    setMention(mentionAt(el.value, el.selectionStart));
    setChoice(0);
  };

  const pick = (name: string) => {
    const el = area.current;
    if (!el || !mention) return;
    const next = `${text.slice(0, mention.at)}@${name} ${text.slice(el.selectionStart)}`;
    const caret = mention.at + name.length + 2;
    setText(next);
    setMention(null);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(caret, caret);
    });
  };

  useEffect(() => {
    setText("");
    setPending([]);
    setMention(null);
    // Typing right away on a computer; on a phone this would pop the keyboard open.
    if (window.matchMedia("(min-width: 768px)").matches) area.current?.focus();
  }, [conversationId, parentId]);

  // The field grows with the text, up to a few lines.
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [text]);

  const upload = (files: FileList | File[]) => {
    for (const file of Array.from(files)) {
      const key = `${Date.now()}-${Math.random()}`;
      setPending((p) => [...p, { key, name: file.name, size: file.size }]);
      const form = new FormData();
      form.append("file", file);
      api<FileInfo>("/api/files", { method: "POST", body: form }).then(
        (info) => setPending((p) => p.map((x) => (x.key === key ? { ...x, file: info } : x))),
        (e) => {
          setPending((p) => p.filter((x) => x.key !== key));
          toast.error(`${file.name} : ${(e as Error).message}`);
        },
      );
    }
  };

  const uploading = pending.some((p) => !p.file);
  const canSend = !sending && !uploading && (text.trim().length > 0 || pending.length > 0);

  const send = async () => {
    if (!canSend) return;
    setSending(true);
    try {
      const message = await api<Message>(`/api/conversations/${conversationId}/messages`, { method: "POST", json: { body: text, fileIds: pending.map((p) => p.file!.id), parentId } });
      setText("");
      setPending([]);
      onSent(message);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSending(false);
      area.current?.focus();
    }
  };

  return (
    <div className={cn("pb-5 max-md:px-2 max-md:pt-1.5 max-md:pb-2", compact ? "px-4" : "px-7")}>
      <div
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("Files")) {
            e.preventDefault();
            setDragging(true);
          }
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (e.dataTransfer.files.length) upload(e.dataTransfer.files);
        }}
        className={cn(
          "group/composer relative rounded-[16px] border bg-surface shadow-card transition-[border-color,box-shadow] duration-150 focus-within:border-accent/60 focus-within:shadow-[0_0_0_4px_var(--accent-soft)] max-md:flex max-md:flex-wrap max-md:items-end max-md:rounded-[22px] max-md:shadow-none max-md:focus-within:shadow-none",
          dragging ? "border-accent border-dashed shadow-[0_0_0_4px_var(--accent-soft)]" : "border-line-strong",
        )}
      >
        {suggestions.length > 0 && (
          <div role="listbox" aria-label="Mentionner" className="dialog-popup absolute bottom-full left-0 z-20 mb-2 w-[min(320px,100%)] overflow-hidden rounded-[14px] border border-line-strong bg-surface p-1 shadow-pop">
            {suggestions.map((s, i) => (
              <button
                key={s.key}
                role="option"
                aria-selected={i === choice}
                // mousedown, not click: the field must keep the focus.
                onMouseDown={(e) => (e.preventDefault(), pick(s.name))}
                onMouseEnter={() => setChoice(i)}
                className={cn("flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left", i === choice && "bg-ink/[0.06]")}
              >
                {s.id ? <Avatar id={s.id} name={s.name} size="sm" /> : <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-accent-soft text-[13px] font-semibold text-accent">@</span>}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13.5px] font-medium leading-tight">{s.id ? s.name : `@${s.name}`}</span>
                  <span className="block truncate text-[11.5px] leading-tight text-ink-3">{s.hint}</span>
                </span>
              </button>
            ))}
          </div>
        )}
        {pending.length > 0 && (
          <div className="flex flex-wrap gap-1.5 px-3 pt-3 max-md:-order-1 max-md:basis-full">
            {pending.map((p) => (
              <span key={p.key} className={cn("pop-in flex max-w-full items-center gap-2 rounded-[10px] border border-line bg-surface-2 py-1 pr-1 pl-1 text-[12px]", !p.file && "animate-pulse")}>
                <FileBadge name={p.name} size="sm" />
                <span className="min-w-0">
                  <span className="block truncate font-medium leading-tight">{p.name}</span>
                  <span className="block text-[11px] leading-tight text-ink-3">{p.file ? fileSize(p.size) : "envoi…"}</span>
                </span>
                <button onClick={() => setPending((list) => list.filter((x) => x.key !== p.key))} aria-label={`Retirer ${p.name}`} className="flex size-5 shrink-0 items-center justify-center rounded text-ink-3 hover:bg-ink/[0.06] hover:text-ink">
                  <X className="size-3.5" />
                </button>
              </span>
            ))}
          </div>
        )}
        <textarea
          ref={area}
          rows={1}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            track(e.target);
          }}
          onSelect={(e) => {
            // Moving the caret away from the "@…" closes the suggestions; staying on it keeps the choice.
            const next = mentionAt(e.currentTarget.value, e.currentTarget.selectionStart);
            if (next?.at !== mention?.at || next?.query !== mention?.query) track(e.currentTarget);
          }}
          onBlur={() => setMention(null)}
          onKeyDown={(e) => {
            if (suggestions.length) {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                return setChoice((c) => (c + (e.key === "ArrowDown" ? 1 : suggestions.length - 1)) % suggestions.length);
              }
              if ((e.key === "Enter" || e.key === "Tab") && !e.nativeEvent.isComposing) {
                e.preventDefault();
                return pick(suggestions[Math.min(choice, suggestions.length - 1)].name);
              }
              if (e.key === "Escape") {
                e.stopPropagation();
                return setMention(null);
              }
            }
            // On a phone, the keyboard's return goes to the next line: the button sends, as in Messages.
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && !window.matchMedia("(hover: none)").matches) {
              e.preventDefault();
              send();
            }
          }}
          onPaste={(e) => {
            if (e.clipboardData.files.length) {
              e.preventDefault();
              upload(e.clipboardData.files);
            }
          }}
          maxLength={8000}
          placeholder={dragging ? "Dépose le fichier ici" : placeholder}
          className="scroll-thin block w-full resize-none bg-transparent px-3.5 pt-3 pb-1 text-[14.5px] leading-[1.5] outline-none placeholder:text-ink-3 max-md:max-h-[40vh] max-md:w-auto max-md:min-w-0 max-md:flex-1 max-md:px-1 max-md:py-[9px] max-md:text-[16px] max-md:leading-[22px]"
        />
        <div className="flex items-center gap-1 px-2 pb-2 max-md:contents">
          <input ref={picker} type="file" multiple hidden onChange={(e) => (e.target.files?.length && upload(e.target.files), (e.target.value = ""))} />
          <button onClick={() => picker.current?.click()} aria-label="Joindre un fichier" title="Joindre un fichier" className="press flex size-8 items-center justify-center rounded-lg text-ink-3 hover:bg-ink/[0.05] hover:text-ink max-md:order-first max-md:m-[3px] max-md:size-9 max-md:rounded-full max-md:text-accent">
            <Paperclip className="size-4 max-md:size-[19px]" />
          </button>
          {/* The keys, only while I am writing: an empty field stays calm. */}
          {!compact && (
            <span className="ml-auto flex items-center gap-1 text-[11px] text-ink-3 opacity-0 transition-opacity duration-150 group-focus-within/composer:opacity-100 max-md:hidden">
              <Kbd>↵</Kbd> envoyer
              <span className="mx-1 text-line-strong">·</span>
              <Kbd>⇧</Kbd>
              <Kbd>↵</Kbd> à la ligne
            </span>
          )}
          <button onClick={send} disabled={!canSend} aria-label="Envoyer" className={cn("press ml-2 flex size-8 items-center justify-center rounded-lg disabled:pointer-events-none disabled:opacity-35 max-md:m-[5px] max-md:rounded-full", compact && "ml-auto", primaryClass)}>
            <ArrowUp className="size-4" strokeWidth={2.6} />
          </button>
        </div>
      </div>
    </div>
  );
}
