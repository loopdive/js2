// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, runInContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { compileProject } from "../src/index.js";
import { libraryText, shippedFiles } from "../src/node-library/library-text.js";
import { moduleUsesOf } from "../src/node-library/outline.js";
import { SHIPPED_LIBRARY } from "../src/node-library/shipped-library.js";
import { printedBy } from "./helpers/prepared-stdout.js";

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
