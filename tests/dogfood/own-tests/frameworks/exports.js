// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// CommonJS files whose exported functions are the tests: each gets Node's `assert`.
import assert from "./assert.js";
import { register } from "./registry.ts";

export function registerExports(module) {
  const tests = module?.default ?? module ?? {};
  for (const name of Object.keys(tests)) if (name.startsWith("test")) register(name, () => tests[name](assert));
}
