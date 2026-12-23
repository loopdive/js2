// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #8738: the runner's `Iterator` binding copies the statics of %Iterator% with their descriptors on the IR path, and
 * by assignment, as before, on every other.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { ITERATOR_BINDING_PREAMBLE, iteratorBindingPreamble } from "../scripts/test262-iterator-binding.mjs";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { assembleLinkedHarness, assembleOriginalHarness } from "./test262-original-harness.js";

const BODY = `var concat = Object.getOwnPropertyDescriptor(Iterator, "concat");
if (concat.enumerable || !concat.writable || !concat.configurable) throw "the descriptor of the copy";
if (Iterator.concat([7]).next().value !== 7) throw "the copied function";
if (Iterator.name !== "Iterator") throw "the binding's own name";
`;

/** What the program of `source` throws on the Prepared path: undefined where it runs to its end. */
async function preparedFailure(source: string): Promise<unknown> {
  const result = await compile(source, {
    wholeProgram: { kind: "prepared-program-required", version: 1 },
    backend: "wasmgc",
    target: "standalone",
    fileName: "test.js",
    allowJs: true,
    skipSemanticDiagnostics: true,
    deferTopLevelInit: true,
    scriptGoal: true,
  } as never);
  expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
  try {
    (instantiatePreparedArtifact(result).instance.exports.__module_init as () => void)();
  } catch (failure) {
    return failure;
  }
}

describe("#8738: the Iterator binding's statics", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("has the assigning text without a compiler path, and on the legacy one", () => {
    expect(iteratorBindingPreamble("")).toBe(ITERATOR_BINDING_PREAMBLE);
    expect(iteratorBindingPreamble("legacy")).toBe(ITERATOR_BINDING_PREAMBLE);
    expect(ITERATOR_BINDING_PREAMBLE).toContain("Iterator[__js2wasmIteratorKey] =");
    expect(ITERATOR_BINDING_PREAMBLE).not.toContain("defineProperty");
  });

  it("reaches both assemblers through the measured compiler path", () => {
    vi.stubEnv("TEST262_COMPILER_PATH", "ir");
    const binding = iteratorBindingPreamble("ir");
    expect(assembleOriginalHarness(BODY, {}).primary.source).toContain(binding + BODY);
    expect(assembleLinkedHarness(BODY, {}).primary.body).toBe(binding + BODY);
  });

  it("shows a program a static with the intrinsic's descriptor on the IR path only", async () => {
    expect(await preparedFailure(iteratorBindingPreamble("ir") + BODY)).toBeUndefined();
    expect(await preparedFailure(iteratorBindingPreamble("legacy") + BODY)).toBeInstanceOf(WebAssembly.Exception);
  });
});
