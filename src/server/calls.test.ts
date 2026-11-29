import { describe, expect, it } from "vitest";
import { answerCall, callCancelled, callOver, cancelCall, missedCallAlert, settleCall, stillRings } from "./calls";
import { RING_MS } from "./db";

// Each test uses its own call, at its own time: the state lives in memory for the whole run.
const T0 = Date.parse("2026-11-29T10:00:00Z");

describe("appels qui sonnent", () => {
  it("un appel dont on ne sait rien sonne encore", () => {
    expect(stillRings("aaaa-aaaa-aaaa", "lea", T0)).toBe(true);
    expect(callCancelled("aaaa-aaaa-aaaa", T0)).toBe(false);
  });

  it("refusé ou pris par quelqu'un : il ne sonne plus pour cette personne, encore pour les autres", () => {
    settleCall("bbbb-bbbb-bbbb", "lea", T0);
    expect(stillRings("bbbb-bbbb-bbbb", "lea", T0 + 1000)).toBe(false);
    expect(stillRings("bbbb-bbbb-bbbb", "marc", T0 + 1000)).toBe(true);
    expect(callCancelled("bbbb-bbbb-bbbb", T0 + 1000)).toBe(false);
  });

  it("raccroché par celui qui appelle : il ne sonne plus pour personne, et on ne le dit qu'une fois", () => {
    expect(cancelCall("cccc-cccc-cccc", T0)).toBe(true);
    expect(cancelCall("cccc-cccc-cccc", T0 + 500)).toBe(false);
    expect(callCancelled("cccc-cccc-cccc", T0 + 1000)).toBe(true);
    expect(stillRings("cccc-cccc-cccc", "lea", T0 + 1000)).toBe(false);
    expect(stillRings("cccc-cccc-cccc", "marc", T0 + 1000)).toBe(false);
  });

  it("tient le temps qu'un appel peut sonner, puis s'oublie", () => {
    cancelCall("dddd-dddd-dddd", T0);
    settleCall("eeee-eeee-eeee", "lea", T0);
    // Encore su à la fin de la sonnerie (c'est là que « Appel manqué » est envoyé à ceux pour qui il sonnait).
    expect(callCancelled("dddd-dddd-dddd", T0 + RING_MS)).toBe(true);
    expect(stillRings("eeee-eeee-eeee", "lea", T0 + RING_MS)).toBe(false);
    // Bien plus tard : oublié (un appel aussi vieux ne sonne de toute façon plus).
    expect(callCancelled("dddd-dddd-dddd", T0 + 10 * RING_MS)).toBe(false);
    // Et la mémoire se vide au passage suivant.
    settleCall("ffff-ffff-ffff", "lea", T0 + 10 * RING_MS);
    expect(cancelCall("dddd-dddd-dddd", T0 + 10 * RING_MS)).toBe(true);
  });

  it("la carte d'un appel : terminé dès qu'il est raccroché, ou pris puis quitté par tout le monde", () => {
    // Rien de su : la salle décide (la carte dit « Sonnerie… » tant que l'appel est jeune).
    expect(callOver("gggg-gggg-gggg", 0, T0)).toBe(false);
    // Refusé par quelqu'un : pas terminé pour autant.
    settleCall("gggg-gggg-gggg", "marc", T0);
    expect(callOver("gggg-gggg-gggg", 0, T0 + 30_000)).toBe(false);
    // Pris : la personne qui répond met un instant à entrer dans la salle, une salle vide ne dit encore rien.
    answerCall("gggg-gggg-gggg", "lea", T0 + 5_000);
    expect(stillRings("gggg-gggg-gggg", "lea", T0 + 6_000)).toBe(false);
    expect(callOver("gggg-gggg-gggg", 0, T0 + 6_000)).toBe(false);
    // Tant qu'il y a du monde, il continue ; si on ne sait pas combien, on ne tranche pas.
    expect(callOver("gggg-gggg-gggg", 2, T0 + 40_000)).toBe(false);
    expect(callOver("gggg-gggg-gggg", null, T0 + 40_000)).toBe(false);
    // Pris puis quitté par tout le monde : terminé, sans attendre que l'appel ait une minute.
    expect(callOver("gggg-gggg-gggg", 0, T0 + 40_000)).toBe(true);
    expect(callOver("gggg-gggg-gggg", 0, T0 + 9_000)).toBe(true);
    // La première réponse compte : une deuxième personne qui entre ne remet pas le délai à zéro.
    answerCall("gggg-gggg-gggg", "marc", T0 + 39_000);
    expect(callOver("gggg-gggg-gggg", 0, T0 + 40_000)).toBe(true);

    // Raccroché par celui qui appelle : terminé tout de suite, même si quelqu'un vient de répondre.
    answerCall("hhhh-hhhh-hhhh", "lea", T0);
    expect(cancelCall("hhhh-hhhh-hhhh", T0 + 500)).toBe(true);
    expect(callOver("hhhh-hhhh-hhhh", 1, T0 + 600)).toBe(true);
    // Une fois la mémoire passée, c'est de nouveau la salle qui décide.
    expect(callOver("hhhh-hhhh-hhhh", 1, T0 + 10 * RING_MS)).toBe(false);
  });

  it("« Appel manqué » remplace la notification de l'appel, sans son, et ouvre la conversation", () => {
    expect(missedCallAlert("abcd-efgh-2345", "c1", "Antoine Quarroz")).toEqual({
      id: "call-abcd-efgh-2345",
      title: "Appel manqué d'Antoine Quarroz",
      body: "Touche pour ouvrir la conversation et rappeler.",
      url: "/c/c1",
      thread: "call",
      quiet: true,
    });
    expect(missedCallAlert("abcd-efgh-2345", "c1", "Léa Fournier").title).toBe("Appel manqué de Léa Fournier");
  });
});
