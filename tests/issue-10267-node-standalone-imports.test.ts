// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { shippedModule } from "../src/node-library/shipped-modules.js";
import { withNodeModules } from "../src/node-library/with-node-modules.js";
import { resolveProject } from "../src/project-resolution.js";
import { buildCompiledImports } from "../src/runtime.js";
import { moduleFile } from "../src/shared/contracts/node-library-files.js";
import { compileApart } from "./helpers/child-compile.js";

const modules = ["net", "http", "dns", "stream/web", "console"];

it("keeps the web and WASI module selections independent of the standalone Node platform", () => {
  for (const id of modules) {
    for (const name of [id, "node:" + id]) {
      expect(shippedModule(name, false, true)).toBeUndefined();
      expect(shippedModule(name, false, false, true)).toBe(id);
      expect(shippedModule(name, true, false, true)).toBe(["net", "http"].includes(id) ? id : undefined);
    }
  }
});

it("resolves both spellings in CommonJS modules imported from ESM", async () => {
  const root = mkdtempSync(join(tmpdir(), "js2-node-modules-"));
  try {
    const entry = join(root, "index.mjs");
    writeFileSync(entry, 'import check from "./check.cjs"; export default check;');
    const checks = modules.map((id) => 'require("' + id + '") === require("node:' + id + '")');
    writeFileSync(join(root, "check.cjs"), "module.exports = " + checks.join(" && "));
    const project = resolveProject(entry, { platform: "node", target: "standalone" });
    expect(project.failures).toEqual([]);
    const linked = await withNodeModules(project.program, { isForNode: true });
    for (const id of modules) expect(linked.files[moduleFile(id)]).toContain("__cjs_load");
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

it("runs the resource loader imports with no host network services", { timeout: 300000 }, async () => {
  const built = await compileApart(
    `
    import { isIP } from "node:net";
    import { STATUS_CODES, maxHeaderSize } from "http";
    import { lookup } from "node:dns";
    import { Console } from "node:console";
    import { ReadableStream, WritableStream } from "stream/web";
    export function run(mode: number): number {
      if (mode === 0) return isIP("127.0.0.1") + isIP("::1") + isIP("example.org");
      if (mode === 1) return STATUS_CODES[404] === "Not Found" ? maxHeaderSize : -1;
      if (mode === 2) {
        try { lookup("localhost", { family: 7 }, () => {}); }
        catch(e) { return e.code === "ERR_INVALID_ARG_VALUE" ? 1 : -1; }
        return 0;
      }
      if (mode === 3) return typeof new Console({write(){}, on(){}, once(){}, removeListener(){}}).log === "function" ? 1 : 0;
      if (mode === 5) {
        const output = new WritableStream();
        const writer = output.getWriter();
        if (!output.locked) return 0;
        writer.releaseLock();
        return output.locked ? 0 : 1;
      }
      const stream = new ReadableStream();
      const reader = stream.getReader();
      if (!stream.locked) return 0;
      reader.releaseLock();
      return stream.locked ? 0 : 1;
    }`,
    { target: "standalone", platform: "node", allowJs: true, prefer: "quick-build", emitWat: false },
  );
  if (!built.success) throw new Error(JSON.stringify(built.errors.slice(0, 3)));
  const module = await WebAssembly.compile(built.binary);
  for (const { module: provider, name } of WebAssembly.Module.imports(module)) {
    expect(provider).toBe("env");
    expect(["__date_now", "__monotonic_now", "__wake_after"]).toContain(name);
  }
  const imports = buildCompiledImports(built, { dateNow: Date.now }) as WebAssembly.Imports;
  const run = new WebAssembly.Instance(module, imports).exports.run as (mode: number) => number;
  expect([0, 1, 2, 3, 4, 5].map((mode) => run(mode))).toEqual([10, 16384, 1, 1, 1, 1]);
});
