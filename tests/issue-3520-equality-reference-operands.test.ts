// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#3520 equality reference operands", () => {
  itAnswersAsNode([
    [
      "rejects array and local-class reference pairs before claim",
      "export function compare(a: number[], b: number[]): number { return a === b ? 1 : 0; }",
      {
        compare: [
          [1, 2, 3],
          [1, 2, 3],
        ],
      },
    ],
    [
      "does not turn absent classifier evidence into a reference proof",
      "export function compare(a: any, b: any): number { return a === b ? 1 : 0; }",
      { compare: [3, 3] },
    ],
    [
      "does not turn absent classifier evidence into a reference proof (2)",
      "export function compare(a: unknown, b: unknown): number { return a === b ? 1 : 0; }",
      { compare: [3, 3] },
    ],
    [
      "preserves primitive and nullish equality execution",
      `export function numberEq(): boolean { return 3 === 3; }
export function stringEq(): boolean { return "left" !== "right"; }
export function booleanEq(): boolean { return true === true; }
export function undefinedCheck(x: number): boolean { return x === undefined; }
export function nullCheck(x: number): boolean { return x !== null; }`,
      { numberEq: [], stringEq: [], booleanEq: [], undefinedCheck: [3], nullCheck: [3] },
    ],
  ]);
});
