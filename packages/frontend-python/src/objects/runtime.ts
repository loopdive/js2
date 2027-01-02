// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The functions of CPython that a program calls, and the objects that it makes once, when it starts. */
import type { IrFunctionBuilder } from "@loopdive/js2-core/ir/builder.js";
import type { IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import { asVal, type IrType } from "@loopdive/js2-core/ir/core/types.js";
import type { IrFuncRef, IrGlobalRef } from "@loopdive/js2-core/ir/core/value-references.js";
import { irBool } from "@loopdive/js2-core/ir/numeric/boolean-brand.js";
import type { PythonBody, PythonValue } from "../body.js";
import { F64, I32, irTypeOf, OBJECT, type ValueType } from "../types.js";
import type { ObjectKnowledge } from "./knowledge.js";
import type { ObjectLibrary, ObjectUse } from "./library.js";

/** Who gives the functions and the objects their place in the program. */
export interface ObjectStorage {
  /** A function of the program with parameters and a result of these types. `write` writes its body. */
  libraryFunction(
    name: string,
    parameters: readonly IrType[],
    result: IrType | undefined,
    write: (builder: IrFunctionBuilder) => readonly IrValueId[],
  ): IrFuncRef;
  objectVariable(name: string, type: ValueType): IrGlobalRef;
}

interface LibraryFunction {
  readonly ref: IrFuncRef;
  readonly result: IrType | undefined;
}

interface Constant {
  readonly ref: IrGlobalRef;
  /** The object with a reference that the program keeps. */
  readonly make: (body: PythonBody) => IrValueId;
}

const NONE = "None";

export class ObjectRuntime {
  private readonly functions = new Map<string, LibraryFunction>();
  private readonly constants = new Map<string, Constant>();
  private readonly names = new Set<string>();

  constructor(
    readonly library: ObjectLibrary,
    readonly knowledge: ObjectKnowledge,
    private readonly storage: ObjectStorage,
  ) {}

  /** Whether the translation has come to a value that is an object. */
  get isUsed(): boolean {
    return this.constants.size > 0;
  }

  /** What the finished program takes from the library. */
  get use(): ObjectUse {
    const stubs = [...this.functions.keys()].map((symbol) => ({ name: stubName(symbol), symbol }));
    return this.library.useOf(stubs, this.names);
  }

  /** Call the function `symbol`, which returns a number or an address. */
  call(body: PythonBody, symbol: string, ...args: readonly IrValueId[]): IrValueId {
    const { ref, result } = this.function(symbol);
    return body.builder.emitCall(ref, args, result!);
  }

  callWithoutResult(body: PythonBody, symbol: string, ...args: readonly IrValueId[]): void {
    body.builder.emitCall(this.function(symbol).ref, args, null);
  }

  /** Call a function that returns a new reference to an object, or null with an exception. */
  object(body: PythonBody, symbol: string, ...args: readonly IrValueId[]): PythonValue {
    const id = this.call(body, symbol, ...args);
    body.failIf(body.builder.emitUnary("i32.eqz", id, irBool()), "_object_error");
    return body.ownership.own(id);
  }

  /** Raise the exception that CPython has, if any. */
  requireSuccess(body: PythonBody): void {
    const failed = this.call(body, "js2_has_failed");
    body.failIf(body.builder.emitBinary("i32.ne", failed, i32(body, 0), irBool()), "_object_error");
  }

  /** Call a function that returns a number, below zero with an exception. */
  checked(body: PythonBody, symbol: string, ...args: readonly IrValueId[]): IrValueId {
    const id = this.call(body, symbol, ...args);
    body.failIf(body.builder.emitBinary("i32.lt_s", id, i32(body, 0), irBool()), "_object_error");
    return id;
  }

  /** The program mentions the attribute, the function or the type `name`. */
  mention(name: string): void {
    this.names.add(name);
  }

  none(body: PythonBody): PythonValue {
    return this.constant(body, NONE, makeNone);
  }

  number(body: PythonBody, type: "int" | "float", value: number): PythonValue {
    const text = Object.is(value, -0) ? "-0" : String(value);
    return this.constant(body, `${type} ${text}`, (at) =>
      this.call(at, NEW_NUMBER[type], at.builder.emitConst({ kind: "f64", value }, F64)),
    );
  }

  text(body: PythonBody, value: string): PythonValue {
    return this.constant(body, `str ${value}`, (at) => {
      const text = { type: "str", id: at.builder.emitStringConst(value) } as const;
      return at.ownership.claim(at.callPrelude("_object_of_text", text));
    });
  }

  /** The lexer stores one byte per code unit. CPython copies exactly those units, including zeros. */
  bytes(body: PythonBody, value: string): PythonValue {
    this.text(body, value);
    return this.constant(body, `bytes ${value}`, (at) =>
      this.call(at, "_PyUnicode_AsLatin1String", this.text(at, value).id, i32(at, 0)),
    );
  }

  /** The built-in function or type `name`. */
  builtin(body: PythonBody, name: string): PythonValue {
    this.mention(name);
    // First, because the function takes it.
    this.text(body, name);
    return this.constant(body, `builtin ${name}`, (at) => this.call(at, "js2_builtin", this.text(at, name).id));
  }

  /** A tuple of texts. */
  texts(body: PythonBody, values: readonly string[]): PythonValue {
    for (const value of values) this.text(body, value);
    return this.constant(body, `texts ${values.join(" ")}`, (at) => {
      const tuple = this.call(at, "PyTuple_New", i32(at, values.length));
      values.forEach((value, index) => {
        const { id } = this.text(at, value);
        this.callWithoutResult(at, "Py_IncRef", id);
        this.call(at, "PyTuple_SetItem", tuple, i32(at, index), id);
      });
      return tuple;
    });
  }

  /** What a program with objects does first. */
  start(body: PythonBody): void {
    this.callWithoutResult(body, "js2_start");
  }

  /** Make the constants, once every other part of the program is translated. */
  makeConstants(body: PythonBody): void {
    for (const { ref, make } of this.constants.values()) body.builder.emitGlobalSet(ref, make(body));
  }

  /** The value `key`, which `make` makes when the program starts. */
  constant(body: PythonBody, key: string, make: Constant["make"], type: ValueType = OBJECT): PythonValue {
    return { type, id: body.builder.emitGlobalGet(this.variable(key, make, type), irTypeOf(type)) };
  }

  private variable(key: string, make: Constant["make"], type: ValueType = OBJECT): IrGlobalRef {
    let known = this.constants.get(key);
    if (!known) {
      this.knowledge.use();
      known = { ref: this.storage.objectVariable(key, type), make };
      this.constants.set(key, known);
    }
    return known.ref;
  }

  private function(symbol: string): LibraryFunction {
    let known = this.functions.get(symbol);
    if (!known) {
      this.knowledge.use();
      const { parameters, result } = this.library.signature(symbol);
      const anchor = this.variable(NONE, makeNone);
      const ref = this.storage.libraryFunction(stubName(symbol), parameters, result, (builder) => {
        // Raw instructions are not looked at, and the result is read from a variable: no caller learns anything.
        builder.emitRawWasm([{ op: "nop" }], 0);
        if (!result) return [];
        const read = builder.emitGlobalGet(anchor, I32);
        return [asVal(result)?.kind === "f64" ? builder.emitUnary("f64.convert_i32_s", read, F64) : read];
      });
      known = { ref, result };
      this.functions.set(symbol, known);
    }
    return known;
  }
}

const makeNone: Constant["make"] = (body) => body.runtime!.call(body, "js2_none");

const NEW_NUMBER = { int: "js2_int", float: "PyFloat_FromDouble" } as const;

const stubName = (symbol: string): string => `cpython.${symbol}`;

export const i32 = ({ builder }: PythonBody, value: number): IrValueId =>
  builder.emitConst({ kind: "i32", value }, I32);
