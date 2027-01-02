// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #11053 — an output that is no terminal has no `hasColors` and no `getColorDepth`, as in Node: programs ask for them.

import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";
import { runOnIrPath } from "./helpers/ir-path-program.js";

const PROGRAM = `
const { stdout, stderr } = process;
const has = (stream) => [typeof stream.hasColors, typeof stream.getColorDepth, String(stream.hasColors?.())].join();
console.log(has(stdout));
console.log(has(stderr));
stdout.isTTY = true;
console.log(String(stdout.isTTY && stdout.hasColors?.()));
`;

it("#11053 a program has the outputs of Node without a terminal", { timeout: 300_000 }, async () => {
  const node = execFileSync(process.execPath, ["-e", PROGRAM], { encoding: "utf8" });
  expect(node).toBe("undefined,undefined,undefined\nundefined,undefined,undefined\nundefined\n");
  expect(await runOnIrPath(PROGRAM)).toEqual({ printed: node, errors: [] });
});
