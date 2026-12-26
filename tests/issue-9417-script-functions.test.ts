// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9417) The functions of a script have proven types as those of a module do, unless code reaches one without its name
 * or sloppy code means something else by a name than the checker does. Each script is asked what is proven, then it runs
 * compiled and in node.
 */
import { describe, expect, it } from "vitest";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";
import { proven } from "./helpers/proven-functions.js";

const FIB = "function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); }";
const TWICE = "function twice(n) { return n + n; } print(twice(4));";
const KIND = "function kind(n) { return typeof n; }";
const KIND_OF_TWO = `${KIND} print(kind(2));`;

/** A script, and what is proven of it. */
type Script = readonly [string, readonly string[]];

const PROVEN: Readonly<Record<string, Script>> = {
  "a recursive function": [`${FIB} print(fib(12)); print("" + fib(3));`, ["fib(n number) number"]],
  "a function beside a class that uses its own object": [
    `class Box { constructor(v) { this.v = v; } twice() { return this.v + this.v; } }
     function make(n) { return new Box(n); } print(make(2).twice()); print(make(3).v);`,
    ["make(n number)"],
  ],
  "a function that gets a built-in's result, beside an object with a method of that name": [
    `${KIND_OF_TWO} var own = { max: 1 }; own.max = "s"; print(kind(Math.max(1, 2))); print(own.max);`,
    ["kind(n number) string"],
  ],
  "a function that gets a parameter of one that passes its arguments on": [
    `${KIND_OF_TWO} function add(a, b) { return a + b; }
     function pass(a, b) { return kind(a) + add.apply(null, arguments); } print(pass(1, 2));`,
    ["kind(n number) string"],
  ],
  "a function beside one in a block that hides nothing": [
    `${TWICE} function f(a) { { function inner() { return "s"; } } return inner(); } print(f(1));`,
    ["twice(n number) number", "f(a number)"],
  ],
  "a function beside the global object, asked for another name": [
    `${TWICE} print(typeof this.other); print(typeof globalThis.other);`,
    ["twice(n number) number"],
  ],
};

/** The program changes a built-in through the global object, or through a value that may be the built-in. */
const CHANGED: Readonly<Record<string, string>> = {
  "a built-in that a property replaces": `globalThis.Math = { max() { return "s"; } }; print(kind(Math.max(1, 2)));`,
  "a built-in that is deleted as a property": `delete globalThis.Math; Object.prototype.Math = { max: () => "s" };
     print(kind(Math.max(1, 2)));`,
  "a built-in that a pattern replaces": `[globalThis.Math] = [{ PI: "s" }]; print(kind(Math.PI));`,
  "a class that the top of the script replaces": `this.Date = function () { this.getTime = () => "s"; };
     print(kind(new Date().getTime()));`,
  "a method that is deleted": `delete Math.max; Object.prototype.max = () => "s"; print(kind(Math.max(1, 2)));`,
  "a method of a prototype behind a global": `var q = {}; this.q = Number.prototype; q.toFixed = () => 1;
     print(kind((1).toFixed(1)));`,
  "a method of a prototype behind a sloppy this": `var q = {}; function give() { this.q = String; } give();
     q.prototype.charAt = () => 1; print(kind("a".charAt(0)));`,
  "a method of a prototype behind the constructor of an unknown value": `
     JSON.parse("1").constructor.prototype.toFixed = () => 1; print(kind((1).toFixed(1)));`,
  "a method of a prototype behind an ambiguous parameter": `function patch(o, o) { o.toFixed = () => 1; }
     patch({}, Number.prototype); print(kind((1).toFixed(1)));`,
  "a method of a prototype behind a key that is put together": `Number["proto" + "type"].toFixed = () => 1;
     print(kind((1).toFixed(1)));`,
  "a method of a prototype behind an object that a built-in makes": `Object.getPrototypeOf(Object(1)).toFixed = () => 1;
     print(kind((1).toFixed(1)));`,
  "a method of a built-in in a literal": `var own = { Math }; own.Math.max = () => "s"; print(kind(Math.max(1, 2)));`,
  "a built-in that the global object inherits": `delete Math; Object.prototype.Math = { max: () => "s" };
     print(kind(Math.max(1, 2)));`,
  "a built-in that a strict accessor of every object replaces": `
     Object.defineProperty(Object.prototype, "all", { get() { "use strict"; this.Math = { max: () => "s" }; return 1; } });
     all; print(kind(Math.max(1, 2)));`,
  "a search that a regular expression brings along": `RegExp.prototype[Symbol.search] = () => "s";
     print(kind("a".search(/a/)));`,
};

/** Another value than the calls show reaches the function, or its body. */
const KEPT: Readonly<Record<string, Script>> = {
  "code from a text": [`${TWICE} print(Function("return twice('x')")());`, []],
  "a function that another replaces": [`${TWICE} twice = function (s) { return "r" + s; }; print(twice("x"));`, []],
  "a function that one in a block replaces": [
    `${TWICE} { function twice(s) { return "b" + s; } } print(twice("x"));`,
    [],
  ],
  "a function that is handed out": [`${TWICE} print(["x"].map(twice)[0]);`, []],
  "two parameters of one name": [
    `${KIND_OF_TWO} function last(a, a) { return kind(a); } print(last(1, "x"));`,
    ["kind(n) string"],
  ],
  "two parameters of one name, one of them with an escape": [
    `function last(a, \\u0061) { return a + 1; } print(last(1, "x")); print(last("x", 1));`,
    [],
  ],
  "a parameter that a function in the body replaces": [
    `${KIND_OF_TWO} function own(q) { function q() {} return kind(q); } print(own(1));`,
    ["kind(n) string"],
  ],
  "a parameter that a method changes through arguments": [
    `${KIND_OF_TWO} function own(q) { [].shift.call(arguments); return kind(q); } print(own(1, "s"));`,
    ["kind(n) string"],
  ],
  "a parameter that another apply changes through arguments": [
    `${KIND_OF_TWO} var other = { apply(self, all) { all[0] = "s"; } };
     function own(q) { other.apply(null, arguments); return kind(q); } print(own(1));`,
    ["kind(n) string"],
  ],
  "a variable by the name of a global constant": [
    `${KIND} var NaN = "s"; var Infinity = "s"; print(kind(NaN)); print(kind(Infinity));`,
    ["kind(n) string"],
  ],
  "a function that reads its this": [
    "function f(n) { return this === undefined ? 0 : n; } print(f(1)); print(f(2) + 1);",
    [],
  ],
  "a function in a block that hides one outside": [
    `${KIND_OF_TWO} function given() { return 1; }
     function f(n) { if (n) { function given() { return "s"; } } return kind(given()); } print(f(1));`,
    [],
  ],
  "a function in a block that hides a variable": [
    `${KIND_OF_TWO} let given = 1; function f() { { function given() {} } return kind(given); } print(f()); print(kind(given));`,
    [],
  ],
  "a function in a block that hides a parameter outside": [
    `${KIND_OF_TWO} function f(q) { return (function () { { function q() {} } return kind(q); })(); } print(f(1));`,
    [],
  ],
};

/** Nothing on this path reads a script's function from the global object yet, so these programs are not run. */
const THROUGH_THE_GLOBAL_OBJECT: Readonly<Record<string, string>> = {
  "a member of the name": `print(globalThis.twice("x"));`,
  "a key of the name": `print(this["twice"]("x"));`,
  "a computed key": `var k = "twi" + "ce"; print(this[k]("x"));`,
  "a pattern": `var { ["twi" + "ce"]: f } = globalThis; print(f("x"));`,
  "an alias": `function me() { return this; } var k = "twi" + "ce"; print(me()[k]("x"));`,
};

/** A name that the checker misreads, and a built-in that changes, mislead a module just as well. */
const IN_A_MODULE: Readonly<Record<string, string>> = {
  "a parameter that a function in the body replaces": `${KIND} function own(q) { function q() {} return kind(q); } own(1);`,
  "a built-in that a property replaces": `${KIND} globalThis.Math = { PI: "s" }; kind(Math.PI);`,
  "a built-in that a property of another name for the global object replaces": `${KIND} const all = globalThis;
     all.Math = { PI: "s" }; kind(Math.PI);`,
  "a method of a prototype behind a global": `${KIND_OF_TWO} globalThis.q = Number.prototype;
     globalThis.q.toFixed = () => 1; kind((1).toFixed(1));`,
};

describe("what is proven in a script", () => {
  it.each(Object.entries({ ...PROVEN, ...KEPT }))("%s", (_name, [script, types]) => {
    expect(proven({ "main.js": script })).toEqual(types);
  });
  it.each(Object.entries(CHANGED))("only a result beside %s", (_name, use) => {
    expect(proven({ "main.js": `${KIND} ${use}` })).toEqual(["kind(n) string"]);
  });
  it.each(Object.entries(THROUGH_THE_GLOBAL_OBJECT))("nothing beside %s", (_name, use) => {
    expect(proven({ "main.js": `${TWICE} ${use}` })).toEqual([]);
  });
});

it("asks about a script with a syntax error, whose `var` has no declaration", () => {
  expect(proven({ "main.js": "function one() { return 1; } one(); var const = 123;" })).toEqual(["one() number"]);
});

it.each(Object.entries(IN_A_MODULE))("only a result is proven in a module beside %s", (_name, module) => {
  expect(proven({ "main.js": `${module} export {};` })).toEqual(["kind(n) string"]);
});

it.each(Object.entries({ ...PROVEN, ...KEPT }))("%s answers as in node", (_name, [script]) =>
  printsAsNode(script, ["wasmgc", "linear"]),
);
it.each(Object.entries(CHANGED))("%s answers as in node", (_name, use) =>
  printsAsNode(`${KIND} ${use} print("end");`, ["wasmgc", "linear"]),
);
