// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #6911: `charCodeAt` on linear memory reads the code unit of every kind of text, and NaN outside of it. */
import { describe, expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

const TEXTS = { ascii: "Ab9~", bmp: "aéb€c", asciiTail: "abcé", astral: "a😀b", empty: "" };
const INDICES = [-2147483648, -1, -0, 0, 1, 2, 3, 4, 5, 6, 2147483647];

describe("#6911 charCodeAt on linear memory", () => {
  it("reads every code unit and NaN outside", async () => {
    const exports = Object.entries(TEXTS).map(
      ([name, text]) =>
        `export function ${name}(): string {
          const s = ${JSON.stringify(text)};
          return [${INDICES}].map((i: number) => s.charCodeAt(i)).join();
        }`,
    );
    const { js2, node } = await allAnswersWith({ target: "linear" }, exports.join("\n"));
    expect(js2).toEqual(node);
    expect(node.ascii).toBe("NaN,NaN,65,65,98,57,126,NaN,NaN,NaN,NaN");
  }, 120_000);
});
