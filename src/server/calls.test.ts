import { describe, expect, it } from "vitest";
import { answerCall, callAnswered, callCancelled, callDeclined, callOver, cancelCall, declineCall, missedCallAlert, ongoingCallAlert, settleCall, settledCallAlert, stillRings, unsettleCall } from "./calls";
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

  it("une entrée qu'Alfred refuse n'est pas une réponse : l'appel sonne de nouveau pour cette personne", () => {
    settleCall("iiii-iiii-iiii", "lea", T0);
    settleCall("iiii-iiii-iiii", "marc", T0);
    unsettleCall("iiii-iiii-iiii", "lea");
    expect(stillRings("iiii-iiii-iiii", "lea", T0 + 1000)).toBe(true);
    expect(stillRings("iiii-iiii-iiii", "marc", T0 + 1000)).toBe(false);
    // Personne n'a répondu pour autant, et un appel dont on ne sait rien n'en est pas changé.
    expect(callAnswered("iiii-iiii-iiii", T0 + 1000)).toBe(false);
    unsettleCall("jjjj-jjjj-jjjj", "lea");
    expect(stillRings("jjjj-jjjj-jjjj", "lea", T0)).toBe(true);
    // Raccroché entre-temps : reprendre sa réponse ne le fait pas sonner.
    settleCall("kkkk-kkkk-kkkk", "lea", T0);
    cancelCall("kkkk-kkkk-kkkk", T0 + 500);
    unsettleCall("kkkk-kkkk-kkkk", "lea");
    expect(stillRings("kkkk-kkkk-kkkk", "lea", T0 + 1000)).toBe(false);
  });

  it("une entrée refusée ne défait ni la réponse ni le refus donnés entre-temps sur un autre appareil", () => {
    // Deux demandes de la même personne : l'une est refusée après que l'autre l'a fait entrer.
    settleCall("nnnn-nnnn-nnnn", "lea", T0);
    answerCall("nnnn-nnnn-nnnn", "lea", T0 + 500);
    unsettleCall("nnnn-nnnn-nnnn", "lea");
    expect(stillRings("nnnn-nnnn-nnnn", "lea", T0 + 1000)).toBe(false);
    settleCall("nnnn-nnnn-nnnn", "marc", T0);
    declineCall("nnnn-nnnn-nnnn", "marc", T0 + 500);
    unsettleCall("nnnn-nnnn-nnnn", "marc");
    expect(stillRings("nnnn-nnnn-nnnn", "marc", T0 + 1000)).toBe(false);
    expect(callDeclined("nnnn-nnnn-nnnn", T0 + 1000)).toEqual(["marc"]);
  });

  it("pris par quelqu'un : su tant que l'appel peut sonner, et entrer dans son propre appel ou refuser n'est pas répondre", () => {
    expect(callAnswered("llll-llll-llll", T0)).toBe(false);
    // Celle qui appelle entre dans son appel, quelqu'un refuse : personne n'a répondu.
    settleCall("llll-llll-llll", "ana", T0);
    declineCall("llll-llll-llll", "marc", T0 + 2000);
    expect(callAnswered("llll-llll-llll", T0 + 3000)).toBe(false);
    answerCall("llll-llll-llll", "lea", T0 + 5000);
    expect(callAnswered("llll-llll-llll", T0 + 6000)).toBe(true);
    expect(callAnswered("llll-llll-llll", T0 + 10 * RING_MS)).toBe(false);
  });

  it("qui a refusé : retenu pour l'écran de celui qui appelle, qui peut le demander après coup", () => {
    expect(callDeclined("mmmm-mmmm-mmmm", T0)).toEqual([]);
    declineCall("mmmm-mmmm-mmmm", "lea", T0);
    declineCall("mmmm-mmmm-mmmm", "marc", T0 + 1000);
    declineCall("mmmm-mmmm-mmmm", "lea", T0 + 2000);
    expect(callDeclined("mmmm-mmmm-mmmm", T0 + 3000)).toEqual(["lea", "marc"]);
    // Refuser, c'est aussi ne plus l'entendre sonner ; répondre n'est pas refuser.
    expect(stillRings("mmmm-mmmm-mmmm", "lea", T0 + 3000)).toBe(false);
    answerCall("mmmm-mmmm-mmmm", "noe", T0 + 3000);
    expect(callDeclined("mmmm-mmmm-mmmm", T0 + 4000)).toEqual(["lea", "marc"]);
    expect(callDeclined("mmmm-mmmm-mmmm", T0 + 10 * RING_MS)).toEqual([]);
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

  it("« Appel en cours » quand d'autres ont répondu et se parlent encore : même identifiant, sans son, le prénom et le canal", () => {
    expect(ongoingCallAlert("abcd-efgh-2345", "c1", "Antoine Quarroz", "#clients")).toEqual({
      id: "call-abcd-efgh-2345",
      title: "Appel en cours",
      body: "Antoine est en appel dans #clients. Touche pour rejoindre.",
      url: "/c/c1",
      thread: "call",
      quiet: true,
    });
    // Sans nom de canal à donner, c'est « dans Lamio », comme le dit la notification de l'appel.
    expect(ongoingCallAlert("abcd-efgh-2345", "c1", " Léa ", null).body).toBe("Léa est en appel dans Lamio. Touche pour rejoindre.");
  });

  it("répondu ou refusé sur un autre appareil : « … t'appelle » laisse la place à ce qu'il est advenu de l'appel", () => {
    expect(settledCallAlert("abcd-efgh-2345", "c1", "Antoine Quarroz", "answered")).toEqual({
      id: "call-abcd-efgh-2345",
      title: "Appel d'Antoine Quarroz",
      body: "Tu as répondu.",
      url: "/c/c1",
      thread: "call",
      quiet: true,
    });
    expect(settledCallAlert("abcd-efgh-2345", "c1", "Léa Fournier", "declined")).toMatchObject({ title: "Appel de Léa Fournier", body: "Tu as refusé cet appel.", quiet: true });
  });
});
