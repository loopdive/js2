// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import { compileProject, ModuleResolver } from "../src/index.js";
import { resolveProject } from "../src/project-resolution.js";
import { projectGuestPaths } from "../src/resolve/keyed-project-graph.js";
import { printed } from "./helpers/commands-with-threads.js";
import { yieldToRpc } from "./helpers/yield-to-rpc.js";

const temp = realpathSync(mkdtempSync(join(tmpdir(), "js2-guest-paths-")));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
const root = join(temp, "app");
mkdirSync(join(root, "lib"), { recursive: true });
function write(name: string, text: string) {
  const file = join(root, name);
  writeFileSync(file, text);
  return file;
}

const entry = write(
  "main.cjs",
  `
  const read = require("./lib/nested.cjs");
  const names = { __dirname, __filename };
  console.log(names.__dirname, names.__filename, read(), require.resolve("./lib/only"));
`,
);
write("lib/nested.cjs", 'module.exports = () => __dirname + ":" + __filename;');
write("lib/only.js", 'throw Error("must-not-evaluate");');

it("looks up the physical root only once and only for a module that can read a path", () => {
  const resolver = new ModuleResolver(root, { target: "wasi" });
  const lookup = vi.spyOn(resolver, "canonicalize");
  const paths = projectGuestPaths(root, resolver);
  expect(paths(entry, "console.log(42);")).toBeUndefined();
  expect(lookup).not.toHaveBeenCalled();
  expect(paths(entry, "__dirname")?.filename).toBe("/main.cjs");
  expect(paths(join(root, "lib", "nested.cjs"), "__filename")?.filename).toBe("/lib/nested.cjs");
  expect(lookup).toHaveBeenCalledTimes(1);
});

it.each(["wasi", "linear"] as const)(
  "matches Node relative to the project root in a %s command",
  async (target) => {
    const native = execFileSync(process.execPath, [entry], { encoding: "utf8" })
      .replaceAll(root + sep, "/")
      .replaceAll(root, "/")
      .replaceAll(sep, "/");
    expect(native).toBe("/ /main.cjs /lib:/lib/nested.cjs /lib/only.js\n");
    const options = {
      target,
      environment: "wasi",
      ir: true,
      skipSemanticDiagnostics: true,
      prefer: "quick-build",
    } as const;
    const { fileKeys, failures } = resolveProject(entry, options);
    expect(failures).toEqual([]);
    expect(fileKeys.has(join(root, "lib", "only.js"))).toBe(false);
    await yieldToRpc();
    const result = await compileProject(entry, options);
    expect(result.errors.filter((error) => error.severity === "error")).toEqual([]);
    expect(Buffer.from(result.binary).includes(Buffer.from(root))).toBe(false);
    expect(printed(result.binary)).toBe(native);
  },
  120_000,
);

it("reads escaped wrapper names even without a require and respects lexical bindings", () => {
  const file = write(
    "read.js",
    String.raw`console.log(\u005f_filename, ((\u005f_dirname) => \u005f_dirname)("local"));`,
  );
  const { program } = resolveProject(file, { target: "wasi" });
  expect(program.files[program.entry]).toContain('console.log("/read.js", (');
  expect(program.files[program.entry]).toContain(String.raw`=> \u005f_dirname`);
});

it("keeps the wrapper out of ES modules, pages and standalone programs without private files", () => {
  const source = "console.log(__filename, __dirname);";
  const cjs = write("plain.cjs", source);
  const esm = write("plain.mjs", source);
  for (const [file, options] of [
    [esm, { target: "wasi" }],
    [cjs, { target: "wasi", platform: "web" }],
    [cjs, { target: "standalone" }],
  ] as const) {
    const { program } = resolveProject(file, options);
    expect(program.files[program.entry]).toBe(source);
  }
});

it("keeps a path lookup outside the project unresolved and out of the graph", () => {
  const outside = write("../other.js", "throw Error('outside');");
  const file = write("outside.cjs", 'console.log(__filename, require.resolve("../other"));');
  const { program, fileKeys } = resolveProject(file, { target: "wasi" });
  expect(fileKeys.has(outside)).toBe(false);
  expect(program.files[program.entry]).toContain('"/outside.cjs", require.resolve("../other")');
});
