import { NextResponse } from "next/server";
import { tickupChannel } from "@/server/db";
import { body, fail } from "@/server/http";
import { eventText, postInProject, readProject, syncProjects, tickupToken, tickupTokenProblem, validBearer } from "@/server/tickup-events";
import { withinRate } from "@/server/webhook";

export const dynamic = "force-dynamic";

/** At most this many messages per minute and per project: an agent changing 200 tickets must not flood a channel. */
const PER_MINUTE = 60;

/**
 * TickUp's events (SUITE_WEBHOOK_URL on its side), with "Authorization: Bearer <TICKUP_WEBHOOK_TOKEN>".
 *   { source: "tickup", event, project, text, … }   →   200 { ok, posted }
 *   { source: "tickup", event: "projects.sync", data: { projects } }   →   200 { ok, message }
 * The sentence (`text`) goes to the channel of its project, opened by the first one.
 */
export async function POST(req: Request) {
  const token = tickupToken();
  if (!token) return fail(tickupTokenProblem(), 404);
  if (!validBearer(token, req.headers.get("authorization"))) return fail("Jeton refusé", 401);
  const data = await body(req);
  if (data.source !== "tickup" || typeof data.event !== "string") return fail("Événement TickUp attendu");

  if (data.event === "projects.sync") {
    const raw = data.data && typeof data.data === "object" ? (data.data as Record<string, unknown>).projects : null;
    const { created, existing, message } = syncProjects(raw);
    return NextResponse.json({ ok: true, created, existing, message });
  }

  const project = readProject(data.project);
  const text = eventText(data.text);
  // Nothing worth a message (a description edited…), or an event that is not about a project.
  if (!project || !text) return NextResponse.json({ ok: true, posted: false });
  // A project deleted before it ever had a channel: no channel opened just to say so.
  if (data.event === "project.deleted" && !tickupChannel(project.id)) return NextResponse.json({ ok: true, posted: false });
  if (!withinRate(`tickup:${project.id}`, PER_MINUTE)) return fail("Trop de messages pour ce projet, réessaie dans une minute", 429);
  const message = postInProject(project, text);
  if (!message) return fail("Aucun nom de canal libre pour ce projet", 409);
  return NextResponse.json({ ok: true, posted: true, conversationId: message.conversationId, id: message.id });
}
