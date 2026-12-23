// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7350 B3e — Number.prototype.toString(radix) on the Prepared path (src/ir/program/number-to-string-radix.ts). A
// constant radix is read at compile time: outside 2–36 a catchable RangeError, 10 ToString, any other the native radix
// body behind a guard that aborts by name where the body would print other digits than node (#7653). Any other radix
// is read at run time: an integer from 2 to 36 prints, anything else is the named run-time abort (#7655). The
// RangeError constructor is reserved only where a program raises one.
//
// Each program computes `out` and is checked against node in a fresh realm, with a wrong answer that must throw
// (tests/helpers/prepared-node-agreement.ts). Every program calls a function expression, as the test262 harness does.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IrFunction } from "../src/ir/core/nodes.js";
import * as legalization from "../src/ir/program/dynamic-value-legalization.js";
import type { LegalizationProgram } from "../src/ir/program/dynamic-value-kinds.js";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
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
/** Each row `[name, body, ...rest]` at module level and inside a function. */
const atBothLevels = <Rest extends unknown[]>(rows: readonly (readonly [string, string, ...Rest])[]) =>
  rows.flatMap(([name, body, ...rest]) =>
    both(body).map((program, index): [string, string, ...Rest] => [
      `${name}${index ? " (function)" : ""}`,
      program,
      ...rest,
    ]),
  );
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
    "the exact-fraction floors of radix 16 (2^-348) and 32 (2^-448)",
    "var out = new Number(1.7440603504673385e-105).toString(16) + new Number(1.3758210268297398e-135).toString(32);",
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
  // A script `var` is a global, read at run time; inside a function the same `var` is a constant.
  ["a variable radix of 16", "var r = 16; var out = new Number(255).toString(r);"],
];

describe("#7350 B3e — Number.prototype.toString(radix) agrees with node", () => {
  it.each(atBothLevels(AGREEING))("%s", (_name, program) => agrees(program), SLOW);
});

const ABORT = {
  fraction: "Number.prototype.toString(radix) of a fraction the native formatter cannot print exactly (#7653)",
  integer: "Number.prototype.toString(radix) of an integer beyond 2^53 - 1 (#7653)",
  nonConstant: "Number.prototype.toString with a run-time radix that is no integer from 2 to 36",
} as const;
const ABORTS: readonly (readonly [string, string, string])[] = [
  ["1e-15 in radix 2", "var out = new Number(1e-15).toString(2);", ABORT.fraction],
  ["5e-324 in radix 2", "var out = new Number(5e-324).toString(2);", ABORT.fraction],
  ["0.5 in radix 3", "var out = new Number(0.5).toString(3);", ABORT.fraction],
  ["2^-349, below the radix-16 floor", "var out = new Number(8.720301752336693e-106).toString(16);", ABORT.fraction],
  ["2^-449, below the radix-32 floor", "var out = new Number(6.879105134148699e-136).toString(32);", ABORT.fraction],
  ["1e21 in radix 16", "var out = new Number(1e21).toString(16);", ABORT.integer],
  ['the string "16"', 'var out = new Number(255).toString("16");', ABORT.nonConstant],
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
  it.each(atBothLevels(ABORTS))(
    "%s",
    (_name, body, reason) => abortsAtRunTime(body + CALLS, runnerOptions(), reason, freshRealmOut),
    SLOW,
  );
  it.each(
    atBothLevels([
      ["0.5 in radix 2", "var out = new Number(0.5).toString(2);"],
      ["2^53 - 1 in radix 16", "var out = new Number(9007199254740991).toString(16);"],
    ]),
  )("the twin agrees: %s", (_name, body) => agrees(body), SLOW);
  // A script `var` radix is a global, read at run time; inside a function the same `var` is a constant (RangeError).
  it(
    "a script var radix of 37",
    () =>
      abortsAtRunTime(
        "var r = 37; var out; try { out = new Number(255).toString(r); } catch (e) { out = e.name; }" + CALLS,
        runnerOptions(),
        ABORT.nonConstant,
        freshRealmOut,
      ),
    SLOW,
  );
});

// (#8266) A typed number's method is GetV's (§7.3.3): it is read from the realm's Number.prototype, which a program
// holds once it can reach it (`new Number(…)`), and a run-time abort at the read (#8474) in a program that holds none.
describe("#7350 B3e, #8266 — typed-number receivers", () => {
  it.each(
    atBothLevels([
      [
        "a literal and a variable",
        "var w = new Number(0); var n = 255; var out = (255).toString(16) + n.toString(2) + n.toString() + (0.5).toString(2);",
      ],
    ]),
  )("agree: %s", (_name, body) => agrees(body), SLOW);
  it.each(["var out = (255).toString(16);", "var n = 255; var out = n.toString();"])(
    "abort at the read without Number.prototype: %s",
    (body) =>
      abortsAtRunTime(
        body + CALLS,
        runnerOptions(),
        "member read 'toString' of a number needs Number.prototype's properties",
      ),
    SLOW,
  );
});

/**
 * The gaps of `source`'s functions legalized again, as the compile legalized them but without the entry's radix
 * formatter (`numberFormatRadix`).
 */
async function gapsWithoutFormatter(source: string): Promise<string[]> {
  const legalize = legalization.legalizeDynamicValues;
  const seen: [IrFunction, Parameters<typeof legalize>[1], LegalizationProgram][] = [];
  vi.spyOn(legalization, "legalizeDynamicValues").mockImplementation((fn, allocations, program, abortSite) => {
    seen.push([fn, allocations, program!]);
    return legalize(fn, allocations, program, abortSite);
  });
  await yieldToRpc();
  expect((await compile(source + CALLS, runnerOptions())).success).toBe(true);
  expect(seen.length).toBeGreaterThan(0);
  return seen.flatMap(([fn, allocations, { numberFormatRadix: _, ...program }]) => {
    try {
      legalize(fn, allocations, program);
      return [];
    } catch (error) {
      if (!(error instanceof legalization.DynamicValueGap)) throw error;
      return [error.message];
    }
  });
}

describe("#7350 B3e — outside a source program", () => {
  it(
    "a radix other than 10 refuses without the entry's radix formatter",
    async () => {
      expect(await gapsWithoutFormatter("var out = new Number(255).toString(16);")).toEqual([
        expect.stringContaining("Number.prototype.toString(radix) outside a source program"),
      ]);
    },
    SLOW,
  );
  it(
    "radix 10 needs no formatter",
    async () => {
      expect(await gapsWithoutFormatter("var out = new Number(255).toString(10);")).toEqual([]);
    },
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

/** The function `name` of `text`, up to the next function. */
function funcOf(text: string, name: string): string {
  const start = text.indexOf(`(func ${name} `);
  expect(start).toBeGreaterThanOrEqual(0);
  return text.slice(start, text.indexOf("\n  (func", start + 1));
}

/** The native string literal global `index` of `text` holds: the code units its array is built from. */
function literalGlobal(text: string, index: number): string {
  const global = text.split("\n").filter((line) => /^\s*\(global /.test(line))[index] ?? "";
  const [, operands = "", length = "0"] = /((?:i32\.const -?\d+ )+)array\.new_fixed \d+ (\d+)/.exec(global) ?? [];
  const units = operands
    .trim()
    .split(/\s*i32\.const\s*/)
    .filter(Boolean)
    .map(Number);
  return String.fromCharCode(...units.slice(units.length - Number(length)));
}

describe("#7350 B3e — the RangeError on demand", () => {
  it.each(both("var out = new Number(255).toString(16);"))(
    "a program that raises none has no RangeError constructor and no RangeError name: %s",
    async (source) => expect(await wat(source)).not.toContain("RangeError"),
    SLOW,
  );
  it.each(["new Number(255).toString(37);", "function run() { new Number(255).toString(37); }\nrun();"])(
    "without the Error family it is the substrate's $Error_struct, tagged RangeError and named, and the host sees it thrown: %s",
    async (source) => {
      expect(() => runInNewContext(source + CALLS, {})).toThrow(/radix/);
      const text = await wat(source);
      expect(text).not.toContain("%RangeError%");
      // The builtin RangeError tag (NATIVE_ERROR_TAGS), and the "RangeError" literal as the error's name.
      const body = funcOf(text, "$__new_RangeError");
      expect(body).toContain("i32.const -12");
      const name = /global\.get (\d+)/.exec(body);
      expect(name && literalGlobal(text, Number(name[1]))).toBe("RangeError");
      expect(await runPrepared(source + CALLS, runnerOptions())).toBe("threw");
    },
    SLOW,
  );
  it.each(both("var out; try { new Number(255).toString(37); } catch (e) { out = e.name; }"))(
    "with the family held it is a %RangeError.prototype% object: %s",
    async (source) => {
      const text = await wat(source);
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
