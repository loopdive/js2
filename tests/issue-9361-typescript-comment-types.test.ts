// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9361) A type in a JSDoc comment decides nothing, in a TypeScript file as in a JavaScript file. */
import { describe, expect, it } from "vitest";
import { agreesWithNode, preparedOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;

const WRONG: readonly (readonly [string, string])[] = [
  ["a variable", `/** @type {number} */ var v = "s"; var out = String(v + 1);`],
  [
    "a parameter and a result",
    `/** @param {number} x @return {number} */ function f(x) { return x + 1; } var out = String(f("a")) + f(2);`,
  ],
  [
    "a class of its own and a type definition",
    `/** @constructor */ function A(x) { this.x = x; }
/** @typedef {{y: number}} P */
/** @type {A} */ var a = null;
/** @param {A} p @return {string} */ function g(p) { return p.x; }
/** @param {P} p */ function h(p) { return p.y; }
var out = String(a) + g({ x: 7 }) + g(new A("q")) + h({}) + h({ y: "s" });`,
  ],
  [
    "the element of a list",
    `/** @type {Array.<number>} */ var list = ["a", 1, null];
/** @type {string} */ var second = list[1]; var out = "" + (list[0] + 1) + (second + 1) + list[2];`,
  ],
  [
    "the nodes of a tree",
    `function Tree() { this.root = null; }
Tree.Node = function (key) { this.key = key; this.left = null; };
Tree.prototype.put = function (key) { var node = new Tree.Node(key); node.left = this.root; this.root = node; };
/** @param {number} key @return {Tree.Node} */
Tree.prototype.take = function (key) { if (!this.root) return null; var node = this.root; this.root = node.left; return node.key == key ? node : "other"; };
var tree = new Tree(); tree.put(1); tree.put("2");
var out = tree.take(2).key + "|" + tree.take(5) + "|" + tree.take(1);`,
  ],
];

describe.each(["test.ts", "test.js"])("#9361 wrong types in the comments of %s", (fileName) => {
  it.each(WRONG)(
    "%s",
    async (_, source) => {
      expect.hasAssertions();
      await agreesWithNode(source, false, { ...preparedOptions(), skipSemanticDiagnostics: true, fileName });
    },
    SLOW,
  );
});
