// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#3521 R2 withdrawal telemetry — (b) one shape per reachable reason", () => {
  itAnswersAsNode([
    [
      "names the three signature/async admission refusals beside a prepared control row",
      `interface P { x: number }
export function readX(p: P): number { return p.x; }
export function makeP(x: number): P { return { x }; }
async function inner(): Promise<number> { return 1; }
export async function outer(): Promise<number> { return (await inner()) + 1; }
export function plain(a: number): number { return a + 1; }`,
      { makeP: [3], outer: [], plain: [3] },
    ],
    [
      "(#5282) a fast-lane refusal names its own predicate, not the fast arm",
      `export function objParam(o: { a: number }): number { return o.a; }
export function retObj(a: number): { a: number } { return { a }; }
async function asyncInner(): Promise<number> { return 1; }
export async function asyncOuter(): Promise<number> { return (await asyncInner()) + 1; }
export function arrParam(v: number[]): number { return v[0]; }`,
      { retObj: [3], asyncOuter: [], arrParam: [[1, 2, 3]] },
    ],
    [
      "fixed-point:storage-terminal-unprepared",
      `const base = 1;
export function readConst(a: number): number { return a + base; }`,
      { readConst: [3] },
    ],
    [
      "certifies callable outside-caller boundary",
      `function apply(f: (v: number) => number, v: number): number { return f(v); }
export const seed = apply((v) => v + 1, 1);
export function main(): number { return seed; }`,
      { main: [] },
    ],
    [
      "fixed-point:callee-outside-component",
      `function sameValue(left, right) { return left === right; }
function compare(left, right) { return sameValue(left, right); }
export function run(): number { return compare(1, 1) ? 42 : 0; }`,
      { run: [] },
    ],
    [
      "fixed-point:construction-callee-outside",
      `class P { constructor(public x: number) {} m(): number { return this.x; } }
export function mk(x: number): number { return new P(x).m(); }
export function other(x: number): number { return x + 1; }`,
      { mk: [3], other: [3] },
    ],
    [
      "not-attempted:late-feature-preparation",
      `export function scale(a: number): number { return a * 2; }
export function wire(node: HTMLElement): void { node.addEventListener("click", () => { node.textContent = "x"; }); }`,
      { scale: [3] },
    ],
    [
      "not-attempted:ir-first-disabled",
      "export function add(a: number, b: number): number { return a + b; }",
      { add: [3, 3] },
    ],
  ]);
});
