// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #7924: the builtin-function matcher tests each run-time metadata type once, not once per declared copy.
import { describe, expect, it } from "vitest";
import type { StructTypeDef, TypeDef } from "../src/ir/types.js";
import { indexPhysicalTypes, runtimeTypeKeys } from "../src/wasm/physical/type-layout.js";
import { compile } from "../src/test262/test262-prepared-entry.js";

const struct = (name: string, superTypeIdx?: number, fields: StructTypeDef["fields"] = []): StructTypeDef => ({
  kind: "struct",
  name,
  fields,
  ...(superTypeIdx === undefined ? {} : { superTypeIdx }),
});
const i32 = (name: string, mutable = false) => ({
  name,
  type: { kind: "i32" as const },
  mutable,
});
/** Each type's position among the distinct keys: equal numbers are one run-time type. */
const classes = (types: TypeDef[], forced: ReadonlyArray<readonly [number, number]> = []) => {
  const keys = runtimeTypeKeys(indexPhysicalTypes(types), forced);
  return keys.map((key) => keys.indexOf(key));
};

describe("#7924 run-time type keys", () => {
  it("equates equal singleton types whatever their names, through equal parents", () => {
    const types: TypeDef[] = [
      struct("root"),
      struct("wrapA", 0),
      struct("wrapB", 0),
      struct("metaA", 1, [i32("id")]),
      struct("metaB", 2, [i32("other")]),
    ];
    expect(classes(types)).toEqual([0, 1, 1, 3, 3]);
  });

  it("separates a field, a parent, finality or mutability", () => {
    const types: TypeDef[] = [
      struct("root"),
      struct("a", 0, [i32("x")]),
      struct("b", 0, [i32("x", true)]),
      { ...struct("c", 0, [i32("x")]), final: true },
      struct("d", undefined, [i32("x")]),
    ];
    expect(classes(types)).toEqual([0, 1, 2, 3, 4]);
  });

  it("follows the binary encoding of roots: a plain struct is final, an explicit root is open", () => {
    const fields = [i32("x")];
    const types: TypeDef[] = [
      struct("plain", undefined, fields),
      struct("explicitOpen", -1, fields),
      {
        kind: "sub",
        name: "subOpen",
        superType: null,
        final: false,
        type: struct("s", undefined, fields),
      },
      {
        kind: "sub",
        name: "subFinal",
        superType: null,
        final: true,
        type: struct("t", undefined, fields),
      },
    ];
    expect(classes(types)).toEqual([0, 1, 1, 0]);
  });

  it("keys func and array types by their referenced types", () => {
    const types: TypeDef[] = [
      struct("a"),
      { ...struct("b", undefined, [i32("x")]) },
      {
        kind: "array",
        name: "arrA",
        element: { kind: "ref_null", typeIdx: 0 },
        mutable: true,
      },
      {
        kind: "array",
        name: "arrB",
        element: { kind: "ref_null", typeIdx: 1 },
        mutable: true,
      },
      { kind: "func", params: [{ kind: "ref", typeIdx: 2 }], results: [] },
      { kind: "func", params: [{ kind: "ref", typeIdx: 2 }], results: [] },
      { kind: "func", params: [{ kind: "ref", typeIdx: 3 }], results: [] },
    ];
    expect(classes(types)).toEqual([0, 1, 2, 3, 4, 4, 6]);
  });

  it("never equates members of recursive groups", () => {
    const types: TypeDef[] = [struct("first"), struct("second"), struct("third"), struct("fourth")];
    expect(classes(types, [[1, 2]])).toEqual([0, 1, 2, 0]);
  });

  it("still tells builtin functions from source functions, with one metadata test in `match`", async () => {
    const source = `function F() {}
F.prototype.x = 1;
var text = String.fromCharCode(65) + [1, 2].join();
var made = new F();
var own = Object.prototype.hasOwnProperty.call(made, "x");
var named = F.name + String.name + typeof F.call;
if (text !== "A1,2" || made.x !== 1 || own || named !== "FStringfunction") throw new Error("mismatch");`;
    const result = await compile(source, {
      fileName: "match.js",
      target: "standalone",
      skipSemanticDiagnostics: true,
      allowJs: true,
      emitWat: true,
      // Else the top-level code runs while compiling, and the module has nothing left of it (#9059).
      deferTopLevelInit: true,
      wholeProgram: { kind: "prepared-program-required", version: 1 },
    });
    expect(result.success).toBe(true);
    const exports = new WebAssembly.Instance(new WebAssembly.Module(result.binary), {}).exports as {
      __module_init?: () => void;
    };
    expect(() => exports.__module_init?.()).not.toThrow();
    const match = result.wat.split(/\n(?=\s*\(func )/).find((text) => /\(func \S*builtins:match"?[\s(]/.test(text));
    expect(match).toBeDefined();
    // Before #7924 the source-closure exclusion tested every builtin's metadata type: one test per entry.
    const exclusion = match!.slice(match!.indexOf("(block"), match!.indexOf("return", match!.indexOf("(block")));
    expect(exclusion.match(/ref\.test/g)?.length).toBeLessThanOrEqual(2);
  }, 120_000);
});
