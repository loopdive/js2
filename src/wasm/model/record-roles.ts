// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * (#8381) What a declared type is for, where a backend may give it a form of its own. The runtime that declares the
 * type says so; nothing reads it off the type's name. A type without a role is laid out field by field.
 *
 * (#8427) A `number` and a `boolean` hold their one field, so a value can be the field. The record of `undefined` is
 * never null and has one instance.
 *
 * (#9414, #9469) A `cache` holds what the program can make again, or null. One that was filled while compiling begins
 * empty. A record of this role is what an immutable global starts with, and a backend may empty it whenever memory is
 * freed.
 *
 * A `js-object` is the root of a family of JavaScript receivers. Its subtypes keep the same external tag.
 *
 * (#9568) An `object` holds a JavaScript object and its properties. Its second field is null until it moves them into a
 * table; before that, nothing but references to the object lead to the record.
 */
export type RecordRole =
  | "string"
  | "flat-string"
  | "string-rope"
  | "string-data"
  | "number"
  | "boolean"
  | "undefined"
  | "cache"
  | "js-object"
  | "object";

/** The optional mutable eqref of an ordinary js-object. It holds only null or a boxed i31. */
export const IDENTITY_HASH = "[[IdentityHash]]";
