// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";

const source = `
var out = "";
var n = 0;
var input = { get x() { out += "x"; return ++n; }, get y() { out += "y"; return ++n; } };
function action(o) { return { type: o.x }; }
function pair(o) { return { type: o.x, extra: o.y }; }
function caught(o) {
  try { return { type: o.x, extra: o.y }; } catch (e) { out += e; }
}
Object.defineProperty(Object.prototype, "type", { set(v) { out += "setter"; }, configurable:true });
var first = action(input);
var second = pair(input);
out += first.type;
out += JSON.stringify(second);
try {
  pair({ get x() { out += "first"; return 0; }, get y() { out += "second"; throw "late"; } });
} catch (e) { out += e; }
caught({ get x() { out += "before"; throw "stop"; }, get y() { out += "after"; } });
var duplicate = { type: input.x, type: input.y };
out += JSON.stringify(duplicate);
delete Object.prototype.type;
class Visible { a = 1; b = 2; c = 3; d = 4; e = observe(this); }
function observe(self) { return Object.keys(self).join(); }
out += new Visible().e;
`;

describe("#9860 literal values produced by calls", () => {
  for (const backend of ["wasmgc", "linear"] as const) {
    it(backend, async () => {
      await agreesWithNode(source, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
    });
  }
  it("only precomputes the private, uncaught literal tables", async () => {
    const { wat, errors } = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
    expect(errors.filter((e) => e.severity !== "warning")).toEqual([]);
    for (const name of ["action", "pair", "caught"]) {
      const body = watFunction(wat!, name);
      const calls = watCallTargets(wat!, body);
      expect(
        calls.filter((n) => n === "__ordinary_object_define_data"),
        name,
      ).toHaveLength(name === "caught" ? 2 : 0);
      if (name !== "caught") expect(body.match(/\barray\.new_fixed \d+ 8\b/g), name).toHaveLength(1);
    }
  });
});
