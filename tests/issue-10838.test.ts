// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { checkAnswers } from "../benchmarks/typescript-check-emit/run.mjs";

it("reports the exact native checker round for a same-length change in any answer", () => {
  const expected = "a\0🌐";
  const stream = Buffer.from(expected.repeat(12), "utf16le");
  checkAnswers(stream, expected);
  for (let round = 1; round <= 12; round++) {
    const changed = Buffer.from(stream);
    // Flip the high byte of the embedded NUL. The frame length and the low byte stay intact.
    changed[(round - 1) * expected.length * 2 + 3] = 1;
    expect(() => checkAnswers(changed, expected)).toThrow(new RegExp(`wrong native answer in round ${round}$`));
  }
});
