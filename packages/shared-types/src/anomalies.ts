/**
 * Automatic anomaly evaluation (PRD FR-3.1) — pure, shared, and deterministic.
 *
 * Every incoming submission runs through these checks at ingestion time
 * (field-api) and again during audit replay. Flags are stored on
 * `agent_submissions.anomaly_flags`; they never block storage of evidence —
 * they route the submission to the right human attention path.
 *
 * Rules:
 *  OVER_VOTING           valid_votes + rejected_votes > accredited_voters
 *  ACCREDITATION_ANOMALY accredited_voters > registered_voters
 *  GEOFENCE_DRIFT        GPS distance from PU coordinates > 500 m (soft warn)
 *  PARTY_SUM_MISMATCH    Σ party_scores ≠ valid_votes
 */

import { ANOMALY_FLAGS, type AnomalyFlag } from './enums';
import { GEOFENCE_WARNING_METERS } from './constants';

export interface AnomalyInput {
  readonly accreditedVoters: number;
  readonly validVotes: number;
  readonly rejectedVotes: number;
  /** Registered voters on the PU register — enables the accreditation check. */
  readonly registeredVoters?: number | null;
  /** GPS distance from the PU's surveyed coordinates, metres. */
  readonly geofenceDistanceM?: number | null;
  /** Party breakdown — enables the party-sum check when provided. */
  readonly partyScores?: Readonly<Record<string, number>> | null;
}

export interface AnomalyResult {
  readonly flags: readonly AnomalyFlag[];
  readonly overVoting: boolean;
  readonly accreditationAnomaly: boolean;
  readonly geofenceWarning: boolean;
  readonly partySumMismatch: boolean;
  readonly geofenceThresholdM: number;
}

function sumPartyScores(scores: Readonly<Record<string, number>>): number {
  let total = 0;
  for (const value of Object.values(scores)) {
    if (!Number.isFinite(value)) {
      throw new TypeError('party score values must be finite numbers');
    }
    total += value;
  }
  return total;
}

/**
 * Evaluate all PRD FR-3.1 anomaly rules for one submission.
 * Returns flags in the canonical ANOMALY_FLAGS declaration order.
 */
export function evaluateAnomalies(input: AnomalyInput): AnomalyResult {
  const { accreditedVoters, validVotes, rejectedVotes } = input;

  for (const [name, value] of Object.entries({
    accreditedVoters,
    validVotes,
    rejectedVotes,
  })) {
    if (!Number.isInteger(value) || value < 0) {
      throw new RangeError(`${name} must be a non-negative integer`);
    }
  }

  const overVoting = validVotes + rejectedVotes > accreditedVoters;

  const registeredVoters = input.registeredVoters ?? null;
  const accreditationAnomaly =
    registeredVoters !== null && accreditedVoters > registeredVoters;

  const distance = input.geofenceDistanceM ?? null;
  const geofenceWarning =
    distance !== null && distance > GEOFENCE_WARNING_METERS;

  const partyScores = input.partyScores ?? null;
  const partySumMismatch =
    partyScores !== null &&
    Object.keys(partyScores).length > 0 &&
    sumPartyScores(partyScores) !== validVotes;

  const flags: AnomalyFlag[] = [];
  if (overVoting) flags.push('OVER_VOTING');
  if (accreditationAnomaly) flags.push('ACCREDITATION_ANOMALY');
  if (geofenceWarning) flags.push('GEOFENCE_DRIFT');
  if (partySumMismatch) flags.push('PARTY_SUM_MISMATCH');

  return {
    flags,
    overVoting,
    accreditationAnomaly,
    geofenceWarning,
    partySumMismatch,
    geofenceThresholdM: GEOFENCE_WARNING_METERS,
  };
}

/** True when at least one flag needs clerk attention. */
export function hasBlockingAnomaly(flags: readonly AnomalyFlag[]): boolean {
  return flags.some((flag) => flag !== 'GEOFENCE_DRIFT');
}

/** Guard against unknown flag strings arriving from DB/clients. */
export function isAnomalyFlag(value: unknown): value is AnomalyFlag {
  return (
    typeof value === 'string' && (ANOMALY_FLAGS as readonly string[]).includes(value)
  );
}
