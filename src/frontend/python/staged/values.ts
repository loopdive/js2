// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a Python expression is worth while the program is translated: a value known now, or a variable of the residual program. */
import { refuse } from "../diagnostics.js";
import { raise } from "./errors.js";
import { localNames } from "../names.js";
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
  readonly type: ScalarType;
  readonly name: string;
}

/** What a list holds that only the residual program knows: a variable of it with a list of its own. */
export interface LaterList {
  readonly kind: "later list";
  readonly element: ScalarType;
  readonly name: string;
}

export type Scalar = Constant | Dynamic;

export interface None {
  readonly kind: "none";
}

export interface Tuple {
  readonly kind: "tuple";
  readonly items: readonly Value[];
  /** Of a class that extends `tuple` and only looks different in a text. */
  readonly shownAs?: string;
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

  override get(name: string): Value | undefined {
    const value = this.peek(name);
    return value?.kind === "unclear" ? refuse(value.detail, value.at) : (value as Value | undefined);
  }

  override has(name: string): boolean {
    return this.get(name) !== undefined;
  }

  /** Also what is no value of the program, or one that it must not use. */
  peek(name: string): Stored | undefined {
    return super.get(name);
  }
}

/** A name whose value, or whether it has one, is only known to the residual program. */
export interface Unclear {
  readonly kind: "unclear";
  readonly detail: string;
  readonly at: Node;
}

/** What `Cells` can hold. */
export type Stored = Value | Unclear | LaterList;

/** The one cell of a list, `items`. */
export class ListCells extends Cells {}

export class ListObject {
  readonly kind = "list";
  readonly cells: ListCells = new ListCells();
  constructor(items: readonly Value[] | LaterList) {
    // Only this class reads it.
    this.cells.set("items", ("kind" in items ? items : tuple(items)) as Tuple);
  }
  get content(): Tuple | LaterList {
    return this.cells.get("items") as Tuple | LaterList;
  }
  /** The content, if it is known how many items there are. */
  get known(): readonly Value[] | undefined {
    const { content } = this;
    return content.kind === "tuple" ? content.items : undefined;
  }
}

export class DictCells extends Cells {}

/** A dict, or a set, whose values are None. */
export class DictObject {
  readonly cells: DictCells = new DictCells();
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
    /** For a loop of the residual program, which takes them all. */
    readonly places?: Places,
    /** The same values at once, for a function that needs them all. */
    readonly all?: (at: Node) => ListObject,
  ) {}
}

/** The values of an iterator by their places, which only the run knows. */
export interface Places {
  /** Whether it is known how many there are. */
  readonly isKnown: boolean;
  /** Whether there is none at `place` any more. */
  readonly isOver: (place: Scalar, at: Node) => Scalar;
  readonly item: (place: Scalar, at: Node) => Value;
  /** Before the first: nothing else can use the iterator from now on. */
  readonly take: (at: Node) => void;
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
  /** The class with those it extends, in the order in which Python looks for a name. */
  readonly order: readonly ClassObject[];
  constructor(
    readonly name: string,
    readonly bases: readonly ClassObject[],
    readonly definition?: ClassDefinition,
    private readonly isLibrary = false,
    readonly qualifiedName = name,
  ) {
    this.isValue = bases.some(({ isValue }) => isValue);
    this.order = [this, ...merged([...bases.map(({ order }) => order), bases], bases, definition)];
  }

  /** The library has less than the original, so a name that is missing here may exist there. */
  get isFromLibrary(): boolean {
    return this.order.some(({ isLibrary }) => isLibrary);
  }

  find(name: string): Value | undefined {
    for (const { cells } of this.order) if (cells.has(name)) return cells.get(name);
    return undefined;
  }
}

/** Python's order of classes (C3): the first class that stands behind another one in no list comes next. */
function merged(
  lists: readonly (readonly ClassObject[])[],
  bases: readonly ClassObject[],
  at: Node | undefined,
): readonly ClassObject[] {
  const left = lists.filter(({ length }) => length);
  if (!left.length) return [];
  const next = left.map(([first]) => first!).find((each) => left.every((list) => list.indexOf(each) < 1));
  if (!next)
    return raise(
      "TypeError",
      `Cannot create a consistent method resolution order (MRO) for bases ${bases.map(({ name }) => name).join(", ")}`,
      at!,
    );
  return [
    next,
    ...merged(
      left.map((list) => list.filter((each) => each !== next)),
      bases,
      at,
    ),
  ];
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
  readonly locals: ReadonlySet<string>;
  constructor(
    readonly name: string,
    readonly parameters: readonly Parameter[],
    readonly defaults: ReadonlyMap<string, Value>,
    readonly body: readonly Statement[],
    readonly scope: Scope,
    readonly definition: FunctionDefinition | Node,
    readonly qualifiedName: string,
  ) {
    this.locals = localNames(body);
  }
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

export const isConstant = (value: Stored): value is Constant => SCALARS.has(value.kind);

export const isScalar = (value: Value): value is Scalar => isConstant(value) || value.kind === "dynamic";

/** `int` for a constant and for a variable of that type; the name of the class for an instance. */
export function typeName(value: Value): string {
  if (value.kind === "dynamic") return value.type;
  if (value.kind === "instance") return value.type.name;
  if (value.kind === "iterator" || value.kind === "view") return value.name;
  return value.kind === "none" ? "NoneType" : value.kind;
}

export const isNumber = (value: Value): value is Scalar => ["int", "float", "bool"].includes(typeName(value));

/** Whether both are surely the same value, or the same object. */
export function isSame(left: Value | LaterList, right: Value | LaterList): boolean {
  if (left === right) return true;
  if (left.kind !== right.kind) return false;
  if (left.kind === "later list") return left.name === (right as LaterList).name;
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
