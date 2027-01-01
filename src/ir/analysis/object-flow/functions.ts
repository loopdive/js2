// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) The functions and classes of a file as objects, and what reaches each of them over all its calls.
import type ts from "typescript";
import { skipOuterExpressions } from "../../../shared/binding-writes.js";
import { findConstructorImplementation, privateMethods } from "../../../shared/class-syntax.js";
import { suspends } from "../loop-counter.js";
import { ts as api } from "../../../ts-api.js";
import { AFTER_THE_FILE } from "./clock.js";
import { ownDefinitions } from "./own-definitions.js";
import {
  fieldsFromTheStart,
  isFieldOfThis,
  type NewObject,
  orderFromTheStart,
  type Start,
} from "./constructor-fields.js";
import {
  From,
  isNullish,
  isPrimitive,
  join,
  type Known,
  NONE,
  OBJECT,
  objectPart,
  objectsOf,
  only,
  open,
  openPart,
  STRING,
  type Type,
  WHOLE,
} from "./known.js";
import {
  type AbstractObject,
  argument,
  type Arguments,
  argumentsFrom,
  type Cell,
  type Shape,
  SYMBOL,
} from "./objects.js";
import { Walk } from "./facts.js";
import type { ProgramFlow } from "./program-flow.js";
import type { CallContext, Context } from "./contexts.js";
import type { ReceiverCall } from "./receivers.js";
import { type FunctionNode, hasModifier, isFunction } from "./source-index.js";
import { functionLikeReferencesOwnThis } from "../../../shared/body-references-own-this.js";
import { isStoredAsPrototype } from "./start-up.js";

/** What reaches one function, over all its calls. */
export interface Activation {
  isReached: boolean;
  readonly walk: Walk;
  /** The first moment at which it runs. */
  since: number;
  /** What the body finds in `this`. */
  readonly self: Cell;
  /** Whether that is another value than some call gives: a sloppy function makes an object of a primitive one. */
  isBoxed: boolean;
  readonly parameters: readonly Cell[];
  readonly all: AbstractObject;
  readonly result: Cell;
  readonly yielded: Cell;
  readonly sent: Cell;
}

/** An object that is made to be a prototype. Its place tells it apart from the other objects of its constructor. */
export const HEIR = "heir";

const CALL_OR_APPLY: ReadonlySet<ts.Node | string> = new Set(["Function.prototype.call", "Function.prototype.apply"]);

/** Runs to its end when it is called, with a `this` of its own. */
const isPlainFunction = (node: ts.Node): boolean => isFunction(node) && !api.isArrowFunction(node) && !suspends(node);

/** What `super(…)` can run, where the file shows all of it. */
function startsOf({ types, open: unknown }: Known): Start[] | undefined {
  const starts = [...types].map((type) => (typeof type === "string" ? undefined : type.code?.start));
  return unknown || starts.includes(undefined) ? undefined : (starts as Start[]);
}

const doesNothing = ({ body, parents }: Start): boolean =>
  !parents && body !== undefined && api.isBlock(body) && body.statements.length === 0;

/** What the objects of a constructor have in common. */
interface Made {
  readonly name: string;
  readonly maker: AbstractObject;
  readonly start: Start;
}

export class Functions {
  readonly #activations = new Map<object, Activation>();
  readonly #constructed = new Set<AbstractObject>();
  /** The function that `new` was called on, for each object that the file makes. */
  readonly #makers = new Map<AbstractObject, AbstractObject>();
  readonly #callers = new Map<ts.Node, Set<ts.Node>>();
  /**
   * The classes that the way from one class to its parents has met, by their results, each with the object that is being
   * made: `P = class extends P {}` joins a class with its own parent. (#10933) Another call of the code around a class
   * (`Mix(Mix(Base))`) makes one with another result. Each counts once for an object, however many ways lead to it.
   */
  readonly #inParents = new Map<Known, { readonly self: Known; isOpen: boolean }>();

  constructor(private readonly flow: ProgramFlow) {}

  activation(fn: ts.Node): Activation {
    const run = this.flow.contexts.run(fn);
    const known = this.#activations.get(run);
    if (known) return known;
    const parameters = api.isFunctionLike(fn) ? fn.parameters : [];
    const made: Activation = {
      isReached: false,
      walk: new Walk(),
      since: AFTER_THE_FILE,
      self: this.flow.cell(),
      isBoxed: false,
      parameters: parameters.map(this.flow.cell),
      all: this.flow.objectAt(fn, "arguments", {
        name: "IArguments",
        inherent: (name) => this.#inherentInArguments(fn, name),
        prototype: this.flow.builtIns.prototype("Object"),
        isIterable: true,
      }),
      result: this.flow.cell(),
      yielded: this.flow.cell(),
      sent: this.flow.cell(),
    };
    this.#activations.set(run, made);
    return made;
  }

  #inherentInArguments(fn: ts.Node, name: string): Known | undefined {
    if (name === SYMBOL) return this.flow.builtIns.arrayValues;
    if (name === "length") return WHOLE;
    return name === "callee" ? only("Function", this.flow.madeAt(fn, "function") ?? "Function") : undefined;
  }

  /** Walks the body at the first moment that it runs, unless a statement at the top of the file has run it. */
  whenReached(fn: ts.Node, run: (walk: Walk) => void): void {
    const { current } = this.flow.contexts;
    if (current?.fn === fn && current.statement) return;
    if (!this.isReached(fn)) return;
    const { since, walk } = this.activation(fn);
    this.flow.clock.at(since, () => run(walk));
  }

  isReached(fn: ts.Node): boolean {
    return this.#activations.get(this.flow.contexts.run(fn))?.isReached === true;
  }

  /** The same for `fn` in any context. */
  isEverReached(fn: ts.Node): boolean {
    return this.flow.contexts.each(fn, () => this.isReached(fn)).some(Boolean);
  }

  /** (#9173) The code that calls `fn`, itself or as a built-in does with a callback. */
  callersOf(fn: ts.Node): ReadonlySet<ts.Node> {
    return this.#callers.get(fn) ?? new Set();
  }

  /** `fn` runs with these values. */
  enter(fn: ts.Node, self: Known, { listed, more }: Arguments): Activation {
    const { now } = this.flow.clock;
    const activation = this.activation(fn);
    if (!activation.isReached || now < activation.since) {
      activation.isReached = true;
      activation.since = Math.min(activation.since, now);
      activation.walk.isDue = true;
      this.flow.growth.count++;
    }
    activation.self.add(self);
    activation.parameters.forEach((cell, index) => {
      const isRest = api.isFunctionLike(fn) && fn.parameters[index]!.dotDotDotToken;
      if (isRest)
        return cell.add(this.flow.builtIns.array(fn.parameters[index]!, argumentsFrom({ listed, more }, index)));
      cell.add(argument({ listed, more }, index));
    });
    activation.all.pass({ listed, more });
    return activation;
  }

  /** (#10944) Runs `fn` apart for each of the objects in `self` that the analysis tells apart. */
  #onEach(fn: FunctionNode | ts.ClassLikeDeclaration, on: ReceiverCall, run: (self: Known) => Known): Known {
    return this.flow.receivers?.run(fn, on, run) ?? run(on.self);
  }

  #runOnEach(fn: FunctionNode, self: Known, args: Arguments, caller?: Context): Known {
    return this.#onEach(fn, { self, args, caller }, (each) => this.#run(fn, each, args));
  }

  /** What the class does for each object that it makes, besides its constructor; `own` has them for `this`. */
  onInstances(node: ts.ClassLikeDeclaration, run: (instances: Known, own: Activation) => void): void {
    const { self } = this.activation(node);
    this.#onEach(node, { self, args: { listed: [] } }, (instances) => {
      const own = this.activation(node);
      own.self.add(instances);
      run(instances, own);
      return NONE;
    });
  }

  #run(fn: FunctionNode, self: Known, args: Arguments): Known {
    const { builtIns } = this.flow;
    const isBoxed = !this.flow.isStrict(fn) && [...self.types].some(isPrimitive);
    const own = isBoxed ? builtIns.asObject(self, fn, () => builtIns.globalObject) : self;
    const activation = this.enter(fn, own, args);
    activation.isBoxed ||= isBoxed;
    return this.resultOf(fn);
  }

  /** What a call of `fn` gives: the object that an async function or a generator makes, or what it returns. */
  resultOf(fn: FunctionNode): Known {
    const { result, yielded, sent } = this.activation(fn);
    const isAsync = hasModifier(fn, api.ModifierFlags.Async);
    if (fn.asteriskToken)
      return this.flow.builtIns.iterator(fn, join(yielded, result), {
        prototype: only(this.#generatorPrototype(fn, isAsync)),
        sent,
        isAsync,
      });
    if (!isAsync) return result;
    return this.flow.builtIns.promise(fn, result);
  }

  functionObject(fn: FunctionNode, name: string): AbstractObject {
    const kind = `${hasModifier(fn, api.ModifierFlags.Async) ? "Async" : ""}${fn.asteriskToken ? "Generator" : ""}Function`;
    const isConstructor = kind === "Function" && (api.isFunctionExpression(fn) || api.isFunctionDeclaration(fn));
    const { contexts } = this.flow;
    const around = contexts.at(fn);
    const callers = this.#callers.get(fn) ?? new Set();
    this.#callers.set(fn, callers);
    const call = (self: Known, args: Arguments, at: ts.Node): Known => {
      callers.add(at);
      const context = this.#hasOwnContext(object, at) ? contexts.ofCall(fn, at, around) : undefined;
      if (context) return contexts.within(context, () => this.#run(fn, self, args));
      const caller = contexts.current;
      return contexts.within(around, () => this.#runOnEach(fn, self, args, caller));
    };
    const { parameters, body } = fn;
    const start: Start = { parameters, body };
    const create = (at: ts.Node): AbstractObject => this.#create(at, around, fn, { name, maker: object, start });
    const object: AbstractObject = this.flow.objectAt(fn, "function", {
      ...this.flow.builtIns.functionShape(fn),
      prototype: this.flow.builtIns.prototype(kind),
      code: isConstructor
        ? { call, construct: call, create, start, ignoresThis: !functionLikeReferencesOwnThis(fn) }
        : { call },
    });
    if (isConstructor) this.#givePrototype(fn, object);
    if (fn.asteriskToken) object.store("prototype", only(this.#generatorPrototype(fn, kind.startsWith("Async"))));
    return object;
  }

  classObject(node: ts.ClassLikeDeclaration, name: string, parent: Known | undefined): AbstractObject {
    const ctor = findConstructorImplementation(node);
    const { contexts } = this.flow;
    const around = contexts.at(node);
    const construct = (self: Known, args: Arguments, at: ts.Node): Known => {
      this.enter(node, self, { listed: [] });
      if (!parent) return ctor ? this.#runOnEach(ctor, self, args) : NONE;
      const made = ctor ? this.#runOnEach(ctor, self, args) : this.constructParent(node, self, args, at);
      return join(made, this.activation(node).result);
    };
    const start: Start = {
      fields: node.members.filter(
        (member): member is ts.PropertyDeclaration =>
          api.isPropertyDeclaration(member) && !hasModifier(member, api.ModifierFlags.Static),
      ),
      privateMethods: privateMethods(node, "instance").map(({ name }) => name.text),
      parameters: ctor?.parameters,
      body: ctor?.body,
      parents: parent && (() => startsOf(object.prototypes)),
    };
    const shape = this.flow.builtIns.functionShape(node);
    const object: AbstractObject = this.flow.objectAt(node, "function", {
      ...shape,
      prototype: parent ? objectPart(parent) : shape.prototype,
      code: {
        call: () => NONE,
        construct: (self, args, at) => contexts.within(around, () => construct(self, args, at)),
        create: (at) => this.#create(at, around, node, { name, maker: object, start }),
        start,
        isClass: true,
      },
    });
    object.fix("prototype");
    this.#givePrototype(node, object, parent && objectPart(this.flow.read(parent, "prototype", node)));
    return object;
  }

  /** `super(…)`, or what a derived class without a constructor does: gives the objects that a parent returns itself. */
  constructParent(node: ts.ClassLikeDeclaration, self: Known, args: Arguments, at: ts.Node): Known {
    const { result, self: made } = this.activation(node);
    const earlier = this.#inParents.get(result);
    if (earlier?.isOpen || earlier?.self === self) return result;
    const isFirst = this.#inParents.size === 0;
    const met = { self, isOpen: true };
    this.#inParents.set(result, met);
    const { prototypes } = this.flow.madeAt(node, "function")!;
    const results = objectsOf(prototypes).map(({ code }) => code?.construct?.(self, args, at) ?? NONE);
    if (prototypes.open) this.flow.outside.call(self, args);
    met.isOpen = false;
    if (isFirst) this.#inParents.clear();
    // (#10715) An unknown parent can return any object, also one that the file knows.
    result.add(join(objectPart(join(...results)), prototypes.open ? this.flow.outside.anything : NONE));
    // It gets the fields of the class.
    made.add(result);
    this.flow.takenApart.add(result);
    return result;
  }

  prototypeOf(node: ts.ClassLikeDeclaration): AbstractObject {
    return this.flow.madeAt(node, "prototype")!;
  }

  #generatorPrototype(fn: FunctionNode, isAsync: boolean): AbstractObject {
    return this.#plainPrototype(
      fn,
      this.flow.builtIns.prototype(`${isAsync ? "Async" : ""}GeneratorFunction.prototype`),
    );
  }

  #plainPrototype(node: ts.Node, above = this.flow.builtIns.prototype("Object")): AbstractObject {
    return this.flow.objectAt(node, "prototype", { name: OBJECT, prototype: above, isOfClass: true });
  }

  #givePrototype(node: ts.Node, object: AbstractObject, above?: Known): void {
    const prototype = this.#plainPrototype(node, above);
    object.startWithValue("prototype", only(prototype));
    prototype.startWithValue("constructor", only(object));
  }

  /** The function that `new` was called on to make the object. */
  makerOf(made: AbstractObject): AbstractObject | undefined {
    return this.#makers.get(made);
  }

  /** What `new.target` is where `self` is what is made. */
  targetOf(self: Known): Known {
    return only(...objectsOf(self).flatMap((made) => this.makerOf(made) ?? []));
  }

  /** Whether the file makes objects with the function. */
  isConstructed(maker: AbstractObject): boolean {
    return this.#constructed.has(maker);
  }

  /** The object that `new` at `at` makes; `around` is the context that the constructor `node` belongs to. */
  #create(at: ts.Node, around: Context | undefined, node: ts.Node, made: Made): AbstractObject {
    const { contexts } = this.flow;
    const { current } = contexts;
    this.#constructed.add(made.maker);
    // A helper's own `function F() {}`, as in `F.prototype = p; new F()`, has no other purpose.
    // (#9655) An audit that follows objects asks whose code makes each.
    const isHeir =
      this.flow.audit?.tracksObjects ||
      (api.isNewExpression(at) && (isStoredAsPrototype(at) || (around !== undefined && doesNothing(made.start))));
    const objectOf = (shape: Shape): AbstractObject =>
      isHeir
        ? contexts.within(current, () => this.flow.objectAt(at, HEIR, shape))
        : (contexts.within(current, () => this.flow.receivers?.objectAt(at, node, shape)) ??
          this.flow.objectAt(node, "instance", shape));
    return contexts.within(around, () => this.#instance(node, made, objectOf));
  }

  #instance(node: ts.Node, { name, maker, start }: Made, objectOf: (shape: Shape) => AbstractObject): AbstractObject {
    const given = this.flow.read(only(maker), "prototype", node);
    const isObject = [...given.types].every((type) => typeof type !== "string");
    const prototype = isObject ? given : join(objectPart(given), this.flow.builtIns.prototype("Object"));
    const instance = objectOf({ name, prototype });
    this.#makers.set(instance, maker);
    const callable: NewObject = {
      functions: (callee) =>
        this.#declarationsIn(
          // The code can belong to several constructors, each with a method of its own.
          isFieldOfThis(callee)
            ? this.flow.stored(only(instance), callee.name.text, callee)
            : this.flow.valueAt(callee),
        ),
      isCallOrApply: (callee) => this.#isCallOrApply(callee),
      definitions: (call) => ownDefinitions(call, this.flow)?.each,
      hasAccessor: (name) => instance.runsCode(name),
    };
    instance.startWith(fieldsFromTheStart(start, callable));
    const { contexts } = this.flow;
    const { current } = contexts;
    instance.starts.set(maker, () => contexts.within(current, () => orderFromTheStart(start, callable)));
    return instance;
  }

  #isCallOrApply(callee: ts.Expression): boolean {
    const { types, open: unknown } = this.flow.valueAt(callee);
    const isEither = (type: Type): boolean =>
      type === "undefined" || (typeof type !== "string" && CALL_OR_APPLY.has(type.origin.at));
    return !unknown && [...types].every(isEither);
  }

  /** Start-up code tells calls of the function apart, and a `new` that makes a prototype from others. */
  #hasOwnContext(fn: AbstractObject, at: ts.Node): boolean {
    if (api.isNewExpression(at)) return isStoredAsPrototype(at) && this.flow.valueAt(at.expression).types.has(fn);
    return !fn.origin.context && this.#isCalledBy(fn, at);
  }

  /** `at` calls the function itself, and does not only pass it to one that does. */
  #isCalledBy(fn: AbstractObject, at: ts.Node): boolean {
    if (!api.isCallExpression(at)) return false;
    const { expression } = at;
    if (this.flow.valueAt(expression).types.has(fn)) return true;
    return (
      api.isPropertyAccessExpression(expression) &&
      this.#isCallOrApply(expression) &&
      this.flow.valueAt(expression.expression).types.has(fn)
    );
  }

  /** The call of the context runs its function, and once. */
  readonly isRunOnce = ({ fn, call }: CallContext): boolean => this.isOnlyCallee(call, fn);

  /** `at` is a call of `fn` that calls nothing else, or a `fn.call(…)`. */
  isOnlyCallee(at: ts.Node, fn: ts.Node | string): boolean {
    if (api.isNewExpression(at)) return this.isJust(at.expression, fn);
    if (!api.isCallExpression(at) || at.questionDotToken) return false;
    const { expression } = at;
    if (this.isJust(expression, fn)) return true;
    return (
      api.isPropertyAccessExpression(expression) &&
      this.isJust(expression, "Function.prototype.call") &&
      this.isJust(expression.expression, fn)
    );
  }

  /** Where the call goes through, the callee is this function, and getting it runs no other code. */
  isJust(callee: ts.Expression, fn: ts.Node | string): boolean {
    const node = skipOuterExpressions(callee);
    const { types, open: unknown } = this.flow.valueAt(node);
    const [found, ...others] = [...types].filter((type) => !isPrimitive(type));
    if (unknown || others.length > 0 || typeof found !== "object" || found.origin.at !== fn) return false;
    if (!api.isPropertyAccessExpression(node)) return !api.isElementAccessExpression(node);
    return !node.questionDotToken && !this.flow.runsGetter(this.flow.valueAt(node.expression), node.name.text, node);
  }

  /** The functions of the file that a call of `callee` runs at once on the `this` it is given, where it runs no other. */
  #declarationsIn(callee: Known): FunctionNode[] | undefined {
    if (callee.open || callee.types.has("Function")) return undefined;
    const found = objectsOf(callee).filter(({ code }) => code !== undefined);
    const nodes = found.map(({ origin }) => origin.at).filter((at) => typeof at !== "string" && isPlainFunction(at));
    return nodes.length === found.length ? (nodes as FunctionNode[]) : undefined;
  }
}
