// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type {
  GlobalDef,
  Import,
  Instr,
  SourcePos,
  TypeDef,
  WasmExport,
  WasmFunction,
  WasmModule,
} from "../ir/types.js";
import { indexPhysicalTypes, planPhysicalTypeSection } from "../wasm/physical/type-layout.js";
import { type BranchHint, writeBranchHintSection } from "./branch-hint-section.js";
import { WasmEncoder } from "./encoder.js";
import { withoutSymbolIds } from "./debug-names.js";
import {
  fIdx,
  gIdx,
  relocationSink,
  setBodyRecording,
  setIndexResolution,
  bodyRecording,
  type BodyRecordingContext,
  type CodeRelocation,
} from "./index-resolution.js";
import {
  makeValidationCtx,
  resolveParamCount,
  setValidationCtx,
  valCtx,
  vIdx,
  vSignature,
} from "./index-validation.js";
import { encodeInstr, encodeInstrArray, makeInstrArrayEmitCache, setInstrArrayEmitCache } from "./instr-encoding.js";
import { OP, SECTION, TYPE } from "./opcodes.js";
import { resolveLayout, type ModuleLayout } from "./resolve-layout.js";
import { encodeTypeDef, encodeValType, groupLocals } from "./type-encoding.js";
import { readEnv } from "../env.js";

export type { CodeRelocation } from "./index-resolution.js";
export { encodeInstr } from "./instr-encoding.js";
export { encodeValType } from "./type-encoding.js";

/** A source map entry: from this wasm byte offset on, the code comes from `sourcePos`, or from no source. */
export interface SourceMapEntry {
  wasmOffset: number;
  sourcePos: SourcePos | undefined;
}

/** Result of binary emission with source map data */
export interface EmitResult {
  binary: Uint8Array;
  sourceMapEntries: SourceMapEntry[];
}

/** The module bytes plus what an object writer needs to relocate their code section (#8082). */
export interface RelocatableEmitResult {
  binary: Uint8Array;
  relocations: CodeRelocation[];
  /** Position of the code section among the module's sections; undefined when there are no bodies. */
  codeSectionIndex: number | undefined;
  /** The final index layout the bytes were encoded against. */
  layout: ModuleLayout;
}

/** How function bodies are encoded: plain (DAG-cached), recorded (source-map offsets), or recorded and relocatable. */
type BodyEncoding = "plain" | "recorded" | "relocatable";

/** Return flattened inclusive group ranges; ordinary flat inputs retain historical grouping. */
export function computeRecGroups(
  types: TypeDef[],
  forcedGroups: ReadonlyArray<readonly [number, number]> = [],
): Array<[number, number]> {
  return planPhysicalTypeSection(indexPhysicalTypes(types), forcedGroups).groups.map(({ start, end }) => [start, end]);
}

/** How many entries of a module another one carries already (#8635). */
export type ModuleStart = Readonly<Record<"types" | "functions" | "tags" | "globals" | "declaredFuncRefs", number>>;

/**
 * Emit a complete Wasm binary from an IR module, or what comes after its `start` (for `appendModule`). `layout` is for a
 * module whose code refers to entries by the indices they had in another one.
 */
export function emitBinary(mod: WasmModule, start?: ModuleStart, layout?: ModuleLayout): Uint8Array {
  return emitBinaryInternal(mod, "plain", start, layout).binary;
}

/**
 * Emit the same module bytes as `emitBinary`, except that every function,
 * global, tag and concrete type immediate in a body is a 5-byte padded LEB
 * that a linker can patch in place, and report those immediates. The
 * relocatable object writer (`emitObject`) adds its linking metadata to this.
 */
export function emitRelocatableBinary(mod: WasmModule): RelocatableEmitResult {
  const { binary, relocations, codeSectionIndex, layout } = emitBinaryInternal(mod, "relocatable");
  return { binary, relocations, codeSectionIndex, layout };
}

/**
 * Emit a Wasm binary and collect source map entries.
 *
 * Arms the #2043 always-on index validation (see `index-validation.ts`)
 * for the duration of this emit and disarms it in a finally, so direct
 * `encodeInstr` callers run unchecked.
 * JS2WASM_SKIP_INDEX_VALIDATION=1 is an escape hatch only.
 */
export function emitBinaryWithSourceMap(mod: WasmModule): EmitResult {
  const { binary, sourceMapEntries } = emitBinaryInternal(mod, "recorded");
  return { binary, sourceMapEntries };
}

function emitBinaryInternal(
  mod: WasmModule,
  encoding: BodyEncoding,
  start?: ModuleStart,
  finalLayout: ModuleLayout = resolveLayout(mod),
): EmitResult & RelocatableEmitResult {
  const relocations: CodeRelocation[] = [];
  try {
    setValidationCtx(readEnv("JS2WASM_SKIP_INDEX_VALIDATION") ? null : makeValidationCtx(mod));
    // #1916/#2710 — the final index layout is resolved once, at serialization: the
    // single point that sees the fully-settled index space (post late imports,
    // post DCE). All func/global references below dereference through it.
    setIndexResolution({ layout: finalLayout, relocations: encoding === "relocatable" ? relocations : null });
    setInstrArrayEmitCache(null);
    const emitted = emitBinaryWithSourceMapUnguarded(mod, encoding !== "plain", start);
    return { ...emitted, relocations, layout: finalLayout };
  } finally {
    setValidationCtx(null);
    setIndexResolution(null);
    setInstrArrayEmitCache(null);
  }
}

type UnguardedEmitResult = EmitResult & Pick<RelocatableEmitResult, "codeSectionIndex">;

/** The module without the entries before `start`. Types stay, because the groups of a type section need all of them. */
const entriesAfter = (mod: WasmModule, start: ModuleStart): WasmModule => ({
  ...mod,
  functions: mod.functions.slice(start.functions),
  tags: mod.tags.slice(start.tags),
  globals: mod.globals.slice(start.globals),
  declaredFuncRefs: mod.declaredFuncRefs.slice(start.declaredFuncRefs),
});

function emitBinaryWithSourceMapUnguarded(
  whole: WasmModule,
  recordBodies: boolean,
  start: ModuleStart | undefined,
): UnguardedEmitResult {
  const mod = start ? entriesAfter(whole, start) : whole;
  const enc = new WasmEncoder();
  const sourceMapEntries: SourceMapEntry[] = [];

  // Magic + Version
  enc.bytes([0x00, 0x61, 0x73, 0x6d]); // \0asm
  enc.bytes([0x01, 0x00, 0x00, 0x00]); // version 1

  emitTypeSection(mod, enc, start?.types ?? 0);
  emitImportSection(mod, enc);
  emitFunctionSection(mod, enc);
  emitTableSection(mod, enc);
  emitMemorySection(mod, enc);
  emitTagSection(mod, enc);
  emitGlobalSection(mod, enc);
  emitExportSection(mod, enc);
  emitStartSection(mod, enc);
  emitElementSection(mod, enc);
  emitDataCountSection(mod, enc);
  const codeSectionIndex = emitCodeSection(mod, enc, recordBodies, sourceMapEntries, start !== undefined);
  emitDataSection(mod, enc);
  emitNameSection(whole, enc);

  return { binary: enc.finish(), sourceMapEntries, codeSectionIndex };
}

function emitTypeSection(mod: WasmModule, enc: WasmEncoder, first: number): void {
  if (mod.types.length <= first) return;
  // Compute rec-group boundaries: any type with a forward reference (typeIdx > self)
  // must share a rec group with the referenced types so that WasmGC validation
  // accepts the cross-type reference. Without this, a class struct registered
  // before its dependent (vec/array) field types — e.g. `class C { rows: string[][] }`
  // where the `__arr_ref_1`/`__vec_ref_1` types are appended after the class
  // placeholder — fails with "Type index N is out of bounds" because each
  // singleton type can only reference earlier types or itself. (#1293)
  const forcedGroups = mod.canonicalRuntimeRecGroup
    ? [[mod.canonicalRuntimeRecGroup.start, mod.canonicalRuntimeRecGroup.end] as const]
    : [];
  const table = indexPhysicalTypes(mod.types);
  const groups = planPhysicalTypeSection(table, forcedGroups).groups.filter((group) => group.start >= first);
  enc.section(SECTION.type, (s) => {
    s.u32(groups.length);
    for (const { start, end, recursive } of groups) {
      if (recursive) {
        s.byte(TYPE.rec);
        s.u32(end - start + 1);
      }
      for (let i = start; i <= end; i++) {
        if (valCtx) valCtx.where = `type definition #${i}`;
        encodeTypeDef(table.entries[i]!.definition, s);
      }
    }
  });
}

function emitImportSection(mod: WasmModule, enc: WasmEncoder): void {
  if (mod.imports.length === 0) return;
  enc.section(SECTION.import, (s) => {
    s.vector(mod.imports, (imp, e) => {
      if (valCtx) valCtx.where = `import '${imp.module}.${imp.name}'`;
      encodeImport(imp, e);
    });
  });
}

function emitFunctionSection(mod: WasmModule, enc: WasmEncoder): void {
  if (mod.functions.length === 0) return;
  enc.section(SECTION.function, (s) => {
    s.vector(mod.functions, (f, e) => {
      if (valCtx) {
        valCtx.where = `function '${f.name || "?"}' signature`;
        vSignature(f.typeIdx);
      }
      e.u32(f.typeIdx);
    });
  });
}

function emitTableSection(mod: WasmModule, enc: WasmEncoder): void {
  if (mod.tables.length === 0) return;
  enc.section(SECTION.table, (s) => {
    s.vector(mod.tables, (t, e) => {
      e.byte(t.elementType === "funcref" ? TYPE.funcref : TYPE.externref);
      if (t.max !== undefined) {
        e.byte(0x01); // has max
        e.u32(t.min);
        e.u32(t.max);
      } else {
        e.byte(0x00);
        e.u32(t.min);
      }
    });
  });
}

function emitMemorySection(mod: WasmModule, enc: WasmEncoder): void {
  if (!mod.memories?.length) return;
  enc.section(SECTION.memory, (s) => {
    s.u32(mod.memories.length);
    for (const mem of mod.memories) {
      if (mem.max !== undefined) {
        s.byte(0x01);
        s.u32(mem.min);
        s.u32(mem.max);
      } else {
        s.byte(0x00);
        s.u32(mem.min);
      }
    }
  });
}

/** Exception tags. The section must precede the global section. */
function emitTagSection(mod: WasmModule, enc: WasmEncoder): void {
  if (mod.tags.length === 0) return;
  enc.section(SECTION.tag, (s) => {
    s.vector(mod.tags, (tag, e) => {
      if (valCtx) {
        valCtx.where = `tag '${tag.name}'`;
        vSignature(tag.typeIdx);
      }
      e.byte(0x00); // attribute: exception (0)
      e.u32(tag.typeIdx);
    });
  });
}

function emitGlobalSection(mod: WasmModule, enc: WasmEncoder): void {
  if (mod.globals.length === 0) return;
  enc.section(SECTION.global, (s) => {
    s.vector(mod.globals, (g, e) => {
      if (valCtx) {
        valCtx.where = `global '${g.name || "?"}' init`;
        valCtx.maxLocals = -1; // const-expr context: no locals exist
      }
      encodeGlobal(g, e);
    });
  });
}

function emitExportSection(mod: WasmModule, enc: WasmEncoder): void {
  if (mod.exports.length === 0) return;
  enc.section(SECTION.export, (s) => {
    s.vector(mod.exports, (exp, e) => {
      if (valCtx) valCtx.where = `export '${exp.name}'`;
      encodeExport(exp, e);
    });
  });
}

/** The function that runs on instantiation (#907). */
function emitStartSection(mod: WasmModule, enc: WasmEncoder): void {
  if (mod.startFuncIdx === undefined) return;
  enc.section(SECTION.start, (s) => {
    const start = fIdx(mod.startFuncIdx!);
    if (valCtx) {
      valCtx.where = "start function";
      vIdx("function", start, valCtx.numFuncs);
    }
    s.u32(start);
  });
}

/** Active segments (tables) and declarative segments (`ref.func` targets). */
function emitElementSection(mod: WasmModule, enc: WasmEncoder): void {
  const hasActiveElems = mod.elements.length > 0;
  const hasDeclaredRefs = mod.declaredFuncRefs.length > 0;
  if (!hasActiveElems && !hasDeclaredRefs) return;
  enc.section(SECTION.element, (s) => {
    const totalSegments = mod.elements.length + (hasDeclaredRefs ? 1 : 0);
    s.u32(totalSegments);
    // Active element segments (table initializers)
    for (const elem of mod.elements) {
      const explicitTable = elem.tableIdx !== 0;
      s.byte(explicitTable ? 0x02 : 0x00); // active funcref segment, implicit or explicit table
      if (explicitTable) {
        if (valCtx) {
          valCtx.where = "element-segment table";
          vIdx("table", elem.tableIdx, valCtx.numTables);
        }
        s.u32(elem.tableIdx);
      }
      if (valCtx) {
        valCtx.where = "element-segment offset";
        valCtx.maxLocals = -1; // const-expr context: no locals exist
      }
      for (const instr of elem.offset) encodeInstr(instr, s);
      s.byte(OP.end);
      if (explicitTable) s.byte(0x00); // elemkind = funcref
      s.u32(elem.funcIndices.length);
      if (valCtx) valCtx.where = "element-segment function list";
      for (const h of elem.funcIndices) {
        const resolved = fIdx(h);
        if (valCtx) vIdx("function", resolved, valCtx.numFuncs);
        s.u32(resolved);
      }
    }
    // Declarative element segment for ref.func targets
    if (hasDeclaredRefs) {
      s.byte(0x03); // declarative, elemkind
      s.byte(0x00); // elemkind = funcref
      s.u32(mod.declaredFuncRefs.length);
      if (valCtx) valCtx.where = "declared func ref";
      // (#1916 S3) Emit in RESOLVED-index order. The declarative segment is
      // order-independent, and its codegen-time determinism sort
      // (class-bodies.ts) sorts by RAW handle value — but a stable func handle's
      // raw magnitude (STABLE_FUNC_BASE + ordinal) differs from its final index,
      // so once ref.func'd functions flip to the stable regime the raw sort no
      // longer yields ascending FINAL indices. Resolving then sorting here keeps
      // the segment byte-identical regardless of which refs are stable handles.
      const resolvedDeclaredRefs = mod.declaredFuncRefs.map((h) => fIdx(h)).sort((a, b) => a - b);
      for (const resolved of resolvedDeclaredRefs) {
        if (valCtx) vIdx("function", resolved, valCtx.numFuncs);
        s.u32(resolved);
      }
    }
  });
}

/**
 * Data-count section (id 12) — REQUIRED before the code section as soon as a
 * body contains `memory.init` / `data.drop` (#4540). Validation is
 * single-pass: the validator reaches the code section before the data
 * section, so without this it cannot bound the segment index and rejects the
 * module outright ("data count section required"). Emitted ONLY when a
 * passive segment exists, so every module that predates bulk memory keeps
 * byte-identical output.
 */
function emitDataCountSection(mod: WasmModule, enc: WasmEncoder): void {
  if (!mod.dataSegments?.some((seg) => seg.passive)) return;
  enc.section(SECTION.dataCount, (s) => {
    s.u32(mod.dataSegments.length);
  });
}

/**
 * (#4134) `JS2WASM_EMIT_DUMP=1` debugging aid for a local-index breach, written to stderr before encoding.
 *
 * A breach is a mismatch between a body and its frame, so it lists every defined function with its frame size
 * (position, params + locals, name): the actionable question is which function has a frame the index WOULD fit.
 * It also names body arrays that two functions share: bodies are assigned by reference from a FunctionContext, and
 * a body still being appended to by another context can reference locals its own frame never declared.
 */
function dumpFunctionFrames(mod: WasmModule): void {
  const bodyOwners = new Map<Instr[], number[]>();
  for (const [position, f] of mod.functions.entries()) {
    bodyOwners.set(f.body, [...(bodyOwners.get(f.body) ?? []), position]);
  }
  for (const [, positions] of bodyOwners) {
    if (positions.length < 2) continue;
    const named = positions.map((p) => `${p}:${mod.functions[p]!.name}`).join(", ");
    process.stderr.write(`[js2:emit] SHARED BODY ARRAY across ${positions.length} functions: ${named}\n`);
  }
  const lines = mod.functions.map((f, position) => {
    const params = resolveParamCount(f.typeIdx);
    return `[js2:emit] ${position}\t${params >= 0 ? params + f.locals.length : "?"}\t${f.name}`;
  });
  process.stderr.write(`${lines.join("\n")}\n`);
}

/** Returns the position of the code section among the module's sections, which a relocatable emit reports. */
function emitCodeSection(
  mod: WasmModule,
  enc: WasmEncoder,
  recordBodies: boolean,
  sourceMapEntries: SourceMapEntry[],
  isPart: boolean,
): number | undefined {
  if (mod.functions.length === 0) return undefined;
  // Build code section body to determine code section payload offset
  const codeSectionBody = new WasmEncoder();
  // Collect per-function relative offset entries
  const funcRelativeEntries: { bodyOffset: number; instrOffset: number; sourcePos: SourcePos | undefined }[] = [];
  const branchHints = new Map<number, readonly BranchHint[]>();
  const imported = mod.imports.filter(({ desc }) => desc.kind === "func").length;

  codeSectionBody.u32(mod.functions.length); // vector count
  // (#4133) How many defined functions share each name. A local-index breach
  // is usually a body installed against another function's frame, and a
  // duplicated name is the strongest single hint that that is what happened —
  // so report it AT the failure instead of leaving the reader to guess from
  // the "#2043 late-import shift" boilerplate, which is a different cause.
  const definedNameCounts = new Map<string, number>();
  for (const f of mod.functions) definedNameCounts.set(f.name, (definedNameCounts.get(f.name) ?? 0) + 1);

  if (typeof process !== "undefined" && readEnv("JS2WASM_EMIT_DUMP")) dumpFunctionFrames(mod);

  for (const [functionPosition, f] of mod.functions.entries()) {
    if (valCtx) {
      // (#4030/#4133) Include the position and frame size. A bare name is not
      // enough to act on: the name can be synthesized or shared by several
      // declarations, and the whole point of a local-index breach is that the
      // body does not match the frame it was installed against.
      const sharing = definedNameCounts.get(f.name) ?? 1;
      valCtx.where =
        `function '${f.name || "?"}' (position ${functionPosition}, ` +
        `${f.locals.length} declared local${f.locals.length === 1 ? "" : "s"}` +
        (sharing > 1 ? `, NAME SHARED BY ${sharing} DEFINED FUNCTIONS` : "") +
        `)`;
      const params = resolveParamCount(f.typeIdx);
      valCtx.maxLocals = params >= 0 ? params + f.locals.length : -1;
    }
    const hints = recordBodies
      ? encodeRecordedFunction(f, codeSectionBody, funcRelativeEntries)
      : encodeFunction(f, codeSectionBody);
    if (hints.length > 0) branchHints.set(imported + functionPosition, hints);
  }

  const codeSectionData = codeSectionBody.finish();
  // They name functions by an index that neither a linker nor `appendModule` would look at.
  if (!isPart && !relocationSink) writeBranchHintSection(branchHints, enc);

  // Write the code section: id byte + length + data
  // The absolute offset of the code section payload within the final binary:
  // current enc.length + 1 (section id byte) + sizeof(u32(codeSectionData.length))
  const codeSectionIndex = enc.sectionCount;
  enc.byte(SECTION.code);
  enc.u32(codeSectionData.length);
  const codeSectionPayloadStart = enc.length;
  enc.bytes(codeSectionData);

  // Convert relative entries to absolute wasm byte offsets
  for (const entry of funcRelativeEntries) {
    if (sourceMapEntries.at(-1)?.sourcePos === entry.sourcePos) continue;
    sourceMapEntries.push({
      wasmOffset: codeSectionPayloadStart + entry.instrOffset,
      sourcePos: entry.sourcePos,
    });
  }
  return codeSectionIndex;
}

/** Active and, since #4540, passive segments for linear memory. */
function emitDataSection(mod: WasmModule, enc: WasmEncoder): void {
  if (!mod.dataSegments?.length) return;
  enc.section(SECTION.data, (s) => {
    s.u32(mod.dataSegments.length);
    for (const seg of mod.dataSegments) {
      if (seg.passive) {
        // Passive: no memory index, no offset expression. The module copies
        // it into a destination it owns via `memory.init`.
        s.byte(0x01);
      } else {
        // Active data segment for memory 0
        s.byte(0x00); // active, memory index 0
        // Offset expression: i32.const <offset>; end
        s.byte(OP.i32_const);
        s.i32(seg.offset);
        s.byte(OP.end);
      }
      // Data bytes
      s.u32(seg.bytes.length);
      s.bytes(seg.bytes);
    }
  });
}

/**
 * Custom "name" section — function names for debugging/treemap.
 * NOTE (#1916/#2710): this section is built POSITIONALLY (imports in
 * declaration order, then mod.functions in array order), which IS the final
 * layout order by construction — it reads no handles, so it needs no
 * resolution and stays correct after the handle flip.
 */
function emitNameSection(mod: WasmModule, enc: WasmEncoder): void {
  const nameEntries: { index: number; name: string }[] = [];
  // Import functions
  let funcIdx = 0;
  for (const imp of mod.imports) {
    if (imp.desc.kind === "func") {
      nameEntries.push({ index: funcIdx, name: imp.name.replace(/_import$/, "") });
      funcIdx++;
    }
  }
  // Local functions
  for (const f of mod.functions) {
    if (f.name) nameEntries.push({ index: funcIdx, name: withoutSymbolIds(f.name) });
    funcIdx++;
  }
  if (nameEntries.length > 0) {
    enc.section(SECTION.custom, (s) => {
      s.name("name");
      // Subsection 1: function names
      const sub = new WasmEncoder();
      sub.u32(nameEntries.length);
      for (const entry of nameEntries) {
        sub.u32(entry.index);
        sub.name(entry.name);
      }
      const subData = sub.finish();
      s.byte(1); // subsection id = 1 (function names)
      s.u32(subData.length);
      s.bytes(subData);
    });
  }
}

/** The locals declaration that opens a function body. */
function encodeLocalDecls(f: WasmFunction, body: WasmEncoder): void {
  body.vector(groupLocals(f.locals), (group, e) => {
    e.u32(group.count);
    encodeValType(group.type, e);
  });
}

function encodeBody(f: WasmFunction, body: WasmEncoder): void {
  encodeLocalDecls(f, body);
  encodeInstrArray(f.body, body);
  body.byte(OP.end);
}

/** Encode a function body when no source map was requested. Returns the hints for its branches. */
function encodeFunction(f: WasmFunction, enc: WasmEncoder): readonly BranchHint[] {
  const body = new WasmEncoder();
  setInstrArrayEmitCache(makeInstrArrayEmitCache(f.body));
  try {
    encodeBody(f, body);
  } finally {
    // A body can be shared by multiple functions. Never carry bytes or
    // their completed validation into the next function's local frame.
    setInstrArrayEmitCache(null);
  }
  const bodyBytes = body.finish();
  enc.u32(bodyBytes.length);
  enc.bytes(bodyBytes);
  return body.branchHints;
}

/** The same, tracking actual instruction offsets at every nesting level. */
function encodeRecordedFunction(
  f: WasmFunction,
  enc: WasmEncoder,
  entries: { bodyOffset: number; instrOffset: number; sourcePos: SourcePos | undefined }[],
): readonly BranchHint[] {
  const bodyStartInSection = enc.length;
  const body = new WasmEncoder();
  const recording: BodyRecordingContext = {
    encoder: body,
    entries: [],
    activeArrays: new Set(),
    relocations: relocationSink ? [] : undefined,
  };
  const previousRecording = bodyRecording;
  setBodyRecording(recording);
  try {
    // Inside the recording scope, so typed locals' type indices are relocated too.
    encodeBody(f, body);
  } finally {
    setBodyRecording(previousRecording);
  }
  const bodyBytes = body.finish();
  const u32PrefixSize = leb128UnsignedSize(bodyBytes.length);
  for (const entry of recording.entries)
    entries.push({
      bodyOffset: bodyStartInSection,
      instrOffset: bodyStartInSection + u32PrefixSize + entry.instrOffset,
      sourcePos: entry.sourcePos,
    });
  for (const r of recording.relocations ?? [])
    relocationSink!.push({ ...r, offset: bodyStartInSection + u32PrefixSize + r.offset });
  enc.u32(bodyBytes.length);
  enc.bytes(bodyBytes);
  return body.branchHints;
}

/** Calculate the byte size of an unsigned LEB128 encoding */
function leb128UnsignedSize(value: number): number {
  let size = 0;
  do {
    value >>>= 7;
    size++;
  } while (value !== 0);
  return size;
}

function encodeImport(imp: Import, enc: WasmEncoder): void {
  enc.name(imp.module);
  enc.name(imp.name);
  switch (imp.desc.kind) {
    case "func":
      if (valCtx) vSignature(imp.desc.typeIdx);
      enc.byte(0x00);
      enc.u32(imp.desc.typeIdx);
      break;
    case "table":
      enc.byte(0x01);
      enc.byte(imp.desc.elementType === "funcref" ? TYPE.funcref : TYPE.externref);
      if (imp.desc.max !== undefined) {
        enc.byte(0x01);
        enc.u32(imp.desc.min);
        enc.u32(imp.desc.max);
      } else {
        enc.byte(0x00);
        enc.u32(imp.desc.min);
      }
      break;
    case "memory":
      enc.byte(0x02); // import kind: memory
      // limits: flags byte (0x01 = has max) then min[, max]
      if (imp.desc.max !== undefined) {
        enc.byte(0x01);
        enc.u32(imp.desc.min);
        enc.u32(imp.desc.max);
      } else {
        enc.byte(0x00);
        enc.u32(imp.desc.min);
      }
      break;
    case "global":
      enc.byte(0x03);
      encodeValType(imp.desc.type, enc);
      enc.byte(imp.desc.mutable ? 0x01 : 0x00);
      break;
    case "tag":
      if (valCtx) vSignature(imp.desc.typeIdx);
      enc.byte(0x04); // import kind: tag
      enc.byte(0x00); // attribute: exception
      enc.u32(imp.desc.typeIdx);
      break;
  }
}

function encodeGlobal(g: GlobalDef, enc: WasmEncoder): void {
  encodeValType(g.type, enc);
  enc.byte(g.mutable ? 0x01 : 0x00);
  for (const instr of g.init) encodeInstr(instr, enc);
  enc.byte(OP.end);
}

function encodeExport(exp: WasmExport, enc: WasmEncoder): void {
  // #1916/#2710 — func/global export descriptors carry handles; resolve to
  // final indices here. Table/memory/tag spaces never shift and stay raw.
  const k = exp.desc.kind;
  const resolved = k === "func" ? fIdx(exp.desc.index) : k === "global" ? gIdx(exp.desc.index) : exp.desc.index;
  if (valCtx) {
    if (k === "func") vIdx("function", resolved, valCtx.numFuncs);
    else if (k === "global") vIdx("global", resolved, valCtx.numGlobals);
    else if (k === "table") vIdx("table", resolved, valCtx.numTables);
    else if (k === "tag") vIdx("exception tag", resolved, valCtx.numTags);
    else vIdx("memory", resolved, valCtx.numMemories);
  }
  enc.name(exp.name);
  const kindByte =
    exp.desc.kind === "func"
      ? 0x00
      : exp.desc.kind === "table"
        ? 0x01
        : exp.desc.kind === "memory"
          ? 0x02
          : exp.desc.kind === "tag"
            ? 0x04
            : 0x03;
  enc.byte(kindByte);
  enc.u32(resolved);
}

/** Emit a sourceMappingURL custom section */
export function emitSourceMappingURLSection(enc: WasmEncoder, url: string): void {
  enc.section(SECTION.custom, (s) => {
    s.name("sourceMappingURL");
    s.name(url);
  });
}
