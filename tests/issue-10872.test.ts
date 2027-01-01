// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { workerInput } from "../benchmarks/typescript-check-emit/checkpoint.mjs";

it("binds a field ranking to module resolution and compiler options even with identical sources", () => {
  const sources = { entry: "import 'dependency'", a: "export {}", b: "export {}" };
  const graph = (target: string) => ({
    files: sources,
    projectResolutions: { entry: { dependency: target } },
  });
  const options = { target: "linear", laneWidth: "open" };
  const rank = workerInput(graph("a"), options);
  expect(workerInput(graph("a"), { ...options })).toEqual(rank);
  expect(workerInput(graph("b"), options)).not.toEqual(rank);
  expect(workerInput(graph("a"), { ...options, laneWidth: 128 })).not.toEqual(rank);
});
