// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * Runs a program's own CommonJS files: `Module._load` and `makeRequireFunction` of Node's
 * `lib/internal/modules/cjs/loader.js`, for a graph the build has already resolved. `program.files` holds, by file name,
 * the wrapped source (or a JSON initializer) and what each specifier in it names; `program.cache` the modules entered so far.
 *
 * The state is a parameter and not a captured binding: the Prepared path has no `const` yet that a function declared
 * beside it reads (#8477).
 */
// Node validates the id before wrapModuleLoad. traceSync owns the context
// throughout a load, including an exception or an immediate cache hit.
function tracedRequire(program, parent, request) {
  const channel = (program.requireChannel ??= program
    .requireBuiltin("diagnostics_channel")
    .tracingChannel("module.require"));
  const require = (id) => {
    if (typeof id !== "string" || !id || !channel.hasSubscribers) return request(id);
    return channel.traceSync(request, { __proto__: null, parentFilename: parent.filename, id }, undefined, id);
  };
  return Object.assign(require, request);
}

function makeRequire(program, module, file) {
  const { resolved } = file;
  const missing = (name) => {
    // Another program in the same build can have brought in a module this file cannot load.
    if (program.requireBuiltin.library) program.requireBuiltin.library.missing(`the module '${name}'`);
    return program.requireBuiltin(name);
  };
  const targetOf = (name, lookup) => {
    if (typeof name !== "string") return;
    let target = resolved[name];
    if (file.written && (!target || target.invalid || target.pathOnly)) {
      const current = file.written(program, file.directory, name, lookup, module.filename);
      if (current) target = current;
    }
    // A package rejects both operations. An invalid builtin or empty id
    // has a load-specific error, but resolve reports an ordinary miss.
    if (target?.invalid) {
      if (target.fail && (!lookup || target.invalid === "package")) return target.fail();
      return program.notFound(name, module, program.parents);
    }
    return target;
  };
  const require = (specifier) => {
    const target = targetOf(specifier, false);
    if (!target) return missing(specifier);
    const filename = target.file;
    if (filename === undefined) {
      if (target.builtin === undefined) return missing(specifier);
      // A cached bare name shadows the builtin. Node's explicit scheme bypasses that cache.
      const override = specifier.startsWith("node:") ? undefined : program.cache[specifier];
      return override === undefined ? program.requireBuiltin(target.builtin) : override.exports;
    }
    // Both the cache and children are mutable. A remembered index is useful only while they agree.
    const cached = program.cache[filename];
    if (cached && target.slot !== undefined && module.children?.[target.slot] === cached) return cached.exports;
    return load(program, filename, module, target).exports;
  };
  const validate = (name) => {
    if (typeof name !== "string") program.requireBuiltin("internal/validators").validateString(name, "request");
  };
  require.resolve = function resolve(request, options) {
    if (file.runtimeLookup) {
      validate(request);
      if (program.requireBuiltin("module").isBuiltin(request)) return request;
    }
    if (options != null && options.paths !== undefined) {
      if (file.runtimeLookup && !Array.isArray(options.paths)) {
        const { ERR_INVALID_ARG_VALUE } = program.requireBuiltin("internal/errors").codes;
        throw new ERR_INVALID_ARG_VALUE("options.paths", options.paths);
      }
      if (!file.search) return missing(request);
      const answer = file.search(request, options, program.requireBuiltin.library?.process.cwd());
      if (answer === null) return program.notFound(request, module, program.parents);
      return answer === undefined ? missing(request) : answer;
    }
    const target = targetOf(request, true);
    if (!target) return missing(request);
    return target.file ?? target.pathOnly ?? request;
  };
  if (file.runtimeLookup) {
    require.resolve.paths = (name) => {
      validate(name);
      const Module = program.requireBuiltin("module");
      if (Module.isBuiltin(name)) return null;
      if (name === "." || name.startsWith("./") || name.startsWith("..")) return [file.directory];
      return Module._nodeModulePaths(file.directory).concat(program.requireBuiltin.library.globalPaths);
    };
  } else if (file.lookupPaths)
    require.resolve.paths = (name) => {
      const paths = file.lookupPaths(name);
      return paths === undefined ? missing(name) : paths;
    };
  require.main = program.main;
  require.cache = program.cache;
  const request = program.guardRequire ? program.guardRequire(require) : require;
  return program.traceRequests ? tracedRequire(program, module, request) : request;
}

// With --pending-deprecation the public getter and setter warn. Internal lookups stay silent.
function moduleRecord(program, filename, file, parent) {
  const record = { id: filename, path: file.directory, exports: {}, filename, loaded: false, children: [] };
  const parents = program.parents;
  if (!parents) return Object.defineProperty(record, "parent", { value: parent, writable: true });
  parents.set(record, parent);
  const warn = () => {
    if (program.warnedParent) return;
    program.warnedParent = true;
    program.requireBuiltin.library.process.emitWarning(
      "module.parent is deprecated due to accuracy issues. Please use require.main to find program entry point instead.",
      "DeprecationWarning",
      "DEP0144",
    );
  };
  return Object.defineProperty(record, "parent", {
    get() {
      warn();
      return parents.get(this);
    },
    set(value) {
      warn();
      parents.set(this, value);
    },
  });
}

function load(program, filename, parent, target) {
  const cached = program.cache[filename];
  // A cached record wins even if its file has since changed or disappeared.
  if (!cached && target?.denied) {
    const { ERR_REQUIRE_ESM } = program.requireBuiltin("internal/errors").codes;
    throw new ERR_REQUIRE_ESM(filename, target.denied.syntax, parent?.filename, target.denied.manifest);
  }
  const file = target?.definition ?? program.files[filename];
  const module = cached ?? moduleRecord(program, filename, file, parent);
  if (parent?.children) {
    const index = parent.children.indexOf(module);
    target.slot = index === -1 ? parent.children.push(module) - 1 : index;
  }
  // An ES import can reserve a cache entry before its body runs. A cycle sees the same partial exports.
  if (cached !== undefined && (cached !== file?.pending || cached.loaded)) {
    // CommonJS cycles return partial exports. A running require(esm) has
    // installed a rejection instead, tied to this precise cache record.
    if (!cached.loaded) program.executing?.get(cached)?.();
    return cached;
  }
  file.pending = undefined;
  program.cache[filename] = module;
  if (filename === program.entry) {
    module.id = ".";
    program.main = module;
    if (program.requireBuiltin.library) program.requireBuiltin.library.process.mainModule = module;
  }
  try {
    if (file.json === undefined) {
      const require = makeRequire(program, module, file);
      program.executing?.set(module, null);
      file.compiled.call(module.exports, module.exports, require, module, filename, file.directory);
    } else module.exports = file.json();
    module.loaded = true;
    // Node's Module.prototype.load saves the value, without cloning an exported object.
    if (file.linked === module) file.snapshot = module.exports;
  } catch (error) {
    delete program.cache[filename];
    if (parent && Array.isArray(parent.children)) {
      const index = parent.children.indexOf(module);
      if (index !== -1) parent.children.splice(index, 1);
    }
    throw error;
  } finally {
    program.executing?.delete(module);
  }
  return module;
}

module.exports = { makeRequire, moduleRecord, load };
