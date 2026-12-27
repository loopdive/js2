// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#2081 standalone loose == coerces (any/any)", () => {
  itAnswersAsNode([
    [
      '"1" == 1 → true (String⇄Number, the headline repro)',
      `const a: any = "1"; const b: any = 1; export function test(): boolean { return a == b; }`,
      { test: [] },
    ],
    [
      '1 == "1" → true (reversed)',
      `const a: any = 1; const b: any = "1"; export function test(): boolean { return a == b; }`,
      { test: [] },
    ],
    [
      '"" == 0 → true (ToNumber("")=0)',
      `const a: any = ""; const b: any = 0; export function test(): boolean { return a == b; }`,
      { test: [] },
    ],
    [
      '"abc" == 0 → false (ToNumber("abc")=NaN)',
      `const a: any = "abc"; const b: any = 0; export function test(): boolean { return a == b; }`,
      { test: [] },
    ],
    [
      '"0x10" == 16 → true (ToNumber parses hex, NOT parseFloat)',
      `const a: any = "0x10"; const b: any = 16; export function test(): boolean { return a == b; }`,
      { test: [] },
    ],
    [
      '"2" != 1 → true',
      `const a: any = "2"; const b: any = 1; export function test(): boolean { return a != b; }`,
      { test: [] },
    ],
    [
      "true == 1, false == 0 → true (Boolean→ToNumber)",
      "const a: any = true; const b: any = 1; export function test(): boolean { return a == b; }",
      { test: [] },
    ],
    [
      "true == 1, false == 0 → true (Boolean→ToNumber) (2)",
      "const a: any = false; const b: any = 0; export function test(): boolean { return a == b; }",
      { test: [] },
    ],
    [
      "true == 1, false == 0 → true (Boolean→ToNumber) (3)",
      "const a: any = true; const b: any = 2; export function test(): boolean { return a == b; }",
      { test: [] },
    ],
    [
      "null == undefined → true; null == 0 → false (never coerces nullish)",
      "const a: any = null; const b: any = undefined; export function test(): boolean { return a == b; }",
      { test: [] },
    ],
    [
      "null == undefined → true; null == 0 → false (never coerces nullish) (2)",
      "const a: any = null; const b: any = 0; export function test(): boolean { return a == b; }",
      { test: [] },
    ],
    [
      "object identity preserved: same ref == true, distinct == false",
      "const o: any = {}; const a: any = o; const b: any = o; export function test(): boolean { return a == b; }",
      { test: [] },
    ],
    [
      "object identity preserved: same ref == true, distinct == false (2)",
      "const a: any = {}; const b: any = {}; export function test(): boolean { return a == b; }",
      { test: [] },
    ],
    [
      "strict === does NOT coerce: '1' === 1 → false, true === 1 → false",
      `const a: any = "1"; const b: any = 1; export function test(): boolean { return a === b; }`,
      { test: [] },
    ],
    [
      "strict === does NOT coerce: '1' === 1 → false, true === 1 → false (2)",
      "const a: any = true; const b: any = 1; export function test(): boolean { return a === b; }",
      { test: [] },
    ],
    [
      "number/number loose unchanged: 2 == 2 true, 2 == 3 false",
      "const a: any = 2; const b: any = 2; export function test(): boolean { return a == b; }",
      { test: [] },
    ],
    [
      "number/number loose unchanged: 2 == 2 true, 2 == 3 false (2)",
      "const a: any = 2; const b: any = 3; export function test(): boolean { return a == b; }",
      { test: [] },
    ],
  ]);
});
