// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The local variables of a function, and where their values are. */
import type { PythonValue } from "./body.js";
import type { BodyOwner, ModuleVariable } from "./module.js";
import { assignedNames, changingNames } from "./names.js";
import type { Node } from "./syntax.js";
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
  /** What no other variable of the function is known under. */
  readonly key: string;
}

/** Those of the module's own code are the module's; it has none by itself, except in a comprehension. */
export class LocalVariables {
  private readonly variables = new Map<string, Variable>();
  private readonly globals: ReadonlySet<string>;
  /** Those that can have another value when code that has seen them runs again. */
  private readonly changing: Set<string>;

  constructor(owner: BodyOwner | undefined) {
    const { parameters = [], body = [] } = owner?.definition ?? {};
    const names = assignedNames(body);
    this.globals = new Set(names.globals);
    this.changing = new Set([
      ...changingNames(body),
      ...parameters.flatMap(({ name, changes }) => (changes || names.locals.includes(name) ? name : [])),
    ]);
    for (const name of [...parameters.map((parameter) => parameter.name), ...names.locals])
      if (!this.globals.has(name)) {
        const variable = this.variables.get(name) ?? { assignments: 0, places: [], key: name };
        this.variables.set(name, { ...variable, assignments: variable.assignments + 1 });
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

  /** `name`, or another text for a variable of a part of the function that hides one. */
  keyOf(name: string): string {
    return this.variables.get(name)!.key;
  }

  placesOf(name: string): readonly Place[] {
    return this.variables.get(name)?.places ?? [];
  }

  add(name: string, place: Place): void {
    const variable = this.variables.get(name)!;
    this.variables.set(name, { ...variable, places: [...variable.places, place] });
  }

  /** Have new variables `names`, assigned once, for the code at `position` until the function that this answers is called. */
  hide(names: ReadonlySet<string>, { position: { line, column } }: Node): () => void {
    const outside = [...names].map((name) => [name, this.variables.get(name), this.changing.has(name)] as const);
    for (const name of names) {
      this.variables.set(name, { assignments: 1, places: [], key: `${name}@${line}:${column}` });
      this.changing.add(name);
    }
    return () => {
      for (const [name, variable, changes] of outside) {
        if (variable) this.variables.set(name, variable);
        else this.variables.delete(name);
        if (!changes) this.changing.delete(name);
      }
    };
  }
}
