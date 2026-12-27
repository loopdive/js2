// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The names a module defines: its functions, its classes and its variables. */
import type { IrFunctionBuilder } from "../../ir/builder.js";
import type { IrValueId } from "../../ir/core/nodes.js";
import type { IrFuncRef, IrGlobalRef } from "../../ir/core/value-references.js";
import type { IrClassId } from "../../shared/contracts/ir-identity.js";
import { InstanceType, isInstance, methodName } from "./classes.js";
import { refuse } from "./diagnostics.js";
import { boundNames, returnsValue } from "./names.js";
import { isObjectType } from "./objects/names.js";
import type { ObjectRuntime } from "./objects/runtime.js";
import type {
  Annotation,
  ClassDefinition,
  Definition,
  FunctionDefinition,
  ImportedNames,
  Node,
  Statement,
} from "./syntax.js";
import { requireTypedClass, requireTypedFunction, typeOfParameter } from "./typed-subset.js";
import { isScalar, listOf, OBJECT, type ResultType, type ValueType } from "./types.js";

/** What a function is before it has a place in the program. */
export interface FunctionSignature {
  readonly module: PythonModule;
  /** `f`, or `C.f` for a method. */
  readonly name: string;
  readonly definition: FunctionDefinition;
  readonly parameters: readonly ValueType[];
  readonly returns: ResultType;
  /** The class whose method it is. */
  readonly receiver: InstanceType | undefined;
  /** What `T` stands for in a function of the prelude that is written for lists of any type. */
  readonly element: ValueType | undefined;
}

export interface PythonFunction extends FunctionSignature {
  readonly ref: IrFuncRef;
  /** The names of the module that the body needs: they have to be bound whenever the function is called. */
  readonly needs: Set<string>;
}

export interface ModuleVariable {
  readonly type: ValueType;
  readonly ref: IrGlobalRef;
}

/** Who gives functions, classes and variables their place in the program. */
export interface ModuleStorage {
  /**
   * Throw the exception `name` in the way of the program around the Python code; `message` is a string. Without it an
   * exception ends the program.
   */
  readonly raise: ((builder: IrFunctionBuilder, name: string, message: IrValueId) => void) | undefined;
  /** What `__name__` answers. */
  readonly moduleName: string;
  /** What an import from a file of the program stands for, under its local names. */
  definitionsOf(statement: ImportedNames): readonly Definition[];
  functionRef(signature: FunctionSignature): IrFuncRef;
  /** The function that makes an instance and runs `__init__` on it. */
  constructorRef(type: InstanceType): IrFuncRef;
  variableRef(module: PythonModule, name: string, type: ValueType): IrGlobalRef;
  classId(): IrClassId;
  /** What the program needs of CPython; undefined where it has to do without. */
  readonly objects: ObjectRuntime | undefined;
  /** Translate the body of `callee` now, if that has not begun yet. */
  lower(callee: PythonFunction): void;
}

/** What the variables of a module are known under, beside those of its functions. */
const VARIABLES = "module";

export class PythonModule {
  /** The library modules it imports, by name. */
  readonly imports: ReadonlySet<string>;
  /** Python does not evaluate the annotations: `from __future__ import annotations`. */
  readonly defersAnnotations: boolean;
  /** The variables that its own code assigns, now or later. */
  readonly assigned: ReadonlySet<string>;
  /** The variables whose type the program declares. */
  readonly declared = new Set<string>();
  private readonly definitions = new Map<string, Definition>();
  private readonly functions = new Map<string, PythonFunction>();
  private readonly classes = new Map<string, InstanceType>();
  private readonly variables = new Map<string, ModuleVariable>();

  constructor(
    statements: readonly Statement[],
    private readonly storage: ModuleStorage,
    /** The support code of the frontend itself, which may use the operations of the runtime (`runtime-calls.ts`). */
    readonly isPrelude: boolean,
  ) {
    this.imports = new Set(statements.flatMap((statement) => (statement.kind === "import" ? statement.module : [])));
    this.defersAnnotations = statements.some(({ kind }) => kind === "future");
    this.assigned = new Set(boundNames(statements).variables);
    for (const statement of statements)
      if (statement.kind === "function" || statement.kind === "class") this.define(statement);
      else if (statement.kind === "from") storage.definitionsOf(statement).forEach((each) => this.define(each));
  }

  private define(definition: Definition, name = definition.name): void {
    if (this.definitions.has(name)) refuse(`'${name}' is defined twice`, definition);
    this.definitions.set(name, definition);
    if (definition.kind === "function") requireTypedFunction(definition, this.objects !== undefined);
    else requireTypedClass(definition);
    if (definition.kind === "class")
      for (const method of definition.methods) this.define(method, methodName(name, method.name));
  }

  definition(name: string): Definition | undefined {
    return this.definitions.get(name);
  }

  /** Make every function, method and class that Python defines a part of the program. */
  requireAll(): void {
    for (const [name, definition] of this.definitions)
      if (definition.kind === "class") this.class(name);
      else if (!definition.foreign) this.function(name);
  }

  /** The function `name`, which becomes a part of the program when it is first asked for. */
  function(name: string, element?: ValueType): PythonFunction | undefined {
    const definition = this.definitions.get(name);
    if (definition?.kind !== "function") return undefined;
    const key = element ? `${name}[${element}]` : name;
    let found = this.functions.get(key);
    if (!found) {
      const parameters = definition.parameters.map((each) =>
        each.annotation || !this.objects ? this.typeOf(typeOfParameter(each), element) : OBJECT,
      );
      const undeclared = this.objects && returnsValue(definition.body) ? OBJECT : "None";
      const returns = definition.returns ? this.resultOf(definition.returns, element) : undeclared;
      const [first] = parameters;
      const receiver = name !== definition.name && first && isInstance(first) ? first : undefined;
      const signature = { module: this, name, definition, parameters, returns, receiver, element };
      found = { ...signature, ref: this.storage.functionRef(signature), needs: new Set() };
      this.functions.set(key, found);
    }
    return found;
  }

  class(name: string): InstanceType | undefined {
    const definition = this.definitions.get(name);
    if (definition?.kind !== "class") return undefined;
    let found = this.classes.get(name);
    if (!found) {
      found = new InstanceType(this, definition, this.storage.classId());
      // First, because a field can hold an instance of the same class.
      this.classes.set(name, found);
      found.defineMembers();
    }
    return found;
  }

  constructorRef(type: InstanceType): IrFuncRef {
    return this.storage.constructorRef(type);
  }

  get raise(): ModuleStorage["raise"] {
    return this.storage.raise;
  }

  get objects(): ModuleStorage["objects"] {
    return this.storage.objects;
  }

  /** Whether the variable has to hold objects, as far as that is known. */
  holdsObject(name: string): boolean {
    return this.objects?.knowledge.variablesOf(VARIABLES).has(name) ?? false;
  }

  /** Make the variable one that holds objects, for the next translation. */
  holdObject(name: string): boolean {
    return this.objects!.knowledge.addVariable(VARIABLES, name);
  }

  get moduleName(): string {
    return this.storage.moduleName;
  }

  /** Let `__init__` give the fields of `type` their types. */
  layOut(type: InstanceType): void {
    const initializer = type.method("__init__");
    if (initializer) this.storage.lower(initializer);
  }

  /** `element`: what `T` stands for. */
  typeOf(annotation: Annotation, element?: ValueType): ValueType {
    switch (annotation.kind) {
      case "other":
        return refuse(annotation.detail, annotation);
      case "none":
        return refuse("None is no type of a value", annotation);
      case "quoted":
        return this.typeOf(annotation.type, element);
      case "optional": {
        const type = this.typeOf(annotation.type, element);
        // Every instance can be None.
        return isInstance(type) ? type : refuse(`'${type} | None' is not supported`, annotation);
      }
      case "list": {
        if (this.givesMeaning("list")) refuse("the program gives 'list' another meaning", annotation);
        const inside = this.typeOf(annotation.element, element);
        return listOf(inside) ?? refuse(`a list of ${inside} is not supported`, annotation);
      }
      case "name": {
        const { name } = annotation;
        if (element && name === "T") return element;
        const type = this.class(name);
        if (type) return type;
        if (!this.givesMeaning(name)) {
          if (isScalar(name)) return name;
          if (this.objects && isObjectType(name)) return OBJECT;
        }
        return refuse(`the type '${name}' is not supported`, annotation);
      }
    }
  }

  /** Whether the program itself says what `name` is. */
  private givesMeaning(name: string): boolean {
    return this.definitions.has(name) || this.assigned.has(name);
  }

  private resultOf(annotation: Annotation, element?: ValueType): ResultType {
    if (annotation.kind === "quoted") return this.resultOf(annotation.type, element);
    return annotation.kind === "none" ? "None" : this.typeOf(annotation, element);
  }

  /** The names of its functions and classes, in the order of the text. */
  get defined(): Iterable<string> {
    return this.definitions.keys();
  }

  /** The names that a function assigns through `global`. */
  get changedByFunctions(): ReadonlySet<string> {
    const bodies = [...this.definitions.values()].flatMap((definition) =>
      definition.kind === "function" ? [definition.body] : [],
    );
    return new Set(bodies.flatMap((body) => boundNames(body).globals));
  }

  variable(name: string): ModuleVariable | undefined {
    return this.variables.get(name);
  }

  defineVariable(name: string, type: ValueType, at: Node): ModuleVariable {
    const other = this.definitions.get(name);
    if (other) refuse(`'${name}' is a ${other.kind} and a variable`, at);
    const variable = { type, ref: this.storage.variableRef(this, name, type) };
    this.variables.set(name, variable);
    return variable;
  }

  /** The first name that calling `name` needs, by itself or through what it calls, and that `bound` lacks. */
  unboundFor(name: string, bound: ReadonlySet<string>): string | undefined {
    const seen = new Set([name]);
    for (const needed of seen) {
      if (!bound.has(needed)) return needed;
      for (const next of this.functions.get(needed)?.needs ?? []) seen.add(next);
    }
    return undefined;
  }
}
