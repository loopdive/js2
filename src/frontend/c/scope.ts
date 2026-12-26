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
  private readonly names = new Map<string, { readonly meaning: Meaning; readonly local: string | undefined }>();
  private readonly structs = new Map<string, StructType>();

  constructor(readonly outer?: Scope) {}

  /** `local`: that of the variable of a function. */
  define(name: string, meaning: Meaning, local?: string): void {
    this.names.set(name, { meaning, local });
  }

  local(name: string): string | undefined {
    return this.known(name)?.local;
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
    return this.known(name)?.meaning;
  }

  private known(name: string): ReturnType<Scope["names"]["get"]> {
    return this.names.get(name) ?? this.outer?.known(name);
  }
}
