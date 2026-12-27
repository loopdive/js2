// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#1058 outlined dynamic-call ladder", () => {
  itAnswersAsNode([
    [
      "dispatches every shape through the shared helper",
      `export const num0 = (): number => 0 + 0;
export const str0 = (): string => "s" + (0);
export const bool0 = (): boolean => (0) > 0;
export const num1 = (p0: number): number => p0 + 1;
export const str1 = (p0: number): string => "s" + (p0);
export const bool1 = (p0: number): boolean => (p0) > 1;
export const num2 = (p0: number, p1: number): number => p0 + p1 + 2;
export const str2 = (p0: number, p1: number): string => "s" + (p0 + p1);
export const bool2 = (p0: number, p1: number): boolean => (p0 + p1) > 2;
export const num3 = (p0: number, p1: number, p2: number): number => p0 + p1 + p2 + 3;
export const str3 = (p0: number, p1: number, p2: number): string => "s" + (p0 + p1 + p2);
export const bool3 = (p0: number, p1: number, p2: number): boolean => (p0 + p1 + p2) > 3;
export const num4 = (p0: number, p1: number, p2: number, p3: number): number => p0 + p1 + p2 + p3 + 4;
export const str4 = (p0: number, p1: number, p2: number, p3: number): string => "s" + (p0 + p1 + p2 + p3);
export const bool4 = (p0: number, p1: number, p2: number, p3: number): boolean => (p0 + p1 + p2 + p3) > 4;
export const num5 = (p0: number, p1: number, p2: number, p3: number, p4: number): number => p0 + p1 + p2 + p3 + p4 + 5;
export const str5 = (p0: number, p1: number, p2: number, p3: number, p4: number): string => "s" + (p0 + p1 + p2 + p3 + p4);
export const bool5 = (p0: number, p1: number, p2: number, p3: number, p4: number): boolean => (p0 + p1 + p2 + p3 + p4) > 5;
export const num6 = (p0: number, p1: number, p2: number, p3: number, p4: number, p5: number): number => p0 + p1 + p2 + p3 + p4 + p5 + 6;
export const str6 = (p0: number, p1: number, p2: number, p3: number, p4: number, p5: number): string => "s" + (p0 + p1 + p2 + p3 + p4 + p5);
export const bool6 = (p0: number, p1: number, p2: number, p3: number, p4: number, p5: number): boolean => (p0 + p1 + p2 + p3 + p4 + p5) > 6;
export const num7 = (p0: number, p1: number, p2: number, p3: number, p4: number, p5: number, p6: number): number => p0 + p1 + p2 + p3 + p4 + p5 + p6 + 7;
export const str7 = (p0: number, p1: number, p2: number, p3: number, p4: number, p5: number, p6: number): string => "s" + (p0 + p1 + p2 + p3 + p4 + p5 + p6);
export const bool7 = (p0: number, p1: number, p2: number, p3: number, p4: number, p5: number, p6: number): boolean => (p0 + p1 + p2 + p3 + p4 + p5 + p6) > 7;
function call2(f: any, a: any, b: any): any { return f(a, b); }
function call1(f: any, a: any): any { return f(a); }
function call0(f: any): any { return f(); }
export function run(): string {
  return [
    call2(num2, 3, 4),
    call2(str2, 3, 4),
    call2(bool2, 3, 4),
    call2(num1, 5, 99),
    call1(num1, 5),
    call1(str3, 1),
    call0(num0),
    call0(str0),
    call2((a: number, b: number) => a * b, 6, 7),
  ].join(",");
}`,
      { num0: [], str0: [], bool0: [], run: [] },
    ],
    [
      "dispatches every shape through the shared helper (2)",
      `    export const num0 = (): number => 0 + 0;
    export const str0 = (): string => "s" + (0);
    export const bool0 = (): boolean => (0) > 0;
    export const num1 = (p0: number): number => p0 + 1;
    export const str1 = (p0: number): string => "s" + (p0);
    export const bool1 = (p0: number): boolean => (p0) > 1;
    export const num2 = (p0: number, p1: number): number => p0 + p1 + 2;
    export const str2 = (p0: number, p1: number): string => "s" + (p0 + p1);
    export const bool2 = (p0: number, p1: number): boolean => (p0 + p1) > 2;
    export const num3 = (p0: number, p1: number, p2: number): number => p0 + p1 + p2 + 3;
    export const str3 = (p0: number, p1: number, p2: number): string => "s" + (p0 + p1 + p2);
    export const bool3 = (p0: number, p1: number, p2: number): boolean => (p0 + p1 + p2) > 3;
    export const num4 = (p0: number, p1: number, p2: number, p3: number): number => p0 + p1 + p2 + p3 + 4;
    export const str4 = (p0: number, p1: number, p2: number, p3: number): string => "s" + (p0 + p1 + p2 + p3);
    export const bool4 = (p0: number, p1: number, p2: number, p3: number): boolean => (p0 + p1 + p2 + p3) > 4;
    export const num5 = (p0: number, p1: number, p2: number, p3: number, p4: number): number => p0 + p1 + p2 + p3 + p4 + 5;
    export const str5 = (p0: number, p1: number, p2: number, p3: number, p4: number): string => "s" + (p0 + p1 + p2 + p3 + p4);
    export const bool5 = (p0: number, p1: number, p2: number, p3: number, p4: number): boolean => (p0 + p1 + p2 + p3 + p4) > 5;
    export const num6 = (p0: number, p1: number, p2: number, p3: number, p4: number, p5: number): number => p0 + p1 + p2 + p3 + p4 + p5 + 6;
    export const str6 = (p0: number, p1: number, p2: number, p3: number, p4: number, p5: number): string => "s" + (p0 + p1 + p2 + p3 + p4 + p5);
    export const bool6 = (p0: number, p1: number, p2: number, p3: number, p4: number, p5: number): boolean => (p0 + p1 + p2 + p3 + p4 + p5) > 6;
    export const num7 = (p0: number, p1: number, p2: number, p3: number, p4: number, p5: number, p6: number): number => p0 + p1 + p2 + p3 + p4 + p5 + p6 + 7;
    export const str7 = (p0: number, p1: number, p2: number, p3: number, p4: number, p5: number, p6: number): string => "s" + (p0 + p1 + p2 + p3 + p4 + p5 + p6);
    export const bool7 = (p0: number, p1: number, p2: number, p3: number, p4: number, p5: number, p6: number): boolean => (p0 + p1 + p2 + p3 + p4 + p5 + p6) > 7;
    function call2(f: any, a: any, b: any): any { return f(a, b); }
    function call1(f: any, a: any): any { return f(a); }
    function call0(f: any): any { return f(); }
    export function run(): string {
      return [
        call2(num2, 3, 4),
        call2(str2, 3, 4),
        call2(bool2, 3, 4),
        call2(num1, 5, 99),
        call1(num1, 5),
        call1(str3, 1),
        call0(num0),
        call0(str0),
        call2((a: number, b: number) => a * b, 6, 7),
      ].join(",");
    }
  
let __js2wasm_eq_text = "";
let __js2wasm_eq_text_slot: any = undefined;
export function __js2wasm_eq_text_reset(): void { __js2wasm_eq_text = ""; }
export function __js2wasm_eq_text_push(code: number): void { __js2wasm_eq_text += String.fromCharCode(code); }
export function __js2wasm_eq_text_take(): string { return __js2wasm_eq_text; }
export function __js2wasm_eq_text_is(value: any): number { return typeof value === "string" ? 1 : 0; }
export function __js2wasm_eq_text_echo(value: any): any { return value; }
export function __js2wasm_eq_text_hold(value: any): void { __js2wasm_eq_text_slot = value; }
export function __js2wasm_eq_text_held(): any { return __js2wasm_eq_text_slot; }
export function __js2wasm_eq_text_rethrow(): void { throw __js2wasm_eq_text_slot; }
export function __js2wasm_eq_text_anchor(): void { throw 0; }`,
      { run: [] },
    ],
  ]);
});
