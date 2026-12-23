// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) Where the values of a file can go: into properties, and through calls into parameters and results.
// `evaluation.mts` walks the code and reports each value here.
import type ts from "typescript";
import { BuiltIns, type Machine, PROMISE, prototypeOwner } from "./built-ins.mts";
import { Functions } from "./functions.mts";
import {
  isPrimitive,
  join,
  type Known,
  NONE,
  NUMBER,
  objectPart,
  objectsOf,
  only,
  open,
  openPart,
  STRING,
  UNDEFINED,
} from "./known.mts";
import {
  AbstractObject,
  ANY,
  type Arguments,
  argumentsFrom,
  Cell,
  Growth,
  INDEX,
  isIndexName,
  type Key,
  type Shape,
  SYMBOL,
} from "./objects.mts";
import { Outside } from "./outside.mts";

/** Methods that operators and built-ins call without the file spelling it. */
const CALLED_UNSEEN: ReadonlySet<Key> = new Set(["toString", "valueOf", "toJSON", "then", "exec", SYMBOL]);

/** Calls of it run a function that the file does not create. */
const isElsewhere = (callee: Known): boolean => callee.open !== undefined || callee.types.has("Function");

export class ProgramFlow implements Machine {
  readonly growth = new Growth();
  readonly builtIns: BuiltIns;
  readonly functions = new Functions(this);
  readonly outside: Outside;
  readonly thrown = new Cell(this.growth);
  readonly #objects = new Map<ts.Node | string, Map<string, AbstractObject>>();

  constructor(
    private readonly source: ts.SourceFile,
    keysAt: BuiltIns["keysAt"],
  ) {
    this.outside = new Outside(this, source);
    this.builtIns = new BuiltIns(this, source, keysAt);
  }

  cell = (): Cell => new Cell(this.growth);

  objectAt(at: ts.Node | string, role: string, shape: Shape): AbstractObject {
    if (!this.#objects.has(at)) this.#objects.set(at, new Map());
    const roles = this.#objects.get(at)!;
    if (!roles.has(role)) roles.set(role, new AbstractObject(at, shape, this.growth));
    const object = roles.get(role)!;
    if (shape.prototype) object.prototypes.add(objectPart(shape.prototype));
    return object;
  }

  madeAt(at: ts.Node | string, role: string): AbstractObject | undefined {
    return this.#objects.get(at)?.get(role);
  }

  *objects(): Iterable<AbstractObject> {
    for (const roles of this.#objects.values()) yield* roles.values();
  }

  // ── Properties ──────────────────────────────────────────────────────────────────────────────────────────────────

  read(of: Known, key: Key, at: ts.Node, self?: Known): Known {
    return this.#lookUp(of, key, at, UNDEFINED, self);
  }

  elements(of: Known, at: ts.Node): Known {
    return join(this.#lookUp(of, INDEX, at, NONE), ...objectsOf(of).map(({ iterated }) => iterated));
  }

  #lookUp(of: Known, key: Key, at: ts.Node, absent: Known, self?: Known): Known {
    const found = new Cell();
    found.add(openPart(of));
    for (const type of of.types) {
      if (type === "undefined" || type === "null") continue;
      const run = (getter: Known): Known => this.call(getter, self ?? only(type), { listed: [] }, at);
      if (typeof type !== "string") type.read(key, run, found, absent);
      else if (!isPrimitive(type)) found.add(open("property of an object that the file does not create", at));
      else if (type === "string" && key === "length") found.add(NUMBER);
      else if (type === "string" && (key === INDEX || (typeof key === "string" && isIndexName(key))))
        found.add(join(STRING, absent));
      else {
        if (type === "string" && key === ANY) found.add(STRING);
        for (const prototype of objectsOf(this.builtIns.prototype(prototypeOwner(type)!)))
          prototype.read(key, run, found, absent);
      }
    }
    return found;
  }

  store(into: Known, key: Key, value: Known): void {
    if (into.open || CALLED_UNSEEN.has(key)) this.outside.handOut(value);
    for (const object of objectsOf(into)) {
      if (key === "__proto__") object.prototypes.add(objectPart(value));
      else object.store(key, value, (setter) => this.call(setter, only(object), { listed: [value] }, this.source));
      if (CALLED_UNSEEN.has(key)) this.outside.touch(only(object));
      if (object.isBuiltIn) this.outside.handOut(value, this.outside.anything);
    }
  }

  remove(from: Known, key: Key): void {
    for (const object of objectsOf(from)) object.remove(key);
  }

  /** What `for (… of value)` and a spread give; `await` and `yield*` ask more of the iterator. */
  iterate(value: Known, at: ts.Node, by?: "await" | "delegate"): Known {
    // An async generator awaits what `yield*` gets, and another does not.
    const awaited = (step: Known): Known => (by ? join(this.settled(step, at), by === "delegate" ? step : NONE) : step);
    const values = [openPart(value)];
    for (const type of value.types) {
      if (type === "string") values.push(STRING);
      else if (typeof type === "string")
        values.push(isPrimitive(type) ? NONE : open("element of an object that the file does not create", at));
      else {
        const iterable = only(type);
        if (type.isIterable) values.push(awaited(this.elements(iterable, at)));
        const method = this.read(iterable, SYMBOL, at);
        const isOwn = objectsOf(method).some(({ isBuiltIn }) => !isBuiltIn);
        if (type.isIterable && !isOwn) continue;
        const iterator = this.call(method, iterable, { listed: [] }, at);
        const step = awaited(this.call(this.read(iterator, "next", at), iterator, { listed: [] }, at));
        this.outside.touch(join(step, awaited(this.callMethod(iterator, "return", { listed: [] }, at))));
        if (by === "delegate")
          this.outside.touch(awaited(this.callMethod(iterator, "throw", { listed: [this.outside.anything] }, at)));
        values.push(this.read(step, "value", at));
      }
    }
    return join(...values);
  }

  // ── Calls ───────────────────────────────────────────────────────────────────────────────────────────────────────

  call(callee: Known, self: Known, args: Arguments, at: ts.Node): Known {
    const results = objectsOf(callee).map(({ code }) => code?.call(self, args, at) ?? NONE);
    if (isElsewhere(callee)) {
      const unknown = callee.open ? openPart(callee) : open("result of a function that the file does not create", at);
      results.push(unknown, this.callOutside(self, args));
    }
    return join(...results);
  }

  /** Each object that `of` can be runs the method it has itself. */
  callMethod(of: Known, key: Key, args: Arguments, at: ts.Node): Known {
    const results = [...of.types].map((type) => this.call(this.read(only(type), key, at), only(type), args, at));
    if (of.open) results.push(this.call(openPart(of), NONE, args, at));
    return join(...results);
  }

  construct(callee: Known, args: Arguments, at: ts.Node): Known {
    const results = objectsOf(callee).map(({ code }): Known => {
      if (!code?.construct) return NONE;
      const made = code.create ? only(code.create(at)) : NONE;
      return join(made, objectPart(code.construct(made, args, at)));
    });
    if (isElsewhere(callee))
      results.push(open("object that a function outside the file makes", at), this.callOutside(NONE, args));
    return join(...results);
  }

  /** Gives what the called code can hand back. */
  callOutside(self: Known, args: Arguments): Known {
    const given = join(self, argumentsFrom(args, 0));
    this.outside.touch(given);
    this.outside.handOut(given);
    this.thrown.add(open("error from outside the file", this.source));
    return only(...objectsOf(given));
  }

  /** What a `then` of the file hands on. */
  #settledBy(then: Known, self: Known, at: ts.Node): Known {
    const { elements } = this.objectAt(at, "settled", { name: "" });
    const listed = this.builtIns.settlers(at, "then", (value) => elements.add(value));
    this.call(then, self, { listed }, at);
    return then.open ? join(elements, open("awaited value", at)) : elements;
  }

  settled(value: Known, at: ts.Node): Known {
    const values = [...value.types].map((type): Known => {
      if (typeof type === "string") return isPrimitive(type) ? only(type) : open("awaited value", at);
      const then = this.read(only(type), "then", at);
      const isOwn = then.open !== undefined || objectsOf(then).some(({ isBuiltIn }) => !isBuiltIn);
      const held = type.name === PROMISE ? type.elements : NONE;
      return isOwn ? join(held, this.#settledBy(then, only(type), at)) : held === NONE ? only(type) : held;
    });
    return join(openPart(value), ...values);
  }
}
