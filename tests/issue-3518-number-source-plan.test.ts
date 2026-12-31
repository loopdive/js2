// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { ts } from "../src/frontend/typescript.js";
import { getLibSourceFile, isCurrentCompilerLibrarySourceFile } from "../src/checker/index.js";

describe("source-authenticated Number call plan", () => {
  it("does not grant authority to a forged library filename", () => {
    const original = getLibSourceFile("lib.d.ts", ts.ScriptTarget.Latest);
    if (!original) throw new Error("missing compiler library");
    expect(isCurrentCompilerLibrarySourceFile(original)).toBe(true);
    expect(
      isCurrentCompilerLibrarySourceFile(
        ts.createSourceFile(original.fileName, original.text, ts.ScriptTarget.Latest, true),
      ),
    ).toBe(false);
  });
});
