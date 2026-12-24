import * as fs from 'fs';
import * as path from 'path';
import * as http from 'http';
import * as net from 'net';
import { URL } from 'url';

/**
 * ISSUE-371: Stellar API Inspector Interactive Diagnostic Report Viewer
 *
 * Provides an optional local, read-only interactive viewer for structured JSON
 * diagnostic reports. The viewer is served by a local HTTP server that binds to
 * loopback (127.0.0.1) by default, never modifies the source report, and renders
 * untrusted report content safely (escaping HTML and avoiding innerHTML with
 * untrusted data).
 */

export type DiagnosticSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info' | 'unknown';

export interface DiagnosticResourceReference {
  id?: string;
  type?: string;
  name?: string;
  uri?: string;
  [key: string]: unknown;
}

export interface DiagnosticFinding {
  id: string;
  title: string;
  description?: string;
  severity: DiagnosticSeverity;
  category?: string;
  status?: string;
  stage?: string;
  resources?: DiagnosticResourceReference[];
  details?: Record<string, unknown>;
  recommendation?: string;
  [key: string]: unknown;
}

export interface DiagnosticStage {
  name: string;
  status: string;
  startedAt?: string;
  completedAt?: string;
  durationMs?: number;
  error?: string;
  [key: string]: unknown;
}

export interface DiagnosticReportMetadata {
  tool?: string;
  version?: string;
  generatedAt?: string;
  target?: string;
  environment?: string;
  [key: string]: unknown;
}

export interface DiagnosticReportExecution {
  startedAt?: string;
  completedAt?: string;
  durationMs?: number;
  status?: string;
  stages?: DiagnosticStage[];
  [key: string]: unknown;
}

export interface DiagnosticReport {
  metadata?: DiagnosticReportMetadata;
  execution?: DiagnosticReportExecution;
  findings: DiagnosticFinding[];
  summary?: Record<string, unknown>;
  incomplete?: boolean;
  [key: string]: unknown;
}

export interface ReportSummaryStatistics {
  totalFindings: number;
  bySeverity: Record<string, number>;
  byCategory: Record<string, number>;
  byStatus: Record<string, number>;
  resourceCount: number;
  incomplete: boolean;
  failedStages: string[];
}

export interface LoadReportResult {
  ok: boolean;
  report?: DiagnosticReport;
  error?: string;
  sourcePath?: string;
}

export interface ViewerServerOptions {
  host?: string;
  port?: number;
  reportPath: string;
  /** Maximum number of port increments to attempt when the port is in use. */
  maxPortAttempts?: number;
}

export interface ViewerServerHandle {
  server: http.Server;
  host: string;
  port: number;
  url: string;
  close: () => Promise<void>;
}

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 4173;
const DEFAULT_MAX_PORT_ATTEMPTS = 20;

const KNOWN_SEVERITIES: DiagnosticSeverity[] = [
  'critical',
  'high',
  'medium',
  'low',
  'info',
];

function normalizeSeverity(value: unknown): DiagnosticSeverity {
  if (typeof value !== 'string') {
    return 'unknown';
  }
  const lowered = value.trim().toLowerCase();
  if ((KNOWN_SEVERITIES as string[]).includes(lowered)) {
    return lowered as DiagnosticSeverity;
  }
  return 'unknown';
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Validates and normalizes a parsed JSON object into a DiagnosticReport.
 * Throws an Error with an actionable message when the structure is unsupported.
 */
export function validateReport(raw: unknown): DiagnosticReport {
  if (!isPlainObject(raw)) {
    throw new Error('Unsupported report format: expected a JSON object at the top level.');
  }

  const findingsRaw = raw.findings;
  if (!Array.isArray(findingsRaw)) {
    throw new Error(
      'Unsupported report format: missing required "findings" array. ' +
        'Only structured JSON diagnostic reports are supported.'
    );
  }

  const findings: DiagnosticFinding[] = findingsRaw.map((entry, index) => {
    if (!isPlainObject(entry)) {
      throw new Error(
        `Unsupported report format: finding at index ${index} is not an object.`
      );
    }
    const id =
      typeof entry.id === 'string' && entry.id.length > 0
        ? entry.id
        : `finding-${index + 1}`;
    const title =
      typeof entry.title === 'string' && entry.title.length > 0
        ? entry.title
        : typeof entry.message === 'string' && entry.message.length > 0
        ? entry.message
        : `Finding ${index + 1}`;

    const resources = Array.isArray(entry.resources)
      ? (entry.resources.filter(isPlainObject) as DiagnosticResourceReference[])
      : undefined;

    return {
      ...entry,
      id,
      title,
      severity: normalizeSeverity(entry.severity),
      category:
        typeof entry.category === 'string' && entry.category.length > 0
          ? entry.category
          : undefined,
      status:
        typeof entry.status === 'string' && entry.status.length > 0
          ? entry.status
          : undefined,
      stage:
        typeof entry.stage === 'string' && entry.stage.length > 0
          ? entry.stage
          : undefined,
      description:
        typeof entry.description === 'string' ? entry.description : undefined,
      recommendation:
        typeof entry.recommendation === 'string'
          ? entry.recommendation
          : undefined,
      resources,
      details: isPlainObject(entry.details) ? entry.details : undefined,
    };
  });

  const metadata = isPlainObject(raw.metadata)
    ? (raw.metadata as DiagnosticReportMetadata)
    : undefined;
  const execution = isPlainObject(raw.execution)
    ? (raw.execution as DiagnosticReportExecution)
    : undefined;
  const summary = isPlainObject(raw.summary)
    ? (raw.summary as Record<string, unknown>)
    : undefined;

  return {
    ...raw,
    metadata,
    execution,
    summary,
    findings,
    incomplete: raw.incomplete === true ? true : undefined,
  };
}

/**
 * Loads a structured JSON diagnostic report from disk without modifying it.
 */
export function loadReport(reportPath: string): LoadReportResult {
  const resolved = path.resolve(reportPath);
  let content: string;
  try {
    content = fs.readFileSync(resolved, 'utf8');
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Unknown error reading report file.';
    return {
      ok: false,
      sourcePath: resolved,
      error: `Unable to read report file "${resolved}": ${message}`,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid JSON.';
    return {
      ok: false,
      sourcePath: resolved,
      error: `Malformed JSON in report file "${resolved}": ${message}`,
    };
  }

  try {
    const report = validateReport(parsed);
    return { ok: true, report, sourcePath: resolved };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Unsupported report format.';
    return { ok: false, sourcePath: resolved, error: message };
  }
}

/**
 * Computes summary statistics from a validated report.
 */
export function computeSummaryStatistics(
  report: DiagnosticReport
): ReportSummaryStatistics {
  const bySeverity: Record<string, number> = {};
  const byCategory: Record<string, number> = {};
  const byStatus: Record<string, number> = {};
  const resourceIds = new Set<string>();

  for (const finding of report.findings) {
    const sev = finding.severity || 'unknown';
    bySeverity[sev] = (bySeverity[sev] || 0) + 1;

    const category = finding.category || 'uncategorized';
    byCategory[category] = (byCategory[category] || 0) + 1;

    const status = finding.status || 'unspecified';
    byStatus[status] = (byStatus[status] || 0) + 1;

    if (finding.resources) {
      for (const resource of finding.resources) {
        const key =
          resource.id ||
          resource.uri ||
          resource.name ||
          resource.type ||
          JSON.stringify(resource);
        resourceIds.add(String(key));
      }
    }
  }

  const failedStages: string[] = [];
  const stages = report.execution?.stages;
  if (Array.isArray(stages)) {
    for (const stage of stages) {
      if (!isPlainObject(stage)) continue;
      const status = typeof stage.status === 'string' ? stage.status.toLowerCase() : '';
      if (
        status === 'failed' ||
        status === 'error' ||
        status === 'incomplete' ||
        typeof stage.error === 'string'
      ) {
        failedStages.push(
          typeof stage.name === 'string' && stage.name.length > 0
            ? stage.name
            : 'unnamed-stage'
        );
      }
    }
  }

  const incomplete =
    report.incomplete === true ||
    failedStages.length > 0 ||
    (typeof report.execution?.status === 'string' &&
      ['incomplete', 'failed', 'error', 'partial'].includes(
        report.execution.status.toLowerCase()
      ));

  return {
    totalFindings: report.findings.length,
    bySeverity,
    byCategory,
    byStatus,
    resourceCount: resourceIds.size,
    incomplete,
    failedStages,
  };
}

/**
 * Escapes a string for safe inclusion in HTML text or attribute contexts.
 */
export function escapeHtml(value: unknown): string {
  const str = value === null || value === undefined ? '' : String(value);
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Serializes data for safe embedding inside a <script type="application/json"> tag.
 * Escapes characters that could break out of the script context.
 */
function serializeForScriptTag(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Builds the single-page HTML viewer. All untrusted report content is embedded
 * as escaped JSON and rendered client-side using textContent / DOM APIs.
 */
export function buildViewerHtml(report: DiagnosticReport): string {
  const stats = computeSummaryStatistics(report);
  const payload = serializeForScriptTag({
    report,
    stats,
  });

  const title = `Stellar API Inspector — Diagnostic Report Viewer`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>
  :root {
    --bg: #0f1115;
    --panel: #171a21;
    --border: #2a2f3a;
    --text: #e6e8ee;
    --muted: #9aa3b2;
    --accent: #4f8cff;
    --critical: #ff4d4f;
    --high: #ff7a45;
    --medium: #ffc53d;
    --low: #52c41a;
    --info: #40a9ff;
    --unknown: #8c8c8c;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    background: var(--bg);
    color: var(--text);
    line-height: 1.5;
  }
  header {
    padding: 20px 24px;
    border-bottom: 1px solid var(--border);
    background: var(--panel);
  }
  header h1 { margin: 0 0 4px; font-size: 20px; }
  header .subtitle { color: var(--muted); font-size: 13px; }
  main { padding: 20px 24px; max-width: 1200px; margin: 0 auto; }
  .banner {
    padding: 12px 16px;
    border-radius: 8px;
    margin-bottom: 16px;
    font-size: 14px;
    border: 1px solid var(--border);
  }
  .banner.incomplete {
    background: rgba(255, 77, 79, 0.12);
    border-color: var(--critical);
    color: #ffd6d6;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
    gap: 12px;
    margin-bottom: 20px;
  }
  .stat {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 12px 14px;
  }
  .stat .label { color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: 0.04em; }
  .stat .value { font-size: 22px; font-weight: 600; margin-top: 4px; }
  section { margin-bottom: 24px; }
  section h2 { font-size: 16px; margin: 0 0 10px; }
  .meta-table { width: 100%; border-collapse: collapse; font-size: 13px; }
  .meta-table th, .meta-table td {
    text-align: left;
    padding: 6px 10px;
    border-bottom: 1px solid var(--border);
    vertical-align: top;
  }
  .meta-table th { color: var(--muted); font-weight: 500; width: 220px; }
  .controls {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    margin-bottom: 14px;
    align-items: center;
  }
  .controls input[type="search"], .controls select {
    background: var(--panel);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 8px 10px;
    font-size: 13px;
  }
  .controls input[type="search"] { flex: 1 1 240px; min-width: 200px; }
  .controls .count { color: var(--muted); font-size: 13px; margin-left: auto; }
  .finding {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 8px;
    margin-bottom: 10px;
    overflow: hidden;
  }
  .finding-header {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 12px 14px;
    cursor: pointer;
    user-select: none;
  }
  .finding-header:hover { background: rgba(255,255,255,0.03); }
  .finding-header .caret { color: var(--muted); width: 14px; display: inline-block; }
  .finding-header .title { flex: 1; font-weight: 500; }
  .badge {
    font-size: 11px;
    padding: 2px 8px;
    border-radius: 999px;
    text-transform: uppercase;
    letter-spacing: 0.03em;
    font-weight: 600;
    white-space: nowrap;
  }
  .badge.severity-critical { background: rgba(255,77,79,0.18); color: var(--critical); }
  .badge.severity-high { background: rgba(255,122,69,0.18); color: var(--high); }
  .badge.severity-medium { background: rgba(255,197,61,0.18); color: var(--medium); }
  .badge.severity-low { background: rgba(82,196,26,0.18); color: var(--low); }
  .badge.severity-info { background: rgba(64,169,255,0.18); color: var(--info); }
  .badge.severity-unknown { background: rgba(140,140,140,0.18); color: var(--unknown); }
  .badge.category { background: rgba(79,140,255,0.15); color: var(--accent); }
  .badge.status { background: rgba(255,255,255,0.08); color: var(--muted); }
  .finding-body {
    display: none;
    padding: 0 14px 14px;
    border-top: 1px solid var(--border);
    font-size: 13px;
  }
  .finding.open .finding-body { display: block; }
  .finding-body .field { margin-top: 10px; }
  .finding-body .field .field-label { color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: 0.04em; margin-bottom: 2px; }
  .finding-body pre {
    background: #0b0d11;
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 10px;
    overflow-x: auto;
    font-size: 12px;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .resource-list { list-style: none; padding: 0; margin: 0; }
  .resource-list li {
    padding: 6px 8px;
    border: 1px solid var(--border);
    border-radius: 6px;
    margin-bottom: 6px;
    font-size: 12px;
  }
  .resource-list .resource-type { color: var(--accent); font-weight: 600; margin-right: 6px; }
  .empty { color: var(--muted); font-size: 13px; padding: 12px 0; }
  footer { color: var(--muted); font-size: 12px; padding: 16px 24px; border-top: 1px solid var(--border); text-align: center; }
</style>
</head>
<body>
<header>
  <h1>Stellar API Inspector — Diagnostic Report Viewer</h1>
  <div class="subtitle">Read-only local view. The source report is never modified.</div>
</header>
<main>
  <div id="banner"></div>
  <div class="grid" id="stats"></div>
  <section id="metadata-section">
    <h2>Report Metadata</h2>
    <div id="metadata"></div>
  </section>
  <section id="execution-section">
    <h2>Execution Information</h2>
    <div id="execution"></div>
  </section>
  <section id="findings-section">
    <h2>Findings</h2>
    <div class="controls">
      <input type="search" id="search" placeholder="Search findings by title, description, category, resource..." aria-label="Search findings" />
      <select id="severity-filter" aria-label="Filter by severity"><option value="">All severities</option></select>
      <select id="category-filter" aria-label="Filter by category"><option value="">All categories</option></select>
      <select id="status-filter" aria-label="Filter by status"><option value="">All statuses</option></select>
      <span class="count" id="finding-count"></span>
    </div>
    <div id="findings"></div>
  </section>
</main>
<footer>Stellar API Inspector · Local Diagnostic Report Viewer</footer>
<script id="report-data" type="application/json">${payload}</script>
<script>
(function () {
  "use strict";
  var dataEl = document.getElementById("report-data");
  var data = JSON.parse(dataEl.textContent || "{}");
  var report = data.report || { findings: [] };
  var stats = data.stats || {};

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function renderBanner() {
    var banner = document.getElementById("banner");
    clear(banner);
    if (stats.incomplete) {
      banner.className = "banner incomplete";
      var msg = "This report appears incomplete or contains failed inspection stages.";
      if (stats.failedStages && stats.failedStages.length) {
        msg += " Failed stages: " + stats.failedStages.join(", ") + ".";
      }
      banner.textContent = msg;
    } else {
      banner.className = "";
      banner.textContent = "";
    }
  }

  function renderStats() {
    var container = document.getElementById("stats");
    clear(container);
    var cards = [
      ["Total findings", stats.totalFindings || 0],
      ["Resources referenced", stats.resourceCount || 0],
      ["Incomplete", stats.incomplete ? "Yes" : "No"]
    ];
    var sev = stats.bySeverity || {};
    Object.keys(sev).sort().forEach(function (key) {
      cards.push(["Severity: " + key, sev[key]]);
    });
    cards.forEach(function (pair) {
      var card = el("div", "stat");
      card.appendChild(el("div", "label", pair[0]));
      card.appendChild(el("div", "value", pair[1]));
      container.appendChild(card);
    });
  }

  function renderKeyValueTable(container, obj) {
    clear(container);
    if (!obj || typeof obj !== "object" || Object.keys(obj).length === 0) {
      container.appendChild(el("div", "empty", "No information available."));
      return;
    }
    var table = el("table", "meta-table");
    Object.keys(obj).forEach(function (key) {
      var value = obj[key];
      if (value === undefined || value === null) return;
      var tr = el("tr");
      tr.appendChild(el("th", null, key));
      var td = el("td");
      if (typeof value === "object") {
        var pre = el("pre", null, JSON.stringify(value, null, 2));
        td.appendChild(pre);
      } else {
        td.textContent = String(value);
      }
      tr.appendChild(td);
      table.appendChild(tr);
    });
    container.appendChild(table);
  }

  function renderExecution() {
    var container = document.getElementById("execution");
    clear(container);
    var execution = report.execution;
    if (!execution) {
      container.appendChild(el("div", "empty", "No execution information available."));
      return;
    }
    var summary = {};
    ["startedAt", "completedAt", "durationMs", "status"].forEach(function (k) {
      if (execution[k] !== undefined) summary[k] = execution[k];
    });
    renderKeyValueTable(container, summary);
    if (Array.isArray(execution.stages) && execution.stages.length) {
      var stagesTitle = el("h2", null, "Stages");
      stagesTitle.style.marginTop = "16px";
      container.appendChild(stagesTitle);
      var table = el("table", "meta-table");
      var header = el("tr");
      ["Stage", "Status", "Duration (ms)", "Error"].forEach(function (h) {
        header.appendChild(el("th", null, h));
      });
      table.appendChild(header);
      execution.stages.forEach(function (stage) {
        if (!stage || typeof stage !== "object") return;
        var tr = el("tr");
        tr.appendChild(el("td", null, stage.name || "unnamed"));
        tr.appendChild(el("td", null, stage.status || "unknown"));
        tr.appendChild(el("td", null, stage.durationMs !== undefined ? stage.durationMs : ""));
        tr.appendChild(el("td", null, stage.error || ""));
        table.appendChild(tr);
      });
      container.appendChild(table);
    }
  }

  var allFindings = Array.isArray(report.findings) ? report.findings : [];

  function populateFilter(selectId, values, label) {
    var select = document.getElementById(selectId);
    var existing = select.querySelectorAll("option");
    for (var i = existing.length - 1; i >= 0; i--) {
      if (existing[i].value !== "") select.removeChild(existing[i]);
    }
    values.forEach(function (v) {
      var opt = document.createElement("option");
      opt.value = v;
      opt.textContent = v;
      select.appendChild(opt);
    });
  }

  function uniqueSorted(values) {
    var seen = {};
    var out = [];
    values.forEach(function (v) {
      if (v === undefined || v === null || v === "") return;
      var s = String(v);
      if (!seen[s]) { seen[s] = true; out.push(s); }
    });
    return out.sort();
  }

  function initFilters() {
    populateFilter("severity-filter", uniqueSorted(allFindings.map(function (f) { return f.severity; })));
    populateFilter("category-filter", uniqueSorted(allFindings.map(function (f) { return f.category; })));
    populateFilter("status-filter", uniqueSorted(allFindings.map(function (f) { return f.status; })));
  }

  function findingMatches(finding, query, severity, category, status) {
    if (severity && finding.severity !== severity) return false;
    if (category && finding.category !== category) return false;
    if (status && finding.status !== status) return false;
    if (!query) return true;
    var haystack = [
      finding.id,
      finding.title,
      finding.description,
      finding.category,
      finding.status,
      finding.stage,
      finding.recommendation
    ].filter(Boolean).join(" ").toLowerCase();
    if (haystack.indexOf(query) !== -1) return true;
    if (Array.isArray(finding.resources)) {
      for (var i = 0; i < finding.resources.length; i++) {
        var r = finding.resources[i];
        if (!r || typeof r !== "object") continue;
        var rText = [r.id, r.name, r.type, r.uri].filter(Boolean).join(" ").toLowerCase();
        if (rText.indexOf(query) !== -1) return true;
      }
    }
    return false;
  }

  function buildFindingElement(finding) {
    var wrapper = el("div", "finding");
    var header = el("div", "finding-header");
    header.setAttribute("role", "button");
    header.setAttribute("tabindex", "0");
    header.setAttribute("aria-expanded", "false");

    var caret = el("span", "caret", "▸");
    header.appendChild(caret);
    header.appendChild(el("span", "title", finding.title || finding.id || "Finding"));

    var sev = finding.severity || "unknown";
    header.appendChild(el("span", "badge severity-" + sev, sev));
    if (finding.category) {
      header.appendChild(el("span", "badge category", finding.category));
    }
    if (finding.status) {
      header.appendChild(el("span", "badge status", finding.status));
    }

    var body = el("div", "finding-body");

    function addField(label, value) {
      if (value === undefined || value === null || value === "") return;
      var field = el("div", "field");
      field.appendChild(el("div", "field-label", label));
      if (typeof value === "object") {
        field.appendChild(el("pre", null, JSON.stringify(value, null, 2)));
      } else {
        field.appendChild(el("div", null, String(value)));
      }
      body.appendChild(field);
    }

    addField("ID", finding.id);
    addField("Description", finding.description);
    addField("Stage", finding.stage);
    addField("Recommendation", finding.recommendation);

    if (Array.isArray(finding.resources) && finding.resources.length) {
      var resField = el("div", "field");
      resField.appendChild(el("div", "field-label", "Referenced Resources"));
      var list = el("ul", "resource-list");
      finding.resources.forEach(function (resource) {
        if (!resource || typeof resource !== "object") return;
        var li = el("li");
        if (resource.type) {
          li.appendChild(el("span", "resource-type", resource.type));
        }
        var parts = [];
        if (resource.id) parts.push("id: " + resource.id);
        if (resource.name) parts.push("name: " + resource.name);
        if (resource.uri) parts.push("uri: " + resource.uri);
        li.appendChild(document.createTextNode(parts.join(" · ")));
        list.appendChild(li);
      });
      resField.appendChild(list);
      body.appendChild(resField);
    }

    if (finding.details && typeof finding.details === "object") {
      addField("Details", finding.details);
    }

    function toggle() {
      var open = wrapper.classList.toggle("open");
      caret.textContent = open ? "▾" : "▸";
      header.setAttribute("aria-expanded", open ? "true" : "false");
    }

    header.addEventListener("click", toggle);
    header.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        toggle();
      }
    });

    wrapper.appendChild(header);
    wrapper.appendChild(body);
    return wrapper;
  }

  function renderFindings() {
    var container = document.getElementById("findings");
    clear(container);
    var query = (document.getElementById("search").value || "").trim().toLowerCase();
    var severity = document.getElementById("severity-filter").value;
    var category = document.getElementById("category-filter").value;
    var status = document.getElementById("status-filter").value;

    var filtered = allFindings.filter(function (f) {
      return findingMatches(f, query, severity, category, status);
    });

    document.getElementById("finding-count").textContent =
      filtered.length + " of " + allFindings.length + " findings";

    if (filtered.length === 0) {
      container.appendChild(el("div", "empty", "No findings match the current filters."));
      return;
    }

    filtered.forEach(function (finding) {
      container.appendChild(buildFindingElement(finding));
    });
  }

  renderBanner();
  renderStats();
  renderKeyValueTable(document.getElementById("metadata"), report.metadata);
  renderExecution();
  initFilters();
  renderFindings();

  document.getElementById("search").addEventListener("input", renderFindings);
  document.getElementById("severity-filter").addEventListener("change", renderFindings);
  document.getElementById("category-filter").addEventListener("change", renderFindings);
  document.getElementById("status-filter").addEventListener("change", renderFindings);
})();
</script>
</body>
</html>`;
}

function buildErrorHtml(message: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Stellar API Inspector — Report Viewer Error</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0f1115; color: #e6e8ee; padding: 40px; }
  .box { max-width: 720px; margin: 0 auto; background: #171a21; border: 1px solid #ff4d4f; border-radius: 8px; padding: 24px; }
  h1 { font-size: 18px; margin-top: 0; color: #ff4d4f; }
  pre { background: #0b0d11; padding: 12px; border-radius: 6px; overflow-x: auto; white-space: pre-wrap; }
</style>
</head>
<body>
<div class="box">
  <h1>Unable to load diagnostic report</h1>
  <pre>${escapeHtml(message)}</pre>
</div>
</body>
</html>`;
}

function isPortAvailable(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.once('error', () => resolve(false));
    tester.once('listening', () => {
      tester.close(() => resolve(true));
    });
    tester.listen(port, host);
  });
}

async function findAvailablePort(
  host: string,
  startPort: number,
  maxAttempts: number
): Promise<number> {
  for (let i = 0; i < maxAttempts; i++) {
    const candidate = startPort + i;
    if (candidate > 65535) break;
    // eslint-disable-next-line no-await-in-loop
    const available = await isPortAvailable(host, candidate);
    if (available) {
      return candidate;
    }
  }
  throw new Error(
    `Unable to bind to ${host}: no available port found in range ${startPort}-${
      startPort + maxAttempts - 1
    }. Specify a different port with --port.`
  );
}

/**
 * Starts a local HTTP server that serves the read-only report viewer.
 * Binds to loopback (127.0.0.1) by default. Handles port conflicts by
 * attempting subsequent ports and produces actionable diagnostics.
 */
export async function startViewerServer(
  options: ViewerServerOptions
): Promise<ViewerServerHandle> {
  const host = options.host || DEFAULT_HOST;
  const requestedPort =
    typeof options.port === 'number' && options.port >= 0
      ? options.port
      : DEFAULT_PORT;
  const maxAttempts = options.maxPortAttempts || DEFAULT_MAX_PORT_ATTEMPTS;

  const loadResult = loadReport(options.reportPath);
  let html: string;
  if (loadResult.ok && loadResult.report) {
    html = buildViewerHtml(loadResult.report);
  } else {
    html = buildErrorHtml(loadResult.error || 'Unknown error loading report.');
  }

  let port: number;
  if (requestedPort === 0) {
    // Let the OS assign an ephemeral port.
    port = 0;
  } else {
    port = await findAvailablePort(host, requestedPort, maxAttempts);
  }

  const server = http.createServer((req, res) => {
    try {
      const requestUrl = new URL(req.url || '/', `http://${host}`);
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Method Not Allowed');
        return;
      }
      if (requestUrl.pathname === '/' || requestUrl.pathname === '/index.html') {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy':
            "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'",
        });
        res.end(req.method === 'HEAD' ? undefined : html);
        return;
      }
      if (requestUrl.pathname === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ status: 'ok' }));
        return;
      }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Internal Server Error');
    }
  });

  await new Promise<void>((resolve, reject