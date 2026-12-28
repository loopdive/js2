// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8914) The JSR package carries no whitespace or comments that Vite left in. */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

it("prepare-jsr-dist strips whitespace and comments and keeps names", () => {
  const root = mkdtempSync(join(tmpdir(), "issue-8914-"));
  try {
    mkdirSync(join(root, "dist"));
    const entries = ["index", "runtime", "optimize"];
    for (const entry of entries) {
      writeFileSync(
        join(root, "dist", `${entry}.js`),
        `// a comment\nfunction longName(first, second) {\n    return first + second;\n}\nexport { longName };\n`,
      );
      writeFileSync(
        join(root, "dist", `${entry}.d.ts`),
        "export declare function longName(a: number, b: number): number;\n",
      );
    }
    const exports = Object.fromEntries(entries.map((entry) => [entry, `./dist/${entry}.js`]));
    writeFileSync(join(root, "jsr.json"), JSON.stringify({ exports }));
    execFileSync(process.execPath, [resolve("scripts/prepare-jsr-dist.mjs")], { cwd: root, stdio: "pipe" });
    expect(readFileSync(join(root, "dist", "index.js"), "utf8")).toBe(
      `/* @ts-self-types="./index.d.ts" */\nfunction longName(first,second){return first+second}export{longName};\n`,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
