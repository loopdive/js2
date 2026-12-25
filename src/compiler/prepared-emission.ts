// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  acceptPreparedIrProgram,
  emitAcceptedIrProgram,
  verifyEmittedLayout,
} from "../ir/prepared-program/program-consumer.js";
import type { LibraryLink } from "../ir/prepared-program/program-startup-adapter.js";
import type { PreparedIrBackendOptions, PreparedIrProgram } from "../ir/prepared-program/program.js";
import { validatePreparedStage } from "../ir/program/prepared-validator.js";
import { assertPhysicalModule } from "../wasm/physical/validate-module.js";
import { IrProgramDriverInvariantError, type IrProgramDriverResult } from "./ir-program-result.js";

/** The backend's half of a compile, for a program of any source language. */
export function emitPreparedProgram(
  program: PreparedIrProgram,
  options: PreparedIrBackendOptions,
  link?: LibraryLink,
): IrProgramDriverResult {
  const accepted = acceptPreparedIrProgram(program, options);
  if (accepted.kind === "invariant") throw new IrProgramDriverInvariantError(accepted);
  if (accepted.kind === "unsupported")
    return Object.freeze({
      kind: "unsupported",
      phase: "acceptance",
      failure: accepted,
    });
  // C authenticates and consumes this exact token once. Exceptions stay fatal.
  const emission = emitAcceptedIrProgram(accepted, link);
  validatePreparedStage("physical module", () => {
    assertPhysicalModule(emission.module);
    verifyEmittedLayout(emission);
  });
  return Object.freeze({ kind: "emitted", program, emission });
}
