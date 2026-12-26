#!/usr/bin/env node

import { Command } from 'commander';
import ora from 'ora';
import fs from 'fs';
import chalk from 'chalk';
import {
  fetchAsset,
  fetchLedger,
  inspectHorizon,
  inspectHorizonFeeStats,
} from '../inspectors/horizon';
import { inspectAccountFlags } from '../inspectors/flags';
import { inspectSoroban, validateSorobanUrl } from '../inspectors/soroban';
import {
  compareSorobanVersions,
  inspectSorobanVersion,
  SorobanVersionMetadata,
} from '../inspectors/soroban-version';
import { inspectRpcCapabilities, validateRpcUrl } from '../inspectors/rpc-capabilities';
import { formatContractInspectionReport } from '../output/contract-report';
import { formatAccountMergeAudit } from '../output/account-merge-audit';
import { auditAccount } from '../inspectors/account';
import { auditAccountMerge, validateMergeAccountIds } from '../inspectors/account-merge-audit';
import {
  auditMergeDestinationCompatibility,
  validateDestinationAuditIds,
} from '../inspectors/account-merge-destination-audit';
import { formatAccountMergeDestinationAudit } from '../output/account-merge-destination-audit';
import { fetchOrderBook } from '../inspectors/orderbook';
import { runHealthDashboard } from '../inspectors/health';
import { parseAsset } from '../utils/assets';
import { registerValreb001Commands } from './commands/valreb001';
import { registerValrebInspectors326329 } from './commands/valreb-inspectors-326-329';
import { registerOverlayBatchInspectionCommands } from './commands/overlay-batch-inspection';
import { registerLedgerOverlayInspectionCommands } from './commands/ledger-overlay-inspection';
import { registerOverlayAnalysisCommands } from './commands/overlay-analysis';
import { registerRdjReports317320 } from './commands/rdj-reports-317-320';
import { registerValrebAuditCommands } from './commands/valreb-audits';
import { decodeTransactionEnvelope } from '../inspectors/decode';
import { analyzeFeeBumpTransaction } from '../inspectors/fee-bump';
import { validateTxTestConfig, runTxTest } from '../inspectors/tx-test';
import {
  formatBytes,
  formatFeeStatsRows,
  formatLedgerLinksRows,
  formatLedgerRows,
  formatTable,
  formatXlm,
} from '../utils/formatters';
import { analyzeLedgerRange } from '../services/ledger-analyzer';
import { formatRemainingQuota, formatResetTime } from '../utils/rate-limit';
import { logger } from '../utils/logger';
import { registerRdjSavyyCommands } from './commands/rdj-savyy';
import { validateHorizonUrl } from '../utils/urls';
import { registerFzAuditCommands } from './commands/fz-audits';
import { registerProtocolUpgradeTimelineCommands } from './commands/protocol-upgrade-timeline';
import { registerHomeDomainDnsCommands } from './commands/home-domain-dns';
import { registerSignedPayloadSignerCommands } from './commands/signed-payload-signer';
import { registerFreezyyyArchCommands } from './commands/freezyyy-arch';
import { registerFreezyyyOfflineSigningCommands } from './commands/freezyyy-offline-signing';
import { registerFreezyyyDbMigrationCommands } from './commands/freezyyy-db-migration';
import { registerFreezyyyFeeEstimateCommands } from './commands/freezyyy-fee-estimate';
import { registerFreezyyyPeerCompatCommands } from './commands/freezyyy-peer-compat';
import { registerRdjAuditInspectorsCommands } from './commands/rdj-audit-inspectors';
import { registerTxSetPhaseCommands } from './commands/tx-set-phases';
import { registerSequenceNumberEncodingCommands } from './commands/sequence-number-encoding';
import { registerOperationLedgerEntryInspectorCommands } from './commands/operation-ledger-entry-inspectors';
import { LAG_WARNING_THRESHOLD } from '../utils/health-score';
import { outputJsonError } from '../output/json';
import { inspectSorobanContract } from '../services/soroban-contract';
import { inspectNetworkPassphrase } from '../services/network-validator';
import { fetchOperations } from '../services/operations';
import {
  formatClaimableBalanceReport,
  formatOffersReport,
  inspectAccountOffers,
  inspectClaimableBalance,
} from '../services/account-market';
import { inspectSorobanTransaction, validateTransactionHash } from '../inspectors/soroban-tx';
import { fetchTrades } from '../services/trades';
import {
  formatLiquidityPoolReport,
  formatSponsorshipReport,
  inspectLiquidityPool,
  inspectSponsorship,
} from '../services/sponsorship-liquidity';
import {
  analyzeTransactionEffects,
  formatAccountDataReport,
  formatEffectsReport,
  formatPathsReport,
  inspectAccountData,
  inspectOperationEffects,
  inspectPaths,
} from '../services/route-effects-data';
import { runInteractiveMode } from '../prompts/main-menu';
import { auditIssuerAuthorization } from '../inspectors/issuer-auth-audit';
import { formatIssuerAuthAuditReport } from '../output/issuer-auth-audit-report';
import {
  buildIssuerAuthFlagReport,
  fetchIssuerAccountResponse,
  isValidIssuerId,
} from '../services/issuer-auth-flag-transitions';
import { formatIssuerAuthFlagTransitionReport } from '../output/issuer-auth-flag-transitions-report';
import {
  buildSequenceSnapshotReport,
  fetchAccountSequenceResponse,
  isValidAccountId,
} from '../services/account-sequence-snapshot';
import { formatSequenceSnapshotReport } from '../output/account-sequence-snapshot-report';
import {
  buildSignerInspectionReport,
  fetchAccountSignerResponse,
  isValidAccountId as isValidSignerAccountId,
} from '../services/account-signer-inspection';
import { formatSignerInspectionReport } from '../output/account-signer-inspection-report';
import { auditAccountSequence } from '../inspectors/sequence-audit';
import { formatSequenceAuditReport } from '../output/sequence-audit-report';
import { analyzeLedgerGaps } from '../inspectors/ledger-gap-analysis';
import { formatLedgerGapReport } from '../output/ledger-gap-report';
import { auditAssetMetadata, AssetMetadataInput } from '../inspectors/asset-metadata-audit';
import { formatAssetMetadataAuditReport } from '../output/asset-metadata-audit-report';
import { inspectTls } from '../services/tls-inspector';
import { registerDevMakeemCommands } from './commands/dev-makeem';
import { registerMakeemHorizonDiagCommands } from './commands/makeem-horizon-diag';
import { registerAccountAssetDiagnosticsCommands } from './commands/account-asset-diagnostics';
import { registerThanosmexcCommands } from './commands/thanosmexc';
import { registerMakeemReports322325Commands } from './commands/makeem-reports-322-325';
import { registerConfigPeerEventDiagnosticsCommands } from './commands/config-peer-event-diagnostics';
import { registerSepCompliance2Commands } from './commands/sep-compliance-2';
import { registerSepCompliance3Commands } from './commands/sep-compliance-3';
import { registerSepCompliance4Commands } from './commands/sep-compliance-4';
import { registerWasmStaticAnalysisCommands } from './commands/wasm-static-analysis';
import { registerWasmBinaryCommands } from './commands/wasm-binary';
import { registerRpcDiagnosticsCommands } from './commands/rpc-diagnostics';
import { registerTransactionHorizonDiagnosticsCommands } from './commands/transaction-horizon-diagnostics';
import { registerEmeka12Commands } from './commands/emeka-12';
import { inspectContractEnvMeta } from '../services/contract-env-meta';
import { formatContractEnvMetaReport } from '../output/contract-env-meta-report';
import { auditProcessRuntime } from '../services/stellar-core-process-runtime';
import { formatProcessRuntimeReport } from '../output/stellar-core-process-runtime-report';
import { inspectCoreLogs, LogLevel as CoreLogLevel } from '../services/stellar-core-log-inspection';
import { formatCoreLogInspectionReport } from '../output/stellar-core-log-inspection-report';
import { auditConfigCompatibility } from '../services/stellar-core-config-compat-audit';
import { formatConfigCompatAuditReport } from '../output/stellar-core-config-compat-audit-report';
import { buildConfigProvenanceReport } from '../services/stellar-core-config-provenance';
import { formatConfigProvenanceReport } from '../output/stellar-core-config-provenance-report';
import { auditValidatorIdentity } from '../services/stellar-core-validator-identity-audit';
import { formatValidatorIdentityAuditReport } from '../output/stellar-core-validator-identity-audit-report';
import { registerDantama022Commands } from './commands/dantama022';
import { registerDantama022XdrCommands } from './commands/dantama022-xdr';
import { registerDantama022CoreDiagnosticsCommands } from './commands/dantama022-core-diagnostics';
import { registerIssue340Commands } from './commands/issue-340';
import { registerIssue339Commands } from './commands/issue-339';
import { registerIssue338Commands } from './commands/issue-338';
import { registerIssue337Commands } from './commands/issue-337';
import { registerIssue436Commands } from './commands/issue-436';
import { registerStorageCostProjectionCommand } from './commands/storage-cost-projection';
import { registerLocalNetCommands } from './commands/local-net';
import { registerTxSlaMonitorCommands } from './commands/tx-sla-monitor';
import dotenv from 'dotenv';
import { ExitCode, exitCodeForError, exitCodeForMissingResult, reportFindings } from './exit-codes';
import { lazyFunction, registerOptional, unavailableModules } from './optional-modules';
import { configureRuntime, installProcessHandlers, runCommand } from './runtime';
import { registerCompletionCommand } from './commands/completion';
import { registerConfigProfileCommands } from './commands/config-profiles';
import { profiler } from '../utils/execution-profiler';
import { registerDevdaveAssignedCommands } from './commands/devdave-assigned';
import { registerFrancisAssignedCommands } from './commands/francis-assigned';
import { registerOgunAssignedCommands } from './commands/ogun-assigned';
import { registerUdokaAssignedCommands } from './commands/udoka-assigned';
import { registerEmmanuellruth55Commands } from './commands/emmanuellruth55-gif';
import { formatRecoveryReadinessReport } from '../output/recovery-readiness-report';
import { registerOgunu7747Commands } from './commands/ogunu7747';
import { registerLedgerOperationTypeDistributionCommands } from './commands/ledger-operation-type-distribution';
import { registerIssue538Commands } from './commands/issue-538';
import { registerIssue539Commands } from './commands/issue-539';
import { registerIssue540Commands } from './commands/issue-540';
import { registerIssue541Commands } from './commands/issue-541';
import { registerWasmStaticAnalysisCommands } from './commands/wasm-static-analysis';
import { registerWasmBinaryCommands } from './commands/wasm-binary';
import { registerWasmSectionAuditCommands } from './commands/wasm-section-audit';
import { registerWasmStaticAnalysisCommands } from './commands/wasm-static-analysis';
import { registerWasmBinaryCommands } from './commands/wasm-binary';
import { registerWasmSectionAuditCommands } from './commands/wasm-section-audit';
import { registerWasmValidationAuditCommands } from './commands/wasm-validation-audit';
import { registerWasmStaticAnalysisCommands } from './commands/wasm-static-analysis';
import { registerWasmBinaryCommands } from './commands/wasm-binary';
import { registerWasmSectionAuditCommands } from './commands/wasm-section-audit';
import { registerWasmValidationAuditCommands } from './commands/wasm-validation-audit';
import { registerWasmCompatibilityAuditCommands } from './commands/wasm-compatibility-audit';
import { registerWasmStaticAnalysisCommands } from './commands/wasm-static-analysis';
import { registerWasmBinaryCommands } from './commands/wasm-binary';
import { registerWasmSectionAuditCommands } from './commands/wasm-section-audit';
import { registerWasmValidationAuditCommands } from './commands/wasm-validation-audit';
import { registerWasmCompatibilityAuditCommands } from './commands/wasm-compatibility-audit';
import { registerWasmInstructionAuditCommands } from './commands/wasm-instruction-audit';

// These modules are missing or have missing dependencies, so they are only loaded when used.
const inspectCoreMetrics = lazyFunction(
  'core-metrics',
  () => require('../services/core-metrics-inspection').inspectCoreMetrics,
);
const formatCoreMetricsReport = lazyFunction(
  'core-metrics',
  () => require('../output/core-metrics-report').formatCoreMetricsReport,
);
const validateCoreMetricsExport = lazyFunction(
  'core-metrics-validate',
  () => require('../services/core-metrics-validation').validateCoreMetricsExport,
);
const formatCoreMetricsValidationReport = lazyFunction(
  'core-metrics-validate',
  () => require('../output/core-metrics-validation-report').formatCoreMetricsValidationReport,
);
const inspectScpState = lazyFunction(
  'core-scp-state',
  () => require('../services/scp-state-inspection').inspectScpState,
);
const formatScpStateReport = lazyFunction(
  'core-scp-state',
  () => require('../output/scp-state-report').formatScpStateReport,
);
const auditAdminEndpoints = lazyFunction(
  'core-admin-endpoints',
  () => require('../services/admin-endpoint-audit').auditAdminEndpoints,
);
const formatAdminEndpointAuditReport = lazyFunction(
  'core-admin-endpoints',
  () => require('../output/admin-endpoint-audit-report').formatAdminEndpointAuditReport,
);
const assessRecoveryReadiness = lazyFunction(
  'recovery-readiness',
  () => require('../services/recovery-readiness').assessRecoveryReadiness,
);
const compareEndpoints = lazyFunction(
  'endpoint comparison',
  () => require('../services/endpoint-inspector').compareEndpoints,
);
const analyzeTransaction = lazyFunction(
  'transaction analysis',
  () => require('../services/transaction-analyzer').analyzeTransaction,
);
const validateTxHash = lazyFunction(
  'transaction analysis',
  () => require('../services/transaction-analyzer').validateTransactionHash,
);
const analyzeTransactionResult = lazyFunction(
  'transaction result analysis',
  () => require('../services/transaction-result-analyzer').analyzeTransactionResult,
);
const analyzeTransactionDependencyGraph = lazyFunction(
  'tx-dependency-graph',
  () => require('../services/transaction-dependency-graph').analyzeTransactionDependencyGraph,
);
const formatDependencyGraphReport = lazyFunction(
  'tx-dependency-graph',
  () => require('../output/transaction-dependency-graph-report').formatDependencyGraphReport,
);
const attributeWorkflowCosts = lazyFunction(
  'workflow-cost-attribution',
  () => require('../services/workflow-cost-attribution').attributeWorkflowCosts,
);
const formatWorkflowCostReport = lazyFunction(
  'workflow-cost-attribution',
  () => require('../output/workflow-cost-attribution-report').formatWorkflowCostReport,
);
import { registerApiSchemaValidatorCommands } from './commands/api-schema-validator';
import { registerDiagnosticReportTemplateCommands } from './commands/diagnostic-report-templates';
import { registerDiagnosticReportViewerCommands } from './commands/diagnostic-report-viewer';
import { registerUsageAnalyticsCommands } from './commands/usage-analytics';
import { registerSdkInteropCommands } from './commands/sdk-interop';
import { registerTransactionLifecycleCommands } from './commands/transaction-lifecycle';
import { registerAssetVerificationProfileCommands } from './commands/asset-verification-profiles';
import { registerTransactionScenarioCommands } from './commands/transaction-scenarios';
import { registerNetworkDiagnosticsCommands } from './commands/network-diagnostics';
import { registerLedgerReferenceInspectorCommands } from './commands/ledger-reference-inspectors';
import { registerIssue360Commands } from './commands/issue-360';
import { registerIssue362Commands } from './commands/issue-362';
import { registerIssue384Commands } from './commands/issue-384';
import { registerIssue409Commands } from './commands/issue-409';

import {
  beginCommandDeadline,
  getDefaultTimeoutPolicy,
  installSdkTimeouts,
  isTimeoutExplicit,
  parseTimeoutOptions,
  parseTimeoutValue,
  resolveTimeoutPolicy,
  setDefaultTimeoutPolicy,
  timeoutOptionsFromEnv,
  type TimeoutPolicy,
} from '../utils/timeout';

dotenv.config();

const program = new Command();

program
  .name('stellar-api-inspector')
  .description('🔍 CLI inspection and health-checking tool for Stellar & Soroban endpoints')
  // Global options must precede the subcommand; the same flags after a
  // subcommand are command-level overrides.
  .enablePositionalOptions()
  .option(
    '--connect-timeout <duration>',
    'Max time to establish a connection / receive response headers (default 10s; e.g. 5000, 5s)',
  )
  .option(
    '--response-timeout <duration>',
    'Max time for a single request until its body is read (default 30s)',
  )
  .option(
    '--overall-timeout <duration>',
    'Max time for the whole command, across all requests and pages (default 120s)',
  )
  .option(
    '--concurrency <n>',
    'Max simultaneous requests for both Horizon and Soroban RPC (default: Horizon 6, Soroban 4)',
  )
  .option('--horizon-concurrency <n>', 'Max simultaneous Horizon requests (default 6)')
  .option('--soroban-concurrency <n>', 'Max simultaneous Soroban RPC requests (default 4)')
  .version(INSPECTOR_VERSION);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Create an ora spinner that is silenced in JSON mode.
 * In JSON mode all spinner output must stay off stdout so the JSON stream
 * remains clean and parseable by tools like jq.
 */
const activeSpinners = new Set<{ stop(): unknown }>();

function makeSpinner(text: string, jsonMode: boolean) {
  if (jsonMode) {
    // Return a no-op spinner so callers don't need to guard every call site.
    return {
      succeed: (_msg?: string) => undefined,
      fail: (_msg?: string) => undefined,
      start: () => noopSpinner,
    };
  }
  const spinner = ora(text);
  activeSpinners.add(spinner);
  // After an interruption the spinner must not print a misleading success/failure line.
  for (const method of ['succeed', 'fail', 'warn', 'info'] as const) {
    const original = spinner[method].bind(spinner);
    spinner[method] = ((msg?: string) => {
      activeSpinners.delete(spinner);
      if (getCancellation().isCancelled) return spinner.stop();
      return original(msg);
    }) as typeof spinner.succeed;
  }
  return spinner;
}

const noopSpinner = {
  succeed: (_msg?: string) => undefined,
  fail: (_msg?: string) => undefined,
  start: () => noopSpinner,
};

/**
 * Map an internal asset movement type key to a human-readable label.
 */
function movementTypeLabel(type: string): string {
  const labels: Record<string, string> = {
    xlm_sent: 'XLM Sent',
    assets_received: 'Assets Received',
    account_funded: 'Account Funded',
    trustline_created: 'Trustline Created',
    asset_exchanged: 'Asset Exchanged',
    account_merged: 'Account Merged',
    general: 'General',
  };
  return labels[type] || type;
}

/**
 * Write the result of an inspection command.
 *
 * In JSON mode  → pretty-print the data envelope to stdout.
 * In plain mode → write the human-readable formatted text (or save to file).
 */
function writeResult(
  data: unknown,
  options: { json?: boolean; output?: string },
  prettyText: string,
): void {
  // Policy: nothing produced after cancellation is written as a finished report.
  if (getCancellation().isCancelled) return;
  if (options.json) {
    const jsonStr = profiler.measure('report-generation', () =>
      JSON.stringify({ ok: true, data }, null, 2),
    );
    if (options.output) {
      fs.writeFileSync(options.output, jsonStr, 'utf8');
      // File save confirmation goes to stderr so stdout stays clean
      process.stderr.write(chalk.green(`[SUCCESS] Output saved to ${options.output}\n`));
    } else {
      process.stdout.write(jsonStr + '\n');
    }
  } else {
    if (options.output) {
      // Strip ANSI codes before writing to a file
      const cleanText = prettyText.replace(
        // eslint-disable-next-line no-control-regex
        /[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g,
        '',
      );
      fs.writeFileSync(options.output, cleanText, 'utf8');
      logger.success(`Output saved to ${options.output}`);
    } else {
      console.log(prettyText);
    }
  }
}

// ---------------------------------------------------------------------------
// 1. Horizon Endpoint Checker
// ---------------------------------------------------------------------------
registerValreb001Commands(program);
registerValrebInspectors326329(program);
registerOverlayBatchInspectionCommands(program);
registerLedgerOverlayInspectionCommands(program);
registerOptional(
  program,
  'overlay-fixture-wasm',
  () => require('./commands/overlay-fixture-wasm').registerOverlayFixtureWasmCommands,
);
registerOverlayAnalysisCommands(program);
registerRdjReports317320(program);
registerValrebAuditCommands(program);
registerDantama022Commands(program);
registerDantama022XdrCommands(program);
registerDantama022CoreDiagnosticsCommands(program);
registerIssue340Commands(program);
registerIssue339Commands(program);
registerIssue338Commands(program);
registerIssue337Commands(program);
registerIssue436Commands(program);
registerStorageCostProjectionCommand(program);
registerLocalNetCommands(program);
registerTxSlaMonitorCommands(program);


program
  .command('horizon <url>')
  .description('Inspect Stellar Horizon endpoint health, metadata, fee stats, and TLS security')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .option('-v, --verbose', 'Verbose mode')
  .action(async (url: string, options: { json?: boolean; output?: string; verbose?: boolean }) => {
    if (options.verbose) logger.setLevel('debug');
    if (options.json) logger.setJsonMode(true);

    const validation = validateHorizonUrl(url);
    if (!validation.valid) {
      if (options.json) outputJsonError(validation.error!, ExitCode.INVALID_INPUT);
      logger.error(validation.error!);
      process.exit(ExitCode.INVALID_INPUT);
    }

    const spinner = makeSpinner(`Connecting to Horizon endpoint: ${url}`, !!options.json).start();
    const info = await inspectHorizon(url);

    if (info.status === 'offline') {
      spinner.fail(`Horizon endpoint is offline or unreachable: ${url}`);
      if (options.json) outputJsonError(`Horizon endpoint is offline or unreachable: ${url}`, ExitCode.SERVICE_UNAVAILABLE);
      process.exit(ExitCode.SERVICE_UNAVAILABLE);
    }

    // Run the TLS/SSL security inspection alongside the fee stats request.
    // TLS failures degrade gracefully: they are surfaced as warnings rather
    // than failing the whole command.
    const [feeStats, tls] = await Promise.all([inspectHorizonFeeStats(url), inspectTls(info.url)]);
    spinner.succeed(`Horizon inspection complete.`);

    const outputData = { info, feeStats, tls };

    // Build human-readable text
    let text = `\n${chalk.bold.green('=== Stellar Horizon API Node Inspection ===')}\n\n`;
    const rows = [
      ['Property', 'Value'],
      ['Node Status', chalk.green(info.status.toUpperCase())],
      ['Response Latency', `${info.latencyMs}ms`],
      ['Network Passphrase', info.networkPassphrase || 'Unknown'],
      ['Protocol Version', String(info.protocolVersion ?? 'Unknown')],
      ['Horizon Version', info.horizonVersion || 'Unknown'],
      ['Stellar Core Version', info.coreVersion || 'Unknown'],
      ['History Ledger Sequence', String(info.historyLatestLedger ?? 'Unknown')],
      ['Core Ledger Sequence', String(info.coreLatestLedger ?? 'Unknown')],
    ];

    if (info.rateLimit.hasRateLimitInfo || info.rateLimit.limit !== null) {
      const rl = info.rateLimit;

      rows.push(['', '']); // blank separator row
      rows.push([chalk.bold('Rate Limit (Max)'), rl.limit !== null ? String(rl.limit) : 'Unknown']);

      // Color the remaining quota: red when low, yellow when moderately used,
      // green otherwise.
      const remainingDisplay = formatRemainingQuota(rl);
      let coloredRemaining: string;
      if (rl.isLow) {
        coloredRemaining = chalk.red(`${remainingDisplay} ⚠ LOW`);
      } else if (rl.remainingPercent !== null && rl.remainingPercent < 50) {
        coloredRemaining = chalk.yellow(remainingDisplay);
      } else {
        coloredRemaining = chalk.green(remainingDisplay);
      }
      rows.push([chalk.bold('Rate Limit (Remaining)'), coloredRemaining]);
      rows.push([chalk.bold('Rate Limit (Resets In)'), formatResetTime(rl.resetSeconds)]);
    }

    text += formatTable(rows);

    if (feeStats) {
      text += `\n${chalk.bold.cyan('--- Horizon Fee Statistics ---')}\n`;
      const feeRows = [
        ['Metric', 'Value'],
        ['Latest Ledger Base Fee', `${feeStats.last_ledger_base_fee} stroops`],
        [
          'Ledgers Capacity Usage',
          `${Math.round(parseFloat(feeStats.ledger_capacity_usage) * 100)}%`,
        ],
        ['Min Accepted Fee', `${feeStats.fee_charged.min} stroops`],
        ['Max Accepted Fee', `${feeStats.fee_charged.max} stroops`],
        ['P10 Fee', `${feeStats.fee_charged.p10} stroops`],
        ['P50 (Median) Fee', `${feeStats.fee_charged.p50} stroops`],
        ['P99 Fee', `${feeStats.fee_charged.p99} stroops`],
      ];
      text += formatTable(feeRows);
    }

    // TLS / SSL security inspection section
    if (tls.inspected) {
      text += `\n${chalk.bold.cyan('--- TLS / SSL Security Inspection ---')}\n`;
      const tlsRows: string[][] = [
        ['Property', 'Value'],
        ['HTTPS Enabled', tls.httpsEnabled ? chalk.green('YES') : chalk.red('NO')],
      ];

      if (tls.certificate) {
        const c = tls.certificate;
        tlsRows.push(['Negotiated TLS Version', tls.tlsVersion || 'Unknown']);
        tlsRows.push(['Cipher Suite', tls.cipherSuite || 'Unknown']);
        tlsRows.push(['Certificate CN', c.commonName || 'Unknown']);
        if (c.subjectAltNames.length > 0) {
          tlsRows.push(['Subject Alt Names', c.subjectAltNames.join(', ')]);
        }
        tlsRows.push(['Issuer', c.issuerCommonName || 'Unknown']);
        tlsRows.push(['Serial Number', c.serialNumber]);
        tlsRows.push(['Signature Algorithm', c.signatureAlgorithm || 'Unknown']);
        tlsRows.push(['Valid From', c.validFrom]);
        tlsRows.push(['Valid To', c.validTo]);
        tlsRows.push([
          'Expires In',
          c.expired ? chalk.red('EXPIRED') : `${c.daysRemaining} day(s)`,
        ]);
        tlsRows.push(['Self-Signed', c.selfSigned ? chalk.yellow('YES') : chalk.green('NO')]);
      }

      text += formatTable(tlsRows);

      if (tls.warnings.length > 0) {
        text += `\n${chalk.bold.yellow('--- TLS Security Warnings ---')}\n`;
        for (const warning of tls.warnings) {
          text += `${chalk.yellow('⚠')} ${warning}\n`;
        }
      }
      if (tls.recommendations.length > 0) {
        text += `\n${chalk.bold.cyan('--- Recommendations ---')}\n`;
        for (const recommendation of tls.recommendations) {
          text += `${chalk.cyan('→')} ${recommendation}\n`;
        }
      }
    } else {
      text += `\n${chalk.bold.cyan('--- TLS / SSL Security Inspection ---')}\n`;
      if (tls.error) {
        text += `${chalk.yellow('⚠')} TLS inspection unavailable: ${tls.error}\n`;
      }
      if (tls.warnings.length > 0) {
        for (const warning of tls.warnings) {
          text += `${chalk.yellow('⚠')} ${warning}\n`;
        }
      }
    }

    writeResult(outputData, options, text);
  });

// ---------------------------------------------------------------------------
// 2. Soroban RPC Checker
// ---------------------------------------------------------------------------
registerRdjSavyyCommands(program);
registerFzAuditCommands(program);
registerProtocolUpgradeTimelineCommands(program);
registerHomeDomainDnsCommands(program);
registerSignedPayloadSignerCommands(program);

program
  .command('soroban <url>')
  .description('Inspect Soroban RPC health, network configuration, and ledger status')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .option('-v, --verbose', 'Verbose mode')
  .action(async (url: string, options: { json?: boolean; output?: string; verbose?: boolean }) => {
    if (options.verbose) logger.setLevel('debug');
    if (options.json) logger.setJsonMode(true);

    // Validate URL before touching the network
    const validation = validateSorobanUrl(url);
    if (!validation.valid) {
      if (options.json) outputJsonError(validation.error!, ExitCode.INVALID_INPUT);
      logger.error(validation.error!);
      process.exit(ExitCode.INVALID_INPUT);
    }

    const spinner = makeSpinner(`Querying Soroban RPC: ${url}`, !!options.json).start();
    const info = await inspectSoroban(url);

    if (info.status === 'offline') {
      const reason = info.error ? `: ${info.error}` : '';
      spinner.fail(`Soroban RPC endpoint is offline or unreachable${reason}`);
      if (options.json)
        outputJsonError(`Soroban RPC endpoint is offline or unreachable: ${url}${reason}`, ExitCode.SERVICE_UNAVAILABLE);
      process.exit(ExitCode.SERVICE_UNAVAILABLE);
    }

    spinner.succeed(`Soroban inspection complete.`);

    let text = `\n${chalk.bold.green('=== Soroban RPC Node Inspection ===')}\n\n`;
    const rows: string[][] = [
      ['RPC Property', 'Value'],
      ['Status', chalk.green(info.status.toUpperCase())],
      ['Response Latency', `${info.latencyMs}ms`],
      [
        'Health Status',
        info.health === 'healthy'
          ? chalk.green('HEALTHY')
          : chalk.yellow(String(info.health || 'UNKNOWN')),
      ],
      ['Network Passphrase', info.networkPassphrase || 'Unknown'],
      [
        'Protocol Version',
        info.protocolVersion !== undefined ? String(info.protocolVersion) : 'Unknown',
      ],
      [
        'Latest Ledger Sequence',
        info.latestLedgerSequence !== undefined ? String(info.latestLedgerSequence) : 'Unknown',
      ],
    ];

    // Show close time only when available
    if (info.latestLedgerCloseTimeIso) {
      rows.push(['Latest Ledger Close Time', info.latestLedgerCloseTimeIso]);
    } else if (info.latestLedgerCloseTime !== undefined) {
      rows.push(['Latest Ledger Close Time', String(info.latestLedgerCloseTime)]);
    }

    text += formatTable(rows);

    writeResult(info, options, text);
  });

// ---------------------------------------------------------------------------
// 2a. Soroban RPC Version Inspector
// ---------------------------------------------------------------------------
program
  .command('soroban-version <url>')
  .description('Inspect Soroban RPC implementation and version metadata')
  .option('--compare <url>', 'Compare version metadata with a second Soroban RPC endpoint')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .action(async (url: string, options: { compare?: string; json?: boolean; output?: string }) => {
    if (options.json) logger.setJsonMode(true);

    for (const candidate of [url, options.compare].filter((value): value is string => !!value)) {
      const validation = validateSorobanUrl(candidate);
      if (!validation.valid) {
        if (options.json) outputJsonError(validation.error!, ExitCode.INVALID_INPUT);
        logger.error(validation.error!);
        process.exit(ExitCode.INVALID_INPUT);
      }
    }

    const spinner = makeSpinner('Querying Soroban RPC version information', !!options.json).start();
    const [first, second] = await Promise.all([
      inspectSorobanVersion(url),
      options.compare ? inspectSorobanVersion(options.compare) : Promise.resolve(undefined),
    ]);
    const comparison = second ? compareSorobanVersions(first, second) : undefined;
    const outputData = comparison ? { nodes: [first, second], comparison } : first;
    const unavailable = [first, second].some(
      (node) => node?.status === 'unreachable' || node?.status === 'malformed',
    );

    if (unavailable) {
      spinner.fail('One or more Soroban RPC version requests failed');
    } else {
      spinner.succeed('Soroban RPC version inspection complete');
    }

    const metadataRows = (metadata: SorobanVersionMetadata): string[][] => [
      ['Implementation', metadata.implementation || 'Unavailable'],
      ['Server Version', metadata.serverVersion || 'Unavailable'],
      ['Build Version', metadata.buildVersion || 'Unavailable'],
      ['Commit / Revision', metadata.revision || 'Unavailable'],
      [
        'Protocol Version',
        metadata.protocolVersion != null ? String(metadata.protocolVersion) : 'Unavailable',
      ],
      [
        'Supported RPC Versions',
        metadata.supportedRpcVersions != null
          ? typeof metadata.supportedRpcVersions === 'string'
            ? metadata.supportedRpcVersions
            : JSON.stringify(metadata.supportedRpcVersions)
          : 'Unavailable',
      ],
    ];
    const renderNode = (node: NonNullable<typeof first>, label?: string): string => {
      const heading = label ? `\n${chalk.bold.cyan(`--- ${label} ---`)}\n` : '';
      const rows = [
        ['Endpoint URL', node.endpointUrl],
        ['Version Information', node.status],
        ['Request Latency', `${node.latencyMs}ms`],
        ['Retrieved At', node.retrievedAt],
        ...metadataRows(node.metadata),
      ];
      if (node.error) rows.push(['Diagnostic', node.error]);
      return `${heading}${formatTable([['Property', 'Value'], ...rows])}`;
    };

    let text = `\n${chalk.bold.green('=== Soroban RPC Node Version ===')}\n`;
    text += renderNode(first, comparison ? 'Node 1' : undefined);
    if (second) {
      text += renderNode(second, 'Node 2');
      text += `\n${chalk.bold.cyan('--- Metadata Comparison ---')}\n`;
      text += `Software metadata matches: ${
        comparison!.softwareMetadataMatches === null
          ? 'Not enough software metadata to compare'
          : comparison!.softwareMetadataMatches
            ? 'Yes'
            : 'No'
      }\n`;
      text +=
        'Protocol differences are reported as metadata only, not as compatibility guarantees.\n';
      const differenceRows = comparison!.differences.length
        ? comparison!.differences.map((difference) => [
            difference.field,
            difference.first === null ? 'Unavailable' : JSON.stringify(difference.first),
            difference.second === null ? 'Unavailable' : JSON.stringify(difference.second),
          ])
        : [['None', 'Matching', 'Matching']];
      text += formatTable([['Field', 'Node 1', 'Node 2'], ...differenceRows]);
    }

    writeResult(outputData, options, text);
    if (unavailable) process.exitCode = ExitCode.SERVICE_UNAVAILABLE;
  });

// ---------------------------------------------------------------------------
// 2b. Soroban RPC Capabilities Inspector
// ---------------------------------------------------------------------------
program
  .command('rpc-capabilities <url>')
  .description('Inspect Soroban RPC endpoint capabilities, supported methods, and network info')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .option('-v, --verbose', 'Verbose mode')
  .action(async (url: string, options: { json?: boolean; output?: string; verbose?: boolean }) => {
    if (options.verbose) logger.setLevel('debug');
    if (options.json) logger.setJsonMode(true);

    // Validate URL before touching the network
    const validation = validateRpcUrl(url);
    if (!validation.valid) {
      if (options.json) outputJsonError(validation.error!, ExitCode.INVALID_INPUT);
      logger.error(validation.error!);
      process.exit(ExitCode.INVALID_INPUT);
    }

    const spinner = makeSpinner(`Inspecting RPC capabilities: ${url}`, !!options.json).start();
    const info = await inspectRpcCapabilities(url);

    if (info.status === 'offline') {
      const reason = info.error ? `: ${info.error}` : '';
      spinner.fail(`RPC endpoint is offline or unreachable${reason}`);
      if (options.json) outputJsonError(`RPC endpoint is offline or unreachable: ${url}${reason}`, ExitCode.SERVICE_UNAVAILABLE);
      process.exit(ExitCode.SERVICE_UNAVAILABLE);
    }

    spinner.succeed(`RPC capabilities inspection complete.`);

    let text = `\n${chalk.bold.green('=== Soroban RPC Capabilities Inspection ===')}\n\n`;
    const rows: string[][] = [
      ['Property', 'Value'],
      ['Status', chalk.green(info.status.toUpperCase())],
      ['Response Latency', `${info.latencyMs}ms`],
      [
        'Health Status',
        info.health === 'healthy'
          ? chalk.green('HEALTHY')
          : chalk.yellow(String(info.health || 'UNKNOWN')),
      ],
      ['Network Passphrase', info.networkPassphrase || 'Unknown'],
      [
        'Protocol Version',
        info.protocolVersion !== undefined ? String(info.protocolVersion) : 'Unknown',
      ],
      [
        'Latest Ledger Sequence',
        info.latestLedgerSequence !== undefined ? String(info.latestLedgerSequence) : 'Unknown',
      ],
    ];

    // Show server info if available
    if (info.serverInfo) {
      text += formatTable(rows);
      text += `\n${chalk.bold.cyan('--- Server Information ---')}\n`;
      const serverRows = [['Property', 'Value']];
      if (info.serverInfo.name) serverRows.push(['Name', info.serverInfo.name]);
      if (info.serverInfo.version) serverRows.push(['Version', info.serverInfo.version]);
      text += formatTable(serverRows);
    } else {
      text += formatTable(rows);
    }

    // Show close time only when available
    if (info.latestLedgerCloseTimeIso) {
      text += `\n${chalk.bold.cyan('--- Ledger Information ---')}\n`;
      text += formatTable([
        ['Property', 'Value'],
        ['Latest Ledger Close Time', info.latestLedgerCloseTimeIso],
      ]);
    }

    // Show supported methods
    if (info.supportedMethods && info.supportedMethods.length > 0) {
      text += `\n${chalk.bold.cyan(`--- Supported Methods (${info.supportedMethods.length}) ---`)}\n`;
      const methodRows = [['Method']];
      for (const method of info.supportedMethods.sort()) {
        methodRows.push([chalk.green(method)]);
      }
      text += formatTable(methodRows);
    }

    // Show unsupported methods
    if (info.unsupportedMethods && info.unsupportedMethods.length > 0) {
      text += `\n${chalk.bold.cyan(`--- Unsupported Methods (${info.unsupportedMethods.length}) ---`)}\n`;
      const methodRows = [['Method']];
      for (const method of info.unsupportedMethods.sort()) {
        methodRows.push([chalk.gray(method)]);
      }
      text += formatTable(methodRows);
    }

    // Capabilities summary
    if (info.supportedMethods) {
      text += `\n${chalk.bold.cyan('--- Capability Summary ---')}\n`;
      const summaryRows = [
        ['Metric', 'Value'],
        [
          'Total Methods Probed',
          String((info.supportedMethods.length || 0) + (info.unsupportedMethods?.length || 0)),
        ],
        ['Supported Methods', chalk.green(String(info.supportedMethods.length || 0))],
        ['Unsupported Methods', chalk.yellow(String(info.unsupportedMethods?.length || 0))],
      ];
      text += formatTable(summaryRows);
    }

    writeResult(info, options, text);
  });

// ---------------------------------------------------------------------------
// 3. Account Auditor
// ---------------------------------------------------------------------------
program
  .command('account <accountId>')
  .description('Audit balances, thresholds, flags, and signers of a Stellar account')
  .option('-h, --horizon <url>', 'Horizon server endpoint', 'https://horizon-testnet.stellar.org')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .option('-v, --verbose', 'Verbose mode')
  .action(
    async (
      accountId: string,
      options: { horizon: string; json?: boolean; output?: string; verbose?: boolean },
    ) => {
      if (options.verbose) logger.setLevel('debug');
      if (options.json) logger.setJsonMode(true);

      const spinner = makeSpinner(
        `Auditing Account ${accountId.slice(0, 8)}...`,
        !!options.json,
      ).start();
      const audit = await auditAccount(options.horizon, accountId);

      if (!audit) {
        spinner.fail(`Failed to load account from Horizon endpoint. Ensure address is valid.`);
        if (options.json)
          outputJsonError('Failed to load account from Horizon endpoint. Ensure address is valid.', exitCodeForMissingResult());
        process.exit(exitCodeForMissingResult());
      }

      spinner.succeed(`Account audit complete.`);

      let text = `\n${chalk.bold.green('=== Stellar Account Audit ===')}\n`;
      text += `${chalk.cyan('Account ID:')} ${audit.accountId}\n`;
      text += `${chalk.cyan('Sequence:')}   ${audit.sequence}\n`;
      text += `${chalk.cyan('Subentries:')} ${audit.subentryCount}\n\n`;

      text += `${chalk.bold.cyan('--- Thresholds & Flags ---')}\n`;
      const tfRows = [
        ['Thresholds', 'Values', 'Flags', 'Status'],
        [
          'Low Weight',
          String(audit.thresholds.low),
          'Auth Required',
          audit.flags.authRequired ? 'YES' : 'NO',
        ],
        [
          'Medium Weight',
          String(audit.thresholds.med),
          'Auth Revocable',
          audit.flags.authRevocable ? 'YES' : 'NO',
        ],
        [
          'High Weight',
          String(audit.thresholds.high),
          'Auth Immutable',
          audit.flags.authImmutable ? 'YES' : 'NO',
        ],
        ['', '', 'Clawback Enabled', audit.flags.authClawbackEnabled ? 'YES' : 'NO'],
      ];
      text += formatTable(tfRows);

      text += `\n${chalk.bold.cyan('--- Asset Balances ---')}\n`;
      const balanceRows = [['Asset Code', 'Issuer', 'Balance', 'Limit']];
      for (const bal of audit.balances) {
        const isNative = bal.assetType === 'native';
        const code = isNative ? 'XLM' : bal.assetCode || 'Unknown';
        const issuer = isNative
          ? 'Stellar Network'
          : (bal.assetIssuer?.slice(0, 10) ?? '') + '...' || '-';
        balanceRows.push([
          code,
          issuer,
          isNative ? formatXlm(bal.balance) : bal.balance,
          bal.limit || 'Unlimited',
        ]);
      }
      text += formatTable(balanceRows);

      text += `\n${chalk.bold.cyan('--- Trustline Audit ---')}\n`;
      const trustSummary = audit.trustlineAudit.summary;
      text += formatTable([
        ['Metric', 'Value'],
        ['Trustlines', String(trustSummary.totalTrustlines)],
        [
          'Warnings',
          trustSummary.warningCount > 0 ? chalk.yellow(String(trustSummary.warningCount)) : '0',
        ],
        [
          'Unauthorized',
          trustSummary.unauthorizedCount > 0
            ? chalk.red(String(trustSummary.unauthorizedCount))
            : '0',
        ],
        [
          'Revoked / Liabilities Only',
          trustSummary.revokedCount > 0 ? chalk.red(String(trustSummary.revokedCount)) : '0',
        ],
        [
          'Near Limit',
          trustSummary.nearLimitCount > 0 ? chalk.yellow(String(trustSummary.nearLimitCount)) : '0',
        ],
      ]);

      if (audit.trustlineAudit.trustlines.length > 0) {
        const trustlineRows = [['Asset', 'Issuer', 'Authorized', 'Utilization', 'Warnings']];
        for (const trustline of audit.trustlineAudit.trustlines) {
          trustlineRows.push([
            trustline.assetCode,
            trustline.assetIssuer.slice(0, 10) + '...',
            trustline.authorized ? chalk.green('YES') : chalk.red('NO'),
            trustline.utilizationPercent === null
              ? 'N/A'
              : `${trustline.utilizationPercent.toFixed(2)}%`,
            trustline.warnings.length > 0 ? chalk.yellow(String(trustline.warnings.length)) : '0',
          ]);
        }
        text += formatTable(trustlineRows);

        for (const trustline of audit.trustlineAudit.trustlines) {
          for (const warning of trustline.warnings) {
            text += chalk.yellow(`⚠ ${trustline.assetCode}: ${warning}\n`);
          }
        }
      }

      text += `\n${chalk.bold.cyan('--- Account Data Entries ---')}\n`;
      if (audit.dataEntries.length === 0) {
        text += `${chalk.gray('No account data entries found.')}\n`;
      } else {
        const dataRows = [['Entry', 'Decoded Value', 'Raw Value']];
        for (const entry of audit.dataEntries) {
          dataRows.push([entry.name, entry.decodedValue ?? '-', entry.value]);
        }
        text += formatTable(dataRows);
      }

      text += `\n${chalk.bold.cyan('--- Signing Authorities (Multi-Sig) ---')}\n`;
      const signerRows = [['Signer Key', 'Weight', 'Type']];
      for (const s of audit.signers) {
        signerRows.push([s.key, String(s.weight), s.type]);
      }
      text += formatTable(signerRows);

      writeResult(audit, options, text);
    },
  );

// ---------------------------------------------------------------------------
// Account Merge Safety Audit
// ---------------------------------------------------------------------------
program
  .command('account-merge-audit <sourceAccount> <destinationAccount>')
  .description('Read-only preflight audit of whether a Stellar source account appears merge-ready')
  .option('-h, --horizon <url>', 'Horizon server endpoint', 'https://horizon-testnet.stellar.org')
  .option(
    '--history-depth <count>',
    'Inspect up to this many recent source-account operations',
    '0',
  )
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .action(
    async (
      sourceAccount: string,
      destinationAccount: string,
      options: { horizon: string; historyDepth: string; json?: boolean; output?: string },
    ) => {
      if (options.json) logger.setJsonMode(true);
      const validation = validateMergeAccountIds(sourceAccount, destinationAccount);
      const historyDepth = Number(options.historyDepth);
      if (!validation.valid || !Number.isInteger(historyDepth) || historyDepth < 0) {
        const message = validation.error ?? 'History depth must be a non-negative integer';
        if (options.json) outputJsonError(message, ExitCode.INVALID_INPUT);
        logger.error(message);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const spinner = makeSpinner(
        'Inspecting source and destination accounts...',
        !!options.json,
      ).start();
      const report = await auditAccountMerge(options.horizon, sourceAccount, destinationAccount, {
        historyDepth,
      });
      spinner.succeed('Account merge audit complete.');

      writeResult(report, options, formatAccountMergeAudit(report));
    },
  );

// ---------------------------------------------------------------------------
// Account Merge Destination Compatibility Audit (ISSUE-179)
// ---------------------------------------------------------------------------
program
  .command('account-merge-destination-audit <sourceAccount> <destinationAccount>')
  .description(
    'Read-only audit of whether a destination account is compatible for receiving an account merge (ISSUE-179)',
  )
  .option('-h, --horizon <url>', 'Horizon server endpoint', 'https://horizon-testnet.stellar.org')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .action(
    async (
      sourceAccount: string,
      destinationAccount: string,
      options: { horizon: string; json?: boolean; output?: string },
    ) => {
      if (options.json) logger.setJsonMode(true);
      const validation = validateDestinationAuditIds(sourceAccount, destinationAccount);
      if (!validation.valid) {
        if (options.json) outputJsonError(validation.error!, ExitCode.INVALID_INPUT);
        logger.error(validation.error!);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const spinner = makeSpinner(
        'Inspecting destination account compatibility...',
        !!options.json,
      ).start();

      try {
        const report = await auditMergeDestinationCompatibility(
          options.horizon,
          sourceAccount,
          destinationAccount,
        );
        spinner.succeed('Destination compatibility audit complete.');
        writeResult(report, options, formatAccountMergeDestinationAudit(report));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        spinner.fail(message);
        if (options.json) outputJsonError(message, exitCodeForError(err));
        logger.error(message);
        process.exit(exitCodeForError(err));
      }
    },
  );

registerFreezyyyArchCommands(program);
registerFreezyyyOfflineSigningCommands(program);
registerFreezyyyDbMigrationCommands(program);
registerFreezyyyFeeEstimateCommands(program);
registerFreezyyyPeerCompatCommands(program);
registerRdjAuditInspectorsCommands(program);
registerTxSetPhaseCommands(program);
registerSequenceNumberEncodingCommands(program);
registerOperationLedgerEntryInspectorCommands(program);
registerOgunu7747Commands(program);
registerEmeka12Commands(program);

program
  .command('account-offers <accountId>')
  .description('Inspect open offers for a Stellar account and summarize trading pairs')
  .option('-h, --horizon <url>', 'Horizon server endpoint', 'https://horizon-testnet.stellar.org')
  .option('-l, --limit <count>', 'Maximum offers to inspect', '20')
  .option('--cursor <cursor>', 'Horizon pagination cursor')
  .option('--order <order>', 'Horizon order: asc or desc', 'desc')
  .option('-j, --json', 'Output raw JSON')
  .option('-o, --output <path>', 'Save output to file')
  .action(
    async (
      accountId: string,
      options: {
        horizon: string;
        limit: string;
        cursor?: string;
        order: string;
        json?: boolean;
        output?: string;
      },
    ) => {
      if (options.json) logger.setJsonMode(true);
      const spinner = makeSpinner(`Inspecting offers for ${accountId}`, !!options.json).start();
      try {
        const report = await inspectAccountOffers({
          horizonUrl: options.horizon,
          accountId,
          limit: Number.parseInt(options.limit, 10),
          cursor: options.cursor,
          order: options.order === 'asc' ? 'asc' : 'desc',
        });
        spinner.succeed('Account offers inspection complete.');
        writeResult(report, options, formatOffersReport(report));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        spinner.fail(message);
        if (options.json) outputJsonError(message, exitCodeForError(err));
        logger.error(message);
        process.exit(exitCodeForError(err));
      }
    },
  );

program
  .command('claimable-balance <balanceId>')
  .description('Inspect a Stellar claimable balance, claimants, and predicates')
  .option('-h, --horizon <url>', 'Horizon server endpoint', 'https://horizon-testnet.stellar.org')
  .option('-j, --json', 'Output raw JSON')
  .option('-o, --output <path>', 'Save output to file')
  .action(
    async (balanceId: string, options: { horizon: string; json?: boolean; output?: string }) => {
      if (options.json) logger.setJsonMode(true);
      const spinner = makeSpinner(
        `Inspecting claimable balance ${balanceId}`,
        !!options.json,
      ).start();
      try {
        const report = await inspectClaimableBalance(options.horizon, balanceId);
        spinner.succeed('Claimable balance inspection complete.');
        writeResult(report, options, formatClaimableBalanceReport(report));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        spinner.fail(message);
        if (options.json) outputJsonError(message, exitCodeForError(err));
        logger.error(message);
        process.exit(exitCodeForError(err));
      }
    },
  );

// ---------------------------------------------------------------------------
// 4. Ledger Header Inspection
// ---------------------------------------------------------------------------
program
  .command('ledger <sequence>')
  .description('Inspect a specific Stellar ledger header, metadata, and activity summary')
  .option('-h, --horizon <url>', 'Horizon server endpoint', 'https://horizon-testnet.stellar.org')
  .option(
    '--show-links',
    'Display Horizon-provided links to related transactions/operations for this ledger',
  )
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .action(
    async (
      sequence: string,
      options: { horizon: string; showLinks?: boolean; json?: boolean; output?: string },
    ) => {
      if (options.json) logger.setJsonMode(true);

      const ledgerSequence = Number.parseInt(sequence, 10);
      if (!Number.isFinite(ledgerSequence) || ledgerSequence <= 0) {
        const message = 'Ledger sequence must be a positive integer';
        if (options.json) outputJsonError(message, ExitCode.INVALID_INPUT);
        logger.error(message);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const spinner = makeSpinner(
        `Fetching ledger ${ledgerSequence} from ${options.horizon}...`,
        !!options.json,
      ).start();

      let result;
      try {
        result = await fetchLedger(options.horizon, ledgerSequence);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        if (options.json) {
          // outputJsonError writes the envelope AND terminates. Skip the
          // trailing spinner/logger/process.exit so we don't produce
          // duplicate stderr/stdout under both real and mocked execution.
          outputJsonError(message, exitCodeForError(err));
          return;
        }
        spinner.fail(message);
        logger.error(message);
        process.exit(exitCodeForError(err));
      }

      if (!result) {
        const message = `Ledger ${ledgerSequence} not found on Horizon endpoint ${options.horizon}.`;
        if (options.json) {
          outputJsonError(message, ExitCode.INVALID_INPUT);
          return;
        }
        spinner.fail(message);
        logger.error(message);
        process.exit(ExitCode.INVALID_INPUT);
      }

      spinner.succeed(`Ledger ${ledgerSequence} retrieved.`);

      let text = `\n${chalk.bold.green('=== Ledger Header Inspection ===')}\n\n`;
      text += `${chalk.cyan('Horizon:')} ${result.horizonUrl}\n`;
      text += `${chalk.cyan('Sequence:')} ${result.ledger.sequence}\n\n`;
      text += formatTable(formatLedgerRows(result.ledger));

      // Surface Horizon-provided links to related resources when the user
      // opts in via --show-links. The links come directly from the ledger
      // payload's _links block (no extra network call required).
      if (options.showLinks) {
        text += `\n${chalk.bold.cyan('--- Related Resources ---')}\n`;
        text += formatTable(formatLedgerLinksRows(result.ledger));
      }

      writeResult(result, options, text);
    },
  );

// ---------------------------------------------------------------------------
// 5. Network Fee Statistics
// ---------------------------------------------------------------------------
program
  .command('fees')
  .description('Fetch current network fee statistics from Horizon')
  .option('-h, --horizon <url>', 'Horizon server endpoint', 'https://horizon-testnet.stellar.org')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .action(async (options: { horizon: string; json?: boolean; output?: string }) => {
    if (options.json) logger.setJsonMode(true);

    const spinner = makeSpinner('Fetching network fee statistics...', !!options.json).start();
    try {
      const stats = await inspectHorizonFeeStats(options.horizon);
      if (!stats) {
        spinner.fail('Failed to fetch network fee statistics from Horizon.');
        if (options.json) outputJsonError('Failed to fetch network fee statistics from Horizon.', ExitCode.SERVICE_UNAVAILABLE);
        process.exit(ExitCode.SERVICE_UNAVAILABLE);
      }

      spinner.succeed('Network fee statistics retrieved.');

      let text = `\n${chalk.bold.green('=== Network Fee Statistics ===')}\n\n`;
      text += formatTable(formatFeeStatsRows(stats));

      writeResult(stats, options, text);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      spinner.fail(message);
      if (options.json) outputJsonError(message, exitCodeForError(err));
      logger.error(message);
      process.exit(exitCodeForError(err));
    }
  });

// ---------------------------------------------------------------------------
// 6. Asset Information Inspector
// ---------------------------------------------------------------------------
program
  .command('asset <asset>')
  .description('Inspect Stellar asset issuer, supply, trustlines, and authorization flags')
  .option('-h, --horizon <url>', 'Horizon server endpoint', 'https://horizon-testnet.stellar.org')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .action(async (asset: string, options: { horizon: string; json?: boolean; output?: string }) => {
    if (options.json) logger.setJsonMode(true);

    const parsed = parseAsset(asset);
    if (!parsed.asset || parsed.asset.type === 'native') {
      const message = parsed.error || 'Please provide a non-native asset in CODE:ISSUER format';
      if (options.json) outputJsonError(message, ExitCode.INVALID_INPUT);
      logger.error(message);
      process.exit(ExitCode.INVALID_INPUT);
    }

    const spinner = makeSpinner(`Fetching asset ${asset}...`, !!options.json).start();
    const result = await fetchAsset(options.horizon, parsed.asset);

    if (!result) {
      spinner.fail(`Asset not found: ${asset}`);
      if (options.json) outputJsonError(`Asset not found: ${asset}`, exitCodeForMissingResult());
      process.exit(exitCodeForMissingResult());
    }

    spinner.succeed(`Asset ${result.label} retrieved.`);

    let text = `\n${chalk.bold.green('=== Stellar Asset Inspection ===')}\n\n`;
    const rows = [
      ['Field', 'Value'],
      ['Asset', result.label],
      ['Asset Type', result.info.assetType],
      ['Issuer', result.info.assetIssuer || 'Unknown'],
      ['Trustlines', String(result.info.numAccounts)],
      ['Circulating Balance', result.info.balances],
      ['Authorization Required', result.info.authorizationRequired ? 'YES' : 'NO'],
      ['Authorization Revocable', result.info.authorizationRevocable ? 'YES' : 'NO'],
      ['Authorization Immutable', result.info.authorizationImmutable ? 'YES' : 'NO'],
      ['Clawback Enabled', result.info.clawbackEnabled ? 'YES' : 'NO'],
    ];
    text += formatTable(rows);

    writeResult(result, options, text);
  });

// ---------------------------------------------------------------------------
// 6. Soroban Contract Inspector
// ---------------------------------------------------------------------------
program
  .command('contract <contractId>')
  .description('Inspect Soroban contract code hash, ledger footprint, and TTL metadata')
  .option('-r, --rpc <url>', 'Soroban RPC endpoint', 'https://soroban-testnet.stellar.org')
  .option(
    '--ttl-warning-ledgers <count>',
    'Warn when remaining TTL is at or below this ledger count',
    '17280',
  )
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .option('-v, --verbose', 'Verbose mode')
  .action(
    async (
      contractId: string,
      options: {
        rpc: string;
        ttlWarningLedgers: string;
        json?: boolean;
        output?: string;
        verbose?: boolean;
      },
    ) => {
      if (options.verbose) logger.setLevel('debug');
      if (options.json) logger.setJsonMode(true);

      const rpcValidation = validateSorobanUrl(options.rpc);
      if (!rpcValidation.valid) {
        if (options.json) outputJsonError(rpcValidation.error!, ExitCode.INVALID_INPUT);
        logger.error(rpcValidation.error!);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const ttlWarningLedgers = Number.parseInt(options.ttlWarningLedgers, 10);
      if (!Number.isFinite(ttlWarningLedgers) || ttlWarningLedgers < 0) {
        const message = '--ttl-warning-ledgers must be a non-negative integer';
        if (options.json) outputJsonError(message, ExitCode.INVALID_INPUT);
        logger.error(message);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const spinner = makeSpinner(
        `Inspecting Soroban contract ${contractId.slice(0, 12)}...`,
        !!options.json,
      ).start();

      try {
        // Fetch contract data + RPC network info concurrently so the total
        // Fetch contract data + RPC network info concurrently so the total
        // wait is bounded by the slowest JSON-RPC call, not their sum.
        // inspectSoroban() is fault-tolerant and always RESOLVES (with
        // status: 'offline' on failure), so a single contract-side rejection
        // is correctly propagated to the try/catch above.
        const [result, networkInfo] = await Promise.all([
          inspectSorobanContract({
            rpcUrl: options.rpc,
            contractId,
            ttlWarningLedgers,
          }),
          inspectSoroban(options.rpc),
        ]);

        spinner.succeed('Contract inspection complete.');

        const text = formatContractInspectionReport(result, networkInfo, {
          ttlWarningLedgers,
        });

        writeResult(result, options, text);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        spinner.fail(message);
        if (options.json) outputJsonError(message, exitCodeForError(err));
        logger.error(message);
        process.exit(exitCodeForError(err));
      }
    },
  );

// ---------------------------------------------------------------------------
// Soroban Contract Environment Metadata Inspector
// ---------------------------------------------------------------------------
program
  .command('contract-env-meta')
  .description('Inspect and compare Soroban contract WASM environment metadata')
  .option('--wasm <file>', 'Inspect a local WASM artifact')
  .option('--wasm-hash <hash>', 'Inspect a deployed WASM artifact by its 32-byte hash')
  .option('--contract-id <id>', 'Resolve and inspect a deployed contract ID')
  .option('--compare-wasm <file>', 'Compare with another local WASM artifact')
  .option('--compare-wasm-hash <hash>', 'Compare with another WASM hash')
  .option('--compare-contract-id <id>', 'Compare with another deployed contract ID')
  .option('-r, --rpc <url>', 'Soroban RPC endpoint', 'https://soroban-testnet.stellar.org')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .action(
    async (options: {
      wasm?: string;
      wasmHash?: string;
      contractId?: string;
      compareWasm?: string;
      compareWasmHash?: string;
      compareContractId?: string;
      rpc: string;
      json?: boolean;
      output?: string;
    }) => {
      if (options.json) logger.setJsonMode(true);

      const primary = {
        wasm: options.wasm,
        wasmHash: options.wasmHash,
        contractId: options.contractId,
        rpcUrl: options.rpc,
      };
      const comparison = {
        wasm: options.compareWasm,
        wasmHash: options.compareWasmHash,
        contractId: options.compareContractId,
        rpcUrl: options.rpc,
      };
      const hasComparison = Boolean(
        options.compareWasm || options.compareWasmHash || options.compareContractId,
      );
      const hasNetworkArtifact = Boolean(
        options.wasmHash ||
        options.contractId ||
        options.compareWasmHash ||
        options.compareContractId,
      );
      if (hasNetworkArtifact) {
        const validation = validateSorobanUrl(options.rpc);
        if (!validation.valid) {
          if (options.json) outputJsonError(validation.error!, ExitCode.INVALID_INPUT);
          logger.error(validation.error!);
          process.exit(ExitCode.INVALID_INPUT);
        }
      }

      const spinner = makeSpinner(
        'Inspecting Soroban environment metadata...',
        !!options.json,
      ).start();
      try {
        const result = await inspectContractEnvMeta(
          primary,
          hasComparison ? comparison : undefined,
        );
        spinner.succeed('Environment metadata inspection complete.');
        writeResult(result, options, formatContractEnvMetaReport(result));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        spinner.fail(message);
        if (options.json) outputJsonError(message, exitCodeForError(err));
        logger.error(message);
        process.exit(exitCodeForError(err));
      }
    },
  );

// ---------------------------------------------------------------------------
// 5. Operations History Inspector
// ---------------------------------------------------------------------------
program
  .command('operations')
  .description('Fetch, normalize, and filter Horizon operations history')
  .option('-h, --horizon <url>', 'Horizon server endpoint', 'https://horizon-testnet.stellar.org')
  .option('-a, --account <accountId>', 'Filter operations by account')
  .option('-t, --type <type>', 'Filter by operation type, e.g. payment')
  .option('-l, --limit <count>', 'Maximum number of operations to return', '10')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .option('-v, --verbose', 'Verbose mode')
  .action(
    async (options: {
      horizon: string;
      account?: string;
      type?: string;
      limit: string;
      json?: boolean;
      output?: string;
      verbose?: boolean;
    }) => {
      if (options.verbose) logger.setLevel('debug');
      if (options.json) logger.setJsonMode(true);

      const validation = validateHorizonUrl(options.horizon);
      if (!validation.valid) {
        if (options.json) outputJsonError(validation.error!, ExitCode.INVALID_INPUT);
        logger.error(validation.error!);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const limit = Number.parseInt(options.limit, 10);
      if (!Number.isFinite(limit) || limit <= 0) {
        const message = '--limit must be a positive integer';
        if (options.json) outputJsonError(message, ExitCode.INVALID_INPUT);
        logger.error(message);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const spinner = makeSpinner('Fetching Horizon operations...', !!options.json).start();

      try {
        const result = await fetchOperations({
          horizonUrl: options.horizon,
          account: options.account,
          type: options.type,
          limit,
        });

        spinner.succeed(`Fetched ${result.operations.length} operation(s).`);

        let text = `\n${chalk.bold.green('=== Horizon Operations History ===')}\n\n`;
        text += `${chalk.cyan('Horizon:')} ${result.horizonUrl}\n`;
        if (result.account) text += `${chalk.cyan('Account:')} ${result.account}\n`;
        if (result.type) text += `${chalk.cyan('Type Filter:')} ${result.type}\n`;
        text += `${chalk.cyan('Limit:')} ${result.limit}\n\n`;

        const rows = [['Operation ID', 'Type', 'Created At', 'Source', 'Transaction']];
        for (const operation of result.operations) {
          rows.push([
            operation.id,
            operation.type,
            operation.createdAt,
            operation.sourceAccount ? operation.sourceAccount.slice(0, 12) + '...' : '-',
            operation.transactionHash ? operation.transactionHash.slice(0, 12) + '...' : '-',
          ]);
        }
        text += formatTable(rows);

        writeResult(result, options, text);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        spinner.fail(message);
        if (options.json) outputJsonError(message, exitCodeForError(err));
        logger.error(message);
        process.exit(exitCodeForError(err));
      }
    },
  );

// ---------------------------------------------------------------------------
// 5b. Route, effects, and account data inspectors
// ---------------------------------------------------------------------------
program
  .command('account-data <accountId>')
  .description('Inspect Stellar account data entries with decoded values and byte counts')
  .option('-h, --horizon <url>', 'Horizon server endpoint', 'https://horizon-testnet.stellar.org')
  .option('--key <name>', 'Inspect a single data entry key')
  .option('--prefix <prefix>', 'Filter data entries by key prefix')
  .option('-j, --json', 'Output raw JSON')
  .option('-o, --output <path>', 'Save output to file')
  .action(
    async (
      accountId: string,
      options: { horizon: string; key?: string; prefix?: string; json?: boolean; output?: string },
    ) => {
      if (options.json) logger.setJsonMode(true);
      const spinner = makeSpinner(
        `Inspecting data entries for ${accountId}`,
        !!options.json,
      ).start();
      try {
        const report = await inspectAccountData(
          options.horizon,
          accountId,
          options.key,
          options.prefix,
        );
        spinner.succeed('Account data inspection complete.');
        writeResult(report, options, formatAccountDataReport(report));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        spinner.fail(message);
        if (options.json) outputJsonError(message, exitCodeForError(err));
        logger.error(message);
        process.exit(exitCodeForError(err));
      }
    },
  );

program
  .command('tx-effects <hash>')
  .description('Fetch and summarize Horizon effects for a Stellar transaction')
  .option('-h, --horizon <url>', 'Horizon server endpoint', 'https://horizon-testnet.stellar.org')
  .option('-l, --limit <count>', 'Maximum effects to inspect', '20')
  .option('-j, --json', 'Output raw JSON')
  .option('-o, --output <path>', 'Save output to file')
  .action(
    async (
      hash: string,
      options: { horizon: string; limit: string; json?: boolean; output?: string },
    ) => {
      if (options.json) logger.setJsonMode(true);
      const spinner = makeSpinner(
        `Inspecting transaction effects ${hash.slice(0, 12)}`,
        !!options.json,
      ).start();
      try {
        const report = await analyzeTransactionEffects(
          options.horizon,
          hash,
          Number.parseInt(options.limit, 10),
        );
        spinner.succeed('Transaction effects inspection complete.');
        writeResult(report, options, formatEffectsReport(report));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        spinner.fail(message);
        if (options.json) outputJsonError(message, exitCodeForError(err));
        logger.error(message);
        process.exit(exitCodeForError(err));
      }
    },
  );

program
  .command('operation-effects <operationId>')
  .description('Fetch and summarize Horizon effects for a single operation')
  .option('-h, --horizon <url>', 'Horizon server endpoint', 'https://horizon-testnet.stellar.org')
  .option('-l, --limit <count>', 'Maximum effects to inspect', '20')
  .option('-j, --json', 'Output raw JSON')
  .option('-o, --output <path>', 'Save output to file')
  .action(
    async (
      operationId: string,
      options: { horizon: string; limit: string; json?: boolean; output?: string },
    ) => {
      if (options.json) logger.setJsonMode(true);
      const spinner = makeSpinner(
        `Inspecting operation effects ${operationId}`,
        !!options.json,
      ).start();
      try {
        const report = await inspectOperationEffects(
          options.horizon,
          operationId,
          Number.parseInt(options.limit, 10),
        );
        spinner.succeed('Operation effects inspection complete.');
        writeResult(report, options, formatEffectsReport(report));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        spinner.fail(message);
        if (options.json) outputJsonError(message, exitCodeForError(err));
        logger.error(message);
        process.exit(exitCodeForError(err));
      }
    },
  );

program
  .command('path-routes')
  .description('Inspect Horizon path payment routes for strict-send or strict-receive payments')
  .option('-h, --horizon <url>', 'Horizon server endpoint', 'https://horizon-testnet.stellar.org')
  .option('--mode <mode>', 'Route mode: strict-send or strict-receive', 'strict-send')
  .option('--source-asset <asset>', 'Source asset, XLM/native or CODE:G...', 'XLM')
  .option('--source-amount <amount>', 'Source amount for strict-send routing')
  .option('--source-account <accountId>', 'Source account for strict-receive routing')
  .option('--destination-asset <asset>', 'Destination asset, XLM/native or CODE:G...', 'XLM')
  .option('--destination-amount <amount>', 'Destination amount for strict-receive routing')
  .option('--destination-account <accountId>', 'Destination account for strict-send routing')
  .option('--sort <field>', 'Sort by rate, hops, source, or destination', 'rate')
  .option('-l, --limit <count>', 'Maximum routes to display', '20')
  .option('-j, --json', 'Output raw JSON')
  .option('-o, --output <path>', 'Save output to file')
  .action(
    async (options: {
      horizon: string;
      mode: string;
      sourceAsset: string;
      sourceAmount?: string;
      sourceAccount?: string;
      destinationAsset: string;
      destinationAmount?: string;
      destinationAccount?: string;
      sort: string;
      limit: string;
      json?: boolean;
      output?: string;
    }) => {
      if (options.json) logger.setJsonMode(true);
      const mode = options.mode === 'strict-receive' ? 'strict-receive' : 'strict-send';
      const sort = ['rate', 'hops', 'source', 'destination'].includes(options.sort)
        ? (options.sort as 'rate' | 'hops' | 'source' | 'destination')
        : 'rate';
      const spinner = makeSpinner(`Inspecting ${mode} path routes`, !!options.json).start();
      try {
        const report = await inspectPaths({
          horizonUrl: options.horizon,
          mode,
          sourceAsset: options.sourceAsset,
          sourceAmount: options.sourceAmount,
          sourceAccount: options.sourceAccount,
          destinationAsset: options.destinationAsset,
          destinationAmount: options.destinationAmount,
          destinationAccount: options.destinationAccount,
          sort,
          limit: Number.parseInt(options.limit, 10),
        });
        spinner.succeed('Path route inspection complete.');
        writeResult(report, options, formatPathsReport(report));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        spinner.fail(message);
        if (options.json) outputJsonError(message, exitCodeForError(err));
        logger.error(message);
        process.exit(exitCodeForError(err));
      }
    },
  );

// ---------------------------------------------------------------------------
// 6. Multi-Endpoint Health Dashboard
// ---------------------------------------------------------------------------
program
  .command('health <urls...>')
  .description('Concurrently inspect multiple Horizon endpoints and compare health/sync status')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .action(async (urls: string[], options: { json?: boolean; output?: string }) => {
    if (options.json) logger.setJsonMode(true);

    // Validate all URLs upfront — report invalid ones but still proceed so
    // the user sees a complete picture (invalid URLs appear as offline).
    const invalidUrls = urls.filter((u) => !validateHorizonUrl(u).valid);
    if (invalidUrls.length > 0 && !options.json) {
      for (const u of invalidUrls) {
        const { error } = validateHorizonUrl(u);
        logger.warn(`Skipping invalid URL — ${error}: ${u}`);
      }
    }

    const spinner = makeSpinner(
      `Inspecting ${urls.length} endpoint${urls.length === 1 ? '' : 's'} concurrently…`,
      !!options.json,
    ).start();

    const dashboard = await runHealthDashboard(urls);

    spinner.succeed(
      `Health check complete — ${dashboard.summary.online}/${dashboard.summary.total} online` +
        (dashboard.summary.lagging > 0
          ? chalk.yellow(` · ${dashboard.summary.lagging} lagging`)
          : ''),
    );

    // ── Human-readable scorecard ──────────────────────────────────────────
    let text = `\n${chalk.bold.green('=== Multi-Endpoint Horizon Health Dashboard ===')}\n`;
    text += `${chalk.gray(`Checked at: ${dashboard.checkedAt}`)}\n\n`;

    // Summary banner
    const summaryRows = [
      ['Metric', 'Value'],
      ['Endpoints Checked', String(dashboard.summary.total)],
      [
        'Online',
        dashboard.summary.online === dashboard.summary.total
          ? chalk.green(String(dashboard.summary.online))
          : chalk.yellow(String(dashboard.summary.online)),
      ],
      [
        'Offline',
        dashboard.summary.offline > 0
          ? chalk.red(String(dashboard.summary.offline))
          : String(dashboard.summary.offline),
      ],
      [
        'Lagging (>' + LAG_WARNING_THRESHOLD + ' ledgers)',
        dashboard.summary.lagging > 0
          ? chalk.yellow(String(dashboard.summary.lagging))
          : String(dashboard.summary.lagging),
      ],
      [
        'Best Ledger',
        dashboard.summary.maxLedger !== null ? String(dashboard.summary.maxLedger) : 'N/A',
      ],
    ];
    text += formatTable(summaryRows);

    // Per-endpoint scorecard
    text += `\n${chalk.bold.cyan('--- Endpoint Scorecard ---')}\n\n`;
    const scorecardRows = [['Endpoint', 'Status', 'Latency', 'Latest Ledger', 'Lag', 'Protocol']];

    for (const ep of dashboard.endpoints) {
      const statusStr = ep.status === 'online' ? chalk.green('ONLINE') : chalk.red('OFFLINE');

      const latencyStr = ep.status === 'online' ? `${ep.latencyMs}ms` : '-';

      let ledgerStr = '-';
      if (ep.status === 'online' && ep.latestLedger !== null) {
        ledgerStr = String(ep.latestLedger);
      }

      let lagStr = '-';
      if (ep.ledgerLag !== null) {
        if (ep.ledgerLag === 0) {
          lagStr = chalk.green('0 ✓');
        } else if (ep.lagging) {
          lagStr = chalk.red(`${ep.ledgerLag} ⚠`);
        } else {
          lagStr = chalk.yellow(String(ep.ledgerLag));
        }
      }

      const protocolStr =
        ep.status === 'online' && ep.protocolVersion !== null ? String(ep.protocolVersion) : '-';

      scorecardRows.push([ep.endpoint, statusStr, latencyStr, ledgerStr, lagStr, protocolStr]);
    }

    text += formatTable(scorecardRows);

    // Lag warning footnote
    if (dashboard.summary.lagging > 0) {
      text += chalk.yellow(
        `\n⚠  ${dashboard.summary.lagging} endpoint(s) are lagging by more than ${LAG_WARNING_THRESHOLD} ledgers and may be out of sync.\n`,
      );
    }

    writeResult(dashboard, options, text);
  });

// ---------------------------------------------------------------------------
// 7. Multi-Endpoint Compatibility Comparison
// ---------------------------------------------------------------------------
program
  .command('compare-endpoints <urls...>')
  .description('Compare configuration, compatibility, and health across multiple Stellar endpoints')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .option(
    '-t, --timeout <duration>',
    'Per-request connect+response timeout (default 10s unless global timeouts are set; e.g. 5000, 5s)',
  )
  .action(
    async (urls: string[], options: { json?: boolean; output?: string; timeout?: string }) => {
      if (options.json) logger.setJsonMode(true);

      if (urls.length === 0) {
        const message = 'At least one endpoint URL is required';
        if (options.json) outputJsonError(message, ExitCode.INVALID_INPUT);
        logger.error(message);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const timeout = Number.parseInt(options.timeout ?? '10000', 10);
      if (!Number.isFinite(timeout) || timeout <= 0) {
        const message = '--timeout must be a positive integer (milliseconds)';
        if (options.json) outputJsonError(message, ExitCode.INVALID_INPUT);
      let timeout: number | undefined;
      try {
        timeout =
          options.timeout === undefined
            ? undefined
            : parseTimeoutValue(options.timeout, '--timeout');
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        if (options.json) outputJsonError(message);
        logger.error(message);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const spinner = makeSpinner(
        `Comparing ${urls.length} endpoint${urls.length === 1 ? '' : 's'}...`,
        !!options.json,
      ).start();

      const result = await compareEndpoints(urls, { timeout });

      const onlineCount = result.endpoints.filter((e: any) => e.status === 'online').length;

      // Always show spinner status — even when some endpoints fail
      if (onlineCount === result.endpoints.length) {
        spinner.succeed('All endpoints responded successfully.');
      } else if (onlineCount === 0) {
        spinner.fail('All endpoints are offline or unreachable.');
        if (options.json) outputJsonError('All endpoints are offline or unreachable.', ExitCode.SERVICE_UNAVAILABLE);
        process.exit(ExitCode.SERVICE_UNAVAILABLE);
      } else {
        spinner.succeed(
          `${onlineCount}/${result.endpoints.length} endpoints online, ` +
            `${result.endpoints.length - onlineCount} offline.`,
        );
      }

      // Build human-readable text
      let text = `\n${chalk.bold.green('=== Multi-Endpoint Compatibility Comparison ===')}\n`;
      text += `${chalk.gray(`Checked at: ${result.checkedAt}`)}\n`;
      text += `${chalk.gray(`Timeout: ${timeout ?? (isTimeoutExplicit('responseMs') ? getDefaultTimeoutPolicy().responseMs : 10_000)}ms`)}\n\n`;

      // Comparison table
      const headerRow = [
        'Endpoint URL',
        'Type',
        'Status',
        'Latency',
        'Network Passphrase',
        'Protocol',
        'Latest Ledger',
        'Health',
      ];
      const tableRows: string[][] = [headerRow];

      for (const ep of result.endpoints) {
        const typeStr =
          ep.type === 'horizon'
            ? chalk.blue('Horizon')
            : ep.type === 'soroban-rpc'
              ? chalk.magenta('Soroban RPC')
              : chalk.gray('Unknown');

        const statusStr = ep.status === 'online' ? chalk.green('ONLINE') : chalk.red('OFFLINE');

        const latencyStr = ep.status === 'online' ? `${ep.latencyMs}ms` : '-';

        const networkStr =
          ep.networkPassphrase ?? (ep.status === 'offline' ? chalk.gray('-') : 'Unknown');

        const protocolStr =
          ep.protocolVersion !== undefined
            ? String(ep.protocolVersion)
            : ep.status === 'offline'
              ? chalk.gray('-')
              : 'Unknown';

        const ledgerStr =
          ep.latestLedger !== undefined
            ? String(ep.latestLedger)
            : ep.status === 'offline'
              ? chalk.gray('-')
              : 'Unknown';

        const healthStr =
          ep.status === 'online' ? chalk.green(ep.healthStatus ?? 'OK') : (ep.error ?? '-');

        tableRows.push([
          ep.url,
          typeStr,
          statusStr,
          latencyStr,
          networkStr,
          protocolStr,
          ledgerStr,
          healthStr,
        ]);
      }

      text += formatTable(tableRows);

      // Differences / warnings section
      if (result.differences.networkMismatch) {
        text += chalk.red(`\n⚠ NETWORK MISMATCH: Endpoints are on different Stellar networks!\n`);
      }
      if (result.differences.protocolMismatch) {
        text += chalk.yellow(
          `\n⚠ PROTOCOL VERSION MISMATCH: Endpoints are running different protocol versions.\n`,
        );
      }
      if (result.differences.hasOfflineEndpoints) {
        text += chalk.yellow(
          `\n⚠ ${result.endpoints.filter((e: any) => e.status === 'offline').length} endpoint(s) are offline or unreachable.\n`,
        );
      }

      if (
        !result.differences.networkMismatch &&
        !result.differences.protocolMismatch &&
        !result.differences.hasOfflineEndpoints
      ) {
        text += chalk.green(
          `\n✓ All endpoints are compatible — no configuration differences detected.\n`,
        );
      }

      writeResult(result, options, text);
    },
  );

registerDevMakeemCommands(program);
registerMakeemHorizonDiagCommands(program);
registerOptional(
  program,
  'sep-compliance',
  () => require('./commands/sep-compliance').registerSepComplianceCommands,
);
registerSepCompliance2Commands(program);
registerSepCompliance3Commands(program);
registerSepCompliance4Commands(program);
registerWasmStaticAnalysisCommands(program);
registerWasmBinaryCommands(program);
registerWasmSectionAuditCommands(program);
registerWasmValidationAuditCommands(program);
registerWasmCompatibilityAuditCommands(program);
registerWasmInstructionAuditCommands(program);
registerRpcDiagnosticsCommands(program);
registerAccountAssetDiagnosticsCommands(program);
registerThanosmexcCommands(program);
registerTransactionHorizonDiagnosticsCommands(program);
registerMakeemReports322325Commands(program);
registerConfigPeerEventDiagnosticsCommands(program);



// ---------------------------------------------------------------------------
// 8. Order Book Inspector
// ---------------------------------------------------------------------------
program
  .command('orderbook <baseAsset> <counterAsset>')
  .description('Query and display DEX order book for a trading pair')
  .option('-h, --horizon <url>', 'Horizon server endpoint', 'https://horizon-testnet.stellar.org')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .option('-v, --verbose', 'Verbose mode')
  .action(
    async (
      baseAsset: string,
      counterAsset: string,
      options: { horizon: string; json?: boolean; output?: string; verbose?: boolean },
    ) => {
      if (options.verbose) logger.setLevel('debug');
      if (options.json) logger.setJsonMode(true);

      const baseParsed = parseAsset(baseAsset);
      if (!baseParsed.asset) {
        if (options.json) outputJsonError(baseParsed.error!, ExitCode.INVALID_INPUT);
        logger.error(baseParsed.error!);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const counterParsed = parseAsset(counterAsset);
      if (!counterParsed.asset) {
        if (options.json) outputJsonError(counterParsed.error!, ExitCode.INVALID_INPUT);
        logger.error(counterParsed.error!);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const spinner = makeSpinner(
        `Fetching order book for ${baseAsset} / ${counterAsset}...`,
        !!options.json,
      ).start();

      const summary = await fetchOrderBook(options.horizon, baseParsed.asset, counterParsed.asset);

      if (!summary) {
        spinner.fail('Failed to fetch order book from Horizon.');
        if (options.json) outputJsonError('Failed to fetch order book from Horizon.', ExitCode.SERVICE_UNAVAILABLE);
        process.exit(ExitCode.SERVICE_UNAVAILABLE);
      }

      spinner.succeed('Order book retrieved.');

      let text = `\n${chalk.bold.green('=== Stellar DEX Order Book ===')}\n\n`;
      text += `${chalk.cyan('Pair:')} ${summary.baseLabel} / ${summary.counterLabel}\n`;
      text += `${chalk.cyan('Latency:')} ${summary.latencyMs}ms\n\n`;

      const metricsRows = [
        ['Metric', 'Value'],
        ['Best Bid', summary.bestBid !== null ? summary.bestBid.toFixed(7) : 'N/A'],
        ['Best Ask', summary.bestAsk !== null ? summary.bestAsk.toFixed(7) : 'N/A'],
        ['Spread', summary.spreadPercent !== null ? `${summary.spreadPercent.toFixed(4)}%` : 'N/A'],
        ['Total Bid Volume', summary.totalBidVolume.toFixed(7)],
        ['Total Ask Volume', summary.totalAskVolume.toFixed(7)],
      ];
      text += formatTable(metricsRows);

      if (summary.bids.length > 0) {
        text += `\n${chalk.bold.cyan('--- Bids ---')}\n`;
        const bidRows = [['Price', 'Amount']];
        for (const bid of summary.bids.slice(0, 10)) {
          bidRows.push([bid.price, bid.amount]);
        }
        text += formatTable(bidRows);
      }

      if (summary.asks.length > 0) {
        text += `\n${chalk.bold.cyan('--- Asks ---')}\n`;
        const askRows = [['Price', 'Amount']];
        for (const ask of summary.asks.slice(0, 10)) {
          askRows.push([ask.price, ask.amount]);
        }
        text += formatTable(askRows);
      }

      writeResult(summary, options, text);
    },
  );

// ---------------------------------------------------------------------------
// 8. XDR Transaction Decoder
// ---------------------------------------------------------------------------
program
  .command('decode <xdr>')
  .description('Decode and inspect a Stellar TransactionEnvelope XDR (offline)')
  .option('-n, --network <passphrase>', 'Network passphrase or alias (testnet, public)')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .action(async (xdr: string, options: { network?: string; json?: boolean; output?: string }) => {
    if (options.json) logger.setJsonMode(true);

    const result = decodeTransactionEnvelope(xdr, options.network);

    if (!result.decoded) {
      const msg = result.error || 'Failed to decode transaction envelope';
      if (options.json) outputJsonError(msg, ExitCode.INVALID_INPUT);
      logger.error(msg);
      process.exit(ExitCode.INVALID_INPUT);
    }

    const decoded = result.decoded;

    let text = `\n${chalk.bold.green('=== Stellar Transaction Envelope ===')}\n\n`;
    const headerRows = [
      ['Field', 'Value'],
      ['Type', decoded.type],
      ['Source Account', decoded.sourceAccount],
      ['Sequence Number', decoded.sequenceNumber],
      ['Fee', `${decoded.fee} stroops`],
      ['Memo', `${decoded.memo.type}${decoded.memo.value ? `: ${decoded.memo.value}` : ''}`],
    ];

    if (decoded.timeBounds) {
      headerRows.push(['Min Time', decoded.timeBounds.minTime]);
      headerRows.push(['Max Time', decoded.timeBounds.maxTime]);
    }

    text += formatTable(headerRows);

    text += `\n${chalk.bold.cyan(`--- Operations (${decoded.operations.length}) ---`)}\n`;
    // Rendering a very large envelope can take a while: yield so Ctrl+C is honoured.
    getCancellation().noteLimitation(
      'parsing a single XDR envelope is atomic and cannot be interrupted midway',
    );
    for (const op of decoded.operations) {
      if (op.index % 256 === 0) await checkpoint();
      text += `\n${chalk.yellow(`#${op.index + 1} ${op.type}`)}\n`;
      const opRows = [['Property', 'Value']];
      for (const [key, value] of Object.entries(op.details)) {
        opRows.push([key, String(value)]);
      }
      text += formatTable(opRows);
    }

    text += `\n${chalk.bold.cyan(`--- Signatures (${decoded.signatures.length}) ---`)}\n`;
    const sigRows = [['#', 'Hint', 'Signature (base64)']];
    for (const sig of decoded.signatures) {
      if (sig.index % 256 === 0) await checkpoint();
      sigRows.push([
        String(sig.index + 1),
        sig.hint,
        sig.signature.length > 32 ? sig.signature.slice(0, 32) + '...' : sig.signature,
      ]);
    }
    text += formatTable(sigRows);

    writeResult(decoded, options, text);
  });

program
  .command('fee-bump <xdr>')
  .description('Analyze a transaction or fee-bump envelope XDR offline')
  .option('-n, --network <passphrase>', 'Explicit network passphrase or alias (testnet, public)')
  .option('-j, --json', 'Output normalized JSON, including the original XDR')
  .option('-o, --output <path>', 'Save output to file')
  .action((xdr: string, options: { network?: string; json?: boolean; output?: string }) => {
    if (options.json) logger.setJsonMode(true);

    const result = analyzeFeeBumpTransaction(xdr, options.network);
    if (!result.analysis) {
      if (options.json) outputJsonError(result.error, ExitCode.INVALID_INPUT);
      logger.error(result.error);
      process.exit(ExitCode.INVALID_INPUT);
      return;
    }

    const analysis = result.analysis;
    const outer = analysis.normalized.outer;
    const inner = analysis.normalized.inner;
    let text = `\n${chalk.bold.green('=== Transaction Envelope Analysis ===')}\n\n`;
    text += formatTable([
      ['Field', 'Value'],
      [
        'Envelope type',
        analysis.envelopeType === 'fee_bump' ? 'Fee-bump transaction' : 'Regular transaction',
      ],
      ['Network context', analysis.networkPassphrase ?? 'Not supplied'],
      ['Raw XDR preserved', 'Yes'],
    ]);

    if (analysis.envelopeType === 'fee_bump' && inner && analysis.feeRelationship) {
      const relationship = analysis.feeRelationship;
      text += `\n${chalk.bold.cyan('--- Outer Fee-Bump Transaction ---')}\n`;
      text += formatTable([
        ['Field', 'Value'],
        ['Fee source account', String(outer.feeSource)],
        ['Outer fee', `${relationship.outerFee} stroops`],
        ['Outer signatures', String(analysis.outerSignatures.length)],
        ['Fee-bump hash', String(outer.hash ?? 'Unavailable without --network')],
      ]);
      text += `\n${chalk.bold.cyan('--- Inner Transaction ---')}\n`;
      text += formatTable([
        ['Field', 'Value'],
        ['Source account', String(inner.sourceAccount)],
        ['Sequence', String(inner.sequence)],
        ['Inner fee', `${relationship.innerFee} stroops`],
        ['Operation count', String(inner.operationCount)],
        ['Inner transaction hash', String(inner.hash ?? 'Unavailable without --network')],
        [
          'Effective maximum fee per operation',
          relationship.effectiveMaximumFeePerOperation === null
            ? 'Unavailable (no operations)'
            : `${relationship.effectiveMaximumFeePerOperation} stroops`,
        ],
        ['Outer fee above inner fee', `${relationship.difference} stroops`],
        ['Preconditions', JSON.stringify(inner.preconditions)],
      ]);
      text += `\n${chalk.bold.cyan(`--- Inner Operations (${inner.operations instanceof Array ? inner.operations.length : 0}) ---`)}\n`;
      for (const operation of (inner.operations as Array<Record<string, unknown>>) || []) {
        text += `${operation.index !== undefined ? `#${Number(operation.index) + 1} ` : ''}${String(operation.type)}${operation.source ? ` (source ${String(operation.source)})` : ''}\n`;
      }
      text += `\n${chalk.bold.cyan('--- Signatures ---')}\n`;
      for (const [label, signatures] of [
        ['Outer', analysis.outerSignatures],
        ['Inner', analysis.innerSignatures],
      ] as const) {
        text += `${label} signatures (${signatures.length}):\n`;
        for (const signature of signatures) {
          text += `  #${signature.index + 1} hint=${signature.hint} signer=${signature.signerIdentity ?? 'unresolved'}\n`;
        }
      }
      text += `\nDuplicate resolved signers: ${analysis.duplicateSigners.join(', ') || 'None'}\n`;
      if (analysis.diagnostics.length > 0) {
        text += `\n${chalk.yellow('Diagnostics:')} ${analysis.diagnostics.join(' ')}\n`;
      }
    } else {
      text += `\n${chalk.bold.cyan('--- Transaction ---')}\n`;
      text += formatTable([
        ['Field', 'Value'],
        ['Source account', String(outer.sourceAccount)],
        ['Sequence', String(outer.sequence)],
        ['Fee', `${String(outer.fee)} stroops`],
        ['Operation count', String(outer.operationCount)],
        ['Preconditions', JSON.stringify(outer.preconditions)],
        ['Signatures', String(analysis.outerSignatures.length)],
      ]);
      for (const diagnostic of analysis.diagnostics) text += `\n${chalk.yellow(diagnostic)}\n`;
    }

    writeResult(analysis, options, text);
  });

// ---------------------------------------------------------------------------
// 9. Account Flags Inspector
// ---------------------------------------------------------------------------
program
  .command('flags <accountId>')
  .description('Inspect Stellar account authorization flags with explanations')
  .option('-h, --horizon <url>', 'Horizon server endpoint', 'https://horizon-testnet.stellar.org')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .action(
    async (accountId: string, options: { horizon: string; json?: boolean; output?: string }) => {
      if (options.json) logger.setJsonMode(true);

      if (!accountId.startsWith('G') || accountId.length !== 56) {
        const message =
          'Invalid Stellar account ID. Must be a 56-character string starting with G.';
        if (options.json) outputJsonError(message, ExitCode.INVALID_INPUT);
        logger.error(message);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const spinner = makeSpinner(
        `Fetching flags for account ${accountId.slice(0, 8)}...`,
        !!options.json,
      ).start();

      const result = await inspectAccountFlags(options.horizon, accountId);

      if (!result) {
        spinner.fail('Failed to load account from Horizon. Ensure the address is valid.');
        if (options.json) outputJsonError('Account not found or Horizon unreachable', exitCodeForMissingResult());
        process.exit(exitCodeForMissingResult());
      }

      spinner.succeed('Account flags retrieved.');

      let text = `
${chalk.bold.green('=== Stellar Account Flags ===')}
`;
      text += `${chalk.cyan('Account ID:')} ${result.accountId}
`;
      text += `${chalk.cyan('Sequence:')}   ${result.sequence}
`;
      text += `${chalk.cyan('Subentries:')} ${result.subentryCount}
`;

      if (result.homeDomain) {
        text += `${chalk.cyan('Home Domain:')} ${result.homeDomain}
`;
      }
      if (result.inflationDestination) {
        text += `${chalk.cyan('Inflation Dest:')} ${result.inflationDestination}
`;
      }

      text += `
${chalk.bold.cyan('--- Authorization Flags ---')}
`;
      const flagRows = [['Flag', 'Status', 'Purpose']];
      for (const exp of result.explanations) {
        const status = exp.enabled ? chalk.green('ENABLED') : chalk.red('DISABLED');
        flagRows.push([exp.flag, status, exp.purpose]);
      }
      text += formatTable(flagRows);

      text += `
${chalk.bold.cyan('--- Flag Explanations ---')}
`;
      for (const exp of result.explanations) {
        const status = exp.enabled ? chalk.green('ON') : chalk.red('OFF');
        text += `
${chalk.yellow(exp.flag)} [${status}]`;
        text += `  ${exp.description}
`;
      }

      if (result.warnings.length > 0) {
        text += `
${chalk.bold.yellow('--- Configuration Warnings ---')}
`;
        for (const w of result.warnings) {
          const prefix =
            w.severity === 'critical'
              ? chalk.red('!!')
              : w.severity === 'warning'
                ? chalk.yellow('!')
                : chalk.cyan('i');
          text += `${prefix} ${w.message}
`;
        }
      }

      writeResult(result, options, text);
    },
  );

// ---------------------------------------------------------------------------
// 10. Network Passphrase Inspection
// ---------------------------------------------------------------------------
program
  .command('network')
  .description('Inspect Stellar network passphrases and identify known networks')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .option('-p, --passphrase <value>', 'Inspect a specific passphrase or network alias')
  .action(async (options: { json?: boolean; output?: string; passphrase?: string }) => {
    if (options.json) logger.setJsonMode(true);

    const result = inspectNetworkPassphrase(options.passphrase);

    if (!result.ok) {
      if (options.json) outputJsonError(result.error, ExitCode.INVALID_INPUT);
      logger.error(result.error);
      process.exit(ExitCode.INVALID_INPUT);
    }

    let text = `\n${chalk.bold.green('=== Stellar Network Passphrase Inspection ===')}\n\n`;
    text += `${chalk.cyan('Input:')} ${result.input ? result.input : 'None (list built-in networks)'}\n`;
    text += `${chalk.cyan('Status:')} ${result.known ? chalk.green('KNOWN') : chalk.yellow('CUSTOM')}\n`;
    text += `${chalk.cyan('Network:')} ${result.networkName}\n`;
    text += `${chalk.cyan('Passphrase:')} ${result.passphrase || 'None'}\n\n`;

    text += `${chalk.bold('Built-in Networks')}\n`;
    for (const network of result.availableNetworks) {
      const marker = network.id === result.matchedNetwork?.id ? chalk.green('●') : '•';
      text += `${marker} ${network.name}: ${network.passphrase}\n`;
    }

    writeResult(result, options, text);
  });

// ---------------------------------------------------------------------------
// 10. Transaction Submission Test
// ---------------------------------------------------------------------------
program
  .command('tx-test')
  .description('Submit a test transaction and measure Horizon submission timing')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .option('-v, --verbose', 'Verbose mode')
  .action(async (options: { json?: boolean; output?: string; verbose?: boolean }) => {
    if (options.verbose) logger.setLevel('debug');
    if (options.json) logger.setJsonMode(true);

    const validation = validateTxTestConfig(process.env);
    if (!validation.valid || !validation.config) {
      if (options.json) outputJsonError(validation.error!, ExitCode.INVALID_INPUT);
      logger.error(validation.error!);
      process.exit(ExitCode.INVALID_INPUT);
    }

    const spinner = makeSpinner('Running transaction submission test...', !!options.json).start();
    const result = await runTxTest(validation.config);

    if (!result.success) {
      spinner.fail(`Transaction test failed: ${result.error}`);
      if (options.json) {
        outputJsonError(result.error || 'Transaction test failed', exitCodeForError(new Error(result.error)));
      }
      process.exit(exitCodeForError(new Error(result.error)));
    }

    spinner.succeed('Transaction submitted successfully.');

    let text = `\n${chalk.bold.green('=== Horizon Transaction Submission Test ===')}\n\n`;
    text += `${chalk.cyan('Source Account:')} ${result.sourceAccount}\n`;
    text += `${chalk.cyan('Transaction Hash:')} ${result.transactionHash}\n`;
    text += `${chalk.cyan('Ledger:')} ${result.ledger}\n`;
    text += `${chalk.cyan('Result:')} ${result.result}\n\n`;

    const timingRows = [
      ['Phase', 'Duration'],
      ['Account Fetch', `${result.timings.accountFetchMs}ms`],
      ['Transaction Build', `${result.timings.buildMs}ms`],
      ['Submission', `${result.timings.submissionMs}ms`],
      ['Response Processing', `${result.timings.responseProcessingMs}ms`],
      ['Total', `${result.timings.totalMs}ms`],
    ];
    text += formatTable(timingRows);

    writeResult(result, options, text);
  });

// ---------------------------------------------------------------------------
// 11. Ledger Range Analysis
// ---------------------------------------------------------------------------
program
  .command('ledgers <startSequence> <endSequence>')
  .description('Analyze a range of Stellar ledgers and display aggregate statistics')
  .option('-h, --horizon <url>', 'Horizon server endpoint', 'https://horizon-testnet.stellar.org')
  .option('--max-range <count>', 'Maximum ledger range size', '200')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .option('-v, --verbose', 'Verbose mode')
  .action(
    async (
      startSequence: string,
      endSequence: string,
      options: {
        horizon: string;
        maxRange: string;
        json?: boolean;
        output?: string;
        verbose?: boolean;
      },
    ) => {
      if (options.verbose) logger.setLevel('debug');
      if (options.json) logger.setJsonMode(true);

      const startSeq = Number.parseInt(startSequence, 10);
      const endSeq = Number.parseInt(endSequence, 10);

      if (!Number.isFinite(startSeq) || startSeq <= 0) {
        const message = 'Start sequence must be a positive integer';
        if (options.json) outputJsonError(message, ExitCode.INVALID_INPUT);
        logger.error(message);
        process.exit(ExitCode.INVALID_INPUT);
      }

      if (!Number.isFinite(endSeq) || endSeq <= 0) {
        const message = 'End sequence must be a positive integer';
        if (options.json) outputJsonError(message, ExitCode.INVALID_INPUT);
        logger.error(message);
        process.exit(ExitCode.INVALID_INPUT);
      }

      if (endSeq < startSeq) {
        const message = 'End sequence must be greater than or equal to start sequence';
        if (options.json) outputJsonError(message, ExitCode.INVALID_INPUT);
        logger.error(message);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const maxRange = Number.parseInt(options.maxRange, 10);
      if (!Number.isFinite(maxRange) || maxRange <= 0) {
        const message = '--max-range must be a positive integer';
        if (options.json) outputJsonError(message, ExitCode.INVALID_INPUT);
        logger.error(message);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const spinner = makeSpinner(
        `Analyzing ledgers ${startSeq} to ${endSeq}...`,
        !!options.json,
      ).start();

      try {
        const result = await analyzeLedgerRange({
          horizonUrl: options.horizon,
          startSequence: startSeq,
          endSequence: endSeq,
          maxRange,
        });

        spinner.succeed(
          `Analysis complete — ${result.summary.totalLedgers} ledgers, ${result.summary.totalTransactions} transactions, ${result.highActivityLedgers.length} high-activity ledgers.`,
        );

        let text = `\n${chalk.bold.green('=== Ledger Range Analysis ===')}\n\n`;
        text += `${chalk.cyan('Horizon:')} ${result.horizonUrl}\n`;
        text += `${chalk.cyan('Range:')} ${result.range.start} → ${result.range.end}\n\n`;

        text += `${chalk.bold.cyan('--- Aggregate Statistics ---')}\n`;
        const statsRows: string[][] = [
          ['Metric', 'Value'],
          ['Total Ledgers Analyzed', String(result.summary.totalLedgers)],
          ['Total Transactions', String(result.summary.totalTransactions)],
          ['Total Operations', String(result.summary.totalOperations)],
          ['Avg Transactions / Ledger', String(result.summary.avgTransactionsPerLedger)],
          ['Avg Operations / Ledger', String(result.summary.avgOperationsPerLedger)],
          ['Avg Close Interval', `${result.summary.avgLedgerCloseIntervalSeconds}s`],
        ];

        if (result.summary.missingLedgers > 0) {
          statsRows.push(['Missing Ledgers', chalk.yellow(String(result.summary.missingLedgers))]);
        }

        text += formatTable(statsRows);

        if (result.highActivityLedgers.length > 0) {
          text += `\n${chalk.bold.yellow('--- High-Activity Ledgers ---')}\n`;
          text += chalk.gray('(transaction count exceeds threshold of mean + 2σ)\n\n');
          const highRows: string[][] = [['Sequence', 'Transactions', 'Operations', 'Threshold']];
          for (const hl of result.highActivityLedgers) {
            highRows.push([
              String(hl.sequence),
              String(hl.transactionCount),
              String(hl.operationCount),
              String(hl.threshold),
            ]);
          }
          text += formatTable(highRows);
        }

        if (result.summary.missingSequences.length > 0) {
          text += `\n${chalk.yellow('--- Missing Ledgers ---')}\n`;
          const missingDisplay =
            result.summary.missingSequences.length <= 20
              ? result.summary.missingSequences.join(', ')
              : `${result.summary.missingSequences.slice(0, 20).join(', ')} ... and ${result.summary.missingSequences.length - 20} more`;
          text += chalk.yellow(
            `⚠ ${result.summary.missingLedgers} ledger(s) not found: ${missingDisplay}\n`,
          );
        }

        writeResult(result, options, text);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        spinner.fail(message);
        if (options.json) outputJsonError(message, exitCodeForError(err));
        logger.error(message);
        process.exit(exitCodeForError(err));
      }
    },
  );

// ---------------------------------------------------------------------------
// 11. Market Trade History
// ---------------------------------------------------------------------------
program
  .command('trades <baseAsset> <counterAsset>')
  .description('Fetch and summarize recent trade history for a Stellar asset pair')
  .option('-h, --horizon <url>', 'Horizon server endpoint', 'https://horizon-testnet.stellar.org')
  .option('-l, --limit <count>', 'Maximum number of trades to return', '20')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .option('-v, --verbose', 'Verbose mode')
  .action(
    async (
      baseAsset: string,
      counterAsset: string,
      options: {
        horizon: string;
        limit: string;
        json?: boolean;
        output?: string;
        verbose?: boolean;
      },
    ) => {
      if (options.verbose) logger.setLevel('debug');
      if (options.json) logger.setJsonMode(true);

      const validation = validateHorizonUrl(options.horizon);
      if (!validation.valid) {
        if (options.json) outputJsonError(validation.error!, ExitCode.INVALID_INPUT);
        logger.error(validation.error!);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const baseParsed = parseAsset(baseAsset);
      if (!baseParsed.asset) {
        const msg = baseParsed.error!;
        if (options.json) outputJsonError(msg, ExitCode.INVALID_INPUT);
        logger.error(msg);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const counterParsed = parseAsset(counterAsset);
      if (!counterParsed.asset) {
        const msg = counterParsed.error!;
        if (options.json) outputJsonError(msg, ExitCode.INVALID_INPUT);
        logger.error(msg);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const limit = Number.parseInt(options.limit, 10);
      if (!Number.isFinite(limit) || limit <= 0) {
        const msg = '--limit must be a positive integer';
        if (options.json) outputJsonError(msg, ExitCode.INVALID_INPUT);
        logger.error(msg);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const spinner = makeSpinner(
        `Fetching trades for ${baseAsset} / ${counterAsset}...`,
        !!options.json,
      ).start();

      try {
        const result = await fetchTrades({
          horizonUrl: options.horizon,
          baseAsset: baseParsed.asset,
          counterAsset: counterParsed.asset,
          limit,
        });

        spinner.succeed(`Fetched ${result.trades.length} trade(s).`);

        // ── Human-readable output ───────────────────────────────────────────
        let text = `\n${chalk.bold.green('=== Market Trade History ===')}\n\n`;
        text += `${chalk.cyan('Pair:')}    ${result.baseLabel} / ${result.counterLabel}\n`;
        text += `${chalk.cyan('Horizon:')} ${result.horizonUrl}\n`;
        text += `${chalk.cyan('Latency:')} ${result.latencyMs}ms\n\n`;

        if (result.trades.length === 0) {
          text += chalk.yellow('No recent trades found for this asset pair.\n');
        } else {
          // Trade rows
          const tradeRows = [
            [
              'Trade ID',
              'Timestamp',
              'Base Asset',
              'Counter Asset',
              'Price',
              'Base Amount',
              'Counter Amount',
            ],
          ];
          for (const trade of result.trades) {
            tradeRows.push([
              trade.id.slice(0, 16) + '...',
              trade.ledgerCloseTime,
              trade.baseAsset,
              trade.counterAsset,
              trade.price.toFixed(7),
              parseFloat(trade.baseAmount).toFixed(7),
              parseFloat(trade.counterAmount).toFixed(7),
            ]);
          }
          text += formatTable(tradeRows);

          // Summary statistics
          const s = result.stats;
          text += `\n${chalk.bold.cyan('--- Summary Statistics ---')}\n`;
          const statsRows = [
            ['Metric', 'Value'],
            ['Number of Trades', String(s.tradeCount)],
            ['Total Base Volume', s.totalBaseVolume.toFixed(7)],
            ['Total Counter Volume', s.totalCounterVolume.toFixed(7)],
            ['Average Price', s.averagePrice !== null ? s.averagePrice.toFixed(7) : 'N/A'],
            ['Highest Price', s.highestPrice !== null ? s.highestPrice.toFixed(7) : 'N/A'],
            ['Lowest Price', s.lowestPrice !== null ? s.lowestPrice.toFixed(7) : 'N/A'],
          ];
          text += formatTable(statsRows);
        }

        writeResult(result, options, text);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        spinner.fail(message);
        if (options.json) outputJsonError(message, exitCodeForError(err));
        logger.error(message);
        process.exit(exitCodeForError(err));
      }
    },
  );

// ---------------------------------------------------------------------------
// 12. Soroban Transaction Inspector
// ---------------------------------------------------------------------------
program
  .command('soroban-tx <hash>')
  .description('Inspect Soroban transaction execution details, events, and resource usage')
  .option('-r, --rpc <url>', 'Soroban RPC endpoint', 'https://soroban-testnet.stellar.org')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .option('-v, --verbose', 'Verbose mode')
  .action(
    async (
      hash: string,
      options: { rpc: string; json?: boolean; output?: string; verbose?: boolean },
    ) => {
      if (options.verbose) logger.setLevel('debug');
      if (options.json) logger.setJsonMode(true);

      // Validate hash format before touching the network
      const hashValidation = validateTransactionHash(hash);
      if (!hashValidation.valid) {
        if (options.json) outputJsonError(hashValidation.error!, ExitCode.INVALID_INPUT);
        logger.error(hashValidation.error!);
        process.exit(ExitCode.INVALID_INPUT);
      }

      // Validate RPC URL
      const rpcValidation = validateSorobanUrl(options.rpc);
      if (!rpcValidation.valid) {
        if (options.json) outputJsonError(rpcValidation.error!, ExitCode.INVALID_INPUT);
        logger.error(rpcValidation.error!);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const spinner = makeSpinner(
        `Fetching Soroban transaction ${hash.slice(0, 12)}...`,
        !!options.json,
      ).start();

      const result = await inspectSorobanTransaction({ rpcUrl: options.rpc, hash });

      // ── Offline / unknown error ──────────────────────────────────────────
      if (result.status === 'UNKNOWN') {
        spinner.fail(`Failed to reach Soroban RPC: ${result.error}`);
        if (options.json) outputJsonError(result.error ?? 'Unknown error', ExitCode.SERVICE_UNAVAILABLE);
        process.exit(ExitCode.SERVICE_UNAVAILABLE);
      }

      // ── Not found ────────────────────────────────────────────────────────
      if (result.status === 'NOT_FOUND') {
        spinner.fail(`Transaction not found: ${hash}`);
        if (options.json) outputJsonError(result.error ?? 'Transaction not found', ExitCode.INVALID_INPUT);
        process.exit(ExitCode.INVALID_INPUT);
      }

      // ── Pending ──────────────────────────────────────────────────────────
      if (result.status === 'PENDING') {
        spinner.succeed('Transaction is pending.');
        const pendingText =
          `\n${chalk.bold.yellow('=== Soroban Transaction (PENDING) ===')}\n\n` +
          chalk.yellow('Transaction is still pending inclusion in a ledger.\n') +
          `Hash: ${result.hash}\n`;
        writeResult(result, options, pendingText);
        return;
      }

      spinner.succeed('Soroban transaction inspection complete.');

      // ── Human-readable output ─────────────────────────────────────────────
      const statusColor =
        result.status === 'SUCCESS' ? chalk.green(result.status) : chalk.red(result.status);

      let text = `\n${chalk.bold.green('=== Soroban Transaction Inspection ===')}\n\n`;

      const headerRows: string[][] = [
        ['Property', 'Value'],
        ['Transaction Hash', result.hash],
        ['RPC URL', result.rpcUrl],
        ['Execution Status', statusColor],
        ['Response Latency', `${result.latencyMs}ms`],
        ['Ledger Sequence', result.ledger !== undefined ? String(result.ledger) : 'Unknown'],
        [
          'Ledger Close Time',
          result.ledgerCloseTimeIso ??
            (result.ledgerCloseTime !== undefined ? String(result.ledgerCloseTime) : 'Unknown'),
        ],
        ['Return Value', result.returnValue ?? 'None'],
      ];
      text += formatTable(headerRows);

      // ── Resource usage ────────────────────────────────────────────────────
      if (result.resources) {
        text += `\n${chalk.bold.cyan('--- Resource Usage ---')}\n`;
        const resRows: string[][] = [['Resource', 'Value']];
        const r = result.resources;
        if (r.instructions !== undefined)
          resRows.push(['Instructions', r.instructions.toLocaleString()]);
        if (r.readBytes !== undefined) resRows.push(['Read Bytes', formatBytes(r.readBytes)]);
        if (r.writeBytes !== undefined) resRows.push(['Write Bytes', formatBytes(r.writeBytes)]);
        if (r.readLedgerEntries !== undefined)
          resRows.push(['Read Ledger Entries', String(r.readLedgerEntries)]);
        if (r.writeLedgerEntries !== undefined)
          resRows.push(['Write Ledger Entries', String(r.writeLedgerEntries)]);
        if (resRows.length > 1) text += formatTable(resRows);
      }

      // ── Fee information ───────────────────────────────────────────────────
      if (result.fee) {
        text += `\n${chalk.bold.cyan('--- Soroban Fee Information ---')}\n`;
        const feeRows: string[][] = [['Fee Component', 'Amount (stroops)']];
        const f = result.fee;
        if (f.totalFee !== undefined) feeRows.push(['Total Fee', String(f.totalFee)]);
        if (f.inclusionFee !== undefined) feeRows.push(['Inclusion Fee', String(f.inclusionFee)]);
        if (f.resourceFeeCharged !== undefined)
          feeRows.push(['Resource Fee Charged', String(f.resourceFeeCharged)]);
        if (f.refundableFee !== undefined)
          feeRows.push(['Refundable Fee', String(f.refundableFee)]);
        if (feeRows.length > 1) text += formatTable(feeRows);
      }

      // ── Contract events ───────────────────────────────────────────────────
      if (result.events.length > 0) {
        text += `\n${chalk.bold.cyan(`--- Contract Events (${result.events.length}) ---`)}\n`;
        for (const [i, ev] of result.events.entries()) {
          text += `\n${chalk.yellow(`#${i + 1} [${ev.type}]`)}`;
          if (ev.contractId) text += ` ${chalk.gray(ev.contractId)}`;
          text += '\n';
          const evRows: string[][] = [['Field', 'Value']];
          if (ev.topics.length > 0) evRows.push(['Topics', ev.topics.join(', ')]);
          if (ev.data !== undefined) evRows.push(['Data', ev.data]);
          if (evRows.length > 1) text += formatTable(evRows);
        }
      } else {
        text += `\n${chalk.gray('No contract events emitted.')}\n`;
      }

      // ── Diagnostic events ─────────────────────────────────────────────────
      if (result.diagnosticEvents.length > 0) {
        text += `\n${chalk.bold.cyan(`--- Diagnostic Events (${result.diagnosticEvents.length}) ---`)}\n`;
        for (const [i, ev] of result.diagnosticEvents.entries()) {
          text += `\n${chalk.yellow(`#${i + 1} [${ev.type}]`)}`;
          if (ev.contractId) text += ` ${chalk.gray(ev.contractId)}`;
          text += '\n';
          const evRows: string[][] = [['Field', 'Value']];
          if (ev.topics.length > 0) evRows.push(['Topics', ev.topics.join(', ')]);
          if (ev.data !== undefined) evRows.push(['Data', ev.data]);
          if (evRows.length > 1) text += formatTable(evRows);
        }
      }

      // ── Failed contract execution warning ─────────────────────────────────
      if (result.contractFailed) {
        text += chalk.red(
          '\n⚠ Contract invocation failed. Review the diagnostic events above for details.\n',
        );
      }

      writeResult(result, options, text);
    },
  );

// ---------------------------------------------------------------------------
// Transaction Result Analyzer
// ---------------------------------------------------------------------------
program
  .command('result <hash>')
  .description('Retrieve a Stellar transaction and explain its protocol result codes')
  .option('-h, --horizon <url>', 'Horizon server endpoint', 'https://horizon-testnet.stellar.org')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .option('-v, --verbose', 'Include decoded result XDR details')
  .action(
    async (
      hash: string,
      options: { horizon: string; json?: boolean; output?: string; verbose?: boolean },
    ) => {
      if (options.verbose) logger.setLevel('debug');
      if (options.json) logger.setJsonMode(true);

      const hashValidation = validateTxHash(hash);
      if (!hashValidation.valid) {
        if (options.json) outputJsonError(hashValidation.error!, ExitCode.INVALID_INPUT);
        logger.error(hashValidation.error!);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const spinner = makeSpinner(
        `Fetching transaction ${hash.slice(0, 12)}...`,
        !!options.json,
      ).start();

      try {
        const analysis = await analyzeTransactionResult({
          horizonUrl: options.horizon,
          hash,
          verbose: options.verbose,
        });
        spinner.succeed(`Transaction result analysis complete: ${analysis.transactionResultCode}.`);

        const status =
          analysis.failureType === 'success'
            ? chalk.green('SUCCESSFUL')
            : analysis.failureType === 'operation'
              ? chalk.red('OPERATION-LEVEL FAILURE')
              : chalk.red('TRANSACTION-LEVEL FAILURE');
        const rows: string[][] = [
          ['Property', 'Value'],
          ['Transaction Hash', analysis.hash],
          ['Ledger Sequence', analysis.ledger === null ? 'Unknown' : String(analysis.ledger)],
          ['Status', status],
          ['Transaction Result Code', analysis.transactionResultCode],
          ['Result Description', analysis.resultDescription],
          ['Operations Applied', analysis.operationsApplied ? 'Yes' : 'No'],
          ['Fee Charged', `${analysis.feeCharged} stroops`],
          ['Operation Count', String(analysis.operationCount)],
        ];
        let text = `\n${chalk.bold.green('=== Transaction Result Analysis ===')}\n\n`;
        text += formatTable(rows);

        if (analysis.operationResultCodes.length > 0) {
          text += `\n${chalk.bold.cyan('--- Operation Result Codes ---')}\n`;
          const operationRows: string[][] = [['#', 'Operation', 'Result Code', 'Description']];
          for (const result of analysis.operationResultCodes) {
            operationRows.push([
              String(result.index + 1),
              result.operationType || '-',
              result.code,
              result.description,
            ]);
          }
          text += formatTable(operationRows);
        }

        if (options.verbose && analysis.decodedResult) {
          text += `\n${chalk.bold.cyan('--- Decoded Result Details ---')}\n`;
          text += `Fee charged in result XDR: ${analysis.decodedResult.feeCharged}\n`;
          text += `Decoded transaction result arm: ${analysis.decodedResult.transactionResult}\n`;
        }

        writeResult(analysis, options, text);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        const diagnostic =
          message.startsWith('Unable to decode') || message.startsWith('Horizon returned')
            ? message
            : `Horizon transaction lookup failed: ${message}. Check the --horizon endpoint and confirm the transaction is available in its history.`;
        spinner.fail(diagnostic);
        if (options.json) outputJsonError(diagnostic, exitCodeForError(err));
        logger.error(diagnostic);
        process.exit(exitCodeForError(err));
      }
    },
  );

// ---------------------------------------------------------------------------
// Transaction Operation Analyzer
// ---------------------------------------------------------------------------
program
  .command('analyze-tx <hash>')
  .description(
    'Retrieve and analyze a Stellar transaction with human-readable operation descriptions',
  )
  .option('-h, --horizon <url>', 'Horizon server endpoint', 'https://horizon-testnet.stellar.org')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .option('-v, --verbose', 'Verbose mode')
  .action(
    async (
      hash: string,
      options: { horizon: string; json?: boolean; output?: string; verbose?: boolean },
    ) => {
      if (options.verbose) logger.setLevel('debug');
      if (options.json) logger.setJsonMode(true);

      // Validate hash format before touching the network
      const hashValidation = validateTxHash(hash);
      if (!hashValidation.valid) {
        if (options.json) outputJsonError(hashValidation.error!, ExitCode.INVALID_INPUT);
        logger.error(hashValidation.error!);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const spinner = makeSpinner(
        `Fetching transaction ${hash.slice(0, 12)}...`,
        !!options.json,
      ).start();

      try {
        const analysis = await analyzeTransaction({ horizonUrl: options.horizon, hash });

        spinner.succeed(
          `Transaction analysis complete — ${analysis.transaction.operationCount} operation(s).`,
        );

        // ── Human-readable output ─────────────────────────────────────────────
        let text = `\n${chalk.bold.green('=== Transaction Analysis Report ===')}\n\n`;

        const statusColor = analysis.transaction.successful
          ? chalk.green('SUCCESSFUL')
          : chalk.red('FAILED');

        const headerRows: string[][] = [
          ['Property', 'Value'],
          ['Transaction Hash', analysis.transaction.hash],
          ['Source Account', analysis.transaction.sourceAccount],
          [
            'Ledger Sequence',
            analysis.transaction.ledger !== null ? String(analysis.transaction.ledger) : 'Unknown',
          ],
          ['Status', statusColor],
          ['Fee Charged', `${analysis.transaction.feeCharged} stroops`],
          ['Memo Type', analysis.transaction.memoType],
          ['Memo Value', analysis.transaction.memoValue || '(none)'],
          ['Operation Count', String(analysis.transaction.operationCount)],
        ];
        text += formatTable(headerRows);

        if (analysis.operations.length > 0) {
          text += `\n${chalk.bold.cyan(`--- Operations (${analysis.operations.length}) ---`)}\n`;
          const opRows: string[][] = [['#', 'Type', 'Description']];
          for (const op of analysis.operations) {
            const opType = op.supported ? op.type : chalk.yellow(`${op.type} (unsupported)`);
            opRows.push([String(op.index + 1), opType, op.description]);
          }
          text += formatTable(opRows);
        }

        if (analysis.assetSummary.movements.length > 0) {
          text += `\n${chalk.bold.cyan('--- Asset Movement Summary ---')}\n`;
          const movementRows: string[][] = [['Type', 'Details']];
          for (const m of analysis.assetSummary.movements) {
            const typeLabel = movementTypeLabel(m.type);
            movementRows.push([typeLabel, m.description]);
          }
          text += formatTable(movementRows);
        }

        if (analysis.operations.some((op: any) => !op.supported)) {
          const unsupportedCount = analysis.operations.filter((op: any) => !op.supported).length;
          text += chalk.yellow(
            `\n⚠ ${unsupportedCount} operation(s) are not supported by the analyzer.\n`,
          );
        }

        writeResult(analysis, options, text);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        spinner.fail(message);
        if (options.json) outputJsonError(message, exitCodeForError(err));
        logger.error(message);
        process.exit(exitCodeForError(err));
      }
    },
  );

// ---------------------------------------------------------------------------
// 14. Sponsorship and liquidity pool inspectors
// ---------------------------------------------------------------------------
program
  .command('sponsorship <accountId>')
  .description('Audit current sponsorship counters and sponsored account entries')
  .option('-h, --horizon <url>', 'Horizon server endpoint', 'https://horizon-testnet.stellar.org')
  .option('-j, --json', 'Output raw JSON')
  .option('-o, --output <path>', 'Save output to file')
  .action(
    async (accountId: string, options: { horizon: string; json?: boolean; output?: string }) => {
      if (options.json) logger.setJsonMode(true);
      const spinner = makeSpinner(`Auditing sponsorship for ${accountId}`, !!options.json).start();
      try {
        const report = await inspectSponsorship(options.horizon, accountId);
        spinner.succeed(`Sponsorship audit complete.`);
        writeResult(report, options, formatSponsorshipReport(report));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        spinner.fail(message);
        if (options.json) outputJsonError(message, exitCodeForError(err));
        logger.error(message);
        process.exit(exitCodeForError(err));
      }
    },
  );

program
  .command('liquidity-pool <poolId>')
  .description('Inspect a Horizon liquidity pool and optional recent activity')
  .option('-h, --horizon <url>', 'Horizon server endpoint', 'https://horizon-testnet.stellar.org')
  .option('--activity', 'Inspect recent pool trades, operations, and transactions')
  .option('-l, --limit <number>', 'Recent activity records per collection', '20')
  .option('-j, --json', 'Output raw JSON')
  .option('-o, --output <path>', 'Save output to file')
  .action(
    async (
      poolId: string,
      options: {
        horizon: string;
        activity?: boolean;
        limit: string;
        json?: boolean;
        output?: string;
      },
    ) => {
      if (options.json) logger.setJsonMode(true);
      const spinner = makeSpinner(`Inspecting liquidity pool ${poolId}`, !!options.json).start();
      try {
        const report = await inspectLiquidityPool(
          options.horizon,
          poolId,
          !!options.activity,
          Number.parseInt(options.limit, 10),
        );
        spinner.succeed(`Liquidity pool inspection complete.`);
        writeResult(report, options, formatLiquidityPoolReport(report));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        spinner.fail(message);
        if (options.json) outputJsonError(message, exitCodeForError(err));
        logger.error(message);
        process.exit(exitCodeForError(err));
      }
    },
  );

// ---------------------------------------------------------------------------
// ISSUE-050: Batch Inspection Command
// ---------------------------------------------------------------------------
program
  .command('batch')
  .description(
    'Run parallel read-only inspections on multiple accounts, contracts, transactions, or endpoints',
  )
  .option(
    '-f, --file <path>',
    'Path to a targets file (one "type id [label]" per line, # for comments)',
  )
  .option(
    '-t, --targets <items>',
    'Inline targets as JSON array: \'[{"type":"account","id":"G..."}]\'',
  )
  .option('-h, --horizon <url>', 'Horizon URL for account inspections', 'https://horizon-testnet.stellar.org')
  .option('-r, --rpc <url>', 'Soroban RPC URL for contract/soroban-tx inspections', 'https://soroban-testnet.stellar.org')
  .option('-c, --concurrency <n>', 'Maximum parallel inspections (default: 5)', '5')
  .option('-j, --json', 'Output raw JSON')
  .option('-o, --output <path>', 'Save output to file')
  .option('-v, --verbose', 'Verbose mode')
  .action(
    async (options: {
      file?: string;
      targets?: string;
      horizon: string;
      rpc: string;
      concurrency: string;
      json?: boolean;
      output?: string;
      verbose?: boolean;
    }) => {
      if (options.verbose) logger.setLevel('debug');
      if (options.json) logger.setJsonMode(true);

      const { runBatchInspection, parseBatchTargets } = await import(
        '../services/batch-inspector'
      );

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let targets: any[] = [];

      if (options.file) {
        const fs2 = await import('fs');
        if (!fs2.existsSync(options.file)) {
          const msg = `Targets file not found: ${options.file}`;
          if (options.json) outputJsonError(msg, ExitCode.INVALID_INPUT);
          logger.error(msg);
          process.exit(ExitCode.INVALID_INPUT);
        }
        const raw = fs2.readFileSync(options.file, 'utf8');
        const parsed = parseBatchTargets(raw);
        if (parsed.errors.length > 0) {
          const msg = `Targets file parse errors:\n${parsed.errors.join('\n')}`;
          if (options.json) outputJsonError(msg, ExitCode.INVALID_INPUT);
          logger.error(msg);
          process.exit(ExitCode.INVALID_INPUT);
        }
        targets = parsed.targets;
      } else if (options.targets) {
        try {
          targets = JSON.parse(options.targets);
        } catch {
          const msg = 'Could not parse --targets JSON. Expected an array of {type, id, label?} objects.';
          if (options.json) outputJsonError(msg, ExitCode.INVALID_INPUT);
          logger.error(msg);
          process.exit(ExitCode.INVALID_INPUT);
        }
      } else {
        const msg = 'Provide targets via --file or --targets.';
        if (options.json) outputJsonError(msg, ExitCode.INVALID_INPUT);
        logger.error(msg);
        process.exit(ExitCode.INVALID_INPUT);
      }

      if ((targets as unknown[]).length === 0) {
        const msg = 'No targets to inspect.';
        if (options.json) outputJsonError(msg, ExitCode.INVALID_INPUT);
        logger.error(msg);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const concurrency = Math.max(1, parseInt(options.concurrency, 10) || 5);
      const spinner = makeSpinner(
        `Running batch inspection on ${(targets as unknown[]).length} targets (concurrency: ${concurrency})...`,
        !!options.json,
      ).start();

      const result = await runBatchInspection(targets as Parameters<typeof runBatchInspection>[0], {
        horizonUrl: options.horizon,
        rpcUrl: options.rpc,
        concurrency,
      });

      if (result.failed > 0) {
        spinner.fail(
          `Batch complete: ${result.succeeded}/${result.totalTargets} succeeded, ${result.failed} failed (${result.totalDurationMs}ms)`,
        );
      } else {
        spinner.succeed(
          `Batch complete: ${result.succeeded}/${result.totalTargets} succeeded (${result.totalDurationMs}ms)`,
        );
      }

      let text = `\n${chalk.bold.green('=== Batch Inspection Report ===')}\n\n`;
      const summaryRows = [
        ['Metric', 'Value'],
        ['Total Targets', String(result.totalTargets)],
        ['Succeeded', chalk.green(String(result.succeeded))],
        ['Failed', result.failed > 0 ? chalk.red(String(result.failed)) : '0'],
        ['Total Duration', `${result.totalDurationMs}ms`],
      ];
      text += formatTable(summaryRows);

      text += `\n${chalk.bold.cyan('--- Results ---')}\n`;
      const resultRows = [['#', 'Type', 'Label', 'Status', 'Duration', 'Detail']];
      for (const [i, r] of result.results.entries()) {
        const status = r.ok ? chalk.green('✓ OK') : chalk.red('✗ FAILED');
        const detail = r.ok ? '' : (r.error ?? 'unknown error').slice(0, 60);
        resultRows.push([
          String(i + 1),
          r.type,
          r.label.slice(0, 40),
          status,
          `${r.durationMs}ms`,
          detail,
        ]);
      }
      text += formatTable(resultRows);

      if (result.failed > 0) {
        text += `\n${chalk.bold.yellow('--- Failed Targets ---')}\n`;
        for (const r of result.results.filter((r) => !r.ok)) {
          text += `${chalk.red('✗')} [${r.type}] ${r.label}\n  ${chalk.gray(r.error ?? 'unknown error')}\n`;
        }
        writeResult(result, options, text);
        process.exit(ExitCode.INVALID_INPUT);
      }

      writeResult(result, options, text);
    },
  );

// ---------------------------------------------------------------------------
// ISSUE-051: Soroban Transaction Simulation Analysis Command
// ---------------------------------------------------------------------------
program
  .command('simulate-tx <envelopeXdr>')
  .description(
    'Simulate a Soroban transaction envelope via RPC without broadcasting it; display resource and auth diagnostics',
  )
  .option('-r, --rpc <url>', 'Soroban RPC endpoint', 'https://soroban-testnet.stellar.org')
  .option('-j, --json', 'Output raw JSON')
  .option('-o, --output <path>', 'Save output to file')
  .option('-v, --verbose', 'Verbose mode')
  .action(
    async (
      envelopeXdr: string,
      options: { rpc: string; json?: boolean; output?: string; verbose?: boolean },
    ) => {
      if (options.verbose) logger.setLevel('debug');
      if (options.json) logger.setJsonMode(true);

      const { simulateSorobanTransaction, validateEnvelopeXdr } = await import(
        '../services/soroban-simulate'
      );

      const xdrValidation = validateEnvelopeXdr(envelopeXdr);
      if (!xdrValidation.valid) {
        if (options.json) outputJsonError(xdrValidation.error!, ExitCode.INVALID_INPUT);
        logger.error(xdrValidation.error!);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const rpcValidation = validateSorobanUrl(options.rpc);
      if (!rpcValidation.valid) {
        if (options.json) outputJsonError(rpcValidation.error!, ExitCode.INVALID_INPUT);
        logger.error(rpcValidation.error!);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const spinner = makeSpinner(
        `Simulating transaction via ${options.rpc}...`,
        !!options.json,
      ).start();

      const result = await simulateSorobanTransaction({
        rpcUrl: options.rpc,
        envelopeXdr,
      });

      if (result.status === 'error' || result.status === 'unknown') {
        spinner.fail(`Simulation failed: ${result.error ?? 'unknown error'}`);
      } else {
        spinner.succeed('Simulation complete.');
      }

      let text = `\n${chalk.bold.green('=== Soroban Transaction Simulation Analysis ===')}\n\n`;
      const statusColor =
        result.status === 'success'
          ? chalk.green(result.status.toUpperCase())
          : chalk.red(result.status.toUpperCase());

      const overviewRows = [
        ['Property', 'Value'],
        ['RPC Endpoint', result.rpcUrl],
        ['Simulation Status', statusColor],
        ['Latency', `${result.latencyMs}ms`],
        ['Latest Ledger', result.latestLedger !== undefined ? String(result.latestLedger) : 'N/A'],
      ];
      text += formatTable(overviewRows);

      if (result.error) {
        text += `\n${chalk.red('⚠ Error:')} ${result.error}\n`;
      }

      if (result.resources) {
        text += `\n${chalk.bold.cyan('--- Recommended Resources & Fees ---')}\n`;
        const resRows = [
          ['Property', 'Value'],
          ['Minimum Resource Fee', `${result.resources.minResourceFee} stroops`],
        ];
        if (result.resources.transactionDataXdr) {
          resRows.push(['Transaction Data XDR', result.resources.transactionDataXdr.slice(0, 60) + '...']);
        }
        if (result.resources.restorePreamble) {
          resRows.push(['Restore Preamble Fee', `${result.resources.restorePreamble.minResourceFee} stroops`]);
        }
        text += formatTable(resRows);
      }

      if (result.operationResults.length > 0) {
        text += `\n${chalk.bold.cyan(`--- Operation Results (${result.operationResults.length}) ---`)}\n`;
        for (const [i, op] of result.operationResults.entries()) {
          text += `\n${chalk.yellow(`Operation #${i + 1}`)}\n`;
          const opRows: string[][] = [['Field', 'Value']];
          opRows.push(['Auth Entries Required', String(op.auth.length)]);
          if (op.returnValueXdr) opRows.push(['Return Value XDR', op.returnValueXdr.slice(0, 60) + (op.returnValueXdr.length > 60 ? '...' : '')]);
          text += formatTable(opRows);
          if (op.auth.length > 0) {
            text += chalk.gray(`  Authorization entries:\n`);
            for (const [ai, a] of op.auth.entries()) {
              text += chalk.gray(`    [${ai + 1}] ${a.slice(0, 80)}${a.length > 80 ? '...' : ''}\n`);
            }
          }
        }
      }

      if (result.events.length > 0) {
        text += `\n${chalk.bold.cyan(`--- Events (${result.events.length}) ---`)}\n`;
        for (const [i, ev] of result.events.entries()) {
          text += `${chalk.yellow(`#${i + 1}`)} [${ev.type}]`;
          if (ev.contractId) text += ` ${chalk.gray(ev.contractId)}`;
          text += '\n';
          if (ev.topics.length > 0) {
            const evRows = [['Field', 'Value'], ['Topics', ev.topics.join(', ')]];
            if (ev.value) evRows.push(['Value', ev.value]);
            text += formatTable(evRows);
          }
        }
      } else {
        text += `\n${chalk.gray('No events emitted during simulation.')}\n`;
      }

      if (result.stateChanges.length > 0) {
        text += `\n${chalk.bold.cyan(`--- State Changes (${result.stateChanges.length}) ---`)}\n`;
        const scRows = [['#', 'Type', 'Key (truncated)']];
        for (const [i, sc] of result.stateChanges.entries()) {
          scRows.push([String(i + 1), sc.type, sc.key.slice(0, 50)]);
        }
        text += formatTable(scRows);
      }

      if (result.warnings.length > 0) {
        text += `\n`;
        for (const w of result.warnings) {
          text += `${chalk.yellow('⚠')} ${w}\n`;
        }
      }

      writeResult(result, options, text);
      if (result.status === 'error' || result.status === 'unknown') process.exit(ExitCode.INVALID_INPUT);
    },
  );

// ---------------------------------------------------------------------------
// ISSUE-052: Cross-Endpoint Network Consistency Audit Command
// ---------------------------------------------------------------------------
program
  .command('consistency-audit')
  .description(
    'Compare Horizon and Soroban RPC endpoints for network passphrase, protocol, and ledger consistency',
  )
  .option(
    '-H, --horizon <urls>',
    'Comma-separated Horizon endpoint URLs',
  )
  .option(
    '-r, --rpc <urls>',
    'Comma-separated Soroban RPC endpoint URLs',
  )
  .option('--lag-threshold <n>', 'Ledger lag threshold before flagging a warning (default: 3)', '3')
  .option('--timeout <ms>', 'Request timeout in milliseconds (default: 15000)', '15000')
  .option('-j, --json', 'Output raw JSON')
  .option('-o, --output <path>', 'Save output to file')
  .option('-v, --verbose', 'Verbose mode')
  .action(
    async (options: {
      horizon?: string;
      rpc?: string;
      lagThreshold: string;
      timeout: string;
      json?: boolean;
      output?: string;
      verbose?: boolean;
    }) => {
      if (options.verbose) logger.setLevel('debug');
      if (options.json) logger.setJsonMode(true);

      const { auditNetworkConsistency } = await import('../services/consistency-audit');

      const horizonUrls = options.horizon
        ? options.horizon.split(',').map((u) => u.trim()).filter(Boolean)
        : [];
      const rpcUrls = options.rpc
        ? options.rpc.split(',').map((u) => u.trim()).filter(Boolean)
        : [];

      if (horizonUrls.length + rpcUrls.length < 1) {
        const msg = 'Provide at least one endpoint via --horizon or --rpc.';
        if (options.json) outputJsonError(msg, ExitCode.INVALID_INPUT);
        logger.error(msg);
        process.exit(ExitCode.INVALID_INPUT);
      }

      if (horizonUrls.length + rpcUrls.length < 2) {
        const msg = 'Provide at least two endpoints total to perform a consistency comparison.';
        if (options.json) outputJsonError(msg, ExitCode.INVALID_INPUT);
        logger.error(msg);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const lagThreshold = parseInt(options.lagThreshold, 10) || 3;
      const timeoutMs = parseInt(options.timeout, 10) || 15_000;

      const total = horizonUrls.length + rpcUrls.length;
      const spinner = makeSpinner(
        `Auditing ${total} endpoint${total > 1 ? 's' : ''} for network consistency...`,
        !!options.json,
      ).start();

      const result = await auditNetworkConsistency({
        horizonUrls,
        rpcUrls,
        lagWarningThreshold: lagThreshold,
        timeoutMs,
      });

      if (result.consistent) {
        spinner.succeed('Consistency audit complete — all endpoints consistent.');
      } else {
        spinner.fail('Consistency audit complete — inconsistencies detected.');
      }

      const consistencyLabel = result.consistent
        ? chalk.green('✓ CONSISTENT')
        : chalk.red('✗ INCONSISTENT');

      let text = `\n${chalk.bold.green('=== Cross-Endpoint Network Consistency Audit ===')}\n\n`;
      const overviewRows = [
        ['Property', 'Value'],
        ['Overall Result', consistencyLabel],
        ['Endpoints Checked', String(result.endpoints.length)],
        ['Audited At', result.auditedAt],
        ['Max Ledger Lag', result.maxLedgerLag !== undefined ? String(result.maxLedgerLag) : 'N/A'],
      ];
      text += formatTable(overviewRows);

      text += `\n${chalk.bold.cyan('--- Endpoint Snapshots ---')}\n`;
      const epRows = [['URL', 'Type', 'Status', 'Latency', 'Network', 'Protocol', 'Ledger']];
      for (const ep of result.endpoints) {
        const status = ep.reachable ? chalk.green('ONLINE') : chalk.red('OFFLINE');
        epRows.push([
          ep.url.length > 45 ? ep.url.slice(0, 42) + '...' : ep.url,
          ep.type,
          status,
          `${ep.latencyMs}ms`,
          ep.networkPassphrase
            ? ep.networkPassphrase.length > 30
              ? ep.networkPassphrase.slice(0, 27) + '...'
              : ep.networkPassphrase
            : 'N/A',
          ep.protocolVersion !== undefined ? String(ep.protocolVersion) : 'N/A',
          ep.latestLedger !== undefined ? String(ep.latestLedger) : 'N/A',
        ]);
      }
      text += formatTable(epRows);

      if (result.findings.length > 0) {
        text += `\n${chalk.bold.cyan('--- Findings ---')}\n`;
        for (const f of result.findings) {
          const icon =
            f.severity === 'critical'
              ? chalk.red('✗')
              : f.severity === 'warning'
              ? chalk.yellow('⚠')
              : chalk.blue('ℹ');
          text += `${icon} [${f.severity.toUpperCase()}] ${f.field}: ${f.message}\n`;
          for (const [url, value] of Object.entries(f.values)) {
            text += `    ${chalk.gray(url)}: ${value}\n`;
          }
        }
      } else {
        text += `\n${chalk.green('No findings — all checked fields are consistent.')}\n`;
      }

      writeResult(result, options, text);
      if (!result.consistent) process.exit(ExitCode.INVALID_INPUT);
    },
  );

// ---------------------------------------------------------------------------
// ISSUE-053: Soroban Contract Storage TTL Audit Command
// ---------------------------------------------------------------------------
program
  .command('ttl-audit <contractId>')
  .description(
    'Audit Soroban contract instance, code, and data entry TTLs; flag entries expiring soon or already expired',
  )
  .option('-r, --rpc <url>', 'Soroban RPC endpoint', 'https://soroban-testnet.stellar.org')
  .option(
    '--keys <xdrKeys>',
    'Comma-separated base64 ledger key XDRs for additional contract-data entries',
  )
  .option(
    '--ttl-warning-ledgers <n>',
    'Ledgers-remaining threshold for "expiring soon" warnings (default: 17280)',
    '17280',
  )
  .option('-j, --json', 'Output raw JSON')
  .option('-o, --output <path>', 'Save output to file')
  .option('-v, --verbose', 'Verbose mode')
  .action(
    async (
      contractId: string,
      options: {
        rpc: string;
        keys?: string;
        ttlWarningLedgers: string;
        json?: boolean;
        output?: string;
        verbose?: boolean;
      },
    ) => {
      if (options.verbose) logger.setLevel('debug');
      if (options.json) logger.setJsonMode(true);

      const { auditContractStorageTtl } = await import('../services/storage-ttl-audit');

      const rpcValidation = validateSorobanUrl(options.rpc);
      if (!rpcValidation.valid) {
        if (options.json) outputJsonError(rpcValidation.error!, ExitCode.INVALID_INPUT);
        logger.error(rpcValidation.error!);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const ttlWarningLedgers = parseInt(options.ttlWarningLedgers, 10) || 17280;
      const additionalKeys = options.keys
        ? options.keys.split(',').map((k) => k.trim()).filter(Boolean)
        : [];

      const spinner = makeSpinner(
        `Auditing storage TTLs for contract ${contractId}...`,
        !!options.json,
      ).start();

      let result;
      try {
        result = await auditContractStorageTtl({
          rpcUrl: options.rpc,
          contractId,
          additionalKeys: additionalKeys.length > 0 ? additionalKeys : undefined,
          ttlWarningLedgers,
        });
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        spinner.fail(message);
        if (options.json) outputJsonError(message, exitCodeForError(err));
        logger.error(message);
        process.exit(exitCodeForError(err));
      }

      if (result.attentionRequired.length > 0) {
        spinner.fail(
          `TTL audit complete — ${result.attentionRequired.length} entr${result.attentionRequired.length === 1 ? 'y requires' : 'ies require'} attention.`,
        );
      } else {
        spinner.succeed('TTL audit complete — all entries healthy.');
      }

      let text = `\n${chalk.bold.green('=== Soroban Contract Storage TTL Audit ===')}\n\n`;
      const overviewRows = [
        ['Property', 'Value'],
        ['Contract ID', result.contractId],
        ['RPC Endpoint', result.rpcUrl],
        ['Current Ledger', result.currentLedger !== undefined ? String(result.currentLedger) : 'Unknown'],
        ['WASM Hash', result.wasmHash ?? 'N/A'],
        ['Entries Audited', String(result.entries.length)],
        ['Requiring Attention', result.attentionRequired.length > 0
          ? chalk.red(String(result.attentionRequired.length))
          : chalk.green('0')],
      ];
      text += formatTable(overviewRows);

      text += `\n${chalk.bold.cyan('--- Entry TTL Details ---')}\n`;
      const entryRows = [['Type', 'Label', 'Found', 'Live Until', 'Remaining', 'Status']];
      for (const entry of result.entries) {
        const foundStr = entry.found ? chalk.green('YES') : chalk.red('NO');
        const statusStr =
          entry.status === 'healthy'
            ? chalk.green('HEALTHY')
            : entry.status === 'expiring-soon'
            ? chalk.yellow('EXPIRING SOON')
            : entry.status === 'expired'
            ? chalk.red('EXPIRED')
            : chalk.gray('UNKNOWN');
        entryRows.push([
          entry.type,
          entry.label.slice(0, 38),
          foundStr,
          entry.liveUntilLedger !== undefined ? String(entry.liveUntilLedger) : 'N/A',
          entry.remainingLedgers !== undefined ? String(entry.remainingLedgers) : 'N/A',
          statusStr,
        ]);
      }
      text += formatTable(entryRows);

      if (result.warnings.length > 0) {
        text += '\n';
        for (const w of result.warnings) {
          text += `${chalk.yellow('⚠')} ${w}\n`;
        }
      }

      writeResult(result, options, text);
      if (result.attentionRequired.length > 0) process.exit(ExitCode.INVALID_INPUT);
    },
  );

// ---------------------------------------------------------------------------
// ISSUE-060: Asset Issuer Authorization and Trustline Risk Audit
// ---------------------------------------------------------------------------
program
  .command('issuer-auth-audit <asset>')
  .description(
    'Audit issuer account authorization flags and trustline risk for a Stellar asset (format: CODE:ISSUER)',
  )
  .option('-h, --horizon <url>', 'Horizon server endpoint', 'https://horizon-testnet.stellar.org')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .option('-v, --verbose', 'Verbose mode')
  .action(
    async (
      assetArg: string,
      options: { horizon: string; json?: boolean; output?: string; verbose?: boolean },
    ) => {
      if (options.verbose) logger.setLevel('debug');
      if (options.json) logger.setJsonMode(true);

      const { asset, error: assetError } = parseAsset(assetArg);
      if (!asset || assetError) {
        if (options.json) outputJsonError(assetError ?? 'Invalid asset format', ExitCode.INVALID_INPUT);
        logger.error(assetError ?? 'Invalid asset format');
        process.exit(ExitCode.INVALID_INPUT);
      }

      if (asset.type === 'native') {
        if (options.json) outputJsonError('XLM has no issuer; use a CODE:ISSUER asset.', ExitCode.INVALID_INPUT);
        logger.error('XLM has no issuer; use a CODE:ISSUER asset.');
        process.exit(ExitCode.INVALID_INPUT);
      }

      const spinner = makeSpinner(
        `Auditing issuer authorization for ${assetArg}...`,
        !!options.json,
      ).start();

      const result = await auditIssuerAuthorization(options.horizon, asset);
      if (!result) {
        spinner.fail('Issuer authorization audit failed.');
        if (options.json) outputJsonError('Issuer authorization audit failed.', ExitCode.INVALID_INPUT);
        process.exit(ExitCode.INVALID_INPUT);
      }

      spinner.succeed('Issuer authorization audit complete.');
      const text = formatIssuerAuthAuditReport(result);
      writeResult(result, options, text);
    },
  );

// ---------------------------------------------------------------------------
// ISSUE-332: Asset Authorization Flag Transition Inspector
// ---------------------------------------------------------------------------
program
  .command('auth-flag-transitions <issuer>')
  .description(
    'Explain an issuer account authorization flags and, with --previous, the transitions between two account snapshots (format: G... issuer account ID)',
  )
  .option('-h, --horizon <url>', 'Horizon server endpoint', 'https://horizon-testnet.stellar.org')
  .option('-f, --file <path>', 'Saved Horizon account response to inspect instead of querying Horizon')
  .option('-p, --previous <path>', 'Saved earlier Horizon account response to compare against')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .option('-v, --verbose', 'Verbose mode')
  .action(
    async (
      issuer: string,
      options: {
        horizon: string;
        file?: string;
        previous?: string;
        json?: boolean;
        output?: string;
        verbose?: boolean;
      },
    ) => {
      if (options.verbose) logger.setLevel('debug');
      if (options.json) logger.setJsonMode(true);

      const fail = (message: string): never => {
        if (options.json) outputJsonError(message, ExitCode.INVALID_INPUT);
        logger.error(message);
        process.exit(ExitCode.INVALID_INPUT);
      };

      if (!isValidIssuerId(issuer)) {
        fail(`Invalid issuer account ID: ${issuer}`);
      }

      const readSaved = (path: string, label: string): unknown => {
        if (!fs.existsSync(path)) fail(`${label} file not found: ${path}`);
        try {
          return JSON.parse(fs.readFileSync(path, 'utf8')) as unknown;
        } catch {
          return fail(`${label} file is not valid JSON: ${path}`);
        }
      };

      const spinner = makeSpinner(`Inspecting authorization flags for ${issuer}...`, !!options.json).start();

      let current: unknown;
      let currentError: string | undefined;
      if (options.file) {
        current = readSaved(options.file, 'Current account response');
      } else {
        try {
          current = await fetchIssuerAccountResponse(options.horizon, issuer);
        } catch (err: unknown) {
          currentError = err instanceof Error ? err.message : String(err);
          current = null;
        }
      }
      const previous = options.previous ? readSaved(options.previous, 'Previous account response') : undefined;

      const report = buildIssuerAuthFlagReport({
        issuer,
        source: options.file ? 'file' : 'horizon',
        horizonUrl: options.file ? null : options.horizon,
        current,
        previous,
        currentError,
      });

      spinner.succeed('Authorization flag inspection complete.');
      const text = formatIssuerAuthFlagTransitionReport(report);
      writeResult(report, options, text);
    },
  );

// ---------------------------------------------------------------------------
// ISSUE-331: Account Sequence Ledger Reference Inspector
// ---------------------------------------------------------------------------
program
  .command('sequence-snapshot <accountId>')
  .description(
    'Explain an account sequence number and its Horizon ledger reference and, with --previous, compare two account snapshots (format: G... account ID)',
  )
  .option('-h, --horizon <url>', 'Horizon server endpoint', 'https://horizon-testnet.stellar.org')
  .option('-f, --file <path>', 'Saved Horizon account response to inspect instead of querying Horizon')
  .option('-p, --previous <path>', 'Saved earlier Horizon account response to compare against')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .option('-v, --verbose', 'Verbose mode')
  .action(
    async (
      accountId: string,
      options: {
        horizon: string;
        file?: string;
        previous?: string;
        json?: boolean;
        output?: string;
        verbose?: boolean;
      },
    ) => {
      if (options.verbose) logger.setLevel('debug');
      if (options.json) logger.setJsonMode(true);

      const fail = (message: string): never => {
        if (options.json) outputJsonError(message, ExitCode.INVALID_INPUT);
        logger.error(message);
        process.exit(ExitCode.INVALID_INPUT);
      };

      if (!isValidAccountId(accountId)) {
        fail(`Invalid account ID: ${accountId}`);
      }

      const readSaved = (path: string, label: string): unknown => {
        if (!fs.existsSync(path)) fail(`${label} file not found: ${path}`);
        try {
          return JSON.parse(fs.readFileSync(path, 'utf8')) as unknown;
        } catch {
          return fail(`${label} file is not valid JSON: ${path}`);
        }
      };

      const spinner = makeSpinner(`Inspecting sequence snapshot for ${accountId}...`, !!options.json).start();

      let current: unknown;
      let currentError: string | undefined;
      if (options.file) {
        current = readSaved(options.file, 'Current account response');
      } else {
        try {
          current = await fetchAccountSequenceResponse(options.horizon, accountId);
        } catch (err: unknown) {
          currentError = err instanceof Error ? err.message : String(err);
          current = null;
        }
      }
      const previous = options.previous ? readSaved(options.previous, 'Previous account response') : undefined;

      const report = buildSequenceSnapshotReport({
        accountId,
        source: options.file ? 'file' : 'horizon',
        horizonUrl: options.file ? null : options.horizon,
        current,
        previous,
        currentError,
      });

      spinner.succeed('Sequence snapshot inspection complete.');
      const text = formatSequenceSnapshotReport(report);
      writeResult(report, options, text);
    },
  );

// ---------------------------------------------------------------------------
// ISSUE-330: Account Signer Key Type and Weight Inspector
// ---------------------------------------------------------------------------
program
  .command('signer-keys <accountId>')
  .description(
    "List an account's signers with classified key types (Ed25519, pre-auth hash, hash-X, signed payload), encoded keys, and weights (format: G... account ID)",
  )
  .option('-h, --horizon <url>', 'Horizon server endpoint', 'https://horizon-testnet.stellar.org')
  .option('-f, --file <path>', 'Saved Horizon account response to inspect instead of querying Horizon')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .option('-v, --verbose', 'Verbose mode')
  .action(
    async (
      accountId: string,
      options: {
        horizon: string;
        file?: string;
        json?: boolean;
        output?: string;
        verbose?: boolean;
      },
    ) => {
      if (options.verbose) logger.setLevel('debug');
      if (options.json) logger.setJsonMode(true);

      const fail = (message: string): never => {
        if (options.json) outputJsonError(message, ExitCode.INVALID_INPUT);
        logger.error(message);
        process.exit(ExitCode.INVALID_INPUT);
      };

      if (!isValidSignerAccountId(accountId)) {
        fail(`Invalid account ID: ${accountId}`);
      }

      const spinner = makeSpinner(`Inspecting signers for ${accountId}...`, !!options.json).start();

      let current: unknown;
      let currentError: string | undefined;
      if (options.file) {
        if (!fs.existsSync(options.file)) fail(`Account response file not found: ${options.file}`);
        try {
          current = JSON.parse(fs.readFileSync(options.file, 'utf8')) as unknown;
        } catch {
          return fail(`Account response file is not valid JSON: ${options.file}`);
        }
      } else {
        try {
          current = await fetchAccountSignerResponse(options.horizon, accountId);
        } catch (err: unknown) {
          currentError = err instanceof Error ? err.message : String(err);
          current = null;
        }
      }

      const report = buildSignerInspectionReport({
        accountId,
        source: options.file ? 'file' : 'horizon',
        horizonUrl: options.file ? null : options.horizon,
        current,
        currentError,
      });

      spinner.succeed('Signer inspection complete.');
      const text = formatSignerInspectionReport(report);
      writeResult(report, options, text);
    },
  );

// ---------------------------------------------------------------------------
// ISSUE-061: Account Sequence and Transaction Readiness Audit
// ---------------------------------------------------------------------------
program
  .command('sequence-audit <accountId>')
  .description(
    'Audit an account sequence number and optionally check a transaction envelope for readiness',
  )
  .option('-h, --horizon <url>', 'Horizon server endpoint', 'https://horizon-testnet.stellar.org')
  .option('-x, --xdr <base64>', 'Base64-encoded transaction envelope XDR to check')
  .option('-n, --network <passphrase>', 'Network passphrase or alias (public|testnet|futurenet)')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .option('-v, --verbose', 'Verbose mode')
  .action(
    async (
      accountId: string,
      options: {
        horizon: string;
        xdr?: string;
        network?: string;
        json?: boolean;
        output?: string;
        verbose?: boolean;
      },
    ) => {
      if (options.verbose) logger.setLevel('debug');
      if (options.json) logger.setJsonMode(true);

      const spinner = makeSpinner(
        `Auditing sequence for account ${accountId.slice(0, 8)}...`,
        !!options.json,
      ).start();

      const result = await auditAccountSequence(
        options.horizon,
        accountId,
        options.xdr,
        options.network,
      );

      if (!result) {
        spinner.fail('Sequence audit failed.');
        if (options.json) outputJsonError('Sequence audit failed.', ExitCode.INVALID_INPUT);
        process.exit(ExitCode.INVALID_INPUT);
      }

      spinner.succeed('Sequence audit complete.');
      const text = formatSequenceAuditReport(result);
      writeResult(result, options, text);

      const failed = result.checks.some((c) => c.status === 'fail');
      if (failed) reportFindings('error');
    },
  );

// ---------------------------------------------------------------------------
// ISSUE-062: Ledger Close Time and Sequence Gap Analysis
// ---------------------------------------------------------------------------
program
  .command('ledger-gap-analysis <from> <to>')
  .description(
    'Analyze ledger sequence gaps and close-time statistics across a bounded range of ledgers',
  )
  .option('-h, --horizon <url>', 'Horizon server endpoint', 'https://horizon-testnet.stellar.org')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .option('-v, --verbose', 'Verbose mode')
  .action(
    async (
      fromArg: string,
      toArg: string,
      options: { horizon: string; json?: boolean; output?: string; verbose?: boolean },
    ) => {
      if (options.verbose) logger.setLevel('debug');
      if (options.json) logger.setJsonMode(true);

      const fromSeq = parseInt(fromArg, 10);
      const toSeq = parseInt(toArg, 10);

      if (!Number.isInteger(fromSeq) || fromSeq < 0) {
        if (options.json) outputJsonError('from must be a non-negative integer ledger sequence.', ExitCode.INVALID_INPUT);
        logger.error('from must be a non-negative integer ledger sequence.');
        process.exit(ExitCode.INVALID_INPUT);
      }
      if (!Number.isInteger(toSeq) || toSeq < fromSeq) {
        if (options.json) outputJsonError('to must be an integer >= from.', ExitCode.INVALID_INPUT);
        logger.error('to must be an integer >= from.');
        process.exit(ExitCode.INVALID_INPUT);
      }

      const spinner = makeSpinner(
        `Analyzing ledgers ${fromSeq}–${toSeq}...`,
        !!options.json,
      ).start();

      const result = await analyzeLedgerGaps(options.horizon, fromSeq, toSeq);
      if (!result) {
        spinner.fail('Ledger gap analysis failed.');
        if (options.json) outputJsonError('Ledger gap analysis failed.', ExitCode.INVALID_INPUT);
        process.exit(ExitCode.INVALID_INPUT);
      }

      spinner.succeed('Ledger gap analysis complete.');
      const text = formatLedgerGapReport(result);
      writeResult(result, options, text);

      if (result.sequenceGaps.length > 0) reportFindings('error');
    },
  );

// ---------------------------------------------------------------------------
// ISSUE-063: Asset Metadata and Issuer Consistency Audit
// ---------------------------------------------------------------------------
program
  .command('asset-metadata-audit <asset>')
  .description(
    'Audit on-chain asset metadata and issuer consistency for a Stellar asset (format: CODE:ISSUER)',
  )
  .option('-h, --horizon <url>', 'Horizon server endpoint', 'https://horizon-testnet.stellar.org')
  .option('-m, --metadata <json>', 'Trusted metadata JSON string to compare against on-chain data')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .option('-v, --verbose', 'Verbose mode')
  .action(
    async (
      assetArg: string,
      options: {
        horizon: string;
        metadata?: string;
        json?: boolean;
        output?: string;
        verbose?: boolean;
      },
    ) => {
      if (options.verbose) logger.setLevel('debug');
      if (options.json) logger.setJsonMode(true);

      const { asset, error: assetError } = parseAsset(assetArg);
      if (!asset || assetError) {
        if (options.json) outputJsonError(assetError ?? 'Invalid asset format', ExitCode.INVALID_INPUT);
        logger.error(assetError ?? 'Invalid asset format');
        process.exit(ExitCode.INVALID_INPUT);
      }

      if (asset.type === 'native') {
        if (options.json) outputJsonError('XLM has no issuer metadata to audit. Use a CODE:ISSUER asset.', ExitCode.INVALID_INPUT);
        logger.error('XLM has no issuer metadata to audit. Use a CODE:ISSUER asset.');
        process.exit(ExitCode.INVALID_INPUT);
      }

      let suppliedMetadata: AssetMetadataInput | undefined;
      if (options.metadata) {
        try {
          suppliedMetadata = JSON.parse(options.metadata) as AssetMetadataInput;
        } catch {
          if (options.json) outputJsonError('--metadata value is not valid JSON.', ExitCode.INVALID_INPUT);
          logger.error('--metadata value is not valid JSON.');
          process.exit(ExitCode.INVALID_INPUT);
        }
      }

      const spinner = makeSpinner(
        `Auditing asset metadata for ${assetArg}...`,
        !!options.json,
      ).start();

      const result = await auditAssetMetadata(options.horizon, asset, suppliedMetadata);
      if (!result) {
        spinner.fail('Asset metadata audit failed.');
        if (options.json) outputJsonError('Asset metadata audit failed.', ExitCode.INVALID_INPUT);
        process.exit(ExitCode.INVALID_INPUT);
      }

      spinner.succeed('Asset metadata audit complete.');
      const text = formatAssetMetadataAuditReport(result);
      writeResult(result, options, text);

      if (result.hasInconsistencies) reportFindings('error');
    },
  );

// ---------------------------------------------------------------------------
// ISSUE-213: Stellar Core Prometheus Metrics Inspection and Trend Analysis
// ---------------------------------------------------------------------------
program
  .command('core-metrics <files...>')
  .description(
    'Inspect locally exported Stellar Core Prometheus metrics snapshots and analyze trends',
  )
  .option(
    '--threshold <metric=value>',
    'Flag a metric when its observed value meets or exceeds the given threshold (repeatable)',
    (value: string, previous: string[] = []) => [...previous, value],
    [] as string[],
  )
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .option('-v, --verbose', 'Verbose mode')
  .action(
    async (
      files: string[],
      options: { threshold: string[]; json?: boolean; output?: string; verbose?: boolean },
    ) => {
      if (options.verbose) logger.setLevel('debug');
      if (options.json) logger.setJsonMode(true);

      if (!files || files.length === 0) {
        const message = 'Provide at least one Prometheus metrics snapshot file.';
        if (options.json) outputJsonError(message, ExitCode.INVALID_INPUT);
        logger.error(message);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const thresholds: Record<string, number> = {};
      for (const entry of options.threshold ?? []) {
        const separator = entry.indexOf('=');
        if (separator <= 0) {
          const message = `Invalid --threshold value "${entry}". Expected metric=value.`;
          if (options.json) outputJsonError(message, ExitCode.INVALID_INPUT);
          logger.error(message);
          process.exit(ExitCode.INVALID_INPUT);
        }
        const metric = entry.slice(0, separator).trim();
        const rawValue = entry.slice(separator + 1).trim();
        const numeric = Number(rawValue);
        if (!metric || !Number.isFinite(numeric)) {
          const message = `Invalid --threshold value "${entry}". Expected metric=value with a finite number.`;
          if (options.json) outputJsonError(message, ExitCode.INVALID_INPUT);
          logger.error(message);
          process.exit(ExitCode.INVALID_INPUT);
        }
        thresholds[metric] = numeric;
      }

      const spinner = makeSpinner(
        `Inspecting ${files.length} metrics snapshot${files.length === 1 ? '' : 's'}...`,
        !!options.json,
      ).start();

      try {
        const report = await inspectCoreMetrics({ files, thresholds });
        spinner.succeed('Metrics inspection complete.');
        writeResult(report, options, formatCoreMetricsReport(report));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        spinner.fail(message);
        if (options.json) outputJsonError(message, exitCodeForError(err));
        logger.error(message);
        process.exit(exitCodeForError(err));
      }
    },
  );

// ---------------------------------------------------------------------------
// ISSUE-214: Stellar Core Metrics Export Validation and Schema Consistency Audit
// ---------------------------------------------------------------------------
program
  .command('core-metrics-validate <files...>')
  .description('Validate locally exported Stellar Core Prometheus metrics for structural consistency')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .option('-v, --verbose', 'Verbose mode')
  .action(
    async (
      files: string[],
      options: { json?: boolean; output?: string; verbose?: boolean },
    ) => {
      if (options.verbose) logger.setLevel('debug');
      if (options.json) logger.setJsonMode(true);

      if (!files || files.length === 0) {
        const message = 'Provide at least one Prometheus metrics export file to validate.';
        if (options.json) outputJsonError(message, ExitCode.INVALID_INPUT);
        logger.error(message);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const spinner = makeSpinner(
        `Validating ${files.length} metrics export${files.length === 1 ? '' : 's'}...`,
        !!options.json,
      ).start();

      try {
        const report = await validateCoreMetricsExport({ files });
        spinner.succeed('Metrics validation complete.');
        writeResult(report, options, formatCoreMetricsValidationReport(report));
        if (report.summary.errors > 0) reportFindings('error');
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        spinner.fail(message);
        if (options.json) outputJsonError(message, exitCodeForError(err));
        logger.error(message);
        process.exit(exitCodeForError(err));
      }
    },
  );

// ---------------------------------------------------------------------------
// ISSUE-215: Stellar Core SCP Consensus State Inspection and Diagnostics
// ---------------------------------------------------------------------------
program
  .command('core-scp-state <files...>')
  .description('Inspect locally supplied Stellar Core SCP consensus state diagnostics')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .option('-v, --verbose', 'Verbose mode')
  .action(
    async (
      files: string[],
      options: { json?: boolean; output?: string; verbose?: boolean },
    ) => {
      if (options.verbose) logger.setLevel('debug');
      if (options.json) logger.setJsonMode(true);

      if (!files || files.length === 0) {
        const message = 'Provide at least one SCP diagnostic file.';
        if (options.json) outputJsonError(message, ExitCode.INVALID_INPUT);
        logger.error(message);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const spinner = makeSpinner(
        `Inspecting ${files.length} SCP diagnostic snapshot${files.length === 1 ? '' : 's'}...`,
        !!options.json,
      ).start();

      try {
        const report = await inspectScpState({ files });
        spinner.succeed('SCP state inspection complete.');
        writeResult(report, options, formatScpStateReport(report));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        spinner.fail(message);
        if (options.json) outputJsonError(message, exitCodeForError(err));
        logger.error(message);
        process.exit(exitCodeForError(err));
      }
    },
  );

// ---------------------------------------------------------------------------
// ISSUE-216: Stellar Core Administrative Endpoint Exposure and Security Audit
// ---------------------------------------------------------------------------
program
  .command('core-admin-endpoints <config>')
  .description(
    'Audit Stellar Core configuration for potentially unsafe administrative endpoint exposure',
  )
  .option(
    '--listening <path>',
    'Optional locally supplied listening-interface diagnostic data for comparison',
  )
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .option('-v, --verbose', 'Verbose mode')
  .action(
    async (
      config: string,
      options: { listening?: string; json?: boolean; output?: string; verbose?: boolean },
    ) => {
      if (options.verbose) logger.setLevel('debug');
      if (options.json) logger.setJsonMode(true);

      if (!config) {
        const message = 'Provide a Stellar Core configuration file to audit.';
        if (options.json) outputJsonError(message, ExitCode.INVALID_INPUT);
        logger.error(message);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const spinner = makeSpinner(
        'Auditing Stellar Core administrative endpoint exposure...',
        !!options.json,
      ).start();

      try {
        const report = await auditAdminEndpoints({
          configFile: config,
          listeningFile: options.listening,
        });
        spinner.succeed('Administrative endpoint audit complete.');
        writeResult(report, options, formatAdminEndpointAuditReport(report));
        if (report.summary.highSeverity > 0) reportFindings('error');
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        spinner.fail(message);
        if (options.json) outputJsonError(message, exitCodeForError(err));
        logger.error(message);
        process.exit(exitCodeForError(err));
      }
    },
  );

// ---------------------------------------------------------------------------
// ISSUE-207: Stellar Core Process Runtime and Resource Usage Diagnostics
// ---------------------------------------------------------------------------
program
  .command('core-process-diagnostics <pid>')
  .description('Inspect a running Stellar Core process for CPU, memory, uptime, threads, and FD usage')
  .option('--name <name>', 'Expected executable name (e.g. stellar-core) used to confirm identity')
  .option('--history <path>', 'Optional prior observation JSON to detect unexpected termination and trends')
  .option('--cpu-warning <pct>', 'CPU utilization percentage that triggers a warning', '70')
  .option('--cpu-critical <pct>', 'CPU utilization percentage that triggers a critical finding', '90')
  .option('--mem-warning <mb>', 'RSS in MiB that triggers a warning', '2048')
  .option('--mem-critical <mb>', 'RSS in MiB that triggers a critical finding', '4096')
  .option('--fd-warning <n>', 'Open file descriptor count that triggers a warning', '1024')
  .option('--fd-critical <n>', 'Open file descriptor count that triggers a critical finding', '4096')
  .option('--cpu-sample-ms <ms>', 'Two-sample CPU window interval in milliseconds (Linux)', '200')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .option('-v, --verbose', 'Verbose mode')
  .action(
    async (pidStr: string, options: Record<string, string> & { json?: boolean; output?: string; verbose?: boolean }) => {
      if (options.verbose) logger.setLevel('debug');
      if (options.json) logger.setJsonMode(true);

      const pid = Number.parseInt(pidStr, 10);
      if (!Number.isInteger(pid) || pid <= 0) {
        const message = `Invalid pid '${pidStr}'. Provide a positive integer process id.`;
        if (options.json) outputJsonError(message, ExitCode.INVALID_INPUT);
        logger.error(message);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const toBytes = (mb: string | undefined): number | undefined => {
        const n = Number(mb);
        return Number.isFinite(n) ? n * 1024 * 1024 : undefined;
      };

      const spinner = makeSpinner(`Inspecting process ${pid}...`, !!options.json).start();
      try {
        const report = auditProcessRuntime({
          pid,
          expectedName: options.name,
          historyPath: options.history,
          cpuSampleMs: options.cpuSampleMs ? Number.parseInt(options.cpuSampleMs, 10) : undefined,
          thresholds: {
            cpuWarningPercent: options.cpuWarning ? Number(options.cpuWarning) : undefined,
            cpuCriticalPercent: options.cpuCritical ? Number(options.cpuCritical) : undefined,
            memoryWarningBytes: toBytes(options.memWarning),
            memoryCriticalBytes: toBytes(options.memCritical),
            fdWarning: options.fdWarning ? Number(options.fdWarning) : undefined,
            fdCritical: options.fdCritical ? Number(options.fdCritical) : undefined,
          },
        });
        spinner.succeed('Process runtime diagnostics complete.');
        writeResult(report, options, formatProcessRuntimeReport(report));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        spinner.fail(message);
        if (options.json) outputJsonError(message, exitCodeForError(err));
        logger.error(message);
        process.exit(exitCodeForError(err));
      }
    },
  );

// ---------------------------------------------------------------------------
// ISSUE-208: Stellar Core Log Inspection and Error Pattern Analysis
// ---------------------------------------------------------------------------
program
  .command('core-log-inspect <files...>')
  .description('Inspect Stellar Core application logs and identify recurring errors and operational patterns')
  .option('--level <level>', 'Filter to events at or above this level (trace|debug|info|warning|error|fatal)')
  .option('--component <name>', 'Case-insensitive component substring filter')
  .option('--since <time>', 'Include only events at or after this time (ISO 8601 or epoch)')
  .option('--until <time>', 'Include only events at or before this time (ISO 8601 or epoch)')
  .option('--search <term>', 'Case-insensitive message substring search')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .option('-v, --verbose', 'Verbose mode')
  .action(
    async (
      files: string[],
      options: {
        level?: string;
        component?: string;
        since?: string;
        until?: string;
        search?: string;
        json?: boolean;
        output?: string;
        verbose?: boolean;
      },
    ) => {
      if (options.verbose) logger.setLevel('debug');
      if (options.json) logger.setJsonMode(true);

      if (!files || files.length === 0) {
        const message = 'Provide at least one Stellar Core log file to inspect.';
        if (options.json) outputJsonError(message, ExitCode.INVALID_INPUT);
        logger.error(message);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const validLevels = ['trace', 'debug', 'info', 'warning', 'error', 'fatal'];
      let minLevel: CoreLogLevel | undefined;
      if (options.level) {
        const normalized = options.level.toLowerCase();
        if (!validLevels.includes(normalized)) {
          const message = `Invalid --level '${options.level}'. Expected one of: ${validLevels.join(', ')}.`;
          if (options.json) outputJsonError(message, ExitCode.INVALID_INPUT);
          logger.error(message);
          process.exit(ExitCode.INVALID_INPUT);
        }
        minLevel = normalized as CoreLogLevel;
      }

      const spinner = makeSpinner(
        `Inspecting ${files.length} log file${files.length === 1 ? '' : 's'}...`,
        !!options.json,
      ).start();
      try {
        const report = inspectCoreLogs({
          files,
          filters: {
            minLevel,
            component: options.component,
            since: options.since,
            until: options.until,
            search: options.search,
          },
        });
        spinner.succeed('Log inspection complete.');
        writeResult(report, options, formatCoreLogInspectionReport(report));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        spinner.fail(message);
        if (options.json) outputJsonError(message, exitCodeForError(err));
        logger.error(message);
        process.exit(exitCodeForError(err));
      }
    },
  );

// ---------------------------------------------------------------------------
// ISSUE-210: Stellar Core Configuration Compatibility and Deprecation Audit
// ---------------------------------------------------------------------------
program
  .command('core-config-compat <config>')
  .description('Audit Stellar Core configuration for deprecated, renamed, or version-incompatible settings')
  .option('--target-version <version>', 'Target Stellar Core version (e.g. 19.4.0)')
  .option('--version-source <path>', 'Local diagnostic file from which to extract the target version')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .option('-v, --verbose', 'Verbose mode')
  .action(
    async (
      config: string,
      options: { targetVersion?: string; versionSource?: string; json?: boolean; output?: string; verbose?: boolean },
    ) => {
      if (options.verbose) logger.setLevel('debug');
      if (options.json) logger.setJsonMode(true);

      if (!config) {
        const message = 'Provide a Stellar Core configuration file to audit.';
        if (options.json) outputJsonError(message, ExitCode.INVALID_INPUT);
        logger.error(message);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const spinner = makeSpinner('Auditing Stellar Core configuration compatibility...', !!options.json).start();
      try {
        const report = auditConfigCompatibility({
          configPath: config,
          targetVersion: options.targetVersion,
          versionSourcePath: options.versionSource,
        });
        spinner.succeed('Configuration compatibility audit complete.');
        writeResult(report, options, formatConfigCompatAuditReport(report));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        spinner.fail(message);
        if (options.json) outputJsonError(message, exitCodeForError(err));
        logger.error(message);
        process.exit(exitCodeForError(err));
      }
    },
  );

// ---------------------------------------------------------------------------
// ISSUE-312: Stellar Core Application Configuration Provenance Report
// ---------------------------------------------------------------------------
program
  .command('core-provenance [configs...]')
  .description(
    'Report where each Stellar Core setting in the supplied configuration inputs originates (files, env-file, --conf arguments)',
  )
  .option('--env-file <path>', 'Dotenv-style KEY=VALUE file to inspect as environment input (the process environment is never read)')
  .option(
    '--cli-arg <arg>',
    'Stellar Core command-line argument; only --conf <file> is inspected (repeatable)',
    (value: string, previous: string[]) => previous.concat(value),
    [] as string[],
  )
  .option('--section <name>', 'Only report settings in this TOML table')
  .option('--key <name>', 'Only report the setting with this name')
  .option('--show-values', 'Display non-sensitive values (secret values are always redacted)')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .option('-v, --verbose', 'Verbose mode')
  .action(
    async (
      configs: string[],
      options: {
        envFile?: string;
        cliArg: string[];
        section?: string;
        key?: string;
        showValues?: boolean;
        json?: boolean;
        output?: string;
        verbose?: boolean;
      },
    ) => {
      if (options.verbose) logger.setLevel('debug');
      if (options.json) logger.setJsonMode(true);

      const spinner = makeSpinner('Building Stellar Core configuration provenance report...', !!options.json).start();
      try {
        const report = buildConfigProvenanceReport({
          configPaths: configs,
          envFilePath: options.envFile,
          cliArgs: options.cliArg,
          section: options.section,
          key: options.key,
          showValues: options.showValues,
        });
        spinner.succeed('Configuration provenance report complete.');
        writeResult(report, options, formatConfigProvenanceReport(report));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        spinner.fail(message);
        if (options.json) outputJsonError(message, exitCodeForError(err));
        logger.error(message);
        process.exit(exitCodeForError(err));
      }
    },
  );

// ---------------------------------------------------------------------------
// ISSUE-211: Stellar Core Validator Identity and Public Key Consistency Audit
// ---------------------------------------------------------------------------
program
  .command('core-validator-identity <files...>')
  .description('Audit Stellar Core validator identities and public key references across configuration files')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .option('-v, --verbose', 'Verbose mode')
  .action(
    async (
      files: string[],
      options: { json?: boolean; output?: string; verbose?: boolean },
    ) => {
      if (options.verbose) logger.setLevel('debug');
      if (options.json) logger.setJsonMode(true);

      if (!files || files.length === 0) {
        const message = 'Provide at least one Stellar Core configuration file to audit.';
        if (options.json) outputJsonError(message, ExitCode.INVALID_INPUT);
        logger.error(message);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const spinner = makeSpinner(
        `Auditing validator identities across ${files.length} file${files.length === 1 ? '' : 's'}...`,
        !!options.json,
      ).start();
      try {
        const report = auditValidatorIdentity({ files });
        spinner.succeed('Validator identity audit complete.');
        writeResult(report, options, formatValidatorIdentityAuditReport(report));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        spinner.fail(message);
        if (options.json) outputJsonError(message, exitCodeForError(err));
        logger.error(message);
        process.exit(exitCodeForError(err));
      }
    },
  );

registerEmmanuellruth55Commands(program);
registerOptional(
  program,
  'ledger-operation-type-distribution',
  () => require('./commands/ledger-operation-type-distribution').registerLedgerOperationTypeDistributionCommands,
);
registerSdkInteropCommands(program);
registerTransactionLifecycleCommands(program);
registerAssetVerificationProfileCommands(program);
registerTransactionScenarioCommands(program);
registerLedgerOperationTypeDistributionCommands(program);
registerNetworkDiagnosticsCommands(program);
registerIssue360Commands(program);
registerIssue362Commands(program);
registerIssue384Commands(program);
registerIssue409Commands(program);
registerDevdaveAssignedCommands(program);
registerFrancisAssignedCommands(program);
registerOgunAssignedCommands(program);
registerUdokaAssignedCommands(program);
registerLedgerReferenceInspectorCommands(program);
registerIssue538Commands(program);
registerIssue539Commands(program);
registerIssue540Commands(program);
registerIssue541Commands(program);

// ---------------------------------------------------------------------------
// ISSUE-377: Stellar Account Recovery Readiness Assessment
// ---------------------------------------------------------------------------
program
  .command('recovery-readiness <accountId>')
  .description(
    'Read-only assessment of whether an account satisfies a developer-defined recovery policy (ISSUE-377)',
  )
  .option('-h, --horizon <url>', 'Horizon server endpoint', 'https://horizon-testnet.stellar.org')
  .option('--policy <path>', 'Path to a JSON file defining the recovery policy requirements')
  .option('--min-weight <weight>', 'Minimum total signer weight required for recovery')
  .option('--min-signers <count>', 'Minimum number of distinct recovery participants required')
  .option('--require-multisig', 'Require a multi-participant signer arrangement')
  .option('--recovery-service <path>', 'Optional JSON file with externally supplied recovery-service configuration')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .action(
    async (
      accountId: string,
      options: {
        horizon: string;
        policy?: string;
        minWeight?: string;
        minSigners?: string;
        requireMultisig?: boolean;
        recoveryService?: string;
        json?: boolean;
        output?: string;
      },
    ) => {
      if (options.json) logger.setJsonMode(true);

      if (!accountId) {
        const message = 'Provide an account ID to assess.';
        if (options.json) outputJsonError(message, ExitCode.INVALID_INPUT);
        logger.error(message);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const spinner = makeSpinner(
        `Assessing recovery readiness for ${accountId}...`,
        !!options.json,
      ).start();

      try {
        const report = await assessRecoveryReadiness({
          horizonUrl: options.horizon,
          accountId,
          policyFile: options.policy,
          minWeight: options.minWeight !== undefined ? Number(options.minWeight) : undefined,
          minSigners: options.minSigners !== undefined ? Number(options.minSigners) : undefined,
          requireMultisig: options.requireMultisig,
          recoveryServiceFile: options.recoveryService,
        });
        spinner.succeed('Recovery readiness assessment complete.');
        writeResult(report, options, formatRecoveryReadinessReport(report));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        spinner.fail(message);
        if (options.json) outputJsonError(message, exitCodeForError(err));
        logger.error(message);
        process.exit(exitCodeForError(err));
      }
    },
  );

// ---------------------------------------------------------------------------
// ISSUE-378: Stellar Transaction Dependency Graph Analysis
// ---------------------------------------------------------------------------
program
  .command('tx-dependency-graph [inputs...]')
  .description(
    'Analyze dependencies between multiple transactions as a directed graph (ISSUE-378)',
  )
  .option('--envelope <path>', 'Transaction envelope file (repeatable)', (v: string, prev: string[]) => prev.concat(v), [] as string[])
  .option('--description <path>', 'Transaction description JSON file (repeatable)', (v: string, prev: string[]) => prev.concat(v), [] as string[])
  .option('--account-state <path>', 'Optional account-state context JSON file')
  .option('--workflow-context <path>', 'Optional workflow context JSON file')
  .option('--visualization', 'Include visualization-compatible graph export')
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .action(
    async (
      inputs: string[],
      options: {
        envelope: string[];
        description: string[];
        accountState?: string;
        workflowContext?: string;
        visualization?: boolean;
        json?: boolean;
        output?: string;
      },
    ) => {
      if (options.json) logger.setJsonMode(true);

      const allInputs = [...(inputs ?? []), ...(options.envelope ?? []), ...(options.description ?? [])];
      if (allInputs.length === 0) {
        const message = 'Provide at least one transaction envelope or description input.';
        if (options.json) outputJsonError(message, ExitCode.INVALID_INPUT);
        logger.error(message);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const spinner = makeSpinner(
        `Analyzing dependency graph for ${allInputs.length} transaction input(s)...`,
        !!options.json,
      ).start();

      try {
        const report = await analyzeTransactionDependencyGraph({
          inputs: allInputs,
          envelopes: options.envelope,
          descriptions: options.description,
          accountStateFile: options.accountState,
          workflowContextFile: options.workflowContext,
          includeVisualization: options.visualization,
        });
        spinner.succeed('Transaction dependency graph analysis complete.');
        writeResult(report, options, formatDependencyGraphReport(report));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        spinner.fail(message);
        if (options.json) outputJsonError(message, exitCodeForError(err));
        logger.error(message);
        process.exit(exitCodeForError(err));
      }
    },
  );

// ---------------------------------------------------------------------------
// ISSUE-379: Stellar Transaction Cost Attribution Across Workflow Steps
// ---------------------------------------------------------------------------
program
  .command('workflow-cost-attribution [inputs...]')
  .description(
    'Attribute transaction fees and Soroban resource costs across a workflow (ISSUE-379)',
  )
  .option('-h, --horizon <url>', 'Horizon server endpoint', 'https://horizon-testnet.stellar.org')
  .option('--hash <hash>', 'Transaction hash (repeatable)', (v: string, prev: string[]) => prev.concat(v), [] as string[])
  .option('--record <path>', 'Transaction record JSON file (repeatable)', (v: string, prev: string[]) => prev.concat(v), [] as string[])
  .option('--stage <label>', 'Workflow stage label mapping (repeatable, format txHash=stage)', (v: string, prev: string[]) => prev.concat(v), [] as string[])
  .option('-j, --json', 'Output raw JSON (machine-readable, suppresses colors and spinners)')
  .option('-o, --output <path>', 'Save output to file')
  .action(
    async (
      inputs: string[],
      options: {
        horizon: string;
        hash: string[];
        record: string[];
        stage: string[];
        json?: boolean;
        output?: string;
      },
    ) => {
      if (options.json) logger.setJsonMode(true);

      const allInputs = [...(inputs ?? []), ...(options.hash ?? []), ...(options.record ?? [])];
      if (allInputs.length === 0) {
        const message = 'Provide at least one transaction hash or transaction record.';
        if (options.json) outputJsonError(message, ExitCode.INVALID_INPUT);
        logger.error(message);
        process.exit(ExitCode.INVALID_INPUT);
      }

      const spinner = makeSpinner(
        `Attributing costs across ${allInputs.length} transaction input(s)...`,
        !!options.json,
      ).start();

      try {
        const report = await attributeWorkflowCosts({
          horizonUrl: options.horizon,
          inputs: allInputs,
          hashes: options.hash,
          records: options.record,
          stageLabels: options.stage,
        });
        spinner.succeed('Workflow cost attribution complete.');
        writeResult(report, options, formatWorkflowCostReport(report));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        spinner.fail(message);
        if (options.json) outputJsonError(message, exitCodeForError(err));
        logger.error(message);
        process.exit(exitCodeForError(err));
      }
    },
  );





registerCompletionCommand(program);
registerConfigProfileCommands(program);

if (unavailableModules().length > 0) {
  program.addHelpText(
    'after',
    `\nNot available in this build: ${unavailableModules().join(', ')}`,
  );
}

configureRuntime(program);
installProcessHandlers();

// Timeout policy: precedence is command flags > global flags > environment > defaults
// ---------------------------------------------------------------------------

const TIMEOUT_KEYS: Array<keyof TimeoutPolicy> = ['connectMs', 'responseMs', 'overallMs'];

program.commands
  .filter((cmd) => cmd.name() !== 'decode')
  .forEach((cmd) => {
    const has = (flag: string) => cmd.options.some((o) => o.long === flag);
    if (!has('--connect-timeout')) {
      cmd.option('--connect-timeout <duration>', 'Override the connect timeout for this command');
    }
    if (!has('--response-timeout')) {
      cmd.option(
        '--response-timeout <duration>',
        'Override the per-request timeout for this command',
      );
    }
    if (!has('--overall-timeout')) {
      cmd.option(
        '--overall-timeout <duration>',
        'Override the overall deadline for this command (raise it for long ranges)',
      );
    }
  });

program.hook('preAction', (thisCommand, actionCommand) => {
  const opts = actionCommand.opts() as { json?: boolean };
  try {
    const fromEnv = timeoutOptionsFromEnv();
    const fromGlobal = parseTimeoutOptions(thisCommand.opts());
    const fromCommand = parseTimeoutOptions(
      actionCommand === thisCommand ? {} : actionCommand.opts(),
    );
    const policy = resolveTimeoutPolicy(fromEnv, fromGlobal);
    const explicit = TIMEOUT_KEYS.filter(
      (k) => fromEnv[k] !== undefined || fromGlobal[k] !== undefined,
    );
    setDefaultTimeoutPolicy(policy, explicit);
    installSdkTimeouts();
    beginCommandDeadline(actionCommand.name(), fromCommand);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    if (opts.json) outputJsonError(message);
    logger.error(message);
    process.exit(1);
  }
});

if (process.argv.length <= 2) {
  runInteractiveMode(process.argv, (argv) => runCommand(program, argv)).catch((err: unknown) => {
    logger.error(err instanceof Error ? err.message : String(err));
    process.exit(exitCodeForError(err, ExitCode.INTERNAL_ERROR));
  });
} else {
  void runCommand(program, process.argv);
}

main().catch((err: unknown) => {
  if (getCancellation().isCancelled) {
    reportCancellation();
    process.exit(ExitCode.CANCELLED);
  }
  const message = err instanceof Error ? err.message : String(err);
  logger.error(message);
  process.exit(ExitCode.FAILURE);
});
