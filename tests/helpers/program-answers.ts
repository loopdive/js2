// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../../src/benchmarks/prepared-compile.js";

const INPUTS = [1, 2, 3, 4];

/** Each program exports `run(n)`, which answers a number: what JavaScript answers, on both backends. */
export function itAnswersLikeJavaScript(programs: Readonly<Record<string, string>>): void {
  it.each(Object.entries(programs))("%s", async (_, source) => {
    const expected = INPUTS.map((n) => runInNewContext(`${source.replaceAll("export ", "")}\nrun`)(n) as number);
    for (const target of ["standalone", "linear"] as const) {
      const built = await compilePreparedBenchmark(typedEntryProgram(source, [{ name: "run", arity: 1 }]), { target });
      if (!built.ok) throw new Error(built.error);
      const answers = INPUTS.map((n) => {
        const { exports } = new WebAssembly.Instance(new WebAssembly.Module(built.binary as BufferSource));
        return (exports.run as (n: number) => number)(n);
      });
      expect(answers, target).toEqual(expected);
    }
  });
}
