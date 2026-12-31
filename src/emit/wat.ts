// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { indexPhysicalTypes, planPhysicalTypeSection } from "../wasm/physical/type-layout.js";
import { walkInstructions } from "../wasm/model/instruction-walk.js";
import type { MemoryDef } from "../wasm/model/module-records.js";
import { type FinishedModule, unpacked } from "./finished-module.js";
import { gcProgram } from "../wasm/physical/neutral-to-gc.js";
import type {
  BlockType,
  FieldDef,
  FuncTypeDef,
  Instr,
  TypeDef,
  ValType,
  WasmFunction,
  WasmModule,
} from "../ir/types.js";
import { resolveLayout, type ModuleLayout } from "./resolve-layout.js";

const memoryLimits = ({ min, max, shared }: MemoryDef): string =>
  [min, ...(max === undefined ? [] : [max]), ...(shared ? ["shared"] : [])].join(" ");

// (#1916 S3) Debug-WAT func-handle resolution. Instruction immediates may hold
// stable func handles (STABLE_FUNC_BASE + ordinal) whose raw magnitude is not
// the final function index. `emitWat` arms this from `resolveLayout(mod)` (the
// same seam `binary.ts` uses) so `call`/`return_call`/`ref.func` and the
// element/declared-ref lists print RESOLVED indices — keeping the debug WAT
// consistent with the emitted binary. Module-level (mirrors binary.ts `layout`);
// `emitWat` is not reentrant.
let watLayout: ModuleLayout | null = null;
function resolveFuncIdx(h: number): number {
  return watLayout ? watLayout.func(h) : h;
}

/**
 * Compute the set of type indices that can be inlined into their sole
 * referencing function definition.  A func type qualifies when:
 *   1. It is a plain "func" type (not struct/array/rec/sub).
 *   2. It is referenced exactly once across the entire module.
 *   3. That single reference comes from a WasmFunction.typeIdx (not from
 *      an import, tag, call_indirect, call_ref, block type, or ValType ref).
 */
function computeInlineableTypes(mod: WasmModule): Set<number> {
  // refCount: total number of references to each type index
  const refCount = new Map<number, number>();
  // nonFuncRef: type indices referenced from non-func-definition contexts
  const nonFuncRef = new Set<number>();

  const bump = (idx: number) => refCount.set(idx, (refCount.get(idx) ?? 0) + 1);
  const markNonFunc = (idx: number) => {
    bump(idx);
    nonFuncRef.add(idx);
  };

  // --- Imports ---
  for (const imp of mod.imports) {
    if (imp.desc.kind === "func") markNonFunc(imp.desc.typeIdx);
  }

  // --- Tags ---
  for (const tag of mod.tags) {
    markNonFunc(tag.typeIdx);
  }

  // --- Functions (the one "func definition" reference) ---
  for (const f of mod.functions) {
    bump(f.typeIdx);
    // Scan instructions for call_indirect, call_ref, and block-type refs
    walkInstrs(f.body, (instr) => {
      if (instr.op === "call_indirect" || instr.op === "return_call_indirect") markNonFunc(instr.typeIdx);
      if (instr.op === "call_ref" || instr.op === "return_call_ref") markNonFunc(instr.typeIdx);
    });
    walkBlockTypes(f.body, (bt) => {
      if (bt.kind === "type") markNonFunc(bt.typeIdx);
    });
  }

  // Build result set
  const inlineable = new Set<number>();
  for (let i = 0; i < mod.types.length; i++) {
    const t = mod.types[i]!;
    if (t.kind === "func" && (refCount.get(i) ?? 0) === 1 && !nonFuncRef.has(i)) {
      inlineable.add(i);
    }
  }
  return inlineable;
}

/** Walk all instructions (recursively into blocks) and call visitor on each */
const walkInstrs = walkInstructions;

/** Walk all block types in instructions */
function walkBlockTypes(instrs: Instr[], visitor: (bt: BlockType) => void): void {
  walkInstructions(instrs, (instr) => {
    if ("blockType" in instr) {
      visitor((instr as any).blockType);
    }
  });
}

/** Escape a string for WAT text format (inside double quotes).
 *  Handles backslash, double-quote, and control characters. */
export function escapeWatString(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    if (ch === 0x5c)
      out += "\\\\"; // backslash
    else if (ch === 0x22)
      out += '\\"'; // double-quote
    else if (ch === 0x0a)
      out += "\\n"; // newline
    else if (ch === 0x0d)
      out += "\\r"; // carriage return
    else if (ch === 0x09)
      out += "\\t"; // tab
    else if (ch < 0x20 || ch === 0x7f) {
      // Other control characters — emit as \xx hex escape
      out += "\\" + ch.toString(16).padStart(2, "0");
    } else {
      out += s[i];
    }
  }
  return out;
}

/** Emit a WAT text representation of the IR module */
export function emitWat(program: FinishedModule, opts?: { onlyFunctions?: Set<string> }): string {
  const mod = gcProgram(unpacked(program));
  const lines: string[] = [];
  const indent = (depth: number) => "  ".repeat(depth);
  const explicit = mod.types.some((type) => type.kind === "rec");
  const physicalTable = explicit ? indexPhysicalTypes(mod.types) : undefined;
  const typeDefinitions = physicalTable?.entries.map((entry) => entry.definition) ?? mod.types;
  const inlineableTypes = explicit ? new Set<number>() : computeInlineableTypes(mod);
  watLayout = resolveLayout(mod); // (#1916 S3) resolve stable func handles for debug WAT

  lines.push("(module");

  // Explicit groups keep every declaration, so numeric references cannot shift.
  if (physicalTable) {
    const forced = mod.canonicalRuntimeRecGroup
      ? [[mod.canonicalRuntimeRecGroup.start, mod.canonicalRuntimeRecGroup.end] as const]
      : [];
    for (const { start, end, recursive } of planPhysicalTypeSection(physicalTable, forced).groups) {
      if (recursive) lines.push("  (rec");
      for (let i = start; i <= end; i++) {
        lines.push(`${indent(recursive ? 2 : 1)}${formatTypeDef(typeDefinitions[i]!, i, true)}`);
      }
      if (recursive) lines.push("  )");
    }
  } else {
    // Inline function signatures do not remove numeric type slots: later
    // functions, imports, tags and instructions still use the original indices.
    for (let i = 0; i < mod.types.length; i++) {
      lines.push(`${indent(1)}${formatTypeDef(mod.types[i]!, i)}`);
    }
  }

  // Imports
  for (const imp of mod.imports) {
    const desc =
      imp.desc.kind === "func"
        ? `(func $${imp.name}_import (type ${imp.desc.typeIdx}))`
        : imp.desc.kind === "global"
          ? `(global $${imp.name} ${imp.desc.mutable ? `(mut ${formatValType(imp.desc.type)})` : formatValType(imp.desc.type)})`
          : imp.desc.kind === "table"
            ? `(table ${imp.desc.min} ${imp.desc.max ?? ""} ${imp.desc.elementType})`
            : imp.desc.kind === "memory"
              ? `(memory ${memoryLimits(imp.desc)})`
              : `(tag (type ${imp.desc.typeIdx}))`;
    lines.push(`${indent(1)}(import "${escapeWatString(imp.module)}" "${escapeWatString(imp.name)}" ${desc})`);
  }

  // Globals
  for (const g of mod.globals) {
    const mutStr = g.mutable ? `(mut ${formatValType(g.type)})` : formatValType(g.type);
    const initStr = g.init.map((i) => formatInstr(i, 0)).join(" ");
    lines.push(`${indent(1)}(global $${g.name} ${mutStr} (${initStr}))`);
  }

  // Tables
  for (const t of mod.tables) {
    lines.push(`${indent(1)}(table ${t.min} ${t.max !== undefined ? t.max : ""} ${t.elementType})`);
  }

  // Memories
  if (mod.memories) {
    for (const memory of mod.memories) lines.push(`${indent(1)}(memory ${memoryLimits(memory)})`);
  }

  // Elements
  for (const elem of mod.elements) {
    const offsetStr = elem.offset.map((i) => formatInstr(i, 0)).join(" ");
    const funcStr = elem.funcIndices.map(resolveFuncIdx).join(" ");
    const tableStr = elem.tableIdx === 0 ? "" : ` (table ${elem.tableIdx})`;
    lines.push(`${indent(1)}(elem${tableStr} (offset ${offsetStr}) func ${funcStr})`);
  }

  // Declarative element segment for ref.func targets
  if (mod.declaredFuncRefs.length > 0) {
    const funcStr = mod.declaredFuncRefs
      .map(resolveFuncIdx)
      .sort((a, b) => a - b)
      .join(" ");
    lines.push(`${indent(1)}(elem declare func ${funcStr})`);
  }

  // Tags
  for (let i = 0; i < mod.tags.length; i++) {
    const tag = mod.tags[i]!;
    lines.push(`${indent(1)}(tag $${tag.name} (type ${tag.typeIdx}))`);
  }

  // Functions
  const numImportFuncs = mod.imports.filter((i) => i.desc.kind === "func").length;

  for (let i = 0; i < mod.functions.length; i++) {
    const f = mod.functions[i]!;
    if (opts?.onlyFunctions && !opts.onlyFunctions.has(f.name)) continue;
    if (physicalTable) {
      const definition = typeDefinitions[f.typeIdx];
      const signature = definition?.kind === "sub" ? definition.type : definition;
      if (signature?.kind !== "func") throw new Error(`type ${f.typeIdx} is not a function signature`);
    }
    lines.push(formatFunction(f, i + numImportFuncs, typeDefinitions, inlineableTypes));
  }

  // Exports
  for (const exp of mod.exports) {
    const index = exp.desc.kind === "func" ? resolveFuncIdx(exp.desc.index) : exp.desc.index;
    lines.push(`${indent(1)}(export "${escapeWatString(exp.name)}" (${exp.desc.kind} ${index}))`);
  }

  // Start function (#907)
  if (mod.startFuncIdx !== undefined) {
    lines.push(`${indent(1)}(start ${resolveFuncIdx(mod.startFuncIdx)})`);
  }

  // Data segments (active, and passive since #4540, for linear memory)
  if (mod.dataSegments && mod.dataSegments.length > 0) {
    for (const seg of mod.dataSegments) {
      const hexBytes = Array.from(seg.bytes)
        .map((b) => `\\${b.toString(16).padStart(2, "0")}`)
        .join("");
      // A passive segment carries no offset expression — it is copied into a
      // runtime-chosen destination by `memory.init`.
      lines.push(
        seg.passive ? `${indent(1)}(data "${hexBytes}")` : `${indent(1)}(data (i32.const ${seg.offset}) "${hexBytes}")`,
      );
    }
  }

  lines.push(")");
  return lines.join("\n");
}

function formatTypeDef(t: TypeDef, idx: number, physical = false): string {
  switch (t.kind) {
    case "func": {
      const params = t.params.map((p) => formatValType(p)).join(" ");
      const results = t.results.map((r) => formatValType(r)).join(" ");
      return `(type $${t.name || `type${idx}`} (func${params ? ` (param ${params})` : ""}${results ? ` (result ${results})` : ""}))`;
    }
    case "struct": {
      const fields = t.fields.map((f) => formatFieldDef(f)).join(" ");
      if (t.superTypeIdx !== undefined) {
        const finalStr = t.final ? " final" : "";
        const superStr = t.superTypeIdx >= 0 ? (physical ? ` ${t.superTypeIdx}` : ` $type${t.superTypeIdx}`) : "";
        return `(type $${t.name} (sub${finalStr}${superStr} (struct ${fields})))`;
      }
      return `(type $${t.name} (struct ${fields}))`;
    }
    case "array":
      return `(type $${t.name} (array ${t.mutable ? "(mut " : ""}${formatStorageType(t.element)}${t.mutable ? ")" : ""}))`;
    case "rec": {
      const inner = t.types.map((sub, i) => `    ${formatTypeDef(sub, idx + i)}`).join("\n");
      return `(rec\n${inner}\n  )`;
    }
    case "sub": {
      const superStr = t.superType !== null ? (physical ? ` ${t.superType}` : ` $type${t.superType}`) : "";
      const innerType = formatTypeDef(t.type, idx, physical);
      const finalStr = physical && t.final ? " final" : "";
      return `(type $${t.name} (sub${finalStr}${superStr} ${innerType.replace(/^\(type \$\S+ /, "").replace(/\)$/, "")}))`;
    }
  }
}

function formatStorageType(t: ValType): string {
  if (t.kind === "i8") return "i8";
  if (t.kind === "i16") return "i16";
  return formatValType(t);
}

function formatFieldDef(f: FieldDef): string {
  const mutStr = f.mutable ? `(mut ${formatStorageType(f.type)})` : formatStorageType(f.type);
  return `(field $${f.name} ${mutStr})`;
}

function formatValType(t: ValType): string {
  switch (t.kind) {
    case "i32":
      return "i32";
    case "i64":
      return "i64";
    case "f32":
      return "f32";
    case "f64":
      return "f64";
    case "funcref":
      return "funcref";
    case "externref":
      return "externref";
    case "eqref":
      return "eqref";
    case "anyref":
      return "anyref";
    case "ref_extern":
      return "(ref extern)";
    case "ref":
      return `(ref ${t.typeIdx})`;
    case "ref_null":
      return `(ref null ${t.typeIdx})`;
    case "v128":
      return "v128";
    case "i8":
      return "i8";
    case "i16":
      return "i16";
  }
}

function formatFunction(
  f: WasmFunction,
  _globalIdx: number,
  types: readonly TypeDef[],
  inlineableTypes: Set<number>,
): string {
  const lines: string[] = [];

  // If the function's type is single-use, inline the signature instead of referencing the type
  let sigStr: string;
  if (inlineableTypes.has(f.typeIdx)) {
    const t = types[f.typeIdx] as FuncTypeDef;
    const params = t.params.map((p) => formatValType(p)).join(" ");
    const results = t.results.map((r) => formatValType(r)).join(" ");
    sigStr = `${params ? ` (param ${params})` : ""}${results ? ` (result ${results})` : ""}`;
  } else {
    sigStr = ` (type ${f.typeIdx})`;
  }

  // Exports are emitted via mod.exports (trailing export section) — no inline export here
  lines.push(`  (func $${f.name}${sigStr}`);

  // Locals
  for (const local of f.locals) {
    lines.push(`    (local $${local.name} ${formatValType(local.type)})`);
  }

  // Body
  for (const instr of f.body) {
    lines.push(formatInstrIndented(instr, 2));
  }

  lines.push("  )");
  return lines.join("\n");
}

function formatInstrIndented(instr: Instr, depth: number): string {
  const pad = "  ".repeat(depth);

  switch (instr.op) {
    case "block": {
      const bt = formatBlockType(instr.blockType);
      const inner = instr.body.map((i) => formatInstrIndented(i, depth + 1)).join("\n");
      return `${pad}(block${bt}\n${inner}\n${pad})`;
    }
    case "loop": {
      const bt = formatBlockType(instr.blockType);
      const inner = instr.body.map((i) => formatInstrIndented(i, depth + 1)).join("\n");
      return `${pad}(loop${bt}\n${inner}\n${pad})`;
    }
    case "if": {
      const bt = formatBlockType(instr.blockType);
      const thenStr = instr.then.map((i) => formatInstrIndented(i, depth + 1)).join("\n");
      const hasElse = instr.else && instr.else.length > 0;
      const needsElse = hasElse || instr.blockType.kind === "val";
      if (needsElse) {
        const elseStr = hasElse
          ? instr.else!.map((i) => formatInstrIndented(i, depth + 1)).join("\n")
          : `${pad}    unreachable`;
        return `${pad}(if${bt}\n${pad}  (then\n${thenStr}\n${pad}  )\n${pad}  (else\n${elseStr}\n${pad}  )\n${pad})`;
      }
      return `${pad}(if${bt}\n${pad}  (then\n${thenStr}\n${pad}  )\n${pad})`;
    }
    case "try": {
      const bt = formatBlockType(instr.blockType);
      let result = `${pad}(try${bt}\n${pad}  (do\n`;
      result += instr.body.map((i) => formatInstrIndented(i, depth + 2)).join("\n");
      result += `\n${pad}  )`;
      for (const c of instr.catches) {
        result += `\n${pad}  (catch ${c.tagIdx}\n`;
        result += c.body.map((i) => formatInstrIndented(i, depth + 2)).join("\n");
        result += `\n${pad}  )`;
      }
      if (instr.catchAll) {
        result += `\n${pad}  (catch_all\n`;
        result += instr.catchAll.map((i) => formatInstrIndented(i, depth + 2)).join("\n");
        result += `\n${pad}  )`;
      }
      result += `\n${pad})`;
      return result;
    }
    case "try_table": {
      const bt = formatBlockType(instr.blockType);
      let result = `${pad}(try_table${bt}`;
      for (const clause of instr.catches) {
        if (clause.kind === "catch" || clause.kind === "catch_ref") {
          result += ` (${clause.kind} ${clause.tagIdx} ${clause.depth})`;
        } else {
          result += ` (${clause.kind} ${clause.depth})`;
        }
      }
      if (instr.body.length > 0) {
        result += `\n${instr.body.map((i) => formatInstrIndented(i, depth + 1)).join("\n")}\n${pad}`;
      }
      result += ")";
      return result;
    }
    default:
      return `${pad}${formatInstr(instr, depth)}`;
  }
}

function formatBlockType(bt: BlockType): string {
  switch (bt.kind) {
    case "empty":
      return "";
    case "val":
      return ` (result ${formatValType(bt.type)})`;
    case "type":
      return ` (type ${bt.typeIdx})`;
  }
}

function formatInstr(instr: Instr, _depth: number): string {
  switch (instr.op) {
    case "local.get":
      return `local.get ${instr.index}`;
    case "local.set":
      return `local.set ${instr.index}`;
    case "local.tee":
      return `local.tee ${instr.index}`;
    case "global.get":
      return `global.get ${instr.index}`;
    case "global.set":
      return `global.set ${instr.index}`;
    case "i32.const":
      return `i32.const ${instr.value}`;
    case "i64.const":
      return `i64.const ${instr.value}`;
    case "f64.const":
      return `f64.const ${Object.is(instr.value, -0) ? "-0.0" : instr.value}`;
    case "f32.const":
      return `f32.const ${Object.is(instr.value, -0) ? "-0.0" : instr.value}`;
    case "br":
      return `br ${instr.depth}`;
    case "br_if":
      return `br_if ${instr.depth}`;
    case "br_on_non_null":
      return `br_on_non_null ${instr.depth}`;
    case "br_table":
      return `br_table ${[...instr.targets, instr.defaultDepth].join(" ")}`;
    case "call":
      return `call ${resolveFuncIdx(instr.funcIdx)}`;
    case "return_call":
      return `return_call ${resolveFuncIdx(instr.funcIdx)}`;
    case "call_indirect":
    case "return_call_indirect":
      return `${instr.op} (type ${instr.typeIdx})`;
    case "struct.new":
      return `struct.new ${instr.typeIdx}`;
    case "struct.get":
      return `struct.get ${instr.typeIdx} ${instr.fieldIdx}`;
    case "struct.set":
      return `struct.set ${instr.typeIdx} ${instr.fieldIdx}`;
    case "array.new":
      return `array.new ${instr.typeIdx}`;
    case "array.new_data":
      return `array.new_data ${instr.typeIdx} ${instr.dataIdx}`;
    case "array.new_fixed":
      return `array.new_fixed ${instr.typeIdx} ${instr.length}`;
    case "array.new_default":
      return `array.new_default ${instr.typeIdx}`;
    case "array.get":
      return `array.get ${instr.typeIdx}`;
    case "array.get_s":
      return `array.get_s ${instr.typeIdx}`;
    case "array.get_u":
      return `array.get_u ${instr.typeIdx}`;
    case "array.set":
      return `array.set ${instr.typeIdx}`;
    case "array.copy":
      return `array.copy ${instr.dstTypeIdx} ${instr.srcTypeIdx}`;
    case "array.fill":
      return `array.fill ${instr.typeIdx}`;
    case "ref.null":
      return `ref.null ${instr.typeIdx}`;
    case "ref.null.extern":
      return "ref.null extern";
    case "ref.null.eq":
      return "ref.null eq";
    case "ref.null.func":
      return "ref.null func";
    case "ref.cast":
      return `ref.cast (ref ${instr.typeIdx})`;
    case "ref.cast_null":
      return `ref.cast null (ref null ${instr.typeIdx})`;
    case "any.convert_extern":
      return "any.convert_extern";
    case "extern.convert_any":
      return "extern.convert_any";
    case "ref.test_null.eq":
      return "ref.test (ref null eq)";
    case "ref.test":
      return `ref.test (ref ${instr.typeIdx})`;
    case "ref.func":
      return `ref.func ${resolveFuncIdx(instr.funcIdx)}`;
    case "call_ref":
      return `call_ref ${instr.typeIdx}`;
    case "return_call_ref":
      return `return_call_ref ${instr.typeIdx}`;
    case "throw":
      return `throw ${instr.tagIdx}`;
    case "rethrow":
      return `rethrow ${instr.depth}`;
    // Memory load/store (linear memory)
    case "i32.load":
    case "i32.load8_u":
    case "i32.load8_s":
    case "i32.load16_s":
    case "i32.load16_u":
    case "i32.store":
    case "i32.store8":
    case "i32.store16":
    case "i64.load":
    case "i64.store":
    case "f32.load":
    case "f32.store":
    case "f64.load":
    case "f64.store":
    case "i32.atomic.load":
    case "i64.atomic.load":
    case "i32.atomic.store":
    case "i64.atomic.store":
    case "i32.atomic.rmw.add":
    case "i32.atomic.rmw.cmpxchg":
    case "i64.atomic.rmw.cmpxchg":
    case "i32.atomic.load8_u":
    case "i32.atomic.load16_u":
    case "i32.atomic.store8":
    case "i32.atomic.store16":
    case "i32.atomic.rmw8.cmpxchg_u":
    case "i32.atomic.rmw16.cmpxchg_u":
    case "memory.atomic.notify":
    case "memory.atomic.wait32":
      return `${instr.op} offset=${instr.offset} align=${1 << instr.align}`;
    // SIMD v128 instructions
    case "v128.const": {
      const hexParts = Array.from(instr.bytes).map((b) => `0x${b.toString(16).padStart(2, "0")}`);
      return `v128.const i8x16 ${hexParts.join(" ")}`;
    }
    case "v128.load":
    case "v128.store":
    case "v128.load8_splat":
    case "v128.load16_splat":
    case "v128.load32_splat":
    case "v128.load64_splat":
    case "v128.load32_zero":
    case "v128.load64_zero":
      return `${instr.op} offset=${instr.offset} align=${1 << instr.align}`;
    // SIMD lane operations
    case "i8x16.extract_lane_s":
    case "i8x16.extract_lane_u":
    case "i8x16.replace_lane":
    case "i16x8.extract_lane_s":
    case "i16x8.extract_lane_u":
    case "i16x8.replace_lane":
    case "i32x4.extract_lane":
    case "i32x4.replace_lane":
    case "i64x2.extract_lane":
    case "i64x2.replace_lane":
    case "f32x4.extract_lane":
    case "f32x4.replace_lane":
    case "f64x2.extract_lane":
    case "f64x2.replace_lane":
      return `${instr.op} ${instr.lane}`;
    case "i8x16.shuffle":
      return `i8x16.shuffle ${instr.lanes.join(" ")}`;
    // Bulk memory (#4540) — the segment index is the immediate, not a stack
    // operand, so it has to be printed or the text form is unassemblable.
    case "memory.init":
      return `memory.init ${instr.dataIdx}`;
    case "data.drop":
      return `data.drop ${instr.dataIdx}`;
    default:
      return instr.op;
  }
}
