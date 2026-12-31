// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { compileProject, keyedProjectGraph } from "../src/index.js";

describe("#9953 same-named project files", () => {
  it.each(["standalone", "linear"] as const)("keeps three modules and their relative edges on %s", async (target) => {
    const directory = mkdtempSync(join(tmpdir(), "js2-9953-"));
    try {
      const files = {
        "value.ts": `export const n = 40;`,
        "a/value.ts": `import { n } from "../value.ts"; export function one() { return n + 1; }`,
        "a/b/value.ts": `import { one } from "../value.ts"; import { n } from "../../value.ts";
          export function answer(): number { return one() * 100 + n; }`,
      };
      for (const [file, text] of Object.entries(files)) {
        const path = join(directory, file);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, text);
      }
      const result = await compileProject(join(directory, "a/b/value.ts"), { ir: true, target });
      expect(result.errors).toEqual([]);
      expect(result.success).toBe(true);
      const { instance } = await WebAssembly.instantiate(result.binary, {});
      expect((instance.exports.answer as () => number)()).toBe(4140);
    } finally {
      rmSync(directory, { recursive: true });
    }
  });

  it("keeps the existing keys when a parent import has a distinct name", () => {
    const root = join(tmpdir(), "project", "test");
    const entry = join(root, "main.ts");
    const other = join(root, "../other.ts");
    const graph = keyedProjectGraph(
      new Map([
        [entry, "entry"],
        [other, "other"],
      ]),
      root,
      {
        canonicalize: (path) => path,
        getResolvedImports: (path) => (path === entry ? new Map([["../other.ts", other]]) : new Map()),
      },
    );
    expect(graph.files).toEqual({ "./main.ts": "entry", "../other.ts": "other" });
    expect(graph.projectResolutions).toEqual({ "./main.ts": { "../other.ts": "../other.ts" } });
  });
});
