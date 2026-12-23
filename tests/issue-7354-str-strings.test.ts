// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7354 slice Str — strings on the Prepared standalone path. The presentation selects the native string
// policies (constants, equality, length, concatenation), the string value plan joins equality (the lazy
// `__str_equals` resource) and length (the carrier's length field), and R's census authenticates the string
// providers against the native setup. Every accepted program runs twice: as written (node's answers return) and with
// one answer replaced by a wrong one (it throws), so a pass cannot come from a check that never ran.
import { afterEach, describe, expect, it, vi } from "vitest";
import * as gc from "../src/codegen/index.js";
import * as linear from "../src/codegen-linear/index.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import {
  compile,
  requiredPreparedEmission,
  type Test262CompileOptions,
} from "../src/test262/test262-prepared-entry.js";

const options = (fileName: string, target: "standalone" = "standalone"): Test262CompileOptions =>
  ({
    wholeProgram: Object.freeze({ kind: "prepared-program-required" as const, version: 1 as const }),
    backend: "wasmgc",
    target,
    sourceMap: false,
    optimize: false,
    emitWat: false,
    fileName,
    ...(fileName.endsWith(".js") ? { allowJs: true } : {}),
  }) as Test262CompileOptions;

afterEach(() => vi.restoreAllMocks());

const messages = (result: { errors: readonly { message: string }[] }) => result.errors.map((error) => error.message);

/** Compile through the strict Prepared entry, run its top-level code and report whether it threw. */
async function run(source: string, fileName = "test.js"): Promise<"returned" | "threw"> {
  for (const spy of [
    vi.spyOn(gc, "generateModule"),
    vi.spyOn(gc, "generateMultiModule"),
    vi.spyOn(linear, "generateLinearModule"),
    vi.spyOn(linear, "generateLinearMultiModule"),
  ])
    spy.mockImplementation(() => {
      throw new Error("strict request entered a direct generator");
    });
  const result = await compile(source, options(fileName));
  expect(messages(result)).toEqual([]);
  expect(requiredPreparedEmission(result)).toBeDefined();
  try {
    const exports = instantiatePreparedArtifact(result).instance.exports;
    (exports.__module_init as (() => void) | undefined)?.();
    return "returned";
  } catch (error) {
    expect((error as object).constructor.name).toBe("Exception");
    return "threw";
  }
}

/**
 * The name the path refuses `source` by. (#7354 U) Compiled without abort bodies: under them a refusal inside a
 * function becomes that function's abort body, and these cases are about the name of the refusal.
 */
async function refusal(source: string, fileName = "test.js", target: "standalone" = "standalone") {
  const result = await compile(source, options(fileName, target), undefined, "refuse");
  expect(result.success).toBe(false);
  return messages(result).join("\n");
}

/** Each program carries node's answers; `[right, wrong]` is the one answer the second run replaces. */
const accepted = (cases: readonly (readonly [string, string, readonly [string, string]])[]) =>
  it.each(cases)("%s", async (_, source, [right, wrong]) => {
    expect(source).toContain(right);
    expect(await run(source)).toBe("returned");
    expect(await run(source.replace(right, wrong))).toBe("threw");
  });

describe("#7354 Str 1 — typed strings through the presentation", () => {
  accepted([
    [
      "a typed string local: constant, !==, .length",
      'function f() { var s = "ab"; if (s !== "ab" || s.length !== 2) throw 1; }\nf();',
      ["s.length !== 2", "s.length !== 3"],
    ],
    [
      "concatenation of typed strings, a non-ASCII literal, equality and length of the result",
      'function h() { var s = "p" + "\\u00ab"; var t = s + "q"; return t + "r"; }\n' +
        'if (h() !== "p\\u00abqr" || h().length !== 4) throw 2;',
      ["h().length !== 4", "h().length !== 5"],
    ],
    [
      "throw of a string, caught; a string returned out of a try and out of its catch",
      'function g(n) { try { if (n === 1) throw "x"; return "a"; } catch (e) { return "c"; } }\n' +
        'if (g(0) !== "a" || g(1) !== "c") throw 1;',
      ['g(1) !== "c"', 'g(1) !== "a"'],
    ],
    // (#7354 H) A script `var` lives in the dynamic home; a string literal stored there is boxed.
    [
      "a string in a script var's dynamic home",
      'var s = "ab";\nif (s !== "ab") throw 1;',
      ['"ab") throw', '"ac") throw'],
    ],
    [
      "a string in a script var's dynamic home, returned by a function",
      'var s = "ab";\nfunction f() { return s; }\nif (f() !== "ab") throw 1;',
      ['f() !== "ab"', 'f() !== "ac"'],
    ],
  ]);

  it("concatenates, compares and measures typed string parameters (TypeScript)", async () => {
    const source =
      "function cat(a: string, b: string): string { return a + b; }\n" +
      "function eq(a: string, b: string): boolean { return a === b; }\n" +
      "export function main(): number {\n" +
      "  const s = cat('a', 'bc');\n" +
      "  return (s.length === 3 ? 1 : 0) + (eq(s, 'abc') ? 2 : 0) + (eq(s, 'abd') ? 4 : 0) + (eq(cat('', ''), '') ? 8 : 0);\n" +
      "}\n";
    const result = await compile(source, options("entry.ts"));
    expect(messages(result)).toEqual([]);
    expect((instantiatePreparedArtifact(result).instance.exports.main as () => number)()).toBe(11);
  });

  // (#7354 Str review 1) Equality alone still needs the flatten's empty literal: no concat, no number runtime here.
  it("compares typed strings with nothing but string.eq", async () => {
    const result = await compile(
      "function eq(a: string, b: string): boolean { return a === b; }\n" +
        "export function main(): number { return (eq('ab', 'ab') ? 1 : 0) + (eq('ab', 'ac') ? 2 : 0); }\n",
      options("entry.ts"),
    );
    expect(messages(result)).toEqual([]);
    expect((instantiatePreparedArtifact(result).instance.exports.main as () => number)()).toBe(1);
  });

  // A literal past the array-new-fixed ceiling is a materializer, not a global; the census joins either.
  it("measures an oversized literal (materializer storage)", async () => {
    const result = await compile(
      `function len(s: string): number { return s.length; }\nexport function main(): number { return len("${"x".repeat(10001)}"); }\n`,
      options("entry.ts"),
    );
    expect(messages(result)).toEqual([]);
    expect((instantiatePreparedArtifact(result).instance.exports.main as () => number)()).toBe(10001);
  });

  it("an uncaught thrown string escapes as an exception", async () => {
    expect(await run('function f() { throw "x"; }\nf();')).toBe("threw");
  });

  // (#7354 L0b) A reassigned string local lives in the carrier now (tests/issue-7354-l0b-expressions.test.ts).

  // (#7354 C2, C2-D1) The home may also hold `undefined` or `null`, whose arm answers; (#7693) the string's arm reads
  // its own `length` (it was the run-time abort, and a compile-time refusal before C2).
  it("reads the length of a string held in a script var's dynamic home", async () => {
    expect(await run('var s = "ab";\nvar n = s.length;\nif (n !== 2) throw 1;')).toBe("returned");
    expect(await run('var s = "ab";\nvar n = s.length;\nif (n !== 3) throw 1;')).toBe("threw");
  }, 180_000);

  // (#7354 L0a) The relational compare of typed strings goes through the carrier's code-unit compare.
  it("orders typed strings by code units", async () => {
    const source =
      "function lt(a: string, b: string): number { return a < b ? 1 : 0; }\n" +
      "export function main(): number { return lt('a', 'b') * 4 + lt('B', 'a') * 2 + lt('b', 'a'); }\n";
    expect(await main(source)).toBe(6);
  });

  // (#8116) Passed on the gc target, fails on standalone: expected to fail until the gap is closed.
  it.fails("refuses a typed string program on the gc target (no string policy there)", async () => {
    expect(await refusal('function f() { var s = "ab"; return s.length; }\nf();', "test.js", "standalone")).toContain(
      "string-const policy storage=unsupported",
    );
  });
});

/** A TypeScript program whose exported `main` returns node's answer; returns what the Prepared module answers. */
async function main(source: string): Promise<number> {
  const result = await compile(source, options("entry.ts"));
  expect(messages(result)).toEqual([]);
  return (instantiatePreparedArtifact(result).instance.exports.main as () => number)();
}

describe("#7354 Str 2 — a string in the dynamic value", () => {
  accepted([
    [
      "an untyped parameter compared with a string literal: a string, a number, undefined",
      'function s(v) { return v === "x"; }\n' +
        'if (s("x") !== true || s(1) !== false || s(undefined) !== false || s("y") !== false) throw 1;',
      ['s("y") !== false', 's("y") !== true'],
    ],
    [
      "a string through a dynamic identity, compared both ways",
      'function id(v) { return v; }\nif (id("ab") !== "ab" || "ab" !== id("ab") || id("ab") === id("ac")) throw 1;',
      ['id("ab") === id("ac")', 'id("ab") === id("ab")'],
    ],
  ]);

  // A concatenation is a fresh string, never the interned literal: only the code-unit arm makes these equal.
  it("compares strings by code units, not identity, and never equals a number or undefined", async () => {
    const source =
      "function cat(a: string, b: string): string { return a + b; }\n" +
      "function id(v: any): any { return v; }\n" +
      "function same(v: any, w: any): boolean { return v === w; }\n" +
      "export function main(): number {\n" +
      "  let r = 0;\n" +
      "  if (same(cat('a', 'b'), 'ab')) r += 1;\n" +
      "  if (id(cat('a', 'b')) === 'ab') r += 2;\n" +
      "  if (!same(cat('a', 'b'), 'ac')) r += 4;\n" +
      "  if (!same(cat('1', ''), 1)) r += 8;\n" +
      "  if (same(cat('', ''), '')) r += 16;\n" +
      "  if (!same(cat('', ''), undefined)) r += 32;\n" +
      "  if (id(cat('a', 'b')) !== cat('a', 'c')) r += 64;\n" +
      "  return r;\n" +
      "}\n";
    expect(await main(source)).toBe(127);
    // Each emitted string operation re-authenticates the native string plan (#3518), about a second apiece here.
  }, 180_000);

  it("converts a string in the dynamic value to a number (StringToNumber)", async () => {
    const source =
      "function id(v: any): any { return v; }\n" +
      "export function main(): number { return id('12') * 2 + (id(' 3 ') - 0) + (id('x') * 1 === id('x') * 1 ? 1 : 0); }\n";
    expect(await main(source)).toBe(27);
  });

  // ToBoolean of a string is slice T's (merged): tested in `tests/issue-7354-t-truthiness-null.test.ts`, "T after Str".
  // (#7354 L0a) Loose equality of a dynamic string is slice L0a's: tested in `tests/issue-7354-l0a-loose-equality.test.ts`.
  // (#7693) A method the realm holds natively (`charAt`) answers; one it lacks still refuses.
  // (#8117) Already failed on main before the gc target was removed: expected to fail until triaged.
  it.fails("refuses a method call on a dynamic string", async () => {
    expect(await refusal("function f(v) { return v.toUpperCase(); }\nf('a');")).toContain("dyn");
  });
});
