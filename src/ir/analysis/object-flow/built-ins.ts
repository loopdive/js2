// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) The objects and functions of the language. Which properties they have is in `engine-properties.ts`, what
// their functions do in the tables of `built-ins/`.
import type ts from "typescript";
import {
  BOOLEAN,
  isNumber,
  join,
  keep,
  type Known,
  NONE,
  NUMBER,
  OBJECT,
  objectsOf,
  only,
  open,
  openPart,
  ownObjects,
  STRING,
  UNDEFINED,
} from "./known.js";
import {
  type AbstractObject,
  ANY,
  argument,
  type Arguments,
  argumentsFrom,
  type Cell,
  type Code,
  type Growth,
  INDEX,
  type Key,
  type Shape,
  SYMBOL,
} from "./objects.js";
import { ARRAYS } from "./built-ins/arrays.js";
import { type Call, PROMISE, type Row } from "./built-ins/calls.js";
import { COLLECTIONS } from "./built-ins/collections.js";
import { type Constructor, constructorAt } from "./built-ins/constructors.js";
import { OBJECTS_AND_FUNCTIONS } from "./built-ins/objects-and-functions.js";
import { RESULTS } from "./built-ins/primitive-results.js";
import { PROMISES } from "./built-ins/promises.js";
import { STRINGS } from "./built-ins/strings.js";
import { AFTER_THE_FILE, type Clock } from "./clock.js";
import { convertedBy } from "./conversions.js";
import { engineIterator, engineProperty, isEngineFunction } from "./engine-properties.js";
import type { Outside } from "./outside.js";

/** What the tables ask of the analysis. */
export interface Machine {
  readonly growth: Growth;
  readonly clock: Clock;
  cell(): Cell;
  /** A cell that `at` keeps from round to round; `role` tells those of one place apart. */
  cellAt(at: ts.Node, role: string): Cell;
  /** The object that `at` creates; one place can create several, told apart by `role`. */
  objectAt(at: ts.Node | string, role: string, shape: Shape): AbstractObject;
  call(callee: Known, self: Known, args: Arguments, at: ts.Node): Known;
  construct(callee: Known, args: Arguments, at: ts.Node): Known;
  /** `self` is what a getter runs on, where it is not the object itself. */
  read(of: Known, key: Key, at: ts.Node, self?: Known): Known;
  /** The same without the undefined of a property that is not there. */
  stored(of: Known, key: Key, at: ts.Node): Known;
  store(into: Known, key: Key, value: Known): void;
  remove(from: Known, key: Key): void;
  list(values: Known, reason: string, at: ts.Node): void;
  convert(values: Known, reason: string, at: ts.Node): void;
  iterate(value: Known, at: ts.Node): Known;
  /** What an array, or an object like one, holds under its indexes. */
  elements(of: Known, at: ts.Node): Known;
  /** What a call passes that takes its arguments from `list`. */
  spread(list: Known, at: ts.Node): Arguments;
  /** What `await` gives. */
  settled(value: Known, at: ts.Node): Known;
  /** Everything that a `throw` or a rejection hands on. */
  readonly thrown: { add(value: Known): void } & Known;
  readonly outside: Pick<Outside, "anything" | "changed" | "touch" | "handOutLoose">;
}

/** Functions whose result is made by the constructor they are called on, or by that of the object. */
const MAKES_ANOTHER =
  /^Array\.(from|of)$|^Array\.prototype\.(concat|filter|flat|flatMap|map|slice|splice)$|^Promise\.(?!prototype\.catch)/;

/** What nearly every value has: an unknown key is taken to mean none of these properties. */
const NOTHING_OF_ITS_OWN = /^(Object|Number|Boolean|BigInt|Symbol)\.prototype$/;

/** Constructors that a call without `new` runs too, or runs alike. */
const CALLED_AS_NEW = /^(?<global>Array|Object|RegExp|\w*Error)$/;

const GLOBAL_OBJECT: ReadonlySet<string> = new Set(["globalThis", "global", "window", "self"]);

/** What the iterator of a generator function has besides that of an array. */
interface Generator {
  readonly prototype: Known;
  /** Takes what `next` is called with. */
  readonly sent: Cell;
  readonly isAsync: boolean;
}

export class BuiltIns {
  #depth = 0;
  /** What built-ins that other built-ins call have run on, and how much was known then. */
  readonly #nested = new Map<string, { readonly inputs: Cell; readonly result: Cell; growth: number; since: number }>();
  readonly #rows = new Map<string, Row>(
    [ARRAYS, STRINGS, COLLECTIONS, PROMISES, OBJECTS_AND_FUNCTIONS].flatMap((table) => Object.entries(table)),
  );
  constructor(
    readonly machine: Machine,
    readonly source: ts.SourceFile,
    /** The keys that an argument of a call spells. */
    readonly keysAt: (at: ts.Node, index: number, value: Known) => readonly Key[],
  ) {
    for (const [result, owners] of RESULTS)
      for (const [owner, names] of Object.entries(owners))
        for (const name of names.split(" ")) this.#rows.set(owner ? `${owner}.${name}` : name, result);
  }

  /** The value of a global name, or undefined where there is none. */
  global(name: string): Known | undefined {
    if (GLOBAL_OBJECT.has(name)) return open("the global object", this.source);
    const kind = engineProperty("", name) ?? engineProperty("Object.prototype", name);
    return kind === undefined ? undefined : this.#value(name, kind);
  }

  readonly prototype = (owner: string): Known => only(this.#object(`${owner}.prototype`));

  /** A function that the language makes. */
  function(at: ts.Node, role: string, code: Code): Known {
    return only(this.machine.objectAt(at, role, { name: "Function", prototype: this.prototype("Function"), code }));
  }

  object(at: ts.Node, role: string): AbstractObject {
    return this.machine.objectAt(at, role, { name: OBJECT, prototype: this.prototype("Object") });
  }

  array(at: ts.Node, ...elements: Known[]): Known {
    return this.#arrayAs("array", at, elements);
  }

  /** An entry of what a Map, an array or an object holds. */
  pair(at: ts.Node, key: Known, value: Known): Known {
    return this.#arrayAs("pair", at, [key, value]);
  }

  #arrayAs(role: string, at: ts.Node, elements: readonly Known[]): Known {
    const array = this.machine.objectAt(at, role, {
      name: "any[]",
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
      prototype: this.prototype("Error"),
      inherent: (name) =>
        name in Error.prototype ? undefined : open("property of an error that the engine throws", at),
    });
    constructorAt("Error")!.fill!({ self: only(error), args: { listed: [] }, at, in: this });
    return only(error);
  }

  match(at: ts.Node): Known {
    const match = this.array(at, only("string", "undefined"));
    this.machine.store(match, "index", only("number", "undefined"));
    this.machine.store(match, "input", only("string", "undefined"));
    for (const name of ["groups", "indices"]) this.machine.store(match, name, open(`${name} of a match`, at));
    return match;
  }

  /** An iterator over `values`. */
  iterator(at: ts.Node, values: Known, generator?: Generator): Known {
    const { machine } = this;
    const iterator = machine.objectAt(at, "iterator", {
      name: generator?.isAsync ? "AsyncGenerator" : generator ? "Generator" : "Iterator<any>",
      prototype: generator?.prototype ?? this.prototype("Iterator"),
      isIterable: true,
    });
    iterator.elements.add(generator?.isAsync ? machine.settled(values, at) : values);
    for (const method of ["next", "return", "throw"]) {
      const call: Code["call"] = (_, args) => {
        if (method === "next") generator?.sent.add(argument(args, 0));
        else if (method === "return") iterator.elements.add(argument(args, 0));
        else machine.thrown.add(argument(args, 0));
        const step = only(this.object(at, "step"));
        machine.store(step, "value", join(iterator.elements, argumentsFrom(args, 0), UNDEFINED));
        machine.store(step, "done", BOOLEAN);
        return generator?.isAsync ? this.promise(at, step) : step;
      };
      machine.store(only(iterator), method, this.function(at, method, { call }));
      iterator.always(method);
    }
    return only(iterator);
  }

  /** Stores the own properties of `from`, as a spread does. */
  copy(from: Known, into: Known, at: ts.Node): void {
    this.machine.list(from, "copy of its properties", at);
    for (const object of objectsOf(from))
      for (const key of object.names() ?? ([ANY] as const))
        this.machine.store(into, key, this.machine.read(only(object), key, at));
    if (from.types.has("string")) this.machine.store(into, INDEX, STRING);
    if (from.open) this.machine.store(into, ANY, from);
  }

  /** Reads every property as deep as they go. */
  readAll(value: Known, at: ts.Node, seen = new Set<AbstractObject>()): void {
    for (const object of objectsOf(value)) {
      if (seen.has(object)) continue;
      seen.add(object);
      for (const key of object.names() ?? ([ANY] as const))
        this.readAll(this.machine.read(only(object), key, at), at, seen);
    }
  }

  /** `kind` as in `engineProperty`. */
  #value(path: string, kind: string): Known {
    return kind === "object" ? only(this.#object(path)) : only(kind);
  }

  /** The built-in object at `path`, such as `Array.prototype`. */
  #object(path: string): AbstractObject {
    const isFunction = isEngineFunction(path);
    const inheritsCall = path !== "Function.prototype" && (isFunction || path.endsWith("Function.prototype"));
    const above = path === "Object.prototype" ? NONE : this.prototype(inheritsCall ? "Function" : "Object");
    return this.machine.objectAt(path, "built-in", {
      name: isFunction ? "Function" : path === "Array.prototype" ? "any[]" : OBJECT,
      prototype: above,
      code: isFunction ? this.#code(path) : undefined,
      isBuiltIn: true,
      inherent: (name) => this.#property(path, name),
      unspelled: NOTHING_OF_ITS_OWN.test(path)
        ? undefined
        : open("built-in property under a key that is not spelled", this.source),
    });
  }

  #property(path: string, name: string): Known | undefined {
    if (name === SYMBOL) return this.#symbolProperty(path);
    const owner = /^(.*)\.prototype$/.exec(path)?.[1];
    if (owner && name === "constructor") return this.global(owner) ?? open("constructor without a name", this.source);
    const kind = name === "__proto__" ? undefined : engineProperty(path, name);
    if (kind === undefined) return undefined;
    return kind === "get" ? this.#getter(path, name) : this.#value(`${path}.${name}`, kind);
  }

  /** The method that iterates the object, which often has a name too, or something else. */
  #symbolProperty(path: string): Known | undefined {
    const iterate = engineIterator(path);
    if (iterate === undefined) return undefined;
    const method = `${path}.${iterate || SYMBOL}`;
    const other = open("built-in property with a symbol for its name", this.source);
    // Those of a RegExp write into the object.
    const isKnown = this.#rows.has(method) || path === "RegExp.prototype";
    return isKnown ? join(only(this.#object(method)), other) : other;
  }

  /** `size`, `flags`, …: accessors of a prototype. */
  #getter(path: string, name: string): Known {
    if (name === "size") return NUMBER;
    if (path === "RegExp.prototype") return name === "source" || name === "flags" ? STRING : BOOLEAN;
    return open(`built-in property ${name}`, this.source);
  }

  #code(path: string): Code {
    const made = constructorAt(path);
    const call: Code["call"] = (self, args, at) => this.#called(path, { self, args, at, in: this });
    if (!made) return { call, construct: call };
    return {
      call,
      create: (at) => this.#make(path, made, at),
      construct: (self, args, at) => {
        this.#convert(path, NONE, args, at);
        made.fill?.({ self, args, at, in: this });
        return UNDEFINED;
      },
    };
  }

  #make(path: string, { makes, isIterable }: Constructor, at: ts.Node): AbstractObject {
    return this.machine.objectAt(at, "new", { name: makes, prototype: this.prototype(path), isIterable });
  }

  /** A call without `new`. */
  #called(path: string, call: Call): Known {
    const { self, args, at } = call;
    const { global } = CALLED_AS_NEW.exec(path)?.groups ?? {};
    if (global === "Array") {
      // A single number is the length.
      const isLength = args.listed.length === 1 && !args.more;
      const elements = argumentsFrom(args, 0);
      return this.array(at, UNDEFINED, isLength ? keep(elements, (type) => !isNumber(type)) : elements);
    }
    if (global === "Object" && args.listed.length === 0 && !args.more) return only(this.object(at, "new"));
    const made = global && constructorAt(path);
    if (made) {
      this.#convert(path, NONE, args, at);
      const object = only(this.#make(path, made, at));
      made.fill?.({ ...call, self: object });
      // `RegExp(r)` gives `r` itself.
      const given = objectsOf(argument(args, 0)).filter(({ name }) => name === "RegExp");
      return path === "RegExp" ? join(object, only(...given)) : object;
    }
    this.machine.outside.touch(join(self, argumentsFrom(args, 0)));
    this.#convert(path, self, args, at);
    if (path.startsWith("RegExp.prototype.")) this.machine.store(self, "lastIndex", NUMBER);
    return this.#run(path, call);
  }

  #convert(path: string, self: Known, args: Arguments, at: ts.Node): void {
    this.machine.convert(convertedBy(path, self, args), `use by the built-in ${path}`, at);
  }

  /** What the tables say of a function, or anything that can come of its arguments. */
  #result(path: string, call: Call): Known {
    const { self, args, at } = call;
    const { machine } = this;
    const row = this.#rows.get(path);
    const makesAnother = MAKES_ANOTHER.test(path);
    const maker = makesAnother ? this.#maker(path, self, at) : NONE;
    if (row && objectsOf(maker).length === 0) {
      const result = typeof row === "function" ? row(call) : row;
      return makesAnother ? join(result, openPart(self)) : result;
    }
    const made = machine.construct(maker, { listed: [], more: machine.outside.anything }, at);
    const given = join(self, argumentsFrom(args, 0), made);
    machine.outside.handOutLoose(given);
    return open(`result of the built-in ${path}`, at);
  }

  /**
   * Runs a function. A callback can be a built-in too, down to one that calls itself: there, it runs again only
   * where something has changed since its last run.
   */
  #run(path: string, call: Call): Known {
    if (this.#depth === 0) return this.#deeper(() => this.#result(path, call));
    if (!this.#nested.has(path))
      this.#nested.set(path, {
        inputs: this.machine.cell(),
        result: this.machine.cell(),
        growth: -1,
        since: AFTER_THE_FILE,
      });
    const last = this.#nested.get(path)!;
    last.inputs.add(join(call.self, argumentsFrom(call.args, 0)));
    const { growth, clock } = this.machine;
    // Deeper than there are rows, something has changed on the way, and the next round goes on from there.
    const isNew = last.growth !== growth.count || clock.now < last.since;
    if (isNew && this.#depth <= this.#rows.size) {
      last.growth = growth.count;
      last.since = Math.min(last.since, clock.now);
      last.result.add(this.#deeper(() => this.#result(path, call)));
    }
    return last.result;
  }

  #deeper(run: () => Known): Known {
    this.#depth++;
    const result = run();
    this.#depth--;
    return result;
  }

  /** The constructors of the file that `path` makes its result with. */
  #maker(path: string, self: Known, at: ts.Node): Known {
    const maker = path.includes(".prototype.") ? this.machine.read(only(...objectsOf(self)), "constructor", at) : self;
    const own = only(...ownObjects(maker));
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
