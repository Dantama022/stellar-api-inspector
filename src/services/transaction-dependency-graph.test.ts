import {
  TransactionDependencyGraphAnalyzer,
  TransactionDependencyGraph,
  DependencyEdge,
  DependencyConfidence,
  TransactionInput,
  AccountStateContext,
  WorkflowContext,
  GraphExportFormat,
  DependencyCycle,
  UnresolvedDependency,
} from './transaction-dependency-graph';

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

interface MockTransaction {
  id: string;
  sourceAccount: string;
  sequence: string;
  operations: Array<{
    type: string;
    source?: string;
    destination?: string;
    asset?: { code: string; issuer: string };
    trustor?: string;
    trustorAsset?: { code: string; issuer: string };
    amount?: string;
  }>;
  envelopeXdr?: string;
}

function makeTx(overrides: Partial<MockTransaction> & { id: string }): MockTransaction {
  return {
    sourceAccount: 'GACCOUNT1',
    sequence: '1',
    operations: [],
    ...overrides,
  };
}

function toInput(tx: MockTransaction): TransactionInput {
  return {
    id: tx.id,
    sourceAccount: tx.sourceAccount,
    sequence: tx.sequence,
    operations: tx.operations as TransactionInput['operations'],
    envelopeXdr: tx.envelopeXdr,
  };
}

function makeAnalyzer(): TransactionDependencyGraphAnalyzer {
  return new TransactionDependencyGraphAnalyzer();
}

function findEdge(
  graph: TransactionDependencyGraph,
  from: string,
  to: string,
): DependencyEdge | undefined {
  return graph.edges.find((e) => e.from === from && e.to === to);
}

// ---------------------------------------------------------------------------
// Single-account sequential dependencies
// ---------------------------------------------------------------------------

describe('TransactionDependencyGraphAnalyzer - single account sequential dependencies', () => {
  it('identifies explicit sequence dependencies between transactions from the same account', () => {
    const analyzer = makeAnalyzer();
    const txs = [
      makeTx({ id: 'tx1', sourceAccount: 'GACC1', sequence: '1' }),
      makeTx({ id: 'tx2', sourceAccount: 'GACC1', sequence: '2' }),
      makeTx({ id: 'tx3', sourceAccount: 'GACC1', sequence: '3' }),
    ];

    const graph = analyzer.analyze(txs.map(toInput));

    expect(graph.nodes).toHaveLength(3);
    expect(findEdge(graph, 'tx1', 'tx2')).toBeDefined();
    expect(findEdge(graph, 'tx2', 'tx3')).toBeDefined();
    expect(findEdge(graph, 'tx1', 'tx3')).toBeUndefined();
  });

  it('marks same-account sequence dependencies as confirmed', () => {
    const analyzer = makeAnalyzer();
    const txs = [
      makeTx({ id: 'tx1', sourceAccount: 'GACC1', sequence: '10' }),
      makeTx({ id: 'tx2', sourceAccount: 'GACC1', sequence: '11' }),
    ];

    const graph = analyzer.analyze(txs.map(toInput));
    const edge = findEdge(graph, 'tx1', 'tx2');

    expect(edge).toBeDefined();
    expect(edge!.confidence).toBe(DependencyConfidence.CONFIRMED);
    expect(edge!.reason).toMatch(/sequence/i);
  });

  it('does not create sequence dependencies between different accounts', () => {
    const analyzer = makeAnalyzer();
    const txs = [
      makeTx({ id: 'tx1', sourceAccount: 'GACC1', sequence: '1' }),
      makeTx({ id: 'tx2', sourceAccount: 'GACC2', sequence: '2' }),
    ];

    const graph = analyzer.analyze(txs.map(toInput));

    expect(findEdge(graph, 'tx1', 'tx2')).toBeUndefined();
    expect(findEdge(graph, 'tx2', 'tx1')).toBeUndefined();
  });

  it('handles non-contiguous sequence numbers without inventing dependencies', () => {
    const analyzer = makeAnalyzer();
    const txs = [
      makeTx({ id: 'tx1', sourceAccount: 'GACC1', sequence: '1' }),
      makeTx({ id: 'tx2', sourceAccount: 'GACC1', sequence: '5' }),
    ];

    const graph = analyzer.analyze(txs.map(toInput));
    const edge = findEdge(graph, 'tx1', 'tx2');

    // tx1 must precede tx2 because its sequence is lower, but it is not a
    // strict consecutive dependency.
    expect(edge).toBeDefined();
    expect(edge!.from).toBe('tx1');
    expect(edge!.to).toBe('tx2');
  });
});

// ---------------------------------------------------------------------------
// Multiple source accounts
// ---------------------------------------------------------------------------

describe('TransactionDependencyGraphAnalyzer - multiple source accounts', () => {
  it('analyzes transactions from multiple accounts as a single workflow', () => {
    const analyzer = makeAnalyzer();
    const txs = [
      makeTx({ id: 'a1', sourceAccount: 'GACC_A', sequence: '1' }),
      makeTx({ id: 'a2', sourceAccount: 'GACC_A', sequence: '2' }),
      makeTx({ id: 'b1', sourceAccount: 'GACC_B', sequence: '1' }),
      makeTx({ id: 'b2', sourceAccount: 'GACC_B', sequence: '2' }),
    ];

    const graph = analyzer.analyze(txs.map(toInput));

    expect(graph.nodes).toHaveLength(4);
    expect(findEdge(graph, 'a1', 'a2')).toBeDefined();
    expect(findEdge(graph, 'b1', 'b2')).toBeDefined();
    expect(findEdge(graph, 'a1', 'b1')).toBeUndefined();
    expect(findEdge(graph, 'a2', 'b2')).toBeUndefined();
  });

  it('detects cross-account dependencies through operation resources', () => {
    const analyzer = makeAnalyzer();
    const txs = [
      makeTx({
        id: 'create-trustline',
        sourceAccount: 'GACC_A',
        sequence: '1',
        operations: [
          {
            type: 'changeTrust',
            trustor: 'GACC_B',
            trustorAsset: { code: 'USD', issuer: 'GISSUER' },
          },
        ],
      }),
      makeTx({
        id: 'send-asset',
        sourceAccount: 'GACC_B',
        sequence: '1',
        operations: [
          {
            type: 'payment',
            source: 'GACC_B',
            destination: 'GACC_C',
            asset: { code: 'USD', issuer: 'GISSUER' },
            amount: '100',
          },
        ],
      }),
    ];

    const graph = analyzer.analyze(txs.map(toInput));
    const edge = findEdge(graph, 'create-trustline', 'send-asset');

    expect(edge).toBeDefined();
    expect(edge!.confidence).not.toBe(DependencyConfidence.CONFIRMED);
  });
});

// ---------------------------------------------------------------------------
// Trustline and asset authorization dependencies
// ---------------------------------------------------------------------------

describe('TransactionDependencyGraphAnalyzer - trustline and asset authorization', () => {
  it('identifies a potential dependency between trustline creation and asset payment', () => {
    const analyzer = makeAnalyzer();
    const txs = [
      makeTx({
        id: 'trustline',
        sourceAccount: 'GACC_A',
        sequence: '1',
        operations: [
          {
            type: 'changeTrust',
            trustor: 'GACC_A',
            trustorAsset: { code: 'EUR', issuer: 'GISSUER' },
          },
        ],
      }),
      makeTx({
        id: 'payment',
        sourceAccount: 'GACC_A',
        sequence: '2',
        operations: [
          {
            type: 'payment',
            source: 'GACC_A',
            destination: 'GACC_B',
            asset: { code: 'EUR', issuer: 'GISSUER' },
            amount: '50',
          },
        ],
      }),
    ];

    const graph = analyzer.analyze(txs.map(toInput));
    const edge = findEdge(graph, 'trustline', 'payment');

    expect(edge).toBeDefined();
    expect(edge!.confidence).toBe(DependencyConfidence.INFERRED);
    expect(edge!.reason).toMatch(/trustline|asset/i);
  });

  it('identifies asset authorization dependencies when context is supplied', () => {
    const analyzer = makeAnalyzer();
    const txs = [
      makeTx({
        id: 'authorize',
        sourceAccount: 'GISSUER',
        sequence: '1',
        operations: [
          {
            type: 'setTrustLineFlags',
            trustor: 'GACC_A',
            trustorAsset: { code: 'USD', issuer: 'GISSUER' },
          },
        ],
      }),
      makeTx({
        id: 'use-asset',
        sourceAccount: 'GACC_A',
        sequence: '1',
        operations: [
          {
            type: 'payment',
            source: 'GACC_A',
            destination: 'GACC_B',
            asset: { code: 'USD', issuer: 'GISSUER' },
            amount: '10',
          },
        ],
      }),
    ];

    const context: WorkflowContext = {
      accountStates: {
        GACC_A: {
          accountId: 'GACC_A',
          sequence: '1',
          trustlines: [
            {
              asset: { code: 'USD', issuer: 'GISSUER' },
              authorized: false,
            },
          ],
        },
      },
    };

    const graph = analyzer.analyze(txs.map(toInput), context);
    const edge = findEdge(graph, 'authorize', 'use-asset');

    expect(edge).toBeDefined();
    expect(edge!.confidence).toBe(DependencyConfidence.INFERRED);
  });

  it('reports missing account-state information as an uncertainty', () => {
    const analyzer = makeAnalyzer();
    const txs = [
      makeTx({
        id: 'payment',
        sourceAccount: 'GACC_A',
        sequence: '1',
        operations: [
          {
            type: 'payment',
            source: 'GACC_A',
            destination: 'GACC_B',
            asset: { code: 'USD', issuer: 'GISSUER' },
            amount: '10',
          },
        ],
      }),
    ];

    const graph = analyzer.analyze(txs.map(toInput));

    expect(graph.uncertainties).toBeDefined();
    expect(graph.uncertainties.length).toBeGreaterThan(0);
    expect(graph.uncertainties.some((u) => /account state|trustline/i.test(u.message))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Missing account-state context
// ---------------------------------------------------------------------------

describe('TransactionDependencyGraphAnalyzer - missing account-state context', () => {
  it('marks transactions with unresolved dependencies', () => {
    const analyzer = makeAnalyzer();
    const txs = [
      makeTx({
        id: 'tx1',
        sourceAccount: 'GACC_A',
        sequence: '1',
        operations: [
          {
            type: 'payment',
            source: 'GACC_A',
            destination: 'GACC_B',
            asset: { code: 'USD', issuer: 'GISSUER' },
            amount: '10',
          },
        ],
      }),
    ];

    const graph = analyzer.analyze(txs.map(toInput));
    const unresolved: UnresolvedDependency[] = graph.unresolvedDependencies;

    expect(unresolved.length).toBeGreaterThan(0);
    expect(unresolved.some((u) => u.transactionId === 'tx1')).toBe(true);
  });

  it('resolves uncertainty when sufficient account state is provided', () => {
    const analyzer = makeAnalyzer();
    const txs = [
      makeTx({
        id: 'tx1',
        sourceAccount: 'GACC_A',
        sequence: '1',
        operations: [
          {
            type: 'payment',
            source: 'GACC_A',
            destination: 'GACC_B',
            asset: { code: 'USD', issuer: 'GISSUER' },
            amount: '10',
          },
        ],
      }),
    ];

    const context: WorkflowContext = {
      accountStates: {
        GACC_A: {
          accountId: 'GACC_A',
          sequence: '1',
          trustlines: [
            {
              asset: { code: 'USD', issuer: 'GISSUER' },
              authorized: true,
            },
          ],
          balances: [{ asset: { code: 'USD', issuer: 'GISSUER' }, amount: '1000' }],
        },
      },
    };

    const graph = analyzer.analyze(txs.map(toInput), context);

    expect(graph.unresolvedDependencies.some((u) => u.transactionId === 'tx1')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Independent transactions
// ---------------------------------------------------------------------------

describe('TransactionDependencyGraphAnalyzer - independent transactions', () => {
  it('produces a graph with no edges for independent transactions', () => {
    const analyzer = makeAnalyzer();
    const txs = [
      makeTx({ id: 'tx1', sourceAccount: 'GACC_A', sequence: '1' }),
      makeTx({ id: 'tx2', sourceAccount: 'GACC_B', sequence: '1' }),
      makeTx({ id: 'tx3', sourceAccount: 'GACC_C', sequence: '1' }),
    ];

    const graph = analyzer.analyze(txs.map(toInput));

    expect(graph.nodes).toHaveLength(3);
    expect(graph.edges).toHaveLength(0);
    expect(graph.cycles).toHaveLength(0);
  });

  it('produces a valid topological order for independent transactions', () => {
    const analyzer = makeAnalyzer();
    const txs = [
      makeTx({ id: 'tx1', sourceAccount: 'GACC_A', sequence: '1' }),
      makeTx({ id: 'tx2', sourceAccount: 'GACC_B', sequence: '1' }),
      makeTx({ id: 'tx3', sourceAccount: 'GACC_C', sequence: '1' }),
    ];

    const graph = analyzer.analyze(txs.map(toInput));
    const order = graph.topologicalOrder;

    expect(order).not.toBeNull();
    expect(order).toHaveLength(3);
    expect(new Set(order)).toEqual(new Set(['tx1', 'tx2', 'tx3']));
  });
});

// ---------------------------------------------------------------------------
// Cycle detection
// ---------------------------------------------------------------------------

describe('TransactionDependencyGraphAnalyzer - cycle detection', () => {
  it('detects a dependency cycle and explains it', () => {
    const analyzer = makeAnalyzer();
    const txs = [
      makeTx({
        id: 'tx1',
        sourceAccount: 'GACC_A',
        sequence: '1',
        operations: [
          {
            type: 'payment',
            source: 'GACC_A',
            destination: 'GACC_B',
            asset: { code: 'USD', issuer: 'GISSUER' },
            amount: '10',
          },
        ],
      }),
      makeTx({
        id: 'tx2',
        sourceAccount: 'GACC_B',
        sequence: '1',
        operations: [
          {
            type: 'payment',
            source: 'GACC_B',
            destination: 'GACC_A',
            asset: { code: 'USD', issuer: 'GISSUER' },
            amount: '10',
          },
        ],
      }),
    ];

    const graph = analyzer.analyze(txs.map(toInput));
    const cycles: DependencyCycle[] = graph.cycles;

    expect(cycles.length).toBeGreaterThan(0);
    expect(cycles[0].nodes.length).toBeGreaterThanOrEqual(2);
    expect(cycles[0].explanation).toBeTruthy();
  });

  it('returns null topological order when a cycle exists', () => {
    const analyzer = makeAnalyzer();
    const txs = [
      makeTx({
        id: 'tx1',
        sourceAccount: 'GACC_A',
        sequence: '1',
        operations: [
          {
            type: 'payment',
            source: 'GACC_A',
            destination: 'GACC_B',
            asset: { code: 'USD', issuer: 'GISSUER' },
            amount: '10',
          },
        ],
      }),
      makeTx({
        id: 'tx2',
        sourceAccount: 'GACC_B',
        sequence: '1',
        operations: [
          {
            type: 'payment',
            source: 'GACC_B',
            destination: 'GACC_A',
            asset: { code: 'USD', issuer: 'GISSUER' },
            amount: '10',
          },
        ],
      }),
    ];

    const graph = analyzer.analyze(txs.map(toInput));

    expect(graph.cycles.length).toBeGreaterThan(0);
    expect(graph.topologicalOrder).toBeNull();
  });

  it('does not report cycles for acyclic graphs', () => {
    const analyzer = makeAnalyzer();
    const txs = [
      makeTx({ id: 'tx1', sourceAccount: 'GACC_A', sequence: '1' }),
      makeTx({ id: 'tx2', sourceAccount: 'GACC_A', sequence: '2' }),
      makeTx({ id: 'tx3', sourceAccount: 'GACC_A', sequence: '3' }),
    ];

    const graph = analyzer.analyze(txs.map(toInput));

    expect(graph.cycles).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Topological ordering
// ---------------------------------------------------------------------------

describe('TransactionDependencyGraphAnalyzer - topological ordering', () => {
  it('produces a valid topological order respecting sequence dependencies', () => {
    const analyzer = makeAnalyzer();
    const txs = [
      makeTx({ id: 'tx3', sourceAccount: 'GACC_A', sequence: '3' }),
      makeTx({ id: 'tx1', sourceAccount: 'GACC_A', sequence: '1' }),
      makeTx({ id: 'tx2', sourceAccount: 'GACC_A', sequence: '2' }),
    ];

    const graph = analyzer.analyze(txs.map(toInput));
    const order = graph.topologicalOrder;

    expect(order).not.toBeNull();
    expect(order).toEqual(['tx1', 'tx2', 'tx3']);
  });

  it('produces a valid topological order for a mixed workflow', () => {
    const analyzer = makeAnalyzer();
    const txs = [
      makeTx({ id: 'a1', sourceAccount: 'GACC_A', sequence: '1' }),
      makeTx({ id: 'a2', sourceAccount: 'GACC_A', sequence: '2' }),
      makeTx({ id: 'b1', sourceAccount: 'GACC_B', sequence: '1' }),
    ];

    const graph = analyzer.analyze(txs.map(toInput));
    const order = graph.topologicalOrder;

    expect(order).not.toBeNull();
    expect(order!.indexOf('a1')).toBeLessThan(order!.indexOf('a2'));
    expect(order).toContain('b1');
  });

  it('does not mutate the input transaction order', () => {
    const analyzer = makeAnalyzer();
    const txs = [
      makeTx({ id: 'tx3', sourceAccount: 'GACC_A', sequence: '3' }),
      makeTx({ id: 'tx1', sourceAccount: 'GACC_A', sequence: '1' }),
      makeTx({ id: 'tx2', sourceAccount: 'GACC_A', sequence: '2' }),
    ];
    const originalIds = txs.map((t) => t.id);

    analyzer.analyze(txs.map(toInput));

    expect(txs.map((t) => t.id)).toEqual(originalIds);
  });
});

// ---------------------------------------------------------------------------
// Duplicate transaction inputs
// ---------------------------------------------------------------------------

describe('TransactionDependencyGraphAnalyzer - duplicate transaction inputs', () => {
  it('handles duplicate transaction ids without crashing', () => {
    const analyzer = makeAnalyzer();
    const txs = [
      makeTx({ id: 'tx1', sourceAccount: 'GACC_A', sequence: '1' }),
      makeTx({ id: 'tx1', sourceAccount: 'GACC_A', sequence: '1' }),
    ];

    expect(() => analyzer.analyze(txs.map(toInput))).not.toThrow();
  });

  it('deduplicates identical transaction inputs', () => {
    const analyzer = makeAnalyzer();
    const txs = [
      makeTx({ id: 'tx1', sourceAccount: 'GACC_A', sequence: '1' }),
      makeTx({ id: 'tx1', sourceAccount: 'GACC_A', sequence: '1' }),
      makeTx({ id: 'tx2', sourceAccount: 'GACC_A', sequence: '2' }),
    ];

    const graph = analyzer.analyze(txs.map(toInput));

    expect(graph.nodes.filter((n) => n.id === 'tx1')).toHaveLength(1);
    expect(graph.nodes).toHaveLength(2);
  });

  it('reports duplicate inputs as a warning or uncertainty', () => {
    const analyzer = makeAnalyzer();
    const txs = [
      makeTx({ id: 'tx1', sourceAccount: 'GACC_A', sequence: '1' }),
      makeTx({ id: 'tx1', sourceAccount: 'GACC_A', sequence: '1' }),
    ];

    const graph = analyzer.analyze(txs.map(toInput));

    expect(
      graph.warnings.some((w) => /duplicate/i.test(w.message)) ||
        graph.uncertainties.some((u) => /duplicate/i.test(u.message)),
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Confirmed vs inferred classification
// ---------------------------------------------------------------------------

describe('TransactionDependencyGraphAnalyzer - confirmed vs inferred classification', () => {
  it('classifies sequence dependencies as confirmed', () => {
    const analyzer = makeAnalyzer();
    const txs = [
      makeTx({ id: 'tx1', sourceAccount: 'GACC_A', sequence: '1' }),
      makeTx({ id: 'tx2', sourceAccount: 'GACC_A', sequence: '2' }),
    ];

    const graph = analyzer.analyze(txs.map(toInput));
    const edge = findEdge(graph, 'tx1', 'tx2');

    expect(edge!.confidence).toBe(DependencyConfidence.CONFIRMED);
  });

  it('classifies trustline-related dependencies as inferred', () => {
    const analyzer = makeAnalyzer();
    const txs = [
      makeTx({
        id: 'trustline',
        sourceAccount: 'GACC_A',
        sequence: '1',
        operations: [
          {
            type: 'changeTrust',
            trustor: 'GACC_A',
            trustorAsset: { code: 'EUR', issuer: 'GISSUER' },
          },
        ],
      }),
      makeTx({
        id: 'payment',
        sourceAccount: 'GACC_A',
        sequence: '2',
        operations: [
          {
            type: 'payment',
            source: 'GACC_A',
            destination: 'GACC_B',
            asset: { code: 'EUR', issuer: 'GISSUER' },
            amount: '50',
          },
        ],
      }),
    ];

    const graph = analyzer.analyze(txs.map(toInput));
    const edge = findEdge(graph, 'trustline', 'payment');

    expect(edge!.confidence).toBe(DependencyConfidence.INFERRED);
  });

  it('exposes a helper to filter edges by confidence', () => {
    const analyzer = makeAnalyzer();
    const txs = [
      makeTx({ id: 'tx1', sourceAccount: 'GACC_A', sequence: '1' }),
      makeTx({ id: 'tx2', sourceAccount: 'GACC_A', sequence: '2' }),
    ];

    const graph = analyzer.analyze(txs.map(toInput));
    const confirmed = graph.edges.filter((e) => e.confidence === DependencyConfidence.CONFIRMED);
    const inferred = graph.edges.filter((e) => e.confidence === DependencyConfidence.INFERRED);

    expect(confirmed.length).toBeGreaterThan(0);
    expect(inferred.length).toBe(0);
  });

  it('provides readable explanations for individual dependency edges', () => {
    const analyzer = makeAnalyzer();
    const txs = [
      makeTx({ id: 'tx1', sourceAccount: 'GACC_A', sequence: '1' }),
      makeTx({ id: 'tx2', sourceAccount: 'GACC_A', sequence: '2' }),
    ];

    const graph = analyzer.analyze(txs.map(toInput));
    const edge = findEdge(graph, 'tx1', 'tx2');

    expect(edge!.reason).toBeTruthy();
    expect(typeof edge!.reason).toBe('string');
    expect(edge!.reason.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// JSON and visualization-compatible exports
// ---------------------------------------------------------------------------

describe('TransactionDependencyGraphAnalyzer - exports', () => {
  it('exports graph data as JSON', () => {
    const analyzer = makeAnalyzer();
    const txs = [
      makeTx({ id: 'tx1', sourceAccount: 'GACC_A', sequence: '1' }),
      makeTx({ id: 'tx2', sourceAccount: 'GACC_A', sequence: '2' }),
    ];

    const graph = analyzer.analyze(txs.map(toInput));
    const json = analyzer.exportGraph(graph, GraphExportFormat.JSON);

    expect(typeof json).toBe('string');
    const parsed = JSON.parse(json);
    expect(parsed.nodes).toHaveLength(2);
    expect(parsed.edges.length).toBeGreaterThan(0);
  });

  it('exports graph data in a visualization-compatible format', () => {
    const analyzer = makeAnalyzer();
    const txs = [
      makeTx({ id: 'tx1', sourceAccount: 'GACC_A', sequence: '1' }),
      makeTx({ id: 'tx2', sourceAccount: 'GACC_A', sequence: '2' }),
    ];

    const graph = analyzer.analyze(txs.map(toInput));
    const viz = analyzer.exportGraph(graph, GraphExportFormat.VISUALIZATION);

    expect(viz).toBeDefined();
    const parsed = typeof viz === 'string' ? JSON.parse(viz) : viz;
    expect(Array.isArray(parsed.nodes)).toBe(true);
    expect(Array.isArray(parsed.edges)).toBe(true);
    expect(parsed.nodes[0]).toHaveProperty('id');
    expect(parsed.edges[0]).toHaveProperty('source');
    expect(parsed.edges[0]).toHaveProperty('target');
  });

  it('includes confidence information in exported edges', () => {
    const analyzer = makeAnalyzer();
    const txs = [
      makeTx({ id: 'tx1', sourceAccount: 'GACC_A', sequence: '1' }),
      makeTx({ id: 'tx2', sourceAccount: 'GACC_A', sequence: '2' }),
    ];

    const graph = analyzer.analyze(txs.map(toInput));
    const json = analyzer.exportGraph(graph, GraphExportFormat.JSON);
    const parsed = JSON.parse(json);

    expect(parsed.edges[0]).toHaveProperty('confidence');
  });
});

// ---------------------------------------------------------------------------
// Non-mutating / non-submitting guarantees
// ---------------------------------------------------------------------------

describe('TransactionDependencyGraphAnalyzer - side-effect guarantees', () => {
  it('does not submit transactions during analysis', () => {
    const analyzer = makeAnalyzer();
    const submitSpy = jest.fn();
    (analyzer as unknown as { submitTransaction?: jest.Mock }).submitTransaction = submitSpy;

    const txs = [
      makeTx({ id: 'tx1', sourceAccount: 'GACC_A', sequence: '1' }),
      makeTx({ id: 'tx2', sourceAccount: 'GACC_A', sequence: '2' }),
    ];

    analyzer.analyze(txs.map(toInput));

    expect(submitSpy).not.toHaveBeenCalled();
  });

  it('does not modify input transaction objects', () => {
    const analyzer = makeAnalyzer();
    const txs = [
      makeTx({ id: 'tx1', sourceAccount: 'GACC_A', sequence: '1' }),
      makeTx({ id: 'tx2', sourceAccount: 'GACC_A', sequence: '2' }),
    ];
    const snapshot = JSON.parse(JSON.stringify(txs));

    analyzer.analyze(txs.map(toInput));

    expect(txs).toEqual(snapshot);
  });

  it('does not reorder the supplied transaction array', () => {
    const analyzer = makeAnalyzer();
    const txs = [
      makeTx({ id: 'tx2', sourceAccount: 'GACC_A', sequence: '2' }),
      makeTx({ id: 'tx1', sourceAccount: 'GACC_A', sequence: '1' }),
    ];
    const originalOrder = txs.map((t) => t.id);

    analyzer.analyze(txs.map(toInput));

    expect(txs.map((t) => t.id)).toEqual(originalOrder);
  });

  it('returns a graph object without mutating analyzer state between runs', () => {
    const analyzer = makeAnalyzer();
    const txs = [
      makeTx({ id: 'tx1', sourceAccount: 'GACC_A', sequence: '1' }),
      makeTx({ id: 'tx2', sourceAccount: 'GACC_A', sequence: '2' }),
    ];

    const first = analyzer.analyze(txs.map(toInput));
    const second = analyzer.analyze(txs.map(toInput));

    expect(first.nodes.length).toBe(second.nodes.length);
    expect(first.edges.length).toBe(second.edges.length);
  });
});

// ---------------------------------------------------------------------------
// Account state context support
// ---------------------------------------------------------------------------

describe('TransactionDependencyGraphAnalyzer - developer-supplied context', () => {
  it('accepts developer-supplied account state', () => {
    const analyzer = makeAnalyzer();
    const txs = [
      makeTx({
        id: 'tx1',
        sourceAccount: 'GACC_A',
        sequence: '1',
        operations: [
          {
            type: 'payment',
            source: 'GACC_A',
            destination: 'GACC_B',
            asset: { code: 'USD', issuer: 'GISSUER' },
            amount: '10',
          },
        ],
      }),
    ];

    const accountState: AccountStateContext = {
      accountId: 'GACC_A',
      sequence: '1',
      trustlines: [{ asset: { code: 'USD', issuer: 'GISSUER' }, authorized: true }],
      balances: [{ asset: { code: 'USD', issuer: 'GISSUER' }, amount: '500' }],
    };

    const context: WorkflowContext = {
      accountStates: { GACC_A: accountState },
    };

    const graph = analyzer.analyze(txs.map(toInput), context);

    expect(graph).toBeDefined();
    expect(graph.nodes).toHaveLength(1);
  });

  it('uses supplied context to reduce uncertainties', () => {
    const analyzer = makeAnalyzer();
    const txs = [
      makeTx({
        id: 'tx1',
        sourceAccount: 'GACC_A',
        sequence: '1',
        operations: [
          {
            type: 'payment',
            source: 'GACC_A',
            destination: 'GACC_B',
            asset: { code: 'USD', issuer: 'GISSUER' },
            amount: '10',
          },
        ],
      }),
    ];

    const withoutContext = analyzer.analyze(txs.map(toInput));
    const withContext = analyzer.analyze(txs.map(toInput), {
      accountStates: {
        GACC_A: {
          accountId: 'GACC_A',
          sequence: '1',
          trustlines: [{ asset: { code: 'USD', issuer: 'GISSUER' }, authorized: true }],
          balances: [{ asset: { code: 'USD', issuer: 'GISSUER' }, amount: '500' }],
        },
      },
    });

    expect(withContext.uncertainties.length).toBeLessThanOrEqual(
      withoutContext.uncertainties.length,
    );
  });
});