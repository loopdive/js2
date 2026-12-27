// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10040) Built-ins read off the global object that another object holds, as Node's `primordials` do.
import { describe, it } from "vitest";
import { agreesWithNode, runnerOptions, scriptRealmOut } from "./helpers/prepared-node-agreement.js";

const PROGRAMS = {
  "by a pattern within a pattern": `
    function load(primordials) {
      const { globalThis: { Float32Array, WeakMap: Weak }, missing: { size } = { size: 2 } } = primordials;
      return new Float32Array(size).length + typeof Weak;
    }
    var out = load({ globalThis });`,
  "by a member of a member": `
    var held = { globalThis: this }, out = new held.globalThis.Set([1, 1]).size + typeof held["globalThis"].DataView;`,
  "by a pattern of a member, and written there": `
    var held = { globalThis }, { Map: Own } = held.globalThis, out = new Own([[1, 2]]).size;
    held.globalThis.Map = function () { this.size = "mine"; };
    out += new Map().size;`,
  "by a quoted key, and by a name for the member": `
    var held = { globalThis }, { "globalThis": { Map: Own } } = held, { globalThis: g } = held;
    var out = new Own([[1, 2]]).size + typeof g.WeakSet;`,
  "beside a member of that name that is another object": `
    var held = { globalThis: { Map: function () { this.size = "own"; } } }, { globalThis: { Map: Own } } = held;
    var out = new Own().size + new held.globalThis.Map().size + new Map().size;`,
};

const REALMS = `var $262 = { createRealm: function () { return { global: __js2wasm_create_realm() }; } };
  var Map = function () { this.size = "mine"; }, other = $262.createRealm().global;
  var out = typeof other.globalThis.Map + new Map().size;`;

describe("#10040 the global object behind a member", () => {
  for (const [title, source] of Object.entries(PROGRAMS))
    it(title, () => agreesWithNode(source, true, runnerOptions(), scriptRealmOut), 300_000);

  it(
    "is another realm's in a program that makes one",
    () => agreesWithNode(REALMS, true, runnerOptions(), () => "functionmine"),
    300_000,
  );
});
