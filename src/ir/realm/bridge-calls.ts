// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The calls by which the sources that `ir-option/compile.ts` joins to a program reach its realm and its host. That
 * module refuses a program that uses their prefix.
 *
 * - (#8980) `RUN_REALM_JOBS()` runs the realm's queued promise jobs: a caller outside the module has no other way to run
 *   what a call queued.
 * - (#9168) `EXCHANGE_CALL(unit)` hands a number to the page and answers its reply.
 */
import { ts } from "../../ts-api.js";
import { EXCHANGE_CALL, PAGE_EXCHANGE } from "../../shared/contracts/page-abi.js";
import { RUN_REALM_JOBS } from "../../shared/contracts/value-bridge-abi.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../callable-bindings.js";
import { type IrType, type IrValueId, irVal } from "../nodes.js";
import { REALM_DRAIN_JOBS_HELPER } from "../program/dynamic-realm-calls.js";

interface BridgeCallHost {
  readonly builder: IrFunctionBuilder;
  readonly resolver?: { realmJobs?(): boolean };
}

const F64 = irVal({ kind: "f64" });

/** The call's result, null when it has none, or `undefined` for any other call. */
export function lowerBridgeCall<Host extends BridgeCallHost>(
  { expression, arguments: [argument] }: ts.CallExpression,
  host: Host,
  lower: (argument: ts.Expression, host: Host, type: IrType) => IrValueId,
): IrValueId | null | undefined {
  if (!ts.isIdentifier(expression)) return undefined;
  const { builder, resolver } = host;
  if (expression.text === EXCHANGE_CALL)
    return builder.emitCall(irIntrinsicFuncRef(PAGE_EXCHANGE), [lower(argument!, host, F64)], F64);
  if (expression.text !== RUN_REALM_JOBS) return undefined;
  if (resolver?.realmJobs?.() === true) builder.emitCall(irRuntimeFuncRef(REALM_DRAIN_JOBS_HELPER), [], null);
  return null;
}
