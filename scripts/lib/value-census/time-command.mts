// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Measures where a command that compiles spends its time (`times.mts`). The engine samples the command while
// it runs, so the compiler has no clock of its own for this.
import { type Profiler, Session } from "node:inspector";
import { sealedFacts } from "../../../src/ir/classes/sealed-facts.ts";
import type { Times } from "./times.mts";

const COMPILER = new URL("../../../src/", import.meta.url).href;
const FLOW = `${COMPILER}ir/analysis/object-flow/`;
/** The function that states today's facts, as a sample names it. */
const FACTS = { functionName: sealedFacts.name, url: `${COMPILER}ir/classes/sealed-facts.ts` } as const;
const IDLE = "(idle)";
const COLLECTOR = "(garbage collector)";

/** What runs at a sample: the functions that called the one on top count too. */
interface Running {
  readonly compiler: boolean;
  readonly flow: boolean;
  readonly facts: boolean;
}

const NOTHING: Running = { compiler: false, flow: false, facts: false };

/** `timeDeltas`: the microseconds since the sample before. */
export function timesOf({ nodes, samples = [], timeDeltas = [] }: Profiler.Profile): Times {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const callerOf = new Map(nodes.flatMap(({ id, children = [] }) => children.map((child) => [child, id] as const)));
  const runningAt = new Map<number, Running>();
  /** In whatever order the profile lists its functions. */
  const running = (id: number): Running => {
    const found = runningAt.get(id);
    if (found) return found;
    const caller = callerOf.get(id);
    const callers = caller === undefined ? NOTHING : running(caller);
    const { functionName, url } = byId.get(id)!.callFrame;
    const here: Running = {
      // The top of a module has no name: it runs when the compiler is loaded.
      compiler: callers.compiler || (functionName !== "" && url.startsWith(COMPILER)),
      flow: callers.flow || url.startsWith(FLOW),
      facts: callers.facts || (functionName === FACTS.functionName && url === FACTS.url),
    };
    runningAt.set(id, here);
    return here;
  };
  const sums = { all: 0, compiler: 0, collector: 0, flow: 0, facts: 0, factsInFlow: 0 };
  samples.forEach((id, at) => {
    const ms = timeDeltas[at]! / 1000;
    const { compiler, flow, facts } = running(id);
    const name = byId.get(id)!.callFrame.functionName;
    if (name === IDLE) return;
    sums.all += ms;
    if (name === COLLECTOR) sums.collector += ms;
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
