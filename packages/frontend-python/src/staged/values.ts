// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a Python expression is worth while the program is translated: a value known now, or a variable of the residual program. */
import type { ByteArray, MemoryView } from "./buffers.js";
import { refuse } from "../diagnostics.js";
import { NeedsFirstPass, raise } from "./errors.js";
import { expressionsIn, localNames } from "../names.js";
import type { ClassDefinition, FunctionDefinition, Node, Parameter, Statement } from "../syntax.js";
import type { Heap } from "./heap.js";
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

export const sliceParts = ({ start, stop, step }: Slice) => [start, stop, step] as const;

export type Wide = { readonly kind: "wide"; readonly value: bigint };
export interface Range {
  readonly kind: "range";
  readonly start: Scalar | Wide;
  readonly stop: Scalar | Wide;
  readonly step: Scalar | Wide;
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
    if (value?.kind !== "unclear") return value as Value | undefined;
    if (value.loop) throw new NeedsFirstPass(value.loop);
    return refuse(value.detail, value.at);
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
  /** The loop whose first pass would have to run ahead of it. */
  readonly loop?: Node;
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
  /** The key that each name in `cells` stands for, if that is not the name itself. */
  readonly keys = new Map<string, Value>();
  /** Deleted keys can have displaced the remaining integer hashes. */
  deletedKey?: "small" | "other";
  readonly cells: DictCells;
  constructor(
    readonly kind: "dict" | "set" | "frozenset" = "dict",
    /** Those of the instance whose `__dict__` it is. */
    ofInstance?: DictCells,
    /** Of an `OrderedDict`, which can have attributes. */
    readonly attributes?: Cells,
    /** The mutable default_factory descriptor of collections.defaultdict. */
    readonly factory?: Cells,
  ) {
    this.cells = ofInstance ?? new DictCells();
    this.isOfInstance = ofInstance !== undefined;
  }

  /** A dictionary which has served as an object namespace can escape with aliases. */
  isOfInstance: boolean;

  keyOf(name: string): Value {
    return this.keys.get(name) ?? str(name);
  }

  /** The keys in Python's order. */
  inOrder(): readonly Value[] {
    return [...this.cells.keys()].map((name) => this.keyOf(name));
  }

  entries(): readonly (readonly [Value, Value])[] {
    return [...this.cells].map(([name, value]) => [this.keyOf(name), value]);
  }
}

/** What `iter`, `zip` or a generator gives: each value once. Its state is in cells, so that the heap can undo it. */
export class IteratorObject {
  readonly kind = "iterator";
  constructor(
    readonly name: string,
    /** A borrowing consumer finishes before the next advance and cannot retain the value. */
    readonly next: (at: Node, borrowed?: boolean) => Value | undefined,
    /** For a loop of the residual program, which takes them all. */
    readonly places?: Places,
    /** The same values at once, for a function that needs them all. */
    readonly all?: (at: Node) => ListObject,
    /** A sequence iterator keeps the sequence until it first reports exhaustion. */
    readonly retained?: () => Value | undefined,
    readonly cursor?: Cells,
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
  /** What it has for an entry of the dict. */
  readonly pick: (key: Value, value: Value) => Value;
}

export class ClassObject {
  readonly kind = "class";
  readonly cells: Cells = new Cells();
  /** The public type when this is the internal base of a builtin such as tuple. */
  builtin?: Value;
  /** The names with an annotation in the class itself. */
  readonly annotated: string[] = [];
  /** Direct descendants, in definition order. */
  annotationScope?: Scope;
  readonly subclasses = new Cells();
  /** Physical member names stay fixed if a class later rebinds __slots__. */
  slots?: ReadonlySet<string>;
  get variableBase(): ClassObject | undefined {
    return this.order.find((base) => base.builtin && ["int", "bytes", "tuple"].includes(base.name));
  }
  private hasStorage(name: "__dict__" | "__weakref__"): boolean {
    return this.order.some((cls) => (cls.slots ? cls.slots.has(name) : !!cls.definition));
  }
  get hasDict(): boolean {
    return this.hasStorage("__dict__");
  }
  get hasWeakRef(): boolean {
    return this.hasStorage("__weakref__") && !this.variableBase;
  }
  hasSlot(name: string): boolean {
    return this.order.some((cls) => cls.slots?.has(name));
  }
  /** Its instances are compared and joined by their attributes, which never change. */
  isValue: boolean;
  /** The class with those it extends, in the order in which Python looks for a name. */
  private readonly hierarchy = new Cells();
  private readonly initialOrder: readonly ClassObject[];
  private lineage(key: string, initial: readonly ClassObject[]): readonly ClassObject[] {
    if (!this.hierarchy.size) return initial;
    const saved = this.hierarchy.get(key);
    return saved?.kind === "tuple" ? (saved.items as readonly ClassObject[]) : initial;
  }
  get order(): readonly ClassObject[] {
    return this.lineage("order", this.initialOrder);
  }
  get bases(): readonly ClassObject[] {
    return this.lineage("bases", this.initialBases);
  }
  /** Keep hierarchy changes in the same rollback log as ordinary class attributes. */
  replaceBases(heap: Heap, bases: readonly ClassObject[], at: Node): void {
    const order = this.linearize(bases, at);
    heap.set(this.hierarchy, "bases", tuple(bases));
    heap.set(this.hierarchy, "order", tuple(order));
  }
  private linearize(bases: readonly ClassObject[], at: Node | undefined) {
    // Builtin layouts carry object explicitly. Pure Python bases normally
    // leave it implicit. C3 must treat it as a common ancestor of both.
    const lists = bases.map((base) => base.order);
    if (bases.length > 1) {
      const root = lists.map((order) => order.at(-1)!).find((last) => last.name === "object" && !last.definition);
      if (root) for (const [i, order] of lists.entries()) if (!order.includes(root)) lists[i] = [...order, root];
    }
    return [this, ...merged([...lists, bases], bases, at)];
  }
  constructor(
    readonly name: string,
    private readonly initialBases: readonly ClassObject[],
    readonly definition?: ClassDefinition,
    private readonly isLibrary = false,
    readonly qualifiedName = name,
    /** Its own class, if that is one of the program instead of `type`. */
    readonly metaclass: ClassObject | undefined = initialBases.find((base) => base.metaclass)?.metaclass,
  ) {
    this.isValue = initialBases.some(({ isValue }) => isValue);
    this.initialOrder = this.linearize(initialBases, definition);
  }

  /** The library has less than the original, so a name that is missing here may exist there. */
  get isFromLibrary(): boolean {
    return this.order.some(({ isLibrary }) => isLibrary);
  }

  find(name: string): Value | undefined {
    for (const { cells } of this.order) {
      const value = cells.get(name);
      if (value) return value;
    }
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
  private readonly original = new DictObject("dict", new DictCells());
  /** Dictionary replacement must roll back with the other heap writes. */
  namespace?: Cells;
  get dict(): DictObject {
    return (this.namespace?.get("__dict__") as DictObject | undefined) ?? this.original;
  }
  get cells(): DictCells {
    return this.dict.cells;
  }
  slotValues?: Cells;
  container?: ListObject | DictObject;
  iteratorValue?: IteratorObject;
  constructor(
    readonly type: ClassObject,
    readonly tupleValue?: Tuple,
    /** Descriptor subclasses keep their wrapped functions outside __dict__. */
    readonly descriptorSlots?: Cells,
    readonly scalarValue?: PythonComplex | Exclude<Constant, { kind: "bool" }> | ReturnType<typeof bytes>,
  ) {}
  get complexValue() {
    return this.scalarValue && isComplex(this.scalarValue) ? this.scalarValue : undefined;
  }
  get sequenceValue() {
    const v = this.scalarValue;
    return v?.kind === "str" || v?.kind === "bytes" ? v : undefined;
  }
  get strValue() {
    return this.scalarValue?.kind === "str" ? this.scalarValue : undefined;
  }
}

export class Slot extends Instance {
  constructor(
    type: ClassObject,
    readonly owner: ClassObject,
    readonly member: string,
    readonly getter?: (self: Instance, at: Node) => Value,
  ) {
    super(type);
  }
}

interface BodyFacts {
  /** The variables of the function itself. */
  readonly locals: ReadonlySet<string>;
  /** A call only makes something that gives the values of its `yield`s. */
  readonly isGenerator: boolean;
}

/** By the body, which many functions can have in common: one that another function defines is new in each call. */
const bodyFacts = new WeakMap<readonly Statement[], BodyFacts>();

export interface CodeObject {
  readonly sourceText?: string;
  readonly futureFlags: number;
  readonly sourceMode?: "exec" | "eval" | "single";
  readonly fileName?: string;
  readonly kind: "code";
  readonly name: string;
  readonly qualifiedName: string;
  readonly definition: FunctionDefinition | Node;
  readonly parameters: readonly Parameter[];
  readonly body: readonly Statement[];
  readonly free: readonly string[];
}

/** A new compilation unit starts on line one, independently of its caller. */
export function moduleCode(
  fileName: string | undefined,
  futureFlags: number,
  sourceMode: NonNullable<CodeObject["sourceMode"]> = "exec",
  body: readonly Statement[] = [],
  sourceText?: string,
): CodeObject {
  return {
    kind: "code",
    name: "<module>",
    qualifiedName: "<module>",
    definition: { position: { line: 1, column: 1 } },
    parameters: [],
    free: [],
    fileName,
    futureFlags,
    sourceMode,
    sourceText,
    body,
  };
}

export interface ClosureCell {
  readonly kind: "cell";
  readonly bindings: Cells;
  readonly key: string;
}

export class FunctionObject {
  readonly kind = "function";
  /** The class it is a method of. */
  owner: ClassObject | undefined;
  /** Special attributes are descriptors, separate from the user dictionary. */
  readonly properties = new Cells();
  private original?: DictObject;
  get dict(): DictObject {
    return (this.properties.get("__dict__") as DictObject | undefined) ?? (this.original ??= new DictObject());
  }
  get cells(): Cells {
    return this.dict.cells;
  }

  private initialDefaults?: Value;
  get positionalDefaults(): Value {
    const changed = this.properties.get("__defaults__");
    if (changed) return changed;
    if (!this.initialDefaults) {
      const items = this.parameters.flatMap((p) =>
        p.only !== "keyword" && p.standard ? [this.originalDefaults.get(p.name)!] : [],
      );
      this.initialDefaults = items.length ? tuple(items) : NONE;
    }
    return this.initialDefaults;
  }

  private initialKeywords?: Value;
  get keywordDefaults(): Value {
    const changed = this.properties.get("__kwdefaults__");
    if (changed) return changed;
    if (!this.initialKeywords) {
      const dict = new DictObject();
      for (const p of this.parameters) {
        if (p.only === "keyword" && p.standard) dict.cells.set(p.name, this.originalDefaults.get(p.name)!);
      }
      this.initialKeywords = dict.cells.size ? dict : NONE;
    }
    return this.initialKeywords;
  }

  /** Rebinding a code object keeps the function's defaults, matched to the new parameter list. */
  defaultsFor(parameters = this.parameters): ReadonlyMap<string, Value> {
    if (
      parameters === this.parameters &&
      !this.initialKeywords &&
      !this.properties.has("__defaults__") &&
      !this.properties.has("__kwdefaults__")
    )
      return this.originalDefaults;
    const positional = this.positionalDefaults;
    const keywords = this.keywordDefaults;
    const items = positional.kind === "tuple" ? positional.items : [];
    const result = new Map<string, Value>();
    let index = items.length;
    for (let i = parameters.length - 1; i >= 0; i--) {
      const p = parameters[i]!;
      if (p.rest) continue;
      const value =
        p.only === "keyword" ? (keywords.kind === "dict" ? keywords.cells.get(p.name) : undefined) : items[--index];
      if (value) result.set(p.name, value);
    }
    return result;
  }

  constructor(
    readonly name: string,
    readonly parameters: readonly Parameter[],
    private readonly originalDefaults: ReadonlyMap<string, Value>,
    readonly body: readonly Statement[],
    readonly scope: Scope,
    readonly definition: FunctionDefinition | Node,
    readonly qualifiedName: string,
  ) {
    this.properties.set("__module__", scope.module.cells.get("__name__") ?? NONE);
  }

  get isAsync(): boolean {
    return "isAsync" in this.definition && this.definition.isAsync === true;
  }
  /** What only a function that runs needs to know. */
  get facts(): BodyFacts {
    const { body } = this;
    let facts = bodyFacts.get(body);
    if (!facts) {
      facts = {
        locals: new Set([...localNames(body), ...this.parameters.map((p) => p.name)]),
        isGenerator: expressionsIn(body, "yield").length > 0,
      };
      bodyFacts.set(body, facts);
    }
    return facts;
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
  /** Of a property that an assignment can change. */
  readonly setter?: Value;
  readonly deleter?: Value;
  readonly metadata?: Cells;
  readonly getterDoc?: boolean;
}

export interface Arguments {
  readonly values: readonly Value[];
  readonly keywords: ReadonlyMap<string, Value>;
}

export interface Builtin {
  readonly kind: "builtin";
  readonly name: string;
  readonly call: (args: Arguments, at: Node) => Value;
  readonly self?: Value;
  readonly doc?: string;
  /** What the original has under this name is missing here. */
  readonly isAbsent?: boolean;
  readonly intrinsicType?: boolean;
}

export class ModuleObject {
  readonly kind = "module";
  private namespace?: DictObject;
  get dict(): DictObject {
    return (this.namespace ??= new DictObject("dict", this.cells));
  }
  constructor(
    readonly name: string,
    readonly cells: Cells,
    /** Of a module that nobody has, the first use of a name is refused. */
    readonly origin: "program" | "library" | "absent",
    readonly fileName = "unknown location",
    /** A missing export is known to be absent in complete namespaces. */
    readonly hasKnownExports = origin === "program",
  ) {}
}

export function extensionModule(name: string, doc: string): ModuleObject {
  const cells = new Cells([
    ["__name__", str(name)],
    ["__doc__", str(doc)],
  ]);
  return new ModuleObject(name, cells, "library", undefined, true);
}

export interface GenericAlias {
  readonly kind: "generic";
  readonly origin: Value;
  readonly args: readonly Value[];
  readonly unpacked: boolean;
}
export interface AnnotationValue {
  readonly kind: "annotation";
  readonly variable?: "TypeVar" | "TypeVarTuple" | "ParamSpec";
  readonly declared?: boolean;
  readonly constraints?: boolean;
  readonly covariant?: Value;
  readonly contravariant?: Value;
  readonly alias?: { readonly params: Tuple; readonly module: Value; readonly value: () => Value };
  readonly bound?: () => Value;
  readonly defaultType?: () => Value;
  readonly name: string;
  /** Of a union, as `isinstance` takes it. */
  readonly union?: readonly Value[];
}

export interface Complex {
  readonly kind: "complex";
  readonly real: number;
  readonly imag: number;
}

export const complex = (real: number, imag: number): Complex => ({ kind: "complex", real, imag });

export interface LaterComplex {
  readonly kind: "later complex";
  readonly real: Scalar;
  readonly imag: Scalar;
}
export type PythonComplex = Complex | LaterComplex;
export const isComplex = (value: Value): value is PythonComplex =>
  value.kind === "complex" || value.kind === "later complex";
export const component = (z: PythonComplex, part: "real" | "imag"): Scalar =>
  z.kind === "complex" ? float(z[part]) : z[part];

export interface SplitInteger {
  readonly kind: "split integer";
  readonly hi: Scalar;
  readonly lo: Scalar;
}
export type Value =
  | SplitInteger
  | PythonComplex
  | Wide
  | ByteArray
  | MemoryView
  | { readonly kind: "bytes"; readonly value: string }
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
  | CodeObject
  | ClosureCell
  | FunctionObject
  | Method
  | Descriptor
  | Builtin
  | ModuleObject
  | Super
  | GenericAlias
  | AnnotationValue
  | { readonly kind: "NotImplementedType" }
  | { readonly kind: "ellipsis" };

export const NONE: None = { kind: "none" };
export const tuple = (items: readonly Value[]): Tuple => ({ kind: "tuple", items });
export const int = (value: number): Constant => ({ kind: "int", value });
export const float = (value: number): Constant => ({ kind: "float", value });
export const bool = (value: boolean): Constant => ({ kind: "bool", value });
/** The constructor and membership check use different nouns in their range errors. */
export function byteUnit(value: number | boolean, noun: "byte" | "bytes", at: Node): string {
  const code = Number(value);
  if (code < 0 || code > 255) return raise("ValueError", `${noun} must be in range(0, 256)`, at);
  return String.fromCharCode(code);
}

export const bytes = (value: string): Extract<Value, { kind: "bytes" }> => ({ kind: "bytes", value });
const EMPTY_STRING: Constant = { kind: "str", value: "" };
export function docstring(first: Statement | undefined): Constant | undefined {
  return first?.kind === "expression" && first.value.kind === "str" ? str(first.value.value) : undefined;
}

export const str = (value: string): Constant => (value === "" ? EMPTY_STRING : { kind: "str", value });

const SCALARS: ReadonlySet<string> = new Set(["int", "float", "bool", "str"]);

export const isConstant = (value: Stored): value is Constant => SCALARS.has(value.kind);

export const isScalar = (value: Value): value is Scalar => isConstant(value) || value.kind === "dynamic";

/** `int` for a constant and for a variable of that type; the name of the class for an instance. */
export function typeName(value: Value): string {
  if (value.kind === "generic") return "GenericAlias";
  if (value.kind === "annotation")
    return value.variable ?? (value.alias ? "TypeAliasType" : value.union ? "Union" : "annotation");
  if (value.kind === "later complex") return "complex";
  if (value.kind === "wide" || value.kind === "split integer") return "int";
  if (value.kind === "descriptor") return value.role;
  if (value.kind === "dynamic") return value.type;
  if (value.kind === "instance") {
    const { type } = value;
    const module = type.isFromLibrary ? type.find("__module__") : undefined;
    return module?.kind === "str" ? `${module.value}.${type.name}` : type.name;
  }
  if (value.kind === "iterator" || value.kind === "view") return value.name;
  if (value.kind === "dict" && value.factory) return "defaultdict";
  if (value.kind === "dict" && value.attributes) return "OrderedDict";
  return value.kind === "none" ? "NoneType" : value.kind;
}

export const isSet = (value: Value): value is DictObject & { kind: "set" | "frozenset" } =>
  value.kind === "set" || value.kind === "frozenset";

const TYPES: ReadonlySet<string> = new Set(
  "TypeVar TypeVarTuple ParamSpec TypeAliasType Union GenericAlias NoneType cell code defaultdict OrderedDict function method builtin_function_or_method NotImplementedType ellipsis bool bytearray bytes memoryview classmethod complex dict enumerate filter map reversed zip float frozenset int list property range set slice staticmethod str tuple type".split(
    " ",
  ),
);

/** Whether `value` stands for a type: also a function such as `int`, which is a class in Python. */
export const isType = (value: Value): boolean =>
  value.kind === "class" ||
  value.kind === "annotation" ||
  (value.kind === "builtin" && (value.intrinsicType === true || TYPES.has(value.name)));

export const isNumber = (value: Value): value is Scalar =>
  isScalar(value) && ["int", "float", "bool"].includes(typeName(value));

/** Whether both are surely the same value, or the same object. */
export function isSame(left: Value | LaterList, right: Value | LaterList): boolean {
  if (left === right) return true;
  if (left.kind !== right.kind) return false;
  if (left.kind === "wide" && right.kind === "wide") return left.value === right.value;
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
