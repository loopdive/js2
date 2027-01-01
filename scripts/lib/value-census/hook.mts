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
import { timeCommand } from "./time-command.mts";
import { todaysFacts } from "./todays-facts.mts";
import { todaysStruct } from "./todays-structs.mts";

function checked({ analysis, program }: ObservedCompile, run: RunOptions | undefined): CheckedCensus | undefined {
  if (!analysis) return undefined;
  const { known, isVector, facts } = analysis;
  const answers = answersOf(known, isVector);
  return {
    rows: censusOf(analysis, program, answers),
    run: run && checkAnswers(known, answers, run),
    facts: todaysFacts(known, facts, answersOf(known, isVector, todaysStruct(known, facts))),
  };
}

const asked = process.env[ASKED];
if (asked) {
  const { out, run, times } = JSON.parse(asked) as Asked;
  const observed = observeCompiles();
  const timed = times ? timeCommand() : undefined;
  /** The last compile is the program: one before it is a library that it was built on. */
  const observedAtEnd = (): Observed => {
    // The times are those of the command: the census comes after them.
    const measured = timed?.stop();
    const last = observed.stop().at(-1);
    return { census: last && checked(last, run), times: measured };
  };
  process.on("exit", () => {
    let result: Observed;
    // What the census throws is its own failure, and not one of the command that it watched.
    try {
      result = observedAtEnd();
    } catch (error) {
      result = { failure: error instanceof Error ? (error.stack ?? error.message) : String(error) };
    }
    writeFileSync(out, JSON.stringify(result));
  });
}
