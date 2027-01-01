// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10836: `process.getBuiltinModule` answers Node's modules by their names, as in Node. */
import { describe, expect, it } from "vitest";
import { joinNodeModules } from "../src/node-library/module-files.js";
import { LIBRARY_FILE } from "../src/shared/contracts/node-library-files.js";
import { runOnWasiAndNode } from "./helpers/wasi-and-node.js";

const PROGRAM = `
import events from "node:events";
const { join, sep } = process.getBuiltinModule("node:path");
console.log(join("a", "..", "b"), sep);
const tell = (value) => console.log(String(value));
tell(process.getBuiltinModule("util").inspect({ a: [1] }));
tell(process.getBuiltinModule?.("events") === events);
const { getBuiltinModule } = globalThis.process;
tell(getBuiltinModule("querystring").parse("a=1&b").a);
for (const name of ["invalid", "test", "internal/util", "node:x", ""]) tell(process.getBuiltinModule(name));
for (const wrong of [1, undefined, null, {}]) {
  try { process.getBuiltinModule(wrong); } catch (error) { tell(error.code); tell(error.message); }
}
const computed = ["ev", "ents"].join("");
tell(process.getBuiltinModule(computed).once === events.once);
tell(getBuiltinModule.name);
`;

it("answers as Node does", { timeout: 600_000 }, async () => {
  const { wasi, node } = await runOnWasiAndNode(PROGRAM);
  expect(wasi.lines).toEqual(node.lines);
  expect(wasi.errors).toBe("");
});

describe("what the program holds", () => {
  const libraryOf = (text: string): string =>
    joinNodeModules({ files: { "a.js": text } }, { provided: () => undefined }).files[LIBRARY_FILE] ?? "";
  const holds = (text: string, id: string): boolean => libraryOf(text).includes(`"${id}": function`);

  it.each([
    'process.getBuiltinModule("node:querystring").parse("a");',
    'const { parse } = process.getBuiltinModule("querystring");',
    'const host = () => process; host().getBuiltinModule("querystring");',
    'const { getBuiltinModule } = process; getBuiltinModule("querystring");',
  ])("is the module named in %s", (text) => expect(holds(text, "querystring")).toBe(true));

  it("is no more than the members taken", () => {
    const one = libraryOf('process.getBuiltinModule("util").inspect(1);');
    const all = libraryOf('globalThis.util = process.getBuiltinModule("util"), process;');
    expect(one.length).toBeLessThan(all.length);
  });

  it("leaves out the method where no file names it", () =>
    expect(libraryOf("console.table(process.argv);")).not.toContain('modules/get-builtin": function'));
});
