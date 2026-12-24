// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { REGEXP_PROTOTYPE_ID } from "./builtin-prototype-keys.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { identityTest } from "./dynamic-builtin-methods.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { callbackCall, operand, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { unmodelledKeyPath, wellKnownSymbolGet } from "./dynamic-member-access.js";
import { wellKnownSymbol } from "./dynamic-symbol.js";
import { methodAbort, ownProtocol, unlessRegExpHeir, unlessSubclassMade } from "./dynamic-regexp-test.js";
import type { Arm } from "./dynamic-value-chains.js";
import { holdsFamily } from "./dynamic-value-kinds.js";
import { CARRIER, F64, carried, numberConst } from "./dynamic-value-types.js";

const UNLIMITED = 0xffffffff;

export function split(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const {
    instr,
    receiver,
    args: [separator, limit],
  } = call;
  if (separator === undefined || !b.program.objects.namesSymbol) return ordinarySplit(b, call, result, true);
  // GetMethod before either ToString(receiver) or ToUint32(limit).
  // The current algorithm skips the lookup for primitive separators.
  const [key, method, absent] = [b.fresh(), b.fresh(), b.fresh()];
  const lookup: Arm = (r) => {
    const path = unmodelledKeyPath(b, instr, separator, key, false);
    return [
      ...wellKnownSymbol(b, "split", key),
      ...path.instrs,
      b.branch(
        path.unmodelled,
        (s) => b.abort(instr, "String.prototype.split: unknown @@split lookup", s),
        (s) => wellKnownSymbolGet(b.memberAccess, instr, separator, "split", key, s),
        r,
        CARRIER,
      ),
    ];
  };
  const invoke: Arm = (r) => {
    const arg = operand(b, instr, limit);
    return [
      ...arg.instrs,
      ...callbackCall(b, instr, "String.prototype.split", method, separator, [receiver, arg.value], r),
    ];
  };
  const present: Arm = (r) =>
    b.splitKinds(
      instr,
      method,
      (k) => k === "function",
      invoke,
      () => (s) => typeErrorAnswer(b, instr, "Symbol.split is not callable", s),
      r,
      CARRIER,
      b.admitted,
    );
  return [
    ...b.splitKinds(
      instr,
      separator,
      (k) => k === "object" || k === "function",
      lookup,
      () => (s) => [b.intrinsic(instr, "js.value.undefined", [], s)],
      method,
      CARRIER,
    ),
    ...b.anyKind(instr, ["undefined", "null"], method, absent),
    b.branch(absent, (r) => ordinarySplit(b, call, r, false), present, result, CARRIER),
  ];
}

function ordinarySplit(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  result: IrValueId,
  defaultRegExp: boolean,
): IrInstr[] {
  const {
    instr,
    receiver,
    args: [separator, limit],
  } = call;
  const regexp =
    defaultRegExp &&
    separator !== undefined &&
    holdsFamily(b.program, "regexp") &&
    b.kinds.kindsOf(separator).includes("object");
  const [text, subject, count] = Array.from({ length: 3 }, b.fresh);
  const plain = (answer: IrValueId): IrInstr[] => {
    const needle = b.fresh();
    return [
      ...splitArgument(
        b,
        instr,
        separator,
        (s) => [{ kind: "const", value: { kind: "null", ty: CARRIER }, result: s, resultType: CARRIER }],
        (v, s) => {
          const converted = b.fresh();
          return [...b.stringOf(instr, v, converted), carried(converted, s)];
        },
        needle,
        CARRIER,
      ),
      realmCall("js.object.string-split", [subject, needle, count], answer),
    ];
  };
  return [
    ...b.stringOf(instr, receiver, text),
    carried(text, subject),
    ...splitLimit(b, instr, limit, count),
    ...(regexp ? regExpSplit(b, instr, separator!, subject, count, plain, result) : plain(result)),
  ];
}

/**
 * A separator object's @@split. A realm RegExp runs the realm's splitter where its protocol is %RegExp.prototype%'s
 * ({@link ownProtocol}), and so is its SpeciesConstructor: %RegExp%, whose @@species no program changes (one that
 * names `Symbol` uses live protocol lookup instead); %RegExp.prototype% itself splits on its empty pattern. Any other object inheriting
 * its @@split is the abort; the rest stringify.
 */
function regExpSplit(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  separator: IrValueId,
  subject: IrValueId,
  count: IrValueId,
  plain: Arm,
  result: IrValueId,
): IrInstr[] {
  const unsupported = methodAbort(b, instr, "String.prototype.split");
  const protocol =
    (then: (flags: IrValueId, result: IrValueId) => IrInstr[]): Arm =>
    (r) =>
      ownProtocol(b, separator, unsupported, then, r);
  const branded = unlessSubclassMade(
    b,
    instr,
    separator,
    unsupported,
    protocol((_, s) => [realmCall("js.object.regexp-split", [subject, separator, count], s)]),
  );
  // (#8150) %RegExp.prototype% splits on its empty pattern while no write has changed it.
  const intrinsic = identityTest(
    b,
    instr,
    REGEXP_PROTOTYPE_ID,
    separator,
    protocol((_, s) => {
      const [text, needle] = [b.fresh(), b.fresh()];
      return [
        b.text("", text),
        carried(text, needle),
        realmCall("js.object.string-split", [subject, needle, count], s),
      ];
    }),
  );
  const unbranded: Arm = (r) => [
    ...intrinsic.instrs,
    b.branch(intrinsic.cond, intrinsic.answer, unlessRegExpHeir(b, separator, unsupported, "split", plain), r, CARRIER),
  ];
  const onObject: Arm = (r) => {
    const isRegExp = b.fresh();
    return [
      realmCall("js.object.is-regexp", [separator], isRegExp),
      b.branch(isRegExp, branded, unbranded, r, CARRIER),
    ];
  };
  const object = b.holds(instr, separator, ["object"]);
  return [...object.instrs, b.branch(object.cond, onObject, plain, result, CARRIER)];
}

export function splitLimit(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  limit: IrValueId | undefined,
  count: IrValueId,
): IrInstr[] {
  return splitArgument(
    b,
    instr,
    limit,
    (s) => [numberConst(UNLIMITED, s)],
    (v, s) => b.toNumber(instr, v, s),
    count,
    F64,
  );
}

function splitArgument(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId | undefined,
  absent: (result: IrValueId) => IrInstr[],
  present: (value: IrValueId, result: IrValueId) => IrInstr[],
  result: IrValueId,
  type: typeof F64 | typeof CARRIER,
): IrInstr[] {
  if (value === undefined) return absent(result);
  const undefinedValue = b.holds(instr, value, ["undefined"]);
  return [...undefinedValue.instrs, b.branch(undefinedValue.cond, absent, (r) => present(value, r), result, type)];
}
