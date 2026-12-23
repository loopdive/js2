// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 M1, B-tag, G1, #7561) Object.prototype.toString's algorithm, for `Object.prototype.toString.call(v)` (which
 * from-ast intercepts as `dyn.object_tag`) and (#7574) a call of the realm's method (`dynamic-builtin-methods.ts`): a
 * tag per kind `v` may hold (§20.1.3.6). The algorithm alone; which method a call reaches is the method table's
 * (`dynamic-builtin-methods.ts`), which imports this module, so the two stay apart without an import cycle.
 * `undefined` and `null` are named before ToObject (steps 1-2). Every other value has a builtinTag (steps 5-14): a
 * primitive its wrapper's, an object a wrapper's kind by its primitive data (#7561), "Error" for [[ErrorData]] (G1),
 * else "Object". Its `@@toStringTag` overrides that where it is a String (steps 15-17). (#8376) Where the realm holds
 * `Symbol`, the property is read ({@link readTag}); elsewhere no program can name the key, so the built-in objects have
 * their initial tags ({@link initialTag}) and no other object has one. Any other naming of `Symbol` refuses by name.
 * (#7609) The global object's tag is the host's (node's has an own `@@toStringTag` "global"), which the realm does not
 * know: where the program holds it, an object that is it ends at the run-time abort.
 */
import type { RealmBrand } from "../../shared/contracts/realm-brands.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import {
  BUFFER_CONSTRUCTORS,
  SHARED_BUFFER_CONSTRUCTORS,
  FAMILY_PRIMITIVES,
  type FamilyPrimitive,
  GENERATOR_FUNCTION_PROTOTYPE_ID,
  GENERATOR_PROTOTYPE_ID,
  GLOBAL_OBJECT_ID,
  ITERATOR_OBJECT_FAMILIES,
  ITERATOR_OBJECT_KINDS,
  ITERATOR_OBJECTS,
  ITERATOR_PROTOTYPE_ID,
  REALM_BRAND,
  TYPED_ARRAY_PROTOTYPE_ID,
  isFamilyPrimitive,
  iteratorPrototypeId,
  type RealmFamily,
  REALM_OBJECT_ROWS,
} from "./builtin-prototype-keys.js";
import { KEYED_COLLECTIONS } from "../../shared/contracts/keyed-collections.js";
import { WEAK_HOLDERS } from "../../shared/contracts/weak-holders.js";
import { INTL_SERVICES, intlServicePath } from "../../shared/contracts/intl-services.js";
import type { Arm, ChainBuilders } from "./dynamic-value-chains.js";
import { hasBrand, realmCall, whereInherits, wrapperKindChain } from "./dynamic-realm-calls.js";
import { gap } from "./dynamic-value-gap.js";
import {
  IS_OBJECT,
  OBJECT_TAG,
  holdsFamily,
  holdsIteratorPrototype,
  namesUnheldSymbol,
  type CarrierKind,
  type LegalizationProgram,
} from "./dynamic-value-kinds.js";
import { CARRIER, STRING, carried } from "./dynamic-value-types.js";
import { heldPrototype, primitiveBase } from "./dynamic-member-reads.js";
import { wellKnownSymbol } from "./dynamic-symbol.js";

/**
 * The builtinTag of each realm brand that has one (§20.1.3.6 steps 5-13); (#7932) a buffer's tag is its prototype's
 * `@@toStringTag` ({@link initialTag}).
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
  ["generator", GENERATOR_FUNCTION_PROTOTYPE_ID, "GeneratorFunction"],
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
      const builtin: Arm = (s) =>
        kind === "object" ? builtinTag(b, program, instr, value, s) : [b.text(`[object ${OBJECT_TAG[kind]}]`, s)];
      if (b.admitted.includes("symbol")) return readTag(b, program, instr, { value, kind }, builtin, r);
      if (kind === "object") return initialTag(b, program, instr, value, builtin, r);
      return kind === "function" && holdsFamily(program, "generator") ? functionTag(b, instr, value, r) : builtin(r);
    },
    kinds,
  );
}

/**
 * (#8376) Steps 15-17 for `value`, of `kind`: Get(ToObject(value), @@toStringTag), once, with `value` as the receiver,
 * its tag where that is a String, else `builtin`. A primitive reads through the realm object that stands for its
 * wrapper prototype (`primitiveBase`); where the program can obtain none, its initial tag stands. A Symbol's or a
 * BigInt's is the prototype's own property, not a builtinTag, so only the prototype itself stands for that.
 */
function readTag(
  b: ChainBuilders,
  program: LegalizationProgram,
  instr: IrInstr,
  { value, kind }: { readonly value: IrValueId; readonly kind: CarrierKind },
  builtin: Arm,
  result: IrValueId,
): IrInstr[] {
  const family = isFamilyPrimitive(kind);
  const bases = { objects: program.objects, root: !family && holdsFamily(program, "object") };
  const base = primitiveBase(bases, kind);
  if (kind === "undefined" || kind === "null" || (!IS_OBJECT[kind] && base === undefined)) return builtin(result);
  const holder = b.fresh();
  const read: Arm = (r) => [
    ...(IS_OBJECT[kind] ? [carried(value, holder)] : b.realmIntrinsic(base!, holder)),
    ...tagOr(
      b,
      instr,
      (key, s) => [realmCall("js.object.get", [holder, key, value], s)],
      family ? (s) => [b.text(`[object ${OBJECT_TAG.object}]`, s)] : builtin,
      r,
    ),
  ];
  if (kind !== "object") return read(result);
  // By identity alone: an heir may have a tag of its own, which the read finds first.
  const unheld = [...globalObjectTag(b, program, instr), ...iteratorPrototypeTag(b, program, instr)];
  return byTaggedObject(
    b,
    instr,
    value,
    unheld.map(({ id, answer }) => ({ id, answer })),
    read,
  )(result);
}

/** Steps 15-17: the text of the tag `get` reads under @@toStringTag where that is a String, else `builtin`. */
export function tagOr(
  b: ChainBuilders,
  instr: IrInstr,
  get: (key: IrValueId, result: IrValueId) => IrInstr[],
  builtin: Arm,
  result: IrValueId,
): IrInstr[] {
  const [key, tag, string, text] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
  return [
    ...wellKnownSymbol(b, "toStringTag", key),
    ...get(key, tag),
    ...b.anyKind(instr, ["string"], tag, string),
    b.branch(
      string,
      (r) => [b.intrinsic(instr, "js.value.as_string", [tag], text), ...b.framed("[object ", text, "]", r)],
      builtin,
      result,
      STRING,
    ),
  ];
}

/**
 * (#8038) A function's tag where the program holds generator functions: (#8130) a generator function's is its
 * [[Prototype]]'s, %GeneratorFunction.prototype%'s @@toStringTag; every other function has none.
 */
function functionTag(b: ChainBuilders, instr: IrInstr, value: IrValueId, result: IrValueId): IrInstr[] {
  const [prototype, generatorFunctionPrototype, generator] = [b.fresh(), b.fresh(), b.fresh()];
  return [
    realmCall("js.object.get-prototype-of", [value], prototype),
    ...b.realmIntrinsic(GENERATOR_FUNCTION_PROTOTYPE_ID, generatorFunctionPrototype),
    b.intrinsic(instr, "js.value.strict_eq", [prototype, generatorFunctionPrototype], generator),
    b.branch(
      generator,
      (r) => [b.text("[object GeneratorFunction]", r)],
      (r) => [b.text(`[object ${OBJECT_TAG.function}]`, r)],
      result,
    ),
  ];
}

/** A realm object with a @@toStringTag of its own, whose tag its heirs have too where it is `inherited`. */
interface TaggedObject {
  readonly id: string;
  readonly inherited?: boolean;
  readonly answer: Arm;
}

/** The first of `rows` that `value` is, or inherits from where its tag is inherited, else `otherwise`. */
const byTaggedObject = (
  b: ChainBuilders,
  instr: IrInstr,
  value: IrValueId,
  rows: readonly TaggedObject[],
  otherwise: Arm,
): Arm =>
  rows.reduceRight(
    (rest, { id, inherited, answer }) =>
      (r) => {
        const [object, same] = [b.fresh(), b.fresh()];
        const heir = inherited ? whereInherits(b, value, (s) => [carried(object, s)], answer, rest) : rest;
        return [
          ...b.realmIntrinsic(id, object),
          b.intrinsic(instr, "js.value.strict_eq", [value, object], same),
          b.branch(same, answer, heir, r),
        ];
      },
    otherwise,
  );

/** The global object's tag is the host's: the run-time abort. */
const globalObjectTag = (b: ChainBuilders, program: LegalizationProgram, instr: IrInstr): TaggedObject[] =>
  program.objects.globalObject
    ? [
        {
          id: GLOBAL_OBJECT_ID,
          answer: (r) => b.abortText(instr, "Object.prototype.toString of the global object", r),
        },
      ]
    : [];

/** (#8121) §27.1.4.14: %IteratorPrototype%'s @@toStringTag is an accessor the realm does not hold. */
const iteratorPrototypeTag = (b: ChainBuilders, program: LegalizationProgram, instr: IrInstr): TaggedObject[] =>
  holdsIteratorPrototype(program)
    ? [
        {
          id: ITERATOR_PROTOTYPE_ID,
          inherited: true,
          answer: (r) =>
            b.abortText(instr, "Object.prototype.toString reaching %IteratorPrototype%'s @@toStringTag getter", r),
        },
      ]
    : [];

/** The realm objects of `program` with an initial @@toStringTag of their own, which their heirs have too. */
function tagHolders(program: LegalizationProgram): { readonly id: string; readonly tag: string }[] {
  const tagged: { id: string; tag: string }[] = [];
  for (const { id, family, name } of REALM_OBJECT_ROWS)
    if (holdsFamily(program, family))
      tagged.push({
        id,
        tag: name,
      });
  // (#7732, #7934) §21.2.3.5, §20.4.3.6: a family primitive's prototype has its own @@toStringTag.
  for (const kind of Object.keys(FAMILY_PRIMITIVES) as FamilyPrimitive[])
    if (holdsFamily(program, kind))
      tagged.push({
        id: FAMILY_PRIMITIVES[kind].prototype,
        tag: OBJECT_TAG[kind],
      });
  // (#7933) §24.1.3.13 and its siblings, (#7932) §25.1.6.7 and §25.3.4.25, (#8040) §27.2.5.5, (#8570) §26.1.3.3
  // and §26.2.3.4, (#8136) ECMA-402 §10.3.2 and its siblings: a collection, buffer, Promise, weak holder or Intl
  // service prototype's own @@toStringTag.
  const prototypeTagged = [
    ...(holdsFamily(program, "collection") ? KEYED_COLLECTIONS.map(({ name }) => name) : []),
    ...(holdsFamily(program, "weakHolder") ? WEAK_HOLDERS.map(({ name }) => name) : []),
    ...(holdsFamily(program, "buffer") ? BUFFER_CONSTRUCTORS : []),
    ...(holdsFamily(program, "sharedBuffer") ? SHARED_BUFFER_CONSTRUCTORS : []),
    ...(holdsFamily(program, "promise") ? ["Promise"] : []),
    ...(holdsFamily(program, "intl") ? INTL_SERVICES.map(({ name }) => intlServicePath(name)) : []),
  ];
  for (const name of prototypeTagged) tagged.push({ id: `%${name}.prototype%`, tag: name });
  for (const [family, id, tag] of ITERATOR_TAGS) if (holdsFamily(program, family)) tagged.push({ id, tag });
  return tagged;
}

/**
 * (#8211) The realm objects a tag is read off without a walk of the links: the holders above, one of which hides
 * another only where its own link changes, and the prototypes a primitive's tag takes to be unchanged.
 */
export const tagSourceIds = (program: LegalizationProgram): string[] => [
  ...tagHolders(program).map(({ id }) => id),
  ...(holdsIteratorPrototype(program) ? [ITERATOR_PROTOTYPE_ID] : []),
  ...(holdsFamily(program, "typedArray") ? [TYPED_ARRAY_PROTOTYPE_ID] : []),
  ...(["string", "number", "boolean"] as const).flatMap((kind) => heldPrototype(program, kind) ?? []),
];

/**
 * The tag of an object where no program can name @@toStringTag: the initial own one of a built-in object or of the
 * prototype it inherits from (a realm plain object's is its name, a family primitive's prototype's its kind's, the global
 * object's the host's), else `builtin`.
 */
function initialTag(
  b: ChainBuilders,
  program: LegalizationProgram,
  instr: IrInstr,
  value: IrValueId,
  builtin: Arm,
  result: IrValueId,
): IrInstr[] {
  const tagged: TaggedObject[] = [
    ...globalObjectTag(b, program, instr),
    ...tagHolders(program).map(({ id, tag }) => ({
      id,
      inherited: true,
      answer: (r: IrValueId) => [b.text(`[object ${tag}]`, r)],
    })),
    // Last: the rows above have tags that shadow it on their heirs.
    ...iteratorPrototypeTag(b, program, instr),
  ];
  return byTaggedObject(b, instr, value, tagged, builtin)(result);
}

/**
 * A Number, String or Boolean object's kind by its primitive data (`undefined` for no wrapper), else each realm brand a
 * value of the program may carry in turn, (#7352) "Array" and "Error", else "Object".
 */
function builtinTag(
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
  const tagged: [brand: RealmBrand, tag: Arm][] = brands.map((brand) => [
    REALM_BRAND[brand],
    (s) => [b.text(`[object ${BRAND_TAG[brand]}]`, s)],
  ]);
  // (#7978) §23.2.3.38: %TypedArray.prototype%'s @@toStringTag getter answers a TypedArray's [[TypedArrayName]].
  if (!b.admitted.includes("symbol") && holdsFamily(program, "typedArray"))
    tagged.push([REALM_BRAND.typedArray, typedArrayTag(b, program, instr, value)]);
  const plain = tagged.reduceRight(
    (otherwise: Arm, [brand, tag]) =>
      (r: IrValueId): IrInstr[] => {
        const branded = b.fresh();
        return [...hasBrand(b, value, brand, branded), b.branch(branded, tag, otherwise, r)];
      },
    (r: IrValueId): IrInstr[] => [b.text(`[object ${OBJECT_TAG.object}]`, r)],
  );
  if (program.objects.wrappers.size === 0) return plain(result);
  return wrapperKindChain(
    b,
    instr,
    value,
    (kind, _data, r) =>
      kind === "undefined" || isFamilyPrimitive(kind) ? plain(r) : [b.text(`[object ${OBJECT_TAG[kind]}]`, r)],
    result,
  );
}

/** A TypedArray's tag, (#8211) unless a prototype change took it from the getter: then no object has one. */
function typedArrayTag(b: ChainBuilders, program: LegalizationProgram, instr: IrInstr, value: IrValueId): Arm {
  const named: Arm = (r) => {
    const tag = b.fresh();
    return [realmCall("js.object.typed-array-tag", [value], tag), b.intrinsic(instr, "js.value.as_string", [tag], r)];
  };
  if (!program.objects.setsPrototypeOf) return named;
  const untagged: Arm = (r) => [b.text(`[object ${OBJECT_TAG.object}]`, r)];
  return whereInherits(b, value, (r) => b.realmIntrinsic(TYPED_ARRAY_PROTOTYPE_ID, r), named, untagged);
}
