// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it, vi } from "vitest";
import { registerNumberSlots } from "../src/backend/wasmgc/program/number-projection.js";
import { specializeNumberRegions } from "../src/backend/wasmgc/program/number-regions.js";
import * as emitter from "../src/emit/binary.js";
import type { Instr, ValType } from "../src/ir/types.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { walkChildren } from "../src/wasm/model/instruction-walk.js";
import { STABLE_FUNC_BASE } from "../src/wasm/physical/function-handles.js";
import { neutralModule, onColumns } from "./helpers/neutral-programs.js";
import { compileFixture } from "./helpers/prepared-ascii-scanner.js";
import { codeOf, lastEmitted } from "./helpers/emitted-module.js";

const carrier: ValType = { kind: "anyref" };
const double: ValType = { kind: "f64" };
const box = (value: number, ordinal = 0): NeutralInstr[] => [
  { op: "f64.const", value },
  { op: "call", funcIdx: STABLE_FUNC_BASE + ordinal },
  { op: "drop" },
];

function fold(body: NeutralInstr[], boxer: number | null = 2, result: ValType = carrier) {
  const mod = neutralModule();
  mod.types.push(
    { kind: "struct", name: "Number", fields: [{ name: "value", type: double, mutable: false }] },
    { kind: "func", params: [carrier], results: [{ kind: "i32" }] },
    { kind: "func", params: [carrier], results: [double] },
    { kind: "func", params: [double], results: [result] },
    { kind: "func", params: [], results: [] },
  );
  for (const typeIdx of [1, 2, 3, 3])
    mod.functions.push({
      name: "callee" + mod.functions.length,
      typeIdx,
      exported: false,
      locals: [],
      body: [{ op: "unreachable" }],
    });
  mod.functions.push({ name: "subject", typeIdx: 4, exported: false, locals: [], body });
  mod.funcOrdinalToPosition.push(2, 3, 0, 1);
  registerNumberSlots(mod.types, {
    isNumber: 0,
    unboxNumber: 1,
    primitiveTests: [],
    boxedNumber: 0,
    ...(boxer === null ? {} : { boxNumber: boxer }),
  });
  const before = structuredClone(body);
  const out = onColumns((packed) => specializeNumberRegions(mod, packed), mod);
  expect(body).toEqual(before);
  return out.functions[4]!.body;
}

it("folds exact signed i31 literals in nested blocks without a Number test", () => {
  const values = [-1073741824, -1, 0, 1, 1073741823];
  const nested = (body: NeutralInstr[]): NeutralInstr[] => [{ op: "block", blockType: { kind: "empty" }, body }];
  expect(fold(nested(values.flatMap((x) => box(x))))).toEqual(
    nested(
      values.flatMap((value): NeutralInstr[] => [{ op: "i32.const", value }, { op: "integer.box" }, { op: "drop" }]),
    ),
  );
});

it("retains the original representation outside the exact i31 domain", () => {
  const body = [-1073741825, 1073741824, -0, NaN, Infinity, -Infinity, 0.5, -1.25].flatMap((x) => box(x));
  expect(fold(body)).toEqual(body);
});

it("requires the registered native boxer and its closed signature", () => {
  const direct = box(42);
  direct[1] = { op: "call", funcIdx: 2 };
  expect(fold(direct)).toEqual([{ op: "i32.const", value: 42 }, { op: "integer.box" }, { op: "drop" }]);
  const separated = box(42);
  separated.splice(1, 0, { op: "f64.neg" });
  expect(fold(separated)).toEqual(separated);
  expect(fold(box(42, 1))).toEqual(box(42, 1));
  expect(fold(box(42), null)).toEqual(box(42));
  expect(fold(box(42), 2, { kind: "externref" })).toEqual(box(42));
});

it("preserves numeric carriers through aliases, loop backedges, calls and signed boundaries", async () => {
  const numbers = [
    "-1073741825",
    "-1073741824",
    "-1073741823",
    "-1",
    "-0",
    "0",
    "1",
    "1073741822",
    "1073741823",
    "1073741824",
    "1.75",
    "-0.125",
    "Infinity",
    "-Infinity",
    "NaN",
  ];
  // The string arm requires a JS carrier. Number and undefined alone can share an unboxed f64 result.
  // The key of `keep` is not known, so the program has the runtime of ordinary objects, which tells the pass its boxer.
  const source = `
var keep={};
 function choose(i){ switch(i){
   case -1: return "42";
   ${numbers.map((x, i) => "case " + i + ": return " + x + ";").join("\n")}
   default: return undefined;
 } }
 function update(box,v){box.x=v;}
 export function probe(i,mode){
   var box={x:choose(i)};
   keep["k"+mode]=box.x;
   var value=box.x,alias=value;
   for(var j=0;j<mode;j++){
     update(box,choose((i+j+1)%${numbers.length}));
     value=box.x;
   }
   if(mode===1)return +alias;
   return +value;
 }
 `;
  const driver =
    'import {probe} from "./scanner.mjs"; export function run(i:number,m:number):number{return +probe(i,m);}';
  const spy = vi.spyOn(emitter, "emitBinary");
  const folded: number[] = [];
  function inspect(ops: Instr[]) {
    for (const [i, op] of ops.entries()) {
      if (op.op === "i32.const" && ops[i + 1]?.op === "ref.i31") folded.push(op.value);
      walkChildren(op, inspect);
    }
  }
  const result = await compileFixture(source, driver).finally(() => {
    const mod = lastEmitted(spy);
    spy.mockRestore();
    const choose = mod && codeOf(mod, "choose");
    if (choose) inspect(choose.body);
  });
  if (!result.success) throw Error(JSON.stringify(result.errors));
  expect(requiredPreparedEmission(result)?.target).toBe("standalone");
  expect(requiredPreparedAbortBodies(result)).toEqual([]);
  expect(folded).toEqual(expect.arrayContaining([-1073741824, 1073741823]));
  const mod = new WebAssembly.Module(result.binary as BufferSource);
  expect(WebAssembly.Module.imports(mod)).toEqual([]);
  const e = new WebAssembly.Instance(mod).exports;
  (e.__module_init as undefined | (() => void))?.();
  const run = e.run as (i: number, m: number) => number;
  expect(run(-1, 0)).toBe(42);
  expect(run(numbers.length, 0)).toBeNaN();
  for (let i = 0; i < numbers.length; i++)
    for (const m of [0, 1, 2, 4]) {
      const expected = Number(numbers[(i + (m === 1 ? 0 : m)) % numbers.length]);
      expect(run(i, m), numbers[i] + " mode " + m).toBe(expected);
    }
}, 90000);
