// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { functionContents } from "../src/ir/analysis/function-contents.js";
import { prepareIrProgramSources } from "../src/ir/prepared-program/program-source.js";
import { sourceInput } from "./helpers/typed-program-fixtures.js";

function reads(files: Record<string, string>, name: string, deferred = true, reverse = false) {
  const result = prepareIrProgramSources({ ...sourceInput(files, reverse), deferTopLevelInit: deferred });
  if (result.kind !== "prepared") throw new Error(result.detail);
  const fn = result.ir.functions.find((f) => f.name === name)!;
  return functionContents(fn)
    .ofKind("global.get")
    .map((get) => get.target.name);
}

const chain = {
  "./base.ts": "let a: number = 4; export function add(n: number): number { return n + a; }",
  "./entry.ts":
    'import { add } from "./base"; let b: number = 2; let answer: number = read(); export function read(): number { return add(b); }',
};

for (const deferred of [false, true]) {
  it(`uses the literal prefix across modules with deferred startup ${deferred}`, () => {
    expect(reads(chain, "add", deferred)).toEqual(["a"]);
    expect(reads(chain, "read", deferred)).toEqual(["b"]);
  });
}

it("stops at the first possible call in the actual evaluation order", () => {
  const cycle = {
    "./base.ts": 'import { read } from "./entry"; export const early: number = read();',
    "./entry.ts":
      'import { early } from "./base"; let a: number = 4; export function read(): number { return a; } export function use(): number { return early; }',
  };
  for (const reverse of [false, true]) expect(reads(cycle, "read", true, reverse)).toEqual(["a$tdz", "a"]);
});

it("retains a check for a later binding even in the same function", () => {
  const files = {
    "./entry.ts":
      "let a: number = 1; let answer: number = read(); let b: number = 2; export function read(): number { return a + b; }",
  };
  expect(reads(files, "read")).toEqual(["a", "b$tdz", "b"]);
});

it("does not assume that all declarators are initialized during a call in the same list", () => {
  const files = {
    "./entry.ts": "let answer: number = read(), b: number = 2; export function read(): number { return b; }",
  };
  expect(reads(files, "read")).toEqual(["b$tdz", "b"]);
});

it("distinguishes a later module's binding from an initialized namesake", () => {
  const files = {
    "./base.ts": "const n: number = 4; export function add(x: number): number { return x + n; }",
    "./entry.ts":
      'import { add } from "./base"; const first: number = add(1); let n: number = 9; export function read(): number { return n; }',
  };
  expect(reads(files, "add")).toEqual(["n"]);
  expect(reads(files, "read")).toEqual(["n$tdz", "n"]);
});
