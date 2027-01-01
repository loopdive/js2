// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// The graph is known only after guest URL resolution. As in the static
// ResolveExport pass, compare bindings, never the values their getters read.
module.exports = function linkExports(pending) {
  function merge(a, b) {
    if (a === undefined) return b;
    if (b === undefined) return a;
    return a && b && a.owner === b.owner && a.local === b.local ? a : null;
  }

  // A named request must distinguish missing (undefined) from ambiguous
  // (null). An explicit export always takes precedence over star edges.
  function resolve(job, name, seen, request) {
    if (job.visible?.has(name)) return job.visible.get(name);
    let visited = seen.get(job);
    if (!visited) seen.set(job, (visited = new Set()));
    if (visited.has(name)) return;
    visited.add(name);
    const entry = job.own.get(name);
    if (entry) return entry.target ? resolve(entry.target, entry.imported, seen, entry.request) : entry;
    if (name === "default") return;
    let answer;
    for (const index of job.stars) {
      const via = job.template.requests[index][0];
      answer = merge(answer, resolve(job.children[index], name, seen, via));
      // Report the module at which the two paths diverged, even when
      // the original import reaches it through several barrels.
      if (answer === null)
        throw new SyntaxError(
          "The requested module '" + request + "' contains conflicting star exports for name '" + name + "'",
        );
    }
    return answer;
  }

  // V8 enumerates each child namespace without its conflicting names.
  // Never reuse a traversal that stopped on a back edge for another root.
  function visible(job, active) {
    if (job.visible) return job.visible;
    if (active.has(job)) {
      for (const ancestor of active) ancestor.cyclic = true;
      return;
    }
    active.add(job);
    const names = new Map();
    for (const [name, entry] of job.own)
      names.set(name, entry.target ? resolve(entry.target, entry.imported, new Map(), entry.request) : entry);
    for (const index of job.stars) {
      const provided = visible(job.children[index], active);
      if (!provided) continue;
      for (const [name, binding] of provided) {
        if (name !== "default" && !job.own.has(name) && binding) names.set(name, merge(names.get(name), binding));
      }
    }
    active.delete(job);
    // Shared acyclic leaves in a diamond need only one traversal.
    if (!job.cyclic) job.visible = names;
    return names;
  }

  // Allocate the direct entries of every job before following cycles.
  for (const job of pending.values()) {
    job.own = new Map();
    job.stars = job.template?.stars ?? [];
    if (job.template) {
      for (const [name, ref] of job.template.entries) {
        if (typeof ref === "string") job.own.set(name, { owner: job, local: ref, name });
        else if (ref.length === 1) job.own.set(name, { owner: job, local: ref[0], name });
        else
          job.own.set(name, {
            target: job.children[ref[0]],
            imported: ref[1],
            request: job.template.requests[ref[0]][0],
          });
      }
    } else for (const name of job.names) job.own.set(name, { owner: job, local: name, name });
  }
  for (const job of pending.values()) {
    if (!job.template) continue;
    let index = 0;
    for (const [request, names] of job.template.requests) {
      const child = job.children[index++];
      for (const name of names) {
        if (!resolve(child, name, new Map(), request))
          throw new SyntaxError(
            "The requested module '" + request + "' does not provide an export named '" + name + "'",
          );
      }
    }
  }
  for (const job of pending.values()) {
    job.visible = visible(job, new Set());
    for (const [name, binding] of job.visible) if (!binding) job.visible.delete(name);
  }
};
