// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 G1) What the kernel seeds for the intrinsic families a realm holds (`heldCatalogRows`): each member's own
 * properties beyond `length` and `name` (strings, (#7350 B3a) numbers, realm references), and the family's ordinary
 * objects (its prototypes), read from the catalog so the kernel writes no row of its own. (#7574) The realm's root,
 * `%Object.prototype%`, is the kernel's `object-prototype` wherever a row links or refers to it.
 */
import { OBJECT_PROTOTYPE_ID, type NativeRealmIntrinsic } from "../../../runtime/contracts/native-realm-catalog.js";
import { heldValueIds, type NativeRealmDescription } from "../../../ir/program/native-realm-requirements.js";
import type {
  NativeBuiltinFunctionRequirements,
  NativeBuiltinProperty,
} from "../resources/native-builtin-function-requests.js";

const SEEDED_BY_THE_KERNEL = new Set(["length", "name"]);

/** The kernel's name of the realm object `id`: the root is its `object-prototype`. */
const kernelId = (id: string): string => (id === OBJECT_PROTOTYPE_ID ? "object-prototype" : id);

/**
 * (#7489) The realm's entry or object for a catalog id, `undefined` where the realm `description` does not hold its value
 * (`heldValueIds`): a bootstrap function's entry is named by its behavior.
 */
export function realmEntryOf(description: NativeRealmDescription): (id: string) => string | undefined {
  const { catalog } = description;
  const values = heldValueIds(description);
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
 * (`BUILTIN_REACHABLE_KEYS`). (#7489) Where `accessors` (the program can reach one, `restrictedFunctionAccessors`) an
 * accessor is seeded with its realm getter and setter (%Function.prototype%'s `caller` and `arguments`, both
 * %ThrowTypeError%).
 */
export function familyProperties(
  row: NativeRealmIntrinsic,
  entryOf: (id: string) => string | undefined,
  accessors: boolean,
): NativeBuiltinProperty[] {
  return row.properties.flatMap((property): NativeBuiltinProperty[] => {
    if (property.key.kind !== "string" || (row.callable && SEEDED_BY_THE_KERNEL.has(property.key.value))) return [];
    const seeded = (value: NativeBuiltinProperty["value"], writable: boolean): NativeBuiltinProperty[] => [
      { key: property.key.value, value, writable, configurable: property.configurable },
    ];
    if (property.kind === "accessor") {
      const [get, set] = [entryOf(property.get), entryOf(property.set)];
      return !accessors || get === undefined || set === undefined ? [] : seeded({ kind: "accessor", get, set }, false);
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

/** (#7580) Whether the realm holds one of the properties the held row `row` fixes (`NativeRealmIntrinsic.fixed`). */
export const holdsFixedProperty = (row: NativeRealmIntrinsic): boolean =>
  row.properties.some(({ key }) => key.kind === "string" && row.fixed?.includes(key.value));

/**
 * The held families' ordinary objects, each after the object it links to (catalog order), and (#7574) the root's
 * properties whose value is a held family member, as the kernel's requirement fields: none where the realm holds no
 * family, so such a realm's requirements are what they were.
 */
export function familyObjects(
  heldRows: readonly NativeRealmIntrinsic[],
  entryOf: (id: string) => string | undefined,
): Pick<NativeBuiltinFunctionRequirements, "objects" | "root"> {
  const objects = heldRows
    .filter((row) => row.heldWith !== undefined && row.callable === undefined)
    .map((row) => ({
      id: row.id,
      prototype: kernelId(row.prototype!),
      ...(row.primitiveData === undefined ? {} : { primitiveData: row.primitiveData }),
      ...(row.array ? { array: row.array } : {}),
      // A family's ordinary objects hold no accessor in the catalog.
      properties: familyProperties(row, entryOf, false),
      ...(row.identityOnly ? { identityOnly: true as const } : {}),
    }));
  const members = new Set(heldRows.flatMap((row) => (row.heldWith === undefined ? [] : [row.id])));
  const rootRow = heldRows.find((row) => row.id === OBJECT_PROTOTYPE_ID)!;
  const held = rootRow.properties.filter(
    (property) => property.kind === "data" && property.value.kind === "intrinsic" && members.has(property.value.id),
  );
  const root = familyProperties({ ...rootRow, properties: held }, entryOf, false);
  return { ...(objects.length === 0 ? {} : { objects }), ...(root.length === 0 ? {} : { root }) };
}
