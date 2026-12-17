'use client';

/**
 * Interactive 12-LGA GeoJSON map (FR-5.1) — pure SVG rendering of the same
 * GeoJSON: Green/Amber/Red status fills, hover readout, LGA labels. No WebGL
 * worker (MapLibre's worker fails under the Next bundler), so it is crisp at
 * any wall-display size and fully offline.
 */
import { useMemo, useState } from 'react';
import type { FeatureCollection, Geometry, Position } from 'geojson';
import type { LgaMapState } from '@daura/shared-types';
// Static import: no fetch, SSR-safe, bundle-local.
import geojson from '@/lib/daura-lgas.json';

interface Props {
  lgas: LgaMapState[];
  /** Click-to-drill handler — fires with the INEC LGA code (e.g. `20/10`). */
  onSelect?: (lgaCode: string) => void;
  /** LGA highlighted with a bright selection stroke. */
  selected?: string | null;
}

const STATUS_FILL: Record<string, string> = {
  GREEN: '#10b981',
  AMBER: '#f59e0b',
  RED: '#ef4444',
};

const W = 960;
const H = 560;
const PAD = 36;

interface Projected {
  code: string;
  name: string;
  path: string;
  labelX: number;
  labelY: number;
  rings: [number, number][][]; // projected rings for centroid
}

export function LgaMap({ lgas, onSelect, selected }: Props) {
  const [hover, setHover] = useState<string | null>(null);

  const statusByCode = useMemo(() => {
    const map = new Map<string, LgaMapState>();
    for (const lga of lgas) map.set(lga.lga_code, lga);
    return map;
  }, [lgas]);

  const projected = useMemo(() => {
    const collection = geojson as FeatureCollection;
    // Fit the whole zone into the viewBox (equirectangular — zone is small).
    let minLon = Infinity;
    let minLat = Infinity;
    let maxLon = -Infinity;
    let maxLat = -Infinity;
    const visit = (node: unknown): void => {
      if (Array.isArray(node) && typeof node[0] === 'number') {
        const lon = Number(node[0]);
        const lat = Number(node[1]);
        minLon = Math.min(minLon, lon);
        maxLon = Math.max(maxLon, lon);
        minLat = Math.min(minLat, lat);
        maxLat = Math.max(maxLat, lat);
      } else if (Array.isArray(node)) {
        node.forEach(visit);
      }
    };
    for (const feature of collection.features) {
      if ('coordinates' in feature.geometry) visit(feature.geometry.coordinates);
    }

    const scale = Math.min(
      (W - PAD * 2) / (maxLon - minLon),
      (H - PAD * 2) / (maxLat - minLat),
    );
    const offsetX = (W - (maxLon - minLon) * scale) / 2;
    const offsetY = (H - (maxLat - minLat) * scale) / 2;
    const project = (lon: number, lat: number): [number, number] => [
      offsetX + (lon - minLon) * scale,
      offsetY + (maxLat - lat) * scale, // flip Y (north up)
    ];

    const ringsOf = (geometry: Geometry): [number, number][][] => {
      const projectRing = (ring: Position[]): [number, number][] =>
        ring.map((pos) => project(Number(pos[0]), Number(pos[1])));
      if (geometry.type === 'Polygon') {
        return geometry.coordinates.map(projectRing);
      }
      if (geometry.type === 'MultiPolygon') {
        return geometry.coordinates.flatMap((poly) => poly.map(projectRing));
      }
      return [];
    };

    return collection.features.map((feature) => {
      const props = (feature.properties ?? {}) as {
        lga_code?: string;
        lga_name?: string;
      };
      const rings = ringsOf(feature.geometry);
      const outer = rings.filter((_, index) => index === 0 || true);
      const d = outer
        .map(
          (ring) =>
            `M ${ring.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' L ')} Z`,
        )
        .join(' ');
      const all = rings.flat();
      const cx = all.reduce((sum, [x]) => sum + x, 0) / Math.max(1, all.length);
      const cy = all.reduce((sum, [, y]) => sum + y, 0) / Math.max(1, all.length);
      return {
        code: props.lga_code ?? '',
        name: props.lga_name ?? '',
        path: d,
        labelX: cx,
        labelY: cy,
        rings,
      } satisfies Projected;
    });
  }, []);

  return (
    <div className="relative h-full w-full overflow-hidden rounded-2xl border border-white/10 bg-[#0a1f33]">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-full w-full"
        role="img"
        aria-label="Daura Zone 12-LGA status map"
      >
        {/* subtle graticule */}
        {Array.from({ length: 9 }, (_, i) => (
          <line
            key={`v${i}`}
            x1={(W / 8) * i}
            y1={0}
            x2={(W / 8) * i}
            y2={H}
            stroke="#ffffff08"
          />
        ))}
        {Array.from({ length: 6 }, (_, i) => (
          <line
            key={`h${i}`}
            x1={0}
            y1={(H / 5) * i}
            x2={W}
            y2={(H / 5) * i}
            stroke="#ffffff08"
          />
        ))}

        {projected.map((feature) => {
          const lga = statusByCode.get(feature.code);
          const status = lga?.status ?? 'AMBER';
          const isHover = hover === feature.code;
          return (
            <g
              key={feature.code}
              onMouseEnter={() => setHover(feature.code)}
              onMouseLeave={() => setHover(null)}
              onClick={() => onSelect?.(feature.code)}
              style={{ cursor: onSelect ? 'pointer' : 'default' }}
            >
              <path
                d={feature.path}
                fill={STATUS_FILL[status] ?? '#334155'}
                fillOpacity={
                  selected === feature.code ? 1 : isHover ? 0.95 : 0.72
                }
                stroke={
                  selected === feature.code ? '#ffffff' : isHover ? '#e2e8f0' : '#e2e8f0'
                }
                strokeWidth={
                  selected === feature.code ? 3.5 : isHover ? 2.5 : 1.2
                }
              />
              <text
                x={feature.labelX}
                y={feature.labelY}
                textAnchor="middle"
                className="select-none"
                style={{
                  fill: '#0a1f33',
                  fontSize: 13,
                  fontWeight: 800,
                  paintOrder: 'stroke',
                  stroke: '#ffffffcc',
                  strokeWidth: 3,
                }}
              >
                {feature.name}
              </text>
            </g>
          );
        })}
      </svg>

      {/* drill-down affordance */}
      {onSelect && (
        <div className="pointer-events-none absolute right-3 bottom-2 rounded bg-[#0f2942]/85 px-2 py-1 text-[10px] font-bold tracking-wider text-white/55 uppercase">
          Click an LGA to drill down →
        </div>
      )}

      {/* hover readout */}
      {hover && statusByCode.has(hover) && (
        <div className="pointer-events-none absolute top-3 left-3 rounded-lg border border-white/20 bg-[#0f2942]/95 px-3 py-2 text-sm shadow-xl">
          {(() => {
            const lga = statusByCode.get(hover);
            if (!lga) return null;
            return (
              <>
                <p className="font-extrabold">
                  {lga.lga_name}{' '}
                  <span className="text-white/50">{lga.lga_code}</span>
                </p>
                <p className="text-xs text-white/60">
                  {lga.pUs_reporting}/{lga.pUs_total} PUs reporting ·{' '}
                  {lga.irev_pus} synced IReV
                </p>
                <p className="text-xs text-white/60">
                  PVT {lga.pvt_verified_votes.toLocaleString()} · IReV{' '}
                  {lga.irev_votes.toLocaleString()} · var{' '}
                  {lga.variance.toLocaleString()}
                </p>
              </>
            );
          })()}
        </div>
      )}
    </div>
  );
}
