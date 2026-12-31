// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9048 — the number that one operation computes reaches the next one without a box.
import { describe, expect, it } from "vitest";
import { irVal, type IrFunction, type IrInstr, type IrValueId } from "../src/ir/nodes.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irBool } from "../src/ir/numeric/boolean-brand.js";
import { deadCode } from "../src/ir/passes/dead-code.js";
import { projectConversion } from "../src/ir/passes/project-conversion.js";
import { splitNumbers } from "../src/ir/passes/split-numbers.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const identities = createTestIrFunctionIdentityFactory("issue-9048");
const [I32, F64, CARRIER] = (["i32", "f64", "externref"] as const).map((kind) => irVal({ kind }));

/** A function of a condition, a number and another value, with the value that `numeric` or `other` gives as a join. */
class Program extends IrFunctionBuilder {
  readonly cond = this.addParam("cond", I32!);
  readonly number = this.addParam("number", F64!);
  readonly other = this.addParam("other", CARRIER!);

  readonly box = (value: IrValueId) => this.emitIntrinsic("js.number.box", [value])!;
  readonly unbox = (value: IrValueId) => this.emitIntrinsic("js.number.unbox", [value])!;
  readonly isNumber = (value: IrValueId) => this.emitIntrinsic("js.value.is_number", [value])!;
  readonly choose = (cond: IrValueId, then: () => IrValueId, otherwise: () => IrValueId, type = CARRIER!) =>
    this.emitIfElseValue(cond, then, otherwise, type);
  readonly join = () =>
    this.choose(
      this.cond,
      () => this.box(this.number),
      () => this.other,
    );
}

function functionOf(write: (b: Program) => IrValueId, resultType = CARRIER!): IrFunction {
  const b = new Program(identities.next("f"), [resultType]);
  b.openBlock();
  b.terminate({ kind: "return", values: [write(b)] });
  const fn = b.finish();
  expect(verifyIrFunction(fn)).toEqual([]);
  return fn;
}

/** Where `fn` makes its boxes: the arms around each, from the outside in. */
function boxesOf(fn: IrFunction): string[] {
  const found: string[] = [];
  const walk = (ops: readonly IrInstr[], path: string): void => {
    for (const instr of ops) {
      if (instr.kind === "if") {
        walk(instr.then, `${path}then `);
        walk(instr.else, `${path}else `);
      } else if (instr.kind === "intrinsic" && instr.id === "js.number.box") found.push(path.trim());
    }
  };
  for (const { instrs } of fn.blocks) walk(instrs, "");
  return found;
}

function verified(fn: IrFunction): IrFunction {
  expect(verifyIrFunction(fn)).toEqual([]);
  return fn;
}

describe("#9048 a join that is tested for a number", () => {
  it.each<[string, (b: Program) => IrValueId]>([
    [
      "is unboxed where it is one",
      (b) => {
        const join = b.join();
        return b.choose(
          b.isNumber(join),
          () => b.unbox(join),
          () => b.number,
          F64,
        );
      },
    ],
    [
      "is boxed in its other arm",
      (b) => {
        const join = b.choose(
          b.cond,
          () => b.other,
          () => b.box(b.number),
        );
        return b.choose(
          b.isNumber(join),
          () => b.unbox(join),
          () => b.number,
          F64,
        );
      },
    ],
  ])("%s", (_, write) => {
    expect(boxesOf(deadCode(verified(splitNumbers(functionOf(write, F64)))))).toEqual([]);
  });

  it("gets its box back where the test failed, in front of the use and at the end of the arm", () => {
    const fn = functionOf((b) => {
      const join = b.join();
      const both = b.emitBinary("i32.and", b.isNumber(join), b.isNumber(b.other), irBool());
      return b.choose(
        both,
        () => b.other,
        () => {
          b.emitIntrinsic("js.value.is_string", [join]);
          return join;
        },
      );
    });
    expect(boxesOf(verified(splitNumbers(fn)))).toEqual(["else then", "else then"]);
  });

  it.each<[string, (b: Program) => IrValueId]>([
    ["no operation tests it", (b) => b.join()],
    [
      "another use stands before the test",
      (b) => {
        const join = b.join();
        b.emitIntrinsic("js.value.is_string", [join]);
        return b.choose(
          b.isNumber(join),
          () => b.other,
          () => join,
        );
      },
    ],
    [
      "the arm of the number uses the value",
      (b) => {
        const join = b.join();
        return b.choose(
          b.isNumber(join),
          () => join,
          () => b.other,
        );
      },
    ],
    [
      "a loop would box it each time",
      (b) => {
        const join = b.join();
        const both = b.emitBinary("i32.and", b.isNumber(join), b.isNumber(b.other), irBool());
        const body = b.collectBodyInstrs(() => {
          b.choose(
            both,
            () => b.other,
            () => join,
          );
        });
        b.emitWhileLoop({ cond: [], condValue: b.cond, body });
        return b.other;
      },
    ],
    [
      "neither arm boxes a number",
      (b) => {
        const join = b.choose(
          b.cond,
          () => b.other,
          () => b.other,
        );
        return b.choose(
          b.isNumber(join),
          () => b.box(b.unbox(join)),
          () => b.other,
        );
      },
    ],
  ])("stays whole where %s", (_, write) => {
    const fn = functionOf(write);
    expect(splitNumbers(fn)).toBe(fn);
  });

  it("is a number itself where every use unboxes it", () => {
    const fn = functionOf((b) => b.unbox(b.join()), F64);
    const projected = verified(projectConversion(fn, "js.number.unbox"));
    expect(projected.blocks[0]!.instrs.at(-1)).toMatchObject({ kind: "if", resultType: F64 });
  });
});

const PROGRAM = `var out = "";
function put(v) { out += (Object.is(v, -0) ? "-0" : String(v)) + ":" + typeof v + ";"; }
var log = [], values = [1.5, -0, 3, NaN, "x", "2", true, null, undefined, 1e10,
  { valueOf: function () { log.push("v"); return 7; } }, { toString: function () { log.push("s"); return "t"; } }];
function sum(a, b, c) { return a + b + c + 1; }
function mixed(a, b, c) { return a * b - c + a; }
function whole(a, b) { return (a + b + 1) | 0; }
function kept(a, b) { var s = a + b, t = s + 1; return [s, t, s + t, typeof s].join(); }
function picked(c, a, b) { var s = c ? a + b : "none"; return s + a; }
function tested(a, b) { var s = a + b; if (typeof s === "number") return s + 1; return s + "!"; }
function looped(list, i) { var s = 0; for (var k = 0; k < 3; k++) s = s + list[i + k] + 1; return s; }
function thrown(a, b) { var s; try { s = a + b; if (s > 2) throw s; s = s + 1; } catch (e) { s = e + s; } finally { s = s + 2; } return s; }
function compared(a, b, c) { return [a + b < c, a + b === c, a + b == c, !(a + b)].join(); }
function* steps(a) { var s = a + 1 + (yield a + 1); yield s + a; }
function read(o, i) { return (o[i] + o[i + 1] + 1) | 0; }
for (var a of values)
  for (var b of values) {
    put(sum(a, b, a)); put(mixed(a, b, a)); put(whole(a, b)); put(kept(a, b)); put(picked(true, a, b)); put(picked(false, a, b));
    put(tested(a, b)); put(thrown(a, b)); put(compared(a, b, 3));
  }
for (var i = 0; i < 9; i++) { put(looped(values, i)); put(read(values, i)); }
put(read(new Float64Array([0.5, -0]), 0)); put(read(new Int32Array(3), 1)); put(read("12", 0));
var step = steps(2.5); put(step.next().value); put(step.next(4).value);
put(log.join(""));`;

describe.each(["wasmgc", "linear"] as const)("#9048 on %s", (backend) => {
  it(
    "chains of operations on any values agree with node",
    async () => {
      await agreesWithNode(PROGRAM, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
    },
    SLOW,
  );
});
