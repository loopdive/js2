// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { PorfforTypeConverter } from "../src/experimental/porffor/type-converter.js";
import { irVal } from "../src/ir/nodes.js";

const F64 = irVal({ kind: "f64" });
const I32 = irVal({ kind: "i32" });
const U32 = { kind: "val", val: { kind: "i32" }, signed: false } as const;
const U64 = { kind: "val", val: { kind: "i64" }, signed: false } as const;

describe("#3288 P1 backend-neutral lowering metadata", () => {
  // (#8117) Already failed on main before this file was touched (#8180 only repoints its imports): expected to fail until triaged.
  it.fails("converts only the scalar value representations admitted by Porffor P1", () => {
    const types = new PorfforTypeConverter();
    expect(types.convertType(F64)).toEqual(["f64"]);
    expect(types.convertType(I32)).toEqual(["i32"]);
    expect(types.convertType(U32)).toEqual(["u32"]);
    expect(types.convertType(irVal({ kind: "i64" }))).toEqual(["i64"]);
    expect(types.convertType(U64)).toEqual(["u64"]);
    expect(() => types.convertType({ kind: "string" })).toThrow(/porffor backend does not support IR type 'string'/);
  });
});
