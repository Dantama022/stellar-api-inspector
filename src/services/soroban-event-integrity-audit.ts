/**
 * Soroban RPC Event Response Integrity and Cursor Continuity Audit
 *
 * ISSUE-430: Add Soroban RPC Event Response Integrity and Cursor Continuity Audit
 *
 * Validates the completeness and consistency of paginated event query results
 * returned by the Soroban RPC getEvents method.
 *
 * Safety contract:
 * - All inputs are caller-supplied; no live RPC connections are opened.
 * - No data is modified.
 * - The service does not assume that every missing ledger sequence represents
 *   missing events — a ledger may legitimately contain no matching events.
 * - Confirmed response inconsistencies are distinguished from conditions
 *   that require further investigation.
 */

// ---------------------------------------------------------------------------
// Input types
// ---------------------------------------------------------------------------

/**
 * A single event record as returned by getEvents.
 * Fields map directly to Soroban RPC getEvents response event objects.
 * All fields are optional except id; absent fields are skipped in validation.
 */
export interface SorobanEventRecord {
  /** Pagination cursor for this event (required for cursor continuity checks). */
  id: string;
  /** Ledger sequence this event was emitted in. */
  ledger?: number;
  /** ISO-8601 ledger close time. */
  ledgerClosedAt?: string;
  /** Contract ID that emitted the event (C... address). */
  contractId?: string;
  /** Event type: "contract", "system", or "diagnostic". */
  type?: string;
  /** XDR-encoded event topics. */
  topic?: string[];
  /** XDR-encoded event value. */
  value?: string;
  /** Whether this was a failed contract invocation event. */
  inSuccessfulContractCall?: boolean;
  /** Transaction hash that produced this event. */
  txHash?: string;
}

/**
 * A single page of getEvents results as supplied by the caller.
 * Reflects the structure of the Soroban RPC getEvents response.
 */
export interface SorobanEventPage {
  /**
   * The event records on this page.
   * May be an empty array when no events match the filter in the queried range.
   */
  events: SorobanEventRecord[];
  /**
   * The cursor returned by the RPC for the next page (latestLedger or cursor
   * depending on whether more results exist).
   */
  cursor?: string;
  /**
   * The latest ledger sequence known to the RPC at the time of this response.
   */
  latestLedger?: number;
  /** Free-form label for display (e.g. "page 1", query parameters). */
  label?: string;
}

// ---------------------------------------------------------------------------
// Output types
// ---------------------------------------------------------------------------

export type EventAuditFindingSeverity = 'error' | 'warning' | 'info';

export interface EventAuditFinding {
  id: string;
  severity: EventAuditFindingSeverity;
  category:
    | 'duplicate-event'
    | 'cursor-discontinuity'
    | 'cursor-regression'
    | 'ledger-gap'
    | 'out-of-order'
    | 'missing-field'
    | 'latest-ledger-regression'
    | 'empty-page'
    | 'note';
  title: string;
  description: string;
  affectedEventIds?: string[];
  affectedPageLabels?: string[];
}

export interface CursorAnalysis {
  /** Total distinct cursors observed across all pages. */
  totalCursors: number;
  /** Number of duplicate cursor values found. */
  duplicateCursors: number;
  /** Duplicate cursor IDs. */
  duplicateCursorIds: string[];
  /** Whether all cursors are strictly monotonically increasing as strings. */
  monotonicallyIncreasing: boolean;
  /** Pairs of adjacent events where cursor ordering is non-monotonic. */
  nonMonotonicPairs: Array<{ prevId: string; nextId: string }>;
}

export interface PageBoundaryAnalysis {
  /** Number of pages inspected. */
  pageCount: number;
  /** Pages where the cursor from page N overlaps or regresses relative to page N+1. */
  cursorRegressions: Array<{
    pageLabel: string;
    nextPageLabel: string;
    pageCursor: string;
    nextPageFirstEventId: string;
  }>;
  /** Pages where latestLedger decreased relative to the previous page. */
  latestLedgerRegressions: Array<{
    pageLabel: string;
    nextPageLabel: string;
    thisLatestLedger: number;
    nextLatestLedger: number;
  }>;
}

export interface LedgerSequenceAnalysis {
  /** Minimum ledger sequence observed across all events. */
  minLedger?: number;
  /** Maximum ledger sequence observed. */
  maxLedger?: number;
  /** Ledger sequences present in the events. */
  observedLedgers: number[];
  /**
   * Gaps in the ledger sequence range.
   * These are NOT necessarily missing events — a ledger may legitimately
   * contain no matching events.
   */
  ledgerGaps: number[];
  /** Whether the event set has events from ledgers outside the queried range. */
  outOfRangeEvents: number[];
}

export interface SorobanEventIntegrityReport {
  generatedAt: string;
  pagesInspected: number;
  totalEventsInspected: number;
  cursorAnalysis: CursorAnalysis;
  pageBoundaryAnalysis: PageBoundaryAnalysis;
  ledgerSequenceAnalysis: LedgerSequenceAnalysis;
  findings: EventAuditFinding[];
  summary: {
    duplicateEvents: number;
    cursorIssues: number;
    ledgerGaps: number;
    outOfOrderEvents: number;
    errorCount: number;
    warningCount: number;
  };
  scope: { description: string };
}

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

export interface SorobanEventIntegrityAuditOptions {
  /**
   * One or more pages of getEvents results, in the order they were received.
   * A single page is accepted for intra-page validation.
   */
  pages: SorobanEventPage[];

  /**
   * The start ledger of the queried range (inclusive), if known.
   * Used to flag events returned outside the requested range.
   */
  startLedger?: number;

  /**
   * The end ledger of the queried range (inclusive), if known.
   */
  endLedger?: number;

  /**
   * When true, treat ledger sequence gaps as findings.
   * Default: false (gaps are reported as informational notes only, since
   * a ledger may legitimately contain no matching events).
   */
  flagLedgerGaps?: boolean;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Compares two event cursor IDs using lexicographic ordering.
 * Soroban RPC cursors follow the format "<ledger>-<tx_index>-<event_index>-<operation_index>",
 * which sorts correctly as a numeric sequence when zero-padded, but the
 * RPC does not mandate zero-padding. We perform segment-aware comparison.
 */
function compareCursorIds(a: string, b: string): number {
  const partsA = a.split('-').map(Number);
  const partsB = b.split('-').map(Number);
  for (let i = 0; i < Math.max(partsA.length, partsB.length); i++) {
    const pa = partsA[i] ?? 0;
    const pb = partsB[i] ?? 0;
    if (pa !== pb) return pa - pb;
  }
  return 0;
}

function isValidCursorFormat(id: string): boolean {
  // Expect at least one numeric segment separated by dashes
  return /^\d+(-\d+)*$/.test(id);
}

// ---------------------------------------------------------------------------
// Core audit
// ---------------------------------------------------------------------------

export function runSorobanEventIntegrityAudit(
  options: SorobanEventIntegrityAuditOptions,
): SorobanEventIntegrityReport {
  const findings: EventAuditFinding[] = [];
  const { pages, startLedger, endLedger, flagLedgerGaps = false } = options;

  if (!pages || pages.length === 0) {
    findings.push({
      id: 'no-pages',
      severity: 'info',
      category: 'note',
      title: 'No event pages supplied',
      description:
        'No getEvents response pages were provided. Supply at least one page of results to run the integrity audit.',
    });
    return buildEmptyReport(findings);
  }

  // Flatten all events, preserving page membership for cross-page analysis
  const allEvents: Array<SorobanEventRecord & { _pageLabel: string }> = [];
  for (const page of pages) {
    const label = page.label ?? `unlabeled-page`;
    for (const ev of page.events ?? []) {
      allEvents.push({ ...ev, _pageLabel: label });
    }
  }

  // -------------------------------------------------------------------------
  // 1. Duplicate event IDs
  // -------------------------------------------------------------------------
  const idCount = new Map<string, number>();
  for (const ev of allEvents) {
    idCount.set(ev.id, (idCount.get(ev.id) ?? 0) + 1);
  }
  const duplicateIds = [...idCount.entries()].filter(([, c]) => c > 1).map(([id]) => id);
  if (duplicateIds.length > 0) {
    findings.push({
      id: 'duplicate-event-ids',
      severity: 'error',
      category: 'duplicate-event',
      title: `${duplicateIds.length} duplicate event ID(s) detected`,
      description:
        `The same event ID appeared more than once across the supplied pages. ` +
        `Duplicate IDs: ${duplicateIds.slice(0, 5).join(', ')}${duplicateIds.length > 5 ? ` … and ${duplicateIds.length - 5} more` : ''}. ` +
        `Duplicate records may indicate overlapping pagination windows or a repeated query without advancing the cursor.`,
      affectedEventIds: duplicateIds,
    });
  }

  // -------------------------------------------------------------------------
  // 2. Cursor format validation
  // -------------------------------------------------------------------------
  const malformedCursors = allEvents.filter((ev) => ev.id && !isValidCursorFormat(ev.id));
  if (malformedCursors.length > 0) {
    findings.push({
      id: 'malformed-cursor-ids',
      severity: 'warning',
      category: 'missing-field',
      title: `${malformedCursors.length} event ID(s) do not match expected cursor format`,
      description:
        `Soroban RPC event IDs are expected to follow the format "<ledger>-<tx_index>-<event_index>". ` +
        `${malformedCursors.length} ID(s) do not match this pattern. This may indicate a protocol change or non-standard response.`,
      affectedEventIds: malformedCursors.map((e) => e.id).slice(0, 10),
    });
  }

  // -------------------------------------------------------------------------
  // 3. Intra-page and cross-page cursor monotonicity
  // -------------------------------------------------------------------------
  const nonMonotonicPairs: Array<{ prevId: string; nextId: string }> = [];
  for (let i = 1; i < allEvents.length; i++) {
    const prev = allEvents[i - 1];
    const curr = allEvents[i];
    if (isValidCursorFormat(prev.id) && isValidCursorFormat(curr.id)) {
      if (compareCursorIds(prev.id, curr.id) >= 0) {
        nonMonotonicPairs.push({ prevId: prev.id, nextId: curr.id });
      }
    }
  }
  if (nonMonotonicPairs.length > 0) {
    findings.push({
      id: 'cursor-non-monotonic',
      severity: 'error',
      category: 'out-of-order',
      title: `${nonMonotonicPairs.length} non-monotonic cursor transition(s) detected`,
      description:
        `Event cursor IDs must be strictly increasing across the event stream. ` +
        `${nonMonotonicPairs.length} adjacent event pair(s) violate this invariant. ` +
        `This may indicate out-of-order records, improperly merged pages, or a server-side pagination error.`,
      affectedEventIds: nonMonotonicPairs
        .slice(0, 5)
        .flatMap((p) => [p.prevId, p.nextId])
        .filter((v, i, a) => a.indexOf(v) === i),
    });
  }

  // -------------------------------------------------------------------------
  // 4. Page boundary cursor continuity
  // -------------------------------------------------------------------------
  const cursorRegressions: PageBoundaryAnalysis['cursorRegressions'] = [];
  for (let i = 0; i < pages.length - 1; i++) {
    const page = pages[i];
    const nextPage = pages[i + 1];
    const pageCursor = page.cursor;
    const nextPageFirstEvent = (nextPage.events ?? [])[0];
    if (pageCursor && nextPageFirstEvent?.id) {
      // The first event on the next page should have an ID strictly greater than
      // the cursor returned with the current page
      if (
        isValidCursorFormat(pageCursor) &&
        isValidCursorFormat(nextPageFirstEvent.id) &&
        compareCursorIds(nextPageFirstEvent.id, pageCursor) <= 0
      ) {
        cursorRegressions.push({
          pageLabel: page.label ?? `page-${i + 1}`,
          nextPageLabel: nextPage.label ?? `page-${i + 2}`,
          pageCursor,
          nextPageFirstEventId: nextPageFirstEvent.id,
        });
      }
    }
  }
  if (cursorRegressions.length > 0) {
    findings.push({
      id: 'cursor-regression-across-pages',
      severity: 'error',
      category: 'cursor-regression',
      title: `${cursorRegressions.length} cursor regression(s) detected across page boundaries`,
      description:
        `The first event ID on a subsequent page must be greater than the cursor returned by the preceding page. ` +
        `${cursorRegressions.length} boundary(ies) violate this invariant. ` +
        `Affected boundaries: ${cursorRegressions.map((r) => `${r.pageLabel} → ${r.nextPageLabel}`).join(', ')}.`,
      affectedPageLabels: cursorRegressions.map((r) => r.pageLabel),
    });
  }

  // -------------------------------------------------------------------------
  // 5. latestLedger monotonicity across pages
  // -------------------------------------------------------------------------
  const latestLedgerRegressions: PageBoundaryAnalysis['latestLedgerRegressions'] = [];
  for (let i = 0; i < pages.length - 1; i++) {
    const page = pages[i];
    const nextPage = pages[i + 1];
    if (
      page.latestLedger !== undefined &&
      nextPage.latestLedger !== undefined &&
      nextPage.latestLedger < page.latestLedger
    ) {
      latestLedgerRegressions.push({
        pageLabel: page.label ?? `page-${i + 1}`,
        nextPageLabel: nextPage.label ?? `page-${i + 2}`,
        thisLatestLedger: page.latestLedger,
        nextLatestLedger: nextPage.latestLedger,
      });
    }
  }
  if (latestLedgerRegressions.length > 0) {
    findings.push({
      id: 'latest-ledger-regression',
      severity: 'warning',
      category: 'latest-ledger-regression',
      title: `latestLedger decreased across ${latestLedgerRegressions.length} page boundary(ies)`,
      description:
        `The latestLedger field in successive responses should be non-decreasing. ` +
        `A decreasing value may indicate queries were routed to different RPC nodes with different ledger heights. ` +
        `Affected boundaries: ${latestLedgerRegressions
          .map((r) => `${r.pageLabel} (${r.thisLatestLedger}) → ${r.nextPageLabel} (${r.nextLatestLedger})`)
          .join(', ')}.`,
      affectedPageLabels: latestLedgerRegressions.map((r) => r.pageLabel),
    });
  }

  // -------------------------------------------------------------------------
  // 6. Ledger sequence analysis
  // -------------------------------------------------------------------------
  const ledgerSet = new Set<number>();
  const outOfRangeEvents: number[] = [];

  for (const ev of allEvents) {
    if (ev.ledger !== undefined) {
      ledgerSet.add(ev.ledger);
      if (
        (startLedger !== undefined && ev.ledger < startLedger) ||
        (endLedger !== undefined && ev.ledger > endLedger)
      ) {
        outOfRangeEvents.push(ev.ledger);
      }
    }
  }

  const observedLedgers = [...ledgerSet].sort((a, b) => a - b);
  const ledgerGaps: number[] = [];

  if (observedLedgers.length >= 2) {
    for (let seq = observedLedgers[0] + 1; seq < observedLedgers[observedLedgers.length - 1]; seq++) {
      if (!ledgerSet.has(seq)) {
        ledgerGaps.push(seq);
      }
    }
  }

  if (outOfRangeEvents.length > 0) {
    const unique = [...new Set(outOfRangeEvents)].sort((a, b) => a - b);
    findings.push({
      id: 'out-of-range-events',
      severity: 'warning',
      category: 'ledger-gap',
      title: `Events from ${unique.length} ledger(s) outside the queried range`,
      description:
        `Events were returned from ledger sequences outside the requested range ` +
        `(start: ${startLedger ?? 'unspecified'}, end: ${endLedger ?? 'unspecified'}). ` +
        `Affected ledgers: ${unique.slice(0, 10).join(', ')}${unique.length > 10 ? ` … and ${unique.length - 10} more` : ''}. ` +
        `This may indicate a server-side pagination or filter bug.`,
    });
  }

  if (flagLedgerGaps && ledgerGaps.length > 0) {
    findings.push({
      id: 'ledger-sequence-gaps',
      severity: 'info',
      category: 'ledger-gap',
      title: `${ledgerGaps.length} ledger sequence(s) have no events in the response`,
      description:
        `The following ledger sequences within the observed range have no events: ` +
        `${ledgerGaps.slice(0, 20).join(', ')}${ledgerGaps.length > 20 ? ` … and ${ledgerGaps.length - 20} more` : ''}. ` +
        `These are not confirmed missing events — a ledger may legitimately contain no events matching the requested filters. ` +
        `Investigate further only if contract activity is expected at those sequences.`,
    });
  }

  // -------------------------------------------------------------------------
  // 7. Empty pages
  // -------------------------------------------------------------------------
  for (const page of pages) {
    if ((page.events ?? []).length === 0) {
      findings.push({
        id: `empty-page-${page.label ?? 'unlabeled'}`,
        severity: 'info',
        category: 'empty-page',
        title: `Empty event page: ${page.label ?? 'unlabeled'}`,
        description:
          `Page "${page.label ?? 'unlabeled'}" contains zero events. ` +
          `This is not necessarily an error — the queried ledger range may contain no matching events.`,
        affectedPageLabels: [page.label ?? 'unlabeled'],
      });
    }
  }

  // -------------------------------------------------------------------------
  // 8. Missing required fields in event records
  // -------------------------------------------------------------------------
  const missingLedgerField = allEvents.filter((ev) => ev.ledger === undefined);
  if (missingLedgerField.length > 0) {
    findings.push({
      id: 'missing-ledger-field',
      severity: 'info',
      category: 'missing-field',
      title: `${missingLedgerField.length} event(s) missing ledger field`,
      description:
        `${missingLedgerField.length} event(s) do not include the ledger sequence field. ` +
        `Ledger sequence analysis for these events is skipped.`,
      affectedEventIds: missingLedgerField.map((e) => e.id).slice(0, 10),
    });
  }

  // -------------------------------------------------------------------------
  // Build structured analyses
  // -------------------------------------------------------------------------
  const allIds = allEvents.map((e) => e.id);
  const uniqueIds = new Set(allIds);

  const cursorAnalysis: CursorAnalysis = {
    totalCursors: allIds.length,
    duplicateCursors: duplicateIds.length,
    duplicateCursorIds: duplicateIds,
    monotonicallyIncreasing: nonMonotonicPairs.length === 0,
    nonMonotonicPairs,
  };

  const pageBoundaryAnalysis: PageBoundaryAnalysis = {
    pageCount: pages.length,
    cursorRegressions,
    latestLedgerRegressions,
  };

  const ledgerSequenceAnalysis: LedgerSequenceAnalysis = {
    minLedger: observedLedgers[0],
    maxLedger: observedLedgers[observedLedgers.length - 1],
    observedLedgers,
    ledgerGaps,
    outOfRangeEvents: [...new Set(outOfRangeEvents)],
  };

  return {
    generatedAt: new Date().toISOString(),
    pagesInspected: pages.length,
    totalEventsInspected: allEvents.length,
    cursorAnalysis,
    pageBoundaryAnalysis,
    ledgerSequenceAnalysis,
    findings,
    summary: {
      duplicateEvents: duplicateIds.length,
      cursorIssues:
        nonMonotonicPairs.length + cursorRegressions.length + malformedCursors.length,
      ledgerGaps: ledgerGaps.length,
      outOfOrderEvents: nonMonotonicPairs.length,
      errorCount: findings.filter((f) => f.severity === 'error').length,
      warningCount: findings.filter((f) => f.severity === 'warning').length,
    },
    scope: {
      description:
        'This audit operates on caller-supplied getEvents response pages. It never connects to a live RPC endpoint. ' +
        'Ledger sequence gaps within the observed range are not treated as confirmed missing events: a ledger may ' +
        'legitimately contain no events matching the requested filters. ' +
        'Confirmed inconsistencies (duplicate IDs, non-monotonic cursors, cursor regressions across pages) are ' +
        'distinguished from conditions that require further investigation.',
    },
  };
}

function buildEmptyReport(findings: EventAuditFinding[]): SorobanEventIntegrityReport {
  return {
    generatedAt: new Date().toISOString(),
    pagesInspected: 0,
    totalEventsInspected: 0,
    cursorAnalysis: {
      totalCursors: 0,
      duplicateCursors: 0,
      duplicateCursorIds: [],
      monotonicallyIncreasing: true,
      nonMonotonicPairs: [],
    },
    pageBoundaryAnalysis: {
      pageCount: 0,
      cursorRegressions: [],
      latestLedgerRegressions: [],
    },
    ledgerSequenceAnalysis: {
      observedLedgers: [],
      ledgerGaps: [],
      outOfRangeEvents: [],
    },
    findings,
    summary: {
      duplicateEvents: 0,
      cursorIssues: 0,
      ledgerGaps: 0,
      outOfOrderEvents: 0,
      errorCount: findings.filter((f) => f.severity === 'error').length,
      warningCount: findings.filter((f) => f.severity === 'warning').length,
    },
    scope: {
      description:
        'This audit operates on caller-supplied getEvents response pages. No live RPC connections are made.',
    },
  };
}
