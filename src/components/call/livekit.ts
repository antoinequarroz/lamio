import { Room, Track, VideoPresets, type LocalTrack, type LocalVideoTrack } from "livekit-client";
import type { CallEntry } from "@/lib/types";

/*
 * What the call screen asks of the video engine's client (livekit-client), apart from the screen
 * itself: the room as Lamio enters it, how my microphone and my camera are opened, and the words
 * for what goes wrong. Kept out of the component so that it runs against the real library in the tests.
 */

const preset = (quality: CallEntry["quality"]) => (quality === "eco" ? VideoPresets.h360 : VideoPresets.h720);

/** The room of a call, not entered yet. */
export function createRoom(quality: CallEntry["quality"]): Room {
  const eco = quality === "eco";
  return new Room({
    adaptiveStream: true,
    dynacast: true,
    // By default the library also leaves the room on "beforeunload", which a click on a file that
    // downloads fires while the page stays where it is: the call would end without a word. The call
    // screen leaves the room itself when the page really goes away (see room.tsx).
    disconnectOnPageLeave: false,
    audioCaptureDefaults: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    videoCaptureDefaults: { resolution: preset(quality).resolution, facingMode: "user" },
    publishDefaults: { simulcast: true, dtx: true, red: true, videoEncoding: preset(quality).encoding, videoSimulcastLayers: eco ? [VideoPresets.h180] : [VideoPresets.h180, VideoPresets.h360] },
  });
}

export type Device = Track.Source.Microphone | Track.Source.Camera;

/** What is being opened in a room: one opening per device, and the tracks that are not published yet. */
export type Opening = { running: Map<Device, Promise<void>>; tracks: Set<LocalTrack> };
export const newOpening = (): Opening => ({ running: new Map(), tracks: new Set() });

/**
 * Opens my microphone or my camera and publishes it in the room, in two steps. (The library's own
 * setMicrophoneEnabled keeps a device that opens after the room was left for 15 seconds, its light
 * on, waiting for a connection that will not come.) `gone`: the screen went away meanwhile, the
 * device is released at once; so it is when the publication fails.
 *
 * One opening at a time per device: asked again while it runs (M pressed while the microphone
 * starts), it is the same opening, never a second track in the room.
 */
export function openDevice(room: Room, device: Device, opening: Opening, gone: () => boolean): Promise<void> {
  const running = opening.running.get(device);
  if (running) return running;
  const start = (async () => {
    const [track] = await room.localParticipant.createTracks(device === Track.Source.Microphone ? { audio: true } : { video: true });
    if (!track) return;
    if (gone()) return void track.stop();
    opening.tracks.add(track);
    try {
      await room.localParticipant.publishTrack(track);
    } catch (err) {
      track.stop();
      throw err;
    } finally {
      opening.tracks.delete(track);
    }
  })().finally(() => opening.running.delete(device));
  opening.running.set(device, start);
  return start;
}

/** The screen goes away: a device that was still on its way into the room is released now. */
export function releaseDevices(opening: Opening) {
  for (const track of opening.tracks) track.stop();
}

/**
 * The other camera of a phone. Its size is asked again: with the facing mode alone the library
 * restarts the picture at the browser's default size (640×480 in WebKit) and keeps it for the rest
 * of the call.
 */
export function flipCamera(track: LocalVideoTrack, to: "user" | "environment", quality: CallEntry["quality"]) {
  return track.restartTrack({ facingMode: to, resolution: preset(quality).resolution });
}

/** Why I could not enter the room, from what the video server answered (the library keeps its status on the error). */
export function entryProblem(err: unknown): string {
  const status = (err as { status?: number } | null)?.status;
  if (status === 401 || status === 403) return "L'entrée dans l'appel a expiré. Ferme et rejoins à nouveau.";
  if (status === 404) return "Cet appel est fermé.";
  return "Impossible de joindre le serveur d'appel. Vérifie ta connexion.";
}

/** What went wrong with the microphone or the camera, said so that it can be fixed. */
export function deviceProblem(what: "micro" | "caméra" | "partage d'écran", err: unknown): string {
  const name = (err as { name?: string })?.name ?? "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return what === "partage d'écran" ? "Partage d'écran refusé." : `Lamio n'a pas accès à ${what === "micro" ? "ton micro" : "ta caméra"}. Autorise-${what === "micro" ? "le" : "la"} pour Lamio dans les réglages de l'appareil, puis réessaie.`;
  }
  // A screen that cannot be shared has no device to name: it gets the plain sentence below.
  if (what !== "partage d'écran") {
    if (name === "NotFoundError" || name === "OverconstrainedError") return what === "micro" ? "Aucun micro trouvé sur cet appareil." : "Aucune caméra trouvée sur cet appareil.";
    if (name === "NotReadableError") return what === "micro" ? "Le micro est déjà pris par une autre application." : "La caméra est déjà prise par une autre application.";
  }
  return `Impossible d'ouvrir ${what === "micro" ? "le micro" : what === "caméra" ? "la caméra" : "le partage d'écran"}.`;
}

/** Faster than this, no person has closed the browser's screen picker: the system refused. */
const PICKER_MS = 700;

/**
 * What to say when sharing my screen did not start, `afterMs` after I asked. Nothing ("") when I
 * closed the browser's picker myself: that is not an error. The browser gives the same name to
 * that and to a refusal by the system (a Mac that does not let it record the screen), which must
 * not leave a button that looks dead: the system says so in its message, or answers at once.
 */
export function shareProblem(err: unknown, afterMs: number): string {
  const { name = "", message = "" } = (err ?? {}) as { name?: string; message?: string };
  if (name === "AbortError") return "";
  if (name !== "NotAllowedError") return deviceProblem("partage d'écran", err);
  return /system/i.test(message) || afterMs < PICKER_MS ? "Partage d'écran refusé par le système. Autorise-le dans Réglages Système, Confidentialité et sécurité, Enregistrement de l'écran." : "";
}
