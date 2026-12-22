// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8391 (GitHub report 7077) — on the Prepared path a function-level local created with a primitive and later stored a
// value of another known type (`let y = 1; y = "one"`) aborted its function: the store refused with `assignment to "y"
// (f64) got string`. It now lives on the dynamic carrier; a local whose stores all keep its type stays typed.
import { afterEach, describe, expect, it, vi } from "vitest";
import { compile, type Test262CompileOptions } from "../src/test262/test262-prepared-entry.js";
import { abortBodies, agreesWithNode, preparedOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const script = (): Test262CompileOptions => ({ ...preparedOptions(), skipSemanticDiagnostics: true });

const RETYPED = `var out = "";
function show(v) { return typeof v + ":" + v + ","; }
function assigned() { let y = 1; y = "one"; return y; }
function compound() { var s = 0; s += "ab"; return s; }
function toBoolean() { let z = 1; z = true; return z; }
function toNumber() { let z = true; z = 5; return z + 1; }
function updated() { let b = true; b++; return b; }
function toObject() { let z = 1; z = { k: 3 }; return z.k; }
function branch(c) { let y = 1; if (c) y = "one"; return y; }
function copied() { let a = 1, b = 2; a = "x"; b = a; return b; }
function looped() { let y = 0; for (let i = 0; i < 3; i++) { if (i === 2) y = "end"; else y = i; } return y; }
out += show(assigned()) + show(compound()) + show(toBoolean()) + show(toNumber()) + show(updated());
out += show(toObject()) + show(branch(true)) + show(branch(false)) + show(copied()) + show(looped());
out += typeof assigned();`;

describe("#8391 a local stored a value of another known type lives on the dynamic carrier", () => {
  it("keeps the stored value and its type: no abort, agrees with node", async () => {
    expect(await abortBodies(RETYPED, script())).toEqual([]);
    await agreesWithNode(RETYPED, true, script());
  }, 240_000);

  it("keeps a local typed whose stores all have its first type", async () => {
    await yieldToRpc();
    const source = `function f() { var n = 0; for (var i = 0; i < 3; i++) { n = i * 2; n += 1; } return n; }
      function g() { var r = 0; for (var i = 0; i < 3; i++) { r = i; if (i === 1) r = "s"; } return r; }
      var out = f() + g();`;
    const result = await compile(source, { ...script(), emitWat: true } as Test262CompileOptions);
    const slots = [...(result.wat ?? "").matchAll(/\(local \$\$slot_([nr]) ([^\n]+)\)/g)].map((m) => [m[1], m[2]]);
    expect(slots).toContainEqual(["n", "f64"]);
    expect(slots.some(([name]) => name === "r")).toBe(true);
    expect(slots).not.toContainEqual(["r", "f64"]);
  }, 120_000);
});
