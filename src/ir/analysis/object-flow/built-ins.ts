// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) The objects and functions of the language. Which properties they have is in `engine-properties.ts`, what
// their functions do in the tables of `built-ins/`.
import type ts from "typescript";
import { RE_FLAGS } from "../../../runtime/contracts/regexp-bytecode.js";
import { ts as api } from "../../../ts-api.js";
import {
  ARRAY,
  From,
  BOOLEAN,
  canBeArray,
  isArray,
  isNothing,
  isNullish,
  isNumber,
  isPrimitive,
  holdsText,
  join,
  keep,
  type Known,
  NONE,
  NUMBER,
  OBJECT,
  objectsOf,
  only,
  onlyHolds,
  open,
  openPart,
  ownObjects,
  prototypeOwner,
  STRING,
  type Type,
  UNDEFINED,
  WHOLE,
  Reason,
} from "./known.js";
import {
  type AbstractObject,
  ANY,
  argument,
  type Arguments,
  argumentsFrom,
  canMeet,
  type Cell,
  type Code,
  INDEX,
  type Key,
  NUMBERED,
  type Run,
  SYMBOL,
  type Shape,
  UNKNOWN_KEYS,
} from "./objects.js";
import { GLOBAL_OBJECT, HOST_NAMES } from "./audit.js";
import { ANY_FUNCTION, AnyFunctions } from "./built-ins/any-function.js";
import { ARRAYS } from "./built-ins/arrays.js";
import { type Call, GETTER, PROMISE, type Row } from "./built-ins/calls.js";
import { holdsNumbers, isBuffer } from "./built-ins/buffers-and-views.js";
import { COLLECTIONS } from "./built-ins/collections.js";
import { type Constructor, constructorAt } from "./built-ins/constructors.js";
import { ERROR_KINDS, ERRORS, fillThrown } from "./built-ins/errors.js";
import { OBJECTS_AND_FUNCTIONS } from "./built-ins/objects-and-functions.js";
import { RESULTS } from "./built-ins/primitive-results.js";
import { Patterns } from "./built-ins/patterns.js";
import { PROMISES } from "./built-ins/promises.js";
import { Runs } from "./built-ins/runs.js";
import { madeByMethod, regExpFlags, STRINGS } from "./built-ins/strings.js";
import { TYPED_ARRAYS } from "./built-ins/typed-arrays.js";
import { convertedBy, joinedBy, readBy, writtenBy } from "./conversions.js";
import { asOfArray, engineIterator, engineProperties, engineProperty, isEngineFunction } from "./engine-properties.js";
import { Fact } from "./facts.js";
import { textOfNames } from "./listed-names.js";
import type { Machine } from "./machine.js";
import { isPrintCall } from "./printing.js";

/** Functions whose result is made by the constructor they are called on, or by that of the object. */
const MAKES_ANOTHER =
  /^Array\.(from|of)$|^Array\.prototype\.(concat|filter|flat|flatMap|map|slice|splice|subarray)$|^(Shared)?ArrayBuffer\.prototype\.slice$|^Promise\./;

/** (#10754) With a regular expression, they make another one (§22.2.6.14 step 4, §22.2.6.9 step 3). */
const MAKES_ANOTHER_PATTERN = /^String\.prototype\.(split|matchAll)$/;

/** (#10700) It only reads the array it runs on: what it gives for several arrays is all that it gives for each. */
const JOINS_ARRAYS = "Array.prototype.concat";

/** Begins the path of the function behind an accessor. */
const GET_FLAGS = `${GETTER}RegExp.prototype.flags`;
const GET_SOURCE = `${GETTER}RegExp.prototype.source`;

const WRITES_LAST_INDEX = /^RegExp\.prototype\.(?!toString$)/;

const RUNS_TEXT: ReadonlySet<string> = new Set(["Function", "eval"]);

/** The owners of the prototypes that others than those of functions and plain objects inherit from. */
const PARENTS: Readonly<Record<string, string>> = {
  "%Iterator%.prototype": "Iterator",
  "GeneratorFunction.prototype.prototype": "Iterator",
  "AsyncGeneratorFunction.prototype.prototype": "AsyncIterator",
};

/** What the built-in object at `path` inherits from; undefined for the end of the chain. */
function parentOf(path: string): string | undefined {
  if (path === "Object.prototype") return undefined;
  // These constructors inherit from another one, and their prototypes from that of the other.
  const [, name = "", suffix = ""] = /^(.*?)(\.prototype)?$/.exec(path)!;
  if (ERROR_KINDS.has(name)) return `Error${suffix}`;
  if (holdsNumbers(name)) return `%TypedArray%${suffix}`;
  const isFunction = isEngineFunction(path) || path.endsWith("Function.prototype");
  const owner = PARENTS[path] ?? (isFunction && path !== "Function.prototype" ? "Function" : "Object");
  return `${owner}.prototype`;
}

/** Constructors that a call without `new` runs too, or runs alike. */
const CALLED_AS_NEW = /^(?<global>Array|Object|RegExp|\w*Error)$/;

/** Properties and getters of arrays, functions, collections, buffers and views that give a number. */
const SIZES: ReadonlySet<string> = new Set(["size", "length", "byteLength", "byteOffset", "maxByteLength"]);

export const isGlobalObject = ({ origin }: AbstractObject): boolean => origin.at === GLOBAL_OBJECT;

/** What the iterator of a generator function has besides that of an array. */
interface Generator {
  readonly prototype: Known;
  /** Takes what `next` is called with. */
  readonly sent: Cell;
  readonly isAsync: boolean;
}

/** By mistake, `this` is the global object in a sloppy function that is called without one (`Audit.isMeant`). */
type Role = "built-in" | "by mistake";

const pathOf = (type: Type): unknown => (typeof type === "string" ? undefined : type.origin.at);

export class BuiltIns {
  readonly runs: Runs;
  readonly patterns: Patterns;
  /** The places whose built-in functions run, each called by the one before. */
  readonly #running: ts.Node[] = [];
  /** Those where one of them called another, or itself. */
  readonly #reentered = new Set<ts.Node>();
  /** The paths of the objects that a key was read off that the source does not spell. */
  readonly #unspelled = new Set<string>();
  readonly #unspelledFound: Fact;
  /** (#10885) The keys that the analysis knows although the source does not spell them, as `"define" + "Property"`. */
  readonly madeKeys = new Set<string>();
  readonly #isReentered: Fact;
  readonly #anyFunctions = new AnyFunctions(this);
  /** The iterators, with the generator behind each that has one. */
  readonly #iterators = new Map<AbstractObject, Generator | undefined>();
  readonly #rows = new Map<string, Row>(
    [ARRAYS, TYPED_ARRAYS, STRINGS, COLLECTIONS, PROMISES, ERRORS, OBJECTS_AND_FUNCTIONS].flatMap((table) =>
      Object.entries(table),
    ),
  );
  /** (#9765) The buffers that views are made on. */
  readonly buffers: Cell;
  /** What a method finds in a typed array whose buffer another function has shortened: undefined, where one can. */
  readonly missing: Cell;
  /** A read of `flags` can run these. A new getter makes earlier reads due again. */
  readonly #flagGetters: Cell;

  constructor(
    readonly machine: Machine,
    readonly source: ts.SourceFile,
    /** The keys that an argument of a call spells. */
    readonly keysAt: (at: ts.Node | undefined, index: number, value: Known) => readonly Key[],
  ) {
    this.runs = new Runs(machine);
    this.patterns = new Patterns(machine);
    this.buffers = machine.cell();
    this.missing = machine.cell();
    this.#flagGetters = machine.cell();
    this.#isReentered = new Fact(machine.growth);
    this.#unspelledFound = new Fact(machine.growth);
    for (const [result, owners] of RESULTS)
      for (const [owner, names] of Object.entries(owners))
        for (const name of names.split(" ")) this.#rows.set(owner ? `${owner}.${name}` : name, result);
  }

  /** The value of a global name, or undefined where there is none. */
  global(name: string): Known | undefined {
    if (name === GLOBAL_OBJECT) return this.globalObject;
    // Not every host has it.
    if (HOST_NAMES.has(name)) return join(this.globalObject, UNDEFINED);
    const kind = engineProperty("", name);
    return kind === undefined ? this.#property("Object.prototype", name) : this.#value(name, kind);
  }

  get globalObject(): Known {
    return only(this.#object(GLOBAL_OBJECT));
  }

  /** (#9859) The same for a sloppy function that other code calls without an object, which it may not be made for. */
  get globalByMistake(): Known {
    return only(this.#object(GLOBAL_OBJECT, "by mistake"));
  }

  readonly prototype = (owner: string): Known => only(this.#object(`${owner}.prototype`));

  /** What every function has. `code`: the one of the program that it is. */
  functionShape(code?: ts.Declaration): Shape {
    const nameOf = (): Known => {
      const field = code && api.isPropertyDeclaration(code.parent) ? code.parent.name : undefined;
      const name = field ?? api.getNameOfDeclaration(code);
      if (!name) return STRING;
      if (api.isIdentifier(name) || api.isStringLiteralLike(name)) return this.machine.leadingKeys.ofText(name.text);
      if (api.isComputedPropertyName(name)) this.machine.leadingKeys.lose(this.machine.valueAt(name.expression));
      return STRING;
    };
    return {
      name: "Function",
      prototype: this.prototype("Function"),
      inherent: (name) => (name === "name" ? nameOf() : name === "length" ? WHOLE : undefined),
      // Before Node 25, V8 gives a sloppy function the first two itself.
      inherentNames: ["arguments", "caller", "name", "length"],
    };
  }

  /** A function that the language makes. */
  function(at: ts.Node, role: string, code: Code): Known {
    return only(this.machine.objectAt(at, role, { ...this.functionShape(), code }));
  }

  object(at: ts.Node, role: string): AbstractObject {
    return this.machine.objectAt(at, role, { name: OBJECT, prototype: this.prototype("Object") });
  }

  array(at: ts.Node, ...elements: Known[]): Known {
    return this.arrayAs("array", at, elements);
  }

  /** An entry of what a Map, an array or an object holds. */
  pair(at: ts.Node, key: Known, value: Known): Known {
    const made = this.arrayAs("pair", at, []);
    this.machine.define(made, "0", key);
    this.machine.define(made, "1", value);
    return made;
  }

  arrayAs(role: string, at: ts.Node, elements: readonly Known[]): Known {
    const array = this.machine.objectAt(at, role, {
      name: ARRAY,
      prototype: this.prototype("Array"),
      isIterable: true,
    });
    for (const each of elements) array.elements.add(each);
    return only(array);
  }

  /** An error that the engine throws by itself, with properties that depend on the engine. */
  error(at: ts.Node): Known {
    const error = this.machine.objectAt(at, "error", {
      name: "Error",
      prototype: join(...[...ERROR_KINDS].map(this.prototype)),
      inherent: (name) => (name in Error.prototype ? undefined : open(Reason.caughtProperty, at, From.given)),
    });
    const made = only(error);
    fillThrown({ self: made, args: { listed: [] }, at, in: this });
    return made;
  }

  /** `parts`: what it holds, where that is known. */
  match(at: ts.Node, parts?: readonly Known[]): Known {
    const match = parts ? this.array(at) : this.array(at, only("string", "undefined"));
    parts?.forEach((part, index) => this.machine.define(match, String(index), part));
    this.machine.define(match, "index", only("number", "undefined"));
    this.machine.define(match, "input", only("string", "undefined"));
    for (const name of ["groups", "indices"])
      this.machine.define(match, name, open(`${name} of a match`, at, From.given));
    return match;
  }

  /** What iterates an array, and an `arguments` too. */
  get arrayValues(): Known {
    return only(this.#object("Array.prototype.values"));
  }

  /** An iterator over `values`. */
  iterator(at: ts.Node, values: Known, generator?: Generator): Known {
    const { machine } = this;
    const iterator = machine.objectAt(at, "iterator", {
      name: generator?.isAsync ? "AsyncGenerator" : generator ? "Generator" : "Iterator<any>",
      prototype: generator?.prototype ?? this.prototype("%Iterator%"),
      isIterable: true,
    });
    iterator.elements.add(generator?.isAsync ? machine.settled(values, at) : values);
    this.#iterators.set(iterator, generator);
    for (const method of ["next", "return", "throw"]) {
      const call: Code["call"] = (self, args, from) => {
        machine.audit?.iterating(self, from);
        const run = (getter: Known): Known => machine.call(getter, self, { listed: [] }, at);
        const added = join(...objectsOf(iterator.prototypes).map((above) => above.added(method, run)));
        const step = this.#step(method, self, args, at);
        // The one that the file has put into the prototype by now can run in its place.
        return join(generator?.isAsync ? this.promise(at, step) : step, machine.call(added, self, args, at));
      };
      machine.define(only(iterator), method, this.function(at, method, { call }));
      iterator.always(method);
    }
    return only(iterator);
  }

  /** A method of the iterator made at `at` runs the iterator it is called on, which can be another one. */
  #step(method: string, self: Known, args: Arguments, at: ts.Node): Known {
    const { machine } = this;
    const step = only(this.object(at, "step"));
    // Any other receiver is looked into, and has no step to give.
    const others = keep(self, (type) => typeof type === "string" || !this.#iterators.has(type));
    machine.list(others, "receiver of an iterator's method", at);
    for (const iterator of objectsOf(self)) {
      if (!this.#iterators.has(iterator)) continue;
      // `yield*` hands also what ends the generator on to its iterator.
      this.#iterators.get(iterator)?.sent.add(argument(args, 0));
      if (method === "return") iterator.elements.add(argument(args, 0));
      machine.define(step, "value", iterator.elements);
    }
    if (method === "throw") machine.thrown.add(argument(args, 0));
    machine.define(
      step,
      "value",
      join(
        keep(self, () => false),
        argumentsFrom(args, 0),
        UNDEFINED,
      ),
    );
    machine.define(step, "done", BOOLEAN);
    return step;
  }

  /** The keys of a copy of `object`. (#9698) Of one that the file does not spell, nothing says that it is a leading one. */
  keysFrom(object: AbstractObject): readonly Key[] {
    const names = object.names();
    if (!names) this.machine.leadingKeys.lose(textOfNames(only(object), this.machine));
    return names ?? UNKNOWN_KEYS;
  }

  /** Stores the own properties of `from`, as a spread does. */
  copy(from: Known, into: Known, at: ts.Node): void {
    this.machine.list(from, "copy of its properties", at);
    for (const object of objectsOf(from))
      for (const key of this.keysFrom(object)) this.machine.store(into, key, this.machine.owned(only(object), key, at));
    for (const object of objectsOf(from).filter(isGlobalObject)) {
      this.machine.audit?.readAll(object, at);
      this.machine.store(into, ANY, open("copy of the global names", at));
    }
    if (holdsText(from)) this.machine.store(into, INDEX, STRING);
    this.machine.leadingKeys.lose(from);
    if (from.open) this.machine.store(into, ANY, from);
  }

  /** Reads every property as deep as they go. */
  readAll(value: Known, at: ts.Node, seen = new Set<AbstractObject>()): void {
    for (const object of objectsOf(value)) {
      if (seen.has(object)) continue;
      seen.add(object);
      object.list("use of all its properties", at);
      for (const key of object.names() ?? UNKNOWN_KEYS)
        this.readAll(this.machine.read(only(object), key, at), at, seen);
    }
  }

  /** `kind` as in `engineProperty`. */
  #value(path: string, kind: string): Known {
    return kind === "object" ? only(this.#object(path)) : only(kind);
  }

  noteGetter(key: Key, fn: Known): void {
    if (RE_FLAGS.some(([name]) => canMeet(key, name))) this.#flagGetters.add(fn);
  }

  /** The built-in object at `path`, such as `Array.prototype`. */
  #object(path: string, role: Role = "built-in"): AbstractObject {
    return this.machine.madeAt(path, role) ?? this.#create(path, role);
  }

  #create(path: string, role: Role): AbstractObject {
    const isFunction = isEngineFunction(path);
    const parent = parentOf(path);
    const read = (key: Exclude<Key, typeof INDEX>, run?: Run) => {
      if (typeof key !== "string" || this.madeKeys.has(key)) this.#findUnspelled(path);
      const property = typeof key === "string" ? this.#property(path, key) : this.#unspelledProperty(path, key);
      // (#10380) The getter can run program code on a different object, as in `super.flags`.
      if (property && run && path === "RegExp.prototype" && canMeet(key, "flags")) {
        if (this.machine.audit || !isNothing(this.#flagGetters)) run(only(this.#object(GET_FLAGS)));
      }
      if (run && path === "RegExp.prototype" && key === "source" && !this.machine.audit)
        return run(only(this.#object(GET_SOURCE)));
      return property;
    };
    return this.machine.objectAt(path, role, {
      name: isFunction ? "Function" : path === "Array.prototype" ? ARRAY : OBJECT,
      prototype: parent === undefined ? NONE : only(this.#object(parent)),
      code: isFunction ? this.#code(path) : undefined,
      isBuiltIn: true,
      isOneOfMany: path.endsWith(ANY_FUNCTION) && !this.machine.audit,
      isByMistake: role === "by mistake",
      inherent: read,
      unspelled: read,
    });
  }

  #unspelledProperty(path: string, key: typeof ANY | typeof NUMBERED): Known | undefined {
    if (key === NUMBERED) return this.#numberedProperty(path);
    const { audit } = this.machine;
    if (audit && !audit.canLeadAway(ANY)) return undefined;
    // Nearly every value has these: an unknown key is taken to mean none of them, (#10051) but for the one that leads on.
    const isCommon = this.machine.leadingKeys.areFollowed && path === "Object.prototype";
    if (isCommon && !this.machine.leadingKeys.canBe("constructor")) return undefined;
    return this.#follow(() => (isCommon ? this.#property(path, "constructor") : this.anyProperty(path)));
  }

  /** What a key that is not spelled finds, or an unknown value in an analysis that may not follow such keys. */
  #follow(find: () => Known | undefined): Known | undefined {
    const { audit, limit } = this.machine;
    return audit || limit.followKey() ? find() : open("built-in property under a key that is not spelled", this.source);
  }

  /** (#10174) Whether the methods of the built-in object at `path` are those of the language whenever code runs. */
  keepsMethods(path: string, names: readonly string[] = engineProperties(path)): boolean {
    const object = this.#object(path);
    return names.every((name) => this.machine.outside.leaves(object, name));
  }

  /** (#10751) What a key that is not spelled finds of the functions alone that the object at `path` holds. */
  anyFunction(path: string): Known {
    return this.#follow(() => only(this.#object(path + ANY_FUNCTION)))!;
  }

  /** What a key that is not spelled gives: one object stands for all functions that the object at `path` holds. */
  anyProperty(path: string): Known {
    if (path === GLOBAL_OBJECT) return open("global name that is not spelled", this.source);
    if (path.endsWith(ANY_FUNCTION)) return NONE;
    const values = engineProperties(path).filter((name) => engineProperty(path, name) !== "object");
    return join(
      only(this.#object(path + ANY_FUNCTION)),
      ...[...values, "constructor", "prototype"].map((name) => this.#property(path, name) ?? NONE),
    );
  }

  /** What a name that ends in a digit gives, as `log2` does. */
  #numberedProperty(path: string): Known | undefined {
    if (path === GLOBAL_OBJECT) return this.anyProperty(path);
    const names = engineProperties(path).filter((name) => canMeet(NUMBERED, name));
    return join(...names.map((name) => this.#property(path, name) ?? NONE));
  }

  #property(path: string, name: string): Known | undefined {
    if (path === GLOBAL_OBJECT)
      return this.global(name) ?? open("global name", this.source, name === "require" ? From.loader : From.host);
    if (name === SYMBOL) return this.#symbolProperty(path);
    const owner = /^(.*)\.prototype$/.exec(path)?.[1];
    if (owner && name === "constructor")
      return this.global(owner) ?? open("constructor without a name", this.source, From.reached | From.code);
    const kind = name === "__proto__" ? undefined : engineProperty(path, name);
    if (kind === undefined) return undefined;
    if (kind === "number" && SIZES.has(name)) return WHOLE;
    return kind === "get" ? this.#getter(path, name) : this.#value(`${path}.${name}`, kind);
  }

  /** The method that iterates the object, which often has a name too, or something else. */
  #symbolProperty(path: string): Known | undefined {
    const iterate = engineIterator(path);
    if (iterate === undefined) return undefined;
    const method = `${path}.${iterate || SYMBOL}`;
    // Under `Symbol.species`, a constructor gives itself; what a prototype has under symbols are methods.
    const from = path.endsWith(".prototype") ? From.method : From.reached;
    const other = open("built-in property with a symbol for its name", this.source, from);
    // Those of a RegExp write into the object.
    const isKnown = this.#rowOf(method) !== undefined || path === "RegExp.prototype";
    return isKnown ? join(only(this.#object(method)), other) : other;
  }

  /**
   * (#10185) The function that gives the property `key` of the built-in `object`, as a descriptor holds it: nothing
   * for a property without one, undefined where that is not known.
   */
  getterOf({ origin }: AbstractObject, key: Key): Known | undefined {
    const path = origin.at;
    if (typeof path !== "string" || typeof key !== "string" || key === "__proto__") return undefined;
    const kind = key === SYMBOL ? "get" : engineProperty(path, key);
    if (kind !== "get") return kind === undefined ? undefined : NONE;
    return only(this.#object(`${GETTER}${path}.${key}`));
  }

  /** What the getter behind the property at `path` gives. */
  readonly #getterRow =
    (path: string): Row =>
    ({ self }) => {
      const end = path.lastIndexOf(".");
      const key = path.slice(end + 1);
      // Those under a symbol give a name (`Symbol.toStringTag`) or the object itself (`Symbol.species`).
      return join(UNDEFINED, key === SYMBOL ? join(self, STRING) : this.#getter(path.slice(0, end), key));
    };

  /** `size`, `flags`, …: accessors of a prototype. */
  #getter(path: string, name: string): Known {
    if (SIZES.has(name)) return WHOLE;
    // Without one to be on, a view makes its own.
    if (name === "buffer") return join(this.buffers, only(this.make("ArrayBuffer", this.machine.at)));
    // `caller` and `arguments`, which engines answer with the function and its arguments, and js2 with null.
    if (path === "Function.prototype" && !this.machine.audit) return only("null", "undefined");
    if (path === "RegExp.prototype") return name === "source" || name === "flags" ? STRING : BOOLEAN;
    return open(`built-in property ${name}`, this.source, From.given);
  }

  /** An array for which `concat` makes a plain one, and not what a constructor of the file gives. */
  readonly #isPlainArray = (self: Known, at: ts.Node): boolean =>
    onlyHolds(self, isArray) && isNothing(this.#maker(JOINS_ARRAYS, self, at));

  #code(path: string): Code {
    const made = constructorAt(path);
    const call: Code["call"] = (self, args, at) => this.#called(path, { self, args, at, in: this });
    // (§20.1.1.1) `super()` leaves the object of the class as it is.
    if (path === "Object")
      return { call, construct: (self, ...rest) => (isNothing(self) ? call(self, ...rest) : NONE) };
    if (!made) return { call, construct: call, canShareCall: path === JOINS_ARRAYS ? this.#isPlainArray : undefined };
    return {
      call,
      create: (at) => this.make(path, at),
      construct: (self, args, at) => {
        this.machine.audit?.running(`new ${path}`, NONE, args, at);
        this.#convert(path, NONE, args, at);
        this.machine.conversions.giveTexts(path, NONE, args, self);
        const call = { self, args, at, in: this };
        return this.runs.run(`new ${path}`, call, (each) => this.#fill(made, each));
      },
    };
  }

  #findUnspelled(path: string): void {
    if (this.#unspelled.has(path)) return;
    this.#unspelled.add(path);
    this.#unspelledFound.changed();
  }

  /** (#10051) Whether a key that the source does not spell was read off an object that the path leads through. */
  isFoundUnspelled(path: string): boolean {
    this.#unspelledFound.read();
    const names = path.split(".");
    return names.some((_, length) => this.#unspelled.has(names.slice(0, length).join(".") || GLOBAL_OBJECT));
  }

  /** (#9999) Whether the method `name` of `owner` may run where the source does not say so. */
  mayRunUnseen(owner: string, name: string): boolean {
    const isHandedOut = (path: string): boolean => {
      const made = this.machine.madeAt(path, "built-in");
      return made !== undefined && this.machine.outside.has(made);
    };
    return this.#unspelled.has(owner) || isHandedOut(owner) || isHandedOut(`${owner}.${name}`);
  }

  /** (#9765) Code outside the file gets the object: it can shorten a buffer, also that of a view. */
  handedOut(object: AbstractObject): void {
    this.patterns.forget(only(object));
    if (object.isTypedArray || isBuffer(object)) this.missing.add(UNDEFINED);
  }

  /** The object that the constructor at `path` makes, without what it stores there. */
  make(path: string, at: ts.Node): AbstractObject {
    const { makes: name, isIterable, element, isOneForAll } = constructorAt(path)!;
    const isShared = isOneForAll && !this.machine.audit?.tracksObjects;
    return this.machine.objectAt(isShared ? this.source : at, `new ${path}`, {
      name,
      prototype: this.prototype(path),
      isIterable,
      element,
    });
  }

  /** ToObject of a value. It throws for null and undefined, unless the caller has another object for these. */
  asObject(value: Known, at: ts.Node, ofNullish: () => Known = () => NONE): Known {
    const primitives = [...value.types].filter(isPrimitive);
    if (primitives.length === 0) return value;
    const objects = primitives.map((type) => (isNullish(type) ? ofNullish() : this.#boxed(type, at)));
    return join(only(...objectsOf(value)), openPart(value), ...objects);
  }

  /** The object that the language makes of a primitive value. That calls nothing, so it is no run of the constructor. */
  #boxed(type: string, at: ts.Node): Known {
    const owner = prototypeOwner(type)!;
    const made = constructorAt(owner);
    if (!made) return open(`object for a ${type}`, at, From.given);
    const box = only(this.make(owner, at));
    this.machine.leadingKeys.lose(only(type));
    this.#fill(made, { self: box, args: { listed: [] }, at, in: this });
    return box;
  }

  #fill({ fill }: Constructor, call: Call): Known {
    fill?.(call);
    return UNDEFINED;
  }

  /** A call without `new`. */
  #called(path: string, call: Call): Known {
    const result = this.#answer(path, call);
    this.machine.conversions.giveTexts(path, call.self, call.args, result);
    return result;
  }

  #answer(path: string, call: Call): Known {
    const { self, args, at } = call;
    this.machine.audit?.running(path, self, args, at);
    if (path.endsWith(ANY_FUNCTION)) return this.#anyFunctions.call(path, call);
    if (path === GET_FLAGS) return this.runs.run(path, call, regExpFlags);
    if (this.machine.audit && RUNS_TEXT.has(path))
      return this.#givesGlobalObject(call)
        ? this.function(at, "global", { call: () => this.globalObject })
        : this.machine.audit.runText(at);
    const { global } = CALLED_AS_NEW.exec(path)?.groups ?? {};
    if (global === "Array") {
      // A single number is the length.
      const isLength = args.listed.length === 1 && !args.more;
      const elements = argumentsFrom(args, 0);
      return this.array(at, UNDEFINED, isLength ? keep(elements, (type) => !isNumber(type)) : elements);
    }
    if (global === "Object" && (this.machine.limit.isThorough || (args.listed.length === 0 && !args.more)))
      return this.asObject(argument(args, 0), at, () => only(this.object(at, "new")));
    const made = global && constructorAt(path);
    if (made) {
      this.#convert(path, NONE, args, at);
      const object = only(this.make(path, at));
      const filled = { ...call, self: object };
      this.runs.run(`new ${path}`, filled, (each) => this.#fill(made, each));
      // `RegExp(r)` gives `r` itself.
      const given = objectsOf(argument(args, 0)).filter(({ name }) => name === "RegExp");
      return path === "RegExp" ? join(object, only(...given)) : object;
    }
    const { outside } = this.machine;
    outside.touch(readBy(path, self, args), writtenBy(path, self, args));
    if (this.isCalledDirectly(path, call) && isPrintCall(at, this.machine, this))
      this.machine.print(argumentsFrom(args, 0));
    else {
      // The console can be the library's, which runs methods and accessors of all that it prints.
      if (outside.mayStore && path.startsWith("console.")) outside.call(NONE, args);
      this.#convert(path, self, args, at);
    }
    // The callbacks of a promise run later.
    const { clock } = this.machine;
    return clock.at(
      clock.now,
      () => {
        if (this.#running.includes(at) && !this.#reentered.has(at)) {
          this.#reentered.add(at);
          this.#isReentered.changed();
        }
        this.#running.push(at);
        const result = this.runs.run(path, call, (each) => this.#result(path, each));
        this.#running.pop();
        return result;
      },
      path.startsWith("Promise.") ? undefined : clock.stores,
    );
  }

  /** `Function("return this")`. */
  #givesGlobalObject({ at }: Call): boolean {
    const { arguments: [text, ...others] = [], expression: callee } = at as Partial<ts.CallExpression>;
    const types = callee ? [...this.machine.valueAt(callee).types] : [];
    const isPlain = others.length === 0 && types.length > 0 && types.every((type) => pathOf(type) === "Function");
    return isPlain && text !== undefined && api.isStringLiteralLike(text) && /^return this;?$/.test(text.text.trim());
  }

  /** The place calls the function itself, and nothing that calls it with other arguments. */
  isCalledDirectly(path: string, { at }: Call): boolean {
    const callee = (at as Partial<ts.CallExpression>).expression;
    this.#isReentered.read();
    // Calling undefined, as before the variable gets its value, runs nothing.
    const called = callee ? [...this.machine.valueAt(callee).types].filter((type) => !isNullish(type)) : [];
    return !this.#reentered.has(at) && called.length > 0 && called.every((type) => pathOf(type) === path);
  }

  #convert(path: string, self: Known, args: Arguments, at: ts.Node): void {
    this.machine.convert(convertedBy(path, self, args), `use by the built-in ${path}`, at, path);
    this.machine.conversions.addOperands(joinedBy(path, self, args));
  }

  /** A typed array does what an array does, where no table has another row for it. */
  readonly #rowOf = (path: string): Row | undefined =>
    this.#rows.get(path) ??
    (path.startsWith(GETTER) ? this.#getterRow(path.slice(GETTER.length)) : this.#rows.get(asOfArray(path)));

  /** What the tables say of a function, or anything that can come of its arguments. */
  #result(path: string, call: Call): Known {
    const { self, args, at } = call;
    const { machine } = this;
    if (WRITES_LAST_INDEX.test(path)) machine.store(self, "lastIndex", WHOLE);
    const row = this.#rowOf(path);
    const makesAnother = MAKES_ANOTHER.test(asOfArray(path));
    const makesPattern = MAKES_ANOTHER_PATTERN.test(path);
    const maker = makesAnother || makesPattern ? this.#maker(path, makesPattern ? argument(args, 0) : self, at) : NONE;
    if (row && objectsOf(maker).length === 0) {
      const result = madeByMethod(path, call) ?? (typeof row === "function" ? row(call) : row);
      return makesAnother ? join(result, openPart(self)) : result;
    }
    const made = machine.construct(maker, { listed: [], more: machine.outside.anything }, at);
    // It stores the elements in what it makes.
    machine.outside.changed(made, INDEX);
    const given = join(self, argumentsFrom(args, 0), made);
    machine.outside.handOutLoose(given);
    const from = machine.audit?.madeOf(
      path.includes(".prototype.") ? given : join(argumentsFrom(args, 0), made),
      at,
      (callbacks, passed) => machine.call(callbacks, machine.outside.anything, passed, at),
    );
    return join(machine.audit ? made : NONE, open(`result of the built-in ${path}`, at, from));
  }

  /** The constructors of the file that `path` makes its result with. */
  #maker(path: string, self: Known, at: ts.Node): Known {
    // Of what is no array, a method of arrays makes an ordinary one (§23.1.3.4 ArraySpeciesCreate).
    const makes = path.startsWith("Array.prototype.") ? keep(self, canBeArray) : self;
    const maker = path.includes(".prototype.") ? this.machine.read(only(...objectsOf(makes)), "constructor", at) : self;
    // (#9609) What the file stores in a constructor of the language is not listed next to the open part.
    const added = objectsOf(maker).map((each) => each.added(SYMBOL));
    const species = join(this.machine.stored(only(...ownObjects(maker)), SYMBOL, at), ...added);
    const own = only(...ownObjects(maker), ...ownObjects(species));
    this.machine.outside.touch(own);
    return own;
  }

  /** The two functions that settle a promise; `role` tells those of one place apart. */
  settlers(at: ts.Node, role: string, fulfil: (value: Known) => void): Known[] {
    const { machine } = this;
    const resolve = this.function(at, `${role} resolve`, {
      call: (_, args) => {
        fulfil(machine.settled(argument(args, 0), at));
        return UNDEFINED;
      },
    });
    const reject = this.function(at, `${role} reject`, {
      call: (_, args) => {
        machine.thrown.add(argument(args, 0));
        return UNDEFINED;
      },
    });
    return [resolve, reject];
  }

  promise(at: ts.Node, value: Known): Known {
    const promise = this.machine.objectAt(at, "promise", { name: PROMISE, prototype: this.prototype("Promise") });
    promise.elements.add(this.machine.settled(value, at));
    return only(promise);
  }
}
