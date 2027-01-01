// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #6479 — the `cjs-rewrite` prepass parsed every source of a multi-file graph.
// It now gates the parse behind a textual pre-filter. (The JS-host-only
// `timer-shim` graph prepass left main with #8147.)
// A false negative would silently skip a rewrite, so these tests assert the
// pre-filtered output is byte-identical to the unfiltered one (`prefilter:
// false` forces the original AST path) for every rewrite shape plus a corpus of
// real compiler sources.

import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { rewriteCjsRequire, rewriteCjsRequireWithMap } from "../src/node/commonjs/cjs-rewrite.js";

/** Every CommonJS shape `rewriteCjsRequireWithMap`'s visitor can act on. */
const CJS_POSITIVES: Record<string, string> = {
  "default import": `const fs = require("fs");\nfs.readFileSync("x");\n`,
  "named destructuring": `const { join, resolve: r } = require("path");\njoin(r("a"), "b");\n`,
  "member access": `const join = require("path").join;\njoin("a");\n`,
  "factory call": `const app = require("express")();\napp.listen(1);\n`,
  "grouped declarators": `const a = require("a"), b = require("b");\na;\nb;\n`,
  "let binding": `let lodash = require("lodash");\nlodash.map([], (x) => x);\n`,
  "var binding": `var util = require("util");\nutil.format("%s", 1);\n`,
  "reassigned let stays cjs": `let x = require("a");\nx = 1;\n`,
  "whitespace before paren": `const fs = require ("fs");\nfs;\n`,
  "module.exports assignment": `function f() {\n  return 1;\n}\nmodule.exports = f;\n`,
  "module.exports = require": `module.exports = require("./inner.js");\n`,
  "module.exports spaced": `const v = 1;\nmodule . exports = v;\n`,
  "exports member": `exports.a = 1;\nexports.b = 2;\n`,
  "exports member spaced": `exports\n  .a = 1;\nexports.b = 2;\n`,
  "umd wrapper": `(function () {\n  module.exports = { v: 1 };\n})();\n`,
  "empty destructuring": `const {} = require("side-effect");\n`,
  "rest pattern bails out": `const { ...rest } = require("a");\nrest;\n`,
  "token inside a string only": `const s = "require(\\"x\\") and module.exports";\ns;\n`,
  "token inside a comment only": `// require("x") / module.exports / exports.y\nexport const k = 1;\n`,
};

describe("#6479 prepass textual pre-filter", () => {
  describe("cjs-rewrite shapes", () => {
    for (const [name, source] of Object.entries(CJS_POSITIVES)) {
      it(`is byte-identical with and without the pre-filter: ${name}`, () => {
        const filtered = rewriteCjsRequireWithMap(source);
        const unfiltered = rewriteCjsRequireWithMap(source, { prefilter: false });
        expect(filtered.source).toBe(unfiltered.source);
        expect(rewriteCjsRequire(source)).toBe(rewriteCjsRequire(source, { prefilter: false }));
      });
    }

    it("still rewrites the canonical require() form", () => {
      expect(rewriteCjsRequire(`const fs = require("fs");\nfs;\n`)).toContain('import fs from "node:fs"');
    });

    it("leaves a source with no CommonJS surface untouched", () => {
      const source = `export const value = 1;\nexport function f(): number {\n  return value;\n}\n`;
      expect(rewriteCjsRequire(source)).toBe(source);
    });
  });

  describe("real compiler sources", () => {
    const corpus: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir)) {
        const p = join(dir, entry);
        if (statSync(p).isDirectory()) walk(p);
        else if (p.endsWith(".ts") && !p.endsWith(".d.ts")) corpus.push(p);
      }
    };
    walk("src");
    // A deterministic spread across the tree rather than the first N files of
    // one directory: ~24 files, mixing pre-filter hits and misses.
    const sampled = corpus.filter((_, i) => i % Math.ceil(corpus.length / 24) === 0);

    it("samples a non-trivial corpus", () => {
      expect(sampled.length).toBeGreaterThanOrEqual(20);
    });

    for (const file of sampled) {
      it(`is byte-identical with and without the pre-filter: ${file}`, () => {
        const source = readFileSync(file, "utf8");
        const filtered = rewriteCjsRequireWithMap(source);
        const unfiltered = rewriteCjsRequireWithMap(source, { prefilter: false });
        expect(filtered.source).toBe(unfiltered.source);
      });
    }
  });
});
