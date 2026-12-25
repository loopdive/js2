#!/usr/bin/env -S npx tsx
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9022) The large run behind `tests/issue-9022-forced-misses.test.ts`: every program of the seeds `<first>` to
 * `<last>`, on both backends, with and without types, and with run-time checks forced to miss. Prints each form whose
 * answers differ from the JS engine's and exits 1 if there is one. A program takes about 20 seconds.
 *
 *   npx tsx scripts/random-forced-misses.mts <first> <last>
 */
import {
  answers,
  MISSES,
  objectProgram,
  prototypeProgram,
  typedProgram,
} from "../tests/helpers/forced-miss-programs.js";

const FUNCTIONS_PER_PROGRAM = 6;
const [first = Number.NaN, last = Number.NaN] = process.argv.slice(2).map(Number);
if (!(first <= last)) throw new Error("usage: random-forced-misses.mts <first seed> <last seed>");

let programs = 0;
let wrong = 0;
const report = (line: string): void => {
  wrong++;
  console.log(line);
};

for (let seed = first; seed <= last; seed += FUNCTIONS_PER_PROGRAM)
  for (const [kind, program] of Object.entries({
    object: objectProgram,
    prototype: prototypeProgram,
    typed: typedProgram,
  }))
    for (const target of ["standalone", "linear"] as const) {
      programs++;
      const at = `${kind} program of seed ${seed} on ${target}`;
      try {
        const { engine, forms } = await answers(program(seed, FUNCTIONS_PER_PROGRAM), target, MISSES);
        for (const { form, values } of forms)
          values.forEach((value, i) => {
            if (!Object.is(value, engine[i])) report(`${at} (${form}): function ${i} is ${value}, not ${engine[i]}`);
          });
      } catch (error) {
        report(`${at}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
console.log(`${programs} programs, ${wrong} wrong`);
process.exitCode = wrong === 0 ? 0 : 1;
