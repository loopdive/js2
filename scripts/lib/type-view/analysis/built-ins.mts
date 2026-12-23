// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) The objects and functions of the language. Which properties they have is read off the running engine; what a
// call gives is in `built-in-results.mts`.
import type ts from "typescript";
import {
  BOOLEAN,
  isPrimitive,
  join,
  type Known,
  NONE,
  NUMBER,
  OBJECT,
  objectsOf,
  only,
  open,
  STRING,
  UNDEFINED,
} from "./known.mts";
import {
  type AbstractObject,
  ANY,
  argument,
  type Arguments,
  argumentsFrom,
  type Cell,
  type Code,
  type Growth,
  type Key,
  type Shape,
  SYMBOL,
} from "./objects.mts";
import type { Outside } from "./outside.mts";
import { CONSTRUCTORS } from "./built-in-constructors.mts";
import { type Call, RESULTS, type Row, ROWS } from "./built-in-results.mts";

export const PROMISE = "Promise<any>";

/** What the tables ask of the analysis. */
export interface Machine {
  readonly growth: Growth;
  cell(): Cell;
  /** The object that `at` creates; one place can create several, told apart by `role`. */
  objectAt(at: ts.Node | string, role: string, shape: Shape): AbstractObject;
  call(callee: Known, self: Known, args: Arguments, at: ts.Node): Known;
  construct(callee: Known, args: Arguments, at: ts.Node): Known;
  /** `self` is what a getter runs on, where it is not the object itself. */
  read(of: Known, key: Key, at: ts.Node, self?: Known): Known;
  store(into: Known, key: Key, value: Known): void;
  iterate(value: Known, at: ts.Node): Known;
  /** What an array, or an object like one, holds under its indexes. */
  elements(of: Known, at: ts.Node): Known;
  /** What `await` gives. */
  settled(value: Known, at: ts.Node): Known;
  /** Everything that a `throw` or a rejection hands on. */
  readonly thrown: { add(value: Known): void } & Known;
  readonly outside: Pick<Outside, "anything" | "touch" | "giveToBuiltIn">;
}

/** Functions whose result is made by the constructor they are called on, or by that of the object. */
const MAKES_ANOTHER =
  /^Array\.(from|of)$|^Array\.prototype\.(concat|filter|flat|flatMap|map|slice|splice)$|^Promise\.(?!prototype\.catch)/;

/** The built-ins whose `new` gives an object that is told apart by the tables. */
const CONTAINERS: Record<string, string> = {
  Map: "Map<any, any>",
  Set: "Set<any>",
  WeakMap: "WeakMap<any, any>",
  WeakSet: "WeakSet<any>",
  Date: "Date",
  RegExp: "RegExp",
  Promise: PROMISE,
  String: "String",
  Number: "Number",
  Boolean: "Boolean",
};

/** Constructors that no global name holds. */
const UNNAMED: Record<string, { readonly prototype: object }> = Object.fromEntries(
  [function* () {}, async () => {}, async function* () {}].map((fn) => [fn.constructor.name, fn.constructor]),
) as Record<string, { readonly prototype: object }>;

const GLOBAL_OBJECT: ReadonlySet<string> = new Set(["globalThis", "global", "window", "self"]);

export class BuiltIns {
  #depth = 0;
  /** What built-ins that other built-ins call have run on, and how much was known then. */
  readonly #nested = new Map<string, { readonly inputs: Cell; readonly result: Cell; growth: number }>();
  readonly #rows = new Map<string, Row>(Object.entries(ROWS));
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
    return name in globalThis ? this.#value(name, (globalThis as Record<string, unknown>)[name]) : undefined;
  }

  readonly prototype = (owner: string): Known => {
    const { prototype } = UNNAMED[owner] ?? (globalThis as unknown as Record<string, { prototype: object }>)[owner]!;
    return only(this.#object(`${owner}.prototype`, prototype));
  };

  /** A function that the language makes. */
  function(at: ts.Node, role: string, code: Code): Known {
    return only(this.machine.objectAt(at, role, { name: "Function", prototype: this.prototype("Function"), code }));
  }

  array(at: ts.Node, ...elements: Known[]): Known {
    const array = this.machine.objectAt(at, "array", {
      name: "any[]",
      prototype: this.prototype("Array"),
      isIterable: true,
    });
    for (const each of elements) array.elements.add(each);
    return only(array);
  }

  /** An error that the engine throws by itself. */
  error(at: ts.Node): Known {
    return this.machine.call(this.global("Error")!, UNDEFINED, { listed: [] }, at);
  }

  match(at: ts.Node): Known {
    const match = this.array(at, only("string", "undefined"));
    this.machine.store(match, "index", only("number", "undefined"));
    this.machine.store(match, "input", only("string", "undefined"));
    for (const name of ["groups", "indices"]) this.machine.store(match, name, open(`${name} of a match`, at));
    return match;
  }

  /** An iterator over `values`. That of a generator hands `sent` what `next` is called with. */
  iterator(at: ts.Node, values: Known, generator?: { readonly sent: Cell; readonly isAsync: boolean }): Known {
    const { machine } = this;
    const iterator = machine.objectAt(at, "iterator", {
      name: generator?.isAsync ? "AsyncGenerator" : generator ? "Generator" : "Iterator<any>",
      prototype: this.prototype("Object"),
      isIterable: true,
    });
    iterator.elements.add(generator?.isAsync ? machine.settled(values, at) : values);
    for (const method of ["next", "return", "throw"]) {
      const call: Code["call"] = (_, args) => {
        if (method === "next") generator?.sent.add(argument(args, 0));
        else if (method === "return") iterator.elements.add(argument(args, 0));
        else machine.thrown.add(argument(args, 0));
        const step = only(machine.objectAt(at, "step", { name: OBJECT, prototype: this.prototype("Object") }));
        machine.store(step, "value", join(iterator.elements, argumentsFrom(args, 0), UNDEFINED));
        machine.store(step, "done", BOOLEAN);
        return generator?.isAsync ? this.promise(at, step) : step;
      };
      machine.store(only(iterator), method, this.function(at, method, { call }));
      iterator.always(method);
    }
    return only(iterator);
  }

  copy(from: Known, into: Known, at: ts.Node): void {
    for (const object of objectsOf(from))
      for (const key of object.names() ?? ([ANY] as const))
        this.machine.store(into, key, this.machine.read(only(object), key, at));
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

  #value(path: string, value: unknown): Known {
    if (value === null) return only("null");
    if (typeof value === "function" || typeof value === "object") return only(this.#object(path, value));
    return only(typeof value);
  }

  /** The built-in object at `path`, such as `Array.prototype`. */
  #object(path: string, value: object): AbstractObject {
    const isFunction = typeof value === "function";
    const isPrototype = path.endsWith(".prototype");
    const isUnnamed = isPrototype && path.slice(0, -".prototype".length) in UNNAMED;
    const above = isFunction || isUnnamed ? "Function" : path === "Object.prototype" ? undefined : "Object";
    return this.machine.objectAt(path, "built-in", {
      name: isFunction ? "Function" : Array.isArray(value) ? "any[]" : OBJECT,
      prototype:
        above === undefined ? NONE : path === `${above}.prototype` ? this.prototype("Object") : this.prototype(above),
      code: isFunction ? this.#code(path) : undefined,
      isBuiltIn: true,
      inherent: (name) => {
        if (name === SYMBOL) {
          const isPlain = Object.getOwnPropertySymbols(value).length === 0;
          return isPlain ? undefined : open("built-in property with a symbol for its name", this.source);
        }
        const property = name === "__proto__" ? undefined : Object.getOwnPropertyDescriptor(value, name);
        if (!property) return undefined;
        if (isPrototype && name === "constructor")
          return this.global(path.slice(0, -".prototype".length)) ?? open("constructor without a name", this.source);
        return "value" in property ? this.#value(`${path}.${name}`, property.value) : this.#getter(path, name);
      },
    });
  }

  /** `size`, `flags`, …: accessors of a prototype. */
  #getter(path: string, name: string): Known {
    if (name === "size") return NUMBER;
    if (path === "RegExp.prototype") return name === "source" || name === "flags" ? STRING : BOOLEAN;
    return { types: new Set(), open: { reason: `built-in property ${name}`, at: this.source } };
  }

  #code(path: string): Code {
    const { machine } = this;
    const isError = /^\w*Error$/.test(path);
    const row = this.#rows.get(path);
    const makes = isError ? path : CONTAINERS[path];
    const make = (at: ts.Node): AbstractObject =>
      machine.objectAt(at, "new", { name: makes!, prototype: this.prototype(path), isIterable: path === "Set" });
    const initialize = CONSTRUCTORS[isError ? "Error" : path];
    const construct: Code["construct"] = (self, args, at) => {
      initialize?.({ self, args, at, in: this });
      return UNDEFINED;
    };
    const apply = (call: Call): Known => {
      const { self, args, at } = call;
      const maker = MAKES_ANOTHER.test(path) ? this.#maker(path, self, at) : NONE;
      if (row && objectsOf(maker).length === 0) return typeof row === "function" ? row(call) : row;
      const given = join(self, argumentsFrom(args, 0));
      const made = machine.construct(maker, { listed: [], more: machine.outside.anything }, at);
      machine.outside.giveToBuiltIn(join(given, made));
      return join(open(`result of the built-in ${path}`, at), only(...objectsOf(join(given, made))));
    };
    const run: Code["call"] = (self, args, at) => {
      if (path === "Array") return this.array(at, UNDEFINED, argumentsFrom(args, 0));
      if (isError || path === "RegExp") {
        const made = only(make(at));
        construct(made, args, at);
        // `RegExp(r)` gives `r` itself.
        const given = objectsOf(argument(args, 0)).filter(({ name }) => name === "RegExp");
        return path === "RegExp" ? join(made, only(...given)) : made;
      }
      if (path === "Object" && args.listed.length === 0 && !args.more)
        return only(machine.objectAt(at, "new", { name: OBJECT, prototype: this.prototype("Object") }));
      machine.outside.touch(join(self, argumentsFrom(args, 0)));
      return this.#run(path, { self, args, at, in: this }, apply);
    };
    if (makes) return { call: run, create: make, construct };
    return { call: run, construct: run };
  }

  /**
   * Runs `row`. A callback can be a built-in too, down to one that calls itself: there, it runs again only
   * where something has changed since its last run.
   */
  #run(path: string, call: Call, row: (call: Call) => Known): Known {
    if (this.#depth === 0) return this.#deeper(() => row(call));
    if (!this.#nested.has(path))
      this.#nested.set(path, { inputs: this.machine.cell(), result: this.machine.cell(), growth: -1 });
    const last = this.#nested.get(path)!;
    last.inputs.add(join(call.self, argumentsFrom(call.args, 0)));
    const { growth } = this.machine;
    // Deeper than there are rows, something has changed on the way, and the next round goes on from there.
    if (last.growth !== growth.count && this.#depth <= this.#rows.size) {
      last.growth = growth.count;
      last.result.add(this.#deeper(() => row(call)));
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
    const own = only(...objectsOf(maker).filter(({ isBuiltIn }) => !isBuiltIn));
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

/** The prototype whose properties a primitive has. */
export function prototypeOwner(type: string): string | undefined {
  switch (type) {
    case "string":
      return "String";
    case "number":
      return "Number";
    case "boolean":
      return "Boolean";
    case "bigint":
      return "BigInt";
    case "symbol":
      return "Symbol";
    default:
      return isPrimitive(type) ? undefined : "";
  }
}
