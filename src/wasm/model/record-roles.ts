// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { TypeHandle } from "./instructions.js";

/**
 * (#8381) What a declared type is for, where a backend may give it a layout of its own. The runtime that declares the
 * type says so; nothing reads it off the type's name. A type without a role is laid out field by field.
 */
export type RecordRole = "string" | "flat-string" | "string-rope" | "string-data";
export type RecordRoles = ReadonlyMap<TypeHandle, RecordRole>;
