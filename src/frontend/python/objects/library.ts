// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What a program needs of CPython's objects (`scripts/cpython-objects/`). A type refers to all of its methods, and the
 * start of the library to all types, so the program has to say more than what it calls: the names it mentions.
 */
import { TYPE as WASM_TYPE } from "../../../emit/opcodes.js";
import type { IrType } from "../../../ir/core/types.js";
import { F64, I32 } from "../types.js";
import {
  openLibrary,
  type DataPart,
  type FunctionPart,
  type Library,
  type LibraryStub,
  type Reference,
  type Selection,
} from "../../../link/library.js";

/** What a program takes from the library. */
export interface ObjectUse {
  readonly library: ObjectLibrary;
  readonly stubs: readonly LibraryStub[];
  /** The attributes and the built-in functions and types that it mentions. */
  readonly names: ReadonlySet<string>;
}

/** Offsets in a `PyTypeObject` and a `PyMethodDef` of 32-bit CPython 3.14. */
const TYPE = { name: 12, doc: 88, methods: 116 } as const;
const METHOD = { name: 0, code: 4, doc: 12, size: 16 } as const;

export class ObjectLibrary {
  readonly library: Library;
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

  constructor(bytes: Uint8Array) {
    this.library = openLibrary("CPython", bytes);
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

  selection(names: ObjectUse["names"]): Selection {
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

  private data(name: string): DataPart {
    return this.library.named.get(name) as DataPart;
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
