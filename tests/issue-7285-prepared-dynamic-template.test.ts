// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7285 — on the Prepared path a template substitution of a dynamic value is ToString'd by `dyn.to_string` (the
// string hint: toString before valueOf), instead of refusing the unit with "template substitution lowered to dynamic".
import { afterEach, it, vi } from "vitest";
import { agreesWithNode } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;

// `t` takes its substitution as an untyped parameter: a dynamic carrier on the Prepared lane.
const T = "function t(v) { return `<${v}>`; }";

it.each([
  ["an object with its own toString", 'var out = t({ toString: function () { return "s"; } });'],
  [
    "toString before valueOf (the string hint)",
    'var out = t({ toString: function () { return "s"; }, valueOf: function () { return 1; } });',
  ],
  ["a plain object", "var out = t({});"],
  [
    "a toString returning an object falls back to valueOf",
    "var out = t({ toString: function () { return {}; }, valueOf: function () { return 7; } });",
  ],
  ["null and undefined", "var out = t(null) + t(undefined);"],
  ["primitive wrappers", 'var out = t(new Boolean(false)) + t(new Number(3)) + t(new String("q"));'],
  ["a boolean, a number and a string", 'var out = t(true) + t(-0) + t(1e21) + t(NaN) + t("x");'],
])(
  "ToStrings %s like node",
  async (_, body) => {
    await agreesWithNode(`${T}\n${body}`);
  },
  SLOW,
);

it(
  "a throwing toString throws, and later spans are not evaluated",
  async () => {
    await agreesWithNode(
      `var log = "";
       function step(v, mark) { log += mark; return v; }
       function t2(a, b) { return \`\${step(a, "a")}|\${step(b, "b")}\`; }
       var out;
       try { t2({ toString: function () { throw 9; } }, 1); out = "no throw"; } catch (e) { out = String(e) + ":" + log; }`,
    );
  },
  SLOW,
);

it(
  "evaluates and converts the spans left to right",
  async () => {
    await agreesWithNode(
      `var log = "";
       function m(n) { return { toString: function () { log += n; return n; } }; }
       function t3(a, b, c) { return \`\${a}-\${b}-\${c}\`; }
       var out = t3(m("1"), m("2"), m("3")) + ":" + log;`,
    );
  },
  SLOW,
);
