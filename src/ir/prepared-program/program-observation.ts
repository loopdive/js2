// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { PreparedIrProgram } from "./program.js";
import type { RuntimeBackend, RuntimeTarget } from "../runtime-manifest.js";
import { subscribers } from "../../shared/subscribers.js";

export interface PreparedIrProgramObservation {
  readonly phase: "prepared" | "accepted" | "emission-started" | "emitted";
  readonly program: PreparedIrProgram;
  readonly programId: string;
  readonly backend: RuntimeBackend;
  readonly target: RuntimeTarget;
}

const observationIds = new WeakMap<PreparedIrProgram, string>();
let nextObservationId = 0;

export function preparedIrProgramObservationId(program: PreparedIrProgram): string {
  const prior = observationIds.get(program);
  if (prior !== undefined) return prior;
  const id = `prepared-ir-observation:${++nextObservationId}`;
  observationIds.set(program, id);
  return id;
}

const observers = subscribers<PreparedIrProgramObservation>();

/** Internal capture seam for independent compiler-order and replay evidence. */
export const subscribePreparedIrProgram = observers.subscribe;

/** Call at the real preparation/acceptance/emission boundary, never from telemetry row repair. */
export function observePreparedIrProgram(event: Omit<PreparedIrProgramObservation, "programId">): void {
  observers.tell(Object.freeze({ ...event, programId: preparedIrProgramObservationId(event.program) }));
}
