// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8369, #8624) Whether a built-in prototype and `Object.prototype` above it keep what the realm gave them, for the
 * whole program. `Array`: no index property a missing element would read, no accessor an element store would call, no
 * other `push`. `String`: every method of a string is the realm's. `Object` belongs to it because a getter there that
 * is read off `String.prototype` sees that prototype as `this`.
 *
 * A prototype is changed through a value that is it. The sources hand one out only by naming it
 * (`sourceMayPatchPrototype`), through a reflective name (`x.constructor`, `x.__proto__`, `Reflect`), through the
 * global object, from code no source holds, or by a computed read whose key evaluates to such a name. The last is
 * asked of every computed read: its key's values are known and name none, or `isNumber` answers for it. A member called
 * on the constructor that the path does not know (`X.valueOf()`, one the program put there) would see `X` as `this`:
 * the program aborts at that call (#7350 B3bc).
 */
import {
  mayReadGlobalBindingWriter,
  type PatchableIntrinsic,
  sourceMayPatchPrototype,
  sourceMayWriteGlobalObject,
  sourceNamesReflectiveRoute,
  sourceOnlyReadsMember,
  sourceRunsDynamicCode,
} from "../../shared/intrinsic-prototype-writes.js";
import { ts } from "../../ts-api.js";
import { keyValues } from "../objects/key-values.js";
import { memberWrites } from "./realm-member-writes.js";

export function prototypesArePristine(
  intrinsic: PatchableIntrinsic,
  sourceFiles: readonly ts.SourceFile[],
  isNumber: (key: ts.Expression) => boolean,
): boolean {
  const readsPrototype = (key: ts.Expression): boolean => {
    const values = keyValues(key);
    return values === undefined
      ? !isNumber(key)
      : [...values].some((value) => typeof value === "string" && mayReadGlobalBindingWriter(value));
  };
  const handsOutPrototype = (node: ts.Node): boolean => {
    let found = false;
    memberWrites(node, (write) => {
      found ||= "computedKey" in write && readsPrototype(write.computedKey);
    });
    return found || ts.forEachChild(node, handsOutPrototype) === true;
  };
  return sourceFiles.every(
    (file) =>
      !sourceMayPatchPrototype(file, intrinsic) &&
      !sourceMayPatchPrototype(file, "Object") &&
      !sourceNamesReflectiveRoute(file) &&
      !sourceMayWriteGlobalObject(file) &&
      !sourceRunsDynamicCode(file) &&
      !handsOutPrototype(file),
  );
}

/**
 * (#8624) Whether no object of the program has a member named `name` but the ones the realm made: whatever `x` is, `x.m`
 * then is a built-in or absent. It does not matter who holds the prototypes, only that no code writes under that name.
 */
export const memberIsRealms = (
  name: string,
  sourceFiles: readonly ts.SourceFile[],
  isNumber: (key: ts.Expression) => boolean,
): boolean => sourceFiles.every((file) => sourceOnlyReadsMember(file, name, isNumber) && !sourceRunsDynamicCode(file));
