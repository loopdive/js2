// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #4618: a function declaration that captures a variable assigned just above it, and gets a property assigned below it,
// is one function: what it reads of itself in its body has that property. The shape is Jest's `__jestFn`.

import { expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

it("a mock function sees the property that it gets after its declaration", async () => {
  const { js2, node } = await bothAnswers(
    `
    function maker(implementation: any): any {
      var impl = typeof implementation === "function" ? implementation : null;
      function mock(this: any): any {
        var args = Array.prototype.slice.call(arguments);
        (mock as any).mock.calls.push(args);
        if (impl) return (impl as any).apply(this, args);
        return undefined;
      }
      (mock as any).mock = { calls: [] };
      return mock;
    }
    export function run(): string {
      const plain: any = maker(null);
      const doubled: any = maker((x: number) => x * 2);
      plain("a");
      plain("b", 1);
      return JSON.stringify([plain.mock.calls, doubled(21), doubled.mock.calls]);
    }`,
    "run",
  );
  expect(js2).toBe('[[["a"],["b",1]],42,[[21]]]');
  expect(js2).toBe(node);
});
