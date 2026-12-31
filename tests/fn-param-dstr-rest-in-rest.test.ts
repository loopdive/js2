// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("function parameter destructuring with nested rest-in-rest", () => {
  itAnswersAsNode([
    [
      "standalone function [...[...x]] param extracts inner rest as vec",
      `function f([...[...x]]: number[]): number {
  return x.length === 3 && x[0] === 1 && x[2] === 3 ? 1 : 0;
}
export function test(): f64 {
  return f([1, 2, 3]);
}`,
      { test: [] },
    ],
    [
      "module-scope class method [...[...x]] param extracts inner rest as vec",
      `class C {
  m([...[...x]]: number[]): number {
    return x.length === 3 ? 1 : 0;
  }
}
export function test(): f64 {
  return new C().m([1, 2, 3]);
}`,
      { test: [] },
    ],
    [
      "object literal method [...[...x]] param extracts inner rest as vec",
      `export function test(): f64 {
  const obj = {
    m([...[...x]]: number[]): number {
      return x.length === 3 && x[0] === 1 && x[2] === 3 ? 1 : 0;
    }
  };
  return obj.m([1, 2, 3]);
}`,
      { test: [] },
    ],
    [
      "standalone function single rest [...x] still works (regression guard)",
      `function f([...x]: number[]): number {
  return x.length === 3 && x[0] === 1 && x[2] === 3 ? 1 : 0;
}
export function test(): f64 {
  return f([1, 2, 3]);
}`,
      { test: [] },
    ],
  ]);
});
