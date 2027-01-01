// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10182: `eval`, `Function` and `with` in a function that never runs change nothing. */
import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { GivenUp } from "../src/ir/analysis/object-flow/given-up.js";
import { knownTypes, knownTypesWhile } from "../src/ir/analysis/object-flow/known-types.js";
import { ts } from "../src/ts-api.js";
import { comparedWithNode } from "./helpers/functions-that-run.js";
import { check, checkScript } from "./helpers/sealed-programs.js";

const program = (top: string, use = ""): string => `
function P(x) { this.x = x; }
P.prototype.next = function () { return new P(this.x + 1); };
var last = new P(0);
${top}
function test() {
  var p = new P(1), out = [];
  for (var i = 0; i < 3; i++) p = p.next();
  last = p;
  ${use}
  return out.join() + p.x + last.x;
}`;

const NEVER: Record<string, string> = {
  "a direct `eval`": `function make(c) { return eval(c); }`,
  "one in a function in it": `function make() { return [1].map(function (c) { return eval(c); }); }`,
  "one in a default value": `function make(c, d = eval(c)) { return d; }`,
  "`Function`": `function make(a) { return Function("return " + a)() || new Function(a); }`,
  "both, and a call of one from the other": `function make(a) { return eval(a); } function twice(a) { return make(a) + new Function(a)(); }`,
  "one in a method": `P.prototype.make = function (text) { return eval(text); };`,
};

/**
 * It runs, by a call that only the last rounds of the analysis find in some of them, and stores another kind of object
 * where the file shows an instance. The compiler can't read the text. The code
 * that `Function` makes can also reach what the functions of the file have.
 */
const RUNS: Record<string, readonly [top: string, use: string]> = {
  "in a call": [`function make(a) { return eval(a); }`, `make(text);`],
  "as a getter": [`var o = { get make() { return eval(text); } };`, `o.make;`],
  "as a callback": [`function make(a) { return eval(a); }`, `[text].forEach(make);`],
  "in a conversion": [`var o = { toString: function () { eval(text); return "o"; } };`, `out.push("" + o);`],
  "one of two": [`function never(a) { return eval(a); } function make(a) { return Function(a)(); }`, `make(text);`],
  "at the top": [`eval(text); function never(a) { return eval(a); }`, ``],
};
const replaced = (top: string): string => `
var text = ["changed = { y: 1, ", "x: 'other' }"].join("");
var changed = new P(7);
${top}`;

const CALLS: readonly string[] = [
  `function e(t){return eval(t)};function f(){ran()};e("f()")`,
  `function e(t){return eval(t)};var o={f(){ran()}};e("o.f()")`,
  `function e(o){with(o){f()}};e({f(){ran()}})`,
  `function e(){var f=()=>ran();with({}){(()=>eval("f()"))()}};[1].forEach(e)`,
  `function e(t){return eval(t)};var o={valueOf(){return e("f()")}};function f(){ran()};+o`,
  `function e(t){return eval(t)};function n(t){with(t){return eval("n")}};function f(){ran()};e("f")()`,
  `class A{x=eval("f()")};function f(){ran()};new A()`,
  `class A{static{eval("f()")}};function f(){ran()}`,
  `class A{static x=eval("f()")};function f(){ran()}`,
  `var o={[eval("f()")]:1};function f(){ran()}`,
];

/** Whether other code can store in the program's `last` for the analysis. */
function isStoredUnseen(program: string): boolean {
  const { entryFile, checker } = analyzeMultiSource({ "./a.js": program }, "./a.js", undefined, { allowJs: true });
  const types = knownTypes(entryFile, checker, { isCompiled: true, isScript: true });
  const last = entryFile.statements.filter(ts.isVariableStatement)[0]!.declarationList.declarations[0]!;
  return types.declared(last).open !== undefined;
}

describe("#10182 dynamic code", () => {
  it.each(Object.entries(NEVER))("that never runs leaves the layouts of a script: %s", (_name, top) =>
    checkScript(program(top), ["P"]),
  );

  it.each(Object.values(NEVER))("that never runs stores nothing: %s", (top) =>
    expect(isStoredUnseen(`${program(top)}\ntest();`)).toBe(false),
  );

  it.each(Object.values(RUNS))("that runs can store anything: %s", (top, use) =>
    expect(isStoredUnseen(`${program(replaced(top), use)}\ntest();`)).toBe(true),
  );

  it("that never runs leaves the layouts of a module", () => check(program(NEVER["a direct `eval`"]!), ["P"]));

  it("leaves the layouts where `with` never runs", () =>
    checkScript(program(`function make(o) { with (o) { return last; } }`), ["P"]));

  it.each(Object.entries(RUNS))("counts where it runs: %s", (name, [top, use]) =>
    checkScript(program(replaced(top), `${use} out.push(changed.x);`), name === "one of two" ? [] : ["P"]),
  );

  it.each(CALLS)("knows what runs in Node: %s", async (code) => {
    const { wrong, calls } = await comparedWithNode(code);
    expect(wrong).toEqual([]);
    expect(calls).toBeGreaterThan(0);
  });
});

/** How often the analysis starts for each text, as one compile analyses the program after each rewrite. */
function analysesOf(...texts: readonly string[]): readonly number[] {
  const givenUp = new GivenUp();
  return texts.map((text) => {
    const { entryFile, checker } = analyzeMultiSource({ "p.js": text }, "p.js", undefined, { allowJs: true });
    let starts = 0;
    const start = () => {
      starts++;
      return () => true;
    };
    knownTypesWhile(start, entryFile, checker, { isCompiled: true, isScript: true, ...givenUp });
    return starts;
  });
}

describe("#10786: once such code is found to run, no later analysis of the compile leaves it out", () => {
  const runs = `function make(a) { return eval(a); } make(text);`;
  it("also where another part of the file has changed", () => expect(analysesOf(runs, `1; ${runs}`)).toEqual([2, 1]));
  it("but not where the function itself has changed", () =>
    expect(analysesOf(runs, runs.replace("return", "return 1,"))).toEqual([2, 2]));
  it("nor where it never runs", () => expect(analysesOf(NEVER["`Function`"]!, NEVER["`Function`"]!)).toEqual([1, 1]));
});
