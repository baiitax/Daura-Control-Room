/**
 * INEC polling-unit code validators.
 *
 * INEC's 4-part alphanumeric PU code: State/LGA/Ward/PU — e.g. `20/08/01/001`
 * (Katsina State / LGA 08 / Ward 01 / PU 001). The canonical validation regex
 * required by the spec is `^20/\d{2}/\d{2}/\d{3}$`.
 */

import { DAURA_ZONE_LGA_CODES, KATSINA_STATE_CODE } from './geo';

/** Full PU code: `20/XX/XX/XXX`. */
export const PU_CODE_REGEX = /^20\/\d{2}\/\d{2}\/\d{3}$/;
/** Ward (registration area) code: `20/XX/XX`. */
export const WARD_CODE_REGEX = /^20\/\d{2}\/\d{2}$/;
/** LGA code: `20/XX`. */
export const LGA_CODE_REGEX = /^20\/\d{2}$/;
/** State code segment only. */
export const STATE_CODE_REGEX = /^20$/;

export function isValidPuCode(value: unknown): value is string {
  return typeof value === 'string' && PU_CODE_REGEX.test(value);
}

export function isValidWardCode(value: unknown): value is string {
  return typeof value === 'string' && WARD_CODE_REGEX.test(value);
}

export function isValidLgaCode(value: unknown): value is string {
  return typeof value === 'string' && LGA_CODE_REGEX.test(value);
}

export interface ParsedPuCode {
  readonly stateCode: string;
  readonly lgaCode: string;
  readonly wardCode: string;
  readonly puNumber: string;
  /** Full LGA code, e.g. `20/10`. */
  readonly lgaCodeFull: string;
  /** Full ward code, e.g. `20/10/01`. */
  readonly wardCodeFull: string;
}

/** Parse a PU code into its four INEC components, or `null` if malformed. */
export function parsePuCode(value: unknown): ParsedPuCode | null {
  if (!isValidPuCode(value)) return null;
  const segments = value.split('/');
  const stateCode = segments[0];
  const lgaCode = segments[1];
  const wardCode = segments[2];
  const puNumber = segments[3];
  if (
    stateCode === undefined ||
    lgaCode === undefined ||
    wardCode === undefined ||
    puNumber === undefined
  ) {
    return null;
  }
  return {
    stateCode,
    lgaCode,
    wardCode,
    puNumber,
    lgaCodeFull: `${stateCode}/${lgaCode}`,
    wardCodeFull: `${stateCode}/${lgaCode}/${wardCode}`,
  };
}

/** Build a canonical PU code from its numeric segments. */
export function buildPuCode(
  lgaCode: string,
  wardCode: string,
  puNumber: string | number,
): string {
  const pu =
    typeof puNumber === 'number' ? String(puNumber).padStart(3, '0') : puNumber;
  const lga = lgaCode.length === 2 ? `${KATSINA_STATE_CODE}/${lgaCode}` : lgaCode;
  const ward =
    wardCode.length === 2 ? `${lga}/${wardCode}` : wardCode;
  return `${ward}/${pu}`;
}

/**
 * True when the PU belongs to one of the 12 Daura Zone LGAs
 * (the system's exclusive scope — PRD §2).
 */
export function isDauraZonePuCode(value: unknown): value is string {
  const parsed = parsePuCode(value);
  if (parsed === null) return false;
  return DAURA_ZONE_LGA_CODES.includes(parsed.lgaCodeFull);
}

/** Parent ward code of a PU (`20/10/01/004` → `20/10/01`). */
export function wardCodeOfPu(value: unknown): string | null {
  return parsePuCode(value)?.wardCodeFull ?? null;
}

/** Parent LGA code of a PU (`20/10/01/004` → `20/10`). */
export function lgaCodeOfPu(value: unknown): string | null {
  return parsePuCode(value)?.lgaCodeFull ?? null;
}

/** Parent LGA code of a ward (`20/10/01` → `20/10`). */
export function lgaCodeOfWard(value: unknown): string | null {
  if (!isValidWardCode(value)) return null;
  const segments = value.split('/');
  const stateCode = segments[0];
  const lgaCode = segments[1];
  if (stateCode === undefined || lgaCode === undefined) return null;
  return `${stateCode}/${lgaCode}`;
}

/** True when two PU codes identify the same polling unit. */
export function isSamePu(a: unknown, b: unknown): boolean {
  return isValidPuCode(a) && a === b;
}

/**
 * WebSocket room names (TRD §3.1): `zone:daura`, `lga:20-10`, `ward:20-10-01`.
 * Slashes are replaced with dashes so room strings stay URL/token safe.
 */
export function zoneRoom(): string {
  return 'zone:daura';
}

export function lgaRoom(lgaCode: string): string {
  const normalized = lgaCode.includes('/')
    ? lgaCode
    : `${KATSINA_STATE_CODE}/${lgaCode}`;
  return `lga:${normalized.replace(/\//g, '-')}`;
}

export function wardRoom(wardCode: string): string {
  return `ward:${wardCode.replace(/\//g, '-')}`;
}
