// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, runInContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { programScript, SCRIPT_GLOBAL } from "../benchmarks/cold/script.mjs";
import { rewriteCjsRequire } from "../src/node/commonjs/cjs-rewrite.js";
import { compileProject } from "../src/index.js";
import { libraryText, shippedFiles } from "../src/node/library/library-text.js";
import { moduleUsesOf } from "../src/node/library/outline.js";
import { SHIPPED_LIBRARY } from "../src/node/library/shipped-library.js";
import { withNodeModules } from "../src/node/library/with-node-modules.js";
import { resolveProject } from "../src/project-resolution.js";
import { projectExports } from "./helpers/on-disk.js";
import { printedBy } from "./helpers/prepared-stdout.js";

function resolveEntry(text: string, files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "js2-entry-order-"));
  try {
    const entry = join(root, "entry.js");
    writeFileSync(entry, text);
    for (const [file, source] of Object.entries(files)) writeFileSync(join(root, file), source);
    return resolveProject(entry, { target: "standalone" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** Run the resolved entry, including every generated ES module, in a fresh realm. */
async function entryValue(text: string, files: Record<string, string>) {
  const { program, failures } = resolveEntry(text, files);
  expect(failures).toEqual([]);
  const linked = await withNodeModules(program);
  const context = createContext();
  runInContext(await programScript({ ...linked, projectResolutions: linked.resolutions }), context);
  return context[SCRIPT_GLOBAL].default;
}

async function compileEntry(entry: string, text: string, target: "linear" | "standalone") {
  const root = mkdtempSync(join(tmpdir(), "js2-entry-member-"));
  try {
    const pkg = join(root, "node_modules", "safer-buffer");
    mkdirSync(pkg, { recursive: true });
    writeFileSync(
      join(pkg, "package.json"),
      JSON.stringify({ exports: { require: "./safer.js", import: "./other.js" } }),
    );
    const provider = `
      console.log("loaded");
      var safer = {};
      var Safer = safer.Buffer = {};
      Safer.size = 17;
      var n = 0;
      Object.defineProperty(safer, "count", { get() { return ++n; } });
      module.exports = safer;`;
    writeFileSync(join(pkg, "safer.js"), provider);
    writeFileSync(join(pkg, "other.js"), "module.exports = {};");
    writeFileSync(join(root, "factory.cjs"), "module.exports = x => x.size + 1;");
    writeFileSync(join(root, "empty.cjs"), "module.exports = null;");
    writeFileSync(join(root, entry), text);
    return await compileProject(join(root, entry), { ir: true, target, emitWat: false });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("#10280 properties of a required value", { timeout: 120_000 }, () => {
  it.each(["standalone", "linear"] as const)(
    "reads the CommonJS value once at each declaration on %s",
    async (target) => {
      const result = await compileEntry(
        "entry.js",
        `
      console.log("before");
      var Buffer = require("safer-buffer").Buffer;
      const a = require("safer-buffer").count, b = require("safer-buffer").count;
      const missing = require("./empty.cjs")?.value;
      function invoke() { return require("./factory.cjs")(Buffer); }
      console.log(Buffer.size, a, b, missing, invoke());
      function absent() { return require("./missing.cjs").value; }
      try { absent(); } catch (error) { console.log(error.code); }
      module.exports = Buffer;`,
        target,
      );
      expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
      expect(printedBy(result.binary!)).toBe("before\nloaded\n17 1 2 undefined 18\nMODULE_NOT_FOUND\n");
    },
  );

  it.each([
    ['require("./b.js")', "b.js", "module.exports = 3;"],
    ['require("./b.mjs").value', "b.mjs", "export const value = 3;"],
  ] as const)("loads %s after the preceding property read in standalone Wasm", async (second, file, expose) => {
    const { read } = await projectExports(
      {
        "entry.js": `const a = require("./a.js").value;
          const b = ${second};
          function read() { return 10 * a + b; }
          module.exports = { read };`,
        "a.js": "exports.value = globalThis.changed || 1;",
        [file]: `globalThis.changed = 2; ${expose}`,
      },
      { target: "standalone", emitWat: false },
    );
    expect(read()).toBe(13);
  });

  it("reads a getter on each use of the same cached module, in order", async () => {
    const result = await entryValue(
      `const a = module.require("./a.js", 42)?.value;
       const b = require("./b.js");
       if (!b) require("./a.js").value;
       const c = (require("./a.js"))["value"];
       module.exports = [a, b, c, globalThis.trace].join();`,
      {
        "a.js": `globalThis.trace = "a";
          Object.defineProperty(exports, "value", { get() {
            globalThis.trace += "g";
            return globalThis.changed || 1;
          }});`,
        "b.js": 'globalThis.trace += "b"; globalThis.changed = 2; module.exports = 3;',
      },
    );
    expect(result).toBe("1,3,2,agbg");
  });

  it("checks vm methods when a mixed declaration leaves the builtin with the loader", async () => {
    const entry = 'const vm = require("vm"), a = require("./a.js").value;\n';
    const files = { "a.js": "exports.value = 1;" };
    const value = await entryValue(entry + "module.exports = 10 * a + (vm.isContext({}) ? 4 : 3);", files);
    expect(value).toBe(13);
    // (#10762) Node's own.
    expect(await entryValue(entry + "module.exports = typeof vm.Script;", files)).toBe("function");
  });

  it("reports missing JSON only on edges kept by the static ES graph", () => {
    const files = {
      "a.js": "exports.value = 13;",
      "optional.js": 'require("./unused.json");',
      "optional.mjs": 'import data from "./missing.json" with { type: "json" }; export default data;',
    };
    const first = 'const a = require("./a.js").value;\n';
    const unused = resolveEntry(
      first + 'function never() { require("./optional.js"); return require("./optional.mjs"); } module.exports = a;',
      files,
    );
    expect(unused.failures).toEqual([]);
    expect(unused.program.files).not.toHaveProperty(["./optional.mjs"]);
    for (const prefix of [first, 'function never() { return require("vm"); }\n']) {
      const used = resolveEntry(prefix + 'const b = require("./optional.mjs"); module.exports = b;', files);
      expect(used.failures.map(({ message }) => message)).toEqual([expect.stringContaining("./missing.json")]);
    }
  });

  it.each([
    ['const a = require("./a.js").value;', 'require("./b.mjs").value'],
    ['const { value: a } = require("./a.js");', 'require("./b.mjs").value'],
    ['globalThis.unrelated = 9; const a = require("./a.js").value;', 'require("./b.js")'],
  ] as const)("preserves the static ES snapshot for %s before %s", async (first, second) => {
    const result = await entryValue(`${first} const b = ${second}; module.exports = 10 * a + b;`, {
      "a.js": "exports.value = 1; globalThis.ref = exports;",
      "b.mjs": "globalThis.ref.value = 2; export const value = 3;",
      "b.js": 'require("./b.mjs"); module.exports = 3;',
    });
    expect(result).toBe(13);
  });

  it.each([
    ['module.require("./a.js").value', "", 13],
    ['require("./a.js", globalThis.extra = 1).value', "", 113],
    ["load().value", 'function load() { return require("./a.js"); }', 13],
  ] as const)("keeps a following require after %s", async (first, helper, expected) => {
    const result = await entryValue(
      `const a = ${first};
       const b = require("./b.js");
       ${helper}
       module.exports = 10 * a + b + 100 * (globalThis.extra || 0);`,
      {
        "a.js": "exports.value = globalThis.changed || 1;",
        "b.js": "globalThis.changed = 2; module.exports = 3;",
      },
    );
    expect(result).toBe(expected);
  });

  it("keeps later factories, branch loads and re-exports in place while preserving builtin imports", () => {
    const written = rewriteCjsRequire(
      `const a = read();
       const Stream = require("stream").Stream;
       const run = require("./factory.cjs")(a);
       if (run) require("./side-effect.js");
       module.exports = require("./b.js");
       function read() { return require("./a.js").value; }`,
      { linkMembers: true },
    );
    expect(written).toContain('import { Stream as Stream } from "node:stream";');
    expect(written).toContain('const run = require("./factory.cjs")(a);');
    expect(written).toContain('if (run) require("./side-effect.js");');
    expect(written).toContain('export default require("./b.js");');
  });

  it("still rejects a missing named ES import", async () => {
    const result = await compileEntry(
      "entry.mjs",
      'import { Buffer } from "safer-buffer"; console.log(Buffer);',
      "standalone",
    );
    expect(result.success).toBe(false);
    expect(result.errors.some(({ message }) => message.includes("import of Buffer resolves to no binding"))).toBe(true);
  });

  it("keeps lazy providers for computed reads of the entire buffer module", () => {
    const text = `const b = require("buffer"); const copy = {}; for (const k in b) copy[k] = b[k];`;
    const uses = moduleUsesOf("copy.cjs", text);
    const context = createContext();
    const library = libraryText(SHIPPED_LIBRARY, uses);
    context.require = runInContext(`(${library})`, context)([], "/");
    expect(runInContext(text + "typeof copy.File + ' ' + (copy.File === b.File)", context)).toBe("function true");
    const narrow = new Map([["buffer", new Set(["Buffer"])]]);
    expect(shippedFiles(SHIPPED_LIBRARY, narrow, () => false).files.map(({ id }) => id)).not.toContain("internal/file");
  });
});
