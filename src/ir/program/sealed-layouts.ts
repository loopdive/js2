// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8940) Which constructors make objects with a fixed, typed layout, and what every use of such an object can rely on.
//
// The facts are proven over the whole program before lowering, and they hold for every run: a constructor is sealed only
// if every value it makes stays where the analysis sees all uses. One unproven use leaves it open, so a sealed object
// never changes its form and a store into it needs no guard. Nothing here refers to the AST.
import type { IrClassId, IrSourceId, IrUnitId } from "../../shared/contracts/ir-identity.js";

/** A function that is used with `new`, by the unit of its body, or a class. */
export type SealedConstructorId = IrUnitId | IrClassId;

/** What a slot, a parameter or a result holds besides nothing. */
export type SealedValueKind =
  /** Always a number. It may be -0, NaN or a fraction. */
  | { readonly kind: "f64" }
  /** Always an integer from -2^31 to 2^31 - 1, and never -0. */
  | { readonly kind: "i32" }
  | { readonly kind: "boolean" }
  | { readonly kind: "string" }
  /** Always an instance of one of these constructors, which are all sealed. At least one, sorted. */
  | { readonly kind: "object"; readonly constructors: readonly SealedConstructorId[] };

/**
 * The type of a slot. `absent` is the one nullish value it can hold besides: a slot that can hold both null and
 * undefined is `dynamic`, so one null reference (or one reserved NaN) is always enough and reading it back is exact.
 * `dynamic` holds any value, also a sealed object.
 */
export type SealedValueType =
  | (SealedValueKind & { readonly absent?: "null" | "undefined" })
  | { readonly kind: "dynamic"; readonly absent?: undefined };

export interface SealedField {
  readonly key: string;
  /** Fits every store in the program, and the undefined that a read before the first store gives. */
  readonly type: SealedValueType;
  /**
   * True: stored before any read of it and before anything but the constructor's own code can have the object.
   * False: a fresh object has to start with undefined in the slot, and `type` allows it. No use can tell such a field
   * from one that is not there: no prototype has a property of the name.
   */
  readonly isInitialized: boolean;
}

/** A property of a prototype that every instance reads through. */
export interface SealedMethod {
  readonly key: string;
  /**
   * The one function that a read of the key on an instance gives, in every run and at every time an instance exists.
   * Undefined: the value is not one known function, or it can change, and the read asks the prototype.
   */
  readonly target?: IrUnitId;
}

export interface SealedLayout {
  readonly kind: "sealed";
  /** In the order of the slots. No use can observe the order of the keys. */
  readonly fields: readonly SealedField[];
  /** The keys that the prototype chain below `Object.prototype` holds and that are no field, the nearest one first. */
  readonly methods: readonly SealedMethod[];
  /**
   * Whether the function's `prototype` is one object in every `new`. Otherwise an instance has to keep its own.
   * `instanceof` and `Object.getPrototypeOf` are allowed uses.
   */
  readonly hasOnePrototype: boolean;
}

export interface OpenLayout {
  readonly kind: "open";
  readonly reason: SealedLayoutRefusal;
  /** What the reason is about: a key, a function's name or the text of the place. For people only. */
  readonly detail?: string;
}

export type SealedLayoutVerdict = SealedLayout | OpenLayout;

/** Why a constructor's objects keep the general form. */
export type SealedLayoutRefusal =
  /** `eval`, `with` or `Function.prototype.caller` somewhere: nothing in the program is proven. */
  | "dynamic code"
  | "ES2015 class"
  /** The function's code runs for several function objects, so one unit is several constructors. */
  | "made several times"
  /** Code outside the program, or a built-in that no table describes, can have an instance. */
  | "leaves the program"
  /** A value that the analysis does not know can be an instance. */
  | "open receiver"
  /** `o[k]` with a key that is not spelled, also as an array index. */
  | "computed key"
  | "deleted property"
  | "accessor"
  /** `defineProperty`, `freeze`, `Object.keys`, `JSON.stringify`, `Object.assign` and others that take it as it is. */
  | "built-in on an instance"
  /** `o + 1`, `o < p`, a template or `o == 1`, which call a method that the program does not name there. */
  | "converted to a primitive"
  /** A pattern, a spread, `for (… of …)` or `yield*` reads it. */
  | "read as a whole"
  /** `await`, or a promise that settles with it, asks it for `then`. */
  | "awaited"
  /** `in`, `hasOwnProperty` or `for (… in …)`, which see the order of the keys or whether one is there. */
  | "keys are observed"
  /** The object's prototype is changed after it was made. */
  | "changed prototype"
  /** A prototype has a property of a field's name. */
  | "field on the prototype"
  /** A prototype is a primitive value, another program's object or not known. */
  | "open prototype"
  /** The constructor also runs as a plain call on objects it did not make, or on none. */
  | "called without new"
  /** `Reflect.construct`, a bound function or another way to give the instance another prototype. */
  | "constructed indirectly"
  /** The constructor returns an object instead of `this`. */
  | "returns another object"
  /** Its objects serve as another constructor's prototype. */
  | "serves as a prototype"
  /** The program never makes one. */
  | "never constructed";

/** A place in a source, by the extent of its expression without surrounding parentheses. See `sealedSite`. */
export type SealedSite = `${number}:${number}`;

/** `start` is where the first token begins (`node.getStart()`), `end` is `node.end`. */
export const sealedSite = (start: number, end: number): SealedSite => `${start}:${end}`;

/**
 * `o.x`, `o.x = v`, `o.x()`, `o["x"]`: a member access that a sealed object can reach. The site is that of the whole
 * access expression. Every such access in reached code is listed.
 */
export interface SealedAccess {
  readonly key: string;
  /** Every sealed constructor whose instances reach the access. Sorted, at least one. */
  readonly receivers: readonly SealedConstructorId[];
  /** Whether a value that is no instance of `receivers`, null and undefined aside, can reach it too. */
  readonly hasOtherReceivers: boolean;
  /** Whether null or undefined can reach it, so that the access has to throw a TypeError. */
  readonly mayBeNullish: boolean;
  /**
   * What is there on every receiver. `field`: a slot of each. `method`: a key of each prototype chain and no slot.
   * `other`: anything else, such as a key that no receiver has, `constructor`, or a mixture.
   */
  readonly target: "field" | "method" | "other";
}

/** `new F(…)`: which sealed constructor runs, where it is always the same one. */
export interface SealedConstruction {
  readonly constructor: SealedConstructorId;
}

/** What can reach a function over all its calls. Only for functions whose callers are all known. */
export interface SealedSignature {
  /** Undefined for an arrow function, which has none of its own. */
  readonly self?: SealedValueType;
  /** One for each declared parameter, with undefined where a call passes fewer. */
  readonly parameters: readonly SealedValueType[];
  readonly result: SealedValueType;
}

/** The facts of one source text. */
export interface SealedSource {
  readonly accesses: ReadonlyMap<SealedSite, SealedAccess>;
  readonly constructions: ReadonlyMap<SealedSite, SealedConstruction>;
}

export interface SealedLayouts {
  /** Every function and class that the program uses with `new`. */
  readonly constructors: ReadonlyMap<SealedConstructorId, SealedLayoutVerdict>;
  readonly sources: ReadonlyMap<IrSourceId, SealedSource>;
  readonly signatures: ReadonlyMap<IrUnitId, SealedSignature>;
}

/** The facts of a program in which nothing is proven. */
export const NO_SEALED_LAYOUTS: SealedLayouts = {
  constructors: new Map(),
  sources: new Map(),
  signatures: new Map(),
};
