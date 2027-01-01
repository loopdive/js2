// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// require(esm) enters through the CommonJS loader. Only direct requires
// get a CommonJS cache record. Imports share jobs by their resolved URL.
module.exports = function guestEsModules(
  templates,
  fs,
  urls,
  builtins,
  { format, maps, json, commonNames },
  { cache, executing, traceImport },
  linkExports,
  embedded,
) {
  const { pathToFileURL, fileURLToPath } = urls;
  const jobs = new Map();

  function namespace(readers) {
    const value = Object.create(null);
    for (const name of Object.keys(readers).sort())
      Object.defineProperty(value, name, { enumerable: true, get: readers[name] });
    Object.defineProperty(value, Symbol.toStringTag, { value: "Module" });
    return Object.preventExtensions(value);
  }

  // Like Node's JSON translator, share plain file URLs with require.cache.
  // Search and fragment variants have their own URL identity.
  function jsonJob(key, file, pending, body) {
    const shared = file !== undefined && !key.includes("?") && !key.includes("#");
    const cached = shared && cache[file];
    const value = cached?.loaded ? cached.exports : json(body ?? fs.read(file));
    if (shared && !cached?.loaded) cache[file] = { exports: value, loaded: true };
    const job = { type: "json", names: ["default"], namespace: namespace({ default: () => value }) };
    pending.set(key, job);
    return job;
  }

  function cycle(operation, parent, explain = false) {
    let message = "Cannot " + operation + " in a cycle.";
    if (parent) message += " (from " + parent + ")";
    if (explain)
      message +=
        " A cycle involving require(esm) is not allowed to maintain invariants mandated by the ECMAScript specification. Try making at least part of the dependency in the graph lazily loaded.";
    throw maps.ERR_REQUIRE_CYCLE_MODULE(message);
  }

  function dataJob(key, type, pending) {
    const entry = embedded[key.split("#", 1)[0]];
    if (entry?.invalid || !key.includes(",")) throw maps.ERR_INVALID_URL(key);
    if (!type) maps.throwUnknownModuleFormat(key, type);
    if (!entry) return fs.missing("the embedded ES module " + key);
    if (entry.syntaxError) throw new SyntaxError("Invalid embedded ES module");
    if (type === "json") return jsonJob(key, undefined, pending, entry.json);
    return link(key, undefined, entry, pending);
  }

  function builtinJob(key, pending) {
    const load = builtins[key];
    if (!load) return maps.missingBuiltin(key);
    const value = load();
    const names = new Set(Object.keys(value));
    names.add("default");
    const job = { names, namespace: externalNamespace(value, names, false) };
    pending.set(key, job);
    return job;
  }

  function dependency(request, parent, pending, entries) {
    const attributes = Object.create(null);
    if (entries) for (const [name, value] of entries) attributes[name] = value;
    const url = maps.resolveImport(request, parent, attributes);
    const key = url.href;
    // Node looks up the URL and requested type before validating a new job.
    // Other attributes are not part of the load-cache key.
    const known = jobs.get(key) || pending.get(key);
    if (known && (known.type ?? "javascript") === (attributes.type ?? "javascript")) {
      // A link to an earlier member of this pending graph is legal. A
      // new graph entered by require cannot import an evaluating job.
      if (pending.size && known.evaluating) cycle("import Module " + request, fileURLToPath(parent));
      return known;
    }
    const type = maps.importFormat(url);
    if (type === "json" || entries) maps.validateAttributes(key, type === undefined ? "module" : type, attributes);
    if (url.protocol === "data:") return dataJob(key, type, pending);
    if (type === "builtin") return builtinJob(key, pending);
    const file = fileURLToPath(url);
    if (type === "json") return jsonJob(key, file, pending);
    const source = fs.read(file);
    const template = select(file, source, type);
    if (template) return link(key, file, template, pending);
    if (executing.get(cache[file]) === null) cycle("import CommonJS Module " + request, fileURLToPath(parent));
    const job = { external: file, names: commonNames(file, source) };
    pending.set(key, job);
    return job;
  }

  function externalNamespace(value, names, common) {
    const readers = Object.create(null);
    const constant = (value) => () => value;
    for (const name of names) {
      if (name === "default" || (common && name === "module.exports")) readers[name] = constant(value);
      else {
        // Node snapshots only own, lexically identified CommonJS exports.
        let item;
        try {
          if (value != null && Object.hasOwn(value, name)) item = value[name];
        } catch {}
        readers[name] = constant(item);
      }
    }
    return namespace(readers);
  }

  // A previously imported graph is still asynchronous after it settles.
  function checkSync(job, seen, module) {
    if (!job.template || seen.has(job)) return;
    if (job.template.async) throw maps.ERR_REQUIRE_ASYNC_MODULE(module.filename, module.parent);
    seen.add(job);
    for (const child of job.children) checkSync(child, seen, module);
  }
  function link(key, file, template, pending) {
    const meta = {
      __proto__: null,
      main: false,
      resolve: maps.metaResolve(key),
      url: key,
    };
    if (file !== undefined) {
      meta.filename = file;
      meta.dirname = fs.path.dirname(file);
    }
    const job = { template, meta, children: [] };
    pending.set(key, job);
    for (const [request, , attributes] of template.requests)
      job.children.push(dependency(request, key, pending, attributes));
    return job;
  }

  function evaluate(job, require) {
    if (job.failed) throw job.error;
    if (job.namespace) return job.completion;
    // Install live getters before descending so an import cycle can
    // reference hoisted exports. A thrown evaluation is cached as well.
    function publish(readers) {
      const forward = (origin) => () => origin.owner.namespace[origin.name];
      for (const [name, origin] of job.visible) if (!job.own.has(name)) readers[name] = forward(origin);
      job.readers = readers;
      job.namespace = namespace(readers);
      const waits = [];
      for (const child of job.children) {
        const completion = evaluate(child, require);
        if (completion) waits.push(completion);
      }
      if (waits.length) job.wait = Promise.all(waits);
      return job.wait;
    }
    job.evaluating = true;
    try {
      if (job.external) {
        job.namespace = externalNamespace(require(job.external), job.names, true);
        return;
      }
      job.importFrom = importer(job.meta.url, require);
      const run = job.template.run;
      const result = run(job, publish);
      if (!job.template.pause) return (job.completion = result);
      const wait = result.next().value;
      if (wait)
        return (job.completion = wait.then(() => {
          result.next();
        }));
      result.next();
    } catch (error) {
      job.failed = true;
      job.error = error;
      throw error;
    } finally {
      job.evaluating = false;
    }
  }

  function select(file, source, type) {
    if (type === "commonjs") return;
    if (type !== undefined && type !== "module") return fs.missing("the module format of " + file);
    const template = templates[source];
    if (template && (type === "module" || template.syntax)) return template;
    if (type === "module") return fs.missing("the ES module source of " + file);
  }

  function commit(pending) {
    if (!pending.size) return;
    linkExports(pending);
    for (const [url, entry] of pending) jobs.set(url, entry);
  }

  // Node's ModuleJob links before import() returns, then traverses
  // dependencies asynchronously before instantiating the whole graph.
  // Concurrent roots can share a child, and the first traversal to finish
  // makes it available to require, even while the other root is pending.
  function ready(graph) {
    for (const job of graph) job.ready = true;
  }
  async function instantiate(root) {
    const graph = new Set();
    async function visit(job) {
      if (graph.has(job)) return;
      graph.add(job);
      return maps.SafePromiseAllReturnVoid(job.children ?? [], visit);
    }
    await visit(root);
    ready(graph);
  }

  function optionsEntries(options) {
    if (options === undefined) return;
    const object = (value) => value !== null && (typeof value === "object" || typeof value === "function");
    if (!object(options)) throw new TypeError("The second argument to import() must be an object");
    const attributes = options.with;
    if (attributes === undefined) return;
    if (!object(attributes)) throw new TypeError("The 'with' option must be an object");
    const entries = Object.entries(attributes);
    for (const [, value] of entries)
      if (typeof value !== "string") throw new TypeError("Import attribute value must be a string");
    return entries;
  }
  async function loadImport(specifier, parent, attributes, require) {
    const pending = new Map();
    const job = dependency(specifier, parent, pending, attributes);
    commit(pending);
    await job;
    if (!job.ready) await (job.instantiating ??= instantiate(job));
    const completion = evaluate(job, require);
    if (completion) await completion;
    return job.namespace;
  }

  function importer(parent, require) {
    return function (request, options) {
      // Conversion and attribute getters run before Node invokes the
      // loader. Their exceptions reject without a channel event.
      try {
        const specifier = `${request}`;
        const attributes = optionsEntries(options);
        if (!traceImport) return loadImport(specifier, parent, attributes, require);
        return traceImport(specifier, parent, () => loadImport(specifier, parent, attributes, require));
      } catch (error) {
        return Promise.reject(error);
      }
    };
  }
  function factory(file, source) {
    const template = select(file, source, format(file));
    if (!template) return;
    return function load(exports, require, module) {
      const key = pathToFileURL(file).href;
      const pending = new Map();
      const known = jobs.get(key);
      if (known && !known.ready) throw maps.ERR_REQUIRE_ESM_RACE_CONDITION(file, module.parent?.filename, false);
      const job = known || link(key, file, template, pending);
      const graph = new Set();
      checkSync(job, graph, module);
      const reject = (explain) => cycle("require() ES Module " + file, module.parent?.filename, explain);
      if (job.evaluating) reject(true);
      executing.set(module, reject);
      commit(pending);
      ready(graph);
      evaluate(job, require);
      const ns = job.namespace;
      if ("module.exports" in ns) module.exports = ns["module.exports"];
      else if ("default" in ns && !("__esModule" in ns))
        // The facade belongs to the CommonJS cache record. Eviction
        // recreates it without evaluating the shared ES job again.
        module.exports = namespace({ __proto__: null, ...job.readers, __esModule: () => true });
      else module.exports = ns;
    };
  }
  return { factory, importFrom: (file, require) => importer(pathToFileURL(file).href, require) };
};
