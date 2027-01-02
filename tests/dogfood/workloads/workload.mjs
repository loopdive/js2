// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#11072) What the speed test of an npm package times: work that people install the package for, on inputs of a
// realistic size. Node and the compiled driver run the same function.
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** The name that the driver gives the function of a workload. */
const START = "__npmCompatStart";

/** `"default"`, `"*"` or the names that the driver imports from the package. */
function importsOf(names, parts) {
  const named = Array.isArray(names);
  const importClause = names === "default" ? "api" : named ? `{ ${names.join(", ")} }` : "* as api";
  const entries = Object.entries(parts).map(([name, from]) => {
    const [specifier, exported] = from.split("#");
    return { name, specifier, exported };
  });
  const members = [...(named ? names : []), ...entries.map(({ name }) => name)];
  return { importClause, parts: entries, api: named ? `{ ${members.join(", ")} }` : "api" };
}

/**
 * One workload. `start(api)` prepares what a program prepares once, such as a schema, and answers the function that is
 * timed: a text in, a finite number out that depends on the result. With `isAsync` it answers a promise of the
 * number. It keeps nothing between two calls.
 *
 * @param {string} sampleOp what is timed, for the reader of the page
 * @param {readonly string[]} samples the texts that the calls take in turn. The program learns the first one at run time
 * @param {(api: any) => (text: string) => number | Promise<number>} start uses nothing outside of itself: the driver holds its source
 * @param {{ names?: "default" | "*" | readonly string[], parts?: Record<string, string>, importPath?: string, isAsync?: boolean, unsupported?: string }} [options]
 *   `parts`: what more the function gets, each as `specifier#export` with a file of the installation or another
 *   package. They need `names` in a list. `unsupported`: why js2 can't run the package, which
 *   the report gives in place of a figure. Other options go into the spec as they are.
 */
export function workload(sampleOp, samples, start, { names = "default", parts = {}, ...options } = {}) {
  const imports = importsOf(names, parts);
  const source = start.toString();
  let started, timed;
  return Object.freeze({
    importPath: ".",
    ...options,
    ...imports,
    sampleOp,
    samples,
    // The chart must not continue the series of another workload.
    workloadId: createHash("sha256")
      .update(JSON.stringify([source, samples, imports.parts]))
      .digest("hex")
      .slice(0, 12),
    staticInput: samples[0],
    dynamicInput: (_, seed, index) => samples[(seed + index) % samples.length],
    dynamicSource: `__npmCompatInputs[(seed + index) % ${samples.length}]`,
    helperSource: `const __npmCompatInputs = ${JSON.stringify(samples)};
const ${START} = (${source})(${imports.api});`,
    operation: `${START}(input)`,
    nativeOperation(namespace, text) {
      if (namespace !== started) {
        timed = start(names === "default" ? (namespace.default ?? namespace) : namespace);
        started = namespace;
      }
      return timed(text);
    },
  });
}

/** Three inputs of the same kind and size: `make(0)` to `make(2)`. */
export const variants = (make) => Object.freeze([0, 1, 2].map(make));

/** What the workload of a spec gets in Node: the package, and its `parts` from where the driver imports them. */
export async function packageNamespace({ driverRoot, url }, parts = []) {
  const namespace = { ...(await import(url)) };
  const resolve = createRequire(join(driverRoot, "driver.js")).resolve;
  for (const { name, specifier, exported } of parts) {
    namespace[name] = (await import(pathToFileURL(resolve(specifier)).href))[exported];
  }
  return namespace;
}
