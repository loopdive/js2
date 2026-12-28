// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10188: `trimLeft` and `trimRight` are the methods `trimStart` and `trimEnd`, also where the program replaces one. */
import { it } from "vitest";
import { expectScriptCompletes, itAnswersAsNode } from "./helpers/answers-as-node.js";

const CALLS = `
  export function left() { return " x ".trimLeft(); }
  export function start() { return " x ".trimStart(); }
  export function right() { return " x ".trimRight(); }`;

const ALL = { left: [], start: [], right: [] };

itAnswersAsNode([
  ["called on a text", CALLS, ALL],
  ["compared with a text", 'export function same() { return " x ".trimLeft() === "x "; }', { same: [] }],
  ["trimLeft replaced", `String.prototype.trimLeft = function () { return "own"; }; ${CALLS}`, ALL],
  ["trimStart replaced", `String.prototype.trimStart = function () { return "own"; }; ${CALLS}`, ALL],
]);

// A script alone: what calls its exports from outside would make every property one that anybody may write.
it(
  "an object with its own trimLeft keeps it",
  () =>
    expectScriptCompletes(`
    function plus(o) { let r = o.trimLeft(); return r + 1; }
    var own = { trimLeft: function () { return 5; } };
    if (plus(Math.random() > 2 ? "  x" : own) !== 6) throw 1;`),
  120_000,
);
