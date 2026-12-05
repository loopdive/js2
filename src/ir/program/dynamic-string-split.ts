// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { REGEXP_ID, REGEXP_PROTOTYPE_ID } from "./builtin-prototype-keys.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { identityTest } from "./dynamic-builtin-methods.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { gap } from "./dynamic-value-gap.js";
import { type Unsupported, ownProtocol, realmExec, requireRegExp } from "./dynamic-regexp-test.js";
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
  if (separator !== undefined && b.program.objects.namesSymbol) return gap("String split with a possible Symbol.split");
  const regexp =
    separator !== undefined && holdsFamily(b.program, "regexp") && b.kinds.kindsOf(separator).includes("object");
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
    ...splitArgument(
      b,
      instr,
      limit,
      (s) => [numberConst(UNLIMITED, s)],
      (v, s) => b.toNumber(instr, v, s),
      count,
      F64,
    ),
    ...(regexp ? regExpSplit(b, call, separator!, subject, count, plain, result) : plain(result)),
  ];
}

/**
 * A separator object's @@split. A realm RegExp runs the realm's splitter where its protocol is the realm's own: no own
 * property besides `lastIndex` ({@link ownProtocol}), SpeciesConstructor's `constructor` %RegExp% (its @@species is
 * the realm's: %RegExp% is identity-only) and the realm's `exec` ({@link realmExec}); %RegExp.prototype% itself
 * splits on its empty pattern. Any other object inheriting its @@split is the abort; the rest stringify.
 */
function regExpSplit(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  separator: IrValueId,
  subject: IrValueId,
  count: IrValueId,
  plain: Arm,
  result: IrValueId,
): IrInstr[] {
  const { instr } = call;
  const unsupported: Unsupported = (detail) => (r) => b.abort(instr, `String.prototype.split ${detail}`, r);
  const execute: Arm = (r) => [realmCall("js.object.regexp-split", [subject, separator, count], r)];
  const branded: Arm = (r) => {
    const [flags, name, key, ctor] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
    const species = identityTest(b, instr, REGEXP_ID, ctor, (s) =>
      realmExec(b, instr, separator, unsupported, execute, s),
    );
    const speciesChecked: Arm = (s) => [
      b.text("constructor", name),
      carried(name, key),
      realmCall("js.object.get", [separator, key, separator], ctor),
      ...species.instrs,
      b.branch(
        species.cond,
        species.answer,
        unsupported("through a RegExp whose constructor the program replaced"),
        s,
        CARRIER,
      ),
    ];
    return ownProtocol(b, separator, flags, unsupported, speciesChecked, r);
  };
  const intrinsic = identityTest(b, instr, REGEXP_PROTOTYPE_ID, separator, (r) => {
    const [text, needle] = [b.fresh(), b.fresh()];
    return [b.text("", text), carried(text, needle), realmCall("js.object.string-split", [subject, needle, count], r)];
  });
  const inheriting: Arm = (r) => {
    const [prototype, inherits] = [b.fresh(), b.fresh()];
    return [
      ...b.realmIntrinsic(REGEXP_PROTOTYPE_ID, prototype),
      realmCall("js.object.inherits", [separator, prototype], inherits),
      b.branch(inherits, unsupported("with an object that inherits RegExp.prototype's @@split"), plain, r, CARRIER),
    ];
  };
  const object = b.holds(instr, separator, ["object"]);
  const unbranded: Arm = (r) => [
    ...intrinsic.instrs,
    b.branch(
      intrinsic.cond,
      intrinsic.answer,
      (s) => [...object.instrs, b.branch(object.cond, inheriting, plain, s, CARRIER)],
      r,
      CARRIER,
    ),
  ];
  return requireRegExp(b, instr, separator, branded, unbranded, result);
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
