// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #4157 — Acorn constructs its keyword predicates at runtime as
// `^(?:word|word|...)$`: words, an empty word, words outside ASCII, words whose hashes collide, and alternations
// that are no plain words.
import { describe, expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

function fnv16(value: string): number {
  let hash = 0x811c9dc5 | 0;
  for (let index = 0; index < value.length; index++) {
    hash = Math.imul(hash ^ value.charCodeAt(index), 0x01000193);
  }
  return hash;
}

const source = String.raw`
function dynamic(value: string): any { return value; }
function anchored(body: string, flags: string = ""): RegExp {
  return new RegExp(dynamic("^(?:" + body + ")$"), dynamic(flags));
}

export function run(): number {
  let passed = 0;
  const words = anchored("break|case|catch|class|const|continue|debugger|default|delete|do|else|export");
  if (words.test("break")) passed++;
  if (words.test("export")) passed++;
  if (!words.test("unknown")) passed++;
  if (!words.test("caseX")) passed++;
  if (!words.test("Xcase")) passed++;

  const empty = anchored("|x|middle");
  if (empty.test("")) passed++;
  if (empty.test("x")) passed++;
  if (empty.test("middle")) passed++;
  if (!empty.test("middl")) passed++;

  const unicode = anchored("café|😀|東京");
  if (unicode.test("café")) passed++;
  if (unicode.test("😀")) passed++;
  if (unicode.test("東京")) passed++;

  // These distinct, same-length strings collide under the indexed FNV filter.
  // The authoritative code-unit comparison must still reject the second one.
  const collision = anchored("uwxqzevt|safe");
  if (collision.test("uwxqzevt") && !collision.test("rlttrteo")) passed++;

  // Multi-unit escapes, wildcard semantics, and flags deliberately stay on
  // the ordinary bytecode VM rather than being misclassified as raw literals.
  const escapedPipe = anchored("a\\|b|cd");
  if (escapedPipe.test("a|b") && escapedPipe.test("cd")) passed++;
  const wildcard = anchored("a.c|zz");
  if (wildcard.test("abc") && wildcard.test("a.c")) passed++;
  const insensitive = anchored("alpha|beta", "i");
  if (insensitive.test("ALPHA") && insensitive.test("Beta")) passed++;
  return passed;
}
`;

describe("#4157 dynamic anchored alternations of words", () => {
  it("match exactly their words", async () => {
    expect(fnv16("uwxqzevt")).toBe(fnv16("rlttrteo"));
    expect(await bothAnswers(source, "run")).toEqual({ js2: 16, node: 16 });
  }, 30_000);
});
