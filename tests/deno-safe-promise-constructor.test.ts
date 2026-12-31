// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Deno's primordials use a forwarding Promise subclass:
//
//   class SafePromise extends Promise {
//     constructor(executor) { super(executor); }
//   }
//

import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("Deno SafePromise construction", () => {
  itAnswersAsNode([
    [
      "runs an inline super executor synchronously and settles through native then",
      `let sync = 0;
let settled = 0;

class InlinePromise extends Promise<number> {
  constructor() {
    super((resolve: any) => {
      sync = 1;
      resolve(41);
    });
  }
}

export async function test(): Promise<number> {
  const promise = new InlinePromise();
  const beforeDrain = sync;
  promise.then((value: number) => { settled = value; });
  for (let turn = 0; turn < 20; turn++) await undefined;
  return beforeDrain + settled;
}`,
      { test: [] },
    ],
    [
      "forwards inline and identifier executor values through Deno's constructor shape",
      `class SafePromise<T> extends Promise<T> {
  constructor(executor: any) {
    super(executor);
  }
}

function makeSafe<T>(executor: any): SafePromise<T> {
  return new SafePromise<T>(executor);
}

let sync = 0;
let settled = 0;
export async function test(): Promise<number> {
  const first = makeSafe<number>((resolve: any) => {
    sync = sync + 1;
    resolve(20);
  });
  const executor = (resolve: any): void => {
    sync = sync + 10;
    resolve(21);
  };
  const second = makeSafe<number>(executor);
  const beforeDrain = sync;
  first.then((value: number) => { settled = settled + value; });
  second.then((value: number) => { settled = settled + value; });
  for (let turn = 0; turn < 20; turn++) await undefined;
  return beforeDrain + settled;
}`,
      { test: [] },
    ],
    [
      "runs Deno's direct new SafePromise(...).finally(...).then(...) chain natively",
      `class SafePromise<T> extends Promise<T> {
  constructor(executor: any) {
    super(executor);
  }
}

let sync = 0;
let finalized = 0;
let settled = 0;
export async function test(): Promise<number> {
  new SafePromise<number>((resolve: any) => {
    sync = 1;
    resolve(40);
  }).finally(() => {
    finalized = 1;
  }).then((value: number) => {
    settled = value;
  });
  const beforeDrain = sync;
  for (let turn = 0; turn < 20; turn++) await undefined;
  return beforeDrain + finalized + settled;
}`,
      { test: [] },
    ],
  ]);
});
