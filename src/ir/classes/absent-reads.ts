// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10835) Reads of a property that no object there has, such as `geometry.morphAttributes.position` in a program that never stores one. */
import type { ts } from "../../ts-api.js";
import { isPrivateAccess } from "../../shared/private-names.js";
import { isStoreTarget } from "../../shared/binding-writes.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { onlyHolds, type Type } from "../analysis/object-flow/known.js";
import { isPlainBelow } from "../analysis/object-flow/sealed-layouts.js";
import type { Access } from "../analysis/object-flow/source-index.js";
import { spelledKey } from "./general-uses.js";

/** The name of the property, where every run finds none. A receiver can still be an undefined that the analysis does not know of. */
export function absentKey(access: Access, known: KnownTypes): string | undefined {
  // Without its private name, an object throws.
  const key = isStoreTarget(access) || isPrivateAccess(access) ? undefined : spelledKey(access);
  if (key === undefined || !onlyHolds(known.expression(access), (type) => type === "undefined")) return undefined;
  const isWithout = (type: Type): boolean => typeof type !== "string" && isPlainBelow(type) && !type.runsCode(key);
  return onlyHolds(known.expression(access.expression), isWithout) ? key : undefined;
}
