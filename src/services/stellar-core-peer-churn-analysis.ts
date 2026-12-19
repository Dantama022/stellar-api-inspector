/**
 * Stellar Core Peer Connection Churn and Stability Analysis
 *
 * ISSUE-436: Add Stellar Core Peer Connection Churn and Stability Analysis
 *
 * Analyzes peer connection stability and connection churn across a sequence of
 * Stellar Core peer snapshots. Tracks which peers appear and disappear across
 * observation intervals, estimates connection duration from snapshot timestamps
 * where explicit duration fields are absent, and identifies peers with repeated
 * connection changes or unusually short-lived sessions.
 *
 * Safety contract:
 * - All inputs are caller-supplied; no live node connections are opened.
 * - No data is modified.
 * - Observations are attributed only to the supplied dataset.
 * - A peer missing from a single intermediate snapshot is not treated as a
 *   confirmed disconnection unless it is absent from every subsequent snapshot
 *   as well. The report distinguishes directly observed connection events from
 *   estimates derived from periodic snapshots.
 */

// ---------------------------------------------------------------------------
// Input types
// ---------------------------------------------------------------------------

/**
 * A single peer entry within a snapshot.
 * All fields beyond address are optional because availability varies across
 * Stellar Core versions and configuration.
 */
export interface PeerChurnEntry {
  /** IP address or hostname of the peer. */
  address: string;
  /** Port number, if available. */
  port?: number;
  /** Reported connection state from the source data. */
  state?: string;
  /** Node public key, if available. */
  nodeId?: string;
  /** Explicitly reported connection duration in seconds, if available. */
  connectionDurationSeconds?: number;
  /** Direction of the connection: inbound, outbound, or unknown. */
  direction?: 'inbound' | 'outbound' | 'unknown';
}

/**
 * A single point-in-time observation of the peer list.
 * The timestamp is used to compute inter-snapshot intervals.
 */
export interface PeerChurnSnapshot {
  /**
   * ISO-8601 string or Unix epoch seconds representing when this snapshot
   * was collected.
   */
  timestamp: string | number;
  /** Optional label for the data source (e.g. node hostname). */
  source?: string;
  /** Peer entries present in this snapshot. */
  peers: PeerChurnEntry[];
}

export interface PeerChurnAnalysisOptions {
  /**
   * Ordered (or unordered) sequence of peer snapshots.
   * The service sorts them by timestamp internally.
   */
  snapshots: PeerChurnSnapshot[];
  /**
   * Number of snapshot intervals a peer may be absent before it is recorded
   * as disconnected. Default: 1 (absence in one snapshot = disconnection).
   */
  absenceToleranceIntervals?: number;
  /**
   * Session duration threshold in seconds below which a session is flagged
   * as unusually short-lived. Default: 60.
   */
  shortSessionThresholdSeconds?: number;
  /**
   * Number of reconnections above which a peer is flagged as churning.
   * Default: 2.
   */
  churnReconnectThreshold?: number;
}

// ---------------------------------------------------------------------------
// Output types
// ---------------------------------------------------------------------------

export type ChurnFindingSeverity = 'info' | 'warning' | 'error';

export interface PeerSessionRecord {
  /** Peer address. */
  address: string;
  nodeId?: string;
  direction?: 'inbound' | 'outbound' | 'unknown';
  /**
   * ISO-8601 timestamp of the first snapshot where this peer appeared in this
   * session.
   */
  sessionStart: string;
  /**
   * ISO-8601 timestamp of the last snapshot where this peer was observed.
   * Absent means the peer was still present in the final snapshot.
   */
  sessionEnd?: string;
  /**
   * Session duration in seconds.
   * - When connectionDurationSeconds is reported by the source, that value is
   *   used directly (source: 'reported').
   * - Otherwise it is estimated from snapshot timestamps
   *   (source: 'estimated-from-snapshots').
   */
  durationSeconds?: number;
  durationSource: 'reported' | 'estimated-from-snapshots' | 'unknown';
  /** Whether the peer was still active in the most recent snapshot. */
  active: boolean;
}

export interface PeerChurnProfile {
  /** Peer address. */
  address: string;
  nodeId?: string;
  /** Total number of distinct sessions observed across the analysis window. */
  sessionCount: number;
  /** Number of reconnections (sessionCount - 1, minimum 0). */
  reconnectionCount: number;
  /** Whether this peer exceeds the churn reconnection threshold. */
  flaggedAsChurning: boolean;
  /** Whether any session for this peer was flagged as unusually short. */
  hasShortSession: boolean;
  /** All sessions observed for this peer. */
  sessions: PeerSessionRecord[];
}

export interface ChurnFinding {
  id: string;
  severity: ChurnFindingSeverity;
  category:
    | 'high-churn-peer'
    | 'short-lived-session'
    | 'unstable-peer-set'
    | 'insufficient-snapshots'
    | 'no-snapshots'
    | 'note';
  peerAddress?: string;
  title: string;
  description: string;
}

export interface PeerChurnAnalysisReport {
  generatedAt: string;
  snapshotsAnalyzed: number;
  observationWindowSeconds?: number;
  peers: PeerChurnProfile[];
  findings: ChurnFinding[];
  summary: {
    uniquePeersObserved: number;
    activePeers: number;
    totalSessionsObserved: number;
    churnPeerCount: number;
    shortSessionCount: number;
    warningCount: number;
    errorCount: number;
  };
  scope: {
    description: string;
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function toEpochSeconds(ts: string | number): number {
  if (typeof ts === 'number') return ts > 1e10 ? ts / 1000 : ts;
  return Date.parse(ts) / 1000;
}

function isoFromEpoch(epochSeconds: number): string {
  return new Date(epochSeconds * 1000).toISOString();
}

function normalizeState(raw: string | undefined): 'connected' | 'disconnected' | 'other' {
  if (!raw) return 'connected'; // presence in snapshot implies connected
  const s = raw.toLowerCase();
  if (
    s === 'connected' ||
    s === 'got_hello' ||
    s === 'authenticated' ||
    s === 'active'
  )
    return 'connected';
  if (s === 'disconnected' || s === 'closed' || s === 'close_pending') return 'disconnected';
  return 'other';
}

// ---------------------------------------------------------------------------
// Core analysis
// ---------------------------------------------------------------------------

export function runPeerChurnAnalysis(
  options: PeerChurnAnalysisOptions,
): PeerChurnAnalysisReport {
  const findings: ChurnFinding[] = [];
  const absenceTolerance = options.absenceToleranceIntervals ?? 1;
  const shortSessionThreshold = options.shortSessionThresholdSeconds ?? 60;
  const churnThreshold = options.churnReconnectThreshold ?? 2;

  const rawSnapshots = options.snapshots ?? [];

  if (rawSnapshots.length === 0) {
    findings.push({
      id: 'no-snapshots',
      severity: 'info',
      category: 'no-snapshots',
      title: 'No snapshots supplied',
      description:
        'No peer snapshots were provided. Supply at least two snapshots collected at different times to enable churn analysis.',
    });
    return buildReport(0, undefined, [], findings, 0, churnThreshold, shortSessionThreshold);
  }

  // Sort ascending by timestamp
  const snapshots = [...rawSnapshots].sort(
    (a, b) => toEpochSeconds(a.timestamp) - toEpochSeconds(b.timestamp),
  );

  if (snapshots.length < 2) {
    findings.push({
      id: 'insufficient-snapshots',
      severity: 'info',
      category: 'insufficient-snapshots',
      title: 'At least two snapshots are required for churn analysis',
      description: `Only ${snapshots.length} snapshot(s) were supplied. Churn analysis requires at least two snapshots taken at different times.`,
    });
    return buildReport(
      snapshots.length,
      undefined,
      [],
      findings,
      0,
      churnThreshold,
      shortSessionThreshold,
    );
  }

  const firstEpoch = toEpochSeconds(snapshots[0].timestamp);
  const lastEpoch = toEpochSeconds(snapshots[snapshots.length - 1].timestamp);
  const windowSeconds = lastEpoch - firstEpoch;

  // -------------------------------------------------------------------------
  // Build a per-address timeline: list of snapshot indices where peer is present
  // -------------------------------------------------------------------------
  // address -> { snapshotIndices: Set<number>, entries: Map<snapshotIndex, PeerChurnEntry> }
  interface AddressTimeline {
    snapshotIndices: Set<number>;
    entries: Map<number, PeerChurnEntry>;
  }
  const timelines = new Map<string, AddressTimeline>();

  for (let i = 0; i < snapshots.length; i++) {
    const snap = snapshots[i];
    for (const peer of snap.peers) {
      if (!peer.address) continue;
      const state = normalizeState(peer.state);
      // Only treat as present when state is connected or unknown
      if (state === 'disconnected') continue;

      if (!timelines.has(peer.address)) {
        timelines.set(peer.address, { snapshotIndices: new Set(), entries: new Map() });
      }
      const tl = timelines.get(peer.address)!;
      tl.snapshotIndices.add(i);
      tl.entries.set(i, peer);
    }
  }

  // -------------------------------------------------------------------------
  // Convert timelines to sessions using absence-tolerance logic
  // -------------------------------------------------------------------------
  const profiles: PeerChurnProfile[] = [];

  for (const [address, timeline] of timelines) {
    const indices = [...timeline.snapshotIndices].sort((a, b) => a - b);
    const sessions: PeerSessionRecord[] = [];
    let sessionStart: number | null = null;
    let lastSeenIdx: number | null = null;

    const closeSession = (endIdx: number, startIdx: number) => {
      const startEpoch = toEpochSeconds(snapshots[startIdx].timestamp);
      const endEpoch = toEpochSeconds(snapshots[endIdx].timestamp);
      const entry = timeline.entries.get(endIdx) ?? timeline.entries.get(startIdx);
      let durationSeconds: number | undefined;
      let durationSource: PeerSessionRecord['durationSource'] = 'unknown';

      if (entry?.connectionDurationSeconds !== undefined) {
        durationSeconds = entry.connectionDurationSeconds;
        durationSource = 'reported';
      } else if (endEpoch > startEpoch) {
        durationSeconds = endEpoch - startEpoch;
        durationSource = 'estimated-from-snapshots';
      }

      const isLast = endIdx === snapshots.length - 1 && timeline.snapshotIndices.has(endIdx);
      sessions.push({
        address,
        nodeId: entry?.nodeId,
        direction: entry?.direction,
        sessionStart: isoFromEpoch(startEpoch),
        sessionEnd: isLast ? undefined : isoFromEpoch(endEpoch),
        durationSeconds,
        durationSource,
        active: isLast,
      });
    };

    for (let k = 0; k < indices.length; k++) {
      const idx = indices[k];
      if (sessionStart === null) {
        sessionStart = idx;
        lastSeenIdx = idx;
      } else {
        // Gap between lastSeenIdx and idx
        const gap = idx - lastSeenIdx!;
        if (gap > absenceTolerance + 1) {
          // Close prior session, start a new one
          closeSession(lastSeenIdx!, sessionStart);
          sessionStart = idx;
        }
        lastSeenIdx = idx;
      }
    }
    // Close final session
    if (sessionStart !== null && lastSeenIdx !== null) {
      closeSession(lastSeenIdx, sessionStart);
    }

    const reconnectionCount = Math.max(0, sessions.length - 1);
    const flaggedAsChurning = reconnectionCount >= churnThreshold;
    const hasShortSession = sessions.some(
      (s) => s.durationSeconds !== undefined && s.durationSeconds < shortSessionThreshold,
    );

    const firstEntry = timeline.entries.get(indices[0]);
    profiles.push({
      address,
      nodeId: firstEntry?.nodeId,
      sessionCount: sessions.length,
      reconnectionCount,
      flaggedAsChurning,
      hasShortSession,
      sessions,
    });
  }

  // -------------------------------------------------------------------------
  // Generate findings
  // -------------------------------------------------------------------------
  const churningPeers = profiles.filter((p) => p.flaggedAsChurning);
  const shortSessionPeers = profiles.filter((p) => p.hasShortSession);

  for (const p of churningPeers) {
    findings.push({
      id: `high-churn-${p.address}`,
      severity: 'warning',
      category: 'high-churn-peer',
      peerAddress: p.address,
      title: `High connection churn for peer ${p.address}`,
      description: `Peer ${p.address} had ${p.reconnectionCount} reconnection(s) across the observation window (threshold: ${churnThreshold}). Frequent reconnections may indicate network instability, asymmetric routing, or peer configuration issues.`,
    });
  }

  for (const p of shortSessionPeers) {
    const shortSessions = p.sessions.filter(
      (s) => s.durationSeconds !== undefined && s.durationSeconds < shortSessionThreshold,
    );
    for (const s of shortSessions) {
      findings.push({
        id: `short-session-${p.address}-${s.sessionStart}`,
        severity: 'info',
        category: 'short-lived-session',
        peerAddress: p.address,
        title: `Short-lived session for peer ${p.address}`,
        description: `A session of approximately ${s.durationSeconds?.toFixed(0)}s was observed for peer ${p.address} (threshold: ${shortSessionThreshold}s). Duration source: ${s.durationSource}. Short sessions do not confirm a network-wide problem; the peer may have been legitimately replaced or the measurement may be an artifact of snapshot timing.`,
      });
    }
  }

  // Overall instability: >25% of observed peers churned
  if (profiles.length > 0 && churningPeers.length / profiles.length > 0.25) {
    findings.push({
      id: 'unstable-peer-set',
      severity: 'warning',
      category: 'unstable-peer-set',
      title: 'Elevated peer set instability',
      description: `${churningPeers.length} of ${profiles.length} observed peers (${((churningPeers.length / profiles.length) * 100).toFixed(0)}%) exceeded the churn threshold. This pattern may indicate broader connectivity instability for the observed node. These observations are limited to the supplied snapshot data.`,
    });
  }

  return buildReport(
    snapshots.length,
    windowSeconds,
    profiles,
    findings,
    0,
    churnThreshold,
    shortSessionThreshold,
  );
}

function buildReport(
  snapshotsAnalyzed: number,
  observationWindowSeconds: number | undefined,
  profiles: PeerChurnProfile[],
  findings: ChurnFinding[],
  _reserved: number,
  _churnThreshold: number,
  _shortThreshold: number,
): PeerChurnAnalysisReport {
  const activePeers = profiles.filter((p) => p.sessions.some((s) => s.active)).length;
  const totalSessions = profiles.reduce((sum, p) => sum + p.sessionCount, 0);
  const churnCount = profiles.filter((p) => p.flaggedAsChurning).length;
  const shortCount = profiles.filter((p) => p.hasShortSession).length;

  return {
    generatedAt: new Date().toISOString(),
    snapshotsAnalyzed,
    observationWindowSeconds,
    peers: profiles,
    findings,
    summary: {
      uniquePeersObserved: profiles.length,
      activePeers,
      totalSessionsObserved: totalSessions,
      churnPeerCount: churnCount,
      shortSessionCount: shortCount,
      warningCount: findings.filter((f) => f.severity === 'warning').length,
      errorCount: findings.filter((f) => f.severity === 'error').length,
    },
    scope: {
      description:
        'This analysis operates on caller-supplied peer snapshots only. It never connects to a live Stellar Core node. Session boundaries are inferred from snapshot timestamps and presence/absence patterns; they may not correspond to exact connection and disconnection events unless the data source provides reliable connection-state events. A peer missing from a single snapshot within the tolerance window is not recorded as disconnected. Duration estimates derived from snapshot timing are marked as "estimated-from-snapshots" to distinguish them from values reported directly by the node.',
    },
  };
}
