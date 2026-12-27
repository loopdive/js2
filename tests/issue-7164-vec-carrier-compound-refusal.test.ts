// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7164: `g.length += k` on an array whose elements have another type than its declaration says.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#7164 `length += k` of an array", () => {
  itAnswersAsNode([
    [
      "clear, then grow",
      `export function f(): number { const g: any[] = []; g.push("y"); g.push("z"); g.length = 0; g.length += 3; return g.length; }`,
      { f: [] },
    ],
    [
      "shrink, grow, then Array.from",
      `export function f(): number { const g: any[] = []; g.push("y"); g.push("z"); g.push("w"); g.length = 1; g.length += 2; return Array.from(g).length; }`,
      { f: [] },
    ],
    [
      "Array.of over the grown array",
      `export function f(): number { const g: any[] = []; g.push("y"); g.push("z"); g.length = 0; g.length += 3; return Array.of(...g).length; }`,
      { f: [] },
    ],
    [
      "a declared string[] grows",
      `export function f(): number { const g: string[] = []; g.push("y"); g.push("z"); g.length = 0; g.length += 3; return g.length; }`,
      { f: [] },
    ],
    [
      "an any[] shrinks, then grows",
      `export function f(): number { const g: any[] = []; g.push("y"); g.push("z"); g.push("w"); g.length = 1; g.length += 2; return g.length; }`,
      { f: [] },
    ],
    [
      "a mixed any[] grows",
      `export function f(): number { const g: any[] = []; g.push("y"); g.push(1); g.length += 2; return g.length; }`,
      { f: [] },
    ],
  ]);
});
