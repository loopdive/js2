// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #3899: the loops that search and compare strings answer as Node's, at the limits that they rest on: empty texts,
 * positions past both ends, texts joined from parts, all white space and its neighbours, and texts whose start repeats.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { js2Exports, nodeExports } from "./helpers/both-answers.js";

const SOURCE = `
export function startsWith(s: string, n: string, p: number): boolean { return s.startsWith(n, p); }
export function endsWith(s: string, n: string, p: number): boolean { return s.endsWith(n, p); }
export function indexOf(s: string, n: string, p: number): number { return s.indexOf(n, p); }
export function lastIndexOf(s: string, n: string, p: number): number { return s.lastIndexOf(n, p); }
export function startsWithAll(s: string, n: string): boolean { return s.startsWith(n); }
export function endsWithAll(s: string, n: string): boolean { return s.endsWith(n); }
export function indexOfAll(s: string, n: string): number { return s.indexOf(n); }
export function includesAll(s: string, n: string): boolean { return s.includes(n); }
export function joinedStarts(a: string, b: string, c: string, d: string): boolean { return (a + b).startsWith(c + d); }
export function joinedEnds(a: string, b: string, c: string, d: string): boolean { return (a + b).endsWith(c + d); }
export function joinedIndex(a: string, b: string, c: string, d: string): number { return (a + b).indexOf(c + d); }
export function trim(s: string): string { return s.trim(); }
export function trimStart(s: string): string { return s.trimStart(); }
export function trimEnd(s: string): string { return s.trimEnd(); }
`;

const TEXTS = ["", "a", "aa", "aaa", "ababab", "banana", "hello", "  hello  ", "hello world", "αβγαβγ", "aabaabaaab"];
const PARTS = [...TEXTS, "b", "ab", "aab", "nana", "z", "o w", "βγ", "γα"];
const POSITIONS = [-5, -1, 0, 1, 2, 5, 11, 27, 100, 2147483647];
const JOINED = ["", "a", "abc", "hello ", "world"];
const WHITE_SPACE = [
  0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0xa0, 0x1680, 0x2000, 0x2005, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000,
  0xfeff,
];
const NEIGHBOURS = [
  0x08, 0x0e, 0x1f, 0x21, 0x41, 0x7f, 0x80, 0x9f, 0xa1, 0x167f, 0x1681, 0x1fff, 0x200b, 0x2027, 0x202a, 0x202e, 0x2030,
  0x205e, 0x2060, 0x2fff, 0x3001, 0xfefe,
];

/** Every choice of one value from each list. */
const choices = (...lists: readonly (readonly unknown[])[]): unknown[][] =>
  lists.reduce<unknown[][]>((rows, list) => rows.flatMap((row) => list.map((value) => [...row, value])), [[]]);

const rows: [names: string[], calls: unknown[][]][] = [
  [["startsWith", "endsWith", "indexOf", "lastIndexOf"], choices(TEXTS, PARTS, POSITIONS)],
  [["startsWithAll", "endsWithAll", "indexOfAll", "includesAll"], choices(TEXTS, PARTS)],
  [["joinedStarts", "joinedEnds", "joinedIndex"], choices(JOINED, JOINED, JOINED, JOINED)],
  [
    ["trim", "trimStart", "trimEnd"],
    [...WHITE_SPACE, ...NEIGHBOURS]
      .map((code) => String.fromCharCode(code))
      .flatMap((c) => [c, `${c}x`, `x${c}`, c + c, `${c}x${c}`, ` ${c}x${c} `, `${c}a ${c} b${c}`])
      .concat("", "abc", "\t\n\v\f\r abc \r\f\v\n\t")
      .map((text) => [text]),
  ],
];

describe("#3899 searching and comparing strings", () => {
  let js2: Awaited<ReturnType<typeof js2Exports>>;
  beforeAll(async () => {
    js2 = await js2Exports(SOURCE);
  });

  const node = nodeExports(SOURCE);
  it.each(rows.flatMap(([names, calls]) => names.map((name) => [name, calls] as const)))("%s", (name, calls) => {
    const plain = (value: unknown) => (typeof value === "boolean" ? Number(value) : value);
    const wrong = calls.filter((args) => plain(js2[name]!(...args)) !== plain(node[name]!(...args)));
    expect(wrong).toEqual([]);
  });
});
