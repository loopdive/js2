// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Compiles one program of the benchmarks as its harness does: a program of the speed guard (`acorn-wasmgc`),
// or any benchmark of Octane by its name.
import { octaneProgram, programNamed } from "../../../benchmarks/speed-guard/programs.mjs";
import * as compiler from "../../../src/test262/test262-prepared-entry.ts";

type Compile = typeof compiler.compile;
type CompileMulti = typeof compiler.compileMulti;

/**
 * The compiler of the harness, which keeps the positions of the operations in the code that it writes: the census reads
 * the code by them. The command line keeps them unless it is told not to.
 */
const withPositions = {
  compile: ((source, options) => compiler.compile(source, { ...options, performanceReport: true })) as Compile,
  compileMulti: ((files, entry, options) =>
    compiler.compileMulti(files, entry, { ...options, performanceReport: true })) as CompileMulti,
};

const [name] = process.argv.slice(2);
if (!name) throw new Error("usage: benchmark-door.mts <program>");
const result = await (programNamed(name) ?? octaneProgram(name)).compile(withPositions);
if (!result.success) {
  console.error(result.errors.map((error: { message: string }) => error.message).join("\n"));
  process.exitCode = 1;
}
