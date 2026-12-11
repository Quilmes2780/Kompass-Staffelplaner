import { useMemo } from "react";
import { cloneRules, seasonLabel, type RulesConfig } from "../../config/rules";
import { ACHIEVEMENTS } from "../../engine/evaluation";
import { acceptance, STAKEHOLDER_LABEL } from "../../engine/stakeholders";
import { estimateTravelFund, travelFundOf } from "../../engine/travelFund";
import { REGIONALVERBAENDE, STAKEHOLDERS, type GameState } from "../../engine/types";
import { useStore } from "../store";
import { Bar, ClubLink, Kpi, NewsFeed, Tip } from "../ui/components";
import { eur, fmt } from "../ui/format";
import { tips } from "../ui/tips";

export function VerbandScreen() {
  const g = useStore((s) => s.game)!;
  const T = tips(g.rules);
  const acc = acceptance(g);
  const guarantee = g.season <= g.rules.finance.guaranteeUntilSeason;
  return (
    <div className="grid" style={{ gridTemplateColumns: "minmax(0,1.3fr) minmax(0,1fr)" }}>
      <div>
        <div className="card">
          <h2>
            Stakeholder <Tip text={T.akzeptanz} />
          </h2>
          <div className="spread mb">
            <span>Gesamtakzeptanz der Reform</span>
            <b style={{ fontSize: 20 }}>{fmt(acc, 1)}</b>
          </div>
          <Bar value={acc} />
          <p className="small muted mt">
            Träger der Liga ist die Regionalliga-Gesellschaft der fünf Regionalverbände; der DFB finanziert mit und verantwortet die TV-Vermarktung. <Tip text={T.traeger} />
          </p>
          <table className="t mt">
            <tbody>
              {STAKEHOLDERS.map((k) => (
                <tr key={k}>
                  <td style={{ width: 200 }}>
                    {STAKEHOLDER_LABEL[k]}
                    {(REGIONALVERBAENDE as string[]).includes(k) && <span className="small muted"> · Gesellschafter</span>}
                  </td>
                  <td>
                    <Bar value={g.satisfaction[k] ?? 60} />
                  </td>
                  <td className="num" style={{ width: 50 }}>
                    {fmt(g.satisfaction[k] ?? 60)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="card">
          <h2>
            Finanzen <Tip text={T.finanzen} />
          </h2>
          <div className="grid g3">
            <Kpi label="Medien und Vermarktung (p. a.)" value={eur(g.finance.marketingPot)} sub={`TV-Vermarktung durch den DFB, Vertrag bis ${seasonLabel(g.finance.tvContractUntil)}`} />
            <Kpi label="Liga-Rücklage der Gesellschaft" value={eur(g.finance.dfbReserve)} sub={g.finance.dfbReserve < 0 ? "im Minus – DFB-Präsidium unzufrieden" : `DFB-Zuschuss ${eur(g.rules.finance.dfbAnnualBudget)} p. a.; deckt Garantien, Förderungen, Reisekostenausgleich`} />
            <Kpi label="Garantie je 1. Mannschaft" value={guarantee ? eur(g.rules.finance.guaranteePerClub) : "ausgelaufen"} sub={`bis ${seasonLabel(g.rules.finance.guaranteeUntilSeason)}, darüber ${g.rules.finance.distributionShare * 100} % Ausschüttung`} />
          </div>
          {g.history.seasons.length > 0 && (
            <p className="small muted mt">
              Letzte Saison: Erlös {eur(g.history.seasons[g.history.seasons.length - 1].revenue)}; Mindestzahlung je Regionalverband {eur(g.rules.finance.minPerRegionalverband)}.
            </p>
          )}
        </div>
        <TravelFundCard g={g} />
        <div className="card">
          <h2>Erfolge</h2>
          <div className="grid g2">
            {ACHIEVEMENTS.map((a) => {
              const got = g.achievements.find((x) => x.id === a.id);
              return (
                <div key={a.id} className="kpi" style={{ opacity: got ? 1 : 0.55 }}>
                  <div className="l">{got ? `🏆 ${seasonLabel(got.season)}` : "🔒 offen"}</div>
                  <div style={{ fontWeight: 600 }}>{a.title}</div>
                  <div className="small muted">{a.description}</div>
                </div>
              );
            })}
          </div>
          <p className="mt">
            Gesamt-Score: <b>{fmt(g.score)}</b>
          </p>
        </div>
      </div>
      <div>
        <div className="card">
          <h2>Newsfeed</h2>
          <NewsFeed g={g} limit={40} />
        </div>
        <div className="card">
          <h3>Evaluierungen</h3>
          {g.history.evaluations.map((e) => (
            <div key={e.season} className="small">
              {seasonLabel(e.season)}: Akzeptanz {fmt(e.acceptance, 1)} {e.motionFiled ? "– Rückabwicklungsantrag" : ""}
            </div>
          ))}
          {!g.history.evaluations.length && <p className="muted small">Erste Evaluierung nach {g.rules.evaluation.intervalSeasons} Saisons.</p>}
          <h3 className="mt">Sportgericht</h3>
          {g.courtCases.slice(-10).map((c) => (
            <div key={c.id} className="small">
              {seasonLabel(c.season)}: <ClubLink g={g} id={c.clubId} short /> – {c.subject}: {c.outcome === "OVERTURNED" ? "aufgehoben" : "bestätigt"}
            </div>
          ))}
          {!g.courtCases.length && <p className="muted small">Keine Verfahren.</p>}
          <h3 className="mt">Präzedenzfälle</h3>
          <p className="small">
            {g.precedents.filter((p) => p.kind === "EXEMPTION").length} Ausnahmegenehmigungen · {g.precedents.filter((p) => p.kind === "HARDSHIP").length} Härtefallzusagen ·{" "}
            {g.precedents.filter((p) => p.kind === "DENIAL").length} Verweigerungen
          </p>
        </div>
      </div>
    </div>
  );
}

function TravelFundCard({ g }: { g: GameState }) {
  const act = useStore((s) => s.act);
  const f = travelFundOf(g.rules);
  const setFund = (p: Partial<typeof f>) =>
    act((s) => {
      const rules: RulesConfig = cloneRules(s.rules);
      rules.finance.travelFund = { ...travelFundOf(s.rules), ...p };
      return { ...s, rules };
    });
  // Schätzung für die laufende Einteilung (oder den Entwurf, solange noch eingeteilt wird)
  const alloc = g.allocationDraft?.working ?? g.allocation;
  const est = useMemo(() => (alloc ? estimateTravelFund(g, alloc) : undefined), [g, alloc]);
  const last = [...g.history.seasons].reverse().find((s) => s.travelFund);
  return (
    <div className="card">
      <h2>
        Reisekostenausgleich <Tip text={fundTip(g.rules.finance.travelCostPerKm)} />
      </h2>
      <div className="grid g2">
        <label className="field">
          <span>Zuschuss ab Saison-km</span>
          <input type="number" step="500" min="0" value={f.thresholdKm} onChange={(e) => setFund({ thresholdKm: Math.max(0, Number(e.target.value) || 0) })} />
        </label>
        <label className="field">
          <span>Übernommener Anteil der Reisekosten darüber</span>
          <select value={f.share} onChange={(e) => setFund({ share: Number(e.target.value) })}>
            {[0, 0.25, 0.5, 0.75, 1].map((x) => (
              <option key={x} value={x}>
                {x === 0 ? "aus" : `${x * 100} %`}
              </option>
            ))}
          </select>
        </label>
      </div>
      {f.share > 0 && est ? (
        <p className="small mt">
          {g.allocationDraft ? "Mit dem aktuellen Entwurf" : "In der laufenden Saison"} voraussichtlich <b>{est.clubs.length} Vereine</b>, zusammen <b>{eur(est.total)}</b>
          {est.clubs.length > 0 && (
            <>
              {" "}
              (am meisten: {est.clubs.slice(0, 3).map((c) => `${g.clubs[c.id].shortName} ${eur(c.subsidy)}`).join(", ")})
            </>
          )}
          .
        </p>
      ) : (
        <p className="small muted mt">Der Ausgleich ist ausgeschaltet.</p>
      )}
      {last?.travelFund && (
        <p className="small muted">
          Zuletzt {seasonLabel(last.season)}: {last.travelFund.clubs} Vereine, {eur(last.travelFund.total)}.
        </p>
      )}
    </div>
  );
}

const fundTip = (perKm: number) =>
  `Die Gesellschaft übernimmt für 1. Mannschaften einen Teil der Buskosten (${perKm} € je km) oberhalb der Schwelle, ausgezahlt am Saisonende aus der Liga-Rücklage. Bezuschusste Vereine nehmen weite Reisen weniger übel, ihre Regionalverbände werden zufriedener und ihr Etat profitiert. Das DFB-Präsidium sieht die Ausgaben kritisch: je 150.000 € ein Punkt Zufriedenheit weniger (höchstens 4 je Saison).`;
