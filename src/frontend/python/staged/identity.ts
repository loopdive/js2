// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Per-evaluation object identities. Retain interned names, but never keep objects alive for id(). */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { raise } from "./errors.js";
import { int, isSame, str, typeName, type Value } from "./values.js";

function latin1Character(value: Value): boolean {
  return value.kind === "str" && value.value.length === 1 && value.value.charCodeAt(0) < 256;
}

/** Constant equality also coalesces equal texts during code generation.
 * Python identity observes allocations even for equal strings. */
export function sameObject(left: Value, right: Value): boolean {
  return left.kind === "str" && !latin1Character(left) ? left === right : isSame(left, right);
}

const smallInt = (n: number) => n >= -5 && n <= 256;

export function requireKnownIdentity(left: Value, right: Value, at: Node): void {
  if (left === right || typeName(left) !== typeName(right)) return;
  if (left.kind === "dynamic" || right.kind === "dynamic") {
    if (isSame(left, right)) return;
  } else {
    if (left.kind === "str" || left.kind === "bool" || left.kind === "none" || left.kind === "ellipsis") return;
    if ((left.kind === "int" && smallInt(left.value)) || !isSame(left, right)) return;
  }
  refuse("whether these are the same object is not supported", at);
}

export class Identities {
  private readonly names = new Map<string, Value>();
  private readonly objects = new WeakMap<Value, number>();
  private next = 1;
  private readonly literals = new WeakMap<object, Map<string, Value>>();

  /** CPython shares constants within a compilation unit and interns names. */
  literal(unit: object, text: string): Value {
    let pool = this.names;
    if (/[^a-zA-Z0-9_]/.test(text)) {
      const known = this.literals.get(unit);
      if (known) pool = known;
      else this.literals.set(unit, (pool = new Map()));
    }
    const cached = pool.get(text);
    if (cached) return cached;
    const value = str(text);
    pool.set(text, value);
    return value;
  }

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
    if (value.kind === "int" && smallInt(value.value)) return int(8 + value.value);
    if (latin1Character(value)) value = this.intern(value, at);
    let id = this.objects.get(value);
    if (id === undefined) this.objects.set(value, (id = 264 + this.next++));
    return int(id);
  }
}
