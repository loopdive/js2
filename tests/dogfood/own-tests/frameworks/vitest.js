// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Vitest: the suites' shared `expect` and `vi`, and Chai's `assert`.
import { vi as sharedVi } from "./registry.ts";
export { assert } from "./chai-assert.js";
export { afterAll, afterEach, beforeAll, beforeEach, expect, expectTypeOf } from "./registry.ts";
export { describe, it, it as test } from "./mocha.js";

/** The modules of each test file since its last reset. `mocks.mjs` writes the arguments of both functions. */
const registries = new Map();
export const vi = {
  ...sharedVi,
  resetModules(modules) {
    if (modules) registries.set(modules, modules.instance({}));
    return vi;
  },
  importAfterReset: async (load, modules, name) => (registries.has(modules) ? registries.get(modules)[name]() : load()),
};
export const bench = () => undefined;
