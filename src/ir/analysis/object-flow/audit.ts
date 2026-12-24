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
import { isNullish, join, type Known, objectsOf, open, type Provenance, type Type } from "./known.js";
import { ANY, type AbstractObject, type Arguments, argumentsFrom, type Key } from "./objects.js";

export const GLOBAL_OBJECT = "globalThis";

/** Objects that the code did not make and others use too: the paths of built-in ones, and where unknown ones come from. */
export interface Shared {
  readonly builtIns: readonly string[];
  readonly from?: Provenance;
}

export type Finding = { readonly at: tsTypes.Node } & (
  | {
      readonly kind: "change";
      readonly of: Shared;
      /** The name of the property, `[?]` for one that the code does not spell, or undefined for the object as a whole. */
      readonly key?: string;
      /** The code changes one of these objects whenever it runs, and never one of its own. */
      readonly isCertain: boolean;
    }
  /** Runs a text as code. */
  | { readonly kind: "code" }
  /** Hands such an object to a function that is not known. */
  | { readonly kind: "pass"; readonly of: Shared }
  /** Reads a global name, or asks the host for a module. */
  | { readonly kind: "use"; readonly name: string }
);

/** Methods that change the object they run on, but have no row in a table that says so. */
const CHANGES_ITS_OBJECT =
  /^(__define[GS]etter__|add|clear|copyWithin|delete|fill|pop|push|reverse|set\w*|shift|sort|splice|unshift)$/;

/** Keys that can lead from any object to a class or a prototype, or from a function to its caller. */
const LEADS_AWAY: ReadonlySet<Key> = new Set<Key>([
  "__proto__",
  "constructor",
  "prototype",
  "caller",
  "arguments",
  "callee",
]);

const pathOf = ({ origin: { at } }: AbstractObject): string => at as string;
const isPrototype = (path: string): boolean => path === GLOBAL_OBJECT || path.endsWith(".prototype");

export class Audit {
  /**
   * With `isKeyGuarded`, the audit counts on a guard at run time: a key that the code does not spell finds only what the
   * program or its caller has stored, and nothing that the language itself gives an object or its prototypes.
   */
  constructor(private readonly isKeyGuarded = false) {}

  /** The key can lead to what the language gives an object, such as its prototype. */
  canLeadAway(key: Key): boolean {
    return key === ANY ? !this.isKeyGuarded : LEADS_AWAY.has(key);
  }

  /** What the property `key` of an unknown object is. */
  propertyOf({ open: unknown }: Known, key: Key, at = unknown?.at): Known {
    const from = unknown && !unknown.from && this.canLeadAway(key) ? "reached" : undefined;
    return { types: new Set<Type>(), open: from ? { reason: `property ${String(key)}`, at: at!, from } : unknown };
  }

  readonly #findings = new Map<tsTypes.Node, Map<string, Finding>>();

  /** A later round knows more, so what it finds replaces what was found at the same place before. */
  #add(finding: Finding, identity = ""): void {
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
    const of = sharedIn(changed);
    if (!of) return;
    const own = [...changed.types].filter((type) => (typeof type !== "string" ? !type.isBuiltIn : !isNullish(type)));
    const isCertain = own.length === 0 && key !== ANY && (!changed.open || changed.open.from === "host");
    const name = key === undefined || typeof key === "string" ? key : "[?]";
    this.#add({ kind: "change", at, of, key: name, isCertain }, name);
  }

  /** A call of the method `key` on `self`, which nothing else is known of. */
  callMethod({ open: unknown }: Known, key: Key, at: tsTypes.Node): void {
    if (!unknown?.from || unknown.from === "host") return;
    if (key === ANY || (typeof key === "string" && CHANGES_ITS_OBJECT.test(key)))
      this.change({ types: new Set(), open: unknown }, key, at);
  }

  /** A function that is not known gets the values. */
  #pass(values: Known, at: tsTypes.Node): void {
    const of = sharedIn(values);
    // A constructor is handed on to be used, as in `inherits(F, Array)`.
    if (of && ((of.from && of.from !== "host") || of.builtIns.some(isPrototype))) this.#add({ kind: "pass", at, of });
  }

  /** What a call of `callee`, of which nothing is known, gives. */
  called(callee: Known, args: Arguments, at: tsTypes.Node): Known {
    const from = callee.open?.from ?? (callee.types.has("Function") ? "reached" : undefined);
    if (from === "code") this.#add({ kind: "code", at });
    const passed = argumentsFrom(args, 0);
    // What the caller gives may go back to its own functions, but not the prototypes of the language.
    this.#pass(from ? passed : { types: passed.types }, at);
    if (from === "host" && isTimer(at) && args.listed[0]?.types.has("string")) this.#add({ kind: "code", at });
    if (from === "host" && isRequire(at)) {
      this.use(`module ${at.arguments[0]?.getText() ?? ""}`, at);
      return callee;
    }
    // Among what a key leads to is `Function`, which gives a function for a text.
    return open("result of a function that the file does not create", at, from === "reached" ? "code" : undefined);
  }

  /** The built-in function at `path` runs. */
  calledBuiltIn(path: string, args: Arguments, at: tsTypes.Node): void {
    if (CALLS_BACK.has(path)) this.#pass(argumentsFrom(args, 0), at);
  }

  /** What the built-in function at `path` makes of `given`, where no table describes it, comes from. */
  madeBy(path: string, given: Known, at: tsTypes.Node): Provenance | undefined {
    if (FINDS_ACCESSOR.test(path)) return "reached";
    const all = reachable(given);
    this.#pass(all, at);
    if (MAKES_NEW.has(path)) return undefined;
    return all.open?.from ?? (objectsOf(all).some(({ isBuiltIn }) => isBuiltIn) ? "reached" : undefined);
  }

  /** `Function(…)` or `eval(…)`; undefined where the text is known to give the global object. */
  runText(args: Arguments, at: tsTypes.Node): Known | undefined {
    const [text, ...others] = ts.isCallExpression(at) || ts.isNewExpression(at) ? (at.arguments ?? []) : [];
    if (text && others.length === 0 && ts.isStringLiteralLike(text) && /^return this;?$/.test(text.text.trim()))
      return undefined;
    this.#add({ kind: "code", at });
    return open("what a text gives as code", at, "code");
  }

  use(name: string, at: tsTypes.Node): void {
    this.#add({ kind: "use", at, name }, name);
  }
}

/** Functions without a table whose result is all new. */
const MAKES_NEW: ReadonlySet<string> = new Set(["JSON.parse", "structuredClone"]);
/** Their tables give what they return, and not that a callback gets the arguments. */
const CALLS_BACK: ReadonlySet<string> = new Set(["JSON.stringify", "FinalizationRegistry.prototype.register"]);
/** Gives the accessor of `__proto__` too. */
const FINDS_ACCESSOR = /\.__lookup[GS]etter__$/;

/** The values, and all that is stored in the objects among them. */
function reachable(values: Known): Known {
  const seen = new Set<AbstractObject>();
  const visit = (known: Known): Known[] => [
    known,
    ...objectsOf(known).flatMap((object) => {
      if (seen.has(object) || object.isBuiltIn) return [];
      seen.add(object);
      return visit(object.held());
    }),
  ];
  return join(...visit(values));
}

const isRequire = (at: tsTypes.Node): at is tsTypes.CallExpression =>
  ts.isCallExpression(at) && ts.isIdentifier(at.expression) && at.expression.text === "require";

const isTimer = (at: tsTypes.Node): boolean =>
  ts.isCallExpression(at) && ts.isIdentifier(at.expression) && /^set(Timeout|Interval)$/.test(at.expression.text);

function sharedIn(value: Known): Shared | undefined {
  const builtIns = objectsOf(value).filter(({ isBuiltIn }) => isBuiltIn);
  const from = value.open?.from;
  return builtIns.length > 0 || from ? { builtIns: builtIns.map(pathOf), from } : undefined;
}
