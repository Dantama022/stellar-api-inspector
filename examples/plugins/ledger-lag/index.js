'use strict';

/**
 * Example plugin: reports how old Horizon's latest ledger is.
 * Read-only — it only issues a GET through the host's shared Horizon client.
 */
module.exports = {
  commands: [
    {
      name: 'ledger-lag',
      description: 'Check that the latest Horizon ledger closed recently',
      options: [
        {
          flags: '-m, --max-age <seconds>',
          description: 'Maximum acceptable ledger age in seconds',
          defaultValue: '30',
        },
      ],
      async run(ctx) {
        const maxAge = Number(ctx.options.maxAge);
        if (!Number.isFinite(maxAge) || maxAge <= 0) {
          throw new Error('--max-age must be a positive number');
        }

        const page = await ctx.services.horizon().ledgers().order('desc').limit(1).call();
        const ledger = page.records[0];
        if (!ledger) throw new Error('Horizon returned no ledgers');

        const ageSeconds = Math.round((Date.now() - new Date(ledger.closed_at).getTime()) / 1000);
        ctx.logger.debug(`ledger ${ledger.sequence} is ${ageSeconds}s old`);
        const stale = ageSeconds > maxAge;

        return {
          status: stale ? 'fail' : 'pass',
          summary: `Latest ledger ${ledger.sequence} closed ${ageSeconds}s ago (limit ${maxAge}s)`,
          findings: stale
            ? [{ level: 'error', message: `Ledger is older than ${maxAge}s on ${ctx.config.horizonUrl}` }]
            : [],
          data: { sequence: ledger.sequence, ageSeconds, maxAge },
        };
      },
    },
  ],
};
