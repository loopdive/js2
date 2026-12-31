// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { predicateShape, projectPredicateInputs } from "../src/backend/wasmgc/program/predicate-entries.js";
import { predicateFlow } from "../src/backend/wasmgc/program/predicate-flow.js";
import * as emitter from "../src/emit/binary.js";
import { absoluteFuncIndex } from "./helpers/absolute-func-index.js";
import type { WasmModule } from "../src/ir/types.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { STABLE_FUNC_BASE } from "../src/wasm/physical/function-handles.js";
import { indexPhysicalTypes } from "../src/wasm/physical/type-layout.js";
import { neutralModule } from "./helpers/neutral-programs.js";
import { compileFixture } from "./helpers/prepared-ascii-scanner.js";
import { lastEmitted } from "./helpers/emitted-module.js";
import { counter } from "./helpers/prepared-wasm-counter.js";

const source = `
var Gate = function() { this.trace = 0; };
var methods = Gate.prototype;
methods.select = function(a,b,base) {
  var score = base;
  if (a) score += 1;
  if (b) score += 2;
  return score;
};
methods.pair = function(base) { return this.select(true, false, base); };
methods.left = function(flag, base) { return this.select(true, flag, base); };
methods.right = function(flag, base) { return this.select(flag, false, base); };
methods.same = function(base) { return this.select(false, false, base); };
function exercise() {
  var g = new Gate();
  var score = g.pair(10) + g.left({},20) + g.right("",30) + g.same(40);
  var replacement = function(a,b,base) {
    if (arguments.length !== 3 || this !== g) throw 91;
    this.trace = this.trace*10 + 2;
    if (a !== true || b !== false || base !== 50) throw 92;
    return "replacement";
  };
  Object.defineProperty(g, "select", {configurable:true, get:function() {
    this.trace = this.trace*10 + 1;
    delete this.select;
    return replacement;
  }});
  if (g.pair(50) !== "replacement" || g.trace !== 12) throw 93;
  if (g.pair(60) !== 61) throw 94;
  g.select = function(a,b,base) {
    if (base === 70 && a === true && b === "x") return 7;
    if (base === 80 && a === null && b === false) return 8;
    if (base === 90 && a === false && b === false) return 9;
    throw 95;
  };
  return score + g.trace + g.left("x",70) + g.right(null,80) + g.same(90);
}
`;

function instrument(captured: WasmModule) {
  const mod = structuredClone(captured);
  const types = indexPhysicalTypes(mod.types).entries;
  const sites = (key: string) => ({ hit: counter(mod, key + "Hit"), miss: counter(mod, key + "Miss") });
  const pair = sites("pair"),
    left = sites("left"),
    right = sites("right");
  for (const fn of mod.functions) {
    const sig = types[fn.typeIdx]?.definition;
    if (
      !fn.name.startsWith("__guarded_method_") ||
      sig?.kind !== "func" ||
      sig.params.length !== 5 ||
      sig.params[4]?.kind === "i32"
    )
      continue;
    const a = sig.params[2]?.kind === "i32",
      b = sig.params[3]?.kind === "i32";
    if (!a && !b) continue;
    const { hit, miss } = a ? (b ? pair : left) : right;
    const block = fn.body[0];
    if (block?.op !== "block") continue;
    const dest = block.body.findIndex(
      (op) =>
        (op.op === "call" || op.op === "return_call") &&
        mod.functions[absoluteFuncIndex(mod, op.funcIdx)]?.name.includes("__bits"),
    );
    if (dest < 0) continue;
    block.body.splice(dest, 0, ...hit);
    fn.body.splice(1, 0, ...miss);
  }
  return new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)));
}

it("carries adjacent Boolean arguments across a guarded call and restores the original values on a miss", async () => {
  const spy = vi.spyOn(emitter, "emitBinary");
  try {
    const result = await compileFixture(
      source + "\nexport function test() { return +exercise(); }",
      'import { test } from "./scanner.mjs"; export function run():number { return +test(); }',
    );
    expect(result.errors.map((e) => e.message)).toEqual([]);
    const mod = lastEmitted(spy);
    if (!mod) throw new Error("Missing Wasm");
    const oracle = runInNewContext('"use strict";' + source + "exercise()");
    const observed = instrument(mod);
    for (const wasm of [new WebAssembly.Module(Uint8Array.from(result.binary)), observed]) {
      const { exports } = new WebAssembly.Instance(wasm);
      (exports.__module_init as () => void)();
      expect((exports.run as () => number)()).toBe(oracle);
      if (wasm === observed) {
        for (const [name, count] of Object.entries({
          // Both arguments of same() come from one shared Boolean.
          pairHit: 3,
          pairMiss: 2,
          leftHit: 1,
          leftMiss: 1,
          rightHit: 1,
          rightMiss: 1,
        })) {
          expect((exports[name] as WebAssembly.Global).value, name).toBe(count);
        }
      }
    }
  } finally {
    spy.mockRestore();
  }
}, 120_000);

it("keeps a nonzero i32 only for exclusive branch uses and stops at an unknown argument producer", () => {
  const mod = neutralModule();
  for (const name of ["check", "box", "other"])
    mod.functions.push({ name, typeIdx: 0, locals: [], body: [], exported: false });
  mod.funcOrdinalToPosition.push(1, 0, 2);
  const check: NeutralInstr = { op: "call", funcIdx: 0 };
  const box: NeutralInstr = { op: "call", funcIdx: STABLE_FUNC_BASE };
  const get = (index: number): NeutralInstr => ({ op: "local.get", index });
  const eqz: NeutralInstr = { op: "i32.eqz" };
  const drop: NeutralInstr = { op: "drop" };
  const n: NeutralInstr = { op: "i32.const", value: -7 };
  const shape = predicateShape(
    mod,
    [
      get(1),
      check,
      { op: "if", blockType: { kind: "empty" }, then: [] },
      get(2),
      check,
      eqz,
      drop,
      get(2),
      check,
      n,
      { op: "i32.add" },
      drop,
    ],
    2,
    { box: STABLE_FUNC_BASE, check: STABLE_FUNC_BASE + 1 },
  );
  const direct: NeutralInstr[] = [n, box, n, { op: "call", funcIdx: 1 }];
  expect(projectPredicateInputs(shape, 2, direct)).toEqual([2, 1]);
  expect(direct).toEqual([n, n, eqz, eqz]);

  const unknown: NeutralInstr[] = [n, box, { op: "call", funcIdx: STABLE_FUNC_BASE + 2 }];
  expect(projectPredicateInputs(shape, 2, unknown)).toEqual([]);
  const tee: NeutralInstr = { op: "local.tee", index: 3 };
  const set: NeutralInstr = { op: "local.set", index: 3 };
  const one: NeutralInstr = { op: "i32.const", value: 1 };
  const wrongLocal: NeutralInstr[] = [n, box, tee, get(4)];
  expect(projectPredicateInputs(shape, 2, wrongLocal)).toEqual([1]);
  expect(wrongLocal).toEqual([n, box, set, one, get(4)]);
  const shared: NeutralInstr[] = [n, box, tee, get(3)];
  expect(projectPredicateInputs(shape, 2, shared)).toEqual([2, 1]);
  expect(shared).toEqual([n, box, set, one, one]);

  const probe: NeutralInstr = { op: "call", funcIdx: 2 };
  const branch = (then: NeutralInstr[]): NeutralInstr => ({ op: "if", blockType: { kind: "empty" }, then });
  const prefix = [n, box, set, one, branch([probe, drop])];
  const repeated = [...prefix, get(3), get(3)];
  expect(projectPredicateInputs(shape, 2, repeated)).toEqual([2, 1]);
  expect(repeated).toEqual([...prefix, one, one]);
  for (const change of [
    [get(4), set],
    [get(4), tee, drop],
  ]) {
    const changed = [...prefix, one, branch([one, branch(change)]), get(3), get(3)];
    expect(projectPredicateInputs(shape, 2, changed)).toEqual([]);
  }
});

it("proves a copied parameter only after flow has checked every use of its local", () => {
  const mod = neutralModule();
  for (const name of ["check", "box", "guarded"])
    mod.functions.push({ name, typeIdx: 0, locals: [], body: [], exported: false });
  const helpers = { check: 0, box: 1 };
  const predicate: NeutralInstr = { op: "call", funcIdx: 2 };
  const get = (index: number): NeutralInstr => ({ op: "local.get", index });
  const set: NeutralInstr = { op: "local.set", index: 2 };
  const check: NeutralInstr = { op: "call", funcIdx: 0 };
  const drop: NeutralInstr = { op: "drop" };
  const body = [get(1), set, get(2), check, drop, predicate, set, get(2), check, drop];
  expect(predicateShape(mod, body, 1, helpers)).toBeUndefined();
  const flow = predicateFlow(mod, helpers, (op) => op === predicate);
  const projected = (ops: NeutralInstr[]) =>
    flow(
      { name: "target", typeIdx: 0, locals: [{ name: "copy", type: { kind: "anyref" } }], body: ops, exported: false },
      2,
    );
  const bits = predicateShape(mod, projected(body).body, 1, helpers);
  expect(bits?.parameters).toEqual(new Set([1]));
  expect(bits?.needsBit).toEqual(new Set([1]));
  const escaping = projected([...body, get(2), drop]);
  expect(predicateShape(mod, escaping.body, 1, helpers)).toBeUndefined();
});
