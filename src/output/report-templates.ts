/**
 * Stellar API Inspector — Diagnostic Report Templates
 *
 * ISSUE-370: Customizable diagnostic report templates.
 *
 * This module provides a small, safe, deterministic template engine for
 * rendering structured diagnostic data (inspection metadata, summary
 * statistics, findings, severity classifications, recommendations and
 * execution details) into human-readable reports.
 *
 * Design goals:
 *  - Templates consume *structured* diagnostic data, never terminal output.
 *  - Rendering is deterministic: the same data + template always yields the
 *    same output.
 *  - The engine is sandboxed: no `eval`, no `Function` constructor, no
 *    arbitrary command execution, and no filesystem access beyond explicitly
 *    supplied template paths.
 *  - Missing optional fields never cause rendering failures.
 *  - Invalid template syntax or unsupported references produce actionable
 *    errors before any rendering happens.
 *
 * ---------------------------------------------------------------------------
 * Template syntax (documented schema)
 * ---------------------------------------------------------------------------
 *
 * 1. Variable interpolation
 *    {{ path.to.value }}
 *    Paths are dot-separated identifiers (letters, digits, `_`, `-`).
 *    Optional whitespace inside the braces is allowed.
 *    Missing values render as an empty string unless a default is given:
 *      {{ path.to.value | default:"N/A" }}
 *    Supported filters:
 *      default:"<text>"   fallback when the value is missing/empty
 *      upper              uppercase the rendered value
 *      lower              lowercase the rendered value
 *      count              number of items (arrays) or length (strings)
 *      join:"<sep>"       join array items with a separator
 *      json               JSON-encode the value (deterministic key order)
 *
 * 2. Conditional sections
 *    {{#if path.to.value}} ... {{/if}}
 *    {{#unless path.to.value}} ... {{/unless}}
 *    {{#each findings}} ... {{/each}}
 *    Inside `#each`, the current item is available as `this` and its fields
 *    as `this.field` (or bare `field`). Loop metadata: `@index`, `@first`,
 *    `@last`, `@count`.
 *    Truthiness: missing, null, undefined, false, 0, "", [] are falsy.
 *
 * 3. Section visibility and ordering
 *    A template may declare a manifest block at the very top:
 *
 *      {{! manifest
 *        sections: metadata, summary, findings, recommendations, execution
 *      }}
 *
 *    The manifest lists the sections to render, in order. Sections not
 *    listed are omitted. If no manifest is present, all sections that the
 *    template body references are rendered in the order they appear.
 *
 * 4. Comments
 *    {{! this is a comment }}
 *
 * 5. Escaping
 *    Markdown output is not HTML-escaped by default. Use the `json` filter
 *    for machine-readable values. Literal braces can be written as
 *    `\{{` and `\}}`.
 *
 * ---------------------------------------------------------------------------
 * Available data fields
 * ---------------------------------------------------------------------------
 *
 *  metadata:
 *    metadata.inspector        string   Inspector name
 *    metadata.version          string   Inspector version
 *    metadata.generatedAt      string   ISO timestamp of report generation
 *    metadata.target           string   Inspected target (URL / service name)
 *    metadata.environment      string   Environment label (e.g. production)
 *    metadata.command          string   Command that produced the report
 *    metadata.durationMs       number   Execution duration in milliseconds
 *    metadata.toolVersion      string   Stellar API Inspector version
 *
 *  summary:
 *    summary.total              number  Total number of findings
 *    summary.bySeverity         object  Counts keyed by severity label
 *    summary.severities         array   Ordered severity labels present
 *    summary.highestSeverity    string  Highest severity label present
 *    summary.passed             boolean Whether the inspection passed
 *    summary.checksRun          number  Number of checks executed
 *    summary.checksPassed       number  Number of checks that passed
 *    summary.checksFailed       number  Number of checks that failed
 *
 *  findings:  array of finding objects
 *    finding.id                 string  Stable finding identifier
 *    finding.title              string  Short human-readable title
 *    finding.severity           string  Severity label (e.g. critical, high,
 *                                       medium, low, info)
 *    finding.category           string  Finding category
 *    finding.message            string  Detailed description
 *    finding.recommendation     string  Suggested remediation
 *    finding.location           string  Where the finding was observed
 *    finding.evidence           string  Supporting evidence
 *    finding.docsUrl            string  Link to documentation
 *
 *  recommendations: array of recommendation objects
 *    recommendation.id          string  Stable identifier
 *    recommendation.severity    string  Severity label
 *    recommendation.title       string  Short title
 *    recommendation.detail      string  Detailed recommendation
 *
 *  execution:
 *    execution.startedAt        string  ISO timestamp
 *    execution.finishedAt       string  ISO timestamp
 *    execution.durationMs       number  Duration in milliseconds
 *    execution.exitCode         number  Process exit code
 *    execution.checks           array   Per-check execution records
 *    execution.checks[].name    string  Check name
 *    execution.checks[].status  string  Check status
 *    execution.checks[].durationMs number Check duration
 *
 * ---------------------------------------------------------------------------
 * Extensibility
 * ---------------------------------------------------------------------------
 *
 * Report formats are pluggable through `ReportFormatRenderer`. Markdown is
 * provided as the initial format. Additional formats can be registered with
 * `registerReportFormat`.
 */

import * as fs from 'fs';
import * as path from 'path';

/* -------------------------------------------------------------------------- */
/* Types                                                                      */
/* -------------------------------------------------------------------------- */

export type SeverityLabel = 'critical' | 'high' | 'medium' | 'low' | 'info' | string;

export interface DiagnosticFinding {
  id: string;
  title?: string;
  severity: SeverityLabel;
  category?: string;
  message?: string;
  recommendation?: string;
  location?: string;
  evidence?: string;
  docsUrl?: string;
  [key: string]: unknown;
}

export interface DiagnosticRecommendation {
  id?: string;
  severity?: SeverityLabel;
  title?: string;
  detail?: string;
  [key: string]: unknown;
}

export interface ExecutionCheckRecord {
  name: string;
  status?: string;
  durationMs?: number;
  [key: string]: unknown;
}

export interface DiagnosticReportData {
  metadata?: {
    inspector?: string;
    version?: string;
    generatedAt?: string;
    target?: string;
    environment?: string;
    command?: string;
    durationMs?: number;
    toolVersion?: string;
    [key: string]: unknown;
  };
  summary?: {
    total?: number;
    bySeverity?: Record<string, number>;
    severities?: string[];
    highestSeverity?: string;
    passed?: boolean;
    checksRun?: number;
    checksPassed?: number;
    checksFailed?: number;
    [key: string]: unknown;
  };
  findings?: DiagnosticFinding[];
  recommendations?: DiagnosticRecommendation[];
  execution?: {
    startedAt?: string;
    finishedAt?: string;
    durationMs?: number;
    exitCode?: number;
    checks?: ExecutionCheckRecord[];
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface TemplateManifest {
  /** Ordered list of section names to render. */
  sections?: string[];
  /** Optional template name. */
  name?: string;
  /** Optional template description. */
  description?: string;
}

export interface CompiledTemplate {
  name: string;
  manifest: TemplateManifest;
  source: string;
  nodes: TemplateNode[];
  /** Top-level variable paths referenced by the template. */
  references: string[];
}

export interface TemplateRenderOptions {
  /** Override section visibility/ordering (takes precedence over manifest). */
  sections?: string[];
  /** Additional data merged into the render context. */
  extraData?: Record<string, unknown>;
}

export interface ReportFormatRenderer {
  /** Format identifier, e.g. "markdown". */
  readonly format: string;
  /** File extension used when exporting, e.g. ".md". */
  readonly extension: string;
  /** Render a compiled template with structured data. */
  render(template: CompiledTemplate, data: DiagnosticReportData, options?: TemplateRenderOptions): string;
}

export class TemplateError extends Error {
  constructor(message: string, public readonly code: string, public readonly detail?: string) {
    super(message);
    this.name = 'TemplateError';
  }
}

/* -------------------------------------------------------------------------- */
/* Template AST                                                               */
/* -------------------------------------------------------------------------- */

type TemplateNode =
  | { type: 'text'; value: string }
  | { type: 'variable'; path: string; filters: TemplateFilter[]; raw: string }
  | { type: 'if'; path: string; negate: boolean; children: TemplateNode[]; raw: string }
  | { type: 'each'; path: string; children: TemplateNode[]; raw: string };

interface TemplateFilter {
  name: string;
  arg?: string;
}

/* -------------------------------------------------------------------------- */
/* Constants                                                                  */
/* -------------------------------------------------------------------------- */

const SEVERITY_ORDER: Record<string, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
};

const SEVERITY_LABELS: Record<string, string> = {
  critical: 'Critical',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  info: 'Info',
};

const KNOWN_SECTIONS = ['metadata', 'summary', 'findings', 'recommendations', 'execution'] as const;

const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;

/* -------------------------------------------------------------------------- */
/* Severity helpers                                                           */
/* -------------------------------------------------------------------------- */

/**
 * Normalize a severity label to a canonical lowercase form.
 * Unknown labels are preserved (lowercased) so custom severities survive.
 */
export function normalizeSeverity(severity: unknown): string {
  if (typeof severity !== 'string' || severity.trim() === '') {
    return 'info';
  }
  return severity.trim().toLowerCase();
}

/**
 * Human-readable severity label. Consistent across all templates.
 */
export function formatSeverityLabel(severity: unknown): string {
  const normalized = normalizeSeverity(severity);
  return SEVERITY_LABELS[normalized] ?? normalized.charAt(0).toUpperCase() + normalized.slice(1);
}

/**
 * Sort findings deterministically: by severity (critical first), then by
 * stable finding identifier, then by title.
 */
export function sortFindings(findings: DiagnosticFinding[]): DiagnosticFinding[] {
  return [...findings].sort((a, b) => {
    const sa = SEVERITY_ORDER[normalizeSeverity(a.severity)] ?? 99;
    const sb = SEVERITY_ORDER[normalizeSeverity(b.severity)] ?? 99;
    if (sa !== sb) return sa - sb;
    const ida = String(a.id ?? '');
    const idb = String(b.id ?? '');
    if (ida !== idb) return ida < idb ? -1 : 1;
    const ta = String(a.title ?? '');
    const tb = String(b.title ?? '');
    return ta < tb ? -1 : ta > tb ? 1 : 0;
  });
}

/* -------------------------------------------------------------------------- */
/* Template parsing                                                           */
/* -------------------------------------------------------------------------- */

interface ParseContext {
  source: string;
  templateName: string;
}

function templateError(ctx: ParseContext, message: string, code = 'TEMPLATE_SYNTAX_ERROR'): TemplateError {
  return new TemplateError(`Template "${ctx.templateName}": ${message}`, code);
}

/**
 * Parse a template source into an AST. Throws TemplateError on invalid syntax.
 */
export function parseTemplate(source: string, name = 'inline'): CompiledTemplate {
  const ctx: ParseContext = { source, templateName: name };
  const { manifest, body } = extractManifest(source, ctx);
  const nodes = parseNodes(body, ctx, 0);
  const references = collectReferences(nodes);
  return { name, manifest, source, nodes, references };
}

function extractManifest(
  source: string,
  ctx: ParseContext,
): { manifest: TemplateManifest; body: string } {
  const manifestRe = /^\s*\{\{!\s*manifest\b([\s\S]*?)\}\}/;
  const match = manifestRe.exec(source);
  if (!match) {
    return { manifest: {}, body: source };
  }
  const raw = match[1];
  const manifest: TemplateManifest = {};
  const sectionsMatch = /sections\s*:\s*([^\n]+)/.exec(raw);
  if (sectionsMatch) {
    const sections = sectionsMatch[1]
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    for (const section of sections) {
      if (!(KNOWN_SECTIONS as readonly string[]).includes(section)) {
        throw templateError(
          ctx,
          `unknown section "${section}" in manifest. Supported sections: ${KNOWN_SECTIONS.join(', ')}`,
          'TEMPLATE_UNKNOWN_SECTION',
        );
      }
    }
    manifest.sections = sections;
  }
  const nameMatch = /name\s*:\s*([^\n]+)/.exec(raw);
  if (nameMatch) manifest.name = nameMatch[1].trim();
  const descMatch = /description\s*:\s*([^\n]+)/.exec(raw);
  if (descMatch) manifest.description = descMatch[1].trim();

  return { manifest, body: source.slice(match[0].length) };
}

function parseNodes(input: string, ctx: ParseContext, depth: number): TemplateNode[] {
  if (depth > 32) {
    throw templateError(ctx, 'template nesting is too deep (max 32 levels)', 'TEMPLATE_TOO_DEEP');
  }

  const nodes: TemplateNode[] = [];
  let index = 0;
  let textBuffer = '';

  const flushText = () => {
    if (textBuffer.length > 0) {
      nodes.push({ type: 'text', value: textBuffer });
      textBuffer = '';
    }
  };

  while (index < input.length) {
    // Escaped braces
    if (input.startsWith('\\{{', index)) {
      textBuffer += '{{';
      index += 3;
      continue;
    }
    if (input.startsWith('\\}}', index)) {
      textBuffer += '}}';
      index += 3;
      continue;
    }

    const open = input.indexOf('{{', index);
    if (open === -1) {
      textBuffer += input.slice(index);
      break;
    }

    textBuffer += input.slice(index, open);

    const close = input.indexOf('}}', open + 2);
    if (close === -1) {
      throw templateError(ctx, `unterminated tag starting at offset ${open}`, 'TEMPLATE_UNTERMINATED_TAG');
    }

    const rawTag = input.slice(open + 2, close).trim();
    index = close + 2;

    if (rawTag === '') {
      throw templateError(ctx, `empty tag at offset ${open}`, 'TEMPLATE_EMPTY_TAG');
    }

    // Comment
    if (rawTag.startsWith('!')) {
      continue;
    }

    // Block openers
    if (rawTag.startsWith('#if ') || rawTag.startsWith('#unless ')) {
      flushText();
      const negate = rawTag.startsWith('#unless ');
      const pathExpr = rawTag.slice(negate ? 8 : 4).trim();
      validatePath(pathExpr, ctx);
      const { children, rest } = parseBlock(input.slice(index), ctx, depth + 1, negate ? 'unless' : 'if');
      nodes.push({ type: 'if', path: pathExpr, negate, children, raw: rawTag });
      index = input.length - rest.length;
      continue;
    }

    if (rawTag.startsWith('#each ')) {
      flushText();
      const pathExpr = rawTag.slice(6).trim();
      validatePath(pathExpr, ctx);
      const { children, rest } = parseBlock(input.slice(index), ctx, depth + 1, 'each');
      nodes.push({ type: 'each', path: pathExpr, children, raw: rawTag });
      index = input.length - rest.length;
      continue;
    }

    if (rawTag.startsWith('/')) {
      throw templateError(
        ctx,
        `unexpected closing tag "{{${rawTag}}}"`,
        'TEMPLATE_UNEXPECTED_CLOSING_TAG',
      );
    }

    if (rawTag.startsWith('#')) {
      throw templateError(
        ctx,
        `unsupported block expression "{{${rawTag}}}"`,
        'TEMPLATE_UNSUPPORTED_EXPRESSION',
      );
    }

    // Variable interpolation
    flushText();
    nodes.push(parseVariable(rawTag, ctx));
  }

  flushText();
  return nodes;
}

function parseBlock(
  input: string,
  ctx: ParseContext,
  depth: number,
  blockType: 'if' | 'unless' | 'each',
): { children: TemplateNode[]; rest: string } {
  const closingTag = `/${blockType}`;
  let index = 0;
  let textBuffer = '';
  const children: TemplateNode[] = [];

  const flushText = () => {
    if (textBuffer.length > 0) {
      children.push({ type: 'text', value: textBuffer });
      textBuffer = '';
    }
  };

  while (index < input.length) {
    if (input.startsWith('\\{{', index)) {
      textBuffer += '{{';
      index += 3;
      continue;
    }
    if (input.startsWith('\\}}', index)) {
      textBuffer += '}}';
      index += 3;
      continue;
    }

    const open = input.indexOf('{{', index);
    if (open === -1) {
      throw templateError(
        ctx,
        `missing closing tag "{{${closingTag}}}" for "{{#${blockType}}}" block`,
        'TEMPLATE_UNCLOSED_BLOCK',
      );
    }

    textBuffer += input.slice(index, open);

    const close = input.indexOf('}}', open + 2);
    if (close === -1) {
      throw templateError(ctx, `unterminated tag starting at offset ${open}`, 'TEMPLATE_UNTERMINATED_TAG');
    }

    const rawTag = input.slice(open + 2, close).trim();
    index = close + 2;

    if (rawTag === closingTag) {
      flushText();
      return { children, rest: input.slice(index) };
    }

    if (rawTag.startsWith('#if ') || rawTag.startsWith('#unless ')) {
      flushText();
      const negate = rawTag.startsWith('#unless ');
      const pathExpr = rawTag.slice(negate ? 8 : 4).trim();
      validatePath(pathExpr, ctx);
      const nested = parseBlock(input.slice(index), ctx, depth + 1, negate ? 'unless' : 'if');
      children.push({ type: 'if', path: pathExpr, negate, children: nested.children, raw: rawTag });
      index = input.length - nested.rest.length;
      continue;
    }

    if (rawTag.startsWith('#each ')) {
      flushText();
      const pathExpr = rawTag.slice(6).trim();
      validatePath(pathExpr, ctx);
      const nested = parseBlock(input.slice(index), ctx, depth + 1, 'each');
      children.push({ type: 'each', path: pathExpr, children: nested.children, raw: rawTag });
      index = input.length - nested.rest.length;
      continue;
    }

    if (rawTag.startsWith('/')) {
      throw templateError(
        ctx,
        `mismatched closing tag "{{${rawTag}}}" inside "{{#${blockType}}}" block`,
        'TEMPLATE_MISMATCHED_TAG',
      );
    }

    if (rawTag.startsWith('!')) {
      continue;
    }

    if (rawTag.startsWith('#')) {
      throw templateError(
        ctx,
        `unsupported block expression "{{${rawTag}}}"`,
        'TEMPLATE_UNSUPPORTED_EXPRESSION',
      );
    }

    flushText();
    children.push(parseVariable(rawTag, ctx));
  }

  throw templateError(
    ctx,
    `missing closing tag "{{${closingTag}}}" for "{{#${blockType}}}" block`,
    'TEMPLATE_UNCLOSED_BLOCK',
  );
}

function parseVariable(rawTag: string, ctx: ParseContext): TemplateNode {
  const parts = rawTag.split('|').map((p) => p.trim());
  const pathExpr = parts[0];
  if (!pathExpr) {
    throw templateError(ctx, `missing variable name in "{{${rawTag}}}"`, 'TEMPLATE_MISSING_VARIABLE');
  }
  validatePath(pathExpr, ctx);

  const filters: TemplateFilter[] = [];
  for (const part of parts.slice(1)) {
    if (part === '') {
      throw templateError(ctx, `empty filter in "{{${rawTag}}}"`, 'TEMPLATE_INVALID_FILTER');
    }
    const colon = part.indexOf(':');
    if (colon === -1) {
      const name = part.trim();
      if (!['upper', 'lower', 'count', 'json'].includes(name)) {
        throw templateError(
          ctx,
          `unsupported filter "${name}" in "{{${rawTag}}}"`,
          'TEMPLATE_UNSUPPORTED_FILTER',
        );
      }
      filters.push({ name });
    } else {
      const name = part.slice(0, colon).trim();
      const argRaw = part.slice(colon + 1).trim();
      if (!['default', 'join'].includes(name)) {
        throw templateError(
          ctx,
          `unsupported filter "${name}" in "{{${rawTag}}}"`,
          'TEMPLATE_UNSUPPORTED_FILTER',
        );
      }
      const arg = parseFilterArg(argRaw, ctx, rawTag);
      filters.push({ name, arg });
    }
  }

  return { type: 'variable', path: pathExpr, filters, raw: rawTag };
}

function parseFilterArg(argRaw: string, ctx: ParseContext, rawTag: string): string {
  if (argRaw.length >= 2 && argRaw.startsWith('"') && argRaw.endsWith('"')) {
    return argRaw.slice(1, -1);
  }
  if (argRaw.length >= 2 && argRaw.startsWith("'") && argRaw.endsWith("'")) {
    return argRaw.slice(1, -1);
  }
  throw templateError(
    ctx,
    `filter argument must be a quoted string in "{{${rawTag}}}"`,
    'TEMPLATE_INVALID_FILTER_ARGUMENT',
  );
}

function validatePath(pathExpr: string, ctx: ParseContext): void {
  if (pathExpr === 'this' || pathExpr.startsWith('this.')) {
    const rest = pathExpr.slice(5);
    if (rest !== '' && !rest.split('.').every((seg) => IDENTIFIER_RE.test(seg))) {
      throw templateError(ctx, `invalid variable path "${pathExpr}"`, 'TEMPLATE_INVALID_PATH');
    }
    return;
  }
  if (pathExpr.startsWith('@')) {
    if (!['@index', '@first', '@last', '@count'].includes(pathExpr)) {
      throw templateError(
        ctx,
        `unsupported loop variable "${pathExpr}". Supported: @index, @first, @last, @count`,
        'TEMPLATE_UNSUPPORTED_EXPRESSION',
      );
    }
    return;
  }
  const segments = pathExpr.split('.');
  for (const segment of segments) {
    if (!IDENTIFIER_RE.test(segment)) {
      throw templateError(
        ctx,
        `invalid variable path "${pathExpr}" (segment "${segment}" is not a valid identifier)`,
        'TEMPLATE_INVALID_PATH',
      );
    }
  }
}

function collectReferences(nodes: TemplateNode[]): string[] {
  const refs = new Set<string>();
  const walk = (list: TemplateNode[]) => {
    for (const node of list) {
      if (node.type === 'variable' || node.type === 'if' || node.type === 'each') {
        if (!node.path.startsWith('this') && !node.path.startsWith('@')) {
          refs.add(node.path);
        }
      }
      if (node.type === 'if' || node.type === 'each') {
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return Array.from(refs).sort();
}

/* -------------------------------------------------------------------------- */
/* Template validation                                                        */
/* -------------------------------------------------------------------------- */

export interface TemplateValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

/**
 * Validate a template against the documented schema. Checks syntax, section
 * names, and that referenced top-level data fields are known.
 */
export function validateTemplate(template: CompiledTemplate): TemplateValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (template.manifest.sections) {
    for (const section of template.manifest.sections) {
      if (!(KNOWN_SECTIONS as readonly string[]).includes(section)) {
        errors.push(`Unknown section "${section}" in manifest.`);
      }
    }
  }

  const knownRoots = new Set<string>([
    ...KNOWN_SECTIONS,
    'this',
  ]);

  for (const ref of template.references) {
    const root = ref.split('.')[0];
    if (!knownRoots.has(root)) {
      errors.push(
        `Unsupported variable reference "${ref}". Known top-level fields: ${KNOWN_SECTIONS.join(', ')}.`,
      );
    }
  }

  return { valid: errors.length === 0, errors, warnings };
}

/* -------------------------------------------------------------------------- */
/* Rendering                                                                  */
/* -------------------------------------------------------------------------- */

interface RenderScope {
  data: Record<string, unknown>;
  item?: unknown;
  loop?: { index: number; count: number };
}

function resolvePath(scope: RenderScope, pathExpr: string): unknown {
  if (pathExpr.startsWith('@')) {
    if (!scope.loop) return undefined;
    switch (pathExpr) {
      case '@index':
        return scope.loop.index;
      case '@count':
        return scope.loop.count;
      case '@first':
        return scope.loop.index === 0;
      case '@last':
        return scope.loop.index === scope.loop.count - 1;
      default:
        return undefined;
    }
  }

  if (pathExpr === 'this') {
    return scope.item;
  }

  if (pathExpr.startsWith('this.')) {
    return resolveSegments(scope.item, pathExpr.slice(5).split('.'));
  }

  const segments = pathExpr.split('.');
  const root = segments[0];

  // Inside #each, bare field names resolve against the current item first.
  if (scope.item !== undefined && scope.item !== null && typeof scope.item === 'object') {
    const itemValue = resolveSegments(scope.item, segments);
    if (itemValue !== undefined) {
      return itemValue;
    }
  }

  return resolveSegments(scope.data[root], segments.slice(1));
}

function resolveSegments(base: unknown, segments: string[]): unknown {
  let current: unknown = base;
  for (const segment of segments) {
    if (current === null || current === undefined) return undefined;
    if (typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function isTruthy(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0 && !Number.isNaN(value);
  if (typeof value === 'string') return value.length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') return Object.keys(value as object).length > 0;
  return true;
}

function stringifyValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    return value.map((v) => stringifyValue(v)).join(', ');
  }
  return JSON.stringify(value, deterministicReplacer);
}

function deterministicReplacer(_key: string, value: unknown): unknown {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[k] = (value as Record<string, unknown>)[k];
    }
    return sorted;
  }
  return value;
}

function applyFilters(value: unknown, filters: TemplateFilter[]): string {
  let current: unknown = value;
  for (const filter of filters) {
    switch (filter.name) {
      case 'default': {
        const rendered = stringifyValue(current);
        if (rendered === '') {
          current = filter.arg ?? '';
        }
        break;
      }
      case 'upper':
        current = stringifyValue(current).toUpperCase();
        break;
      case 'lower':
        current = stringifyValue(current).toLowerCase();
        break;
      case 'count':
        if (Array.isArray(current)) current = current.length;
        else if (typeof current === 'string') current = current.length;
        else if (current && typeof current === 'object') current = Object.keys(current as object).length;
        else current = 0;
        break;
      case 'join': {
        const sep = filter.arg ?? ', ';
        if (Array.isArray(current)) {
          current = current.map((v) => stringifyValue(v)).join(sep);
        } else {
          current = stringifyValue(current);
        }
        break;
      }
      case 'json':
        current = JSON.stringify(current ?? null, deterministicReplacer);
        break;
      default:
        break;
    }
  }
  return stringifyValue(current);
}

function renderNodes(nodes: TemplateNode[], scope: RenderScope): string {
  let out = '';
  for (const node of nodes) {
    switch (node.type) {
      case 'text':
        out += node.value;
        break;
      case 'variable': {
        const value = resolvePath(scope, node.path);
        out += applyFilters(value, node.filters);
        break;
      }
      case 'if': {
        const value = resolvePath(scope, node.path);
        const truthy = isTruthy(value);
        const shouldRender = node.negate ? !truthy : truthy;
        if (shouldRender) {
          out += renderNodes(node.children, scope);
        }
        break;
      }
      case 'each': {
        const value = resolvePath(scope, node.path);
        if (Array.isArray(value)) {
          const count = value.length;
          for (let i = 0; i < count; i++) {
            out += renderNodes(node.children, {
              data: scope.data,
              item: value[i],
              loop: { index: i, count },
            });
          }
        }
        break;
      }
    }
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Section handling                                                           */
/* -------------------------------------------------------------------------- */

/**
 * Determine the ordered list of sections to render for a template.
 */
export function resolveSections(
  template: CompiledTemplate,
  options?: TemplateRenderOptions,
): string[] {
  if (options?.sections && options.sections.length > 0) {
    return options.sections;
  }
  if (template.manifest.sections && template.manifest.sections.length > 0) {
    return template.manifest.sections;
  }
  // Fall back to the order in which sections are referenced in the body.
  const referenced: string[] = [];
  for (const ref of template.references) {
    const root = ref.split('.')[0];
    if ((KNOWN_SECTIONS as readonly string[]).includes(root) && !referenced.includes(root)) {
      referenced.push(root);
    }
  }
  return referenced.length > 0 ? referenced : [...KNOWN_SECTIONS];
}

/* -------------------------------------------------------------------------- */
/* Markdown format renderer                                                   */
/* -------------------------------------------------------------------------- */

function renderMarkdownSection(section: string, data: DiagnosticReportData): string {
  switch (section) {
    case 'metadata':
      return renderMetadataSection(data);
    case 'summary':
      return renderSummarySection(data);
    case 'findings':
      return renderFindingsSection(data);
    case 'recommendations':
      return renderRecommendationsSection(data);
    case 'execution':
      return renderExecutionSection(data);
    default:
      return '';
  }
}

function renderMetadataSection(data: DiagnosticReportData): string {
  const meta = data.metadata ?? {};
  const lines: string[] = ['## Inspection Metadata', ''];
  const rows: Array<[string, unknown]> = [
    ['Inspector', meta.inspector],
    ['Version', meta.version],
    ['Tool Version', meta.toolVersion],
    ['Target', meta.target],
    ['Environment', meta.environment],
    ['Command', meta.command],
    ['Generated At', meta.generatedAt],
    ['Duration (ms)', meta.durationMs],
  ];
  const present = rows.filter(([, v]) => v !== undefined && v !== null && v !== '');
  if (present.length === 0) {
    lines.push('_No metadata available._');
  } else {
    lines.push('| Field | Value |', '| --- | --- |');
    for (const [label, value] of present) {
      lines.push(`| ${label} | ${escapeMarkdownCell(stringifyValue(value))} |`);
    }
  }
  lines.push('');
  return lines.join('\n');
}

function renderSummarySection(data: DiagnosticReportData): string {
  const summary = data.summary ?? {};
  const findings = data.findings ?? [];
  const total = summary.total ?? findings.length;
  const lines: string[] = ['## Summary', ''];

  lines.push(`- **Total findings:** ${total}`);
  if (summary.passed !== undefined) {
    lines.push(`- **Status:** ${summary.passed ? 'PASSED' : 'FAILED'}`);
  }
  if (summary.highestSeverity) {
    lines.push(`- **Highest severity:** ${formatSeverityLabel(summary.highestSeverity)}`);
  }
  if (summary.checksRun !== undefined) {
    lines.push(
      `- **Checks:** ${summary.checksRun} run, ${summary.checksPassed ?? 0} passed, ${summary.checksFailed ?? 0} failed`,
    );
  }
  lines.push('');

  const bySeverity = summary.bySeverity ?? computeSeverityCounts(findings);
  const severities = summary.severities ?? Object.keys(bySeverity);
  if (severities.length > 0) {
    lines.push('### Findings by Severity', '', '| Severity | Count |', '| --- | --- |');
    for (const severity of severities) {
      lines.push(`| ${formatSeverityLabel(severity)} | ${bySeverity[severity] ?? 0} |`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

function renderFindingsSection(data: DiagnosticReportData): string {
  const findings = sortFindings(data.findings ?? []);
  const lines: string[] = ['## Findings', ''];
  if (findings.length === 0) {
    lines.push('_No findings reported._', '');
    return lines.join('\n');
  }
  for (const finding of findings) {
    const severity = formatSeverityLabel(finding.severity);
    const title = finding.title ?? finding.id;
    lines.push(`### [${severity}] ${title}`, '');
    lines.push(`- **ID:** \`${finding.id}\``);
    lines.push(`- **Severity:** ${severity}`);
    if (finding.category) lines.push(`- **Category:** ${finding.category}`);
    if (finding.location) lines.push(`- **Location:** ${finding.location}`);
    lines.push('');
    if (finding.message) {
      lines.push(finding.message, '');
    }
    if (finding.evidence) {
      lines.push('**Evidence:**', '', '```', finding.evidence, '```', '');
    }
    if (finding.recommendation) {
      lines.push(`**Recommendation:** ${finding.recommendation}`, '');
    }
    if (finding.docsUrl) {
      lines.push(`**Documentation:** ${finding.docsUrl}`, '