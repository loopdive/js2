// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { moduleFile } from "../src/shared/contracts/node-library-files.js";
import { resolveProject } from "../src/project-resolution.js";
import { expect, it } from "vitest";
import { buildCompiledImports } from "../src/runtime.js";
import { compileApart } from "./helpers/child-compile.js";
import { withNodeModules } from "../src/node-library/with-node-modules.js";

it("denies execution and imports only clock services", { timeout: 300000 }, async () => {
  const built = await compileApart(
    `
    import { execFile as asyncFile, execFileSync } from 'node:child_process';
    import { promisify } from "node:util";
    import * as cp from "child_process";
    const promised = promisify(asyncFile);
    export function run(mode: number): number {
      try {
        if (mode === 0) asyncFile("example");
        else if (mode === 1) execFileSync("example");
        else if (mode === 2) promised("example");
        else if (mode === 3) asyncFile("");
        else if(mode === 4) execFileSync(null);
        else if(mode === 5) cp.execFile("example", {shell:true});
        else if(mode === 6) cp.execFileSync("example", {maxBuffer:-1});
        else if(mode === 8) {
          const child = new cp.ChildProcess();
          if (child.kill(0) !== false) return 0;
          child[Symbol.dispose]();
          return child.killed === false ? 1 : 0;
        }
        else asyncFile("example", ["a\\0"]);
      } catch (e) {
        if (mode === 6) return e.code === "ERR_OUT_OF_RANGE" ? 1 : 0;
        if (mode === 3 || mode === 7) return e.code === "ERR_INVALID_ARG_VALUE" ? 1 : 0;
        if (mode === 4) return e.code === "ERR_INVALID_ARG_TYPE" ? 1 : 0;
        return e.code === "ERR_ACCESS_DENIED" && e.permission === "ChildProcess" && e.resource === (mode === 5 ? "/bin/sh" : "example") ? 1 : 0;
      }
      return 0;
    }`,
    { target: "standalone", platform: "node", allowJs: true, prefer: "quick-build", emitWat: false },
  );
  if (!built.success) throw new Error(JSON.stringify(built.errors));
  const module = await WebAssembly.compile(built.binary);
  for (const { module: provider, name } of WebAssembly.Module.imports(module)) {
    expect(provider).toBe("env");
    expect(["__date_now", "__monotonic_now", "__wake_after"]).toContain(name);
  }
  const imports = buildCompiledImports(built, { dateNow: Date.now }) as WebAssembly.Imports;
  const run = new WebAssembly.Instance(module, imports).exports.run as (mode: number) => number;
  expect([0, 1, 2, 3, 4, 5, 6, 7, 8].map((mode) => run(mode))).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1]);
});

it("links child_process in a Node command but leaves ordinary graphs unchanged", async () => {
  const files = { "app.js": 'import { execFile } from "child_process";' };
  const normal = await withNodeModules({ files });
  expect(normal.files).toEqual(files);
  const wasi = await withNodeModules({ files }, { isForNode: true, provided: () => undefined });
  expect(wasi.files[moduleFile("child_process")]).toContain("execFile");
});

it("resolves CommonJS child_process before a similarly named package", async () => {
  const root = mkdtempSync(join(tmpdir(), "js2-cp-"));
  try {
    const entry = join(root, "index.mjs");
    writeFileSync(entry, 'import check from "./check.cjs"; export default check;');
    mkdirSync(join(root, "node_modules", "child_process"), { recursive: true });
    writeFileSync(join(root, "node_modules", "child_process", "index.js"), 'module.exports="unexpected project file"');
    writeFileSync(join(root, "check.cjs"), 'module.exports = require("child_process").execFile;');
    const project = resolveProject(entry, { platform: "node", target: "standalone" });
    expect(project.failures).toEqual([]);
    const text = Object.values(project.program.files).join("\n");
    expect(text).not.toContain("unexpected project file");
    const linked = await withNodeModules(project.program, { isForNode: true });
    expect(linked.files[moduleFile("child_process")]).toContain("__cjs_load");
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
