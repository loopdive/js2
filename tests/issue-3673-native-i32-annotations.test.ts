// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#3673 native i32 annotations take effect outside fast mode", () => {
  itAnswersAsNode([
    [
      "emits i32 locals for an annotated local (gc target, not fast)",
      `type i32 = number;
      export function f(): number { let n: i32 = 0; n = n + 1; return n; }`,
      { f: [] },
    ],
    [
      "emits an i32 struct field for an annotated class property, f64 for an unannotated one",
      `type i32 = number;
      class C { p: i32; q: number; constructor() { this.p = 0; this.q = 0; } }
      export function f(): number { const c: C = new C(); return c.p; }`,
      { f: [] },
    ],
    [
      "leaves unannotated `number` bindings as f64",
      "export function f(): number { let n = 0; n = n + 1; return n; }",
      { f: [] },
    ],
    [
      "keeps the declared value semantics of an i32 binding",
      `type i32 = number;
       export function f(): number { let a: i32 = 7; let b: i32 = 3; return a - b + a * b; }`,
      { f: [] },
    ],
    [
      "lowers `this.p = 0` into an i32 field instead of throwing out of from-ast",
      `type i32 = number;
       class C { p: i32; constructor() { this.p = 0; } }
       export function f(): number { const c: C = new C(); return c.p; }`,
      { f: [] },
    ],
  ]);
});
