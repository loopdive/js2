// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { requireStackSource } from "../../../src/node/commonjs/cjs-request-error.ts";
import { outlineOf } from "../../../src/node/library/outline.ts";
import { primordialsText } from "../../../src/node/library/primordials.ts";
import { wrap } from "../../../src/node/library/library-text.ts";
import type { NodeLibrary } from "./lib-source.mts";
import { withoutComments } from "./without-comments.mts";

// Take declarations and error message factories from the same pinned Node checkout
// as the rest of the library. A moved or split declaration needs review on a pin bump.
export function declarations(library: NodeLibrary, id: string, names: string[], needed: Set<string>) {
  const file = library.file(id, true);
  if (!file) throw new Error("Missing Node library file " + id);
  const { units: statements, byWord, byName } = outlineOf(id, file.text);
  return names
    .map((name) => {
      const factory = id === "internal/errors" && name.startsWith("ERR_");
      const units = name.includes(".")
        ? statements.filter(({ range }) => {
            const statement = file.text.slice(range.pos, range.end);
            const prefix = name + " =";
            return statement.includes(prefix) && withoutComments(statement).trimStart().startsWith(prefix);
          })
        : (factory ? byWord : byName).get(name);
      if (units?.length !== 1 || units[0]!.within) throw new Error("Expected one declaration of " + name + " in " + id);
      for (const name of units[0]!.uses.names) if (file.primordials.includes(name)) needed.add(name);
      const { pos, end } = units[0]!.range;
      const source = withoutComments(file.text.slice(pos, end)).trim();
      return factory ? "const " + name + " = " + source : source;
    })
    .join("\n");
}

/** Use the pinned Node implementation to report an experimental feature once per command. */
export function experimentalWarning(library: NodeLibrary) {
  const needed = new Set<string>();
  const source = declarations(library, "internal/util", ["experimentalWarnings", "emitExperimentalWarning"], needed);
  return withPrimordials(library, needed, wrap("process", source + "\nreturn emitExperimentalWarning;"));
}

const stackHelper = `function getRequireStack(owner){${requireStackSource()}return stack;}`;

/** Node's normal error table may omit unused constructors from a compiled
 * library. Link the original formatter for an async require at its call site. */
export function asyncModuleError(library: NodeLibrary) {
  const needed = new Set<string>();
  const format = declarations(library, "internal/errors", ["ERR_REQUIRE_ASYNC_MODULE"], needed);
  const factory = wrap(
    "",
    [
      errorAdapter(library),
      stackHelper,
      `function require(id) {
      if (id === "internal/modules/helpers") return { getRequireStack };
      if (id === "internal/options") return { getOptionValue(name) {
        if (name === "--experimental-print-required-tla") return false;
        throw new Error("Unknown Node option " + name);
      }};
      throw new Error("Unknown Node dependency " + id);
    }`,
      format,
      "return ERR_REQUIRE_ASYNC_MODULE;",
    ].join("\n"),
  );
  return `(${withPrimordials(library, needed, factory)})()`;
}

function errorAdapter(library: NodeLibrary) {
  const errors = library.runtime("guest-errors");
  if (!errors) throw Error("Missing Node error adapter");
  return errors;
}

/** Node owns URL identification, filename conversion and invalid-argument diagnostics. */
function creatorDeclarations(library: NodeLibrary, needed: Set<string>) {
  return [
    errorAdapter(library),
    declarations(library, "internal/errors", ["ERR_INVALID_ARG_VALUE"], needed),
    declarations(library, "internal/url", ["isURL"], needed),
    declarations(library, "internal/modules/cjs/loader", ["createRequireError", "createRequire"], needed),
  ].join("\n");
}

/** The static linker supplies the lazy loaders after Node converts the address. */
export function requireAddress(library: NodeLibrary) {
  const needed = new Set<string>();
  const resolver = wrap(
    "path, url, fs",
    [
      creatorDeclarations(library, needed),
      "const {URL,fileURLToPath}=url;",
      "function createRequireFromPath(filename) { return filename; }",
      "return createRequire;",
    ].join("\n"),
  );
  return withPrimordials(library, needed, resolver);
}

/** Node’s package resolver serves both import and require from the guest. */
export function packageResolution(library: NodeLibrary) {
  const needed = new Set<string>();
  const take = (id: string, names: string[]) => declarations(library, id, names, needed);
  const esm = take("internal/modules/esm/resolve", [
    "emittedPackageWarnings",
    "doubleSlashRegEx",
    "emitTrailingSlashPatternDeprecation",
    "emitInvalidSegmentDeprecation",
    "encodedSepRegEx",
    "invalidSegmentRegEx",
    "deprecatedInvalidSegmentRegEx",
    "patternRegEx",
    "importNotDefined",
    "exportsNotFound",
    "throwInvalidSubpath",
    "invalidPackageTarget",
    "resolvePackageTargetString",
    "isArrayIndex",
    "resolvePackageTarget",
    "isConditionalExportsMainSugar",
    "packageExportsResolve",
    "patternKeyCompare",
    "packageImportsResolve",
    "packageResolve",
    "isRelativeSpecifier",
    "shouldBeTreatedAsRelativeOrAbsolutePath",
    "moduleResolve",
    "finalizeResolution",
  ]);
  const formats = take("internal/modules/esm/get_format", [
    "extensionFormatMap",
    "initializeExtensionFormatMap",
    "DOT_CODE",
    "SLASH_CODE",
    "extname",
    "getDataProtocolModuleFormat",
    "mimeToFormat",
  ]);
  const load = take("internal/modules/esm/load", ["throwUnknownModuleFormat", "throwIfUnsupportedURLScheme"]);
  const resolveCache = take("internal/modules/esm/module_map", ["ResolveCache"]);
  const meta = take("internal/modules/esm/initialize_import_meta", ["createImportMetaResolve"]);
  const attributes = take("internal/modules/esm/assert", [
    "kImplicitTypeAttribute",
    "formatTypeMap",
    "supportedTypeAttributes",
    "importAttributesInitialized",
    "initializeImportAttributes",
    "validateAttributes",
    "handleInvalidType",
  ]);
  const reader = take("internal/modules/package_json_reader", [
    "invalidPackageNameRegEx",
    "parsePackageName",
    "getPackageJSONURL",
  ]);
  const cjs = take("internal/modules/cjs/loader", [
    "Module._resolveLookupPaths",
    "createRequireFromPath",
    "tryPackage",
    "tryExtensions",
    "EXPORTS_PATTERN",
    "trySelf",
    "resolveExpansion",
    "resolveExports",
    "finalizeEsmResolution",
    "createEsmNotFoundErr",
  ]);
  const errors = take("internal/errors", [
    "formatList",
    "ERR_UNKNOWN_BUILTIN_MODULE",
    "ERR_UNKNOWN_FILE_EXTENSION",
    "ERR_UNSUPPORTED_ESM_URL_SCHEME",
    "ERR_REQUIRE_ASYNC_MODULE",
    "ERR_REQUIRE_CYCLE_MODULE",
    "ERR_REQUIRE_ESM_RACE_CONDITION",
    "ERR_IMPORT_ATTRIBUTE_MISSING",
    "ERR_IMPORT_ATTRIBUTE_TYPE_INCOMPATIBLE",
    "ERR_IMPORT_ATTRIBUTE_UNSUPPORTED",
    "ERR_INVALID_MODULE_SPECIFIER",
    "ERR_MODULE_NOT_FOUND",
    "ERR_UNSUPPORTED_DIR_IMPORT",
    "ERR_INVALID_URL",
    "ERR_UNKNOWN_MODULE_FORMAT",
    "ERR_UNSUPPORTED_RESOLVE_REQUEST",
    "ERR_INVALID_PACKAGE_CONFIG",
    "ERR_INVALID_PACKAGE_TARGET",
    "ERR_PACKAGE_IMPORT_NOT_DEFINED",
    "ERR_PACKAGE_PATH_NOT_EXPORTED",
  ]);
  const adapter = library.runtime("guest-packages");
  if (!adapter) throw new Error("Missing guest package adapter");
  needed.add("SafePromiseAllReturnVoid");
  const resolver = wrap(
    "fs, url, process",
    [
      resolveCache,
      adapter,
      creatorDeclarations(library, needed),
      stackHelper,
      errors,
      formats,
      load,
      "initializeExtensionFormatMap();",
      reader,
      esm,
      meta,
      cjs,
      attributes,
      `return {
        lookup, local, directory, createRequire,
        resolveImport, metaResolve, validateAttributes, SafePromiseAllReturnVoid,
        importFormat, missingBuiltin, throwUnknownModuleFormat, ERR_INVALID_URL,
        ERR_REQUIRE_ESM_RACE_CONDITION, ERR_REQUIRE_ASYNC_MODULE, ERR_REQUIRE_CYCLE_MODULE
      };`,
    ].join("\n"),
  );
  return withPrimordials(library, needed, resolver);
}

function withPrimordials(library: NodeLibrary, needed: Set<string>, resolver: string) {
  const { text, unknown } = primordialsText(library.primordialsSource(), needed);
  if (unknown.length) throw Error("Unknown package primordials: " + unknown.join(", "));
  // Capture Node's intrinsic methods before application code runs.
  return `(function(){
const primordials = Object.create(null);
(${wrap("primordials", text)})(primordials);
return (${wrap("{ " + [...needed].join(", ") + " }", "return " + resolver + ";")})(primordials);
})()`;
}
