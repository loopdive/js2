// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9698: general objects beside structs: the nodes that a parser makes, and the options that it holds. */
import { describe, expect, it } from "vitest";
import { answerIn, compiled, engineAnswerOf, REPORT, run } from "./helpers/sealed-programs.js";

/** Its instances get too many different fields for a struct, as the nodes of a syntax tree. */
const NODES = `${REPORT}
var names = "abcdefghijklmnopqrstuvwxyz".split("").map(function (c) { return "p" + c; });
var Node = function Node(at, from) { this.type = ""; this.start = at; this.end = 0; if (from) this.from = from; };
Node.prototype.width = function () { return this.end - this.start; };
function make(at, from) { return new Node(at, from); }
function fill(node, i) { node.end = node.start + i; node.type = "T" + i; node[names[i % 26]] = i; return node; }
function show(node) { var all = []; for (var k in node) all.push(k + "=" + (typeof node[k] === "function" ? "f" : node[k])); return all.join(); }`;

describe("#9698 the nodes of a tree", { timeout: 60_000 }, () => {
  const USE = `function test() {
  for (var i = 0; i < 30; i++) t(function () { var n = fill(make(i, i % 3 && "f" + i), i); return show(n) + n.width() + (n instanceof Node) + (n.constructor === Node) + Object.keys(n).length; });
  return out.join(";"); }`;

  it.each(["standalone", "linear"])("are made as in the JS engine: %s", async (target) => {
    const source = `${NODES}\n${USE}`;
    expect(await run(source, "real", { target })).toEqual({ answer: engineAnswerOf(source), sealed: [] });
  });

  it.each([
    ["another prototype", `Node.prototype = { width: function () { return "w"; } };`],
    [
      "another prototype later",
      `t(function () { var n = make(1); Node.prototype = { x: 1 }; return n.x + show(make(2)); });`,
    ],
    ["a prototype that is no object", `Node.prototype = 5;`],
    [
      "a setter above",
      `Object.defineProperty(Node.prototype, "start", { get: function () { return 9; }, set: function (v) { out.push("set" + v); }, enumerable: true });`,
    ],
    ["a constant above", `Object.defineProperty(Node.prototype, "type", { value: "fixed", enumerable: true });`],
    ["a field above", `Object.prototype.from = "above";`],
    [
      "another object",
      `var Plain = Node; Node = function (at) { new Plain(at); return { start: at, width: Plain.prototype.width }; }; Node.prototype = Plain.prototype;`,
    ],
    [
      "a wrapped constructor",
      `function Outer(at) { Node.call(this, at, "outer"); } Outer.prototype = Object.create(Node.prototype); t(function () { var o = fill(new Outer(3), 4); return show(o) + o.width() + (o instanceof Node); });`,
    ],
    [
      "a call without new",
      `t(function () { return Node(1); }); t(function () { return new Node(...[7, "s"]).from; });`,
    ],
    [
      "a bound one",
      `var Bound = Node.bind(null, 40); t(function () { return show(new Bound("b")) + (new Bound() instanceof Node); });`,
    ],
    ["arguments that throw", `t(function () { return new Node(1, (function () { throw new TypeError("x"); })()); });`],
    [
      "arguments that change the prototype",
      `t(function () { return show(new Node(1, (Node.prototype = { y: 2 }, "z"))); });`,
    ],
  ])("with %s, too", async (_, change) => {
    const source = `${NODES}\n${change}\n${USE}`;
    expect((await run(source)).answer).toBe(engineAnswerOf(source));
  });
});

/** `this.options.x` is read often enough for the struct to keep the entries of `options`. */
const OPTIONS = `${REPORT}
function P(options) { this.options = options; this.sum = 0; }
P.prototype.read = function () {
  var a = 0;
  ${Array.from({ length: 6 }, (_, i) => `if (this.options.on) a += this.options.size * ${i + 1}; else a += this.options.name.length;`).join("\n  ")}
  return a + "/" + this.options.name + "/" + this.options.on;
};
function defaults(given) { var o = { on: true, size: 2, name: "n" }; for (var k in given) o[k] = given[k]; return o; }`;

/** What happens to the object between two reads. */
const CHANGES: readonly string[] = [
  `p.options.size = 5; p.options.on = 0;`,
  `Object.defineProperty(p.options, "size", { get: function () { return out.length; }, configurable: true });`,
  `delete p.options.name;`,
  `delete p.options.size; show(); p.options.size = 9;`,
  `delete p.options.size; Object.prototype.size = 11;`,
  `p.options = defaults({ size: 3, on: "" });`,
  `p.options = Object.create(p.options);`,
  `p.options = null;`,
  `p.options = "text";`,
  `Object.freeze(p.options); t(function () { p.options.size = 1; return p.options.size; });`,
  `for (var i = 0; i < 50; i++) p.options["x" + i] = i; p.options.size = 6;`,
];

describe("#9698 the entries that a struct keeps of an object", { timeout: 60_000 }, () => {
  it.each(["standalone", "linear"])("are never out of date: %s", async (target) => {
    const source = `${OPTIONS}
function test() {
  ${CHANGES.map((change) => `(function () { var p = new P(defaults(JSON.parse('{"size":4}'))), q = new P(defaults({})); function show() { t(function () { return p.read() + q.read(); }); } show(); ${change} show(); show(); delete Object.prototype.size; })();`).join("\n  ")}
  return out.join(); }`;
    const { wat, binary } = await compiled(source, "real", { target, emitWat: true });
    expect(wat).toContain("_kept_field");
    expect(await answerIn(binary)).toBe(engineAnswerOf(source));
  });
});
