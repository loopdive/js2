// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The functions js2 has for the code around a program (the Test262 host, js2's part of Node), each under a name no
 * program binds. A call of one is a helper call of the same name, which the dynamic-value legalization writes.
 */
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../callable-bindings.js";
import { irDynamic, type IrType, type IrValueId } from "../nodes.js";
import { emitUnsupportedValue } from "../dynamic/unsupported-value.js";
import { irBool } from "../numeric/boolean-brand.js";
import { demoteToLegacy } from "../outcomes.js";
import { DETACH_ARRAY_BUFFER_ENTRY } from "../program/dynamic-buffer.js";
import { FUNCTION_PARENT, INVALID_REALM_CODE, UNKNOWN_REALM_CODE } from "../program/dynamic-realm-code.js";
import { HAS_SLOT_ENTRY, SLOT_ENTRY, slotHelper } from "../program/dynamic-internal-slots.js";
import { RUN_JOBS_ENTRY } from "../program/dynamic-promise-jobs.js";
import { CREATE_REALM_ENTRY } from "../program/host-realm-entry.js";
import { lowerCreateRealmCall } from "../realm/realm-entry.js";
import { throwRealmError } from "../realm/realm-intrinsics.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";
import {
  ASYNC_CONTEXT_ENTRY,
  PROMISE_HOOKS_ENTRY,
  TRACK_REJECTIONS_ENTRY,
} from "../../shared/contracts/promise-members.js";
import { AGENT_ENTRIES } from "../../shared/contracts/agent-entries.js";
import { EMULATES_UNDEFINED_ENTRY } from "../../shared/contracts/undefined-emulation.js";
import { ts } from "../../ts-api.js";

/** An argument as a carrier. */
type Operand = (argument: ts.Expression) => IrValueId;
type Entry = (expr: ts.CallExpression, builder: IrFunctionBuilder, operand: Operand) => IrValueId;

/** The first argument as a carrier (undefined: none), after the others are evaluated. */
const firstOperand = (args: readonly ts.Expression[], builder: IrFunctionBuilder, operand: Operand): IrValueId => {
  const [first = builder.emitDynUndefined()] = args.map(operand);
  return first;
};

/** (#8168) DetachArrayBuffer of the argument (`dynamic-buffer.ts`); it answers `undefined`. */
const detachArrayBuffer: Entry = ({ arguments: args }, builder, operand) => {
  builder.emitCall(irRuntimeFuncRef(DETACH_ARRAY_BUFFER_ENTRY), [firstOperand(args, builder, operand)], null);
  return builder.emitDynUndefined(JS_TAG_IDS.Undefined);
};

/** (#9098) The queued jobs of promises, run at once; it answers `undefined`. */
const runJobs: Entry = (_expr, builder) => {
  builder.emitCall(irRuntimeFuncRef(RUN_JOBS_ENTRY), [], null);
  return builder.emitDynUndefined(JS_TAG_IDS.Undefined);
};

/**
 * An entry on its one argument, which answers a value: (#4365) the Test262 host's agents (`dynamic-agent-waiters.ts`),
 * (#9327) the watcher of rejections (`dynamic-host-callbacks.ts`), (#9540) the async context
 * (`dynamic-async-context.ts`) and (#9722) the object that emulates `undefined` (`dynamic-undefined-emulation.ts`).
 */
const hostEntry =
  (name: string): Entry =>
  ({ arguments: args }, builder, operand) =>
    builder.emitCall(irRuntimeFuncRef(name), [firstOperand(args, builder, operand)], irDynamic())!;

/** Private calls with a fixed list of operands supplied by the library. */
const hostOperands =
  (name: string): Entry =>
  ({ arguments: args }, builder, operand) =>
    builder.emitCall(irRuntimeFuncRef(name), args.map(operand), irDynamic())!;

/** (#8987) An internal slot of the first argument, which the second, a literal, names (`dynamic-internal-slots.ts`). */
const internalSlot =
  (entry: typeof HAS_SLOT_ENTRY | typeof SLOT_ENTRY): Entry =>
  ({ arguments: [value, slot, ...rest] }, builder, operand) => {
    const helper = slot && ts.isStringLiteralLike(slot) ? slotHelper(entry, slot.text) : undefined;
    if (!value || helper === undefined || rest.length > 0)
      demoteToLegacy("call-resolution-unsupported", `${entry} takes a value and the literal name of an internal slot`);
    const answer = (type: IrType) => builder.emitCall(irRuntimeFuncRef(helper), [operand(value)], type)!;
    if (entry === SLOT_ENTRY) return answer(irDynamic());
    return builder.emitBox(answer(irBool()), irDynamic(JS_TAG_IDS.Boolean));
  };

/** (#9773) [[GetPrototypeOf]] of its argument, whatever the program does to `Object`. */
const functionParent: Entry = ({ arguments: args }, builder, operand) =>
  builder.emitCall(
    irIntrinsicFuncRef("js.object.get-prototype-of"),
    [firstOperand(args, builder, operand)],
    irDynamic(),
  )!;

const ENTRIES: ReadonlyMap<string, Entry> = new Map([
  [DETACH_ARRAY_BUFFER_ENTRY, detachArrayBuffer],
  [RUN_JOBS_ENTRY, runJobs],
  [HAS_SLOT_ENTRY, internalSlot(HAS_SLOT_ENTRY)],
  [SLOT_ENTRY, internalSlot(SLOT_ENTRY)],
  [CREATE_REALM_ENTRY, lowerCreateRealmCall],
  [UNKNOWN_REALM_CODE, (_, builder) => emitUnsupportedValue(builder)],
  [INVALID_REALM_CODE, (_, builder) => throwRealmError("%SyntaxError%", "Invalid text of dynamic code", builder)],
  [FUNCTION_PARENT, functionParent],
  ...[
    ...Object.values(AGENT_ENTRIES).filter((name) => name !== AGENT_ENTRIES.askThreads),
    TRACK_REJECTIONS_ENTRY,
    ASYNC_CONTEXT_ENTRY,
    EMULATES_UNDEFINED_ENTRY,
  ].map((name) => [name, hostEntry(name)] as const),
  [AGENT_ENTRIES.askThreads, hostOperands(AGENT_ENTRIES.askThreads)],
  [PROMISE_HOOKS_ENTRY, hostOperands(PROMISE_HOOKS_ENTRY)],
]);

/**
 * The lowering of a call of `callee`, without a spread argument, if that names one of js2's functions and `isUnbound`
 * in the program.
 */
export const privateEntry = (callee: ts.Identifier, isUnbound: (name: ts.Identifier) => boolean): Entry | undefined => {
  const entry = ENTRIES.get(callee.text);
  return entry && isUnbound(callee) ? entry : undefined;
};
