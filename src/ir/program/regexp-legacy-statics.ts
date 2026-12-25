// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9545) The legacy static accessors of %RegExp% (`RegExp.$1`, `RegExp.input`, …) called through the program's caller of
 * built-ins. The kernel runs their algorithms; only a setter's ToString is the program's.
 */
import { REGEXP_ID } from "../../runtime/contracts/native-realm-catalog.js";
import { REGEXP_LEGACY_SETTABLE, regexpLegacyId } from "../../runtime/contracts/realm-regexp-legacy.js";
import { identityRung, type Algorithm } from "./dynamic-builtin-methods.js";
import type { BuiltinRung } from "./dynamic-prototype-methods.js";
import { operand, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import type { ProgramObjects } from "./dynamic-value-kinds.js";
import { CARRIER, carried } from "./dynamic-value-types.js";

/** The ids of the getters whose names the source spells. */
export const spelledLegacyGetters = ({ regexpLegacyNames }: ProgramObjects): string[] =>
  [...regexpLegacyNames].map((name) => regexpLegacyId("get", name));

const setter: Algorithm = (b, { instr, callee, receiver, args }, result) => {
  const [regexp, same] = [b.fresh(), b.fresh()];
  const value = operand(b, instr, args[0]);
  return [
    ...b.realmIntrinsic(REGEXP_ID, regexp),
    realmCall("js.object.same-value", [receiver, regexp], same),
    b.branch(
      same,
      (r) => {
        const [text, stored] = [b.fresh(), b.fresh()];
        return [
          ...value.instrs,
          ...b.stringOf(instr, value.value, text),
          carried(text, stored),
          realmCall("js.object.call-setter", [callee, receiver, stored], r),
        ];
      },
      (r) => typeErrorAnswer(b, instr, "A legacy static of RegExp needs RegExp itself as its receiver", r),
      result,
      CARRIER,
    ),
  ];
};

/** One rung for the setters whose names the source spells. */
export function regexpLegacySetterRungs({ regexpLegacyNames }: ProgramObjects): BuiltinRung[] {
  const ids = REGEXP_LEGACY_SETTABLE.filter((name) => regexpLegacyNames.has(name)).map((name) =>
    regexpLegacyId("set", name),
  );
  return ids.length === 0 ? [] : [identityRung(ids, setter, { key: "regexp-legacy-setter" })];
}
