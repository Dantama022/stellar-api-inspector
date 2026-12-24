/**
 * Transaction Dependency Graph Report Formatter
 *
 * Renders human-readable and machine-readable reports for the Stellar
 * transaction dependency graph analysis (ISSUE-378).
 *
 * The formatter is purely presentational: it never reorders, mutates, or
 * submits transactions. It consumes the analysis result produced by the
 * dependency graph analyzer and renders:
 *   - a graph summary
 *   - node and edge tables (with confirmed vs. inferred classification)
 *   - cycle explanations
 *   - a topological execution order when available
 *   - unresolved dependency warnings
 *   - a Mermaid visualization-compatible representation
 *   - documented limitations and assumptions
 */

export type DependencyConfidence = 'confirmed' | 'inferred' | 'inconclusive';

export type DependencyKind =
  | 'sequence'
  | 'trustline'
  | 'asset-authorization'
  | 'balance'
  | 'account-state'
  | 'operation-resource'
  | 'unknown';

export interface DependencyGraphNode {
  /** Stable identifier for the transaction within the analyzed workflow. */
  id: string;
  /** Transaction source account (G... address) when known. */
  sourceAccount?: string;
  /** Sequence number of the transaction, when known. */
  sequence?: string;
  /** Optional human-readable label. */
  label?: string;
  /** Whether the node's dependencies are fully resolved. */
  resolved?: boolean;
  /** Free-form notes attached to the node. */
  notes?: string[];
}

export interface DependencyGraphEdge {
  /** Source node id (the transaction that must run first). */
  from: string;
  /** Target node id (the transaction that depends on `from`). */
  to: string;
  /** Classification of the dependency. */
  kind: DependencyKind;
  /** Whether the relationship is confirmed, inferred, or inconclusive. */
  confidence: DependencyConfidence;
  /** Readable explanation of why this edge exists. */
  explanation: string;
  /** Optional supporting detail (e.g. sequence numbers, asset codes). */
  details?: string[];
}

export interface DependencyCycle {
  /** Node ids participating in the cycle, in traversal order. */
  nodes: string[];
  /** Human-readable explanation of the cycle. */
  explanation: string;
}

export interface UnresolvedDependency {
  /** Node id that has an unresolved dependency. */
  node: string;
  /** Description of what information is missing. */
  reason: string;
  /** Optional related node id. */
  relatedNode?: string;
}

export interface DependencyGraphAnalysis {
  /** All analyzed transaction nodes. */
  nodes: DependencyGraphNode[];
  /** All identified dependency edges. */
  edges: DependencyGraphEdge[];
  /** Detected cycles, if any. */
  cycles: DependencyCycle[];
  /** Topological order of node ids, when the graph permits it. */
  topologicalOrder?: string[];
  /** Dependencies that could not be resolved due to missing context. */
  unresolved: UnresolvedDependency[];
  /** Duplicate transaction inputs that were detected and collapsed. */
  duplicates?: string[];
  /** Assumptions made during analysis. */
  assumptions?: string[];
  /** Limitations of the analysis. */
  limitations?: string[];
  /** Optional metadata about the analysis run. */
  metadata?: {
    analyzedAt?: string;
    network?: string;
    transactionCount?: number;
  };
}

export interface ReportFormatOptions {
  /** Include the Mermaid visualization block. Default: true. */
  includeMermaid?: boolean;
  /** Include the JSON export block. Default: false. */
  includeJson?: boolean;
  /** Include limitations and assumptions sections. Default: true. */
  includeLimitations?: boolean;
  /** Maximum number of rows rendered per table before truncation. Default: 100. */
  maxTableRows?: number;
}

const DEFAULT_OPTIONS: Required<ReportFormatOptions> = {
  includeMermaid: true,
  includeJson: false,
  includeLimitations: true,
  maxTableRows: 100,
};

const CONFIDENCE_LABEL: Record<DependencyConfidence, string> = {
  confirmed: 'CONFIRMED',
  inferred: 'INFERRED',
  inconclusive: 'INCONCLUSIVE',
};

const DEFAULT_LIMITATIONS: string[] = [
  'Dependency detection is based solely on transaction contents and developer-supplied context; it does not query live network state.',
  'Sequence dependencies are only identified for transactions sharing the same source account.',
  'Trustline and asset authorization dependencies are inferred unless explicit account-state context is supplied.',
  'Balance and account-state dependencies are reported as inconclusive when sufficient context is unavailable.',
  'The analyzer does not reorder, modify, sign, or submit transactions.',
  'Operation-level resource dependencies are limited to resources that can be derived from operation contents.',
];

const DEFAULT_ASSUMPTIONS: string[] = [
  'Transactions are analyzed as a single intended workflow in the order supplied.',
  'Duplicate transaction inputs are collapsed into a single node.',
  'A topological order, when produced, represents one valid execution order and is not a recommendation to submit.',
];

function escapeCell(value: string | undefined): string {
  if (value === undefined || value === null) {
    return '—';
  }
  return String(value).replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

function truncateRows<T>(rows: T[], max: number): { rows: T[]; truncated: number } {
  if (rows.length <= max) {
    return { rows, truncated: 0 };
  }
  return { rows: rows.slice(0, max), truncated: rows.length - max };
}

function renderSummary(analysis: DependencyGraphAnalysis): string[] {
  const lines: string[] = [];
  const confirmed = analysis.edges.filter((e) => e.confidence === 'confirmed').length;
  const inferred = analysis.edges.filter((e) => e.confidence === 'inferred').length;
  const inconclusive = analysis.edges.filter((e) => e.confidence === 'inconclusive').length;

  lines.push('## Graph Summary');
  lines.push('');
  lines.push(`- Transactions (nodes): ${analysis.nodes.length}`);
  lines.push(`- Dependencies (edges): ${analysis.edges.length}`);
  lines.push(`  - Confirmed: ${confirmed}`);
  lines.push(`  - Inferred: ${inferred}`);
  lines.push(`  - Inconclusive: ${inconclusive}`);
  lines.push(`- Cycles detected: ${analysis.cycles.length}`);
  lines.push(`- Unresolved dependencies: ${analysis.unresolved.length}`);
  lines.push(
    `- Topological order available: ${analysis.topologicalOrder ? 'yes' : 'no'}`,
  );
  if (analysis.duplicates && analysis.duplicates.length > 0) {
    lines.push(`- Duplicate inputs collapsed: ${analysis.duplicates.length}`);
  }
  if (analysis.metadata?.network) {
    lines.push(`- Network: ${analysis.metadata.network}`);
  }
  if (analysis.metadata?.analyzedAt) {
    lines.push(`- Analyzed at: ${analysis.metadata.analyzedAt}`);
  }
  lines.push('');
  return lines;
}

function renderNodes(analysis: DependencyGraphAnalysis, maxRows: number): string[] {
  const lines: string[] = [];
  lines.push('## Transactions (Nodes)');
  lines.push('');
  if (analysis.nodes.length === 0) {
    lines.push('_No transactions were analyzed._');
    lines.push('');
    return lines;
  }

  lines.push('| Node | Source Account | Sequence | Resolved | Label |');
  lines.push('| --- | --- | --- | --- | --- |');

  const { rows, truncated } = truncateRows(analysis.nodes, maxRows);
  for (const node of rows) {
    lines.push(
      `| ${escapeCell(node.id)} | ${escapeCell(node.sourceAccount)} | ${escapeCell(
        node.sequence,
      )} | ${node.resolved === false ? 'no' : 'yes'} | ${escapeCell(node.label)} |`,
    );
  }
  if (truncated > 0) {
    lines.push('');
    lines.push(`_… ${truncated} additional node(s) omitted._`);
  }
  lines.push('');
  return lines;
}

function renderEdges(analysis: DependencyGraphAnalysis, maxRows: number): string[] {
  const lines: string[] = [];
  lines.push('## Dependencies (Edges)');
  lines.push('');
  if (analysis.edges.length === 0) {
    lines.push('_No dependencies were identified._');
    lines.push('');
    return lines;
  }

  lines.push('| From | To | Kind | Classification | Explanation |');
  lines.push('| --- | --- | --- | --- | --- |');

  const { rows, truncated } = truncateRows(analysis.edges, maxRows);
  for (const edge of rows) {
    lines.push(
      `| ${escapeCell(edge.from)} | ${escapeCell(edge.to)} | ${escapeCell(
        edge.kind,
      )} | ${CONFIDENCE_LABEL[edge.confidence]} | ${escapeCell(edge.explanation)} |`,
    );
  }
  if (truncated > 0) {
    lines.push('');
    lines.push(`_… ${truncated} additional edge(s) omitted._`);
  }
  lines.push('');

  // Detailed edge explanations for confirmed vs inferred distinction.
  lines.push('### Edge Explanations');
  lines.push('');
  for (const edge of analysis.edges) {
    lines.push(
      `- **${edge.from} → ${edge.to}** [${edge.kind}, ${CONFIDENCE_LABEL[edge.confidence]}]: ${edge.explanation}`,
    );
    if (edge.details && edge.details.length > 0) {
      for (const detail of edge.details) {
        lines.push(`  - ${detail}`);
      }
    }
  }
  lines.push('');
  return lines;
}

function renderCycles(analysis: DependencyGraphAnalysis): string[] {
  const lines: string[] = [];
  lines.push('## Cycles');
  lines.push('');
  if (analysis.cycles.length === 0) {
    lines.push('_No dependency cycles detected._');
    lines.push('');
    return lines;
  }

  for (let i = 0; i < analysis.cycles.length; i++) {
    const cycle = analysis.cycles[i];
    const path = [...cycle.nodes, cycle.nodes[0]].join(' → ');
    lines.push(`### Cycle ${i + 1}`);
    lines.push('');
    lines.push(`- Path: ${path}`);
    lines.push(`- Explanation: ${cycle.explanation}`);
    lines.push('');
  }
  return lines;
}

function renderTopologicalOrder(analysis: DependencyGraphAnalysis): string[] {
  const lines: string[] = [];
  lines.push('## Topological Execution Order');
  lines.push('');
  if (!analysis.topologicalOrder || analysis.topologicalOrder.length === 0) {
    lines.push(
      '_No topological order is available. This typically indicates a dependency cycle or unresolved relationships._',
    );
    lines.push('');
    return lines;
  }

  lines.push(
    'The following order is one valid execution order derived from confirmed and inferred dependencies. It is informational only and does not reorder or submit transactions.',
  );
  lines.push('');
  analysis.topologicalOrder.forEach((nodeId, index) => {
    lines.push(`${index + 1}. ${nodeId}`);
  });
  lines.push('');
  return lines;
}

function renderUnresolved(analysis: DependencyGraphAnalysis): string[] {
  const lines: string[] = [];
  lines.push('## Unresolved Dependencies');
  lines.push('');
  if (analysis.unresolved.length === 0) {
    lines.push('_All identified dependencies were resolved._');
    lines.push('');
    return lines;
  }

  lines.push('| Node | Related Node | Reason |');
  lines.push('| --- | --- | --- |');
  for (const item of analysis.unresolved) {
    lines.push(
      `| ${escapeCell(item.node)} | ${escapeCell(item.relatedNode)} | ${escapeCell(
        item.reason,
      )} |`,
    );
  }
  lines.push('');
  return lines;
}

function renderDuplicates(analysis: DependencyGraphAnalysis): string[] {
  const lines: string[] = [];
  if (!analysis.duplicates || analysis.duplicates.length === 0) {
    return lines;
  }
  lines.push('## Duplicate Inputs');
  lines.push('');
  lines.push('The following duplicate transaction inputs were detected and collapsed:');
  lines.push('');
  for (const dup of analysis.duplicates) {
    lines.push(`- ${dup}`);
  }
  lines.push('');
  return lines;
}

function sanitizeMermaidId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_]/g, '_');
}

function renderMermaid(analysis: DependencyGraphAnalysis): string[] {
  const lines: string[] = [];
  lines.push('## Visualization (Mermaid)');
  lines.push('');
  lines.push('```mermaid');
  lines.push('graph TD');

  const idMap = new Map<string, string>();
  analysis.nodes.forEach((node, index) => {
    const safe = sanitizeMermaidId(node.id) || `node_${index}`;
    idMap.set(node.id, safe);
    const label = node.label ? `${node.id}: ${node.label}` : node.id;
    lines.push(`  ${safe}["${label.replace(/"/g, "'")}"]`);
  });

  for (const edge of analysis.edges) {
    const from = idMap.get(edge.from) ?? sanitizeMermaidId(edge.from);
    const to = idMap.get(edge.to) ?? sanitizeMermaidId(edge.to);
    const style =
      edge.confidence === 'confirmed'
        ? '-->'
        : edge.confidence === 'inferred'
          ? '-.->'
          : '-.-';
    const label = `${edge.kind} (${edge.confidence})`;
    lines.push(`  ${from} ${style}|${label}| ${to}`);
  }

  lines.push('```');
  lines.push('');
  lines.push(
    'Legend: solid arrows (`-->`) denote confirmed dependencies; dotted arrows (`-.->`) denote inferred dependencies; dash-dot arrows (`-.-`) denote inconclusive relationships.',
  );
  lines.push('');
  return lines;
}

function renderLimitations(analysis: DependencyGraphAnalysis): string[] {
  const lines: string[] = [];
  lines.push('## Limitations and Assumptions');
  lines.push('');

  const limitations =
    analysis.limitations && analysis.limitations.length > 0
      ? analysis.limitations
      : DEFAULT_LIMITATIONS;
  const assumptions =
    analysis.assumptions && analysis.assumptions.length > 0
      ? analysis.assumptions
      : DEFAULT_ASSUMPTIONS;

  lines.push('### Limitations');
  lines.push('');
  for (const limitation of limitations) {
    lines.push(`- ${limitation}`);
  }
  lines.push('');

  lines.push('### Assumptions');
  lines.push('');
  for (const assumption of assumptions) {
    lines.push(`- ${assumption}`);
  }
  lines.push('');
  return lines;
}

function renderJson(analysis: DependencyGraphAnalysis): string[] {
  const lines: string[] = [];
  lines.push('## JSON Export');
  lines.push('');
  lines.push('```json');
  lines.push(JSON.stringify(analysis, null, 2));
  lines.push('```');
  lines.push('');
  return lines;
}

/**
 * Render a full Markdown report for a transaction dependency graph analysis.
 */
export function formatTransactionDependencyGraphReport(
  analysis: DependencyGraphAnalysis,
  options: ReportFormatOptions = {},
): string {
  const opts: Required<ReportFormatOptions> = { ...DEFAULT_OPTIONS, ...options };
  const lines: string[] = [];

  lines.push('# Stellar Transaction Dependency Graph Report');
  lines.push('');

  lines.push(...renderSummary(analysis));
  lines.push(...renderNodes(analysis, opts.maxTableRows));
  lines.push(...renderEdges(analysis, opts.maxTableRows));
  lines.push(...renderCycles(analysis));
  lines.push(...renderTopologicalOrder(analysis));
  lines.push(...renderUnresolved(analysis));
  lines.push(...renderDuplicates(analysis));

  if (opts.includeMermaid) {
    lines.push(...renderMermaid(analysis));
  }
  if (opts.includeLimitations) {
    lines.push(...renderLimitations(analysis));
  }
  if (opts.includeJson) {
    lines.push(...renderJson(analysis));
  }

  return lines.join('\n');
}

/**
 * Produce a visualization-compatible Mermaid string for the dependency graph.
 */
export function toMermaid(analysis: DependencyGraphAnalysis): string {
  return renderMermaid(analysis).join('\n');
}

/**
 * Produce a JSON-serializable representation of the dependency graph.
 */
export function toGraphJson(analysis: DependencyGraphAnalysis): string {
  return JSON.stringify(analysis, null, 2);
}

export default formatTransactionDependencyGraphReport;