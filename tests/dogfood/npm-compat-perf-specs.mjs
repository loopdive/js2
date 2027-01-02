/**
 * Performance workloads for the npm compatibility report.
 *
 * Every package uses the same shape of workload: an operation that
 * consumes a string and produces a number, or a promise of one.  Keeping the operation numeric
 * makes the Wasm lanes and native Node directly comparable and avoids timing
 * result marshalling as part of the package workload.
 */

import { popularSpecs } from "./popular/operations.mjs";
import { catalogSpecs } from "./workloads/catalog.mjs";

export const NPM_COMPAT_PERF_SPECS = Object.freeze({
  ...popularSpecs,
  ...catalogSpecs,
});

export const NPM_COMPAT_PERF_PACKAGE_NAMES = Object.freeze(Object.keys(NPM_COMPAT_PERF_SPECS));

export function getNpmCompatPerfSpec(packageName) {
  const spec = NPM_COMPAT_PERF_SPECS[packageName];
  if (!spec) throw new Error(`No npm compatibility performance spec for ${packageName}`);
  return spec;
}

/** The export of a standalone perf driver that runs a batch; the typed entry re-declares it with number parameters (#8054). */
export const NPM_COMPAT_PERF_BENCHMARK_EXPORT = "__npmCompatStandaloneBenchmark";

/** What the last batch of an `isAsync` workload came to, once its promise jobs ran: NaN before, and its error thrown. */
export const NPM_COMPAT_PERF_RESULT_EXPORT = "__npmCompatStandaloneResult";

/** The benchmark export's parameters per lane: `(iterations)`, or `(iterations, seed)` with a post-compile seed. */
export const NPM_COMPAT_PERF_LANE_ARITY = Object.freeze({ "standalone-static": 1, "standalone-dynamic": 2 });

/** The default or namespace binding a spec's driver imports (`__pkg`, `__pkgNs`); null for named imports. */
function driverImportBinding(spec) {
  return /^(?:\*\s+as\s+)?([A-Za-z_$][\w$]*)$/.exec(spec.importClause.trim())?.[1] ?? null;
}

/**
 * A lane refusal the driver's own shape causes, labelled `driver: …` so it does not blame the package: inside the
 * benchmark function the Prepared path does not yet see the driver's default or namespace import binding (#8093).
 */
export function labelDriverShapeRefusal(spec, diagnostic) {
  const binding = driverImportBinding(spec);
  return binding && diagnostic.includes(`identifier "${binding}" is not in scope`)
    ? `driver: ${diagnostic}`
    : diagnostic;
}

// A module can retain process.env at import. Change just the fixture keys, in place,
// for the single-package lane and restore absent as well as present variables.
export async function withProbeEnvironment(spec, run) {
  if (!spec.environment) return run();
  const set = (name, value) => {
    if (value === null || value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  const saved = new Map();
  try {
    for (const [name, value] of Object.entries(spec.environment)) {
      saved.set(name, process.env[name]);
      set(name, value);
    }
    return await run();
  } finally {
    for (const [name, value] of saved) set(name, value);
  }
}

function driverEnvironment(spec) {
  if (!spec.environment) return "";
  return Object.entries(spec.environment)
    .map(([name, value]) => {
      const key = "process.env[" + JSON.stringify(name) + "]";
      return (value === null ? "delete " + key + ";" : key + " = " + JSON.stringify(value) + ";") + "\n";
    })
    .join("");
}

/** Guest files have text only, so the driver itself makes those that need the right to be executed. */
function driverExecutables(paths = []) {
  if (!paths.length) return [];
  return [
    'import { mkdirSync, writeFileSync } from "node:fs";',
    ...paths.flatMap((path) => [
      `mkdirSync(${JSON.stringify(path.slice(0, path.lastIndexOf("/")))}, { recursive: true });`,
      `writeFileSync(${JSON.stringify(path)}, "", { mode: 0o755 });`,
    ]),
  ];
}

/** The timed batch. A workload that answers promises runs its calls one after the other, and is read by a second export. */
function driverBatch(spec, params, input) {
  const loop = (operation) => `
  let checksum = 0;
  for (let index = 0; index < iterations; index += 1) {
    const input = ${input};
    checksum += Number(${operation});
  }
  return checksum;
}
`;
  if (!spec.isAsync) return `export function ${NPM_COMPAT_PERF_BENCHMARK_EXPORT}(${params}) {${loop(spec.operation)}`;
  return `let settled = NaN;
let failure;
async function batch(${params}) {${loop(`await ${spec.operation}`)}
export function ${NPM_COMPAT_PERF_BENCHMARK_EXPORT}(${params}) {
  settled = NaN;
  failure = undefined;
  batch(${params}).then(
    (checksum) => {
      settled = checksum;
    },
    (error) => {
      failure = { error };
    },
  );
  return 0;
}
export function ${NPM_COMPAT_PERF_RESULT_EXPORT}() {
  if (failure) throw failure.error;
  return settled;
}
`;
}

/**
 * The batch of a compiled driver or of one in Node, as one function that answers its checksum. It runs the promise jobs
 * of a module itself, as they are a part of the work.
 */
export function batchOf(exports) {
  const batch = exports[NPM_COMPAT_PERF_BENCHMARK_EXPORT];
  const settle = exports[NPM_COMPAT_PERF_RESULT_EXPORT];
  if (!settle) return batch;
  return (...args) => {
    batch(...args);
    return settle();
  };
}

/**
 * The JS driver one standalone lane compiles on the Prepared path. What the workload prepares once is top-level code,
 * so that no batch times it, as in Node (#11072). The accumulated value is a `Number(...)` because a dynamic `+=`
 * right-hand side has no numeric carrier. A refusal of the driver's own import binding is labelled by
 * `labelDriverShapeRefusal` (#8054).
 */
export function buildNpmCompatPerfDriver(spec, packageSpecifier, lane) {
  const arity = NPM_COMPAT_PERF_LANE_ARITY[lane];
  if (!arity) throw new Error(`No npm compatibility performance driver for lane ${lane}`);
  const params = arity === 2 ? "iterations, seed" : "iterations";
  const input = arity === 2 ? spec.dynamicSource : "__npmCompatStaticInput";
  const head = [
    `import ${spec.importClause} from ${JSON.stringify(packageSpecifier)};`,
    ...(spec.parts ?? []).map(
      ({ name, specifier, exported }) => `import { ${exported} as ${name} } from ${JSON.stringify(specifier)};`,
    ),
    ...(spec.environment ? ['import process from "node:process";'] : []),
    ...driverExecutables(spec.guestExecutables),
  ];
  return `${head.join("\n")}

${driverEnvironment(spec)}const __npmCompatStaticInput = ${JSON.stringify(spec.staticInput)};
${spec.helperSource ?? ""}
${driverBatch(spec, params, input)}`;
}
