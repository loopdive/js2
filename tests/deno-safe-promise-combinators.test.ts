// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Deno's primordials build SafePromise as a direct Promise subclass and feed
// its inherited combinators a SafeArrayIterator instance.

import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("Deno SafePromise combinators", () => {
  itAnswersAsNode([
    [
      "lowers direct inherited combinators over an already-created iterator without Promise host imports",
      `class SafePromise extends Promise<any> {
  constructor(executor: any) { super(executor); }
}

class SafeArrayIterator {
  private index = 0;
  private value = 0;
  constructor(value: number) { this.value = value; }
  next(): { value: any; done: boolean } {
    this.index = this.index + 1;
    return this.index === 1
      ? { value: this.value, done: false }
      : { value: undefined, done: true };
  }
}

let score = 0;
export async function test(): Promise<number> {
  SafePromise.all(new SafeArrayIterator(11) as any).then((values: any) => {
    if (values[0] === 11) score = score + 1;
  });
  SafePromise.race(new SafeArrayIterator(22) as any).then((value: any) => {
    if (value === 22) score = score + 10;
  });
  SafePromise.allSettled(new SafeArrayIterator(33) as any).then((values: any) => {
    if (values.length === 1) score = score + 100;
  });
  SafePromise.any(new SafeArrayIterator(44) as any).then((value: any) => {
    if (value === 44) score = score + 1000;
  });
  for (let turn = 0; turn < 20; turn++) await undefined;
  return score;
}`,
      { test: [] },
    ],
    [
      "runs explicit Promise.all.call(Subclass, iterable) natively and constructor-aware",
      `class SafePromise extends Promise<any> {}
export function test(): number {
  const p: any = Promise.all.call(SafePromise, [] as any);
  return p instanceof SafePromise ? 1 : 0;
}`,
      { test: [] },
    ],
  ]);
});
