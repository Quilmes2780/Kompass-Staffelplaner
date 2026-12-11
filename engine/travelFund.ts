// Reisekostenausgleich: Die Gesellschaft bezuschusst 1. Mannschaften, deren Saison-Reise-km eine Schwelle übersteigen.
import type { RulesConfig } from "../config/rules";
import { clubTravelKm } from "./allocation/metrics";
import { distanceMatrixFor } from "./geo";
import type { Allocation, ClubId, GameState } from "./types";

export interface TravelFundConfig {
  /** Saison-Reise-km, ab denen bezuschusst wird */
  thresholdKm: number;
  /** Anteil der Reisekosten oberhalb der Schwelle, den der Fonds übernimmt (0 = aus, 1 = vollständig) */
  share: number;
}

export const DEFAULT_TRAVEL_FUND: TravelFundConfig = { thresholdKm: 10_000, share: 0 };

export function travelFundOf(r: RulesConfig): TravelFundConfig {
  return { ...DEFAULT_TRAVEL_FUND, ...r.finance.travelFund };
}

/** Zuschuss in € für einen Verein mit `km` Saison-Reise-km */
export function travelSubsidy(km: number, r: RulesConfig): number {
  const f = travelFundOf(r);
  if (f.share <= 0) return 0;
  return Math.round(Math.max(0, km - f.thresholdKm) * r.finance.travelCostPerKm * f.share);
}

/** Wie weit sich eine Saison für den Verein anfühlt: Der bezuschusste Teil der km zählt nicht mehr voll */
export function perceivedKm(km: number, r: RulesConfig): number {
  const f = travelFundOf(r);
  return km - Math.min(1, Math.max(0, f.share)) * Math.max(0, km - f.thresholdKm);
}

export interface TravelFundEstimate {
  total: number;
  clubs: { id: ClubId; km: number; subsidy: number }[];
}

/** Voraussichtliche Kosten des Ausgleichs für eine Einteilung (nur 1. Mannschaften) */
export function estimateTravelFund(state: GameState, allocation: Allocation, rules: RulesConfig = state.rules): TravelFundEstimate {
  const dm = distanceMatrixFor(state.clubs, rules.allocation.roadFactor);
  const clubs: TravelFundEstimate["clubs"] = [];
  for (const list of Object.values(allocation.groups)) {
    const km = clubTravelKm(
      list.filter((id) => state.clubs[id]),
      dm,
    );
    for (const [id, k] of Object.entries(km)) {
      if (state.clubs[id].isReserve) continue;
      const subsidy = travelSubsidy(k, rules);
      if (subsidy > 0) clubs.push({ id, km: Math.round(k), subsidy });
    }
  }
  clubs.sort((a, b) => b.subsidy - a.subsidy);
  return { total: clubs.reduce((a, c) => a + c.subsidy, 0), clubs };
}
