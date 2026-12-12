// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 M1, B-tag, G1, #7561) Object.prototype.toString's algorithm, for `Object.prototype.toString.call(v)` (which
 * from-ast intercepts as `dyn.object_tag`) and (#7574) a call of the realm's method (`dynamic-builtin-methods.ts`): a
 * tag per kind `v` may hold (§20.1.3.6). The algorithm alone; which method a call reaches is the method table's
 * (`dynamic-builtin-methods.ts`), which imports this module, so the two stay apart without an import cycle. `undefined` and `null` are named before ToObject (steps 1-2), a primitive
 * answers its wrapper's builtinTag, and an object a wrapper's kind by its primitive data (#7561), "Error" for
 * [[ErrorData]] (G1), else "Object"; its `@@toStringTag` is reachable only by naming `Symbol`: (#7934) where the realm
 * holds `Symbol` an object with one ends at the run-time abort, and any other naming of `Symbol` refuses by name.
 * (#7609) The global object's tag is the host's (node's has an own `@@toStringTag` "global"), which the realm does not
 * know: where the program holds it, an object that is it ends at the run-time abort.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import {
  FAMILY_PRIMITIVES,
  type FamilyPrimitive,
  GLOBAL_OBJECT_ID,
  REALM_BRAND,
  REALM_OBJECT_ROWS,
  WRAPPER_DATA,
  WRAPPER_OF_PRIMITIVE,
} from "./builtin-prototype-keys.js";
import type { ChainBuilders } from "./dynamic-value-chains.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { gap } from "./dynamic-value-gap.js";
import { OBJECT_TAG, holdsFamily, type CarrierKind, type LegalizationProgram } from "./dynamic-value-kinds.js";
import { CARRIER, STRING } from "./dynamic-value-types.js";
import { unlessSymbolProtocol } from "./dynamic-symbol.js";

/** The builtinTag of each realm brand (§20.1.3.6 steps 5 and 9). */
const BRAND_TAG = {
  array: "Array",
  error: "Error",
  regexp: "RegExp",
  date: "Date",
  arguments: "Arguments",
} as const satisfies Record<keyof typeof REALM_BRAND, string>;

/** The tag of `value` (Object.prototype.toString's algorithm, called with `value` as `this`) into `result`. */
export function objectTagOf(
  b: ChainBuilders,
  program: LegalizationProgram,
  instr: IrInstr,
  value: IrValueId,
  result: IrValueId,
  kinds: readonly CarrierKind[] = b.kinds.kindsOf(value),
): IrInstr[] {
  return b.kindChain(
    instr,
    value,
    result,
    (kind, r) => {
      if (kind === "object" && program.objects.namesSymbol && !b.admitted.includes("symbol"))
        gap("Object.prototype.toString of an object in a program that names 'Symbol'");
      return kind === "object" ? objectTag(b, program, instr, value, r) : [b.text(`[object ${OBJECT_TAG[kind]}]`, r)];
    },
    kinds,
  );
}

/**
 * Objects with an own @@toStringTag: a realm plain object's is its name, and a family primitive's prototype's its kind's;
 * the global object's is the host's.
 */
function objectTag(
  b: ChainBuilders,
  program: LegalizationProgram,
  instr: IrInstr,
  value: IrValueId,
  result: IrValueId,
): IrInstr[] {
  // An heir of a tagged object answers its tag too, unless the program can name the key: then the heir may have its
  // own, and step 15's Get below decides.
  const heirs = !b.admitted.includes("symbol");
  const tagged: { id: string; inherited?: boolean; answer: (r: IrValueId) => IrInstr[] }[] = [];
  if (program.objects.globalObject)
    tagged.push({
      id: GLOBAL_OBJECT_ID,
      answer: (r) => b.abortText(instr, "Object.prototype.toString of the global object", r),
    });
  for (const { id, family, name } of REALM_OBJECT_ROWS)
    if (holdsFamily(program, family))
      tagged.push({
        id,
        inherited: heirs && family === "math" && program.objects.mathOwnProperties,
        answer: (r) => [b.text(`[object ${name}]`, r)],
      });
  // (#7732, #7934) §21.2.3.5, §20.4.3.6: a family primitive's prototype has its own @@toStringTag.
  for (const kind of Object.keys(FAMILY_PRIMITIVES) as FamilyPrimitive[])
    if (holdsFamily(program, kind))
      tagged.push({
        id: FAMILY_PRIMITIVES[kind].prototype,
        inherited: heirs,
        answer: (r) => [b.text(`[object ${OBJECT_TAG[kind]}]`, r)],
      });
  const builtin = (r: IrValueId) => ownTag(b, program, instr, value, r);
  // (#7934) Step 15's Get(O, @@toStringTag), where the program can name the key: the realm's own tagged objects
  // are answered above.
  const ordinary = (r: IrValueId) =>
    b.admitted.includes("symbol")
      ? unlessSymbolProtocol(b, instr, value, "toStringTag", builtin, r, STRING, (s) => [b.text("", s)])
      : builtin(r);
  return tagged.reduceRight(
    (otherwise, { id, inherited, answer }) =>
      (r) => {
        const object = b.fresh();
        const matches = [(r: IrValueId) => [b.intrinsic(instr, "js.value.strict_eq", [value, object], r)]];
        if (inherited) matches.push((r) => [realmCall("js.object.inherits", [value, object], r)]);
        const { instrs, cond } = b.disjunction(matches);
        return [...b.realmIntrinsic(id, object), ...instrs, b.branch(cond, answer, otherwise, r)];
      },
    ordinary,
  )(result);
}

/**
 * A wrapper's kind by its primitive data (`undefined` for no wrapper), else each realm brand a value of the program may
 * carry in turn, (#7352) "Array" and "Error", else "Object".
 */
function ownTag(
  b: ChainBuilders,
  program: LegalizationProgram,
  instr: IrInstr,
  value: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const brands: (keyof typeof REALM_BRAND)[] = (["array", "error", "regexp", "date"] as const).filter((family) =>
    holdsFamily(program, family),
  );
  if (program.objects.argumentsObjects) brands.push("arguments");
  const plain = brands.reduceRight(
    (otherwise: (r: IrValueId) => IrInstr[], brand) =>
      (r: IrValueId): IrInstr[] => {
        const branded = b.fresh();
        return [
          ...b.selectorCall("js.object.has-brand", [value], REALM_BRAND[brand], branded),
          b.branch(branded, (s) => [b.text(`[object ${BRAND_TAG[brand]}]`, s)], otherwise, r),
        ];
      },
    (r: IrValueId): IrInstr[] => [b.text(`[object ${OBJECT_TAG.object}]`, r)],
  );
  if (program.objects.wrappers.size === 0) return plain(result);
  const [absent, data] = [b.fresh(), b.fresh()];
  const slots = b.admitted.filter((kind) => kind === "undefined" || kind in WRAPPER_OF_PRIMITIVE);
  return [
    { kind: "const", value: { kind: "null", ty: CARRIER }, result: absent, resultType: CARRIER },
    ...b.selectorCall("js.object.wrapper-data", [value, absent], WRAPPER_DATA.slot, data),
    ...b.kindChain(
      instr,
      data,
      result,
      (kind, r) => (kind === "undefined" ? plain(r) : [b.text(`[object ${OBJECT_TAG[kind]}]`, r)]),
      slots,
    ),
  ];
}
