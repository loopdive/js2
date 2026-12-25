// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * (#8381) What a declared type is for, where a backend may give it a form of its own. The runtime that declares the
 * type says so; nothing reads it off the type's name. A type without a role is laid out field by field.
 *
 * (#8427) A `number` and a `boolean` hold their one field, so a value can be the field. The record of `undefined` is
 * never null and has one instance.
 *
 * (#9469) A `cache` is what an immutable global starts with, and remembers objects that it need not keep: whenever memory
 * is freed, a backend may set all its references to null.
 */
export type RecordRole =
  | "string"
  | "flat-string"
  | "string-rope"
  | "string-data"
  | "number"
  | "boolean"
  | "undefined"
  | "cache";
