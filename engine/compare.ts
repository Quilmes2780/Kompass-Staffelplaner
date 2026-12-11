// Vergleich mit dem alten System: dieselben 80 Vereine in den fünf bisherigen Regionalligen
// (Nord, Nordost, West, Südwest, Bayern – zugeordnet über den Regionalverband des Vereins).
import { clubTravelKm } from "./allocation/metrics";
import { distanceMatrixFor } from "./geo";
import type { ClubId, GameState, Regionalverband } from "./types";

export const OLD_LEAGUE_NAME: Record<Regionalverband, string> = {
  NFV: "Nord",
  NOFV: "Nordost",
  WDFV: "West",
  SW: "Südwest",
  BFV: "Bayern",
};

export interface SystemFigures {
  groups: number;
  /** Teams je Staffel (kleinste–größte) */
  sizeMin: number;
  sizeMax: number;
  /** Saison-Reise-km aller Vereine (Hin- und Rückfahrt zu jedem Staffelgegner) */
  totalKm: number;
  avgKmPerClub: number;
  /** Ø km je Auswärtsfahrt (Hin und zurück) – unabhängig von der Staffelgröße */
  avgKmPerAwayTrip: number;
  maxClub: { clubId: ClubId; km: number };
  derbiesKept: number;
  derbiesTotal: number;
  /** Spiele je Verein und Saison */
  gamesPerClub: number;
}

export interface SystemComparison {
  season: number;
  kompass: SystemFigures;
  old: SystemFigures;
  oldSizes: Record<string, number>;
}

function figures(state: GameState, groups: ClubId[][]): SystemFigures {
  const dm = distanceMatrixFor(state.clubs, state.rules.allocation.roadFactor);
  let total = 0;
  let trips = 0;
  let max = { clubId: "", km: 0 };
  let clubs = 0;
  let games = 0;
  const groupOf = new Map<ClubId, number>();
  groups.forEach((list, i) => {
    const km = clubTravelKm(list, dm);
    for (const [id, k] of Object.entries(km)) {
      total += k;
      if (k > max.km) max = { clubId: id, km: k };
      groupOf.set(id, i);
    }
    clubs += list.length;
    trips += list.length * (list.length - 1);
    games += list.length * 2 * (list.length - 1);
  });
  const derbies = state.derbies.filter((d) => groupOf.has(d.a) && groupOf.has(d.b));
  const sizes = groups.map((g) => g.length);
  return {
    groups: groups.length,
    sizeMin: Math.min(...sizes),
    sizeMax: Math.max(...sizes),
    totalKm: Math.round(total),
    avgKmPerClub: Math.round(total / Math.max(1, clubs)),
    avgKmPerAwayTrip: Math.round(total / Math.max(1, trips)),
    maxClub: { clubId: max.clubId, km: Math.round(max.km) },
    derbiesKept: derbies.filter((d) => groupOf.get(d.a) === groupOf.get(d.b)).length,
    derbiesTotal: derbies.length,
    gamesPerClub: Math.round(games / Math.max(1, clubs)),
  };
}

/** Dieselben Vereine einmal in der Kompass-Einteilung, einmal in den alten fünf Regionalligen */
export function compareWithOldSystem(state: GameState, season: number, groups: Record<string, ClubId[]>): SystemComparison {
  const lists = Object.values(groups).map((l) => l.filter((id) => state.clubs[id]));
  const old: Record<string, ClubId[]> = {};
  for (const id of lists.flat()) (old[OLD_LEAGUE_NAME[state.clubs[id].regionalverband]] ??= []).push(id);
  return {
    season,
    kompass: figures(state, lists),
    old: figures(state, Object.values(old)),
    oldSizes: Object.fromEntries(Object.entries(old).map(([k, v]) => [k, v.length])),
  };
}

/** Vergleich für alle gespielten Saisons (und die laufende, sobald ihre Einteilung veröffentlicht ist) */
export function comparisonSeries(state: GameState): SystemComparison[] {
  const out = state.history.seasons.filter((s) => s.allocation).map((s) => compareWithOldSystem(state, s.season, s.allocation!.groups));
  const running = state.phase === "SEASON" || state.phase === "WRAPUP";
  if (running && state.allocation && !out.some((c) => c.season === state.season)) out.push(compareWithOldSystem(state, state.season, state.allocation.groups));
  return out;
}
