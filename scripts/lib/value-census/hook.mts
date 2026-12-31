// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Loaded before a command that compiles (`node --import tsx --import <this file> <command>`): when the command
// ends, the census of each compile that it made is in the file that VALUE_CENSUS_OUT names. The command itself is
// unchanged, so the census is that of the compiler's real front door. With VALUE_CENSUS_RUN, each program is also run
// in Node, followed by the text of that variable, and its census has what the run says of the answers. With
// VALUE_CENSUS_TIMES, the file also has where the command spent its time.
import { writeFileSync } from "node:fs";
import { answersOf } from "./answers.mts";
import { type Census, censusOf } from "./census.mts";
import { type ObservedCompile, observeCompiles } from "./observe.mts";
import { checkAnswers, type RunCheck } from "./run-check.mts";
import { type Times, timeCommand } from "./times.mts";
import { type FactsCheck, todaysFacts } from "./todays-facts.mts";

export const OUT = "VALUE_CENSUS_OUT";
export const RUN = "VALUE_CENSUS_RUN";
export const TIMES = "VALUE_CENSUS_TIMES";

/** Empty where the compile ran no analysis of its objects: a library, or a program without any to give fields. */
export type CheckedCensus = Partial<Census> & { readonly run?: RunCheck; readonly facts?: FactsCheck };

/** What the hook writes of one command: its compiles in their order, and its times where they were asked for. */
export interface Observed {
  readonly compiles: readonly CheckedCensus[];
  readonly times?: Times;
}

/** `drive`: what runs the program once it is loaded, or undefined for no run. */
function checked({ objects, program }: ObservedCompile, drive: string | undefined): CheckedCensus {
  if (!objects) return {};
  const { types, isVector, facts } = objects;
  const answers = answersOf(types, isVector);
  return {
    ...censusOf(objects, program, answers),
    run: drive === undefined ? undefined : checkAnswers(types, answers, drive),
    facts: facts && todaysFacts(types, facts, answers),
  };
}

const out = process.env[OUT];
if (out) {
  const drive = process.env[RUN];
  const observed = observeCompiles();
  const timed = process.env[TIMES] === undefined ? undefined : timeCommand();
  process.on("exit", () => {
    // The times are those of the command: the census comes after them.
    const times = timed?.stop();
    const compiles = observed.stop().map((compile) => checked(compile, drive));
    writeFileSync(out, JSON.stringify({ compiles, times } satisfies Observed));
  });
}
