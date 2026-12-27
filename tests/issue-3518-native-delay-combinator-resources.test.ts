// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { setImmediate as yieldToReporter } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
// These checked wrappers are parent-owned prerequisites, not worker stubs.
import { declareNativeClosureResources } from "../src/backend/wasmgc/resources/native-closures.js";
afterEach(async () => {
  vi.restoreAllMocks();
  await yieldToReporter();
});
describe("B3 genuine source reservation ownership, not filled runtime", () => {
  it("rejects a minimum beyond canonical zeroarg arity in the real closure producer", () => {
    expect(() =>
      declareNativeClosureResources({
        startingClosureCounter: 0,
        referenceTypeKeys: [],
        requests: [
          {
            kind: "signature",
            id: "zero",
            params: [],
            results: [],
            allocationMode: "ordinary",
            minimumArgumentCount: 1,
          },
        ],
      }),
    ).toThrow();
  });
});
