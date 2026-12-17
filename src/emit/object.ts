// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Relocatable Wasm object file (.o) emitter.
 *
 * The module bytes are `emitBinary`'s own (via `emitRelocatableBinary`, which
 * pads and reports every index immediate of the code section), so an object
 * carries exactly the sections, index layout and validation of an executable
 * module. This file only adds the LLVM-style linking metadata:
 *   - "linking" custom section (version 2, symbol table)
 *   - "reloc.CODE" custom section (relocation entries for the code section)
 */

import type { WasmModule } from "../ir/types.js";
import { emitRelocatableBinary, type CodeRelocation } from "./binary.js";
import { WasmEncoder } from "./encoder.js";
import { LINKING_SUBSECTION, RELOC, SECTION, SYM_FLAGS, SYMTAB } from "./opcodes.js";
import { resolveLayout } from "./resolve-layout.js";

// ── Types ────────────────────────────────────────────────────────────

export interface RelocEntry {
  type: number; // RELOC.R_WASM_*
  offset: number; // byte offset within the section
  symbolIndex: number; // index into linking symbol table
}

export interface SymbolInfo {
  kind: number; // SYMTAB.*
  name: string;
  index: number; // function/global/tag index in the wasm index space
  flags: number; // SYM_FLAGS bitmask
}

// ── emitObject ───────────────────────────────────────────────────────

/** Emit a relocatable Wasm object file (.o) from an IR module */
export function emitObject(mod: WasmModule): Uint8Array {
  const { binary, relocations } = emitRelocatableBinary(mod);
  const symbols = buildSymbolTable(mod);
  const enc = new WasmEncoder();
  enc.bytes(binary);

  enc.section(SECTION.custom, (s) => {
    s.name("linking");
    s.u32(2); // linking metadata version
    const table = new WasmEncoder();
    table.vector(symbols, (sym, e) => {
      e.byte(sym.kind);
      e.u32(sym.flags);
      e.u32(sym.index);
      if (!(sym.flags & SYM_FLAGS.WASM_SYM_UNDEFINED)) e.name(sym.name);
    });
    const tableBytes = table.finish();
    s.byte(LINKING_SUBSECTION.WASM_SYMBOL_TABLE);
    s.u32(tableBytes.length);
    s.bytes(tableBytes);
  });

  if (relocations.length > 0) {
    const symbolBase = symbolBases(symbols);
    enc.section(SECTION.custom, (s) => {
      s.name("reloc.CODE");
      s.u32(codeSectionOrdinal(binary));
      s.vector(relocations, (r, e) => {
        e.byte(r.type);
        e.u32(r.offset);
        e.u32(relocationSymbol(r, symbolBase));
      });
    });
  }
  return enc.finish();
}

/**
 * Symbols in final index order: functions, then globals, then tags, each with
 * its imports first. A function, global or tag symbol therefore sits at its
 * kind's base plus its final index.
 */
function buildSymbolTable(mod: WasmModule): SymbolInfo[] {
  const layout = resolveLayout(mod);
  const exported = { func: new Set<number>(), global: new Set<number>() };
  for (const exp of mod.exports) {
    if (exp.desc.kind === "func") exported.func.add(layout.func(exp.desc.index));
    else if (exp.desc.kind === "global") exported.global.add(layout.global(exp.desc.index));
  }
  const symbols: SymbolInfo[] = [];
  const spaces = [
    { kind: SYMTAB.SYMTAB_FUNCTION, imports: "func", defined: mod.functions, exported: exported.func, prefix: "func" },
    {
      kind: SYMTAB.SYMTAB_GLOBAL,
      imports: "global",
      defined: mod.globals,
      exported: exported.global,
      prefix: "global",
    },
    { kind: SYMTAB.SYMTAB_EVENT, imports: "tag", defined: mod.tags, exported: new Set<number>(), prefix: "tag" },
  ] as const;
  for (const space of spaces) {
    let index = 0;
    for (const imp of mod.imports) {
      if (imp.desc.kind !== space.imports) continue;
      symbols.push({ kind: space.kind, name: imp.name, index: index++, flags: SYM_FLAGS.WASM_SYM_UNDEFINED });
    }
    for (const def of space.defined) {
      const flags = space.exported.has(index) ? SYM_FLAGS.WASM_SYM_EXPORTED : SYM_FLAGS.WASM_SYM_BINDING_LOCAL;
      symbols.push({ kind: space.kind, name: def.name || `__${space.prefix}_${index}`, index: index++, flags });
    }
  }
  return symbols;
}

/** Symbol-table position of each kind's first symbol. */
function symbolBases(symbols: SymbolInfo[]): Map<number, number> {
  const bases = new Map<number, number>();
  symbols.forEach((sym, position) => {
    if (!bases.has(sym.kind)) bases.set(sym.kind, position);
  });
  return bases;
}

/** A type relocation names the type index itself; the others name a symbol. */
function relocationSymbol(r: CodeRelocation, symbolBase: Map<number, number>): number {
  switch (r.type) {
    case RELOC.R_WASM_TYPE_INDEX_LEB:
      return r.index;
    case RELOC.R_WASM_FUNCTION_INDEX_LEB:
      return symbolBase.get(SYMTAB.SYMTAB_FUNCTION)! + r.index;
    case RELOC.R_WASM_GLOBAL_INDEX_LEB:
      return symbolBase.get(SYMTAB.SYMTAB_GLOBAL)! + r.index;
    case RELOC.R_WASM_TAG_INDEX_LEB:
      return symbolBase.get(SYMTAB.SYMTAB_EVENT)! + r.index;
    default:
      throw new Error(`unexpected code relocation type ${r.type}`);
  }
}

/** The position of the code section among the module's sections (reloc.CODE's target). */
function codeSectionOrdinal(binary: Uint8Array): number {
  let pos = 8; // magic + version
  for (let ordinal = 0; pos < binary.length; ordinal++) {
    const id = binary[pos++]!;
    if (id === SECTION.code) return ordinal;
    let size = 0;
    for (let shift = 0; ; shift += 7) {
      const byte = binary[pos++]!;
      size += (byte & 0x7f) * 2 ** shift;
      if ((byte & 0x80) === 0) break;
    }
    pos += size;
  }
  throw new Error("relocatable module has relocations but no code section");
}
