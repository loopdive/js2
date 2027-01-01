// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { JS_IMPORTS } from "./shared/contracts/js-host.js";
import { jsHostImports } from "./runtime/js-host.js";
import { intlImports } from "./runtime/direct-intl.js";
import { JS_SCALAR } from "./shared/contracts/text-copy-abi.js";
import { PageStrings } from "./runtime/page-line.js";
import { EMBEDDER_PAGE_TEXT } from "./shared/contracts/page-abi.js";
import { domImports, domStrings } from "./runtime/direct-dom.js";
/**
 * Instantiation helpers for `@loopdive/js2` (the `/runtime` entry point).
 *
 * Portable modules bring their own strings, objects and standard library. With explicit JS hosting, the compiler
 * can import console output, mounted DOM operations and direct throws. {@link buildImports} and
 * {@link buildCompiledImports} supply them, {@link instantiateWasm} and its siblings start the module, and
 * {@link wrapExports} copies arguments and results between JavaScript and the module.
 *
 * @module
 */
import type { CompileResult, ExportSignature, ImportDescriptor } from "./index.js";
import {
  createJavaScriptAdapterManifest,
  type JavaScriptAdapterManifestV1,
  validateJavaScriptAdapterManifest,
} from "./adapter-manifest.js";
import { type PrintOptions, printConsoleOutput } from "./runtime/console-output.js";
import { embedderClock, hostService } from "./runtime/embedder-hosts.js";
import type { PageOptions } from "./runtime/page-host.js";
import { readThrownValue, trapReason } from "./runtime/thrown-value.js";
import { splitValueBridge } from "./runtime/value-bridge.js";
import { THROWN_VALUE_EXPORTS, wasmExceptions } from "./shared/contracts/thrown-value-abi.js";
export { instantiateBesideLibrary, libraryBeside, linkLibrary } from "./runtime/library-link.js";
export { linkRegExpModule } from "./runtime/regexp-link.js";
export { buildWasiPolyfill } from "./wasi/runtime/wasi-polyfill.js";

type Exports = Record<string, any>;

/** Whether JavaScript can only ask the module what `payload` is: an object of WasmGC, or linear memory's i64. */
const isModuleValue = (payload: unknown): boolean =>
  typeof payload === "bigint" ||
  (typeof payload === "object" && payload !== null && Object.getPrototypeOf(payload) === null);

/** An exception that left a module's export, as JavaScript sees it. */
export function moduleExceptionToHost(error: unknown, exports: Exports): unknown {
  const tag = exports[THROWN_VALUE_EXPORTS.tag];
  if (tag && error instanceof wasmExceptions().Exception && error.is(tag)) {
    const payload: unknown = error.getArg(tag, 0);
    return isModuleValue(payload) ? (readThrownValue(payload, exports) ?? payload) : payload;
  }
  return trapReason(error, exports) ?? error;
}

/** The page a program may use and the destination for direct console calls. */
export type BuildImportsOptions = PageOptions & PrintOptions;

/** Functions of the embedder: `dateNow` tells the time in milliseconds, as `Date.now` does. */
export type EmbedderFunctions = Readonly<Record<string, unknown>>;

const ownClock = (deps?: EmbedderFunctions): unknown =>
  deps && Object.hasOwn(deps, "dateNow") ? deps.dateNow : undefined;

/** An import object that `WebAssembly.instantiate` takes as it is, with two functions for the instance it gives. */
export type BuildImportsResult = WebAssembly.Imports & {
  env: Record<string, Function>;
  /** Gives the services the instance, whose exports they call. To call before anything else of the module runs. */
  setInstance: (instance: WebAssembly.Instance) => void;
  /** The same by the instance's exports. */
  setExports: (exports: Record<string, Function>) => void;
};

/**
 * The import object for the imports of a compile result. A program that asks for the time without `deps.dateNow` gets
 * the platform's, which {@link buildCompiledImports} refuses.
 *
 * @param _stringPool - Has no effect: a module holds its string literals itself.
 */
export function buildImports(
  manifest: readonly ImportDescriptor[],
  deps?: EmbedderFunctions,
  _stringPool?: readonly string[],
  options?: BuildImportsOptions,
): BuildImportsResult {
  const env: Record<string, Function> = Object.create(null);
  let exports: Record<string, Function> | undefined;
  const strings = manifest.some(
    ({ module, name, intent }) =>
      module === "env" && name === EMBEDDER_PAGE_TEXT.name && intent.type === "page_exchange",
  )
    ? new PageStrings()
    : undefined;
  const embedder = {
    strings,
    page: options,
    clock: embedderClock(ownClock(deps)),
    exports: () => exports,
    toHostError: moduleExceptionToHost,
  };
  const js = manifest.some(({ intent }) => intent.type === "js_host")
    ? jsHostImports(
        options ?? {},
        manifest.some(
          ({ intent, name }) => intent.type === "js_host" && Object.hasOwn(JS_IMPORTS["mounted-dom"], name),
        ),
      )
    : undefined;
  const intl = manifest.some(({ intent }) => intent.type === "direct_intl") ? intlImports() : undefined;
  const direct = manifest.some(({ intent }) => intent.type === "direct_dom")
    ? domImports(options ?? {}, embedder.exports)
    : undefined;
  for (const { module, name, intent } of manifest)
    if (module === "env") {
      if (intent.type === "js_host") {
        if (!js || !Object.hasOwn(js, name)) throw new TypeError("Unknown JS host operation");
        env[name] = js[name as keyof typeof js]!;
      } else if (intent.type === "direct_intl") {
        if (!intl || !Object.hasOwn(intl, name)) throw new TypeError("Unknown Intl operation");
        env[name] = intl[name as keyof typeof intl];
      } else if (intent.type === "direct_dom") {
        if (!direct || !Object.hasOwn(direct, name)) throw new TypeError("Unknown direct DOM operation");
        env[name] = direct[name as keyof typeof direct];
      } else if (strings && name === EMBEDDER_PAGE_TEXT.name && intent.type === "page_exchange")
        env[name] = strings.exchange;
      else env[name] = hostService(intent, embedder);
    }
  const setExports = (own: Record<string, Function>): void => {
    exports = own;
  };
  const setInstance = (instance: WebAssembly.Instance): void =>
    setExports(instance.exports as Record<string, Function>);
  // Wasm looks up both the module and its field through ordinary JS property access.
  // Even the lifecycle hooks can be named as modules, so keep their prototypes out too.
  const imports: BuildImportsResult = Object.create(null);
  imports.env = env;
  if (direct || js) Object.assign(imports, domStrings());
  imports.setExports = Object.setPrototypeOf(setExports, null);
  imports.setInstance = Object.setPrototypeOf(setInstance, null);
  return imports;
}

/** {@link buildImports} for a compile result, whose embedder has to give every service that the program asks of it. */
export function buildCompiledImports(
  result: CompileResult,
  deps?: EmbedderFunctions,
  options?: BuildImportsOptions,
): BuildImportsResult {
  if (!result.success) {
    throw new Error(
      `Cannot build imports for a failed compile: ${result.errors.map((error) => error.message).join("; ")}`,
    );
  }
  const diagnostics = result.capabilityProviderDiagnostics ?? [];
  if (diagnostics.length > 0) {
    throw new Error(`Capability provider validation failed: ${diagnostics.map(({ message }) => message).join("; ")}`);
  }
  const { adapterManifest, targetProfile, imports, capabilityRequirements: capabilities } = result;
  if (adapterManifest) return buildCompiledAdapterImports(adapterManifest, deps, options);
  if (!targetProfile) return buildImports(imports, deps, undefined, options);
  // A Python program has no helper file, and so no manifest yet.
  return buildCompiledAdapterImports(
    createJavaScriptAdapterManifest({ targetProfile, imports, capabilities }),
    deps,
    options,
  );
}

/** {@link buildCompiledImports} by the manifest that the compiler wrote into the generated imports helper. */
export function buildCompiledAdapterImports(
  given: JavaScriptAdapterManifestV1,
  deps?: EmbedderFunctions,
  options?: BuildImportsOptions,
): BuildImportsResult {
  // A copy, so that no getter of the caller's answers something else after the check.
  const manifest = createJavaScriptAdapterManifest(given);
  const diagnostics = validateJavaScriptAdapterManifest(manifest);
  if (diagnostics.length > 0) throw new Error(`Invalid JavaScript adapter manifest: ${diagnostics.join("; ")}`);
  const dateNow = ownClock(deps);
  if (manifest.imports.some(({ intent }) => intent.type === "date_now") && typeof dateNow !== "function")
    throw new Error("Explicit embedder capability 'clock' requires deps.dateNow for 'env::__date_now'");
  return buildImports(manifest.imports, { dateNow }, undefined, options);
}

/** What an export takes and returns where its WebAssembly type does not say it, by {@link CompileResult.exportSignatures}. */
export type WrapExportsSignature = ExportSignature;

export interface WrapExportsOptions extends PrintOptions {
  /** `false` gives the module's own exports, whose arguments and results are not copied. Default: `"copy"`. */
  marshal?: "copy" | false;
  /** {@link CompileResult.exportSignatures}, which {@link wrapCompiledExports} passes along. */
  signatures?: Readonly<Record<string, WrapExportsSignature>>;
}

/** Copies a Boolean, for which a module has the numbers 0 and 1. */
function withBooleans(call: Function, { params, result }: WrapExportsSignature): (...args: unknown[]) => unknown {
  const convertsArguments = params.includes("boolean");
  return (...args) => {
    const values =
      !convertsArguments && args.length === params.length
        ? args
        : params.map((kind, index) => (kind === "boolean" ? Number(!!args[index]) : args[index]));
    const answer = call(...values);
    return result === "boolean" ? answer === 1 : answer;
  };
}

/** Whether it is an instance, also one of another realm, such as a frame's. */
const isInstance = (value: WebAssembly.Instance | WebAssembly.Exports): value is WebAssembly.Instance =>
  Object.prototype.toString.call(value) === "[object WebAssembly.Instance]";

/**
 * An instance's exports for JavaScript: strings, arrays, objects and promises are copied in and out, errors that the
 * program throws arrive as errors, and what it prints is shown after each call.
 */
export function wrapExports(
  instanceOrExports: WebAssembly.Instance | WebAssembly.Exports,
  options?: WrapExportsOptions,
): Record<string, any> {
  const exports: Exports = isInstance(instanceOrExports) ? instanceOrExports.exports : instanceOrExports;
  const { wrapped, remaining, afterCall } = splitValueBridge(exports, options?.marshal !== false, options);
  const signatures = options?.signatures ?? {};
  // Keep the dynamic entry for missing or non-scalar arguments. Its handling
  // of defaults, rest parameters and untyped values must remain observable.
  const scalar = new Map<string, string>();
  if (options?.marshal !== false)
    for (const key of Object.keys(exports)) {
      if (!key.startsWith(JS_SCALAR)) continue;
      const split = key.indexOf("_", JS_SCALAR.length);
      const name = key.slice(split + 1);
      if (Object.hasOwn(wrapped, name)) scalar.set(name, key.slice(JS_SCALAR.length, split));
    }
  for (const name of [...remaining, ...scalar.keys()]) {
    const value = exports[name];
    const signature = Object.hasOwn(signatures, name) ? signatures[name] : undefined;
    if (typeof value !== "function" || (name.startsWith("__") && !signature && !scalar.has(name))) {
      wrapped[name] = value;
      continue;
    }
    const types = scalar.get(name);
    const fallback = wrapped[name];
    const call = signature && !types ? withBooleans(value, signature) : value;
    wrapped[name] = (...args: unknown[]) => {
      if (
        types &&
        (args.length !== types.length - 1 ||
          !args.every((value, i) =>
            types[i] === "s"
              ? typeof value === "string"
              : types[i] === "b"
                ? typeof value === "boolean"
                : typeof value === "number",
          ))
      )
        return fallback(...args);
      try {
        const result = afterCall(name, call(...args));
        return types?.endsWith("b") ? result !== 0 : result;
      } catch (error) {
        const thrown = moduleExceptionToHost(error, exports);
        printConsoleOutput(exports);
        throw thrown;
      }
    };
  }
  return wrapped;
}

/** {@link wrapExports} with what the compile result says about its exports. */
export function wrapCompiledExports(
  { exportSignatures }: CompileResult,
  instanceOrExports: WebAssembly.Instance | WebAssembly.Exports,
  options?: Omit<WrapExportsOptions, "signatures">,
): Record<string, any> {
  return wrapExports(instanceOrExports, {
    ...options,
    signatures: exportSignatures,
  });
}

/** The engine's own string functions, which a module compiled with `jsStringBuiltins` imports. */
const STRING_BUILTINS = { builtins: ["js-string"], importedStringConstants: "string_constants" };

/** Starts a compiled module with the `env` of {@link buildImports}. */
export async function instantiateWasm(
  binary: ArrayBuffer | ArrayBufferView,
  env: Record<string, Function>,
): Promise<{ instance: WebAssembly.Instance }> {
  return (WebAssembly.instantiate as Function)(
    binary,
    Object.assign(Object.create(null), { env }, domStrings()),
    STRING_BUILTINS,
  );
}

/** {@link instantiateWasm} for a module that is still on its way, which the engine compiles meanwhile if it can. */
export async function instantiateWasmStreaming(
  source: Response | Promise<Response> | RequestInfo | URL,
  env: Record<string, Function>,
): Promise<{ instance: WebAssembly.Instance }> {
  const response = await (source instanceof Response || source instanceof Promise ? source : fetch(source));
  const again = response.clone();
  try {
    return await (WebAssembly.instantiateStreaming as Function)(
      response,
      Object.assign(Object.create(null), { env }, domStrings()),
      STRING_BUILTINS,
    );
  } catch (error) {
    // The engine cannot stream, or the server does not say that it sends WebAssembly.
    if (!(error instanceof TypeError)) throw error;
    return instantiateWasm(await again.arrayBuffer(), env);
  }
}

/** Compiles TypeScript source and starts the module. Its exports are those of {@link wrapCompiledExports}. */
export async function compileAndInstantiate(source: string, deps?: EmbedderFunctions): Promise<Record<string, any>> {
  const { compileOnIrPath } = await import("./ir-option/compile.js");
  const result = await compileOnIrPath({ files: { "input.ts": source }, entry: "input.ts" }, {});
  if (!result.success) throw new Error(result.errors.map(({ message }) => message).join("\n"));
  const { env, setInstance } = buildCompiledImports(result, deps);
  const { instance } = await instantiateWasm(result.binary, env);
  setInstance(instance);
  return wrapCompiledExports(result, instance);
}
