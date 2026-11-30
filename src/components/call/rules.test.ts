import { describe, expect, it } from "vitest";
import type { CallStatus } from "@/lib/types";
import { RING_MS as SERVER_RING_MS } from "@/server/db";
import { EMPTY_MS, GRACE_MS, LAG_MS, RING_MS, cardView, declinedBy, othersTalk, ringEnd, ringLook, ringsIn, someoneIn, worthJoining } from "./rules";

/** L'état d'un appel tel que le serveur le donne : ouvert, une personne dedans, sauf ce qui est dit. */
const state = (over: Partial<CallStatus> = {}): CallStatus => ({ status: "open", live: 1, cancelled: false, declined: [], ...over });

describe("un appel qui sonne ici : est-il terminé ?", () => {
  it("la sonnerie dure ici ce que le serveur la fait durer, et l'écran ne demande rien avant la fin du délai de grâce", () => {
    expect(RING_MS).toBe(SERVER_RING_MS);
    expect(GRACE_MS).toBeLessThan(EMPTY_MS);
    expect(EMPTY_MS).toBeLessThan(RING_MS);
  });

  it("annulé par celui qui appelle : terminé tout de suite, même s'il y a encore quelqu'un dans la salle", () => {
    expect(ringLook(state({ cancelled: true, live: 1 }), 1_000, 0)).toEqual({ over: true, empties: 0 });
  });

  it("salle fermée, terminée ou introuvable : terminé tout de suite", () => {
    for (const status of ["ended", "closed", "unavailable"]) expect(ringLook(state({ status }), 1_000, 0).over).toBe(true);
    expect(ringLook(state({ status: "upcoming" }), 1_000, 0).over).toBe(false);
  });

  it("une salle vide ne dit rien dans les premières secondes : celui qui appelle est encore en train d'entrer", () => {
    const first = ringLook(state({ live: 0 }), GRACE_MS, 0);
    expect(first).toEqual({ over: false, empties: 1 });
    const second = ringLook(state({ live: 0 }), GRACE_MS + 4_000, first.empties);
    expect(second).toEqual({ over: false, empties: 2 });
    // Passé 15 s, les regards d'avant comptent : le suivant suffit.
    expect(ringLook(state({ live: 0 }), EMPTY_MS, second.empties).over).toBe(true);
  });

  it("une salle vide, passé 15 s : terminé au deuxième regard de suite, pas au premier (la salle compte avec une seconde de retard)", () => {
    const first = ringLook(state({ live: 0 }), 20_000, 0);
    expect(first).toEqual({ over: false, empties: 1 });
    expect(ringLook(state({ live: 0 }), 24_000, first.empties)).toEqual({ over: true, empties: 2 });
  });

  it("quelqu'un dans la salle entre deux regards vides : on recompte depuis le début", () => {
    const first = ringLook(state({ live: 0 }), 20_000, 0);
    const back = ringLook(state({ live: 1 }), 24_000, first.empties);
    expect(back).toEqual({ over: false, empties: 0 });
    expect(ringLook(state({ live: 0 }), 28_000, back.empties).over).toBe(false);
  });

  it("un nombre de personnes inconnu n'est pas une salle vide", () => {
    expect(ringLook(state({ live: null }), 30_000, 1)).toEqual({ over: false, empties: 0 });
  });

  it("refusé par moi sur un autre appareil : l'état de l'appel le dit, pour moi et pour personne d'autre", () => {
    expect(declinedBy(state({ declined: ["lea", "moi"] }), "moi")).toBe(true);
    // Même annulé ensuite par celui qui appelait : c'est le refus qui compte.
    expect(declinedBy(state({ status: "ended", live: 0, cancelled: true, declined: ["moi"] }), "moi")).toBe(true);
    expect(declinedBy(state({ declined: ["lea"] }), "moi")).toBe(false);
    expect(declinedBy(state(), "moi")).toBe(false);
    // Un état sans la liste des refus, ou illisible : rien n'est su.
    expect(declinedBy({ status: "open", live: 1 }, "moi")).toBe(false);
    expect(declinedBy(null, "moi")).toBe(false);
  });
});

describe("rappeler, ou rejoindre l'appel qui est là", () => {
  it("quelqu'un est dans l'appel : rappeler le rejoint", () => {
    expect(someoneIn(state({ live: 1 }))).toBe(true);
    expect(someoneIn(state({ live: 3 }))).toBe(true);
  });

  it("personne, nombre inconnu, appel annulé ou état illisible : rappeler lance un nouvel appel", () => {
    expect(someoneIn(state({ live: 0 }))).toBe(false);
    expect(someoneIn(state({ live: null }))).toBe(false);
    expect(someoneIn(state({ live: 2, cancelled: true }))).toBe(false);
    expect(someoneIn(null)).toBe(false);
  });

  it("un appel qui a fini de sonner pour moi est en cours quand d'autres s'y parlent, pas quand celui qui appelle y attend seul", () => {
    expect(othersTalk(state({ live: 2 }))).toBe(true);
    expect(othersTalk(state({ live: 1 }))).toBe(false);
    expect(othersTalk(state({ live: 0 }))).toBe(false);
    expect(othersTalk(state({ live: 3, cancelled: true }))).toBe(false);
    expect(othersTalk(null)).toBe(false);
  });
});

describe("un appel qui a cessé de sonner ici sans que j'y réponde ici : que dire ?", () => {
  const ME = "moi";
  /** Le serveur ne le donne plus comme sonnant pour moi, alors que cet appareil lui comptait encore 30 s. */
  const early = 30_000;

  it("annulé par celui qui appelle : manqué, qu'il lui reste du temps ou non, à deux ou dans un canal", () => {
    const off = state({ status: "ended", live: 0, cancelled: true });
    expect(ringEnd(off, early, ME, true)).toBe("missed");
    expect(ringEnd(off, early, ME, false)).toBe("missed");
    expect(ringEnd(off, 0, ME, true)).toBe("missed");
  });

  it("refusé sur un autre de mes appareils : rien à dire, même annulé ensuite, même au bout de son temps", () => {
    expect(ringEnd(state({ declined: [ME] }), early, ME, true)).toBe("quiet");
    expect(ringEnd(state({ status: "ended", live: 0, cancelled: true, declined: ["lea", ME] }), early, ME, true)).toBe("quiet");
    expect(ringEnd(state({ declined: [ME] }), 0, ME, false)).toBe("quiet");
    // Refusé par quelqu'un d'autre : cela ne dit rien de moi.
    expect(ringEnd(state({ declined: ["lea"] }), 0, ME, false)).toBe("missed");
  });

  it("le serveur ne me sonne plus alors qu'il restait du temps : pris sur un autre appareil, rien à dire", () => {
    expect(ringEnd(state({ live: 2 }), early, ME, true)).toBe("quiet");
    expect(ringEnd(state({ live: 3 }), early, ME, false)).toBe("quiet");
    expect(ringEnd(state({ live: 0 }), LAG_MS + 1, ME, true)).toBe("quiet");
    // À deux, un appel fermé sans avoir été annulé, c'est moi qui y ai répondu ailleurs puis raccroché.
    expect(ringEnd(state({ status: "ended", live: 0 }), early, ME, true)).toBe("quiet");
  });

  it("dans un canal, salle fermée alors qu'il restait du temps : d'autres ont répondu puis sont partis, manqué", () => {
    for (const status of ["ended", "closed", "unavailable"]) expect(ringEnd(state({ status, live: 0 }), early, ME, false)).toBe("missed");
    expect(ringEnd(state({ status: "upcoming", live: 0 }), early, ME, false)).toBe("quiet");
  });

  it("au bout de son temps : manqué, ou en cours quand d'autres s'y parlent", () => {
    expect(ringEnd(state({ live: 1 }), 0, ME, true)).toBe("missed");
    expect(ringEnd(state({ live: 0 }), -120_000, ME, true)).toBe("missed");
    expect(ringEnd(state({ live: 2 }), 0, ME, false)).toBe("on");
    expect(ringEnd(state({ live: 3 }), -500, ME, false)).toBe("on");
  });

  it("l'appareil compte un peu plus long que le serveur : ce qu'il restait encore, à 3 s près, est la fin de la sonnerie", () => {
    expect(ringEnd(state({ live: 1 }), LAG_MS, ME, true)).toBe("missed");
    expect(ringEnd(state({ live: 2 }), LAG_MS, ME, false)).toBe("on");
    expect(ringEnd(state({ live: 1 }), LAG_MS + 1, ME, true)).toBe("quiet");
  });

  it("état illisible : manqué au bout de son temps, sinon rien n'est su et rien n'est dit", () => {
    expect(ringEnd(null, 0, ME, true)).toBe("missed");
    expect(ringEnd(null, early, ME, true)).toBe("quiet");
    expect(ringEnd(null, early, ME, false)).toBe("quiet");
  });
});

describe("une invitation à un appel (canal public), touchée plus tard", () => {
  it("quelqu'un est dans l'appel : on y entre, même des heures après", () => {
    expect(worthJoining(state({ live: 2 }), 3 * 3600_000)).toBe(true);
  });

  it("personne encore, invitation toute fraîche : on y entre, celui qui appelle arrive", () => {
    expect(worthJoining(state({ live: 0 }), 2_000)).toBe(true);
    expect(worthJoining(state({ live: null }), EMPTY_MS - 1)).toBe(true);
  });

  it("personne, et l'invitation a plus de 15 s : on n'entre pas dans une salle vide", () => {
    expect(worthJoining(state({ live: 0 }), EMPTY_MS)).toBe(false);
    expect(worthJoining(state({ live: null }), 60_000)).toBe(false);
  });

  it("appel annulé ou salle fermée : jamais, même à l'instant", () => {
    expect(worthJoining(state({ cancelled: true, live: 1 }), 500)).toBe(false);
    for (const status of ["ended", "closed", "unavailable"]) expect(worthJoining(state({ status, live: 1 }), 500)).toBe(false);
  });
});

describe("où un appel sonne", () => {
  const members = (n: number) => Array.from({ length: n }, (_, i) => `u${i}`);

  it("une conversation directe, un canal privé de 8 personnes au plus", () => {
    expect(ringsIn({ kind: "dm", private: true })).toBe(true);
    expect(ringsIn({ kind: "channel", private: true, memberIds: members(8) })).toBe(true);
  });

  it("pas un canal privé de 9 personnes, pas un canal public, pas une conversation inconnue", () => {
    expect(ringsIn({ kind: "channel", private: true, memberIds: members(9) })).toBe(false);
    expect(ringsIn({ kind: "channel", private: false, memberIds: members(3) })).toBe(false);
    expect(ringsIn(undefined)).toBe(false);
  });
});

describe("la carte d'un appel dans la conversation", () => {
  it("l'appel où je suis, quoi que dise le serveur", () => {
    expect(cardView(state({ status: "ended", live: 0 }), false, true)).toBe("here");
    expect(cardView(null, false, true)).toBe("here");
  });

  it("état pas encore lu, ou lecture ratée : en cours tant que l'appel vient d'être lancé, sinon inconnu (ni Rejoindre ni Rappeler)", () => {
    expect(cardView(null, true, false)).toBe("on");
    expect(cardView(null, false, false)).toBe("unknown");
  });

  it("salle ouverte avec du monde, ou dont on ne sait pas le nombre : en cours", () => {
    expect(cardView(state({ live: 2 }), false, false)).toBe("on");
    expect(cardView(state({ live: null }), false, false)).toBe("on");
    expect(cardView(state({ status: "upcoming", live: 1 }), false, false)).toBe("on");
  });

  it("salle ouverte et vide : en cours tant que l'appel peut encore sonner, terminé ensuite", () => {
    expect(cardView(state({ live: 0 }), true, false)).toBe("on");
    expect(cardView(state({ live: 0 }), false, false)).toBe("over");
  });

  it("salle fermée : terminé, même lancé à l'instant", () => {
    for (const status of ["ended", "closed", "unavailable"]) expect(cardView(state({ status, live: 0 }), true, false)).toBe("over");
  });
});
