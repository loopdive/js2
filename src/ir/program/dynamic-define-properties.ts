// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9253) ObjectDefineProperties (§20.1.2.3.1), which `Object.defineProperties` and `Object.create` share: the realm's own
 * loop (`js.object.descriptors-define`), but for a TypedArray, whose elements convert their values, the IR's.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { REALM_BRAND } from "../../runtime/contracts/native-realm-catalog.js";
import { createDataProperty } from "./dynamic-array-like.js";
import { whereBranded } from "./dynamic-builtin-methods.js";
import { forEachEnumerableOwn } from "./dynamic-copy-properties.js";
import { TO_PROPERTY_DESCRIPTOR, definePropertyOrThrow, describedBy } from "./dynamic-define-property.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { TO_OBJECT, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { carried, type Arm } from "./dynamic-value-chains.js";
import { holdsFamily, isUncoercible, type CarrierKind } from "./dynamic-value-kinds.js";
import { CARRIER } from "./dynamic-value-types.js";
import { forEachKey } from "./own-key-loop.js";
import {
  byKernelObject,
  ownKeyList,
  unlessStringObject,
  unlessUnheldOwnKey,
  wherePartialPrototype,
} from "./own-property-guards.js";
import { withProxies } from "./proxy-dispatch.js";

/**
 * (#9082) Steps 2-4 for the `source` of descriptors: `result`, a new object with the ToPropertyDescriptor of each of its
 * own enumerable properties under that key.
 */
function describeProperties(b: ObjectStaticBuilders, instr: IrInstr, source: IrValueId, result: IrValueId): IrInstr[] {
  b.kinds.learn(result, ["object"]);
  return [
    realmCall("js.object.create-null", [], result),
    ...forEachEnumerableOwn(b, instr, source, "Object.defineProperties", (attributes, key) => {
      const record = b.fresh();
      const described = describedBy(b, instr, attributes, (fields) => (r) => [carried(fields, r)]);
      return [...described(record), ...createDataProperty(b, result, key, record)];
    }),
  ];
}

/**
 * Step 5 for the TypedArray `object`, answering it: DefinePropertyOrThrow of each of the `described` properties
 * ({@link describeProperties}). An element converts its value, which may call the program.
 */
const defineOnTypedArray =
  (b: ObjectStaticBuilders, instr: IrInstr, object: IrValueId, described: IrValueId): Arm =>
  (result) => [
    ...forEachKey(b, instr, "defined key", ownKeyList(b, instr, b.program, described, "js.object.own-keys"), (key) => {
      const attributes = b.fresh();
      b.kinds.learn(attributes, ["object"]);
      return [
        realmCall("js.object.get", [described, key, described], attributes),
        ...definePropertyOrThrow(b, instr, object, key, attributes, (r) => [carried(object, r)])(b.fresh()),
      ];
    }),
    carried(object, result),
  ];

/**
 * ObjectDefineProperties(object, map) for `Object.<name>`, answering `object`: a TypedArray for `defineProperties` alone.
 * A number or a Boolean `map` becomes a wrapper without own properties. (#8399) A string or a String object with
 * characters is a TypeError before any define: its first own key is the enumerable index 0, whose value is a string and no
 * descriptor; the empty string's object owns no enumerable property. `undefined` is ToObject's TypeError, but no
 * properties at all to `create`.
 */
export function defineProperties(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  name: "defineProperties" | "create",
  object: IrValueId,
  map: IrValueId,
): Arm {
  const unchanged: Arm = (r) => [carried(object, r)];
  const indexed: Arm = (r) => typeErrorAnswer(b, instr, TO_PROPERTY_DESCRIPTOR, r);
  const ordinary = (properties: IrValueId): Arm => {
    const define: Arm = (r) => [realmCall("js.object.descriptors-define", [object, properties]), ...unchanged(r)];
    return name === "create"
      ? define
      : wherePartialPrototype(
          b,
          instr,
          b.program,
          object,
          (r) => [...refuseUnheldKeys(properties), ...define(r)],
          define,
        );
  };
  /** The abort where the prototype `object` lacks a property of its own that `properties` names. */
  const refuseUnheldKeys = (properties: IrValueId): IrInstr[] =>
    forEachKey(b, instr, "defined key", ownKeyList(b, instr, b.program, properties, "js.object.own-keys"), (key) =>
      unlessUnheldOwnKey(b, instr, b.program, object, { key, known: undefined }, unchanged)(b.fresh()),
    );
  const byTarget = (typedArray: Arm, other: Arm): Arm =>
    name === "defineProperties" && holdsFamily(b.program, "typedArray")
      ? whereBranded(b, instr, object, REALM_BRAND.typedArray, typedArray, other)
      : other;
  /** `define` with the descriptors of `source`, read before any define. */
  const describing =
    (source: IrValueId, define: (described: IrValueId) => Arm): Arm =>
    (r) => {
      const described = b.fresh();
      return [...describeProperties(b, instr, source, described), ...define(described)(r)];
    };
  const typedArray = (described: IrValueId) => defineOnTypedArray(b, instr, object, described);
  const ofObject = (properties: IrValueId): Arm => {
    const define = byTarget(describing(properties, typedArray), ordinary(properties));
    const listed = unlessStringObject(b, instr, b.program, properties, undefined, define, indexed);
    return unlessUnheldOwnKey(b, instr, b.program, properties, undefined, listed);
  };
  const ofPrimitive = (properties: IrValueId) => (kind: CarrierKind, r: IrValueId) => {
    if (kind === "string") {
      const characters = b.fresh();
      return [
        b.intrinsic(instr, "js.value.to_boolean", [properties], characters),
        b.branch(characters, indexed, unchanged, r, CARRIER),
      ];
    }
    return isUncoercible(kind) && !(name === "create" && kind === "undefined")
      ? typeErrorAnswer(b, instr, TO_OBJECT, r)
      : unchanged(r);
  };
  return withProxies(
    b,
    instr,
    map,
    // (#9082) A proxy's descriptors are read by its traps.
    (_proxies, proxy) => describing(proxy, (described) => byTarget(typedArray(described), ordinary(described))),
    (properties) => (r) => byKernelObject(b, instr)(properties, ofObject(properties), ofPrimitive(properties), r),
    CARRIER,
  );
}
