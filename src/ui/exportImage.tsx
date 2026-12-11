// Staffeleinteilung als Bild („Pressemitteilung“): Karte links, Staffellisten rechts, als PNG.
import { useState } from "react";
import { seasonLabel } from "../../config/rules";
import { metricsFor } from "../../engine/game";
import type { Allocation, AllocationMetrics, GameState } from "../../engine/types";
import { Modal } from "./components";
import { fmt, GROUP_HEX } from "./format";
import { hull, landPaths, MAP_H, MAP_W, project } from "./MapView";

const IW = 1600;
const IH = 1000;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function allocationSvg(g: GameState, season: number, allocation: Allocation, m: Pick<AllocationMetrics, "totalKm" | "avgKmPerClub" | "derbiesKept" | "derbiesSplit">): string {
  const groupIds = Object.keys(allocation.groups);
  const font = "font-family=\"Segoe UI, Helvetica, Arial, sans-serif\"";
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${IW}" height="${IH}" viewBox="0 0 ${IW} ${IH}" ${font}>`);
  out.push(`<rect width="${IW}" height="${IH}" fill="#f6f8fb"/>`);
  out.push(`<rect width="${IW}" height="74" fill="#132238"/>`);
  out.push(`<text x="32" y="47" font-size="30" font-weight="700" fill="#fff">Regionalliga ${esc(seasonLabel(season))} – Staffeleinteilung</text>`);
  out.push(`<text x="${IW - 32}" y="45" font-size="17" fill="#c9d4e3" text-anchor="end">Regionalliga-Gesellschaft · Kompassmodell</text>`);
  // Karte
  const scale = (IH - 74 - 70) / MAP_H;
  const mx = 24;
  const my = 84;
  out.push(`<g transform="translate(${mx},${my}) scale(${scale})">`);
  out.push(`<rect width="${MAP_W}" height="${MAP_H}" fill="#e4ecf4" rx="6"/>`);
  for (const p of landPaths) out.push(`<path d="${p.d}" fill="${p.home ? "#ffffff" : "#eef1f4"}" stroke="${p.home ? "#9aa7b8" : "#d3d9e1"}" stroke-width="1"/>`);
  for (const gid of groupIds) {
    const pts = hull(allocation.groups[gid].filter((id) => g.clubs[id]).map((id) => project(g.clubs[id].lon, g.clubs[id].lat)));
    const col = GROUP_HEX[gid] ?? "#888";
    if (pts.length > 2) out.push(`<polygon points="${pts.map((p) => p.join(",")).join(" ")}" fill="${col}" fill-opacity="0.1" stroke="${col}" stroke-opacity="0.6" stroke-width="1.4" stroke-dasharray="4 3"/>`);
  }
  for (const gid of groupIds)
    for (const id of allocation.groups[gid]) {
      const c = g.clubs[id];
      if (!c) continue;
      const [x, y] = project(c.lon, c.lat);
      const col = GROUP_HEX[gid] ?? "#888";
      out.push(
        c.isReserve
          ? `<rect x="${x - 4}" y="${y - 4}" width="8" height="8" transform="rotate(45 ${x} ${y})" fill="${col}" stroke="#fff" stroke-width="1.2"/>`
          : `<circle cx="${x}" cy="${y}" r="5" fill="${col}" stroke="#fff" stroke-width="1.4"/>`,
      );
    }
  out.push(`</g>`);
  // Staffellisten
  const lx = mx + MAP_W * scale + 28;
  const cols = 2;
  const rows = Math.ceil(groupIds.length / cols);
  const gap = 18;
  const bw = (IW - lx - 24 - gap * (cols - 1)) / cols;
  const bh = (IH - my - 70 - gap * (rows - 1)) / rows;
  groupIds.forEach((gid, i) => {
    const x = lx + (i % cols) * (bw + gap);
    const y = my + Math.floor(i / cols) * (bh + gap);
    const col = GROUP_HEX[gid] ?? "#888";
    const list = allocation.groups[gid]
      .filter((id) => g.clubs[id])
      .map((id) => g.clubs[id])
      .sort((a, b) => a.shortName.localeCompare(b.shortName, "de"));
    out.push(`<rect x="${x}" y="${y}" width="${bw}" height="${bh}" rx="8" fill="#fff" stroke="#d8dee8"/>`);
    out.push(`<rect x="${x}" y="${y}" width="${bw}" height="40" rx="8" fill="${col}"/><rect x="${x}" y="${y + 30}" width="${bw}" height="10" fill="${col}"/>`);
    out.push(`<text x="${x + 14}" y="${y + 27}" font-size="20" font-weight="700" fill="#fff">Staffel ${esc(gid)}</text>`);
    const avg = m.avgKmPerClub[gid];
    if (avg !== undefined) out.push(`<text x="${x + bw - 14}" y="${y + 26}" font-size="14" fill="#fff" text-anchor="end">Ø ${fmt(avg)} km je Verein</text>`);
    const perCol = Math.ceil(list.length / 2);
    const lineH = Math.min(34, (bh - 60) / Math.max(1, perCol));
    const fs = Math.min(19, lineH * 0.62);
    list.forEach((c, j) => {
      const cx = x + 14 + Math.floor(j / perCol) * (bw / 2);
      const cy = y + 40 + 12 + lineH * ((j % perCol) + 0.75);
      out.push(`<text x="${cx}" y="${cy}" font-size="${fs}" fill="#1d2b3d">${esc(c.shortName)}${c.isReserve ? ` <tspan fill="#8892a0">◆</tspan>` : ""}</text>`);
    });
  });
  // Fußzeile
  const fy = IH - 28;
  out.push(
    `<text x="32" y="${fy}" font-size="17" fill="#1d2b3d"><tspan font-weight="700">${fmt(m.totalKm)} Reise-km</tspan> gesamt · ${m.derbiesKept} Derbys erhalten, ${m.derbiesSplit} getrennt · ◆ = Zweitvertretung</text>`,
  );
  out.push(`<text x="${IW - 32}" y="${fy}" font-size="14" fill="#8892a0" text-anchor="end">KOMPASS – Der Staffelplaner</text>`);
  out.push(`</svg>`);
  return out.join("");
}

export async function svgToPng(svg: string): Promise<string> {
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await img.decode();
  const canvas = document.createElement("canvas");
  canvas.width = IW;
  canvas.height = IH;
  canvas.getContext("2d")!.drawImage(img, 0, 0);
  return canvas.toDataURL("image/png");
}

/** Knopf „Als Bild“: erzeugt das PNG und zeigt es in einem Dialog zum Speichern */
export function ExportImageButton({
  g,
  season,
  allocation,
  metrics,
  label = "Als Bild",
}: {
  g: GameState;
  season: number;
  allocation: Allocation;
  /** fehlt = aus der Einteilung berechnen */
  metrics?: Pick<AllocationMetrics, "totalKm" | "avgKmPerClub" | "derbiesKept" | "derbiesSplit">;
  label?: string;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const name = `Staffeleinteilung-${seasonLabel(season).replace("/", "-")}.png`;
  const open = async () => {
    setErr(null);
    try {
      setUrl(await svgToPng(allocationSvg(g, season, allocation, metrics ?? metricsFor(g, allocation))));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <>
      <button className="btn" onClick={open} title="Karte und Staffellisten als Bild – zum Teilen">
        🖼 {label}
      </button>
      {(url || err) && (
        <Modal
          onClose={() => {
            setUrl(null);
            setErr(null);
          }}
        >
          <h3>Staffeleinteilung {seasonLabel(season)}</h3>
          {err ? (
            <p className="neg">Das Bild konnte nicht erzeugt werden: {err}</p>
          ) : (
            <>
              <img src={url!} alt={`Staffeleinteilung ${seasonLabel(season)}`} style={{ width: "100%", height: "auto", border: "1px solid var(--line, #d8dee8)", borderRadius: 6 }} />
              <p className="small muted">Auf dem Handy: Bild lange drücken, um es zu speichern oder zu teilen.</p>
              <div className="row" style={{ gap: 8, justifyContent: "flex-end" }}>
                <a className="btn" href={url!} download={name}>
                  Herunterladen
                </a>
                <button
                  className="btn"
                  onClick={() => {
                    setUrl(null);
                  }}
                >
                  Schließen
                </button>
              </div>
            </>
          )}
        </Modal>
      )}
    </>
  );
}
