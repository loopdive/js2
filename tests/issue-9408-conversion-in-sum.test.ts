// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9408 — a sum with a realm conversion in it (`r = r * 60 + Number(x)`) stored into a variable of numbers. The sum
// counted as a dynamic value, and the function aborted by name.
import { afterEach, expect, it, vi } from "vitest";
import { dynamicLocals } from "./helpers/dynamic-locals.js";
import { agreesWithNode, preparedOptions, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 900_000;
const VALUES = "['2', 'x', '', null, undefined, true, 7, -0, '0x1f', '12px', [3], { valueOf() { return 4 } }]";

/** Each body stores into `r` once for every value `x`. */
const STORES = {
  numbers: [
    "r = r * 60 + Number(x);",
    "r = Number(x) + r;",
    "r = r + parseInt(x, 10);",
    "r = r + parseFloat(x);",
    "r += Number(x);",
    "const n = Number(x); r = r * 2 + n;",
    "r = x ? r + Number(x) : Number(x);",
    "r = r - Number(x) + Number(String(x));",
  ],
  "other conversions": [
    "r = r + String(x);",
    "r = r + Boolean(x);",
    "r = Boolean(x);",
    "r = r + isNaN(x);",
    "r = r + escape(String(x));",
  ],
  "a dynamic value beside the conversion": [
    "r = r + Number(x) + x;",
    "r = x + Number(x);",
    "r = r + (Number(x) || x);",
  ],
  "names of the program's own": [
    "const Number = (v) => 'n' + v; r = r + Number(x);",
    "function parseInt(v) { return [v] } r = r + parseInt(x);",
  ],
} as const;

const program = (stores: readonly string[]): string =>
  [
    `var out = "", total = 1;`,
    ...stores.map(
      (
        store,
        i,
      ) => `function f${i}(values) { let r = 1, log = ""; for (const x of values) { ${store} log += typeof r + r + ";"; } return log; }
out += f${i}(${VALUES}) + "\\n";`,
    ),
    "function add(v) { total = total * 2 + Number(v); }",
    "add('4'); add(7n); add({ valueOf() { return 5 } });",
    "out += typeof total + total;",
  ].join("\n");

for (const [name, stores] of Object.entries(STORES))
  it(`stores a sum of ${name} as node does`, async () => agreesWithNode(program(stores), true, runnerOptions()), SLOW);

it(
  "keeps a variable of numbers typed",
  async () => {
    const source = `var out = "";
      function f(v) { let r = 0; for (const x of v.split(":")) r = r * 60 + Number(x); return r; }
      function g(v) { let s = 1; s = s + String(v) + v; return s; }
      out += f("1:30") + g({});`;
    const script = { ...preparedOptions(), scriptGoal: true, skipSemanticDiagnostics: true };
    expect(await dynamicLocals(source, ["r", "s"], script)).toEqual(["s"]);
  },
  SLOW,
);
