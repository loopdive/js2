// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8435 — `__proto__: value` of an object literal on the Prepared path. §13.2.5.5 step 7: "If isProtoSetter is true,
// then: If propValue is an Object or propValue is null, then Perform ! object.[[SetPrototypeOf]](propValue). Return
// unused." isProtoSetter holds for `PropertyName : AssignmentExpression` whose name is "__proto__" and not computed.
import { describe, expect, it } from "vitest";

import { abortsAtRunTime, agreesWithNode, preparedOptions, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";

const SLOW = 600_000;
const setup = `var log = [];
function note(x) { log.push(String(x)); }
var base = { inherited: 1, get read() { return this.own; }, set write(v) { this.own = v; } };
`;

describe("#8435 __proto__ in an object literal", () => {
  it.each([
    [
      "a colon definition sets the prototype and defines no property",
      `var a = { __proto__: base, own: 2 }; var b = { "__proto__": base }; var c = { __proto__: null };
note(Object.getPrototypeOf(a) === base); note(a.inherited); note(a.read); note(Object.keys(a));
note(Object.getPrototypeOf(b) === base); note(b.hasOwnProperty("__proto__")); note(Object.getPrototypeOf(c));
b.write = 5; note(b.own); note(b.read);`,
    ],
    [
      "a value that is no object and not null changes nothing",
      `[undefined, 1, "s", true].forEach(function (v) {
  var o = { __proto__: v }; note(Object.getPrototypeOf(o) === Object.prototype); note(Object.keys(o).length);
});`,
    ],
    [
      "a shorthand, a method, an accessor and a computed key define a property",
      `var __proto__ = base; var key = "__proto__";
[{ __proto__ }, { __proto__() {} }, { get __proto__() { return 1; } }, { ["__proto__"]: base }, { [key]: base }].forEach(
  function (o) { note(Object.getPrototypeOf(o) === Object.prototype); note(o.hasOwnProperty("__proto__")); });
var both = { __proto__: base, [key]: 3 }; note(Object.getPrototypeOf(both) === base); note(both["__proto__"]);`,
    ],
    [
      "the value is evaluated in its place, and the members after it see it",
      `function step(name, v) { note(name); return v; }
var o = { a: step("a", 1), __proto__: step("p", base), [step("key", "b")]: step("b", 2) }; note(o.a + o.b + o.inherited);`,
    ],
    [
      "the prototype may be any ordinary object, also a built-in one",
      `function F() {} F.prototype.f = 7;
[Array.prototype, new Date(0), new Map(), new Error("e"), [1, 2], new F()].forEach(function (p) {
  note(Object.getPrototypeOf({ __proto__: p }) === p);
});
note({ __proto__: new F() }.f); note({ __proto__: [1, 2] }.length);`,
    ],
  ])("%s", (_, body) => agreesWithNode(`${setup}${body}\nvar out = log.join(" ");`), SLOW);

  it("a second one is a SyntaxError", async () => {
    const result = await compileAfterRpc("var o = { __proto__: null, '__proto__': null };", preparedOptions());
    expect(result.errors.some(({ severity }) => severity !== "warning")).toBe(true);
  });

  // A TypedArray on a prototype chain answers integer keys itself (§10.4.5.4), which the realm does not model.
  it.each([
    ["an object literal's", "var o = { __proto__: new Uint8Array([4]) }; o[0];"],
    ["a class's", "function F() {} F.prototype = new Uint8Array([4]); class A extends F {} new A()[0];"],
  ])("a TypedArray as %s prototype is a run-time abort", (_, body) => abortsAtRunTime(body, runnerOptions()), SLOW);
});
