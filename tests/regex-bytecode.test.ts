// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #1539 Phase 2a — pure-TS regex pipeline tests.
 *
 * Validates parse → compile → reference VM against the native JS RegExp engine
 * for the Phase-2a subset. The reference VM (`vm.ts`) is the spec the Wasm
 * interpreter mirrors, so getting this right de-risks the codegen.
 */
import { describe, expect, it } from "vitest";
import { parseFlags, RegexUnsupportedError } from "../src/regexp-compiler/bytecode.js";
import { compilePattern } from "../src/regexp-compiler/compile.js";
import { parsePattern } from "../src/regexp-compiler/parse.js";

describe("#1539 capture groups", () => {
  it("named groups map to indices", () => {
    const parsed = parsePattern("(?<year>\\d{4})");
    expect(parsed.numCaptures).toBe(1);
    expect(parsed.groupNames.get("year")).toBe(1);
  });
});

describe("#1539 narrowed refusals (2d Slice B residue after #1911)", () => {
  const refused = [
    "\\b*", // quantified non-lookaround assertion — real SyntaxError, never a VM spin
    "[b-a]", // class range out of order — real SyntaxError
    "a**", // nothing to repeat — real SyntaxError
    "(?I:a)", // invalid modifier letter — real SyntaxError
    "(?ii:a)", // duplicate modifier — real SyntaxError
    "(?i-i:a)", // modifier on both sides — real SyntaxError
    "(?-:a)", // empty modifier group — real SyntaxError
  ];
  for (const p of refused) {
    it(`refuses ${JSON.stringify(p)}`, () => {
      expect(() => compilePattern(p, 0)).toThrow(RegexUnsupportedError);
    });
  }
});

describe("#1539 flag parsing", () => {
  it("parses gi", () => {
    expect(parseFlags("gi")).toBe(1 | 2);
  });
  it("rejects duplicate", () => {
    expect(() => parseFlags("gg")).toThrow(RegexUnsupportedError);
  });
  it("rejects unknown", () => {
    expect(() => parseFlags("z")).toThrow(RegexUnsupportedError);
  });
});
