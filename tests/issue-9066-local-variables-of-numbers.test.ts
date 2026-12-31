// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9066 — a local variable of unknown type holds its number without a box.
import { describe, expect, it } from "vitest";
import { forEachBodyInstruction } from "../src/ir/core/node-questions.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irVal, type IrFunction, type IrInstr } from "../src/ir/nodes.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { deadCode } from "../src/ir/passes/dead-code.js";
import { splitNumbers } from "../src/ir/passes/split-numbers.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;

const PROGRAM = `var out = "";
function put(v) { out += (Object.is(v, -0) ? "-0" : String(v)) + ":" + typeof v + ";"; }
var log = "", list = new Int32Array(8), values = [1.5, -0, 3, NaN, "x", "2", "", true, null, undefined, 1e10,
  { valueOf: function () { log += "v"; return 7; } }, { toString: function () { log += "s"; return "t"; } }];
function unset(c) { var a, b; if (c) a = 1.5; b = a; a = b + 1; return [a - 0, b * 2].join(); }
function counted(n) { var i, s = ""; for (i = 0; i < n; i++) s = s + i; return s + i; }
function summed(a, n) { var r = a, i; for (i = 0; i < n; i = i + 1) { r = r + i; if (i == 2) r = r - a; } return r + 1; }
function swapped(a, b) { var x = a + 0, y = b + 0, t; for (var i = 0; i < 3; i++) { t = x; x = y; y = t + 1; } return [x - 1, y * 1, t + 0].join(); }
function registers(p, a) { var r1, r2; r1 = list[p]; r1 = r1 >> 2; r2 = list[r1 + a]; r2 = r2 & 255; r1 = (r1 + r2) | 0; list[r1 & 7] = r2; if (r1 == 3) r2 = "three"; return (r1 - 1) + ":" + (r2 * 1); }
function either(c, a) { var v; if (c) v = a - 1; else v = a; if (v < 5) v = v + v; return v - 0; }
function strict(a, b) { var v = a + b; return [v === 3, v == 3, v !== v, v < 4, !v, typeof v, -v, v | 0].join(); }
function caught(a) { var v = a - 1; try { v = v + 1; if (v > 1) throw v; v = v - 5; } catch (e) { v = v + e; } finally { v = v + 0.5; } return v * 2; }
function closed(a) { var v = a - 1; function up() { v = v + 1; return v; } up(); v = v * 2; return up() + v; }
function* steps(a) { var v = a - 1; while (v < 9) { v = v + 3; var got = yield v; if (got) v = got; } return v - 1; }
function named(a) { var v = a - 1; v = v + arguments.length; arguments[0] = 9; return v + a; }
function stored(a) { var v = a - 1, o = { v: v, l: [v, v] }; v = v + 1; o.w = v; return JSON.stringify(o); }
function switched(a) { var v = a - 1; switch (v) { case 0.5: v = "half"; break; case 2: v = v + 1; default: v = v + 2; } return v; }
function late(a) { var s = ""; for (var i = 0; i < 3; i++) { s = s + v + ","; var v = a - i; } return s + v; }
function shared(a) { var v = a - 1, w = v; w = w + 1; return w - v > 0 ? v * 2 : w - 1; }
function key(a) { var v = a - 1, o = { "0.5": "half", "2": "two", NaN: "none" }; o[v + 1] = v; return o[v] + "," + Object.keys(o).join(); }
function id(v) { return v; }
function returned(a) { var v = a - 1, w = v * 2; v = v + w; v = v - 0.25; return v; }
function handed(a) { var v = a - 1; v = v + id(v); v = v * 2; if (v < 9) v = v - 1; return id(v) + typeof v + [v, v].length; }
function looped(a) { var v = a - 1, s = ""; for (var i = 0; i < 3; i++) { v = v + 1; v = v * 1.5; s += id(v) + ","; } return s; }
function put2(a) { var v = a - 1; v = v + 1; v = v - 1; try { if (v > 1) throw v; } catch (e) { v = e === v ? v + 1 : "x"; } return v; }
for (var c of [true, false]) { put(unset(c)); for (var a of values) put(either(c, a)); }
put(counted(12));
for (var a of values) {
  put(summed(a, 4)); put(caught(a)); put(closed(a)); put(named(a)); put(stored(a)); put(switched(a)); put(late(a)); put(shared(a)); put(key(a));
  put(returned(a)); put(handed(a)); put(looped(a)); put(put2(a));
  for (var b of values) { put(swapped(a, b)); put(strict(a, b)); }
  for (var i = 0; i < 9; i++) { list[i] = i * 9; put(registers(i, a)); }
  var g = steps(a), r; for (i = 0; i < 6; i++) { r = g.next(i == 2 ? "4" : i); put(r.value); put(r.done); }
}
put(log);`;

describe.each(["wasmgc", "linear"] as const)("#9066 local variables on %s", (backend) => {
  it(
    "of any values agree with node",
    async () => {
      await agreesWithNode(PROGRAM, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
    },
    SLOW,
  );
});

const identities = createTestIrFunctionIdentityFactory("issue-9066");
const [I32, F64, CARRIER] = (["i32", "f64", "externref"] as const).map((kind) => irVal({ kind }));

/** Where `copied` stands an operation that takes any value from `v`: nowhere, always, or in an arm. */
type BoxedUse = "none" | "always" | "in an arm";

/** `v = box(number); w = v; return unbox(w)`, the first assignment in an arm if `rare`. */
function copied(boxedUse: BoxedUse, rare = false): IrFunction {
  const b = new IrFunctionBuilder(identities.next("f"), [F64!]);
  const number = b.addParam("number", F64!);
  b.openBlock();
  const [v, w] = ["v", "w"].map((name) => b.declareSlot(name, { kind: "externref" }));
  const arm = (body: () => void) =>
    b.emitIfStmt({ cond: b.emitConst({ kind: "i32", value: 1 }, I32!), then: b.collectBodyInstrs(body), else: [] });
  const assign = () => b.emitSlotWrite(v!, b.emitIntrinsic("js.number.box", [number])!);
  const use = () => void b.emitIntrinsic("js.value.is_string", [b.emitSlotRead(v!)]);
  if (rare) arm(assign);
  else assign();
  if (boxedUse === "always") use();
  if (boxedUse === "in an arm") arm(use);
  b.emitSlotWrite(w!, b.emitSlotRead(v!));
  const read = b.emitSlotRead(w!);
  const result = b.emitIfElseValue(
    b.emitIntrinsic("js.value.is_number", [read])!,
    () => b.emitIntrinsic("js.number.unbox", [read])!,
    () => number,
    F64!,
  );
  b.terminate({ kind: "return", values: [result] });
  return b.finish();
}

describe("#9066 the slots of a variable", () => {
  it("are a number, its test and any other value, through a copy too", () => {
    const fn = splitNumbers(copied("none"));
    expect(verifyIrFunction(fn)).toEqual([]);
    expect(fn.slots!.map(({ name, type }) => `${name}: ${type.kind}`)).toEqual([
      "v: externref",
      "w: externref",
      "v.number: f64",
      "v.isNumber: i32",
      "w.number: f64",
      "w.isNumber: i32",
    ]);
    const boxes: string[] = [];
    forEachBodyInstruction(deadCode(fn), (instr) => {
      if (instr.kind === "intrinsic" && instr.id.startsWith("js.")) boxes.push(instr.id);
    });
    expect(boxes).toEqual([]);
  });

  it("keep what else the arm of a boxed number does", () => {
    const b = new IrFunctionBuilder(identities.next("f"), [F64!]);
    const [cond, number, other] = [b.addParam("cond", I32!), b.addParam("number", F64!), b.addParam("other", CARRIER!)];
    b.openBlock();
    const slot = b.declareSlot("s", { kind: "f64" });
    const box = b.emitIntrinsic("js.number.box", [number])!;
    const join = b.emitIfElseValue(
      cond,
      () => {
        b.emitSlotWrite(slot, number);
        return box;
      },
      () => other,
      CARRIER!,
    );
    const isNumber = b.emitIntrinsic("js.value.is_number", [join])!;
    const result = b.emitIfElseValue(
      isNumber,
      () => b.emitIntrinsic("js.number.unbox", [join])!,
      () => b.emitSlotRead(slot),
      F64!,
    );
    b.terminate({ kind: "return", values: [result] });
    const fn = splitNumbers(b.finish());
    expect(verifyIrFunction(fn)).toEqual([]);
    const writes: IrInstr[] = [];
    forEachBodyInstruction(fn, (instr) => void (instr.kind === "slot.write" && writes.push(instr)));
    expect(writes).toHaveLength(1);
  });

  it.each<[BoxedUse, boolean, boolean]>([
    ["always", false, false],
    ["always", true, false],
    ["in an arm", true, false],
    ["in an arm", false, true],
    ["none", true, true],
  ])(
    "come where the reads make fewer boxes than the assignment: read %s, rare assignment %s",
    (boxedUse, rare, split) => {
      const fn = splitNumbers(copied(boxedUse, rare));
      expect(verifyIrFunction(fn)).toEqual([]);
      expect(fn.slots!.some(({ name }) => name === "v.number")).toBe(split);
    },
  );
});
