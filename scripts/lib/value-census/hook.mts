// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Loaded before a command that compiles (`node --import tsx --import <this file> <command>`): when the command
// ends, the census of the program that it compiled is in the file that the variable VALUE_CENSUS names. The command
// itself is unchanged, so the census is that of the compiler's real front door.
import { writeFileSync } from "node:fs";
import { answersOf } from "./answers.mts";
import { ASKED, type Asked, type CheckedCensus, type Observed } from "./asked.mts";
import { censusOf } from "./census.mts";
import { type ObservedCompile, observeCompiles } from "./observe.mts";
import { checkAnswers, type RunOptions } from "./run-check.mts";
import { timeCommand } from "./times.mts";
import { todaysFacts } from "./todays-facts.mts";

function checked({ objects, program }: ObservedCompile, run: RunOptions | undefined): CheckedCensus | undefined {
  if (!objects) return undefined;
  const { types, isVector, facts } = objects;
  const answers = answersOf(types, isVector);
  return {
    rows: censusOf(objects, program, answers),
    run: run && checkAnswers(types, answers, run),
    facts: todaysFacts(types, facts, answers),
  };
}

const asked = process.env[ASKED];
if (asked) {
  const { out, run, times } = JSON.parse(asked) as Asked;
  const observed = observeCompiles();
  const timed = times ? timeCommand() : undefined;
  process.on("exit", () => {
    // The times are those of the command: the census comes after them.
    const measured = timed?.stop();
    const compiles = observed.stop();
    const last = compiles.at(-1);
    const result: Observed = { compiles: compiles.length, census: last && checked(last, run), times: measured };
    writeFileSync(out, JSON.stringify(result));
  });
}
