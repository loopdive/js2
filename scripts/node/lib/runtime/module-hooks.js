// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// The hook chain belongs to the guest. The default steps may only select
// modules and source texts that the compiler has already linked.
module.exports = function moduleHooks(runtime, hooks) {
  // Check only require functions made for a program that can register
  // hooks. A prepared require must never bypass an active hook silently.
  runtime.installHooks(hooks.registerHooks, (require) => {
    const guarded = Object.assign((name) => {
      rejectUnsupported(name);
      return require(name);
    }, require);
    guarded.resolve = Object.assign((name, options) => {
      if (hooks.resolveHooks.length) return runtime.missing(name);
      return require.resolve(name, options);
    }, require.resolve);
    return guarded;
  });
  const { URL } = runtime.builtin("url");
  const { isBuiltin } = runtime.builtin("module");
  const conditions = Object.freeze(["node", "import", "module-sync", "node-addons"]);
  function defaultResolve(name, context) {
    if (isBuiltin(name)) return { url: name.startsWith("node:") ? name : "node:" + name, format: "builtin" };
    if (name.startsWith("./") || name.startsWith("../") || name.startsWith("/") || URL.canParse(name))
      return { url: new URL(name, context.parentURL).href };
    return runtime.missing(name);
  }
  function resolveSync(parentURL, request) {
    return hooks.resolveWithHooks(request.specifier, parentURL, { __proto__: null }, conditions, defaultResolve);
  }
  const loaded = new Set();
  function checkLoad(edge, target, attributes) {
    const { url, format, expected, source } = edge;
    const fallback = format === "text" ? undefined : format;
    if (!hooks.loadHooks.length) {
      if ((target.format ?? fallback) !== expected) runtime.missing(url);
      return;
    }
    const { Buffer } = runtime.builtin("buffer");
    const load = (address, context) => {
      const selected = context.format ?? fallback;
      if (address !== url || selected !== expected || source === undefined) return runtime.missing(address);
      return {
        __proto__: null,
        format: selected,
        responseURL: url,
        source: source === null ? null : Buffer.from(source),
      };
    };
    const result = hooks.loadWithHooks(url, target.format, attributes, conditions, load, hooks.validateLoadStrict);
    const value = result.source;
    const text = value === null || typeof value === "string" ? value : Buffer.from(value).toString();
    if (result.format !== expected || text !== source) runtime.missing(url);
  }
  function prepare(edges) {
    const pending = new Set();
    for (let i = 0; i < edges.length; i++) {
      const edge = edges[i];
      const { specifier, parentURL, url, type, format } = edge;
      const attrs = { __proto__: null };
      if (type !== "javascript") attrs.type = type;
      const resolve = (name, context) => {
        if (name !== specifier || context.parentURL !== parentURL) return defaultResolve(name, context);
        return { url, format: format === "text" || url.startsWith("data:") ? undefined : format };
      };
      const target = hooks.resolveWithHooks(specifier, parentURL, attrs, conditions, resolve);
      const attributes = target.importAttributes ?? attrs;
      if (
        target.url !== url ||
        (attributes.type ?? "javascript") !== type ||
        Object.keys(attributes).some((key) => key !== "type")
      )
        return runtime.missing(specifier);
      const key = type + ":" + url;
      if (loaded.has(key) || pending.has(key)) {
        // A cache hit skips the static dependencies of this request.
        i = edge.last;
        continue;
      }
      checkLoad(edge, target, attributes);
      pending.add(key);
    }
    // A throwing hook must not mark the rest of the graph as loaded.
    for (const key of pending) loaded.add(key);
  }
  function rejectUnsupported(name) {
    if (hooks.loadHooks.length || hooks.resolveHooks.length) runtime.missing(name);
  }
  return { resolveSync, prepare, rejectUnsupported };
};
