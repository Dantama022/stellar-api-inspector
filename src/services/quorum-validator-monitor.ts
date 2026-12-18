/**
 * ISSUE-307: Stellar Core Consensus Quorum Availability and Validator Participation Monitor
 *
 * Evaluates validator participation and quorum availability from supplied quorum set
 * configurations and observation snapshots. Read-only; nothing is submitted or modified.
 */

export type QuorumMonitorStatus = 'ok' | 'warning' | 'degraded' | 'inconclusive';

/** A single validator entry as it appears in a quorum set. */
export interface QuorumSetValidator {
  publicKey: string;
  /** Human-readable alias, if supplied. */
  alias?: string;
}

/** A quorum slice — either a flat list of validators or nested quorum sets. */
export interface QuorumSlice {
  threshold: number;
  validators: QuorumSetValidator[];
  innerSets?: QuorumSlice[];
}

/** Observation window entry for a single validator. */
export interface ValidatorObservation {
  publicKey: string;
  /** Number of consensus rounds the validator was observed participating in. */
  observedRounds: number;
  /** Total rounds in the observation window. */
  totalRounds: number;
  /** Whether the validator was seen at all in the window. */
  observed: boolean;
  alias?: string;
}

/** Participation summary for one validator. */
export interface ValidatorParticipationEntry {
  publicKey: string;
  alias?: string;
  /** Participation rate 0–1, or null when unknown. */
  participationRate: number | null;
  status: 'active' | 'inactive' | 'unobserved' | 'unknown';
  finding?: string;
}

/** Availability assessment for one quorum slice. */
export interface SliceAvailabilityEntry {
  threshold: number;
  totalValidators: number;
  activeValidators: number;
  /** True when the slice has at least `threshold` active validators. */
  thresholdMet: boolean;
  concern?: string;
}

export interface QuorumValidatorMonitorReport {
  status: QuorumMonitorStatus;
  observationWindowRounds: number | null;
  validators: ValidatorParticipationEntry[];
  slices: SliceAvailabilityEntry[];
  findings: string[];
  limitations: string[];
  readOnly: true;
}

const LIMITATIONS: string[] = [
  'Observed validator activity is not equivalent to consensus voting behavior; a validator absent from the observation window must not be classified as malicious or permanently unavailable.',
  'Quorum intersection and static quorum set structural correctness are not evaluated by this monitor.',
  'Participation rates are computed solely from the supplied observation snapshot and may not reflect current network conditions.',
  'Inner quorum sets are flattened for slice availability analysis; hierarchical threshold logic is not recursively applied.',
];

function fail(message: string): QuorumValidatorMonitorReport {
  return {
    status: 'inconclusive',
    observationWindowRounds: null,
    validators: [],
    slices: [],
    findings: [message],
    limitations: LIMITATIONS,
    readOnly: true,
  };
}

function collectSliceValidatorKeys(slice: QuorumSlice): string[] {
  const keys = slice.validators.map((v) => v.publicKey);
  for (const inner of slice.innerSets ?? []) {
    keys.push(...collectSliceValidatorKeys(inner));
  }
  return keys;
}

function computeParticipation(
  obs: ValidatorObservation,
): ValidatorParticipationEntry {
  const rate =
    obs.totalRounds > 0 ? obs.observedRounds / obs.totalRounds : null;

  let status: ValidatorParticipationEntry['status'];
  let finding: string | undefined;

  if (!obs.observed) {
    status = 'unobserved';
    finding = `Validator ${obs.publicKey}${obs.alias ? ` (${obs.alias})` : ''} was not observed in any round of the monitoring window.`;
  } else if (rate !== null && rate < 0.5) {
    status = 'inactive';
    finding = `Validator ${obs.publicKey}${obs.alias ? ` (${obs.alias})` : ''} was observed in only ${(rate * 100).toFixed(1)}% of rounds — participation below 50%.`;
  } else if (rate !== null) {
    status = 'active';
  } else {
    status = 'unknown';
  }

  return {
    publicKey: obs.publicKey,
    alias: obs.alias,
    participationRate: rate,
    status,
    finding,
  };
}

function assessSlice(
  slice: QuorumSlice,
  participationMap: Map<string, ValidatorParticipationEntry>,
): SliceAvailabilityEntry {
  const allKeys = collectSliceValidatorKeys(slice);
  const activeCount = allKeys.filter((k) => {
    const entry = participationMap.get(k);
    return entry?.status === 'active';
  }).length;

  const thresholdMet = activeCount >= slice.threshold;
  let concern: string | undefined;
  if (!thresholdMet) {
    concern = `Slice requires ${slice.threshold} of ${allKeys.length} validator(s) but only ${activeCount} appear active in the observation window.`;
  } else if (activeCount - slice.threshold < 1) {
    concern = `Slice has no spare capacity: exactly ${activeCount} active of ${slice.threshold} required.`;
  }

  return {
    threshold: slice.threshold,
    totalValidators: allKeys.length,
    activeValidators: activeCount,
    thresholdMet,
    concern,
  };
}

export interface MonitorInput {
  /** Quorum slice definitions from the node's quorum set configuration. */
  quorumSlices: QuorumSlice[];
  /** Observation window data for each validator. */
  observations: ValidatorObservation[];
}

export function monitorQuorumValidators(input: MonitorInput): QuorumValidatorMonitorReport {
  const { quorumSlices, observations } = input;

  if (!quorumSlices || quorumSlices.length === 0) {
    return fail('No quorum slices supplied; provide at least one quorum set slice to evaluate.');
  }
  if (!observations || observations.length === 0) {
    return fail('No validator observations supplied; provide an observation snapshot to evaluate participation.');
  }

  const totalRoundValues = observations.map((o) => o.totalRounds).filter((r) => r > 0);
  const observationWindowRounds =
    totalRoundValues.length > 0 ? Math.max(...totalRoundValues) : null;

  const findings: string[] = [];
  const participationEntries: ValidatorParticipationEntry[] = [];
  const participationMap = new Map<string, ValidatorParticipationEntry>();

  for (const obs of observations) {
    const entry = computeParticipation(obs);
    participationEntries.push(entry);
    participationMap.set(obs.publicKey, entry);
    if (entry.finding) findings.push(entry.finding);
  }

  // Identify configured validators missing from the observation window entirely
  const observedKeys = new Set(observations.map((o) => o.publicKey));
  for (const slice of quorumSlices) {
    for (const key of collectSliceValidatorKeys(slice)) {
      if (!observedKeys.has(key)) {
        const ghost: ValidatorParticipationEntry = {
          publicKey: key,
          participationRate: null,
          status: 'unknown',
          finding: `Validator ${key} is in a configured quorum slice but was not included in the observation snapshot.`,
        };
        participationEntries.push(ghost);
        participationMap.set(key, ghost);
        findings.push(ghost.finding!);
      }
    }
  }

  const sliceEntries = quorumSlices.map((s) => assessSlice(s, participationMap));
  for (const se of sliceEntries) {
    if (se.concern) findings.push(se.concern);
  }

  const anySliceBelowThreshold = sliceEntries.some((s) => !s.thresholdMet);
  const anyInactive = participationEntries.some(
    (p) => p.status === 'inactive' || p.status === 'unobserved',
  );
  const anyUnknown = participationEntries.some((p) => p.status === 'unknown');

  let status: QuorumMonitorStatus;
  if (anySliceBelowThreshold) {
    status = 'degraded';
  } else if (anyInactive || anyUnknown) {
    status = 'warning';
  } else if (observationWindowRounds === null) {
    status = 'inconclusive';
  } else {
    status = 'ok';
  }

  if (findings.length === 0) {
    findings.push(
      `All ${participationEntries.length} observed validator(s) appear active and all quorum slices meet their thresholds within the observation window.`,
    );
  }

  return {
    status,
    observationWindowRounds,
    validators: participationEntries,
    slices: sliceEntries,
    findings,
    limitations: LIMITATIONS,
    readOnly: true,
  };
}
