// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) One compile as the census sees it: the analysis that it lowered with, and the IR that it handed to its
// backend. Both come from the compile itself, whichever front door started it.
import { type ObjectAnalysis, subscribeObjectAnalysis } from "../../../src/ir/classes/sealed-program.ts";
import { subscribePreparedIrProgram } from "../../../src/ir/prepared-program/program-observation.ts";
import type { PreparedIrProgram } from "../../../src/ir/program/prepared-contracts.ts";

export interface ObservedCompile {
  /**
   * Undefined where the compile got no facts of its objects: a library, a program on one, one that the flow gives up
   * on, or one without an object that can have a layout.
   */
  readonly analysis: ObjectAnalysis | undefined;
  readonly program: PreparedIrProgram;
}

/**
 * Listens until `stop`, which gives the compiles that reached their backend, in their order. A program that is prepared
 * again (with a library, or for a second backend) is there once for each.
 *
 * A preparation asks for the facts of its objects before it ends, and each that asks is told what it gets, also that it
 * gets none: so what was told last when a program is prepared is its own, and the next one starts with nothing.
 */
export function observeCompiles(): { stop(): readonly ObservedCompile[] } {
  const seen: ObservedCompile[] = [];
  const analysisOf = new Map<string, ObjectAnalysis | undefined>();
  let latest: ObjectAnalysis | undefined;
  const stops = [
    subscribeObjectAnalysis((analysis) => {
      latest = analysis;
    }),
    subscribePreparedIrProgram(({ phase, program, programId }) => {
      if (phase === "prepared") {
        analysisOf.set(programId, latest);
        latest = undefined;
      }
      if (phase === "emission-started") seen.push({ analysis: analysisOf.get(programId), program });
    }),
  ];
  return {
    stop() {
      for (const stop of stops) stop();
      return seen;
    },
  };
}
