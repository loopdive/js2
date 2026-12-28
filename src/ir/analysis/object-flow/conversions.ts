// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8944) Which objects can be turned into text or a number: only those run a `toString` or `valueOf` that no call in
// the file spells. (#9902) And which functions can themselves become text, so that the program has to keep it.
import { ERROR_CAPTURE_STACK_TRACE } from "../../../runtime/contracts/realm-error-family.js";
import type { ts } from "../../../ts-api.js";
import { asOfArray } from "./engine-properties.js";
import { join, keep, type Known, NONE, objectsOf, type Type } from "./known.js";
import {
  type AbstractObject,
  ANY,
  argument,
  type Arguments,
  argumentsFrom,
  Cell,
  type Key,
  SYMBOL,
} from "./objects.js";
import type { ProgramFlow } from "./program-flow.js";
import { isFunction } from "./source-index.js";

/** Methods that only a conversion calls without the file spelling it. */
const CONVERTING: readonly string[] = ["toString", "toLocaleString", "valueOf"];
/** With those that `toString` of an array and `toJSON` of a date call, and with any that the file stores unspelled. */
export const CONVERSIONS: ReadonlySet<Key> = new Set([...CONVERTING, "join", "toISOString", ANY]);

/** Properties of built-in objects that hold a number whatever is stored. */
export const NUMBERS: ReadonlySet<Key> = new Set(["length", "lastIndex"]);

/** Functions that only hand their arguments on, keep them or compare them. For any other, all they get counts. */
const KEEPS =
  /^Function\.prototype\.(apply|bind|call)$|^Array\.(isArray|of)$|^Array\.prototype\.(at|concat|every|fill|filter|find|findIndex|forEach|includes|indexOf|lastIndexOf|map|pop|push|reduce|reduceRight|reverse|shift|slice|some|splice|unshift)$|^(Weak)?(Map|Set)(\.prototype\.(add|delete|get|has|set|forEach))?$|^Promise$|^Object\.is$|^Object\.prototype\.(isPrototypeOf|toString|valueOf)$|^Boolean$/;

/** (#9765) These store what they get in a typed array, which converts it and nothing else. */
const CONVERTS = /^%TypedArray%\.(of|prototype\.fill)$/;

/** These read `then` and the constructor of their object, and only hand on or call what they get. */
const ON_PROMISES = /^Promise\.prototype\.(then|catch|finally)$/;

/** These call what they get after the pattern, where it is a function. */
const REPLACES = /^String\.prototype\.replace(All)?$/;

/**
 * (#9902) These turn what they get into text at most itself, as a key or as `this`, but nothing that it holds. For any
 * other, all it holds counts.
 */
const LEAVES_HELD: readonly RegExp[] = [
  /^(Reflect|Math|WeakMap|WeakSet|Map|Set|Number)(\.|$)/,
  ON_PROMISES,
  // These two make a key of what a list holds.
  /^Object(\.(?!fromEntries$|groupBy$).*)?$/,
  /^(Function\.prototype\.toString|JSON\.stringify|Array\.isArray|parseFloat|parseInt)$/,
  /^String(\.fromCharCode|\.fromCodePoint)?$/,
  /^String\.prototype\.(at|char\w+|code\w+|includes|indexOf|lastIndexOf|startsWith|endsWith)$/,
  /^String\.prototype\.(pad\w+|repeat|slice|substr|substring|to\w+|trim\w*)$/,
  /^RegExp\.prototype\.(exec|test)$/,
];

/** The position of the first argument that is an index, for those of them that take one. */
const FIRST_INDEX: Readonly<Record<string, number>> = {
  at: 0,
  fill: 1,
  includes: 1,
  indexOf: 1,
  lastIndexOf: 1,
  slice: 0,
};

/** The objects that are only like an array: the length of one can be anything. */
const likeArrays = (value: Known): Known => ({
  types: new Set(objectsOf(value).filter(({ isIterable }) => !isIterable)),
});

const withoutTypedArrays = (value: Known): Known =>
  keep(value, (type) => typeof type === "string" || !type.isTypedArray);

const isOnlyArray = ({ types, open }: Known): boolean =>
  !open && [...types].every((type) => typeof type !== "string" && type.isBuiltIn && type.origin.at === "Array");

const isNoFunction = (type: Type): boolean => typeof type === "string" || type.code === undefined;

/** What the built-in function at `path` converts, or reads the properties of. */
export function convertedBy(path: string, self: Known, args: Arguments): Known {
  // The prototype stays as it is.
  if (path === "Object.create") return argumentsFrom(args, 1);
  // It reads no text of a function that gets the properties. Any other object keeps the general layout.
  if (path === "Object.defineProperties") return join(keep(argument(args, 0), isNoFunction), argumentsFrom(args, 1));
  // The function that it gets only names the calls to leave out.
  if (path === `Error.${ERROR_CAPTURE_STACK_TRACE}`) return argument(args, 0);
  // (#9848) It hands the elements to the function and keeps what that gives. Another constructor can convert that.
  if (path === "Array.from" && isOnlyArray(self)) return likeArrays(argument(args, 0));
  if (ON_PROMISES.test(path)) return self;
  if (REPLACES.test(path)) return join(self, argument(args, 0), keep(argumentsFrom(args, 1), isNoFunction));
  // (#9979) It makes a text of each element, also of one that a prototype has where the array has a hole.
  if (path === "Array.prototype.join")
    return join(
      likeArrays(self),
      argument(args, 0),
      ...objectsOf(self).flatMap((array) => [...array.chain()].map((each) => each.indexed())),
    );
  if (CONVERTS.test(path)) return argumentsFrom(args, 0);
  // (#10028) It takes the numbers of a typed array as they are.
  if (path === "%TypedArray%.prototype.set") return join(withoutTypedArrays(argument(args, 0)), argumentsFrom(args, 1));
  const like = asOfArray(path);
  if (!KEEPS.test(like)) return join(self, argumentsFrom(args, 0));
  const [, method] = /^Array\.prototype\.(.*)$/.exec(like) ?? [];
  if (!method) return NONE;
  const indexes =
    method === "splice"
      ? join(...args.listed.slice(0, 2), args.more ?? NONE)
      : method in FIRST_INDEX
        ? argumentsFrom(args, FIRST_INDEX[method]!)
        : NONE;
  return join(likeArrays(self), indexes);
}

/** The conversion methods of these answer a text of their own, whatever the object holds. */
const HAS_OWN_TEXT: ReadonlySet<unknown> = new Set(["Object.prototype", "Function.prototype"]);

export class Conversions {
  readonly #roots: Cell;
  readonly #addends: Cell;
  /** What built-ins get that can also convert what it holds. */
  readonly #unpacked: Cell;
  /** The function that a bound one calls. */
  readonly #targets = new Map<AbstractObject, Known>();

  constructor(private readonly flow: ProgramFlow) {
    this.#roots = new Cell(flow.growth);
    this.#addends = new Cell(flow.growth);
    this.#unpacked = new Cell(flow.growth);
  }

  /** `builtIn`: the path of the built-in function that gets them. */
  add(values: Known, builtIn?: string): void {
    this.#roots.add(values);
    if (builtIn !== undefined && !LEAVES_HELD.some((path) => path.test(builtIn))) this.#unpacked.add(values);
  }

  /** Each of the functions gives what `target` gives. */
  answersAs(functions: Known, target: Known): void {
    for (const object of objectsOf(functions)) this.#targets.set(object, target);
  }

  /** (#9117) The operands of `+`, which runs their own `toString` or `valueOf` and takes nothing else out of them. */
  addAddends(values: Known): void {
    this.#addends.add(values);
  }

  get addends(): ReadonlySet<AbstractObject> {
    return new Set(objectsOf(this.#addends));
  }

  /**
   * What is converted, with all that a built-in could take out of it: what it holds, and what its functions give.
   * `isApart`: leaves out such an object as long as only `+` converts it.
   */
  reached(isApart: (object: AbstractObject) => boolean = () => false): ReadonlySet<AbstractObject> {
    const found = new Set(objectsOf(join(this.#roots, this.flow.thrown)));
    for (const object of this.addends) if (!isApart(object)) found.add(object);
    return this.#withHeld(found);
  }

  /** What each of them holds and what its functions give is among them too. */
  #withHeld(found: Set<AbstractObject>): ReadonlySet<AbstractObject> {
    return closure(found, (object) => join(object.held(), this.#targets.get(object) ?? this.#resultsOf(object)));
  }

  /** (#9902) The objects that become text, with those that others among them hold and take theirs from. */
  #becomeText(): ReadonlySet<AbstractObject> {
    const found = new Set(objectsOf(join(this.#roots, this.#addends, this.flow.thrown)));
    return closure(found, (object) => (convertsHeld(object) ? heldByChain(object) : NONE));
  }

  /** Those of them whose getters a conversion can run, which no read in the file tells. */
  runGetters(): readonly AbstractObject[] {
    return [...this.#becomeText()].filter(convertsHeld);
  }

  /** Whether an object made by `code`, a function or class of the file, can become text. So can one handed out. */
  textsOfFunctions(): (code: ts.Node) => boolean {
    const converted = new Set([...this.#becomeText(), ...this.#withHeld(new Set(objectsOf(this.#unpacked)))]);
    const kept = new Set<ts.Node | string>();
    // The text of an instance is not that of its class. Code outside the file finds the class through one that it gets.
    for (const object of this.flow.objects())
      if (object.isHandedOut || (object.code && converted.has(object))) kept.add(object.origin.at);
    return (code) => kept.has(code);
  }

  #resultsOf({ origin: { at } }: AbstractObject): Known {
    if (typeof at === "string" || !isFunction(at)) return NONE;
    const { contexts, functions } = this.flow;
    const resultHere = (): Known => {
      if (!functions.isReached(at)) return NONE;
      const { result, yielded } = functions.activation(at);
      return join(result, yielded);
    };
    return join(...contexts.within(undefined, () => contexts.each(at, resultHere)));
  }
}

/** Whether the text of `object` can come from what it holds, as that of an array or an error does. */
function convertsHeld(object: AbstractObject): boolean {
  const isOfBuiltIn = ({ isBuiltIn, isIterable, origin, prototypes }: AbstractObject): boolean =>
    isIterable || prototypes.open !== undefined || (isBuiltIn && !HAS_OWN_TEXT.has(origin.at));
  // A conversion method of the file gives no object. One that is borrowed can, and a getter can give a borrowed one.
  const methods = [...CONVERTING, SYMBOL];
  const hasGetter = (each: AbstractObject): boolean => ["", ...methods].some((name) => each.accessorNames().has(name));
  const isBorrowed = (method: Known): boolean =>
    method.open !== undefined || objectsOf(method).some(({ isBuiltIn }) => isBuiltIn);
  return (
    [...object.chain()].some((each) => isOfBuiltIn(each) || hasGetter(each)) ||
    methods.some((name) => isBorrowed(object.added(name)))
  );
}

/** What the object and those above it hold. */
const heldByChain = (object: AbstractObject): Known =>
  join(...[...object.chain()].filter(({ isBuiltIn }) => !isBuiltIn).map((each) => each.held()));

/** `found`, and all that `taken` gives for one of them that the file makes. */
function closure(found: Set<AbstractObject>, taken: (object: AbstractObject) => Known): ReadonlySet<AbstractObject> {
  for (const object of found) if (!object.isBuiltIn) for (const each of objectsOf(taken(object))) found.add(each);
  return found;
}
