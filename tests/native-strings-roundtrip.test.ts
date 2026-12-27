// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #1187 — a string goes through an export and comes back unchanged.
import { expect, it } from "vitest";
import { js2Exports } from "./helpers/both-answers.js";

it("returns every string it is given", async () => {
  const { identity } = await js2Exports("export function identity(s: string): string { return s; }");
  for (const text of ["hello", "", "X", "h\u00e9llo \u00f1 \u03bb \u3042", "\u{1f600}", "\ud800", "a\0b"])
    expect(identity!(text)).toBe(text);
});
