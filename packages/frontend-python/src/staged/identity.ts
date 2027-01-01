// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Per-evaluation object identities. Retain interned names, but never keep objects alive for id(). */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { raise } from "./errors.js";
import { int, type Value } from "./values.js";

export class Identities {
  private readonly names = new Map<string, Value>();
  private readonly objects = new WeakMap<Value, number>();
  private next = 1;

  intern(value: Value, at: Node): Value {
    if (value.kind === "dynamic") return refuse("intern needs a known string", at);
    if (value.kind !== "str") return raise("TypeError", "intern() argument must be str", at);
    const found = this.names.get(value.value);
    if (found) return found;
    this.names.set(value.value, value);
    return value;
  }

  id(value: Value, at: Node): Value {
    if (value.kind === "dynamic") return refuse("id needs a known object", at);
    if (value.kind === "bool") return int(value.value ? 1 : 2);
    if (value.kind === "int" && value.value >= -5 && value.value <= 256) return int(8 + value.value);
    let id = this.objects.get(value);
    if (id === undefined) this.objects.set(value, (id = 264 + this.next++));
    return int(id);
  }
}
