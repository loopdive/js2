// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The functions of a Rust program, each of which is translated when something can call it. */
import type { IrFunctionBuilder } from "@loopdive/js2-core/ir/builder.js";
import type { IrFuncRef } from "@loopdive/js2-core/ir/core/value-references.js";
import { AddressedModule, type ModuleHome, type Signature } from "@loopdive/js2-core/frontend/addressed-module.js";
import { I32, irTypeOf } from "@loopdive/js2-core/frontend/machine-code.js";
import type { ProgramInput } from "@loopdive/js2-core/frontend/program-input.js";
import { refuse } from "./diagnostics.js";
import { FunctionTable, writeDispatcher } from "./function-table.js";
import { Inliner } from "./inline.js";
import { lowerFunction } from "./lower-function.js";
import { MemoryImage } from "./memory-image.js";
import type { Address, RustFunction, RustProgram, RustType } from "./mir.js";
import { Numbers } from "./numbers.js";
import { keyOf, signatureOfFunction } from "./signature.js";

const HOST = "wasi_snapshot_preview1";
/** The compiler has it called so that a program links the allocator. It does nothing. */
const NO_FUNCTION = "__rust_no_alloc_shim_is_unstable_v2";
const POSITION = { line: 1, column: 1 };

interface Callable {
  readonly ref: IrFuncRef;
  readonly result: RustType;
}

export class RustModule extends AddressedModule {
  readonly image: MemoryImage;
  private readonly table: FunctionTable;
  private readonly inliner: Inliner;
  private readonly callables = new Map<number, Callable>();
  private readonly dispatchers = new Map<string, IrFuncRef>();
  private readonly hostFunctions = new Map<string, IrFuncRef>();

  constructor(
    private readonly program: RustProgram,
    home: ModuleHome,
  ) {
    super(home);
    this.table = new FunctionTable(program);
    this.inliner = new Inliner(program);
    this.image = new MemoryImage(program.data, (index) => this.table.numberOf(index));
  }

  get types(): readonly RustType[] {
    return this.program.types;
  }

  address(target: Address): number {
    return this.image.address(target);
  }

  /** Translates everything that the program can reach. */
  translate(fileName: string): ProgramInput {
    return this.startingWith(fileName, POSITION, (builder) => {
      if (this.program.start) this.callMain(new Numbers(builder), this.program.start);
      for (const { function: index } of this.program.exports) this.function(index);
    });
  }

  /** The standard library's start takes `main`, the number and list of arguments, and what to do about a signal. */
  private callMain(numbers: Numbers, start: NonNullable<RustProgram["start"]>): void {
    const { builder } = numbers;
    const { ref } = this.function(start.function)!;
    const none = numbers.word(0);
    const code = builder.emitCall(ref, [numbers.word(this.table.numberOf(start.main)), none, none, none], I32);
    const exit = this.host("proc_exit", { parameters: ["i32"], result: undefined });
    const then = builder.collectBodyInstrs(() => builder.emitCall(exit, [code], null));
    builder.emitIfStmt({ cond: code, then, else: [] });
  }

  /** Undefined for one that does nothing. */
  function(index: number): Callable | undefined {
    let callable = this.callables.get(index);
    if (callable) return callable;
    const definition = this.program.functions[index]!;
    const { body, extern, symbol } = definition;
    if (extern?.name === NO_FUNCTION) return undefined;
    if (extern && extern.module !== HOST) refuse(`the function ${extern.name}, which is not in Rust,`, definition.name);
    const signature = signatureOfFunction(definition, this.types);
    const result = body ? this.types[body.locals[0]!]! : this.types[definition.signature!.result]!;
    const ref = body
      ? this.placeFunction(
          { name: symbol, position: POSITION, result: signature.result, exported: this.isExport(index) },
          (builder) => lowerFunction(this, definition, this.inliner.bodyOf(index)!, builder),
        )
      : this.host(extern!.name, signature);
    callable = { ref, result };
    this.callables.set(index, callable);
    return callable;
  }

  private isExport(index: number): boolean {
    return this.program.exports.some((row) => row.function === index);
  }

  private host(name: string, signature: Signature): IrFuncRef {
    let ref = this.hostFunctions.get(name);
    if (!ref) {
      ref = this.placeHost({ host: name, name: `${HOST}.${name}`, from: HOST }, signature, POSITION);
      this.hostFunctions.set(name, ref);
    }
    return ref;
  }

  /** The function that calls the one with a number, which is its first argument, among those of a signature. */
  dispatcher(signature: Signature): IrFuncRef {
    const key = keyOf(signature);
    let ref = this.dispatchers.get(key);
    if (!ref) {
      const { parameters, result } = signature;
      ref = this.placeFunction({ name: `call ${key}`, position: POSITION, result }, (builder) => {
        const functions = this.table.functionsOf(signature);
        const type = result ? irTypeOf(result) : null;
        const callees = functions.map((index) => {
          const callee = this.function(index);
          return (passed: Parameters<IrFunctionBuilder["emitCall"]>[1]) =>
            type ? builder.emitCall(callee!.ref, passed, type) : builder.emitCall(callee!.ref, passed, null);
        });
        writeDispatcher(
          builder,
          { parameters, result },
          functions.length ? this.table.numberOf(functions[0]!) : 0,
          callees,
        );
      });
      this.dispatchers.set(key, ref);
    }
    return ref;
  }
}
