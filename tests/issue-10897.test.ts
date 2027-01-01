// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { workerInput } from "../benchmarks/typescript-check-emit/checkpoint.mjs";
import { requireMatchingBuilds } from "../benchmarks/typescript-check-emit/run.mjs";

it("rejects a changed guest file even when the static and ranked entries agree", () => {
  const options = { target: "linear" };
  const graph = (text: string) =>
    workerInput({ files: { entry: "export {}" }, privateFs: true, guestFiles: { "lib.d.ts": text } }, options);
  const control = { fixture: false, options, graph: graph("type T = 1"), native: { system: "arm64" } };
  const ranked = (digest: typeof control.graph) => ({ ...control, graph: digest, training: { graph: digest } });
  requireMatchingBuilds([control, ranked(graph("type T = 1"))]);
  const changed = graph("type T = 2");
  expect(changed.bytes).toBe(control.graph.bytes);
  expect(() => requireMatchingBuilds([control, ranked(changed)])).toThrow(/resolved worker inputs/);
});
