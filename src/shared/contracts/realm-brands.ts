// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8634) The brands of the realm's objects: which internal slots an object has, kept in its flags word above the
 * object flags (`OBJ_FLAG_*`, `BUILTIN_*_FLAG`), which stop at 0x400. `js.object.has-brand` tests one.
 *
 * A brand is a bit of its own or a number in the bits {@link BRAND_NUMBER_BITS}. An object has at most one numbered
 * brand. A brand that is tested together with another (`anyBrand`) or inline on a hot path is a bit; a new one is
 * otherwise a number, since few bits are left. Whoever sets or tests a brand need not know which it is.
 */
declare const KIND: unique symbol;
export type BrandBit = number & { readonly [KIND]: "bit" };
export type NumberedBrand = number & { readonly [KIND]: "number" };
export type RealmBrand = BrandBit | NumberedBrand;

/** The lowest bit of a numbered brand's number. */
export const BRAND_NUMBER_SHIFT = 25;
/** The bits of the flags word that hold the number of a numbered brand, or 0. */
export const BRAND_NUMBER_BITS = -1 << BRAND_NUMBER_SHIFT;

const LOWEST_BIT = 11;
const LARGEST_NUMBER = 127;
// A bit among the number's, or a number that does not fit, would be tested as another brand and never fail to compile.
const inRange = (value: number, from: number, to: number): number => {
  if (value < from || value > to)
    throw new RangeError(`A realm brand's bit or number is ${value}, not ${from} to ${to}`);
  return value;
};
export const bit = (index: number): BrandBit => (1 << inRange(index, LOWEST_BIT, BRAND_NUMBER_SHIFT - 1)) as BrandBit;
export const numbered = (number: number): NumberedBrand =>
  (inRange(number, 1, LARGEST_NUMBER) << BRAND_NUMBER_SHIFT) as NumberedBrand;

export const REALM_BRAND = {
  /** (#7354 G1) [[ErrorData]]. */
  error: bit(11),
  /** (#7352) An Array exotic object. */
  array: bit(12),
  arrayBuffer: bit(13),
  regexp: bit(14),
  date: bit(15),
  dataView: bit(16),
  typedArray: bit(17),
  arguments: bit(18),
  /** (#8038) A generator object's [[GeneratorState]] and frame (`realm-generator-bodies.ts`). */
  generator: bit(19),
  /**
   * (#8038) A generator function, on its bag (`source-function-object-bodies.ts`): (#8130) its [[Prototype]] is
   * %GeneratorFunction.prototype%.
   */
  generatorFunction: bit(20),
  /** (#8365) A shared buffer, which no ArrayBuffer method takes. */
  sharedArrayBuffer: bit(21),
  /** (#9315) `harden` has frozen the object and all it leads to, or `lockdown` has. No slot, but every kind can have it. */
  hardened: bit(22),
  /** (#8114) An array iterator's [[IteratedObject]], [[ArrayIteratorNextIndex]] and [[IterationKind]]. */
  arrayIterator: numbered(1),
  /** (#8126) A Map iterator's and a Set iterator's slots, as an array iterator's (`realm-iterator-bodies.ts`). */
  mapIterator: numbered(2),
  setIterator: numbered(3),
  /** (#8129) A String iterator's slots: its string, the index of its next code point, no kind it reads. */
  stringIterator: numbered(4),
  /** (#7933) The keyed collections' slots ([[MapData]], …), each by its constructor's name. */
  Map: numbered(5),
  Set: numbered(6),
  WeakMap: numbered(7),
  WeakSet: numbered(8),
  /** (#8386) An async generator object's record (`realm-generator-bodies.ts`), which no generator method accepts. */
  asyncGenerator: numbered(9),
  /** (#8411) A RegExp String iterator's slots: an Array of its RegExp, string and flags, no index or kind it reads. */
  regexpStringIterator: numbered(10),
  /** (#8361) An iterator helper object's state, count and kind. */
  iteratorHelper: numbered(11),
  /** (#8371) The iterator record Iterator.from's wrapper forwards to. */
  iteratorWrapper: numbered(12),
  /** (#8570) The weak holders' slots, each by its constructor's name. */
  WeakRef: numbered(13),
  FinalizationRegistry: numbered(14),
  /** (#8565) A DisposableStack's [[DisposableState]] and [[DisposeCapability]] (`realm-disposable-bodies.ts`). */
  disposableStack: numbered(15),
  /** (#8360) A raw JSON object's [[IsRawJSON]]. */
  rawJson: numbered(17),
  /** (#8898) An AsyncDisposableStack's [[AsyncDisposableState]] and [[DisposeCapability]], in the same carrier. */
  asyncDisposableStack: numbered(18),
  /** (#9317) The `prototype` of a class that extends %Function%, whose [[Prototype]] is %Function.prototype%. */
  functionHeir: numbered(19),
  /** (#9190) An object that the realm made, no function. Only a program with `js.object.finds-built-in` has the brand. */
  builtIn: numbered(20),
} as const satisfies Readonly<Record<string, RealmBrand>>;

/**
 * (#9795) The numbered brands that an object keeps where its prototype becomes a proxy, which makes it a value of the
 * proxy kind. One with any other brand's slots cannot get such a prototype (`proxy-link-bodies.ts`).
 */
export const BRANDS_BELOW_PROXY: readonly RealmBrand[] = [
  REALM_BRAND.Map,
  REALM_BRAND.Set,
  REALM_BRAND.WeakMap,
  REALM_BRAND.WeakSet,
];

const FIRST_FUNCTION_REALM = 64;
/** The bits of a brand's number that hold the copy {@link functionRealm} names, 0 for a function of the module's realm. */
export const FUNCTION_REALM_MASK = FIRST_FUNCTION_REALM - 1;
/** (#9218) The [[Realm]] of a source function whose bag it brands: copy `copy`, from 1, of the module's realm. */
export const functionRealm = (copy: number): NumberedBrand =>
  numbered(FIRST_FUNCTION_REALM + inRange(copy, 1, FUNCTION_REALM_MASK));

/** The brand an object has where it has any of `brands`. Only bits can be tested together. */
export const anyBrand = (...brands: readonly BrandBit[]): BrandBit =>
  brands.reduce((any, brand) => any | brand, 0) as BrandBit;

/** Whether `brand` is a number in {@link BRAND_NUMBER_BITS}, and so tested by its value, not by its bits. */
export const isNumberedBrand = (brand: RealmBrand): brand is NumberedBrand => (brand & BRAND_NUMBER_BITS) !== 0;
