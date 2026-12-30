// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { laneOptions } from "./helpers/backend-parity.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { modulesAgreeWithNode } from "./helpers/prepared-module-agreement.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";

// A local constructor enables whole-program object flow even for these short programs.
const owns = `function Row() {this.id=1}
var item = new Row();
function owns(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }`;
const tests = owns + "\nfunction listed(o, k) { return Object.prototype.propertyIsEnumerable.call(o, k); }";

it("invokes the predicate without looking up either method on a closed chain", async () => {
  const source =
    tests +
    `
    var array = [1,2], out = "";
    for (var k of ["length","missing","0","id"]) {
      out += owns(array, k) + ":" + listed(item, k);
      try { out += owns(null, k) } catch (e) {out += e.name}
      try { out += listed(undefined, k) } catch (e) {out += e.name}
    }
  `;
  await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
  const { wat, errors } = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
  expect(errors.filter((e) => e.severity !== "warning")).toEqual([]);
  for (const fn of ["owns", "listed"]) {
    const calls = watCallTargets(wat!, watFunction(wat!, fn));
    expect(calls).not.toContain("__get_with_property_read_base");
    expect(calls.some((name) => name.endsWith(":builtins:objectPrototype"))).toBe(false);
    expect(calls.some((name) => name.includes("__borrowed:"))).toBe(false);
    expect(
      calls.some((name) => name.endsWith(fn === "owns" ? "js.object.try-array-has-own" : "js.object.has-own")),
    ).toBe(true);
  }
}, 90000);

it("retains the lookup when the predicate can lose Function.prototype", async () => {
  // Relinking a built-in function is a runtime refusal. Check the compiler's decision before execution.
  const source =
    tests +
    `
    Object.setPrototypeOf(Object.prototype.propertyIsEnumerable, null);
    var out = listed(item, "id");`;
  const { wat, errors } = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
  expect(errors.filter((e) => e.severity !== "warning")).toEqual([]);
  expect(watCallTargets(wat!, watFunction(wat!, "listed"))).toContain("__get_with_property_read_base");
}, 90000);

const cases = {
  "keeps numeric and empty names in ordinary tables while arrays use separate elements": `
    var data = {"0":undefined, "02":2, "":3, "1x":4, get 5(){throw 1}}, out = "";
    var a = [1,,3];
    a[""] = true;
    a["02"] = 2;
    var plain = Object.create(null);
    plain[2] = undefined;
    for (var o of [data, a, plain, Object("xy"), new Uint8Array(2), Array.prototype]) {
      for (var k of ["", "0", "1", "2", "02", "1x", "5", "length", "4294967295"])
        out += owns(o,k) + ",";
    }
    out += Object.getPrototypeOf(data) === Object.prototype;`,
  "keeps explicit prototype reads while using a borrowed predicate": `
    var out = "";
    function check(v,k) {
      var root = Object.prototype;
      return [root.hasOwnProperty.call(v,k), root === Object.getPrototypeOf(v), root === Object.prototype].join();
    }
    out += check(item,"id") + check({},"id");`,
  "distinguishes length, equal text, indices and added entries on arrays": `
    var a = [1,,3], out = "";
    class Items extends Array {}
    function check(v) {
      for (var k of ["length", ["len","gth"].join(""), "lengtx", "other", "0", "1", "2", "02", ""])
        out += owns(v,k) + ",";
    }
    check(a);
    check(new Items(4));
    a.other = undefined;
    check(a);
    check(Object.freeze([5]));`,
  "keeps proxy traps and checks a deleted array property": `
    var a = [1], out = "";
    a.other = 1;
    delete a.other;
    var proxy = new Proxy(a, {getOwnPropertyDescriptor(t,k) {
      out += k + ":";
      return Reflect.getOwnPropertyDescriptor(t,k);
    }});
    for (var k of ["length","other","0"]) out += owns(a,k) + ":" + owns(proxy,k);`,
  "checks ownership and enumerability without invoking getters": `
    var out = "", item = {get x() {throw 1}}, a = [,1];
    for (var o of [a, item, "ab"]) {
      for (var k of ["0", "1", "length", "x", "missing", "toString"]) {
        out += owns(o,k) + ":" + listed(o,k) + ",";
      }
    }`,
  "evaluates arguments in order and converts the key before rejecting null": `
    var log = "", out = "";
    function front(o){log += "o"; return o}
    function back(){log += "k"; return {toString(){log += "s"; return "x"}}}
    for (var o of [{x:1}, null]) {
      try {out += Object.prototype.hasOwnProperty.call(front(o), back())}
      catch(e) {out += e.name}
    }
    out += log;`,
  "observes an own call installed on the predicate": `
    var f = Object.prototype.hasOwnProperty;
    var out = "" + owns({}, "x");
    f.call = function(o,k){return this === f ? k : "bad"};
    out += owns({}, "changed");`,
  "observes a changed method through a computed key": `
    var root = Object.prototype;
    var key = ["has", "Own", "Property"].join("");
    root[key] = function(k){return this.x + k};
    var out = "" + owns({x:7}, 4);`,
  "keeps the original call when an argument replaces the method": `
    function swap() {
      Object.prototype.hasOwnProperty = function(){return "later"};
      return "x";
    }
    var out = "" + Object.prototype.hasOwnProperty.call({x:1}, swap()) + owns({}, "x");`,
  "checks colliding table entries and a missing key": `
    var out = "", value = {added5:1, added32:2};
    for (var k of ["added5","added32","added87"]) out += owns(value,k) + ":" + listed(value,k);
  `,
  "rejects a user binding named Object": `
    function test(Object) {
      return Object.prototype.hasOwnProperty.call({}, "local");
    }
    var out = test({prototype:{hasOwnProperty:function(x){return x}}});`,
};

for (const backend of ["wasmgc", "linear"] as const) {
  it.each(Object.entries(cases))(
    "%s on " + backend,
    async (_, source) =>
      agreesWithNode(tests + source, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut),
    90000,
  );
}

it("accounts for a getter installed from another module", async () => {
  await modulesAgreeWithNode({
    "entry.mjs": `import "./edit.mjs";
      ${owns}
      var out = "" + owns({}, "from") + owns({}, "module");`,
    "edit.mjs": `var count=0;
      Object.defineProperty(Object.prototype, "hasOwnProperty", {
        configurable:true, get(){count++;return function(k){return k+count}}
      });`,
  });
}, 90000);
