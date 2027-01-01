// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) What code outside the file, and built-ins that no table describes, do with the values they get.
//
// Code outside the file calls the functions it is handed, and the methods of the objects it is handed, with values of
// any type and with whatever else it was handed. It may return those objects too, but it stores nothing in them, except
// where it is a library's (`mayStore`).
//
// So an open value can be any object that was handed out. One object stands for all of them: what the file does to an
// open value happens to it, and each object that was handed out has its properties too.
import type ts from "typescript";
import { ts as api } from "../../../ts-api.js";
import {
  From,
  isNothing,
  isPrimitive,
  join,
  keep,
  type Known,
  NONE,
  OBJECT,
  objectsOf,
  only,
  open,
  STRING,
  type Type,
  UNDEFINED,
  Reason,
} from "./known.js";
import {
  AbstractObject,
  type Accessor,
  ANY,
  type Arguments,
  argumentsFrom,
  canMeet,
  type Cell,
  INDEX,
  isIndex,
  type Key,
  UNKNOWN_KEYS,
} from "./objects.js";
import { isGlobalObject } from "./built-ins.js";
import { AFTER_THE_FILE } from "./clock.js";
import { entry } from "./contexts.js";
import { CONVERSIONS } from "./conversions.js";
import { Fact } from "./facts.js";
import type { ProgramFlow } from "./program-flow.js";
import { handedTo, reachable, sharedPart } from "./provenance.js";
import { isFunction } from "./source-index.js";

const fromOutside = (at: ts.Node): Known => open(Reason.unseenCaller, at, From.given);

/** What the language passes where it calls a method of this name by itself; for any other name, anything. */
const PASSED: ReadonlyMap<Key, readonly Known[]> = new Map<Key, readonly Known[]>([
  ...["toString", "valueOf", "toISOString", "join"].map((name) => [name, []] as const),
  // The key of the property that holds the object, and the text to look in.
  ...["toJSON", "exec"].map((name) => [name, [STRING]] as const),
]);

/**
 * What the language looks up by name on objects that it did not get for that purpose, such as `Object.prototype`. Any
 * other property that a file adds to a built-in object, as in `Object.prototype.inheritsFrom = …`, only the file reads.
 */
const READ_BY_BUILT_INS: ReadonlySet<Key> = new Set<Key>([
  ...UNKNOWN_KEYS,
  // Conversions, errors and constructors.
  ..."constructor prototype toString toLocaleString toISOString toJSON valueOf join".split(" "),
  ..."name message cause stack".split(" "),
  // Iterators, promises, collections and set-like objects.
  ..."next return throw done value then resolve length add has get set keys size".split(" "),
  // Regular expressions and template strings.
  ..."exec flags global hasIndices ignoreCase lastIndex multiline source sticky unicode unicodeSets dotAll".split(" "),
  ..."index groups raw".split(" "),
  // Property descriptors and the traps of a proxy.
  ..."configurable enumerable writable apply construct defineProperty deleteProperty ownKeys".split(" "),
  ..."getOwnPropertyDescriptor getPrototypeOf isExtensible preventExtensions setPrototypeOf".split(" "),
]);

const isReadByBuiltIns = (key: Key): boolean => READ_BY_BUILT_INS.has(key) || isIndex(key);

/** Whether the compiled function gets a number for every parameter, whatever the caller passes. */
const takesOnlyNumbers = ({ code, origin: { at } }: AbstractObject): boolean =>
  code !== undefined &&
  typeof at !== "string" &&
  api.isFunctionDeclaration(at) &&
  at.parameters.every(
    ({ type, dotDotDotToken, questionToken, initializer }) =>
      type?.kind === api.SyntaxKind.NumberKeyword && !dotDotDotToken && !questionToken && !initializer,
  );

const isBuiltIn = (type: Type): boolean => typeof type !== "string" && type.isBuiltIn;
const isReached = ({ open }: Known): boolean => ((open?.from ?? 0) & From.reached) !== 0;
const onlyBuiltIns = (value: Known): Known => keep(value, isBuiltIn);
const withoutBuiltIns = (value: Known): Known => keep(value, (type) => !isBuiltIn(type));

export class Outside {
  readonly anything: Known;
  /** The arguments that the host gives a function of the entry. */
  readonly #fromHost: Known;
  /** With what `this` is in a call, besides the objects that the function is stored in. */
  readonly #handedOut = new Map<AbstractObject, Cell>();
  readonly #anyHandedOut: AbstractObject;
  /** (#10161) What is stored in functions of the language: in one that a key which is not spelled gave, and in others. */
  readonly #inSomeFunction: AbstractObject;
  readonly #inNamedFunctions: AbstractObject;
  /** (#10194) Has all that the file stores under private names: what an unknown object can have there. */
  readonly privateNames: AbstractObject;
  /** (#9067) What `gatherShared` found, by the key that it is stored under. */
  readonly #shared = new Map<Key, Cell>();
  /** (#9067) What the file gave to code outside it, which can come back from there. */
  readonly #given: Cell;
  /** (#10151) The code outside the file is a library's, which may store in what it is handed, and in its `this`. */
  mayStore = false;
  /** (#9664) And it leaves the built-ins of the language as they are. */
  keepsBuiltIns = true;
  #isCalled = false;
  readonly #firstCall: Fact;
  /** The first moment at which it can be used from outside. */
  readonly #since = new Map<AbstractObject, number>();
  readonly #read = new Set<AbstractObject>();
  readonly #written = new Set<AbstractObject>();
  /** (#10750) The objects that the language calls a method of by itself, as it does `toString` or an iterator. */
  readonly #calledByLanguage = new Set<AbstractObject>();
  /** (#9999) The objects of the language among what was handed out, of which nothing else is kept. */
  readonly #builtInsHandedOut = new Set<AbstractObject>();
  /** (#10174) A key that is not spelled led to what the file calls, and to what code outside the file got. */
  #callsReached = false;
  #reachedHandedOut = false;
  /** Functions that code outside the file calls, and that it can do nothing else with. */
  readonly #exported = new Set<AbstractObject>();
  /** Functions that the language calls by itself, with the names under which it does. */
  readonly #unseen = new Map<AbstractObject, Set<Key>>();

  constructor(
    private readonly flow: ProgramFlow,
    private readonly source: ts.SourceFile,
    private readonly refine: (node: ts.Node, value: Known) => Known,
  ) {
    this.anything = fromOutside(source);
    this.#fromHost = flow.audit?.fresh(this.anything, source) ?? this.anything;
    this.#given = flow.cell();
    this.#firstCall = new Fact(flow.growth);
    const standIn = (site: string, isIterable: boolean): AbstractObject =>
      new AbstractObject({ at: "outside", site, isOnlyOne: () => false }, { name: OBJECT, isIterable }, flow);
    this.#anyHandedOut = standIn("outside", true);
    this.#inSomeFunction = standIn("outside", false);
    this.#inNamedFunctions = standIn("outside", false);
    this.privateNames = standIn("private names", true);
  }

  /** From now on, code that the file does not show can use the object in this way. */
  #give(object: AbstractObject, isKnown: boolean, add: () => void): void {
    const { now } = this.flow.clock;
    const since = this.#since.get(object) ?? AFTER_THE_FILE;
    if (isKnown && since <= now) return;
    add();
    this.#since.set(object, Math.min(since, now));
    this.flow.growth.count++;
  }

  /** Whether code that the file does not show can get the object. */
  has(object: AbstractObject): boolean {
    return this.#handedOut.has(object) || this.#builtInsHandedOut.has(object);
  }

  /** Code may read the properties of `read`, which runs the getters, and set those of `written` to any value. */
  touch(read: Known, written = read): void {
    this.#note(read, this.#read);
    this.#note(written, this.#written);
  }

  /** (#10750) The language only calls a method of `values`, and runs the accessors under the names that it knows. */
  callByLanguage(values: Known): void {
    this.#note(values, this.#calledByLanguage);
  }

  #note(values: Known, noted: Set<AbstractObject>): void {
    for (const object of objectsOf(values))
      if (!object.isBuiltIn) this.#give(object, noted.has(object), () => noted.add(object));
  }

  /** Whether anything but the file reads what the file stores as `key` of the object, which is a built-in one. */
  mayRead({ code }: AbstractObject, key: Key): boolean {
    this.#firstCall.read();
    // The language finds an element of `Array.prototype` in the hole of an array. For one of a function, it has to get
    // the function first, and `Conversions` knows which it gets.
    return this.#isCalled || READ_BY_BUILT_INS.has(key) || (isIndex(key) && !code);
  }

  /** Code outside the file runs with these values, and with what the file adds to built-in objects. */
  call(self: Known, args: Arguments): void {
    if (!this.#isCalled) {
      this.#isCalled = true;
      this.#firstCall.changed();
    }
    const given = join(self, argumentsFrom(args, 0));
    this.handOut(given);
    // It calls a function by itself with any `this`, and not only as a method.
    for (const object of objectsOf(argumentsFrom(args, 0)))
      if (object.code) this.handOut(only(object), join(this.anything, this.#plainThis(object)));
    this.flow.thrown.add(open(Reason.caught, this.source, From.given));
  }

  /** What an audit takes `this` for in a call without an object. */
  #plainThis({ origin: { at } }: AbstractObject): Known {
    const { audit, builtIns } = this.flow;
    if (!audit) return NONE;
    const isSloppy = audit.listsReach && typeof at !== "string" && !this.flow.isStrict(at);
    return isSloppy ? builtIns.globalByMistake : UNDEFINED;
  }

  /**
   * (#10199) Whether code outside the file can hand an object to it, as one that it caught. A program that only exports
   * functions of numbers gets none.
   */
  get canHandIn(): boolean {
    return this.#isCalled || this.#handedOut.size > 0 || ![...this.#exported].every(takesOnlyNumbers);
  }

  /** What the file does to an object that it does not know shows in this one. */
  get anyObject(): Known {
    return only(this.#anyHandedOut);
  }

  /** The objects that a store into one of the values can change. */
  changed(values: Known, key?: Key): AbstractObject[] {
    const { audit, at } = this.flow;
    audit?.change(values, key, at);
    const objects = objectsOf(values).filter(
      (object) => !audit || (audit.isMeant(object, key) && !audit.isFrozen(object)),
    );
    if (values.open) objects.push(this.#anyHandedOut);
    if (audit) return objects;
    const functions = objects.filter(({ isBuiltIn, code }) => isBuiltIn && code);
    if (functions.some(({ isOneOfMany }) => isOneOfMany)) objects.push(this.#inSomeFunction);
    if (functions.some(({ isOneOfMany }) => !isOneOfMany)) objects.push(this.#inNamedFunctions);
    return objects;
  }

  /** What is stored in these can be in `object`, one of the language, too. An audit reports what happens to those itself. */
  alsoIn({ code, isOneOfMany }: AbstractObject): readonly AbstractObject[] {
    if (this.flow.audit) return [];
    if (!code) return [this.#anyHandedOut];
    return [this.#anyHandedOut, this.#inSomeFunction, ...(isOneOfMany ? [this.#inNamedFunctions] : [])];
  }

  /** (#9417) An open value can be an object of the language, too. An audit reports what happens to those itself. */
  get builtIns(): AbstractObject | undefined {
    return this.flow.audit ? undefined : this.#anyHandedOut;
  }

  /** (#9417) Whether the global object can have got another property `name`, or lost it. */
  mayChangeGlobal(name: string): boolean {
    const objects = objectsOf(this.flow.builtIns.globalObject);
    return this.flow.audit === undefined && objects.some((object) => !this.#isUntouched(object, name));
  }

  /** (#10174) Whether nothing can have changed the property `name` that the language gives the built-in `object`. */
  leaves(object: AbstractObject, name: string): boolean {
    // As in `get(Object, "define" + "Property")(get(String, "proto" + "type"), …)`.
    if (this.#callsReached && this.#reachedHandedOut) return false;
    return !this.#builtInsHandedOut.has(object) && this.#isUntouched(object, name);
  }

  #isUntouched(object: AbstractObject, name: string): boolean {
    const isChanged = (place: AbstractObject): boolean => place.isRemoved(name) || place.isFixed(name);
    return isNothing(object.gained(name)) && ![object, this.#anyHandedOut].some(isChanged);
  }

  /** What a property of an unknown object can be because the file has stored it in an object that others have. */
  sharedUnder(key: Key): Known {
    const keys = [...this.#shared.keys()].filter((each) => canMeet(each, key));
    return join(...keys.map((each) => this.#shared.get(each)!));
  }

  /** Finds the objects of the language and of the host in what was handed out. */
  gatherShared(): void {
    for (const object of [this.#anyHandedOut, ...this.#handedOut.keys()])
      for (const [key, value] of object.entries()) this.#share(key, value);
  }

  #share(key: Key, value: Known): void {
    const shared = sharedPart(value, From.host | From.reached | From.code);
    if (shared === NONE) return;
    entry(this.#shared, key, () => this.flow.cell()).add(shared);
  }

  /** Code outside the file gets the values for good. */
  giveAway(value: Known): void {
    if (this.flow.audit) this.#given.add(sharedPart(value));
  }

  /** (#10137) With an audit: the objects of the language, and unknown ones, that code outside the file gets from it. */
  get gaveAway(): Known {
    return join(this.#given, sharedPart(reachable(this.flow.thrown)), ...this.#shared.values());
  }

  /** A call of `callee`, of which nothing is known, gets the values. Finding what is among them walks all they hold. */
  passTo(callee: Known, values: Known): void {
    this.#callsReached ||= isReached(callee);
    if (this.flow.audit) this.giveAway(handedTo(callee, values));
  }

  /** What code outside the file gives: with an audit, also what it got from the file. */
  given(value: Known): Known {
    return this.flow.audit ? join(value, this.#given) : value;
  }

  /** The values go where they may be called on any `this`, as in a built-in that no table describes. */
  handOutLoose(values: Known): void {
    this.handOut(values, this.anything);
  }

  /** Code outside the file, or one that does not spell it, gets the values. */
  handOut(values: Known, self: Known = NONE): void {
    this.touch(values);
    this.#reachedHandedOut ||= isReached(values);
    for (const object of objectsOf(values)) {
      if (object.isBuiltIn) {
        // An exposed prototype invalidates a previous round's restriction on inherited reads.
        if (!this.#builtInsHandedOut.has(object)) this.flow.growth.count++;
        this.#builtInsHandedOut.add(object);
        this.flow.audit?.giveBuiltIn(object, this.flow.at);
        continue;
      }
      this.#give(object, this.#handedOut.has(object), () => {
        if (!this.#handedOut.has(object)) this.#handedOut.set(object, this.flow.cell());
        object.release(this.#anyHandedOut);
        this.flow.builtIns.handedOut(object);
      });
      this.#handedOut.get(object)!.add(self);
    }
  }

  /** (#8948) What a compiled program exports: a function there is called with values, and has no properties. */
  export(values: Known): void {
    const functions = objectsOf(values).filter((object) => object.code !== undefined && !object.code.isClass);
    this.handOut({ types: new Set(objectsOf(values).filter((object) => !functions.includes(object))) });
    for (const object of functions) this.#give(object, this.#exported.has(object), () => this.#exported.add(object));
  }

  /** The language itself may call the functions, as it does `toString`; what they give stays in the file. */
  callUnseen(functions: Known, key: Key): void {
    for (const object of objectsOf(functions)) {
      if (!object.code) continue;
      const keys = this.#unseen.get(object) ?? new Set();
      this.#give(object, keys.has(key), () => this.#unseen.set(object, keys.add(key)));
    }
  }

  /** The argument lists with which the language calls a method that it finds under these names. */
  #passedUnder(names: readonly Key[]): readonly Arguments[] {
    const passed = names.map((name) => PASSED.get(name));
    return passed.includes(undefined)
      ? [{ listed: [], more: this.anything }]
      : passed.map((listed) => ({ listed: listed! }));
  }

  /** Runs what was handed out, each at the first moment that it can. */
  callFromOutside(closedScript: boolean): void {
    const { clock } = this.flow;
    const runEach = (objects: Iterable<AbstractObject>, run: (object: AbstractObject) => void): void => {
      for (const object of objects) clock.at(this.#since.get(object)!, () => run(object));
    };
    for (const object of this.flow.conversions.runGetters())
      clock.at(object.born, () => this.touch(only(object), NONE));
    runEach(this.#read, (object) => this.#runGetters(object));
    runEach(this.#written, (object) => this.#runSetters(object));
    runEach(this.#calledByLanguage, (object) => {
      if (!this.#read.has(object)) this.#runGetters(object, isReadByBuiltIns);
      if (!this.#written.has(object)) this.#runSetters(object, isReadByBuiltIns);
    });
    const holdersOf = this.#holders();
    this.flow.conversions.giveHeldTexts();
    const converted = this.flow.conversions.reached();
    const canConvert = (object: AbstractObject): boolean =>
      object.isBuiltIn || object.isHandedOut || converted.has(object);
    runEach(this.#unseen.keys(), (object) => {
      const names = [...this.#unseen.get(object)!];
      const self = holdersOf(object) ?? this.anything;
      if (names.every((name) => CONVERSIONS.has(name)) && !self.open && !objectsOf(self).some(canConvert)) return;
      // `toJSON: Date.prototype.toJSON` calls `toISOString`, another method of the object.
      if (object.isBuiltIn) return this.handOut(self);
      const calls = this.#passedUnder(names).map((args) => object.code!.call(self, args, this.source));
      const result = join(...calls);
      this.flow.conversions.noteResult(names, self, result);
      // What `exec` gives is taken apart by the built-in methods of a regular expression.
      if (objectsOf(self).some((holder) => [...holder.chain()].some(isOfRegExp))) this.handOut(result);
      else this.touch(result);
      // (#10750) `JSON.stringify` goes on with it as with what it was given.
      if (names.some((name) => name === "toJSON" || name === ANY)) this.flow.builtIns.readAll(result, this.source);
    });
    runEach(this.#exported, (object) =>
      this.handOut(object.code!.call(UNDEFINED, this.#argumentsFor(object, this.#fromHost), this.source)),
    );
    // (#10512) In a standalone program the language's reads of Object.prototype are
    // already covered by mayRead at the store. A real outside call restores all reads.
    const isAlone = closedScript && !this.#isCalled && this.#handedOut.size > 0;
    const root = isAlone ? this.flow.builtIns.prototype("Object") : NONE;
    const accounted = objectsOf(root).filter((object) => !this.has(object));
    runEach(this.#handedOut.keys(), (object) => this.#use(object, holdersOf(object), accounted));
  }

  /** What code outside the file passes to the function: values of the types that are proven for its parameters, or any. */
  #argumentsFor({ origin: { at } }: AbstractObject, any: Known): Arguments {
    const passed = (parameter: ts.ParameterDeclaration): Known => {
      const value = this.refine(parameter.name, any);
      const mayBeOmitted = parameter.questionToken ?? parameter.initializer ?? value.open;
      return mayBeOmitted ? join(value, UNDEFINED) : value;
    };
    return { listed: typeof at === "object" && isFunction(at) ? at.parameters.map(passed) : [], more: any };
  }

  #runGetters(object: AbstractObject, isUsed?: (name: string) => boolean): void {
    const read = this.#runAccessors(object, "get", [], isUsed);
    this.handOut(read);
    // As `get toString() { return Array.prototype.push; }`, which the language calls on the object.
    if (read.open || objectsOf(read).some(({ isBuiltIn, code }) => isBuiltIn && code)) this.touch(only(object));
    if (this.flow.audit) this.#share(ANY, read);
  }

  #runSetters(object: AbstractObject, isUsed?: (name: string) => boolean): void {
    this.#runAccessors(object, "set", [this.given(this.anything)], isUsed);
  }

  #runAccessors(
    object: AbstractObject,
    accessor: Accessor,
    listed: readonly Known[],
    isUsed?: (name: string) => boolean,
  ): Known {
    const accessors = join(...[...object.chain()].map((each) => each.accessors(accessor, isUsed)));
    return this.flow.call(accessors, only(object), { listed }, this.source);
  }

  /** Reads all of an object, and calls it: a constructor with `new`, and a method on the objects that have it. */
  #use(object: AbstractObject, holders: Known | undefined, accounted: readonly AbstractObject[]): void {
    const self = this.#handedOut.get(object)!;
    const { code, origin } = object;
    // What the object does, it does for the code that made it.
    if (typeof origin.at !== "string") this.flow.at = origin.at;
    if (this.mayStore) this.flow.store(only(object), ANY, this.anything);
    const { listsReach } = this.flow.audit ?? {};
    for (const key of UNKNOWN_KEYS) {
      // handOutLoose permits arbitrary reads, including JSON.stringify's inherited property list.
      // Its open receiver follows values reached through this object, even after an earlier named store.
      const value = this.flow.readExposed(object, key, self.open ? [] : accounted);
      this.handOut(listsReach ? withoutBuiltIns(value) : value, self);
    }
    this.#giveOwn(object);
    if (!code) return;
    const any = this.given(fromOutside(typeof origin.at === "string" ? this.source : origin.at));
    const args = this.#argumentsFor(object, any);
    const isConstructor = this.#isConstructor(object);
    if (isConstructor) this.handOut(this.flow.construct(only(object), args, this.source), self);
    if (isConstructor && !self.open) return;
    const alone = this.flow.audit?.listsReach ? this.#plainThis(object) : NONE;
    const result = code.call(join(self, holders ?? any, alone), args, this.source);
    if (typeof origin.at !== "string") this.flow.audit?.giving(result, origin.at);
    this.handOut(result, self);
    this.giveAway(result);
  }

  /** (#9859) What the language gives an object, such as `constructor`, code outside the file has without it. */
  #giveOwn(object: AbstractObject): void {
    for (const holder of this.flow.audit?.listsReach ? object.chain() : []) {
      if (isGlobalObject(holder)) this.handOut(only(holder));
      if (!holder.isBuiltIn) for (const [, value] of holder.entries()) this.handOut(onlyBuiltIns(value));
    }
  }

  /** The file makes objects with it, or gives it methods. */
  #isConstructor(object: AbstractObject): boolean {
    if (!object.code?.construct) return false;
    const methods = this.flow.madeWith(object, "prototype")?.names() ?? [];
    return object.code.isClass === true || this.flow.functions.isConstructed(object) || methods.length > 1;
  }

  /** Gives the objects that a function is stored in, and those that inherit from them. */
  #holders(): (fn: AbstractObject) => Known | undefined {
    const holders = new Map<AbstractObject, AbstractObject[]>();
    const heirs = new Map<AbstractObject, AbstractObject[]>();
    const push = (map: typeof heirs, key: AbstractObject, value: AbstractObject): void =>
      void entry(map, key, () => []).push(value);
    for (const object of this.flow.objects()) {
      for (const held of objectsOf(object.held())) push(holders, held, object);
      for (const above of objectsOf(object.prototypes)) push(heirs, above, object);
    }
    const unknown = new Set(objectsOf(this.#anyHandedOut.held()));
    return (fn) => {
      // Its own `prototype.constructor` is no place to call it from.
      const own = this.flow.madeWith(fn, "prototype");
      const found = new Set((holders.get(fn) ?? []).filter((object) => object !== own));
      for (const object of found) for (const heir of heirs.get(object) ?? []) found.add(heir);
      // Stored in an open value, it can be called on anything.
      return found.size > 0 ? { types: found, open: unknown.has(fn) ? this.anything.open : undefined } : undefined;
    };
  }
}

const isOfRegExp = ({ origin }: AbstractObject): boolean => origin.at === "RegExp.prototype";
