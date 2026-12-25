// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The calls that the compiler's own JavaScript makes by a reserved name (`value-bridge-abi.ts`), each lowered as an
 * operation of the realm. (#8980) The value bridge's `RUN_REALM_JOBS()` runs the queued promise jobs: a caller outside
 * the module has no other way to run what a call queued. (#9315) The others are what the library behind `lockdown` and
 * `harden` cannot say in JavaScript. In a source of the program the names mean nothing.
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
  UNMARK_HARDENED,
} from "../../shared/contracts/value-bridge-abi.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../callable-bindings.js";
import { irDynamic, type IrType, type IrValueId } from "../nodes.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { irBool } from "../numeric/boolean-brand.js";
import { isLibrarySource } from "../realm-library/program-parts.js";
import { REALM_DRAIN_JOBS_HELPER } from "../program/dynamic-realm-calls.js";

interface CompilerCallHost {
  readonly builder: IrFunctionBuilder;
  readonly resolver?: { realmJobs?(): boolean };
}

/** Lowers a call whose arguments are the dynamic values `args`; it answers a value as JavaScript's own, or nothing. */
type CompilerCall = (host: CompilerCallHost, args: readonly IrValueId[]) => IrValueId | null;

/** `js.object.freeze-built-ins`, for the option `freezeBuiltIns` and for `lockdown`, which leaves the global object. */
export function emitFreezeBuiltIns(builder: IrFunctionBuilder, keepsGlobalObject: boolean): void {
  const keeps = builder.emitConst({ kind: "bool", value: keepsGlobalObject }, irBool());
  builder.emitCall(irIntrinsicFuncRef("js.object.freeze-built-ins"), [keeps], null);
}

const hardenMark =
  (value: boolean): CompilerCall =>
  ({ builder }, [object]) => {
    const flag = builder.emitConst({ kind: "bool", value }, irBool());
    const had = builder.emitCall(
      irIntrinsicFuncRef("js.object.harden-mark"),
      [builder.emitCoerceToExternref(object!), flag],
      irBool(),
    )!;
    return builder.emitBox(had, irDynamic(JS_TAG_IDS.Boolean));
  };

const answerOf =
  (
    feature: "js.object.built-ins" | "js.object.built-in-keys" | "js.object.built-in-link",
    type: IrType,
  ): CompilerCall =>
  ({ builder }, args) =>
    builder.emitCall(
      irIntrinsicFuncRef(feature),
      args.map((arg) => builder.emitCoerceToExternref(arg)),
      type,
    );

const ARRAY = irDynamic(JS_TAG_IDS.Object);

const COMPILER_CALLS: ReadonlyMap<string, CompilerCall> = new Map<string, CompilerCall>([
  [
    RUN_REALM_JOBS,
    ({ builder, resolver }) => {
      if (resolver?.realmJobs?.() === true) builder.emitCall(irRuntimeFuncRef(REALM_DRAIN_JOBS_HELPER), [], null);
      return null;
    },
  ],
  [BUILT_INS, answerOf("js.object.built-ins", ARRAY)],
  [BUILT_IN_KEYS, answerOf("js.object.built-in-keys", ARRAY)],
  [BUILT_IN_LINK, answerOf("js.object.built-in-link", irDynamic())],
  [
    FREEZE_BUILT_INS,
    ({ builder }) => {
      emitFreezeBuiltIns(builder, true);
      return null;
    },
  ],
  [MARK_HARDENED, hardenMark(true)],
  [UNMARK_HARDENED, hardenMark(false)],
]);

const isCompilerSource = (source: ts.SourceFile): boolean =>
  isLibrarySource(source) || isValueBridgeFile(source.fileName);

export function compilerCallOf({ expression }: ts.CallExpression): CompilerCall | undefined {
  const call = ts.isIdentifier(expression) ? COMPILER_CALLS.get(expression.text) : undefined;
  return call && isCompilerSource(expression.getSourceFile()) ? call : undefined;
}
