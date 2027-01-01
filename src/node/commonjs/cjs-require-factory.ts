// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A createRequire call creates a fresh parent record, even if its filename is already cached. */
import * as path from "path";
import {
  applyEdits,
  freshName,
  loaderImports,
  requireFunction,
  type RequireUses,
  type TextEdit,
} from "./cjs-module-loader.js";
import { isWrapperName, wrapperNames } from "./cjs-wrapper-names.js";
import { creatorBinding } from "./cjs-creator-bindings.js";
import { exportedBindings, importedBindings } from "./cjs-loader-bindings.js";
import { requestReceiver } from "./cjs-request-builders.js";
import { createdMethods, type Method } from "./cjs-created-methods.js";
import { getDefaultEnvironment } from "../../env.js";
import { ts } from "../../ts-api.js";
import type { PackageErrors } from "../resolve/package-errors.js";
import { searchArguments, searchFunction, type SearchCall } from "./cjs-search.js";
import { throwRequestError } from "./cjs-request-error.js";
import { CACHE_SPECIFIER, ModuleCache } from "./cjs-module-cache.js";
import { requestValues, type RequestContext } from "./cjs-request-values.js";
import { parseModule } from "../../resolve/module-specifiers.js";

interface Base {
  readonly addresses: Set<string>;
  readonly filename: string;
  readonly parent: string;
  readonly loads: Set<string>;
  readonly lookups: Set<string>;
  readonly searches: SearchCall[];
}

type Binding = "creator" | Method<Base>;
function requestBase(filename: string, parent: string): Base {
  return { addresses: new Set(), filename, parent, loads: new Set(), lookups: new Set(), searches: [] };
}

function filenameOf(address: string): string | undefined {
  let name = address;
  if (!name.startsWith("/")) {
    try {
      const file = getDefaultEnvironment().url?.fileURLToPath(address);
      if (!file) return;
      name = file;
    } catch {
      return;
    }
  }
  if (!name.startsWith("/") || /[\\:\0]/.test(name)) return;
  return name;
}

/** Index every lookup before processing loads. An outer call can consume
 * the result of a nested lookup made by a different require function. */
function recordRequests(
  { methods, inputs, forwarded }: ReturnType<typeof createdMethods<Base>>,
  context: RequestContext,
) {
  const createdDirectories = new Map<ts.CallExpression, readonly string[][]>();
  const requests: RequestContext = {
    ...context,
    inputs,
    created: {
      directories: createdDirectories,
      forwarded,
      parents(call, kind) {
        const ref = methods.get(call);
        if (ref?.kind === kind) return ref.bases.map((base) => base.parent);
      },
    },
  };
  const pending: { call: ts.CallExpression; sets: Set<string>[] }[] = [];
  for (const [call, { bases, kind }] of methods) {
    if (kind === "load" || (kind === "resolve" && call.arguments.length === 1)) {
      pending.push({ call, sets: bases.map((base) => (kind === "load" ? base.loads : base.lookups)) });
      continue;
    }
    const query = searchArguments(call, kind === "paths", requests);
    if (!query) continue;
    if (query.individual && query.lists) createdDirectories.set(call, query.lists);
    for (const base of bases) base.searches.push(query);
  }
  for (const { call, sets } of pending)
    for (const id of requestValues(call.arguments[0]!, requests) ?? []) for (const set of sets) set.add(id);
}

/** Collect requests per creator, so a call from one base never pulls in the same name at another. */
export function requireFactory(
  source: ts.SourceFile,
  context: RequestContext,
  commonJs: boolean,
  parentOf?: (filename: string) => string | undefined,
) {
  const name = freshName(source, "__cjs_makeRequire");
  const edits: TextEdit[] = [];
  const binding = creatorBinding(source, name, edits, commonJs);
  if (!binding) return;
  const { creator: localCreator } = binding;
  const names = commonJs && /exports|\\u/.test(source.text) ? wrapperNames(source) : undefined;
  const filename =
    names?.passesRequire && !names.replaced.has("require") ? context.filename(source.fileName) : undefined;
  const wrapper = filename ? requestBase(filename, source.fileName) : undefined;
  const exports = new Map<string, Binding>();
  for (const name of binding.exports) exports.set(name, "creator");
  const bases = new Map<string, Base>();
  const invalid = new Map<string, string>();
  let validate = false;
  const addresses: RequestContext = {
    ...context,
    url: () => {
      validate = true;
      return getDefaultEnvironment().url;
    },
  };
  function choicesFor(argument: ts.Expression | undefined) {
    const choices: Base[] = [];
    const candidates = argument && requestValues(argument, addresses);
    if (!candidates?.length) validate = true;
    for (const address of candidates ?? []) {
      const filename = filenameOf(address);
      if (!filename) {
        // Validate strings through Node itself. Creating a require function does not load any module.
        try {
          getDefaultEnvironment().module?.createRequire(address);
        } catch (err) {
          const { code, message } = err as { code: string; message: string };
          if (code === "ERR_INVALID_ARG_VALUE") invalid.set(address, message);
        }
        continue;
      }
      let base = bases.get(filename);
      if (!base) {
        const name = filename.endsWith("/") ? path.posix.join(filename, "noop.js") : filename;
        const parent = parentOf?.(name);
        if (!parent) continue;
        base = requestBase(name, parent);
        bases.set(filename, base);
      }
      base.addresses.add(address);
      choices.push(base);
    }
    return choices;
  }
  function collect(source: ts.SourceFile, cjs: boolean, from?: { id: string; names: Map<string, Binding> }) {
    const imported = from && importedBindings(source, cjs, from);
    const calls = new Map<ts.CallExpression, Base[]>();
    const uses: ts.CallExpression[] = [];
    function creator(value: ts.Expression) {
      if (!imported) return localCreator(value);
      const ref = requestReceiver(value);
      return ref && imported(ref.object, ref.key) === "creator";
    }
    const visit = (node: ts.Node): true | undefined => {
      if (ts.isCallExpression(node)) {
        if (creator(node.expression)) {
          if (!parentOf) return true;
          calls.set(node, choicesFor(node.arguments[0]));
        } else if (parentOf && node.arguments.length) uses.push(node);
      }
      return ts.forEachChild(node, visit);
    };
    if (visit(source)) return exports;
    if (!calls.size && !from && !wrapper) return exports.size ? exports : undefined;
    const methods = createdMethods(calls, uses, (object, key) => {
      if (!imported && wrapper && key === undefined && isWrapperName(object, "require", source))
        return { kind: "load", bases: [wrapper] };
      const value = imported?.(object, key);
      return value === "creator" ? undefined : value;
    });
    const published = exportedBindings<Binding>(
      source,
      cjs,
      (node) => {
        if (imported && creator(node)) return "creator";
        return methods.reference(node);
      },
      from,
    );
    if (!from && !calls.size && !published.size && !exports.size) return;
    if (parentOf) recordRequests(methods, context);
    return published;
  }
  const local = collect(source, commonJs);
  if (!local) return;
  for (const [name, value] of local) exports.set(name, value);
  return {
    name,
    creates: edits.length > 0,
    exports,
    collect,
    wrapper:
      wrapper && [...exports.values()].some((value) => value !== "creator" && value.bases.includes(wrapper))
        ? wrapper
        : undefined,
    get validateAddress() {
      return validate;
    },
    bases,
    invalid,
    cwd: context.cwd ?? "/",
    source: edits.length ? parseModule(source.fileName, applyEdits(source.text, edits)) : source,
  };
}

export type RequireFactory = NonNullable<ReturnType<typeof requireFactory>>;

interface Lookups {
  resolve: (id: string) => string | null | undefined;
  search: (id: string, dirs: string[]) => string | null | undefined;
}

/** The wrapper keeps its real module record. A created function has a synthetic one. */
export function requireProperties(
  { filename, lookups, searches }: Base,
  cwd: string,
  stop: string,
  result: Lookups,
  cache: ModuleCache,
) {
  const answers = [...lookups].map((id) => [id, result.resolve(id)] as const);
  const paths = searchFunction(
    searches.filter((q) => !q.lists),
    filename,
    [cwd],
    result.search,
  );
  const search = searchFunction(
    searches.filter((q) => q.lists),
    filename,
    [cwd],
    result.search,
  );
  const resolve = answers.map(([id, path]) => {
    if (path === undefined) return "";
    return `if (id === ${JSON.stringify(id)}) return ${path === null ? cache.missing("id") : cache.lookup("id", JSON.stringify(path))};`;
  });
  return `      require.resolve = function(id,options) {
        if (options === undefined) { ${resolve.join("\n")} }
        ${
          search
            ? `else {
          const result = (${search})(id, options, ${JSON.stringify(cwd)});
          if (result === null) return ${cache.missing("id")};
          if (result !== undefined) return ${cache.lookup("id", "result")};
        }`
            : ""
        }
        return ${stop}("request", id);
      };
      require.resolve.paths = function(id) {
        ${paths ? `const result = (${paths})(id); if (result !== undefined) return result;` : ""}
        return ${stop}("request", id);
      };
      require.cache = ${cache.name};
      require.main = ${cache.main};
`;
}

/** Generate lazy functions over the same loaders used by the caller's own require. */
export function factorySource(
  { name, bases, invalid, cwd, validateAddress, source }: RequireFactory,
  stop: string,
  link: (
    parent: string,
    uses: RequireUses,
    prefix: string,
  ) =>
    | (Lookups & {
        linked: Map<string, string>;
        errors?: PackageErrors;
        requests?: ReadonlySet<string>;
        trace?: boolean;
      })
    | undefined,
) {
  let imports = "";
  let body = "";
  let index = 0;
  if (validateAddress) {
    const normalize = freshName(source, "__cjs_address");
    imports += `import {requireAddress as ${normalize}} from "${CACHE_SPECIFIER}";\n`;
    body += `address = ${normalize}(address);\n`;
  } else
    for (const [address, message] of invalid) {
      body += `if (address === ${JSON.stringify(address)}) { ${throwRequestError({ code: "ERR_INVALID_ARG_VALUE", message })} }\n`;
    }
  for (const [raw, base] of bases) {
    const { addresses, filename, parent, loads } = base;
    const match = (validateAddress ? [raw] : [...addresses])
      .map((address) => `address === ${JSON.stringify(address)}`)
      .join(" || ");
    const prefix = name + "_" + index++;
    const uses = { requires: [], passesRequire: true, passedSpecifiers: loads };
    const result = link(parent, uses, prefix);
    if (!result) continue;
    const cache = new ModuleCache(prefix + "_cache", filename, {
      mapped: result.errors?.length ? "module" : undefined,
      requests: result.requests,
      trace: result.trace,
    });
    const calls = loaderImports(prefix + "_dep", result.linked, cache);
    imports += calls.imports.join("");
    const load = requireFunction("require", uses, calls.loaders, { call: () => `${stop}("id", id)` }, false, cache);
    body += `if (${match}) {
      ${cache.createdOwner()}
      ${load}
${requireProperties(base, cwd, stop, result, cache)}      return require;
    }\n`;
  }
  return imports + `function ${name}(address) { ${body}return ${stop}(); }\n`;
}
