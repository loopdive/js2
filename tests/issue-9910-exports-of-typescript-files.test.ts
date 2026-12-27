// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9910: a written result is a hint. js2's own flow says what the functions of a TypeScript file return. */
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";

type Api = Record<string, (...args: unknown[]) => unknown>;

async function load(source: string, target: "standalone" | "linear") {
  const result = await compile(source, { ir: true, target, fileName: "main.ts" });
  expect(result.errors).toEqual([]);
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
  return { api: wrapCompiledExports(result, instance) as Api, bytes: result.binary.length };
}

describe.each(["standalone", "linear"] as const)("#9910 exports of TypeScript files (%s)", (target) => {
  it("return what they return, not what is written", { timeout: 120_000 }, async () => {
    const { api } = await load(
      `const list = [1]; const pass = (x: number): number => x;
       export function cast(): number { return "abc" as any; }
       export function parsed(): number { return JSON.parse('"abc"'); }
       export function through(): number { return pass(JSON.parse('"abc"')); }
       export function ignored(): number {
         // @ts-ignore
         return "abc"; }
       export function overloaded(x: number): number;
       export function overloaded(x: any): any { return "w" + x; }
       export function past(): number { return list[4]; }
       export const variable: number = () => 5;
       export const push: () => void = () => list.push(2);`,
      target,
    );
    expect(["cast", "parsed", "through", "ignored"].map((name) => api[name]!())).toEqual(Array(4).fill("abc"));
    expect([api.overloaded!(2), api.past!(), api.variable!(), api.push!()]).toEqual(["w2", undefined, 5, 2]);
  });

  it("need no value bridge where only numbers cross", { timeout: 120_000 }, async () => {
    const { api, bytes } = await load(
      `export function five(): number { return 5; }
       export const next: (x: number) => number = (x) => x + 1;
       export function fib(n: number): number { return n < 2 ? n : fib(n - 1) + fib(n - 2); }
       export function clamp(x: number, most: number) { if (x > most) x = most; return x; }`,
      target,
    );
    expect([api.five!(), api.next!(1), api.fib!(15), api.clamp!(9, 4)]).toEqual([5, 2, 610, 4]);
    expect(bytes).toBeLessThan(100_000);
  });
});
