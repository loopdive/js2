// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#1791) `node:path` runs inside the module: pure string work, so one library serves both targets without a host
// import. The program holds what Node answers to each call, and says which one it answers otherwise.
import path from "node:path";
import { describe, expect, it } from "vitest";
import { compileApart } from "./helpers/child-compile.js";
import { runWasiModule } from "./helpers/wasi-command.js";

const CALLS = [
  `path.join("/a", "b", "../c")`,
  `path.join("foo", ".", "bar")`,
  `path.join("/", "foo")`,
  `path.join("a", "")`,
  `path.basename("/foo/bar.ts", ".ts")`,
  `path.basename("/foo/bar.ts")`,
  `path.dirname("/foo/bar.ts")`,
  `path.dirname("foo")`,
  `path.dirname("/foo")`,
  `path.extname("/foo/bar.ts")`,
  `path.extname("index")`,
  `path.extname(".gitignore")`,
  `path.extname("a.b.c")`,
  `path.resolve("/a", "b")`,
  `path.sep`,
  `path.isAbsolute("/x")`,
  `path.isAbsolute("x")`,
  `path.normalize("/a/./b/../c")`,
  `path.relative("/a/b/c", "/a/b/d")`,
  `path.relative("/a/b", "/a/b/c/d")`,
];

const inNode = (call: string): unknown => new Function("path", `return ${call}`)(path);

/** Its `test` answers 0, or the number of the first call that answers something else than in Node. */
const PROGRAM = `
  import path from "node:path";
  import { join, basename, dirname, extname, resolve, isAbsolute, normalize } from "node:path";
  export function test(): number {
    ${CALLS.map((call, index) => `if (${call} !== ${JSON.stringify(inNode(call))}) return ${index + 1};`).join("\n    ")}
    if (join("/a", "b") !== path.join("/a", "b") || basename("/a/b.c", ".c") !== "b") return 100;
    if (dirname("/a/b") !== "/a" || extname("b.c") !== ".c" || resolve("/a", "b") !== "/a/b") return 101;
    if (!isAbsolute("/x") || normalize("a/b/../c") !== "a/c") return 102;
    return 0;
  }`;

/** The number of a call, or its text where it has one. */
const named = (failed: unknown) => CALLS[Number(failed) - 1] ?? failed;

describe("#1791 node:path answers as in Node", () => {
  it.each(["standalone", "wasi"] as const)(
    "on %s, by the default import and by names",
    async (target) => {
      const result = await compileApart(PROGRAM, { target, prefer: "quick-build" });
      expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
      if (target === "wasi") {
        await runWasiModule(result.binary, { use: ({ test }) => expect(named(test!())).toBe(0) });
        return;
      }
      const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
      expect(named((instance.exports.test as () => number)())).toBe(0);
    },
    400_000,
  );
});
