// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10762) `module` and `vm` for a CommonJS program that needs little more of them than that they load, as webpack does. */
import { expect, it } from "vitest";
import { withNodeModules } from "../src/node-library/with-node-modules.js";
import { runOnWasiAndNode } from "./helpers/wasi-and-node.js";

const PROGRAM = `
const m = require("module"), vm = require("node:vm");
const told = [];
const tell = (...values) => told.push(values.map(String).join(" "));
const failure = (work) => { try { return work(); } catch (error) { return error.code ?? error.message; } };
tell(typeof m.stripTypeScriptTypes, m === m.Module, typeof vm.Script);
tell(["fs", "node:sqlite", "sqlite", "quic", "internal/util"].map((id) => m.builtinModules.includes(id)));
tell(["test", "node:test", "node:fs", "fs/promises", "x", 1].map(m.isBuiltin));
tell(m.findSourceMap("x"), JSON.stringify(m.constants), m.getSourceMapsSupport().enabled);
const context = vm.createContext(undefined, { name: "x", codeGeneration: { strings: false, wasm: false } });
const own = { a: 1 };
tell(typeof context, vm.isContext(context), vm.isContext({}), vm.createContext(own) === own, JSON.stringify(own));
tell(failure(() => vm.createContext({}, { name: 1 })), failure(() => vm.isContext(1)));
console.log(told.join("\\n"));
`;

const GAPS = `
const text = String(1) + "+ 1";
for (const work of [() => vm.runInThisContext(text), () => vm.runInContext(text, context), () => m.createRequire("/x/")])
  console.log(failure(work));
`;

it("answers as in Node, and says what a js2 program cannot do", { timeout: 120_000 }, async () => {
  const { wasi, node } = await runOnWasiAndNode(PROGRAM + GAPS, { isCommonJs: true });
  const same = PROGRAM.match(/^tell/gm)!.length;
  expect(wasi.lines.slice(0, same)).toEqual(node.lines.slice(0, same));
  expect(wasi.lines.slice(same)).toEqual([
    "js2 does not provide a vm script whose text is not known when the program is compiled",
    "js2 does not provide a vm script whose text is not known when the program is compiled",
    "js2 does not provide internal/modules/cjs/loader.createRequire",
    "",
  ]);
});

it("adds nothing for a file that takes only createRequire", async () => {
  const files = { "a.js": 'import { createRequire } from "node:module"; export const n = 1;' };
  expect((await withNodeModules({ files })).files).toEqual(files);
});
