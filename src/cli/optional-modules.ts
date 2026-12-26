/**
 * Loads parts of the CLI that may be unavailable, such as commands whose dependencies are not
 * included in this build, so that one broken module does not stop every other command.
 */

import { Command } from 'commander';

const unavailable: string[] = [];

/** Names of command groups that could not be loaded. */
export const unavailableModules = (): readonly string[] => unavailable;

/** Registers a command group, or records it as unavailable when it cannot be loaded. */
export function registerOptional(
  program: Command,
  name: string,
  load: () => (program: Command) => void,
): void {
  let register: (program: Command) => void;
  try {
    register = load();
  } catch {
    unavailable.push(name);
    return;
  }
  register(program);
}

export class UnavailableFeatureError extends Error {
  constructor(feature: string) {
    super(`${feature} is not available because this build is missing one of its modules.`);
    this.name = 'UnavailableFeatureError';
  }
}

/** Defers loading a function until it is called, so its command fails alone if it is missing. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyFunction<T extends (...args: any[]) => any>(feature: string, load: () => T): T {
  return ((...args: Parameters<T>): ReturnType<T> => {
    let fn: T | undefined;
    try {
      fn = load();
    } catch {
      // Reported below; the loader's message can contain local paths.
    }
    if (typeof fn !== 'function') throw new UnavailableFeatureError(feature);
    return fn(...args) as ReturnType<T>;
  }) as T;
}
