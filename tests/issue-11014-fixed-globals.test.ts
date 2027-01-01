// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #11014: a name that a library defines on the global object is looked up there once, as long as no code of the program
 * can change it.
 */
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { buildCompiledImports, wrapCompiledExports } from "../src/runtime.js";
import { yieldToRpc } from "./helpers/prepared-compile-after-rpc.js";
import { watFunction } from "./helpers/wat-functions.js";

const READER = `function read() {
  try { return performance.now() === -7 ? "new" : "old"; } catch (error) { return error.name; }
}`;
const MINE = "{ now: () => -7 }";

async function compiled(source: string, target: "standalone" | "linear" = "standalone") {
  await yieldToRpc();
  const result = await compile(`${READER}\n${source}`, { ir: true, target, fileName: "program.js", emitWat: true });
  expect(result.errors).toEqual([]);
  return result;
}

async function answerOf(source: string, target?: "standalone" | "linear"): Promise<string> {
  const result = await compiled(source, target);
  const imports = buildCompiledImports(result);
  const module = new WebAssembly.Module(result.binary as BufferSource);
  const instance = await WebAssembly.instantiate(module, imports as unknown as WebAssembly.Imports);
  imports.setInstance!(instance);
  return (wrapCompiledExports(result, instance) as { run: () => string }).run();
}

/** Whether `read` keeps the value: only then it stores in a global of the module. */
const keeps = async (source: string): Promise<boolean> =>
  watFunction((await compiled(source)).wat!, "read").includes("global.set");

/** What the second of two reads finds. */
const CHANGES: Record<string, readonly [change: string, found: string]> = {
  "a store beside the global object": [`globalThis.performance = ${MINE};`, "new"],
  "a store in the name": [`performance = ${MINE};`, "new"],
  "a deletion": ["delete globalThis.performance;", "ReferenceError"],
  "a deletion by reflection": ['Reflect.deleteProperty(globalThis, "performance");', "ReferenceError"],
  "a definition": [`Object.defineProperty(globalThis, "performance", { value: ${MINE} });`, "new"],
  "a key that is not spelled": [`globalThis[["perf", "ormance"].join("")] = ${MINE};`, "new"],
  "a function that stores in any object": [
    `const put = (o, k, v) => { o[k] = v; }; put({}, "a", 1); put(globalThis, "performance", ${MINE});`,
    "new",
  ],
  "a copy of many properties": [`Object.assign(globalThis, { performance: ${MINE} });`, "new"],
  "a store in the value": ["performance.now = () => -7;", "new"],
};

describe("a global of a library", () => {
  it.each([
    ["nothing changes it", ""],
    ["the program stores under keys that are numbers", "const list = []; for (let i = 0; i < 9; i++) list[i] = i;"],
    ["a local has its name", `const shadow = (performance) => performance.now(); shadow(${MINE});`],
  ])("is looked up once where %s", async (_, code) => {
    const source = `export function run() { ${code} return read() + read(); }`;
    expect(await keeps(source)).toBe(true);
    expect(await answerOf(source)).toBe("oldold");
    expect(await answerOf(source, "linear")).toBe("oldold");
  });

  it.each(Object.entries(CHANGES))("is looked up again after %s", async (_, [change, found]) => {
    expect(await answerOf(`export function run() { const first = read(); ${change} return first + read(); }`)).toBe(
      "old" + found,
    );
  });
});
