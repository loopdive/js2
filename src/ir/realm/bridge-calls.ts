// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The calls by which the sources that `ir-option/compile.ts` joins to a program reach its realm and its host. That
 * module refuses a program that uses their prefix.
 *
 * - (#8980) `RUN_REALM_JOBS()` runs the realm's queued promise jobs: a caller outside the module has no other way to run
 *   what a call queued.
 * - (#9257) `RESUME_REALM()` runs what is due: the host of a program with timers calls it.
 * - (#9168) `EXCHANGE_CALL(unit)` hands a number to the page and answers its reply.
 * - (#9287) `host-io.ts` and `system-calls.ts` name those that ask the host of a command.
 * - (#9300) `TEXT_CALLS` fill and read a string one code unit at a time, without a string per unit.
 * - (#9314) `MAILBOX_CALLS` and `ADDRESS_CALL` let a whole string cross at once.
 */
import { ts } from "../../ts-api.js";
import { EXCHANGE_CALL, PAGE_EXCHANGE } from "../../shared/contracts/page-abi.js";
import { ENDING_FUNCTIONS } from "../../shared/contracts/host-io.js";
import { SYSTEM_FUNCTIONS } from "../../shared/contracts/system-calls.js";
import {
  ADDRESS_CALL,
  MAILBOX_CALLS,
  TEXT_ADDRESS,
  TEXT_FROM_MAILBOX,
  TEXT_TO_MAILBOX,
} from "../../shared/contracts/text-copy-abi.js";
import { RESUME_REALM, RUN_REALM_JOBS, TEXT_CALLS } from "../../shared/contracts/value-bridge-abi.js";
import type { IrFunctionBuilder } from "../builder.js";
import { coerceIrValueToExternref } from "../dynamic/value-coercion.js";
import { coerceIrToNumber } from "../numeric/numeric-slot-coercion.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../callable-bindings.js";
import { irDynamic, type IrType, type IrValueId, irVal } from "../nodes.js";
import { REALM_DRAIN_JOBS_HELPER, REALM_RESUME_HELPER } from "../program/dynamic-realm-calls.js";

interface BridgeCallHost {
  readonly builder: IrFunctionBuilder;
  readonly resolver?: { realmJobs?(): boolean };
}

const F64 = irVal({ kind: "f64" });
const I32 = irVal({ kind: "i32" });
const TEXT = irDynamic();
const STRING: IrType = { kind: "string" };

interface RuntimeCall {
  readonly contract: string;
  /** Without them every argument is a number. */
  readonly params?: readonly IrType[];
  readonly result: IrType | null;
}

/** What the program's host answers: numbers for numbers. */
const HOST_CALLS = { [EXCHANGE_CALL]: PAGE_EXCHANGE, ...ENDING_FUNCTIONS, ...SYSTEM_FUNCTIONS };

const RUNTIME_CALLS: ReadonlyMap<string, RuntimeCall> = new Map<string, RuntimeCall>([
  ...Object.entries(HOST_CALLS).map(([name, contract]) => [name, { contract, result: F64 }] as const),
  [TEXT_CALLS.create, { contract: "js.object.string-buffer", params: [F64], result: TEXT }],
  [TEXT_CALLS.put, { contract: "js.object.string-buffer-put", params: [TEXT, F64, F64], result: null }],
  [TEXT_CALLS.unitAt, { contract: "js.object.string-char-code-at", params: [STRING, I32], result: F64 }],
  [ADDRESS_CALL, { contract: TEXT_ADDRESS, params: [TEXT], result: F64 }],
  [MAILBOX_CALLS.receive, { contract: TEXT_FROM_MAILBOX, params: [TEXT], result: null }],
  [MAILBOX_CALLS.send, { contract: TEXT_TO_MAILBOX, params: [TEXT], result: null }],
]);

const JOB_CALLS: ReadonlyMap<string, string> = new Map([
  [RUN_REALM_JOBS, REALM_DRAIN_JOBS_HELPER],
  [RESUME_REALM, REALM_RESUME_HELPER],
]);

/** The call's result, null when it has none, or `undefined` for any other call. */
export function lowerBridgeCall<Host extends BridgeCallHost>(
  { expression, arguments: args }: ts.CallExpression,
  host: Host,
  lower: (argument: ts.Expression, host: Host, type: IrType) => IrValueId,
): IrValueId | null | undefined {
  if (!ts.isIdentifier(expression)) return undefined;
  const { builder, resolver } = host;
  const jobs = JOB_CALLS.get(expression.text);
  if (jobs !== undefined) {
    if (resolver?.realmJobs?.() === true) builder.emitCall(irRuntimeFuncRef(jobs), [], null);
    return null;
  }
  const call = RUNTIME_CALLS.get(expression.text);
  if (!call) return undefined;
  const numberOf = (argument: ts.Expression): IrValueId => {
    const value = lower(argument, host, F64);
    // The compiler's own libraries pass numbers only, which untyped code may hold as a dynamic value.
    if (builder.typeOf(value).kind === "dynamic") return builder.emitDynToNumber(value);
    return coerceIrToNumber(builder, value, F64, true) ?? value;
  };
  const operands = (call.params ?? args.map(() => F64)).map((type, index) => {
    if (type === TEXT) return lower(args[index]!, host, type);
    if (type === STRING)
      return builder.emitIntrinsic("js.value.as_string", [
        coerceIrValueToExternref(builder, lower(args[index]!, host, TEXT)),
      ]);
    const number = numberOf(args[index]!);
    return type === I32 ? builder.emitUnary("i32.trunc_sat_f64_s", number, I32) : number;
  });
  return builder.emitCall(irIntrinsicFuncRef(call.contract), operands, call.result);
}
