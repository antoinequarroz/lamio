import { describe, expect, it } from "vitest";
import { listModules } from "@/modules/registry";
import { callName, initials, ofName, slugify } from "./utils";

describe("slugify", () => {
  it("donne un nom de canal propre", () => {
    expect(slugify("  Général ")).toBe("general");
    expect(slugify("Projets & Idées 2027")).toBe("projets-idees-2027");
    expect(slugify("!!!")).toBe("");
    expect(slugify("x".repeat(80))).toHaveLength(40);
  });
});

describe("ofName", () => {
  it("élide devant une voyelle ou un h, pas devant une consonne", () => {
    expect(ofName("Antoine Quarroz")).toBe("d'Antoine Quarroz");
    expect(ofName("Élodie")).toBe("d'Élodie");
    expect(ofName("Hugo")).toBe("d'Hugo");
    expect(ofName("Léa Fournier")).toBe("de Léa Fournier");
    expect(ofName(" Marc ")).toBe("de Marc");
  });

  it("Yves s'élide, Yann non", () => {
    expect(ofName("Yves")).toBe("d'Yves");
    expect(ofName("Yvonne")).toBe("d'Yvonne");
    expect(ofName("Yann")).toBe("de Yann");
    expect(ofName("Youssef")).toBe("de Youssef");
  });
});

describe("initials", () => {
  it("prend la première et la dernière partie du nom", () => {
    expect(initials("Antoine Quarroz")).toBe("AQ");
    expect(initials("ana")).toBe("A");
    expect(initials("Jean Pierre Dupont")).toBe("JD");
  });
});

describe("modules", () => {
  it("la messagerie est active, les autres attendent leur adresse", () => {
    const modules = listModules({});
    expect(modules.find((m) => m.id === "messagerie")?.status).toBe("core");
    expect(modules.filter((m) => m.id !== "messagerie").every((m) => m.status === "soon")).toBe(true);
  });

  it("un outil est branché dès que son adresse est donnée, si elle est valide", () => {
    const modules = listModules({ CAIRN_URL: "https://cairn.exemple.ch", METRICOVE_URL: "javascript:alert(1)" });
    expect(modules.find((m) => m.name === "Cairn")).toMatchObject({ status: "linked", url: "https://cairn.exemple.ch" });
    expect(modules.find((m) => m.name === "Metricove")?.status).toBe("soon");
  });
});

describe("safeNext", () => {
  it("ne renvoie que vers une page de l'app", async () => {
    const { safeNext } = await import("./utils");
    expect(safeNext("/sso/authorize?client=cairn&state=abc")).toBe("/sso/authorize?client=cairn&state=abc");
    for (const bad of [null, "", "https://ailleurs.ch", "//ailleurs.ch", "/\\ailleurs.ch", "javascript:alert(1)"]) expect(safeNext(bad)).toBe("/c");
  });
});

describe("callName", () => {
  it("donne un nom qu'Alfred accepte : ni chevron, ni caractère de contrôle, 50 caractères au plus", () => {
    expect(callName("Léa Fournier")).toBe("Léa Fournier");
    expect(callName("Léa <3")).toBe("Léa 3");
    expect(callName("a < b")).toBe("a b");
    expect(callName("  Marc\t\nDubuis\u2028 ")).toBe("Marc Dubuis");
    expect(callName("x\u0000y\u007fz")).toBe("x y z");
    expect(callName("é".repeat(60))).toHaveLength(50);
    expect(callName(`${"a".repeat(49)} b`)).toBe("a".repeat(49));
    expect(callName("<>")).toBe("Invité");
  });
});
