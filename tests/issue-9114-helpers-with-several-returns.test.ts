// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9114 — a small function with several returns is taken over by its callers without a box.
import { describe, expect, it } from "vitest";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irVal, type IrFunction } from "../src/ir/nodes.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { joinsInSlots } from "../src/ir/passes/joins-in-slots.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";

const SLOW = 300_000;

const PROGRAM = `var out = "", log = "";
function uint(value) { if (value >= 0) return value; return 4294967296 + value; }
function grade(v) { if (v < 1) return "low"; if (v < 2) return v; if (v === 3) return; return v - 1; }
function signed(v) { if (v === 0) { if (1 / v < 0) return "-0"; return v; } return -v; }
function nested(v) { if (typeof v === "string") { if (v === "") return 0; return v + "!"; } return uint(v); }
function thrown(v) { if (v > 2) throw "big"; if (v > 1) return v; return uint(v); }
function loops(v) { while (v > 3) { v = v - 1; if (v < 5) return v; } return -1; }
function twice(n) { if (n < 1) return 0; return 1 + twice(n - 1); }
function calls(v) { if (uint(v) > 2) return calls(1); return v; }
function chain(a, b) { var x = a, y = b, n = 0; for (var i = 0; i < 3; i++) { if (uint(x) < uint(y)) { x = uint(x) - 1; n++; } else y = grade(uint(y)); } return [x, y, n].join(); }
function picks(c, a) { var v = a - 1, w = c ? v : v + 1, z = w > 0 ? w : v; return z * 1 + ":" + w; }
var values = [0, -0, 1, 1.5, -1, 3, 4, 7, NaN, "x", "2", "", true, null, undefined, { valueOf: function () { log += "v"; return -5; } }];
for (var a of values) {
  for (var f of [uint, grade, signed, nested, thrown, loops, calls]) { try { out += Object.is(f(a), -0) ? "-0;" : f(a) + ";"; } catch (e) { out += "!" + e + ";"; } }
  for (var b of values) out += chain(a, b) + ";" + picks(b, a) + ";";
}
out += log + twice(500);`;

const identities = createTestIrFunctionIdentityFactory("issue-9114");
const [F64, CARRIER] = (["f64", "externref"] as const).map((kind) => irVal({ kind }));

describe("#9114 helpers with several returns", () => {
  it.each(["wasmgc", "linear"] as const)(
    "answer what node answers (%s)",
    async (lane) => {
      await agreesWithNode(PROGRAM, true, { ...runnerOptions(), ...laneOptions(lane) }, freshRealmOut);
    },
    SLOW,
  );

  it(
    "are taken over by a caller, whose numbers get no box",
    async () => {
      const source = `function uint(value) { if (value >= 0) return value; return 4294967296 + value; }
function less(list, n) { var c = 0, a, b; for (var i = 0; i < n; i++) { a = list[i] - 1; b = list[i + 1] - 1; if (uint(a) < uint(b)) c = c + 1; } return c; }
var out = less([1, 3, 2, 5], 3);`;
      const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
      expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
      const targets = watCallTargets(result.wat!, watFunction(result.wat!, "less"));
      expect(targets).not.toContain("uint");
      // The comparison's shortcut for two small integers would need the boxes.
      expect(targets).not.toContain("__js_try_i31_difference");
    },
    SLOW,
  );

  /** `count` times: a variable's value or a box out of an `if`, which `read` looks at. */
  function handedOn(count: number, read: "js.value.is_number" | "js.value.is_string"): IrFunction {
    const b = new IrFunctionBuilder(identities.next("g"), [F64!]);
    const number = b.addParam("number", F64!);
    b.openBlock();
    const slot = b.declareSlot("v", { kind: "externref" });
    const box = () => b.emitIntrinsic("js.number.box", [number])!;
    b.emitSlotWrite(slot, box());
    for (let i = 0; i < count; i++) {
      const value = b.emitSlotRead(slot);
      const cond = b.emitIntrinsic("js.value.is_number", [value])!;
      b.emitIntrinsic(read, [b.emitIfElseValue(cond, () => value, box, CARRIER!)]);
    }
    b.terminate({ kind: "return", values: [number] });
    return b.finish();
  }

  it.each([
    [1, "js.value.is_number", 1],
    [1, "js.value.is_string", 0],
    [100, "js.value.is_number", 32],
  ] as const)("%i values that an `if` hands on to %s become %i variables", (count, read, added) => {
    const after = joinsInSlots(handedOn(count, read));
    expect(verifyIrFunction(after)).toEqual([]);
    expect(after.slots!.length).toBe(1 + added);
  });
});
