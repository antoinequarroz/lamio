import { describe, expect, it, vi } from "vitest";

/*
 * These tests run the real livekit-client, in Node. What it needs of a browser is put in place
 * before it loads: a microphone and a camera that open when the test says so and remember what
 * they were asked, and the names the library looks for.
 */
const browser = vi.hoisted(() => {
  type Asked = { call: "getUserMedia" | "applyConstraints"; with: MediaTrackConstraints };
  const asked: Asked[] = [];
  class FakeTrack extends EventTarget {
    id = `track-${Math.random().toString(36).slice(2, 8)}`;
    label = "";
    enabled = true;
    muted = false;
    readyState: "live" | "ended" = "live";
    constructor(readonly kind: "audio" | "video") {
      super();
    }
    getSettings = () => ({ deviceId: "default" });
    getConstraints = () => ({});
    getCapabilities = () => ({});
    applyConstraints = async (constraints: MediaTrackConstraints) => void asked.push({ call: "applyConstraints", with: constraints });
    stop = () => void (this.readyState = "ended");
    clone = () => new FakeTrack(this.kind);
  }
  class FakeStream {
    constructor(private tracks: FakeTrack[] = []) {}
    getTracks = () => this.tracks;
    getAudioTracks = () => this.tracks.filter((t) => t.kind === "audio");
    getVideoTracks = () => this.tracks.filter((t) => t.kind === "video");
    addTrack = (t: FakeTrack) => void this.tracks.push(t);
    removeTrack = (t: FakeTrack) => void (this.tracks = this.tracks.filter((x) => x !== t));
  }
  class FakeConnection extends EventTarget {
    addTransceiver = () => ({});
    addTrack = () => {};
    close = () => {};
  }
  /** The devices the browser opened, in order. */
  const opened: FakeTrack[] = [];
  /** While set, the browser has not answered "may I use this device" yet. */
  const waits: { for: Promise<void> | null } = { for: null };
  Object.assign(globalThis, { RTCPeerConnection: FakeConnection, MediaStreamTrack: FakeTrack, MediaStream: FakeStream });
  Object.defineProperty(globalThis.navigator, "mediaDevices", {
    configurable: true,
    value: {
      async getUserMedia(constraints: MediaStreamConstraints) {
        const kind = constraints.video ? "video" : "audio";
        asked.push({ call: "getUserMedia", with: (kind === "video" ? constraints.video : constraints.audio) as MediaTrackConstraints });
        await waits.for;
        const track = new FakeTrack(kind);
        opened.push(track);
        return new FakeStream([track]);
      },
      enumerateDevices: async () => [],
      addEventListener() {},
      removeEventListener() {},
    },
  });
  return { asked, opened, waits };
});

import { Room, Track, setLogLevel, type LocalVideoTrack } from "livekit-client";
import { createRoom, deviceProblem, entryProblem, flipCamera, newOpening, openDevice, releaseDevices, shareProblem } from "./livekit";

setLogLevel("silent");

/** The browser holds its answer about the devices; returns what lets it answer. */
function hold() {
  let answer = () => {};
  browser.waits.for = new Promise<void>((resolve) => (answer = resolve));
  return () => {
    browser.waits.for = null;
    answer();
  };
}
const last = () => browser.opened[browser.opened.length - 1];
const sizeAsked = (since: number) => browser.asked.slice(since).map((a) => `${a.call} ${a.with.facingMode ?? ""} ${a.with.width ?? "?"}x${a.with.height ?? "?"}`);

describe("la salle d'un appel", () => {
  it("ne quitte pas l'appel quand la page annonce un départ qui n'a pas lieu (un fichier qui se télécharge), ce que la bibliothèque fait d'elle-même", () => {
    expect(new Room().options.disconnectOnPageLeave).toBe(true);
    expect(createRoom("standard").options.disconnectOnPageLeave).toBe(false);
    expect(createRoom("eco").options.disconnectOnPageLeave).toBe(false);
  });

  it("demande l'image en 720p, en 360p pour la qualité éco", () => {
    expect(createRoom("standard").options.videoCaptureDefaults?.resolution).toMatchObject({ width: 1280, height: 720 });
    expect(createRoom("eco").options.videoCaptureDefaults?.resolution).toMatchObject({ width: 640, height: 360 });
  });
});

describe("mon micro et ma caméra dans la salle", () => {
  it("un appareil qui finit de s'ouvrir après que j'ai raccroché est relâché aussitôt, sans entrer dans la salle", async () => {
    const room = createRoom("standard");
    const publish = vi.spyOn(room.localParticipant, "publishTrack").mockResolvedValue(undefined as never);
    const opening = newOpening();
    const answer = hold();
    let gone = false;
    const done = openDevice(room, Track.Source.Camera, opening, () => gone);
    // Je raccroche pendant que le navigateur ouvre la caméra : il n'y a encore rien à relâcher.
    gone = true;
    releaseDevices(opening);
    const before = browser.opened.length;
    answer();
    await done;
    expect(browser.opened.length).toBe(before + 1);
    expect(last().kind).toBe("video");
    expect(last().readyState).toBe("ended");
    expect(publish).not.toHaveBeenCalled();
    expect(opening).toEqual(newOpening());
  });

  it("demandé deux fois pendant qu'il s'ouvre (M pressé deux fois) : une seule ouverture, un seul micro dans la salle", async () => {
    const room = createRoom("standard");
    const publish = vi.spyOn(room.localParticipant, "publishTrack").mockResolvedValue(undefined as never);
    const opening = newOpening();
    const answer = hold();
    const since = browser.asked.length;
    const first = openDevice(room, Track.Source.Microphone, opening, () => false);
    const second = openDevice(room, Track.Source.Microphone, opening, () => false);
    expect(second).toBe(first);
    answer();
    await first;
    expect(browser.asked.slice(since).filter((a) => a.call === "getUserMedia")).toHaveLength(1);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(last().readyState).toBe("live");
    // L'ouverture finie, le redemander en est une autre.
    expect(opening).toEqual(newOpening());
    expect(openDevice(room, Track.Source.Microphone, opening, () => true)).not.toBe(first);
  });

  it("le micro et la caméra s'ouvrent chacun de leur côté", async () => {
    const room = createRoom("standard");
    vi.spyOn(room.localParticipant, "publishTrack").mockResolvedValue(undefined as never);
    const opening = newOpening();
    const answer = hold();
    const microphone = openDevice(room, Track.Source.Microphone, opening, () => false);
    const camera = openDevice(room, Track.Source.Camera, opening, () => false);
    expect(camera).not.toBe(microphone);
    expect(opening.running.size).toBe(2);
    answer();
    await Promise.all([microphone, camera]);
    expect(opening).toEqual(newOpening());
  });

  it("la publication échoue : l'appareil est relâché et l'erreur va jusqu'à l'écran", async () => {
    const room = createRoom("standard");
    vi.spyOn(room.localParticipant, "publishTrack").mockRejectedValue(new Error("publishing rejected as engine not connected within timeout"));
    const opening = newOpening();
    await expect(openDevice(room, Track.Source.Microphone, opening, () => false)).rejects.toThrow("engine not connected");
    expect(last().kind).toBe("audio");
    expect(last().readyState).toBe("ended");
    expect(opening).toEqual(newOpening());
  });

  it("l'écran s'en va pendant que l'appareil entre dans la salle : il est relâché tout de suite, sans attendre la salle", async () => {
    const room = createRoom("standard");
    let fail: (err: Error) => void = () => {};
    vi.spyOn(room.localParticipant, "publishTrack").mockReturnValue(new Promise<never>((_, reject) => (fail = reject)));
    const opening = newOpening();
    const done = openDevice(room, Track.Source.Camera, opening, () => false);
    await vi.waitFor(() => expect(opening.tracks.size).toBe(1));
    expect(last().readyState).toBe("live");
    releaseDevices(opening);
    expect(last().readyState).toBe("ended");
    // La salle finit par refuser la publication, bien plus tard dans la vraie vie (15 s).
    fail(new Error("publishing rejected as engine not connected within timeout"));
    await expect(done).rejects.toThrow();
    expect(opening).toEqual(newOpening());
  });

  it("l'autre caméra du téléphone est demandée à la taille de l'appel ; avec le côté seul, la bibliothèque ne demande aucune taille", async () => {
    const room = createRoom("standard");
    const [camera] = (await room.localParticipant.createTracks({ video: true })) as LocalVideoTrack[];
    let since = browser.asked.length;
    await camera.restartTrack({ facingMode: "environment" });
    expect(sizeAsked(since)).toEqual(["getUserMedia environment ?x?", "applyConstraints  ?x?"]);
    since = browser.asked.length;
    await flipCamera(camera, "user", "standard");
    expect(sizeAsked(since)).toEqual(["getUserMedia user ?x?", "applyConstraints  1280x720"]);
    since = browser.asked.length;
    await flipCamera(camera, "environment", "eco");
    expect(sizeAsked(since)).toEqual(["getUserMedia environment ?x?", "applyConstraints  640x360"]);
  });
});

describe("ce qui est dit quand ça ne marche pas", () => {
  const error = (name: string, message = "") => Object.assign(new Error(message), { name });

  it("l'entrée dans la salle : expirée, salle fermée, ou serveur injoignable", () => {
    expect(entryProblem({ status: 401 })).toBe("L'entrée dans l'appel a expiré. Ferme et rejoins à nouveau.");
    expect(entryProblem({ status: 403 })).toBe("L'entrée dans l'appel a expiré. Ferme et rejoins à nouveau.");
    expect(entryProblem({ status: 404 })).toBe("Cet appel est fermé.");
    for (const err of [new Error("could not establish signal connection"), { status: 500 }, null, undefined]) expect(entryProblem(err)).toBe("Impossible de joindre le serveur d'appel. Vérifie ta connexion.");
  });

  it("le micro ou la caméra : refusé, absent, pris ailleurs", () => {
    expect(deviceProblem("micro", error("NotAllowedError"))).toBe("Lamio n'a pas accès à ton micro. Autorise-le pour Lamio dans les réglages de l'appareil, puis réessaie.");
    expect(deviceProblem("caméra", error("SecurityError"))).toBe("Lamio n'a pas accès à ta caméra. Autorise-la pour Lamio dans les réglages de l'appareil, puis réessaie.");
    expect(deviceProblem("micro", error("NotFoundError"))).toBe("Aucun micro trouvé sur cet appareil.");
    expect(deviceProblem("caméra", error("OverconstrainedError"))).toBe("Aucune caméra trouvée sur cet appareil.");
    expect(deviceProblem("micro", error("NotReadableError"))).toBe("Le micro est déjà pris par une autre application.");
    expect(deviceProblem("caméra", error("NotReadableError"))).toBe("La caméra est déjà prise par une autre application.");
    expect(deviceProblem("micro", new Error("?"))).toBe("Impossible d'ouvrir le micro.");
    expect(deviceProblem("caméra", null)).toBe("Impossible d'ouvrir la caméra.");
  });

  it("le partage d'écran ne parle jamais d'une caméra", () => {
    expect(deviceProblem("partage d'écran", error("NotAllowedError"))).toBe("Partage d'écran refusé.");
    for (const name of ["NotFoundError", "NotReadableError", "OverconstrainedError", "TypeError"]) expect(deviceProblem("partage d'écran", error(name))).toBe("Impossible d'ouvrir le partage d'écran.");
  });

  it("j'ai fermé moi-même le choix de l'écran à partager : rien n'est dit", () => {
    expect(shareProblem(error("NotAllowedError", "Permission denied"), 1_500)).toBe("");
    expect(shareProblem(error("AbortError"), 100)).toBe("");
  });

  it("le système refuse le partage d'écran (il le dit, ou il répond avant qu'une personne ait pu fermer quoi que ce soit) : on dit où l'autoriser", () => {
    const refused = "Partage d'écran refusé par le système. Autorise-le dans Réglages Système, Confidentialité et sécurité, Enregistrement de l'écran.";
    expect(shareProblem(error("NotAllowedError", "Permission denied by system"), 5_000)).toBe(refused);
    expect(shareProblem(error("NotAllowedError", "Permission denied"), 120)).toBe(refused);
    expect(shareProblem(error("NotAllowedError", "Permission denied"), 699)).toBe(refused);
    expect(shareProblem(error("NotAllowedError", "Permission denied"), 700)).toBe("");
  });

  it("le partage d'écran rate autrement : on le dit", () => {
    expect(shareProblem(error("NotReadableError"), 2_000)).toBe("Impossible d'ouvrir le partage d'écran.");
    expect(shareProblem(null, 2_000)).toBe("Impossible d'ouvrir le partage d'écran.");
  });
});
