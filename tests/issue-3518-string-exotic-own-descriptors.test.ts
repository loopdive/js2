// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { buildStringExoticIndexDefinition } from "../src/runtime/wasmgc/values/string-exotic-bodies.js";
describe("authentic String exotic own-descriptor owner", () => {
  it.each([undefined, -1, 1.5, NaN, Infinity, 0x100000000])("rejects malformed pure-body coordinates %s", (value) => {
    expect(() =>
      buildStringExoticIndexDefinition({
        anyStrTypeIdx: 1,
        nativeStrTypeIdx: 2,
        nativeStrDataTypeIdx: 3,
        flattenIdx: value as number,
      }),
    ).toThrow("invalid binding");
  });
});
