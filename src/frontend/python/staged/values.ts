// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a Python expression is worth while the program is translated: a value known now, or a variable of the residual program. */
import type { ClassDefinition, FunctionDefinition, Node, Parameter, Statement } from "../syntax.js";
import type { Scope } from "./scope.js";

export type ScalarType = "int" | "float" | "bool" | "str";

export type Constant =
  | { readonly kind: "int" | "float"; readonly value: number }
  | { readonly kind: "bool"; readonly value: boolean }
  | { readonly kind: "str"; readonly value: string };

/** A variable of the residual program, which has its value only when that runs. */
export interface Dynamic {
  readonly kind: "dynamic";
  readonly type: ScalarType | "list[int]" | "list[float]" | "list[str]";
  readonly name: string;
}

export type Scalar = Constant | Dynamic;

export interface None {
  readonly kind: "none";
}

export interface Tuple {
  readonly kind: "tuple";
  readonly items: readonly Value[];
}

export interface Slice {
  readonly kind: "slice";
  readonly start: Value;
  readonly stop: Value;
  readonly step: Value;
}

export interface Range {
  readonly kind: "range";
  readonly start: Scalar;
  readonly stop: Scalar;
  readonly step: Scalar;
}

/** The values of a changeable object, all of which `Heap` writes. */
export class Cells extends Map<string, Value> {
  private static count = 0;
  /** Later objects have higher numbers. */
  readonly born = Cells.count++;

  static get next(): number {
    return Cells.count;
  }
}

export class ListObject {
  readonly kind = "list";
  /** One tuple, under `items`. */
  readonly cells: Cells;
  constructor(items: readonly Value[]) {
    this.cells = new Cells([["items", tuple(items)]]);
  }
  get items(): readonly Value[] {
    return (this.cells.get("items") as Tuple).items;
  }
}

/** A dict, or a set, whose values are None. */
export class DictObject {
  readonly cells: Cells = new Cells();
  /** The key that each name in `cells` stands for. */
  readonly keys = new Map<string, Value>();
  constructor(readonly kind: "dict" | "set" = "dict") {}
}

/** What `iter`, `zip` or a generator gives: each value once. Its state is in cells, so that the heap can undo it. */
export class IteratorObject {
  readonly kind = "iterator";
  constructor(
    readonly name: string,
    readonly next: (at: Node) => Value | undefined,
  ) {}
}

/** What `keys()`, `values()` and `items()` of a dict give, which follows the dict. */
export interface View {
  readonly kind: "view";
  readonly name: string;
  readonly of: DictObject;
  readonly read: () => readonly Value[];
}

export class ClassObject {
  readonly kind = "class";
  readonly cells: Cells = new Cells();
  /** The names with an annotation in the class itself. */
  readonly annotated: string[] = [];
  /** Its instances are compared and joined by their attributes, which never change. */
  isValue: boolean;
  constructor(
    readonly name: string,
    readonly bases: readonly ClassObject[],
    readonly definition?: ClassDefinition,
  ) {
    this.isValue = bases.some(({ isValue }) => isValue);
  }

  /** The class with those it extends, in the order in which Python looks for a name. */
  get order(): readonly ClassObject[] {
    return [this, ...this.bases.flatMap(({ order }) => order)];
  }

  find(name: string): Value | undefined {
    for (const { cells } of this.order) if (cells.has(name)) return cells.get(name);
    return undefined;
  }
}

export class Instance {
  readonly kind = "instance";
  readonly cells: Cells = new Cells();
  constructor(readonly type: ClassObject) {}
}

export class FunctionObject {
  readonly kind = "function";
  /** The class it is a method of. */
  owner: ClassObject | undefined;
  constructor(
    readonly name: string,
    readonly parameters: readonly Parameter[],
    readonly defaults: ReadonlyMap<string, Value>,
    readonly body: readonly Statement[],
    readonly scope: Scope,
    readonly definition: FunctionDefinition | Node,
  ) {}
}

export interface Method {
  readonly kind: "method";
  readonly self: Value;
  readonly callee: Value;
}

/** `super()` in a method of `owner`. */
export interface Super {
  readonly kind: "super";
  readonly self: Value;
  readonly owner: ClassObject;
}

/** `@property`, `@classmethod` and `@staticmethod`. */
export interface Descriptor {
  readonly kind: "descriptor";
  readonly role: "property" | "classmethod" | "staticmethod";
  readonly callee: Value;
}

export interface Arguments {
  readonly values: readonly Value[];
  readonly keywords: ReadonlyMap<string, Value>;
}

export interface Builtin {
  readonly kind: "builtin";
  readonly name: string;
  readonly call: (args: Arguments, at: Node) => Value;
}

export class ModuleObject {
  readonly kind = "module";
  constructor(
    readonly name: string,
    readonly cells: Cells,
    /** Of a module that nobody has, the first use of a name is refused. */
    readonly origin: "program" | "library" | "absent",
  ) {}
}

export type Value =
  | Scalar
  | None
  | Tuple
  | Slice
  | Range
  | ListObject
  | DictObject
  | IteratorObject
  | View
  | ClassObject
  | Instance
  | FunctionObject
  | Method
  | Descriptor
  | Builtin
  | ModuleObject
  | Super
  | { readonly kind: "ellipsis" };

export const NONE: None = { kind: "none" };
export const tuple = (items: readonly Value[]): Tuple => ({ kind: "tuple", items });
export const int = (value: number): Constant => ({ kind: "int", value });
export const float = (value: number): Constant => ({ kind: "float", value });
export const bool = (value: boolean): Constant => ({ kind: "bool", value });
export const str = (value: string): Constant => ({ kind: "str", value });

const SCALARS: ReadonlySet<string> = new Set(["int", "float", "bool", "str"]);

export const isConstant = (value: Value): value is Constant => SCALARS.has(value.kind);

export const isScalar = (value: Value): value is Scalar =>
  isConstant(value) || (value.kind === "dynamic" && SCALARS.has(value.type));

/** `int` for a constant and for a variable of that type; the name of the class for an instance. */
export function typeName(value: Value): string {
  if (value.kind === "dynamic") return value.type;
  if (value.kind === "instance") return value.type.name;
  if (value.kind === "iterator" || value.kind === "view") return value.name;
  return value.kind === "none" ? "NoneType" : value.kind;
}

export const isNumber = (value: Value): value is Scalar => ["int", "float", "bool"].includes(typeName(value));

/** Whether both are surely the same value, or the same object. */
export function isSame(left: Value, right: Value): boolean {
  if (left === right) return true;
  if (left.kind !== right.kind) return false;
  if (isConstant(left)) return Object.is(left.value, (right as Constant).value);
  if (left.kind === "none" || left.kind === "ellipsis") return true;
  if (left.kind === "dynamic") return left.name === (right as Dynamic).name;
  if (left.kind === "tuple") {
    const { items } = right as Tuple;
    return left.items.length === items.length && left.items.every((item, index) => isSame(item, items[index]!));
  }
  if (left.kind !== "instance" || !left.type.isValue || left.type !== (right as Instance).type) return false;
  const { cells } = right as Instance;
  return (
    left.cells.size === cells.size &&
    [...left.cells].every(([name, value]) => cells.has(name) && isSame(value, cells.get(name)!))
  );
}
