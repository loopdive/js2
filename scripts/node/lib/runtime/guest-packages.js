// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Enclosing scope for Node's original declarations selected by package-resolution.mts.
// The package reader and final file probe have access only to the command namespace.
const { path, exact: tryFile, manifest, scope, missing, isDirectory, legacy } = fs;
const { URL, fileURLToPath, pathToFileURL } = url;
const conditions = new SafeSet(["require", "node", "node-addons", "module-sync"]);
const kEmptyObject = Object.create(null);
const URLCanParse = (value) => URL.canParse(value);
function assert(ok) {
  if (!ok) throw new Error("Invalid package resolver state");
}
// Adapters for Node's original createRequire and createRequireFromPath.
// A fresh synthetic parent owns each require and is never cached.
const isWindows = false;
const kURL = Symbol("url");
function Module(filename) {
  return fs.record(filename, filename, path.dirname(filename));
}
Module._nodeModulePaths = (dir) => fs.Module._nodeModulePaths(dir);
const debug = () => {};
const modulePaths = fs.Module?.globalPaths?.slice() ?? [];
const makeRequireFunction = (owner) => fs.makeRequire(owner, (id) => Module._resolveLookupPaths(id, owner));
function require(id) {
  if (id === "internal/options") return { getOptionValue };
  if (id === "internal/modules/helpers") return { getRequireStack };
  if (id !== "internal/modules/esm/resolve") return missing(id);
  return { packageExportsResolve, encodedSepRegEx };
}
function _readPackage(dir) {
  const data = manifest(dir);
  return data
    ? { exports: data.exports, main: data.main, pjsonPath: path.join(dir, "package.json"), exists: true }
    : kEmptyObject;
}
function directory(dir, id) {
  return tryPackage(dir, [".js", ".json", ".node"], false, id);
}
const internalFsBinding = { internalModuleStat: (name) => (isDirectory(name) ? 1 : tryFile(name) ? 0 : -1) };
function getPackageScopeConfig(base) {
  const pkg = scope(path.dirname(fileURLToPath(base)));
  return pkg
    ? { exists: true, pjsonPath: pkg.path, imports: pkg.data.imports, name: pkg.data.name, exports: pkg.data.exports }
    : kEmptyObject;
}
const packageJsonReader = {
  getPackageJSONURL,
  read(file) {
    return _readPackage(path.dirname(file));
  },
  getNearestParentPackageJSON(file) {
    return scope(path.dirname(file));
  },
  getPackageScopeConfig,
};
// The guest uses its own node_modules tree. Static package maps belong
// to the build graph, which never delegates mapped misses to this loader.
const hasPackageMap = () => false;
const packageMapResolve = () => missing("a guest package map");
const BuiltinModule = { canBeRequiredWithoutScheme: fs.isBuiltin, normalizeRequirableId: fs.isBuiltin };
const sep = path.sep;
const internalFS = { realpathCacheKey: Symbol() };
const realpathCache = new Map();
const URLParse = (value) => URL.parse(value);
const setOwnProperty = (object, key, value) =>
  Object.defineProperty(object, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
const lazyInternalUtil = () => ({ setOwnProperty });
function legacyMainResolve(packageJSONUrl, pkg, base) {
  const dir = path.dirname(fileURLToPath(packageJSONUrl));
  const result = legacy(dir, pkg.main);
  if (!result) throw new ERR_MODULE_NOT_FOUND(dir, fileURLToPath(base), null);
  return pathToFileURL(result);
}

// The registered syntax has string literals only. The command does not
// enable Node's experimental import-text option.
function validateString(value) {
  assert(typeof value === "string");
}
function getOptionValue(name) {
  if (name === "--strip-types" || name === "--experimental-addon-modules") return true;
  if (name === "--experimental-import-text" || name === "--experimental-print-required-tla") return false;
  return missing("the Node option " + name);
}

// Resolution can succeed for a URL that the default loader cannot read.
// Check format only on a load-cache miss, before checking import attributes.
function importFormat(url) {
  switch (url.protocol) {
    case "node:":
      return "builtin";
    case "data:":
      return getDataProtocolModuleFormat(url);
    case "file:": {
      const ext = extname(url);
      // Only .js and extensionless imports defer to package scope.
      // Without a declared type, select the registered source by syntax.
      if (!ext || ext === ".js") return fs.packageType(fileURLToPath(url));
      const format = extensionFormatMap[ext];
      if (!format) throw ERR_UNKNOWN_FILE_EXTENSION(ext, fileURLToPath(url));
      return format;
    }
    default:
      // Node admits HTTP(S) at the scheme check, then rejects the read
      // in getSourceSync with the narrower list of source protocols.
      throwIfUnsupportedURLScheme(url);
      throw ERR_UNSUPPORTED_ESM_URL_SCHEME(url, ["file", "data"]);
  }
}

function missingBuiltin(id) {
  if (!fs.isBuiltin(id)) throw ERR_UNKNOWN_BUILTIN_MODULE(id);
  return missing("the builtin " + id);
}

const importConditions = new SafeSet(["import", "node", "node-addons", "module-sync"]);
const resolutions = new ResolveCache();
function resolveImport(request, parent, attributes = kEmptyObject) {
  const key = resolutions.serializeKey(request, attributes);
  const known = resolutions.get(key, parent);
  if (known !== undefined) return known;
  const url = moduleResolve(request, new URL(parent), importConditions, fs.preserveSymlinks);
  resolutions.set(key, parent, url);
  return url;
}
const loader = {
  resolveSync(parent, request) {
    return { url: resolveImport(request.specifier, parent).href };
  },
};
const metaResolve = (parent) => createImportMetaResolve(parent, loader, false);

function local(file, request) {
  if (request[0] === "#" && packageJsonReader.getNearestParentPackageJSON(file)?.data.imports != null) {
    try {
      return finalizeEsmResolution(packageImportsResolve(request, pathToFileURL(file), conditions), file);
    } catch (error) {
      if (error.code === "ERR_MODULE_NOT_FOUND") throw createEsmNotFoundErr(request);
      throw error;
    }
  }
  return trySelf(file, request, conditions);
}
function lookup(directory, request) {
  return resolveExports(directory, request, conditions);
}
