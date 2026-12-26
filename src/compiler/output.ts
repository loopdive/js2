// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../ts-api.js";
import type { TypedAST } from "../checker/index.js";
import type { JavaScriptAdapterManifestV1 } from "../adapter-manifest.js";
import type { CabiExportInfo, ParamDef, TsSemanticType } from "../codegen-linear/c-abi.js";
import { emitCabiWrappers, inferSemantic, mapParamsToCabi, mapResultToCabi } from "../codegen-linear/c-abi.js";
import { absoluteFuncIndexCached } from "../emit/resolve-layout.js"; // (#1916 S3)
import { extractCHeaderExports, generateCHeader } from "../emit/c-header.js";
import type { CompileError, CompileResult } from "../index.js";
import type { Instr, ValType, WasmModule } from "../ir/types.js";
import { hasExportModifier } from "./validation.js";
import { isValueBridgeName } from "../shared/contracts/value-bridge-abi.js";

export type FailureTelemetry = Pick<
  CompileResult,
  "fallbackCounts" | "irPostClaimErrors" | "irCompiledFuncs" | "irFirstSkipped" | "irOutcomes" | "irBodyRouteAudit"
>;

export const EMPTY_FAILURE_TELEMETRY: Partial<FailureTelemetry> = Object.freeze({
  fallbackCounts: undefined,
  irPostClaimErrors: undefined,
  irCompiledFuncs: undefined,
  irFirstSkipped: undefined,
  irOutcomes: undefined,
  irBodyRouteAudit: undefined,
});

/** Existing public failure contract; never used to disguise a prepared-driver refusal. */
export function failResult(errors: CompileError[], telemetry: Partial<FailureTelemetry> = {}): CompileResult {
  return {
    binary: new Uint8Array(0),
    wat: "",
    dts: "",
    importsHelper: "",
    success: false,
    errors,
    stringPool: [],
    imports: [],
    hasMain: false,
    hasTopLevelStatements: false,
    ...telemetry,
  };
}

/** TS-level type text for an exported function's params + return. */
interface CabiTsTypes {
  paramTypes: (string | undefined)[];
  returnType: string | undefined;
}

/**
 * Collect TS param/return type text for each exported top-level function so
 * the C ABI transform can classify string/array aggregates (which lower to
 * an i32 header pointer indistinguishable from a plain number at the Wasm
 * level). Keyed by exported function name (#1835).
 */
function collectCabiTsTypes(ast: TypedAST): Map<string, CabiTsTypes> {
  const map = new Map<string, CabiTsTypes>();
  const sf = ast.sourceFile;
  for (const stmt of sf.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name && hasExportModifier(stmt)) {
      const paramTypes = stmt.parameters.map((p) => p.type?.getText(sf));
      map.set(stmt.name.text, {
        paramTypes,
        returnType: stmt.type?.getText(sf),
      });
    }
  }
  return map;
}

/**
 * Apply C ABI transformation to a compiled WasmModule.
 * Rewrites exported function signatures for C compatibility and generates a C header.
 */
function applyCabiTransform(mod: WasmModule, moduleName: string, ast?: TypedAST): { cHeader: string } {
  const numImportFuncs = mod.imports.filter((i) => i.desc.kind === "func").length;
  const tsTypes = ast ? collectCabiTsTypes(ast) : new Map<string, CabiTsTypes>();

  // Build CabiExportInfo for each exported function
  const exportInfos: CabiExportInfo[] = [];
  for (const exp of mod.exports) {
    if (exp.desc.kind !== "func") continue;
    if (exp.name === "memory") continue;

    // (#1916 S3) normalize a possibly-stable handle to the absolute index.
    const funcIdx = absoluteFuncIndexCached(mod, numImportFuncs, exp.desc.index);
    const localIdx = funcIdx - numImportFuncs;
    if (localIdx < 0 || localIdx >= mod.functions.length) continue;

    const func = mod.functions[localIdx];
    const typeDef = mod.types[func.typeIdx];
    if (!typeDef || typeDef.kind !== "func") continue;

    // String/array params + returns lower to i32 header pointers, so we can
    // only distinguish them from plain numbers using the TS source types.
    // Only apply TS-type inference when the declared param count matches the
    // Wasm param count — otherwise a prepended `this`/closure param would skew
    // the mapping, so we fall back to scalar treatment (#1835).
    const declared = tsTypes.get(exp.name);
    const useTsTypes = declared !== undefined && declared.paramTypes.length === typeDef.params.length;

    // Build ParamDefs from the function type
    const paramDefs: ParamDef[] = typeDef.params.map((wt, i) => {
      let semantic: TsSemanticType;
      if (useTsTypes) {
        semantic = inferSemantic(wt, declared!.paramTypes[i]);
        // string/array lower to i32; if the TS type disagrees with the Wasm
        // type (e.g. a number that happens to be i32), inferSemantic already
        // reconciles via the wasmType, so the result is consistent.
      } else {
        semantic = wt.kind === "f64" ? "number_f64" : "number_i32";
      }
      return { name: `p${i}`, wasmType: wt, semantic };
    });

    const cabiParams = mapParamsToCabi(paramDefs);

    let resultSemantic: TsSemanticType | "void";
    if (typeDef.results.length === 0) {
      resultSemantic = "void";
    } else if (useTsTypes && declared!.returnType) {
      const inferred = inferSemantic(typeDef.results[0], declared!.returnType);
      // A string/array return must be backed by an i32 header pointer.
      resultSemantic =
        (inferred === "string" || inferred === "array") && typeDef.results[0].kind !== "i32"
          ? typeDef.results[0].kind === "f64"
            ? "number_f64"
            : "number_i32"
          : inferred;
    } else {
      resultSemantic = typeDef.results[0].kind === "f64" ? "number_f64" : "number_i32";
    }
    const cabiResult = mapResultToCabi(typeDef.results.length > 0 ? typeDef.results[0] : null, resultSemantic);

    const cabiName = exp.name; // mangleCabiName is identity for simple names

    exportInfos.push({
      tsName: exp.name,
      cabiName,
      params: cabiParams,
      result: cabiResult,
    });
  }

  // Apply wrappers for functions that need them
  emitCabiWrappers(mod, exportInfos);

  // Generate C header from the final module state
  const headerExports = extractCHeaderExports(mod);
  const cHeader = generateCHeader(moduleName, headerExports);

  return { cHeader };
}

// ── .d.ts generation ─────────────────────────────────────────────────

function generateDts(
  ast: Pick<TypedAST, "sourceFile">,
  mod: { readonly asyncFunctions: { has(name: string): boolean } },
): string {
  const lines: string[] = ["// Generated by js2wasm", ""];

  // Exports interface
  const exportLines: string[] = [];
  for (const stmt of ast.sourceFile.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name && hasExportModifier(stmt)) {
      const name = stmt.name.text;
      if (isValueBridgeName(name)) continue;
      const isAsync = mod.asyncFunctions.has(name);
      const params = stmt.parameters
        .map((p) => {
          const paramName = ts.isIdentifier(p.name) ? p.name.text : "_";
          const typeText = mapTypeForDts(p.type, ast.sourceFile);
          const optional = p.questionToken ? "?" : "";
          return `${paramName}${optional}: ${typeText}`;
        })
        .join(", ");
      let returnType = mapTypeForDts(stmt.type, ast.sourceFile);
      // For async functions, preserve the Promise<T> wrapper in the .d.ts output
      if (isAsync && !returnType.startsWith("Promise<")) {
        returnType = `Promise<${returnType}>`;
      }
      exportLines.push(`  ${name}(${params}): ${returnType};`);
    }
  }

  if (exportLines.length > 0) {
    lines.push(
      ...exportLines.map((l) => {
        // Convert "  name(params): ret;" to "export declare function name(params): ret;"
        const m = l.match(/^\s+(\w+)\(([^)]*)\):\s*(.+);$/);
        if (m) return `export declare function ${m[1]}(${m[2]}): ${m[3]};`;
        return l;
      }),
    );
    lines.push("");
  }

  return lines.join("\n");
}

// ── Imports helper generation ────────────────────────────────────────

/** How a helper instantiates the module: `[from bytes, from a response]`. A program beside its library needs both files. */
function instantiation(libraryName: string | undefined): readonly [string, string] {
  if (libraryName === undefined) {
    const constants = "imports.env, imports.string_constants, imports.string_constants16";
    return [`await instantiateWasm(wasmBytes, ${constants})`, `await instantiateWasmStreaming(response, ${constants})`];
  }
  const name = JSON.stringify(libraryName);
  const withLibrary = (program: string, library: string) =>
    `{ instance: await instantiateBesideLibrary(${program}, ${library}, ${name}, imports) }`;
  const beside = `await (await fetch(new URL(${JSON.stringify(`${libraryName}.wasm`)}, (await response).url))).arrayBuffer()`;
  return [
    withLibrary("wasmBytes", "options?.libraryModule"),
    withLibrary("await (await response).arrayBuffer()", `options?.libraryModule ?? ${beside}`),
  ];
}

function generateImportsHelper(
  adapterManifest: JavaScriptAdapterManifestV1,
  separateRegExp = false,
  libraryName?: string,
): string {
  const [fromBytes, fromResponse] = instantiation(libraryName);
  const link = separateRegExp ? ["  linkRegExpModule(result.instance, options?.regExpModule);"] : [];
  const manifestJson = JSON.stringify(adapterManifest, null, 2);
  const hasOwnProtoKey =
    Object.prototype.hasOwnProperty.call(adapterManifest.exportSignatures, "__proto__") ||
    Object.prototype.hasOwnProperty.call(adapterManifest.exportBoundaries, "__proto__");
  const manifestExpression = hasOwnProtoKey ? `JSON.parse(${JSON.stringify(manifestJson)})` : manifestJson;

  return [
    "// Generated by js2wasm — shared runtime imports helper",
    "// Shared host glue comes from the js2wasm runtime so it only needs to ship once.",
    '// Usage: import { createImports, instantiateBytes, instantiateFromUrl } from "./module.imports.js";',
    "//",
    "// `instantiateBytes`/`instantiateFromResponse` also return `exports`: the",
    "// module's exports already marshalled into plain JS values (struct graphs,",
    "// typed arrays, native strings). Reach for the raw `instance.exports` only",
    "// when you want the opaque WasmGC handles.",
    "",
    ...(separateRegExp ? ['import { linkRegExpModule } from "@loopdive/js2/runtime";'] : []),
    ...(libraryName ? ['import { instantiateBesideLibrary } from "@loopdive/js2/runtime";'] : []),
    'import { buildCompiledAdapterImports, instantiateWasm, instantiateWasmStreaming, wrapExports } from "@loopdive/js2/runtime";',
    "",
    `const adapterManifest = ${manifestExpression};`,
    "",
    "export function createImports(deps, options) {",
    "  return buildCompiledAdapterImports(adapterManifest, deps, options);",
    "}",
    "",
    "// The compile-time equivalent of `wrapCompiledExports(result, instance)`:",
    "// the export metadata an API caller forwards by hand from the CompileResult",
    "// is already serialized in the manifest above, so a CLI consumer gets the",
    "// same marshalling without ever holding a CompileResult. Without this, a",
    "// post-CLI consumer instantiates fine and still only sees opaque WasmGC",
    "// handles — an exported function returning an object graph reads as empty.",
    "export function wrapInstance(instanceOrExports, options) {",
    "  return wrapExports(instanceOrExports, {",
    "    ...options,",
    "    signatures: adapterManifest.exportSignatures,",
    "    boundaryPolicies: adapterManifest.exportBoundaries,",
    "  });",
    "}",
    "",
    "export async function instantiateBytes(wasmBytes, deps, options) {",
    "  const imports = createImports(deps, options);",
    `  const result = ${fromBytes};`,
    ...link,
    "  if (imports.setInstance) imports.setInstance(result.instance);",
    "  return { ...result, imports, exports: wrapInstance(result.instance, options?.wrap) };",
    "}",
    "",
    "export async function instantiateFromResponse(response, deps, options) {",
    "  const imports = createImports(deps, options);",
    `  const result = ${fromResponse};`,
    ...link,
    "  if (imports.setInstance) imports.setInstance(result.instance);",
    "  return { ...result, imports, exports: wrapInstance(result.instance, options?.wrap) };",
    "}",
    "",
    "export async function instantiateFromUrl(url, deps, options) {",
    "  return instantiateFromResponse(fetch(url), deps, options);",
    "}",
    "",
  ].join("\n");
}

function mapTypeForDts(typeNode: ts.TypeNode | undefined, sf: ts.SourceFile): string {
  if (!typeNode) return "void";
  const text = typeNode.getText(sf);
  if (text === "number" || text === "boolean" || text === "string" || text === "void") {
    return text;
  }
  // Handle Promise<T> type references
  if (ts.isTypeReferenceNode(typeNode)) {
    const typeName = typeNode.typeName.getText(sf);
    if (typeName === "Promise" && typeNode.typeArguments?.length === 1) {
      const innerType = mapTypeForDts(typeNode.typeArguments[0], sf);
      return `Promise<${innerType}>`;
    }
  }
  return "any";
}

// ── Object file compilation ─────────────────────────────────────────

export interface ObjectCompileResult {
  /** Relocatable Wasm object file (.o) */
  object: Uint8Array;
  /** true if compilation was successful */
  success: boolean;
  /** Error messages with line numbers */
  errors: CompileError[];
}

/**
 * Post-processing pass: widen all non-defaultable `ref` types to `ref_null`
 * throughout the module. This fixes two classes of Wasm validation errors:
 *
 * 1. "uninitialized non-defaultable local" -- locals with `ref $T` type have
 *    no implicit default value, so any code path that reads them before writing
 *    causes a validation error. Widening to `ref null $T` gives them a null default.
 *
 * 2. "struct.get/set expected type (ref null N), found ..." -- when function
 *    signatures use `ref` but callers/callees produce `ref_null` (or vice versa),
 *    the Wasm validator rejects the type mismatch. Consistently using `ref_null`
 *    in function types, locals, and globals avoids this.
 */
function widenNonDefaultableTypes(mod: WasmModule): void {
  function widenValType(t: ValType): ValType {
    return t.kind === "ref" ? { kind: "ref_null", typeIdx: t.typeIdx } : t;
  }

  // Widen all type definitions (func types, struct fields, array elements)
  function widenTypeDef(typeDef: (typeof mod.types)[number]): void {
    switch (typeDef.kind) {
      case "func":
        for (let i = 0; i < typeDef.params.length; i++) {
          typeDef.params[i] = widenValType(typeDef.params[i]!);
        }
        for (let i = 0; i < typeDef.results.length; i++) {
          typeDef.results[i] = widenValType(typeDef.results[i]!);
        }
        break;
      case "struct":
        for (const field of typeDef.fields) {
          field.type = widenValType(field.type);
        }
        break;
      case "array":
        typeDef.element = widenValType(typeDef.element);
        break;
      case "rec":
        for (const inner of typeDef.types) {
          widenTypeDef(inner);
        }
        break;
      case "sub":
        widenTypeDef(typeDef.type);
        break;
    }
  }

  for (const typeDef of mod.types) {
    widenTypeDef(typeDef);
  }

  // Widen function locals and block types in bodies
  const visitedInstructionBodies = new WeakSet<Instr[]>();
  for (const func of mod.functions) {
    for (const local of func.locals) {
      local.type = widenValType(local.type);
    }
    // Widen block types (if/block/loop/try) in instruction bodies
    widenBlockTypesInBody(func.body, widenValType, visitedInstructionBodies);
  }

  // Widen global types
  for (const global of mod.globals) {
    global.type = widenValType(global.type);
  }

  // Widen import desc type for non-func imports (globals)
  for (const imp of mod.imports) {
    if (imp.desc.kind === "global") {
      imp.desc.type = widenValType(imp.desc.type);
    }
  }
}

/**
 * Recursively walk an instruction body and widen block types (if/block/loop/try)
 * from `ref` to `ref_null`, matching the widened function type signatures.
 */
function widenBlockTypesInBody(
  body: Instr[],
  widenValType: (t: ValType) => ValType,
  visited = new WeakSet<Instr[]>(),
): void {
  if (visited.has(body)) return;
  visited.add(body);
  for (const instr of body) {
    const a = instr as any;
    // Widen block type if it's a val type with ref kind
    if (a.blockType && a.blockType.kind === "val") {
      a.blockType.type = widenValType(a.blockType.type);
    }
    // Recurse into nested instruction arrays
    if (a.then) widenBlockTypesInBody(a.then, widenValType, visited);
    if (a.else) widenBlockTypesInBody(a.else, widenValType, visited);
    if (a.body && Array.isArray(a.body)) widenBlockTypesInBody(a.body, widenValType, visited);
    if (a.catches) {
      for (const c of a.catches) {
        if (c.body) widenBlockTypesInBody(c.body, widenValType, visited);
      }
    }
    if (a.catchAll) widenBlockTypesInBody(a.catchAll, widenValType, visited);
  }
}

export { applyCabiTransform, generateDts, generateImportsHelper, widenBlockTypesInBody, widenNonDefaultableTypes };
