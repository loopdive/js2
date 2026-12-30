// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { codeOf, lastEmitted } from "./helpers/emitted-module.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { counter } from "./helpers/prepared-wasm-counter.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const ask = `
var out = "";
function check(obj, key) {
  try {
    var owned = Object.prototype.hasOwnProperty.call(obj, key);
    out += owned ? "y" : "n";
  }
  catch (e) { out += e.name; }
}
`;
const cases = {
  "own, inherited, deleted, hidden and frozen properties": `
    var o = { id: undefined, items: null, x: false };
    Object.setPrototypeOf(o, { other: 1, items: 1 });
    var keys = Object.keys(o);
    for (var k of keys) check(o, k);
    check(o, "other");
    delete o.items;
    check(o, keys[1]);
    Object.defineProperty(o, "items", {get: function(){ out += "unexpected"; }});
    check(o, keys[1]);
    check(Object.freeze(o), "id");
    var bare = Object.create(null);
    bare.constructor = 0;
    check(bare, "constructor");
    check(bare, "toString");
  `,
  "growing tables, collisions and equal text with different identities": `
    var o = {};
    for (var i = 0; i < 80; i++) o["name" + i] = i;
    var keys = Object.keys(o);
    for (var i = 0; i < 80; i += 3) delete o[keys[i]];
    for (var i = 0; i < 80; i++) {
      check(o, keys[i]);
      check(o, "name" + i);
    }
    o.name0 = 0;
    check(o, keys[0]);
    check(o, "name0");
    check(o, "missing");
  `,
  "key coercion, proxy traps and symbols": `
    var o = {id: 1};
    var s = Symbol("id");
    var p = new Proxy(o, {getOwnPropertyDescriptor(t, k) {
      out += "trap";
      return Reflect.getOwnPropertyDescriptor(t,k);
    }});
    check(p,"id");
    check(p,"other");
    check(o,s);
    o[s] = false;
    check(o,s);
    check(o,{toString(){out += "drop"; delete o.id; return "id";}});
    check(null,{toString(){out += "key";return "id";}});
  `,
  "compact records and properties outside ordinary tables": `
    function Pair(n) { this.id = n; this.next = null; }
    var a = [1,,3];
    a.id = 1;
    var s = new String("hi");
    for (var o of [new Pair(1), {id: 1, next: null}, a, s, new Uint8Array(2), "hi", undefined]) {
      for (var k of ["id", "next", "length", "0", "1", "00", ""]) check(o,k);
    }
  `,
};

describe("#10492 computed own-property names", () => {
  it("uses ordinary tables even for empty and digit names but defers numbers and array indices", async () => {
    const source =
      ask +
      `
      var o = { id: 1, items: null, "2": 3, "": 4 };
      for (var k of ["id", "items", "missing", "2", "", "1x", 2]) check(o, k);
      check([1,,3], "2");
      if (out !== "yynyynyy") throw 1;`;
    const emission = vi.spyOn(emitter, "emitBinary");
    try {
      const result = await compileAfterRpc(source, runnerOptions());
      expect(result.errors).toEqual([]);
      const mod = structuredClone(lastEmitted(emission));
      if (!mod) throw new Error("Missing Wasm emission");
      for (const name of ["try-array-has-own", "has-own"]) {
        const fn = codeOf(mod, "native-realm:source-objects:js.object." + name);
        if (!fn) throw new Error("Missing " + name);
        fn.body.unshift(...counter(mod, name));
      }
      const wasm = new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)));
      const e = new WebAssembly.Instance(wasm).exports;
      (e.__module_init as () => void)();
      expect((e["try-array-has-own"] as WebAssembly.Global).value).toBe(8);
      expect((e["has-own"] as WebAssembly.Global).value).toBe(2);
    } finally {
      emission.mockRestore();
    }
  }, 60000);

  for (const backend of ["wasmgc", "linear"] as const)
    it.each(Object.entries(cases))(
      "%s on " + backend,
      async (_, source) =>
        agreesWithNode(ask + source, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut),
      90000,
    );
});
