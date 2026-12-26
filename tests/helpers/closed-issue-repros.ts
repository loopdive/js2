// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache License v2.0 with LLVM Exceptions.
import { readdirSync, readFileSync } from "node:fs";
import { extname } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { createContext, runInContext } from "node:vm";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { compile } from "../../src/index.js";

/**
 * One program per closed issue (`<id>.js` / `<id>.ts`): the repro the issue was
 * filed with, or a short one for its title. Each program leaves its result in a
 * top-level `out`, read once its promise jobs have run. Node decides the
 * expected value.
 */
const FIXTURES = new URL("../fixtures/closed-issue-repros/", import.meta.url);

async function nodeResult(source: string, isTypeScript: boolean): Promise<string> {
  const script = isTypeScript
    ? ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ESNext } }).outputText
    : source;
  // The compiled program is a module, so Node runs the script in strict mode too.
  const context = createContext({});
  runInContext(`"use strict";${script}`, context);
  await nextTurn();
  return runInContext("String(out)", context);
}

async function agreesWithNode(source: string, fileName: string): Promise<boolean> {
  const expected = await nodeResult(source, fileName.endsWith(".ts"));
  const result = await compile(
    `${source}\nexport function agrees() { return String(out) === ${JSON.stringify(expected)} ? 1 : 0; }`,
    // The path users get by default; vitest itself defaults to the legacy one.
    { target: "standalone", ir: true, allowJs: true, skipSemanticDiagnostics: true, fileName },
  );
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  const module = new WebAssembly.Module(result.binary);
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  const exports = new WebAssembly.Instance(module, {}).exports as Record<string, () => number>;
  exports.__module_init?.();
  return exports.agrees!() === 1;
}

/** Runs every `parts`-th repro, starting at `part` (from 1): one test file per part keeps each short. */
export function describeClosedIssueRepros(part: number, parts: number): void {
  describe(`repros of closed issues agree with Node, part ${part} of ${parts}`, () => {
    const names = readdirSync(FIXTURES).sort();
    for (const name of names.filter((_, index) => index % parts === part - 1)) {
      it(`#${name.slice(0, -extname(name).length)}`, async () => {
        const source = readFileSync(new URL(name, FIXTURES), "utf8");
        expect(await agreesWithNode(source, `repro${extname(name)}`)).toBe(true);
      });
    }
  });
}
