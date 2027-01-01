// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Where a command that compiles spends its time, as far as the choice of #10773 needs it: in the flow of the
// program's objects, and in stating today's facts from it. `time-command.mts` measures them.
import { share } from "./table.mts";

/** Milliseconds. */
export interface Times {
  /** That the command ran, without the time that it waited. */
  readonly all: number;
  /** Of that, with a function of the compiler running: the rest loads the compiler, or is the collector's. */
  readonly compiler: number;
  /** In the garbage collector, which the engine counts for no function. */
  readonly collector: number;
  /** With a function of the flow running, whoever called it: the flow answers when it is asked. */
  readonly flow: number;
  /** Below `sealedFacts`, which states today's facts; and how much of that with a function of the flow running. */
  readonly facts: number;
  readonly factsInFlow: number;
}

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

export function timesLine({ all, compiler, collector, flow, facts, factsInFlow }: Times): string {
  const ofCompiler = (ms: number): string => `${seconds(ms)}${share(ms, compiler)}`;
  return (
    `times: the compiler ran ${seconds(compiler)} of the command's ${seconds(all)} (collector ${seconds(collector)}); ` +
    `of the compiler's time, the flow ${ofCompiler(flow)}, stating today's facts ${ofCompiler(facts)}, ` +
    `${seconds(factsInFlow)} of that in the flow`
  );
}
