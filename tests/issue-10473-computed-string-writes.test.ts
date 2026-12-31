// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { laneOptions } from "./helpers/backend-parity.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";

const writers = `
function strict(o, k, v) { "use strict"; return o[k] = v; }
function sloppy(o, k, v) { return o[k] = v; }
var out = "";
`;

const mutations =
  writers +
  `
function assign(o, k, read) { "use strict"; return o[k] = read(); }
function copy(o, source) { for (var k in source) strict(o, k, source[k]); }
var base = {}, o = Object.create(base);
copy(o, { a: 1, b: 2 });
copy(o, { b: 3, c: 4 });
out += Object.keys(o).join(",") + ":" + o.b;
var trace = "";
function change() {
  trace += "R";
  Object.defineProperty(base, "d", { set: function(v) { trace += this === o ? "S" + v : "!"; } });
  return 5;
}
out += assign(o, "d", change);
var key = { toString: function () { trace += "K"; return "d"; } };
out += assign(o, key, function() { trace += "V"; return 6; });
var bytes = new Uint8Array(1);
strict(bytes, "0", { valueOf: function() { trace += "T"; return 258; } });
out += ":" + bytes[0] + ":" + trace;
Object.preventExtensions(o);
out += sloppy(o, "new", 7);
try { strict(o, "new", 8); } catch (e) { out += e instanceof TypeError ? "E" : "!"; }
out += ":" + Object.keys(o).join(",");
`;

const proxied =
  writers +
  `
var log = [];
var base = new Proxy({}, { set: function (target, key, value, receiver) {
  log.push(key, value, receiver === child);
  return true;
} });
var child = Object.create(base);
strict(child, "x", 1);
sloppy(base, "y", 2);
out = log.join(",") + ":" + Object.keys(child).join(",");
`;

describe("#10473 shared computed writes", { timeout: 300_000 }, () => {
  for (const backend of ["wasmgc", "linear"] as const) {
    const options = { ...runnerOptions(), ...laneOptions(backend) };
    it(`observes the descriptor and key after evaluating the value on ${backend}`, () =>
      agreesWithNode(mutations, true, options));
    it(`preserves the receiver through a proxy prototype on ${backend}`, () => agreesWithNode(proxied, true, options));
  }

  it("reaches guarded Set before the general key conversion for both writers", async () => {
    const source =
      writers +
      `
var o = {};
out = String(strict(o, "a", 1)) + sloppy(o, "b", 2);
strict([1], 0, 3); sloppy([2], 0, 4);`;
    const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
    expect(result.success).toBe(true);
    const wat = result.wat!;
    const calls = (name: string) => watCallTargets(wat, watFunction(wat, name));
    for (const entry of ["__member_set_throw", "__member_set_ignore"]) {
      const dispatch = calls(entry);
      const general = entry + "$general";
      const targets = dispatch.includes(general) ? calls(general) : dispatch;
      const position = (name: string) => {
        const index = targets.findIndex((target) => target.endsWith(name));
        expect(index, name).toBeGreaterThanOrEqual(0);
        return index;
      };
      const probe = position("js.object.try-write-own-data");
      expect(position("js.object.is-ordinary-carrier")).toBeLessThan(probe);
      expect(position("__typeof_string")).toBeLessThan(probe);
      const guard = position("js.object.unheld");
      expect(probe).toBeLessThan(guard);
      const set = position("js.object.set");
      expect(guard).toBeLessThan(set);
      expect(set).toBeLessThan(position("__to_primitive_object_string"));
    }
  });
});
