// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) JavaScript that makes a value with which the code can do what it does, for the analysis to read; it never runs.
import type ts from "typescript";
import { isTypedArray, kindsOf, propertiesOf, withSame } from "../ir/analysis/value-uses/guessed-kinds.js";
import type { UseGraph } from "../ir/analysis/value-uses/use-graph.js";
import type { Kind, ValueUses } from "../ir/analysis/value-uses/value-uses.js";
import { BOOLEAN, either, NUMBER, STRING, UNKNOWN } from "./declared-values.js";

/** Values beyond this number are unknown: every one is code to analyse. */
const MAX_VALUES = 400;

const SIMPLE: Partial<Record<Kind, string>> = {
  number: NUMBER,
  string: STRING,
  boolean: BOOLEAN,
  date: "new Date()",
};

export class UsableValues {
  /** The function that makes a value, by the uses that it is for. */
  readonly #makers = new Map<string, string>();
  /** The calls of those functions, by what they return. */
  readonly #calls = new Map<string, string>();
  readonly #numbers = new Map<ValueUses, number>();

  constructor(readonly graph: UseGraph) {}

  /** The functions that the values call. */
  get makers(): readonly string[] {
    return [...this.#calls].map(([value, call]) => `function ${call} { return ${value}; }`);
  }

  ofBinding(declaration: ts.Declaration): string {
    return this.#of([this.graph.ofBinding(declaration)]);
  }

  /** One that all of `reads` give. */
  ofReads(reads: readonly ts.Expression[]): string {
    return this.#of([this.graph.ofReads(reads)]);
  }

  /** One value for all the uses together. */
  #of(uses: readonly ValueUses[]): string {
    const all = withSame(uses);
    const properties = propertiesOf(all);
    const kinds = kindsOf(all, properties.size > 0);
    const values = [...kinds].map((kind) => {
      if (isTypedArray(kind)) return `new ${kind}()`;
      const simple = SIMPLE[kind];
      if (simple) return simple;
      return this.#made(all, kind, () => {
        if (kind === "function") return this.#functionOf(all);
        if (kind !== "object") return `[${this.#ofParts(all, "elements")}]`;
        const entries = [...properties].map(([name, each]) => `${JSON.stringify(name)}: ${this.#of(each)}`);
        if (entries.length === 0 && [...all].some((each) => each.elements))
          entries.push(`[${STRING}]: ${this.#ofParts(all, "elements")}`);
        return `{ ${entries.join(", ")} }`;
      });
    });
    return either(values);
  }

  #ofParts(all: ReadonlySet<ValueUses>, part: "result" | "elements"): string {
    return this.#of([...all].flatMap((each) => each[part] ?? []));
  }

  /** Calls the functions that it gets. */
  #functionOf(all: ReadonlySet<ValueUses>): string {
    const callbacks = [...all].flatMap((each) => each.callbacks);
    const count = Math.max(0, ...callbacks.map(({ position }) => position + 1));
    const names = Array.from({ length: count }, (_, index) => `given${index}`);
    const calls = callbacks.map(
      ({ position, parameters }) => `given${position}(${parameters.map((each) => this.#of([each])).join(", ")});`,
    );
    const result = this.#ofParts(all, "result");
    return `function (${names.join(", ")}) { ${[...new Set(calls)].join(" ")} return ${result}; }`;
  }

  /** A call of the function that makes the value: a value can contain itself. */
  #made(all: ReadonlySet<ValueUses>, kind: string, write: () => string): string {
    const key = `${kind} ${[...all].map((each) => this.#numberOf(each)).sort((a, b) => a - b)}`;
    const known = this.#makers.get(key);
    if (known) return known;
    if (this.#calls.size >= MAX_VALUES) return UNKNOWN;
    const call = `usable${this.#makers.size}()`;
    this.#makers.set(key, call);
    const value = write();
    // One that contains itself has its own call in it, and is like no other.
    const same = this.#calls.get(value) ?? call;
    this.#calls.set(value, same);
    this.#makers.set(key, same);
    return same;
  }

  #numberOf(uses: ValueUses): number {
    const number = this.#numbers.get(uses) ?? this.#numbers.size;
    this.#numbers.set(uses, number);
    return number;
  }
}
