// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8944) Which objects can be turned into text or a number: only those run a `toString` or `valueOf` that no call in
// the file spells. (#9902) And which functions can themselves become text, so that the program has to keep it.
import { ERROR_CAPTURE_STACK_TRACE } from "../../../runtime/contracts/realm-error-family.js";
import type { ts } from "../../../ts-api.js";
import { asOfArray } from "./engine-properties.js";
import { isPrimitive, isText, join, keep, type Known, NONE, objectsOf, only, type Type } from "./known.js";
import { holdsNumbers } from "./built-ins/buffers-and-views.js";
import { textOfNames } from "./listed-names.js";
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
import { printedWith } from "./printing.js";
import type { ProgramFlow } from "./program-flow.js";
import { isFunction } from "./source-index.js";
import { textMethodsIn, writersAmong } from "./text-methods.js";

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

/** (#10719) These look at the names of an object or its prototype, or copy what it holds as code of the program does. */
const HANDS_NOTHING_OUT =
  /^Object\.(assign|getOwnProperty(Descriptor|Names)|getPrototypeOf|hasOwn|keys)$|^Object\.prototype\.(hasOwnProperty|propertyIsEnumerable)$/;

/**
 * Whether the built-in function takes nothing out of the object: (#10199) it only turns the object into text, and of
 * what it holds the elements of an array.
 */
const leavesAlone = (path: string, { code, isIterable }: AbstractObject): boolean =>
  HANDS_NOTHING_OUT.test(path) ||
  (path === "Function.prototype.toString" ? code !== undefined : path === "Array.prototype.toString" && isIterable);

/** (#10719) These compare the texts of the elements, unless they get a function that compares. */
const SORTS = /^Array\.prototype\.(sort|toSorted)$/;

/** The position of the first argument that is an index, for those of them that take one. */
const FIRST_INDEX: Readonly<Record<string, number>> = {
  at: 0,
  fill: 1,
  includes: 1,
  indexOf: 1,
  lastIndexOf: 1,
  slice: 0,
};

/** The objects that are only like an array: the length of one can be anything. (#10751) `Array.prototype` is an array. */
const likeArrays = (value: Known): Known => ({
  types: new Set(objectsOf(value).filter(({ isIterable, origin }) => !isIterable && origin.at !== "Array.prototype")),
});

const withoutTypedArrays = (value: Known): Known =>
  keep(value, (type) => typeof type === "string" || !type.isTypedArray);

const isOnlyArray = ({ types, open }: Known): boolean =>
  !open && [...types].every((type) => typeof type !== "string" && type.isBuiltIn && type.origin.at === "Array");

const isNoFunction = (type: Type): boolean => typeof type === "string" || type.code === undefined;

/** Whether the value can be a struct or a vector: a function and the prototype that it starts with are not. */
export const hasLayout = (type: Type): boolean => isNoFunction(type) && (typeof type === "string" || !type.isOfClass);

const isOnlyFunction = ({ types, open }: Known): boolean => !open && types.size > 0 && ![...types].some(isNoFunction);

const JOIN = "Array.prototype.join";

const sortsTexts = (path: string, { listed, more }: Arguments): boolean =>
  SORTS.test(path) && listed.length === 0 && !more;

/**
 * (#9979) What the built-in function at `path` makes a text of as an operator does: each element, also one that a
 * prototype has where the array has a hole.
 */
export const joinedBy = (path: string, self: Known, args: Arguments): Known =>
  path === JOIN || sortsTexts(path, args)
    ? join(...objectsOf(self).flatMap((array) => [...array.chain()].map((each) => each.indexed())))
    : NONE;

/** What the built-in function at `path` converts, or reads the properties of. */
export function convertedBy(path: string, self: Known, args: Arguments): Known {
  // The prototype stays as it is.
  if (path === "Object.create") return argumentsFrom(args, 1);
  // They take the descriptors apart, and their rows say what happens to the object.
  if (path === "Object.defineProperty") return argument(args, 1);
  if (path === "Object.defineProperties") return NONE;
  // The function that it gets only names the calls to leave out.
  if (path === `Error.${ERROR_CAPTURE_STACK_TRACE}`) return argument(args, 0);
  // (#9848) It hands the elements to the function and keeps what that gives. Another constructor can convert that.
  if (path === "Array.from" && isOnlyArray(self)) return likeArrays(argument(args, 0));
  // (#10800) Their row takes the elements, and what it gets of them is converted there.
  if (holdsNumbers(path)) return join(likeArrays(argument(args, 0)), argumentsFrom(args, 1));
  if (ON_PROMISES.test(path)) return self;
  if (REPLACES.test(path)) return join(self, argument(args, 0), keep(argumentsFrom(args, 1), isNoFunction));
  if (path === JOIN) return join(likeArrays(self), argument(args, 0));
  if (CONVERTS.test(path)) return argumentsFrom(args, 0);
  // (#10028) It takes the numbers of a typed array as they are.
  if (path === "%TypedArray%.prototype.set") return join(withoutTypedArrays(argument(args, 0)), argumentsFrom(args, 1));
  const like = asOfArray(path);
  if (sortsTexts(like, args) || (SORTS.test(like) && isOnlyFunction(argument(args, 0)))) return likeArrays(self);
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

/** (#9698) A number, a boolean or nothing: no text. */
const isAnswer = ({ types, open }: Known): boolean =>
  !open && [...types].every((type) => isPrimitive(type) && !isText(type) && type !== "symbol");

/** (#9698) From these answers a program can put the text together again. */
const TELLS_CODES = /^String\.prototype\.(charCodeAt|codePointAt)$/;

/** (#9698) These make one text of several. */
const PUTS_TOGETHER = /^(Array\.prototype\.join|String\.prototype\.(concat|pad\w+|replace(All)?)|String\.raw)$/;

/** (#9698) The message of these has the type of the text that they get (`fillError`). */
const KEEPS_MESSAGE = /^(?!Suppressed)\w*Error$/;

/**
 * (#9878) They ask for the kind, keys, descriptors and prototypes, which runs no getter or setter of what they get. The
 * rows of those that take a descriptor read it themselves, and what `call` calls is a call of its own.
 */
const RUNS_NO_ACCESSOR =
  /^(Array\.isArray|Function\.prototype\.call|(Object|Reflect)\.(defineProperty|getOwnPropertyDescriptor|getPrototypeOf|isExtensible)|Object\.(defineProperties|getOwnPropertyNames|getOwnPropertySymbols|hasOwn|keys)|Object\.prototype\.(hasOwnProperty|propertyIsEnumerable))$/;

/** (#9674) What the built-in function at `path` can read the properties of, whose getters run then. */
export function readBy(path: string, self: Known, args: Arguments): Known {
  if (RUNS_NO_ACCESSOR.test(path)) return NONE;
  // It reads the list; the function and its `this` stay as they are.
  if (path === "Function.prototype.apply") return argumentsFrom(args, 1);
  return path === "Array.prototype.push" ? self : join(self, argumentsFrom(args, 0));
}

/**
 * (#10760) These assign to no property of what they get: they convert it, look at it, keep it or define properties. Not
 * among them are the functions for texts, which set `lastIndex` of what they get for a regular expression.
 * What a method or getter of the object does that they run is not theirs: `Outside` follows it.
 */
const ASSIGNS_NOTHING =
  /^(BigInt|Boolean|String|Symbol|isFinite|isNaN|parseFloat|parseInt|JSON\.stringify|Function\.prototype\.(apply|bind))$|^(Map|Math|Number|Object(?!\.assign$)|Promise|Set|WeakMap|WeakSet|console)(\.|$)/;

/** (#10760) What it can assign to the properties of, whose setters run then. */
export function writtenBy(path: string, self: Known, args: Arguments): Known {
  if (ASSIGNS_NOTHING.test(path)) return NONE;
  if (path === "Object.assign") return argument(args, 0);
  // These assign to the elements and the length of their array alone.
  return path.startsWith("Array.prototype.") ? self : readBy(path, self, args);
}

/** The conversion methods of these answer a text of their own, whatever the object holds. */
const HAS_OWN_TEXT: ReadonlySet<unknown> = new Set(
  ["Object", "Function", "Map", "Set", "WeakMap", "WeakSet"].map((name) => `${name}.prototype`),
);

export class Conversions {
  readonly #receivers = new Map<AbstractObject, Known>();
  readonly #roots: Cell;
  readonly #operands: Cell;
  /** Those of them that a built-in function gets. */
  readonly #given: Cell;
  /** What such a function gets that can also convert what it holds. */
  readonly #unpacked: Cell;
  /** (#9698) What such a function makes something of that can have the texts which that holds. */
  readonly #opened: Cell;
  /** (#9698) What `Object.prototype.toString` gets, which tells `Symbol.toStringTag` of it. */
  readonly #named: Cell;
  /** The function that a bound one calls. */
  readonly #targets = new Map<AbstractObject, Known>();
  /** (#9664) What the console prints. */
  readonly #printed: Cell;
  /** What the console may call on what it prints, from the first thing that it prints on. */
  #textMethods: Set<string> | undefined;

  constructor(
    private readonly flow: ProgramFlow,
    private readonly sources: Iterable<ts.SourceFile>,
  ) {
    this.#roots = new Cell(flow.growth);
    this.#operands = new Cell(flow.growth);
    this.#given = new Cell(flow.growth);
    this.#unpacked = new Cell(flow.growth);
    this.#opened = new Cell(flow.growth);
    this.#named = new Cell(flow.growth);
    this.#printed = new Cell(flow.growth);
  }

  /** `builtIn`: the path of the built-in function that gets them. */
  add(values: Known, builtIn?: string): void {
    this.#roots.add(values);
    if (builtIn === undefined) return;
    this.#given.add(keep(values, (type) => typeof type === "string" || !leavesAlone(builtIn, type)));
    if (!LEAVES_HELD.some((path) => path.test(builtIn))) this.#unpacked.add(values);
  }

  /**
   * (#9698) The built-in function at `path` gave `result`. Unless it only hands on what it gets or answers a question about
   * that, it can have made another text of a leading one.
   */
  giveTexts(path: string, self: Known, args: Arguments, result: Known): void {
    if (!this.flow.leadingKeys.hasApart) return;
    if (path === "Object.prototype.toString") this.#named.add(self);
    if (KEEPS.test(asOfArray(path)) || KEEPS_MESSAGE.test(path) || (isAnswer(result) && !TELLS_CODES.test(path)))
      return;
    const texts = join(self, argumentsFrom(args, 0), joinedBy(path, self, args));
    this.flow.leadingKeys.lose(texts, PUTS_TOGETHER.test(path));
    const isOpened = (type: Type): boolean => typeof type !== "string" && type.name !== "RegExp";
    if (path === "JSON.stringify") this.#opened.add(texts);
    else if (!LEAVES_HELD.some((each) => each.test(path)))
      this.#opened.add(keep(convertedBy(path, self, args), isOpened));
  }

  /** (#9698) The same for the texts that objects hold where they are converted, or a built-in can take them apart. */
  giveHeldTexts(): void {
    const { leadingKeys } = this.flow;
    if (leadingKeys.apart().length === 0) return;
    const give = (values: Known): void => leadingKeys.lose(values);
    const converted = closure(new Set(objectsOf(join(this.#roots, this.#operands))), heldInText);
    for (const object of converted) {
      give(heldInText(object));
      for (const name of CONVERTING) give(this.#givenBy(object, name));
    }
    for (const object of new Set([...converted, ...objectsOf(this.#named)]))
      give(join(this.#givenBy(object, SYMBOL), ...[...object.chain()].map((each) => each.own(SYMBOL))));
    for (const object of this.#withHeld(new Set(objectsOf(this.#opened)))) {
      give(object.isBuiltIn ? object.indexed() : join(object.held(), this.#resultsOf(object)));
      if (!object.code) give(textOfNames(only(object), this.flow));
    }
  }

  /** (#10714) Record which receivers may give each object back from OrdinaryToPrimitive's methods. */
  noteResult(names: readonly Key[], self: Known, result: Known): void {
    if (!names.some((name) => name === "valueOf" || name === "toString" || name === ANY)) return;
    for (const object of objectsOf(result))
      this.#receivers.set(object, join(this.#receivers.get(object) ?? NONE, self));
  }

  /**
   * A general conversion must recognize an object result even when it discards it.
   * Keep the operator path for instances apart. The result itself undergoes no conversion.
   */
  collectInspected(into: Set<AbstractObject>, isApart?: (object: AbstractObject) => boolean): void {
    const reached = this.reached(isApart);
    for (const object of reached) into.add(object);
    for (const [result, self] of this.#receivers)
      if (self.open || objectsOf(self).some((object) => reached.has(object))) into.add(result);
  }

  /** Each of the functions gives what `target` gives. */
  answersAs(functions: Known, target: Known): void {
    for (const object of objectsOf(functions)) this.#targets.set(object, target);
  }

  /** (#9664) What the console prints, which only reads the fields where no code of the file says otherwise. */
  addPrinted(values: Known): void {
    this.#printed.add(values);
    // It shows a function by more than its fields, and looks into what another function holds.
    this.#unpacked.add(values);
    this.#textMethods ??= textMethodsIn(this.sources);
    // An unknown value can be a format with `%j`.
    if (values.open) this.#textMethods.add("toJSON");
  }

  printed(): ReadonlySet<AbstractObject> {
    return printedWith(this.#printed);
  }

  /** Those of them that code of the file has a say in printing. */
  #ownWriters(): Known {
    return this.#textMethods ? only(...writersAmong(this.printed(), this.#textMethods)) : NONE;
  }

  /**
   * (#9117) What an operator, a key or a template converts: it runs the value's own `toString` or `valueOf` and takes
   * nothing else out of it.
   */
  addOperands(values: Known): void {
    this.#operands.add(values);
  }

  /**
   * What is converted, and all that a built-in could take out of what it gets: what that holds, and what its functions
   * give. (#10050) An operator or a key only calls the conversion methods, and takes out nothing else.
   * `isApart`: leaves out such an object as long as only operators, keys and templates convert it.
   */
  reached(isApart?: (object: AbstractObject) => boolean): ReadonlySet<AbstractObject> {
    // Code outside the file only gets at what a thrown object holds by handing it back.
    const thrown = this.flow.outside.canHandIn ? this.flow.thrown : NONE;
    const given = this.#withHeld(new Set(objectsOf(join(this.#given, thrown, this.#ownWriters()))));
    return new Set([...this.becomeText(isApart), ...given]);
  }

  /**
   * What each of them holds and what its functions give is among them too. Of what the file stores in a built-in object,
   * `Outside.mayRead` leaves only the elements to find here.
   */
  #withHeld(found: Set<AbstractObject>): ReadonlySet<AbstractObject> {
    return closure(found, (object) =>
      object.isBuiltIn ? object.indexed() : join(object.held(), this.#targets.get(object) ?? this.#resultsOf(object)),
    );
  }

  /** (#9902) The objects that become text, with those that others among them hold and take theirs from. */
  becomeText(isApart: (object: AbstractObject) => boolean = () => false): ReadonlySet<AbstractObject> {
    const others = (values: Known): Known => keep(values, (type) => typeof type === "string" || !isApart(type));
    const found = new Set(objectsOf(join(this.#roots, this.flow.thrown, others(this.#operands), this.#ownWriters())));
    // The text of an array is that of its elements, which it converts as an operator does.
    return closure(found, (object) => (object.isIterable ? others(heldInText(object)) : heldInText(object)));
  }

  /** Those of them whose getters a conversion or the console can run, which no read in the file tells. */
  runGetters(): readonly AbstractObject[] {
    return [...[...this.becomeText()].filter(convertsHeld), ...objectsOf(this.#ownWriters())];
  }

  /** Whether an object made by `code`, a function or class of the file, can become text. So can one handed out. */
  textsOfFunctions(): (code: ts.Node) => boolean {
    const converted = new Set([...this.becomeText(), ...this.#withHeld(new Set(objectsOf(this.#unpacked)))]);
    const kept = new Set<ts.Node | string>();
    // The text of an instance is not that of its class. Code outside the file finds the class through one that it gets.
    for (const object of this.flow.objects())
      if (object.isHandedOut || (object.code && converted.has(object))) kept.add(object.origin.at);
    return (code) => kept.has(code);
  }

  /** What the functions give that the file stored under `name`. */
  readonly #givenBy = (object: AbstractObject, name: string): Known =>
    join(...objectsOf(object.added(name)).map((fn) => this.#resultsOf(fn)));

  #resultsOf({ origin: { at } }: AbstractObject): Known {
    if (typeof at === "string" || !isFunction(at)) return NONE;
    const { contexts, functions } = this.flow;
    const given = ({ result, yielded }: ReturnType<typeof functions.activation>): Known => join(result, yielded);
    const resultHere = (): Known => (functions.isReached(at) ? given(functions.activation(at)) : NONE);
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

/** What of that can be part of its text. */
const heldInText = (object: AbstractObject): Known =>
  object.isBuiltIn || !convertsHeld(object) ? NONE : heldByChain(object);

/** `found`, and all that `taken` gives for one of them. */
function closure(found: Set<AbstractObject>, taken: (object: AbstractObject) => Known): ReadonlySet<AbstractObject> {
  for (const object of found) for (const each of objectsOf(taken(object))) found.add(each);
  return found;
}
