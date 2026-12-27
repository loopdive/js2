// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9942 — a large program that exports something is not compiled first without the console library, only to learn that it
// needs it. A small one still is, and does without the library where it can.
import { beforeEach, expect, it, vi } from "vitest";
import * as preparation from "../src/ir/prepared-program/program-prepare-ir.js";
import { compile } from "../src/test262/test262-prepared-entry.js";

vi.mock("../src/ir/prepared-program/program-prepare-ir.js", { spy: true });
beforeEach(() => vi.clearAllMocks());

const SLOW = 120_000;
/** The library alone takes more. */
const WITHOUT_LIBRARY = 200_000;
/** Text that makes a program large, and no code. */
const PADDING = `/*${"x".repeat(250_000)}*/`;

async function build(source: string) {
  const result = await compile(source, {
    fileName: "input.js",
    allowJs: true,
    skipSemanticDiagnostics: true,
    target: "standalone",
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });
  expect(result.errors).toEqual([]);
  return result.binary.length;
}

// Its type is unknown, so an object may reach the console.
const PRINTS_A_NUMBER = "export function run() { console.log(JSON.parse('1')); }";
const PRINTS_A_TEXT = "function text(value) { return String(value); } export function run() { console.log(text(1)); }";

it("compiles a large program once, with the library", { timeout: SLOW }, async () => {
  expect(await build(PADDING + PRINTS_A_NUMBER)).toBeGreaterThan(WITHOUT_LIBRARY);
  expect(preparation.prepareTypedIrProgram).toHaveBeenCalledTimes(1);
});

it("leaves the library out of a large program that prints no object", { timeout: SLOW }, async () => {
  expect(await build(PADDING + PRINTS_A_TEXT)).toBeLessThan(WITHOUT_LIBRARY);
  expect(preparation.prepareTypedIrProgram).toHaveBeenCalledTimes(1);
});

it("compiles a large program without the library where the two do not fit", { timeout: SLOW }, async () => {
  await build(`${PADDING}var Object = 1; var value = JSON.parse("1"); export function run() { console.log(value); }`);
});
