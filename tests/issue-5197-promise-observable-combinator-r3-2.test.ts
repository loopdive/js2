// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #5197 R3-2 — the bounded native-vector observable Promise.all/race route.
//
// These are protocol controls, not merely outcome checks. The legacy fast
// route subscribes native promises directly, so it cannot observe a patched
// `Promise.resolve` or a returned thenable's own `then`. The observable route
// is admitted only for direct native all/race calls whose input already lowers
// to the repository's externref vector; generic iterator draining and closing
// remain R3-4 work.

import { wrapCompiledExports } from "../src/runtime.js";
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

const PRELUDE = "declare function __drain_microtasks(): void;\n";

async function runStandalone(source: string): Promise<number> {
  const result = await compile(`${PRELUDE}${source}`, {
    fileName: "issue-5197-promise-observable-combinator-r3-2.ts",
    target: "standalone",
    nativeStrings: true,
  });
  expect(
    result.success,
    result.success ? "" : result.errors.map((error) => `L${error.line}: ${error.message}`).join("\n"),
  ).toBe(true);
  if (!result.success) return -1;

  const module = await WebAssembly.compile(result.binary);
  const imports = WebAssembly.Module.imports(module).map((entry) => `${entry.module}::${entry.name}`);
  expect(imports, "the standalone protocol controls must remain host-free").toEqual([]);
  const { instance } = await WebAssembly.instantiate(result.binary, result.importObject);
  return (wrapCompiledExports(result, instance) as { test(): number }).test();
}

/**
 * The maintained deferred-init path exposes the real top-level initializer
 * instead of relying on the default Wasm start section. This makes a passing
 * module-scope protocol result prove that the assignment and combinator ran.
 */
async function runStandaloneDeferredModuleInit(source: string): Promise<number> {
  const result = await compile(`${PRELUDE}${source}`, {
    deferTopLevelInit: true,
    fileName: "issue-5197-promise-observable-combinator-r3-2-module-init.ts",
    target: "standalone",
    nativeStrings: true,
  });
  expect(
    result.success,
    result.success ? "" : result.errors.map((error) => `L${error.line}: ${error.message}`).join("\n"),
  ).toBe(true);
  if (!result.success) return -1;

  const module = await WebAssembly.compile(result.binary);
  const imports = WebAssembly.Module.imports(module).map((entry) => `${entry.module}::${entry.name}`);
  expect(imports, "the standalone module-init control must remain host-free").toEqual([]);
  const { instance } = await WebAssembly.instantiate(result.binary, result.importObject);
  const exports = wrapCompiledExports(result, instance) as { __module_init?: () => void; test(): number };
  expect(exports.__module_init).toBeTypeOf("function");
  exports.__module_init?.();
  return exports.test();
}

describe("#5197 R3-2 — observable Promise combinator pipeline", () => {
  it("retains a module-scope intrinsic resolve replacement before the observable pipeline", async () => {
    await expect(
      runStandaloneDeferredModuleInit(`var p1 = new Promise(function(): void {});
var p2 = new Promise(function(): void {});
var p3 = new Promise(function(): void {});
var resolve: any = Promise.resolve;
var callCount: number = 0;
var wrongIdentity: number = 0;
var wrongArgumentCount: number = 0;
var wrongThis: number = 0;
var current: any = p1;
var next: any = p2;
var afterNext: any = p3;

(Promise as any).resolve = function(nextValue: any): any {
  if (nextValue !== current) wrongIdentity += 1;
  if (arguments.length !== 1) wrongArgumentCount += 1;
  if (this !== Promise) wrongThis += 1;
  current = next;
  next = afterNext;
  afterNext = null;
  callCount += 1;
  return resolve.apply(Promise, arguments);
};

Promise.all([p1, p2, p3]);

export function test(): number {
  return callCount === 3 && wrongIdentity === 0 && wrongArgumentCount === 0 && wrongThis === 0 ? 0 : 9;
}`),
    ).resolves.toBe(0);
  });

  it("does not treat a module-scope user binding named Promise as the intrinsic", async () => {
    await expect(
      runStandalone(`var Promise: any = { resolve: 1 };
Promise.resolve = 7;

export function test(): number {
  return Promise.resolve === 7 ? 0 : 9;
}`),
    ).resolves.toBe(0);
  });

  it("contrasts callback argc before and after the original first helper call", async () => {
    await expect(
      runStandalone(`export function test(): number {
  const p1 = new Promise(function(): void {});
  const p2 = new Promise(function(): void {});
  const p3 = new Promise(function(): void {});
  const resolve: any = Promise.resolve;
  let callbackEntries: number = 0;
  let wrongIdentity: number = 0;
  let wrongArgumentCountBeforeFirstHelper: number = 0;
  let wrongArgumentCountAfterFirstHelper: number = 0;
  let wrongThis: number = 0;
  let current: any = p1;
  let next: any = p2;
  let afterNext: any = p3;
  const assert: any = {
    sameValue: function(actual: any, expected: any): void {
      if (actual !== expected) throw { marker: 1 };
    },
  };
  (Promise as any).resolve = function(this: any, nextValue: any): any {
    callbackEntries += 1;
    // Test262's first callback operation is assert.sameValue(nextValue,
    // current), before its arguments.length assertion. __apply_closure's
    // temporary argc carrier makes both sides of that nested call useful
    // diagnostic evidence.
    if (arguments.length !== 1) wrongArgumentCountBeforeFirstHelper += 1;
    try {
      assert.sameValue(nextValue, current);
    } catch (_error) {
      wrongIdentity += 1;
    }
    if (arguments.length !== 1) wrongArgumentCountAfterFirstHelper += 1;
    if (this !== Promise) wrongThis += 1;
    current = next;
    next = afterNext;
    afterNext = null;
    return resolve.apply(Promise, arguments);
  };
  Promise.all([p1, p2, p3]);
  return (callbackEntries === 3 ? 0 : 1) |
    (wrongIdentity === 0 ? 0 : 2) |
    (wrongArgumentCountBeforeFirstHelper === 0 ? 0 : 4) |
    (wrongArgumentCountAfterFirstHelper === 0 ? 0 : 8) |
    (wrongThis === 0 ? 0 : 16);
}`),
    ).resolves.toBe(0);
  });

  it("diagnoses the original invoke-resolve callback order without reading arguments before its first helper", async () => {
    await expect(
      runStandalone(`export function test(): number {
  const p1 = new Promise(function(): void {});
  const p2 = new Promise(function(): void {});
  const p3 = new Promise(function(): void {});
  const resolve: any = Promise.resolve;
  let callbackEntries: number = 0;
  let wrongIdentity: number = 0;
  let wrongArgumentCount: number = 0;
  let wrongThis: number = 0;
  let current: any = p1;
  let next: any = p2;
  let afterNext: any = p3;
  const assert: any = {
    sameValue: function(actual: any, expected: any): void {
      if (actual !== expected) throw { marker: 1 };
    },
  };
  (Promise as any).resolve = function(this: any, nextValue: any): any {
    callbackEntries += 1;
    try {
      assert.sameValue(nextValue, current);
    } catch (_error) {
      wrongIdentity += 1;
    }
    if (arguments.length !== 1) wrongArgumentCount += 1;
    if (this !== Promise) wrongThis += 1;
    current = next;
    next = afterNext;
    afterNext = null;
    return resolve.apply(Promise, arguments);
  };
  Promise.all([p1, p2, p3]);
  return (callbackEntries === 3 ? 0 : 1) |
    (wrongIdentity === 0 ? 0 : 2) |
    (wrongArgumentCount === 0 ? 0 : 4) |
    (wrongThis === 0 ? 0 : 8);
}`),
    ).resolves.toBe(0);
  });
});
