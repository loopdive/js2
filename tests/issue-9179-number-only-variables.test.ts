// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9179 — in a program that holds BigInts, an operator beside a variable that only ever holds Numbers computes Numbers.
// Such an operator throws a TypeError for a BigInt, so every way in which a variable can get one is tried.
import { describe, expect, it } from "vitest";
import { modulesAgreeWithNode } from "./helpers/prepared-module-agreement.js";
import { compileMultiAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";

const SLOW = 300_000;

/**
 * `put(v)` reports what operators answer that keep a BigInt one. A Number and a BigInt have no product. The checker does
 * not know that `BIG` is a BigInt: it would answer in place of the rule.
 */
const PRELUDE = `var out = "", id = function (x) { return x; }, BIG = id(BigInt(3)), ASYNC = 4;
function show(f) { try { var r = f(); return typeof r + String(r); } catch (e) { return e.name; } }
function put(v) {
  out += [function () { return -v; }, function () { return v * v; }, function () { return v - ASYNC; }].map(show) + " ";
}
`;

/** Each leaves in \`x\`, which starts as a Number or nothing, what \`put\` gets. */
const STORES: Readonly<Record<string, string>> = {
  "no other store": "var x = 1; put(x);",
  "a store": "var x = 1; x = BIG; put(-x * x);",
  "a store of a store": "var y, x = 1; x = y = BIG; put(-x * x);",
  "a store of a variable that has one": "var x = 1, y = 2, z = BIG; x = y; y = z; x = y; put(-x * x);",
  "a second declaration": "var x = 1; var x = BIG; put(-x * x);",
  "a declaration without a value": "var x; if (BIG) x = BIG; put(-x * x);",
  "a store in a closure": "var x = 1; (function () { x = BIG; })(); put(-x * x);",
  "a logical assignment": "var x = 0; x ||= BIG; put(-x * x);",
  "a compound assignment": 'var x = ""; x = 0n; x += BIG; put(-x * x);',
  "either operand": "var x = 0 || BIG; put(-x * x); var y = BIG || 1; put(-y * y); var z = null ?? BIG; put(-z * z);",
  "a conditional": "var x = id(1) ? BIG : 1; put(-x * x); var y = id(0) ? 1 : BIG; put(-y * y);",
  "an operator over two": "var x = BIG * BIG; put(-x * x);",
  "a comma": "var x = (1, BIG); put(-x * x);",
  "an array pattern": "var x = 1; [x] = [BIG]; put(-x * x);",
  "a default in a pattern": "var x = 1; [x = BIG] = []; put(-x * x); var { y = BIG } = {}; put(-y * y);",
  "an object pattern": "var x = 1; ({ a: x } = { a: BIG }); put(-x * x);",
  "a rest in a pattern": "var x = 1; [...x] = [BIG]; x.valueOf = function () { return BIG; }; put(-x * x);",
  "a loop over values": "var x = 1; for (x of [BIG]); put(-x * x); for (const y of [BIG]) put(-y * y);",
  "a loop over keys": "var x = 1; for (x in { 5: 1 }); put(x - ASYNC);",
  "a caught value": "try { throw BIG; } catch (x) { put(-x * x); }",
  "a declaration in a catch": "try { throw 1; } catch (x) { var x = BIG; put(-x * x); }",
  steps: "var x = BIG; x++; --x; put(-x * x); put(x++ * x--);",
  "an object that converts to one": "var x = { valueOf: function () { return BIG; } }; put(-x * x); x = 1; put(x);",
  "a function that converts to one":
    "var x = 1; x = function () {}; x.valueOf = function () { return BIG; }; put(id(-x) * x);",
  "a static block": "class C { static { var x = 1; (function () { x = BIG; })(); put(-x * x); } }",
  "a parameter": "(function (x) { var x; put(-x * x); })(BIG); (function (x = BIG) { put(-x * x); })();",
};

/** The same, only for sloppy code. */
const SLOPPY_STORES: Readonly<Record<string, string>> = {
  "a function in a block": "var x = 1; { function x() {} } x.valueOf = function () { return BIG; }; put(-x * x);",
  "a function in a block, beside a variable outside":
    "var x = 1; (function () { { function x() {} } x.valueOf = function () { return BIG; }; put(id(-x) * x); })();",
  "a function in a block, read by a closure":
    "var x = 1; (() => { { function x() {} } x.valueOf = () => BIG; (() => put(id(-x) * x))(); })();",
  "a store in a with statement": "var x = 1; with ({ y: 1 }) x = BIG; put(-x * x);",
  "a read in a with statement": "var x = 1; with ({ x: BIG }) put(-x * x);",
  "the arguments":
    "var arguments; arguments[Symbol.toPrimitive] = function () { return BIG; }; put(-arguments * arguments);",
  "a parameter through the arguments": "(function (x) { arguments[0] = BIG; put(-x * x); })(1);",
};

const inFunctions = (stores: Readonly<Record<string, string>>): string =>
  Object.values(stores)
    .map((body) => `(function () { ${body} })();\nout += "/";`)
    .join("\n");

const script = (body: string): Promise<void> => agreesWithNode(PRELUDE + body, true, runnerOptions(), freshRealmOut);

describe("#9179 variables of Numbers in a program that holds BigInts", () => {
  it("variables of functions", () => script(inFunctions({ ...STORES, ...SLOPPY_STORES })), SLOW);

  it(
    "variables of a script, which are properties of the global object",
    () =>
      script(`var a = 1, b = 1, c = 1; let d = 1; const e = 1;
a = BIG; put(-a * a); globalThis.b = BIG; put(-b * b); this["c"] = BIG; put(-c * c); d = BIG; put(-d * d); put(e);`),
    SLOW,
  );

  it(
    "variables of modules",
    () =>
      modulesAgreeWithNode({
        "entry.mjs": `import { count, step, LIMIT, late } from "./other.mjs";
import * as other from "./other.mjs";
${PRELUDE}
put(count * LIMIT); step(); put(-count * count); put(late); put(-other.count * other.count);
{ let x = 1; x = BIG; put(-x * x); } ${inFunctions(STORES)}`,
        "other.mjs": `export let count = 1; export const LIMIT = 5; export function step() { count = BigInt(7); }
export var late; late = LIMIT * 2;`,
      }),
    SLOW,
  );

  it(
    "no operator beside such a variable asks for a BigInt",
    async () => {
      const operators: Readonly<Record<string, string>> = {
        variable: "return flags & ASYNC;",
        computed: "return flags & SCOPE;",
        chosen: "return flags & (flags ? TOP : 0);",
        imported: "return flags & LIMIT;",
        late: "var step; if (flags) step = 1; else step = TOP; step++; return flags - step;",
        text: "var text; text = typeof flags; return flags * text;",
        any: "return flags & BIG;",
      };
      const files = {
        "limit.mjs": "export var LIMIT; LIMIT = 6;",
        "entry.mjs": `import { LIMIT } from "./limit.mjs";
${Object.entries(operators)
  .map(([name, body]) => `function ${name}(flags) { ${body} }`)
  .join("\n")}
const all = { ${Object.keys(operators).join(", ")} };
var BIG = BigInt(3), TOP = 1, ASYNC = 4, SCOPE = TOP | ASYNC;
for (const name in all) console.log(String(all[name](name === "any" ? 7n : 7)));`,
      };
      const options = { ...runnerOptions(), fileName: "entry.mjs", scriptGoal: false, moduleGoal: true, emitWat: true };
      const { errors, wat } = await compileMultiAfterRpc(files, "entry.mjs", options);
      expect(errors.filter(({ severity }) => severity !== "warning")).toEqual([]);
      const asking = Object.keys(operators).filter((name) =>
        watCallTargets(wat!, watFunction(wat!, name)).some((called) => called.startsWith("__numeric_")),
      );
      expect(asking).toEqual(["any"]);
    },
    SLOW,
  );
});
