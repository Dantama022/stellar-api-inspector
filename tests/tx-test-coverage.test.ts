import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  CapabilityInventory,
  analyzeCoverage,
  analyzeCoverageFromDisk,
  evaluateThresholds,
  parseAnnotations,
  validateInventory,
} from '../src/services/tx-test-coverage';
import { formatCoverageReport } from '../src/cli/commands/issue-404';

const inventory: CapabilityInventory = {
  schemaVersion: '1.0.0',
  capabilities: [
    {
      id: 'operation.payment',
      category: 'operation',
      operationType: 'payment',
      description: 'Payments',
    },
    {
      id: 'operation.change-trust',
      category: 'operation',
      operationType: 'changeTrust',
      description: 'Trustlines',
    },
    {
      id: 'validation.memo',
      category: 'validation',
      description: 'Memos',
      requiredScenarios: ['positive', 'negative', 'boundary'],
    },
    { id: 'envelope.fee-bump', category: 'envelope', description: 'Fee bumps' },
  ],
};

// Built from a variable so the analyzer does not read these samples as real coverage.
const TAG = '@tx-' + 'capability';

const paymentTests = `
describe('payments', () => {
  // ${TAG} operation.payment positive
  it('sends a native payment', () => {});

  // ${TAG} operation.payment negative
  // ${TAG} validation.memo negative boundary
  it("rejects a 29-byte memo", () => {});

  // ${TAG} validation.memo positive
  test.each([1, 2])('accepts memo %s', () => {});
});
`;

const feeBumpTests = `
// ${TAG} envelope.fee-bump positive
it(\`wraps an inner transaction\`, () => {});

// ${TAG} envelope.fee-bump scary
it('uses an unknown scenario type', () => {});

// ${TAG} operation.unknown positive
it('references a missing capability', () => {});

// ${TAG} operation.change-trust positive
const notATest = 1;
`;

function parseAll() {
  const a = parseAnnotations(paymentTests, 'tests/payment.test.ts');
  const b = parseAnnotations(feeBumpTests, 'tests/fee-bump.test.ts');
  return {
    annotations: [...a.annotations, ...b.annotations],
    findings: [...a.findings, ...b.findings],
  };
}

describe('transaction test coverage analyzer (ISSUE-404)', () => {
  describe('annotation parsing', () => {
    it('associates annotations with the test directly below them', () => {
      const { annotations, findings } = parseAnnotations(paymentTests, 'tests/payment.test.ts');
      expect(findings).toEqual([]);
      expect(annotations).toEqual([
        {
          capabilityId: 'operation.payment',
          scenarios: ['positive'],
          file: 'tests/payment.test.ts',
          line: 3,
          test: 'sends a native payment',
        },
        expect.objectContaining({
          capabilityId: 'operation.payment',
          test: 'rejects a 29-byte memo',
        }),
        expect.objectContaining({
          capabilityId: 'validation.memo',
          scenarios: ['negative', 'boundary'],
        }),
        expect.objectContaining({ capabilityId: 'validation.memo', test: 'accepts memo %s' }),
      ]);
    });

    it('warns about annotations that are not attached to a test', () => {
      const { annotations, findings } = parseAnnotations(feeBumpTests, 'tests/fee-bump.test.ts');
      expect(annotations.map((a) => a.capabilityId)).not.toContain('operation.change-trust');
      expect(findings).toEqual([
        expect.objectContaining({
          code: 'ANNOTATION_WITHOUT_TEST',
          line: 11,
          file: 'tests/fee-bump.test.ts',
        }),
      ]);
    });
  });

  describe('coverage', () => {
    const { annotations, findings } = parseAll();
    const report = analyzeCoverage(inventory, annotations, {}, findings);
    const cap = (id: string) => report.capabilities.find((c) => c.id === id)!;

    it('reports fully covered capabilities with test references as evidence', () => {
      expect(cap('operation.payment')).toMatchObject({ status: 'covered', missingScenarios: [] });
      expect(cap('operation.payment').tests.positive).toEqual([
        { file: 'tests/payment.test.ts', line: 3, test: 'sends a native payment' },
      ]);
      expect(cap('validation.memo').status).toBe('covered');
    });

    it('separates positive, negative and boundary coverage', () => {
      const memo = cap('validation.memo').tests;
      expect(memo.positive.map((t) => t.test)).toEqual(['accepts memo %s']);
      expect(memo.negative.map((t) => t.test)).toEqual(['rejects a 29-byte memo']);
      expect(memo.boundary.map((t) => t.test)).toEqual(['rejects a 29-byte memo']);
      expect(report.summary.scenarios).toEqual({
        positive: { required: 4, covered: 3 },
        negative: { required: 4, covered: 2 },
        boundary: { required: 1, covered: 1 },
      });
    });

    it('identifies partial and uncovered capabilities without calling them broken', () => {
      expect(cap('envelope.fee-bump')).toMatchObject({
        status: 'partial',
        missingScenarios: ['negative'],
      });
      expect(cap('operation.change-trust')).toMatchObject({
        status: 'uncovered',
        missingScenarios: ['positive', 'negative'],
      });
      const untested = report.findings.find((f) => f.code === 'CAPABILITY_UNTESTED');
      expect(untested).toMatchObject({
        capabilityId: 'operation.change-trust',
        severity: 'warning',
      });
      expect(untested!.message).toMatch(/not proof that it is broken/);
    });

    it('reports invalid test metadata', () => {
      const codes = report.findings.map((f) => f.code);
      expect(codes).toEqual(
        expect.arrayContaining([
          'UNKNOWN_CAPABILITY',
          'UNKNOWN_SCENARIO_TYPE',
          'ANNOTATION_WITHOUT_TEST',
        ]),
      );
      expect(report.findings.find((f) => f.code === 'UNKNOWN_CAPABILITY')!.message).toContain(
        'operation.unknown',
      );
    });

    it('summarizes coverage and counts each annotated test once', () => {
      expect(report.summary).toMatchObject({
        capabilities: 4,
        covered: 2,
        partial: 1,
        uncovered: 1,
        coveragePercent: 50,
        annotatedTests: 6,
      });
    });

    it('warns when a new capability is added without tests', () => {
      const extended: CapabilityInventory = {
        ...inventory,
        capabilities: [
          ...inventory.capabilities,
          {
            id: 'operation.clawback',
            category: 'operation',
            operationType: 'clawback',
            description: 'Clawback',
          },
        ],
      };
      const next = analyzeCoverage(extended, annotations);
      expect(next.findings).toContainEqual(
        expect.objectContaining({
          code: 'CAPABILITY_UNTESTED',
          capabilityId: 'operation.clawback',
        }),
      );
    });

    it('is deterministic regardless of annotation order', () => {
      const shuffled = analyzeCoverage(inventory, [...annotations].reverse(), {}, findings);
      expect(JSON.stringify(shuffled)).toBe(JSON.stringify(report));
    });
  });

  describe('filters', () => {
    const { annotations } = parseAll();

    it('filters by category and operation type', () => {
      expect(
        analyzeCoverage(inventory, annotations, { category: 'operation' }).capabilities.map(
          (c) => c.id,
        ),
      ).toEqual(['operation.payment', 'operation.change-trust']);
      expect(
        analyzeCoverage(inventory, annotations, { operationType: 'payment' }).capabilities.map(
          (c) => c.id,
        ),
      ).toEqual(['operation.payment']);
    });

    it('filters by test category', () => {
      const boundary = analyzeCoverage(inventory, annotations, { scenario: 'boundary' });
      expect(boundary.capabilities.map((c) => c.id)).toEqual(['validation.memo']);
      expect(boundary.capabilities[0].requiredScenarios).toEqual(['boundary']);

      const negative = analyzeCoverage(inventory, annotations, { scenario: 'negative' });
      expect(negative.capabilities.find((c) => c.id === 'envelope.fee-bump')!.status).toBe(
        'uncovered',
      );
    });
  });

  describe('thresholds', () => {
    const { annotations } = parseAll();
    const report = analyzeCoverage(inventory, annotations);

    it('enforces a minimum coverage percentage', () => {
      expect(evaluateThresholds(report, { minCoverage: 50 })).toEqual([]);
      expect(evaluateThresholds(report, { minCoverage: 75 })).toEqual([
        'Capability coverage 50% is below the required 75%.',
      ]);
    });

    it('can fail when any capability is uncovered', () => {
      expect(evaluateThresholds(report, { failOnUncovered: true })).toEqual([
        '1 capability(ies) have no associated tests.',
      ]);
      expect(evaluateThresholds(report, {})).toEqual([]);
    });
  });

  describe('inventory validation', () => {
    it('accepts the maintained inventory', () => {
      const repoInventory = JSON.parse(
        fs.readFileSync(path.join(__dirname, 'transaction-capabilities.json'), 'utf8'),
      );
      expect(validateInventory(repoInventory)).toEqual([]);
    });

    it('rejects invalid inventories', () => {
      const errors = validateInventory({
        schemaVersion: '2',
        capabilities: [
          { id: 'Bad Id', category: 'operation', description: 'x' },
          { id: 'a.b', category: 'magic', description: '' },
          { id: 'a.b', category: 'validation', description: 'dup', requiredScenarios: ['happy'] },
        ],
      }).join('\n');
      expect(errors).toMatch(/schemaVersion/);
      expect(errors).toMatch(/capabilities\[0\]\.id must be a lowercase dotted identifier/);
      expect(errors).toMatch(/capabilities\[0\]\.operationType is required/);
      expect(errors).toMatch(/capabilities\[1\]\.category must be one of/);
      expect(errors).toMatch(/capabilities\[1\]\.description is required/);
      expect(errors).toMatch(/capabilities\[2\]\.id "a\.b" is duplicated/);
      expect(errors).toMatch(/unknown type "happy"/);
      expect(validateInventory(null)).toEqual([
        'Inventory must be an object with a "capabilities" array.',
      ]);
    });
  });

  describe('disk analysis and output', () => {
    let dir: string;
    beforeAll(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tx-coverage-'));
      fs.mkdirSync(path.join(dir, 'tests', 'nested'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'tests', 'payment.test.ts'), paymentTests);
      fs.writeFileSync(path.join(dir, 'tests', 'nested', 'fee-bump.spec.ts'), feeBumpTests);
      fs.writeFileSync(
        path.join(dir, 'tests', 'helper.ts'),
        `// ${TAG} operation.payment positive\n`,
      );
      fs.writeFileSync(path.join(dir, 'inventory.json'), JSON.stringify(inventory));
    });
    afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

    it('scans test files recursively and reports repo-relative paths', () => {
      const report = analyzeCoverageFromDisk({
        inventoryPath: path.join(dir, 'inventory.json'),
        testsDir: path.join(dir, 'tests'),
        rootDir: dir,
      });
      expect(report.summary.coveragePercent).toBe(50);
      const feeBump = report.capabilities.find((c) => c.id === 'envelope.fee-bump')!;
      expect(feeBump.tests.positive[0].file).toBe('tests/nested/fee-bump.spec.ts');
    });

    it('fails clearly on an invalid inventory file', () => {
      const bad = path.join(dir, 'bad.json');
      fs.writeFileSync(bad, JSON.stringify({ capabilities: [{}] }));
      expect(() => analyzeCoverageFromDisk({ inventoryPath: bad, testsDir: dir })).toThrow(
        /Invalid capability inventory/,
      );
    });

    it('renders terminal output consistent with the JSON report', () => {
      const report = analyzeCoverage(inventory, parseAll().annotations);
      const failures = evaluateThresholds(report, { minCoverage: 90 });
      const text = formatCoverageReport(report, failures);
      for (const c of report.capabilities) expect(text).toContain(c.id);
      expect(text).toContain(
        '4 capabilities: 2 covered, 1 partial, 1 uncovered (50% fully covered)',
      );
      expect(text).toContain('FAIL: Capability coverage 50% is below the required 90%.');
      expect(JSON.parse(JSON.stringify(report))).toEqual(report);
    });
  });
});
