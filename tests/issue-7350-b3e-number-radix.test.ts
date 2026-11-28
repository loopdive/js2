// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7350 B3e — Number.prototype.toString(radix) on the Prepared path (src/ir/program/number-to-string-radix.ts). A
// constant radix is read at compile time: outside 2–36 a catchable RangeError, 10 ToString, any other the native radix
// body behind a guard that aborts by name where the body would print other digits than node (#7653). Any other radix
// is the named run-time abort (#7655). The RangeError constructor is reserved only where a program raises one.
//
// Each program computes `out` and is checked against node in a fresh realm, with a wrong answer that must throw
// (tests/helpers/prepared-node-agreement.ts). Every program calls a function expression, as the test262 harness does.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  refusal,
  runPrepared,
  runnerOptions,
  yieldToRpc,
} from "./helpers/prepared-node-agreement.js";
import { parseMeta } from "./test262-runner.js";
import { assembleOriginalHarness } from "./test262-original-harness.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;
const CALLS = "\nvar k = function(){ return 1; }; k();";
const inFunction = (body: string) => `function run() {\n${body}\nreturn out;\n}\nvar out = run();`;
const both = (body: string) => [body, inFunction(body)];
const agrees = (body: string) => agreesWithNode(body + CALLS, true, runnerOptions(), freshRealmOut);
/** `expression` caught into `name`: the error's class test, name and message, or "returned". */
const caught = (name: string, expression: string) =>
  `var ${name}; try { ${expression}; ${name} = "returned"; } catch (e) { ${name} = String(e instanceof RangeError) + e.name + ":" + e.message; }`;
const INTEGERS = ["0", "-0", "1", "-1", "255", "-255", "9007199254740991"];
const OUT_OF_RANGE = ["1", "37", "0", "null", "NaN", "Infinity", "-Infinity", "-0"];

const AGREEING: readonly (readonly [string, string])[] = [
  [
    "Number.prototype in radix 2, 16 and 36",
    "var out = Number.prototype.toString(2) + Number.prototype.toString(16) + Number.prototype.toString(36);",
  ],
  [
    "integers in radix 2, 8, 16 and 36",
    `var out = ${INTEGERS.map((v) => [2, 8, 16, 36].map((r) => `new Number(${v}).toString(${r})`).join(' + "," + ')).join(' + ";" + ')};`,
  ],
  [
    "radix undefined, 10, 10.5 and 16.9",
    "var w = new Number(255.5); var out = w.toString(undefined) + w.toString(10) + w.toString(10.5) + new Number(255).toString(16.9);",
  ],
  [
    "0.5 in radix 10 and 10.5, through ToString",
    "var out = new Number(0.5).toString(10) + new Number(0.5).toString(10.5);",
  ],
  [
    "NaN and the infinities in radix 3 and 36",
    "var out = new Number(NaN).toString(3) + new Number(Infinity).toString(3) + new Number(-Infinity).toString(36) + new Number(NaN).toString(36);",
  ],
  [
    "power-of-2 fractions in radix 2 and 16, and 2^-48 (3.552713678800501e-15)",
    "var out = new Number(0.5).toString(2) + new Number(-255.5).toString(2) + new Number(-255.5).toString(16) + new Number(3.552713678800501e-15).toString(2);",
  ],
  [
    "a wrapper through a variable, with Number.prototype.toString as its own toString",
    "var w = new Number(255); w.toString = Number.prototype.toString; var v = w; var out = v.toString(16);",
  ],
  [
    "the RangeError of every out-of-range constant, catchable",
    `${OUT_OF_RANGE.map((radix, index) => caught(`o${index}`, `new Number(255).toString(${radix})`)).join("\n")}
var out = ${OUT_OF_RANGE.map((_, index) => `o${index}`).join(' + "|" + ')};`,
  ],
  ["NaN with radix 1: the radix is validated first", `${caught("out", "new Number(NaN).toString(1)")}`],
  [
    "thisNumberValue first: a String object with radix 1, and a valueOf radix never read",
    `var seen = { v: "" }; var r = {}; r.valueOf = function () { seen.v = seen.v + "v"; return 2; };
var s = new String("x"); s.toString = Number.prototype.toString;
var a; try { s.toString(1); } catch (e) { a = e.name; }
var b; try { s.toString(r); } catch (e) { b = e.name; }
var out = a + b + seen.v;`,
  ],
];

describe("#7350 B3e — Number.prototype.toString(radix) agrees with node", () => {
  it.each(
    AGREEING.flatMap(([name, body]) =>
      both(body).map((program, index) => [`${name}${index ? " (function)" : ""}`, program]),
    ),
  )("%s", (_name, program) => agrees(program), SLOW);
});

const ABORT = {
  fraction: "Number.prototype.toString(radix) of a fraction the native formatter cannot print exactly (#7653)",
  integer: "Number.prototype.toString(radix) of an integer beyond 2^53 - 1 (#7653)",
  nonConstant: "Number.prototype.toString with a non-constant radix",
} as const;
const ABORTS: readonly (readonly [string, string, string])[] = [
  ["1e-15 in radix 2", "var out = new Number(1e-15).toString(2);", ABORT.fraction],
  ["5e-324 in radix 2", "var out = new Number(5e-324).toString(2);", ABORT.fraction],
  ["0.5 in radix 3", "var out = new Number(0.5).toString(3);", ABORT.fraction],
  ["1e21 in radix 16", "var out = new Number(1e21).toString(16);", ABORT.integer],
  ['the string "16"', 'var out = new Number(255).toString("16");', ABORT.nonConstant],
  ["a variable radix", "var r = 16; var out = new Number(255).toString(r);", ABORT.nonConstant],
  [
    "a valueOf radix on a Number receiver (not called)",
    'var seen = { v: "" }; var r = {}; r.valueOf = function () { seen.v = "v"; return 2; }; var out = new Number(3).toString(r) + seen.v;',
    ABORT.nonConstant,
  ],
  [
    "a radix whose valueOf throws (node: caught)",
    'var r = {}; r.valueOf = function () { throw new Error("v"); }; var out; try { out = new Number(3).toString(r); } catch (e) { out = "caught"; }',
    ABORT.nonConstant,
  ],
];

describe("#7350 B3e — named run-time aborts", () => {
  it.each(ABORTS)(
    "%s",
    (_name, body, reason) => abortsAtRunTime(body + CALLS, runnerOptions(), reason, freshRealmOut),
    SLOW,
  );
  it.each([
    ["0.5 in radix 2", "var out = new Number(0.5).toString(2);"],
    ["2^53 - 1 in radix 16", "var out = new Number(9007199254740991).toString(16);"],
  ])("the twin agrees: %s", (_name, body) => agrees(body), SLOW);
});

describe("#7350 B3e — typed-number receivers still refuse (out of scope)", () => {
  it.each(["var out = (255).toString(16);", "var n = 255; var out = n.toString();"])(
    "%s",
    async (body) => expect(await refusal(body + CALLS, runnerOptions())).toContain("on f64 not in slice 4"),
    SLOW,
  );
});

/** The WAT of `source` on the runner options. */
async function wat(source: string): Promise<string> {
  await yieldToRpc();
  const result = await compile(source + CALLS, { ...runnerOptions(), emitWat: true });
  expect(result.success).toBe(true);
  return result.wat!;
}

describe("#7350 B3e — the RangeError on demand", () => {
  it(
    "a program that raises none has no RangeError constructor and no RangeError name",
    async () => expect(await wat("var out = new Number(255).toString(16);")).not.toContain("RangeError"),
    SLOW,
  );
  it(
    "without the Error family it is the substrate's $Error_struct, and the host sees it thrown",
    async () => {
      const source = "new Number(255).toString(37);";
      expect(() => runInNewContext(source + CALLS, {})).toThrow(/radix/);
      const text = await wat(source);
      expect(text).toContain("$__new_RangeError");
      expect(text).not.toContain("%RangeError%");
      expect(await runPrepared(source + CALLS, runnerOptions())).toBe("threw");
    },
    SLOW,
  );
  it(
    "with the family held it is a %RangeError.prototype% object",
    async () => {
      const text = await wat("var out; try { new Number(255).toString(37); } catch (e) { out = e.name; }");
      expect(text).toContain("$__new_RangeError");
      expect(text).toContain("%RangeError.prototype%");
    },
    SLOW,
  );
});

const ROOT = join(__dirname, "..");
const ROWS = ["A1_T02", "A1_T03", "A2_T01", "A2_T16", "A2_T34", "A3_T01", "A3_T02", "A3_T03", "A3_T04"];

/** The test262 row `body` behind the runner's real harness assembly: "returned", or what it threw. */
async function behindPrelude(body: string): Promise<string> {
  await yieldToRpc();
  const result = await compile(assembleOriginalHarness(body, parseMeta(body)).primary.source, runnerOptions());
  expect(result.errors.filter((error) => error.severity === "error")).toEqual([]);
  try {
    (instantiatePreparedArtifact(result).instance.exports.__module_init as () => void)();
    return "returned";
  } catch (error) {
    return (error as Error).constructor.name;
  }
}

describe("#7350 B3e — the S15.7.4.2 rows behind the real prelude", () => {
  it.each(ROWS)(
    "S15.7.4.2_%s",
    async (row) => {
      const body = readFileSync(
        join(ROOT, "test262/test/built-ins/Number/prototype/toString", `S15.7.4.2_${row}.js`),
        "utf8",
      );
      expect(await behindPrelude(body)).toBe("returned");
      // A1/A2: a wrong expected string fails; A3: a catch that requires the RangeError still returns.
      const twin = row.startsWith("A3")
        ? body.replace(/catch \(e\) \{\}/g, "catch (e) { if (!(e instanceof RangeError)) throw e; }")
        : body.replace('"-1"', '"-2"');
      // The prelude reports a failed assertion through code that is itself a run-time abort today.
      const verdict = await behindPrelude(twin);
      if (row.startsWith("A3")) expect(verdict).toBe("returned");
      else expect(verdict).not.toBe("returned");
    },
    SLOW,
  );
});
