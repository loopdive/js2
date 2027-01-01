// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) Where the values of a file can go: into properties, and through calls into parameters and results.
// `evaluation.ts` walks the code and reports each value here.
import type ts from "typescript";
import { ts as api } from "../../../ts-api.js";
import { isStrictContext } from "../../../shared/is-strict-function.js";
import type { AnalysisWork } from "./analysis-work.js";
import { BuiltIns, isGlobalObject } from "./built-ins.js";
import type { Audit } from "./audit.js";
import type { CallLimit } from "./call-limit.js";
import type { Machine } from "./machine.js";
import { isAlwaysRunBy, isDoneAtTop, type StartUpRun, statementOf } from "./start-up.js";
import type { ProgramModules } from "./program-modules.js";
import { PROMISE } from "./built-ins/calls.js";
import { Clock } from "./clock.js";
import { Contexts } from "./contexts.js";
import { CONVERSIONS, Conversions, NUMBERS } from "./conversions.js";
import { Growth } from "./facts.js";
import { Functions, HEIR } from "./functions.js";
import { LeadingKeys } from "./leading-keys.js";
import {
  From,
  isNullish,
  isNothing,
  isPrimitive,
  isText,
  join,
  keep,
  type Known,
  NONE,
  NUMBER,
  INT32,
  objectPart,
  objectsOf,
  only,
  open,
  openPart,
  ownObjects,
  prototypeOwner,
  STRING,
  type Type,
  UNDEFINED,
  withoutTexts,
  Reason,
} from "./known.js";
import {
  AbstractObject,
  ANY,
  type Arguments,
  argumentsFrom,
  Cell,
  INDEX,
  isIndex,
  isIndexName,
  isPrivate,
  type Key,
  meansOnlyElements,
  type Accessor,
  type Run,
  type Shape,
  SYMBOL,
  UNSPELLED,
} from "./objects.js";
import { Outside } from "./outside.js";

/** Methods that operators and built-ins call without the file spelling it. */
const CALLED_UNSEEN: ReadonlySet<Key> = new Set([...CONVERSIONS, "toJSON", "then", "exec", SYMBOL]);

/** Objects that the code itself creates, and not each call of what it creates. */
const MADE_ONCE: ReadonlySet<string> = new Set(["function", "prototype", "literal", HEIR]);

/** Objects that a built-in function makes, once where the code calls only that one. */
const MADE_BY: ReadonlyMap<string, string> = new Map([
  ["created", "Object.create"],
  ["new", "Object"],
]);

const CONTAINERS = ["Array", "Map", "Set", "WeakMap", "WeakSet"] as const;

/** What an iteration does besides asking for each value. */
interface Iteration {
  readonly isAwaited?: boolean;
  /** `yield*` hands on what its generator is sent. */
  readonly delegate?: { readonly sent: Known };
}

/** Calls of it run a function that the file does not create. */
const isElsewhere = (callee: Known): boolean => callee.open !== undefined || callee.types.has("Function");

/**
 * Whether the file has given `list`, or what it inherits from, an iterator of its own; `found` is what it iterates with.
 * A value that the file stores on the prototype of a built-in is not listed next to the open part.
 */
const hasOwnIterator = (list: AbstractObject, found: Known): boolean =>
  ownObjects(found).length > 0 || objectsOf(list.added(SYMBOL)).length > 0;

export class ProgramFlow implements Machine {
  readonly growth = new Growth();
  readonly builtIns: BuiltIns;
  readonly contexts = new Contexts(this.growth);
  readonly clock: Clock;
  readonly functions = new Functions(this);
  readonly outside: Outside;
  /** The code that is walked. */
  at: ts.Node;
  readonly thrown = new Cell(this.growth);
  /** (#9383) What the language itself reads properties of, or gives some: no expression of the program shows that. */
  readonly takenApart = new Cell(this.growth);
  /** (#9974) Counts for a report. */
  work?: AnalysisWork;
  readonly conversions: Conversions;
  /** (#9433) The iterators that the file creates and what their methods give: an iteration reads both by itself. */
  readonly iterators = new Cell(this.growth);
  /** (#9611) The objects with a `then` of the file that a promise gets: settling it looks the method up by itself. */
  readonly thenables = new Cell(this.growth);
  readonly collectionKeys = new Cell(this.growth);
  readonly #runningThen: { elements: Cell; object: AbstractObject }[] = [];
  readonly leadingKeys: LeadingKeys;
  readonly #cells = new Map<object, Map<string, Cell>>();
  readonly #objects = new Map<object | string, Map<string, AbstractObject>>();

  constructor(
    private readonly source: ts.SourceFile,
    private readonly modules: ProgramModules,
    /** What the walked code gave an expression. */
    readonly valueAt: (node: ts.Expression) => Known,
    keysAt: BuiltIns["keysAt"],
    refine: (node: ts.Node, value: Known) => Known,
    /** (#10771) Whether the code runs once at most. */
    readonly isCodeRunOnce: (code: ts.Node) => boolean,
    private readonly isScript: boolean,
    /** (#9591) An access in the program's own code finds no built-in under a key that it does not spell (#9190). An audit asks itself. */
    private readonly guardsKeys: boolean,
    readonly limit: CallLimit,
    readonly audit?: Audit,
  ) {
    this.clock = new Clock(modules.sources, modules.isUnordered);
    const texts = audit ? audit.followedTexts : "types";
    this.leadingKeys = new LeadingKeys(this.growth, limit, texts, guardsKeys);
    this.conversions = new Conversions(this, modules.sources);
    this.at = source;
    this.outside = new Outside(this, source, refine);
    this.builtIns = new BuiltIns(this, source, keysAt);
  }

  isStrict = (code: ts.Node): boolean =>
    isStrictContext(code, !this.isScript && !this.modules.sloppy?.has(code.getSourceFile()));

  cell = (): Cell => new Cell(this.growth);

  /** (#10751) What the computed reads of instances find beside their properties, whichever call of the code runs them. */
  readonly #methodsAt = new Map<ts.Node, Cell>();

  cellAt(at: ts.Node, role: string): Cell {
    const site = this.contexts.copy(at, at);
    if (!this.#cells.has(site)) this.#cells.set(site, new Map());
    const roles = this.#cells.get(site)!;
    if (!roles.has(role)) roles.set(role, this.cell());
    return roles.get(role)!;
  }

  objectAt(at: ts.Node | string, role: string, shape: Shape): AbstractObject {
    const site = this.#site(at);
    const context = typeof at === "string" ? undefined : this.contexts.at(at);
    if (!this.#objects.has(site)) this.#objects.set(site, new Map());
    const roles = this.#objects.get(site)!;
    if (!roles.has(role))
      roles.set(role, new AbstractObject({ at, site, context, isOnlyOne: this.#onlyOne(at, role) }, shape, this));
    const object = roles.get(role)!;
    object.born = Math.min(object.born, this.clock.now);
    if (shape.prototype) object.inherit(shape.prototype);
    return object;
  }

  madeAt(at: ts.Node | string, role: string): AbstractObject | undefined {
    return this.#objects.get(this.#site(at))?.get(role);
  }

  /** What was made together with `object`, such as the prototype of a function. */
  madeWith({ origin }: AbstractObject, role: string): AbstractObject | undefined {
    return this.#objects.get(origin.site)?.get(role);
  }

  /** Whether the object is an instance or that of a literal; `sealed-layouts.ts` says which of them qualify for a struct. */
  canBeSealed(object: AbstractObject): boolean {
    return ["instance", "literal"].some((role) => this.madeWith(object, role) === object);
  }

  /** What calls a function can still grow, so the answer is found when it is asked for. */
  #onlyOne(at: ts.Node | string, role: string): () => boolean {
    if (typeof at === "string") return () => true;
    const maker = MADE_BY.get(role);
    if (!maker && !MADE_ONCE.has(role)) return () => false;
    const { contexts, functions } = this;
    const { current } = contexts;
    const isMadeAtOnce = (): boolean => !maker || functions.isOnlyCallee(at, maker);
    return () => isMadeAtOnce() && contexts.within(current, () => this.isOnlyOne(at));
  }

  /** Whether `node` gets here once in the program: what it creates or binds is one. */
  isOnlyOne(node: ts.Node): boolean {
    return this.contexts.isOnlyOne(node, { isRunOnce: this.functions.isRunOnce, isCodeRunOnce: this.isCodeRunOnce });
  }

  #site(at: ts.Node | string): object | string {
    return typeof at === "string" ? at : this.contexts.copy(at, at);
  }

  *objects(): Iterable<AbstractObject> {
    for (const roles of this.#objects.values()) yield* roles.values();
  }

  /** Whether a key that the file does not spell in the access can be `__proto__`. */
  #canBePrototype(key: Key): boolean {
    if (key !== ANY) return false;
    return this.leadingKeys.areFollowed ? this.leadingKeys.canBe("__proto__") : this.audit!.canLeadAway(key);
  }

  /** Whether an object can have a property `__proto__` of its own, got under a key that the file does not spell. */
  #canBeOwn(): boolean {
    return this.guardsKeys || this.#canBePrototype(ANY);
  }

  /** A function of the language, or code outside, uses the key. */
  #noteUnguarded(key: Key): void {
    if (key === ANY) this.leadingKeys.useUnguarded();
  }

  /** The key of a property that an object gets itself: there `__proto__` is a name like any other. */
  ownKey(key: Key): Key {
    if (key !== "__proto__") return key;
    this.leadingKeys.give(key, "all");
    return ANY;
  }

  // ── Properties ──────────────────────────────────────────────────────────────────────────────────────────────────

  read(of: Known, key: Key, at: ts.Node, self?: Known): Known {
    this.#noteUnguarded(key);
    return this.accessed(of, key, at, self);
  }

  /** What an access in the program's own code finds. */
  accessed(of: Known, key: Key, at: ts.Node, self?: Known): Known {
    return this.#lookUp(of, key, at, UNDEFINED, self);
  }

  stored(of: Known, key: Key, at: ts.Node, self?: Known): Known {
    this.#noteUnguarded(key);
    return this.#lookUp(of, key, at, NONE, self);
  }

  owned(of: Known, key: Key, at: ts.Node): Known {
    const { types, open } = keep(of, (type) => typeof type === "string");
    const own = (object: AbstractObject): Known =>
      this.#lookUp(only(object), key, at, UNDEFINED, undefined, object.inherited());
    return join(this.read({ types, open }, key, at), UNDEFINED, ...objectsOf(of).map(own));
  }

  elements(of: Known, at: ts.Node): Known {
    return join(this.#lookUp(of, INDEX, at, NONE), ...objectsOf(of).map((object) => object.iterated));
  }

  spread(list: Known, at: ts.Node): Arguments {
    const more = this.elements(list, at);
    const [passed, ...others] = objectsOf(list);
    const { shortest } = passed ?? {};
    if (shortest === undefined || others.length > 0 || list.open) return { listed: [], more };
    const names = passed!.names();
    if (!names) return { listed: [], more };
    const length = Math.max(0, ...names.filter(isIndexName).map((name) => Number(name) + 1));
    const listed = Array.from({ length }, (_, index) =>
      join(this.stored(list, String(index), at), passed!.iterated, index < shortest ? NONE : UNDEFINED),
    );
    return { listed };
  }

  /** Only the synthetic traversal of exposed objects can have accounted for a prototype already. */
  readExposed(object: AbstractObject, key: Key, accounted: readonly AbstractObject[]): Known {
    return this.#lookUp(only(object), key, this.source, UNDEFINED, undefined, accounted);
  }

  #lookUp(of: Known, key: Key, at: ts.Node, absent: Known, self?: Known, accounted?: readonly AbstractObject[]): Known {
    // A built-in can still be iterating receivers after a getter has spent the remaining calls.
    if (this.limit.left <= 0) return NONE;
    const found = new Cell();
    const runOn =
      (receiver: Known): Run =>
      (getter) =>
        this.#runAccessor(getter, self ?? receiver, { listed: [] }, at);
    if (!isPrivate(key)) {
      this.audit?.reading(self ?? of, key, at);
      found.add(this.audit?.propertyOf(of, key) ?? openPart(of));
      if (of.open && this.audit) found.add(this.outside.sharedUnder(key));
      if (of.open && this.audit?.tracksObjects)
        for (const object of objectsOf(this.outside.anyObject)) object.read(key, () => NONE, found, NONE);
    }
    for (const each of this.#behindOpen(of, key)) each.read(key, runOn(openPart(of)), found, NONE);
    if (typeof key !== "string" || isIndexName(key)) this.leadingKeys.lose(of);
    for (const type of withoutTexts(of).types) {
      if (type === "undefined" || type === "null") continue;
      if (typeof type !== "string" && this.audit?.isMeant(type, key) === false) continue;
      if (key === "__proto__") {
        found.add(this.#above(type, at));
        if (typeof type !== "string" && !type.names()) found.add(open(UNSPELLED.read, at));
        if (typeof type !== "string" && this.#canBeOwn()) type.read(ANY, runOn(only(type)), found, absent);
        continue;
      }
      if (typeof type !== "string" && typeof key !== "string") {
        if (api.isElementAccessExpression(at)) found.add(this.#readUnder(type, key, at));
        else type.list(UNSPELLED.read, at);
      }
      if (this.#canBePrototype(key)) found.add(this.#aboveUnspelled(type, at));
      if (typeof type !== "string" && this.audit?.listsReach)
        for (const holder of type.chain()) if (holder.isBuiltIn) this.audit.readBuiltIn(holder, key, at);
      if (key === ANY && this.audit?.tracksObjects) found.add(this.#underSymbols(type, at));
      const run = runOn(only(type));
      if (typeof type !== "string") type.read(key, run, found, absent, accounted && new Set(accounted));
      else if (!isPrimitive(type)) found.add(open("property of an object that the file does not create", at));
      else if (type === "string" && key === "length") found.add(INT32);
      else if (type === "string" && (key === INDEX || (typeof key === "string" && isIndexName(key))))
        found.add(join(STRING, absent));
      else {
        if (type === "string" && typeof key !== "string") found.add(STRING);
        for (const prototype of objectsOf(this.builtIns.prototype(prototypeOwner(type)!)))
          prototype.read(key, run, found, absent);
      }
    }
    return found;
  }

  /**
   * (#10751) The access `at` computes a key of `object`. `BuiltIns` takes an unknown key to mean no method of
   * `Object.prototype`. But an instance can keep its struct where arrays reach the access too, and those methods cannot
   * run on one: so there, what the access finds can be such a method.
   */
  #readUnder(object: AbstractObject, key: Key, at: ts.ElementAccessExpression): Known {
    object.readUnder(key);
    if (this.audit || meansOnlyElements(key)) return NONE;
    if (!this.#methodsAt.has(at)) this.#methodsAt.set(at, this.cell());
    const methods = this.#methodsAt.get(at)!;
    if (object.isIterable) methods.add(this.builtIns.anyFunction("Object.prototype"));
    return this.canBeSealed(object) ? methods : NONE;
  }

  /**
   * Where the file may have stored what an open value has. (#10194) Under a private name, that is all there is; and
   * what it stored there in an open value, each other object can have.
   * (#9417) Else, an open value inherits from `Object.prototype`, which the file may have changed. An audit reports
   * that itself.
   */
  #behindOpen({ open: isOpen }: Known, key: Key): AbstractObject[] {
    if (isPrivate(key)) return isOpen ? [this.outside.privateNames] : objectsOf(this.outside.anyObject);
    return isOpen && !this.audit ? objectsOf(this.builtIns.prototype("Object")) : [];
  }

  /** What the program has stored in an object under symbols, which a key that is not spelled can be too. */
  #underSymbols(type: Type, at: ts.Node): Known {
    const own = ownObjects(only(type)).flatMap((object) => [...object.chain()].filter(({ isBuiltIn }) => !isBuiltIn));
    const stored = own.flatMap((object) => [...object.entries()].filter(([key]) => key === SYMBOL));
    const read = own.map((object) => this.call(object.accessors("get"), only(type), { listed: [] }, at));
    return join(...stored.map(([, value]) => value), ...read);
  }

  #above(type: Type, at: ts.Node): Known {
    if (typeof type !== "string") return join(type.prototypes, only("null"));
    const owner = prototypeOwner(type);
    return owner ? this.builtIns.prototype(owner) : open("prototype of an object that the file does not create", at);
  }

  /** (#9698) Whether reading `name` of the value, where that does not throw, can run a getter of the file. */
  runsGetter(value: Known, name: string, at: ts.Node): boolean {
    const present = [...value.types].filter((type) => !isNullish(type));
    const holders = present.map((type) => (typeof type === "string" ? this.#above(type, at) : only(type)));
    return (
      value.open !== undefined ||
      holders.some((each) => each.open !== undefined || objectsOf(each).some((holder) => holder.runsCode(name)))
    );
  }

  /**
   * (#10215) The same for a key that only may be `__proto__`. A prototype of the language counts as anything here:
   * following an unknown key from one to the next leads to all of them, with every value that passes there. An audit
   * asks which of them the file reaches.
   */
  #aboveUnspelled(type: Type, at: ts.Node): Known {
    const above = this.#above(type, at);
    if (this.audit) return above;
    const followed = keep(above, (each) => typeof each === "string" || !each.isBuiltIn);
    return followed.types.size === above.types.size ? above : join(followed, open(UNSPELLED.read, at));
  }

  /** What `Object.getPrototypeOf` gives. */
  above(of: Known, at: ts.Node): Known {
    return join(
      this.audit?.propertyOf(of, "__proto__") ?? openPart(of),
      ...[...of.types].filter((type) => !isNullish(type)).map((type) => this.#above(type, at)),
    );
  }

  #keepUnknown(value: Known): void {
    this.outside.handOut(value);
    this.audit?.giving(value, this.at);
  }

  /** `access`: the target, where the file's own code assigns to one. */
  store(into: Known, key: Key, value: Known, access?: ts.Node): void {
    if (typeof key === "string") for (const object of objectsOf(into)) object.defineOnce(key, "several");
    if (!access) this.#noteUnguarded(key);
    const runOn = (self: Known) => (setter: Known) => this.#runAccessor(setter, self, { listed: [value] }, this.source);
    this.#put(into, key, value, runOn, access);
    // Where it is a property like any other, a guarded read finds it under a key that the file does not spell.
    if (key === "__proto__" && this.guardsKeys) this.define(into, ANY, value);
  }

  /** The same for a property that code or the language creates, which runs no setter. */
  define(into: Known, key: Key, value: Known): void {
    this.#put(into, key, value);
  }

  #put(into: Known, key: Key, value: Known, runOn?: (self: Known) => Run, access?: ts.Node): void {
    if (into.open && !isPrivate(key)) this.#keepUnknown(value);
    if (CALLED_UNSEEN.has(key)) this.outside.callUnseen(value, key);
    if (NUMBERS.has(key)) this.conversions.add(value);
    if (into.open && runOn) for (const each of this.#behindOpen(into, key)) each.runSetters(key, runOn(openPart(into)));
    if (isPrivate(key)) this.outside.privateNames.store(key, value);
    for (const object of this.outside.changed(into, key)) {
      if (typeof key !== "string" || key === "__proto__")
        object.list(UNSPELLED.store, access ?? this.source, access && key);
      const self = into.types.has(object) ? only(object) : into.open ? openPart(into) : into;
      // An object without a prototype takes `__proto__` for any other key.
      const isPrototype =
        key === "__proto__" || (this.#canBePrototype(key) && !object.isBuiltIn && object.hasSetPrototype);
      if (isPrototype) object.addPrototype(value);
      if (isIndex(key) && object.isTypedArray) this.conversions.addOperands(value);
      if (key !== "__proto__") object.store(key, value, runOn?.(self), access);
      else if (runOn && this.#canBeOwn()) object.runSetters(ANY, runOn(self));
      // Unknown code that the language calls there can use any name.
      if (key !== ANY && CALLED_UNSEEN.has(key))
        if (value.open) this.outside.touch(self);
        else this.outside.callByLanguage(self);
      this.keptIn(object, value);
      if (isGlobalObject(object)) this.outside.handOut(value);
      else if (object.isBuiltIn && this.outside.mayRead(object, key)) this.outside.handOutLoose(value);
    }
  }

  /**
   * (#10215) `object` holds the value from now on. `#aboveUnspelled` does not follow a key to the objects of the
   * language, so what they hold may run anywhere.
   */
  keptIn(object: AbstractObject, value: Known): void {
    if (object.isBuiltIn && !this.audit && this.#canBePrototype(ANY)) this.outside.handOutLoose(value);
  }

  /** The objects get an accessor. */
  defineAccessor(into: Known, key: Key, accessor: Accessor, fn: Known, at: ts.Node): void {
    if (accessor === "get") this.builtIns.noteGetter(key, fn);
    const places = this.outside.changed(into, key);
    if (isPrivate(key)) places.push(this.outside.privateNames);
    for (const object of places) object.define(accessor, key, fn, at);
    // The language itself reads the properties of its own objects.
    if (into.open || objectsOf(into).some(({ isBuiltIn }) => isBuiltIn)) this.outside.handOutLoose(fn);
    if (into.open) this.audit?.giving(fn, at);
  }

  /**
   * Whether the start-up code evaluates `node` for certain and once, as all that a statement does. "elsewhere": `node` is
   * not in such code, or only part of what a statement there does.
   */
  runByStartUp(node: ts.Node): StartUpRun {
    if (isDoneAtTop(node)) return "certain";
    const statement = statementOf(node);
    if (!statement) return "elsewhere";
    const context = this.contexts.at(node);
    if (!context?.statement || !isAlwaysRunBy(context.fn, statement)) return "elsewhere";
    const isCertain =
      statementOf(context.call)?.parent === context.statement.parent && this.functions.isRunOnce(context);
    return isCertain ? "certain" : "uncertain";
  }

  /** `at` uses the properties of the objects in another way than one by one. */
  list(values: Known, reason: string, at: ts.Node): void {
    for (const object of ownObjects(values)) object.list(reason, at);
  }

  /** A built-in gets the objects, and may use all that they hold. */
  convert(values: Known, reason: string, at: ts.Node, builtIn?: string): void {
    this.list(values, reason, at);
    this.conversions.add(values, builtIn);
  }

  print(values: Known): void {
    this.conversions.addPrinted(values);
  }

  remove(from: Known, key: Key): void {
    this.list(from, "property that is deleted", this.source);
    for (const object of this.outside.changed(from, key)) object.remove(key);
  }

  /** What `for (… of value)` and a spread give; `await` and `yield*` ask more of the iterator. */
  iterate(value: Known, at: ts.Node, { isAwaited, delegate }: Iteration = {}): Known {
    // An async generator awaits what `yield*` gets, and another does not.
    const awaited = (step: Known): Known =>
      isAwaited || delegate ? join(this.settled(step, at), delegate ? step : NONE) : step;
    const sent = { listed: delegate ? [delegate.sent] : [] };
    const { audit, outside } = this;
    const values = [openPart(value)];
    audit?.iterating(value, at);
    if (audit && value.open) values.push(outside.given(outside.sharedUnder(INDEX)));
    this.leadingKeys.lose(value);
    for (const type of withoutTexts(value).types) {
      if (type === "string") {
        values.push(this.#characters(at));
      } else if (typeof type === "string")
        values.push(isPrimitive(type) ? NONE : open("element of an object that the file does not create", at));
      else {
        const iterable = only(type);
        if (type.isIterable) values.push(awaited(this.elements(iterable, at)));
        const method = this.read(iterable, SYMBOL, at);
        const known = objectsOf(method);
        const isOwn = hasOwnIterator(type, method);
        if (type.isIterable && !isOwn && !this.#hasStepOfFile(type) && !delegate) continue;
        // Next to the method that iterates a built-in, the open part stands for other symbols.
        const isBuiltIn = known.length > 0 && !isOwn;
        const iterator = this.call(isBuiltIn ? only(...known) : method, iterable, { listed: [] }, at);
        const step = awaited(this.callMethod(iterator, "next", sent, at));
        this.takenApart.add(join(iterator, step));
        // What ends the generator of a `yield*` from outside gets to its iterator too.
        const ends = (delegate ? ["return", "throw"] : ["return"]).map((method) =>
          awaited(this.callMethod(iterator, method, sent, at)),
        );
        for (const result of [...ends, step]) this.outside.touch(result);
        this.iterators.add(join(iterator, step, ...ends));
        // What a `yield*` ends its iterator with is the result of its own generator.
        values.push(this.read(delegate ? join(step, ...ends) : step, "value", at));
      }
    }
    return join(...values);
  }

  /** What a string gives in turn, or what the file puts in the place of its iteration or of the iterator's steps. */
  #characters(at: ts.Node): Known {
    const [text] = objectsOf(this.builtIns.prototype("String"));
    if (hasOwnIterator(text!, NONE)) return join(STRING, open("element of a string that the file iterates", at));
    const iterator = this.builtIns.iterator(at, STRING);
    return objectsOf(iterator).some((each) => this.#hasStepOfFile(each)) ? this.iterate(iterator, at) : STRING;
  }

  /**
   * Whether the iterators of the language run a step that the file puts into their prototype, or `list`, which can be
   * its own iterator, another one than it was made with.
   */
  #hasStepOfFile(list: AbstractObject): boolean {
    const places = [...objectsOf(this.builtIns.prototype("%Iterator%")), list];
    return ["next", "return"].some((step) => {
      const { types, open } = join(...places.map((each) => each.added(step)));
      return open !== undefined || [...types].some((found) => found !== this.madeWith(list, step));
    });
  }

  /** Whether what `iterate` gives for these lists are their elements in turn, as no code of the file iterates them. */
  givesElements(lists: Known, at: ts.Node): boolean {
    return objectsOf(lists).every(
      (list) =>
        list.isIterable && !hasOwnIterator(list, this.read(only(list), SYMBOL, at)) && !this.#hasStepOfFile(list),
    );
  }

  // ── Calls ───────────────────────────────────────────────────────────────────────────────────────────────────────

  /** `selfOutside`: what a function gets for `this` that the file does not create. */
  call(callee: Known, self: Known, args: Arguments, at: ts.Node, selfOutside = self): Known {
    if (this.limit.left <= 0) return NONE;
    this.limit.left -= callee.types.size;
    this.work?.callsFrom(at, callee);
    const results = objectsOf(callee).map(({ code }) => code?.call(self, args, at) ?? NONE);
    if (isElsewhere(callee)) {
      const unknown = callee.open ? openPart(callee) : open(Reason.answer, at);
      // As in `globalThis.JSON.parse(text)`.
      this.leadingKeys.parseJson();
      this.outside.call(selfOutside, args);
      this.outside.passTo(callee, join(selfOutside, argumentsFrom(args, 0)));
      results.push(this.outside.given(this.audit ? this.audit.reportCall(callee, selfOutside, args, at) : unknown));
    }
    return join(...results);
  }

  #runAccessor(accessor: Known, self: Known, args: Arguments, at: ts.Node): Known {
    if (this.limit.left > 0) this.work?.runs(accessor, at);
    return this.call(accessor, self, args, at);
  }

  /**
   * What each type of `of` has under `key`. (#10700) A list of errors can be any of a thousand arrays, and each call
   * would go through all that the arguments hold: those for which the function says so are called on together.
   */
  #callsOn(of: Known, key: Key, at: ts.Node) {
    const shared = new Map<AbstractObject, Set<Type>>();
    const separate = new Map<Known, Known>();
    // All texts find the same.
    const text = keep({ types: of.types }, isText);
    if (!isNothing(text)) separate.set(text, this.accessed(text, key, at));
    for (const type of of.types) {
      if (isText(type)) continue;
      const method = this.accessed(only(type), key, at);
      const [fn, ...others] = objectsOf(method);
      if (others.length === 0 && !isElsewhere(method) && fn?.code?.canShareCall?.(only(type), at))
        shared.set(fn, (shared.get(fn) ?? new Set()).add(type));
      else separate.set(only(type), method);
    }
    return { shared, separate };
  }

  /** Each object that `of` can be runs the method it has itself. */
  callMethod(of: Known, key: Key, args: Arguments, at: ts.Node): Known {
    // It may be a method that fills an array or a Map.
    if (key === ANY)
      for (const object of objectsOf(of))
        if (object.isContainer) this.store(only(object), ANY, join(this.outside.anything, argumentsFrom(args, 0)));
    const { shared, separate } = this.#callsOn(of, key, at);
    // A separate call can store what would make a shared one look different.
    const results = [...shared].map(([fn, types]) => this.call(only(fn), { types }, args, at));
    for (const [self, method] of separate) {
      // (#9859) `globalThis.f()` hands the global object to nobody who does not have it.
      const isGlobal = this.audit?.listsReach && objectsOf(self).some(isGlobalObject);
      results.push(this.call(method, self, args, at, isGlobal ? UNDEFINED : self));
    }
    if (of.open && isPrivate(key))
      results.push(this.call(this.accessed(openPart(of), key, at), openPart(of), args, at));
    else if (of.open) {
      this.audit?.reportMethod(of, key, at);
      results.push(this.call(this.audit?.propertyOf(of, key) ?? openPart(of), NONE, args, at));
      // It may be an array, a Map or a Set that was handed out, and then it is no function.
      const handedOut: Known = { types: NONE.types, open: { ...of.open, from: of.open.from & ~From.method } };
      for (const owner of key === ANY && this.audit ? ["Array"] : CONTAINERS)
        this.call(this.accessed(this.builtIns.prototype(owner), key, at), handedOut, args, at);
      if (this.audit) results.push(this.outside.sharedUnder(INDEX));
    }
    return join(...results);
  }

  construct(callee: Known, args: Arguments, at: ts.Node): Known {
    const results = objectsOf(callee).map(({ code }): Known => {
      if (!code?.construct) return NONE;
      const made = code.create ? only(code.create(at)) : NONE;
      const result = code.construct(made, args, at);
      const isReplaced = code.ignoresThis && !result.open && ![...result.types].some(isPrimitive);
      return join(isReplaced ? NONE : made, objectPart(result));
    });
    if (isElsewhere(callee)) {
      const made = open(Reason.made, at);
      this.outside.call(NONE, args);
      this.outside.passTo(callee, argumentsFrom(args, 0));
      results.push(this.outside.given(this.audit ? this.audit.reportNew(callee, args, at) : made));
    }
    return join(...results);
  }

  /** What an object gives when awaited, including what its own `then` hands on. */
  #settledObject(object: AbstractObject, at: ts.Node): Known {
    const self = only(object);
    const then = this.read(self, "then", at);
    const held = object.name === PROMISE ? object.elements : NONE;
    if (!then.open && !ownObjects(then).length) return held === NONE ? self : held;
    this.thenables.add(self);

    // (#10337) A resolve function can itself be the `then` found here. A recursive visit reads the same
    // result cell in this context. Its growth schedules another walk, just as for other calls.
    const elements = this.cellAt(at, "settled");
    if (!this.#runningThen.some((call) => call.elements === elements && call.object === object)) {
      this.#runningThen.push({ elements, object });
      try {
        const listed = this.builtIns.settlers(at, "then", (value) => elements.add(value));
        this.clock.at(this.clock.now, () => this.call(then, self, { listed }, at));
      } finally {
        this.#runningThen.pop();
      }
    }

    // (#9849) One abstract object can represent instances with and without a callable `then`.
    const plain = [...then.types].some((type) => (typeof type === "string" ? type : type.name) !== "Function");
    return join(held, plain ? self : NONE, elements, then.open ? open(Reason.awaited, at) : NONE);
  }

  settled(value: Known, at: ts.Node): Known {
    const values = [...value.types].map((type) => {
      if (typeof type !== "string") return this.#settledObject(type, at);
      return isPrimitive(type) ? only(type) : open(Reason.awaited, at);
    });
    return join(openPart(value), ...values);
  }
}
