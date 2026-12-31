// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#10701) `train` and `--train`: the finished program runs on sample data, and its code is ordered by that.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { loadTraining, trainingConflict } from "../src/cli/training.js";
import { compile, type CompileOptions, type CompileResult } from "../src/index.js";
import { SECTION } from "../src/emit/opcodes.js";
import { readSections } from "../src/emit/wasm-sections.js";
import { optimizeBinaryAsync } from "../src/optimize.js";
import { wrapCompiledExports } from "../src/runtime.js";

/** `mix` is too large to be copied to both of its calls without knowing that one of them runs often. */
const WORDS = `
  let hash = 0;
  function mix(value: number, by: number): number {
    let mixed = value;
    for (let round = 0; round < by % 3; round++) mixed = (Math.imul(mixed ^ by, 16777619) >>> round) + (mixed << 5);
    return (mixed ^ (mixed >>> 13)) + (by > 100 ? mixed % 11 : mixed % 7);
  }
  export function count(text: string): number {
    let words = 0;
    let inside = false;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code === 7) throw new RangeError("bell at " + i + " of " + text.slice(0, 4));
      hash = mix(hash, code);
      if (code === 32) inside = false;
      else if (!inside) { inside = true; words++; }
    }
    if (words === 0) hash = mix(words, hash);
    return words;
  }`;
const SAMPLE = "a few words here ".repeat(100);

type Program = Record<string, any>;
const start = async (result: CompileResult): Promise<Program> => {
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
  return wrapCompiledExports(result, instance);
};
const customSections = (binary: Uint8Array, name: string): ArrayBuffer[] =>
  WebAssembly.Module.customSections(new WebAssembly.Module(binary as BufferSource), name);
const codeOf = (binary: Uint8Array): Buffer =>
  Buffer.from(readSections(binary, "the module").find(({ id }) => id === SECTION.code)!.content);
const messages = ({ errors }: CompileResult): string[] => errors.map(({ message }) => message);

describe.each(["standalone", "linear"] as const)("a training run for target %s", (target) => {
  it("keeps what the program does, also where the training never came", async () => {
    let runs = 0;
    const plain = await compile(WORDS, { ir: true, target });
    const train: CompileOptions["train"] = (exports, result) => {
      runs++;
      if (wrapCompiledExports(result, exports).count(SAMPLE) !== 400) throw new Error("wrong answer in the training");
    };
    const tried = await compile(WORDS, { ir: true, target, optimize: true, train });
    expect(messages(tried)).toEqual(messages(plain));
    expect(runs).toBeGreaterThan(1);
    expect(customSections(tried.binary, "metadata.code.branch_hint")).toHaveLength(1);
    expect(customSections(tried.binary, "name")).toHaveLength(0);
    const { count } = await start(tried);
    expect([count(SAMPLE), count(""), count("ünï cödé")]).toEqual([400, 0, 2]);
    expect(() => count("ring\x07")).toThrow("bell at 4 of ring");
  });
});

describe("the optimizer with a training run", () => {
  let plain: CompileResult;
  let withMap: CompileResult;
  const options = { level: 3, staticBranchHints: "wasmgc" } as const;
  const countWords = (exports: WebAssembly.Exports): number => wrapCompiledExports(plain, exports).count(SAMPLE);
  beforeAll(async () => {
    plain = await compile(WORDS, { ir: true });
    withMap = await compile(WORDS, { ir: true, sourceMap: true });
  });

  it("moves code, but not where a source map describes it", async () => {
    const codes = async ({ binary, sourceMap: text }: CompileResult): Promise<Buffer[]> => {
      const base = { ...options, sourceMap: text === undefined ? undefined : { text, url: "words.wasm.map" } };
      const untrained = await optimizeBinaryAsync(binary, base);
      const trained = await optimizeBinaryAsync(binary, { ...base, train: countWords });
      expect(trained.warning).toBe(untrained.warning);
      expect(trained.branchHints).toBeGreaterThan(0);
      return [codeOf(untrained.binary), codeOf(trained.binary)];
    };
    const [untrained, trained] = await codes(plain);
    expect(trained).not.toEqual(untrained);
    const [untrainedWithMap, trainedWithMap] = await codes(withMap);
    expect(trainedWithMap).toEqual(untrainedWithMap);
  });

  it("ships the ordinary module and says why where the training fails", async () => {
    const untried = await optimizeBinaryAsync(plain.binary, options);
    const fails = (): void => {
      throw new Error("no sample data");
    };
    const answersLater = (async () => {}) as () => void;
    for (const [run, reason] of [
      [fails, "no sample data"],
      [answersLater, "it has to end before it returns, and answered a promise"],
    ] as const) {
      const result = await optimizeBinaryAsync(plain.binary, { ...options, train: run });
      expect(result.warning).toBe("The training run was not used: " + reason);
      expect(Buffer.from(result.binary)).toEqual(Buffer.from(untried.binary));
    }
  });
});

it("says that a training run does nothing without the optimizer", async () => {
  const result = await compile("export const one = 1;", { ir: true, train: () => {} });
  expect(messages(result)).toContain("The training run was not used because optimize was not requested.");
});

describe("--train", () => {
  const file = (text: string): string => {
    const path = join(mkdtempSync(join(tmpdir(), "js2-train-")), "train.mjs");
    writeFileSync(path, text);
    return path;
  };

  it("gives the default export functions that take plain values", async () => {
    const train = await loadTraining(file(`export default ({ size }) => { throw new Error(size("four")); };`));
    const result = await compile("export const size = (text: string): number => text.length;", { ir: true });
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(result.binary as BufferSource));
    expect(() => train(exports, result)).toThrow("4");
  });

  it("refuses a file without one", async () => {
    await expect(loadTraining(file("export const other = 1;"))).rejects.toThrow("needs a default export");
  });

  it("names the option that it cannot go with", () => {
    expect(trainingConflict({ "--component": false, "--cache-dir": "x" })).toBe(
      "--train cannot be combined with --cache-dir",
    );
    expect(trainingConflict({ "--component": undefined })).toBeUndefined();
  });
});
