// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it("keeps literal property names out of value checks while evaluating computed keys and values once", async () => {
  await agreesWithNode(
    `
    var trace = "", step = {done: false, value: 3};
    function key() { trace += "k"; return "done"; }
    function value() { trace += "v"; return true; }
    function next() { step = {done: true}; return step; }
    var a = next(), b = {[key()]: value()};
    var out = trace + "|" + a.done + "|" + b.done;
  `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);

it("preserves ordinary property values before destructuring and honors explicit undefined", async () => {
  await agreesWithNode(
    `
    var out = "", calls = 0;
    function fallback() { calls++; return "fallback"; }
    function consume({w: [first, second] = [4,5], s: value = fallback()}) {
      out += first + "|" + second + "|" + value + ";";
    }
    consume({w: [7, undefined], s: false});
    consume({w: undefined, s: undefined});
    out += calls;
  `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);
