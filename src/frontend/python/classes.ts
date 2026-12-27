// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A class of the program as a type: its instances are the structs that JavaScript's sealed classes use too. */
import type { IrClassFieldDescriptor, IrType } from "../../ir/core/types.js";
import type { IrClassId } from "../../shared/contracts/ir-identity.js";
import type { PythonFunction, PythonModule } from "./module.js";
import { refuse } from "./diagnostics.js";
import { type StructTypes, structTypes } from "./structs.js";
import type { ClassDefinition, FunctionDefinition, Node } from "./syntax.js";
import { EXTERNREF, OBJECT, ReferenceType, type ResultType, ownStorage, type ValueType } from "./types.js";

/** The special methods whose meaning this frontend knows, and what they return. */
export const SPECIAL_METHODS: ReadonlyMap<string, ResultType> = new Map([
  ["__init__", "None"],
  ["__lt__", "bool"],
  ["__str__", "str"],
  ["__repr__", "str"],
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

  /** Its instances only hold the object of another language that they stand for. */
  get isForeign(): boolean {
    return this.definition.isForeign === true;
  }

  knows(field: string): boolean {
    return this.fields.has(field);
  }

  /** The type of a field as far as it is known now. */
  field(name: string): ValueType | undefined {
    if (this.isForeign) return this.accessor("get", name)?.returns as ValueType | undefined;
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
    if (this.hasMethod(name)) refuse(`'${name}' is a field and a method`, at);
    const storage = ownStorage(type);
    this.fields.set(name, type);
    this.layout.push({ name, type: storage });
    this.contents.push(storage);
  }

  /** Python calls a method with two underscores in front by itself, or gives it another name. */
  private checkSpecial(definition: FunctionDefinition): void {
    const { name } = definition;
    if (!name.startsWith("__")) return;
    if (!SPECIAL_METHODS.has(name)) refuse(`the method '${name}' is not supported`, definition);
    // What it is without types depends on the fields.
    if (!this.hasVersions(name)) this.checkSignature(this.method(name)!);
  }

  private checkSignature({ definition, parameters, returns }: PythonFunction): void {
    const { name } = definition;
    const result = SPECIAL_METHODS.get(name);
    // An object is checked where Python calls the method (`callSpecial`).
    if (result && returns !== result && (returns !== OBJECT || definition.returns))
      refuse(`${name} has to return ${result}`, definition);
    if (name === "__lt__" && (parameters.length !== 2 || parameters[1] !== this))
      refuse(`${name} takes the instance and another ${this}`, definition);
    if (result === "str" && parameters.length > 1) refuse(`${name} takes the instance alone`, definition);
  }

  hasMethod(name: string): boolean {
    return this.module.definition(methodName(this.definition.name, name)) !== undefined;
  }

  method(name: string): PythonFunction | undefined {
    const own = methodName(this.definition.name, name);
    if (!this.hasVersions(name)) return this.module.function(own);
    const { parameters } = this.module.definition(own) as FunctionDefinition;
    // Python calls the special ones with instances of the class.
    const types = parameters.map(({ annotation }) => (annotation ? this.module.typeOf(annotation) : this));
    const found = this.module.version(own, types);
    this.checkSignature(found);
    return found;
  }

  /** Whether each call of the method says what types its parameters have. The places of `__init__` have one type each. */
  private hasVersions(name: string): boolean {
    return name !== "__init__" && this.module.isUntyped(methodName(this.definition.name, name));
  }

  /** What reads or writes a field of a foreign class. */
  accessor(kind: "get" | "set", field: string): PythonFunction | undefined {
    return this.method(`${kind} ${field}`);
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
