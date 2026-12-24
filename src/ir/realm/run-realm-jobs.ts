// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8980) The value bridge's `RUN_REALM_JOBS()`, lowered as the run of the realm's queued promise jobs: a caller outside
 * the module has no other way to run what a call queued. `ir-option/compile.ts` refuses a program that uses the prefix.
 */
import { ts } from "../../ts-api.js";
import { RUN_REALM_JOBS } from "../../shared/contracts/value-bridge-abi.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import { REALM_DRAIN_JOBS_HELPER } from "../program/dynamic-realm-calls.js";

interface RealmJobsHost {
  readonly builder: IrFunctionBuilder;
  readonly resolver?: { realmJobs?(): boolean };
}

export function lowerRunRealmJobs(call: ts.CallExpression, { builder, resolver }: RealmJobsHost): boolean {
  if (!ts.isIdentifier(call.expression) || call.expression.text !== RUN_REALM_JOBS) return false;
  if (resolver?.realmJobs?.() === true) builder.emitCall(irRuntimeFuncRef(REALM_DRAIN_JOBS_HELPER), [], null);
  return true;
}
