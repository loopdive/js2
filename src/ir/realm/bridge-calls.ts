// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The calls by which the value bridge's source (`value-bridge-handles.ts`) reaches the realm. In any other file
 * the names mean nothing.
 *
 * - (#8980) `RUN_REALM_JOBS()` runs the realm's queued promise jobs: a caller outside the module has no other way to run
 *   what a call queued.
 * - (#9300) `TEXT_CALLS` fill and read a string one code unit at a time, without a string per unit.
 */
import { ts } from "../../ts-api.js";
import { isValueBridgeFile, RUN_REALM_JOBS, TEXT_CALLS } from "../../shared/contracts/value-bridge-abi.js";
import type { IrFunctionBuilder } from "../builder.js";
import { coerceIrValueToExternref } from "../dynamic/value-coercion.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../callable-bindings.js";
import { irDynamic, type IrType, type IrValueId, irVal } from "../nodes.js";
import { REALM_DRAIN_JOBS_HELPER } from "../program/dynamic-realm-calls.js";

interface BridgeCallHost {
  readonly builder: IrFunctionBuilder;
  readonly resolver?: { realmJobs?(): boolean };
}

const F64 = irVal({ kind: "f64" });
const I32 = irVal({ kind: "i32" });
const TEXT = irDynamic();
const STRING: IrType = { kind: "string" };

interface RealmCall {
  readonly contract: string;
  readonly params: readonly IrType[];
  readonly result: IrType | null;
}

const REALM_CALLS: ReadonlyMap<string, RealmCall> = new Map([
  [TEXT_CALLS.create, { contract: "js.object.string-buffer", params: [F64], result: TEXT }],
  [TEXT_CALLS.put, { contract: "js.object.string-buffer-put", params: [TEXT, F64, F64], result: null }],
  [TEXT_CALLS.unitAt, { contract: "js.object.string-char-code-at", params: [STRING, I32], result: F64 }],
]);

/** The call's result, null when it has none, or `undefined` for any other call. */
export function lowerBridgeCall<Host extends BridgeCallHost>(
  call: ts.CallExpression,
  host: Host,
  lower: (argument: ts.Expression, host: Host, type: IrType) => IrValueId,
): IrValueId | null | undefined {
  const { expression } = call;
  if (!ts.isIdentifier(expression) || !isValueBridgeFile(call.getSourceFile().fileName)) return undefined;
  const { builder, resolver } = host;
  if (expression.text === RUN_REALM_JOBS) {
    if (resolver?.realmJobs?.() === true) builder.emitCall(irRuntimeFuncRef(REALM_DRAIN_JOBS_HELPER), [], null);
    return null;
  }
  const operation = REALM_CALLS.get(expression.text);
  if (!operation) return undefined;
  const operands = operation.params.map((type, index) => {
    const argument = call.arguments[index]!;
    if (type === I32) return builder.emitUnary("i32.trunc_sat_f64_s", lower(argument, host, F64), I32);
    if (type === STRING)
      return builder.emitIntrinsic("js.value.as_string", [
        coerceIrValueToExternref(builder, lower(argument, host, TEXT)),
      ]);
    return lower(argument, host, type);
  });
  return builder.emitCall(irIntrinsicFuncRef(operation.contract), operands, operation.result);
}
