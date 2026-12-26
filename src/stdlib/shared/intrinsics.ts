// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8579 — the built-ins that the libraries call, taken once when they start, before the program can replace one. No
// function of another module names a built-in or uses syntax that calls one through a property (`for...of`, spread, array patterns).

const apply = Reflect.apply;
const dateGetTime = Date.prototype.getTime;
const rangeErrorClass = RangeError;
const stringIndexOf = String.prototype.indexOf;
const stringSlice = String.prototype.slice;
const typeErrorClass = TypeError;
const weakMapGet = WeakMap.prototype.get;
const weakMapHas = WeakMap.prototype.has;
const weakMapSet = WeakMap.prototype.set;

/** Call. `target.call` would be a property that the program can change. */
export function call(target: Function, thisValue: unknown, argumentsList: readonly unknown[]): unknown {
  return apply(target, thisValue, argumentsList);
}

/** The part of `text` from `start` up to `end`. */
export function sliceText(text: string, start: number, end: number): string {
  return apply(stringSlice, text, [start, end]);
}

/** The first position of `part` in `text` from `start` on, or -1. */
export function positionOf(text: string, part: string, start: number): number {
  return apply(stringIndexOf, text, [part, start]);
}

/** The internal slots of one type, by object. */
export type SlotMap<Slots> = WeakMap<object, Slots>;

export function createSlotMap<Slots>(): SlotMap<Slots> {
  return new WeakMap();
}

/** The slots of `object`, or undefined where it is not of the type. */
export function getSlots<Slots>(map: SlotMap<Slots>, object: object): Slots | undefined {
  return apply(weakMapGet, map, [object]);
}

/** RequireInternalSlot: the slots of `object`, or a TypeError where it is not of the type `name`. */
export function requireSlots<Slots>(map: SlotMap<Slots>, object: object, name: string): Slots {
  const slots = getSlots(map, object);
  if (slots === undefined) throw typeError(`receiver is not a ${name}`);
  return slots;
}

export function hasSlots<Slots>(map: SlotMap<Slots>, object: object): boolean {
  return apply(weakMapHas, map, [object]);
}

export function setSlots<Slots>(map: SlotMap<Slots>, object: object, slots: Slots): void {
  apply(weakMapSet, map, [object, slots]);
}

/** The time value of `date`, or a TypeError where it is not a Date. */
export function getDateValue(date: Date): number {
  return apply(dateGetTime, date, []);
}

export const createObject = Object.create;
export const getPrototypeOf = Object.getPrototypeOf;
export const defineProperty = Object.defineProperty;
export const bigInt = BigInt;
export const datePrototype: object = Date.prototype;
export const ITERATOR: typeof Symbol.iterator = Symbol.iterator;
export const TO_PRIMITIVE: typeof Symbol.toPrimitive = Symbol.toPrimitive;
export const TO_STRING_TAG: typeof Symbol.toStringTag = Symbol.toStringTag;

/** The attributes of a property that {@link createDataProperty} creates. Without a prototype, so that the program can add none. */
const property = createObject(null);
property.writable = property.enumerable = property.configurable = true;

/** CreateDataProperty. */
export function createDataProperty(target: object, key: PropertyKey, value: unknown): void {
  property.value = value;
  defineProperty(target, key, property);
  property.value = undefined;
}

/** CreateDataProperty at the end of `list`. An assignment would run a setter of `Array.prototype`. */
export function append<T>(list: T[], value: T): void {
  createDataProperty(list, list.length, value);
}

export function rangeError(message: string): RangeError {
  return new rangeErrorClass(message);
}

export function typeError(message: string): TypeError {
  return new typeErrorClass(message);
}
