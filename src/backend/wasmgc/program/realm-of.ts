// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8781) A function's [[Realm]] in a program that makes realms (`realm-copies.ts`). A built-in function holds its
 * realm's identity. A source function is a closure the program's one compiled body makes, whichever realm runs it, so
 * the copy that initializes the closure's bag names itself there, as the bag's numbered brand
 * (`shared/contracts/realm-brands.ts`), which no function has otherwise.
 */
import { BUILTIN_FUNCTION_REALM_FIELD } from "../../../runtime/wasmgc/values/builtin-function-layouts.js";
import { CLOSURE_BAG_FIELD_IDX } from "../../../runtime/wasmgc/values/closure-layouts.js";
import {
  i32Const as i32,
  i32If,
  ifEmpty as when,
  localGet as get,
  objectAs,
  objectIs,
  recordGet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { markBrand, objectFlags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { BRAND_NUMBER_SHIFT, FUNCTION_REALM_MASK, functionRealm } from "../../../shared/contracts/realm-brands.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { RealmCopySlots, WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";

/** `realm-of`'s answer for a proxy, whose routed function runs in its caller's realm. */
export const CALLERS_REALM = -1;

const RETURN: NeutralInstr = { op: "return" };

/** The bag, as an externref, of the closure `closure` pushes. */
const bagOf = ({ root }: RealmCopySlots["closures"], closure: readonly NeutralInstr[]): NeutralInstr[] => [
  ...closure,
  objectAs(root),
  recordGet(root, CLOSURE_BAG_FIELD_IDX),
];

/** Names realm `realm` in the bag of the source function in parameter 0. */
export const markSourceFunctionRealm = (closures: RealmCopySlots["closures"], realm: number): NeutralInstr[] =>
  markBrand(closures.object, bagOf(closures, [get(0), { op: "value.to_object" }]), functionRealm(realm));

/**
 * `(value) -> realm`: 1 to n for a function of a copy, by its [[Realm]]; {@link CALLERS_REALM} for a proxy; else 0, the
 * module's own realm. `realms` are the copies' identities, of type `identityType`.
 */
export function realmOfFunction(
  slots: RealmCopySlots,
  identityType: ValType,
  realms: readonly { readonly identity: number }[],
): WasmFunction<NeutralInstr> {
  const [value, realm] = [1, 2];
  const { closures } = slots;
  return {
    name: "realm-copies:realm-of",
    typeIdx: slots.realmOfType,
    exported: false,
    locals: [
      { name: "value", type: { kind: "anyref" } },
      { name: "realm", type: identityType },
    ],
    body: [
      get(0),
      { op: "value.to_object" },
      { op: "local.set", index: value },
      ...(slots.proxies === undefined ? [] : [get(value), objectIs(slots.proxies), when([i32(CALLERS_REALM), RETURN])]),
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          ...slots.builtins.flatMap((type): NeutralInstr[] => [
            get(value),
            objectIs(type),
            when([
              get(value),
              objectAs(type),
              recordGet(type, BUILTIN_FUNCTION_REALM_FIELD),
              { op: "local.set", index: realm },
              { op: "br", depth: 1 },
            ]),
          ]),
          get(value),
          objectIs(closures.root),
          when([...realmOfBag(closures, bagOf(closures, [get(value)])), RETURN]),
        ],
      },
      // A value that is no function: a copy not yet initialized has a null identity too.
      get(realm),
      { op: "object.is_null" },
      when([i32(0), RETURN]),
      ...realms.flatMap(({ identity }, at): NeutralInstr[] => [
        get(realm),
        { op: "global.get", index: identity },
        { op: "object.same" },
        when([i32(at + 1), RETURN]),
      ]),
      i32(0),
    ],
  };
}

/**
 * `(value) -> realm`: for a built-in object one of `objects`' globals holds, the place of its realm there, the module's
 * own first; {@link CALLERS_REALM} for any other object. For a function the realm that `realmOf` answers.
 */
export function realmOfPartialObject(
  { realmOfType, closures: { object } }: RealmCopySlots,
  objects: readonly (readonly number[])[],
  realmOf: number,
): WasmFunction<NeutralInstr> {
  const value: NeutralInstr[] = [get(0), { op: "value.to_object" }];
  // A copy not yet initialized holds null.
  const isHeldBy = (index: number, then: NeutralInstr[]): NeutralInstr[] => {
    const held: NeutralInstr[] = [{ op: "global.get", index }, { op: "value.to_object" }];
    const same = [...value, objectAs(object), ...held, objectAs(object), { op: "object.same" } as const, when(then)];
    return [...held, objectIs(object), when(same)];
  };
  return {
    name: "realm-copies:realm-of-partial-object",
    typeIdx: realmOfType,
    exported: false,
    locals: [],
    body: [
      ...value,
      objectIs(object),
      { op: "i32.eqz" },
      when([get(0), { op: "call", funcIdx: realmOf }, RETURN]),
      ...objects.flatMap((globals, realm) => globals.flatMap((index) => isHeldBy(index, [i32(realm), RETURN]))),
      i32(CALLERS_REALM),
    ],
  };
}

/** The realm the bag `bag` pushes names: 0 where it names none, or the closure has none yet. */
const realmOfBag = ({ object }: RealmCopySlots["closures"], bag: readonly NeutralInstr[]): NeutralInstr[] => [
  ...bag,
  { op: "value.to_object" },
  objectIs(object),
  i32If(
    [
      ...objectFlags(object, bag),
      i32(BRAND_NUMBER_SHIFT),
      { op: "i32.shr_u" },
      i32(FUNCTION_REALM_MASK),
      { op: "i32.and" },
    ],
    [i32(0)],
  ),
];
