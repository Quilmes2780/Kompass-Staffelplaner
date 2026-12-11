import { describe, expect, it } from "vitest";
import { KOMPASS_RULES, MODEL_22_5_RULES, totalQuota } from "../config/rules";
import { groupChangers } from "../engine/allocation/matching";
import { computeMetrics } from "../engine/allocation/metrics";
import { optimizeAllocation, randomAllocation } from "../engine/allocation/optimizer";
import { autoAdvance, beginAllocation, finishSeason, metricsFor, newGame, publishAllocation, simulate } from "../engine/game";
import { distanceMatrixFor } from "../engine/geo";
import { checkLeagueInvariants, rlClubs } from "../engine/leagues";
import { comparisonSeries } from "../engine/compare";
import { estimateTravelFund } from "../engine/travelFund";
import { stadiumPlan } from "../engine/events";
import { createRng } from "../engine/rng";
import { chronicle, eternalTable, groupChangeSeasons, seasonKpis, timelapseFrames } from "../engine/stats";
import { computeTable, doubleRoundRobin } from "../engine/schedule";
import type { Allocation, GameState } from "../engine/types";

function allocate(s: GameState, seed = 1): Allocation {
  return optimizeAllocation({
    clubs: rlClubs(s.leagues),
    clubData: s.clubs,
    derbies: s.derbies,
    dm: distanceMatrixFor(s.clubs, s.rules.allocation.roadFactor),
    rules: s.rules,
    seed,
  });
}

function expectValidPartition(a: Allocation, clubs: string[], groups = 4, size = 20) {
  expect(Object.keys(a.groups)).toHaveLength(groups);
  for (const list of Object.values(a.groups)) expect(list).toHaveLength(size);
  const all = Object.values(a.groups).flat();
  expect(new Set(all).size).toBe(groups * size);
  expect([...all].sort()).toEqual([...clubs].sort());
}

describe("Spielplan und Tabelle", () => {
  it("Doppelrunde: jeder spielt zweimal gegen jeden, je einmal zu Hause", () => {
    const ids = Array.from({ length: 20 }, (_, i) => `t${i}`);
    const fx = doubleRoundRobin(ids, createRng(1));
    expect(fx).toHaveLength(380);
    const pairs = new Set(fx.map((f) => `${f.home}>${f.away}`));
    expect(pairs.size).toBe(380);
    for (let md = 1; md <= 38; md++) {
      const day = fx.filter((f) => f.matchday === md);
      expect(day).toHaveLength(10);
      expect(new Set(day.flatMap((f) => [f.home, f.away])).size).toBe(20);
    }
  });
  it("Tabelle sortiert nach Punkten, Tordifferenz, Toren", () => {
    const t = computeTable(["a", "b", "c"], [
      { home: "a", away: "b", matchday: 1, hg: 2, ag: 0 },
      { home: "b", away: "c", matchday: 2, hg: 3, ag: 0 },
      { home: "c", away: "a", matchday: 3, hg: 1, ag: 0 },
    ]);
    expect(t.map((r) => r.clubId)).toEqual(["b", "a", "c"]);
    expect(t[0].pts).toBe(3);
  });
});

describe("Staffeleinteilung (Optimierer)", () => {
  const s = newGame({ seed: 11 });
  const clubs = rlClubs(s.leagues);
  const dm = distanceMatrixFor(s.clubs, 1.25);
  const km = (a: Allocation) =>
    computeMetrics({ allocation: a, expectedClubs: clubs, clubs: s.clubs, derbies: s.derbies, dm, rules: s.rules }).totalKm;

  it("erzeugt exakt 4×20 Teams ohne Lücken und Dubletten", () => {
    expect(clubs).toHaveLength(80);
    expectValidPartition(allocate(s), clubs);
  });
  it("ist bei gleichem Seed deterministisch", () => {
    expect(allocate(s, 5)).toEqual(allocate(s, 5));
  });
  it("schlägt zufällige Einteilungen deutlich bei den Gesamt-km", () => {
    const opt = km(allocate(s));
    const rnd = Array.from({ length: 5 }, (_, i) => km(randomAllocation(clubs, s.rules, createRng(i))));
    for (const r of rnd) expect(opt).toBeLessThan(r * 0.6);
  });
  it("Kompass-Rotation liefert ebenfalls gültige Partitionen", () => {
    for (const start of ["N", "O", "S", "W"] as const) {
      const a = optimizeAllocation({ clubs, clubData: s.clubs, derbies: s.derbies, dm, rules: s.rules, seed: 1, mode: "COMPASS", compassStart: start });
      expectValidPartition(a, clubs);
    }
  });
  it("respektiert fixierte Vereine", () => {
    const fixed = { [clubs[0]]: "West", [clubs[1]]: "West", [clubs[2]]: "Nord" };
    const a = optimizeAllocation({ clubs, clubData: s.clubs, derbies: s.derbies, dm, rules: s.rules, seed: 2, fixed });
    expectValidPartition(a, clubs);
    expect(a.groups.West).toContain(clubs[0]);
    expect(a.groups.West).toContain(clubs[1]);
    expect(a.groups.Nord).toContain(clubs[2]);
  });
  it("benennt die Staffeln nach ihrer Lage (Nord, Ost, Süd, West)", () => {
    const a = allocate(s);
    const mean = (g: string, k: "lat" | "lon") => a.groups[g].reduce((x, id) => x + s.clubs[id][k], 0) / a.groups[g].length;
    expect(Object.keys(a.groups).sort()).toEqual(["Nord", "Ost", "Süd", "West"]);
    expect(mean("Nord", "lat")).toBeGreaterThan(mean("Süd", "lat"));
    expect(mean("Ost", "lon")).toBeGreaterThan(mean("West", "lon"));
  });
  it("zählt Staffelwechsel nach Vereinsüberschneidung, nicht nach Bezeichnung", () => {
    const prev = allocate(s);
    const renamed: Allocation = { groups: { Nord: prev.groups.Ost, Ost: prev.groups.Süd, Süd: prev.groups.West, West: prev.groups.Nord }, fixed: [] };
    expect(groupChangers(prev.groups, renamed.groups)).toEqual([]);
    const moved: Allocation = structuredClone(renamed);
    const a = moved.groups.Nord.pop()!;
    const b = moved.groups.Ost.pop()!;
    moved.groups.Nord.push(b);
    moved.groups.Ost.push(a);
    expect(groupChangers(prev.groups, moved.groups).sort()).toEqual([a, b].sort());
    expect(computeMetrics({ allocation: moved, previous: prev, expectedClubs: clubs, clubs: s.clubs, derbies: s.derbies, dm, rules: s.rules }).groupChanges).toBe(2);
  });
  it("Neuoptimierung mit Härtefällen behält die Staffeln des Vorjahres im Wesentlichen bei", () => {
    const prev = allocate(s, 1);
    // gewährte Härtefälle: je ein Verein aus Nord und Süd soll in die Staffel Ost
    const fixed = { [prev.groups.Nord[0]]: "Ost", [prev.groups.Süd[0]]: "Ost", [prev.groups.West[0]]: "West" };
    const a = optimizeAllocation({ clubs, clubData: s.clubs, derbies: s.derbies, dm, rules: s.rules, seed: 9, fixed, previous: prev });
    expect(a.groups.Ost).toContain(prev.groups.Nord[0]);
    const m = computeMetrics({ allocation: a, previous: prev, expectedClubs: clubs, clubs: s.clubs, derbies: s.derbies, dm, rules: s.rules });
    expect(m.groupChanges).toBeLessThan(15);
    // Bezeichnungen folgen den Vereinen: mehr als die Hälfte jeder Staffel stammt aus der gleichnamigen Vorjahresstaffel
    for (const g of Object.keys(a.groups)) expect(a.groups[g].filter((id) => prev.groups[g].includes(id)).length).toBeGreaterThan(10);
  });
  it("Ankerregionen: verschobene Vorjahresbezeichnungen werden zurück an ihren Ort geholt", () => {
    const prev = allocate(s, 1);
    // ein älterer Spielstand, in dem die Bezeichnungen eine Staffel weitergewandert sind
    const drifted: Allocation = { groups: { Nord: prev.groups.West, Ost: prev.groups.Nord, Süd: prev.groups.Ost, West: prev.groups.Süd }, fixed: [] };
    const a = optimizeAllocation({ clubs, clubData: s.clubs, derbies: s.derbies, dm, rules: s.rules, seed: 4, previous: drifted });
    const anchors = s.rules.rl.groupAnchors!;
    for (const [g, ols] of Object.entries(anchors)) {
      const own = clubs.filter((id) => ols.includes(s.clubs[id].oberligaId));
      // Süd kann mehr Ankervereine haben als Plätze
      expect(own.filter((id) => a.groups[g].includes(id)).length).toBe(Math.min(own.length, 20));
    }
    // die Vereine bleiben trotzdem zusammen: kaum echte Staffelwechsel
    expect(groupChangers(drifted.groups, a.groups).length).toBeLessThan(10);
  });
  it("hält die Zweitvertretungs-Grenze ein", () => {
    const a = allocate(s);
    for (const list of Object.values(a.groups)) expect(list.filter((id) => s.clubs[id].isReserve).length).toBeLessThanOrEqual(7);
  });
  it("verteilt die Vereine eines Oberliga-Gebiets auf höchstens zwei Staffeln", () => {
    const spread = (a: Allocation) => {
      const by: Record<string, Set<string>> = {};
      for (const [g, list] of Object.entries(a.groups)) for (const id of list) (by[s.clubs[id].oberligaId] ??= new Set()).add(g);
      return Math.max(...Object.values(by).map((x) => x.size));
    };
    expect(s.rules.rl.maxGroupsPerOberliga).toBe(2);
    expect(spread(allocate(s))).toBeLessThanOrEqual(2);
    // eine Einteilung mit einem Gebiet auf drei Staffeln meldet den Verstoß
    const a = structuredClone(allocate(s));
    const ol = s.clubs[a.groups.Nord[0]].oberligaId;
    const target = ["Süd", "West", "Ost"].find((g) => !a.groups[g].some((id) => s.clubs[id].oberligaId === ol))!;
    const other = a.groups[target].find((id) => s.clubs[id].oberligaId !== ol)!;
    const moved = a.groups.Nord.find((id) => s.clubs[id].oberligaId === ol)!;
    a.groups.Nord = a.groups.Nord.filter((id) => id !== moved).concat(other);
    a.groups[target] = a.groups[target].filter((id) => id !== other).concat(moved);
    if (spread(a) > 2) {
      const v = computeMetrics({ allocation: a, expectedClubs: clubs, clubs: s.clubs, derbies: s.derbies, dm, rules: s.rules }).violations;
      expect(v.map((x) => x.rule)).toContain("Oberliga-Gebiete");
    }
  });
  it("eine ungültige Einteilung lässt sich nicht veröffentlichen und nennt die Regel", () => {
    let g = newGame({ seed: 3 });
    const w = g.allocationDraft!.working;
    const moved = w.groups.Nord.pop()!;
    w.groups.Ost.push(moved);
    expect(metricsFor(g, w).violations.map((v) => v.rule)).toContain("Staffelgröße");
    expect(() => publishAllocation(g)).toThrow(/Staffelgröße/);
    g = newGame({ seed: 3 });
    expect(() => publishAllocation(g)).not.toThrow();
  });
  it("zu viele Zweitvertretungen sind nur eine Warnung und blockieren die Veröffentlichung nicht", () => {
    const g0 = newGame({ seed: 3 });
    const g = { ...g0, rules: structuredClone(g0.rules) };
    g.rules.rl.maxReservesPerGroup = 1;
    const m = metricsFor(g, g.allocationDraft!.working);
    expect(m.violations).toHaveLength(0);
    expect(m.warnings.map((w) => w.rule)).toContain("Zweitvertretungen");
    expect(m.ampel.valid).toBe("yellow");
    expect(() => publishAllocation(g)).not.toThrow();
  });
});

describe("Saisonsimulation und Auf-/Abstieg", () => {
  it("Kontingente der 5. Ebene summieren sich zu den RL-Absteigern", () => {
    expect(totalQuota(KOMPASS_RULES)).toBe(16);
    expect(totalQuota(MODEL_22_5_RULES)).toBe(15);
  });

  it("erhält Ligagrößen und Kontingente in jeder Saison (10 Saisons)", () => {
    let s = newGame({ seed: 21 });
    expect(checkLeagueInvariants({ ...s, leagues: { ...s.leagues } })).toEqual([]);
    for (let i = 0; i < 10; i++) {
      s = autoAdvance(s);
      expect(checkLeagueInvariants(s)).toEqual([]);
      const sum = s.history.seasons[s.history.seasons.length - 1];
      expect(sum.promotedToL3.length).toBeLessThanOrEqual(4);
      expect(sum.relegatedFromL3.length).toBe(sum.promotedToL3.length);
      expect(sum.relegatedFromRL).toHaveLength(16);
      // Kontingente: höchstens die Quote je Gebiet (Ausfälle werden über Nachrücker ausgeglichen)
      const perGebiet: Record<string, number> = {};
      for (const id of sum.promotedFromOL) perGebiet[s.clubs[id].gebiet] = (perGebiet[s.clubs[id].gebiet] ?? 0) + 1;
      expect(perGebiet.WEST ?? 0).toBeLessThanOrEqual(4);
      expect(perGebiet.SUEDWEST ?? 0).toBeLessThanOrEqual(4);
      expect(perGebiet.NORD ?? 0).toBeLessThanOrEqual(3);
      expect((perGebiet.BAYERN ?? 0) + (perGebiet.NORDOST ?? 0)).toBeLessThanOrEqual(5);
      expect(perGebiet.BAYERN ?? 0).toBeLessThanOrEqual(3);
      expect(perGebiet.NORDOST ?? 0).toBeLessThanOrEqual(3);
    }
  });

  it("hält die Kontingente exakt ein, wenn alle Berechtigten zugelassen sind", () => {
    // Stadien und Etats großzügig setzen → kein Verzicht, keine Nachrücker
    let s = newGame({ seed: 5 });
    for (const c of Object.values(s.clubs)) {
      c.stadium = { capacity: 12000, seats: 2000, lux: 800, pressSeats: 20 };
      c.budget = Math.max(c.budget, 2_500_000);
    }
    s = publishAllocation(s);
    s = simulate(s, "SEASON");
    // Insolvenzen ausschließen
    s.rules.specialCases.insolvencyBaseRate = 0;
    s.rules.specialCases.withdrawalBaseRate = 0;
    s = finishSeason(s);
    const sum = s.history.seasons[0];
    const perGebiet: Record<string, number> = {};
    for (const id of sum.promotedFromOL) perGebiet[s.clubs[id].gebiet] = (perGebiet[s.clubs[id].gebiet] ?? 0) + 1;
    expect(sum.promotedFromOL).toHaveLength(16);
    expect(perGebiet.WEST).toBe(4);
    expect(perGebiet.SUEDWEST).toBe(4);
    expect(perGebiet.NORD).toBe(3);
    expect(perGebiet.BAYERN + perGebiet.NORDOST).toBe(5);
    expect([2, 3]).toContain(perGebiet.BAYERN);
    expect(sum.playoffs.some((p) => p.name.includes("Bayern/Nordost"))).toBe(true);
  });

  it("Zweitvertretung steigt zwangsweise ab, wenn der Profiverein in die 3. Liga fällt", () => {
    let s = newGame({ seed: 8 });
    // Bayern II in die 3. Liga setzen, den FC Bayern in die 2. Liga tauschen und schwächen
    const reserve = "fcb2";
    const parent = "fcb";
    const l3Club = s.leagues.L3.find((id) => !s.clubs[id].isReserve)!;
    // Bayern II mit einem Drittligisten tauschen – egal, ob sie zum Start in der RL oder einer Oberliga stehen
    const swapIn = (ids: string[]) => ids.map((x) => (x === reserve ? l3Club : x));
    s.leagues.RL.POOL = swapIn(s.leagues.RL.POOL);
    for (const k of Object.keys(s.leagues.OL)) s.leagues.OL[k] = swapIn(s.leagues.OL[k]);
    s.leagues.L3 = [...s.leagues.L3.filter((x) => x !== l3Club), reserve];
    s.clubs[parent].strength = 1;
    s.clubs[reserve].strength = 95; // sportlich sicher
    if (s.leagues.BL.includes(parent)) {
      const swap = s.leagues.BL2[0];
      s.leagues.BL = [...s.leagues.BL.filter((x) => x !== parent), swap];
      s.leagues.BL2 = [...s.leagues.BL2.filter((x) => x !== swap), parent];
    }
    beginAllocation(s);
    s = publishAllocation(s);
    s = simulate(s, "SEASON");
    s = finishSeason(s);
    expect(s.leagues.L3).toContain(parent);
    expect(s.leagues.L3).not.toContain(reserve);
    const rec = s.history.clubSeasons.find((r) => r.clubId === reserve && r.season === 2028)!;
    expect(rec.movement).toBe("FORCED_RELEGATION");
    expect(checkLeagueInvariants(s)).toEqual([]);
  });

  it("22/5-Modell läuft mit 5 Staffeln à 18", () => {
    let s = newGame({ seed: 4, rules: MODEL_22_5_RULES });
    expect(rlClubs(s.leagues)).toHaveLength(90);
    expectValidPartition(s.allocationDraft!.working, rlClubs(s.leagues), 5, 18);
    for (let i = 0; i < 3; i++) s = autoAdvance(s);
    expect(checkLeagueInvariants(s)).toEqual([]);
  });

  it("Fiktive Welt ist spielbar", () => {
    let s = newGame({ seed: 4, world: "FICTIONAL" });
    for (let i = 0; i < 3; i++) s = autoAdvance(s);
    expect(checkLeagueInvariants(s)).toEqual([]);
  });

  it("gleicher Seed + gleiche Entscheidungen = identisches Ergebnis", () => {
    const run = () => {
      let s = newGame({ seed: 99 });
      for (let i = 0; i < 3; i++) s = autoAdvance(s);
      return s;
    };
    expect(run()).toEqual(run());
  });
});

describe("Oberligen-Simulation und Statistiken", () => {
  let s = newGame({ seed: 77 });
  for (let i = 0; i < 4; i++) s = autoAdvance(s);
  const seasons = s.history.seasons.map((x) => x.season);

  it("spielt die Oberligen Spiel für Spiel, über die ganze Saison verteilt", () => {
    let g = newGame({ seed: 5 });
    g = publishAllocation(g);
    const ol = Object.values(g.competitions).filter((c) => c.level === "OL");
    expect(ol).toHaveLength(g.oberligen.length);
    g = simulate(g, "WEEK");
    g = simulate(g, "WEEK");
    // nach einigen Spieltagen haben alle Ligen gespielt, die kleinen Oberligen aber noch nicht fertig
    for (const c of Object.values(g.competitions)) {
      expect(c.played).toBeGreaterThan(0);
      expect(c.played).toBeLessThan(c.matchdays);
    }
    g = simulate(g, "SEASON");
    for (const c of Object.values(g.competitions)) expect(c.played).toBe(c.matchdays);
    const recs = s.history.clubSeasons.filter((r) => r.league.level === "OL");
    expect(recs.length).toBeGreaterThan(100);
    expect(recs.every((r) => !r.abstract && r.played > 0)).toBe(true);
  });
  it("ewige Tabelle je Staffel, 3. Liga und Oberliga", () => {
    const rl = eternalTable(s, "RL");
    const nord = eternalTable(s, "RL-Nord");
    expect(nord.length).toBeGreaterThan(19);
    expect(nord.length).toBeLessThan(rl.length);
    expect(eternalTable(s, "L3").length).toBeGreaterThanOrEqual(20);
    const ol = s.oberligen[0].id;
    const t = eternalTable(s, ol);
    expect(t.length).toBeGreaterThan(5);
    const ids = new Set(s.history.clubSeasons.filter((r) => r.league.level === "OL" && r.league.group === ol).map((r) => r.clubId));
    expect(t.every((r) => ids.has(r.clubId))).toBe(true);
  });
  it("Staffelwechsler zählen nur Vereine, die in beiden Saisons Regionalliga spielten", () => {
    const gc = groupChangeSeasons(s);
    expect(gc.map((x) => x.season)).toEqual(seasons.slice(1));
    for (const x of gc) {
      const prev = new Set(s.history.clubSeasons.filter((r) => r.season === x.season - 1 && r.league.level === "RL").map((r) => r.clubId));
      for (const c of x.changers) expect(prev.has(c.clubId)).toBe(true);
      // gleiche Zahl wie in den Einteilungskennzahlen der Saison
      expect(x.changers.length).toBe(s.history.seasons.find((h) => h.season === x.season)!.metrics!.groupChanges);
    }
    const flagged = s.history.clubSeasons.filter((r) => r.groupChanged).length;
    expect(flagged).toBe(gc.reduce((a, x) => a + x.changers.length, 0));
  });
  it("Zeitraffer: Neulinge, Abgänge und Wechsler je Saison passen zusammen", () => {
    const frames = timelapseFrames(s);
    // vor der Veröffentlichung: nur abgeschlossene Saisons (state.allocation ist noch die Vorjahreseinteilung)
    expect(s.phase).toBe("ALLOCATION");
    expect(frames.map((f) => f.season)).toEqual(seasons);
    // nach der Veröffentlichung kommt die laufende Saison dazu
    const live = publishAllocation(s);
    const lf = timelapseFrames(live);
    expect(lf.map((f) => f.season)).toEqual([...seasons, live.season]);
    expect(lf[lf.length - 1].groups).toEqual(live.allocation!.groups);
    expect(frames[0].compared).toBe(false);
    const gc = groupChangeSeasons(s);
    for (let i = 1; i < frames.length; i++) {
      const prev = new Set(Object.values(frames[i - 1].groups).flat());
      const cur = new Set(Object.values(frames[i].groups).flat());
      const f = frames[i];
      expect(f.compared).toBe(true);
      // Vorjahr − Abgänge + Neulinge = aktuelle Regionalliga
      const rebuilt = new Set([...prev].filter((id) => !f.departed.some((d) => d.clubId === id)));
      for (const n of f.newcomers) rebuilt.add(n.clubId);
      expect([...rebuilt].sort()).toEqual([...cur].sort());
      expect(f.newcomers.every((n) => n.from && n.from.level !== "RL")).toBe(true);
      expect(f.departed.every((d) => d.to && d.to.level !== "RL")).toBe(true);
      const same = gc.find((x) => x.season === f.season);
      if (same) expect(f.changers).toEqual(same.changers);
    }
  });
  it("Kennzahlen je Saison und Chronik", () => {
    const k = seasonKpis(s);
    expect(k.map((r) => r.season)).toEqual(seasons);
    expect(k[0].groupChanges).toBeUndefined();
    const last = seasons[seasons.length - 1];
    const entries = chronicle(s).filter((e) => e.season === last);
    // 4 Staffeln + 3. Liga + alle Oberligen
    expect(entries).toHaveLength(4 + 1 + s.oberligen.length);
    const sum = s.history.seasons[s.history.seasons.length - 1];
    for (const e of entries.filter((x) => x.level === "RL")) {
      expect(e.champion?.clubId).toBe(sum.champions[e.key]);
      // Absteiger plus Nachrücker (bester Absteiger bleibt drin) = Abstiegsplätze
      expect(e.relegated.length + e.reinstated.length).toBeGreaterThanOrEqual(s.rules.rl.relegatedPerGroup);
      expect(e.goalsPerGame).toBeGreaterThan(1.5);
    }
    const l3 = entries.find((e) => e.level === "L3")!;
    expect(l3.promoted.map((m) => m.league?.level)).toEqual(["BL2", "BL2", "BL2"].slice(0, l3.promoted.length));
    // Neulinge der Folgesaison = Absteiger/Aufsteiger der Vorsaison
    const prevL3 = chronicle(s).find((e) => e.season === last - 1 && e.level === "L3")!;
    expect(new Set(l3.newcomers.map((m) => m.clubId)).size).toBe(l3.newcomers.length);
    expect(prevL3.relegated.every((m) => m.league?.level === "RL" || m.league?.level === "OL")).toBe(true);
  });
});

describe("Headless-Langlauf", () => {
  it("bleibt nicht an der Zweitvertretungs-Grenze hängen (Ankerstaffel Süd mit vielen Zweitvertretungen)", () => {
    // Seed 7 lief früher in 2037 fest: Die Ankerstrafe überwog die Zweitvertretungs-Grenze
    let s = newGame({ seed: 7 });
    for (let i = 0; i < 20 && s.phase !== "GAME_OVER"; i++) s = autoAdvance(s);
    expect(s.history.seasons.length).toBe(20);
  }, 60_000);
  it("30 Saisons ohne Fehler, plausible Tor- und Punkteverteilungen, lückenlose Historie", () => {
    let s = newGame({ seed: 2026 });
    const goals: number[] = [];
    const home: number[] = [];
    const anchors = Object.entries(s.rules.rl.groupAnchors!);
    let anchorMisses = 0;
    for (let i = 0; i < 30 && s.phase !== "GAME_OVER"; i++) {
      s = autoAdvance(s);
      // Staffeln wandern nicht: Vereine der Ankerregionen spielen in ihrer Ankerstaffel, soweit Platz ist
      const groups = s.allocation!.groups;
      for (const [g, ols] of anchors) {
        const own = Object.values(groups).flat().filter((id) => ols.includes(s.clubs[id].oberligaId));
        anchorMisses += Math.min(own.length, groups[g].length) - own.filter((id) => groups[g].includes(id)).length;
      }
      // kein Oberliga-Gebiet auf mehr als zwei Staffeln
      const olGroups: Record<string, Set<string>> = {};
      for (const [g, list] of Object.entries(groups)) for (const id of list) (olGroups[s.clubs[id].oberligaId] ??= new Set()).add(g);
      for (const set of Object.values(olGroups)) expect(set.size).toBeLessThanOrEqual(2);
      const sum = s.history.seasons[s.history.seasons.length - 1];
      goals.push(sum.goalsPerGame);
      home.push(sum.homeWinRate);
      expect(checkLeagueInvariants(s)).toEqual([]);
      // Punkte des Meisters / Letzten plausibel
      for (const [k, t] of Object.entries(sum.tables)) {
        if (!k.startsWith("RL-")) continue;
        expect(t[0].pts).toBeGreaterThan(55);
        expect(t[0].pts).toBeLessThan(100);
        expect(t[t.length - 1].pts).toBeLessThan(45);
      }
    }
    const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    expect(avg(goals)).toBeGreaterThan(2.8);
    expect(avg(goals)).toBeLessThan(3.2);
    expect(avg(home)).toBeGreaterThan(0.41);
    expect(avg(home)).toBeLessThan(0.49);
    // vereinzelt durch gewährte Härtefälle und die Oberliga-Gebietsregel: Sind mehr Vereine aus Bayern und
    // Baden-Württemberg in der Liga, als Süd Plätze hat, gehen nordbayerische Vereine (Hof, Bayreuth, Schweinfurt) nach Ost
    expect(anchorMisses).toBeLessThanOrEqual(20);
    // Lückenlose Historie: jeder Verein hat ab seiner ersten Saison einen Eintrag pro Saison
    const seasons = s.history.seasons.map((x) => x.season);
    const bySeason = new Map<string, Set<number>>();
    for (const r of s.history.clubSeasons) {
      if (!bySeason.has(r.clubId)) bySeason.set(r.clubId, new Set());
      bySeason.get(r.clubId)!.add(r.season);
    }
    for (const [id, set] of bySeason) {
      const first = Math.min(...set);
      for (const y of seasons) if (y >= first) expect(set.has(y), `${id} fehlt ${y}`).toBe(true);
    }
  });
});

describe("Reisekostenausgleich und Systemvergleich", () => {
  it("zahlt Vielfahrern am Saisonende einen Zuschuss aus der Liga-Rücklage", () => {
    const base = newGame({ seed: 11 });
    const withFund = { ...base, rules: structuredClone(base.rules) };
    withFund.rules.finance.travelFund = { thresholdKm: 8000, share: 0.5 };
    const est = estimateTravelFund(withFund, withFund.allocationDraft!.working);
    expect(est.clubs.length).toBeGreaterThan(0);
    expect(est.clubs.every((c) => !withFund.clubs[c.id].isReserve && c.km > 8000)).toBe(true);
    const a = autoAdvance(base);
    const b = autoAdvance(withFund);
    const last = b.history.seasons[b.history.seasons.length - 1];
    expect(last.travelFund!.total).toBeGreaterThan(0);
    expect(a.history.seasons[a.history.seasons.length - 1].travelFund).toBeUndefined();
    // die Rücklage trägt genau die Zuschüsse (gleicher Seed, sonst gleicher Verlauf bis zur Auszahlung)
    expect(a.finance.dfbReserve - b.finance.dfbReserve).toBeGreaterThan(0);
    const paid = b.history.clubSeasons.filter((r) => r.season === last.season).reduce((s, r) => s + (r.income.travel ?? 0), 0);
    expect(paid).toBe(last.travelFund!.total);
  });
  it("ohne Einstellung ist der Ausgleich aus", () => {
    const g = newGame({ seed: 11 });
    expect(estimateTravelFund(g, g.allocationDraft!.working).total).toBe(0);
  });
  it("vergleicht dieselben Vereine mit den fünf alten Regionalligen", () => {
    let g = newGame({ seed: 5 });
    g = autoAdvance(g);
    const rows = comparisonSeries(g);
    expect(rows).toHaveLength(1);
    const r = rows[0];
    expect(r.old.groups).toBe(5);
    expect(Object.values(r.oldSizes).reduce((a, b) => a + b, 0)).toBe(80);
    expect(r.kompass.groups).toBe(4);
    expect(r.kompass.gamesPerClub).toBe(38);
    // Kompass hat weniger, aber weitere Staffeln: mehr km je Auswärtsfahrt als die regionalen Ligen
    expect(r.kompass.avgKmPerAwayTrip).toBeGreaterThan(r.old.avgKmPerAwayTrip);
    expect(r.kompass.derbiesTotal).toBe(r.old.derbiesTotal);
  });
});

describe("Aufstiegsverzicht", () => {
  it("wechselt über die Saisons: kaum Vereine, die immer wieder verzichten", () => {
    let g = newGame({ seed: 2026 });
    for (let i = 0; i < 15; i++) g = autoAdvance(g);
    const cnt: Record<string, number> = {};
    for (const s of g.history.seasons)
      for (const t of s.specialCases) {
        const m = t.match(/^(.*) verzichtet auf den Aufstieg\.$/);
        if (m) cnt[m[1]] = (cnt[m[1]] ?? 0) + 1;
      }
    const counts = Object.values(cnt);
    const total = counts.reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThan(15); // es gibt weiterhin Verzichte …
    expect(total).toBeLessThan(15 * 9); // … aber nicht mehr als die Hälfte der Aufstiegsplätze
    expect(Math.max(...counts)).toBeLessThanOrEqual(3);
    expect(Object.keys(cnt).length).toBeGreaterThan(total * 0.6);
    // Ambitionen ändern sich
    const amb = Object.values(g.clubs).filter((c) => c.ambition !== undefined).map((c) => c.ambition!);
    expect(amb.length).toBeGreaterThan(100);
    expect(Math.max(...amb) - Math.min(...amb)).toBeGreaterThan(0.4);
  });
});

describe("Drittliga-Aufstieg, Stadionförderung, Sicherheitsauflage", () => {
  it("Meister scheitern nur noch selten und nicht immer dieselben an Zulassung oder Verzicht", () => {
    let g = newGame({ seed: 2026 });
    for (let i = 0; i < 15; i++) g = autoAdvance(g);
    const fails: string[] = [];
    for (const s of g.history.seasons)
      for (const t of s.specialCases) {
        const m = t.match(/^Staffel \S+: Meister (.*) (ohne Drittliga-Zulassung|verzichtet auf den Aufstieg|darf nicht aufsteigen)/);
        if (m) fails.push(m[1]);
      }
    expect(fails.length).toBeLessThanOrEqual(10);
    const per: Record<string, number> = {};
    for (const f of fails) per[f] = (per[f] ?? 0) + 1;
    expect(Math.max(0, ...Object.values(per))).toBeLessThanOrEqual(2);
  });
  it("ein geförderter Ausbau verbessert das Stadion auch bei regionalligatauglichen Vereinen", () => {
    const g = newGame({ seed: 3 });
    const id = rlClubs(g.leagues).find((x) => !g.clubs[x].isReserve)!;
    g.clubs[id].stadium = { capacity: 3800, seats: 600, lux: 400, pressSeats: 5 };
    const plan = stadiumPlan(g, id);
    expect(plan.length).toBeGreaterThan(0);
    for (const step of plan) step.apply(g.clubs[id].stadium);
    expect(g.clubs[id].stadium.capacity).toBeGreaterThanOrEqual(g.rules.l3.licenseMinCapacity);
    // vollständig ausgebaut: nichts mehr zu fördern
    g.clubs[id].stadium = { capacity: 9000, seats: 3000, lux: 800, pressSeats: 20 };
    expect(stadiumPlan(g, id)).toHaveLength(0);
  });
  it("eine Sicherheitsauflage trennt das Derby in der Einteilung und wird geprüft", () => {
    const g = newGame({ seed: 3 });
    const w = g.allocationDraft!.working;
    const gOf: Record<string, string> = {};
    for (const [k, l] of Object.entries(w.groups)) for (const id of l) gOf[id] = k;
    const d = g.derbies.find((x) => gOf[x.a] && gOf[x.a] === gOf[x.b])!;
    expect(d).toBeTruthy();
    const s = structuredClone(g);
    s.separations = [{ a: d.a, b: d.b, until: s.season, reason: "Test" }];
    // die bisherige Einteilung verstößt jetzt gegen die Auflage
    expect(metricsFor(s, w).violations.map((v) => v.rule)).toContain("Sicherheitsauflage");
    beginAllocation(s);
    const p = s.allocationDraft!.proposal;
    const pOf: Record<string, string> = {};
    for (const [k, l] of Object.entries(p.groups)) for (const id of l) pOf[id] = k;
    expect(pOf[d.a]).not.toBe(pOf[d.b]);
    expect(metricsFor(s, p).violations).toHaveLength(0);
    // abgelaufene Auflage gilt nicht mehr
    s.separations[0].until = s.season - 1;
    expect(metricsFor(s, w).violations.map((v) => v.rule)).not.toContain("Sicherheitsauflage");
  });
});
