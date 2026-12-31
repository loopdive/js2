// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Relocatable Wasm object file (.o) parser.
 *
 * Parses LLVM-style wasm object files that include linking metadata
 * and relocation sections. Extracts all standard wasm sections plus
 * the "linking" custom section (symbol table) and "reloc.*" custom
 * sections.
 */

import { WasmEncoder } from "../emit/encoder.js";
import { ByteReader, type Limits } from "./byte-reader.js";
import { copyConstantExpression } from "./instructions.js";

// ── Public types ──────────────────────────────────────────────────

export interface ParsedObject {
  name: string;
  types: TypeSection[];
  imports: ImportEntry[];
  functions: FunctionEntry[];
  tables: TableEntry[];
  memories: MemoryEntry[];
  globals: GlobalEntry[];
  exports: ExportEntry[];
  elements: ElementEntry[];
  tags: TagEntry[];
  code: CodeEntry[];
  data: DataEntry[];
  /** Function that runs when the module is instantiated. */
  start?: number;
  symbols: SymbolInfo[];
  relocations: Map<string, RelocEntry[]>;
}

export interface TypeSection {
  params: number[];
  results: number[];
}

export interface ImportEntry {
  module: string;
  name: string;
  kind: number; // 0=func, 1=table, 2=memory, 3=global, 4=tag
  typeIdx?: number; // for func/tag imports
  globalType?: number; // for global imports
  globalMutable?: boolean;
  tableElementType?: number;
  tableMin?: number;
  tableMax?: number;
  memoryMin?: number;
  memoryMax?: number;
  memoryShared?: true;
}

export interface FunctionEntry {
  typeIdx: number;
}

export interface TableEntry extends Limits {
  elementType: number;
}

export type MemoryEntry = Limits;

/** An active segment has a memory and an offset, a passive one has neither. */
export interface DataEntry {
  target?: { memory: number; offsetExpr: Uint8Array };
  bytes: Uint8Array;
  /** Where the bytes begin in their section, from which the offsets of relocations count. */
  offset: number;
}

export interface GlobalEntry {
  type: number;
  mutable: boolean;
  init: Uint8Array;
}

export interface ExportEntry {
  name: string;
  kind: number; // 0=func, 1=table, 2=memory, 3=global
  index: number;
}

export interface ElementEntry {
  /**
   * Raw element-segment flags field (#1841 — the 3-bit value 0-7 per the
   * WebAssembly spec, not just active flag-0). Determines the segment mode
   * (active / passive / declarative), whether a tableidx + offset-expr are
   * present, and whether the payload is funcidx* or expr*.
   */
  flags: number;
  tableIdx: number;
  /**
   * Active-segment offset constant-expression bytes (terminated by 0x0b),
   * present only for active modes (flags 0, 2, 4, 6). `null` for
   * passive/declarative (flags 1, 3, 5, 7), which have no offset.
   */
  offsetExpr: Uint8Array | null;
  /**
   * For funcidx-payload segments (flags 0-3): the resolved function indices.
   * Empty for expr-payload segments (flags 4-7), which keep their raw
   * expression bytes in `elemExprs` instead.
   */
  funcIndices: number[];
  /** Number of elements in the segment (funcidx count or expr count). */
  elemCount: number;
  /**
   * elemkind (flags 1-3) or reftype (flags 5-7) byte, when the segment
   * carries one explicitly. `null` for flag 0/4 (funcref implied).
   */
  kindByte: number | null;
  /**
   * For expr-payload segments (flags 4-7): the raw element-expression bytes
   * (the `vec(expr)` body, excluding the leading count). Re-emitted verbatim.
   * `null` for funcidx-payload segments.
   */
  elemExprs: Uint8Array | null;
}

export interface TagEntry {
  attribute: number;
  typeIdx: number;
}

export interface CodeEntry {
  locals: { count: number; type: number }[];
  body: Uint8Array;
  /** Where the body begins in its section, from which the offsets of relocations count. */
  offset: number;
}

export interface SymbolInfo {
  kind: number; // 0=function, 1=data, 2=global, 3=section, 4=event/tag, 5=table
  name: string;
  index: number;
  flags: number;
  /** Where in its segment the data of a symbol begins, and how long it is. */
  offset?: number;
  size?: number;
}

export interface RelocEntry {
  type: number;
  offset: number;
  symbolIndex: number;
  addend?: number;
}

// ── Symbol flags ──────────────────────────────────────────────────

export const SYMBOL_BINDING_WEAK = 0x01;
export const SYMBOL_BINDING_LOCAL = 0x02;
export const SYMBOL_VISIBILITY_HIDDEN = 0x04;
export const SYMBOL_UNDEFINED = 0x10;
export const SYMBOL_EXPORTED = 0x20;
export const SYMBOL_EXPLICIT_NAME = 0x40;

// ── Symbol kinds ──────────────────────────────────────────────────

export const SYMTAB_FUNCTION = 0;
export const SYMTAB_DATA = 1;
export const SYMTAB_GLOBAL = 2;
export const SYMTAB_SECTION = 3;
export const SYMTAB_EVENT = 4;
export const SYMTAB_TABLE = 5;

// ── Relocation types ──────────────────────────────────────────────

export const R_WASM_FUNCTION_INDEX_LEB = 0;
export const R_WASM_TABLE_INDEX_SLEB = 1;
export const R_WASM_TABLE_INDEX_I32 = 2;
export const R_WASM_MEMORY_ADDR_LEB = 3;
export const R_WASM_MEMORY_ADDR_SLEB = 4;
export const R_WASM_MEMORY_ADDR_I32 = 5;
export const R_WASM_TYPE_INDEX_LEB = 6;
export const R_WASM_GLOBAL_INDEX_LEB = 7;
export const R_WASM_FUNCTION_OFFSET_I32 = 8;
export const R_WASM_SECTION_OFFSET_I32 = 9;
export const R_WASM_TAG_INDEX_LEB = 10;
export const R_WASM_MEMORY_ADDR_REL_SLEB = 11;
export const R_WASM_TABLE_INDEX_LEB = 15;
export const R_WASM_TABLE_NUMBER_LEB = 20;

// Reloc types that have an addend field
const RELOC_HAS_ADDEND = new Set([
  R_WASM_MEMORY_ADDR_LEB,
  R_WASM_MEMORY_ADDR_SLEB,
  R_WASM_MEMORY_ADDR_I32,
  R_WASM_FUNCTION_OFFSET_I32,
  R_WASM_SECTION_OFFSET_I32,
  R_WASM_MEMORY_ADDR_REL_SLEB,
]);

// ── Linking subsection types ──────────────────────────────────────

const WASM_SEGMENT_INFO = 5;
const WASM_INIT_FUNCS = 6;
const WASM_COMDAT_INFO = 7;
const WASM_SYMBOL_TABLE = 8;

// ── Wasm section IDs ─────────────────────────────────────────────

const SECTION_CUSTOM = 0;
const SECTION_TYPE = 1;
const SECTION_IMPORT = 2;
const SECTION_FUNCTION = 3;
const SECTION_TABLE = 4;
const SECTION_MEMORY = 5;
const SECTION_GLOBAL = 6;
const SECTION_EXPORT = 7;
const SECTION_START = 8;
const SECTION_ELEMENT = 9;
const SECTION_CODE = 10;
const SECTION_DATA = 11;
const SECTION_DATA_COUNT = 12;
const SECTION_TAG = 13;

// ── Main parser ───────────────────────────────────────────────────

export function parseObject(name: string, bytes: Uint8Array): ParsedObject {
  const r = new ByteReader(bytes);

  // Verify magic number
  const magic = r.bytes(4);
  if (magic[0] !== 0x00 || magic[1] !== 0x61 || magic[2] !== 0x73 || magic[3] !== 0x6d) {
    throw new Error(`Invalid wasm magic in "${name}"`);
  }

  // Verify version
  const version = r.bytes(4);
  if (version[0] !== 0x01 || version[1] !== 0x00 || version[2] !== 0x00 || version[3] !== 0x00) {
    throw new Error(`Unsupported wasm version in "${name}"`);
  }

  const result: ParsedObject = {
    name,
    types: [],
    imports: [],
    functions: [],
    tables: [],
    memories: [],
    globals: [],
    exports: [],
    elements: [],
    tags: [],
    code: [],
    data: [],
    symbols: [],
    relocations: new Map(),
  };

  while (r.remaining > 0) {
    const sectionId = r.byte();
    const sectionSize = r.u32();
    const sectionEnd = r.pos + sectionSize;

    switch (sectionId) {
      case SECTION_CUSTOM:
        parseCustomSection(r, sectionEnd, result);
        break;
      case SECTION_TYPE:
        parseTypeSection(r, sectionEnd, result);
        break;
      case SECTION_IMPORT:
        parseImportSection(r, sectionEnd, result);
        break;
      case SECTION_FUNCTION:
        parseFunctionSection(r, sectionEnd, result);
        break;
      case SECTION_TABLE:
        parseTableSection(r, sectionEnd, result);
        break;
      case SECTION_MEMORY:
        parseMemorySection(r, sectionEnd, result);
        break;
      case SECTION_GLOBAL:
        parseGlobalSection(r, sectionEnd, result);
        break;
      case SECTION_EXPORT:
        parseExportSection(r, sectionEnd, result);
        break;
      case SECTION_START:
        result.start = r.u32();
        break;
      case SECTION_ELEMENT:
        parseElementSection(r, sectionEnd, result);
        break;
      case SECTION_CODE:
        parseCodeSection(r, sectionEnd, result);
        break;
      case SECTION_DATA:
        parseDataSection(r, result);
        break;
      case SECTION_TAG:
        parseTagSection(r, sectionEnd, result);
        break;
      case SECTION_DATA_COUNT:
        r.u32(); // the same count as in the data section
        break;
      default:
        throw new Error(`Unsupported section ${sectionId} in "${name}"`);
    }
    if (r.pos !== sectionEnd) throw new Error(`Section ${sectionId} in "${name}" does not end where it says`);
  }

  return result;
}

// ── Section parsers ───────────────────────────────────────────────

function parseCustomSection(r: ByteReader, end: number, obj: ParsedObject): void {
  const nameStart = r.pos;
  const sectionName = r.name();

  if (sectionName === "linking") {
    parseLinkingSection(r, end, obj);
  } else if (sectionName.startsWith("reloc.")) {
    parseRelocSection(r, end, sectionName, obj);
  } else {
    // Skip unknown custom sections
    r.pos = end;
  }
}

function parseTypeSection(r: ByteReader, _end: number, obj: ParsedObject): void {
  const count = r.u32();
  for (let i = 0; i < count; i++) {
    const form = r.byte(); // 0x60 = func type
    if (form !== 0x60) {
      throw new Error(`Unsupported type form 0x${form.toString(16)}`);
    }
    const paramCount = r.u32();
    const params: number[] = [];
    for (let j = 0; j < paramCount; j++) {
      params.push(r.valueType());
    }
    const resultCount = r.u32();
    const results: number[] = [];
    for (let j = 0; j < resultCount; j++) {
      results.push(r.valueType());
    }
    obj.types.push({ params, results });
  }
}

function parseImportSection(r: ByteReader, _end: number, obj: ParsedObject): void {
  const count = r.u32();
  for (let i = 0; i < count; i++) {
    const module = r.name();
    const name = r.name();
    const kind = r.byte();
    const entry: ImportEntry = { module, name, kind };

    switch (kind) {
      case 0: // func
        entry.typeIdx = r.u32();
        break;
      case 1: // table
        entry.tableElementType = r.valueType();
        ({ min: entry.tableMin, max: entry.tableMax } = r.limits());
        break;
      case 2: // memory
        ({ min: entry.memoryMin, max: entry.memoryMax, shared: entry.memoryShared } = r.limits(true));
        break;
      case 3: // global
        entry.globalType = r.valueType();
        entry.globalMutable = r.byte() !== 0;
        break;
      case 4: // tag
        r.byte(); // attribute (0 = exception)
        entry.typeIdx = r.u32();
        break;
      default:
        throw new Error(`Unknown import kind: ${kind}`);
    }

    obj.imports.push(entry);
  }
}

function parseFunctionSection(r: ByteReader, _end: number, obj: ParsedObject): void {
  const count = r.u32();
  for (let i = 0; i < count; i++) {
    obj.functions.push({ typeIdx: r.u32() });
  }
}

function parseTableSection(r: ByteReader, _end: number, obj: ParsedObject): void {
  const count = r.u32();
  for (let i = 0; i < count; i++) {
    obj.tables.push({ elementType: r.valueType(), ...r.limits() });
  }
}

function parseMemorySection(r: ByteReader, _end: number, obj: ParsedObject): void {
  const count = r.u32();
  for (let i = 0; i < count; i++) obj.memories.push(r.limits(true));
}

function parseGlobalSection(r: ByteReader, _end: number, obj: ParsedObject): void {
  const count = r.u32();
  for (let i = 0; i < count; i++) {
    const type = r.valueType();
    const mutable = r.byte() !== 0;
    obj.globals.push({ type, mutable, init: constantExpression(r) });
  }
}

function parseExportSection(r: ByteReader, _end: number, obj: ParsedObject): void {
  const count = r.u32();
  for (let i = 0; i < count; i++) {
    const name = r.name();
    const kind = r.byte();
    const index = r.u32();
    obj.exports.push({ name, kind, index });
  }
}

/**
 * #1841 — parse the Element Section honoring the full 3-bit flags field (0-7)
 * per the WebAssembly spec, not just active flag-0. The flag bits are:
 *   bit0 (0x01): passive-or-declarative (no active table+offset)
 *   bit1 (0x02): explicit tableidx (active) / declarative selector (passive)
 *   bit2 (0x04): payload is element-expressions (expr*) and carries a reftype,
 *                rather than funcidx* (which carries an elemkind for flags 1-3)
 *
 * The eight cases, with the fields that follow the flags byte:
 *   0: e:expr  y*:funcidx          (active, table 0, funcref)
 *   1: et:elemkind  y*:funcidx     (passive)
 *   2: x:tableidx e:expr et:elemkind y*:funcidx  (active, explicit table)
 *   3: et:elemkind  y*:funcidx     (declarative)
 *   4: e:expr  el*:expr            (active, table 0, funcref expressions)
 *   5: et:reftype  el*:expr        (passive)
 *   6: x:tableidx e:expr et:reftype el*:expr      (active, explicit table)
 *   7: et:reftype  el*:expr        (declarative)
 * Reading the wrong fields for a non-0 flag previously desynced the cursor and
 * corrupted every following section.
 */
function parseElementSection(r: ByteReader, _end: number, obj: ParsedObject): void {
  const count = r.u32();
  for (let i = 0; i < count; i++) {
    const flags = r.u32();
    const hasExplicitTable = (flags & 0x02) !== 0 && (flags & 0x01) === 0; // active w/ tableidx (2, 6)
    const isActive = (flags & 0x01) === 0; // 0, 2, 4, 6
    const usesExprs = (flags & 0x04) !== 0; // 4, 5, 6, 7
    // elemkind/reftype byte is present for every flag except 0 and 4 (the two
    // "active, table 0, funcref-implied" cases).
    const hasKindByte = flags !== 0 && flags !== 4;

    let tableIdx = 0;
    if (hasExplicitTable) {
      tableIdx = r.u32();
    }

    let offsetExpr: Uint8Array | null = null;
    if (isActive) {
      offsetExpr = constantExpression(r);
    }

    let kindByte: number | null = null;
    if (hasKindByte) {
      kindByte = r.byte(); // elemkind (funcidx variants) or reftype (expr variants)
    }

    const elemCount = r.u32();
    const funcIndices: number[] = [];
    let elemExprs: Uint8Array | null = null;
    if (usesExprs) {
      // Payload is `vec(expr)` — capture the raw expression bytes verbatim so
      // they can be re-emitted unchanged. Each expr is terminated by 0x0b.
      const exprStart = r.pos;
      for (let j = 0; j < elemCount; j++) {
        constantExpression(r);
      }
      elemExprs = r.data.slice(exprStart, r.pos);
    } else {
      for (let j = 0; j < elemCount; j++) {
        funcIndices.push(r.u32());
      }
    }

    obj.elements.push({ flags, tableIdx, offsetExpr, funcIndices, elemCount, kindByte, elemExprs });
  }
}

/**
 * #1841 test hook — parse a raw element-section body (the bytes that follow the
 * section id + size, i.e. starting at the segment count) and return the parsed
 * segments plus the final cursor position. The cursor MUST land exactly at the
 * end of `bytes`; any drift means a flag case desynced the reader. Kept narrow
 * so the internal `ByteReader` / `parseElementSection` stay unexported.
 */
export function parseElementSegmentsForTest(bytes: Uint8Array): {
  elements: ElementEntry[];
  finalPos: number;
} {
  const r = new ByteReader(bytes, 0);
  const obj = { elements: [] as ElementEntry[] } as unknown as ParsedObject;
  parseElementSection(r, bytes.length, obj);
  return { elements: obj.elements, finalPos: r.pos };
}

function parseCodeSection(r: ByteReader, _end: number, obj: ParsedObject): void {
  const start = r.pos;
  const count = r.u32();
  for (let i = 0; i < count; i++) {
    const bodySize = r.u32();
    const bodyEnd = r.pos + bodySize;

    // Parse locals
    const localDeclCount = r.u32();
    const locals: { count: number; type: number }[] = [];
    for (let j = 0; j < localDeclCount; j++) {
      const lcount = r.u32();
      const ltype = r.valueType();
      locals.push({ count: lcount, type: ltype });
    }

    // The rest is the code body (up to bodyEnd)
    const offset = r.pos - start;
    const body = r.data.slice(r.pos, bodyEnd);
    r.pos = bodyEnd;

    obj.code.push({ locals, body, offset });
  }
}

const ACTIVE_WITH_MEMORY = 2;
const PASSIVE = 1;

function parseDataSection(r: ByteReader, obj: ParsedObject): void {
  const start = r.pos;
  const count = r.u32();
  for (let i = 0; i < count; i++) {
    const flags = r.u32();
    if (flags > ACTIVE_WITH_MEMORY) throw new Error(`Unsupported data segment ${flags}`);
    const target =
      flags === PASSIVE
        ? undefined
        : { memory: flags === ACTIVE_WITH_MEMORY ? r.u32() : 0, offsetExpr: constantExpression(r) };
    const size = r.u32();
    obj.data.push({ target, offset: r.pos - start, bytes: r.bytes(size) });
  }
}

/** The bytes of a constant expression with its `end`. */
function constantExpression(r: ByteReader): Uint8Array {
  const start = r.pos;
  copyConstantExpression(r, new WasmEncoder(), (_space, index) => index);
  return r.data.slice(start, r.pos);
}

function parseTagSection(r: ByteReader, _end: number, obj: ParsedObject): void {
  const count = r.u32();
  for (let i = 0; i < count; i++) {
    const attribute = r.byte();
    const typeIdx = r.u32();
    obj.tags.push({ attribute, typeIdx });
  }
}

// ── Linking section parser ────────────────────────────────────────

function parseLinkingSection(r: ByteReader, end: number, obj: ParsedObject): void {
  const version = r.u32();
  if (version !== 2) {
    throw new Error(`Unsupported linking section version: ${version}`);
  }

  while (r.pos < end) {
    const subsectionType = r.byte();
    const subsectionSize = r.u32();
    const subsectionEnd = r.pos + subsectionSize;

    if (subsectionType === WASM_SYMBOL_TABLE) {
      parseSymbolTable(r, subsectionEnd, obj);
    } else {
      // Skip other subsections (segment info, init funcs, comdat info)
      r.pos = subsectionEnd;
    }
  }
}

function parseSymbolTable(r: ByteReader, _end: number, obj: ParsedObject): void {
  const count = r.u32();
  for (let i = 0; i < count; i++) {
    const kind = r.byte();
    const flags = r.u32();

    let name = "";
    let index = 0;
    let offset: number | undefined;
    let size: number | undefined;

    switch (kind) {
      case SYMTAB_FUNCTION:
      case SYMTAB_GLOBAL:
      case SYMTAB_EVENT:
      case SYMTAB_TABLE: {
        index = r.u32();
        if (!(flags & SYMBOL_UNDEFINED) || flags & SYMBOL_EXPLICIT_NAME) {
          name = r.name();
        }
        break;
      }
      case SYMTAB_DATA: {
        name = r.name();
        if (!(flags & SYMBOL_UNDEFINED)) {
          index = r.u32(); // segment index
          offset = r.u32();
          size = r.u32();
        }
        break;
      }
      case SYMTAB_SECTION: {
        index = r.u32(); // section index
        break;
      }
      default:
        throw new Error(`Unknown symbol kind: ${kind}`);
    }

    obj.symbols.push({ kind, name, index, flags, offset, size });
  }
}

// ── Relocation section parser ─────────────────────────────────────

function parseRelocSection(r: ByteReader, end: number, sectionName: string, obj: ParsedObject): void {
  const targetSection = r.u32(); // section index this reloc applies to
  const count = r.u32();
  const entries: RelocEntry[] = [];

  for (let i = 0; i < count; i++) {
    const type = r.byte();
    const offset = r.u32();
    const symbolIndex = r.u32();
    let addend: number | undefined;
    if (RELOC_HAS_ADDEND.has(type)) {
      addend = r.i32();
    }
    entries.push({ type, offset, symbolIndex, addend });
  }

  obj.relocations.set(sectionName, entries);
}
