// Tests for #1096 — environment adapter isolation.
//
// The point of this issue is that core compiler modules
// (`src/checker/index.ts`, `src/resolve.ts`) must:
//   1. not probe `typeof window` / `typeof process` / `typeof global` directly
//   2. not use top-level `await`
//   3. accept their environment dependencies through `src/env.ts`
//
// This file asserts those properties as a regression guard.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve as pathResolve } from "node:path";
import { getDefaultEnvironment } from "../src/env.js";
import { ts } from "../src/ts-api.js";
import { analyzeSource } from "../src/checker/index.js";
import { ModuleResolver, getBarePackageName } from "../src/resolve.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = pathResolve(__dirname, "..");

function readSrc(relPath: string): string {
  return readFileSync(pathResolve(REPO_ROOT, relPath), "utf-8");
}

describe("#1096 — environment adapter isolation", () => {
  describe("source-level guards (no probing or TLA in core modules)", () => {
    it("src/checker/index.ts does not probe window/process/global", () => {
      const src = readSrc("src/checker/index.ts");
      // Strip comments before checking, since the comment line says
      // "no longer probes `typeof window`...".
      const stripped = src
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .split("\n")
        .map((line) => line.replace(/\/\/.*$/, ""))
        .join("\n");
      expect(stripped).not.toMatch(/typeof\s+window\b/);
      expect(stripped).not.toMatch(/typeof\s+process\b/);
      expect(stripped).not.toMatch(/typeof\s+global\b/);
    });

    it("src/resolve.ts does not probe window/process/global", () => {
      const src = readSrc("src/resolve.ts");
      const stripped = src
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .split("\n")
        .map((line) => line.replace(/\/\/.*$/, ""))
        .join("\n");
      expect(stripped).not.toMatch(/typeof\s+window\b/);
      expect(stripped).not.toMatch(/typeof\s+process\b/);
      expect(stripped).not.toMatch(/typeof\s+global\b/);
    });

    it("src/checker/index.ts has no top-level await", () => {
      const src = readSrc("src/checker/index.ts");
      // A top-level `await` lives at column 0 (or only-whitespace before it)
      // outside any function. We approximate by looking for `await` not
      // preceded by `async ` on a line and where the preceding lines don't
      // open an async function. Strip comments first.
      const stripped = src
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .split("\n")
        .map((line) => line.replace(/\/\/.*$/, ""))
        .join("\n");
      // Heuristic: `^\s*(?:const|let|var|return|throw|;)?\s*await\b` at the
      // start of a line that's not inside an async function is a top-level
      // await. Easier check: the project's module-evaluation path no longer
      // uses `await` at the start of a non-indented statement.
      const hasTopLevelAwait = /^[ \t]*(?:const\s+\w+\s*=\s*|let\s+\w+\s*=\s*|var\s+\w+\s*=\s*)?await\b/m.test(
        stripped,
      );
      expect(hasTopLevelAwait).toBe(false);
    });

    it("src/resolve.ts has no top-level await", () => {
      const src = readSrc("src/resolve.ts");
      const stripped = src
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .split("\n")
        .map((line) => line.replace(/\/\/.*$/, ""))
        .join("\n");
      const hasTopLevelAwait = /^[ \t]*(?:const\s+\w+\s*=\s*|let\s+\w+\s*=\s*|var\s+\w+\s*=\s*)?await\b/m.test(
        stripped,
      );
      expect(hasTopLevelAwait).toBe(false);
    });

    it("uses the adapter for filesystem access and bundled declarations in the checker", () => {
      const checker = readSrc("src/checker/index.ts");
      const libraries = readSrc("src/checker/library-text.ts");
      const resolve = readSrc("src/resolve.ts");
      const files = readSrc("src/resolve/project-files.ts");
      // #10033 removed the checker's filesystem lookup of TypeScript's declarations.
      expect(checker).toMatch(/from\s+["']\.\/library-text\.js["']/);
      expect(libraries).toMatch(/from\s+["']\.\.\/frontend\/typescript-syntax\/library\.js["']/);
      expect(resolve).toMatch(/from\s+["']\.\/env\.js["']/);
      expect(files).toMatch(/from\s+["']\.\.\/env\.js["']/);
      const direct: string[] = [];
      function visit(node: ts.Node): void {
        // Type queries like typeof import("node:fs") describe the injected adapter.
        const imported =
          ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly
            ? node.moduleSpecifier
            : ts.isCallExpression(node) &&
                (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
                  (ts.isIdentifier(node.expression) && node.expression.text === "require"))
              ? node.arguments[0]
              : undefined;
        if (imported && ts.isStringLiteral(imported) && /^(node:)?fs(\/promises)?$/.test(imported.text))
          direct.push(node.getText());
        ts.forEachChild(node, visit);
      }
      for (const source of [checker, libraries, resolve, files])
        visit(ts.createSourceFile("module.ts", source, ts.ScriptTarget.Latest, true));
      expect(direct).toEqual([]);
    });
  });

  describe("Environment factory", () => {
    it("returns a populated Environment in Node", () => {
      const env = getDefaultEnvironment();
      expect(env).not.toBeNull();
      expect(env.fs).not.toBeNull();
      expect(env.path).not.toBeNull();
      expect(env.url).not.toBeNull();
      expect(env.module).not.toBeNull();
    });

    it("caches the result across calls", () => {
      const a = getDefaultEnvironment();
      const b = getDefaultEnvironment();
      expect(a).toBe(b);
    });
  });

  describe("compiler can be imported and used synchronously", () => {
    it("analyzeSource runs without async initialization", () => {
      // The act of importing analyzeSource at the top of this file already
      // proves there's no top-level await blocking — but call it once to be
      // sure runtime behavior is intact.
      const ast = analyzeSource("export const x: number = 1 + 2;", "input.ts");
      expect(ast.diagnostics).toHaveLength(0);
      expect(ast.sourceFile.fileName).toBe("input.ts");
    });

    it("ModuleResolver constructs without async initialization", () => {
      const resolver = new ModuleResolver(REPO_ROOT);
      expect(resolver).toBeInstanceOf(ModuleResolver);
      // Bare-package extraction is pure and doesn't touch the environment.
      expect(getBarePackageName("@scope/pkg/sub")).toBe("@scope/pkg");
      expect(getBarePackageName("./relative")).toBeNull();
    });
  });
});
