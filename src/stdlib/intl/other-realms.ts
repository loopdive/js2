// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9753 — the library in a program of more realms, each of which runs it: a constructor takes its default prototype from
// the realm of `new.target` (GetPrototypeFromConstructor).
import { getPrototypeOf } from "../shared/intrinsics.js";
import { setDefaultPrototype } from "./construct.js";
import { intl } from "./index.js";

/** What a realm has of its own, as the library made it. The types are in the same order in every realm. */
interface Realm {
  readonly arrayPrototype: object;
  readonly prototypes: readonly (object | undefined)[];
}

/** The realms whose library ran. The compiler gives the library this list (`ir/realm/realm-library-text.ts`). */
declare const __js2wasm_realms: Realm[];

const arrayClass = Array;
const construct = Reflect.construct;
const arrayPrototype: object = Array.prototype;
const prototypes = Object.values(Object.getOwnPropertyDescriptors(intl)).map(
  (member: { readonly value?: { readonly prototype?: object } }) => member.value?.prototype,
);
const realms = __js2wasm_realms;
realms[realms.length] = { arrayPrototype, prototypes };

setDefaultPrototype((newTarget, prototype) => {
  // GetFunctionRealm: `newTarget` has no object as its prototype, so a new array has the one of that realm's arrays.
  const ofArray = getPrototypeOf(construct(arrayClass, [], newTarget));
  for (let at = 0; at < realms.length; at++) {
    const realm = realms[at]!;
    if (realm.arrayPrototype !== ofArray) continue;
    for (let type = 0; type < prototypes.length; type++)
      if (prototypes[type] === prototype) return realm.prototypes[type]!;
  }
  return prototype;
});
