// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#3156 IR string substring/charCodeAt — host mode", () => {
  itAnswersAsNode([
    [
      "substring(start, end)",
      `export function test(): number {
      const s = "hello world";
      return s.substring(6, 11) === "world" ? 1 : 0;
    }`,
      { test: [] },
    ],
    [
      "substring(start) — end defaults to length (#1248)",
      `export function test(): number {
      const s = "hello world";
      return s.substring(6) === "world" ? 1 : 0;
    }`,
      { test: [] },
    ],
    [
      "substring() — both default (whole string)",
      `export function test(): number {
      const s = "abc";
      return s.substring() === "abc" ? 1 : 0;
    }`,
      { test: [] },
    ],
    [
      "substring swaps start > end (§22.1.3.24)",
      `export function test(): number {
      const s = "hello world";
      return s.substring(11, 6) === "world" ? 1 : 0;
    }`,
      { test: [] },
    ],
    [
      "substring clamps negative start",
      `export function test(): number {
      const s = "abc";
      return s.substring(-1) === "abc" ? 1 : 0;
    }`,
      { test: [] },
    ],
    [
      "substring clamps end > length",
      `export function test(): number {
      const s = "abc";
      return s.substring(1, 99) === "bc" ? 1 : 0;
    }`,
      { test: [] },
    ],
    [
      "substring with fractional args (ToInteger truncation)",
      `export function test(): number {
      const s = "hello world";
      return s.substring(6.9, 11.2) === "world" ? 1 : 0;
    }`,
      { test: [] },
    ],
    [
      "substring on concat result (non-flat receiver)",
      `export function test(): number {
      const a = "hello ";
      const b = "world";
      const s = a + b;
      return s.substring(6, 11) === "world" ? 1 : 0;
    }`,
      { test: [] },
    ],
    [
      "charCodeAt in range",
      `export function test(): number {
      const s = "abc";
      return s.charCodeAt(1) === 98 ? 1 : 0;
    }`,
      { test: [] },
    ],
    [
      "charCodeAt() — position defaults to 0",
      `export function test(): number {
      const s = "abc";
      return s.charCodeAt() === 97 ? 1 : 0;
    }`,
      { test: [] },
    ],
    [
      "charCodeAt out of range → NaN (§22.1.3.3, #2003 no trap)",
      `export function test(): number {
      const s = "abc";
      const x = s.charCodeAt(5);
      return x !== x ? 1 : 0;
    }`,
      { test: [] },
    ],
    [
      "charCodeAt negative index → NaN",
      `export function test(): number {
      const s = "abc";
      const x = s.charCodeAt(-1);
      return x !== x ? 1 : 0;
    }`,
      { test: [] },
    ],
    [
      "charCodeAt fractional index truncates toward zero",
      `export function test(): number {
      const s = "abc";
      return s.charCodeAt(1.7) === 98 ? 1 : 0;
    }`,
      { test: [] },
    ],
    [
      "charCodeAt(-0.5) → position 0 (truncation, not floor)",
      `export function test(): number {
      const s = "abc";
      return s.charCodeAt(-0.5) === 97 ? 1 : 0;
    }`,
      { test: [] },
    ],
    [
      "charCodeAt result feeds arithmetic",
      `export function test(): number {
      const s = "AZ";
      return s.charCodeAt(1) - s.charCodeAt(0);
    }`,
      { test: [] },
    ],
    [
      "charCodeAt loop sum (canonical scan shape)",
      `export function test(): number {
      const s = "abc";
      let sum = 0;
      for (let i = 0; i < 3; i++) {
        sum += s.charCodeAt(i);
      }
      return sum;
    }`,
      { test: [] },
    ],
    [
      "substring + charCodeAt composed",
      `export function test(): number {
      const s = "hello world";
      const w = s.substring(6);
      return w.charCodeAt(0) === 119 ? 1 : 0;
    }`,
      { test: [] },
    ],
    [
      "routes substring through the wasm:js-string builtin instead of an env host call",
      `export function test(s: string): string {
        return s.substring(1, 3);
      }`,
      { test: ["abc"] },
    ],
  ]);
});
