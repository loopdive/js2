// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

const PROGRAMS = [
  `
export function run(): number {
  const variants: string[] = ["Hello World", "Alpha Bravo"];
  let sum = 0;
  for (let i = 0; i < 10; i = i + 1) {
    const value = variants[i % 2];
    sum = sum + value.toLowerCase().length + value.toUpperCase().length;
  }
  return sum;
}
`,
  `
export function run(): number { return "ß".toUpperCase().length; }
`,
  `
export function run(): number {
  const variants: string[] = ["ascii"];
  variants[0] = "ß";
  return variants[0].toUpperCase().length;
}
`,
  `
export function run(): number {
  const values: string[] = ["Hello", "WORLD"];
  let sum = 0;
  for (let i = 0; i < 10; i = i + 1) {
    const value = values[i % 2];
    const lower = value.toLowerCase();
    const upper = value.toUpperCase();
    sum = sum + lower.charCodeAt(i % 5) + upper.charCodeAt(i % 5);
  }
  return sum;
}
`,
  `
export function run(): number {
  const values: string[] = ["Hello", "WORLD"];
  const upper = values[0].toUpperCase();
  return upper === "HELLO" ? upper.length : 0;
}
`,
  `
export function run(): number {
  const values: string[] = ["éx"];
  return values[0].toUpperCase().charCodeAt(0);
}
`,
  `
export function run(): number {
  const values: string[] = ["ascii"];
  values[0] = "ß";
  return values[0].toUpperCase().length;
}
`,
  `
export function run(): number {
  const lower = "Ab".toLowerCase();
  const inBounds = lower.charCodeAt(0);
  const below = lower.charCodeAt(-1);
  const above = lower.charCodeAt(2);
  return inBounds + (below !== below ? 1 : 0) + (above !== above ? 1 : 0);
}
`,
  `
export function run(): number {
  const upper = "ab".toUpperCase();
  function read(): number { return upper.charCodeAt(0); }
  return upper === "AB" ? read() : 0;
}
`,
  `
export function run(): number { return "a fox".replace("fox", "cat").length; }
`,
  `
export function run(): number { return "fox".replace("fox", "$&$&").length; }
`,
  `
export function run(): number {
  const csv: string[] = ["a,b,c", "c,a,b"];
  const padded: string[] = ["  hello ", "	hello	"];
  let sum = 0;
  for (let i = 0; i < 10; i = i + 1) {
    sum = sum + csv[i % 2].split(",").length;
    sum = sum + padded[i % 2].trim().length;
  }
  return sum;
}
`,
  `
export function run(): number {
  const padded: string[] = ["  a ", "\\u2003beta\\uFEFF", "\\t\\n", " gamma"];
  let sum = 0;
  for (let i = 0; i < 16; i = i + 1) {
    sum = sum + padded[i % 4].trim().length;
  }
  return sum;
}
`,
  `
export function run(): number {
  const value = { trim(): string { return "xy"; } };
  return value.trim().length;
}
`,
  `
export function run(): number {
  let text = "alpha,beta";
  text = text + ",gamma";
  const parts = text.split(",");
  return parts.length;
}
`,
  `
export function run(): number {
  const rows: string[] = ["a,b,c", "solo", "x,y,", "", ",a", "a,,b"];
  let sum = 0;
  for (let i = 0; i < 12; i = i + 1) {
    const columns = rows[i % 6].split(",");
    sum = sum + columns.length + columns[columns.length - 1].length;
  }
  return sum;
}
`,
  `
export function run(): number {
  const columns = "a,b".split(",");
  function tail(): number { return columns[columns.length - 1].length; }
  return columns.length + tail();
}
`,
  `
export function run(): number {
  const columns = "a,b".split(",");
  columns[columns.length - 1] = "tail";
  return columns.length + columns[columns.length - 1].length;
}
`,
  `
export function run(): number {
  const values: string[] = ["hello one end", "hello two end"];
  let count = 0;
  for (let i = 0; i < 10; i = i + 1) {
    const value = values[i % 2];
    if (value.startsWith("hello")) count = count + 1;
    if (value.endsWith("end")) count = count + 1;
  }
  return count;
}
`,
  `
export function run(): number {
  const values: string[] = ["a,b", "plain"];
  return values[0].split(",").length + (values[1].startsWith("a") ? 1 : 0);
}
`,
  `
export function run(): number {
  const values: string[] = [" a ", " b "];
  values[0] = "longer";
  return values[0].trim().length;
}
`,
  `
export function run(): number {
  const value = "abcdef".substring(1, 5);
  return value.charCodeAt(0) + value.charCodeAt(value.length - 1);
}
`,
];

describe("native string derived-length fast paths", () => {
  it.each(PROGRAMS)(
    "program %# answers as in Node",
    async (source) => {
      const { js2, node } = await allAnswersWith({ skipSemanticDiagnostics: true }, source);
      expect(js2).toEqual(node);
    },
    60_000,
  );
});
