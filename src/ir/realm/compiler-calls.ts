// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The calls that the compiler's own JavaScript makes by a reserved name (`value-bridge-abi.ts`), each lowered as an
 * operation of the realm. (#8980) The value bridge's `RUN_REALM_JOBS()` runs the queued promise jobs: a caller outside
 * the module has no other way to run what a call queued. (#9300) Its `TEXT_CALLS` fill and read a string one code unit at
 * a time, without a string per unit. (#9315) The others are what the library behind `lockdown` and `harden` cannot say in
 * JavaScript. In a source of the program the names mean nothing.
 */
import { ts } from "../../ts-api.js";
import {
  BUILT_IN_KEYS,
  BUILT_IN_LINK,
  BUILT_INS,
  FREEZE_BUILT_INS,
  isValueBridgeFile,
  MARK_HARDENED,
  RUN_REALM_JOBS,
  TEXT_CALLS,
  UNMARK_HARDENED,
} from "../../shared/contracts/value-bridge-abi.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../callable-bindings.js";
import { irDynamic, type IrType, type IrValueId, irVal } from "../nodes.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { irBool } from "../numeric/boolean-brand.js";
import { isLibrarySource } from "../realm-library/program-parts.js";
import { REALM_DRAIN_JOBS_HELPER } from "../program/dynamic-realm-calls.js";

interface CompilerCallHost {
  readonly builder: IrFunctionBuilder;
  readonly resolver?: { realmJobs?(): boolean };
}

/** Lowers a call whose arguments are `args`, of the types `params`; it answers a value, or nothing. */
interface CompilerCall {
  readonly params: readonly IrType[];
  readonly emit: (host: CompilerCallHost, args: readonly IrValueId[]) => IrValueId | null;
}

const TEXT = irDynamic();
const F64 = irVal({ kind: "f64" });

/** `js.object.freeze-built-ins`, for the option `freezeBuiltIns` and for `lockdown`, which leaves the global object. */
export function emitFreezeBuiltIns(builder: IrFunctionBuilder, keepsGlobalObject: boolean): void {
  const keeps = builder.emitConst({ kind: "bool", value: keepsGlobalObject }, irBool());
  builder.emitCall(irIntrinsicFuncRef("js.object.freeze-built-ins"), [keeps], null);
}

const hardenMark = (value: boolean): CompilerCall => ({
  params: [irDynamic()],
  emit: ({ builder }, [object]) => {
    const flag = builder.emitConst({ kind: "bool", value }, irBool());
    const had = builder.emitCall(
      irIntrinsicFuncRef("js.object.harden-mark"),
      [builder.emitCoerceToExternref(object!), flag],
      irBool(),
    )!;
    return builder.emitBox(had, irDynamic(JS_TAG_IDS.Boolean));
  },
});

/** What the realm answers about the built-ins, or about the one that is the argument. */
const answerOf = (
  feature: "js.object.built-ins" | "js.object.built-in-keys" | "js.object.built-in-link",
  params: readonly IrType[],
  type: IrType,
): CompilerCall => ({
  params,
  emit: ({ builder }, args) =>
    builder.emitCall(
      irIntrinsicFuncRef(feature),
      args.map((arg) => builder.emitCoerceToExternref(arg)),
      type,
    ),
});

/** An operation of the realm on a string, which takes the arguments as they are. */
const textCall = (
  contract: "js.object.string-buffer" | "js.object.string-buffer-put",
  params: readonly IrType[],
  result: IrType | null,
): CompilerCall => ({
  params,
  emit: ({ builder }, args) => builder.emitCall(irIntrinsicFuncRef(contract), args, result),
});

const ARRAY = irDynamic(JS_TAG_IDS.Object);

const COMPILER_CALLS: ReadonlyMap<string, CompilerCall> = new Map<string, CompilerCall>([
  [
    RUN_REALM_JOBS,
    {
      params: [],
      emit: ({ builder, resolver }) => {
        if (resolver?.realmJobs?.() === true) builder.emitCall(irRuntimeFuncRef(REALM_DRAIN_JOBS_HELPER), [], null);
        return null;
      },
    },
  ],
  [TEXT_CALLS.create, textCall("js.object.string-buffer", [F64], TEXT)],
  [TEXT_CALLS.put, textCall("js.object.string-buffer-put", [TEXT, F64, F64], null)],
  [
    TEXT_CALLS.unitAt,
    {
      params: [TEXT, F64],
      emit: ({ builder }, [text, index]) => {
        const place = builder.emitUnary("i32.trunc_sat_f64_s", index!, irVal({ kind: "i32" }));
        return builder.emitCall(irIntrinsicFuncRef("js.object.string-char-code-at"), [text!, place], F64);
      },
    },
  ],
  [BUILT_INS, answerOf("js.object.built-ins", [], ARRAY)],
  [BUILT_IN_KEYS, answerOf("js.object.built-in-keys", [irDynamic()], ARRAY)],
  [BUILT_IN_LINK, answerOf("js.object.built-in-link", [irDynamic()], irDynamic())],
  [
    FREEZE_BUILT_INS,
    {
      params: [],
      emit: ({ builder }) => {
        emitFreezeBuiltIns(builder, true);
        return null;
      },
    },
  ],
  [MARK_HARDENED, hardenMark(true)],
  [UNMARK_HARDENED, hardenMark(false)],
]);

const isCompilerSource = (source: ts.SourceFile): boolean =>
  isLibrarySource(source) || isValueBridgeFile(source.fileName);

/** The call's result, null when it has none, or `undefined` for a call that is no {@link CompilerCall}. */
export function lowerCompilerCall<Host extends CompilerCallHost>(
  call: ts.CallExpression,
  host: Host,
  lower: (argument: ts.Expression, host: Host, type: IrType) => IrValueId,
): IrValueId | null | undefined {
  const { expression } = call;
  const operation = ts.isIdentifier(expression) ? COMPILER_CALLS.get(expression.text) : undefined;
  if (!operation || !isCompilerSource(call.getSourceFile())) return undefined;
  return operation.emit(
    host,
    operation.params.map((type, index) => lower(call.arguments[index]!, host, type)),
  );
}
