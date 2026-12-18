/**
 * Transaction Dependency Graph Analysis Service
 *
 * ISSUE-378: Add Stellar Transaction Dependency Graph Analysis
 *
 * This service analyzes a collection of Stellar transactions as a single
 * workflow and builds a directed dependency graph. It identifies:
 *   - explicit same-account sequence dependencies (confirmed)
 *   - operation-level resource dependencies (trustline creation, asset
 *     authorization, balances) where sufficient account state is supplied
 *     (confirmed when state is known, inferred otherwise)
 *
 * The analyzer NEVER reorders or submits transactions. It only produces
 * analysis output: graph data, cycle detection, topological ordering,
 * unresolved relationship reporting, and visualization-ready exports.
 */

import { Transaction, TransactionBuilder } from '@stellar/stellar-sdk';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export type DependencyConfidence = 'confirmed' | 'inferred';

export type DependencyKind =
  | 'sequence'
  | 'trustline'
  | 'asset-authorization'
  | 'balance'
  | 'resource';

export interface TransactionInput {
  /** Optional identifier. If omitted, a stable id is generated. */
  id?: string;
  /** A Stellar transaction envelope (Transaction object or XDR string). */
  envelope?: Transaction | string;
  /** A supported transaction description (used when no envelope is given). */
  description?: TransactionDescription;
}

export interface TransactionDescription {
  sourceAccount: string;
  sequence?: string | number;
  operations?: OperationDescription[];
  /** Optional human-readable label. */
  label?: string;
}

export interface OperationDescription {
  type: string;
  source?: string;
  /** Asset code/issuer for trustline / payment / authorization operations. */
  asset?: AssetRef;
  /** Destination account for payments, trustlines, etc. */
  destination?: string;
  /** Amount for payments / balance checks. */
  amount?: string;
  /** Limit for trustline creation. */
  limit?: string;
  /** Arbitrary extra context. */
  [key: string]: unknown;
}

export interface AssetRef {
  code: string;
  issuer?: string;
}

export interface AccountState {
  accountId: string;
  /** Known sequence number of the account (as string to avoid precision loss). */
  sequence?: string;
  /** Known balances keyed by "CODE:ISSUER" or "native". */
  balances?: Record<string, string>;
  /** Known trustlines keyed by "CODE:ISSUER". */
  trustlines?: Record<string, { limit?: string; authorized?: boolean }>;
  /** Assets the account is authorized to hold/use. */
  authorizedAssets?: string[];
}

export interface WorkflowContext {
  /** Developer-supplied account state. */
  accounts?: AccountState[];
  /** Optional explicit ordering hints (transaction ids). */
  orderingHints?: string[];
}

export interface GraphNode {
  id: string;
  sourceAccount: string;
  sequence?: string;
  label?: string;
  operationTypes: string[];
  /** True if the node has unresolved/inconclusive dependencies. */
  hasUnresolvedDependencies: boolean;
}

export interface GraphEdge {
  from: string;
  to: string;
  kind: DependencyKind;
  confidence: DependencyConfidence;
  explanation: string;
}

export interface DependencyGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  cycles: string[][];
  topologicalOrder: string[] | null;
  unresolved: UnresolvedRelationship[];
  warnings: string[];
}

export interface UnresolvedRelationship {
  transactionId: string;
  kind: DependencyKind;
  reason: string;
}

export interface AnalysisResult {
  graph: DependencyGraph;
  /** JSON-serializable representation of the graph. */
  json: DependencyGraphJSON;
  /** Mermaid diagram source for visualization. */
  mermaid: string;
}

export interface DependencyGraphJSON {
  nodes: GraphNode[];
  edges: GraphEdge[];
  cycles: string[][];
  topologicalOrder: string[] | null;
  unresolved: UnresolvedRelationship[];
  warnings: string[];
}

// ---------------------------------------------------------------------------
// Internal normalized transaction representation
// ---------------------------------------------------------------------------

interface NormalizedTransaction {
  id: string;
  sourceAccount: string;
  sequence?: string;
  operations: OperationDescription[];
  label?: string;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export class TransactionDependencyGraphAnalyzer {
  /**
   * Analyze a collection of transactions and build a dependency graph.
   * Does not reorder or submit anything.
   */
  analyze(
    inputs: TransactionInput[],
    context: WorkflowContext = {},
  ): AnalysisResult {
    const warnings: string[] = [];
    const normalized = this.normalizeInputs(inputs, warnings);

    // Deduplicate by id (duplicate transaction inputs).
    const deduped = this.deduplicate(normalized, warnings);

    const accountState = this.buildAccountStateMap(context);

    const edges: GraphEdge[] = [];
    const unresolved: UnresolvedRelationship[] = [];

    // 1. Explicit same-account sequence dependencies.
    this.detectSequenceDependencies(deduped, edges);

    // 2. Operation-level resource dependencies.
    this.detectResourceDependencies(deduped, accountState, edges, unresolved);

    // 3. Build nodes.
    const nodes: GraphNode[] = deduped.map((tx) => ({
      id: tx.id,
      sourceAccount: tx.sourceAccount,
      sequence: tx.sequence,
      label: tx.label,
      operationTypes: tx.operations.map((op) => op.type),
      hasUnresolvedDependencies: unresolved.some((u) => u.transactionId === tx.id),
    }));

    // 4. Cycle detection.
    const cycles = this.detectCycles(nodes, edges);

    // 5. Topological ordering (only when acyclic).
    const topologicalOrder =
      cycles.length === 0 ? this.topologicalSort(nodes, edges) : null;

    const graph: DependencyGraph = {
      nodes,
      edges,
      cycles,
      topologicalOrder,
      unresolved,
      warnings,
    };

    return {
      graph,
      json: this.toJSON(graph),
      mermaid: this.toMermaid(graph),
    };
  }

  // -------------------------------------------------------------------------
  // Input normalization
  // -------------------------------------------------------------------------

  private normalizeInputs(
    inputs: TransactionInput[],
    warnings: string[],
  ): NormalizedTransaction[] {
    const result: NormalizedTransaction[] = [];
    let autoIndex = 0;

    for (const input of inputs) {
      const id = input.id ?? `tx-${autoIndex++}`;

      if (input.envelope) {
        const tx = this.parseEnvelope(input.envelope, id, warnings);
        if (tx) result.push(tx);
      } else if (input.description) {
        result.push(this.fromDescription(input.description, id));
      } else {
        warnings.push(`Input "${id}" has neither envelope nor description; skipped.`);
      }
    }

    return result;
  }

  private parseEnvelope(
    envelope: Transaction | string,
    id: string,
    warnings: string[],
  ): NormalizedTransaction | null {
    try {
      const tx =
        typeof envelope === 'string'
          ? TransactionBuilder.fromXDR(envelope, this.networkPassphrase())
          : envelope;

      if (!(tx instanceof Transaction)) {
        warnings.push(
          `Input "${id}" is a fee-bump or unsupported envelope type; skipped.`,
        );
        return null;
      }

      const sourceAccount = tx.source;
      const sequence = tx.sequence;
      const operations: OperationDescription[] = tx.operations.map((op) =>
        this.normalizeOperation(op),
      );

      return { id, sourceAccount, sequence, operations };
    } catch (err) {
      warnings.push(
        `Failed to parse envelope for "${id}": ${(err as Error).message}`,
      );
      return null;
    }
  }

  private normalizeOperation(op: Record<string, unknown>): OperationDescription {
    const type = String(op.type ?? 'unknown');
    const normalized: OperationDescription = { type };

    if (typeof op.source === 'string') normalized.source = op.source;

    // Asset handling for common operation shapes.
    const asset = op.asset ?? op.line;
    if (asset && typeof asset === 'object') {
      const a = asset as Record<string, unknown>;
      if (typeof a.code === 'string') {
        normalized.asset = {
          code: a.code,
          issuer: typeof a.issuer === 'string' ? a.issuer : undefined,
        };
      }
    }

    if (typeof op.destination === 'string') normalized.destination = op.destination;
    if (op.amount !== undefined) normalized.amount = String(op.amount);
    if (op.limit !== undefined) normalized.limit = String(op.limit);

    return normalized;
  }

  private fromDescription(
    desc: TransactionDescription,
    id: string,
  ): NormalizedTransaction {
    return {
      id,
      sourceAccount: desc.sourceAccount,
      sequence: desc.sequence !== undefined ? String(desc.sequence) : undefined,
      operations: desc.operations ?? [],
      label: desc.label,
    };
  }

  private deduplicate(
    txs: NormalizedTransaction[],
    warnings: string[],
  ): NormalizedTransaction[] {
    const seen = new Map<string, NormalizedTransaction>();
    const result: NormalizedTransaction[] = [];

    for (const tx of txs) {
      const key = `${tx.sourceAccount}:${tx.sequence ?? ''}:${tx.operations
        .map((o) => o.type)
        .join(',')}`;
      if (seen.has(key)) {
        warnings.push(
          `Duplicate transaction input detected for "${tx.id}" (matches "${seen.get(key)!.id}"); skipped.`,
        );
        continue;
      }
      seen.set(key, tx);
      result.push(tx);
    }

    return result;
  }

  private buildAccountStateMap(
    context: WorkflowContext,
  ): Map<string, AccountState> {
    const map = new Map<string, AccountState>();
    for (const acct of context.accounts ?? []) {
      map.set(acct.accountId, acct);
    }
    return map;
  }

  // -------------------------------------------------------------------------
  // Sequence dependency detection
  // -------------------------------------------------------------------------

  private detectSequenceDependencies(
    txs: NormalizedTransaction[],
    edges: GraphEdge[],
  ): void {
    // Group by source account.
    const byAccount = new Map<string, NormalizedTransaction[]>();
    for (const tx of txs) {
      const list = byAccount.get(tx.sourceAccount) ?? [];
      list.push(tx);
      byAccount.set(tx.sourceAccount, list);
    }

    for (const [account, list] of byAccount) {
      const withSeq = list
        .filter((t) => t.sequence !== undefined)
        .sort((a, b) => this.compareSequence(a.sequence!, b.sequence!));

      for (let i = 1; i < withSeq.length; i++) {
        const prev = withSeq[i - 1];
        const curr = withSeq[i];
        edges.push({
          from: prev.id,
          to: curr.id,
          kind: 'sequence',
          confidence: 'confirmed',
          explanation: `Transaction "${curr.id}" uses sequence ${curr.sequence} on account ${account}, which follows "${prev.id}" (sequence ${prev.sequence}).`,
        });
      }
    }
  }

  private compareSequence(a: string, b: string): number {
    try {
      const ba = BigInt(a);
      const bb = BigInt(b);
      if (ba < bb) return -1;
      if (ba > bb) return 1;
      return 0;
    } catch {
      return a.localeCompare(b);
    }
  }

  // -------------------------------------------------------------------------
  // Resource dependency detection
  // -------------------------------------------------------------------------

  private detectResourceDependencies(
    txs: NormalizedTransaction[],
    accountState: Map<string, AccountState>,
    edges: GraphEdge[],
    unresolved: UnresolvedRelationship[],
  ): void {
    // Track trustline creations and asset authorizations by asset key.
    const trustlineCreators = new Map<string, NormalizedTransaction[]>();
    const authorizers = new Map<string, NormalizedTransaction[]>();

    for (const tx of txs) {
      for (const op of tx.operations) {
        const assetKey = this.assetKey(op.asset);
        if (!assetKey) continue;

        if (this.isTrustlineCreation(op)) {
          const list = trustlineCreators.get(assetKey) ?? [];
          list.push(tx);
          trustlineCreators.set(assetKey, list);
        }
        if (this.isAssetAuthorization(op)) {
          const list = authorizers.get(assetKey) ?? [];
          list.push(tx);
          authorizers.set(assetKey, list);
        }
      }
    }

    // Trustline dependency: a transaction that uses an asset requires the
    // trustline to exist first.
    for (const tx of txs) {
      for (const op of tx.operations) {
        const assetKey = this.assetKey(op.asset);
        if (!assetKey) continue;

        const creators = trustlineCreators.get(assetKey) ?? [];
        for (const creator of creators) {
          if (creator.id === tx.id) continue;
          if (this.usesAsset(op) && this.requiresTrustline(op)) {
            const known = this.hasTrustline(accountState, tx.sourceAccount, assetKey);
            edges.push({
              from: creator.id,
              to: tx.id,
              kind: 'trustline',
              confidence: known === true ? 'confirmed' : 'inferred',
              explanation: `Transaction "${tx.id}" uses asset ${assetKey} on account ${tx.sourceAccount}; trustline is created by "${creator.id}".${
                known === true
                  ? ' Account state confirms the trustline exists.'
                  : ' Account state not supplied; dependency is inferred.'
              }`,
            });
            if (known === undefined) {
              unresolved.push({
                transactionId: tx.id,
                kind: 'trustline',
                reason: `Trustline state for ${assetKey} on ${tx.sourceAccount} is unknown.`,
              });
            }
          }
        }

        // Asset authorization dependency.
        const auths = authorizers.get(assetKey) ?? [];
        for (const auth of auths) {
          if (auth.id === tx.id) continue;
          if (this.usesAsset(op)) {
            const authorized = this.isAuthorized(
              accountState,
              tx.sourceAccount,
              assetKey,
            );
            edges.push({
              from: auth.id,
              to: tx.id,
              kind: 'asset-authorization',
              confidence: authorized === true ? 'confirmed' : 'inferred',
              explanation: `Transaction "${tx.id}" uses asset ${assetKey} on account ${tx.sourceAccount}; authorization is granted by "${auth.id}".${
                authorized === true
                  ? ' Account state confirms authorization.'
                  : ' Account state not supplied; dependency is inferred.'
              }`,
            });
            if (authorized === undefined) {
              unresolved.push({
                transactionId: tx.id,
                kind: 'asset-authorization',
                reason: `Authorization state for ${assetKey} on ${tx.sourceAccount} is unknown.`,
              });
            }
          }
        }
      }
    }

    // Balance dependency: a payment requiring funds depends on a prior
    // transaction that credits the same account/asset.
    this.detectBalanceDependencies(txs, accountState, edges, unresolved);
  }

  private detectBalanceDependencies(
    txs: NormalizedTransaction[],
    accountState: Map<string, AccountState>,
    edges: GraphEdge[],
    unresolved: UnresolvedRelationship[],
  ): void {
    // Map of account -> asset -> transactions that credit it.
    const credits = new Map<string, Map<string, NormalizedTransaction[]>>();

    for (const tx of txs) {
      for (const op of tx.operations) {
        if (this.isCredit(op)) {
          const dest = op.destination ?? tx.sourceAccount;
          const assetKey = this.assetKey(op.asset) ?? 'native';
          const byAsset = credits.get(dest) ?? new Map();
          const list = byAsset.get(assetKey) ?? [];
          list.push(tx);
          byAsset.set(assetKey, list);
          credits.set(dest, byAsset);
        }
      }
    }

    for (const tx of txs) {
      for (const op of tx.operations) {
        if (!this.isDebit(op)) continue;
        const assetKey = this.assetKey(op.asset) ?? 'native';
        const byAsset = credits.get(tx.sourceAccount);
        const creditTxs = byAsset?.get(assetKey) ?? [];

        for (const credit of creditTxs) {
          if (credit.id === tx.id) continue;
          const balance = this.getBalance(
            accountState,
            tx.sourceAccount,
            assetKey,
          );
          const sufficient =
            balance !== undefined && op.amount !== undefined
              ? this.compareAmount(balance, op.amount) >= 0
              : undefined;

          edges.push({
            from: credit.id,
            to: tx.id,
            kind: 'balance',
            confidence: sufficient === true ? 'confirmed' : 'inferred',
            explanation: `Transaction "${tx.id}" spends ${op.amount ?? 'an amount'} of ${assetKey} from ${tx.sourceAccount}; "${credit.id}" credits the same account/asset.${
              sufficient === true
                ? ' Account state confirms sufficient balance.'
                : ' Balance state not supplied or insufficient; dependency is inferred.'
            }`,
          });

          if (sufficient === undefined) {
            unresolved.push({
              transactionId: tx.id,
              kind: 'balance',
              reason: `Balance state for ${assetKey} on ${tx.sourceAccount} is unknown.`,
            });
          }
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Operation classification helpers
  // -------------------------------------------------------------------------

  private isTrustlineCreation(op: OperationDescription): boolean {
    return (
      op.type === 'changeTrust' ||
      op.type === 'createTrustline' ||
      op.type === 'trustline'
    );
  }

  private isAssetAuthorization(op: OperationDescription): boolean {
    return (
      op.type === 'setTrustLineFlags' ||
      op.type === 'allowTrust' ||
      op.type === 'authorizeAsset' ||
      op.type === 'setAuthorized'
    );
  }

  private usesAsset(op: OperationDescription): boolean {
    return (
      op.type === 'payment' ||
      op.type === 'pathPaymentStrictReceive' ||
      op.type === 'pathPaymentStrictSend' ||
      op.type === 'manageSellOffer' ||
      op.type === 'manageBuyOffer' ||
      op.type === 'createPassiveSellOffer'
    );
  }

  private requiresTrustline(op: OperationDescription): boolean {
    // Non-native assets require a trustline.
    return this.assetKey(op.asset) !== undefined && this.assetKey(op.asset) !== 'native';
  }

  private isCredit(op: OperationDescription): boolean {
    return (
      op.type === 'payment' ||
      op.type === 'pathPaymentStrictReceive' ||
      op.type === 'pathPaymentStrictSend'
    );
  }

  private isDebit(op: OperationDescription): boolean {
    return this.isCredit(op);
  }

  private assetKey(asset?: AssetRef): string | undefined {
    if (!asset) return undefined;
    if (asset.code === 'XLM' && !asset.issuer) return 'native';
    return asset.issuer ? `${asset.code}:${asset.issuer}` : asset.code;
  }

  private hasTrustline(
    state: Map<string, AccountState>,
    account: string,
    assetKey: string,
  ): boolean | undefined {
    const acct = state.get(account);
    if (!acct || !acct.trustlines) return undefined;
    return Object.prototype.hasOwnProperty.call(acct.trustlines, assetKey);
  }

  private isAuthorized(
    state: Map<string, AccountState>,
    account: string,
    assetKey: string,
  ): boolean | undefined {
    const acct = state.get(account);
    if (!acct) return undefined;
    if (acct.authorizedAssets) {
      return acct.authorizedAssets.includes(assetKey);
    }
    if (acct.trustlines && acct.trustlines[assetKey]) {
      return acct.trustlines[assetKey].authorized;
    }
    return undefined;
  }

  private getBalance(
    state: Map<string, AccountState>,
    account: string,
    assetKey: string,
  ): string | undefined {
    const acct = state.get(account);
    if (!acct || !acct.balances) return undefined;
    return acct.balances[assetKey];
  }

  private compareAmount(a: string, b: string): number {
    const na = Number(a);
    const nb = Number(b);
    if (Number.isNaN(na) || Number.isNaN(nb)) return 0;
    if (na < nb) return -1;
    if (na > nb) return 1;
    return 0;
  }

  // -------------------------------------------------------------------------
  // Cycle detection
  // -------------------------------------------------------------------------

  private detectCycles(nodes: GraphNode[], edges: GraphEdge[]): string[][] {
    const adjacency = new Map<string, string[]>();
    for (const node of nodes) adjacency.set(node.id, []);
    for (const edge of edges) {
      const list = adjacency.get(edge.from) ?? [];
      list.push(edge.to);
      adjacency.set(edge.from, list);
    }

    const cycles: string[][] = [];
    const visited = new Set<string>();
    const stack: string[] = [];
    const onStack = new Set<string>();

    const dfs = (node: string): void => {
      visited.add(node);
      onStack.add(node);
      stack.push(node);

      for (const next of adjacency.get(node) ?? []) {
        if (!visited.has(next)) {
          dfs(next);
        } else if (onStack.has(next)) {
          const idx = stack.indexOf(next);
          if (idx !== -1) {
            cycles.push(stack.slice(idx).concat(next));
          }
        }
      }

      stack.pop();
      onStack.delete(node);
    };

    for (const node of nodes) {
      if (!visited.has(node.id)) dfs(node.id);
    }

    return cycles;
  }

  // -------------------------------------------------------------------------
  // Topological sort (Kahn's algorithm)
  // -------------------------------------------------------------------------

  private topologicalSort(
    nodes: GraphNode[],
    edges: GraphEdge[],
  ): string[] | null {
    const inDegree = new Map<string, number>();
    const adjacency = new Map<string, string[]>();

    for (const node of nodes) {
      inDegree.set(node.id, 0);
      adjacency.set(node.id, []);
    }

    for (const edge of edges) {
      if (!inDegree.has(edge.to) || !adjacency.has(edge.from)) continue;
      adjacency.get(edge.from)!.push(edge.to);
      inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
    }

    const queue: string[] = [];
    for (const [id, deg] of inDegree) {
      if (deg === 0) queue.push(id);
    }

    const order: string[] = [];
    while (queue.length > 0) {
      const current = queue.shift()!;
      order.push(current);
      for (const next of adjacency.get(current) ?? []) {
        const deg = (inDegree.get(next) ?? 0) - 1;
        inDegree.set(next, deg);
        if (deg === 0) queue.push(next);
      }
    }

    if (order.length !== nodes.length) return null;
    return order;
  }

  // -------------------------------------------------------------------------
  // Exports
  // -------------------------------------------------------------------------

  private toJSON(graph: DependencyGraph): DependencyGraphJSON {
    return {
      nodes: graph.nodes,
      edges: graph.edges,
      cycles: graph.cycles,
      topologicalOrder: graph.topologicalOrder,
      unresolved: graph.unresolved,
      warnings: graph.warnings,
    };
  }

  private toMermaid(graph: DependencyGraph): string {
    const lines: string[] = ['graph TD'];

    for (const node of graph.nodes) {
      const label = node.label ?? node.id;
      const seq = node.sequence ? `\\nseq ${node.sequence}` : '';
      lines.push(`  ${this.mermaidId(node.id)}["${label}${seq}"]`);
    }

    for (const edge of graph.edges) {
      const style = edge.confidence === 'confirmed' ? '-->' : '-.->';
      const label = `${edge.kind} (${edge.confidence})`;
      lines.push(
        `  ${this.mermaidId(edge.from)} ${style}|${label}| ${this.mermaidId(edge.to)}`,
      );
    }

    return lines.join('\n');
  }

  private mermaidId(id: string): string {
    return id.replace(/[^a-zA-Z0-9_]/g, '_');
  }

  private networkPassphrase(): string {
    // Default to the public network passphrase; callers using testnet should
    // supply envelopes already parsed or override via description input.
    return 'Public Global Stellar Network ; September 2015';
  }
}

export default TransactionDependencyGraphAnalyzer;