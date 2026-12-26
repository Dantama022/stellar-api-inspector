import { hash, xdr } from '@stellar/stellar-sdk';

/** Consecutive public network ledgers, with sequence and hashes as reported by Horizon. */
export const LEDGER_A = {
  sequence: 66115003,
  hash: 'c0e2b7519ef3da9dd9b5231c0a23f6de9d51f8004f76fc9cf75718f3b9b2a2c6',
  prev_hash: '5415c0ceb65881cab8fb57651d0137574f3c483a6c676d636816bd072cccc48a',
  header_xdr:
    'AAAAHlQVwM62WIHKuPtXZR0BN1dPPEg6bGdtY2gWvQcszMSKqme5Cva9Tu2Y1sVashzHp0SJYmELCsBmSkVZrUxWW04AAAAAaylDowAAAAAAAAADAAABopkwNkIAAAAAS/g5ZXzPQg6PnPmZ0WOYNwuNDv9SdSW6Rgf8GgvFJx8AAABADCxq14PvPyxJCrTsx8yDs7mwjughZ2VK/IuD312tgLRwXeoayqp3RdtpTYNOSzU1GzCyH6166jP3pmmQOndIAGJxdZyhM+cLPaG35twd+jKaSGymALUkXNfKabAuSK19sTXfhMcctFxdqWhIUfqko+fBHg2mgekkTt8dxvCIlqoD8NW7DqIes+x5W2EAAGbUB2pUWQAAARYAAAAAb4arqwAAAGQATEtAAAAD6JNaHPSC+lWAbNCJ8Hu9QniBGvlw0RRv+BtpNalZ6LYIqz0ydEEAbi5P/vmxoeXfHH4JBk3/KPngffZM6JVbNvEfyDNaUvCuOdGocYDNdUUlg7r3HS5cUamjTXLchEkKvuU9Weezzik1xYPE6NaV5uAV4r08nWO8L4YlWmjE1u7cAAAAAA==',
};

export const LEDGER_B = {
  sequence: 66115004,
  hash: '515cbd0ae9817b39be8d79966039a724d25e5a48292ed973f0e113163c593d90',
  prev_hash: LEDGER_A.hash,
  header_xdr:
    'AAAAHsDit1Ge89qd2bUjHAoj9t6dUfgAT3b8nPdXGPO5sqLGTflHAtH3uq4mF+P8uQjDCFLmHEpeNlC+VtSa5pkW/pIAAAAAaylDqAAAAAAAAAADAAABopkwScsAAAAAYsrgAran1lSqy8CS+eTqlrixeHyfOKeSOBA4yrfDINMAAABADsEqClIs8JsXHnlq9l/isKiEGyz0/K0q+9ylJODhuiIvZar+1aGQNRmWI4FpgSmqxZpnlc2hRrPobwP6KAduBefjA3yiWeCmngyhQu7t3sSLpmmjXGTM+qQNH30/JgFxChE6CQfzPgYCG6/gP7Wx003RAql7C3XTu17e4oOz1jED8NW8DqIes+x5W2EAAGbUB7qiEAAAARYAAAAAb4arsQAAAGQATEtAAAAD6JNaHPSC+lWAbNCJ8Hu9QniBGvlw0RRv+BtpNalZ6LYIqz0ydEEAbi5P/vmxoeXfHH4JBk3/KPngffZM6JVbNvEfyDNaUvCuOdGocYDNdUUlg7r3HS5cUamjTXLchEkKvuU9Weezzik1xYPE6NaV5uAV4r08nWO8L4YlWmjE1u7cAAAAAA==',
};

/** Builds header XDR by changing fields of a real header. */
export function header(sequence: number, previousHash: string, baseFee = 100): string {
  const h = xdr.LedgerHeader.fromXDR(LEDGER_A.header_xdr, 'base64');
  h.ledgerSeq(sequence);
  h.previousLedgerHash(Buffer.from(previousHash, 'hex'));
  h.baseFee(baseFee);
  return h.toXDR('base64');
}

export const headerHash = (headerXdr: string): string =>
  hash(Buffer.from(headerXdr, 'base64')).toString('hex');

/** Wraps a header in LedgerHeaderHistoryEntry XDR: hash, header, then a zero extension. */
export const historyEntry = (hashHex: string, headerXdr: string): string =>
  Buffer.concat([
    Buffer.from(hashHex, 'hex'),
    Buffer.from(headerXdr, 'base64'),
    Buffer.alloc(4),
  ]).toString('base64');
