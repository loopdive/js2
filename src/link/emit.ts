// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Writes the linked module: the sections of all modules one after another, with mapped indices. */

import { WasmEncoder } from "../emit/encoder.js";
import { MODULE_HEADER } from "../emit/wasm-sections.js";
import { OP, SECTION, TYPE } from "../emit/opcodes.js";
import { readEnv } from "../env.js";
import { ByteReader, type Limits } from "./byte-reader.js";
import { copyBody, copyConstantExpression, type IndexMap } from "./instructions.js";
import { IMPORT_SPACES, type LinkLayout, type ModuleLayout } from "./layout.js";
import type { ElementEntry, ExportEntry, ImportEntry, ParsedObject } from "./reader.js";

/** The part of a {@link LinkLayout} that decides about the bytes. */
export interface EmitLayout {
  readonly modules: readonly Pick<ModuleLayout, "map">[];
  readonly hostImports: readonly { readonly module: Pick<ModuleLayout, "map">; readonly entry: ImportEntry }[];
}

export function writeExport({ name, kind, index }: ExportEntry, s: WasmEncoder) {
  s.name(name);
  s.byte(kind);
  s.u32(index);
}

export function emitLinked(
  parsed: readonly ParsedObject[],
  layout: EmitLayout,
  exports: readonly ExportEntry[],
): Uint8Array {
  const enc = new WasmEncoder();
  enc.bytes(MODULE_HEADER);

  /** All entries that `select` finds, each with the index map of its module. */
  const all = <T>(select: (obj: ParsedObject) => T[]): [T, IndexMap][] =>
    parsed.flatMap((obj, i) => select(obj).map((entry): [T, IndexMap] => [entry, layout.modules[i]!.map]));
  const section = <T>(id: number, entries: T[], encode: (entry: T, s: WasmEncoder) => void) => {
    if (entries.length > 0) enc.section(id, (s) => s.vector(entries, encode));
  };

  const starts = all((obj) => (obj.start === undefined ? [] : [obj.start])).map(([start, map]) =>
    map("function", start),
  );
  const types = all((obj) => obj.types).map(([type]) => type);
  const functionTypes = all((obj) => obj.functions).map(([fn, map]) => map("type", fn.typeIdx));
  if (starts.length > 0) functionTypes.push(types.push({ params: [], results: [] }) - 1);

  section(SECTION.type, types, (type, s) => {
    s.byte(TYPE.func);
    s.vector(type.params, (param) => s.byte(param));
    s.vector(type.results, (result) => s.byte(result));
  });
  section(SECTION.import, [...layout.hostImports], ({ module, entry }, s) => emitImport(s, entry, module.map));
  section(SECTION.function, functionTypes, (type, s) => s.u32(type));
  section(
    SECTION.table,
    all((obj) => obj.tables),
    ([table], s) => {
      s.byte(table.elementType);
      emitLimits(s, table);
    },
  );
  section(
    SECTION.memory,
    all((obj) => obj.memories),
    ([memory], s) => emitLimits(s, memory),
  );
  section(
    SECTION.tag,
    all((obj) => obj.tags),
    ([tag, map], s) => {
      s.byte(tag.attribute);
      s.u32(map("type", tag.typeIdx));
    },
  );
  section(
    SECTION.global,
    all((obj) => obj.globals),
    ([global, map], s) => {
      s.byte(global.type);
      s.byte(global.mutable ? 1 : 0);
      emitExpression(s, global.init, map);
    },
  );
  section(SECTION.export, [...exports], writeExport);
  if (starts.length > 0) {
    const imported = layout.hostImports.filter(({ entry }) => IMPORT_SPACES[entry.kind] === "function").length;
    enc.section(SECTION.start, (s) => s.u32(imported + functionTypes.length - 1));
  }
  section(
    SECTION.element,
    all((obj) => obj.elements),
    ([element, map], s) => emitElement(s, element, map),
  );

  const data = all((obj) => obj.data);
  if (data.length > 0) enc.section(SECTION.dataCount, (s) => s.u32(data.length));
  const bodies = all((obj) => obj.code).map(([code, map]) => {
    const body = new WasmEncoder();
    body.vector(code.locals, (local) => {
      body.u32(local.count);
      body.byte(local.type);
    });
    copyBody(new ByteReader(code.body), code.body.length, body, map);
    return body.finish();
  });
  if (starts.length > 0) bodies.push(startBody(starts));
  section(SECTION.code, bodies, (body, s) => {
    s.u32(body.length);
    s.bytes(body);
  });
  section(SECTION.data, data, ([segment, map], s) => {
    if (segment.target) {
      const memory = map("memory", segment.target.memory);
      s.u32(memory === 0 ? 0 : 2);
      if (memory !== 0) s.u32(memory);
      emitExpression(s, segment.target.offsetExpr, map);
    } else {
      s.u32(1);
    }
    s.u32(segment.bytes.length);
    s.bytes(segment.bytes);
  });
  return enc.finish();
}

/** The exports of the entry module, or of all modules when none is named. */
export function linkedExports(parsed: readonly ParsedObject[], layout: LinkLayout, entry?: string): ExportEntry[] {
  // Debug-only: a harness can read where a non-entry module trapped from its statement-trace globals.
  const traceStatements = readEnv("JS2WASM_TRACE_LAST_STMT");
  return parsed.flatMap((obj, i) => {
    const isEntry = !entry || obj.name === entry;
    const visible = isEntry
      ? obj.exports
      : obj.exports.filter(
          ({ kind, name }) =>
            traceStatements && IMPORT_SPACES[kind] === "global" && name.startsWith("__trace_last_stmt_"),
        );
    return visible.map(({ name, kind, index }) => ({
      name: isEntry ? name : `${name}@${obj.name}`,
      kind,
      index: layout.modules[i]!.map(IMPORT_SPACES[kind]!, index),
    }));
  });
}

/** Runs the start functions of the modules in their order. */
function startBody(starts: number[]): Uint8Array {
  const body = new WasmEncoder();
  body.u32(0); // no locals
  for (const start of starts) {
    body.byte(OP.call);
    body.u32(start);
  }
  body.byte(OP.end);
  return body.finish();
}

function emitLimits(s: WasmEncoder, { min, max, shared }: Limits): void {
  s.byte(shared ? 3 : max === undefined ? 0 : 1);
  s.u32(min);
  if (max !== undefined) s.u32(max);
}

function emitExpression(s: WasmEncoder, expression: Uint8Array, map: IndexMap): void {
  copyConstantExpression(new ByteReader(expression), s, map);
}

function emitImport(s: WasmEncoder, entry: ImportEntry, map: IndexMap): void {
  s.name(entry.module);
  s.name(entry.name);
  s.byte(entry.kind);
  switch (IMPORT_SPACES[entry.kind]) {
    case "function":
      s.u32(map("type", entry.typeIdx!));
      return;
    case "table":
      s.byte(entry.tableElementType!);
      emitLimits(s, { min: entry.tableMin!, max: entry.tableMax });
      return;
    case "memory":
      emitLimits(s, { min: entry.memoryMin!, max: entry.memoryMax, shared: entry.memoryShared });
      return;
    case "global":
      s.byte(entry.globalType!);
      s.byte(entry.globalMutable ? 1 : 0);
      return;
    case "tag":
      s.byte(0);
      s.u32(map("type", entry.typeIdx!));
  }
}

/**
 * #1841: keeps the mode of the segment. The fields follow the table of flags in `parseElementSection`. Table 0 has a
 * short form only in flags 0 and 4, so an active segment of another table takes flag 2 or 6.
 */
function emitElement(s: WasmEncoder, element: ElementEntry, map: IndexMap): void {
  const { offsetExpr, elemExprs } = element;
  let { flags, kindByte } = element;
  const table = offsetExpr ? map("table", element.tableIdx) : 0;
  if (table !== 0 && kindByte === null) {
    flags |= 2;
    kindByte = elemExprs ? TYPE.funcref : 0;
  }
  s.u32(flags);
  if (offsetExpr) {
    if (flags & 2) s.u32(table);
    emitExpression(s, offsetExpr, map);
  }
  if (kindByte !== null) s.byte(kindByte);
  if (elemExprs) {
    s.u32(element.elemCount);
    const source = new ByteReader(elemExprs);
    for (let i = 0; i < element.elemCount; i++) copyConstantExpression(source, s, map);
  } else {
    s.vector(element.funcIndices, (index) => s.u32(map("function", index)));
  }
}
