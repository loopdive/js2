// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Relocatable Wasm object file (.o) emitter.
 *
 * The module bytes are `emitBinary`'s own (via `emitRelocatableBinary`), so an
 * object carries exactly the sections, index layout and validation of an
 * executable module. This file only adds the LLVM-style linking metadata:
 *   - "linking" custom section (version 2, symbol table: functions, globals, tags)
 *   - "reloc.CODE" custom section (relocation entries for the code section)
 *
 * What is relocatable: only the code section. Every function index (`call`,
 * `return_call`, `ref.func`), global index (`global.get`/`global.set`), tag
 * index (`throw`, `catch`, `try_table` clauses) and concrete type index
 * (GC/reference opcodes, `call_indirect`/`call_ref` signatures, typed block
 * types, reference value types in blocks and local declarations) in a body is
 * a 5-byte padded LEB with a relocation.
 *
 * Not relocatable (plain LEBs with no reloc.* section, follow-up #8107):
 * global initializers (`ref.func`/`global.get` in a constant expression),
 * element segments (function lists and offsets), the start section, export
 * descriptors, the `call_indirect` table index, and every type index outside
 * the code section (type, import, function, tag and global sections). A linker
 * must therefore treat those as fixed. The in-repo linker (`src/link`) cannot
 * read these objects yet: it rejects GC type definitions ("Unsupported type
 * form 0x50"), the same as for the gc target's objects on main.
 */

import type { LoweredInstr } from "../wasm/model/neutral-instructions.js";
import type { WasmModule } from "../ir/types.js";
import { emitRelocatableBinary, type CodeRelocation } from "./binary.js";
import { WasmEncoder } from "./encoder.js";
import { LINKING_SUBSECTION, RELOC, SECTION, SYM_FLAGS, SYMTAB } from "./opcodes.js";
import type { ModuleLayout } from "./resolve-layout.js";

interface SymbolInfo {
  kind: number; // SYMTAB.*
  name: string;
  index: number; // function/global/tag index in the wasm index space
  flags: number; // SYM_FLAGS bitmask
}

// ── emitObject ───────────────────────────────────────────────────────

/** Emit a relocatable Wasm object file (.o) from an IR module */
export function emitObject(mod: WasmModule<LoweredInstr>): Uint8Array {
  const { binary, relocations, codeSectionIndex, layout } = emitRelocatableBinary(mod);
  const { symbols, firstSymbol } = buildSymbolTable(mod, layout);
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

  if (codeSectionIndex !== undefined && relocations.length > 0) {
    enc.section(SECTION.custom, (s) => {
      s.name("reloc.CODE");
      s.u32(codeSectionIndex);
      s.vector(relocations, (r, e) => {
        e.byte(r.type);
        e.u32(r.offset);
        e.u32(relocationSymbol(r, firstSymbol));
      });
    });
  }
  return enc.finish();
}

/** Symbol-table position of the first function, global and tag symbol. */
type FirstSymbol = Record<"func" | "global" | "tag", number>;

/**
 * Symbols in final index order: functions, then globals, then tags, each with
 * its imports first, so a symbol sits at its kind's first position plus its
 * final index.
 */
function buildSymbolTable(
  mod: WasmModule<unknown>,
  layout: ModuleLayout,
): { symbols: SymbolInfo[]; firstSymbol: FirstSymbol } {
  const exported = { func: new Set<number>(), global: new Set<number>() };
  for (const exp of mod.exports) {
    if (exp.desc.kind === "func") exported.func.add(layout.func(exp.desc.index));
    else if (exp.desc.kind === "global") exported.global.add(layout.global(exp.desc.index));
  }
  const symbols: SymbolInfo[] = [];
  const firstSymbol: FirstSymbol = { func: 0, global: 0, tag: 0 };
  const spaces = [
    { kind: SYMTAB.SYMTAB_FUNCTION, imports: "func", defined: mod.functions, exported: exported.func },
    { kind: SYMTAB.SYMTAB_GLOBAL, imports: "global", defined: mod.globals, exported: exported.global },
    { kind: SYMTAB.SYMTAB_EVENT, imports: "tag", defined: mod.tags, exported: new Set<number>() },
  ] as const;
  for (const space of spaces) {
    firstSymbol[space.imports] = symbols.length;
    let index = 0;
    for (const imp of mod.imports) {
      if (imp.desc.kind !== space.imports) continue;
      symbols.push({ kind: space.kind, name: imp.name, index: index++, flags: SYM_FLAGS.WASM_SYM_UNDEFINED });
    }
    for (const def of space.defined) {
      const flags = space.exported.has(index) ? SYM_FLAGS.WASM_SYM_EXPORTED : SYM_FLAGS.WASM_SYM_BINDING_LOCAL;
      symbols.push({ kind: space.kind, name: def.name || `__${space.imports}_${index}`, index: index++, flags });
    }
  }
  return { symbols, firstSymbol };
}

/** A type relocation names the type index itself; the others name a symbol. */
function relocationSymbol(r: CodeRelocation, firstSymbol: FirstSymbol): number {
  switch (r.type) {
    case RELOC.R_WASM_TYPE_INDEX_LEB:
      return r.index;
    case RELOC.R_WASM_FUNCTION_INDEX_LEB:
      return firstSymbol.func + r.index;
    case RELOC.R_WASM_GLOBAL_INDEX_LEB:
      return firstSymbol.global + r.index;
    case RELOC.R_WASM_TAG_INDEX_LEB:
      return firstSymbol.tag + r.index;
  }
}
