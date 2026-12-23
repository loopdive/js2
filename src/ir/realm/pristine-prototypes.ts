// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8369, #8624) Whether built-in prototypes keep what the realm gave them, for the whole program. With `Array` and
 * `Object`: no index property a missing array element would read, no accessor an element store would call, no other
 * `push`. With `String`: a string's method is the realm's, whatever `Object.prototype` holds, since it is found first.
 *
 * A prototype is changed through a value that is it. The sources hand one out only by naming it
 * (`sourceMayPatchPrototype`), through a reflective name (`x.constructor`, `x.__proto__`, `Reflect`), through the
 * global object, from code no source holds, or by a computed read whose key evaluates to such a name. The last is
 * asked of every computed read: its key's values are known and name none, or `isNumber` answers for it. `X.valueOf()`
 * would hand out the constructor `X` unseen: a program with that call aborts there, since the path lacks it (#7350 B3bc).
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
  intrinsics: readonly PatchableIntrinsic[],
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
      !intrinsics.some((intrinsic) => sourceMayPatchPrototype(file, intrinsic)) &&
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
