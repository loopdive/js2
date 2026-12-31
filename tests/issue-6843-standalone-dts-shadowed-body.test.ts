// #6843 — fast-glob's compiled CommonJS does `require("./pattern")`, TypeScript resolves that to the sibling
// `pattern.d.ts`, and the program got the declaration file in place of `pattern.js`: each function declared in it
// became an import `env.<name>`. A declaration never becomes an import: without a body the use is an error that names
// it, and with `ir: true` a warning and a call that throws.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { compileProject } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";

async function compileFiles(files: Record<string, string>, ir?: true) {
  const dir = mkdtempSync(join(tmpdir(), "issue-6843-"));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  const { ...result } = await compileProject(join(dir, "main.js"), {
    allowJs: true,
    skipSemanticDiagnostics: true,
    ir,
  });
  return { ...result, messages: result.errors.map(({ severity, message }) => `${severity}: ${message}`) };
}

// fast-glob's / postcss's shape: a typed CommonJS package whose body requires
// sibling modules that ship a `.d.ts` next to their `.js`.
const SHADOWED_BODY_PKG = {
  "node_modules/fakeglob/package.json": JSON.stringify({
    name: "fakeglob",
    main: "./out/index.js",
    types: "./out/index.d.ts",
  }),
  "node_modules/fakeglob/out/index.d.ts": "export declare function isDynamicPattern(p: string): boolean;\n",
  "node_modules/fakeglob/out/index.js":
    "const pattern = require('./pattern');\n" +
    "const Matcher = require('./matcher');\n" +
    "exports.isDynamicPattern = function (p) { return pattern.isDynamicPattern(p); };\n" +
    "exports.matches = function (p, s) { return new Matcher(p).test(s); };\n",
  "node_modules/fakeglob/out/pattern.d.ts": "export declare function isDynamicPattern(p: string): boolean;\n",
  "node_modules/fakeglob/out/pattern.js":
    "function isDynamicPattern(p) { return p.indexOf('*') >= 0; }\n" + "exports.isDynamicPattern = isDynamicPattern;\n",
  "node_modules/fakeglob/out/matcher.d.ts":
    "declare class Matcher {\n  constructor(p: string);\n  get source(): string;\n  test(s: string): boolean;\n}\nexport = Matcher;\n",
  "node_modules/fakeglob/out/matcher.js":
    "class Matcher { constructor(p) { this.p = p; } get source() { return this.p; } test(s) { return s === this.p; } }\n" +
    "module.exports = Matcher;\n",
};

// A package that ships only its declaration face: there is no body to compile.
const DECLARATION_ONLY_PKG = {
  "node_modules/declonly/package.json": JSON.stringify({
    name: "declonly",
    type: "module",
    exports: { types: "./index.d.ts", default: "./index.js" },
  }),
  "node_modules/declonly/index.d.ts": "export declare function isDynamicPattern(p: string): boolean;\n",
};

const main = (specifier: string) => `
import { isDynamicPattern } from '${specifier}';
export function f(x) { return isDynamicPattern(x) ? 1 : 0; }
export function guarded(x) { try { return f(x); } catch (e) { return 7; } }
`;
const DECLARED = { ...DECLARATION_ONLY_PKG, "main.js": main("declonly") };

describe("#6843 — a package's declaration file never becomes an import of the module", () => {
  it("runs the body next to its declaration", async () => {
    const result = await compileFiles({
      ...SHADOWED_BODY_PKG,
      "main.js": `import { isDynamicPattern, matches } from "fakeglob";
        export const pattern = (x) => (isDynamicPattern(x) ? 1 : 0);
        export const matched = (p, x) => (matches(p, x) ? 1 : 0);`,
    });
    expect(result.messages).toEqual([]);
    const module = await WebAssembly.compile(result.binary);
    expect(WebAssembly.Module.imports(module)).toEqual([]);
    const api = wrapCompiledExports(result, await WebAssembly.instantiate(module, {}));
    expect([api.pattern!("a*"), api.pattern!("a"), api.matched!("a", "a"), api.matched!("a", "b")]).toEqual([
      1, 0, 1, 0,
    ]);
  });

  it("names a function that has only a declaration", async () => {
    const { success, messages } = await compileFiles(DECLARED);
    expect(success).toBe(false);
    expect(messages).toEqual([expect.stringContaining("error: js2 does not support 'isDynamicPattern' yet.")]);
  });

  it("names a package that is not there", async () => {
    const { success, messages } = await compileFiles({ "main.js": main("missing-pkg-6843") });
    expect(success).toBe(false);
    expect(messages).toEqual([
      expect.stringContaining("error: js2 does not support the module 'missing-pkg-6843' yet."),
    ]);
  });

  it("throws in place of the missing function with `ir: true`", async () => {
    const result = await compileFiles(DECLARED, true);
    expect(result.messages).toEqual([expect.stringMatching(/^warning: .*isDynamicPattern/)]);
    const module = await WebAssembly.compile(result.binary);
    expect(WebAssembly.Module.imports(module)).toEqual([]);
    const api = wrapCompiledExports(result, await WebAssembly.instantiate(module, {}));
    expect(api.guarded!("a*")).toBe(7);
  });
});
