// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { NATIVE_WRAPPER_CONSTRUCTORS } from "./native-realm-catalog.js";

/**
 * (#8752) The constructors of the objects ToObject (§7.1.18) makes of a primitive: the wrappers, whose constructors
 * convert, and two that no `new` makes.
 */
export const PRIMITIVE_OBJECT_CONSTRUCTORS = Object.freeze([
  ...NATIVE_WRAPPER_CONSTRUCTORS,
  "Symbol",
  "BigInt",
] as const);
export type PrimitiveObjectConstructor = (typeof PRIMITIVE_OBJECT_CONSTRUCTORS)[number];

/** The selector of `js.object.create-wrapper` for the objects of the constructor `name`. */
export const primitiveObjectSelector = (name: PrimitiveObjectConstructor): number =>
  PRIMITIVE_OBJECT_CONSTRUCTORS.indexOf(name);
