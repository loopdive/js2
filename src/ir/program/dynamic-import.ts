// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8844) ImportCall (§13.3.10.1) in the dynamic-value legalization, from step 7 on: the operands are evaluated. What
 * the conversion of the specifier or the read of the options throws rejects the promise. The module loads in a job of
 * its own (`js.object.enqueue-job`), the reaction job of a promise fulfilled with the specifier's text: its handler, the
 * loader, evaluates the module, and its answer or its throw settles the promise.
 */
import { PROMISE_STATE } from "../../shared/contracts/promise-members.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { copyOwnEnumerable } from "./dynamic-copy-properties.js";
import { INDEX, readSlot, writeSlot } from "./dynamic-index-loop.js";
import { getNamedOf } from "./dynamic-object-operations.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { callWith, createResolvingFunctions, enqueueReactionJob } from "./dynamic-promise-jobs.js";
import { attempt, realmCall, typeError, vectorOf } from "./dynamic-realm-calls.js";
import { holdsObject } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, carried, numberConst, statementIf } from "./dynamic-value-types.js";

type Call = Extract<IrInstr, { kind: "call" }>;

/** `then` where `value` is an object, a TypeError where it is neither that nor `undefined`. */
function objectOrAbsent(
  b: ObjectStaticBuilders,
  instr: Call,
  value: IrValueId,
  message: string,
  then: () => IrInstr[],
): IrInstr[] {
  const [absent, object] = [b.holds(instr, value, ["undefined"]), holdsObject(b, instr, value)];
  const invalid = typeError({ ...b, carrier: CARRIER }, message);
  return [
    ...absent.instrs,
    statementIf(absent.cond, [], [...object.instrs, statementIf(object.cond, then(), invalid)]),
  ];
}

/**
 * Steps 10.b-e: the attributes are the own enumerable string-keyed properties of `options.with`. The modules of a
 * program are source text, which supports none (HostGetSupportedImportAttributes), so after the last is read any is a
 * TypeError, whatever its value: one that is no string is a TypeError too (step 10.d.v).
 */
function readAttributes(b: ObjectStaticBuilders, instr: Call, options: IrValueId): IrInstr[] {
  const [attributes, zero, one, count, any] = Array.from({ length: 5 }, b.fresh);
  const seen = b.slot("import attributes", INDEX);
  const read = getNamedOf(b, options, "with", attributes);
  const mark = (): IrInstr[] => [writeSlot(seen, one)];
  return objectOrAbsent(b, instr, options, "The second argument of import() must be an object", () => [
    ...read.instrs,
    read.get,
    ...objectOrAbsent(b, instr, attributes, "The 'with' option of import() must be an object", () => [
      numberConst(0, zero),
      numberConst(1, one),
      writeSlot(seen, zero),
      ...copyOwnEnumerable(b, instr, attributes, { keys: "js.object.own-names" }, mark),
      readSlot(seen, count),
      { kind: "binary", op: "f64.eq", lhs: count, rhs: one, result: any, resultType: BOOLEAN },
      statementIf(any, typeError({ ...b, carrier: CARRIER }, "import() supports no import attribute")),
    ]),
  ]);
}

/** `IR_DYN_IMPORT(loader, specifier, options?)`: the promise of the module's namespace object. */
export function dynamicImport(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const [loader, specifier, options] = instr.args as [IrValueId, IrValueId, IrValueId?];
  const [promise, text, name, absent, reaction, fulfilled] = Array.from({ length: 6 }, b.fresh);
  const resolving = createResolvingFunctions(b, instr, promise);
  return [
    realmCall("js.object.create-promise", [], promise),
    ...resolving.instrs,
    attempt(
      b,
      "import() error",
      [
        ...b.stringOf(instr, specifier, text),
        carried(text, name),
        ...(options === undefined ? [] : readAttributes(b, instr, options)),
        b.intrinsic(instr, "js.value.undefined", [], absent),
        ...vectorOf(b, [resolving.resolve, resolving.reject, loader, absent], reaction),
        numberConst(PROMISE_STATE.fulfilled, fulfilled),
        ...enqueueReactionJob(b, instr, fulfilled, reaction, name),
      ],
      (error) => callWith(b, instr, resolving.reject, error),
    ),
    carried(promise, instr.result!),
  ];
}
