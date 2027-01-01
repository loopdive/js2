// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A class of the program as a type: its instances are the structs that JavaScript's sealed classes use too. */
import type { IrClassFieldDescriptor, IrType } from "@loopdive/js2-core/ir/core/types.js";
import type { IrClassId } from "@loopdive/js2-core/shared/contracts/ir-identity.js";
import { isMatchArgs } from "./typed-subset.js";
import type { PythonFunction, PythonModule } from "./module.js";
import { NUMBER_METHODS } from "./number-calls.js";
import { refuse } from "./diagnostics.js";
import { getterOf, setterOf, writtenMember } from "./member-names.js";
import { EQUALS_OTHERS } from "./own-equality.js";
import { type StructTypes, structTypes } from "./structs.js";
import type { ClassDefinition, FunctionDefinition, Node } from "./syntax.js";
import { EXTERNREF, hasHash, OBJECT, ReferenceType, type ResultType, ownStorage, type ValueType } from "./types.js";

/** They take the instance and another one. */
const COMPARISONS: readonly string[] = ["__eq__", "__lt__", "__le__", "__gt__", "__ge__"];

/** The special methods whose meaning this frontend knows, and what they return. */
export const SPECIAL_METHODS: ReadonlyMap<string, ResultType> = new Map([
  ["__init__", "None"],
  ...COMPARISONS.map((name) => [name, "bool"] as const),
  ["__str__", "str"],
  ["__repr__", "str"],
  [EQUALS_OTHERS, "bool"],
  ["__hash__", "int"],
  ...NUMBER_METHODS,
]);

/** The field for `InstanceType.addHolder`. */
export const HOLDER = "[[holder]]";

export class InstanceType extends ReferenceType {
  /** An instance or None, which is the null reference: CPython does not check an annotation, so every value can be None. */
  readonly irType: IrType;
  /** An instance that is surely one. */
  readonly present: StructTypes["present"];
  private readonly fields = new Map<string, ValueType>();
  /** Where `__init__` first assigns the fields that nothing declares (`places.ts`). */
  private readonly places = new Map<string, Node>();
  /** The struct's fields. They grow while `__init__` is translated, before the first instance is made. */
  private readonly layout: IrClassFieldDescriptor[] = [];
  private readonly contents: IrType[] = [];

  constructor(
    readonly module: PythonModule,
    readonly definition: ClassDefinition,
    classId: IrClassId,
  ) {
    super();
    const { irType, present } = structTypes(classId, definition.name, this.layout, this.contents);
    this.irType = irType;
    this.present = present;
  }

  /**
   * Give the instances a place for the object that stands for them in JavaScript, which is null at first. Python has no
   * name for it.
   */
  addHolder(): void {
    this.layout.push({ name: HOLDER, type: EXTERNREF });
    this.contents.push(EXTERNREF);
  }

  get fieldNames(): Iterable<string> {
    return this.fields.keys();
  }

  get propertyNames(): readonly string[] {
    const names = new Set(this.definition.methods.map(({ name }) => writtenMember(name)));
    return [...names].filter((name) => this.isProperty(name));
  }

  /** Its instances only hold the object of another language that they stand for. */
  get isForeign(): boolean {
    return this.definition.isForeign === true;
  }

  /** Its fields are not all known yet, or one of them is asked for its hash: an instance in itself says nothing new. */
  private isOpen = true;

  /** Whether its class and all fields that count have a hash. */
  override get canBeKey(): boolean {
    if (this.hasMethod("__hash__")) return true;
    const { hashed } = this.definition.data ?? {};
    if (!hashed || this.isOpen) return hashed !== undefined;
    this.isOpen = true;
    try {
      return hashed.every((name) => hasHash(this.fields.get(name)!));
    } finally {
      this.isOpen = false;
    }
  }

  knows(field: string): boolean {
    return this.fields.has(field);
  }

  /** The type of a field as far as it is known now. */
  field(name: string): ValueType | undefined {
    if (this.isForeign || this.isProperty(name)) return this.accessor("get", name)?.returns as ValueType | undefined;
    if (!this.knows(name)) this.module.layOut(this);
    return this.fields.get(name);
  }

  placeOf(field: string): Node | undefined {
    return this.places.get(field);
  }

  /** What the class itself declares. */
  defineMembers(): void {
    const { fields, methods } = this.definition;
    for (const field of fields) this.defineField(field.name, this.module.typeOf(field.annotation), field);
    this.isOpen = false;
    for (const method of methods) this.checkSpecial(method);
  }

  /** The field that `__init__` first assigns at `at`: what else the program assigns to it can change its type. */
  defineOpenField(name: string, type: ValueType, at: Node): void {
    this.defineField(name, type, at);
    this.places.set(name, at);
  }

  defineField(name: string, type: ValueType, at: Node): void {
    if (name.startsWith("__")) refuse(`the field '${name}' is not supported`, at);
    if (this.knows(name)) refuse(`the field '${name}' is declared twice`, at);
    if (this.hasMethod(name) || this.isProperty(name)) refuse(`'${name}' is a field and a method`, at);
    const storage = ownStorage(type);
    this.fields.set(name, type);
    this.layout.push({ name, type: storage });
    this.contents.push(storage);
  }

  /** Python calls a method with two underscores in front by itself, or gives it another name. */
  private checkSpecial(definition: FunctionDefinition): void {
    const { name } = definition;
    if (name === getterOf(writtenMember(name))) this.checkProperty(writtenMember(name), definition);
    if (!name.startsWith("__") || definition.isWritten) return;
    if (!SPECIAL_METHODS.has(name)) refuse(`the method '${name}' is not supported`, definition);
    // The version for instances needs the fields, so `special` checks it.
    if (name === "__init__" || !this.isUntyped(name)) this.checkSignature(this.method(name)!);
  }

  private checkProperty(name: string, at: Node): void {
    const { returns } = this.accessor("get", name)!;
    if (returns === "None") refuse(`the property '${name}' has to return a value: def ${name}(self) -> int`, at);
    const written = this.accessor("set", name)?.parameters[1] ?? returns;
    if (written !== returns) refuse(`the property '${name}' gives ${returns} and takes ${written}`, at);
  }

  private checkSignature({ definition, parameters, returns }: PythonFunction): void {
    const { name } = definition;
    const result = SPECIAL_METHODS.get(name);
    // A direct obj.__int__() can return anything. Check the result at conversion time.
    if (
      result &&
      !NUMBER_METHODS.has(name) &&
      !definition.canPass &&
      returns !== result &&
      (typeof returns === "string" || definition.returns)
    )
      refuse(`${name} has to return ${result}`, definition);
    if (COMPARISONS.includes(name) && (parameters.length !== 2 || parameters[1] !== this))
      refuse(`${name} takes the instance and another ${this}`, definition);
    if (name !== "__init__" && !COMPARISONS.includes(name) && parameters.length > 1)
      refuse(`${name} takes the instance alone`, definition);
  }

  hasMethod(name: string): boolean {
    return this.module.definition(methodName(this.definition.name, name)) !== undefined;
  }

  isStatic(name: string): boolean {
    const definition = this.module.definition(methodName(this.definition.name, name));
    return definition?.kind === "function" && definition.isStatic === true;
  }

  method(name: string): PythonFunction | undefined {
    return this.module.function(methodName(this.definition.name, name));
  }

  /** A special method, which Python calls with instances of the class. */
  special(name: string): PythonFunction | undefined {
    if (!this.isUntyped(name)) return this.method(name);
    const own = methodName(this.definition.name, name);
    const { parameters } = this.module.definition(own) as FunctionDefinition;
    const types = parameters.map(({ annotation }) => (annotation ? this.module.typeOf(annotation) : this));
    const found = this.module.version(own, types);
    this.checkSignature(found);
    return found;
  }

  /** Whether the program leaves out types of the method `name`. */
  private isUntyped(name: string): boolean {
    return this.module.isUntyped(methodName(this.definition.name, name));
  }

  /** Whether the class has no annotation at all. */
  get isPlain(): boolean {
    const { fields, methods } = this.definition;
    const isPlain = ({ parameters: [, ...others], returns }: FunctionDefinition): boolean =>
      !returns && !others.some(({ annotation }) => annotation);
    return !fields.length && methods.every(isPlain);
  }

  /** The fields that the arguments of a pattern `C(a, b)` stand for. */
  get matched(): readonly string[] {
    const { body, matched = [] } = this.definition;
    const own = body?.find(isMatchArgs);
    if (own?.kind !== "assign") return matched;
    const names = own.value.kind === "tuple" ? own.value.elements : [];
    return names.map((each) =>
      each.kind === "str" ? each.value : refuse("__match_args__ needs the names of fields", each),
    );
  }

  /** What reads or writes a field of a foreign class, or a property. */
  accessor(kind: "get" | "set", field: string): PythonFunction | undefined {
    return this.method(kind === "get" ? getterOf(field) : setterOf(field));
  }

  /** Whether code of the program reads `name`. */
  isProperty(name: string): boolean {
    return !this.isForeign && this.hasMethod(getterOf(name));
  }

  override get key(): string {
    return `${this.module.name}.${this}`;
  }

  override toString(): string {
    return this.definition.name;
  }
}

/** The name of a method among the functions of its module. */
export const methodName = (className: string, method: string): string => `${className}.${method}`;

export const isInstance = (type: ValueType): type is InstanceType => type instanceof InstanceType;
