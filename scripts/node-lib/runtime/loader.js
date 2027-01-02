// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * Node's loader of its own modules, reduced to what `requireBuiltin` and `compileForInternalLoader` of
 * `lib/internal/bootstrap/realm.js` do. That file itself needs the bindings `builtins` and `module_wrap`.
 *
 * `library` holds the functions of the modules (`builtins`), of js2's own in place of one (`standIns`) and of js2's
 * bindings (`bindings`) by name. What the program asks for and js2 does not provide goes to `library.gaps` before the
 * error is thrown: a program can catch the error, and the build can still say that it happened. The state is a
 * parameter for the reason `commonjs.js` gives.
 */
function missing(library, what) {
  library.gaps.push(what);
  throw new Error(`js2 does not provide ${what}`);
}

/**
 * Stands for the module `id`, whose members the program does not name, and for each of its members. A copy of all members
 * of a module of Node (`{ ...fs }`) reads them too: only their use fails.
 */
function unnamed(library, id) {
  const absent = function () {
    missing(library, `the module '${id}'`);
  };
  for (const member of library.unnamed[id]) absent[member] = absent;
  return absent;
}

/** Runs `source`, js2's own part of Node named `owner`, which declares what that part of Node has and js2 lacks. */
function runPart(library, owner, source, module, ...given) {
  const absent = (object, members) => {
    for (const member of members)
      // No arrow function: some of them are classes.
      object[member] = function () {
        missing(library, `${owner}.${member}`);
      };
  };
  // For what is no function: reading or assigning it is what fails.
  const absentValues = (object, members, path = "") => {
    for (const member of members) {
      const fail = () => missing(library, `${owner}.${path}${member}`);
      Object.defineProperty(object, member, { get: fail, set: fail, configurable: true });
    }
  };
  source(module, absent, absentValues, ...given);
  return module.exports;
}

function loadBinding(library, name) {
  const loaded = library.loadedBindings[name];
  if (loaded !== undefined) return loaded.exports;
  const binding = library.bindings[name];
  const owner = `internalBinding('${name}')`;
  if (binding === undefined) missing(library, owner);
  const module = { exports: {} };
  library.loadedBindings[name] = module;
  return runPart(library, owner, binding, module, library.require);
}

function loadBuiltin(library, id) {
  const known = library.modules[id];
  if (known !== undefined && (known.loaded || known.loading)) return known.exports;
  const compiled = library.builtins[id];
  const standIn = library.standIns[id];
  if (compiled === undefined && standIn === undefined)
    return library.unnamed[id] ? unnamed(library, id) : missing(library, `the module '${id}'`);
  const module = known ?? { filename: `${id}.js`, id, exports: {}, loaded: false, loading: false };
  library.modules[id] = module;
  module.loading = true;
  try {
    if (compiled === undefined) runPart(library, id, standIn, module, library.require);
    else
      compiled(module.exports, library.require, module, library.process, library.internalBinding, library.primordials);
    // Node does these before a program starts (`internal/process/pre_execution.js`).
    if (id === "internal/util/debuglog") module.exports.initializeDebugEnv(library.process.env.NODE_DEBUG);
    if (id === "internal/dns/utils") module.exports.initializeDns();
    // Node's internal/bootstrap/web/exposed-window-or-worker installs these when it exposes URL.
    if (compiled !== undefined && id === "internal/url") module.exports.installObjectURLMethods?.();
    module.loaded = true;
  } finally {
    module.loading = false;
  }
  return module.exports;
}

module.exports = function createLoader(library, builtinIds) {
  library.loadedBindings = { __proto__: null };
  // The directory `library.cwd` and this mask are the program's, whatever it puts in place of `process.cwd`.
  library.fileMask = 0o22;
  library.builtinIds = builtinIds;
  library.modules = { __proto__: null };
  library.internalBinding = (name) => loadBinding(library, name);
  library.hasBinding = (name) => name in library.bindings;
  library.require = (id) => loadBuiltin(library, id);
  library.require.library = library;
  library.process = runPart(library, "process", library.process, { exports: {} }, library.require);
  library.modules["internal/bootstrap/realm"] = {
    exports: {
      internalBinding: library.internalBinding,
      BuiltinModule: { exists: (id) => builtinIds.includes(id) },
      require: library.require,
    },
    loaded: true,
  };
  library.modules.process = { exports: library.process, loaded: true };
  // What is around each entry into the program. `entry.js` adds how a program that Node's modules run as a whole ends.
  /** Whether `part` ends without an error; `takeError` gets one. */
  library.run = (part) => {
    try {
      part();
      return true;
    } catch (error) {
      if (!library.takeError) throw error;
      library.takeError(error, "uncaughtException");
      return false;
    } finally {
      library.loadedBindings.async_wrap?.exports.clearAsyncIdStack();
    }
  };
  /** Runs `part` again after each error that was taken, as one leaves the rest of the work undone. */
  library.runThrough = (part) => {
    let isWhole = true;
    while (!library.hasEnded && !library.run(part)) isWhole = false;
    return isWhole;
  };
  const endEntry = () => library.loadedBindings.task_queue?.exports.endEntry();
  library.runQueues = endEntry;
  /** Runs `part`, which calls the program once, and what that leaves in its queues; answers whether no error came. */
  library.call = (part) => {
    if (library.hasEnded) return false;
    // The callbacks of `nextTick` come before the reactions of promises.
    const isWhole = library.run(part) && library.run(endEntry);
    return library.runThrough(library.runQueues) && isWhole;
  };
  library.enter = library.call;
  // The hook binding distinguishes the scheduler's own promises from application resources.
  library.internalJob = (schedule) => schedule();
  library.missing = (what) => missing(library, what);
  return library.require;
};
