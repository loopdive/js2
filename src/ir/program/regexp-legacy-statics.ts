// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9215) The legacy static accessors of %RegExp% (`RegExp.$1`, `RegExp.input`, …; the legacy RegExp features proposal). */
import { REGEXP_ID } from "../../runtime/contracts/native-realm-catalog.js";
import { REGEXP_LEGACY_ACCESSORS } from "../../runtime/contracts/realm-regexp-legacy.js";
import { identityRung, type Algorithm } from "./dynamic-builtin-methods.js";
import type { BuiltinRung } from "./dynamic-prototype-methods.js";
import { realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import type { ProgramObjects } from "./dynamic-value-kinds.js";
import { CARRIER } from "./dynamic-value-types.js";

/**
 * A `this` other than %RegExp%, a subclass among them, is a TypeError. The realm does not record the last match, so an
 * access of %RegExp% itself is the run-time abort.
 */
const legacyStatic: Algorithm = (b, { instr, receiver }, result) => {
  const [regexp, same] = [b.fresh(), b.fresh()];
  return [
    ...b.realmIntrinsic(REGEXP_ID, regexp),
    realmCall("js.object.same-value", [receiver, regexp], same),
    b.branch(
      same,
      (r) => b.abort(instr, "a legacy static of %RegExp%, whose last match is not recorded", r),
      (r) => typeErrorAnswer(b, instr, "A legacy static of RegExp needs RegExp itself as its receiver", r),
      result,
      CARRIER,
    ),
  ];
};

/** One rung for the accessor functions whose names the source spells. */
export function regexpLegacyStaticRungs({ methodValues }: ProgramObjects): BuiltinRung[] {
  const ids = [...REGEXP_LEGACY_ACCESSORS].flatMap(([name, accessors]) =>
    methodValues.has(name) ? Object.values(accessors) : [],
  );
  return ids.length === 0 ? [] : [identityRung(ids, legacyStatic, { key: "regexp-legacy-static" })];
}
