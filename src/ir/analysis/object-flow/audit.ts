// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9067) What the code of a file can do to objects that it did not make: the global object, the objects of the
// language and those of the host. `program-flow.ts` and the tables of `built-ins/` report here.
//
// With an audit, the analysis drops what it otherwise takes for granted because honest code does not care: a key that
// is not spelled can be `__proto__` or `constructor`, `this` of a sloppy function can be the global object, and a
// value keeps its provenance.
import type tsTypes from "typescript";
import { ts } from "../../../ts-api.js";
import type { FollowedTexts } from "./leading-keys.js";
import type { CallLimit } from "./call-limit.js";
import { From, isNullish, isText, join, keep, type Known, NONE, objectsOf, open, Reason } from "./known.js";
import { ANY, type AbstractObject, type Arguments, argumentsFrom, type Key, SYMBOL } from "./objects.js";
import { handedTo, propertyFrom, reachable, RUNS_ITSELF, type Shared, sharedIn } from "./provenance.js";

export const GLOBAL_OBJECT = "globalThis";
/** (#9859) The names by which some hosts have it too. */
export const HOST_NAMES: ReadonlySet<string> = new Set(["global", "window", "self"]);
export const isGlobalObjectName = (name: string): boolean => name === GLOBAL_OBJECT || HOST_NAMES.has(name);
/** (#9859) In a finding of the kind `reach`: any global, by a key that the code does not spell. */
export const EVERY_GLOBAL = "*";
/** In a finding of the kind `change`: a property whose name the code does not spell. */
export const UNSPELLED_KEY = "[?]";

export type Finding = { readonly at: tsTypes.Node } & (
  | {
      readonly kind: "change";
      readonly of: Shared;
      /** The name of the property, {@link UNSPELLED_KEY}, or undefined for the object as a whole. */
      readonly key?: string;
      /** The code changes one of these objects whenever it runs, and never one of its own. */
      readonly isCertain: boolean;
    }
  /** Runs a text as code. */
  | { readonly kind: "code" }
  /** Hands such an object to a function that is not known and may change it. */
  | { readonly kind: "pass"; readonly of: Shared }
  /** Reads a global name, or asks the host for a module. */
  | { readonly kind: "use"; readonly name: string }
  /**
   * (#9859) Gets a global by a property of the global object, or gives away the means to: `name` is the global, `eval`
   * or `Function` where that function is given away, and `*` for any, which is also what the whole object is.
   */
  | { readonly kind: "reach"; readonly name: string }
);

/** Methods that change the object they run on, but have no row in a table that says so. */
const CHANGES_ITS_OBJECT =
  /^(__define[GS]etter__|add|clear|copyWithin|delete|fill|pop|push|reverse|set\w*|shift|sort|splice|unshift)$/;

/** Modules that run a text as code. */
const RUNS_TEXT = /^(node:)?(vm|module|child_process|worker_threads|inspector(\/promises)?|repl)$|^data:/;

export class Audit {
  readonly #findings = new Map<tsTypes.Node, Map<string, Finding>>();
  /** Of the analysis that the audit is for. */
  limit?: CallLimit;

  /**
   * With `isKeyGuarded`, the audit counts on a guard at run time: a key that the code does not spell finds only what the
   * program or its caller has stored, and nothing that the language itself gives an object or its prototypes.
   *
   * (#9859) With `isHostName`, it also finds which globals the code gets by way of the global object. Each function that
   * other code has can then be called without an object, which makes `this` the global one in sloppy code. The author did
   * not mean that object, so only names of the host count there, and not `this.name` in a constructor.
   */
  constructor(
    private readonly isKeyGuarded = false,
    private readonly isHostName?: (name: string) => boolean,
  ) {}

  get listsReach(): boolean {
    return this.isHostName !== undefined;
  }

  /** Whether code that uses the property `key` of the object asks for that of this object. */
  isMeant(object: AbstractObject, key: Key | undefined): boolean {
    if (!object.isByMistake) return true;
    return typeof key === "string" && (isGlobalObjectName(key) || this.isHostName?.(key) === true);
  }

  /** The key can lead to what the language gives an object, such as its prototype. */
  canLeadAway(key: Key): boolean {
    return key === ANY && !this.isKeyGuarded;
  }

  /** (#10719) Whether the texts of the program tell which keys lead away. Else `canLeadAway` does. */
  readonly followedTexts: FollowedTexts = "none";

  /** (#10692) Whether the finding answers all that the caller asks, which ends the analysis. */
  protected answers(_finding: Finding): boolean {
    return false;
  }

  /** Whether an open value still lists the objects that code outside the file has. */
  readonly tracksObjects: boolean = false;

  /** No value arrives any more. True if the audit draws conclusions from that, which the analysis then follows. */
  settle(): boolean {
    return false;
  }

  /** No code can change the object. */
  isFrozen(_object: AbstractObject): boolean {
    return false;
  }

  /** The code at `node` has the value. */
  seen(_node: tsTypes.Node, value: Known): Known {
    return value;
  }

  /** Nobody but the code at `at` has the value. */
  fresh(value: Known, _at: tsTypes.Node): Known {
    return value;
  }

  /** The code stores the values where the analysis loses them, or code that it does not follow gets them. */
  giving(_values: Known, _at: tsTypes.Node): void {}

  /** What else an error can be that the engine makes where a promise is involved. */
  shared(_at: tsTypes.Node): Known {
    return NONE;
  }

  /** The built-in function at `path` runs, or `new` on it. */
  running(_path: string, _self: Known, _args: Arguments, _at: tsTypes.Node): void {}

  /** The code takes the values one by one, which an iterator remembers. */
  iterating(_values: Known, _at: tsTypes.Node): void {}

  /** The code reads the property, which can be another view of the same memory. */
  reading(_of: Known, _key: Key, _at: tsTypes.Node): void {}

  /** What the property `key` of an unknown object is. */
  propertyOf({ open: unknown }: Known, key: Key): Known {
    if (!unknown) return NONE;
    return open(unknown.reason, unknown.at, propertyFrom(unknown.from, key, !this.isKeyGuarded));
  }

  /** A later round knows more, so what it finds replaces what was found at the same place before. */
  #add(finding: Finding, identity = ""): void {
    if (this.answers(finding)) this.limit?.end();
    if (!this.#findings.has(finding.at)) this.#findings.set(finding.at, new Map());
    this.#findings.get(finding.at)!.set(`${finding.kind} ${identity}`, finding);
  }

  get findings(): Finding[] {
    return [...this.#findings.values()].flatMap((each) => {
      const found = [...each.values()];
      // What only one of several outcomes at a place changes is not certain.
      const isCertain = found.every((finding) => finding.kind !== "change" || finding.isCertain);
      return found.map((finding) => (finding.kind === "change" ? { ...finding, isCertain } : finding));
    });
  }

  /** The code stores, defines or removes the property `key` of these, or changes them in another way. */
  change(changed: Known, key: Key | undefined, at: tsTypes.Node): void {
    const byMistake = objectsOf(changed).find((object) => object.isByMistake);
    const isGlobal = byMistake !== undefined && this.isMeant(byMistake, key);
    const of = sharedIn(changed) ?? (isGlobal ? { builtIns: [GLOBAL_OBJECT], from: [] } : undefined);
    if (!of) return;
    const own = [...changed.types].filter((type) => (typeof type !== "string" ? !type.isBuiltIn : !isNullish(type)));
    const isCertain = own.length === 0 && key !== ANY && (!changed.open || changed.open.from === From.host);
    const name = key === undefined || typeof key === "string" ? key : UNSPELLED_KEY;
    this.#add({ kind: "change", at, of, key: name, isCertain }, name);
  }

  /** A call of the method `key` on something unknown, which may change what it runs on. */
  reportMethod({ open: unknown }: Known, key: Key, at: tsTypes.Node): void {
    const from = (unknown?.from ?? 0) & (From.reached | From.code);
    if (from && (key === ANY || (typeof key === "string" && CHANGES_ITS_OBJECT.test(key))))
      this.change({ types: new Set(), open: { ...unknown!, from } }, key, at);
  }

  /** An unknown function gets the values, and may change them. */
  #pass(values: Known, at: tsTypes.Node): void {
    const of = sharedIn(values);
    if (of) this.#add({ kind: "pass", at, of });
  }

  /** What a call of `callee`, of which nothing is known, gives. */
  reportCall(callee: Known, self: Known, args: Arguments, at: tsTypes.Node): Known {
    const from = this.#reportRun(callee, self, args, at);
    if (from & From.loader) {
      this.#load((at as Partial<tsTypes.CallExpression>).arguments?.[0], at);
      return open("module of the host", at, From.host);
    }
    // Among what a key leads to is `Function`, which gives a function for a text.
    const isText = from & (From.reached | From.code | From.made);
    const isShared = handedTo(callee, argumentsFrom(args, 0)) !== NONE;
    return open(Reason.answer, at, isText ? From.code : isShared ? From.reached : From.given);
  }

  /** What `new` on `callee`, of which nothing is known, gives. */
  reportNew(callee: Known, args: Arguments, at: tsTypes.Node): Known {
    const from = this.#reportRun(callee, { types: new Set() }, args, at);
    // `new f.constructor("…")` makes a function that runs the text.
    if (from & From.reached && [...argumentsFrom(args, 0).types].some(isText)) this.#add({ kind: "code", at });
    const isPlain = !(from & (From.reached | From.code | From.made)) || (args.listed.length === 0 && !args.more);
    const isShared = handedTo(callee, argumentsFrom(args, 0)) !== NONE;
    const own = isPlain ? From.given : From.made;
    return open(Reason.made, at, isShared ? own | From.reached : own);
  }

  #reportRun(callee: Known, self: Known, args: Arguments, at: tsTypes.Node): number {
    const from = callee.open?.from ?? From.reached;
    if (from & (From.code | From.made)) this.#add({ kind: "code", at });
    // The timers of a browser run a text.
    if (from & From.host && isTimer(at) && [...(args.listed[0]?.types ?? [])].some(isText))
      this.#add({ kind: "code", at });
    // The caller has the objects of the language anyway: only what works on any object is a tool to change them.
    if (from & ~(From.given | From.method) || isRunBy(at)) {
      const [target = argumentsFrom(args, 0), ...others] = args.listed;
      this.#pass(withoutMethods(self), at);
      this.#pass(withoutMethods(target), at);
      // A class is handed on to be used, as in `inherits(F, Array)`.
      const rest = join(...others, args.more ?? { types: new Set() });
      this.#pass(withoutMethods(keep(rest, (type) => typeof type === "string" || !type.code)), at);
    }
    return from;
  }

  /** What the built-in function at `path` makes of `given`, where no table describes it, comes from. */
  madeOf(given: Known, at: tsTypes.Node, run: (callbacks: Known, args: Arguments) => Known): number {
    this.passToBuiltIn(given, at);
    const held = reachable(given);
    const callbacks = keep(held, (type) => typeof type !== "string" && type.code !== undefined && !type.isBuiltIn);
    const all = join(held, reachable(run({ types: callbacks.types }, { listed: [], more: held })));
    return (all.open?.from ?? From.given) | (objectsOf(all).some(({ isBuiltIn }) => isBuiltIn) ? From.reached : 0);
  }

  /** The same for a built-in function without a row in the tables. */
  protected passToBuiltIn(values: Known, at: tsTypes.Node): void {
    this.handOver(values, at);
  }

  /** Functions that are not told apart get the values, and all that is stored in them. */
  handOver(values: Known, at: tsTypes.Node): void {
    this.#pass(withoutMethods(keep(reachable(values), (type) => typeof type === "string" || !type.code)), at);
  }

  /** A text that is not known to be harmless runs as code. */
  runText(at: tsTypes.Node): Known {
    this.#add({ kind: "code", at });
    return open(Reason.codeOfText, at, From.code);
  }

  /** `require(…)` or `import(…)`. */
  #load(name: tsTypes.Expression | undefined, at: tsTypes.Node): void {
    this.use(`module ${name?.getText()}`, at);
    if (!name || !ts.isStringLiteralLike(name) || RUNS_TEXT.test(name.text)) this.#add({ kind: "code", at });
  }

  importing(call: tsTypes.CallExpression): void {
    this.#load(call.arguments[0], call);
  }

  /** The code reads the property `key` of the object of the language. */
  readBuiltIn(object: AbstractObject, key: Key, at: tsTypes.Node): void {
    if (object.origin.at !== GLOBAL_OBJECT || (key === ANY && this.isKeyGuarded)) return;
    const name = key === SYMBOL ? "[symbol]" : typeof key === "string" ? key : EVERY_GLOBAL;
    // Such as `@@iterator`, of which the language says what it is.
    if (name.startsWith("@@") && name.slice(2) in Symbol) return;
    if (!isGlobalObjectName(name)) this.#reach(name, at, object);
  }

  /** The code takes every property of the object at once, which asks for no key that a guard could look at. */
  readAll(object: AbstractObject, at: tsTypes.Node): void {
    if (object.origin.at === GLOBAL_OBJECT) this.#reach(EVERY_GLOBAL, at, object);
  }

  /** Code outside the file gets the object of the language. */
  giveBuiltIn(object: AbstractObject, at: tsTypes.Node): void {
    const { at: path } = object.origin;
    const name = path === GLOBAL_OBJECT ? EVERY_GLOBAL : path;
    if (name === EVERY_GLOBAL || name === "eval" || name === "Function") this.#reach(name, at, object);
  }

  #reach(name: string, at: tsTypes.Node, from: AbstractObject): void {
    if (this.listsReach && this.isMeant(from, name)) this.#add({ kind: "reach", at, name }, name);
  }

  use(name: string, at: tsTypes.Node): void {
    this.#add({ kind: "use", at, name }, name);
  }
}

/** What the caller gives, or a module, may go anywhere; only what is reached through a prototype may not. */
function withoutMethods(values: Known): Known {
  const from = (values.open?.from ?? 0) & (From.reached | From.code);
  return { types: values.types, open: from ? { ...values.open!, from } : undefined };
}

const calledName = (at: tsTypes.Node): string | undefined => {
  if (!ts.isCallExpression(at)) return undefined;
  const { expression } = at;
  return ts.isIdentifier(expression)
    ? expression.text
    : ts.isPropertyAccessExpression(expression)
      ? expression.name.text
      : undefined;
};
const isTimer = (at: tsTypes.Node): boolean => /^set(Timeout|Interval)$/.test(calledName(at) ?? "");
/** `f.call(…)`, which runs `f` on any object. */
const isRunBy = (at: tsTypes.Node): boolean => RUNS_ITSELF.has(calledName(at) ?? "");
