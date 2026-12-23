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

// The checker types these stores (or the first value) as a union, whose parts say what may be stored.
const UNIONS = `var out = "";
function show(v) { return typeof v + ":" + v + ","; }
function oneType(c) { let y = 1; y = c ? "a" : "b"; return y; }
function nested(c) { let y = 0; y = c === 1 ? "a" : c === 2 ? "b" : "c"; return y; }
function throughConst(c) { const s = c ? "a" : "b"; let y = 1; y = s; return y; }
function unionFirst(c) { let y = c ? 1 : 2; y = "s"; return y; }
function unionStringFirst(c) { let y = c ? "a" : "b"; y = 5; return y; }
function twoTypes(c) { let y = 1; y = c ? "one" : 2; return y; }
function orNull(c) { let y = 1; y = c ? null : 5; return y; }
function orUndefined(c) { let y = 1; y = c ? undefined : 5; return y; }
function orBoolean(c) { let y = 1; y = c ? true : 5; return y; }
function logicalOr() { let y = 0; y = y || "d"; return y; }
function logicalAnd() { let y = 1; y = y && "d"; return y; }
function unionLocal(c) { let u = c ? "a" : 1; let y = 1; y = u; return y; }
out += show(oneType(true)) + show(oneType(false)) + show(nested(2)) + show(throughConst(true));
out += show(unionFirst(true)) + show(unionStringFirst(true)) + show(twoTypes(true)) + show(twoTypes(false));
out += show(orNull(true)) + show(orNull(false)) + show(orUndefined(true)) + show(orUndefined(false));
out += show(orBoolean(true)) + show(orBoolean(false)) + show(logicalOr()) + show(logicalAnd());
out += show(unionLocal(true)) + show(unionLocal(false));`;

describe("#8391 a local stored a value of another known type lives on the dynamic carrier", () => {
  it("keeps the stored value and its type: no abort, agrees with node", async () => {
    expect(await abortBodies(RETYPED, script())).toEqual([]);
    await agreesWithNode(RETYPED, true, script());
  }, 240_000);

  it("widens for a union that holds another type", async () => {
    expect(await abortBodies(UNIONS, script())).toEqual([]);
    await agreesWithNode(UNIONS, true, script());
  }, 240_000);

  it("keeps a local typed whose stores all have its first type", async () => {
    await yieldToRpc();
    // Names no runtime helper uses for a local: the slots are read from the whole module.
    const source = `function f() { var keptSum = 0; for (var i = 0; i < 3; i++) { keptSum = i * 2; keptSum += 1; } return keptSum; }
      function g() { var retyped = 0; for (var i = 0; i < 3; i++) { retyped = i; if (i === 1) retyped = "s"; } return retyped; }
      function h(c) { let keptUnion = c ? 1 : 2; keptUnion = c ? 3 : 4; return keptUnion; }
      var out = f() + h(true) + g();`;
    const result = await compile(source, { ...script(), emitWat: true } as Test262CompileOptions);
    const slots = [...(result.wat ?? "").matchAll(/\(local \$\$slot_(keptSum|keptUnion|retyped) ([^\n]+)\)/g)];
    // (#7682) `eqref` is the dynamic carrier of a closed module: `projectClosedEqref` narrows its `anyref`.
    expect(slots.map(([, name, type]) => `${name}:${type}`).sort()).toEqual([
      "keptSum:f64",
      "keptUnion:f64",
      "retyped:eqref",
    ]);
  }, 120_000);
});
