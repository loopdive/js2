// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #3922: `String.prototype.repeat` on both memory models. */
import { describe, expect, it } from "vitest";
import { stringBenchmarks } from "../benchmarks/suites/strings.js";
import { allAnswersOfProject, allAnswersWith } from "./helpers/both-answers.js";

const COUNTS = ["NaN", "-0", "-0.75", "0", "0.75", "1", "1.9", "2", "3.9", "32", "undefined"];
const REFUSED = ["-1", "-1.25", "-Infinity", "Infinity", "2 ** 53"];

const SOURCE = `
  const twice: any = "ab".repeat;
  ${COUNTS.map((count, index) => `export function valid${index}() { return "A😀".repeat(${count} as any); }`).join("\n")}
  ${REFUSED.map((count, index) => `export function refused${index}() { return "A😀".repeat(${count}); }`).join("\n")}
  export function omitted() { return twice.call("ab"); }
  export function empty() { return "".repeat(1000000) + "|"; }
  export function emptyRefused() { return "".repeat(-1); }
`;

describe.each(["standalone", "linear"] as const)("#3922 String.prototype.repeat, %s", (target) => {
  it("answers as in Node", async () => {
    const { js2, node } = await allAnswersWith({ target }, SOURCE);
    expect(js2).toEqual(node);
  }, 60_000);

  it("answers as in Node when another file exports it", async () => {
    const files = { "./repeat.ts": `export function repeated(): string { return "xy".repeat(3); }` };
    const { js2, node } = await allAnswersOfProject(`export { repeated } from "./repeat.ts";`, files, { target });
    expect(js2).toEqual(node);
  }, 60_000);

  it("answers the benchmark as in Node", async () => {
    const benchmark = stringBenchmarks.find(({ name }) => name === "string/concat-long")!;
    const { js2, node } = await allAnswersWith({ target }, benchmark.source);
    expect(js2).toEqual(node);
  }, 60_000);
});
