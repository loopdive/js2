// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * Runs a program's own CommonJS files: `Module._load` and `makeRequireFunction` of Node's
 * `lib/internal/modules/cjs/loader.js`, for a graph the build has already resolved. `program.files` holds, by file name,
 * the wrapped source (or a JSON text) and what each specifier in it names; `program.cache` the modules entered so far.
 *
 * The state is a parameter and not a captured binding: the Prepared path has no `const` yet that a function declared
 * beside it reads (#8477).
 */
function makeRequire(program, module, resolved) {
  const lookup = (name) => (typeof name === "string" && Object.hasOwn(resolved, name) ? resolved[name] : undefined);
  const missing = (name) => {
    // Another program in the same build can have brought in a module this file cannot load.
    if (program.requireBuiltin.library) program.requireBuiltin.library.missing(`the module '${name}'`);
    return program.requireBuiltin(name);
  };
  const require = (specifier) => {
    const target = lookup(specifier);
    if (!target || target.pathOnly !== undefined) return missing(specifier);
    return target.file === undefined
      ? program.requireBuiltin(target.builtin)
      : load(program, target.file, module).exports;
  };
  require.resolve = function resolve(request, options) {
    const target = lookup(request);
    if (!target || options != null) return missing(request);
    return target.file ?? target.pathOnly ?? request;
  };
  require.main = program.main;
  require.cache = program.cache;
  return require;
}

function moduleRecord(filename, file) {
  return { id: filename, path: file.directory, exports: {}, filename, loaded: false, children: [] };
}

function load(program, filename, parent) {
  const cached = program.cache[filename];
  const file = program.files[filename];
  const module = cached ?? moduleRecord(filename, file);
  if (parent && !parent.children.includes(module)) parent.children.push(module);
  // An ES import can reserve a cache entry before its body runs. A cycle sees the same partial exports.
  if (cached !== undefined && (cached !== file.pending || cached.loaded)) return cached;
  file.pending = undefined;
  program.cache[filename] = module;
  if (filename === program.entry) {
    module.id = ".";
    program.main = module;
  }
  try {
    if (file.json === undefined) {
      const require = makeRequire(program, module, file.resolved);
      file.compiled.call(module.exports, module.exports, require, module, filename, file.directory);
    } else module.exports = JSON.parse(file.json);
    module.loaded = true;
    // Node's Module.prototype.load saves the value, without cloning an exported object.
    if (file.linked === module) file.snapshot = module.exports;
  } finally {
    if (!module.loaded) delete program.cache[filename];
  }
  return module;
}

// ES imports and createRequire share CommonJS's cache. An ES entry is never require.main.
function modulesOf(program) {
  const { files, requireBuiltin } = program;
  const { library } = requireBuiltin;
  library.evaluatingModules = true;
  return {
    builtin: (id) => requireBuiltin(id),
    link: (names) => {
      for (const name of names) {
        const file = files[name];
        const module = moduleRecord(name, file);
        file.linked = module;
        file.pending = module;
        program.cache[name] = module;
      }
    },
    commonJS: (name) => {
      const file = files[name];
      const module = file.linked?.loaded ? file.linked : load(program, name);
      const exported = file.snapshot;
      file.snapshot = undefined;
      return exported === undefined ? module.exports : exported;
    },
    createRequire: (address) => {
      const location = typeof address === "string" ? address : address?.href;
      const filename =
        typeof location === "string"
          ? Object.keys(files).find(
              (key) => files[key].url !== undefined && (key === location || files[key].url === location),
            )
          : undefined;
      if (filename === undefined) {
        library.gaps.push("createRequire outside the linked files");
        throw new Error("Cannot resolve require from " + location);
      }
      return makeRequire(program, { filename, children: [] }, files[filename].resolved);
    },
    // The compiler evaluates the entry and its dependencies before calling finish.
    finish: () => {
      library.evaluatingModules = false;
      library.enter(() => {});
    },
  };
}

// Like internal/process/pre_execution, expose only enabled aliases. process.js declares the names for
// the library checker. The effective options stay private to this launch of the compiled library.
function setOptions(library, { execArgv, values }) {
  const { process } = library;
  library.optionValues = values;
  process.execArgv = execArgv;
  const aliases = {
    noDeprecation: values["--deprecation"] === false,
    noProcessWarnings: values["--warnings"] === false,
    traceProcessWarnings: values["--trace-warnings"],
    traceDeprecation: values["--trace-deprecation"],
    throwDeprecation: values["--throw-deprecation"],
  };
  for (const [name, value] of Object.entries(aliases)) {
    if (value) Object.defineProperty(process, name, { value, writable: false, configurable: true, enumerable: true });
    else delete process[name];
  }
}

/**
 * Runs the file `main` of `files`. `onEnd` hears of the end of the program (`entry.js`); a program without Node's
 * modules ends with its script. `parts` holds js2's own that only a program with them has.
 */
module.exports = function runMain({ files, main, globals, requireBuiltin, onEnd, parts, startup, argv1 }) {
  const program = { files, requireBuiltin, cache: { __proto__: null }, main: undefined, entry: main };
  const script = () => load(program, main);
  if (parts === undefined) {
    try {
      script();
    } catch (error) {
      onEnd(undefined, error);
      return;
    }
    onEnd();
    return;
  }
  const { library } = requireBuiltin;
  if (startup) setOptions(library, startup);
  library.process.argv.push("node", argv1);
  parts.createEntry(requireBuiltin, onEnd);
  parts.defineGlobals(globals, requireBuiltin);
  if (files[main].url !== undefined) return modulesOf(program);
  library.enter(script);
};
