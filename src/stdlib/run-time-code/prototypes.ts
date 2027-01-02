// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#11066) Each side has built-in prototypes of its own, which are one object to the program. So QuickJS gets what the
// program adds to its own ones. A method that was there from the beginning stays as it is on each side: many work only
// on the objects of their side, and both sides of the membrane use them.
import {
  type Additions,
  apply,
  getOwnPropertyDescriptor,
  lookUp,
  MapClass,
  mapForEach,
  type Membrane,
  ownKeys,
  SHARED_OBJECTS,
  store,
} from "./membrane.js";

const { is } = Object;

/** A built-in prototype of the program, and what QuickJS has got of it. */
class Prototype {
  readonly #object: object;
  readonly #builtIn = new MapClass<PropertyKey, boolean>();
  readonly #carried = new MapClass<PropertyKey, PropertyDescriptor | undefined>();
  #keys: readonly PropertyKey[];

  constructor(object: object) {
    this.#object = object;
    this.#keys = ownKeys(object);
    for (let i = 0; i < this.#keys.length; i++) store(this.#builtIn, this.#keys[i], true);
  }

  hasAdded(key: PropertyKey): boolean {
    return getOwnPropertyDescriptor(this.#object, key) !== undefined && !lookUp(this.#builtIn, key);
  }

  /** Brings what QuickJS has as `key` up to date. */
  carry(key: PropertyKey, membrane: Membrane): void {
    if (lookUp(this.#builtIn, key)) return;
    const now = getOwnPropertyDescriptor(this.#object, key);
    if (isSame(now, lookUp(this.#carried, key))) return;
    store(this.#carried, key, now);
    const counterpart = membrane.handlerOf(this.#object);
    if (now) counterpart.defineProperty({}, key, now);
    else counterpart.deleteProperty({}, key);
  }

  /** Gives `take` the names that the program has added, if any name has changed since the last time. */
  forEachNewName(take: (key: PropertyKey) => void): void {
    const keys = ownKeys(this.#object);
    const before = this.#keys;
    let same = 0;
    while (same < keys.length && keys[same] === before[same]) same++;
    this.#keys = keys;
    for (let i = same; i < keys.length; i++) if (!lookUp(this.#builtIn, keys[i])) take(keys[i]!);
  }
}

function isSame(a: PropertyDescriptor | undefined, b: PropertyDescriptor | undefined): boolean {
  if (!a || !b) return a === b;
  return (
    is(a.value, b.value) &&
    a.get === b.get &&
    a.set === b.set &&
    a.writable === b.writable &&
    a.enumerable === b.enumerable &&
    a.configurable === b.configurable
  );
}

/** What the program adds to the built-in prototypes. Made before the program runs. */
export class Prototypes implements Additions {
  readonly #all: Prototype[] = [];
  /** The names that the program has added to any of them, as far as a text or a lookup has asked. */
  readonly #added = new MapClass<PropertyKey, boolean>();
  readonly #membrane: () => Membrane;

  /** `classes`: the built-in classes that the program shares beside {@link SHARED_OBJECTS}. */
  constructor(classes: readonly { readonly prototype: object }[], membrane: () => Membrane) {
    this.#membrane = membrane;
    for (let i = 0; i < SHARED_OBJECTS.length; i++) {
      const isClass = "prototype" in SHARED_OBJECTS[i]!;
      if (!isClass) this.#all[this.#all.length] = new Prototype(SHARED_OBJECTS[i]!);
    }
    for (let i = 0; i < classes.length; i++) this.#all[this.#all.length] = new Prototype(classes[i]!.prototype);
  }

  refresh(key: PropertyKey): void {
    if (lookUp(this.#added, key)) this.#carry(key);
  }

  isNew(key: PropertyKey): boolean {
    if (lookUp(this.#added, key)) return false;
    for (let i = 0; i < this.#all.length; i++) if (this.#all[i]!.hasAdded(key)) return true;
    return false;
  }

  add(key: PropertyKey): void {
    store(this.#added, key, true);
    this.#carry(key);
  }

  /** Brings everything up to date, for a text. */
  refreshAll(): void {
    for (let i = 0; i < this.#all.length; i++) this.#all[i]!.forEachNewName((key) => store(this.#added, key, true));
    apply(mapForEach, this.#added, [(_: boolean, key: PropertyKey) => this.#carry(key)]);
  }

  #carry(key: PropertyKey): void {
    for (let i = 0; i < this.#all.length; i++) this.#all[i]!.carry(key, this.#membrane());
  }
}
