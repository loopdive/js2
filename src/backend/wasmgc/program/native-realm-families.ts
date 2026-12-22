// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 G1) What the kernel seeds for the intrinsic families a realm holds (`heldCatalogRows`): each member's own
 * properties beyond `length` and `name` (strings, (#7350 B3a) numbers, realm references), and the family's ordinary
 * objects (its prototypes), read from the catalog so the kernel writes no row of its own. (#7574) The realm's root,
 * `%Object.prototype%`, is the kernel's `object-prototype` wherever a row links or refers to it.
 */
import {
  FUNCTION_PROTOTYPE_ID,
  GLOBAL_OBJECT_ID,
  OBJECT_PROTOTYPE_ID,
  type NativeRealmIntrinsic,
} from "../../../runtime/contracts/native-realm-catalog.js";
import type { NativeRealmDescription } from "../../../ir/program/native-realm-requirements.js";
import type {
  NativeBuiltinFunctionRequirements,
  NativeBuiltinObject,
  NativeBuiltinProperty,
} from "../resources/native-builtin-function-requests.js";
import { WELL_KNOWN_SYMBOL_IDS } from "../../../runtime/contracts/well-known-symbols.js";
import type { NativeRealmPropertyKey } from "../../../runtime/contracts/native-realm-catalog.js";
/**
 * The symbol keys the kernel seeds, by catalog key: (#8108) a species constructor's `@@species` and (#8119) a default
 * iterator's owner's `@@iterator` beside `@@toStringTag`, and (#8589) Function.prototype's `@@hasInstance` and
 * Array.prototype's `@@unscopables`.
 */
const SEEDED_SYMBOLS: Partial<Record<string, number>> = {
  "Symbol.toStringTag": WELL_KNOWN_SYMBOL_IDS.toStringTag,
  "Symbol.species": WELL_KNOWN_SYMBOL_IDS.species,
  "Symbol.iterator": WELL_KNOWN_SYMBOL_IDS.iterator,
  "Symbol.split": WELL_KNOWN_SYMBOL_IDS.split,
  "Symbol.hasInstance": WELL_KNOWN_SYMBOL_IDS.hasInstance,
  "Symbol.unscopables": WELL_KNOWN_SYMBOL_IDS.unscopables,
};
const realmStorageKey = (key: NativeRealmPropertyKey) =>
  key.kind === "string" ? key.value : SEEDED_SYMBOLS[key.value];

const SEEDED_BY_THE_KERNEL = new Set(["length", "name"]);

/**
 * The kernel's name of the realm object `id`: the root is its `object-prototype`, (#8130) Function.prototype its
 * entry `function-prototype`.
 */
const KERNEL_IDS: ReadonlyMap<string, string> = new Map([
  [OBJECT_PROTOTYPE_ID, "object-prototype"],
  [FUNCTION_PROTOTYPE_ID, "function-prototype"],
]);
const kernelId = (id: string): string => KERNEL_IDS.get(id) ?? id;

/**
 * (#7489) The realm's entry or object for a catalog id, `undefined` where the realm does not hold its value (`values`, the
 * realm description's `heldValueIds`): a bootstrap function's entry is named by its behavior.
 */
export function realmEntryOf(
  { catalog }: NativeRealmDescription,
  values: ReadonlySet<string>,
): (id: string) => string | undefined {
  return (id) =>
    catalog.bootstrap.includes(id)
      ? catalog.intrinsics.find((row) => row.id === id)?.callable?.implementation
      : values.has(id)
        ? id
        : undefined;
}

/**
 * A held row's own properties beyond `length` and `name`, as the kernel defines them (catalog order). `entryOf` names
 * the realm's entry or object for a catalog id, or `undefined` where the realm does not hold that intrinsic: a property
 * naming one is not seeded, and every read that could reach it refuses or aborts at its site
 * (`BUILTIN_REACHABLE_KEYS`). Where `accessors` (`seedsAccessors`) an accessor is seeded with its realm getter and
 * setter ((#7489) %Function.prototype%'s `caller` and `arguments`, both %ThrowTypeError%); (#7739) a getter-only
 * accessor with its getter alone.
 */
export function familyProperties(
  row: NativeRealmIntrinsic,
  entryOf: (id: string) => string | undefined,
  accessors: boolean,
): NativeBuiltinProperty[] {
  return row.properties.flatMap((property): NativeBuiltinProperty[] => {
    const key = realmStorageKey(property.key);
    if (key === undefined || (typeof key === "string" && row.callable && SEEDED_BY_THE_KERNEL.has(key))) return [];
    const seeded = (value: NativeBuiltinProperty["value"], writable: boolean): NativeBuiltinProperty[] => [
      {
        key,
        value,
        writable,
        configurable: property.configurable,
        ...(property.enumerable ? { enumerable: true as const } : {}),
      },
    ];
    if (property.kind === "accessor") {
      // A catalog accessor without a setter has `null` here, one whose setter the realm does not hold `undefined`.
      const [get, set] = [entryOf(property.get), property.set === undefined ? null : entryOf(property.set)];
      return !accessors || get === undefined || set === undefined
        ? []
        : seeded({ kind: "accessor", get, ...(set === null ? {} : { set }) }, false);
    }
    if (property.value.kind !== "intrinsic") return seeded(property.value, property.writable);
    const id = entryOf(property.value.id);
    return id === undefined ? [] : seeded({ kind: "intrinsic", id: kernelId(id) }, property.writable);
  });
}

/**
 * (#7580) Whether `row`, a function value the realm holds without a family, is the root's own property (P1's
 * methods), which the kernel installs there; any other (`Object`'s statics) is held by its family's property lists.
 */
export const isRootMethod = (heldRows: readonly NativeRealmIntrinsic[], row: NativeRealmIntrinsic): boolean =>
  row.heldWith === undefined &&
  heldRows
    .find(({ id }) => id === OBJECT_PROTOTYPE_ID)!
    .properties.some(
      (property) => property.kind === "data" && property.value.kind === "intrinsic" && property.value.id === row.id,
    );

/**
 * (#7580) Whether the realm holds one of the properties the held row `row` fixes (`NativeRealmIntrinsic.fixed`) or
 * (#8150) guards (`NativeRealmIntrinsic.guarded`).
 */
export const holdsMarkedProperty = (row: NativeRealmIntrinsic, mark: "fixed" | "guarded"): boolean =>
  row.properties.some(({ key }) => key.kind === "string" && row[mark]?.includes(key.value));

/**
 * The held families' ordinary objects, each after the object it links to (catalog order), and (#7574) the root's
 * properties whose value is a held family member, as the kernel's requirement fields: none where the realm holds no
 * family, so such a realm's requirements are what they were.
 */
export function familyObjects(
  heldRows: readonly NativeRealmIntrinsic[],
  entryOf: (id: string) => string | undefined,
  {
    scriptProperties,
    createdProperties,
    globalEnumeration,
  }: Pick<NativeBuiltinObject, "scriptProperties" | "createdProperties" | "globalEnumeration">,
): Pick<NativeBuiltinFunctionRequirements, "objects" | "root"> {
  const objects = heldRows
    .filter((row) => row.heldWith !== undefined && row.callable === undefined)
    .map((row) => ({
      id: row.id,
      prototype: row.prototype === null ? null : kernelId(row.prototype),
      ...(row.primitiveData === undefined ? {} : { primitiveData: row.primitiveData }),
      ...(row.array ? { array: row.array } : {}),
      // (#7739) An accessor of a family's object (%RegExp.prototype%'s `source`) is seeded where its getter is held.
      properties: familyProperties(row, entryOf, true),
      ...(row.id === GLOBAL_OBJECT_ID && scriptProperties?.length ? { scriptProperties } : {}),
      ...(row.id === GLOBAL_OBJECT_ID && createdProperties?.length ? { createdProperties } : {}),
      ...(row.id === GLOBAL_OBJECT_ID && globalEnumeration ? { globalEnumeration } : {}),
      ...(row.initialStringKeys ? { ordinaryProperties: true as const } : {}),
      ...(row.identityOnly ? { identityOnly: true as const } : {}),
      ...(holdsMarkedProperty(row, "fixed") ? { fixed: true as const } : {}),
      ...(holdsMarkedProperty(row, "guarded") ? { guarded: true as const } : {}),
    }));
  const members = new Set(heldRows.flatMap((row) => (row.heldWith === undefined ? [] : [row.id])));
  const rootRow = heldRows.find((row) => row.id === OBJECT_PROTOTYPE_ID)!;
  const held = rootRow.properties.filter(
    (property) => property.kind === "data" && property.value.kind === "intrinsic" && members.has(property.value.id),
  );
  const root = familyProperties({ ...rootRow, properties: held }, entryOf, false);
  return { ...(objects.length === 0 ? {} : { objects }), ...(root.length === 0 ? {} : { root }) };
}
