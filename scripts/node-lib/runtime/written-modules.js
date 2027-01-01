// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Only matching, precompiled bodies may run. No string is evaluated.
module.exports = function writtenModules(factories, filesystem, builtin) {
  const paths = new Map();
  const loads = new Map();
  let resolver;

  function createResolver(fs) {
    const { path, read, exact, isDirectory, missing, packages } = fs;
    const json = (text) => JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    const extensions = (name) => exact(name + ".js") || exact(name + ".json") || exact(name + ".node");
    const index = (name) => extensions(path.join(name, "index"));
    const manifest = (dir) => {
      const file = exact(path.join(dir, "package.json"));
      return file && json(read(file));
    };

    function legacy(base, main) {
      if (typeof main === "string" && main) {
        const start = path.resolve(base, main);
        const file = exact(start) || extensions(start) || index(start);
        if (file) return file;
      }
      return index(base);
    }

    function resolve(directory, request) {
      const base = path.resolve(directory, request);
      if (!request.endsWith("/") && !/(?:^|\/)\.{1,2}$/.test(request)) {
        const file = exact(base) || extensions(base);
        if (file) return file;
      }
      if (!isDirectory(base)) return;
      if (maps) return maps.directory(base, request);
      const main = manifest(base)?.main;
      return (
        legacy(base, main) ||
        (typeof main === "string" && main ? missing("the package entry " + path.resolve(base, main)) : undefined)
      );
    }

    function scope(dir) {
      while (path.basename(dir) !== "node_modules") {
        const pkg = manifest(dir);
        if (pkg) return { data: pkg, path: path.join(dir, "package.json") };
        if (dir === "/") break;
        dir = path.dirname(dir);
      }
    }

    function packageType(file) {
      const type = scope(path.dirname(file))?.data.type;
      if (type === "commonjs" || type === "module") return type;
    }
    function format(file) {
      if (file.endsWith(".mjs")) return "module";
      if (file.endsWith(".js")) return packageType(file);
      if (file.endsWith(".cjs")) return "commonjs";
      // Node tries the JavaScript loader for unregistered extensions.
      // Only a registered body can run, and native and typed formats
      // still require their own loader.
      if (/\.(?:node|[cm]?ts|wasm)$/.test(file)) return missing("the module format of " + file);
    }
    const maps = packages?.({
      path,
      exact,
      manifest,
      scope,
      packageType,
      missing,
      isDirectory,
      legacy,
      realpathSync: exact,
    });
    // Follow only lexer-detected re-exports. No CommonJS body runs at link time.
    function collect(file, source, names, seen) {
      const info = factories[source]?.cjs;
      if (!info || seen.has(file)) return;
      seen.add(file);
      for (const name of info.names) names.add(name);
      const dir = path.dirname(file);
      for (const id of info.reexports) {
        if (builtin?.(id)) continue;
        let target;
        try {
          target = find(dir, id, file, dir + "\0" + id);
        } catch {
          continue;
        }
        if (target && !seen.has(target)) collect(target, read(target), names, seen);
      }
    }
    function commonNames(file, source) {
      const names = new Set(["default", "module.exports"]);
      collect(file, source, names, new Set());
      return names;
    }
    const esm = fs.esModules?.(fs, { format, maps, json, commonNames });

    function definition(file) {
      const directory = path.dirname(file);
      const source = read(file);
      const record = { directory, resolved: { __proto__: null }, written };
      if (file.endsWith(".json")) record.json = () => json(source);
      else {
        if (!esm && format(file) === "module") return missing("require of an ES module " + file);
        const factory = esm?.factory(file, source) ?? factories[source];
        if (!factory) return missing("the CommonJS source of " + file);
        record.compiled = factory;
      }
      return record;
    }

    // _findPath caches ordinary file and directory matches. Package maps
    // return before that cache write and require.resolve probes them again.
    function ordinary(directory, request, key) {
      const file = resolve(directory, request);
      if (file) paths.set(key, file);
      return file;
    }
    function findPackage(directory, request, key) {
      for (let dir = directory; ; dir = path.dirname(dir)) {
        if (path.basename(dir) !== "node_modules") {
          const modules = path.join(dir, "node_modules");
          const file = maps.lookup(modules, request) || ordinary(modules, request, key);
          if (file) return file;
        }
        if (dir === "/") return;
      }
    }
    function find(directory, request, parent, key, lookup) {
      if (/^(?:\/|\.{1,2}(?:\/|$))/.test(request)) return ordinary(directory, request, key);
      if (!maps || !request) return;
      if (request.startsWith("node:")) return lookup ? undefined : maps.missingBuiltin(request);
      return maps.local(parent, request) || findPackage(directory, request, key);
    }
    return { resolve: find, definition, esm };
  }

  function written(program, directory, request, lookup, parent) {
    if (request.includes("\0")) return;
    if (builtin?.(request, lookup)) return { builtin: request };
    resolver ??= createResolver(filesystem(program.requireBuiltin));
    const key = directory + "\0" + request;
    // A previous load still names its cached module even after the file
    // disappears. This shortcut never answers require.resolve.
    const loaded = lookup ? undefined : loads.get(key);
    if (loaded) {
      if (program.cache[loaded] !== undefined) return { file: loaded };
      loads.delete(key);
    }
    let file = paths.get(key);
    if (!file) {
      file = resolver.resolve(directory, request, parent, key, lookup);
      if (!file) return builtin ? { invalid: true } : undefined;
    }
    if (lookup || program.cache[file] !== undefined || program.files[file]) return { file };
    // Only the request that starts a CommonJS load populates Node's
    // relative resolve cache. An ES import can already own this filename.
    const definition = resolver.definition(file);
    if (!paths.has(key)) loads.set(key, file);
    return { file, definition };
  }
  written.importFrom = function (program, file, require) {
    resolver ??= createResolver(filesystem(program.requireBuiltin));
    return resolver.esm.importFrom(file, require);
  };
  return written;
};
