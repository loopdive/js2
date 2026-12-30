// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { compileProject } from "../src/index.js";
import { resolveProject } from "../src/project-resolution.js";
import { printed } from "./helpers/commands-with-threads.js";
import { projectExports } from "./helpers/on-disk.js";
import { yieldToRpc } from "./helpers/yield-to-rpc.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-entry-return-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
function write(name: string, text: string) {
  const file = join(root, name);
  writeFileSync(file, text);
  return file;
}

const entry = write(
  "main.cjs",
  `#!/usr/bin/env node
const value = require("./dep.cjs");
try {
  if (value === 7) return console.log("early", value);
  console.log("unexpected");
} finally {
  console.log("finally");
}
require("./late.cjs");`,
);
write("dep.cjs", "module.exports = 7;");
write("late.cjs", 'throw Error("loaded after return");');

it.each(["wasi", "linear"] as const)(
  "matches Node's return expression, finally and lazy require on %s",
  async (target) => {
    const native = execFileSync(process.execPath, [entry], { encoding: "utf8" });
    expect(native).toBe("early 7\nfinally\n");
    await yieldToRpc();
    const result = await compileProject(entry, {
      target,
      environment: "wasi",
      ir: true,
      prefer: "quick-build",
      skipSemanticDiagnostics: true,
    });
    expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
    expect(printed(result.binary)).toBe(native);
  },
  120_000,
);

it("preserves module.exports even when the wrapper returns another value", async () => {
  await yieldToRpc();
  const { read } = await projectExports(
    {
      "entry.js": "function read(){return 42;} module.exports = {read}; return 7;",
    },
    { target: "standalone", emitWat: false },
  );
  expect(read()).toBe(42);
});

it.each([
  [
    "nested.cjs",
    'const s = "return"; class C { get x(){ return s; } } const f = () => {return new C().x}; module.exports = f;',
  ],
  ["bad.ts", "export const x = 1; return x;"],
  ["static.cjs", "class C { static { return; } }"],
])("keeps %s outside a loader function", (name, body) => {
  const { program } = resolveProject(write(name, body), { target: "wasi" });
  expect(program.entry).toBe("./" + name);
});

it("keeps the early error for a return outside a function in an ES module", async () => {
  await yieldToRpc();
  const result = await compileProject(write("bad.mjs", "return 7;"), { target: "wasi", ir: true });
  expect(result.errors.some(({ message }) => message.includes("can only be used within a function body"))).toBe(true);
});
