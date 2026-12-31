// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #5289 — a top-level binding of type `any` or `unknown` holds the value that it is given, at the start and later.
import { expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

it.each(["let a: any = 1;", "let a: unknown = 1;", "const a: any = 1;", "var a: any = 1;", "let a: any = 1; a = 41;"])(
  "%s",
  async (binding) => {
    const { js2, node } = await bothAnswers(
      `${binding}\nexport function test(): string { return typeof a + ((a as number) + 1); }`,
      "test",
    );
    expect(js2).toBe(node);
  },
);
