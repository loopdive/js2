// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * Node's loader of its own modules, reduced to what `requireBuiltin` and `compileForInternalLoader` of
 * `lib/internal/bootstrap/realm.js` do. That file itself needs the bindings `builtins` and `module_wrap`.
 *
 * `library` holds the functions of the modules (`builtins`) and of js2's bindings (`bindings`) by name. What the program
 * asks for and js2 does not provide goes to `library.gaps` before the error is thrown: a program can catch the error, and
 * the build can still say that it happened. The state is a parameter for the reason `commonjs.js` gives.
 */
function missing(library, what) {
  library.gaps.push(what);
  throw new Error(`js2 does not provide ${what}`);
}

function loadBinding(library, name) {
  const loaded = library.loadedBindings[name];
  if (loaded !== undefined) return loaded.exports;
  const binding = library.bindings[name];
  if (binding === undefined) missing(library, `internalBinding('${name}')`);
  const module = { exports: {} };
  library.loadedBindings[name] = module;
  const absent = (object, members) => {
    for (const member of members) object[member] = () => missing(library, `internalBinding('${name}').${member}`);
  };
  // For what is no function: reading it is what fails.
  const absentValues = (object, members) => {
    for (const member of members)
      Object.defineProperty(object, member, { get: () => missing(library, `internalBinding('${name}').${member}`) });
  };
  binding(module, absent, absentValues, library.require);
  return module.exports;
}

function loadBuiltin(library, id) {
  const known = library.modules[id];
  if (known !== undefined && (known.loaded || known.loading)) return known.exports;
  const compiled = library.builtins[id];
  if (compiled === undefined) missing(library, `the module '${id}'`);
  const module = known ?? { filename: `${id}.js`, id, exports: {}, loaded: false, loading: false };
  library.modules[id] = module;
  module.loading = true;
  try {
    compiled(module.exports, library.require, module, library.process, library.internalBinding, library.primordials);
    module.loaded = true;
  } finally {
    module.loading = false;
  }
  return module.exports;
}

module.exports = function createLoader(library, builtinIds) {
  library.loadedBindings = { __proto__: null };
  library.modules = { __proto__: null };
  library.internalBinding = (name) => loadBinding(library, name);
  library.require = (id) => loadBuiltin(library, id);
  library.modules["internal/bootstrap/realm"] = {
    exports: {
      internalBinding: library.internalBinding,
      BuiltinModule: { exists: (id) => builtinIds.includes(id) },
      require: library.require,
    },
    loaded: true,
  };
  return library.require;
};
