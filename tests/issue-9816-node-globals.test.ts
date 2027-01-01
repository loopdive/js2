// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9816 — a program made for Node (`platform: "node"`) has Node's globals `Buffer` and `process`, and what one of its
// files changes of the environment another one reads.

import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { foldStandaloneProcessEnv, mayChangeEnvironment } from "../src/node/commonjs/cjs-standalone-env-fold.js";
import type { CompileOptions } from "../src/index.js";
import { withNodeModules } from "../src/node/library/with-node-modules.js";
import { resolveProject } from "../src/project-resolution.js";
import { buildCompiledImports } from "../src/runtime.js";
import { compileApart } from "./helpers/child-compile.js";

describe("#9816 the globals of Node", () => {
  const importsOf = async (text: string, isForNode: boolean): Promise<string[]> => {
    const { resolutions } = await withNodeModules({ files: { "./a.ts": text }, entry: "./a.ts" }, { isForNode });
    return Object.keys(resolutions?.["./a.ts"] ?? {});
  };

  it("are there for a program made for Node alone, and where it reads them", async () => {
    expect(await importsOf("Buffer.from('a'); process.cwd();", true)).toHaveLength(2);
    expect(await importsOf("Buffer.from('a'); process.cwd();", false)).toEqual([]);
    expect(await importsOf("const Buffer = 1, o = { process: Buffer };", true)).toEqual([]);
  });

  it("answer as in Node", { timeout: 300_000 }, async () => {
    const source = `
      const bytes = Buffer.from("héllo", "utf8");
      process.env.JS2_9816 = "on";
      const text = [
        bytes.toString("base64"), Buffer.isBuffer(bytes), bytes.length,
        typeof process, process.platform, process.env.JS2_9816, typeof process.env.JS2_9816_NONE,
      ].join();
      export const charAt = (index: number): number => index < text.length ? text.charCodeAt(index) : 0;`;
    const result = await compileApart(source, { platform: "node", prefer: "quick-build" });
    expect(result.success, JSON.stringify(result.errors)).toBe(true);
    const imports = buildCompiledImports(result, { dateNow: Date.now }) as WebAssembly.Imports;
    const { charAt } = new WebAssembly.Instance(new WebAssembly.Module(result.binary as BufferSource), imports)
      .exports as {
      charAt(index: number): number;
    };
    let printed = "";
    for (let code = charAt(0); code !== 0; code = charAt(printed.length)) printed += String.fromCharCode(code);
    expect(printed).toBe("aMOpbGxv,true,6,object,linux,on,undefined");
  });
});

describe("#9816 the environment of a project", () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  const READ = "module.exports = () => process.env.JS2_9816;";

  /** The text that the project of `entry` and a CommonJS file with {@link READ} has of the latter. */
  function readerOf(entry: string, options: CompileOptions): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-9816-")));
    roots.push(root);
    writeFileSync(join(root, "read.js"), READ);
    writeFileSync(join(root, "main.mjs"), `import read from "./read.js";\n${entry}`);
    const { program, failures } = resolveProject(join(root, "main.mjs"), { ir: true, ...options });
    expect(failures).toEqual([]);
    return program.files["./read.js"]!;
  }

  it("keeps the reads in every file once one changes it, for Node", () => {
    const change = "process.env.JS2_9816 = 'on'; read();";
    expect(readerOf(change, { platform: "node" })).toContain(READ);
    expect(readerOf("read();", { platform: "node" })).not.toContain(READ);
    expect(readerOf(change, { platform: "web" })).not.toContain(READ);
  });

  it("keeps the reads of a command, whose environment comes from outside", () => {
    expect(readerOf("read();", { target: "wasi" })).toContain(READ);
    expect(readerOf("read();", { target: "wasi", define: { "process.env.JS2_9816": '"x"' } })).toContain('"x"');
  });

  it("settles by NODE_ENV which build a command holds, and says the same to the build", () => {
    const selector =
      "if (process.env.NODE_ENV === 'x') module.exports = require('./a'); else module.exports = require('./b');";
    const folded = (text: string) => foldStandaloneProcessEnv(text, undefined, "unknown").trim();
    expect(folded(selector)).toBe("module.exports = require('./b');");
    expect(folded("'x' !== process.env.NODE_ENV && run(process.env.B);")).toBe(
      "'x' !== (void 0) && run(process.env.B);",
    );
  });

  it.each([
    ["process.env.A = 1;", true],
    ["process.env['A'] ??= 1;", true],
    ["delete (process.env.A);", true],
    ["import process from 'node:process'; process.env.A = 1;", true],
    ["require('process').env.A = 1;", true],
    ["globalThis.process.env.A = 1;", true],
    ["process.env = {};", true],
    ["const { env } = process;", true],
    ["Object.assign(process.env, { A: 1 });", true],
    ["process.env[name] = 1;", true],
    ["use(process);", true],
    ["use(process.env.A, typeof process, process.platform, o.process.env);", false],
    ["function f(process) { process.env.A = 1; }", false],
    ["use({ process: 1 });", false],
  ])("tells whether `%s` may change it", (text, changes) => {
    expect(mayChangeEnvironment(text)).toBe(changes);
  });
});
