// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Vitest: the suites' shared `expect` and `vi`, and Chai's `assert`.
import { vi as sharedVi } from "./registry.ts";
export { assert } from "./chai-assert.js";
export { afterAll, afterEach, beforeAll, beforeEach, expect, expectTypeOf } from "./registry.ts";
export { describe, it, it as test } from "./mocha.js";

let resets = 0;
const instances = new Map();
export const vi = {
  ...sharedVi,
  resetModules() {
    resets++;
    instances.clear();
    return vi;
  },
  /** An import of a file that resets its modules. `mocks.mjs` writes this in the place of `import()`. */
  importAfterReset(load, subject) {
    if (resets === 0) return load();
    if (!instances.has(subject)) instances.set(subject, Promise.resolve(subject.instance([])));
    return instances.get(subject);
  },
};
export const bench = () => undefined;
