// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) Where the values of a file can go: into properties, and through calls into parameters and results.
// `evaluation.ts` walks the code and reports each value here.
import type { ts } from "../../../ts-api.js";
import { BuiltIns, type Machine, PROTOTYPE_OWNERS } from "./built-ins.js";
import { isNameOfTheProgram } from "./built-ins/engine.js";
import { PROMISE } from "./built-ins/calls.js";
import { Copies, type Copy, PerCopy, runsWith } from "./copies.js";
import { type Activation, Functions } from "./functions.js";
import { InstanceUses } from "./instance-uses.js";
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
  ownObjects,
  STRING,
  type Type,
  UNDEFINED,
} from "./known.js";
import { Cell, Growth } from "./cell.js";
import {
  AbstractObject,
  ANY,
  type Arguments,
  argumentsFrom,
  INDEX,
  isIndexName,
  type Key,
  type Shape,
  SYMBOL,
} from "./objects.js";
import { Outside } from "./outside.js";
import type { FunctionNode } from "./source-index.js";
import { certainStore, type Time } from "./start-order.js";

/** Methods that operators and built-ins call without the file spelling it. */
const CALLED_UNSEEN: ReadonlySet<Key> = new Set([
  "toString",
  "toLocaleString",
  "valueOf",
  "toJSON",
  "then",
  "exec",
  SYMBOL,
]);

/** Of these, the ones that only run where the program converts an object that has them, which `uses` notes. */
const MAKES_PRIMITIVE = ["toString", "toLocaleString", "valueOf"] as const;

/** Objects that the evaluation of their node creates. An instance has the node of its constructor, which makes many. */
const MADE_BY_ITS_NODE: ReadonlySet<string> = new Set(["function", "prototype", "literal"]);

const CONTAINERS = ["Array", "Map", "Set", "WeakMap", "WeakSet"] as const;

/** What an iteration does besides asking for each value. */
interface Iteration {
  readonly isAwaited?: boolean;
  /** `yield*` hands on what its generator is sent. */
  readonly delegate?: { readonly sent: Known };
}

/** Calls of it run a function that the file does not create. */
const isElsewhere = (callee: Known): boolean => callee.open !== undefined || callee.types.has("Function");

export class ProgramFlow implements Machine {
  readonly growth = new Growth();
  readonly builtIns: BuiltIns;
  readonly functions = new Functions(this);
  readonly outside: Outside;
  readonly thrown = new Cell(this.growth);
  readonly uses = new InstanceUses();
  readonly #cells = new PerCopy<Cell>();
  readonly #objects = new PerCopy<AbstractObject>();
  readonly #copies: Copies;
  /** The copy whose code is walked. */
  copy?: Copy;
  /** The code being walked: the function that runs, none at the top, and the last expression. */
  running?: Activation;
  node: ts.Node;
  #time?: Time;
  /** The call that is being made, where it runs its function once. */
  #site?: ts.Node;

  constructor(
    private readonly source: ts.SourceFile,
    keysAt: BuiltIns["keysAt"],
    /** What the code walked so far gave an expression. */
    readonly valueAt: (node: ts.Expression) => Known,
    /** No other code asks the built-ins for what the file stores in them. */
    readonly isWholeProgram: boolean,
  ) {
    this.#copies = new Copies(source);
    this.node = source;
    this.outside = new Outside(this, source);
    this.builtIns = new BuiltIns(this, source, keysAt);
  }

  cell = (): Cell => new Cell(this.growth);

  cellAt(at: ts.Node, role: string): Cell {
    return this.#cells.get(at, role, this.copy, this.cell);
  }

  objectAt(at: ts.Node | string, role: string, shape: Shape): AbstractObject {
    const copy = typeof at === "string" ? undefined : this.copy;
    const make = (): AbstractObject => {
      const isMadeOnce = typeof at !== "string" && MADE_BY_ITS_NODE.has(role) && runsWith(at) === copy?.fn;
      return new AbstractObject(at, shape, this.growth, this.now, copy, isMadeOnce);
    };
    const object = this.#objects.get(at, role, copy, make);
    if (shape.prototype) object.prototypes.add(objectPart(shape.prototype));
    return object;
  }

  madeAt(at: ts.Node | string, role: string): AbstractObject | undefined {
    return this.#objects.find(at, role, this.copy);
  }

  /** The object of the role that belongs to `other`, as its prototype does to a function. */
  madeWith({ at, copy }: AbstractObject, role: string): AbstractObject | undefined {
    return this.#objects.find(at, role, copy);
  }

  allMadeAt(at: ts.Node, role: string): AbstractObject[] {
    return this.#objects.all(at, role);
  }

  objects(): Iterable<AbstractObject> {
    return this.#objects.values();
  }

  // ── Order ───────────────────────────────────────────────────────────────────────────────────────────────────────

  /** When the code that is walked runs, at the earliest. */
  readonly now = (): Time => {
    if (this.#time) return this.#time;
    const { running, node } = this;
    if (!running) return { node };
    return this.#isOwnCopy(running) ? { node, copy: running.copy } : running.first;
  };

  #isOwnCopy({ copy }: Activation): boolean {
    return copy !== undefined && this.functions.activation(copy.fn) === this.running;
  }

  /** Runs what happens at `time`, whatever code is walked. */
  at<T>(time: Time, run: () => T): T {
    const outer = this.#time;
    this.#time = time;
    const result = run();
    this.#time = outer;
    return result;
  }

  /** Where code outside the file gets the exports: after a whole program has started. */
  exported(value: Known): void {
    this.at(this.isWholeProgram ? "end" : "start", () => this.outside.handOut(value));
  }

  // ── Copies ──────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Runs the code of a function that `around` defines, in a copy of its own where the call allows it. */
  inCopy<T>(fn: FunctionNode, around: Copy | undefined, run: () => T): T {
    const own = this.#site && this.#copies.at(this.#site, this.copy, fn, around);
    return this.within(own ?? around, run);
  }

  within<T>(copy: Copy | undefined, run: () => T): T {
    const outer = this.copy;
    this.copy = copy;
    const result = this.#calledFrom(undefined, run);
    this.copy = outer;
    return result;
  }

  /** The code at `site` runs what it calls once each time. */
  once<T>(site: ts.Node, run: () => T): T {
    return this.#calledFrom(site, run);
  }

  /** What `run` calls may run more often than the code around it. */
  repeated<T>(run: () => T): T {
    return this.#calledFrom(undefined, run);
  }

  #calledFrom<T>(site: ts.Node | undefined, run: () => T): T {
    const outer = this.#site;
    this.#site = site;
    const result = run();
    this.#site = outer;
    return result;
  }

  // ── Properties ──────────────────────────────────────────────────────────────────────────────────────────────────

  read(of: Known, key: Key, at: ts.Node, self?: Known): Known {
    return this.#lookUp(of, key, at, UNDEFINED, self);
  }

  stored(of: Known, key: Key, at: ts.Node): Known {
    return this.#lookUp(of, key, at, NONE);
  }

  elements(of: Known, at: ts.Node): Known {
    return join(this.#lookUp(of, INDEX, at, NONE), ...objectsOf(of).map((object) => object.iterated));
  }

  #lookUp(of: Known, key: Key, at: ts.Node, absent: Known, self?: Known): Known {
    const found = new Cell();
    found.add(openPart(of));
    for (const type of of.types) {
      if (type === "undefined" || type === "null") continue;
      if (key === "__proto__") {
        found.add(this.#above(type, at));
        continue;
      }
      const run = (getter: Known): Known =>
        this.repeated(() => this.call(getter, self ?? only(type), { listed: [] }, at));
      if (typeof type !== "string") type.read(key, run, found, absent);
      else if (!isPrimitive(type)) found.add(open("property of an object that the file does not create", at));
      else if (type === "string" && key === "length") found.add(NUMBER);
      else if (type === "string" && (key === INDEX || (typeof key === "string" && isIndexName(key))))
        found.add(join(STRING, absent));
      else {
        if (type === "string" && key === ANY) found.add(STRING);
        for (const prototype of objectsOf(this.builtIns.prototype(PROTOTYPE_OWNERS[type]!)))
          prototype.read(key, run, found, absent);
      }
    }
    return found;
  }

  #above(type: Type, at: ts.Node): Known {
    if (typeof type !== "string") return join(type.prototypes, only("null"));
    const owner = PROTOTYPE_OWNERS[type];
    return owner ? this.builtIns.prototype(owner) : open("prototype of an object that the file does not create", at);
  }

  /** Whether something can call what is stored under `key` without the file spelling it. */
  #isCalledUnseen(key: Key): boolean {
    return CALLED_UNSEEN.has(key) && !(this.isWholeProgram && MAKES_PRIMITIVE.some((name) => name === key));
  }

  /** The methods that run where the program makes a primitive value of an object. */
  primitiveMethods(): Known {
    const converted = [...this.uses.objects()].map((object) => only(object));
    return join(...converted.flatMap((of) => MAKES_PRIMITIVE.map((key) => this.stored(of, key, this.source))));
  }

  /** `target` is the access that an assignment stores in. */
  store(into: Known, key: Key, value: Known, target?: ts.Node): void {
    if (into.open) this.outside.handOut(value);
    const isCalledUnseen = this.#isCalledUnseen(key);
    if (isCalledUnseen) this.outside.callUnseen(value);
    const isOne = into.types.size === 1 && !into.open;
    const moment = isOne && target ? certainStore(target, this.running?.copy) : undefined;
    for (const object of this.outside.changed(into)) {
      const self = into.types.has(object) ? only(object) : openPart(into);
      if (key === "__proto__") object.prototypes.add(objectPart(value));
      else
        object.store(key, value, (setter) => this.call(setter, self, { listed: [value] }, this.source), {
          target,
          copy: this.copy,
          moment: object.isMadeOnce ? moment : undefined,
        });
      if (isCalledUnseen) this.outside.touch(self);
      if (object.isBuiltIn && !(this.isWholeProgram && isNameOfTheProgram(key)))
        this.outside.handOut(value, this.outside.anything);
    }
  }

  remove(from: Known, key: Key): void {
    for (const object of this.outside.changed(from)) object.remove(key);
  }

  /** What `for (… of value)` and a spread give; `await` and `yield*` ask more of the iterator. */
  iterate(value: Known, at: ts.Node, { isAwaited, delegate }: Iteration = {}): Known {
    this.uses.add(value, "read as a whole");
    // An async generator awaits what `yield*` gets, and another does not.
    const awaited = (step: Known): Known =>
      isAwaited || delegate ? join(this.settled(step, at), delegate ? step : NONE) : step;
    const sent = { listed: delegate ? [delegate.sent] : [] };
    const values = [openPart(value)];
    for (const type of value.types) {
      if (type === "string") values.push(STRING);
      else if (typeof type === "string")
        values.push(isPrimitive(type) ? NONE : open("element of an object that the file does not create", at));
      else {
        const iterable = only(type);
        if (type.isIterable) values.push(awaited(this.elements(iterable, at)));
        const method = this.read(iterable, SYMBOL, at);
        const known = objectsOf(method);
        const isOwn = ownObjects(method).length > 0;
        if (type.isIterable && !isOwn && !delegate) continue;
        // Next to the method that iterates a built-in, the open part stands for other symbols.
        const isBuiltIn = known.length > 0 && !isOwn;
        const iterator = this.call(isBuiltIn ? only(...known) : method, iterable, { listed: [] }, at);
        const step = awaited(this.callMethod(iterator, "next", sent, at));
        this.outside.touch(join(step, awaited(this.callMethod(iterator, "return", { listed: [] }, at))));
        if (delegate)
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
      results.push(unknown);
      this.callOutside(self, args);
    }
    return join(...results);
  }

  /** Each object that `of` can be runs the method it has itself. */
  callMethod(of: Known, key: Key, args: Arguments, at: ts.Node): Known {
    // It may be a method that fills an array or a Map.
    if (key === ANY)
      for (const object of objectsOf(of))
        if (object.isContainer) this.store(only(object), ANY, join(this.outside.anything, argumentsFrom(args, 0)));
    const results = [...of.types].map((type) => this.call(this.read(only(type), key, at), only(type), args, at));
    if (of.open) {
      results.push(this.call(openPart(of), NONE, args, at));
      // It may be an array, a Map or a Set that was handed out.
      for (const owner of CONTAINERS)
        this.call(this.read(this.builtIns.prototype(owner), key, at), openPart(of), args, at);
    }
    return join(...results);
  }

  construct(callee: Known, args: Arguments, at: ts.Node): Known {
    const results = objectsOf(callee).map(({ code }): Known => {
      if (!code?.construct) return NONE;
      const made = code.create ? only(code.create(at)) : NONE;
      return join(made, objectPart(code.construct(made, args, at)));
    });
    if (isElsewhere(callee)) {
      results.push(open("object that a function outside the file makes", at));
      this.callOutside(NONE, args);
    }
    return join(...results);
  }

  callOutside(self: Known, args: Arguments): void {
    this.outside.handOut(join(self, argumentsFrom(args, 0)));
    this.thrown.add(open("error from outside the file", this.source));
  }

  /** What a `then` of the file hands on. */
  #settledBy(then: Known, self: Known, at: ts.Node): Known {
    const elements = this.cellAt(at, "settled");
    const listed = this.builtIns.settlers(at, "then", (value) => elements.add(value));
    this.call(then, self, { listed }, at);
    return then.open ? join(elements, open("awaited value", at)) : elements;
  }

  settled(value: Known, at: ts.Node): Known {
    this.uses.add(value, "awaited");
    const values = [...value.types].map((type): Known => {
      if (typeof type === "string") return isPrimitive(type) ? only(type) : open("awaited value", at);
      const then = this.read(only(type), "then", at);
      const isOwn = then.open !== undefined || ownObjects(then).length > 0;
      const held = type.name === PROMISE ? type.elements : NONE;
      return isOwn ? join(held, this.#settledBy(then, only(type), at)) : held === NONE ? only(type) : held;
    });
    return join(openPart(value), ...values);
  }
}
