// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #1279: Static `require()` analysis — top-level `const X = require('Y')` and
// `const { ... } = require('Y')` are rewritten to ESM imports before module
// resolution, letting the existing import pipeline link them correctly.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import { compileProject } from "../src/index.js";
import { rewriteCjsRequire } from "../src/node/commonjs/cjs-rewrite.js";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";
import { projectExports } from "./helpers/on-disk.js";

describe("issue-1279: CJS require() static module graph", () => {
  describe("rewriteCjsRequire", () => {
    it("rewrites `const X = require('Y')` to `import X from 'Y'`", () => {
      const out = rewriteCjsRequire(`const path = require("node:path");`);
      expect(out).toContain(`import path from "node:path";`);
      expect(out).not.toContain("require(");
    });

    it("rewrites `require('Y').member` to a named import", () => {
      const out = rewriteCjsRequire(`var Stream = require("stream").Stream;`);
      expect(out).toBe(`import { Stream as Stream } from "node:stream";`);
    });

    it("surfaces an `exports.member` CommonJS leaf as its default export", () => {
      const out = rewriteCjsRequire(`exports.lookup = function lookup() {};`);
      expect(out).toContain(`const exports = __cjs_default_export;`);
      expect(out).toContain(`exports.lookup = function lookup() {};`);
      expect(out).toContain(`export { __cjs_default_export as default };`);
    });

    it("links and preserves an immediately invoked CommonJS factory", () => {
      const out = rewriteCjsRequire(`var hasSymbols = require("has-symbols")();`);
      expect(out).toMatch(/import __cjs_require_hasSymbols_\d+ from "has-symbols";/);
      expect(out).toMatch(/var hasSymbols = __cjs_require_hasSymbols_\d+\(\);/);
      expect(out).not.toContain("require(");
    });

    it("rewrites a single callable module.exports assignment directly", () => {
      const out = rewriteCjsRequire(`module.exports = function factory() { return 7; };`);
      expect(out).toBe(`export default function factory() { return 7; };`);
      expect(out).not.toContain("__cjs_default_export");
    });

    it("links a single module.exports require as a static default re-export", () => {
      const out = rewriteCjsRequire(`module.exports = require("./db.json");`);
      expect(out).toMatch(/import __cjs_default_export_value_\d+ from "\.\/db\.json";/);
      expect(out).toMatch(/export default __cjs_default_export_value_\d+;/);
      expect(out).not.toContain("require(");
    });

    it("links a distinct-name default import through a JSON forwarding module", async () => {
      const root = mkdtempSync(join(tmpdir(), "js2-cjs-json-forward-"));
      try {
        mkdirSync(join(root, "data"));
        writeFileSync(
          join(root, "data", "db.json"),
          JSON.stringify({ "application/x-loopdive": { extensions: ["loop"] } }),
        );
        writeFileSync(join(root, "data", "forward.js"), `module.exports = require("./db.json");`);
        const entry = join(root, "entry.js");
        writeFileSync(
          entry,
          `
            var catalog = require("./data/forward.js");
            export function read() {
              return catalog["application/x-loopdive"].extensions[0] === "loop" ? 1 : 0;
            }
          `,
        );

        const result = await compileProject(entry, {
          allowJs: true,
          skipSemanticDiagnostics: true,
          deferTopLevelInit: true,
          target: "standalone",
        });
        expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
        const { instance } = await WebAssembly.instantiate(result.binary, {});
        (instance.exports as Record<string, Function>).__module_init?.();
        expect((instance.exports as Record<string, Function>).read()).toBe(1);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    it("rewrites `const { a } = require('Y')` to `import { a } from 'Y'`", () => {
      const out = rewriteCjsRequire(`const { join } = require("node:path");`);
      expect(out).toContain(`import { join } from "node:path";`);
      expect(out).not.toContain("require(");
    });

    it("preserves alias bindings: `const { a: b } = require('Y')` → `import { a as b } from 'Y'`", () => {
      const out = rewriteCjsRequire(`const { join: j, resolve: r } = require("node:path");`);
      expect(out).toContain(`import { join as j, resolve as r } from "node:path";`);
    });

    it("handles relative specifiers", () => {
      const out = rewriteCjsRequire(`const x = require("./x");`);
      expect(out).toContain(`import x from "./x";`);
    });

    it("rewrites unmodified `let`/`var` require bindings and preserves reassigned bindings", () => {
      const letResult = rewriteCjsRequire(`let y = require("y");`);
      expect(letResult).toBe(`import y from "y";`);
      const varResult = rewriteCjsRequire(`var y = require("y");`);
      expect(varResult).toBe(`import y from "y";`);
      expect(letResult).not.toContain("require(");
      expect(varResult).not.toContain("require(");
      const reassigned = `var y = require("y");\ny = replacement;`;
      expect(rewriteCjsRequire(reassigned)).toBe(reassigned);
    });

    it("preserves rest patterns and default initializers (not expressible as ESM imports)", () => {
      expect(rewriteCjsRequire(`const { ...rest } = require("z");`)).toContain(`require("z")`);
      expect(rewriteCjsRequire(`const { a = 1 } = require("z");`)).toContain(`require("z")`);
    });

    it("preserves nested (non-top-level) require()", () => {
      const src = `function f() { const x = require("x"); return x; }`;
      expect(rewriteCjsRequire(src)).toBe(src);
    });

    it("preserves dynamic specifiers (non-string-literal arguments)", () => {
      const src = `const x = require(dynamicSpec);`;
      expect(rewriteCjsRequire(src)).toBe(src);
    });

    it("rewrites an all-static multi-declaration into ordered imports", () => {
      const src = `const a = require("a"), b = require("b");`;
      expect(rewriteCjsRequire(src)).toBe(`import a from "a";\nimport b from "b";`);
    });

    it("preserves a mixed multi-declaration atomically", () => {
      const src = `const a = require("a"), b = makeB();`;
      expect(rewriteCjsRequire(src)).toBe(src);
    });

    it("returns source unchanged when no `require(` token is present", () => {
      const src = `export const x = 1;\nexport function f() { return x; }`;
      expect(rewriteCjsRequire(src)).toBe(src);
    });

    it("returns source unchanged when `require(` is only inside strings/comments", () => {
      const src = `// const x = require("x");\nexport const x = 1;`;
      // Cheap pre-check (`includes("require(")`) trips, but the AST walk finds nothing.
      expect(rewriteCjsRequire(src)).toBe(src);
    });
  });

  describe("default exports", () => {
    itAnswersAsNode([
      [
        "an identifier's value before a later mutation",
        {
          "./entry.js": `import value from "./value.js"; export function read() { return value; }`,
          "./value.js": `let current = 1; export default current; current = 2;`,
        },
        { read: [] },
      ],
      [
        "functions of one name through two forwarding modules",
        {
          "./entry.js": `
            import left from "./left.js";
            import right from "./right.js";
            export function read() { return left() * 10 + right(); }
          `,
          "./left.js": `import value from "./left-leaf.js"; export default value;`,
          "./right.js": `import value from "./right-leaf.js"; export default value;`,
          "./left-leaf.js": `export default function source() { return 1; }`,
          "./right-leaf.js": `export default function source() { return 2; }`,
        },
        { read: [] },
      ],
      [
        "a forwarded function beside a replaced one of its name",
        {
          "./entry.js": `
            import "./reassigned.js";
            import value from "./forward.js";
            export function read() { return value(); }
          `,
          "./forward.js": `import value from "./leaf.js"; export default value;`,
          "./leaf.js": `export default function source() { return 1; }`,
          "./reassigned.js": `
            export function source() { return 2; }
            source = function replacement() { return 9; };
          `,
        },
        { read: [] },
      ],
      [
        "a constructor before its replacement",
        {
          "./entry.js": `import Current from "./value.js"; export function read() { return new Current().value; }`,
          "./value.js": `
            function First() { this.value = 1; }
            function Second() { this.value = 2; }
            let Current = First;
            export default Current;
            Current = Second;
          `,
        },
        { read: [] },
      ],
      [
        "a global name that another module exports",
        {
          "./entry.js": `
            import "./other.js";
            import value from "./value.js";
            export function read() { return value; }
          `,
          "./other.js": `export const Infinity = 5;`,
          "./value.js": `export default Infinity;`,
        },
        { read: [] },
      ],
    ]);
  });

  describe("strict code", () => {
    itAnswersAsNode([
      [
        "arguments.callee throws",
        `var value = (function () {
  try {
    arguments.callee;
    return 1;
  } catch (error) {
    return error instanceof TypeError ? 2 : 3;
  }
}());
export function read() { return value; }`,
        { read: [] },
      ],
    ]);
  });

  describe("CommonJS files of a project", () => {
    it("links `const { X } = require('./x')` between TypeScript files", async () => {
      const { g } = await projectExports({
        "entry.ts": `
const { X, Y: other } = require("./x");
export function g(): number { return X() + other(); }`,
        "x.ts": `export function X(): number { return 42; } export function Y(): number { return 1; }`,
      });
      expect(g()).toBe(43);
    });

    it("links a function that replaces module.exports", async () => {
      const { read } = await projectExports({
        "entry.js": `import factory from "./factory.js"; export function read() { return factory(); }`,
        "factory.js": `module.exports = function factory() { return 7; };`,
      });
      expect(read()).toBe(7);
    });

    it("keeps the receiver of a required function that .call calls", async () => {
      const { read } = await projectExports({
        "entry.js": `import result from "./hasown.js"; export function read() { return result; }`,
        "hasown.js": `
          "use strict";
          var call = Function.prototype.call;
          var bind = require("./bind");
          module.exports = bind.call(call, Object.prototype.hasOwnProperty);
        `,
        "bind.js": `
          "use strict";
          module.exports = function bind(value) {
            return this === Function.prototype.call && value === Object.prototype.hasOwnProperty ? 1 : 0;
          };
        `,
      });
      expect(read()).toBe(1);
    });

    it("keeps Function.prototype.bind before a required implementation", async () => {
      const { read } = await projectExports({
        "entry.js": `
          import bind from "./bind.js";
          export function read() {
            var hasOwn = bind.call(Function.prototype.call, Object.prototype.hasOwnProperty);
            return hasOwn({ value: 1 }, "value") ? 1 : 0;
          }
        `,
        "bind.js": `
          "use strict";
          var implementation = require("./implementation");
          module.exports = Function.prototype.bind || implementation;
        `,
        "implementation.js": `"use strict"; module.exports = function implementation() { return 0; };`,
      });
      expect(read()).toBe(1);
    });

    it("links import and require in one file", async () => {
      const { g } = await projectExports({
        "entry.ts": `
import { A } from "./a";
const { B } = require("./b");
export function g(): number { return A() + B(); }`,
        "a.ts": `export function A(): number { return 10; }`,
        "b.ts": `export function B(): number { return 20; }`,
      });
      expect(g()).toBe(30);
    });
  });

  it("leaves a source without any `require` as it is", () => {
    const src = `
export function add(a: number, b: number): number { return a + b; }
export const PI = 3.14159;
`;
    expect(rewriteCjsRequire(src)).toBe(src);
  });
});
