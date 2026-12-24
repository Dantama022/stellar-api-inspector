/**
 * API Schema Compatibility Validator
 *
 * Validates captured or retrieved Horizon and Soroban RPC API responses against
 * explicitly defined, versioned response schemas. Helps developers identify
 * changes in response structures that could affect Stellar API Inspector
 * integrations.
 *
 * Design notes:
 * - Schemas are based on documented API structures (Horizon REST API and
 *   Soroban RPC JSON-RPC), not on assumptions about undocumented fields.
 * - Missing required fields and incompatible value types are reported as
 *   validation failures.
 * - Unexpected additional fields are collected separately so that
 *   forward-compatible API changes do not automatically produce failures.
 * - Strict mode reports unsupported additional fields as failures; the default
 *   forward-compatible mode reports them as informational findings only.
 */

export type SchemaTypeName =
  | 'string'
  | 'number'
  | 'integer'
  | 'boolean'
  | 'object'
  | 'array'
  | 'null'
  | 'any';

export interface FieldConstraint {
  /** Minimum numeric value (inclusive). */
  min?: number;
  /** Maximum numeric value (inclusive). */
  max?: number;
  /** Minimum string length (inclusive). */
  minLength?: number;
  /** Maximum string length (inclusive). */
  maxLength?: number;
  /** Allowed string values (enum). */
  enum?: ReadonlyArray<string | number | boolean | null>;
  /** Regular expression the string must match. */
  pattern?: RegExp;
}

export interface SchemaNode {
  /** Expected JSON type of the value. */
  type: SchemaTypeName;
  /** Human-readable description of the field. */
  description?: string;
  /** Whether the field must be present. Defaults to false for nested fields. */
  required?: boolean;
  /** Object property definitions (when type === 'object'). */
  properties?: Record<string, SchemaNode>;
  /** Schema for array items (when type === 'array'). */
  items?: SchemaNode;
  /** Constraints applied to scalar values. */
  constraints?: FieldConstraint;
  /** Allow additional properties not declared in `properties`. Defaults to true. */
  additionalProperties?: boolean;
}

export interface ResponseSchema {
  /** Stable schema identifier, e.g. "horizon.account". */
  id: string;
  /** Schema version, e.g. "1.0.0". */
  version: string;
  /** API family the schema describes. */
  api: 'horizon' | 'soroban-rpc';
  /** Human-readable description of the schema. */
  description: string;
  /** Root schema node describing the response body. */
  root: SchemaNode;
  /** Protocol / API compatibility assumptions documented for this schema. */
  compatibilityNotes: string;
}

export type ValidationMode = 'forward-compatible' | 'strict';

export type FindingSeverity = 'error' | 'warning' | 'info';

export interface ValidationFinding {
  /** JSON path to the offending value, e.g. "$.account_id" or "$.balances[0].balance". */
  path: string;
  /** Machine-readable finding code. */
  code:
    | 'MISSING_REQUIRED_FIELD'
    | 'TYPE_MISMATCH'
    | 'CONSTRAINT_VIOLATION'
    | 'UNKNOWN_FIELD'
    | 'UNSUPPORTED_SCHEMA_VERSION'
    | 'MALFORMED_INPUT';
  /** Severity of the finding. */
  severity: FindingSeverity;
  /** Human-readable message. */
  message: string;
  /** Expected value/type, when applicable. */
  expected?: string;
  /** Actual value/type, when applicable. */
  actual?: string;
}

export interface ValidationResult {
  /** Schema identifier used for validation. */
  schemaId: string;
  /** Schema version used for validation. */
  schemaVersion: string;
  /** API family of the schema. */
  api: 'horizon' | 'soroban-rpc';
  /** Validation mode used. */
  mode: ValidationMode;
  /** True when no error-severity findings were produced. */
  valid: boolean;
  /** All findings, including informational unknown-field findings. */
  findings: ValidationFinding[];
  /** Unknown additional fields collected separately from failures. */
  unknownFields: ValidationFinding[];
  /** Number of error-severity findings. */
  errorCount: number;
  /** Number of warning-severity findings. */
  warningCount: number;
}

/* -------------------------------------------------------------------------- */
/* Schema registry                                                            */
/* -------------------------------------------------------------------------- */

const SCHEMAS: ResponseSchema[] = [];

function registerSchema(schema: ResponseSchema): void {
  SCHEMAS.push(schema);
}

function objectNode(
  properties: Record<string, SchemaNode>,
  options: { required?: boolean; additionalProperties?: boolean; description?: string } = {},
): SchemaNode {
  return {
    type: 'object',
    properties,
    required: options.required,
    additionalProperties: options.additionalProperties ?? true,
    description: options.description,
  };
}

function arrayNode(items: SchemaNode, options: { required?: boolean; description?: string } = {}): SchemaNode {
  return {
    type: 'array',
    items,
    required: options.required,
    description: options.description,
  };
}

function stringNode(options: { required?: boolean; description?: string; constraints?: FieldConstraint } = {}): SchemaNode {
  return {
    type: 'string',
    required: options.required,
    description: options.description,
    constraints: options.constraints,
  };
}

function numberNode(options: { required?: boolean; description?: string; constraints?: FieldConstraint } = {}): SchemaNode {
  return {
    type: 'number',
    required: options.required,
    description: options.description,
    constraints: options.constraints,
  };
}

function integerNode(options: { required?: boolean; description?: string; constraints?: FieldConstraint } = {}): SchemaNode {
  return {
    type: 'integer',
    required: options.required,
    description: options.description,
    constraints: options.constraints,
  };
}

function booleanNode(options: { required?: boolean; description?: string } = {}): SchemaNode {
  return {
    type: 'boolean',
    required: options.required,
    description: options.description,
  };
}

/* -------------------------------------------------------------------------- */
/* Horizon schemas                                                            */
/* -------------------------------------------------------------------------- */

registerSchema({
  id: 'horizon.account',
  version: '1.0.0',
  api: 'horizon',
  description: 'Horizon GET /accounts/{account_id} response.',
  compatibilityNotes:
    'Based on the documented Horizon Account resource. Horizon may add new fields in ' +
    'minor releases; unknown fields are treated as informational in forward-compatible mode.',
  root: objectNode(
    {
      id: stringNode({ required: true, description: 'Account public key (G...).' }),
      account_id: stringNode({ required: true, description: 'Account public key (G...).' }),
      sequence: stringNode({ required: true, description: 'Current sequence number as a string.' }),
      subentry_count: integerNode({ required: true, constraints: { min: 0 } }),
      last_modified_ledger: integerNode({ required: true, constraints: { min: 0 } }),
      thresholds: objectNode(
        {
          low_threshold: integerNode({ required: true, constraints: { min: 0, max: 255 } }),
          med_threshold: integerNode({ required: true, constraints: { min: 0, max: 255 } }),
          high_threshold: integerNode({ required: true, constraints: { min: 0, max: 255 } }),
        },
        { required: true },
      ),
      flags: objectNode(
        {
          auth_required: booleanNode({ required: true }),
          auth_revocable: booleanNode({ required: true }),
          auth_immutable: booleanNode({ required: true }),
          auth_clawback_enabled: booleanNode({ required: false }),
        },
        { required: true },
      ),
      balances: arrayNode(
        objectNode({
          balance: stringNode({ required: true }),
          asset_type: stringNode({ required: true }),
          asset_code: stringNode({ required: false }),
          asset_issuer: stringNode({ required: false }),
          limit: stringNode({ required: false }),
          buying_liabilities: stringNode({ required: false }),
          selling_liabilities: stringNode({ required: false }),
          is_authorized: booleanNode({ required: false }),
          is_clawback_enabled: booleanNode({ required: false }),
        }),
        { required: true },
      ),
      signers: arrayNode(
        objectNode({
          weight: integerNode({ required: true, constraints: { min: 0, max: 255 } }),
          key: stringNode({ required: true }),
          type: stringNode({ required: true }),
        }),
        { required: false },
      ),
      data: objectNode({}, { required: false, additionalProperties: true }),
      num_sponsoring: integerNode({ required: false, constraints: { min: 0 } }),
      num_sponsored: integerNode({ required: false, constraints: { min: 0 } }),
      paging_token: stringNode({ required: false }),
    },
    { description: 'Horizon Account resource.' },
  ),
});

registerSchema({
  id: 'horizon.transaction',
  version: '1.0.0',
  api: 'horizon',
  description: 'Horizon GET /transactions/{hash} response.',
  compatibilityNotes:
    'Based on the documented Horizon Transaction resource. Fields such as ' +
    'fee_bump_transaction and inner_transaction are optional and only present for fee-bump transactions.',
  root: objectNode(
    {
      id: stringNode({ required: true }),
      hash: stringNode({ required: true }),
      ledger: integerNode({ required: true, constraints: { min: 0 } }),
      created_at: stringNode({ required: true }),
      source_account: stringNode({ required: true }),
      source_account_sequence: stringNode({ required: true }),
      fee_account: stringNode({ required: false }),
      fee_charged: stringNode({ required: true }),
      max_fee: stringNode({ required: true }),
      operation_count: integerNode({ required: true, constraints: { min: 0 } }),
      envelope_xdr: stringNode({ required: true }),
      result_xdr: stringNode({ required: true }),
      result_meta_xdr: stringNode({ required: true }),
      fee_meta_xdr: stringNode({ required: true }),
      memo_type: stringNode({ required: true }),
      memo: stringNode({ required: false }),
      signatures: arrayNode(stringNode(), { required: true }),
      successful: booleanNode({ required: true }),
      paging_token: stringNode({ required: false }),
      fee_bump_transaction: objectNode(
        {
          hash: stringNode({ required: true }),
          signatures: arrayNode(stringNode(), { required: true }),
        },
        { required: false },
      ),
      inner_transaction: objectNode(
        {
          hash: stringNode({ required: true }),
          signatures: arrayNode(stringNode(), { required: true }),
          max_fee: stringNode({ required: true }),
        },
        { required: false },
      ),
    },
    { description: 'Horizon Transaction resource.' },
  ),
});

registerSchema({
  id: 'horizon.ledger',
  version: '1.0.0',
  api: 'horizon',
  description: 'Horizon GET /ledgers/{sequence} response.',
  compatibilityNotes:
    'Based on the documented Horizon Ledger resource. Horizon may add new fields in ' +
    'minor releases; unknown fields are treated as informational in forward-compatible mode.',
  root: objectNode(
    {
      id: stringNode({ required: true }),
      hash: stringNode({ required: true }),
      sequence: integerNode({ required: true, constraints: { min: 0 } }),
      ledger_hash: stringNode({ required: false }),
      prev_hash: stringNode({ required: true }),
      closed_at: stringNode({ required: true }),
      total_coins: stringNode({ required: true }),
      fee_pool: stringNode({ required: true }),
      base_fee_in_stroops: integerNode({ required: true, constraints: { min: 0 } }),
      base_reserve_in_stroops: integerNode({ required: true, constraints: { min: 0 } }),
      max_tx_set_size: integerNode({ required: true, constraints: { min: 0 } }),
      protocol_version: integerNode({ required: true, constraints: { min: 0 } }),
      header_xdr: stringNode({ required: true }),
      paging_token: stringNode({ required: false }),
      successful_transaction_count: integerNode({ required: false, constraints: { min: 0 } }),
      failed_transaction_count: integerNode({ required: false, constraints: { min: 0 } }),
      tx_set_operation_count: integerNode({ required: false, constraints: { min: 0 } }),
    },
    { description: 'Horizon Ledger resource.' },
  ),
});

/* -------------------------------------------------------------------------- */
/* Soroban RPC schemas                                                        */
/* -------------------------------------------------------------------------- */

registerSchema({
  id: 'soroban-rpc.getHealth',
  version: '1.0.0',
  api: 'soroban-rpc',
  description: 'Soroban RPC getHealth JSON-RPC result.',
  compatibilityNotes:
    'Based on the documented Soroban RPC getHealth result. The result object is ' +
    'expected to contain a status field; additional fields are informational.',
  root: objectNode(
    {
      status: stringNode({
        required: true,
        description: 'Health status, e.g. "healthy".',
        constraints: { enum: ['healthy', 'unhealthy'] },
      }),
      ledger: integerNode({ required: false, constraints: { min: 0 } }),
      latestLedger: integerNode({ required: false, constraints: { min: 0 } }),
      oldestLedger: integerNode({ required: false, constraints: { min: 0 } }),
      ledgerRetentionWindow: integerNode({ required: false, constraints: { min: 0 } }),
    },
    { description: 'Soroban RPC getHealth result.' },
  ),
});

registerSchema({
  id: 'soroban-rpc.getLatestLedger',
  version: '1.0.0',
  api: 'soroban-rpc',
  description: 'Soroban RPC getLatestLedger JSON-RPC result.',
  compatibilityNotes:
    'Based on the documented Soroban RPC getLatestLedger result. New fields may be ' +
    'added by newer RPC versions; unknown fields are informational in forward-compatible mode.',
  root: objectNode(
    {
      id: stringNode({ required: true, description: 'Ledger hash identifier.' }),
      sequence: integerNode({ required: true, constraints: { min: 0 } }),
      protocolVersion: integerNode({ required: true, constraints: { min: 0 } }),
    },
    { description: 'Soroban RPC getLatestLedger result.' },
  ),
});

registerSchema({
  id: 'soroban-rpc.simulateTransaction',
  version: '1.0.0',
  api: 'soroban-rpc',
  description: 'Soroban RPC simulateTransaction JSON-RPC result.',
  compatibilityNotes:
    'Based on the documented Soroban RPC simulateTransaction result. Error and ' +
    'restorePreamble are optional depending on simulation outcome.',
  root: objectNode(
    {
      transactionData: stringNode({ required: false }),
      minResourceFee: stringNode({ required: false }),
      results: arrayNode(
        objectNode({
          auth: arrayNode(stringNode(), { required: false }),
          xdr: stringNode({ required: true }),
        }),
        { required: false },
      ),
      latestLedger: integerNode({ required: true, constraints: { min: 0 } }),
      events: arrayNode(
        objectNode({
          type: stringNode({ required: true }),
          ledger: integerNode({ required: true, constraints: { min: 0 } }),
          ledgerClosedAt: stringNode({ required: false }),
          contractId: stringNode({ required: false }),
          id: stringNode({ required: false }),
          pagingToken: stringNode({ required: false }),
          inSuccessfulContractCall: booleanNode({ required: false }),
          topic: arrayNode(stringNode(), { required: false }),
          value: stringNode({ required: false }),
        }),
        { required: false },
      ),
      error: stringNode({ required: false }),
      restorePreamble: objectNode(
        {
          minResourceFee: stringNode({ required: false }),
          transactionData: stringNode({ required: false }),
        },
        { required: false },
      ),
    },
    { description: 'Soroban RPC simulateTransaction result.' },
  ),
});

/* -------------------------------------------------------------------------- */
/* Registry access                                                            */
/* -------------------------------------------------------------------------- */

/** Returns all registered schemas (copies). */
export function listSchemas(): ResponseSchema[] {
  return SCHEMAS.map((s) => ({ ...s }));
}

/** Returns the schema identifiers available in the registry. */
export function listSchemaIds(): string[] {
  return SCHEMAS.map((s) => s.id);
}

/**
 * Looks up a schema by id and optional version.
 * When version is omitted, the highest registered version for the id is used.
 * Returns undefined when no matching schema exists.
 */
export function getSchema(id: string, version?: string): ResponseSchema | undefined {
  const candidates = SCHEMAS.filter((s) => s.id === id);
  if (candidates.length === 0) return undefined;
  if (version === undefined) {
    return candidates[candidates.length - 1];
  }
  return candidates.find((s) => s.version === version);
}

/* -------------------------------------------------------------------------- */
/* Validation engine                                                          */
/* -------------------------------------------------------------------------- */

function describeType(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function matchesType(value: unknown, type: SchemaTypeName): boolean {
  switch (type) {
    case 'any':
      return true;
    case 'null':
      return value === null;
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'array':
      return Array.isArray(value);
    case 'object':
      return typeof value === 'object' && value !== null && !Array.isArray(value);
    default:
      return false;
  }
}

function joinPath(base: string, key: string): string {
  return `${base}.${key}`;
}

function indexPath(base: string, index: number): string {
  return `${base}[${index}]`;
}

function checkConstraints(
  value: unknown,
  constraints: FieldConstraint | undefined,
  path: string,
  findings: ValidationFinding[],
): void {
  if (!constraints) return;

  if (typeof value === 'number') {
    if (constraints.min !== undefined && value < constraints.min) {
      findings.push({
        path,
        code: 'CONSTRAINT_VIOLATION',
        severity: 'error',
        message: `Value ${value} is less than minimum ${constraints.min}.`,
        expected: `>= ${constraints.min}`,
        actual: String(value),
      });
    }
    if (constraints.max !== undefined && value > constraints.max) {
      findings.push({
        path,
        code: 'CONSTRAINT_VIOLATION',
        severity: 'error',
        message: `Value ${value} is greater than maximum ${constraints.max}.`,
        expected: `<= ${constraints.max}`,
        actual: String(value),
      });
    }
  }

  if (typeof value === 'string') {
    if (constraints.minLength !== undefined && value.length < constraints.minLength) {
      findings.push({
        path,
        code: 'CONSTRAINT_VIOLATION',
        severity: 'error',
        message: `String length ${value.length} is less than minimum ${constraints.minLength}.`,
        expected: `length >= ${constraints.minLength}`,
        actual: `length ${value.length}`,
      });
    }
    if (constraints.maxLength !== undefined && value.length > constraints.maxLength) {
      findings.push({
        path,
        code: 'CONSTRAINT_VIOLATION',
        severity: 'error',
        message: `String length ${value.length} is greater than maximum ${constraints.maxLength}.`,
        expected: `length <= ${constraints.maxLength}`,
        actual: `length ${value.length}`,
      });
    }
    if (constraints.pattern && !constraints.pattern.test(value)) {
      findings.push({
        path,
        code: 'CONSTRAINT_VIOLATION',
        severity: 'error',
        message: `String does not match required pattern ${constraints.pattern}.`,
        expected: String(constraints.pattern),
        actual: value,
      });
    }
  }

  if (constraints.enum && !constraints.enum.includes(value as string | number | boolean | null)) {
    findings.push({
      path,
      code: 'CONSTRAINT_VIOLATION',
      severity: 'error',
      message: `Value is not one of the allowed values.`,
      expected: constraints.enum.map((v) => JSON.stringify(v)).join(', '),
      actual: JSON.stringify(value),
    });
  }
}

interface WalkContext {
  mode: ValidationMode;
  findings: ValidationFinding[];
  unknownFields: ValidationFinding[];
}

function walk(value: unknown, node: SchemaNode, path: string, ctx: WalkContext): void {
  if (!matchesType(value, node.type)) {
    ctx.findings.push({
      path,
      code: 'TYPE_MISMATCH',
      severity: 'error',
      message: `Expected type "${node.type}" but found "${describeType(value)}".`,
      expected: node.type,
      actual: describeType(value),
    });
    return;
  }

  checkConstraints(value, node.constraints, path, ctx.findings);

  if (node.type === 'object' && node.properties) {
    const obj = value as Record<string, unknown>;
    const declared = node.properties;

    for (const [key, childNode] of Object.entries(declared)) {
      const childPath = joinPath(path, key);
      const present = Object.prototype.hasOwnProperty.call(obj, key);
      if (!present) {
        if (childNode.required) {
          ctx.findings.push({
            path: childPath,
            code: 'MISSING_REQUIRED_FIELD',
            severity: 'error',
            message: `Missing required field "${key}".`,
            expected: childNode.type,
            actual: 'undefined',
          });
        }
        continue;
      }
      walk(obj[key], childNode, childPath, ctx);
    }

    const allowAdditional = node.additionalProperties !== false;
    for (const key of Object.keys(obj)) {
      if (Object.prototype.hasOwnProperty.call(declared, key)) continue;
      const childPath = joinPath(path, key);
      const finding: ValidationFinding = {
        path: childPath,
        code: 'UNKNOWN_FIELD',
        severity: ctx.mode === 'strict' ? 'error' : 'info',
        message: `Unexpected additional field "${key}" is not part of the schema.`,
        actual: describeType(obj[key]),
      };
      ctx.unknownFields.push(finding);
      if (!allowAdditional || ctx.mode === 'strict') {
        ctx.findings.push(finding);
      }
    }
  }

  if (node.type === 'array' && node.items) {
    const arr = value as unknown[];
    for (let i = 0; i < arr.length; i += 1) {
      walk(arr[i], node.items, indexPath(path, i), ctx);
    }
  }
}

export interface ValidateOptions {
  /** Validation mode. Defaults to 'forward-compatible'. */
  mode?: ValidationMode;
  /** Optional explicit schema version. Defaults to the latest registered version. */
  version?: string;
}

/**
 * Validates a parsed API response object against a registered schema.
 * Never throws for malformed input; malformed input produces findings instead.
 */
export function validateResponse(
  schemaId: string,
  response: unknown,
  options: ValidateOptions = {},
): ValidationResult {
  const mode: ValidationMode = options.mode ?? 'forward-compatible';
  const schema = getSchema(schemaId, options.version);

  if (!schema) {
    const finding: ValidationFinding = {
      path: '$',
      code: 'UNSUPPORTED_SCHEMA_VERSION',
      severity: 'error',
      message: options.version
        ? `Unsupported schema "${schemaId}" version "${options.version}".`
        : `Unknown schema "${schemaId}".`,
      expected: listSchemaIds().join(', '),
      actual: options.version ? `${schemaId}@${options.version}` : schemaId,
    };
    return {
      schemaId,
      schemaVersion: options.version ?? 'unknown',
      api: 'horizon',
      mode,
      valid: false,
      findings: [finding],
      unknownFields: [],
      errorCount: 1,
      warningCount: 0,
    };
  }

  const findings: ValidationFinding[] = [];
  const unknownFields: ValidationFinding[] = [];

  if (response === undefined) {
    findings.push({
      path: '$',
      code: 'MALFORMED_INPUT',
      severity: 'error',
      message: 'Response input is undefined; expected a JSON value.',
      expected: schema.root.type,
      actual: 'undefined',
    });
  } else {
    const ctx: WalkContext = { mode, findings, unknownFields };
    walk(response, schema.root, '$', ctx);
  }

  const errorCount = findings.filter((f) => f.severity === 'error').length;
  const warningCount = findings.filter((f) => f.severity === 'warning').length;

  return {
    schemaId: schema.id,
    schemaVersion: schema.version,
    api: schema.api,
    mode,
    valid: errorCount === 0,
    findings,
    unknownFields,
    errorCount,
    warningCount,
  };
}

/**
 * Parses a JSON string and validates it against a schema.
 * Malformed JSON produces a MALFORMED_INPUT finding rather than throwing.
 */
export function validateJsonResponse(
  schemaId: string,
  jsonText: string,
  options: ValidateOptions = {},
): ValidationResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    const mode: ValidationMode = options.mode ?? 'forward-compatible';
    const schema = getSchema(schemaId, options.version);
    const finding: ValidationFinding = {
      path: '$',
      code: 'MALFORMED_INPUT',
      severity: 'error',
      message: `Failed to parse JSON input: ${err instanceof Error ? err.message : String(err)}`,
      expected: 'valid JSON',
      actual: 'invalid JSON',
    };
    return {
      schemaId: schema?.id ?? schemaId,
      schemaVersion: schema?.version ?? options.version ?? 'unknown',
      api: schema?.api ?? 'horizon',
      mode,
      valid: false,
      findings: [finding],
      unknownFields: [],
      errorCount: 1,
      warningCount: 0,
    };
  }
  return validateResponse(schemaId, parsed, options);
}

/* -------------------------------------------------------------------------- */
/* Formatting helpers                                                         */
/* -------------------------------------------------------------------------- */

/** Formats a validation result as a human-readable multi-line string. */
export function formatValidationResultHuman(result: ValidationResult): string {
  const lines: string[] = [];
  const status = result.valid ? 'VALID' : 'INVALID';
  lines.push(`Schema: ${result.schemaId}@${result.schemaVersion} (${result.api})`);
  lines.push(`Mode: ${result.mode}`);
  lines.push(`Status: ${status}`);
  lines.push(`Errors: ${result.errorCount}, Warnings: ${result.warningCount}`);

  if (result.findings.length > 0) {
    lines.push('');
    lines.push('Findings:');
    for (const f of result.findings) {
      lines.push(`  [${f.severity.toUpperCase()}] ${f.code} at ${f.path}: ${f.message}`);
    }
  }

  if (result.unknownFields.length > 0) {
    lines.push('');
    lines.push('Unexpected additional fields:');
    for (const f of result.unknownFields) {
      lines.push(`  - ${f.path} (${f.actual ?? 'unknown'})`);
    }
  }

  if (result.findings.length === 0 && result.unknownFields.length === 0) {
    lines.push('');
    lines.push('No issues found.');
  }

  return lines.join('\n');
}

/** Formats a validation result as a structured JSON string. */
export function formatValidationResultJson(result: ValidationResult): string {
  return JSON.stringify(result, null, 2);
}

/** Convenience helper: validates a response and returns human-readable output. */
export function validateAndFormatHuman(
  schemaId: string,
  response: unknown,
  options: ValidateOptions = {},
): string {
  return formatValidationResultHuman(validateResponse(schemaId, response, options));
}

/** Convenience helper: validates a response and returns structured JSON output. */
export function validateAndFormatJson(
  schemaId: string,
  response: unknown,
  options: ValidateOptions = {},
): string {
  return formatValidationResultJson(validateResponse(schemaId, response, options));
}