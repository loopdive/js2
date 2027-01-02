// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #11107: `global`, Node's own name for the global object, in every program that has Node's globals. */
import { expect, it } from "vitest";
import { compile } from "../src/index.js";
import { joinNodeModules } from "../src/node-library/module-files.js";
import { runOnWasiAndNode } from "./helpers/wasi-and-node.js";

// The second and third line are what graceful-fs does while it loads.
const PROGRAM = `
const queue = Symbol.for("queue");
const waiting = global[queue] || [];
if (!global[queue]) Object.defineProperty(global, queue, { get: () => waiting });
console.log(typeof global, global === globalThis, globalThis[queue] === waiting, "global" in globalThis);
global.shared = 41;
console.log(globalThis.shared + 1, typeof global.setTimeout);
`;

it("is the global object in a command, as in Node", { timeout: 300_000 }, async () => {
  const { wasi, node } = await runOnWasiAndNode(PROGRAM);
  expect(wasi.lines).toEqual(node.lines);
  expect(wasi.errors).toBe("");
});

it("makes a program for no named platform one for Node, as `process` does", { timeout: 120_000 }, async () => {
  const { success, errors } = await compile("export const same = (): boolean => global === globalThis;");
  expect(errors.filter(({ severity }) => severity === "error")).toEqual([]);
  expect(success).toBe(true);
});

it("asks for no compiled library, and so keeps js2's own `process`", () => {
  const provided = (id: string) => (id === "process" ? { members: new Set(["stdout"]) } : undefined) as never;
  let asked = 0;
  const compiledLibrary = () => void asked++;
  const files = { "a.js": 'global.x = 1; process.stdout.write("a");' };
  joinNodeModules({ files }, { provided, compiledLibrary });
  expect(asked).toBe(0);
});

it("adds nothing for a `global` of the program's own", () => {
  const files = { "a.js": "const global = { a: 1 }; console.log(global.a);" };
  expect(Object.keys(joinNodeModules({ files }, { provided: () => ({}) as never }).files)).toEqual(["a.js"]);
});
