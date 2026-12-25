// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { stageProgram, withoutUncalled } from "../scripts/typescript-compiler/program.mts";

const ROOT = join(import.meta.dirname, "..");
const directory = mkdtempSync(join(tmpdir(), "typescript-stages-"));
afterAll(() => rmSync(directory, { recursive: true }));

// In a process of its own: Vitest rewrites what it imports, so the places the coverage names would not be the text's.
const PRINT = `import { runInNode } from "./scripts/typescript-compiler/program.mts";
const { texts, calledEnds } = await runInNode(process.argv[1]);
console.log(JSON.stringify({ texts, calledEnds: [...calledEnds] }));`;

function inNode(name: string, text: string): { texts: string[]; calledEnds: number[] } {
  const path = join(directory, name);
  writeFileSync(path, text);
  const args = ["--import", "tsx", "--input-type=module", "-e", PRINT, path];
  return JSON.parse(execFileSync(process.execPath, args, { cwd: ROOT, encoding: "utf8" }));
}

it("#9296 the scanner's program gives the same answers without the functions it never calls", () => {
  const whole = stageProgram("scanner");
  const { texts, calledEnds } = inNode("whole.mjs", whole);
  expect(texts[0]).toContain("NumericLiteral 16-17 1 1 false");
  const cut = withoutUncalled(whole, new Set(calledEnds));
  expect(cut.length).toBeLessThan(whole.length);
  expect(inNode("cut.mjs", cut).texts).toEqual(texts);
});
