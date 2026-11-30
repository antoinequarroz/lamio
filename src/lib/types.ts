export type Role = "admin" | "member";

export type User = {
  id: string;
  name: string;
  email: string;
  role: Role;
  createdAt: string;
  /** The account of an incoming webhook (Orbi…): it posts, it never signs in. */
  bot?: boolean;
};

/** An incoming webhook of a channel. Its token is shown once, when it is created. */
export type Webhook = { id: string; conversationId: string; userId: string; name: string; createdBy: string | null; createdAt: string; lastUsedAt: string | null };

export type FileInfo = { id: string; name: string; mime: string; size: number };

export type Reaction = { emoji: string; userIds: string[] };

export type Message = {
  id: number;
  conversationId: string;
  userId: string;
  body: string;
  createdAt: string;
  editedAt: string | null;
  /** Set on a reply: the message that started the thread. Threads are one level deep. */
  parentId: number | null;
  /** On a message that started a thread. */
  replyCount: number;
  lastReplyAt: string | null;
  files: FileInfo[];
  reactions: Reaction[];
  /** The people this message mentions (@Name, or everybody with @tous). */
  mentionIds: string[];
  /** A video call started here: the message is its card. */
  call: CallInfo | null;
};

/** A call of a conversation. Its room lives in Alfred (the engine stays there). `video` false: started as an audio call. */
export type CallInfo = { slug: string; title: string; video?: boolean };

/**
 * What a call card shows, read from Alfred. Lamio adds what it remembers while the call can still
 * ring (about a minute and a half): `cancelled`, its starter called it off before anyone was there,
 * and `declined`, who refused it. The call screen asks for them when it opens or after a cut of the
 * live events: what was said meanwhile is not said again.
 */
export type CallStatus = { status: "open" | "ended" | "closed" | "unavailable" | string; live: number | null; cancelled?: boolean; declined?: string[] };

/** What Lamio's call screen needs to enter a room: the video server, a short-lived token, and the room's page in Alfred as a way out. */
export type CallEntry = { url: string; token: string; quality: "standard" | "eco"; page: string };

/**
 * A call that is ringing for me: started by someone else, a moment ago, in a conversation that rings
 * (direct or private). `ringsFor`: how long it still rings, in milliseconds, counted by the server
 * (the clock of a device may be off: the page counts from the moment it got this).
 */
export type RingingCall = { call: CallInfo; conversationId: string; messageId: number; fromId: string; at: string; ringsFor: number };

/**
 * What starting a call in a conversation answers: the call (a new one, or the one that was already
 * ringing there for me: then I answer it instead of calling across it), who it rings, and my entry
 * into its room.
 */
export type StartedCall = { call: CallInfo; rings: string[]; entry: CallEntry };

export type Conversation = {
  id: string;
  kind: "channel" | "dm";
  /** Channel name (without the #). Empty for a direct message. */
  name: string;
  topic: string;
  /** Private channel: only its members see it. */
  private: boolean;
  /** Private channel: who is in it. */
  memberIds?: string[];
  /** Direct message: the other person (yourself for your own notes). */
  otherUserId?: string;
  unread: number;
  /** Among the unread messages, how many mention me. */
  mentions: number;
  lastMessageId: number;
  /** The newest message (not a thread reply), shown under the name in the phone's list. */
  last?: { userId: string; body: string; at: string; files: number; call: boolean } | null;
  /** I may rename this channel and manage its members (its creator, or an admin). */
  canManage: boolean;
};

export type SearchHit = { id: number; conversationId: string; parentId: number | null; userId: string; body: string; createdAt: string };

export type ModuleStatus = "core" | "linked" | "soon";

export type ModuleInfo = {
  id: string;
  name: string;
  role: string;
  description: string;
  icon: string;
  status: ModuleStatus;
  /** Inside this app (core modules). */
  href?: string;
  /** Where the tool lives when it is linked (its own address, for now). */
  url?: string;
  /** The tool accepts the account of this app ("Se connecter avec Lamio"). */
  sso?: boolean;
  /** With single sign-on: whether I may open it. */
  allowed?: boolean;
  /** With single sign-on, for admins: the members who may open it. */
  allowedIds?: string[];
  /** Shown inside this app as well (Alfred's calendar in the Calendrier tab). Access is managed like single sign-on. */
  embedded?: boolean;
};

export type AppState = {
  me: User;
  /** The people. */
  users: User[];
  /** The accounts of incoming webhooks, to show who wrote their messages. */
  bots: User[];
  conversations: Conversation[];
  modules: ModuleInfo[];
  /** My mailbox, when one is plugged in: the unread mails of the inbox, for the Mails tab badge. */
  mail: { unread: number } | null;
  /** The Calendrier tab (Alfred's calendar): whether I see it. */
  calendar: boolean;
  /** Video calls in conversations (through Alfred's video): whether they are plugged in. */
  calls: boolean;
};

export type CalendarSource = "local" | "caldav";

export type RepeatRule = "none" | "daily" | "weekly" | "monthly" | "yearly" | "custom";

/** A calendar of Alfred. */
export type CalendarInfo = { id: string; name: string; color: string; source: CalendarSource; visible: boolean; readOnly: boolean };

/** One occurrence of an event (a recurring event gives several). */
export type CalendarEvent = {
  /** Unique within a response: the event and its occurrence. */
  key: string;
  /** The event in Alfred. */
  id: string;
  /** For a recurring event: which occurrence (its original start). */
  occurrenceId: string | null;
  /** The simple repeat rule, or "custom" for one Alfred cannot sum up. */
  repeat: RepeatRule;
  calendarId: string;
  title: string;
  /** ISO instant, or a date (YYYY-MM-DD) for an all-day event, end excluded. */
  start: string;
  end: string;
  allDay: boolean;
  location: string;
  description: string;
  recurring: boolean;
  /** The event is an appointment taken on Alfred's booking page: who took it. */
  booking?: CalendarBooking;
};

/** An online appointment (Alfred › Rendez-vous) behind an event of the calendar. */
export type CalendarBooking = {
  /** The kind of appointment ("Premier contact", "Séance photo"…). */
  typeName: string;
  name: string;
  email: string;
  phone: string;
  /** Alfred's video room for this appointment, when it takes place online. Its host is Alfred's account. */
  videoUrl: string | null;
};

export type CalendarData = {
  alfredUrl: string;
  /** Lamio may create and edit events (its token of Alfred allows writing). */
  writable: boolean;
  /** Calls are plugged in: an event can be given a video room, and its room opens in Lamio's call screen. */
  video: boolean;
  calendars: CalendarInfo[];
  events: CalendarEvent[];
};

/** An event that is about to start, as the server announces it (calendar reminders). */
export type EventReminder = {
  /** The event and its occurrence, as in CalendarEvent. */
  key: string;
  id: string;
  calendarId: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  /** Its place as a notification prints it: one short line, without the link of its video room. */
  location: string;
  /** Whole minutes left before it starts when this was sent (0: it starts now, or it lasts the whole day). */
  minutes: number;
  /** The slug of its video room in Alfred, when it has one: "Rejoindre" opens Lamio's call screen. */
  room: string | null;
};

/** My choices for the calendar's reminders (kept on the server: they follow me from the Mac to the iPhone). */
export type ReminderPrefs = {
  /** Minutes before an event starts (0: when it starts); null: no reminders at all. */
  lead: number | null;
  /** Events that last the whole day are announced in the morning of their first day. */
  allDay: boolean;
  /** Calendars left out of the reminders. */
  muted: string[];
};

/** What the Calendrier tab sends to create or edit an event. Dates for all-day events, end excluded. */
export type EventInput = {
  calendarId: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location: string;
  description: string;
  repeat: RepeatRule;
};

/** What the server pushes over /api/events. */
export type ServerEvent =
  | { type: "message"; message: Message }
  | { type: "message-updated"; message: Message }
  | { type: "message-deleted"; conversationId: string; id: number; parentId: number | null }
  | { type: "refresh" }
  /** Something happened to a call that rings: someone declined it, I answered it on another device, or the caller hung up before anyone answered. */
  | { type: "call"; slug: string; action: "declined" | "answered" | "cancelled"; userId: string }
  /** An event of the calendar is about to start. */
  | { type: "reminder"; reminder: EventReminder }
  /** My mailbox changed (new mails, flags, folders) or its connection status did. */
  | { type: "mail"; status: MailStatus; folders: string[]; live?: boolean; added?: MailSummary[]; alert?: MailSummary[]; sent?: { id: string; error?: string }; reminder?: MailReminder };

// ---- Mails

/** pending: never synced yet. auth: the server refused the password, nothing is retried until it changes. */
export type MailStatus = "pending" | "syncing" | "ok" | "error" | "auth";

export type MailAccountInfo = {
  email: string;
  username: string;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  status: MailStatus;
  lastError: string | null;
  syncedAt: string | null;
  /** Added under each new mail (plain text). */
  signature: string;
  /** Which new mails notify: all, only from people I have written to, or none. */
  notify: MailNotify;
  /** The permanent IMAP IDLE connection is open: new mails arrive within a second or two. */
  live: boolean;
  /** The addresses I send from, the mailbox's own first (its signature is `signature`). */
  identities: MailIdentity[];
  /** The AI help (summary, draft reply) is on: the server has an Anthropic key. Filled by the routes. */
  ai?: boolean;
};

/** Something a conversation asks of me, found by the AI help: a meeting, a task, an amount. */
export type MailAiAction = {
  kind: "rdv" | "tache" | "montant";
  title: string;
  /** Local time of Switzerland, "2026-11-27T14:00" (or "2026-11-27" for a whole day); empty when unknown. */
  start: string;
  end: string;
  allDay: boolean;
  amount: string;
  details: string;
};

/** A conversation summed up by the AI help. */
export type MailAiSummary = { summary: string; actions: MailAiAction[]; mails: number; at: string };

/** An address I send from: the mailbox's own, or an alias delivered into it. */
export type MailIdentity = {
  address: string;
  /** The name shown to the recipient; empty: my Lamio name. */
  name: string;
  signature: string;
  primary: boolean;
};

export type MailNotify = "all" | "important" | "known" | "off";

/** Something the server tells me about later: a mail nobody answered, a scheduled send that left. */
export type MailReminder = { title: string; body: string; folder?: string; uid?: number };

/** What waits on the server: a scheduled send, a snoozed mail, a follow-up. */
export type MailLaterInfo = {
  id: string;
  kind: "send" | "snooze" | "followup";
  due: string;
  subject: string;
  to: string;
  messageIds: string[];
  /** Where the mails are now (« Reportés » for a snooze, Sent for a follow-up). */
  refs: { folder: string; uid: number }[];
};

/** The tabs of the sorted inbox. */
export type MailCategory = "important" | "newsletter" | "notification";

export type MailFolder = { path: string; name: string; delimiter: string; specialUse: string | null; total: number; unread: number };

export type MailAddress = { name: string; address: string };

/** A file of a mail; part is its place in the mail (IMAP section, "2" or "1.2"), to download it. */
export type MailAttachment = { name: string; type: string; size: number; part: string };

/**
 * An opened mail. html is already cleaned on the server (see server/mail/html.ts), null for a
 * text-only mail; remoteImages says it has images to load from the internet, blocked until asked;
 * trusted: the person chose to always show the images of this sender.
 */
export type MailContent = MailSummary & { text: string; html: string | null; remoteImages: boolean; attachmentList: MailAttachment[]; trusted: boolean };

/** A conversation, as a row of the list: shown with its newest mail of the folder. */
export type MailThreadInfo = {
  id: string;
  /** Mails in the whole conversation (the folder, Sent, Archives…; not Trash or Spam). */
  count: number;
  /** Unread mails of the conversation in this folder. */
  unread: number;
  /** The uids of the conversation's mails in this folder: what an action on the row applies to. */
  uids: number[];
  /** Who wrote, oldest first ("moi" for my own mails). */
  participants: string[];
};

export type MailSummary = {
  /** Only in the "Par conversation" view. */
  thread?: MailThreadInfo;
  folder: string;
  uid: number;
  messageId: string | null;
  subject: string;
  from: MailAddress;
  to: MailAddress[];
  cc: MailAddress[];
  date: string;
  preview: string;
  seen: boolean;
  flagged: boolean;
  answered: boolean;
  attachments: boolean;
  size: number;
  /** Where the sorted inbox puts it (in the inbox and its tabs). */
  category?: MailCategory;
  /** It can be left in one click (List-Unsubscribe). */
  unsubscribe?: boolean;
};

/** Who a mail is written to, and how it relates to another one. */
export type ComposeMode = "new" | "reply" | "replyAll" | "forward" | "draft";

/** What can be done to mails from Lamio (on the real mailbox). "delete" is for good, from the Trash or the Spam. */
export type MailAction =
  | { type: "seen"; value: boolean }
  | { type: "flagged"; value: boolean }
  | { type: "move"; to: string }
  | { type: "archive" }
  | { type: "trash" }
  | { type: "spam" }
  | { type: "delete" };
