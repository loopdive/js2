// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Where a command that compiles spends its time, as far as the choice of #10773 needs it: in the flow of the
// program's objects, and in stating today's facts from it. The engine samples the command while it runs, so the
// compiler has no clock of its own for this.
import { type Profiler, Session } from "node:inspector";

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

const COMPILER = new URL("../../../src/", import.meta.url).href;
const FLOW = `${COMPILER}ir/analysis/object-flow/`;
const FACTS = { functionName: "sealedFacts", url: `${COMPILER}ir/classes/sealed-facts.ts` } as const;
const IDLE = "(idle)";
const COLLECTOR = "(garbage collector)";

/** What runs at a sample: the functions that called the one on top count too. */
interface Running {
  readonly compiler: boolean;
  readonly flow: boolean;
  readonly facts: boolean;
}

const NOTHING: Running = { compiler: false, flow: false, facts: false };

/** `nodes`: each function before those that it calls. `timeDeltas`: the microseconds since the sample before. */
function timesOf({ nodes, samples = [], timeDeltas = [] }: Profiler.Profile): Times {
  const runningAt = new Map<number, Running>();
  const names = new Map<number, string>();
  for (const { id, callFrame, children = [] } of nodes) {
    const { functionName, url } = callFrame;
    const callers = runningAt.get(id) ?? NOTHING;
    const running: Running = {
      // The top of a module has no name: it runs when the compiler is loaded.
      compiler: callers.compiler || (functionName !== "" && url.startsWith(COMPILER)),
      flow: callers.flow || url.startsWith(FLOW),
      facts: callers.facts || (functionName === FACTS.functionName && url === FACTS.url),
    };
    runningAt.set(id, running);
    names.set(id, functionName);
    for (const child of children) runningAt.set(child, running);
  }
  const sums = { all: 0, compiler: 0, collector: 0, flow: 0, facts: 0, factsInFlow: 0 };
  samples.forEach((id, at) => {
    const ms = timeDeltas[at]! / 1000;
    const { compiler, flow, facts } = runningAt.get(id)!;
    if (names.get(id) === IDLE) return;
    sums.all += ms;
    if (names.get(id) === COLLECTOR) sums.collector += ms;
    if (compiler) sums.compiler += ms;
    if (flow) sums.flow += ms;
    if (facts) sums.facts += ms;
    if (facts && flow) sums.factsInFlow += ms;
  });
  return sums;
}

/** Samples this process until `stop`, which gives the times of what ran in between. */
export function timeCommand(): { stop(): Times } {
  const session = new Session();
  session.connect();
  session.post("Profiler.enable");
  session.post("Profiler.start");
  return {
    stop() {
      let profile: Profiler.Profile | undefined;
      // A session of the same thread answers before `post` returns.
      session.post("Profiler.stop", (_error, stopped) => {
        profile = stopped?.profile;
      });
      session.disconnect();
      if (!profile) throw new Error("the engine gave no profile of the command");
      return timesOf(profile);
    },
  };
}
