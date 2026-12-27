// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#1664 TypedArray set/subarray standalone (no host imports)", () => {
  itAnswersAsNode([
    [
      "set(array) copies elements",
      "export function test(){ const a=new Uint8Array(4); a.set([1,2,3]); return a[1]; }",
      { test: [] },
    ],
    [
      "set(typedArray) copies elements",
      "export function test(){ const a=new Uint8Array(4); const b=new Uint8Array(2); b[0]=9; a.set(b); return a[0]; }",
      { test: [] },
    ],
    [
      "set(array, offset) honors offset",
      "export function test(){ const a=new Uint8Array(4); a.set([5,6],1); return a[1]; }",
      { test: [] },
    ],
    [
      "set bridges element types (i32 literal into Float64Array)",
      "export function test(){ const a=new Float64Array(5); a.set([1.5,2.5]); a.set([9.5],3); return a[0]+a[3]; }",
      { test: [] },
    ],
    [
      "subarray(begin) returns the tail slice",
      "export function test(){ const a=new Uint8Array(4); a[1]=3; return a.subarray(1)[0]; }",
      { test: [] },
    ],
    [
      "subarray(begin, end) returns the clamped slice",
      "export function test(){ const a=new Uint8Array(6); a[2]=8; a[3]=4; const s=a.subarray(2,4); return s.length*10 + s[1]; }",
      { test: [] },
    ],
    [
      "class extends + super call is leak-free (regression from #1666)",
      "class A { get(){return 5;} } class B extends A { get(){return super.get()+1;} } export function test(){ return new B().get(); }",
      { test: [] },
    ],
  ]);
});
