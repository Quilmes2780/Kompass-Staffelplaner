// Statistik-Tab „Vergleich“: Kompassmodell gegen die alten fünf Regionalligen mit denselben Vereinen.
import { useMemo } from "react";
import { seasonLabel } from "../../config/rules";
import { comparisonSeries, type SystemFigures } from "../../engine/compare";
import type { GameState } from "../../engine/types";
import { ClubLink, Kpi, LineChart } from "../ui/components";
import { fmt } from "../ui/format";

const KOMPASS_COLOR = "#0072b2";
const OLD_COLOR = "#d55e00";

function delta(a: number, b: number): string {
  if (!b) return "–";
  const d = ((a - b) / b) * 100;
  return `${d > 0 ? "+" : ""}${fmt(d, 1)} %`;
}

export function Comparison({ g }: { g: GameState }) {
  const rows = useMemo(() => comparisonSeries(g), [g]);
  if (!rows.length) return <p className="muted">Noch keine veröffentlichte Einteilung.</p>;
  const last = rows[rows.length - 1];
  const sum = (f: (x: SystemFigures) => number, which: "kompass" | "old") => rows.reduce((a, r) => a + f(r[which]), 0) / rows.length;
  const series = (f: (x: SystemFigures) => number) => [
    { label: "Kompassmodell (4 Staffeln)", color: KOMPASS_COLOR, points: rows.map((r) => ({ x: r.season, y: f(r.kompass) })) },
    { label: "Altes System (5 Regionalligen)", color: OLD_COLOR, points: rows.map((r) => ({ x: r.season, y: f(r.old) })) },
  ];
  return (
    <div>
      <p className="small muted">
        Dieselben 80 Vereine jeder Saison, einmal in der tatsächlichen Kompass-Einteilung, einmal in den fünf bisherigen Regionalligen nach ihrem
        Regionalverband ({Object.entries(last.oldSizes).map(([k, v]) => `${k} ${v}`).join(", ")} Teams in {seasonLabel(last.season)}). Die alten
        Staffeln sind unterschiedlich groß, deshalb ist „km je Auswärtsfahrt“ der fairste Vergleich; die Saison-km hängen auch an der Zahl der Spiele.
      </p>
      <div className="grid g4 mt">
        <Kpi label="Ø km je Auswärtsfahrt" value={`${fmt(sum((x) => x.avgKmPerAwayTrip, "kompass"))} / ${fmt(sum((x) => x.avgKmPerAwayTrip, "old"))}`} sub={`Kompass / alt · ${delta(sum((x) => x.avgKmPerAwayTrip, "kompass"), sum((x) => x.avgKmPerAwayTrip, "old"))}`} />
        <Kpi label="Ø Saison-km je Verein" value={`${fmt(sum((x) => x.avgKmPerClub, "kompass"))} / ${fmt(sum((x) => x.avgKmPerClub, "old"))}`} sub={`Kompass / alt · ${delta(sum((x) => x.avgKmPerClub, "kompass"), sum((x) => x.avgKmPerClub, "old"))}`} />
        <Kpi label="Derbys in einer Staffel" value={`${fmt(sum((x) => x.derbiesKept, "kompass"), 1)} / ${fmt(sum((x) => x.derbiesKept, "old"), 1)}`} sub={`Kompass / alt, Ø je Saison von ${fmt(sum((x) => x.derbiesTotal, "kompass"), 1)}`} />
        <Kpi label="Spiele je Verein" value={`${last.kompass.gamesPerClub} / ${last.old.sizeMin * 2 - 2}–${last.old.sizeMax * 2 - 2}`} sub="Kompass / alt (je nach Staffelgröße)" />
      </div>
      <div className="grid g2 mt">
        <div>
          <h4>Ø km je Auswärtsfahrt</h4>
          <LineChart series={series((x) => x.avgKmPerAwayTrip)} />
        </div>
        <div>
          <h4>Ø Saison-km je Verein</h4>
          <LineChart series={series((x) => x.avgKmPerClub)} />
        </div>
      </div>
      <div className="row small mt" style={{ gap: 16 }}>
        <span>
          <span className="chip" style={{ background: KOMPASS_COLOR }} /> Kompassmodell
        </span>
        <span>
          <span className="chip" style={{ background: OLD_COLOR }} /> Altes System
        </span>
      </div>
      <div style={{ overflowX: "auto" }}>
        <table className="t mt">
          <thead>
            <tr>
              <th>Saison</th>
              <th className="num">km/Fahrt Kompass</th>
              <th className="num">km/Fahrt alt</th>
              <th className="num">Saison-km Kompass</th>
              <th className="num">Saison-km alt</th>
              <th className="num">Derbys K / alt</th>
              <th>Längste Reise Kompass</th>
              <th>Längste Reise alt</th>
            </tr>
          </thead>
          <tbody>
            {[...rows].reverse().map((r) => (
              <tr key={r.season}>
                <td>{seasonLabel(r.season)}</td>
                <td className="num">{fmt(r.kompass.avgKmPerAwayTrip)}</td>
                <td className="num">{fmt(r.old.avgKmPerAwayTrip)}</td>
                <td className="num">{fmt(r.kompass.avgKmPerClub)}</td>
                <td className="num">{fmt(r.old.avgKmPerClub)}</td>
                <td className="num">
                  {r.kompass.derbiesKept} / {r.old.derbiesKept}
                </td>
                <td className="nowrap">
                  <ClubLink g={g} id={r.kompass.maxClub.clubId} short /> {fmt(r.kompass.maxClub.km)}
                </td>
                <td className="nowrap">
                  <ClubLink g={g} id={r.old.maxClub.clubId} short /> {fmt(r.old.maxClub.km)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
