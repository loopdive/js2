// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7106 — `Number.<CONSTANT>` and `Math.<CONSTANT>`, and a variable of the program named `Number`.
import { describe, expect, it } from "vitest";
import { compile, type CompileResult } from "../src/index.js";

type Lane = "standalone" | "default";

function node(source: string): number {
  return new Function(`${source.replace(/\bexport /g, "")}\nreturn run();`)() as number;
}

async function compileOn(source: string, lane: Lane): Promise<CompileResult> {
  const result = await compile(source, {
    fileName: "test.js",
    allowJs: true,
    ...(lane === "standalone" ? { target: "standalone" } : {}),
    skipSemanticDiagnostics: true,
    emitWat: true,
  } as Parameters<typeof compile>[1]);
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  return result;
}

async function run(result: CompileResult, lane: Lane): Promise<number> {
  const imports = (lane === "standalone" ? {} : result.importObject) as WebAssembly.Imports;
  const { instance } = await WebAssembly.instantiate(result.binary, imports);
  (result.importObject as { setInstance?: (i: WebAssembly.Instance) => void } | undefined)?.setInstance?.(instance);
  (instance.exports.__module_init as (() => void) | undefined)?.();
  return (instance.exports.run as () => number)();
}

const PROGRAM = `
function big(x) { return x > Number.MAX_VALUE / 2; }
function inf(x) { return x === Number.POSITIVE_INFINITY || x === Number.NEGATIVE_INFINITY; }
function nan() { return Number.NaN; }
function area(r) { return Math.PI * r * r; }
function safe(x) { return x <= Number.MAX_SAFE_INTEGER && x >= Number.MIN_SAFE_INTEGER; }
export function run() {
  var n = 0;
  if (big(Number.MAX_VALUE)) n += 1;
  if (!big(1)) n += 2;
  if (inf(1 / 0) && inf(-1 / 0) && !inf(5)) n += 4;
  if (nan() !== nan()) n += 8;
  if (area(2) === Math.PI * 4) n += 16;
  if (safe(9007199254740991) && !safe(9007199254740992)) n += 32;
  if (Number.EPSILON === Math.pow(2, -52) && Number.MIN_VALUE === 5e-324) n += 64;
  if (Math.LN2 > 0.69 && Math.LN2 < 0.7 && Math.SQRT2 > 1.41 && Math.SQRT1_2 < 0.71) n += 128;
  return n;
}`;

const SHADOWED = `
var Number = { MAX_VALUE: 7, NaN: 8 };
function viaModuleShadow() { return Number.MAX_VALUE + Number.NaN; }
export function run() { return viaModuleShadow() === 15 ? 1 : 0; }`;

// A name that the namespace only inherits is no constant.
const PROTOTYPE_KEYS = `
export function run() {
  var mathCtor = Math["constructor"];
  return mathCtor === Object ? 1 : 0;
}`;

describe("#7106 — Number and Math constants", () => {
  for (const lane of ["standalone", "default"] as const) {
    it(`answer like Node (${lane})`, async () => {
      const expected = node(PROGRAM);
      expect(expected).toBe(255);
      const result = await compileOn(PROGRAM, lane);
      expect(await run(result, lane)).toBe(expected);
    });
  }

  for (const lane of ["standalone", "default"] as const) {
    it(`an inherited name is no constant (${lane})`, async () => {
      const result = await compileOn(PROTOTYPE_KEYS, lane);
      expect(await run(result, lane)).toBe(node(PROTOTYPE_KEYS));
    });
  }

  it("a variable of the program named `Number`", async () => {
    expect(await run(await compileOn(SHADOWED, "standalone"), "standalone")).toBe(node(SHADOWED));
  });
});
