// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../ts-api.js";
import type { TypedAST } from "../checker/index.js";
import type { JavaScriptAdapterManifestV1 } from "../adapter-manifest.js";
import type { CompileError, CompileResult } from "../index.js";
import type { Instr, ValType, WasmModule } from "../ir/types.js";
import { changeBody } from "../wasm/physical/stored-body.js";
import { isAsyncFunction } from "../ir/async/generator-selection.js";
import { isValueBridgeName, TYPED_ARRAY_NAMES } from "../shared/contracts/value-bridge-abi.js";
import {
  checkedExportTypes,
  isIdentifierName,
  scalarOf,
  type BridgedExport,
  type ExportedFunction,
  type ExportTypes,
} from "../value-bridge-exports.js";

/** Existing public failure contract; never used to disguise a prepared-driver refusal. */
export function failResult(errors: CompileError[]): CompileResult {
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
  };
}

// ── .d.ts generation ─────────────────────────────────────────────────

/** Only names available in the consumer's declaration file can be copied from an annotation. */
const publicTypes = new Set(["Array", "ReadonlyArray", "Promise", ...TYPED_ARRAY_NAMES]);

function needsLocalType(node: ts.Node): boolean {
  if (ts.isTypeReferenceNode(node) && !(ts.isIdentifier(node.typeName) && publicTypes.has(node.typeName.text)))
    return true;
  return (
    ts.isTypeQueryNode(node) ||
    ts.isThisTypeNode(node) ||
    ts.isImportTypeNode(node) ||
    ts.forEachChild(node, needsLocalType) === true
  );
}

function inferredType(type: ts.Type, checker: ts.TypeChecker): string {
  const scalar = scalarOf(type);
  if (scalar && scalar !== "void") return scalar;
  if (type.isUnion()) return [...new Set(type.types.map((member) => inferredType(member, checker)))].join(" | ");
  const awaited = checker.getAwaitedType(type);
  if (awaited && awaited !== type) return `Promise<${inferredType(awaited, checker)}>`;
  const name = checker.typeToString(type);
  return /^(bigint|symbol|void|never|null|undefined)$/.test(name) ? name : "unknown";
}

function parametersForDts(signature: ts.Signature, fn: ExportedFunction, checker: ts.TypeChecker): string {
  const params = (signature.declaration?.parameters ?? []).filter(
    (p): p is ts.ParameterDeclaration => ts.isParameter(p) && !(ts.isIdentifier(p.name) && p.name.text === "this"),
  );
  const lastRequired = params.reduce(
    (last, p, i) => (p.initializer || p.questionToken || p.dotDotDotToken ? last : i),
    -1,
  );
  function parameterType(p: ts.ParameterDeclaration, index: number): string {
    if (p.type && !needsLocalType(p.type)) return p.type.getText();
    if (p.dotDotDotToken) return "unknown[]";
    // Keep the existing input contract for a private type that the declaration file cannot name.
    if (p.type) return "any";
    const symbol = signature.parameters[index];
    return symbol ? inferredType(fn.typeOf(symbol), checker) : "unknown";
  }
  return params
    .map((p, index) => {
      const name = ts.isIdentifier(p.name) ? p.name.text : `_arg${index}`;
      const type = parameterType(p, index);
      if (p.dotDotDotToken) return `...${name}: ${type}`;
      // A caller can pass undefined for an earlier default but still owes the later argument.
      if (p.initializer && index < lastRequired) return `${name}: ${type} | undefined`;
      return `${name}${p.questionToken || p.initializer ? "?" : ""}: ${type}`;
    })
    .join(", ");
}

function resultForDts(signature: ts.Signature, fn: ExportedFunction, checker: ts.TypeChecker): string {
  const decl = signature.declaration;
  const annotation = decl && !ts.isJSDocSignature(decl) ? decl.type : undefined;
  const written = annotation && !needsLocalType(annotation) ? annotation.getText() : undefined;
  const doubts = written ? undefined : fn.doubtsOf?.(signature);
  let result = written ?? inferredType(fn.resultOf(signature), checker);
  // A scalar slot may only describe the fast path. A promise carries its own awaited type.
  if (doubts?.mayAnswerOther && !result.startsWith("Promise<")) result = "unknown";
  if (decl && isAsyncFunction(decl) && !result.startsWith("Promise<")) return `Promise<${result}>`;
  return doubts?.mayBeAbsent ? `${result} | undefined` : result;
}

/** An export specifier can name a keyword or even a string that cannot be a function name. */
function declarationName(symbol: ts.Symbol, names: ReadonlySet<string>, index: number) {
  if (symbol.name === "default") return { prefix: "export default function " };
  if (!symbol.declarations?.some(ts.isExportSpecifier)) return { prefix: `export declare function ${symbol.name}` };
  let local = `_call${index}`;
  while (names.has(local)) local += "_";
  const identifier =
    isIdentifierName(symbol.name) && ts.isIdentifierStart(symbol.name.codePointAt(0)!, ts.ScriptTarget.Latest);
  const name = identifier ? symbol.name : JSON.stringify(symbol.name);
  return { prefix: `declare function ${local}`, alias: `export { ${local} as ${name} };` };
}

/** (#10342) The module's public symbols include arrows and aliases. Only print the ones the wrapper can call. */
function generateDts(
  { sourceFile, checker }: Pick<TypedAST, "sourceFile" | "checker">,
  plan: Pick<WasmModule, "exports"> | { readonly targets: readonly BridgedExport[]; readonly types: ExportTypes },
): string {
  const lines = ["// Generated by js2wasm", ""];
  const module = checker.getSymbolAtLocation(sourceFile);
  if (!module) return lines.join("\n");
  const names = new Set(
    "targets" in plan ? plan.targets.map(({ exportName }) => exportName) : plan.exports.map(({ name }) => name),
  );
  const types = "targets" in plan ? plan.types : checkedExportTypes(checker, sourceFile);
  for (const exported of checker.getExportsOfModule(module)) {
    const name = exported.name;
    if (!names.has(name) || isValueBridgeName(name)) continue;
    const fn = types(exported);
    const { prefix, alias } = declarationName(exported, names, lines.length);
    for (const signature of fn.signatures) {
      const params = parametersForDts(signature, fn, checker);
      const result = resultForDts(signature, fn, checker);
      lines.push(`${prefix}(${params}): ${result};`);
    }
    if (alias && fn.signatures.length) lines.push(alias);
  }
  if (lines.length > 2) lines.push("");
  return lines.join("\n");
}

// ── Imports helper generation ────────────────────────────────────────

/** How a helper instantiates the module: `[from bytes, from a response]`. A program beside its library needs both files. */
function instantiation(libraryName: string | undefined): readonly [string, string] {
  if (libraryName === undefined)
    return ["await instantiateWasm(wasmBytes, imports.env)", "await instantiateWasmStreaming(response, imports.env)"];
  const name = JSON.stringify(libraryName);
  const withLibrary = (program: string, library: string) =>
    `{ instance: await instantiateBesideLibrary(${program}, ${library}, ${name}, imports, adapterManifest.imports) }`;
  return [
    withLibrary("wasmBytes", "options?.libraryModule"),
    withLibrary(
      "await (await response).arrayBuffer()",
      `options?.libraryModule ?? (await libraryBeside(await response, ${name}))`,
    ),
  ];
}

function generateImportsHelper(
  adapterManifest: JavaScriptAdapterManifestV1,
  separateRegExp = false,
  libraryName?: string,
): string {
  const [fromBytes, fromResponse] = instantiation(libraryName);
  const link = separateRegExp ? "\n  linkRegExpModule(result.instance, options?.regExpModule);" : "";
  const manifestJson = JSON.stringify(adapterManifest, null, 2);
  // In a literal, `__proto__` would set the prototype.
  const manifest = Object.hasOwn(adapterManifest.exportSignatures, "__proto__")
    ? `JSON.parse(${JSON.stringify(manifestJson)})`
    : manifestJson;
  const names = [
    "buildCompiledAdapterImports",
    ...(libraryName ? ["instantiateBesideLibrary", "libraryBeside"] : ["instantiateWasm", "instantiateWasmStreaming"]),
    ...(separateRegExp ? ["linkRegExpModule"] : []),
    "wrapExports",
  ];
  return `// Generated by js2wasm. Usage: import { instantiateBytes, instantiateFromUrl } from "./module.imports.js";
// Both answer \`exports\`, which take and return plain JavaScript values, beside the module's own \`instance\`.
import { ${names.join(", ")} } from "@loopdive/js2/runtime";

const adapterManifest = ${manifest};

export function createImports(deps, options) {
  return buildCompiledAdapterImports(adapterManifest, deps, options);
}

export function wrapInstance(instanceOrExports, options) {
  return wrapExports(instanceOrExports, { ...options, signatures: adapterManifest.exportSignatures });
}

function start(result, imports, options) {${link}
  imports.setInstance(result.instance);
  return { ...result, imports, exports: wrapInstance(result.instance, options?.wrap) };
}

export async function instantiateBytes(wasmBytes, deps, options) {
  const imports = createImports(deps, options);
  return start(${fromBytes}, imports, options);
}

export async function instantiateFromResponse(response, deps, options) {
  const imports = createImports(deps, options);
  return start(${fromResponse}, imports, options);
}

export async function instantiateFromUrl(url, deps, options) {
  return instantiateFromResponse(fetch(url), deps, options);
}
`;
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
    changeBody(func, (body) => widenBlockTypesInBody(body, widenValType, visitedInstructionBodies));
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

export { generateDts, generateImportsHelper, widenBlockTypesInBody, widenNonDefaultableTypes };
