// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What a program needs of CPython's objects (`scripts/cpython-objects/`). A type refers to all of its methods, and the
 * start of the library to all types, so the program has to say more than what it calls: the names it mentions.
 */
import { TYPE as WASM_TYPE } from "@loopdive/js2-core/emit/opcodes.js";
import type { IrType } from "@loopdive/js2-core/ir/core/types.js";
import { F64, I32 } from "../types.js";
import {
  openLibrary,
  type DataPart,
  type FunctionPart,
  type Library,
  type LibraryStub,
  type Reference,
  type Selection,
} from "@loopdive/js2-core/link/library.js";

/** What a program takes from a library, and which calls stand for the functions of that. */
export interface ObjectUse {
  readonly library: Library;
  readonly selection: Selection;
  readonly stubs: readonly LibraryStub[];
}

/** Offsets in a `PyTypeObject` and a `PyMethodDef` of 32-bit CPython 3.14. */
const TYPE = { name: 12, dealloc: 24, doc: 88, methods: 116 } as const;
const METHOD = { name: 0, code: 4, doc: 12, size: 16 } as const;

abstract class CompiledLibrary {
  readonly library: Library;

  constructor(name: string, bytes: Uint8Array) {
    this.library = openLibrary(name, bytes);
  }

  /** Whether it has the code of the function `symbol`. */
  defines(symbol: string): boolean {
    const part = this.library.named.get(symbol);
    return part?.kind === "function" && part.index >= this.library.object.imports.length;
  }

  protected data(name: string): DataPart {
    return this.library.named.get(name) as DataPart;
  }
}

/**
 * The integers of CPython without its other objects (`scripts/cpython-objects/alone.c`), for a program that calls
 * nothing else of it.
 */
export class IntegerLibrary extends CompiledLibrary {
  /** No other type of the library has a table of its own methods. */
  readonly selection: Selection;

  constructor(bytes: Uint8Array) {
    super("CPython's integers", bytes);
    const type = this.data("PyLong_Type");
    this.selection = { absent: new Set(), needs: (part, { offset }) => part !== type || offset === TYPE.dealloc };
  }
}

export class ObjectLibrary extends CompiledLibrary {
  private readonly types = new Set<DataPart>();
  /** The tables of methods, and that of the built-in functions. */
  private readonly methods: ReadonlySet<DataPart>;
  /** The built-in functions. */
  readonly functions: ReadonlySet<string>;
  /** So many arguments one call can have. */
  readonly maxArguments: number;
  /** The names of methods that CPython's own code calls. */
  private readonly calledNames: ReadonlySet<string>;
  private readonly absent: Selection["absent"];

  constructor(
    bytes: Uint8Array,
    /** Absent: a program with nothing but integers takes these from here, too. */
    private readonly integers?: IntegerLibrary,
  ) {
    super("CPython", bytes);
    for (const list of ["js2_types", "js2_exceptions"])
      for (const { target } of this.data(list).references) this.types.add(target as DataPart);
    this.methods = new Set([
      this.data("js2_functions"),
      ...[...this.types].flatMap((type) => pointerAt(type, TYPE.methods) ?? []),
    ]);
    const functions = this.data("js2_functions");
    this.functions = new Set(
      functions.references
        .filter(({ offset }) => offset % METHOD.size === METHOD.name)
        .map(({ offset }) => textAt(functions, offset)),
    );
    this.maxArguments = wordAt(this.data("js2_max_arguments"), 0);
    this.calledNames = new Set(this.names("js2_called_names"));
    this.absent = new Set(this.names("js2_absent_names").map((name) => this.library.named.get(name)!));
  }

  /** The parameters and the result of the function `symbol`. */
  signature(symbol: string): { readonly parameters: readonly IrType[]; readonly result: IrType | undefined } {
    const { object, named } = this.library;
    const { index } = named.get(symbol) as FunctionPart;
    const { params, results } = object.types[object.functions[index - object.imports.length]!.typeIdx]!;
    const irType = (code: number): IrType => (code === WASM_TYPE.f64 ? F64 : I32);
    return { parameters: params.map(irType), result: results.map(irType)[0] };
  }

  /** What a program takes that calls the functions of `stubs` and mentions the attributes, the functions and the types `names`. */
  useOf(stubs: readonly LibraryStub[], names: ReadonlySet<string>): ObjectUse {
    const { integers } = this;
    const { library, selection } =
      integers && stubs.every(({ symbol }) => integers.defines(symbol))
        ? integers
        : { library: this.library, selection: this.selection(names) };
    return { library, selection, stubs };
  }

  private selection(names: ReadonlySet<string>): Selection {
    const lists = new Set([this.data("js2_types"), this.data("js2_exceptions")]);
    return {
      absent: this.absent,
      needs: (part, { offset, target }) => {
        if (lists.has(part)) return names.has(textAt(target as DataPart, TYPE.name));
        if (this.types.has(part)) return offset !== TYPE.doc;
        if (!this.methods.has(part)) return true;
        const field = offset % METHOD.size;
        if (field === METHOD.doc) return false;
        if (field !== METHOD.code) return true;
        const name = textAt(part, offset - field + METHOD.name);
        return names.has(name) || this.calledNames.has(name);
      },
    };
  }

  private names(list: string): string[] {
    return textFrom(this.data(list).bytes).trim().split(" ");
  }
}

const referenceAt = (part: DataPart, offset: number): Reference | undefined =>
  part.references.find((reference) => reference.offset === offset);

const pointerAt = (part: DataPart, offset: number): DataPart | undefined =>
  referenceAt(part, offset)?.target as DataPart | undefined;

/** The text that the pointer at `offset` points to. */
function textAt(part: DataPart, offset: number): string {
  const { bytes, address } = pointerAt(part, offset)!;
  return textFrom(bytes.subarray(wordAt(part, offset) - address));
}

const wordAt = ({ bytes }: DataPart, offset: number): number =>
  new DataView(bytes.buffer, bytes.byteOffset).getUint32(offset, true);

const textFrom = (bytes: Uint8Array): string => new TextDecoder().decode(bytes.subarray(0, bytes.indexOf(0)));
