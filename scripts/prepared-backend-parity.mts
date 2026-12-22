// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8427 — Prepared programs on both backends. Compiles every program of tests/fixtures/prepared-proving-programs.json
// for standalone WasmGC and for linear memory, runs both and compares what a host can observe
// (tests/helpers/backend-parity.ts). Prints the rows that differ and a count.
//
// Usage: npx tsx scripts/prepared-backend-parity.mts [--from N] [--to N]
import { observe } from "../tests/helpers/backend-parity.ts";
import { provingOutcome, provingPrograms } from "../tests/helpers/prepared-proving-programs.ts";

const argument = (name: string): number | undefined => {
  const index = process.argv.indexOf(name);
  return index < 0 ? undefined : Number(process.argv[index + 1]);
};
const to = Math.min(argument("--to") ?? provingPrograms.length, provingPrograms.length);
const count = { same: 0, refused: 0, different: 0 };
for (let row = argument("--from") ?? 0; row < to; row++) {
  const program = provingPrograms[row]!;
  const [gc, linear] = await Promise.all(
    [
      { backend: "wasmgc", target: "standalone" },
      { backend: "linear", target: "linear" },
    ].map(async (lane) => {
      const { outcome, binary } = await provingOutcome({ ...program, options: { ...program.options, ...lane } });
      return binary ? observe(binary) : [outcome];
    }),
  );
  const at = gc!.findIndex((observed, index) => observed !== linear![index]);
  if (at < 0 && gc!.length === linear!.length) count[gc![0]!.startsWith("start") ? "same" : "refused"]++;
  else {
    count.different++;
    console.log(`${row} wasmgc ${gc!.at(at)} | linear ${linear!.at(at)}`);
  }
}
console.log(JSON.stringify(count));
if (count.different) process.exitCode = 1;
