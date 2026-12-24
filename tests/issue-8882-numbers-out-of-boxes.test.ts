// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8882 — A variable of no known type keeps a computed Number beside its dynamic value, so a loop that computes on it
// makes no box. The answers are node's; the boxes are counted in the IR and in the module.
import { describe, expect, it } from "vitest";
import { numberHomesOf } from "../src/ir/analysis/number-homes.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { type IrFunction, type IrValueId, forEachInstrDeep, irVal } from "../src/ir/nodes.js";
import { createGvnCounters } from "../src/ir/passes/gvn-core.js";
import { splitBoxedNumbers } from "../src/ir/passes/split-boxed-numbers.js";
import { runHygienePassesIr } from "../src/ir/prepared-program/program-middleend-ir.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import { agreesWithNode, freshRealmOut, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";

const ids = createTestIrFunctionIdentityFactory("split-boxed-numbers");
const F64 = irVal({ kind: "f64" });
const I32 = irVal({ kind: "i32" });
const REF = irVal({ kind: "externref" });

/** A function of a carrier and an i32 with one dynamic variable, whose loop runs `build`. */
function loopOf(build: (b: IrFunctionBuilder, slot: number, value: IrValueId, flag: IrValueId) => IrValueId) {
  const b = new IrFunctionBuilder(ids.next("f"), [F64]);
  const [value, flag] = [b.addParam("value", REF), b.addParam("flag", I32)];
  const slot = b.declareSlot("v", { kind: "externref" });
  const result = b.declareSlot("result", { kind: "f64" });
  b.openBlock();
  const body = b.collectBodyInstrs(() => b.emitSlotWrite(result, build(b, slot, value, flag)));
  b.emitWhileLoop({ cond: [], condValue: flag, body });
  b.terminate({ kind: "return", values: [b.emitSlotRead(result)] });
  const fn = b.finish();
  expect(verifyIrFunction(fn)).toEqual([]);
  return fn;
}

const number = (b: IrFunctionBuilder, value: number) => b.emitConst({ kind: "f64", value }, F64);
const box = (b: IrFunctionBuilder, value: IrValueId) => b.emitIntrinsic("js.number.box", [value]);
/** The Number of `value`, and -1 for anything else. */
const numberOr = (b: IrFunctionBuilder, value: IrValueId) =>
  b.emitIfElseValue(
    b.emitIntrinsic("js.value.is_number", [value]),
    () => b.emitIntrinsic("js.number.unbox", [value]),
    () => number(b, -1),
    F64,
  );

function kindsOf(fn: IrFunction): string[] {
  const kinds: string[] = [];
  const split = splitBoxedNumbers(fn);
  expect(verifyIrFunction(split)).toEqual([]);
  const clean = runHygienePassesIr(split, undefined, "on", createGvnCounters());
  for (const instr of clean.blocks[0]!.instrs)
    forEachInstrDeep(instr, (i) => kinds.push(i.kind === "intrinsic" ? i.id : i.kind));
  return kinds;
}

describe("#8882 — a Number beside its dynamic value", { timeout: 600_000 }, () => {
  it("hands a written Number on without its box, and answers the test at compile time", () => {
    const kinds = kindsOf(
      loopOf((b, slot) => {
        b.emitSlotWrite(slot, box(b, number(b, 7)));
        return numberOr(b, b.emitSlotRead(slot));
      }),
    );
    expect(kinds).not.toContain("js.number.box");
    expect(kinds).not.toContain("js.number.unbox");
    expect(kinds).not.toContain("if");
  });

  it("asks a merged variable for its flag, and keeps the other value beside it", () => {
    const fn = loopOf((b, slot, value, flag) => {
      b.emitSlotWrite(slot, value);
      const then = b.collectBodyInstrs(() => b.emitSlotWrite(slot, box(b, number(b, 7))));
      b.emitIfStmt({ cond: flag, then, else: [] });
      return numberOr(b, b.emitSlotRead(slot));
    });
    expect([...numberHomesOf(fn).slots]).toEqual([0]);
    const kinds = kindsOf(fn);
    expect(kinds.filter((kind) => kind === "js.number.box")).toEqual([]);
    // Once for the parameter, which can be anything.
    expect(kinds.filter((kind) => kind === "js.value.is_number")).toHaveLength(1);
  });

  it("leaves a variable alone that no operator asks for its Number", () => {
    const fn = loopOf((b, slot, value) => {
      b.emitSlotWrite(slot, box(b, number(b, 7)));
      b.emitIntrinsic("js.value.strict_eq", [b.emitSlotRead(slot), value]);
      return number(b, 0);
    });
    expect(numberHomesOf(fn).slots.size).toBe(0);
    expect(splitBoxedNumbers(fn)).toBe(fn);
  });

  it("leaves a variable alone that no loop computes", () => {
    const b = new IrFunctionBuilder(ids.next("f"), [F64]);
    const slot = b.declareSlot("v", { kind: "externref" });
    b.openBlock();
    b.emitSlotWrite(slot, box(b, number(b, 7)));
    b.terminate({ kind: "return", values: [numberOr(b, b.emitSlotRead(slot))] });
    const fn = b.finish();
    expect(splitBoxedNumbers(fn)).toBe(fn);
  });

  it("makes no box in a loop that computes on untyped variables", async () => {
    await yieldToRpc();
    const source = `function sum(n, step) { var s = 0, i = 0; while (i < n) { s = s + i * step; i = i + 1; } return s; }
var out = sum(10, 2) + sum("4", { valueOf: function () { return 3; } });`;
    const { success, wat } = await compile(source, {
      ...runnerOptions(),
      emitWat: true,
    });
    expect(success).toBe(true);
    const calls = watCallTargets(wat!, watFunction(wat!, "sum"));
    // The one box of the answer.
    expect(calls.filter((name) => name === "__box_number").length).toBeLessThanOrEqual(1);
  });

  it("agrees with node where a variable changes its kind in loops, branches and handlers", () =>
    agreesWithNode(
      `var trace = "", out = "";
function mk(v) { return { valueOf: function () { trace += "v"; return v; } }; }
function show(v) { return v === 0 && 1 / v < 0 ? "-0" : typeof v + (typeof v == "object" && v !== null ? "" : String(v)); }
var FUNCTIONS = [
  function (a, b, c) { for (var i = 0; i < 2; i++) { for (var j = 0; j < 4; j++) a = (a << 1) - (b + c); c <<= 1; } return [a, b, c]; },
  function (a, b, c) { for (var i = 0; i < 3; i++) { b = c + a; a = i ? b | 0 : "s"; c = a + b + 1; } return [a, b, c]; },
  function (a, b, c) { for (var i = 0; i < 3; i++) { b = c ? i * 2 : i + 1; a = b + c; c = b & 1 ? b : "k"; } return [a, b, c]; },
  function (a, b, c) { var u = c; for (var i = 0; i < 3; i++) { u = c; c = u - 1; u = u + "" + c; } return [u, a, c]; },
  function (a, b, c) { for (var i = 0; i < 4; i++) { try { a = a * 2; if (i == 2) throw a; a = a + ""; } catch (e) { b = e + 1; } finally { a = +a - 1; } } return [a, b, c]; },
  function (a, b, c) { var z = a - 1; if (b) z = "z"; else if (c) z = c * 2; return [z + 1, z == z, [z, z] + typeof z, z]; },
  function (a, b, c) { var z = -a; z = z * 0; b = z; c = [z, b]; return [1 / z, 1 / b, z, c.length, z === b, typeof z]; },
  function (a, b, c) { var z = a * 1; function f() { return z; } z = z + 1; return [f(), z, f() == z]; },
  function (a, b, c) { var o = { n: a - 0 }; o.n = o.n + 1; var z = o.n; o.n = "x"; return [z, o.n, o.n + z]; },
  function (a, b, c) { outer: for (;;) { a = a - 1; for (;;) { b = a; if (a > 0) continue outer; break outer; } } return [a, b, c]; },
  function (a, b, c) { switch (b) { case null: a = a - 1; case true: a = a + "" + 1; break; default: a = a * 2; } return [a, b, c]; },
  function (a, b, c) { var z = b ? a - 1 : c; var y = z + z + a; return [z, y, isNaN(z) ? "n" : z]; }];
var VALUES = [[-5, undefined, mk(3)], [5, null, "8"], [2.5, true, 7], ["3", 3, mk("4")], [NaN, "", -0], [1073741824, 1, 2147483648]];
for (var k = 0; k < FUNCTIONS.length; k++) for (var n = 0; n < VALUES.length; n++) {
  out += k + ":" + FUNCTIONS[k](VALUES[n][0], VALUES[n][1], VALUES[n][2]).map(show).join() + trace + ";";
  trace = "";
}`,
      true,
      runnerOptions(),
      freshRealmOut,
    ));

  it("agrees with node where something else can see or change the variable", () =>
    agreesWithNode(
      `var trace = "", out = "";
function mk(v) { return { valueOf: function () { trace += "v"; return v; } }; }
function show(v) { return v === 0 && 1 / v < 0 ? "-0" : typeof v + (typeof v == "object" && v !== null ? "" : String(v)); }
var same = {};
var FUNCTIONS = [
  function (a, b) { function set(v) { a = v; } for (var i = 0; i < 4; i++) { a = a - 1; if (i == 1) set("7"); if (i == 2) set(b); } return [a]; },
  function (a, b) { function* g() { for (var i = 0; i < 3; i++) { a = a * 2; b = yield a; a = a - b; } } var it = g(); return [it.next().value, it.next(3).value, it.next("4").value, a, b]; },
  function (a, b) { for (var i = 0; i < 4; i++) { switch (i) { case 0: a = a - 1; case 1: a = i ? a + "s" : a * 2; break; case 2: b = a; a = i * 1.5; continue; default: b = b + a; } a = a + b; } return [a, b]; },
  function (a, b) { for (var i = 0; i < 4; i++) { try { a = a - 1; if (i & 1) throw a; a = "t" + a; } catch (e) { b = e - 1; continue; } finally { a = i == 3 ? same : b - i; } } return [a === same, b]; },
  function (a, b) { for (var i = 0; i < 3; i++) { try { a = i * 2; a = a - b; a = [a]; } catch (e) { b = a; } } return [a, b]; },
  function (a, b) { var z = b; for (var i = 0; i < 5; i++) { z = z - 0; a = z; z = i == 2 ? same : z * -0; if (z === same) { b = z === same; z = 3; } } return [a, b, z, 1 / z]; },
  function (a, b) { var z = 9007199254740991; for (var i = 0; i < 4; i++) { a = z + i; z = z * 2 + (a - a); b = z % 7; if (i == 3) z = a / 0; } return [a, b, z, z - z]; },
  function (a, b) { var t = a, u = b; for (var i = 0; i < 5; i++) { var h = t; t = u; u = h; t = t - 1; } return [t, u]; },
  function (a, b) { var n = 0; do { a = a - 1; b = a; if (a > 3 && ++n < 5) continue; a = -a; break; } while (b); return [a, b]; }];
var VALUES = [[5, 2], ["6", mk(3)], [mk(7), "x"], [-0, null], [NaN, undefined], [Infinity, true], [9007199254740993, -1], [2.5, 4294967296], [5n, 2n], [5n, 1], ["", 3n]];
for (var k = 0; k < FUNCTIONS.length; k++) for (var n = 0; n < VALUES.length; n++) {
  try { out += k + ":" + FUNCTIONS[k](VALUES[n][0], VALUES[n][1]).map(show).join(); } catch (e) { out += e instanceof TypeError; }
  out += trace + ";";
  trace = "";
}`,
      true,
      runnerOptions(),
      freshRealmOut,
    ));
});
