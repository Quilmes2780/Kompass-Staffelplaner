// Aufstiegsambitionen der Oberligisten: Ob ein sportlich qualifizierter Verein den Aufstieg annimmt, hängt
// von Infrastruktur, Etat und seiner (sich jährlich ändernden) Ambition ab. Vereine bauen ihr Stadion aus,
// Ambitionen steigen mit Erfolg und sinken mit Rückschlägen; Profivereine ändern ihre Strategie für die
// Zweitvertretung.
import { deficitsFor, economicStage } from "./licensing";
import { leagueIndex } from "./leagues";
import { addNews } from "./news";
import { rngFor } from "./rng";
import type { ClubId, GameState, Movement } from "./types";

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

/** Ambition 0–1 (0 = zufrieden in der Oberliga, 1 = will um jeden Preis hoch) */
export function ambitionOf(state: GameState, id: ClubId): number {
  const c = state.clubs[id];
  if (c.ambition !== undefined) return c.ambition;
  // Startwert: stabil je Verein, größere und finanzstärkere Vereine sind eher ambitioniert
  const base = 0.3 + 0.35 * rngFor(state.seed, 0, "ambition", id).next();
  const size = clamp(Math.log10(Math.max(200, c.fanPotential) / 200) * 0.15, 0, 0.2);
  return clamp(base + size, 0.05, 0.95);
}

/** Infrastruktur-Pflichtmängel (Kapazität, Flutlicht), die nur ein Ausbau behebt */
function infraDeficits(state: GameState, id: ClubId, season: number) {
  return deficitsFor(state, id, season).filter((d) => d.mandatory && (d.code === "CAPACITY" || d.code === "LUX"));
}

/**
 * Wahrscheinlichkeit, dass ein sportlich qualifizierter Verein auf den Aufstieg in die Regionalliga verzichtet.
 * Zweitvertretungen: Der Profiverein entscheidet nach Kosten (Spielklasse des Muttervereins) und Strategie.
 */
export function renounceProbability(state: GameState, id: ClubId): number {
  const c = state.clubs[id];
  const a = ambitionOf(state, id);
  const season = state.season + 1;
  if (c.parentId) {
    const parent = leagueIndex(state.leagues)[c.parentId]?.level;
    const cost = parent === "BL" ? 0 : parent === "BL2" ? 0.08 : 0.18;
    return clamp(0.02 + cost + 0.3 * (1 - a) ** 2, 0.02, 0.6);
  }
  const infra = infraDeficits(state, id, season).length;
  const stage = economicStage(state, season);
  const budgetShort = stage.minBudget > 0 && c.budget < stage.minBudget;
  let p = 0.02 + 0.22 * (1 - a) ** 2;
  if (infra) p += 0.55 - 0.45 * a + (c.budget > 1_000_000 ? -0.1 : 0) + 0.1 * (infra - 1);
  if (budgetShort) p += 0.2 * (1 - a);
  return clamp(p, 0.01, 0.9);
}

export function renounces(state: GameState, id: ClubId): boolean {
  return rngFor(state.seed, state.season, "renounce", id).chance(renounceProbability(state, id));
}

/**
 * Saisonende: Ambitionen fortschreiben und Stadionausbau beschließen.
 * `rankOf` = Abschlussplatz der abgelaufenen Saison, `renounced` = Vereine, die gerade verzichtet haben.
 */
export function evolveAmbitions(
  state: GameState,
  rankOf: Record<ClubId, { compId: string; rank: number }>,
  movements: Record<ClubId, Movement>,
  renounced: ClubId[],
): void {
  const idx = leagueIndex(state.leagues);
  const gaveUp = new Set(renounced);
  const L = state.rules.licensing;
  for (const [id, ref] of Object.entries(idx)) {
    if (ref.level !== "OL" && ref.level !== "RL" && ref.level !== "VL") continue;
    const c = state.clubs[id];
    const rng = rngFor(state.seed, state.season, "ambition", id);
    let a = ambitionOf(state, id);
    // Rückkehr zum Mittel und Zufall (Vorstandswechsel, Sponsoren, Stimmung im Umfeld)
    a += 0.12 * (0.5 - a) + rng.normal(0, 0.09);
    const r = rankOf[id];
    if (r && r.compId.startsWith("OL-")) a += r.rank <= 2 ? 0.08 : r.rank <= 5 ? 0.03 : r.rank >= 12 ? -0.04 : 0;
    if (r && r.compId.startsWith("RL-")) a += r.rank <= 3 ? 0.05 : r.rank >= 17 ? -0.03 : 0;
    if (movements[id] === "RELEGATED" || movements[id] === "FORCED_RELEGATION") a -= 0.06;
    if (movements[id] === "PROMOTED") a += 0.04;
    if (gaveUp.has(id)) {
      // nach einem Verzicht: Umfeld fordert den nächsten Anlauf – oder der Verein richtet sich ein
      if (rng.chance(0.55)) {
        a += 0.18;
        if (rng.chance(0.5)) addNews(state, `Nach dem Aufstiegsverzicht: ${c.name} kündigt für die nächste Saison einen neuen Anlauf an`, "neutral", [id]);
      } else a -= 0.05;
    }
    c.ambition = Math.round(clamp(a, 0.05, 0.95) * 1000) / 1000;
    // Stadionausbau: ambitionierte, erfolgreiche Oberligisten beheben Kapazitäts- und Flutlichtmängel
    if (ref.level !== "OL" || c.parentId) continue;
    const infra = infraDeficits(state, id, state.season + 2);
    if (!infra.length) continue;
    const top = r && r.rank <= 4;
    let p = 0.03 + 0.3 * c.ambition * (top ? 1 : 0.35) + (gaveUp.has(id) ? 0.15 : 0);
    if (c.budget < 400_000) p *= 0.5;
    if (!rng.chance(clamp(p, 0, 0.6))) continue;
    for (const d of infra) {
      if (d.code === "CAPACITY") {
        c.stadium.capacity = L.minCapacity + 100 * rng.int(0, 15);
        c.stadium.seats = Math.max(c.stadium.seats, L.minSeats + 50 * rng.int(0, 6));
      }
      if (d.code === "LUX") c.stadium.lux = rng.chance(0.5) ? L.targetLux : L.minLux + 50 * rng.int(0, 3);
    }
    c.stadium.pressSeats = Math.max(c.stadium.pressSeats, L.minPress);
    c.budget = Math.max(120_000, Math.round((c.budget - 60_000) / 1000) * 1000);
    addNews(state, `${c.name} baut das Stadion aus und wird regionalligatauglich`, "pos", [id]);
  }
}

export type L3Verdict =
  | { ok: true; note?: string }
  | { ok: false; reason: "BLOCKED" | "RENOUNCE" | "NO_LICENSE" };

/**
 * Aufstieg Regionalliga → 3. Liga: Verzicht und Zulassung hängen von Ambition, Etat und Stadion ab.
 * Zweitvertretungen spielen im Stadion des Profivereins; der Profiverein entscheidet nach Strategie und Spielklasse.
 * Vereinen ohne Zulassung gelingt mit Ambition oft die Nachbesserung (Ausweichstadion, Sponsor, Investor).
 * Ergebnis ist je Verein und Saison deterministisch; eine Nachbesserung ändert Stadion/Etat des Vereins.
 */
export function l3Verdict(state: GameState, id: ClubId, parentLevel: string | undefined): L3Verdict {
  const c = state.clubs[id];
  const r = state.rules.l3;
  const a = ambitionOf(state, id);
  const rng = rngFor(state.seed, state.season, "l3", id);
  if (c.parentId) {
    if (parentLevel !== "BL" && parentLevel !== "BL2") return { ok: false, reason: "BLOCKED" };
    const p = 0.04 + (parentLevel === "BL2" ? 0.12 : 0) + 0.35 * (1 - a) ** 2;
    return rng.chance(clamp(p, 0.03, 0.6)) ? { ok: false, reason: "RENOUNCE" } : { ok: true };
  }
  const capShort = c.stadium.capacity < r.licenseMinCapacity;
  const budgetShort = c.budget < r.licenseMinBudget;
  // freiwilliger Verzicht (wirtschaftliches Risiko der 3. Liga)
  if (rng.chance(clamp(0.01 + 0.18 * (1 - a) ** 2 + (budgetShort ? 0.08 : 0), 0.01, 0.4))) return { ok: false, reason: "RENOUNCE" };
  if (!capShort && !budgetShort) return { ok: true };
  // Nachbesserung im Lizenzverfahren
  const p = clamp(0.2 + 0.6 * a - (capShort && budgetShort ? 0.15 : 0), 0.05, 0.85);
  if (!rng.chance(p)) return { ok: false, reason: "NO_LICENSE" };
  const fixes: string[] = [];
  if (capShort) {
    c.stadium.capacity = r.licenseMinCapacity + 250 * rng.int(0, 12);
    c.stadium.seats = Math.max(c.stadium.seats, 2000);
    fixes.push(rng.chance(0.5) ? "Ausweichstadion" : "Stadionausbau");
  }
  if (budgetShort) {
    c.budget = Math.round((r.licenseMinBudget * (1.02 + 0.1 * rng.next())) / 1000) * 1000;
    fixes.push(rng.chance(0.5) ? "neuer Hauptsponsor" : "Bürgschaft der Kommune");
  }
  return { ok: true, note: `${c.name} erhält die Drittliga-Zulassung nach Nachbesserung (${fixes.join(", ")}).` };
}
