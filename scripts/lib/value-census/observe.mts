// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) One compile as the census sees it: the analysis that it lowered with, and the IR that it handed to its
// backend. Both come from the compile itself, whichever front door started it.
import { type ProgramObjects, subscribeProgramObjects } from "../../../src/ir/classes/sealed-program.ts";
import { subscribePreparedIrProgram } from "../../../src/ir/prepared-program/program-observation.ts";
import type { PreparedIrProgram } from "../../../src/ir/program/prepared-contracts.ts";

export interface ObservedCompile {
  /** Undefined where the compile ran no analysis of its objects: a library, or a program that cannot have layouts. */
  readonly objects: ProgramObjects | undefined;
  readonly program: PreparedIrProgram;
}

/**
 * Listens until `stop`, which gives the compiles that reached their backend, in their order. A program that is prepared
 * again (with a library, or for a second backend) is there once for each.
 */
export function observeCompiles(): { stop(): readonly ObservedCompile[] } {
  const seen: ObservedCompile[] = [];
  const objectsOf = new Map<string, ProgramObjects | undefined>();
  let latest: ProgramObjects | undefined;
  const stops = [
    subscribeProgramObjects((objects) => {
      latest = objects;
    }),
    subscribePreparedIrProgram(({ phase, program, programId }) => {
      // The analysis of a program runs before its preparation ends, and that of the next one after it.
      if (phase === "prepared") {
        objectsOf.set(programId, latest);
        latest = undefined;
      }
      if (phase === "emission-started") seen.push({ objects: objectsOf.get(programId), program });
    }),
  ];
  return {
    stop() {
      for (const stop of stops) stop();
      return seen;
    },
  };
}
