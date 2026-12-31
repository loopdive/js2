// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10230: in sloppy code the function of a block has its name in the function around the block too. The object flow took
// such a name for undefined, or for what it means further out, in programs with typed bodies for direct calls.
import { runInNewContext } from "node:vm";
import { beforeAll, describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { runWasiModule } from "./helpers/wasi-command.js";

const PRELUDE = `
function P(x, y) { this.x = x; this.y = y; }
P.prototype.plain = function () { { function late() { return 3; } } return late(); };
// The compiler makes structs only where most accesses are of them.
P.prototype.sum = function () { return ${"this.x + this.y + ".repeat(20)}0; };
var p = new P(1, 2);
p.sum();
function plain() { { function late() { return 3; } } return late(); }
function twoOfThem(c) { if (c) { function late() { return 1; } } else { function late() { return "b"; } } return late(); }
function inSwitch(c) { switch (c) { case 1: function late() { return "s"; } } return late(); }
function fromClosure() { { function late() { return 3; } } return (function () { return late(); })(); }
function takesInstance() { { function late(q) { return q.x; } } return late(new P(5, 6)); }
function givesIt() { { function late(q) { return q.x; } } return late; }
function makes() { { function Q(v) { this.v = v; } Q.prototype.get = function () { return this.v; }; } return new Q(4).get(); }
function isReplaced() { { function late() { return 3; } } late = new P(7, 8); return late.x; }
function itself() { { function itself() { return 4; } } return itself(); }
function other() { return "outer"; }
function hides() { { function other() { return 3; } } return other(); }
function hidesAndStores() { { function other() { return 3; } } other = new P(7, 8); return other.x; }
function staysOutside() { { let other = 1; { function other() { return 5; } } } return other(); }
function ofGenerator() { { function* other() { yield 1; } } return other(); }
const fixed = function () { return "c"; };
function hidesConstant() { { function fixed() { return 5; } } return fixed(); }
function inDefault(a = other() + 1) { { function other() { return 3; } } return a + other(); }
function inClosureOfDefault(a = () => other()) { { function other() { return 3; } } return a() + other(); }
var stored = 5;
function storesInDefault(a = (stored = "text")) { { function stored() { return 3; } } return typeof stored; }
function readsStored() { return stored + 1; }
var computed = {
  [other()]() { { function other() { return 3; } } return other(); },
  [(stored += 1)]() { { function stored() {} } return typeof stored; },
};
const arrow = () => { { function late() { return 3; } } return late(); };
function* generator() { { function late() { return 3; } } yield late(); }
function hidesBuiltIn() { { function parseInt() { return "own"; } } return parseInt("7"); }
function hidesBuiltInLater() { var before = typeof parseInt; { function parseInt() { return "own"; } } return before; }
function deletes() { { function late() { return 3; } } return delete late + "" + late(); }
function early() { try { late(); } catch (e) { return e.name; } { function late() { return 3; } } }
`;

const CALLS = {
  "called behind the block": `p.x + "," + plain()`,
  "called behind the block in a method": `p.x + "," + p.plain()`,
  "called before the block": `early()`,
  "one of two": `twoOfThem(true) + twoOfThem(false)`,
  "in a switch": `inSwitch(1)`,
  "in a default value, where the name is another": `inDefault() + inClosureOfDefault()`,
  "with the name of a variable that a default value stores in": `readsStored() + storesInDefault() + readsStored()`,
  "in a computed name, where the name is another": `computed.outer() + computed["6"]() + readsStored()`,
  "in an arrow function": `arrow()`,
  "in a generator": `generator().next().value`,
  "with the name of a built-in": `hidesBuiltIn() + hidesBuiltInLater() + parseInt("7")`,
  "that delete leaves alone": `deletes()`,
  "called from a closure": `fromClosure()`,
  "as a constructor": `makes()`,
  "with the name of the function around it": `itself()`,
  "with the name of a function further out": `hides() + other()`,
  "with the name of a constant further out": `hidesConstant() + fixed()`,
  "that stays in its block because of a let": `staysOutside()`,
  "that stays in its block as a generator": `ofGenerator()`,
};

/** These hand an instance to code that is not known, which leaves the program without structs. */
const CALLS_WITH_INSTANCES = {
  "with an instance": `takesInstance()`,
  "as a value": `givesIt()(new P(5, 6))`,
};
const CALLS_THAT_STORE = {
  "replaced by an instance": `isReplaced()`,
  "with that name, replaced": `hidesAndStores() + other()`,
};

/** What the script prints for each call in Node, in js2, and whether `plain` has a body for direct calls there. */
async function printed(calls: Readonly<Record<string, string>>) {
  const source = [PRELUDE, ...Object.values(calls).map((call) => `console.log(String(${call}));`)].join("\n");
  const node: string[] = [];
  runInNewContext(source, { console: { log: (line: string) => node.push(line) } });
  const { binary, wat } = await compile(source, { target: "wasi", fileName: "script.js", emitWat: true });
  const js2 = (await runWasiModule(binary)).out!.trimEnd().split("\n");
  return { node, js2, hasBody: wat.includes("(func $plain__body_0 ") };
}

describe.each([
  ["", CALLS, true],
  [" that get instances", CALLS_WITH_INSTANCES, false],
  [" replaced by instances", CALLS_THAT_STORE, false],
] as const)("#10230 functions of inner blocks%s", (_, calls, hasBody) => {
  // One Script for all, compiled once.
  let lines: Awaited<ReturnType<typeof printed>>;
  beforeAll(async () => {
    lines = await printed(calls);
    expect(lines.hasBody).toBe(hasBody);
  }, 120_000);

  it.each(Object.keys(calls).map((title, row) => [title, row] as const))("%s", (_, row) =>
    expect(lines.js2[row]).toBe(lines.node[row]),
  );
});
