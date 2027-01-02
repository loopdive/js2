// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #11092: a top-level `let` without a value compiles also where the object flow finds that it only holds numbers or
// booleans. It still is `undefined` until its first store, and not to be read before its declaration.
import { afterEach, expect, it } from "vitest";
import { agreesWithNode, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

afterEach(yieldToRpc);

const SLOW = 300_000;
const PRELUDE = `var out = "";
function put(v) { out += typeof v + String(v) + ";"; }
`;

it.each([
  ["numbers", "let a, b; a = 1; b = a + 1; put(a + b); a++; put(a);"],
  ["booleans", "let b; b = true; put(b); b = !b; put(b);"],
  ["a store that nothing reads", "let x; x = 1;"],
  ["a read in a function after the store", "let x; function get() { return x; } x = 1; put(get());"],
  ["a read in a function before the store", "let x; function get() { return x; } put(get()); x = 1; put(get());"],
  ["a store that may not run", "let x; function set() { x = 4; } if (out) set(); put(x); set(); put(x);"],
  ["a read before the declaration", "try { x; } catch (e) { put(e.name); } let x; x = 2; put(x);"],
  ["a declared type", "/** @type {number} */ let x; put(x); x = 1; put(x);"],
  ["a store before the declaration", "try { x = 1; } catch (e) { put(e.name); } let x; x = 2; put(x);"],
])(
  "%s",
  async (_name, body) => {
    await agreesWithNode(PRELUDE + body, true, runnerOptions());
  },
  SLOW,
);
