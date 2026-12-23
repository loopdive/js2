// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8614 — run in a pair by tests/issue-8614-prebuilt-src.test.ts: each file must meet compiler modules no other touched.
import { expect, it } from "vitest";
import { enableForEachChildMeter, forEachChild, readForEachChildCalls, ts } from "../../src/ts-api.js";

it("starts with untouched module state", () => {
  expect(readForEachChildCalls()).toBe(0);
  enableForEachChildMeter();
  forEachChild(ts.createSourceFile("a.ts", "f(1)", ts.ScriptTarget.Latest), () => undefined);
  expect(readForEachChildCalls()).toBe(1);
});
