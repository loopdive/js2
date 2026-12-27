// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#4618 nested function declaration in an async export", () => {
  itAnswersAsNode([
    [
      "compiles and the nested function captures the enclosing const",
      `export async function t(): Promise<string> {
  const marker = "captured-ok";
  function inner(): string {
    return marker;
  }
  return inner();
}`,
      { t: [] },
    ],
  ]);
});
