// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9929) A syntax error in an imported JavaScript file stops the compile, and names the file and the line. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { detectEarlyErrors } from "../src/compiler/early-errors/index.js";
import { compileMulti, compileProject } from "../src/index.js";
import { ts } from "../src/ts-api.js";

const SLOW = 60_000;

/** Each has its error on line 2. */
const BROKEN: Readonly<Record<string, string>> = {
  "a missing expression": "\nexport const f = ;",
  "a missing brace": "export function f() {\n  return 1;",
  "a name declared twice": "export const f = () => 1;\nlet a; let a;",
  "a declaration twice in a function that is never called": "export const f = () => 1;\nfunction g() { let a; let a; }",
  "an assignment to a number": "export const f = () => 1;\n1 = 2;",
  "a break outside of a loop": "\nexport function f() { break; }",
  "a type annotation": "\nexport function f(a: number) { return 1; }",
  "a return outside of a function": "export const f = () => 1;\nreturn;",
};

async function onDisk<T>(files: Readonly<Record<string, string>>, use: (directory: string) => Promise<T>): Promise<T> {
  const directory = mkdtempSync(join(tmpdir(), "issue-9929-"));
  try {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(join(directory, name, ".."), { recursive: true });
      writeFileSync(join(directory, name), text);
    }
    return await use(directory);
  } finally {
    rmSync(directory, { recursive: true });
  }
}

describe("#9929 — syntax errors of imported JavaScript", () => {
  it.each(Object.entries(BROKEN))(
    "%s",
    async (_, text) => {
      for (const [main, dep] of [
        ["./main.js", "./dep.js"],
        ["./main.ts", "./dep.mjs"],
      ] as const) {
        const files = { [main]: `import { f } from "${dep}"; export const run = () => f();`, [dep]: text };
        const { success, binary, errors } = await compileMulti(files, main, { allowJs: true, ir: true });
        expect(success).toBe(false);
        expect(binary).toHaveLength(0);
        const [first] = errors.filter(({ severity }) => severity === "error");
        expect([first?.file, first?.line]).toEqual([dep, 2]);
        expect(new Set(errors.map(({ file }) => file))).toEqual(new Set([dep]));
      }
    },
    SLOW,
  );

  it(
    "in a package of a project on disk",
    () =>
      onDisk(
        {
          "main.js": 'import { f } from "dep"; export const run = () => f();',
          "node_modules/dep/package.json": '{ "name": "dep", "type": "module", "main": "index.js" }',
          "node_modules/dep/index.js": BROKEN["a missing expression"]!,
        },
        async (directory) => {
          const { success, errors } = await compileProject(join(directory, "main.js"), { allowJs: true, ir: true });
          expect(success).toBe(false);
          expect(errors.some(({ file, line }) => file?.endsWith("dep/index.js") && line === 2)).toBe(true);
        },
      ),
    SLOW,
  );

  it.each(["dep.js", "dep.cjs"])(
    "a required CommonJS file may return at its top level: %s",
    (dep) =>
      onDisk(
        {
          "main.js": `const { f } = require("./${dep}");\nmodule.exports.run = function () { return f(); };`,
          [dep]: "exports.f = function () { return 7; };\nif (exports.f() === 7) return;\nexports.f = null;",
        },
        async (directory) => {
          const { success, errors } = await compileProject(join(directory, "main.js"), { allowJs: true, ir: true });
          expect(errors.filter(({ severity }) => severity === "error")).toEqual([]);
          expect(success).toBe(true);
        },
      ),
    SLOW,
  );

  it("a TypeScript file may not", async () => {
    const files = { "./main.ts": 'import "./dep.ts"; export const run = () => 1;', "./dep.ts": "let a = 1;\nreturn;" };
    const { success, errors } = await compileMulti(files, "./main.ts", { ir: true });
    expect(success).toBe(false);
    expect(errors).toContainEqual(expect.objectContaining({ file: "./dep.ts", line: 2, severity: "error" }));
  });

  it.each([
    "async function f(a, n, x) { a ? n = await x : 1; }",
    "async function f(a, x) { switch (a) { case await x: } }",
    "function* f(a, n, x) { a ? n = yield x : 1; }",
    "function* f(a) { switch (a) { case yield: } }",
  ])("a colon after await or yield makes no label: %s", (text) => {
    const file = ts.createSourceFile("a.js", text, ts.ScriptTarget.ESNext, true);
    expect(detectEarlyErrors(file)).toEqual([]);
  });

  it.each(["async function f() { await: 1; }", "function* f() { yield: 1; }"])(
    "a label is still refused: %s",
    (text) => {
      const file = ts.createSourceFile("a.js", text, ts.ScriptTarget.ESNext, true);
      expect(detectEarlyErrors(file)).not.toEqual([]);
    },
  );
});
