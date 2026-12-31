// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #6610: a method called on a number through an untyped parameter, in one file and in two.

import { describe, expect, it } from "vitest";
import { compileMulti } from "../src/index.js";
import { exportsOfTwoFiles } from "./helpers/two-files.js";

const STANDALONE = { target: "standalone" as const, hostBridge: "off" as const };

async function singleModule(source: string): Promise<Record<string, () => unknown>> {
  const entry = "/__main.js";
  const result = await compileMulti({ [entry]: source }, entry, {
    allowJs: true,
    skipSemanticDiagnostics: true,
    ...STANDALONE,
  } as never);
  expect(result.success, result.errors.map((item) => item.message).join("\n")).toBe(true);
  const imports = result.importObject ?? {};
  const { instance } = await WebAssembly.instantiate(result.binary, imports);
  (imports as { __setInstance?: (i: unknown) => void }).__setInstance?.(instance);
  (instance.exports as { __module_init?: () => void }).__module_init?.();
  return instance.exports as unknown as Record<string, () => unknown>;
}

const SINGLE = `
  function ask(x, p) { return x.toPrecision(p); }
  function ask0(x) { return x.toPrecision(); }

  export function dynamicToPrecision() {
    try { return ask(1234.5678, 3) === "1.23e+3" ? 1 : 0; } catch (e) { return -1; }
  }
  export function dynamicNoArgument() {
    try { return ask0(1234.5678) === "1234.5678" ? 1 : 0; } catch (e) { return -1; }
  }
  export function dynamicNonFinite() {
    try { return ask(NaN, 3) === "NaN" ? 1 : 0; } catch (e) { return -1; }
  }
  export function dynamicNegative() {
    try { return ask(-1234.5678, 5) === "-1234.6" ? 1 : 0; } catch (e) { return -1; }
  }
  export function dynamicSmallExponent() {
    try { return ask(0.0000001234, 3) === "1.23e-7" ? 1 : 0; } catch (e) { return -1; }
  }
  export function smallIntReceiver() {
    try { return ask(7, 2) === "7.0" ? 1 : 0; } catch (e) { return -1; }
  }
  export function wrapperReceiver() {
    try { return ask(new Number(1234.5678), 3) === "1.23e+3" ? 1 : 0; } catch (e) { return -1; }
  }
  export function dynamicPrecisionOutOfRange() {
    try { ask(1, 0); return 0; } catch (e) { return e instanceof RangeError ? 1 : (e instanceof TypeError ? 2 : 3); }
  }

  export function staticReceiverUnchanged() {
    try { return (1234.5678).toPrecision(3) === "1.23e+3" ? 1 : 0; } catch (e) { return -1; }
  }
  export function absentMemberStillThrows() {
    try { (5).nosuch(); return 0; } catch (e) { return e instanceof TypeError ? 1 : 2; }
  }
  export function stringReceiverUnchanged() {
    try { ask("abc", 3); return 0; } catch (e) { return 1; }
  }
  export function booleanReceiverUnchanged() {
    try { ask(true, 3); return 0; } catch (e) { return 1; }
  }
`;

const OVERRIDE = `
  function ask(x, p) { return x.toPrecision(p); }
  export function userOverrideWins() {
    Number.prototype.toPrecision = function (p) { return "user" + p; };
    try { return ask(5, 2) === "user2" ? 1 : 0; } catch (e) { return -1; }
  }
`;

const PROVIDER = `
  export const NS = Object.freeze({
    __proto__: null,
    precise(n, p) { try { return n.toPrecision(p) === "1.23e+3" ? 1 : 0; } catch (e) { return -1; } },
    tag: 7,
  });`;

const CONSUMER = `
  export function providerPrecision() {
    try { return NS.precise(1234.5678, 3); } catch (e) { return -1; }
  }
  export function providerTag() {
    try { return NS.tag === 7 ? 1 : 0; } catch (e) { return -1; }
  }
`;

describe("#6610 number-primitive dynamic method call (standalone)", () => {
  it("answers §21.1.3.5 for an `any` number receiver, and keeps every other receiver", async () => {
    const ex = await singleModule(SINGLE);
    expect(ex.dynamicToPrecision()).toBe(1);
    expect(ex.dynamicNoArgument()).toBe(1);
    expect(ex.dynamicNonFinite()).toBe(1);
    expect(ex.dynamicNegative()).toBe(1);
    expect(ex.dynamicSmallExponent()).toBe(1);
    expect(ex.smallIntReceiver()).toBe(1);
    expect(ex.wrapperReceiver()).toBe(1);
    expect(ex.dynamicPrecisionOutOfRange()).toBe(1);
    expect(ex.staticReceiverUnchanged()).toBe(1);
    expect(ex.stringReceiverUnchanged()).toBe(1);
    expect(ex.booleanReceiverUnchanged()).toBe(1);
    expect(ex.absentMemberStillThrows()).toBe(1);
  });

  it("lets a module-installed `Number.prototype` member outrank the builtin", async () => {
    const ex = await singleModule(OVERRIDE);
    expect(ex.userOverrideWins()).toBe(1);
  });

  it("answers for a number primitive inside a separately linked provider", { timeout: 600_000 }, async () => {
    const ex = await exportsOfTwoFiles(PROVIDER, "NS", CONSUMER);
    expect(ex.providerPrecision()).toBe(1);
    expect(ex.providerTag()).toBe(1);
  });
});
