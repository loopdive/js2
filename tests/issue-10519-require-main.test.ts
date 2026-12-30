// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10519) `require.main` in the main file of a command, in the files that it loads, and in a file that a host loads.
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterAll, expect, it } from "vitest";
import { compileProject } from "../src/index.js";
import { resolveProject } from "../src/project-resolution.js";
import { printed } from "./helpers/commands-with-threads.js";
import { projectExports } from "./helpers/on-disk.js";
import { yieldToRpc } from "./helpers/yield-to-rpc.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-require-main-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
function write(name: string, text: string) {
  const file = join(root, name);
  writeFileSync(file, text);
  return file;
}

const READS = `
console.log(require.main === module, module != require.main, require["main"] === module);
console.log(require.main?.filename.startsWith("/"), require.main.filename);
console.log(typeof require.main, Boolean(require.main && require.main.filename));
const main = require.main;
console.log(main.filename);
console.log(((require) => require.main)({ main: "own" }));
`;
write("library.cjs", READS);

const ENTRIES = {
  "a file that requires nothing": write("alone.cjs", READS),
  "a file that requires another": write("loads.cjs", `${READS}(function () { require("./library.cjs"); })();`),
  "a file that may return early": write("returns.cjs", `if (require.main !== module) return;${READS}`),
};

const COMMAND = { environment: "wasi", ir: true, prefer: "quick-build", skipSemanticDiagnostics: true } as const;

it.each(
  Object.entries(ENTRIES).flatMap(([what, entry]) =>
    (["wasi", "linear"] as const).map((target) => [what, target, entry] as const),
  ),
)(
  "answers as Node in %s on %s",
  async (_what, target, entry) => {
    const native = execFileSync(process.execPath, [entry], { encoding: "utf8" }).replaceAll(root + sep, "/");
    expect(native).toContain("true false true\n");
    await yieldToRpc();
    const result = await compileProject(entry, { target, ...COMMAND });
    expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
    expect(printed(result.binary)).toBe(native);
  },
  120_000,
);

it("is no main file where a host loads it", async () => {
  await yieldToRpc();
  const { read } = await projectExports({
    "entry.js": `const isMain = require.main === module; function read() { return isMain ? 1 : require.main ? 2 : 3; } module.exports = { read };`,
  });
  expect(read()).toBe(3);
});

it("stops at the members of the main module that js2 does not provide", () => {
  const text = "if (globalThis.never) { require.main.paths; require.main.filename = 1; } module.exports = 1;";
  const { program } = resolveProject(write("members.cjs", text), { target: "wasi" });
  const entry = program.files[program.entry]!;
  expect(entry).not.toContain("require.main.");
  expect(entry.match(/__cjs_unsupported_require_main_of_a_CommonJS_entry\(\)\./g)).toHaveLength(2);
});
