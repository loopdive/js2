// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The names a module defines: its functions, its classes and its variables. */
import type { IrFunctionBuilder } from "@loopdive/js2-core/ir/builder.js";
import type { IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import type { IrFuncRef, IrGlobalRef } from "@loopdive/js2-core/ir/core/value-references.js";
import type { IrClassId } from "@loopdive/js2-core/shared/contracts/ir-identity.js";
import { InstanceType, isInstance, methodName } from "./classes.js";
import { withoutDecorator } from "./dataclasses.js";
import { PythonCompileError, refuse } from "./diagnostics.js";
import type { IteratorType } from "./iterators.js";
import type { LambdaType } from "./lambda-type.js";
import type { Known } from "./known.js";
import { type Exceptions, exceptionsOf } from "./exceptions.js";
import { COLLECTIONS_MODULE, isOwnCode, libraryNumber, replacedIn } from "./library.js";
import { withEquality } from "./own-equality.js";
import { longTupleOf } from "./long-tuples.js";
import { assignedNames, hasAnnotation, returnsValue } from "./names.js";
import { MODULE } from "./objects/knowledge.js";
import { isObjectType } from "./objects/names.js";
import type { ObjectRuntime } from "./objects/runtime.js";
import { type ArgumentType, type Constant, type GenericFunction, argumentKey, isConstant } from "./generic.js";
import type {
  Annotation,
  ClassDefinition,
  Definition,
  Expression,
  FunctionDefinition,
  ImportedNames,
  Node,
  Parameter,
  Statement,
} from "./syntax.js";
import { lengthened } from "./open-types.js";
import { isOptional, type OptionalType, type OptionalTypes, withoutNothing } from "./optionals.js";
import { hasOpenPlaces, typeOfPlace } from "./places.js";
import type { UnionTypes } from "./unions.js";
import type { DictName, DictType, DictTypes } from "./dictionaries.js";
import type { DequeType, DequeTypes } from "./deques.js";
import type { SetName, SetType, SetTypes } from "./sets.js";
import { offersType, TYPING } from "./typing-names.js";
import type { TupleType, TupleTypes } from "./tuples.js";
import { requireExceptionClass, requireTypedClass, requireTypedFunction, typeOfParameter } from "./typed-subset.js";
import { isScalar, keyOf, listOf, OBJECT, type ResultType, unique, type ValueType, holdsObjects } from "./types.js";
import { codeOfVersion, isUntyped, MAX_VERSIONS, UNFINISHED } from "./versions.js";

/** How many calls of functions without types wait for the result of another one, at most. */
const MAX_DEPTH = 60;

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
  /** The parameters of a function without types that are always the same for it, and stand in no other list. */
  readonly constants?: ReadonlyMap<string, Constant>;
  /** For a version of a function that has parameters without types: the name of that function. */
  readonly versionOf?: string;
  /** What a function without types calls in other modules, by name: it can get there through its arguments. */
  readonly callbacks?: Map<string, PythonModule>;
}

/** The function that a body belongs to. */
export interface BodyOwner extends FunctionSignature {
  /** The names of the module that the body needs: they have to be bound whenever the function is called. */
  readonly needs: Set<string>;
}

export interface PythonFunction extends BodyOwner {
  readonly ref: IrFuncRef;
}

export interface ModuleVariable {
  readonly type: ValueType;
  readonly ref: IrGlobalRef;
}

/** Who gives functions, classes and variables their place in the program. */
export interface ModuleStorage {
  /**
   * Throw an exception in the way of the program around the Python code; its name and its message are strings. Without it
   * an exception ends the program.
   */
  readonly raise: ((builder: IrFunctionBuilder, name: IrValueId, message: IrValueId) => void) | undefined;
  readonly tuples: TupleTypes;
  readonly optionals: OptionalTypes;
  readonly unions: UnionTypes;
  readonly dicts: DictTypes;
  readonly sets: SetTypes;
  readonly deques: DequeTypes;
  readonly exceptions: Exceptions;
  /** The type of a value whose type only the run knows. */
  readonly any: OptionalType;
  /** The program has a `try`, so exceptions are objects. */
  readonly canHandle: boolean;
  /** What `__name__` answers in the module of the program. */
  readonly moduleName: string;
  /** What an import from a file of the program stands for, under its local names. */
  definitionsOf(statement: ImportedNames): readonly Definition[];
  /** A module of Python's library. */
  library(name: string): PythonModule | undefined;
  /** What the code of a function without types returns, unless it is declared. */
  resultOf(owner: BodyOwner): ResultType;
  functionRef(owner: BodyOwner): IrFuncRef;
  /** The iterators of the generator `name` of `module`, which give values of `element`, if that is declared. */
  iteratorType(module: PythonModule, name: string, element?: ValueType): IteratorType;
  /** The function that makes an instance and runs `__init__` on it. */
  constructorRef(type: InstanceType): IrFuncRef;
  variableRef(module: PythonModule, name: string, type: ValueType): IrGlobalRef;
  classId(): IrClassId;
  /** What the program needs of CPython; undefined where it has to do without. */
  readonly objects: ObjectRuntime | undefined;
  /** Translate the body of `callee` now, if that has not begun yet. */
  lower(callee: PythonFunction): void;
}

/** Literal floats and ratios of literal floats in the library, e.g. ONE_THIRD = 1.0/3.0. */
function libraryFloat(value: Expression): number | undefined {
  if (value.kind === "float") return value.value;
  if (value.kind !== "arithmetic" || value.operator !== "/") return undefined;
  const { left, right } = value;
  return left.kind === "float" && right.kind === "float" && right.value !== 0 ? left.value / right.value : undefined;
}

const isMethod = (name: string, definition: FunctionDefinition): boolean => name !== definition.name;

/** The class that a function belongs to, by its first parameter. */
function receiverOf(
  name: string,
  definition: FunctionDefinition,
  [first]: readonly ValueType[],
): InstanceType | undefined {
  if (!isMethod(name, definition) || definition.isStatic || !first) return undefined;
  if (isInstance(first)) return first;
  if (first === OBJECT) return undefined;
  const [instance] = definition.parameters;
  return refuse(`'${instance!.name}' is the instance and cannot be of type ${first}`, instance!);
}

export class PythonModule {
  /** The library modules it imports, by the names they have here. */
  readonly imports: ReadonlyMap<string, string>;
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
  /** Floating-point constants from the library source, visible to its functions and as module attributes. */
  readonly floats = new Map<string, number>();
  /** The functions without types: its own in Python's library, else those it imports from there. */
  private readonly generics = new Map<string, GenericFunction>();
  /** The full names of the exceptions that it defines or imports, by the names they have here. */
  private readonly exceptions = new Map<string, string>();
  /** The numbers of the library that it imports, by the names they have here. */
  private readonly numbers = new Map<string, number>();
  /** The names of types that it imports from the modules that only have such. */
  private readonly typing = new Set<string>();
  private readonly lambdas = new Map<string, LambdaType>();
  /** The functions without types whose results are being found out. */
  private readonly unfinished = new Set<string>();
  private readonly versionCounts = new Map<string, number>();

  constructor(
    statements: readonly Statement[],
    private readonly storage: ModuleStorage,
    /**
     * `prelude`: the support code of the frontend itself, which may use the operations of the runtime
     * (`runtime-calls.ts`). `library`: a module of Python's library.
     */
    readonly origin: "program" | "prelude" | "library",
    readonly name: string,
  ) {
    this.knowsAny = origin === "prelude" || isOwnCode(name);
    this.isPlain = !hasAnnotation(statements);
    this.isRewritten = isOwnCode(name) && !name.startsWith("<");
    this.imports = new Map(
      statements.flatMap((each) => (each.kind === "import" ? [[each.local ?? each.module, each.module]] : [])),
    );
    this.defersAnnotations = statements.some(
      (s) => s.kind === "future" && s.names.some((n) => n.name === "annotations"),
    );
    this.assigned = new Set(assignedNames(statements).locals);
    // `except` has to know what is derived from an exception.
    this.imports.forEach((each) => storage.library(each));
    if (origin === "library") this.defineGenerics(statements);
    else
      for (const statement of statements)
        if (statement.kind === "class" && this.defineException(statement)) continue;
        else if (statement.kind === "function" || statement.kind === "class") this.define(statement);
        else if (statement.kind === "from") this.importNames(statement);
    for (const statement of statements)
      if (
        origin === "program" &&
        statement.kind === "import" &&
        this.isOwnFunction(statement.local ?? statement.module)
      )
        refuse(`'${statement.local ?? statement.module}' is defined twice`, statement);
  }

  private changed: ReadonlySet<string> | undefined;
  /** The code declares no type anywhere. */
  readonly isPlain: boolean;
  /** A module of Python that is written here. Its code counts with `int` and takes values of all types as an `Any`. */
  readonly isRewritten: boolean;
  /** Whether `Any` is the type of `typing` here. */
  knowsAny: boolean;

  /** The library's own code gets a function for each combination of types, and none of them has objects. */
  get objects(): ObjectRuntime | undefined {
    return this.origin === "library" ? undefined : this.runtime;
  }

  /** What long integers need, which can get everywhere. */
  get runtime(): ObjectRuntime | undefined {
    return this.storage.objects;
  }

  /** `OBJECT` or `INTEGER` for a variable that has to hold these, as far as that is known. */
  heldType(name: string): ValueType | undefined {
    return this.objects?.knowledge.variablesOf(MODULE).get(name);
  }

  /** Make the variable one that holds values of `type`, for the next translation. */
  holdObject(name: string, type: ValueType): boolean {
    return this.objects!.knowledge.addVariable(MODULE, name, type);
  }

  get isPrelude(): boolean {
    return this.origin === "prelude";
  }

  private importNames(statement: ImportedNames): void {
    if (statement.names.some(({ name }) => name === "*")) refuse("'import *' is not supported", statement);
    const library = this.storage.library(statement.module);
    if (TYPING.has(statement.module)) this.importTypes(statement);
    else if (!library) this.storage.definitionsOf(statement).forEach((each) => this.define(each));
    else
      for (const { name, local, position } of statement.names) {
        if (this.givesMeaning(local)) refuse(`'${local}' is defined twice`, { position });
        const exception = library.exception(name);
        const found = library.offered(name);
        const number = libraryNumber(library.name, name);
        if (number !== undefined) this.numbers.set(local, number);
        else if (exception) this.exceptions.set(local, exception);
        else if (found) this.generics.set(local, found);
        else refuse(`${library.name}.${name} is not supported`, { position });
      }
  }

  private importTypes({ module, names }: ImportedNames): void {
    for (const { name, local, position } of names) {
      if (!offersType(module, name)) refuse(`${module}.${name} is not supported`, { position });
      if (local !== name) refuse(`another name for ${module}.${name} is not supported`, { position });
      if (this.givesMeaning(name)) refuse(`'${name}' is defined twice`, { position });
      this.typing.add(name);
      this.knowsAny ||= name === "Any";
    }
  }

  /** Whether an import gives the type that an annotation calls `written` its name. */
  private hasImported(written: string): boolean {
    const [module, name] = written.split(".");
    if (name) return this.imports.get(module!) === module;
    return this.typing.has(written) || this.generics.get(written)?.module.name === COLLECTIONS_MODULE;
  }

  /** Functions, aliases such as bisect = bisect_right and constants of a library. */
  private defineGenerics(statements: readonly Statement[]): void {
    for (const [name, fullName] of exceptionsOf(this.name)) this.exceptions.set(name, fullName);
    for (const statement of statements)
      if (statement.kind === "class") this.defineException(statement);
      else if (statement.kind === "function")
        this.generics.set(statement.name, { module: this, definition: statement });
      else if (statement.kind === "assign" && statement.target.kind === "name") {
        const { target, value } = statement;
        const found = value.kind === "name" && this.generics.get(value.name);
        if (found) this.generics.set(target.name, found);
        const number = libraryFloat(value);
        if (number !== undefined) this.floats.set(target.name, number);
        else this.floats.delete(target.name);
      }
  }

  /** `class name(ValueError): pass`; false for a class that is no exception. */
  private defineException(definition: ClassDefinition): boolean {
    const { name, bases: [base] = [] } = definition;
    if (base?.kind !== "name" || this.definitions.has(base.name)) return false;
    const { exceptionTypes } = this;
    const known = this.exception(base.name) ?? (exceptionTypes.isBuiltin(base.name) ? base.name : undefined);
    if (!known) return false;
    requireExceptionClass(definition);
    if (this.givesMeaning(name)) refuse(`'${name}' is defined twice`, definition);
    const fullName = this.origin === "program" ? name : `${this.name}.${name}`;
    exceptionTypes.define(fullName, known, definition);
    this.exceptions.set(name, fullName);
    return true;
  }

  get exceptionTypes(): Exceptions {
    return this.storage.exceptions;
  }

  /** The function without types that `name` is here. */
  generic(name: string): GenericFunction | undefined {
    return this.generics.get(name);
  }

  /** The same for the code that imports this module: it does not see what our own modules keep to themselves. */
  offered(name: string): GenericFunction | undefined {
    const own = replacedIn(this.name, name);
    if (own) return this.library(own)!.generic(name);
    return isOwnCode(this.name) && name.startsWith("_") ? undefined : this.generic(name);
  }

  /** The full name of the exception that `name` is by a class or an import. */
  exception(name: string): string | undefined {
    return this.exceptions.get(name);
  }

  /** The number of the library that `name` is by an import. */
  number(name: string): number | undefined {
    return this.numbers.get(name);
  }

  library(name: string): PythonModule | undefined {
    return this.storage.library(name);
  }

  /** Whether the program or the library defines the function or the class `name`. */
  isOwnFunction(name: string): boolean {
    return this.definitions.has(name) || this.generics.has(name);
  }

  /** The function for a call of `definition`, one of its functions without types, with arguments of these types. */
  instance(definition: FunctionDefinition, args: readonly ArgumentType[]): PythonFunction {
    const name = `${definition.name}(${args.map(argumentKey).join()})`;
    const found = this.functions.get(name);
    if (found) return found;
    const constants = new Map<string, Constant>();
    const types: ValueType[] = [];
    const parameters: Parameter[] = [];
    definition.parameters.forEach(({ name, position, changes }, index) => {
      const type = args[index]!;
      if (isConstant(type)) constants.set(name, type);
      else {
        types.push(type);
        // Every call gives it a value, so its default has no use.
        parameters.push({ name, annotation: undefined, standard: undefined, position, changes });
      }
    });
    const signature = {
      module: this,
      name,
      definition: { ...definition, parameters },
      parameters: types,
      receiver: undefined,
      element: undefined,
      constants,
      callbacks: new Map<string, PythonModule>(),
    };
    if (definition.returns) {
      // Its own code can call it, and has to be right for these types all the same.
      const declared = this.add({ ...signature, returns: this.declaredResult(name, definition) });
      if (!definition.isGenerator) this.storage.resultOf(declared);
      return declared;
    }
    if (this.unfinished.has(name)) refuse("a function that calls itself needs types", definition);
    if (this.unfinished.size === MAX_DEPTH) refuse("a function that calls itself with ever other types", definition);
    this.unfinished.add(name);
    try {
      return this.add({
        ...signature,
        returns: this.storage.resultOf({ ...signature, returns: "None", needs: new Set() }),
      });
    } finally {
      this.unfinished.delete(name);
    }
  }

  /** The function `name`, which has parameters without types, for arguments of `types`. */
  version(name: string, types: readonly ValueType[]): PythonFunction {
    const key = `${name}(${types.map(keyOf).join()})`;
    const found = this.functions.get(key);
    if (found) return found;
    const { knowledge } = this.objects!;
    const written = this.definitions.get(name) as FunctionDefinition;
    const count = this.versionCounts.get(name) ?? 0;
    const open = types.filter((_, index) => !written.parameters[index]!.annotation);
    const isKnown = !open.length || open.some((type) => type !== OBJECT);
    if (!isKnown || count === MAX_VERSIONS || knowledge.isRefused(key)) return this.function(name)!;
    const definition = codeOfVersion(written, key);
    const receiver = receiverOf(name, definition, types);
    const signature = {
      module: this,
      name: key,
      versionOf: name,
      definition,
      parameters: types,
      receiver,
      element: undefined,
    };
    // What it returns can depend on more versions of it.
    this.versionCounts.set(name, count + 1);
    const returns = this.resultOfVersion({ ...signature, returns: OBJECT, needs: new Set() });
    return this.add({ ...signature, returns });
  }

  private resultOfVersion(owner: BodyOwner): ResultType {
    const { name, definition } = owner;
    const { knowledge } = this.objects!;
    if (definition.returns) return this.resultOf(definition.returns);
    const known = knowledge.resultOf(name);
    if (known) return known;
    if (this.unfinished.has(name)) throw UNFINISHED;
    this.unfinished.add(name);
    try {
      return this.storage.resultOf(owner);
    } catch (thrown) {
      if (thrown instanceof PythonCompileError) return knowledge.refuseVersion(name);
      // Nothing but the function itself says what it returns.
      if (thrown === UNFINISHED && this.unfinished.size === 1) return knowledge.widenResult(name, OBJECT);
      throw thrown;
    } finally {
      this.unfinished.delete(name);
    }
  }

  /** The one type for lambdas like `type`. */
  lambda(type: LambdaType): LambdaType {
    return unique(this.lambdas, type.key, () => type);
  }

  private add(signature: FunctionSignature, key = signature.name): PythonFunction {
    const needs = new Set<string>();
    const ref = this.storage.functionRef({ ...signature, needs });
    const made = { ...signature, needs, ref };
    this.functions.set(key, made);
    return made;
  }

  private define(given: Definition, name = given.name): void {
    const definition = given.kind === "class" ? withEquality(withoutDecorator(this, given)) : given;
    if (this.isOwnFunction(name)) refuse(`'${name}' is defined twice`, definition);
    this.definitions.set(name, definition);
    if (definition.kind === "function")
      requireTypedFunction(definition, this.objects !== undefined && !definition.isGenerator);
    else requireTypedClass(definition);
    if (definition.kind === "class")
      for (const method of definition.methods) this.define(method, methodName(name, method.name));
  }

  /** Whether `name` is a function with parameters or a result without a type, which gets a version for each call. */
  isUntyped(name: string): boolean {
    const definition = this.definitions.get(name);
    return this.objects !== undefined && definition?.kind === "function" && isUntyped(definition);
  }

  definition(name: string): Definition | undefined {
    return this.definitions.get(name);
  }

  /**
   * Make every function, method and class that Python defines a part of the program, but no function with parameters
   * without types: its calls say what these are. The same holds for a class whose `__init__` has such.
   */
  requireAll(): void {
    const requireFunction = (name: string, { foreign, isWritten }: FunctionDefinition): void => {
      if (!foreign && !isWritten && !this.isUntyped(name)) this.function(name);
    };
    for (const [name, definition] of this.definitions)
      if (definition.kind === "function") {
        if (!isMethod(name, definition)) requireFunction(name, definition);
      } else if (!this.isUntyped(methodName(name, "__init__"))) {
        this.class(name);
        for (const method of definition.methods) requireFunction(methodName(name, method.name), method);
      }
  }

  /** The function `name`, which becomes a part of the program when it is first asked for. */
  function(name: string, element?: ValueType): PythonFunction | undefined {
    const definition = this.definitions.get(name);
    if (definition?.kind !== "function") return undefined;
    const key = element ? `${name}[${keyOf(element)}]` : name;
    let found = this.functions.get(key);
    if (!found) {
      const isInitializer = isMethod(name, definition) && definition.name === "__init__";
      const parameters = definition.parameters.map((each) => {
        if (each.annotation || !this.objects) return this.typeOf(typeOfParameter(each), element);
        return isInitializer && hasOpenPlaces(this) ? typeOfPlace(this, each) : OBJECT;
      });
      const returns = this.declaredResult(name, definition, element);
      const receiver = receiverOf(name, definition, parameters);
      found = this.add({ module: this, name, definition, parameters, returns, receiver, element }, key);
    }
    return found;
  }

  /** What the function `name` returns, by its annotation. */
  private declaredResult(name: string, definition: FunctionDefinition, element?: ValueType): ResultType {
    if (definition.isGenerator) return this.iteratorOf(name, definition);
    if (definition.returns) return this.resultOf(definition.returns, element);
    return this.objects && returnsValue(definition.body) ? OBJECT : "None";
  }

  /** What the generator `name` returns, by its annotation. */
  private iteratorOf(name: string, { returns, ...at }: FunctionDefinition): IteratorType {
    const annotation = returns?.kind === "quoted" ? returns.type : returns;
    if (annotation?.kind !== "iterator")
      return refuse(`${name}() has to declare the type of what it gives: def f() -> Iterator[int]`, at);
    const element = this.typeOf(annotation.element);
    if (element === OBJECT) refuse("a generator of objects is not supported yet", at);
    return this.storage.iteratorType(this, name, element);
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

  /** What `__name__` answers. */
  get moduleName(): string {
    return this.origin === "program" ? this.storage.moduleName : this.name;
  }

  get canHandle(): boolean {
    return this.storage.canHandle;
  }

  /** Let `__init__` give the fields of `type` their types. */
  layOut(type: InstanceType): void {
    const initializer = type.method("__init__");
    if (initializer) this.storage.lower(initializer);
  }

  /** `element`: what `T` stands for. What can hold an object is an object itself. */
  typeOf(annotation: Annotation, element?: ValueType): ValueType {
    const type = this.written(annotation, element);
    return holdsObjects(type) ? OBJECT : type;
  }

  private written(annotation: Annotation, element?: ValueType): ValueType {
    const { imported } = annotation;
    if (imported && !this.hasImported(imported)) refuse(`'${imported}' is not imported`, annotation);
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
        return isInstance(type) || isOptional(type) ? type : this.optionalOf(type);
      }
      case "union": {
        const types = annotation.types.map((each) => this.typeOf(each, element));
        const type = this.unionOf(types.map(withoutNothing));
        return types.some(isOptional) && !isInstance(type) ? this.optionalOf(type) : type;
      }
      case "iterator":
        return refuse(`'${annotation.name}' is only supported as what a function with 'yield' returns`, annotation);
      case "tuple":
        if (this.givesMeaning("tuple")) refuse("the program gives 'tuple' another meaning", annotation);
        return this.asContainer(this.annotatedTuple(annotation, element), annotation);
      case "dict":
      case "defaultdict":
      case "Counter": {
        const { kind } = annotation;
        if (kind === "dict" && this.givesMeaning(kind)) refuse("the program gives 'dict' another meaning", annotation);
        const [key, value] = [annotation.key, annotation.value].map((each) => this.typeOf(each, element));
        return this.asContainer(this.dictOf(key!, value!, annotation, kind), annotation);
      }
      case "set": {
        const { name } = annotation;
        if (this.givesMeaning(name)) refuse(`the program gives '${name}' another meaning`, annotation);
        return this.asContainer(this.setOf(name, this.typeOf(annotation.element, element), annotation), annotation);
      }
      case "deque":
        return this.asContainer(this.dequeOf(this.typeOf(annotation.element, element)), annotation);
      case "list": {
        if (this.givesMeaning("list")) refuse("the program gives 'list' another meaning", annotation);
        return this.asContainer(listOf(this.typeOf(annotation.element, element)), annotation);
      }
      case "name": {
        const { name } = annotation;
        if (element && name === "T") return element;
        const type = this.class(name);
        if (type) return type;
        if (name === "Any" && (this.knowsAny || imported)) return this.any;
        if (!this.givesMeaning(name)) {
          if (isScalar(name)) return name;
          if (this.objects && isObjectType(name)) return OBJECT;
        }
        return refuse(`the type '${name}' is not supported`, annotation);
      }
    }
  }

  private annotatedTuple({ elements, isLong }: Extract<Annotation, { kind: "tuple" }>, element?: ValueType): ValueType {
    const types = elements.map((each) => this.typeOf(each, element));
    return isLong ? longTupleOf(types[0]!) : this.tupleOf(types);
  }

  /** The library's own code counts on the bound of `int`. */
  private asContainer<T extends ValueType>(type: T, at: Node): T {
    return this.origin === "library" ? type : lengthened(this, type, at);
  }

  get any(): ValueType {
    return this.objects?.knowledge.isAnyObject ? OBJECT : this.storage.any;
  }

  setOf(name: SetName, element: ValueType, at: Node): SetType {
    return this.storage.sets.of(name, element, at);
  }

  dequeOf(element: ValueType): DequeType {
    return this.storage.deques.of(element);
  }

  dictOf(key: ValueType, value: ValueType, at: Node, name: DictName = "dict"): DictType {
    return this.storage.dicts.of(name, key, value, at);
  }

  unionOf(types: readonly ValueType[]): ValueType {
    return this.storage.unions.of(types);
  }

  optionalOf(element: ValueType): OptionalType {
    return this.storage.optionals.of(element);
  }

  tupleOf(elements: readonly ValueType[]): TupleType {
    return this.storage.tuples.of(elements);
  }

  /** Whether the program itself says what `name` is. */
  private givesMeaning(name: string): boolean {
    return (
      this.assigned.has(name) ||
      [this.definitions, this.generics, this.exceptions, this.numbers].some((names) => names.has(name))
    );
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
    this.changed ??= this.namesChanged();
    return this.changed;
  }

  private namesChanged(): ReadonlySet<string> {
    const bodies = [...this.definitions.values()].flatMap((definition) =>
      definition.kind === "function" ? [definition.body] : [],
    );
    return new Set(bodies.flatMap((body) => assignedNames(body).globals));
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

  /**
   * The first name that calling `name` needs, by itself or through what it calls, and that `bound` lacks. A function made for
   * a call has no name in the program.
   */
  unboundFor(name: string, bound: Known): string | undefined {
    const seen = new Set([name]);
    for (const needed of seen) {
      const called = this.functions.get(needed);
      const own = called?.versionOf ?? needed;
      if (!bound.has(own) && !called?.constants) return own;
      for (const next of called?.needs ?? []) seen.add(next);
    }
    return undefined;
  }
}
