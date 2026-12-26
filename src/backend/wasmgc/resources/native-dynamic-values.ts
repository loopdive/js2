// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * (#7354 D1) The dynamic value's own runtime functions on the Prepared
 * standalone lane: strict equality, ToBoolean (#7354 T), the `undefined` value,
 * the `undefined` probe, (#7354 Ty) the string `typeof` test, (#7354 Fa) the function test and (#7354 L0a) the string
 * compare. Every body
 * is a shared pure builder; the number and Boolean carrier functions they call are the issued primitive
 * owners', never a lookalike.
 */
import type {
  PhysicalModuleReservations,
  FunctionReservation,
  GlobalReservation,
  TypeReservation,
} from "../../../wasm/physical/module-reservations.js";
import { I31_DIFFERENCE_MISS } from "../../../shared/contracts/dynamic-operator-helpers.js";
import { i32Const, localGet } from "../../../runtime/wasmgc/values/emit-idioms.js";
import type { IrInstrIntrinsic } from "../../../ir/core/nodes.js";
import type { NativeValueResourcePlan } from "../../../ir/program/native-value-resources.js";
import { buildObjectSameValueBody } from "../../../runtime/wasmgc/values/object-same-value-body.js";
import type { NativeBigIntReservations } from "./native-bigint.js";
import { buildStringCompareDefinition } from "../../../runtime/wasmgc/values/string-compare-body.js";
import type { NativeStringLayout } from "../../../runtime/wasmgc/values/string-layouts.js";
import { buildClosureRootTest } from "../../../runtime/wasmgc/values/closure-invocation-bodies.js";
import {
  buildExternRefTestBody,
  buildIsUndefinedBody,
  buildToBooleanDefinition,
} from "../../../runtime/wasmgc/values/primitive-layouts.js";
import type {
  NativeDeclaredValType,
  NativeStringValueDeclaration,
} from "../../../runtime/wasmgc/values/native-resource-declaration-types.js";
import {
  nativeStringLiteralReservationInventory,
  nativeStringTypeKeys,
  type NativeStringLiteralReservations,
} from "./native-string-literals.js";
import { UNDEF_F64_BITS } from "../../../shared/contracts/f64-value-markers.js";
import {
  executeNativeResourceRecipe,
  freezeNativeResourceRecipe,
  requireNativeDeclaredReservation,
} from "./native-resource-declarations.js";
import { requireCompletedNativeBooleans, type NativeBooleanReservations } from "./native-booleans.js";
import {
  requireCompletedNativeValues,
  requireNativeValueReservations,
  type NativeValueDependencies,
  type NativeValueReservations,
} from "./native-values.js";
import { COMPARABLE_OBJECT, SMALL_INTEGER, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";

/** Which of the functions the projection's intrinsics demand. */
export interface NativeDynamicValueSelection {
  readonly strictEq: boolean;
  /** (#7354 Str) A native string can reach the carrier, so strict equality takes the string arm. */
  readonly strictEqStrings: boolean;
  /** (#7354 L0a) Two string-kinded values ordered by code units (a relational operator's string arm). */
  readonly stringCompare: boolean;
  readonly i31Difference: boolean;
  readonly toBoolean: boolean;
  readonly undefinedValue: boolean;
  readonly isUndefined: boolean;
  /** (#7354 Ty) `typeof v === "string"`. */
  readonly isString: boolean;
  /** (#7354 Str2) The native string of a string-kinded value (ToString's string arm). */
  readonly asString: boolean;
  readonly isFunction: boolean;
  /** (#9722) The program makes the object that emulates `undefined`: a global keeps it, and ToBoolean takes its arm. */
  readonly emulateUndefined: boolean;
  readonly emulatesUndefined: boolean;
  /** (#7354 F1) The run-time abort of a conversion the realm cannot answer yet. */
  readonly unsupported: boolean;
  /** (#7486) The run-time abort that records its site's id in the exported global `__js_value_unsupported_site`. */
  readonly unsupportedAt: boolean;
  /** (#7732) The realm's BigInt carriers can reach the carrier: strict equality and ToBoolean take their arms. */
  readonly bigInts: boolean;
}

/**
 * What the program's realm and its frames ask of the dynamic value: (#7739) ToBoolean, which its descriptor
 * conversion and a held RegExp `flags` getter call, (#7732) whether its BigInts can reach the carrier, so strict
 * equality and that one ToBoolean take their BigInt arms, and (#7874) `undefined`, which a generator frame hands out.
 */
export interface NativeRealmValueDemand {
  readonly toBoolean: boolean;
  readonly bigInts: boolean;
  readonly undefinedValue: boolean;
}

/**
 * The functions the projection's executable dynamic-value intrinsics, and the realm (`realm`), demand, or
 * `undefined` when it has none. The `undefined` probe counts only when the
 * manifest bound it to the native runtime function, not the host import.
 */
export function selectNativeDynamicValues(
  intrinsics: readonly IrInstrIntrinsic[],
  stringsCarried: boolean,
  realm: NativeRealmValueDemand,
  wholeRuntime = false,
): NativeDynamicValueSelection | undefined {
  const has = (id: string) => wholeRuntime || intrinsics.some((instruction) => instruction.id === id);
  const toBoolean = realm.toBoolean || has("js.value.to_boolean");
  const emulateUndefined = has("js.value.emulate_undefined");
  const selection = {
    strictEq: has("js.value.strict_eq"),
    strictEqStrings: (wholeRuntime || stringsCarried) && has("js.value.strict_eq"),
    stringCompare: has("js.value.string_compare"),
    i31Difference: has("js.value.try_i31_difference"),
    toBoolean,
    undefinedValue: realm.undefinedValue || has("js.value.undefined"),
    isUndefined:
      wholeRuntime ||
      intrinsics.some(
        (instruction) =>
          instruction.id === "js.extern.is_undefined" &&
          instruction.provider?.kind === "callable" &&
          instruction.provider.target.binding.kind === "runtime",
      ),
    isString: has("js.value.is_string"),
    asString: has("js.value.as_string"),
    isFunction: has("js.value.is_function"),
    emulateUndefined,
    emulatesUndefined: emulateUndefined || has("js.value.emulates_undefined"),
    unsupported: has("js.value.unsupported"),
    unsupportedAt: has("js.value.unsupported_at"),
    bigInts: realm.bigInts && (has("js.value.strict_eq") || toBoolean),
  };
  return Object.values(selection).some(Boolean) ? selection : undefined;
}

const EXTERNREF = { kind: "externref" } as const;
const I32 = { kind: "i32" } as const;
const ROWS = [
  ["strictEq", "strict-eq", "__js_strict_eq", { params: [EXTERNREF, EXTERNREF], results: [I32] }],
  ["stringCompare", "string-compare", "__js_string_compare", { params: ["any-string", "any-string"], results: [I32] }],
  ["i31Difference", "i31-difference", "__js_try_i31_difference", { params: [EXTERNREF, EXTERNREF], results: [I32] }],
  ["toBoolean", "to-boolean", "__is_truthy", { params: [EXTERNREF], results: [I32] }],
  ["undefinedValue", "undefined-value", "__js_undefined", { params: [], results: [EXTERNREF] }],
  ["isUndefined", "is-undefined", "__extern_is_undefined", { params: [EXTERNREF], results: [I32] }],
  ["isString", "typeof-string", "__typeof_string", { params: [EXTERNREF], results: [I32] }],
  // (#7354 Str2) The result is the string owner's AnyString type, resolved by key.
  ["asString", "as-string", "__js_as_string", { params: [EXTERNREF], results: ["any-string"] }],
  ["isFunction", "typeof-function", "__typeof_function", { params: [EXTERNREF], results: [I32] }],
  ["emulateUndefined", "emulate-undefined", "__js_emulate_undefined", { params: [EXTERNREF], results: [EXTERNREF] }],
  ["emulatesUndefined", "emulates-undefined", "__js_emulates_undefined", { params: [EXTERNREF], results: [I32] }],
  ["unsupported", "unsupported", "__js_value_unsupported", { params: [], results: ["any-string"] }],
  ["unsupportedAt", "unsupported-at", "__js_value_unsupported_at", { params: [I32], results: ["any-string"] }],
] as const;
/** (#7486) The global the site-naming abort stores its site's id in, exported under its name; -1 until a trap. */
export const UNSUPPORTED_SITE = "__js_value_unsupported_site";

/** `stringKey` names the native string owner whose AnyString type `as_string` answers. */
export function declareNativeDynamicValueResources(
  key: string,
  selection: NativeDynamicValueSelection,
  stringKey: string,
) {
  const anyString: NativeDeclaredValType = { kind: "ref", typeKey: nativeStringTypeKeys(stringKey).any };
  const declarations: NativeStringValueDeclaration[] = ROWS.filter(([field]) => selection[field]).map(
    ([, role, name, signature]) => ({
      key: key + ":" + role,
      role: ["values", role],
      space: "function",
      name,
      signature: {
        params: signature.params.map((type) => (type === "any-string" ? anyString : type)),
        results: signature.results.map((type) => (type === "any-string" ? anyString : type)),
      },
    }),
  );
  if (selection.unsupportedAt)
    declarations.push({
      key: key + ":unsupported-site",
      role: ["values", "unsupported-site"],
      space: "global",
      name: UNSUPPORTED_SITE,
      valueType: I32,
      mutable: true,
    });
  if (selection.emulatesUndefined)
    declarations.push({
      key: key + ":undefined-emulation",
      role: ["values", "undefined-emulation"],
      space: "global",
      name: "__js_undefined_emulation",
      valueType: { kind: "eqref" },
      mutable: true,
    });
  return freezeNativeResourceRecipe({
    declarations,
    reservationSteps: declarations.map((row) => ({
      phase: "resources" as const,
      kind: "reserve" as const,
      resourceKey: row.key,
    })),
  });
}

export interface NativeDynamicValueReservations {
  readonly strictEq?: FunctionReservation;
  readonly stringCompare?: FunctionReservation;
  readonly i31Difference?: FunctionReservation;
  readonly toBoolean?: FunctionReservation;
  readonly undefinedValue?: FunctionReservation;
  readonly isUndefined?: FunctionReservation;
  readonly isString?: FunctionReservation;
  readonly asString?: FunctionReservation;
  readonly isFunction?: FunctionReservation;
  readonly unsupported?: FunctionReservation;
  readonly unsupportedAt?: FunctionReservation;
  readonly unsupportedSite?: GlobalReservation;
  readonly emulateUndefined?: FunctionReservation;
  readonly emulatesUndefined?: FunctionReservation;
  readonly undefinedEmulation?: GlobalReservation;
}
/** Issued native string resources. Ordering uses flatten directly; strict equality delegates to equals,
 * which is issued when native strings can reach the carrier and strict equality is selected. */
export interface NativeDynamicValueStrings {
  readonly layout: NativeStringLayout;
  readonly flatten: FunctionReservation;
  readonly equals: FunctionReservation | undefined;
}
/** Strict equality delegates flattening to the issued string equality helper. */
const stringEquality = (strings: NativeDynamicValueStrings, equals: FunctionReservation) => ({
  anyStrTypeIdx: strings.layout.anyStrTypeIdx,
  strFlattenIdx: undefined,
  strEqualsIdx: equals.handle,
});
/** No string arm: no native string reaches the carrier. */
const NO_STRING_EQUALITY = { anyStrTypeIdx: -1, strFlattenIdx: undefined, strEqualsIdx: undefined } as const;
/** (#7732) Strict equality's BigInt arm: the realm's exact carrier equality. */
const bigIntEquality = (bigints: NativeBigIntReservations) => ({
  typeofBigIdx: bigints.isBigInt.handle,
  bigint: { kind: "carrier" as const, equalIdx: bigints.equal.handle },
});
/** No BigInt arm: no BigInt reaches the carrier. */
const NO_BIGINT_EQUALITY = { typeofBigIdx: undefined, bigint: undefined } as const;
interface Owner {
  readonly tx: PhysicalModuleReservations;
  readonly values: NativeValueReservations;
  readonly strings: NativeDynamicValueStrings | undefined;
  readonly booleans: NativeBooleanReservations | undefined;
  readonly requirements: NativeValueResourcePlan;
  readonly dependencies: NativeValueDependencies;
  readonly selection: NativeDynamicValueSelection;
  filled: boolean;
  published: boolean;
}
const owners = new WeakMap<NativeDynamicValueReservations, Owner>();
function fail(detail: string): never {
  throw new Error("native dynamic value resources: " + detail);
}

/** The dynamic-value lane's value resources always depend on the native string owner (native-string-values.ts). */
function carrierStringPack(dependencies: NativeValueDependencies): NativeStringLiteralReservations {
  if (dependencies.strings.kind !== "native-string") fail("the dynamic value requires the native string owner");
  return dependencies.strings.stringPack;
}

/** Strict equality reads Boolean payloads, so it requires the issued Boolean predicates. */
export function reserveNativeDynamicValueResources(
  tx: PhysicalModuleReservations,
  key: string,
  selection: NativeDynamicValueSelection,
  values: NativeValueReservations,
  booleans: NativeBooleanReservations | undefined,
  requirements: NativeValueResourcePlan,
  dependencies: NativeValueDependencies,
  strings: NativeDynamicValueStrings | undefined,
): NativeDynamicValueReservations {
  if (!key || tx.state !== "reserving") fail("invalid reservation phase/key");
  if (selection.strictEq && !booleans) fail("strict equality requires the Boolean predicates");
  requireNativeValueReservations(tx, values, requirements, dependencies);
  const stringPack = carrierStringPack(dependencies);
  const { typePack } = nativeStringLiteralReservationInventory(tx, stringPack);
  const records = executeNativeResourceRecipe(
    tx,
    declareNativeDynamicValueResources(key, selection, typePack.key),
    new Map(typePack.types.map((token) => [token.key, token])),
  );
  const pack: NativeDynamicValueReservations = Object.freeze({
    ...Object.fromEntries(
      ROWS.filter(([field]) => selection[field]).map(([field, role]) => [
        field,
        requireNativeDeclaredReservation(records, key + ":" + role, "function"),
      ]),
    ),
    ...(selection.unsupportedAt
      ? { unsupportedSite: requireNativeDeclaredReservation(records, key + ":unsupported-site", "global") }
      : {}),
    ...(selection.emulatesUndefined
      ? { undefinedEmulation: requireNativeDeclaredReservation(records, key + ":undefined-emulation", "global") }
      : {}),
  });
  owners.set(pack, {
    tx,
    values,
    strings,
    booleans,
    requirements,
    dependencies,
    selection,
    filled: false,
    published: false,
  });
  return pack;
}

/**
 * `closureRoot` is the source closures' wrapper root, when the program has a closure; (#7732) `bigints` the realm's
 * BigInt carriers, which strict equality's BigInt arm and ToBoolean read. The reserved ordinary object root
 * proves identity comparison for native ordinary objects and their subtypes.
 */
export function fillNativeDynamicValueResources(
  tx: PhysicalModuleReservations,
  pack: NativeDynamicValueReservations,
  closureRoot: TypeReservation | undefined,
  bigints: NativeBigIntReservations | undefined,
  ordinaryObject: TypeReservation | undefined,
): void {
  const owner = owners.get(pack);
  if (!owner || owner.tx !== tx) fail("foreign resource owner");
  if (owner.filled) fail("duplicate fill");
  const { values, booleans, strings } = owner;
  const bigIntArms = owner.selection.bigInts
    ? (bigints ?? fail("BigInt arms require the realm's carriers"))
    : undefined;
  requireCompletedNativeValues(tx, values, owner.requirements, owner.dependencies);
  if (pack.strictEq) {
    requireCompletedNativeBooleans(tx, booleans!, values, owner.requirements, owner.dependencies);
    tx.fillFunction(pack.strictEq, {
      locals: [
        { name: "aa", type: { kind: "anyref" } },
        { name: "ba", type: { kind: "anyref" } },
      ],
      // IsStrictlyEqual (§7.2.15) is SameValue's dispatch with Number::equal. (#7732) The BigInt arm is the realm's
      // exact carrier equality, where a BigInt can reach the carrier; (#7354 T) the null reference takes the body's
      // null arm; (#7354 Str) the string arm compares code units whenever a native string can reach the carrier.
      body: buildObjectSameValueBody({
        stringInputs: "any",
        typeofNumIdx: values.functions.isNumber.handle,
        typeofBoolIdx: booleans!.isBoolean.handle,
        unboxNumIdx: values.functions.unboxNumber.handle,
        unboxBoolIdx: booleans!.unboxBoolean.handle,
        numberEquality: "number-equal",
        i31NumberEquality: true,
        ...(ordinaryObject && closureRoot
          ? { identityCarriers: { ordinary: tx.physicalIndex(ordinaryObject), closure: tx.physicalIndex(closureRoot) } }
          : {}),
        ...(strings?.equals ? stringEquality(strings, strings.equals) : NO_STRING_EQUALITY),
        ...(bigIntArms ? bigIntEquality(bigIntArms) : NO_BIGINT_EQUALITY),
      }),
    });
  }
  if (pack.i31Difference)
    tx.fillFunction(pack.i31Difference, {
      locals: [
        { name: "lhs", type: { kind: "anyref" } },
        { name: "rhs", type: { kind: "anyref" } },
      ],
      body: [
        localGet(0),
        { op: "value.to_object" },
        { op: "local.tee", index: 2 },
        { op: "object.is", type: SMALL_INTEGER },
        localGet(1),
        { op: "value.to_object" },
        { op: "local.tee", index: 3 },
        { op: "object.is", type: SMALL_INTEGER },
        { op: "i32.and" },
        {
          op: "if",
          blockType: { kind: "val", type: I32 },
          then: [
            localGet(2),
            { op: "object.as", type: SMALL_INTEGER },
            { op: "integer.unbox" },
            localGet(3),
            { op: "object.as", type: SMALL_INTEGER },
            { op: "integer.unbox" },
            { op: "i32.sub" },
          ],
          else: [i32Const(I31_DIFFERENCE_MISS)],
        },
      ],
    });
  // The reservation passes `strings` whenever the string compare is selected (native-string-values.ts).
  if (pack.stringCompare)
    tx.fillFunction(pack.stringCompare, buildStringCompareDefinition(strings!.layout, strings!.flatten.handle));
  // The admitted carriers are the number and Boolean boxes, the `undefined` singleton, the null reference,
  // (#7354 Str) a native string, falsy when empty, and (#7732) the realm's BigInt carriers where they can reach it.
  const carrierStrings = owner.dependencies.strings;
  if (pack.toBoolean)
    tx.fillFunction(
      pack.toBoolean,
      buildToBooleanDefinition({
        anyValueTypeIdx: values.types.anyValue.typeIndex,
        schedule: "boolean-first",
        boxNumberTypeIdx: values.types.boxedNumber.typeIndex,
        boxBooleanTypeIdx: values.types.boxedBoolean.typeIndex,
        bigIntTypeIdx: bigIntArms?.type.typeIndex,
        ...(bigIntArms ? { wideBigIntTypeIdx: bigIntArms.wide.typeIndex } : {}),
        anyStringTypeIdx:
          carrierStrings.kind === "native-string" ? carrierStrings.stringPack.layout.anyStrTypeIdx : undefined,
        ...(pack.emulatesUndefined && { emulatesUndefinedIdx: pack.emulatesUndefined.handle }),
      }),
    );
  if (pack.undefinedValue)
    tx.fillFunction(pack.undefinedValue, {
      locals: [],
      body: [{ op: "global.get", index: tx.physicalIndex(values.globals.undefined) }, { op: "value.from_object" }],
    });
  if (pack.isUndefined)
    tx.fillFunction(pack.isUndefined, {
      locals: [{ name: "any", type: { kind: "anyref" } }],
      body: buildIsUndefinedBody(
        values.types.anyValue.typeIndex,
        values.types.boxedNumber.typeIndex,
        1,
        UNDEF_F64_BITS,
      ),
    });
  const anyStrTypeIdx = carrierStringPack(owner.dependencies).layout.anyStrTypeIdx;
  if (pack.isString) tx.fillFunction(pack.isString, { locals: [], body: buildExternRefTestBody(anyStrTypeIdx) });
  // Called only on a value `is_string` answered: the cast cannot fail.
  if (pack.asString)
    tx.fillFunction(pack.asString, {
      locals: [],
      body: [{ op: "local.get", index: 0 }, { op: "value.to_object" }, { op: "object.as", type: anyStrTypeIdx }],
    });
  // (#7354 Fa) A function value enters the carrier as a source closure or (G1) as a built-in the realm holds, and every
  // such carrier descends from the wrapper root: the source closures', or without them the realm's own. A program with
  // neither (it reads a catch binding, which admits the built-ins an error leads to, but has no realm) holds none.
  if (pack.isFunction)
    tx.fillFunction(pack.isFunction, {
      locals: [],
      body: closureRoot ? buildClosureRootTest(0, tx.physicalIndex(closureRoot)) : [{ op: "i32.const", value: 0 }],
    });
  fillUndefinedEmulation(tx, pack);
  if (pack.unsupported) tx.fillFunction(pack.unsupported, { locals: [], body: [{ op: "unreachable" }] });
  if (pack.unsupportedAt) {
    const site = tx.physicalIndex(pack.unsupportedSite!);
    tx.fillGlobal(pack.unsupportedSite!, [{ op: "i32.const", value: -1 }]);
    tx.fillFunction(pack.unsupportedAt, {
      locals: [],
      body: [{ op: "local.get", index: 0 }, { op: "global.set", index: site }, { op: "unreachable" }],
    });
  }
  owner.filled = true;
}

/** (#9722) The global of the object that emulates `undefined` (null: none yet), its setter, which keeps the first and answers it, and its test by identity. */
function fillUndefinedEmulation(tx: PhysicalModuleReservations, pack: NativeDynamicValueReservations): void {
  if (!pack.undefinedEmulation) return;
  const object = tx.physicalIndex(pack.undefinedEmulation);
  const comparable: NeutralInstr[] = [
    localGet(0),
    { op: "value.to_object" },
    { op: "object.as", type: COMPARABLE_OBJECT, nullable: true },
  ];
  tx.fillGlobal(pack.undefinedEmulation, [{ op: "object.null", type: COMPARABLE_OBJECT }]);
  if (pack.emulateUndefined)
    tx.fillFunction(pack.emulateUndefined, {
      locals: [],
      body: [
        { op: "global.get", index: object },
        { op: "object.is_null" },
        { op: "if", blockType: { kind: "empty" }, then: [...comparable, { op: "global.set", index: object }] },
        { op: "global.get", index: object },
        { op: "value.from_object" },
      ],
    });
  tx.fillFunction(pack.emulatesUndefined!, {
    locals: [],
    body: [
      ...comparable,
      { op: "global.get", index: object },
      { op: "object.same" },
      localGet(0),
      { op: "object.is_null" },
      { op: "i32.eqz" },
      { op: "i32.and" },
    ],
  });
}

/** (#7486) Export the site-naming abort's global, where the program has one. */
export function publishNativeDynamicValues(tx: PhysicalModuleReservations, pack: NativeDynamicValueReservations): void {
  if (tx.state !== "filling") fail("publication requires filling phase");
  requireCompletedNativeDynamicValues(tx, pack);
  if (!pack.unsupportedSite) return;
  const owner = owners.get(pack)!;
  if (owner.published) fail("duplicate site publication");
  tx.defineExport(pack.unsupportedSite.key + ":export", UNSUPPORTED_SITE, pack.unsupportedSite);
  owner.published = true;
}

export function requireCompletedNativeDynamicValues(
  tx: PhysicalModuleReservations,
  pack: NativeDynamicValueReservations,
): NativeDynamicValueReservations {
  const owner = owners.get(pack);
  if (!owner || owner.tx !== tx) fail("foreign resource owner");
  if (!owner.filled) fail("incomplete resources");
  for (const token of Object.values(pack)) tx.assertCompletedReservation(token);
  return pack;
}
