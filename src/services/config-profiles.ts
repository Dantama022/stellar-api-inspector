/**
 * ISSUE-358: Named configuration profiles.
 *
 * Profiles hold endpoints, a network passphrase and output preferences, never credentials. They
 * are stored in one versioned JSON file that is replaced atomically while holding a lock.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { env, platform } from 'process';
import { Networks } from '@stellar/stellar-sdk';
import { FAIL_ON_LEVELS, FailOnLevel } from '../cli/exit-codes';

export const PROFILE_SCHEMA_VERSION = 1;
export const OUTPUT_FORMATS = ['text', 'json'] as const;

export interface ConfigProfile {
  horizonUrl?: string;
  rpcUrl?: string;
  networkPassphrase?: string;
  outputFormat?: (typeof OUTPUT_FORMATS)[number];
  failOn?: FailOnLevel;
}

export interface ProfileFile {
  version: typeof PROFILE_SCHEMA_VERSION;
  selected: string | null;
  profiles: Record<string, ConfigProfile>;
}

export class ProfileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProfileError';
  }
}

export const PROFILE_TEMPLATES: Record<string, ConfigProfile> = {
  testnet: {
    horizonUrl: 'https://horizon-testnet.stellar.org',
    rpcUrl: 'https://soroban-testnet.stellar.org',
    networkPassphrase: Networks.TESTNET,
  },
  // There is no public SDF RPC endpoint for Mainnet, so rpcUrl must be set by the user.
  mainnet: {
    horizonUrl: 'https://horizon.stellar.org',
    networkPassphrase: Networks.PUBLIC,
  },
  futurenet: {
    horizonUrl: 'https://horizon-futurenet.stellar.org',
    rpcUrl: 'https://rpc-futurenet.stellar.org',
    networkPassphrase: Networks.FUTURENET,
  },
  local: {
    horizonUrl: 'http://localhost:8000',
    rpcUrl: 'http://localhost:8000/rpc',
    networkPassphrase: Networks.STANDALONE,
  },
};

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
/** Used on the command line to run a command without the selected profile. */
export const NO_PROFILE = 'none';

export function validateProfileName(name: string): void {
  if (!NAME_PATTERN.test(name)) {
    throw new ProfileError(
      'Profile names must start with a letter or number and use up to 64 letters, numbers, "-" or "_".',
    );
  }
  if (name === NO_PROFILE) throw new ProfileError(`"${NO_PROFILE}" is reserved.`);
  if (name === '__proto__' || name === 'constructor') throw new ProfileError('Name is reserved.');
}

const SECRET_SEED = /S[A-Z2-7]{55}/;
/** Long mixed path segments are how some providers embed API keys in URLs. */
const isLikelyKey = (segment: string): boolean =>
  segment.length >= 20 && /\d/.test(segment) && /[A-Za-z]/.test(segment);

function validateUrl(field: string, value: string): void {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ProfileError(`${field} must be a valid URL.`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ProfileError(`${field} must use http or https.`);
  }
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname.split('/').some(isLikelyKey)
  ) {
    throw new ProfileError(
      `${field} appears to contain credentials. Remove user names, passwords, query parameters and API keys.`,
    );
  }
}

/** Checks a profile. Messages name the field but never repeat its value. */
export function validateProfile(value: unknown): ConfigProfile {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ProfileError('A profile must be an object.');
  }
  for (const [field, item] of Object.entries(value)) {
    if (typeof item !== 'string') throw new ProfileError(`${field} must be a string.`);
    if (SECRET_SEED.test(item)) throw new ProfileError(`${field} contains a secret seed.`);
    switch (field) {
      case 'horizonUrl':
      case 'rpcUrl':
        validateUrl(field, item);
        break;
      case 'networkPassphrase':
        if (item.trim() === '') throw new ProfileError('networkPassphrase must not be empty.');
        break;
      case 'outputFormat':
        if (!(OUTPUT_FORMATS as readonly string[]).includes(item)) {
          throw new ProfileError(`outputFormat must be one of: ${OUTPUT_FORMATS.join(', ')}.`);
        }
        break;
      case 'failOn':
        if (!(FAIL_ON_LEVELS as readonly string[]).includes(item)) {
          throw new ProfileError(`failOn must be one of: ${FAIL_ON_LEVELS.join(', ')}.`);
        }
        break;
      default:
        throw new ProfileError(
          `"${field}" is not a supported profile setting. Credentials cannot be stored in profiles.`,
        );
    }
  }
  return value as ConfigProfile;
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

export function defaultProfileDirectory(): string {
  if (env.STELLAR_API_INSPECTOR_CONFIG_DIR) return env.STELLAR_API_INSPECTOR_CONFIG_DIR;
  if (platform === 'win32') {
    return path.join(
      env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'),
      'stellar-api-inspector',
    );
  }
  return path.join(
    env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config'),
    'stellar-api-inspector',
  );
}

const LOCK_TIMEOUT_MS = 5000;
const STALE_LOCK_MS = 30000;

const sleep = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

export class ProfileStore {
  readonly filePath: string;

  constructor(readonly directory: string = defaultProfileDirectory()) {
    this.filePath = path.join(directory, 'profiles.json');
  }

  read(): ProfileFile {
    let text: string;
    try {
      text = fs.readFileSync(this.filePath, 'utf8');
    } catch (err) {
      const { code } = err as NodeJS.ErrnoException;
      if (code === 'ENOENT') {
        return { version: PROFILE_SCHEMA_VERSION, selected: null, profiles: {} };
      }
      throw new ProfileError(`Could not read ${this.filePath} (${code ?? 'unknown error'}).`);
    }

    let parsed: Partial<Record<keyof ProfileFile, unknown>>;
    try {
      parsed = JSON.parse(text) as typeof parsed;
    } catch {
      throw new ProfileError(`${this.filePath} is not valid JSON. Fix or remove it.`);
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new ProfileError(`${this.filePath} must contain a JSON object. Fix or remove it.`);
    }
    if (parsed.version !== PROFILE_SCHEMA_VERSION) {
      throw new ProfileError(
        `${this.filePath} uses an unsupported schema version. This CLI supports version ${PROFILE_SCHEMA_VERSION}. The file was not changed.`,
      );
    }
    const { profiles, selected = null } = parsed;
    if (typeof profiles !== 'object' || profiles === null || Array.isArray(profiles)) {
      throw new ProfileError(`${this.filePath}: "profiles" must be an object.`);
    }
    for (const [name, profile] of Object.entries(profiles)) {
      try {
        validateProfileName(name);
        validateProfile(profile);
      } catch (err) {
        throw new ProfileError(`${this.filePath}: invalid profile. ${(err as Error).message}`);
      }
    }
    if (selected !== null && typeof selected !== 'string') {
      throw new ProfileError(`${this.filePath}: "selected" must be a profile name or null.`);
    }
    return {
      version: PROFILE_SCHEMA_VERSION,
      selected,
      profiles: profiles as Record<string, ConfigProfile>,
    };
  }

  get(name: string): ConfigProfile {
    return requireProfile(this.read(), name);
  }

  create(name: string, profile: ConfigProfile): void {
    validateProfileName(name);
    validateProfile(profile);
    if (Object.keys(profile).length === 0) {
      throw new ProfileError('Set at least one value, or use --template.');
    }
    this.modify((file) => {
      if (hasProfile(file, name)) {
        throw new ProfileError(`Profile "${name}" already exists. Use update to change it.`);
      }
      file.profiles[name] = profile;
    });
  }

  /** Changes the given settings and removes those listed in `unset`. */
  update(name: string, changes: ConfigProfile, unset: (keyof ConfigProfile)[] = []): ConfigProfile {
    validateProfile(changes);
    if (Object.keys(changes).length === 0 && unset.length === 0) {
      throw new ProfileError('Nothing to update.');
    }
    return this.modify((file) => {
      const updated = { ...requireProfile(file, name), ...changes };
      for (const field of unset) delete updated[field];
      file.profiles[name] = updated;
      return updated;
    });
  }

  /** Selects a profile for later commands, or clears the selection. */
  select(name: string | null): void {
    this.modify((file) => {
      if (name !== null) requireProfile(file, name);
      file.selected = name;
    });
  }

  /** Returns whether the deleted profile was the selected one. */
  delete(name: string): boolean {
    return this.modify((file) => {
      requireProfile(file, name);
      delete file.profiles[name];
      const wasSelected = file.selected === name;
      if (wasSelected) file.selected = null;
      return wasSelected;
    });
  }

  private modify<T>(change: (file: ProfileFile) => T): T {
    try {
      fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    } catch (err) {
      throw storageError(this.directory, err);
    }
    const unlock = this.lock();
    try {
      const file = this.read();
      const result = change(file);
      this.write(file);
      return result;
    } finally {
      unlock();
    }
  }

  private write(file: ProfileFile): void {
    const temporary = `${this.filePath}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(temporary, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
      fs.renameSync(temporary, this.filePath);
    } catch (err) {
      fs.rmSync(temporary, { force: true });
      throw storageError(this.filePath, err);
    }
  }

  private lock(): () => void {
    const lockPath = `${this.filePath}.lock`;
    const deadline = Date.now() + LOCK_TIMEOUT_MS;
    for (;;) {
      try {
        fs.closeSync(fs.openSync(lockPath, 'wx', 0o600));
        return () => fs.rmSync(lockPath, { force: true });
      } catch (err) {
        const { code } = err as NodeJS.ErrnoException;
        // Windows can report EPERM while another process is deleting the lock.
        if (code !== 'EEXIST' && code !== 'EPERM') throw storageError(lockPath, err);
      }
      const modified = fs.statSync(lockPath, { throwIfNoEntry: false })?.mtimeMs;
      if (modified !== undefined && Date.now() - modified > STALE_LOCK_MS) {
        // Left behind by a process that was killed.
        fs.rmSync(lockPath, { force: true });
        continue;
      }
      if (Date.now() > deadline) {
        throw new ProfileError(
          `Another process is changing profiles. If not, remove ${lockPath} and try again.`,
        );
      }
      sleep(20);
    }
  }
}

function storageError(target: string, err: unknown): ProfileError {
  const { code } = err as NodeJS.ErrnoException;
  return new ProfileError(`Could not write ${target} (${code ?? 'unknown error'}).`);
}

const hasProfile = (file: ProfileFile, name: string): boolean =>
  Object.prototype.hasOwnProperty.call(file.profiles, name);

function requireProfile(file: ProfileFile, name: string): ConfigProfile {
  if (hasProfile(file, name)) return file.profiles[name];
  const names = Object.keys(file.profiles).sort();
  throw new ProfileError(
    `Profile "${name}" does not exist. ${names.length > 0 ? `Available: ${names.join(', ')}.` : 'No profiles have been created.'}`,
  );
}

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

export interface ActiveProfile {
  name: string;
  source: 'command line' | 'selected';
  profile: ConfigProfile;
}

/** Finds the profile for one command. A name on the command line overrides the selection. */
export function resolveActiveProfile(
  requested: string | undefined,
  store: ProfileStore = new ProfileStore(),
): ActiveProfile | null {
  if (requested === NO_PROFILE) return null;
  if (requested !== undefined) {
    return { name: requested, source: 'command line', profile: store.get(requested) };
  }
  const file = store.read();
  if (file.selected === null) return null;
  return {
    name: file.selected,
    source: 'selected',
    profile: requireProfile(file, file.selected),
  };
}
