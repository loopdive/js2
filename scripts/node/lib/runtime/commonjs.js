// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// ES imports and createRequire share CommonJS's cache. An ES entry is never require.main.
function modulesOf(program, { load, moduleRecord, makeRequire }) {
  const { files, requireBuiltin } = program;
  const { library } = requireBuiltin;
  library.evaluatingModules = true;
  return {
    missing: (name) => library.missing("dynamic import " + name),
    builtin: (id) => requireBuiltin(id),
    installHooks: (registerHooks, guardRequire) => {
      program.guardRequire = guardRequire;
      requireBuiltin("module").registerHooks = registerHooks;
    },
    link: (names) => {
      for (const name of names) {
        const file = files[name];
        const module = moduleRecord(program, name, file);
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
      return makeRequire(program, moduleRecord(program, filename, files[filename]), files[filename]);
    },
    // An ES entry has already evaluated. A CommonJS entry runs once the import hooks are ready.
    finish: () => {
      library.evaluatingModules = false;
      library.enter(() => {
        if (files[program.entry].url === undefined) load(program, program.entry, null);
      });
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
module.exports = function runMain({
  loader,
  files,
  main,
  globals,
  requireBuiltin,
  onEnd,
  parts,
  startup,
  argv1,
  notFound,
  traceRequests,
}) {
  const parents = startup?.values["--pending-deprecation"] && parts !== undefined ? new WeakMap() : undefined;
  const program = {
    files,
    requireBuiltin,
    notFound,
    parents,
    cache: { __proto__: null },
    main: undefined,
    entry: main,
  };
  const script = () => loader.load(program, main, null);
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
  library.commonJsCache = program.cache;
  if (startup) setOptions(library, startup);
  library.process.argv.push("node", argv1);
  parts.createEntry(requireBuiltin, onEnd);
  parts.defineGlobals(globals, requireBuiltin);
  if (traceRequests) program.trace = parts.requireTrace(requireBuiltin("diagnostics_channel").tracingChannel);
  if (files[main].url !== undefined || files[main].imports) return modulesOf(program, loader);
  library.enter(script);
};
