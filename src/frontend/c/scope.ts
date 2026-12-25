// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a name means while the parser reads: a type, a constant, or something else that hides one. */
import type { Constant } from "./constants.js";
import type { CType, StructType } from "./types.js";

type Meaning =
  | { readonly type: CType }
  /** One of an `enum`: it has no address. */
  | { readonly enumerator: Constant }
  /** A `const` variable. */
  | { readonly constant: Constant }
  | "other";

export class Scope {
  private readonly names = new Map<string, Meaning>();
  private readonly structs = new Map<string, StructType>();

  constructor(readonly outer?: Scope) {}

  define(name: string, meaning: Meaning): void {
    this.names.set(name, meaning);
  }

  type(name: string): CType | undefined {
    const meaning = this.meaning(name);
    return typeof meaning === "object" && "type" in meaning ? meaning.type : undefined;
  }

  enumerator(name: string): Constant | undefined {
    const meaning = this.meaning(name);
    return typeof meaning === "object" && "enumerator" in meaning ? meaning.enumerator : undefined;
  }

  constant(name: string): Constant | undefined {
    const meaning = this.meaning(name);
    return typeof meaning === "object" && "constant" in meaning ? meaning.constant : undefined;
  }

  /** `struct name`; `defines`: with its members, so that it is a new one if an outer scope has another. */
  struct(name: string, defines: boolean): StructType {
    const known = defines ? this.structs.get(name) : this.knownStruct(name);
    if (known) return known;
    const made: StructType = { kind: "struct", name, members: undefined, size: 0, alignment: 1 };
    this.structs.set(name, made);
    return made;
  }

  private knownStruct(name: string): StructType | undefined {
    return this.structs.get(name) ?? this.outer?.knownStruct(name);
  }

  private meaning(name: string): Meaning | undefined {
    return this.names.get(name) ?? this.outer?.meaning(name);
  }
}
