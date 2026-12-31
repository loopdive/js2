// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9566, #10010: programs whose loops several threads share, each against the same source in the JS engine. */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { compile, type CompileOptions } from "../../src/index.js";
import {
  HELPERS_MEMORY,
  HELPERS_PRESENT,
  HELPERS_SECTION,
  LOOP_NUMBER,
} from "../../src/shared/contracts/loop-helpers-abi.js";
import { startHelpers, type ThreadedProgram } from "../../src/threads.js";

export const THREADS: CompileOptions = { ir: true, target: "linear", threads: true, optimize: false };

export const compiled = (source: string, options: CompileOptions = THREADS) =>
  compile(source, { fileName: "main.js", allowJs: true, skipSemanticDiagnostics: true, ...options });

export async function programOf(source: string, options?: CompileOptions): Promise<ThreadedProgram> {
  const result = await compiled(source, options);
  if (!result.success) throw new Error(result.errors.map(({ message }) => message).join("\n"));
  return WebAssembly.instantiate(result.binary as BufferSource) as unknown as Promise<ThreadedProgram>;
}

export const helpersOf = ({ module }: ThreadedProgram): ArrayBuffer | undefined =>
  WebAssembly.Module.customSections(module, HELPERS_SECTION)[0];

/** What the program shares with its helpers, by address. */
export function shared({
  instance,
}: ThreadedProgram): (address: number) => { get(): number; set(value: number): void } {
  const words = new Int32Array((instance.exports[HELPERS_MEMORY] as WebAssembly.Memory).buffer);
  return (address) => ({
    get: () => Atomics.load(words, address / 4),
    set: (value) => void Atomics.store(words, address / 4, value),
  });
}

export type Runs = Record<string, () => unknown>;

/** Runs functions with the bodies `divided`, in each of which several threads run one loop, and those of `undivided`. */
export function describeDivision(
  title: string,
  common: string,
  divided: Readonly<Record<string, string>>,
  undivided: Readonly<Record<string, string>>,
): void {
  const cases = Object.entries({ ...divided, ...undivided });
  const bodies = cases.map(([, body], index) => `export function run${index}() { ${body} }`);
  const source = `${common}\n${bodies.join("\n")}`;

  describe(title, () => {
    let program: ThreadedProgram;
    let expected: Runs;
    beforeAll(async () => {
      program = await programOf(source);
      expected = await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(source)}`);
    }, 120_000);

    const run = (index: number): unknown => (program.instance.exports as Runs)[`run${index}`]!();
    /** How often the program opens a loop to helpers while it runs. */
    function opened(index: number): number {
      const at = shared(program);
      at(HELPERS_PRESENT).set(1); // There is none. The program does not wait for it.
      const before = at(LOOP_NUMBER).get();
      expect(run(index)).toBe(expected[`run${index}`]!());
      at(HELPERS_PRESENT).set(0);
      // It closes a loop to all threads and then opens the next one.
      return at(LOOP_NUMBER).get() - before;
    }

    it.each(cases.map(([name], index) => [name, index] as const))("%s", (name, index) => {
      expect(run(index)).toBe(expected[`run${index}`]!());
      expect(opened(index)).toBe(name in divided ? 1 : 0);
    });

    it("answers what the JS engine answers with helpers, again and again, and without them after that", async () => {
      const present = shared(program)(HELPERS_PRESENT);
      const rounds = (count: number): void => {
        for (let round = 0; round < count; round++)
          for (const index of cases.keys()) expect(run(index), cases[index]![0]).toBe(expected[`run${index}`]!());
      };
      const helpers = await startHelpers(program, 2);
      expect([helpers.count, present.get()]).toEqual([2, 2]);
      rounds(20);
      helpers.stop();
      helpers.stop();
      rounds(1);
      await vi.waitFor(() => expect(present.get()).toBe(0));
      const others = await startHelpers(program, 1);
      rounds(1);
      expect(present.get()).toBe(1);
      others.stop();
    });
  });
}
