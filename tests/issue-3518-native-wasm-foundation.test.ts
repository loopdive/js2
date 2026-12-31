// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { STABLE_FUNC_BASE, inLiveShiftRange } from "../src/wasm/physical/function-handles.js";
import {
  STABLE_FUNC_BASE as compatibilityBase,
  inLiveShiftRange as compatibilityPredicate,
} from "../src/emit/resolve-layout.js";

describe("native Wasm foundation", () => {
  it("preserves both function handle regime boundaries and the compatibility objects", () => {
    expect(STABLE_FUNC_BASE).toBe(2097152);
    expect(compatibilityBase).toBe(STABLE_FUNC_BASE);
    expect(compatibilityPredicate).toBe(inLiveShiftRange);
    for (const [index, importsBefore, expected] of [
      [-1, 0, false],
      [0, 0, true],
      [6, 7, false],
      [7, 7, true],
      [8, 7, true],
      [2097151, 7, true],
      [2097152, 7, false],
      [2097153, 7, false],
      [2097151, 2097152, false],
      [2097152, 2097152, false],
      [Number.NaN, 0, false],
      [Number.POSITIVE_INFINITY, 0, false],
    ] as const) {
      expect(inLiveShiftRange(index, importsBefore), `${index} / ${importsBefore}`).toBe(expected);
      expect(compatibilityPredicate(index, importsBefore)).toBe(expected);
    }
  });

  it("typechecks all canonical and compatibility declarations, including recursive instruction arms", () => {
    // Normal repository typecheck excludes tests, so compile this small virtual
    // consumer explicitly. Unused @ts-expect-error directives catch accidental
    // widening; source-only compatibility imports cannot hide behind transpilation.
    const path = resolve("src/wasm/model/__n1_compatibility_fixture__.ts");
    const text = `
      import type * as Canonical from "./instructions.js";
      import { SOURCE_POS } from "./instructions.js";
      import type * as Compatibility from "../../ir/types.js";
      type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends
        (<T>() => T extends B ? 1 : 2) ? true : false;
      type Assert<T extends true> = T;
      ${[
        "FuncHandle",
        "GlobalHandle",
        "TypeHandle",
        "ValType",
        "LocalDef",
        "SourcePos",
        "Instr",
        "BlockType",
        "CatchClause",
        "TryTableCatch",
      ]
        .map((name) => "type Same" + name + " = Assert<Equal<Canonical." + name + ", Compatibility." + name + ">>;")
        .join("\n")}
      type NumericFunc = Assert<Equal<Canonical.FuncHandle, number>>;
      type NumericGlobal = Assert<Equal<Canonical.GlobalHandle, number>>;
      type NumericType = Assert<Equal<Canonical.TypeHandle, number>>;
      const values: Canonical.ValType[] = [
        { kind: "i32", boolean: true }, { kind: "i32", symbol: true },
        { kind: "i64", bigint: true }, { kind: "f64", undefSentinel: true },
        { kind: "ref_null", typeIdx: 12 },
      ];
      const instruction: Canonical.Instr = {
        op: "try", blockType: { kind: "val", type: values[0] },
        [SOURCE_POS]: { file: "queue.ts", line: 3, column: 4 },
        body: [{
          op: "try_table", blockType: { kind: "type", typeIdx: 1 },
          body: [{ op: "call", funcIdx: 2097152 }, { op: "global.get", index: 2 }],
          catches: [{ kind: "catch_ref", tagIdx: 0, depth: 1 }],
        }],
        catches: [{ tagIdx: 0, body: [{ op: "ref.func", funcIdx: 2097153 }] }],
      };
      const old: Compatibility.Instr = instruction;
      const back: Canonical.Instr = old;
      // @ts-expect-error source positions still require a column
      const invalidPosition: Canonical.SourcePos = { file: "queue.ts", line: 3 };
      // @ts-expect-error instruction operands retain their types
      const invalidCall: Canonical.Instr = { op: "call", funcIdx: "wrong" };
      // @ts-expect-error optional inert brands are not widened
      const invalidBrand: Canonical.ValType = { kind: "i32", symbol: false };
    `;
    const options: ts.CompilerOptions = {
      noEmit: true,
      strict: true,
      skipLibCheck: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      types: [],
    };
    const host = ts.createCompilerHost(options);
    const getSourceFile = host.getSourceFile.bind(host);
    host.getSourceFile = (name, languageVersion, onError, shouldCreateNewSourceFile) =>
      name === path
        ? ts.createSourceFile(name, text, languageVersion, true)
        : getSourceFile(name, languageVersion, onError, shouldCreateNewSourceFile);
    const program = ts.createProgram([path], options, host);
    expect(program.getSourceFile(path)).toBeDefined();
    const diagnostics = ts.getPreEmitDiagnostics(program);
    expect(diagnostics.map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"))).toEqual([]);
  });
});
