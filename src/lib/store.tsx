"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { setAppBadge } from "./notifications";
import { toast } from "sonner";
import type { AppState, CallEntry, CallInfo, Conversation, ServerEvent, StartedCall, User } from "./types";
import { api, APP_NAME } from "./utils";

/** What a conversation view hears: server events, plus "resync" after the connection came back. */
export type LiveEvent = ServerEvent | { type: "resync" };

type Store = AppState & {
  loaded: boolean;
  error: string;
  userById: (id: string | undefined) => User | undefined;
  /** Display name of a conversation: "#canal" or the other person's name. */
  titleOf: (c: Conversation) => string;
  reload: () => Promise<void>;
  /** The conversation on screen: its messages are read as they arrive. */
  setActive: (id: string | null) => void;
  markRead: (id: string, messageId: number) => void;
  /** Is this conversation on screen, in a visible tab, right now? */
  isReading: (id: string) => boolean;
  listen: (fn: (event: LiveEvent) => void) => () => void;
  commandOpen: boolean;
  setCommandOpen: (open: boolean) => void;
  dialog: "channel" | "dm" | null;
  setDialog: (dialog: "channel" | "dm" | null) => void;
  /** The call I am in, shown by Lamio's call screen, if any. */
  call: OpenCall | null;
  /**
   * Enters a call (asks the server for my entry). `video` false: join with the camera off.
   * `eventAt`: the call is the video room of an event of the calendar, which starts then.
   * False when it could not.
   */
  joinCall: (call: CallInfo, opts?: { video?: boolean; conversationId?: string; rings?: string[]; eventAt?: string }) => Promise<boolean>;
  /**
   * Starts a call in a conversation, audio or video, and enters it. When a call already rings for me
   * there, the server answers with that one: I answer it instead of calling across it.
   */
  startCall: (conversationId: string, video: boolean) => Promise<void>;
  /** Closes the call screen. The call itself is not told anything: see endCall. */
  leaveCall: () => void;
  /**
   * Hangs up the call I am in, the way its screen does (a call of mine that still rings people is
   * called off), to take another one. Just closes the screen when none is there to say how.
   */
  endCall: () => void;
  /** The call screen says how it leaves the call, for endCall. Returns the function that takes it back. */
  registerCallScreen: (leave: () => void) => () => void;
};

/**
 * A call I am in. `entry`: how the call screen reaches the room. `rings`: the people my call is
 * ringing (I started it in a direct conversation or a small private channel), empty otherwise.
 */
export type OpenCall = { slug: string; title: string; video: boolean; entry: CallEntry; conversationId: string | null; rings: string[] };

/** Said when the call screen cannot be shown (here before anything is asked of the server, and by the call window). */
export const NO_CALL_SCREEN = "Impossible d'ouvrir l'écran d'appel. Recharge Lamio et réessaie.";

/**
 * The call screen is a chunk of its own (it brings the video engine's client with it) and may fail
 * to load: Lamio was updated since this page was opened, or the network dropped for a second.
 * Loaded before the server is asked anything: a call whose screen cannot open must not ring anyone,
 * and an answer that cannot be shown must not count as one.
 */
const callScreenLoads = () =>
  import("@/components/call/room").then(
    () => true,
    () => (toast.error(NO_CALL_SCREEN), false),
  );

const Ctx = createContext<Store | null>(null);

export function useApp() {
  const store = useContext(Ctx);
  if (!store) throw new Error("useApp hors de AppProvider");
  return store;
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<AppState | null>(null);
  const [error, setError] = useState("");
  const [commandOpen, setCommandOpen] = useState(false);
  const [call, setCall] = useState<OpenCall | null>(null);

  const inCall = useRef(false);
  /** Asks Lamio's server for my entry to the call (Alfred gives it), then opens the call screen. */
  const joinCall = useCallback<Store["joinCall"]>(async (info, opts) => {
    // One call at a time.
    if (inCall.current) {
      toast("Tu es déjà en appel", { id: "in-call", description: "Quitte l'appel en cours pour en rejoindre un autre." });
      return false;
    }
    inCall.current = true;
    try {
      if (!(await callScreenLoads())) return (inCall.current = false);
      // A call of a conversation is open to who reads the conversation; the room of an event, to who sees the calendar.
      const entry = opts?.eventAt
        ? await api<CallEntry>(`/api/calendar/video/${encodeURIComponent(info.slug)}/join`, { method: "POST", json: { at: opts.eventAt } })
        : await api<CallEntry>(`/api/calls/${encodeURIComponent(info.slug)}/join`, { method: "POST" });
      setCall({ slug: info.slug, title: info.title, video: opts?.video ?? info.video !== false, entry, conversationId: opts?.conversationId ?? null, rings: opts?.rings ?? [] });
      // The invitation to this call, if it is still on screen, has been answered.
      toast.dismiss(`call:${info.slug}`);
      return true;
    } catch (err) {
      inCall.current = false;
      toast.error((err as Error).message);
      return false;
    }
  }, []);
  /** A call is being started: two buttons pressed one after the other (the header's, a card's) start one call. */
  const starting = useRef(false);
  const startCall = useCallback<Store["startCall"]>(async (conversationId, video) => {
    if (starting.current) return;
    if (inCall.current) return void toast("Tu es déjà en appel", { id: "in-call", description: "Quitte l'appel en cours pour en lancer un autre." });
    starting.current = inCall.current = true;
    try {
      if (!(await callScreenLoads())) return void (inCall.current = false);
      // The server took my entry before it rang anyone: the call screen opens with it.
      const started = await api<StartedCall>(`/api/conversations/${conversationId}/call`, { method: "POST", json: { video } });
      setCall({ slug: started.call.slug, title: started.call.title, video, entry: started.entry, conversationId, rings: started.rings });
      toast.dismiss(`call:${started.call.slug}`);
    } catch (err) {
      inCall.current = false;
      toast.error((err as Error).message);
    } finally {
      starting.current = false;
    }
  }, []);
  const leaveCall = useCallback(() => {
    inCall.current = false;
    setCall(null);
  }, []);
  const screenLeave = useRef<(() => void) | null>(null);
  const registerCallScreen = useCallback<Store["registerCallScreen"]>((leave) => {
    screenLeave.current = leave;
    return () => {
      if (screenLeave.current === leave) screenLeave.current = null;
    };
  }, []);
  const endCall = useCallback(() => (screenLeave.current ?? leaveCall)(), [leaveCall]);
  const [dialog, setDialog] = useState<Store["dialog"]>(null);
  const active = useRef<string | null>(null);
  const meId = useRef("");
  const known = useRef(new Set<string>());
  const listeners = useRef(new Set<(event: LiveEvent) => void>());

  const reload = useCallback(async () => {
    try {
      const next = await api<AppState>("/api/state");
      meId.current = next.me.id;
      known.current = new Set(next.conversations.map((c) => c.id));
      // The conversation on screen is being read: its counter stays at zero.
      setState({ ...next, conversations: next.conversations.map((c) => (c.id === active.current && !document.hidden ? { ...c, unread: 0, mentions: 0 } : c)) });
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    reload();
    let source: EventSource | null = null;
    let dropped = false;
    const connect = () => {
      source = new EventSource("/api/events");
      source.onopen = () => {
        if (!dropped) return;
        // Events were missed while offline: reload everything.
        dropped = false;
        reload();
        listeners.current.forEach((fn) => fn({ type: "resync" }));
      };
      source.onerror = () => {
        dropped = true;
      };
      source.onmessage = (e) => {
        const event = JSON.parse(e.data) as ServerEvent;
        if (event.type === "refresh") return void reload();
        // The badge of the Mails tab follows the inbox.
        if (event.type === "mail") void reload();
        if (event.type === "message") {
          const { conversationId, id, userId, mentionIds, parentId, body, createdAt, files, call } = event.message;
          const reading = conversationId === active.current && !document.hidden;
          const counts = !reading && userId !== meId.current;
          const mentioned = counts && mentionIds.includes(meId.current);
          // A direct message from someone new: the conversation is not in the list yet.
          if (!known.current.has(conversationId)) void reload();
          setState((s) => s && { ...s, conversations: s.conversations.map((c) => (c.id === conversationId ? { ...c, lastMessageId: Math.max(c.lastMessageId, id), last: parentId ? c.last : { userId, body: body.slice(0, 160), at: createdAt, files: files.length, call: !!call }, unread: counts ? c.unread + 1 : c.unread, mentions: mentioned ? c.mentions + 1 : c.mentions } : c)) });
        }
        listeners.current.forEach((fn) => fn(event));
      };
    };
    connect();
    return () => source?.close();
  }, [reload]);

  const markRead = useCallback((id: string, messageId: number) => {
    setState((s) => (s && s.conversations.some((c) => c.id === id && (c.unread || c.mentions)) ? { ...s, conversations: s.conversations.map((c) => (c.id === id ? { ...c, unread: 0, mentions: 0 } : c)) } : s));
    if (messageId > 0) api(`/api/conversations/${id}/read`, { method: "POST", json: { messageId } }).catch(() => {});
  }, []);

  const setActive = useCallback((id: string | null) => {
    active.current = id;
  }, []);

  const isReading = useCallback((id: string) => id === active.current && !document.hidden, []);

  const listen = useCallback((fn: (event: LiveEvent) => void) => {
    listeners.current.add(fn);
    return () => void listeners.current.delete(fn);
  }, []);

  const unread = state?.conversations.reduce((n, c) => n + c.unread, 0) ?? 0;
  const mailUnread = state?.mail?.unread ?? 0;
  useEffect(() => {
    document.title = unread ? `(${unread}) ${APP_NAME}` : APP_NAME;
  }, [unread]);
  // The app's icon counts the unread messages and the unread mails of the inbox.
  useEffect(() => setAppBadge(unread + mailUnread), [unread, mailUnread]);

  const store = useMemo<Store | null>(() => {
    if (!state) return null;
    const byId = new Map([...state.users, ...(state.bots ?? [])].map((u) => [u.id, u]));
    const userById = (id: string | undefined) => (id ? byId.get(id) : undefined);
    return {
      ...state,
      loaded: true,
      error,
      userById,
      titleOf: (c) => (c.kind === "channel" ? `#${c.name}` : c.otherUserId === state.me.id ? `${state.me.name} (toi)` : (userById(c.otherUserId)?.name ?? "Ancien membre")),
      reload,
      setActive,
      markRead,
      isReading,
      listen,
      commandOpen,
      setCommandOpen,
      dialog,
      setDialog,
      call,
      joinCall,
      startCall,
      leaveCall,
      endCall,
      registerCallScreen,
    };
  }, [state, error, reload, setActive, markRead, isReading, listen, commandOpen, dialog, call, joinCall, startCall, leaveCall, endCall, registerCallScreen]);

  if (!store) {
    return error ? (
      <div className="flex h-dvh flex-col items-center justify-center gap-2 p-8 text-center">
        <p className="text-[15px] font-medium">Impossible de charger {APP_NAME}</p>
        <p className="text-[13px] text-ink-3">{error}</p>
      </div>
    ) : (
      <div className="h-dvh" />
    );
  }
  return <Ctx.Provider value={store}>{children}</Ctx.Provider>;
}
