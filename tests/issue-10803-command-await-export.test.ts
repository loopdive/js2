// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10803) A command that exports what js2 cannot hand out, and awaits at its top level, runs all the same. */
import { expect, it } from "vitest";
import { runOnWasiAndNode } from "./helpers/wasi-and-node.js";

it.each([
  ["an async function", `export async function one() { return 1; }\nconsole.log("before");\nconsole.log(await one());`],
  ["a function that takes a list", `export const first = ([it]) => it;\nawait null;\nconsole.log(first(["a"]));`],
])("runs with %s", { timeout: 120_000 }, async (_, program) => {
  const { wasi, node } = await runOnWasiAndNode(program);
  expect(wasi.lines).toEqual(node.lines);
});
