// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10211 — how the runner of TypeScript's compiler cases reads a case: its variations and the release's results. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import ts from "typescript";
import { afterAll, expect, it } from "vitest";

import { typescriptCases } from "./dogfood/typescript-cases/cases.mjs";

const root = mkdtempSync(join(tmpdir(), "issue-10211-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function write(file: string, text: string | Buffer): void {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
}
const CASES = {
  "plain.ts": "let a = 1;",
  "one.ts": "// @target: es5\nlet a = 1;",
  "two.ts": "// @target: es5, es2015\n// @strict: true, false\nlet a = 1;",
  "same.ts": "// @target: es6, es2015, es5\nlet a = 1;",
  "without.ts": "// @jsx: *, -react\nlet a = 1;",
  "linked.ts": "// @link: /a -> /b\nlet a = 1;",
};
for (const [name, text] of Object.entries(CASES)) write(`tests/cases/compiler/${name}`, text);
write("tests/cases/conformance/es6/deep.tsx", "let a = 1;");
write("tests/cases/conformance/es6/readme.md", "");
write("tests/baselines/reference/two(strict=true,target=es5).js", Buffer.from("\ufefflet a;", "utf16le"));
write("tests/baselines/reference/plain.types", "a : number");

const cases = typescriptCases(ts, root);
const runs = (name: string) => cases.read(`tests/cases/compiler/${name}`).runs;

it("finds the cases of both folders", () => {
  expect(cases.files).toEqual([
    ...Object.keys(CASES)
      .sort()
      .map((name) => `tests/cases/compiler/${name}`),
    "tests/cases/conformance/es6/deep.tsx",
  ]);
});

it("runs a case once for each combination of listed values", () => {
  expect(runs("plain.ts")).toEqual([{}]);
  expect(runs("one.ts")).toEqual([{}]);
  expect(runs("two.ts")).toHaveLength(4);
  expect(runs("two.ts")).toContainEqual({ target: "es2015", strict: "false" });
  // es6 and es2015 are one value.
  expect(runs("same.ts")).toEqual([{ target: "es6" }, { target: "es5" }]);
  expect(runs("without.ts").map(({ jsx }: { jsx: string }) => jsx)).toEqual([
    "preserve",
    "react-native",
    "react-jsx",
    "react-jsxdev",
  ]);
  expect(runs("linked.ts")).toEqual([]);
});

it("reads the release's results of a run", () => {
  const two = cases.baselines("tests/cases/compiler/two.ts", { target: "es5", strict: "true" });
  expect(two).toEqual({ errors: "", js: "let a;", types: "", symbols: "" });
  expect(cases.baselines("tests/cases/compiler/plain.ts", {}).types).toBe("a : number");
});
