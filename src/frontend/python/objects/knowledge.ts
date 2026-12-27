// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What a program needs CPython's objects for, as far as its translation has found that out. A list of numbers can turn
 * out to hold a text far behind the place that made it, so a program is translated again until nothing new comes up.
 */
import { parsePython } from "../parser.js";
import { PRELUDE } from "../prelude.js";
import { type PythonCompileError, refuse } from "../diagnostics.js";
import { OpenType } from "../open-types.js";
import type { Node } from "../syntax.js";
import { OBJECT, type ValueType } from "../types.js";
import { OBJECT_PRELUDE } from "./prelude.js";

/** Thrown where what was found out makes the rest of the translation useless. */
export const TRANSLATE_AGAIN: unique symbol = Symbol("translate again");

/** What the variables of a module are known under, beside those of its functions. */
export const MODULE = "module";

/** A place that changes its type more often than that can hold something that contains it: `self.x = [self.x]`. */
const MAX_CHANGES = 8;

/** More copies of one empty literal or place than any program needs whose types do not grow without end. */
const MAX_COPIES = 50;

export class ObjectKnowledge {
  /** The support code, whose expressions are the same in each translation. */
  readonly prelude = parsePython(PRELUDE + OBJECT_PRELUDE);
  /** The program has objects at all. */
  isUsed = false;
  private isComplete = true;
  /** What came up last concerns more than the function that is being translated. */
  private reachesOthers = false;
  /** The variables that hold `INTEGER` or `OBJECT`, by the function they are in. */
  private readonly variables = new Map<string, Map<string, ValueType>>();
  /** The parts of the text that work on objects, though they could have types, with what is against the types. */
  private readonly reasons = new Map<Node, PythonCompileError>();
  /** `Any` is any object: a value has come up that a type with some known ones cannot hold. */
  isAnyObject = false;
  /** The versions of functions (`../versions.ts`) that return more than was found out at first. */
  private readonly results = new Map<string, ValueType>();
  /** The versions that did not work out, whose calls go to the one for objects. */
  private readonly refused = new Set<string>();
  private isDropped = false;
  /** The types inside of the empty literals (`../open-types.ts`). */
  private readonly inside = new Map<Node, readonly OpenType[]>();
  /** How many versions of functions have a copy of the empty literal at a place of the program. */
  private readonly copies = new Map<string, number>();
  private readonly found = new Map<OpenType, ValueType>();
  /** The parts of types of containers that hold integers of any length. */
  private readonly long = new Map<string, Set<number>>();
  /** Those that this translation asked for and that nothing has told yet. */
  private readonly missing = new Set<OpenType>();

  /** Run `translate` until it learns nothing new. */
  settle<T>(translate: () => T): T {
    for (;;) {
      this.isComplete = true;
      this.reachesOthers = false;
      this.missing.clear();
      try {
        const result = translate();
        if (this.isComplete && !this.missesTypes) return result;
      } catch (thrown) {
        // After something new, any other error can come from what the rest of the program does not know yet.
        if (this.isComplete && !this.missesTypes) throw thrown;
      }
      // Nothing gets there in this program, so any type will do.
      if (this.isComplete) for (const open of this.missing) this.found.set(open, "int");
    }
  }

  /** Run `translate`, which translates one function, until it learns nothing new about that. */
  settleFunction<T>(translate: () => T): T {
    for (;;)
      try {
        return translate();
      } catch (thrown) {
        if (thrown !== TRANSLATE_AGAIN || this.reachesOthers) throw thrown;
      }
  }

  use(): void {
    if (this.isUsed) return;
    this.isUsed = true;
    this.isComplete = false;
  }

  /** No value of the program is an object after all: what needed one is typed by now. Whether that is new. */
  drop(): boolean {
    if (this.isDropped) return false;
    this.isDropped = true;
    this.isUsed = false;
    this.isComplete = false;
    return true;
  }

  /** The types of the `count` parts of the empty literal or the place `at`; undefined if they grow with every translation. */
  openTypes(at: Node, count: number): readonly OpenType[] | undefined {
    let types = this.inside.get(at);
    if (!types) {
      const place = `${at.position.line}:${at.position.column}`;
      const copies = this.copies.get(place) ?? 0;
      if (copies === MAX_COPIES) return undefined;
      this.copies.set(place, copies + 1);
      const first = this.inside.size;
      types = Array.from({ length: count }, (_, index): OpenType => {
        let changes = 0;
        const open = new OpenType(first + index / 2, (type) => {
          this.found.set(open, changes++ < MAX_CHANGES ? type : OBJECT);
          return this.restart();
        });
        return open;
      });
      this.inside.set(at, types);
    }
    return types;
  }

  /** The type of the place `at` (`../places.ts`). */
  openTypeOf(at: Node): OpenType {
    const [open] = this.openTypes(at, 1) ?? refuse("a type that contains itself is not supported", at);
    return open!;
  }

  /** The translation needs the type that `open` stands for, which nothing has told yet. */
  miss(open: OpenType): void {
    this.missing.add(open);
  }

  typeFor(open: OpenType): ValueType | undefined {
    return this.found.get(open);
  }

  /** Let the part `index` of the containers of the type `key` that the program makes hold integers of any length. */
  lengthen(key: string, index: number): void {
    const long = this.long.get(key) ?? new Set();
    if (long.has(index)) return;
    this.long.set(key, long.add(index));
    this.restart();
  }

  longParts(key: string): ReadonlySet<number> | undefined {
    return this.long.get(key);
  }

  /** Types are missing, so an error can come from that. */
  get missesTypes(): boolean {
    return this.missing.size > 0;
  }

  /** What `version` returns, if that is more than its first translation says. */
  resultOf(version: string): ValueType | undefined {
    return this.results.get(version);
  }

  isRefused(version: string): boolean {
    return this.refused.has(version);
  }

  /** Let `version` return values of `type`, which is `INTEGER` or `OBJECT`. */
  widenResult(version: string, type: ValueType): never {
    this.results.set(version, type);
    return this.restart();
  }

  /** Let the version for objects take the calls of `version`, unless what is new by now can be what is against it. */
  refuseVersion(version: string): never {
    if (this.isComplete) this.refused.add(version);
    return this.restart();
  }

  private restart(): never {
    this.isComplete = false;
    this.reachesOthers = true;
    throw TRANSLATE_AGAIN;
  }

  /** `scope`: the function, or `MODULE` for the variables that every function sees. */
  variablesOf(scope: string): ReadonlyMap<string, ValueType> {
    return this.variables.get(scope) ?? new Map();
  }

  /** Let the variable hold values of `type`; an object can be an integer, too. Whether that is new. */
  addVariable(scope: string, name: string, type: ValueType): boolean {
    const known = this.variables.get(scope) ?? new Map<string, ValueType>();
    if (known.get(name) === OBJECT || known.get(name) === type) return false;
    this.variables.set(scope, known.set(name, type));
    this.isComplete = false;
    this.reachesOthers ||= scope === MODULE;
    return true;
  }

  /** Why the typed translation does not take `at`, as far as that is known. */
  reasonFor(at: Node): PythonCompileError | undefined {
    return this.reasons.get(at);
  }

  /** Whether that is new. */
  refuseTypes(at: Node, reason: PythonCompileError): boolean {
    if (this.reasons.has(at)) return false;
    this.reasons.set(at, reason);
    this.isComplete = false;
    return true;
  }

  /** Whether that is new. */
  makeAnyObject(): boolean {
    if (this.isAnyObject) return false;
    this.isAnyObject = true;
    this.isComplete = false;
    this.reachesOthers = true;
    return true;
  }
}
