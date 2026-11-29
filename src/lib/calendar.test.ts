import { describe, expect, it } from "vitest";
import { addDays, addMonths, agenda, agendaTitle, atMinutes, bookingNotes, dayKey, dayTitle, eventLabel, isoWeek, isPast, joinRoom, layoutBars, layoutDay, linkParts, loadRange, monthDays, nearDay, onDay, parseDay, placeLabel, shift, spansDays, splitRoom, startOfWeek, upcoming, videoRoom, viewDays, viewRange, viewTitle, weekDays } from "./calendar";
import type { CalendarEvent } from "./types";

const ev = (title: string, start: string, end: string, allDay = false): CalendarEvent => ({ key: title, id: title, occurrenceId: null, repeat: "none", calendarId: "c", title, start, end, allDay, location: "", description: "", recurring: false });
/** A local time on 25.11.2026 (a Wednesday), as an ISO instant. */
const at = (h: number, m = 0, day = 25) => new Date(2026, 10, day, h, m).toISOString();
const wed = new Date(2026, 10, 25, 15, 30);
/** The week of Monday 23 to Sunday 29 November 2026. */
const week = weekDays(wed);

/** Runs a test in a given time zone, wherever the machine is (Node re-reads TZ when it changes). */
function inZone<T>(zone: string, run: () => T): T {
  const before = process.env.TZ;
  process.env.TZ = zone;
  try {
    return run();
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
}

describe("calendrier : dates", () => {
  it("la semaine commence le lundi, le mois montre six semaines entières", () => {
    expect(dayKey(startOfWeek(wed))).toBe("2026-11-23");
    expect(dayKey(startOfWeek(new Date(2026, 10, 29)))).toBe("2026-11-23"); // dimanche
    expect(viewDays("week", wed).map(dayKey)).toEqual(["2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27", "2026-11-28", "2026-11-29"]);
    const month = viewDays("month", wed);
    expect(month).toHaveLength(42);
    expect(dayKey(month[0])).toBe("2026-10-26");
    const { start, end } = viewRange("day", wed);
    expect([dayKey(start), dayKey(end)]).toEqual(["2026-11-25", "2026-11-26"]);
  });

  it("avance d'un jour, d'une semaine ou d'un mois", () => {
    expect(dayKey(shift("day", wed, 1))).toBe("2026-11-26");
    expect(dayKey(shift("week", wed, -1))).toBe("2026-11-18");
    expect(dayKey(shift("month", new Date(2026, 0, 31), 1))).toBe("2026-02-01");
  });

  it("une journée entière couvre ses dates, fin exclue ; un événement à l'heure, les jours qu'il touche", () => {
    const leave = ev("Congé", "2026-11-25", "2026-11-27", true);
    expect(onDay(leave, new Date(2026, 10, 25))).toBe(true);
    expect(onDay(leave, new Date(2026, 10, 26))).toBe(true);
    expect(onDay(leave, new Date(2026, 10, 27))).toBe(false);
    const night = ev("Nuit", at(22), at(2, 0, 26));
    expect(onDay(night, new Date(2026, 10, 25))).toBe(true);
    expect(onDay(night, new Date(2026, 10, 26))).toBe(true);
    // Finit à minuit pile : pas le lendemain.
    expect(onDay(ev("Soir", at(20), at(0, 0, 26)), new Date(2026, 10, 26))).toBe(false);
  });

  it("un événement sans durée est le jour où il commence, même à minuit pile", () => {
    const midnight = ev("Échéance", at(0), at(0));
    expect([24, 25, 26].map((d) => onDay(midnight, new Date(2026, 10, d)))).toEqual([false, true, false]);
    const noon = ev("Rappel", at(12), at(12));
    expect([24, 25, 26].map((d) => onDay(noon, new Date(2026, 10, d)))).toEqual([false, true, false]);
    // Toutes les vues le montrent : la grille des heures, les cases du mois, la liste, « À venir ».
    expect(layoutDay([midnight], wed)).toMatchObject([{ top: 0, height: 20 }]);
    expect(layoutDay([midnight], new Date(2026, 10, 24))).toEqual([]);
    expect(layoutBars([midnight], week).map((b) => [b.column, b.span])).toEqual([[2, 1]]);
    expect(agenda([midnight], week[0], 7).map((d) => dayKey(d.day))).toEqual(["2026-11-25"]);
    expect(upcoming([midnight], new Date(2026, 10, 24, 18)).map((d) => dayKey(d.day))).toEqual(["2026-11-25"]);
    for (const zone of ["Europe/Zurich", "America/Los_Angeles", "Pacific/Auckland"]) {
      inZone(zone, () => {
        const zero = new Date(2026, 10, 25).toISOString();
        expect([24, 25, 26].map((d) => onDay(ev("Échéance", zero, zero), new Date(2026, 10, d)))).toEqual([false, true, false]);
      });
    }
  });

  it("le numéro de semaine est celui de la norme ISO", () => {
    expect(isoWeek(new Date(2026, 10, 29))).toBe(48); // dimanche : encore la semaine 48
    expect(isoWeek(new Date(2026, 10, 30))).toBe(49);
    expect(isoWeek(new Date(2026, 0, 1))).toBe(1); // un jeudi
    expect(isoWeek(new Date(2027, 0, 1))).toBe(53); // un vendredi : dernière semaine de 2026
    expect(isoWeek(new Date(2027, 0, 4))).toBe(1);
    expect(isoWeek(new Date(2024, 11, 30))).toBe(1); // lundi 30.12.2024 : déjà la semaine 1 de 2025
    expect(isoWeek(new Date(2021, 0, 3))).toBe(53); // dimanche 3.1.2021 : semaine 53 de 2020
  });

  it("lit une date de lien, refuse ce qui n'en est pas une", () => {
    expect(dayKey(parseDay("2026-12-02")!)).toBe("2026-12-02");
    expect(parseDay("2026-12-02")!.getHours()).toBe(0);
    expect(parseDay("2026-13-02")).toBeNull();
    expect(parseDay("2026-02-30")).toBeNull();
    expect(parseDay("demain")).toBeNull();
    expect(parseDay("2026-12-02T10:00")).toBeNull();
  });

  it("le mini mois : six semaines qui commencent un lundi et contiennent tout le mois", () => {
    for (const month of [new Date(2026, 10, 25), new Date(2026, 1, 10), new Date(2027, 1, 1), new Date(2026, 7, 31)]) {
      const days = monthDays(month);
      expect(days).toHaveLength(42);
      expect(days[0].getDay()).toBe(1);
      const keys = days.map(dayKey);
      expect(new Set(keys).size).toBe(42);
      expect(keys).toContain(dayKey(new Date(month.getFullYear(), month.getMonth(), 1)));
      expect(keys).toContain(dayKey(new Date(month.getFullYear(), month.getMonth() + 1, 0)));
    }
    // Février 2027 commence un lundi : la grille commence le 1er.
    expect(dayKey(monthDays(new Date(2027, 1, 14))[0])).toBe("2027-02-01");
    expect(dayKey(addMonths(new Date(2026, 0, 31), 1))).toBe("2026-02-01");
    expect(dayKey(addMonths(new Date(2026, 0, 31), -1))).toBe("2025-12-01");
  });

  it("jour, semaine et mois lisent les mêmes six semaines ; la liste, sept semaines depuis le lundi", () => {
    const month = loadRange("month", wed);
    expect([dayKey(month.start), dayKey(month.end)]).toEqual(["2026-10-26", "2026-12-07"]);
    for (const view of ["day", "week"] as const) {
      // Every day of November, whatever the view: the same read, and the days shown are inside it.
      for (let d = 1; d <= 30; d++) {
        const anchor = new Date(2026, 10, d);
        const range = loadRange(view, anchor);
        expect([dayKey(range.start), dayKey(range.end)]).toEqual(["2026-10-26", "2026-12-07"]);
        const shown = viewRange(view, anchor);
        expect(shown.start >= range.start && shown.end <= range.end).toBe(true);
      }
    }
    const list = loadRange("list", wed);
    expect([dayKey(list.start), dayKey(list.end)]).toEqual(["2026-11-23", "2027-01-11"]);
    expect(dayKey(loadRange("list", new Date(2026, 10, 29)).start)).toBe("2026-11-23");
    const shown = viewRange("list", new Date(2026, 10, 29));
    expect(shown.end <= loadRange("list", new Date(2026, 10, 29)).end).toBe(true);
    // No read is longer than what the server accepts (62 days).
    expect((list.end.getTime() - list.start.getTime()) / 86_400_000).toBeLessThanOrEqual(62);
  });

  it("la liste couvre six semaines et avance de quatre", () => {
    const days = viewDays("list", wed);
    expect(days).toHaveLength(42);
    expect([dayKey(days[0]), dayKey(days[41])]).toEqual(["2026-11-25", "2027-01-05"]);
    expect(days[0].getHours()).toBe(0);
    expect(dayKey(shift("list", wed, 1))).toBe("2026-12-23");
    expect(dayKey(shift("list", wed, -1))).toBe("2026-10-28");
  });

  it("titre de la période", () => {
    expect(viewTitle("month", wed)).toBe("novembre 2026");
    expect(viewTitle("day", wed)).toBe("mercredi 25 novembre 2026");
    expect(viewTitle("week", wed)).toBe("23 – 29 novembre 2026");
    expect(viewTitle("week", new Date(2026, 10, 30))).toBe("30 nov. – 6 déc. 2026");
    expect(viewTitle("week", new Date(2026, 11, 30))).toBe("28 déc. 2026 – 3 janv. 2027");
    expect(viewTitle("list", wed)).toBe("25 nov. 2026 – 5 janv. 2027");
  });

  it("titre court, pour une fenêtre étroite", () => {
    expect(viewTitle("month", wed, true)).toBe("nov. 2026");
    expect(viewTitle("day", wed, true)).toBe("mer. 25 nov. 2026");
    expect(viewTitle("week", wed, true)).toBe("23 – 29 nov. 2026");
    expect(viewTitle("week", new Date(2026, 10, 30), true)).toBe("30 nov. – 6 déc. 2026");
    expect(viewTitle("week", new Date(2026, 11, 30), true)).toBe("28 déc. – 3 janv. 2027");
    expect(viewTitle("list", wed, true)).toBe("25 nov. – 5 janv. 2027");
  });

  it("un jour en toutes lettres s'écrit sans virgule, avec ou sans l'année", () => {
    expect(dayTitle(wed)).toBe("mercredi 25 novembre 2026");
    expect(dayTitle(wed, { year: false })).toBe("mercredi 25 novembre");
    expect(dayTitle(new Date(2027, 0, 1), { short: true })).toBe("ven. 1 janv. 2027");
    expect(dayTitle(new Date(2027, 0, 1), { short: true, year: false })).toBe("ven. 1 janv.");
  });

  it("le jour où l'heure change garde ses jours de calendrier et ses heures d'horloge", () => {
    inZone("Europe/Zurich", () => {
      // Dimanche 25 octobre 2026 dure 25 heures, dimanche 28 mars 2027 en dure 23.
      const autumn = new Date(2026, 9, 25);
      expect((addDays(autumn, 1).getTime() - autumn.getTime()) / 3_600_000).toBe(25);
      expect(dayKey(addDays(autumn, 1))).toBe("2026-10-26");
      expect(addDays(autumn, 1).getHours()).toBe(0);
      expect(weekDays(autumn).map(dayKey)).toEqual(["2026-10-19", "2026-10-20", "2026-10-21", "2026-10-22", "2026-10-23", "2026-10-24", "2026-10-25"]);
      expect(new Set(monthDays(new Date(2027, 2, 15)).map(dayKey)).size).toBe(42);
      expect(atMinutes(autumn, 10 * 60).getHours()).toBe(10);
      expect(atMinutes(new Date(2027, 2, 28), 9 * 60 + 15).toTimeString().slice(0, 5)).toBe("09:15");

      // A 10:00 meeting sits at 10:00 in the grid, although it is eleven hours after midnight that day.
      const meeting = ev("Réunion", new Date(2026, 9, 25, 10).toISOString(), new Date(2026, 9, 25, 11, 30).toISOString());
      expect(layoutDay([meeting], autumn)[0]).toMatchObject({ top: 600, height: 90 });
      const spring = ev("Brunch", new Date(2027, 2, 28, 10).toISOString(), new Date(2027, 2, 28, 12).toISOString());
      expect(layoutDay([spring], new Date(2027, 2, 28))[0]).toMatchObject({ top: 600, height: 120 });

      // An all-day event of that Sunday is one column, and the agenda lists each day once.
      const fair = ev("Foire", "2026-10-24", "2026-10-27", true);
      expect(layoutBars([fair], weekDays(autumn))).toEqual([expect.objectContaining({ column: 5, span: 2, cutStart: false, cutEnd: true })]);
      expect(agenda([fair, meeting], new Date(2026, 9, 24), 4).map((d) => [dayKey(d.day), d.events.map((e) => e.title)])).toEqual([
        ["2026-10-24", ["Foire"]],
        ["2026-10-25", ["Foire", "Réunion"]],
        ["2026-10-26", ["Foire"]],
      ]);
    });
  });
});

describe("calendrier : disposition d'une journée", () => {
  it("place les événements à l'heure et partage la largeur quand ils se chevauchent", () => {
    const day = new Date(2026, 10, 25);
    const placed = layoutDay([ev("A", at(9), at(10)), ev("B", at(9, 30), at(11)), ev("C", at(10), at(10, 30)), ev("D", at(14), at(15)), ev("Toute", "2026-11-25", "2026-11-26", true)], day);
    const by = Object.fromEntries(placed.map((p) => [p.event.title, p]));
    expect(Object.keys(by).sort()).toEqual(["A", "B", "C", "D"]);
    expect(by.A).toMatchObject({ top: 540, height: 60, column: 0, columns: 2 });
    expect(by.B).toMatchObject({ top: 570, column: 1, columns: 2 });
    // C commence quand A finit : il reprend la première colonne.
    expect(by.C).toMatchObject({ top: 600, column: 0, columns: 2 });
    expect(by.D).toMatchObject({ top: 840, column: 0, columns: 1 });
  });

  it("numérote les groupes d'événements qui se chevauchent", () => {
    // Deux à 9 h qui se chevauchent, un seul à midi, puis trois de front le soir.
    const placed = layoutDay([ev("A", at(9), at(10)), ev("B", at(9, 30), at(10, 30)), ev("C", at(12), at(13)), ev("D", at(18), at(19)), ev("E", at(18), at(19)), ev("F", at(18, 30), at(19, 30))], wed);
    expect(placed.map((p) => [p.event.title, p.cluster, p.columns])).toEqual([
      ["A", 0, 2],
      ["B", 0, 2],
      ["C", 1, 1],
      ["D", 2, 3],
      ["E", 2, 3],
      ["F", 2, 3],
    ]);
  });

  it("coupe un événement de nuit au bord du jour et garde une hauteur lisible", () => {
    const placed = layoutDay([ev("Nuit", at(22), at(2, 0, 26)), ev("Court", at(8), at(8, 5))], new Date(2026, 10, 26));
    expect(placed).toEqual([expect.objectContaining({ top: 0, height: 120 })]);
    const first = layoutDay([ev("Nuit", at(22), at(2, 0, 26))], new Date(2026, 10, 25))[0];
    expect(first).toMatchObject({ top: 22 * 60, height: 120 });
    const short = layoutDay([ev("Court", at(8), at(8, 5))], new Date(2026, 10, 25))[0];
    expect(short.height).toBe(20);
  });
});

describe("calendrier : barres sur plusieurs jours", () => {
  const bar = (bars: ReturnType<typeof layoutBars>, title: string) => bars.find((b) => b.event.title === title);

  it("un événement de trois jours est une seule barre sur trois colonnes", () => {
    const bars = layoutBars([ev("Forum", "2026-11-24", "2026-11-27", true)], week);
    expect(bars).toEqual([expect.objectContaining({ column: 1, span: 3, lane: 0, cutStart: false, cutEnd: false })]);
  });

  it("coupe la barre aux bords de la rangée, avec un bout plat de ce côté", () => {
    const bars = layoutBars([ev("Avant", "2026-11-20", "2026-11-25", true), ev("Après", "2026-11-28", "2026-12-02", true), ev("Partout", "2026-11-01", "2026-12-31", true), ev("Ailleurs", "2026-11-30", "2026-12-01", true)], week);
    expect(bar(bars, "Avant")).toMatchObject({ column: 0, span: 2, cutStart: true, cutEnd: false });
    expect(bar(bars, "Après")).toMatchObject({ column: 5, span: 2, cutStart: false, cutEnd: true });
    expect(bar(bars, "Partout")).toMatchObject({ column: 0, span: 7, cutStart: true, cutEnd: true });
    expect(bar(bars, "Ailleurs")).toBeUndefined();
    // Une journée entière qui finit le dimanche (fin exclue : le lundi) n'est pas coupée.
    expect(layoutBars([ev("Week-end", "2026-11-28", "2026-11-30", true)], week)[0]).toMatchObject({ column: 5, span: 2, cutEnd: false });
  });

  it("empile en couloirs : la plus tôt puis la plus longue d'abord, et réutilise un couloir libéré", () => {
    const events = [ev("Court", "2026-11-23", "2026-11-24", true), ev("Long", "2026-11-23", "2026-11-26", true), ev("Suite", "2026-11-24", "2026-11-26", true), ev("Fin", "2026-11-27", "2026-11-29", true)];
    const bars = layoutBars(events, week);
    expect(bar(bars, "Long")).toMatchObject({ lane: 0, column: 0, span: 3 });
    expect(bar(bars, "Court")).toMatchObject({ lane: 1, column: 0, span: 1 });
    // "Suite" commence quand "Court" est fini : même couloir.
    expect(bar(bars, "Suite")).toMatchObject({ lane: 1, column: 1, span: 2 });
    expect(bar(bars, "Fin")).toMatchObject({ lane: 0, column: 4, span: 2 });
  });

  it("garde le même ordre quel que soit celui de la lecture", () => {
    const events = [ev("B", "2026-11-23", "2026-11-26", true), ev("A", "2026-11-23", "2026-11-26", true), ev("C", "2026-11-24", "2026-11-26", true), ev("Dix heures", at(10), at(11)), ev("Neuf heures", at(9), at(10))];
    const lanes = (list: CalendarEvent[]) => Object.fromEntries(layoutBars(list, week).map((b) => [b.event.title, b.lane]));
    const expected = { A: 0, B: 1, C: 2, "Neuf heures": 3, "Dix heures": 4 };
    expect(lanes(events)).toEqual(expected);
    expect(lanes([...events].reverse())).toEqual(expected);
    expect(lanes([events[3], events[0], events[4], events[2], events[1]])).toEqual(expected);
  });

  it("un événement à l'heure prend une case, le jour où il commence, sous les barres", () => {
    const night = ev("Nuit", at(22), at(2, 0, 26));
    const bars = layoutBars([night, ev("Congé", "2026-11-25", "2026-11-27", true), ev("Matin", at(8), at(9))], week);
    expect(bar(bars, "Congé")).toMatchObject({ lane: 0, column: 2, span: 2 });
    expect(bar(bars, "Matin")).toMatchObject({ lane: 1, column: 2, span: 1 });
    expect(bar(bars, "Nuit")).toMatchObject({ lane: 2, column: 2, span: 1 });
    // Commencé le dimanche d'avant : il n'est pas redessiné le lundi.
    expect(layoutBars([ev("Veille", at(23, 0, 22), at(1, 0, 23))], week)).toEqual([]);
    expect(spansDays(night)).toBe(false);
  });

  it("un événement à l'heure d'un jour ou plus devient une barre", () => {
    const trip = ev("Voyage", at(18, 0, 26), at(12, 0, 28));
    expect(spansDays(trip)).toBe(true);
    expect(layoutBars([trip], week)[0]).toMatchObject({ column: 3, span: 3, cutStart: false, cutEnd: false });
    // Une seule journée demandée (la vue Jour) : une colonne, coupée des deux côtés.
    expect(layoutBars([trip], [new Date(2026, 10, 27)])[0]).toMatchObject({ column: 0, span: 1, cutStart: true, cutEnd: true });
  });
});

describe("calendrier : liste et à venir", () => {
  const events = [ev("Forum", "2026-11-26", "2026-11-28", true), ev("Dentiste", at(12, 0, 26), at(13, 0, 26)), ev("Brief", at(9, 0, 26), at(10, 0, 26)), ev("Cinéma", at(20, 0, 29), at(22, 0, 29)), ev("Nuit", at(23, 0, 29), at(1, 0, 30)), ev("Plus tard", at(9, 0, 30), at(10, 0, 30))];

  it("groupe par jour, saute les jours vides, liste un événement de plusieurs jours sur chacun", () => {
    const list = agenda(events, new Date(2026, 10, 25, 14), 5);
    expect(list.map((d) => [dayKey(d.day), d.events.map((e) => e.title)])).toEqual([
      ["2026-11-26", ["Forum", "Brief", "Dentiste"]],
      ["2026-11-27", ["Forum"]],
      ["2026-11-29", ["Cinéma", "Nuit"]],
    ]);
    expect(list[0].day.getHours()).toBe(0);
    // Le jour suivant, l'événement de la nuit vient d'abord : il a commencé la veille.
    expect(agenda(events, new Date(2026, 10, 30), 1)[0].events.map((e) => e.title)).toEqual(["Nuit", "Plus tard"]);
    expect(agenda(events, new Date(2026, 11, 10), 7)).toEqual([]);
    expect(agenda([], wed, 42)).toEqual([]);
  });

  it("à venir : ce qui n'est pas fini, à partir de maintenant, au plus six", () => {
    const now = new Date(2026, 10, 26, 12, 30);
    const next = upcoming(events, now);
    // Le brief est passé, le dentiste est en cours, le forum (deux jours) n'est listé qu'une fois.
    expect(next.map((d) => [dayKey(d.day), d.events.map((e) => e.title)])).toEqual([
      ["2026-11-26", ["Forum", "Dentiste"]],
      ["2026-11-29", ["Cinéma", "Nuit"]],
      ["2026-11-30", ["Plus tard"]],
    ]);
    expect(upcoming(events, now, 3).flatMap((d) => d.events.map((e) => e.title))).toEqual(["Forum", "Dentiste", "Cinéma"]);
    expect(upcoming(events, new Date(2026, 11, 1, 8))).toEqual([]);
    // Un événement commencé la veille et pas fini est listé aujourd'hui.
    expect(upcoming(events, new Date(2026, 10, 30, 0, 30))[0].events.map((e) => e.title)).toEqual(["Nuit", "Plus tard"]);
  });

  it("un événement est passé quand il est fini ; une journée entière, le lendemain", () => {
    const noon = new Date(2026, 10, 26, 12, 30);
    expect(isPast(events[2], noon)).toBe(true);
    expect(isPast(events[1], noon)).toBe(false);
    expect(isPast(events[0], new Date(2026, 10, 27, 23, 59))).toBe(false);
    expect(isPast(events[0], new Date(2026, 10, 28, 0, 1))).toBe(true);
  });

  it("nomme les jours proches", () => {
    const today = new Date(2026, 10, 29, 18);
    expect(nearDay(new Date(2026, 10, 29), today)).toBe("Aujourd'hui");
    expect(nearDay(new Date(2026, 10, 30, 9), today)).toBe("Demain");
    expect(nearDay(new Date(2026, 11, 2), today)).toBe("mercredi");
    expect(agendaTitle(new Date(2026, 10, 29), today)).toBe("Aujourd'hui · dimanche 29 novembre");
    expect(agendaTitle(new Date(2026, 10, 30), today)).toBe("Demain · lundi 30 novembre");
    expect(agendaTitle(new Date(2026, 11, 1), today)).toBe("mardi 1 décembre");
    expect(agendaTitle(new Date(2027, 0, 4), today)).toBe("lundi 4 janvier 2027");
  });

  it("le nom d'un événement pour un lecteur d'écran : titre, jour, heures", () => {
    expect(eventLabel(ev("Dentiste", at(12, 0, 26), at(13, 0, 26)))).toBe("Dentiste, jeudi 26 novembre, 12:00 – 13:00");
    expect(eventLabel(ev("Forum", "2026-11-26", "2026-11-28", true))).toBe("Forum, jeudi 26 novembre, Toute la journée · 2 jours");
  });
});

const ALFRED = "https://alfred.exemple.ch";
const ROOM = `${ALFRED}/v/abcd-efgh-2345`;
const texts = (location: string, description = "") => ({ location, description });

describe("calendrier : la visio d'un événement", () => {
  it("reconnaît une salle de cet Alfred, dans le lieu ou dans les notes", () => {
    expect(videoRoom(texts(ROOM), ALFRED)).toEqual({ url: ROOM, slug: "abcd-efgh-2345" });
    expect(videoRoom(texts("Studio", `Ordre du jour\nVisio : ${ROOM}`), ALFRED)).toEqual({ url: ROOM, slug: "abcd-efgh-2345" });
    expect(videoRoom(texts(`Studio ou ${ROOM}.`), ALFRED)?.slug).toBe("abcd-efgh-2345");
    expect(videoRoom(texts("Studio", "Rien de spécial"), ALFRED)).toBeNull();
    expect(videoRoom(texts("", ""), ALFRED)).toBeNull();
  });

  it("accepte une barre oblique à la fin de l'adresse d'Alfred, et un Alfred en local", () => {
    expect(videoRoom(texts(ROOM), `${ALFRED}/`)).toEqual({ url: ROOM, slug: "abcd-efgh-2345" });
    expect(videoRoom(texts(ROOM), `${ALFRED}///`)?.slug).toBe("abcd-efgh-2345");
    expect(videoRoom(texts("http://127.0.0.1:3202/v/uxmm-jqpe-jjmr"), "http://127.0.0.1:3202")?.slug).toBe("uxmm-jqpe-jjmr");
  });

  it("refuse un lien qui ressemble à une salle mais mène ailleurs", () => {
    expect(videoRoom(texts("https://alfred.exemple.ch.pirate.io/v/abcd-efgh-2345"), ALFRED)).toBeNull();
    expect(videoRoom(texts("https://pirate.io/v/abcd-efgh-2345"), ALFRED)).toBeNull();
    expect(videoRoom(texts(`https://pirate.io/?next=${ROOM}`), ALFRED)).toBeNull();
    expect(videoRoom(texts(`${ALFRED}/autre/v/abcd-efgh-2345`), ALFRED)).toBeNull();
    expect(videoRoom(texts("http://alfred.exemple.ch/v/abcd-efgh-2345"), ALFRED)).toBeNull(); // http au lieu de https
    // Un code qui n'a pas la forme d'une salle, ou qui continue.
    expect(videoRoom(texts(`${ALFRED}/v/abcd-efgh`), ALFRED)).toBeNull();
    expect(videoRoom(texts(`${ROOM}-suite`), ALFRED)).toBeNull();
    expect(videoRoom(texts(`${ALFRED}/v/ABCD-EFGH-2345`), ALFRED)).toBeNull();
    // Sans adresse d'Alfred, aucune salle.
    expect(videoRoom(texts(ROOM), "")).toBeNull();
    // Le lien d'un autre site d'abord, la vraie salle ensuite : c'est elle qui compte.
    expect(videoRoom(texts("https://pirate.io/v/aaaa-bbbb-cccc", `Visio : ${ROOM}`), ALFRED)?.url).toBe(ROOM);
  });

  it("sépare le lieu, les notes et la salle : le lien ne se montre jamais", () => {
    expect(splitRoom(texts(ROOM), ALFRED)).toEqual({ location: "", description: "", room: { url: ROOM, slug: "abcd-efgh-2345" } });
    expect(splitRoom(texts("Studio", `Ordre du jour\nVisio : ${ROOM}`), ALFRED)).toMatchObject({ location: "Studio", description: "Ordre du jour" });
    expect(splitRoom(texts("Studio", `Visio : ${ROOM}`), ALFRED)).toMatchObject({ location: "Studio", description: "" });
    expect(splitRoom(texts(`Studio ${ROOM}`), ALFRED)).toMatchObject({ location: "Studio", description: "" });
    // Le rendez-vous pris en ligne : la salle dans le lieu et dans une ligne au milieu des notes.
    const booked = splitRoom(texts(ROOM, `Rendez-vous pris en ligne.\nVisio : ${ROOM}\nNom : Camille Rey`), ALFRED);
    expect(booked).toMatchObject({ location: "", description: "Rendez-vous pris en ligne.\nNom : Camille Rey" });
    // Pas de salle : rien ne bouge, même un lien vers ailleurs.
    const other = texts("https://meet.exemple.com/v/abcd-efgh-2345", "Notes \n");
    expect(splitRoom(other, ALFRED)).toEqual({ ...other, room: null });
    // Une ligne "Visio :" vers ailleurs reste dans les notes.
    expect(splitRoom(texts(ROOM, "Visio : https://zoom.exemple.com/j/1"), ALFRED).description).toBe("Visio : https://zoom.exemple.com/j/1");
  });

  it("ouvrir puis enregistrer sans rien toucher rend le lieu et les notes à l'octet près", () => {
    const shapes = [
      texts(ROOM),
      texts(` ${ROOM} `),
      texts("Studio", `Ordre du jour\nVisio : ${ROOM}`),
      texts("Studio", `Ordre du jour\n\nVisio : ${ROOM}\n`),
      texts("Studio", `Visio : ${ROOM}\r\nSuite\r\n`),
      texts("Studio", `  visio:${ROOM}  \nSuite`),
      texts(`Studio ou ${ROOM}`, "Notes  \n\n"),
      texts(ROOM, `Rendez-vous pris en ligne.\nVisio : ${ROOM}\nNom : Camille Rey`),
      texts("Studio", `On se retrouve sur ${ROOM}, à tout de suite.`),
      texts("Studio  ", "Notes\n"),
      texts("", ""),
      texts("https://meet.exemple.com/abc", "Visio : https://zoom.exemple.com/j/1"),
    ];
    for (const before of shapes) {
      const shown = splitRoom(before, ALFRED);
      expect(shown.location).not.toContain(ROOM);
      expect(joinRoom({ location: shown.location, description: shown.description, room: shown.room?.url ?? null }, before, ALFRED)).toEqual(before);
    }
  });

  it("ajoute la salle comme Alfred : dans le lieu s'il est vide, sinon en dernière ligne des notes", () => {
    expect(joinRoom({ location: "", description: "Notes", room: ROOM }, null, ALFRED)).toEqual(texts(ROOM, "Notes"));
    expect(joinRoom({ location: "  ", description: "", room: ROOM }, null, ALFRED)).toEqual(texts(ROOM, ""));
    expect(joinRoom({ location: "Studio", description: "", room: ROOM }, null, ALFRED)).toEqual(texts("Studio", `Visio : ${ROOM}`));
    expect(joinRoom({ location: "Studio", description: "Ordre du jour\n", room: ROOM }, null, ALFRED)).toEqual(texts("Studio", `Ordre du jour\nVisio : ${ROOM}`));
    // Sur un événement existant, sans toucher au reste.
    expect(joinRoom({ location: "Studio  ", description: "Notes\n", room: ROOM }, texts("Studio  ", "Notes\n"), ALFRED)).toEqual(texts("Studio  ", `Notes\nVisio : ${ROOM}`));
    // Ce qui est écrit se relit : la salle est retrouvée, le lieu et les notes aussi.
    for (const shown of [texts("", "Notes"), texts("Studio", ""), texts("Studio", "Ordre du jour")]) {
      const saved = joinRoom({ ...shown, room: ROOM }, null, ALFRED);
      expect(splitRoom(saved, ALFRED)).toEqual({ ...shown, room: { url: ROOM, slug: "abcd-efgh-2345" } });
    }
  });

  it("retire la salle du lieu et des notes", () => {
    expect(joinRoom({ location: "", description: "", room: null }, texts(ROOM), ALFRED)).toEqual(texts("", ""));
    expect(joinRoom({ location: "Studio", description: "Ordre du jour", room: null }, texts("Studio", `Ordre du jour\nVisio : ${ROOM}`), ALFRED)).toEqual(texts("Studio", "Ordre du jour"));
    expect(joinRoom({ location: "Studio", description: "", room: null }, texts(`Studio ${ROOM}`), ALFRED)).toEqual(texts("Studio", ""));
    // Le lien écrit au fil des notes part aussi : sinon l'événement garderait sa salle.
    const prose = texts("Studio", `On se retrouve sur ${ROOM}`);
    const saved = joinRoom({ ...splitRoom(prose, ALFRED), room: null }, prose, ALFRED);
    expect(videoRoom(saved, ALFRED)).toBeNull();
    expect(saved).toEqual(texts("Studio", "On se retrouve sur"));
  });

  it("garde la salle quand le lieu ou les notes changent", () => {
    // La salle était dans le lieu, un lieu est tapé : elle passe dans les notes.
    expect(joinRoom({ location: "Studio", description: "", room: ROOM }, texts(ROOM), ALFRED)).toEqual(texts("Studio", `Visio : ${ROOM}`));
    // Elle était dans les notes, les notes changent : sa ligne revient à la fin.
    expect(joinRoom({ location: "Studio", description: "Nouvel ordre du jour", room: ROOM }, texts("Studio", `Ordre du jour\nVisio : ${ROOM}`), ALFRED)).toEqual(texts("Studio", `Nouvel ordre du jour\nVisio : ${ROOM}`));
    // Seules les notes changent, la salle reste dans le lieu, tel qu'il était.
    expect(joinRoom({ location: "", description: "Apporter le devis", room: ROOM }, texts(ROOM, ""), ALFRED)).toEqual(texts(ROOM, "Apporter le devis"));
    // Seul le lieu change, la ligne des notes reste où elle était.
    const middle = texts("Studio", `Avant\nVisio : ${ROOM}\nAprès`);
    expect(joinRoom({ location: "Bureau", description: "Avant\nAprès", room: ROOM }, middle, ALFRED)).toEqual(texts("Bureau", middle.description));
    // Le lieu est vidé : la salle reste dans les notes (le lien n'est écrit qu'une fois).
    expect(joinRoom({ location: "", description: "Avant\nAprès", room: ROOM }, middle, ALFRED)).toEqual(texts("", middle.description));
  });
});

describe("calendrier : textes", () => {
  it("un lieu qui n'est qu'un lien se résume au nom du site", () => {
    expect(placeLabel("https://www.exemple.ch/salle/12?x=1")).toBe("exemple.ch");
    expect(placeLabel(" https://meet.exemple.com/abc ")).toBe("meet.exemple.com");
    expect(placeLabel("Studio, Rue du Rhône 12")).toBe("Studio, Rue du Rhône 12");
    expect(placeLabel("Studio https://exemple.ch")).toBe("Studio https://exemple.ch");
    expect(placeLabel("")).toBe("");
  });

  it("découpe un texte en morceaux et en liens http(s)", () => {
    expect(linkParts("Rien à voir")).toEqual([{ text: "Rien à voir" }]);
    expect(linkParts("")).toEqual([]);
    expect(linkParts("Voir https://exemple.ch/a?b=1, puis http://autre.ch.")).toEqual([{ text: "Voir " }, { text: "https://exemple.ch/a?b=1", href: "https://exemple.ch/a?b=1" }, { text: ", puis " }, { text: "http://autre.ch", href: "http://autre.ch" }, { text: "." }]);
    expect(linkParts("https://exemple.ch")).toEqual([{ text: "https://exemple.ch", href: "https://exemple.ch" }]);
    // Ni javascript: ni autre chose qu'http(s) ne devient un lien.
    expect(linkParts("javascript:alert(1) ftp://x.ch mailto:a@b.ch").every((p) => !p.href)).toBe(true);
    expect(linkParts("(https://exemple.ch/page)")).toEqual([{ text: "(" }, { text: "https://exemple.ch/page", href: "https://exemple.ch/page" }, { text: ")" }]);
    // Le texte entier se retrouve en recollant les morceaux.
    const text = "A https://a.ch/x. B\nhttps://b.ch\n";
    expect(linkParts(text).map((p) => p.text).join("")).toBe(text);
  });

  it("les notes d'un rendez-vous pris en ligne ne répètent pas la personne", () => {
    const booking = { name: "Camille Rey", email: "camille.rey@example.com", phone: "+41 79 555 01 23" };
    const notes = "Rendez-vous pris en ligne.\nNom : Camille Rey\nE-mail : camille.rey@example.com\nTéléphone : +41 79 555 01 23\nMessage : j'aimerais parler d'un film.";
    expect(bookingNotes(notes, booking)).toBe("Rendez-vous pris en ligne.\nMessage : j'aimerais parler d'un film.");
    // Quel que soit le mot avant les deux points, et la casse ou les espaces de la valeur.
    expect(bookingNotes("Name: camille  rey\nMail :CAMILLE.REY@example.com", booking)).toBe("");
    // Une ligne qui dit autre chose reste, même si elle cite la personne.
    expect(bookingNotes("Nom : Camille Rey et son associé\nRappeler Camille Rey", booking)).toBe("Nom : Camille Rey et son associé\nRappeler Camille Rey");
    // Sans rendez-vous, ou sans rien à retirer : le texte tel quel, à l'octet près.
    expect(bookingNotes(" Nom : Camille Rey \n", undefined)).toBe(" Nom : Camille Rey \n");
    expect(bookingNotes("  Apporter le devis.\n\n", booking)).toBe("  Apporter le devis.\n\n");
    // Un champ vide du rendez-vous ne retire pas les lignes vides après deux points.
    expect(bookingNotes("Téléphone :\nNom : Camille Rey", { name: "Camille Rey", email: "", phone: "" })).toBe("Téléphone :");
  });
});
