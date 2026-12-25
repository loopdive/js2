// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9315) `harden` as Endo's package `ses` documents it: freezes everything that is reachable from a value. */
import {
  apply,
  contains,
  defineProperty,
  freeze,
  getOwnPropertyDescriptor,
  getPrototypeOf,
  holdersOf,
  isObject,
  mark,
  ownKeys,
  preventExtensions,
  unmark,
} from "./realm.js";

/** %TypedArray%.prototype, by a key no other built-in has: a program without typed arrays does not get them for this. */
const typedArrays = holdersOf("subarray")[0];
const typedArrayGetter = (key: PropertyKey): (() => unknown) | undefined =>
  typedArrays && getOwnPropertyDescriptor(typedArrays, key)!.get;
const typedArrayName = typedArrayGetter(Symbol.toStringTag);
const typedArrayLength = typedArrayGetter("length");

const isTypedArray = (object: object): boolean =>
  typedArrayName !== undefined && apply(typedArrayName, object, []) !== undefined;

/** The elements of a typed array, its first own keys, cannot be read-only: they stay as they are. */
function freezeTypedArray(array: object): void {
  preventExtensions(array);
  const keys = ownKeys(array);
  for (let index = apply(typedArrayLength!, array, []) as number; index < keys.length; index++) {
    const isData = "value" in getOwnPropertyDescriptor(array, keys[index]!)!;
    defineProperty(array, keys[index]!, isData ? { configurable: false, writable: false } : { configurable: false });
  }
}

/**
 * What the running `harden` has reached, in the order in which it freezes. An object has its mark from here on, so that
 * it comes once. A proxy cannot have one: it is in the second list, and every `harden` asks its handler again.
 */
let reached: object[] = [];
let proxies: object[] = [];
let next = 0;

function reach(value: unknown): void {
  if (!isObject(value)) return;
  try {
    if (mark(value)) return;
  } catch {
    if (contains(proxies, value)) return;
    proxies[proxies.length] = value;
  }
  reached[reached.length] = value;
}

function freezeReached(): void {
  while (next < reached.length) {
    const object = reached[next++]!;
    if (object === globalThis) throw new TypeError("js2 does not support harden of the global object");
    if (isTypedArray(object)) freezeTypedArray(object);
    else freeze(object);
    reach(getPrototypeOf(object));
    const keys = ownKeys(object);
    for (let index = 0; index < keys.length; index++) {
      const descriptor = getOwnPropertyDescriptor(object, keys[index]!);
      if (descriptor === undefined) continue;
      if ("value" in descriptor) reach(descriptor.value);
      else {
        reach(descriptor.get);
        reach(descriptor.set);
      }
    }
  }
}

/** Sets or clears the mark of all that the running `harden` has reached. */
function changeMarks(change: (object: object) => unknown): void {
  for (let index = 0; index < reached.length; index++) {
    try {
      change(reached[index]!);
    } catch {}
  }
}

// A method has no `prototype`.
export const { harden } = {
  harden<T>(root: T): T {
    // The handler of a proxy may call this function. Then it does the whole work itself: the outer call has marked
    // objects that it has not frozen yet, and may fail before it does.
    const outer = reached.length > 0 ? { reached, proxies, next } : undefined;
    if (outer) {
      changeMarks(unmark);
      reached = [];
      proxies = [];
      next = 0;
    }
    let isDone = false;
    try {
      reach(root);
      freezeReached();
      isDone = true;
    } finally {
      if (!isDone) changeMarks(unmark);
      if (outer) {
        ({ reached, proxies, next } = outer);
        changeMarks(mark);
      } else {
        reached.length = 0;
        proxies.length = 0;
        next = 0;
      }
    }
    return root;
  },
};
