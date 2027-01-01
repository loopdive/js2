// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Shared libraries of C in the format of `wasm-ld -shared`
 * (https://github.com/WebAssembly/tool-conventions/blob/main/DynamicLinking.md): first loaded into a running module, then made
 * a part of it. The second step takes only their code, since the memory of the running module has their data.
 */
import { WasmEncoder } from "../emit/encoder.js";
import { OP, TYPE } from "../emit/opcodes.js";
import { MODULE_HEADER, readCustomSections } from "../emit/wasm-sections.js";
import { ByteReader } from "./byte-reader.js";
import { emitLinked, linkedExports } from "./emit.js";
import { IMPORT_SPACES, layoutModules } from "./layout.js";
import { type ElementEntry, type ParsedObject, type TypeSection, parseObject } from "./reader.js";
import { resolveSymbols } from "./resolver.js";

/** The module that libraries are loaded into, which exports what they can use. */
export interface LibraryHost {
  readonly exports: WebAssembly.Exports;
  readonly memory: WebAssembly.Memory;
  readonly table: WebAssembly.Table;
  allocate(size: number): number;
}

/** The type is absent for an address in linear memory. */
type SelectSymbol = (name: string, type?: TypeSection) => boolean;

interface LoadedLibrary {
  readonly object: ParsedObject;
  /** The numbers behind its imports of globals, by `module name`. */
  readonly constants: ReadonlyMap<string, number>;
  /** The variables that it defines itself, in their order. */
  readonly variables: readonly WebAssembly.Global[];
}

const FUNCTION = IMPORT_SPACES.indexOf("function");
const GLOBAL = IMPORT_SPACES.indexOf("global");
/** The module name under which a library imports from its host. */
const HOST = "env";
const DATA_ADDRESS = "GOT.mem";
const FUNCTION_ADDRESS = "GOT.func";

const EMPTY_MODULE = new Uint8Array(MODULE_HEADER);

export class SharedLibraries {
  private readonly loaded: LoadedLibrary[] = [];
  /** Functions that got a new place in the table of the host, by that place. */
  private readonly placed = new Map<number, { readonly library?: ParsedObject; readonly name: string }>();
  /** C compares addresses of functions, so each one keeps the place that it has. */
  private readonly places = new Map<unknown, number>();

  constructor(private readonly host: LibraryHost) {
    for (let place = 1; place < host.table.length; place++) this.places.set(host.table.get(place), place);
  }

  /** Resolve exported data offsets and keep function addresses stable across snapshots. */
  load(name: string, bytes: Uint8Array, select: SelectSymbol): ReadonlyMap<string, number> {
    const { memory, table } = this.host;
    const object = this.withOwnFunctions(parseObject(name, bytes));
    const size = sizeOf(bytes, name);
    const alignment = 2 ** size.memoryAlignment;
    const memoryBase = Math.ceil(this.host.allocate(size.memory + alignment) / alignment) * alignment;
    // A library leaves out of its data what starts as zero, and not every library clears that itself.
    new Uint8Array(memory.buffer).fill(0, memoryBase, memoryBase + size.memory);
    const constants = new Map([
      [`${HOST} __memory_base`, memoryBase],
      [`${HOST} __table_base`, table.grow(size.table)],
    ]);
    const { imports, own } = this.importsOf(object, constants);
    const { exports } = new WebAssembly.Instance(
      new WebAssembly.Module(withVisibleVariables(object) as BufferSource),
      imports,
    );
    for (const { module, name: symbol, cell } of own) {
      const exported = exports[symbol];
      if (exported === undefined) throw new Error(`${name} needs '${symbol}', which the interpreter does not have`);
      cell.value =
        module === FUNCTION_ADDRESS
          ? this.place(exported as () => void, symbol, object)
          : memoryBase + (exported as WebAssembly.Global).value;
      constants.set(`${module} ${symbol}`, cell.value);
    }
    for (const step of ["__wasm_apply_data_relocs", "__wasm_call_ctors"])
      (exports[step] as (() => void) | undefined)?.();
    const variables = object.globals.map((_, index) => exports[variableName(index)] as WebAssembly.Global);
    this.loaded.push({ object, constants, variables });
    return this.placeExports(object, exports, select, memoryBase, size.memory);
  }

  private placeExports(
    object: ParsedObject,
    exports: WebAssembly.Exports,
    select: SelectSymbol,
    memoryBase: number,
    size: number,
  ) {
    const entries = new Map<string, number>();
    const first = object.imports.filter(({ kind }) => kind === FUNCTION).length;
    const globals = object.imports.filter(({ kind }) => kind === GLOBAL).length;
    for (const { name: symbol, kind, index } of object.exports) {
      if (kind === GLOBAL && index >= globals && !object.globals[index - globals]!.mutable && select(symbol)) {
        const offset = (exports[symbol] as WebAssembly.Global).value >>> 0;
        if (offset < size) entries.set(symbol, memoryBase + offset);
      }
      if (kind !== FUNCTION || index < first) continue;
      const type = object.types[object.functions[index - first]!.typeIdx]!;
      if (select(symbol, type)) entries.set(symbol, this.place(exports[symbol] as () => void, symbol, object));
    }
    return entries;
  }

  /** `module`, which the host runs, with the code of all libraries. Their data is in its memory only. */
  joinedTo(module: Uint8Array): Uint8Array {
    if (this.loaded.length === 0) return module;
    const host = parseObject(HOST, module);
    host.tables[0]!.min = this.host.table.length;
    for (const [place, { library, name }] of this.placed) {
      const object = library ?? host;
      object.elements.push(elementAt(place, object.exports.find((each) => each.name === name)!.index));
    }
    const parts = this.loaded.flatMap(constantsAndCode);
    const parsed = [host, ...parts];
    return emitLinked(parsed, layoutModules(parsed, resolveSymbols(parsed)), host.exports);
  }

  /**
   * A library imports a function that it defines itself if another library could replace it, as C++ allows for `inline` ones.
   * The interpreter's comes first, then its own.
   */
  private withOwnFunctions(object: ParsedObject): ParsedObject {
    const own = new Set(object.exports.map(({ name }) => name).filter((name) => !(name in this.host.exports)));
    const imports = object.imports.map((entry) => {
      if (entry.kind !== FUNCTION) return entry;
      // Rust's libraries call the system by its own names, which the interpreter has with the module in front.
      if (entry.module !== HOST) return { ...entry, module: HOST, name: `${entry.module}.${entry.name}` };
      return own.has(entry.name) ? { ...entry, module: object.name } : entry;
    });
    return { ...object, imports };
  }

  private importsOf(object: ParsedObject, constants: Map<string, number>) {
    const { exports, memory, table } = this.host;
    const imports: Record<string, Record<string, WebAssembly.ImportValue>> = {
      [HOST]: { memory, __indirect_function_table: table },
    };
    /** What the library may define itself. Its place is known once it is there. */
    const own: { readonly module: string; readonly name: string; readonly cell: WebAssembly.Global }[] = [];
    const missing: string[] = [];
    for (const { module, name, kind, globalMutable } of object.imports) {
      if (module === object.name) continue;
      const exported = exports[name];
      const group = (imports[module] ??= {});
      if (kind === FUNCTION || (module === HOST && exported instanceof WebAssembly.Global)) {
        if (exported === undefined) missing.push(name);
        else group[name] = exported;
      } else if (kind === GLOBAL) {
        const key = `${module} ${name}`;
        if (module === FUNCTION_ADDRESS && exported) constants.set(key, this.place(exported as () => void, name));
        else if (module === DATA_ADDRESS && exported) constants.set(key, (exported as WebAssembly.Global).value);
        const cell = new WebAssembly.Global({ value: "i32", mutable: globalMutable }, constants.get(key) ?? 0);
        if (!constants.has(key)) own.push({ module, name, cell });
        group[name] = cell;
      }
    }
    if (missing.length)
      throw new Error(`${object.name} needs functions that the interpreter does not have: ${missing.join(", ")}`);
    return { imports, own };
  }

  private place(value: () => void, name: string, library?: ParsedObject): number {
    const known = this.places.get(value);
    if (known !== undefined) return known;
    const place = this.host.table.grow(1, value);
    this.places.set(value, place);
    this.placed.set(place, { library, name });
    return place;
  }
}

const variableName = (index: number) => `variable ${index}`;

function withVisibleVariables(object: ParsedObject): Uint8Array {
  const first = object.imports.filter(({ kind }) => kind === GLOBAL).length;
  const variables = object.globals.map((global, index) => {
    if (global.type !== TYPE.i32) throw new Error(`${object.name} has a variable that is not a 32-bit integer`);
    return { name: variableName(index), kind: GLOBAL, index: first + index };
  });
  const parsed = [{ ...object, exports: [...object.exports, ...variables] }];
  const layout = layoutModules(parsed, resolveSymbols(parsed));
  return emitLinked(parsed, layout, linkedExports(parsed, layout));
}

function constant(value: number): Uint8Array {
  const enc = new WasmEncoder();
  enc.byte(OP.i32_const);
  enc.i32(value);
  enc.byte(OP.end);
  return enc.finish();
}

const elementAt = (place: number, index: number): ElementEntry => ({
  flags: 0,
  tableIdx: 0,
  offsetExpr: constant(place),
  funcIndices: [index],
  elemCount: 1,
  kindByte: null,
  elemExprs: null,
});

/** Freeze the loaded globals. Initialization has already run against the host heap. */
function constantsAndCode({ object, constants, variables }: LoadedLibrary, index: number): ParsedObject[] {
  const name = `constants ${index}`;
  const names = [...constants.keys()];
  const imports = object.imports.map((entry) => {
    const key = `${entry.module} ${entry.name}`;
    return constants.has(key) ? { ...entry, module: name, name: key } : entry;
  });
  const tableBase = constants.get(`${HOST} __table_base`)!;
  const elements = object.elements.map((element) => ({
    ...element,
    // The table's first place for the library is its only offset that is no constant.
    offsetExpr: element.offsetExpr?.[0] === OP.global_get ? constant(tableBase) : element.offsetExpr,
  }));
  return [
    {
      ...parseObject(name, EMPTY_MODULE),
      globals: names.map((key) => ({ type: TYPE.i32, mutable: false, init: constant(constants.get(key)!) })),
      exports: names.map((key, position) => ({ name: key, kind: GLOBAL, index: position })),
    },
    {
      ...object,
      imports,
      globals: object.globals.map((global, position) => ({ ...global, init: constant(variables[position]!.value) })),
      elements,
      // Active bytes are already in the heap. Keep passive segments at
      // their original indices for memory.init and data.drop in SDK code.
      data: object.data.some((segment) => !segment.target)
        ? object.data.map((segment) => (segment.target ? { bytes: new Uint8Array(), offset: 0 } : segment))
        : [],
      start: undefined,
    },
  ];
}

/** The section `dylink.0` says how much a library needs. */
function sizeOf(bytes: Uint8Array, name: string) {
  const section = readCustomSections(bytes, name).find((each) => each.name === "dylink.0");
  if (!section) throw new Error(`${name} is not a shared library`);
  const reader = new ByteReader(section.payload);
  const MEMORY_INFORMATION = 1;
  while (reader.remaining) {
    const kind = reader.byte();
    const length = reader.u32();
    if (kind === MEMORY_INFORMATION)
      return { memory: reader.u32(), memoryAlignment: reader.u32(), table: reader.u32(), tableAlignment: reader.u32() };
    reader.bytes(length);
  }
  return { memory: 0, memoryAlignment: 0, table: 0, tableAlignment: 0 };
}
