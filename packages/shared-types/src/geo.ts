/**
 * Daura Zone (Katsina North Senatorial District) geographic reference data.
 *
 * INEC State Code: 20 (Katsina State).
 * LGA codes come from INEC's official Polling Unit Directory for Katsina State
 * (state/LGA two-digit suffix, alphabetical register order) cross-checked
 * against live IReV LGA identifiers — e.g. DAURA = 10, ZANGO = 34.
 *
 * ⚠ Spec discrepancy (tracked as OPEN DECISION D-1 in BUILD_TRACKER.md):
 * the PRD/TRD §6 examples use `20/08` for DAURA, but `08` is DANJA in INEC's
 * official register (DAURA = `10`). Production data MUST match INEC's register
 * for IReV reconciliation to work, so this package follows the official codes.
 *
 * The 12 LGAs and their federal constituencies are verified against the
 * Katsina North composition (INEC SD/058/KT): Daura, Zango, Mai'Adua, Mashi,
 * Mani, Ingawa, Bindawa, Sandamu, Dutsi, Kankia, Kusada, Baure.
 */

export const KATSINA_STATE_CODE = '20';

export const DAURA_ZONE = {
  senatorialCode: 'SD/058/KT',
  stateCode: KATSINA_STATE_CODE,
  name: 'KATSINA NORTH (DAURA ZONE)',
  shortName: 'DAURA ZONE',
  /** PRD §2 — collation centre: INEC Office Daura. */
  collationCentre: 'INEC OFFICE DAURA',
} as const;

export interface DauraLga {
  /** Full LGA code, e.g. `20/10`. */
  readonly code: string;
  /** Two-digit INEC LGA suffix, e.g. `10`. */
  readonly lgaCode: string;
  readonly name: string;
  readonly slug: string;
  readonly federalConstituency: string;
  /**
   * Approximate LGA centroid [lng, lat] (WGS84) used for seed GPS fixtures and
   * geofence baselines. Replace with surveyed PostGIS boundaries before the
   * Hard Code Freeze (tracked as M-1.1 in BUILD_TRACKER.md).
   */
  readonly approxCentroid: readonly [number, number];
}

export const DAURA_ZONE_LGAS: readonly DauraLga[] = [
  { code: '20/04', lgaCode: '04', name: 'BAURE', slug: 'baure', federalConstituency: 'ZANGO/BAURE', approxCentroid: [7.68, 12.88] },
  { code: '20/05', lgaCode: '05', name: 'BINDAWA', slug: 'bindawa', federalConstituency: 'BINDAWA/MANI', approxCentroid: [8.05, 12.7] },
  { code: '20/10', lgaCode: '10', name: 'DAURA', slug: 'daura', federalConstituency: 'DAURA/SANDAMU/MAIADUA', approxCentroid: [8.3163, 13.0359] },
  { code: '20/11', lgaCode: '11', name: 'DUTSI', slug: 'dutsi', federalConstituency: 'MASHI/DUTSI', approxCentroid: [7.9, 12.83] },
  { code: '20/15', lgaCode: '15', name: 'INGAWA', slug: 'ingawa', federalConstituency: 'INGAWA/KANKIA/KUSADA', approxCentroid: [8.05, 12.92] },
  { code: '20/20', lgaCode: '20', name: 'KANKIA', slug: 'kankia', federalConstituency: 'INGAWA/KANKIA/KUSADA', approxCentroid: [7.75, 12.6] },
  { code: '20/23', lgaCode: '23', name: 'KUSADA', slug: 'kusada', federalConstituency: 'INGAWA/KANKIA/KUSADA', approxCentroid: [7.95, 12.45] },
  { code: '20/24', lgaCode: '24', name: "MAI'ADUA", slug: 'maiadua', federalConstituency: 'DAURA/SANDAMU/MAIADUA', approxCentroid: [7.6, 13.2] },
  { code: '20/26', lgaCode: '26', name: 'MANI', slug: 'mani', federalConstituency: 'BINDAWA/MANI', approxCentroid: [7.45, 12.85] },
  { code: '20/27', lgaCode: '27', name: 'MASHI', slug: 'mashi', federalConstituency: 'MASHI/DUTSI', approxCentroid: [7.2, 12.95] },
  { code: '20/33', lgaCode: '33', name: 'SANDAMU', slug: 'sandamu', federalConstituency: 'DAURA/SANDAMU/MAIADUA', approxCentroid: [7.7, 12.95] },
  { code: '20/34', lgaCode: '34', name: 'ZANGO', slug: 'zango', federalConstituency: 'ZANGO/BAURE', approxCentroid: [7.88, 13.05] },
];

/** Fast lookup by full LGA code (`20/10`) or by two-digit suffix (`10`). */
export const LGA_BY_CODE: ReadonlyMap<string, DauraLga> = new Map(
  DAURA_ZONE_LGAS.flatMap((lga) => [
    [lga.code, lga] as const,
    [lga.lgaCode, lga] as const,
  ]),
);

export const DAURA_ZONE_LGA_CODES: readonly string[] = DAURA_ZONE_LGAS.map(
  (lga) => lga.code,
);

export function isDauraZoneLgaCode(code: string): boolean {
  return DAURA_ZONE_LGA_CODES.includes(code);
}

/** INEC register total: 12 LGAs (PRD §2). */
export const DAURA_ZONE_LGA_COUNT = 12;
/** PRD §2 — electoral wards (registration areas) across the zone. */
export const DAURA_ZONE_WARD_COUNT = 128;
/** PRD §2 — approximate PU count; exact 2027 count verified before DB freeze. */
export const DAURA_ZONE_PU_COUNT_MIN = 1980;
export const DAURA_ZONE_PU_COUNT_MAX = 1984;
