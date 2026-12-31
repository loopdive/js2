// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

const PROGRAMS = [
  `
export function run(): number {
  const chunk = "x".repeat(1024);
  let value = "";
  for (let i = 0; i < 1000; i = i + 1) value = value + chunk;
  return value.length + value.charCodeAt(1023);
}
`,
  `
export function run(): number {
  const chunk = "😀".repeat(32);
  return ("prefix" + chunk).length;
}
`,
  `
export function run(): number {
  const chunk = "x".repeat(63);
  return ("prefix" + chunk).length;
}
`,
  `
export function run(): number {
  let chunk = "x".repeat(64);
  chunk = "y";
  return ("prefix" + chunk).length;
}
`,
  `
export function run(): number {
  const chunk = "x".repeat(-1);
  return ("prefix" + chunk).length;
}
`,
  `
export function run(): number {
  const chunk = ("x" as any).repeat(64);
  return ("prefix" + chunk).length;
}
`,
];

describe("#1004 proven native rope concat", () => {
  it.each(PROGRAMS)(
    "program %# answers as in Node",
    async (source) => {
      const { js2, node } = await allAnswersWith({ skipSemanticDiagnostics: true }, source);
      expect(js2).toEqual(node);
    },
    60_000,
  );
});
