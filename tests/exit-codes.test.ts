import {
  ExitCode,
  exitCodeForError,
  FailOnLevel,
  FindingSeverity,
  reportFindings,
  setFailOn,
} from '../src/cli/exit-codes';
import { redactSensitive } from '../src/utils/redact';

const withCode = (code: string) => Object.assign(new Error('failed'), { code });

describe('exitCodeForError', () => {
  it.each([
    ['a refused connection', withCode('ECONNREFUSED')],
    ['a DNS failure', withCode('ENOTFOUND')],
    ['an expired certificate', withCode('CERT_HAS_EXPIRED')],
    ['a timeout', Object.assign(new Error('x'), { name: 'TimeoutError' })],
    ['a fetch failure with a cause', new TypeError('failed', { cause: withCode('ECONNRESET') })],
    ['a wrapped message', new Error('Could not load account: connect ECONNREFUSED 127.0.0.1:1')],
    ['HTTP 503', new Error('Horizon returned HTTP 503')],
    ['an SDK response error', Object.assign(new Error('x'), { response: { status: 504 } })],
    ['rate limiting', Object.assign(new Error('x'), { response: { status: 429 } })],
  ])('maps %s to SERVICE_UNAVAILABLE', (_name, err) => {
    expect(exitCodeForError(err)).toBe(ExitCode.SERVICE_UNAVAILABLE);
  });

  it.each([
    ['a validation error', new Error('Invalid account ID')],
    ['a missing file', withCode('ENOENT')],
    ['invalid JSON', new SyntaxError('Unexpected token')],
    ['malformed XDR', new TypeError('Bad union switch: 9')],
    ['a resource that does not exist', Object.assign(new Error('x'), { response: { status: 404 } })],
    ['a thrown string', 'bad'],
  ])('maps %s to INVALID_INPUT', (_name, err) => {
    expect(exitCodeForError(err)).toBe(ExitCode.INVALID_INPUT);
  });

  it('maps programming errors to INTERNAL_ERROR', () => {
    const bug = new TypeError("Cannot read properties of undefined (reading 'x')");
    expect(exitCodeForError(bug)).toBe(ExitCode.INTERNAL_ERROR);
    expect(exitCodeForError(new Error('unexpected'), ExitCode.INTERNAL_ERROR)).toBe(
      ExitCode.INTERNAL_ERROR,
    );
  });
});

describe('reportFindings', () => {
  afterEach(() => {
    process.exitCode = undefined;
    setFailOn('warning');
  });

  it.each<[FailOnLevel, FindingSeverity, number | undefined]>([
    ['warning', 'warning', ExitCode.FINDINGS],
    ['warning', 'error', ExitCode.FINDINGS],
    ['error', 'warning', undefined],
    ['error', 'error', ExitCode.FINDINGS],
    ['never', 'error', undefined],
  ])('with --fail-on %s and a finding of severity %s sets %s', (level, severity, expected) => {
    process.exitCode = undefined;
    setFailOn(level);
    reportFindings(severity);
    const actual = process.exitCode;
    process.exitCode = undefined;
    expect(actual).toBe(expected);
  });
});

describe('redactSensitive', () => {
  it('removes credentials and keeps the rest of the message', () => {
    const seed = `S${'A'.repeat(55)}`;
    const text = redactSensitive(
      `seed ${seed} at https://user:pw@host.example/x?api_key=abc123&limit=5 Bearer abcdefghijkl password=hunter2`,
    );
    for (const secret of [seed, 'pw@', 'abc123', 'abcdefghijkl', 'hunter2']) {
      expect(text).not.toContain(secret);
    }
    expect(text).toContain('host.example/x');
    expect(text).toContain('limit=5');
  });

  it('does not change ordinary messages', () => {
    const text = 'Account GABC not found at https://horizon.stellar.org/accounts';
    expect(redactSensitive(text)).toBe(text);
  });
});
