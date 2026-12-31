// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7106 — positions of String methods that are no number: `undefined` counts as absent, a text as 0.
import { expect, it } from "vitest";
import { allAnswers } from "./helpers/both-answers.js";

it.each([
  `String("lego").charAt(undefined as any)`,
  `String(void 0).slice("e" as any, undefined)`,
  `String(void 0).substring("e" as any, undefined)`,
  `String("lego").slice(1, void 0)`,
  `String("lego").substring(1, void 0)`,
])("%s", async (call) => {
  const { js2, node } = await allAnswers(`export function run() { return ${call}; }`);
  expect(js2).toEqual(node);
});
