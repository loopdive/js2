/**
 * Performance workloads for the npm compatibility report.
 *
 * Every package uses the same shape of workload: a synchronous operation that
 * consumes a string and produces a number.  Keeping the operation numeric
 * makes the Wasm lanes and native Node directly comparable and avoids timing
 * result marshalling as part of the package workload.
 */

import { popularSpecs, privateNodeSpec } from "./popular/operations.mjs";
import { catalogSpecs } from "./workloads/catalog.mjs";

const valueOf = (namespace) => namespace?.default ?? namespace;

const dynamicComment = (staticInput, seed, index) =>
  `${staticInput}\n/* npm-compat-runtime:${seed % 7}:${index % 11} */`;

const DEFAULT_DYNAMIC_SOURCE =
  '__npmCompatStaticInput + "\\n/* npm-compat-runtime:" + (seed % 7) + ":" + (index % 11) + " */"';

const SPEC = (spec) => Object.freeze(spec);

export const NPM_COMPAT_PERF_SPECS = Object.freeze({
  ...popularSpecs,
  ...catalogSpecs,
  // (#11072) The work of these four packages answers a promise, which a timed batch does not await yet.
  prettier: SPEC({
    sampleOp: "prettier.version.length + source.length",
    importPath: "package/standalone.mjs",
    staticInput: "const answer=42",
    dynamicInput: dynamicComment,
    dynamicSource: DEFAULT_DYNAMIC_SOURCE,
    importClause: "{ version }",
    operation: '(String(version ?? "").length + input.length)',
    nativeOperation: (namespace, input) => String(namespace.version ?? "").length + input.length,
  }),
  jest: SPEC({
    sampleOp: "typeof jest.run + source.length",
    importPath: "package/build/index.mjs",
    staticInput: "test",
    dynamicInput: (staticInput, seed) => `${staticInput}-${seed % 7}`,
    dynamicSource: '__npmCompatStaticInput + "-" + (seed % 7)',
    importClause: "* as __pkgNs",
    operation: '((typeof __pkgNs.run === "function" ? 1 : 0) + input.length)',
    nativeOperation: (namespace, input) => (typeof namespace.run === "function" ? 1 : 0) + input.length,
  }),
  stylelint: privateNodeSpec({
    sampleOp: "typeof stylelint.lint + source.length",
    importPath: "package/lib/index.mjs",
    staticInput: "a { color: red; }",
    dynamicInput: dynamicComment,
    dynamicSource: DEFAULT_DYNAMIC_SOURCE,
    importClause: "__pkg",
    operation: '(typeof __pkg.lint === "function" ? 1 : 0) + input.length',
    nativeOperation: (namespace, input) => (typeof valueOf(namespace).lint === "function" ? 1 : 0) + input.length,
  }),
  tailwindcss: SPEC({
    sampleOp: "exportCount + source.length",
    importPath: "package/dist/lib.mjs",
    staticInput: "text-red-500",
    dynamicInput: dynamicComment,
    dynamicSource: DEFAULT_DYNAMIC_SOURCE,
    importClause: "* as __pkgNs",
    operation: "Object.keys(__pkgNs).length + input.length",
    nativeOperation: (namespace, input) => Object.keys(namespace).length + input.length,
  }),
});

export const NPM_COMPAT_PERF_PACKAGE_NAMES = Object.freeze(Object.keys(NPM_COMPAT_PERF_SPECS));

export function getNpmCompatPerfSpec(packageName) {
  const spec = NPM_COMPAT_PERF_SPECS[packageName];
  if (!spec) throw new Error(`No npm compatibility performance spec for ${packageName}`);
  return spec;
}

/** The one export a standalone perf driver has; the typed entry re-declares it with number parameters (#8054). */
export const NPM_COMPAT_PERF_BENCHMARK_EXPORT = "__npmCompatStandaloneBenchmark";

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
      return "\n  " + (value === null ? "delete " + key + ";" : key + " = " + JSON.stringify(value) + ";");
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

/**
 * The JS driver one standalone lane compiles on the Prepared path. Everything it keeps lives inside the exported
 * function: the Prepared path refuses top-level driver state ("module binding … has no exact typed storage"), and the
 * accumulated value is a `Number(...)` because a dynamic `+=` right-hand side has no numeric carrier. The operation
 * calls the imported bindings directly: inside a function the Prepared path does not yet see a namespace or default
 * import binding, or an object built from named ones ("identifier … is not in scope"), so a spec that needs one
 * records that refusal, labelled by `labelDriverShapeRefusal` (#8054).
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

export function ${NPM_COMPAT_PERF_BENCHMARK_EXPORT}(${params}) {${driverEnvironment(spec)}
  const __npmCompatStaticInput = ${JSON.stringify(spec.staticInput)};
  ${spec.helperSource?.trim() ?? ""}
  let checksum = 0;
  for (let index = 0; index < iterations; index += 1) {
    const input = ${input};
    checksum += Number(${spec.operation});
  }
  return checksum;
}
`;
}
