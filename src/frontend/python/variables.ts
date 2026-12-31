// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The local variables of a function, and where their values are. */
import type { PythonValue } from "./body.js";
import type { BodyOwner, ModuleVariable } from "./module.js";
import { assignedNames, changingNames } from "./names.js";
import type { ValueType } from "./types.js";

export type Place = { readonly type: ValueType } & (
  | { readonly kind: "slot"; readonly slot: number }
  | { readonly kind: "global"; readonly ref: ModuleVariable["ref"] }
  | { readonly kind: "value"; readonly value: PythonValue }
);

interface Variable {
  /** How often the text assigns it. */
  readonly assignments: number;
  /** One for each type of its values, of which only a function without types has several. */
  readonly places: readonly Place[];
}

/** Those of the module's own code are the module's; it has none by itself, except in a comprehension. */
export class LocalVariables {
  private readonly variables = new Map<string, Variable>();
  private readonly globals: ReadonlySet<string>;
  /** Those that get a value more than once. */
  private readonly changing: Set<string>;

  constructor(owner: BodyOwner | undefined) {
    const { parameters = [], body = [] } = owner?.definition ?? {};
    const names = assignedNames(body);
    this.globals = new Set(names.globals);
    this.changing = new Set([
      ...changingNames(body),
      ...parameters.flatMap(({ name }) => (names.locals.includes(name) ? name : [])),
    ]);
    for (const name of [...parameters.map((parameter) => parameter.name), ...names.locals])
      if (!this.globals.has(name)) {
        const { assignments, places } = this.variables.get(name) ?? { assignments: 0, places: [] };
        this.variables.set(name, { assignments: assignments + 1, places });
      }
  }

  get names(): readonly string[] {
    return [...this.variables.keys()];
  }

  has(name: string): boolean {
    return this.variables.has(name);
  }

  /** Whether a `global` statement says that `name` is a variable of the module. */
  isGlobal(name: string): boolean {
    return this.globals.has(name);
  }

  isAssignedOnce(name: string): boolean {
    return this.variables.get(name)?.assignments === 1;
  }

  canChange(name: string): boolean {
    return this.changing.has(name);
  }

  placesOf(name: string): readonly Place[] {
    return this.variables.get(name)?.places ?? [];
  }

  add(name: string, place: Place): void {
    const variable = this.variables.get(name)!;
    this.variables.set(name, { ...variable, places: [...variable.places, place] });
  }

  /** Have new variables `names`, assigned once, until the function that this answers is called. */
  hide(names: ReadonlySet<string>): () => void {
    const outside = [...names].map((name) => [name, this.variables.get(name)] as const);
    for (const name of names) {
      this.variables.set(name, { assignments: 1, places: [] });
      this.changing.add(name);
    }
    return () => {
      for (const [name, variable] of outside)
        if (variable) this.variables.set(name, variable);
        else this.variables.delete(name);
    };
  }
}
