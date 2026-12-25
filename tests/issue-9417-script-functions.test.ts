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
const KIND = "function kind(n) { return typeof n; } print(kind(2));";

/** A script, and what is proven of it. */
type Script = readonly [string, readonly string[]];

const PROVEN: Readonly<Record<string, Script>> = {
  "a recursive function": [`${FIB} print(fib(12)); print("" + fib(3));`, ["fib(n number) number"]],
  "a function beside a class that uses its own object": [
    `class Box { constructor(v) { this.v = v; } twice() { return this.v + this.v; } }
     function make(n) { return new Box(n); } print(make(2).twice()); print(make(3).v);`,
    ["make(n number)"],
  ],
  "a function beside the global object, asked for another name": [
    `${TWICE} print(typeof this.other); print(typeof globalThis.other);`,
    ["twice(n number) number"],
  ],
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
    `${KIND} function last(a, a) { return kind(a); } print(last(1, "x"));`,
    ["kind(n) string"],
  ],
  "a function that reads its this": [
    "function f(n) { return this === undefined ? 0 : n; } print(f(1)); print(f(2) + 1);",
    [],
  ],
  "a function in a block that hides one outside": [
    `${KIND} function given() { return 1; }
     function f(n) { if (n) { function given() { return "s"; } } return kind(given()); } print(f(1));`,
    [],
  ],
  "a function in a block that hides a variable": [
    `${KIND} let given = 1; function f() { { function given() {} } return kind(given); } print(f()); print(kind(given));`,
    [],
  ],
};

/** Nothing on this path reads a script's function from the global object yet, so these programs only compile. */
const THROUGH_THE_GLOBAL_OBJECT: Readonly<Record<string, string>> = {
  "a member of the name": `print(globalThis.twice("x"));`,
  "a key of the name": `print(this["twice"]("x"));`,
  "a computed key": `var k = "twi" + "ce"; print(this[k]("x"));`,
  "a pattern": `var { ["twi" + "ce"]: f } = globalThis; print(f("x"));`,
  "an alias": `function me() { return this; } var k = "twi" + "ce"; print(me()[k]("x"));`,
};

describe("what is proven in a script", () => {
  it.each(Object.entries({ ...PROVEN, ...KEPT }))("%s", (_name, [script, types]) => {
    expect(proven({ "main.js": script })).toEqual(types);
  });
  it.each(Object.entries(THROUGH_THE_GLOBAL_OBJECT))("nothing beside %s", (_name, use) => {
    expect(proven({ "main.js": `${TWICE} ${use}` })).toEqual([]);
  });
});

it.each(Object.entries({ ...PROVEN, ...KEPT }))("%s answers as in node", (_name, [script]) =>
  printsAsNode(script, ["wasmgc", "linear"]),
);
