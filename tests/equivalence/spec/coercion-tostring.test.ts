// #2092 — spec-conformance family: ToString / ToPrimitive(hint string).
//
// Guards the `emitToString` step of the coercion engine (#1917): §7.1.17
// ToString and the template-literal / `String(x)` paths over `any`-typed
// operands, across host + standalone + ±-O lanes.
//
// Each row is a self-contained zero-arg `run(): number`. ToString results are
// observed via `.length` (an exact i32) so the table compares a number, not an
// opaque string ref. The SAME snippet is evaluated as JS for the expected value.

import { defineSpecFamily } from "./_harness.js";

defineSpecFamily("coercion/tostring", [
  // ── Provably-string fast path (no `any`) — green in every lane. ──
  {
    name: "string-literal template is identity",
    src: 'export function run(): number { const x = "hi"; return `${x}!`.length; }',
    expect: 3,
  },
  {
    name: "String(number-literal) flattens",
    src: "export function run(): number { return String(123).length; }",
    expect: 3,
  },

  // ── any-typed ToString (#2072) ──
  {
    name: "template over any-number",
    src: "export function run(): number { const x: any = 42; return `${x}`.length; }",
    expect: 2,
  },
  {
    name: "String(any-number)",
    src: "export function run(): number { const x: any = 7; return String(x).length; }",
    expect: 1,
  },
  {
    name: "template over any-negative-number",
    src: "export function run(): number { const x: any = -3; return `v${x}`.length; }",
    expect: 3,
  },
  {
    name: "template over any-boolean",
    src: "export function run(): number { const x: any = true; return `${x}`.length; }",
    expect: 4, // "true"
  },
]);
