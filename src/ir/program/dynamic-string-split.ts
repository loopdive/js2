// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { REGEXP_PROTOTYPE_ID } from "./builtin-prototype-keys.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { identityTest } from "./dynamic-builtin-methods.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import {
  OTHER_PROTOTYPE,
  methodAbort,
  ownProtocol,
  unlessRecompiling,
  unlessRegExpHeir,
  unlessSubclassMade,
} from "./dynamic-regexp-test.js";
import type { Arm } from "./dynamic-value-chains.js";
import { holdsFamily, mayReplaceSymbolMethod, objectKinds } from "./dynamic-value-kinds.js";
import { CARRIER, F64, carried, numberConst, statementIf } from "./dynamic-value-types.js";
import { isRealmRegExp } from "./is-regexp.js";
import { bySymbolMethod } from "./string-symbol-protocol.js";

const METHOD = "String.prototype.split";
const UNLIMITED = 0xffffffff;

export function split(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const {
    instr,
    receiver,
    args: [separator, limit],
  } = call;
  if (separator === undefined || !mayReplaceSymbolMethod(b.program.objects, "split"))
    return ordinarySplit(b, call, result, true);
  // GetMethod before either ToString(receiver) or ToUint32(limit).
  return bySymbolMethod(
    b,
    instr,
    "split",
    separator,
    [receiver, limit],
    (r) => ordinarySplit(b, call, r, false),
    result,
  );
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
    ...(regexp ? checkedBeforeLimit(b, instr, separator!, limit) : []),
    ...splitLimit(b, instr, limit, count),
    ...(regexp ? regExpSplit(b, call, separator!, subject, count, plain, result) : plain(result)),
  ];
}

/**
 * @@split reads the RegExp before it converts the limit, whose code may undo a write: a RegExp whose protocol is not
 * the realm's by then is the abort. {@link regExpSplit} checks it again.
 */
function checkedBeforeLimit(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  separator: IrValueId,
  limit: IrValueId | undefined,
): IrInstr[] {
  if (limit === undefined || objectKinds(b.kinds.kindsOf(limit)).length === 0) return [];
  const isRegExp = b.fresh();
  const unsupported = methodAbort(b, instr, METHOD);
  return [
    ...isRealmRegExp(b, instr, separator, isRegExp),
    statementIf(
      isRegExp,
      ownProtocol(b, separator, unsupported, (_, r) => [carried(separator, r)], b.fresh()),
    ),
  ];
}

/**
 * A separator object's @@split. A realm RegExp runs the realm's splitter where its protocol is %RegExp.prototype%'s
 * ({@link ownProtocol}), and so is its SpeciesConstructor: %RegExp%, whose @@species is the realm's (a program that can
 * reach `Symbol.species`, or (#9774) shadows a RegExp's flags, uses live protocol lookup instead); %RegExp.prototype%
 * itself splits on its empty pattern. Any other object inheriting its @@split is the abort; the rest stringify.
 */
function regExpSplit(
  b: ObjectStaticBuilders,
  { instr, args: [, limit] }: BuiltinCall,
  separator: IrValueId,
  subject: IrValueId,
  count: IrValueId,
  plain: Arm,
  result: IrValueId,
): IrInstr[] {
  const unsupported = methodAbort(b, instr, METHOD);
  const protocol =
    (then: (flags: IrValueId, result: IrValueId) => IrInstr[]): Arm =>
    (r) =>
      ownProtocol(b, separator, unsupported, then, r);
  const native: Arm = (r) => [realmCall("js.object.regexp-split", [subject, separator, count], r)];
  const branded = unlessSubclassMade(
    b,
    instr,
    separator,
    unsupported(OTHER_PROTOTYPE),
    protocol((_, r) => unlessRecompiling(b, instr, limit, unsupported, native)(r)),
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
