// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { type ScanCase, scanFinds } from "./helpers/prepared-backward-scan-witness.js";
import { outlineBackwardArrayScans } from "../src/backend/wasmgc/program/outline-backward-array-scan.js";
import type { ValType } from "../src/ir/types.js";
import { emitBackwardArrayScan } from "../src/ir/arrays/backward-array-scan.js";
import type { IrFunctionBuilder } from "../src/ir/builder.js";
import { irDynamic, type IrValueId } from "../src/ir/nodes.js";
import { ts } from "../src/ts-api.js";
import { COMPARABLE_OBJECT } from "../src/wasm/model/neutral-instructions.js";
import type { NeutralInstr, PlainInstr } from "../src/wasm/model/neutral-instructions.js";
import { BACKENDS, neutralModule } from "./helpers/neutral-programs.js";

it("requires independent cursor and element bindings and a non-effectful mask shape", () => {
  const pattern = `
function scan(MASK) {
  for (var i = this.items.length - 1;; i--) {
    var entry = this.items[i];
    if (entry.bits & (MASK | 8)) return entry;
  }
}`;
  function mentioned(code: string) {
    const file = ts.createSourceFile("scanner.js", code, ts.ScriptTarget.Latest, true);
    const fn = file.statements[0];
    if (!fn || !ts.isFunctionDeclaration(fn)) throw new Error("Missing scan");
    const names: string[] = [];
    emitBackwardArrayScan(
      fn.body!.statements[0]!,
      {
        // The binding rejects after recording the selected mask, so nothing is emitted.
        builder: {} as IrFunctionBuilder,
        resolver: { createsFunctionObjects: () => true },
        scope: new Map([["this", { kind: "local", type: irDynamic(), value: 0 as IrValueId }]]),
        returnType: irDynamic(),
      },
      (id) => {
        names.push(id.text);
        return undefined;
      },
    );
    return names;
  }
  expect(mentioned(pattern)).toEqual(["MASK"]);
  expect(mentioned(pattern.replace("scan(MASK)", "scan(MASK, i)"))).toEqual([]);
  expect(mentioned(pattern.replace("scan(MASK)", "scan(MASK, entry)"))).toEqual([]);
  expect(
    mentioned(
      pattern.replace("var entry =", "var i =").replace("entry.bits", "i.bits").replace("return entry", "return i"),
    ),
  ).toEqual([]);
  expect(mentioned(pattern.replace("(MASK | 8)", "(this.mask | 8)"))).toEqual([]);
});

describe.each(BACKENDS)("the scan of a dense array on %s", (backend) => {
  it.each<[string, ScanCase, number]>([
    ["passes an element without the bit", { elements: [8, 8, 0] }, 2],
    ["takes the last element first", { elements: [8, 0, 8] }, 3],
    ["ends before the first element", { elements: [0, 1] }, 0],
    ["ends at once in an empty array", { elements: [] }, 0],
    ["adds the bits of a second mask", { elements: [8, 0], mask: 0, otherMask: 8 }, 1],
    ["declines a second mask that may run user code", { elements: [8], otherMask: "text" }, 0],
    ["declines an accessor or missing field of an element", { elements: [8, null] }, 0],
    ["declines an element's field that is no small integer", { elements: [8, "text"] }, 0],
    ["declines a hole between the elements", { elements: [8, "hole"] }, 0],
    ["declines holes behind the elements", { elements: [8], holes: 1 }, 0],
    ["declines an array that is not dense", { elements: [8], sparse: true }, 0],
    ["declines an accessor that answers the array", { elements: [8], accessor: true }, 0],
    ["declines a marked owner", { elements: [8], markedOwner: true }, 0],
  ])("%s", (_name, scan, place) => expect(scanFinds(backend, scan)).toBe(place));
});

it("outlines only the untouched generic suffix of an authenticated scan", () => {
  const mod = neutralModule();
  const carrier: ValType = { kind: "anyref" };
  mod.types.push({ kind: "func", params: [carrier], results: [carrier] });
  const hot: NeutralInstr[] = [
    { op: "local.get", index: 0 },
    { op: "call", funcIdx: 0 },
    { op: "local.set", index: 1 },
    { op: "local.get", index: 1 },
    { op: "object.is_null" },
    { op: "i32.eqz" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [{ op: "local.get", index: 1 }, { op: "return" }],
      else: [],
    },
  ];
  const cold: NeutralInstr[] = [
    ...Array.from({ length: 80 }, (): PlainInstr => ({ op: "nop" })),
    { op: "local.get", index: 0 },
  ];
  mod.functions.push(
    { name: "scan", typeIdx: 0, exported: false, locals: [], body: [{ op: "object.null", type: COMPARABLE_OBJECT }] },
    {
      name: "caller",
      typeIdx: 0,
      exported: false,
      locals: [
        { name: "result", type: carrier },
        { name: "genericScratch", type: carrier },
      ],
      body: [...hot, ...cold],
    },
  );
  expect(outlineBackwardArrayScans(mod, undefined)).toBe(mod);
  const split = outlineBackwardArrayScans(mod, 0);
  expect(split.functions[1]!.locals.map(({ name }) => name)).toEqual(["result"]);
  expect(split.functions[1]!.body.slice(-2)).toEqual([
    { op: "local.get", index: 0 },
    { op: "call", funcIdx: 2 },
  ]);
  expect(split.functions[2]!.name).toBe("__module_cold_chunk_array_scan_1");
  expect(split.functions[2]!.body).toEqual(cold);
  mod.functions[1]!.body.push({ op: "drop" }, { op: "local.get", index: 1 });
  expect(outlineBackwardArrayScans(mod, 0)).toBe(mod);
});
