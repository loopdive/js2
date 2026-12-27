// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#2952) A switch at the end of a function, string cases, and the keys of a for-in loop: js2 answers as Node does. */
import { describe, expect, it } from "vitest";
import { js2Exports, nodeExports } from "./helpers/both-answers.js";

const TEXTS = ["a", "b", "bb", "c", "zz", "", "A"];
const OBJECTS = [{}, { a: 1 }, { a: 1, b: 2 }];

const PROGRAMS: readonly (readonly [string, string, readonly unknown[]])[] = [
  [
    "tail dispatch + default",
    `export function test(n: number): number {
         switch (n) { case 1: return 10; case 2: return 20; default: return 99; }
       }`,
    [0, 1, 2, 3, -1, 1.5, NaN],
  ],
  [
    "tail empty-clause fallthrough",
    `export function test(n: number): number {
         switch (n) { case 1: case 2: return 12; case 3: return 3; default: return 0; }
       }`,
    [1, 2, 3, 9],
  ],
  [
    "tail clause with terminating if/else",
    `export function test(n: number): number {
         switch (n) { case 1: if (n > 0) { return 5; } else { return 6; } default: return 7; }
       }`,
    [1, 2],
  ],
  [
    "mid-position default in a tail switch",
    `export function test(n: number): number {
         switch (n) { case 1: return 1; default: return 50; case 2: return 2; }
       }`,
    [1, 2, 3],
  ],
  [
    "string dispatch + default",
    `export function test(s: string): number {
         let r = 0;
         switch (s) { case "a": r = 1; break; case "bb": r = 2; break; default: r = 9; }
         return r;
       }`,
    TEXTS,
  ],
  [
    "string fallthrough chain",
    `export function test(s: string): number {
         let r = 0;
         switch (s) { case "a": r = r + 1; case "b": r = r + 10; break; case "c": r = r + 100; default: r = r + 1000; }
         return r;
       }`,
    TEXTS,
  ],
  [
    "string switch, no default",
    `export function test(s: string): number {
         let r = 0;
         switch (s) { case "a": r = 1; break; case "b": r = 2; break; }
         return r;
       }`,
    TEXTS,
  ],
  [
    "tail string switch",
    `export function test(s: string): number {
         switch (s) { case "a": return 1; case "bb": return 2; default: return -1; }
       }`,
    TEXTS,
  ],
  [
    "string switch with mid default",
    `export function test(s: string): number {
         let r = 0;
         switch (s) { case "a": r = 1; break; default: r = r + 50; case "b": r = r + 7; break; }
         return r;
       }`,
    TEXTS,
  ],
  [
    "head concat",
    `export function test(obj: any): string {
         let out = "";
         for (var k in obj) { out = out + k; }
         return out;
       }`,
    OBJECTS,
  ],
  [
    "head compared to a literal",
    `export function test(obj: any): number {
         let n = 0;
         for (var k in obj) { if (k === "a") { n = n + 1; } }
         return n;
       }`,
    OBJECTS,
  ],
  [
    "head length accumulation",
    `export function test(obj: any): number {
         let n = 0;
         for (var k in obj) { n = n + k.length; }
         return n;
       }`,
    OBJECTS,
  ],
  [
    "head read then break",
    `export function test(obj: any): string {
         let out = "";
         for (var k in obj) { out = k; break; }
         return out;
       }`,
    OBJECTS,
  ],
  [
    "labeled for-in break",
    `export function test(obj: any): string {
         let out = "";
         outer: for (var k in obj) { out = out + k; break outer; }
         return out;
       }`,
    OBJECTS,
  ],
  [
    "labeled for-in continue",
    `export function test(obj: any): string {
         let out = "";
         outer: for (var k in obj) { out = out + k; continue outer; }
         return out;
       }`,
    OBJECTS,
  ],
  [
    "a void function whose tail is a switch",
    `let acc = 0;
       export function bump(x: number): number { acc = acc + x; return acc; }
       export function test(n: number): number {
         const run = (k: number): void => { switch (k) { case 1: bump(10); break; default: bump(1); } };
         run(n);
         return acc;
       }`,
    [1, 7],
  ],
  [
    "a switch over an array element",
    `export function test(i: number): number {
         const keys = ["a", "b"];
         const s = keys[i];
         let r = 0;
         switch (s) { case "a": r = 1; break; default: r = 9; }
         return r;
       }`,
    [0, 1, 2],
  ],
  [
    "duplicate string literals",
    `export function test(s: string): number {
         let r = 0;
         switch (s) { case "a": r = 1; break; case "a": r = 2; break; default: r = 9; }
         return r;
       }`,
    TEXTS,
  ],
];

describe("#2952 control flow", () => {
  it.each(PROGRAMS)("%s", async (_name, source, values) => {
    const js2 = await js2Exports(source);
    const node = nodeExports(source);
    for (const value of values) expect(js2.test!(value), JSON.stringify(value)).toBe(node.test!(value));
  });
});
