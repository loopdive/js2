// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

const PROGRAMS = [
  `
function sum(): number {
  let result = arguments.length;
  for (let index = 0; index < arguments.length; index++) {
    result += arguments[index] as number;
  }
  return result;
}

function firstThroughArrow(): number {
  const read = (): number => arguments[0] as number;
  return read();
}

export function test(): number {
  return sum(4, 5) + firstThroughArrow(7);
}
`,
  `
export function inspect(): any { return arguments as any; }
export function test(): number { return 1; }
`,
  `
export function inspect(): any { return (arguments as any).constructor; }
export function test(): number { return 1; }
`,
  `
export function inspect(): any { return (arguments as any)["callee"]; }
export function test(): number { return 1; }
`,
  `
export function inspect(): any { const key: string = "0"; return (arguments as any)[key]; }
export function test(): number { return 1; }
`,
  `
export function inspect(): any { (arguments as any)[0] = 9; return 9; }
export function test(): number { return 1; }
`,
  `
export function inspect(): any { [(arguments as any)[0]] = [9]; return 9; }
export function test(): number { return 1; }
`,
];

describe("private read-only arguments host registration", () => {
  it.each(PROGRAMS)(
    "program %# answers as in Node",
    async (source) => {
      const { js2, node } = await allAnswersWith({ skipSemanticDiagnostics: true }, source);
      expect(js2).toEqual(node);
    },
    60_000,
  );
});
