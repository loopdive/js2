// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Multi-memory module linker.
 *
 * Merges multiple relocatable wasm .o files into a single wasm module.
 * Each input module's memory becomes a separate memory in the output
 * (multi-memory). Symbol references are resolved, code is rewritten
 * with new indices, and isolation properties are validated.
 */

import { emitLinked, linkedExports } from "./emit.js";
import { validateIsolation, type IsolationReport } from "./isolation.js";
import { IMPORT_SPACES, layoutModules, type LinkLayout, type ModuleLayout } from "./layout.js";
import { parseObject, type ParsedObject } from "./reader.js";
import { resolveSymbols } from "./resolver.js";

// ── Public types ──────────────────────────────────────────────────

export interface LinkOptions {
  /** Name of the entry module (controls which exports appear) */
  entry?: string;
  /** Whether to run isolation validation (default: true) */
  validateIsolation?: boolean;
}

export interface LinkResult {
  binary: Uint8Array;
  wat: string;
  success: boolean;
  errors: LinkError[];
  isolationReport: IsolationReport;
  /** Which parts of the output came from which module, in the order of the input. Empty after an error. */
  layout: ModuleLayout[];
}

export interface LinkError {
  message: string;
  module?: string;
  severity: "error" | "warning";
}

// ── Main link function ────────────────────────────────────────────

/**
 * Link multiple relocatable .o wasm files into a single module.
 */
export function link(objects: Map<string, Uint8Array>, options?: LinkOptions): LinkResult {
  const errors: LinkError[] = [];
  const doIsolation = options?.validateIsolation !== false;

  // 1. Parse all object files
  const parsed: ParsedObject[] = [];
  for (const [name, bytes] of objects) {
    try {
      parsed.push(parseObject(name, bytes));
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      errors.push({
        message: `Failed to parse "${name}": ${msg}`,
        module: name,
        severity: "error",
      });
    }
  }

  if (errors.some((e) => e.severity === "error")) {
    return {
      binary: new Uint8Array(),
      wat: "",
      success: false,
      errors,
      isolationReport: emptyIsolationReport(parsed),
      layout: [],
    };
  }

  // 2. Resolve symbols
  const resolution = resolveSymbols(parsed);
  for (const err of resolution.errors) {
    errors.push({ message: err, severity: "error" });
  }

  // 3. Validate isolation
  let isolationReport: IsolationReport;
  if (doIsolation) {
    isolationReport = validateIsolation(parsed, resolution);
    for (const v of isolationReport.violations) {
      errors.push({
        message: v.message,
        module: v.module,
        severity: "warning",
      });
    }
  } else {
    isolationReport = emptyIsolationReport(parsed);
  }

  if (errors.some((e) => e.severity === "error")) {
    return {
      binary: new Uint8Array(),
      wat: "",
      success: false,
      errors,
      isolationReport,
      layout: [],
    };
  }

  // 4. Lay out, merge and emit
  try {
    const layout = layoutModules(parsed, resolution);
    const binary = emitLinked(parsed, layout, linkedExports(parsed, layout, options?.entry));
    const wat = generateWatStub(parsed, layout);
    return {
      binary,
      wat,
      success: true,
      errors,
      isolationReport,
      layout: layout.modules,
    };
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    errors.push({ message: `Link error: ${msg}`, severity: "error" });
    return {
      binary: new Uint8Array(),
      wat: "",
      success: false,
      errors,
      isolationReport,
      layout: [],
    };
  }
}

// ── WAT stub generation ───────────────────────────────────────────

function generateWatStub(parsed: ParsedObject[], layout: LinkLayout): string {
  const lines: string[] = ["(module"];
  parsed.forEach((obj, module) => {
    const { map, owned } = layout.modules[module]!;
    lines.push(`  ;; from ${obj.name}`);
    const exported = new Map(
      obj.exports.filter((e) => IMPORT_SPACES[e.kind] === "function").map((e) => [map("function", e.index), e.name]),
    );
    obj.functions.forEach(({ typeIdx }, i) => {
      const index = owned.function.first + i;
      const name = exported.get(index);
      lines.push(
        `  (func $f${index}${name === undefined ? "" : ` (export "${name}")`} (type ${map("type", typeIdx)}))`,
      );
    });
    obj.memories.forEach(({ min, max }, i) => {
      lines.push(`  (memory $mem${owned.memory.first + i} ${min}${max === undefined ? "" : ` ${max}`})`);
    });
  });
  lines.push(")");
  return lines.join("\n");
}

// ── Empty isolation report ────────────────────────────────────────

function emptyIsolationReport(parsed: ParsedObject[]): IsolationReport {
  return {
    modules: parsed.map((p) => p.name),
    properties: {
      importExportOnly: true,
      noSharedGlobals: true,
      memoryIsolation: true,
      noPrivateFunctionAccess: true,
      tableIsolation: true,
    },
    violations: [],
  };
}
