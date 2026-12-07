import "server-only";
import { listConversations } from "@/server/db";
import * as devices from "@/server/mail/store";
import { apnsConfig, deadToken, sendApns, type ApnsConfig, type ApnsMessage, type ApnsResult } from "./apns";

/*
 * A notification on someone's iPhones, through Apple (APNs), for what is not a mail: a call that
 * rings, an event that is about to start. Without the Apple key (see apns.ts) nothing is sent and
 * nothing breaks: the open app is told through the live events anyway.
 */

export type PushAlert = {
  /** Replaces an earlier notification with the same id on the phone. */
  id: string;
  title: string;
  subtitle?: string;
  body: string;
  /** The page of Lamio it is about: the app opens there. */
  url: string;
  /** Groups the notifications of one kind on the lock screen ("call", "calendar"). */
  thread: string;
  /** Breaks through a Focus when the app is allowed to (a call, an event that starts). */
  urgent?: boolean;
  /** Not delivered after this instant (ms): a call that stopped ringing is not announced late. */
  expiresAt?: number;
  /** No sound: it only takes the place of an earlier notification (a call that stopped ringing becomes "Appel manqué"). */
  quiet?: boolean;
};

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The icon's badge: unread mails of the inbox and unread messages of Lamio. */
export const badgeOf = (userId: string) => (devices.inboxUnread(userId) ?? 0) + listConversations(userId).reduce((n, c) => n + c.unread, 0);

export function alertMessages(tokens: string[], alert: PushAlert, badge: number): ApnsMessage[] {
  const aps = {
    alert: { title: clip(alert.title, 120), ...(alert.subtitle && { subtitle: clip(alert.subtitle, 120) }), body: clip(alert.body, 180) },
    badge,
    ...(!alert.quiet && { sound: "default" }),
    "thread-id": alert.thread,
    ...(alert.urgent && { "interruption-level": "time-sensitive" }),
  };
  return tokens.map((token) => ({ token, collapseId: alert.id, payload: { aps, url: alert.url }, ...(alert.expiresAt && { expiresAt: alert.expiresAt }) }));
}

/** Whether a push can reach this person: the Apple key is there and one of their iPhones is known. */
export const reachesPhone = (userId: string, config: ApnsConfig | null = apnsConfig()) => !!config && devices.pushDevices(userId).some((d) => d.platform === "ios");

type Deps = { config?: ApnsConfig | null; send?: (c: ApnsConfig, m: ApnsMessage[]) => Promise<ApnsResult[]> };

/** Sends one alert to the iPhones of these people. Dead tokens are forgotten. Never throws. */
export async function pushAlert(userIds: string[], alert: PushAlert, deps: Deps = {}): Promise<ApnsResult[]> {
  const config = deps.config === undefined ? apnsConfig() : deps.config;
  if (!config || !userIds.length) return [];
  try {
    const messages = [...new Set(userIds)].flatMap((userId) => {
      const tokens = devices.pushDevices(userId).filter((d) => d.platform === "ios").map((d) => d.token);
      return tokens.length ? alertMessages(tokens, alert, badgeOf(userId)) : [];
    });
    if (!messages.length) return [];
    const results = await (deps.send ?? sendApns)(config, messages);
    for (const r of results) if (deadToken(r)) devices.removePushDevice(r.token);
    return results;
  } catch {
    return [];
  }
}
