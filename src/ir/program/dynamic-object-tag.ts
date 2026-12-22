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
  BUFFER_CONSTRUCTORS,
  FAMILY_PRIMITIVES,
  type FamilyPrimitive,
  ASYNC_GENERATOR_PROTOTYPE_ID,
  GENERATOR_FUNCTIONS,
  GENERATOR_PROTOTYPE_ID,
  GLOBAL_OBJECT_ID,
  ITERATOR_OBJECT_FAMILIES,
  ITERATOR_OBJECT_KINDS,
  ITERATOR_OBJECTS,
  ITERATOR_PROTOTYPE_ID,
  REALM_BRAND,
  iteratorPrototypeId,
  type RealmFamily,
  REALM_OBJECT_ROWS,
  WRAPPER_DATA,
  WRAPPER_OF_PRIMITIVE,
} from "./builtin-prototype-keys.js";
import { KEYED_COLLECTIONS } from "../../shared/contracts/keyed-collections.js";
import { INTL_SERVICES, intlServicePath } from "../../shared/contracts/intl-services.js";
import type { Arm, ChainBuilders } from "./dynamic-value-chains.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { gap } from "./dynamic-value-gap.js";
import {
  OBJECT_TAG,
  holdsFamily,
  holdsIteratorPrototype,
  namesUnheldSymbol,
  type CarrierKind,
  type LegalizationProgram,
} from "./dynamic-value-kinds.js";
import { CARRIER, STRING } from "./dynamic-value-types.js";
import { readSymbolProperty, unlessSymbolProtocol, wellKnownSymbol } from "./dynamic-symbol.js";

/**
 * The builtinTag of each realm brand that has one (§20.1.3.6 steps 5-13); (#7932) a buffer's tag is its prototype's
 * `@@toStringTag` ({@link objectTag}).
 */
const BRAND_TAG = {
  array: "Array",
  error: "Error",
  regexp: "RegExp",
  date: "Date",
  arguments: "Arguments",
} as const satisfies Partial<Record<keyof typeof REALM_BRAND, string>>;

/**
 * (#8038) §27.5.1.5, (#8114) §23.1.5.2.2, (#8126) §24.1.5.2.2, §24.2.5.2.2, (#8129) §22.1.5.1.2: an iterator
 * prototype's own @@toStringTag, by the family that holds it; (#8130) §27.3.3.3 %GeneratorFunction.prototype%'s, held
 * with it.
 */
const ITERATOR_TAGS: readonly (readonly [family: RealmFamily, id: string, tag: string])[] = [
  ["generator", GENERATOR_PROTOTYPE_ID, "Generator"],
  ["asyncGenerator", ASYNC_GENERATOR_PROTOTYPE_ID, "AsyncGenerator"],
  ...GENERATOR_FUNCTIONS.map(({ family, prototype, tag }) => [family, prototype, tag] as const),
  ...ITERATOR_OBJECT_KINDS.map(
    (kind) => [ITERATOR_OBJECT_FAMILIES[kind], iteratorPrototypeId(kind), ITERATOR_OBJECTS[kind].tag] as const,
  ),
];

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
      if (kind === "object" && namesUnheldSymbol(program.objects))
        gap("Object.prototype.toString of an object in a program that names 'Symbol'");
      if (kind === "object") return objectTag(b, program, instr, value, r);
      return kind === "function" && holdsFamily(program, "generator")
        ? functionTag(b, program, instr, value, r)
        : [b.text(`[object ${OBJECT_TAG[kind]}]`, r)];
    },
    kinds,
  );
}

/**
 * (#8038) A function's tag where the program holds generator functions: (#8130, #8386) a generator or async generator
 * function's is its [[Prototype]]'s @@toStringTag, unless (#7934) the program can redefine that (the
 * run-time abort); every other function has none.
 */
function functionTag(
  b: ChainBuilders,
  program: LegalizationProgram,
  instr: IrInstr,
  value: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const prototype = b.fresh();
  const untagged: Arm = (r) => [b.text(`[object ${OBJECT_TAG.function}]`, r)];
  const tagged = GENERATOR_FUNCTIONS.filter(({ family }) => holdsFamily(program, family)).reduce<Arm>(
    (otherwise, { prototype: id, tag }) =>
      (r) => {
        const [functionPrototype, generator] = [b.fresh(), b.fresh()];
        const generatorTag: Arm = b.admitted.includes("symbol")
          ? (s) =>
              b.abortText(
                instr,
                "Object.prototype.toString of a generator function in a program that names 'Symbol'",
                s,
              )
          : (s) => [b.text(`[object ${tag}]`, s)];
        return [
          ...b.realmIntrinsic(id, functionPrototype),
          b.intrinsic(instr, "js.value.strict_eq", [prototype, functionPrototype], generator),
          b.branch(generator, generatorTag, otherwise, r),
        ];
      },
    untagged,
  );
  return [realmCall("js.object.get-prototype-of", [value], prototype), ...tagged(result)];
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
  const tagged: { id: string; inherited?: boolean; answer: Arm }[] = [];
  if (program.objects.globalObject)
    tagged.push({
      id: GLOBAL_OBJECT_ID,
      answer: (r) => b.abortText(instr, "Object.prototype.toString of the global object", r),
    });
  for (const { id, family, name } of REALM_OBJECT_ROWS)
    if (holdsFamily(program, family))
      tagged.push({
        id,
        inherited: family === "math" && program.objects.mathOwnProperties,
        answer: (r) => [b.text(`[object ${name}]`, r)],
      });
  // (#7732, #7934) §21.2.3.5, §20.4.3.6: a family primitive's prototype has its own @@toStringTag.
  for (const kind of Object.keys(FAMILY_PRIMITIVES) as FamilyPrimitive[])
    if (holdsFamily(program, kind))
      tagged.push({
        id: FAMILY_PRIMITIVES[kind].prototype,
        inherited: true,
        answer: (r) => [b.text(`[object ${OBJECT_TAG[kind]}]`, r)],
      });
  // (#7933) §24.1.3.13 and its siblings, (#7932) §25.1.6.7 and §25.3.4.25, (#8040) §27.2.5.5, (#8136) ECMA-402
  // §10.3.2 and its siblings: a collection, buffer, Promise or Intl service prototype's own @@toStringTag.
  const prototypeTagged = [
    ...(holdsFamily(program, "collection") ? KEYED_COLLECTIONS.map(({ name }) => name) : []),
    ...(holdsFamily(program, "buffer") ? BUFFER_CONSTRUCTORS : []),
    ...(holdsFamily(program, "promise") ? ["Promise"] : []),
    ...(holdsFamily(program, "intl") ? INTL_SERVICES.map(({ name }) => intlServicePath(name)) : []),
  ];
  for (const name of prototypeTagged)
    tagged.push({ id: `%${name}.prototype%`, inherited: true, answer: (r) => [b.text(`[object ${name}]`, r)] });
  for (const [family, id, tag] of ITERATOR_TAGS)
    if (holdsFamily(program, family))
      tagged.push({ id, inherited: true, answer: (r) => [b.text(`[object ${tag}]`, r)] });
  // (#8121) §27.1.4.14: %IteratorPrototype%'s @@toStringTag is an accessor the realm does not hold; checked after the
  // rows above, whose own tags shadow it on their heirs.
  if (holdsIteratorPrototype(program))
    tagged.push({
      id: ITERATOR_PROTOTYPE_ID,
      inherited: true,
      answer: (r) =>
        b.abortText(instr, "Object.prototype.toString reaching %IteratorPrototype%'s @@toStringTag getter", r),
    });
  /**
   * `answer`, unless (#7934) the program can name the key and step 15's Get(O, @@toStringTag) finds a tag, which
   * decides: the run-time abort. A tagged object itself is answered before this; its heir, or any other object, may
   * have a tag of its own.
   */
  const unlessTagged = (answer: Arm): Arm =>
    b.admitted.includes("symbol")
      ? (r) => unlessSymbolProtocol(b, instr, value, "toStringTag", answer, r, STRING, (s) => [b.text("", s)])
      : answer;
  const ordinary = unlessTagged((r) => ownTag(b, program, instr, value, r));
  // The actual @@toStringTag can be shadowed, replaced or deleted. Read it
  // once with the original receiver. A TypedArray's builtinTag is Object.
  const liveTag: Arm = (r) => {
    const [branded, key, tag, string, text] = [b.fresh(), b.fresh(), b.fresh(), b.fresh(), b.fresh()];
    return [
      ...b.selectorCall("js.object.has-brand", [value], REALM_BRAND.typedArray, branded),
      b.branch(
        branded,
        (s) => [
          ...wellKnownSymbol(b, "toStringTag", key),
          ...readSymbolProperty(b, instr, value, key, ["string"], tag, string),
          b.branch(
            string,
            (t) => [b.intrinsic(instr, "js.value.as_string", [tag], text), ...b.framed("[object ", text, "]", t)],
            (t) => [b.text("[object Object]", t)],
            s,
            STRING,
          ),
        ],
        ordinary,
        r,
        STRING,
      ),
    ];
  };
  return tagged.reduceRight(
    (otherwise, { id, inherited, answer }) =>
      (r) => {
        const [object, same] = [b.fresh(), b.fresh()];
        const heir: Arm = inherited
          ? (s) => {
              const inherits = b.fresh();
              return [
                realmCall("js.object.inherits", [value, object], inherits),
                b.branch(inherits, unlessTagged(answer), otherwise, s),
              ];
            }
          : otherwise;
        return [
          ...b.realmIntrinsic(id, object),
          b.intrinsic(instr, "js.value.strict_eq", [value, object], same),
          b.branch(same, answer, heir, r),
        ];
      },
    holdsFamily(program, "typedArray") && b.admitted.includes("symbol") ? liveTag : ordinary,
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
  const brands: (keyof typeof BRAND_TAG)[] = (["array", "error", "regexp", "date"] as const).filter((family) =>
    holdsFamily(program, family),
  );
  if (program.objects.argumentsObjects) brands.push("arguments");
  const tagged: [brand: number, tag: Arm][] = brands.map((brand) => [
    REALM_BRAND[brand],
    (s) => [b.text(`[object ${BRAND_TAG[brand]}]`, s)],
  ]);
  // (#7978) §23.2.3.38: %TypedArray.prototype%'s @@toStringTag getter answers a TypedArray's [[TypedArrayName]].
  if (holdsFamily(program, "typedArray"))
    tagged.push([
      REALM_BRAND.typedArray,
      (s) => {
        const tag = b.fresh();
        return [
          realmCall("js.object.typed-array-tag", [value], tag),
          b.intrinsic(instr, "js.value.as_string", [tag], s),
        ];
      },
    ]);
  const plain = tagged.reduceRight(
    (otherwise: Arm, [brand, tag]) =>
      (r: IrValueId): IrInstr[] => {
        const branded = b.fresh();
        return [
          ...b.selectorCall("js.object.has-brand", [value], brand, branded),
          b.branch(branded, tag, otherwise, r),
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
