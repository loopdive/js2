// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * Runs `run` while `Object.prototype` carries an extra own field, then removes it. With a shared prototype changed no
 * verdict settles and nothing asks whether an input can still change (`checkUnlessSettled`), so every currentness
 * check re-runs at each use: the one state in which a requirement issued over data that can still change is admitted
 * and its stale branches are reached (#7828).
 */
export function whileSharedPrototypeChanged<T>(run: () => T): T {
  const prototype = Object.prototype as { sharedPrototypeProbe?: unknown };
  prototype.sharedPrototypeProbe = 1;
  try {
    return run();
  } finally {
    Reflect.deleteProperty(prototype, "sharedPrototypeProbe");
  }
}
