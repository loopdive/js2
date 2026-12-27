// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9006 — a program that needs a Node module js2 does not have is told so, and the CLI writes no module for it.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

const PROGRAMS = {
  crypto: 'import { createHash } from "node:crypto"; console.log(createHash("sha1").update("x").digest("hex"));',
  http: 'import { createServer } from "node:http"; createServer(() => {}).listen(80);',
};

describe.each(["standalone", "wasi"] as const)("#9006 — Node modules that %s does not have", (target) => {
  it.each(Object.entries(PROGRAMS))("names node:%s", async (name, source) => {
    const { success, errors } = await compile(source, { target });
    expect(success).toBe(false);
    expect(errors.some(({ message }) => message.includes(`module "node:${name}"`))).toBe(true);
  });
});

it("the CLI writes nothing", () => {
  const directory = mkdtempSync(join(tmpdir(), "issue-9006-"));
  const input = join(directory, "input.ts");
  writeFileSync(input, PROGRAMS.crypto);
  const out = join(directory, "new", "folder");
  const run = spawnSync("npx", ["tsx", resolve("src/cli.ts"), input, "-o", out], { encoding: "utf8" });
  expect(run.status).toBe(1);
  expect(existsSync(out)).toBe(false);
  expect(run.stderr).toContain('module "node:crypto"');
}, 120_000);
