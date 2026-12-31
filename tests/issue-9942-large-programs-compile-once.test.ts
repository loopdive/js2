// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9942 — a program that may print objects is compiled without the console library first. A large one that exports
// something is not: that compile takes long, and an object that reaches the console ends it.
import { beforeEach, expect, it, vi } from "vitest";
import * as sources from "../src/ir/prepared-program/program-source.js";
import { compile, requiredPreparedAbortSites } from "../src/test262/test262-prepared-entry.js";

vi.mock("../src/ir/prepared-program/program-source.js", { spy: true });
beforeEach(() => vi.clearAllMocks());

const SLOW = 120_000;
/** Text that makes a program large, and no code. */
const LARGE = `/*${"x".repeat(250_000)}*/`;
/** The type of what it prints is unknown, so it may be an object. */
const PRINTS_ANY = "console.log(JSON.parse('1'));";

async function build(source: string) {
  const result = await compile(source, {
    fileName: "input.js",
    allowJs: true,
    skipSemanticDiagnostics: true,
    target: "standalone",
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });
  expect(result.errors).toEqual([]);
  return result;
}
const compiles = () => vi.mocked(sources.prepareIrProgramSources).mock.calls.length;

it.each([
  ["a small program twice", "", 2],
  ["a large program once", LARGE, 1],
])("compiles %s", { timeout: SLOW }, async (_name, padding, times) => {
  await build(`${padding}export function run() { ${PRINTS_ANY} }`);
  expect(compiles()).toBe(times);
});

it("leaves the library out of a large program that ends while compiling", { timeout: SLOW }, async () => {
  expect((await build(LARGE + PRINTS_ANY)).startedWhileCompiling).toBe(true);
  expect(compiles()).toBe(1);
});

it("compiles a large program without the library where the two do not fit", { timeout: SLOW }, async () => {
  const sites = requiredPreparedAbortSites(await build(`${LARGE}var Object = 1; console.log({ a: 1 });`)) || [];
  expect(sites.map(({ detail }) => detail)).toContain("console output of an object: node prints it by inspection");
});
