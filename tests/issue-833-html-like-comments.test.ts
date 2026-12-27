// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { resolve } from "node:path";
import { normalizeScriptHtmlLikeComments } from "../src/compiler/html-like-comments.js";
import { compile } from "../src/index.js";
import {
  compile as compilePrepared,
  requiredPreparedEmission,
  requiredPreparedFrontendFailure,
} from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { preparedScriptOptions } from "./helpers/prepared-script-run.js";
import { scriptLines } from "./helpers/script-lines.js";
import { runTest262File } from "./test262-runner.js";

describe("Prepared standalone Script HTML comments", () => {
  const options = preparedScriptOptions("test.js", {
    deferTopLevelInit: true,
    skipSemanticDiagnostics: true,
    scriptGoal: true,
  });

  it("accepts a Script comment containing a non-BMP character and preserves string literals", async () => {
    const source =
      'function f() {\u2028  <!-- 😀 trailing "quote\u2028  return "😀<!-->";\u2028}\nif (f() !== "😀<!-->") throw 1;';
    const result = await compilePrepared(source, options, undefined, "refuse");
    expect(result.errors).toEqual([]);
    expect(requiredPreparedEmission(result)).toBeDefined();
    const { instance } = instantiatePreparedArtifact(result);
    expect(() => (instance.exports.__module_init as () => void)()).not.toThrow();
  });

  it("retains the original source and location for a syntax error after a comment", async () => {
    const source = "<!-- 😀 ignored text\r\nvar = 1;";
    const refusal = requiredPreparedFrontendFailure(await compilePrepared(source, options));
    expect(refusal?.phase).toBe("syntax");
    expect(refusal?.sources).toEqual([{ file: "test.js", text: source }]);
    expect(refusal?.diagnostics).toContainEqual(expect.objectContaining({ line: 2, column: 5 }));
  });

  it("keeps the Module-goal syntax error", async () => {
    const source = "<!-- module syntax error\nexport {};";
    const result = await compilePrepared(source, { ...options, scriptGoal: false, inferModuleStrictArguments: true });
    expect(requiredPreparedFrontendFailure(result)?.phase).toBe("syntax");
  });
});

const TEST262_HTML_COMMENT_CASES = [
  "multi-line-html-close.js",
  "single-line-html-close.js",
  "single-line-html-open.js",
  "single-line-html-close-first-line-1.js",
  "single-line-html-close-first-line-2.js",
  "single-line-html-close-first-line-3.js",
  "single-line-html-close-unicode-separators.js",
] as const;

describe("#833 — Annex B HTML-like comments", () => {
  it("masks Script-goal open and close comments without moving source positions", () => {
    const source = [
      "--> first-line close",
      "  /* prefix */ --> close",
      "value = 1; <!-- open",
      "value\u2028--> unicode close",
      "/* multi",
      "line */--> close after multiline comment",
    ].join("\n");
    const normalized = normalizeScriptHtmlLikeComments(source);

    expect(normalized).toHaveLength(source.length);
    expect([...normalized.matchAll(/[\n\r\u2028\u2029]/gu)].map((match) => match.index)).toEqual(
      [...source.matchAll(/[\n\r\u2028\u2029]/gu)].map((match) => match.index),
    );
    expect(normalized).not.toContain("first-line close");
    expect(normalized).not.toContain("open");
    expect(normalized).not.toContain("unicode close");
    expect(normalized).toContain("/* prefix */");
    expect(normalized).toContain("/* multi\nline */");
  });

  it("leaves marker text in literals and ordinary comments untouched", () => {
    const source = [
      `const string = "<!-- -->";`,
      "const regexp = /<!--|-->/;",
      "const template = `<!-- ${1 + 2} -->`;",
      "// <!-- -->",
      "/* <!-- --> */",
    ].join("\n");
    expect(normalizeScriptHtmlLikeComments(source)).toBe(source);
  });

  it("does not accept an HTML close marker after code on the same line", () => {
    const source = ";--> not a comment";
    expect(normalizeScriptHtmlLikeComments(source)).toBe(source);
  });

  // #8896 gap: `compile()` refuses `<!--` and `-->` in a script; only the test262 entry reads them as comments.
  it.fails("are comments in a script", async () => {
    const source = `function probe() {
          let counter = 0;
          <!-- ignored open comment
          counter += 1;
          /* prefix */ --> ignored close comment
          counter += 2;
          return counter;
        }
        LOG(probe());`;
    expect(await scriptLines(source)).toEqual(["3"]);
  });

  it("keeps HTML close comments invalid in Module goal", async () => {
    const source = "export {};\n--> module comment";
    const result = await compile(source, {
      fileName: "issue-833-module.js",
      allowJs: true,
    });
    expect(result.success).toBe(false);
    expect(result.errors.some((error) => error.severity === "error")).toBe(true);
    expect(normalizeScriptHtmlLikeComments(source)).not.toBe(source);
  });

  it("passes the seven Test262 cases", async () => {
    for (const file of TEST262_HTML_COMMENT_CASES) {
      const result = await runTest262File(
        resolve("test262/test/annexB/language/comments", file),
        "annexB/language",
        30_000,
        "standalone",
      );
      expect(result.status, `${file}: ${result.error ?? result.reason ?? "unknown failure"}`).toBe("pass");
    }
  }, 120_000);
});
