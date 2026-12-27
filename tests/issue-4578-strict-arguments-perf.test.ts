// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#4578 private strict arguments poison-accessor elision", () => {
  itAnswersAsNode([
    [
      "clsx shaped",
      `export function clsxShape(): number {
  let index: number = 0;
  let checksum: number = arguments.length;
  while (index < arguments.length) {
    checksum += arguments[index++] as number;
  }
  return checksum;
}

export function test(): number {
  return clsxShape(4, 5);
}`,
      { clsxShape: [], test: [] },
    ],
    [
      "keeps the outer poison accessor when a computed method name escapes arguments",
      `let escaped: any;
function capture(value: any): string { escaped = value; return "member"; }
function inspect(): number {
  const object = { [capture(arguments)](): void {} };
  void object;
  return arguments.length;
}
export function test(): number {
  inspect();
  return Object.getOwnPropertyDescriptor(escaped, "callee") === undefined ? 0 : 1;
}`,
      { test: [] },
    ],
    [
      "also elides the accessor for a private strict function expression",
      `export function test(): number {
  const sum: any = function (): number {
    let index: number = 0;
    let total: number = arguments.length;
    while (index < arguments.length) total += arguments[index++] as number;
    return total;
  };
  return sum(3, 4);
}`,
      { test: [] },
    ],
  ]);
});
