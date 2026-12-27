// #4250: a field that holds a value of one type in the constructor and of another later keeps the later one, and `typeof`
// of the field says so.

import { describe, expect, it } from "vitest";
import { js2Exports } from "./helpers/both-answers.js";

const run = async (source: string): Promise<unknown> =>
  (await js2Exports(source, { fileName: "t.mjs", allowJs: true, skipSemanticDiagnostics: true })).test!();

describe("#4250 — the filed repros", () => {
  it("literal arm (main's original defect): later string write survives, default config", async () => {
    expect(
      await run(`
var A = function A() { this.tag = 1; };
var a = new A();
a.tag = "s";
export function test() { return typeof a.tag === "string" ? 1 : 0; }
`),
    ).toBe(1);
  });

  it("literal arm positive control: with no violating write the value round-trips numerically", async () => {
    expect(
      await run(`
var A = function A() { this.tag = 1; };
var a = new A();
a.tag = 7;
export function test() { return typeof a.tag === "number" && a.tag === 7 ? 1 : 0; }
`),
    ).toBe(1);
  });

  it("param arm: correct with the (now default-ON) slot lever", async () => {
    expect(
      await run(`
var A = function A(n) { this.tag = n; };
var a = new A(1);
a.tag = "s";
export function test() { return typeof a.tag === "string" ? 1 : 0; }
`),
    ).toBe(1);
  });

  it("field-fact arm: correct with the slot lever", async () => {
    expect(
      await run(`
var A = function A(n) { this.pos = n; this.mark = this.pos; };
var a = new A(1);
a.mark = "s";
export function test() { return typeof a.mark === "string" ? 1 : 0; }
`),
    ).toBe(1);
  });

  it("the literal fix survives an unrelated module-wide poison (raw-join split)", async () => {
    // A dictionary-object computed write elsewhere in the module trips the
    // cannot-see poison; the guarded verdict goes DYNAMIC everywhere, but the
    // ENUMERATED string write is still positive evidence — a poison adds
    // unseen writes, it never erases seen ones. acorn-shaped modules have ~20
    // such dictionary writes; without the raw/guarded split the repro fix
    // silently vanished in exactly those modules.
    expect(
      await run(`
var A = function A() { this.tag = 1; };
var a = new A();
a.tag = "s";
export function stash(dict, k, v) { dict[k] = v; }
stash({}, "x", 1);
export function test() { return typeof a.tag === "string" ? 1 : 0; }
`),
    ).toBe(1);
  });

  it("boolean violation of a numeric-literal slot: typeof answers boolean", async () => {
    expect(
      await run(`
var A = function A() { this.tag = 1; };
var a = new A();
a.tag = true;
export function test() { return typeof a.tag === "boolean" ? 1 : 0; }
`),
    ).toBe(1);
  });
});

// ── The lever's fail-closed vs the literal arm's proven-violation asymmetry ──

describe("#4250 — fail-closed lever, violation-only literal veto", () => {
  it("an UNPROVEN write blocks the param-slot lever (fail closed)…", async () => {
    // `v.q` is dynamic; the ctor param is proven f64 by its call site, but the
    // verdict cannot bound the later write, so the slot must stay boxed and
    // the dynamic value must round-trip.
    expect(
      await run(`
var A = function A(n) { this.tag = n; };
var a = new A(1);
export function poke(v) { a.tag = v.q; }
poke({ q: "s" });
export function test() { return typeof a.tag === "string" ? 1 : 0; }
`),
    ).toBe(1);
  });

  it("…while the pre-existing literal arm keeps its slot on an unproven write (recorded asymmetry)", async () => {
    // Violation-only: demoting every long-shipped checker-typed slot with a
    // merely-unproven same-named write would be a mass de-optimization with no
    // observed defect. The residual exposure equals main's pre-#4250 exposure.
    // Observable: the value coerces at the store (NaN), exactly as before.
    expect(
      await run(`
var A = function A() { this.tag = 1; };
var a = new A();
export function poke(v) { a.tag = v.q; }
poke({ q: 2 });
export function test() { return a.tag === 2 ? 1 : 0; }
`),
    ).toBe(1);
  });
});
