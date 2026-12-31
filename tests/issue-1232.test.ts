// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#1232) Methods of a string parameter answer as Node's do. */
import { describe, expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

const CALLS: readonly (readonly [call: string, result: string, text: string])[] = [
  ["s.toUpperCase()", "string", "hello"],
  ["s.toLowerCase()", "string", "WORLD"],
  ["s.trim()", "string", "  spaces  "],
  ["s.charAt(1)", "string", "hello"],
  ["s.slice(1, 4)", "string", "hello"],
  ['s.indexOf("world")', "number", "hello world"],
  ['s.indexOf("world")', "number", "hello"],
  ['s.includes("world")', "boolean", "hello world"],
  ['s.includes("world")', "boolean", "hello"],
  ['s.startsWith("h")', "boolean", "hello"],
  ['s.startsWith("h")', "boolean", "world"],
  ["s.charCodeAt(0)", "number", "hello"],
];

describe("#1232 methods of a string", () => {
  it.each(CALLS)("%s: %s of %j", async (call, result, text) => {
    const { js2, node } = await bothAnswers(`export function f(s: string): ${result} { return ${call}; }`, "f", [text]);
    expect(js2).toBe(node);
  });
});
