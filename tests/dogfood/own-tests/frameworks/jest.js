// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Jest: as Vitest, except that a test with a parameter calls it when it is done.
import { collected } from "./collector.js";
import * as mocha from "./mocha.js";

export { afterAll, afterEach, beforeAll, beforeEach, expect } from "./registry.ts";
export { vi as jest } from "./vi.js";
const { it, describe } = collected(mocha);
export { describe, it, it as test };
