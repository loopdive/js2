// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The calls that the compiler's own JavaScript makes by a reserved name (`value-bridge-abi.ts`), each lowered as an
 * operation of the realm or of the host. In a source of the program the names mean nothing, but for the first two.
 *
 * - (#8980) `RUN_REALM_JOBS()` runs the realm's queued promise jobs: a caller outside the module has no other way to run
 *   what a call queued.
 * - (#9257) `RESUME_REALM()` runs what is due: the host of a program with timers calls it.
 * - (#9168) `EXCHANGE_CALL(unit)` hands a number to the page and answers its reply.
 * - (#10218) `ENGINE_CALL(operation, number)` calls the QuickJS in the program.
 * - (#9387) `RANDOM_CALL()` answers random bits of the host.
 * - (#9287) `host-io.ts` and `system-calls.ts` name those that ask the host of a command.
 * - (#9300) `TEXT_CALLS` fill and read a string one code unit at a time, without a string per unit.
 * - (#9314) `MAILBOX_CALLS` and `ADDRESS_CALL` let a whole string cross at once.
 * - (#9315) The rest is what the library behind `lockdown` and `harden` cannot say in JavaScript.
 */
import { ts } from "../../ts-api.js";
import { HOST_RANDOM, RANDOM_CALL } from "../../shared/contracts/host-random.js";
import { CODEC, CODEC_CALL, ENGINE, ENGINE_CALL } from "../../shared/contracts/engine-abi.js";
import { INTL_CALL, INTL_EXCHANGE } from "../../shared/contracts/direct-intl.js";
import { EXCHANGE_CALL, PAGE_EXCHANGE } from "../../shared/contracts/page-abi.js";
import { ENDING_FUNCTIONS } from "../../shared/contracts/host-io.js";
import { systemFunctions } from "../../shared/contracts/system-calls.js";
import {
  ADDRESS_CALL,
  MAILBOX_CALLS,
  TEXT_ADDRESS,
  TEXT_FROM_MAILBOX,
  TEXT_TO_MAILBOX,
} from "../../shared/contracts/text-copy-abi.js";
import {
  COMPONENT_CALL,
  COMPONENT_INVOKE,
  BUILT_IN_KEYS,
  BUILT_IN_LINK,
  BUILT_INS,
  DEFINE_RECORD_FIELD,
  FREEZE_BUILT_INS,
  MARK_HARDENED,
  RESUME_REALM,
  RUN_REALM_JOBS,
  TEXT_CALLS,
  UNMARK_HARDENED,
} from "../../shared/contracts/value-bridge-abi.js";
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import { emitDefineDataProperty } from "../objects/define-data-property.js";
import type { IrFunctionBuilder } from "../builder.js";
import { type LaneResolver, onPreparedDynamicLane } from "../functions/prepared-lane.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../callable-bindings.js";
import { irDynamic, type IrType, type IrValueId, irVal } from "../nodes.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { irBool } from "../numeric/boolean-brand.js";
import { coerceIrToNumber } from "../numeric/numeric-slot-coercion.js";
import { REALM_DRAIN_JOBS_HELPER, REALM_RESUME_HELPER } from "../program/dynamic-realm-calls.js";
import { isNodeLibraryFile } from "../../shared/contracts/node-library-files.js";
import { holdsBuiltins } from "../realm-library/program-parts.js";

interface CompilerCallHost {
  readonly builder: IrFunctionBuilder;
  readonly resolver?: LaneResolver & { realmJobs?(): boolean };
}

/** Lowers a call whose arguments are `args`, of the types `params`; it answers a value, or nothing. */
interface CompilerCall {
  /** Without them every argument is a number. */
  readonly params?: readonly IrType[];
  readonly emit: (host: CompilerCallHost, args: readonly IrValueId[]) => IrValueId | null;
}

const TEXT = irDynamic();
const F64 = irVal({ kind: "f64" });
const I32 = irVal({ kind: "i32" });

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

/** An operation of the realm or of the host that takes the arguments as they are. */
const directCall = (contract: string, params: CompilerCall["params"], result: IrType | null): CompilerCall => ({
  params,
  emit: ({ builder }, args) => builder.emitCall(irIntrinsicFuncRef(contract), args, result),
});

const jobsCall = (helper: string): CompilerCall => ({
  params: [],
  emit: ({ builder, resolver }) => {
    if (resolver?.realmJobs?.() === true) builder.emitCall(irRuntimeFuncRef(helper), [], null);
    return null;
  },
});

/** What the program's host answers: numbers for numbers. */
const HOST_CALLS = {
  [EXCHANGE_CALL]: PAGE_EXCHANGE,
  [INTL_CALL]: INTL_EXCHANGE,
  [CODEC_CALL]: CODEC,
  [ENGINE_CALL]: ENGINE,
  [COMPONENT_CALL]: COMPONENT_INVOKE,
  [RANDOM_CALL]: HOST_RANDOM,
  ...ENDING_FUNCTIONS,
};

/** `ir-option/compile.ts` may add these to a source of the program. */
const JOB_CALLS: ReadonlyMap<string, CompilerCall> = new Map([
  [RUN_REALM_JOBS, jobsCall(REALM_DRAIN_JOBS_HELPER)],
  [RESUME_REALM, jobsCall(REALM_RESUME_HELPER)],
]);

const ARRAY = irDynamic(JS_TAG_IDS.Object);

const COMPILER_CALLS: ReadonlyMap<string, CompilerCall> = new Map<string, CompilerCall>([
  ...Object.entries(HOST_CALLS).map(([name, contract]) => [name, directCall(contract, undefined, F64)] as const),
  ...systemFunctions({ number: F64, bytes: irDynamic(), text: TEXT }).map(
    ([name, { contract, params }]) => [name, directCall(contract, params, F64)] as const,
  ),
  [TEXT_CALLS.create, directCall("js.object.string-buffer", [F64], TEXT)],
  [TEXT_CALLS.put, directCall("js.object.string-buffer-put", [TEXT, F64, F64], null)],
  [
    TEXT_CALLS.unitAt,
    {
      params: [TEXT, I32],
      emit: ({ builder }, [text, index]) => {
        const native = builder.emitIntrinsic("js.value.as_string", [builder.emitCoerceToExternref(text!)]);
        return builder.emitCall(irIntrinsicFuncRef("js.object.string-char-code-at"), [native, index!], F64);
      },
    },
  ],
  [
    DEFINE_RECORD_FIELD,
    {
      params: [irDynamic(), TEXT, irDynamic()],
      emit: ({ builder }, args) => {
        const [record, key, value] = args.map((arg) => builder.emitCoerceToExternref(arg));
        emitDefineDataProperty(builder, record!, key!, value!, FULL_DATA_DESCRIPTOR);
        return null;
      },
    },
  ],
  [ADDRESS_CALL, directCall(TEXT_ADDRESS, [TEXT], F64)],
  [MAILBOX_CALLS.receive, directCall(TEXT_FROM_MAILBOX, [TEXT], null)],
  [MAILBOX_CALLS.send, directCall(TEXT_TO_MAILBOX, [TEXT], null)],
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
  holdsBuiltins(source) || isNodeLibraryFile(source.fileName);

/** The call's result, null when it has none, or `undefined` for a call that is no {@link CompilerCall}. */
export function lowerCompilerCall<Host extends CompilerCallHost>(
  call: ts.CallExpression,
  host: Host,
  lower: (argument: ts.Expression, host: Host, type: IrType) => IrValueId,
): IrValueId | null | undefined {
  const { expression, arguments: args } = call;
  const { builder, resolver } = host;
  if (!ts.isIdentifier(expression) || !onPreparedDynamicLane(resolver)) return undefined;
  const jobs = JOB_CALLS.get(expression.text);
  const operation = jobs ?? (isCompilerSource(call.getSourceFile()) ? COMPILER_CALLS.get(expression.text) : undefined);
  if (!operation) return undefined;
  const numberOf = (argument: ts.Expression): IrValueId => {
    const value = lower(argument, host, F64);
    // The compiler's own libraries pass numbers only, which untyped code may hold as a dynamic value.
    if (builder.typeOf(value).kind === "dynamic") return builder.emitDynToNumber(value);
    return coerceIrToNumber(builder, value, F64, true) ?? value;
  };
  const operands = (operation.params ?? args.map(() => F64)).map((type, index) => {
    if (type !== F64 && type !== I32) return lower(args[index]!, host, type);
    const number = numberOf(args[index]!);
    return type === I32 ? builder.emitUnary("i32.trunc_sat_f64_s", number, I32) : number;
  });
  return operation.emit(host, operands);
}
