// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { js2Exports, nodeExports } from "./helpers/both-answers.js";

const MUTABLE_DYNAMIC_SOURCE = `
export function assignNumber(value: any): number {
  value = 41.5;
  return +value;
}

export function assignString(value: any): number {
  value = "ready";
  return value === "ready" ? 1 : 0;
}

export function assignBoolean(value: any, number: number): number {
  value = number > 0;
  return value === true ? 1 : 0;
}

export function defaultNumber(value: any): number {
  if (value === void 0) value = 7;
  return +value;
}

export function assignObject(value: any): any {
  value = { answer: 42 };
  return value;
}

export function looseVoidZero(value: any): number {
  if (value == void 0) value = 1;
  return +value;
}
`;

describe("#3789 a parameter of type any that is assigned", () => {
  it("answers as in Node", async () => {
    const [js2, node] = [await js2Exports(MUTABLE_DYNAMIC_SOURCE), nodeExports(MUTABLE_DYNAMIC_SOURCE)];
    for (const [name, ...args] of [
      ["assignNumber", "ignored"],
      ["assignString", 0],
      ["assignBoolean", "ignored", 1],
      ["assignBoolean", "ignored", -1],
      ["defaultNumber", undefined],
      ["defaultNumber", 9],
      ["assignObject", 1],
      ["looseVoidZero", undefined],
      ["looseVoidZero", null],
      ["looseVoidZero", 5],
    ] as const)
      expect(js2[name]!(...args), `${name}(${args})`).toEqual(node[name]!(...args));
  });
});
