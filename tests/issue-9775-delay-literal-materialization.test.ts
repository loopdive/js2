// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";

const source = `
var out = "";
function mark(v) { out += v + ";"; return v; }
function make(input) { return { kind: "sum", amount: Number(input) }; }
function single(input) { return { value: input }; }
var seen = 0;
Object.defineProperty(Object.prototype, "amount", {set(v){seen++;}, configurable:true});
var a = make({ valueOf() { mark("valueOf"); return 17; } });
var b = make("-0");
mark(Object.keys(a).join()); mark(a.amount); mark(1 / b.amount);
mark(single(a).value === a); mark(single(a) !== single(a));
mark(seen); delete Object.prototype.amount;
function nested(o) {
  return { before: mark(o.x), inner: { a: mark(o.x), b: mark(o.y) }, after: mark(o.x) };
}
var count = 0;
var arg = { get x(){ return ++count; }, get y(){ return mark("Y"); } };
mark(JSON.stringify(nested(arg)));
try { nested({x:1, get y(){ throw "stop"; }}); } catch (e) { mark(e); }
var key = { toString() { return mark("first"); } };
var obj = {first: mark(1), [key]: mark(2), last: mark(3)};
mark(JSON.stringify(obj));
var proto = { z: "z" };
var home = {x: mark("x"), __proto__: proto, read(){ return super.z; }, end: mark("end")};
mark(home.read());
`;

describe("#9775 escaping data literals", () => {
  for (const backend of ["wasmgc", "linear"] as const) {
    it(backend, async () => {
      await agreesWithNode(source, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
    });
  }

  it("uses a single prepared table for a converted number and for a singleton", async () => {
    const { wat, errors } = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
    expect(errors.filter((e) => e.severity !== "warning")).toEqual([]);
    for (const name of ["single", "make"]) {
      const body = watFunction(wat!, name);
      expect(body.match(/\barray\.new_fixed \d+ 8\b/g), name).toHaveLength(1);
      expect(watCallTargets(wat!, body), name).not.toContain("__ordinary_object_define_data");
    }
  });
});
