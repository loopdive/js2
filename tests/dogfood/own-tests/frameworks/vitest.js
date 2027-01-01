// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Vitest: the suites' shared `expect` and `vi`, and Chai's `assert`.
export { assert } from "./chai-assert.js";
export { afterAll, afterEach, beforeAll, beforeEach, expect, expectTypeOf, vi } from "./registry.ts";
export { describe, it, it as test } from "./mocha.js";
export const bench = () => undefined;
