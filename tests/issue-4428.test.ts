import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

const OPTS = {
  target: "standalone",
  allowJs: true,
  skipSemanticDiagnostics: true,
  deferTopLevelInit: true,
  fileName: "issue-4428.js",
} as const;

async function runJs(source: string): Promise<number> {
  const r = await compile(source, OPTS);
  expect(r.success, r.errors.map((e) => `L${e.line}: ${e.message}`).join("\n")).toBe(true);
  const { instance } = await WebAssembly.instantiate(r.binary, {});
  const exports = instance.exports as Record<string, () => number>;
  if (typeof exports.__module_init === "function") exports.__module_init();
  return exports.test!();
}

describe("#4428 — array element identity survives a rebound var", () => {
  it("Boolean wrapper: x[0] === obj after a primitive-array predecessor", async () => {
    expect(
      await runJs(`var x = new Array(true);
var obj = new Boolean(false);
var x = new Array(obj);
var ok = (x[0] === obj) ? 1 : 0;
export function test() { return ok; }`),
    ).toBe(1);
  });

  it("String wrapper: x[0] === obj after a primitive-array predecessor", async () => {
    expect(
      await runJs(`var x = new Array("1");
var obj = new String("0");
var x = new Array(obj);
var ok = (x[0] === obj) ? 1 : 0;
export function test() { return ok; }`),
    ).toBe(1);
  });

  it("the stored element is an OBJECT, not a re-boxed primitive", async () => {
    // Cross check: a second, distinct wrapper of the SAME value must NOT match,
    // so `x[0] === obj` cannot be passing because everything collapsed to one
    // shared boxed `false`.
    expect(
      await runJs(`var x = new Array(true);
var obj = new Boolean(false);
var other = new Boolean(false);
var x = new Array(obj);
var isObject = (typeof x[0] === "object") ? 1 : 0;
var notOther = (x[0] === other) ? 0 : 1;
export function test() { return isObject + notOther; }`),
    ).toBe(2);
  });

  it("length still reads 1 — the slot stays a vec, only its ELEMENT widens", async () => {
    // A boxed-externref carrier (the other candidate widening) preserves the
    // element identity and breaks `.length`. This assertion is what rules it out.
    expect(
      await runJs(`var x = new Array(true);
var obj = new Boolean(false);
var x = new Array(obj);
var ok = (x.length === 1) ? 1 : 0;
export function test() { return ok; }`),
    ).toBe(1);
  });

  it("plain assignment (no redeclaration) widens too", async () => {
    expect(
      await runJs(`var obj = new Boolean(false);
var x = new Array(true);
x = new Array(obj);
var ok = (x[0] === obj) ? 1 : 0;
export function test() { return ok; }`),
    ).toBe(1);
  });

  it("array literals take the same widening", async () => {
    expect(
      await runJs(`var x = [true];
var obj = new Boolean(false);
var x = [obj];
var ok = (x[0] === obj) ? 1 : 0;
export function test() { return ok; }`),
    ).toBe(1);
  });

  it("a homogeneous primitive array is NOT widened — the predicate needs both domains", async () => {
    // Guards the narrowness of the analysis: without a proven object-element
    // write the slot must keep its element type, so the boolean reads back as a
    // boolean and `x[0] === 1` stays false (no numeric re-box).
    expect(
      await runJs(`var x = new Array(true);
var x = new Array(false);
var ok = (x[0] === false && x.length === 1) ? 1 : 0;
export function test() { return ok; }`),
    ).toBe(1);
  });
});
