// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// The process that `npm-compat-codegen.mjs` starts: one Prepared compile, from one file into another.
import { readFileSync, writeFileSync } from "node:fs";
import { deserialize, serialize } from "node:v8";

import { compilePreparedBenchmark, compileSharedBenchmark } from "../../src/benchmarks/prepared-compile.ts";

const [input, output] = process.argv.slice(2);
const { program, options } = deserialize(readFileSync(input));
const build = options.shared ? await compileSharedBenchmark(program) : await compilePreparedBenchmark(program, options);
writeFileSync(output, serialize(build));
