// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9147) toString, valueOf and constructor of a value without a type, in programs that name no
// built-in for it.
import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { primitiveOwnersOf } from "../src/ir/dynamic/source-member-owners.js";
import { ts } from "../src/ts-api.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);
const SLOW = 60_000;

describe("#9147 agrees with Node", () => {
  it.each([
    ["toString of a number", `function f(x) { return x.toString(); } var out = f(5);`],
    ["toString of a string", `function f(x) { return x.toString(); } var out = f("a");`],
    ["toString of a boolean", `function f(x) { return x.toString(); } var out = f(true);`],
    ["toString of a literal, with a radix", `var out = (255).toString(16);`],
    [
      "toString of a number, a string, a boolean, an array, an object and one with its own",
      `function f(x) { return x.toString(); }
var out = [f(-0), f(NaN), f("a"), f(false), f([1, [2]]), f({}), f({ toString: function () { return "own"; } })].join("|");`,
    ],
    ["valueOf", `function f(x) { return [x.valueOf(), x["valueOf"]()].join(); } var out = f(5) + f("a");`],
    ["an optional call", `function f(x) { return x?.toString(); } var out = f(5) + f(null);`],
    [
      "a constructor compared and named",
      `function f(x) { return x.constructor.name + (x.constructor === Object); } var out = f(5) + f("a") + f(true) + f({}) + f([]);`,
    ],
  ])("%s", (_what, body) => agrees(body), SLOW);

  it.each([
    ["an array", `var out = String(make([])(2).length);`],
    ["a date", `var out = String(+make(new Date(1))(3));`],
    ["a map and a set", `var out = make(new Map())([[1, 2]]).get(1) + "," + make(new Set())([1, 1, 2]).size;`],
    ["an error", `var e = make(new TypeError("a"))("b"); var out = e.name + e.message + (e instanceof TypeError);`],
    ["a pattern", `var out = String(make(/a/)("b", "g"));`],
    ["a typed array", `var out = make(new Uint8Array(2))([1, 2, 300]).join();`],
    ["an object", `var out = typeof make({})();`],
    [
      "a class of the program",
      `class P { constructor(a) { this.a = a; } copy() { return new this.constructor(this.a + 1); } }
var out = make(new P(1))(4).a + "," + new P(1).copy().a;`,
    ],
  ])(
    "a constructor read from %s",
    (_what, body) =>
      agrees(`function make(x) { var C = x.constructor; return function (a, b) { return new C(a, b); }; } ${body}`),
    SLOW,
  );
});

describe("#9147 the prototypes a member read holds", () => {
  const owners = (source: string): readonly string[] => {
    const { checker, sourceFiles } = analyzeMultiSource({ "./entry.ts": source }, "./entry.ts");
    let access: ts.PropertyAccessExpression | ts.ElementAccessExpression | undefined;
    const visit = (node: ts.Node): void => {
      if (ts.isElementAccessExpression(node)) access = node;
      if (ts.isPropertyAccessExpression(node) && node.name.text === "toString") access = node;
      ts.forEachChild(node, visit);
    };
    sourceFiles.forEach(visit);
    return primitiveOwnersOf(checker)(access!);
  };

  it.each([
    ["an untyped parameter", "function f(x) { return x.toString(); }", ["String", "Number", "Boolean"]],
    ["a number", "function f(x: number) { return x.toString(); }", ["Number"]],
    ["a union", "function f(x: string | boolean | {}[]) { return x.toString(); }", ["String", "Boolean"]],
    ["an array", "function f(x: string[]) { return x.toString(); }", []],
    ["a type parameter", "function f<T>(x: T) { return x!.toString(); }", ["String", "Number", "Boolean"]],
    ["(#9149) an untyped key", "function f(x, k) { return x[k]; }", ["String", "Number", "Boolean"]],
    ["(#9149) a number as the key", "function f(x, k: number) { return x[k]; }", []],
  ])("%s", (_what, source, expected) => expect(owners(source)).toEqual(expected));
});
