// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #2001: a hole of an array literal (`[1, , 3]`) is an index that the array does not have. Reading it answers
 * undefined, and so do the methods that read every index; the methods that ask for the index first skip it.
 */
import { expect, it } from "vitest";
import { compile } from "../src/index.js";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

itAnswersAsNode([
  [
    "reading a hole",
    `const a: any[] = [1, , 3];
     export function type() { return typeof a[1]; }
     export function isUndefined() { return a[1] === undefined; }
     export function text() { return String(a[1]); }
     export function others() { return a[0] * 10 + a[2]; }
     export function isThere() { return 1 in a; }
     export function at() { return typeof a.at(1); }
     export function popped() { const b: any[] = [1, ,]; return typeof b.pop() + b.length; }
     export function iterated() { let r = ""; for (const x of a) r += typeof x + ","; return r; }
     export function destructured() { const [p, q, r] = a; return p + typeof q + r; }
     export function entriesOfSet() { return new Set(a).size; }`,
    {
      type: [],
      isUndefined: [],
      text: [],
      others: [],
      isThere: [],
      at: [],
      popped: [],
      iterated: [],
      destructured: [],
      entriesOfSet: [],
    },
  ],
  [
    "length and text of an array with holes",
    `const a: any[] = [1, , 3];
     const leading: any[] = [, , 3];
     export function lengths() { return a.length * 10 + leading.length; }
     export function joined() { return a.join(",") + ";" + leading.join(",") + ";" + [1, undefined, 3].join(","); }
     export function mixed() { const m: any[] = [1, , "z", , true]; return m.join("-"); }
     export function text() { return a.toString(); }
     export function sliced() { return a.slice(0).join(","); }
     export function trailingComma() { const b: any[] = [1, 2,]; return b.join(",") + b.length; }
     export function withoutHoles() { const b: any[] = ["x", "y"]; return b.join(","); }`,
    { lengths: [], joined: [], mixed: [], text: [], sliced: [], trailingComma: [], withoutHoles: [] },
  ],
  [
    "methods that call back",
    `const a: any[] = [1, , 3];
     export function forEach() { let r = ""; a.forEach((x) => { r += typeof x; }); return r; }
     export function map() { const m = a.map((x) => typeof x); return m.join(",") + (1 in m); }
     export function filter() { return a.filter((x) => x === undefined).length; }
     export function some() { return a.some((x) => x === undefined); }
     export function every() { return a.every((x) => x !== undefined); }
     export function reduce() { return a.reduce((acc, x) => acc + "," + typeof x, "s"); }
     export function find() { return typeof a.find((x) => x === undefined) + a.findIndex((x) => x === undefined); }
     export function indexOf() { return a.indexOf(undefined); }
     export function includes() { return a.includes(undefined); }`,
    { forEach: [], map: [], filter: [], some: [], every: [], reduce: [], find: [], indexOf: [], includes: [] },
  ],
  [
    "the default of a parameter's pattern applies to a hole",
    `var f; f = function ([x = 23]) { return x; };
     function named([x = 23]: any[]) { return x; }
     const arrow = ([x = 23]: any[]) => x;
     function* generator([x = 23]: any[]) { yield x; }
     function three([x = 23, y = 9, z = 7]: any[]) { return x + y + z; }
     export function hole() { return f([,]); }
     export function explicit() { return f([undefined]); }
     export function present() { return f([5]); }
     export function others() { return [named([,]), arrow([,]), generator([,]).next().value, three([, , ])].join(); }`,
    { hole: [], explicit: [], present: [], others: [] },
  ],
  [
    "arrays of numbers beside one with a hole",
    `export function sum() { const a = [1, 2, 3, 4]; let s = 0; a.forEach((x) => { s += x; }); return s; }
     export function joined() { const a = [1, 2, 3]; return a.join(","); }
     export function withHole() { const b: any[] = [1, , 3]; return b.join(","); }`,
    { sum: [], joined: [], withHole: [] },
  ],
]);

it("compiles to the same bytes each time", async () => {
  const source = "export function run(): number { let s = 0; [1, 2, 3, 4].forEach((x) => { s += x; }); return s; }";
  const [first, second] = [await compile(source), await compile(source)];
  expect(Buffer.from(first.binary).equals(Buffer.from(second.binary))).toBe(true);
});
