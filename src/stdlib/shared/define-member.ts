// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8843 — the properties of a namespace object and its types, as every library of the standard defines them (Temporal, Intl).
import { TO_STRING_TAG, defineProperty } from "./intrinsics.js";

/** @@toStringTag of a prototype or of the namespace object. */
export function defineToStringTag(target: object, tag: string): void {
  defineProperty(target, TO_STRING_TAG, { value: tag, configurable: true });
}

/** A property as the specification gives it to every function and object of a namespace: it is not enumerable. */
export function defineMember(target: object, name: PropertyKey, value: unknown): void {
  defineProperty(target, name, { value, writable: true, configurable: true });
}
