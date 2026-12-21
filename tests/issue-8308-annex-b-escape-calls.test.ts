// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, expect, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it(
  "converts code units, including lone surrogates, and preserves malformed escapes",
  () =>
    agreesWithNode(
      `
var out = "";
function pair(s) { return escape(s) + "|" + escape(unescape(s)); }
out += pair("a@*_+-./ ~\\xFF\\u0100\\ud800");
out += pair("%uD83D%uDE00%2f%00%u0g00%a%U0030");
out += escape() + unescape() + escape(null) + unescape(42);
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "evaluates trailing arguments before string conversion",
  () =>
    agreesWithNode(
      `
var out = "", order = "";
function mark() { order += "a"; }
var x = { toString: function() { order += "s"; return "x y"; } };
var encoded = escape(x, mark());
out = order + ":" + encoded + ":" + unescape(encoded);
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "preserves local functions",
  () =>
    agreesWithNode(
      `
function run() { function escape(v) { return "own" + v; } return escape(" "); }
var out = run();
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it.each(["escape", "unescape"])(
  "refuses a stale %s call through an overwritten global",
  async (name) => {
    const result = await refusal(
      `var g = globalThis; g.${name} = function() { return "own"; }; var out = ${name}(" ");`,
      runnerOptions(),
    );
    expect(result).toContain(`direct call to "${name}" has no exact AST-site plan`);
  },
  180000,
);
