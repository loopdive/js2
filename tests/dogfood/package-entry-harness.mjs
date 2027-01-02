import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

import { NPM_COMPAT_PERF_SPECS } from "./npm-compat-perf-specs.mjs";
import { STANDALONE_COMPILE_OVERRIDES } from "./upstream-standalone-lane.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const COMPILE_PROJECT_PROBE = fileURLToPath(new URL("../helpers/compile-project-probe.ts", import.meta.url));
const PROBE_MARKER = "__JS2_COMPILE_PROJECT_PROBE__";

function parseProbe(stdout) {
  const markerIndex = stdout.lastIndexOf(PROBE_MARKER);
  if (markerIndex < 0) return null;
  const payload = stdout.slice(markerIndex + PROBE_MARKER.length).split(/\r?\n/, 1)[0];
  return JSON.parse(payload);
}

// TS8xxx "X can only be used in TypeScript files" is non-fatal under allowJs
// (the JS-host graph's timer shim prepends typed declarations to `.js` files
// and TypeScript reports them); never name it as the reason a compile failed.
const JS_GRAMMAR_NOISE_RE = /can only be used in TypeScript files\.?$/;

export function isJsGrammarNoiseDiagnostic(message) {
  return typeof message === "string" && JS_GRAMMAR_NOISE_RE.test(message);
}

function blockingError(errors) {
  return errors.find((error) => !isJsGrammarNoiseDiagnostic(error?.message)) ?? errors[0];
}

/**
 * One-line reason a package-entry report did not yield a runnable module.
 *
 * `report` is this harness's own output, whose shape is `compile.{success,
 * timedOut, timeoutMs, errors[], categories}` + `validation.firstError`. Every
 * returned string says which gate failed, so a perf lane blocked by it
 * (scripts/generate-npm-compat-report.mjs) never shows a generic placeholder
 * such as the former "package entry did not produce a runnable Wasm module".
 */
export function packageEntryBlockReason(report) {
  const compile = report?.compile ?? {};
  const gate = "package-entry";
  if (compile.success === false) {
    if (compile.timedOut) {
      return `${gate} compile exceeded the ${compile.timeoutMs ?? "?"}ms harness budget (compile-budget; lane not attempted)`;
    }
    const messages = (compile.errors ?? []).map((error) => error?.message).filter((m) => typeof m === "string");
    const blocker = messages.find((message) => !isJsGrammarNoiseDiagnostic(message)) ?? messages[0];
    const reason = compile.error ?? blocker ?? report?.validation?.firstError;
    if (reason) return `${gate} compile failed: ${reason}`;
    return `${gate} compile failed without a diagnostic (errorCount ${compile.errorCount ?? 0})`;
  }
  const invalid = report?.validation?.error ?? report?.validation?.firstError;
  if (report?.validation?.validates === false && invalid) return `${gate} binary is invalid: ${invalid}`;
  return `${gate} report is not runnable (compile.success=${String(compile.success)}, validates=${String(report?.validation?.validates)})`;
}

function diagnosticCategories(errors, timedOut, timeoutMs) {
  if (timedOut) {
    return { "compile-budget": { count: 1, sample: `compileProject exceeded the ${timeoutMs}ms budget` } };
  }
  if (errors.length === 0) return {};
  return { "compiler-diagnostic": { count: errors.length, sample: blockingError(errors).message } };
}

// The entry probe validates the binary and reports diagnostics. It never uses the WAT or
// per-instruction performance report. Avoid building those alongside a large package (#9980).
export const PACKAGE_ENTRY_COMPILE_OPTIONS = Object.freeze({
  allowJs: true,
  skipSemanticDiagnostics: true,
  ...STANDALONE_COMPILE_OVERRIDES,
  emitWat: false,
  performanceReport: false,
});

/**
 * Use the same isolated storage for entry, workload and performance probes. `prefer` is the catalog entry's: a package
 * that is too large for the optimizers in the time of a CI job asks for a `quick-build` (#10926).
 */
export function packageEntryCompileOptions(name, privateFs = true, prefer = undefined) {
  const options = prefer ? { ...PACKAGE_ENTRY_COMPILE_OPTIONS, prefer } : PACKAGE_ENTRY_COMPILE_OPTIONS;
  return NPM_COMPAT_PERF_SPECS[name]?.privateFs === true
    ? { ...options, privateFs, platform: NPM_COMPAT_PERF_SPECS[name].platform }
    : options;
}

/** `hostBridge: "off"` leaves out the exports that JavaScript would call with objects. The suites import them. */
const NOT_EXPORTED = /^js2 does not export /;

// TypeScript needs 11 GB, and webpack's graph is deeper than the usual stack.
export const PACKAGE_ENTRY_LIMITS = Object.freeze({
  timeoutMs: 900_000,
  nodeArgs: Object.freeze(["--max-old-space-size=12288", "--stack-size=4000"]),
});

/**
 * (#10484) V8 collects garbage only as the heap nears its limit, and the compiler keeps up to 4 GB outside of that heap:
 * for the largest package that is more than a CI runner of 16 GB has. This holds garbage at 15% of what is alive, and
 * the compile takes about a sixth longer.
 */
const TIGHT_HEAP = "--heap-growing-percent=15";
/** (#10926) What lies outside that heap goes back to the system at once: for jsdom 13 GB in all instead of more. */
const TIGHT_MALLOC = { MALLOC_ARENA_MAX: "2", MALLOC_MMAP_THRESHOLD_: "131072", MALLOC_TRIM_THRESHOLD_: "131072" };

/** The limits of a package, whose catalog entry may ask for more time or for a tight heap. */
export function packageEntryLimits({ timeoutMs = PACKAGE_ENTRY_LIMITS.timeoutMs, tightHeap = false } = {}) {
  const { nodeArgs } = PACKAGE_ENTRY_LIMITS;
  return tightHeap ? { timeoutMs, nodeArgs: [...nodeArgs, TIGHT_HEAP], env: TIGHT_MALLOC } : { timeoutMs, nodeArgs };
}

export function createPackageEntryHarness({ name, setup, issue = null, limits = PACKAGE_ENTRY_LIMITS, prefer }) {
  const { timeoutMs, nodeArgs, env } = limits;
  return async function runHarness({ quiet = false } = {}) {
    const log = quiet ? () => {} : (...values) => console.log(...values);
    const { entryModulePath, entryExists = true, version, pin, privateFs } = setup();
    const started = performance.now();
    log(`[dogfood] ${name}@${version} — compileProject(${pin.entryModule}) with ${timeoutMs}ms budget`);

    const child = entryExists
      ? spawnSync(
          process.execPath,
          [
            ...nodeArgs,
            "--import",
            "tsx",
            COMPILE_PROJECT_PROBE,
            entryModulePath,
            JSON.stringify(packageEntryCompileOptions(name, privateFs, prefer)),
          ],
          {
            cwd: join(HERE, "../.."),
            env: { ...process.env, ...env },
            encoding: "utf-8",
            maxBuffer: 64 * 1024 * 1024,
            timeout: timeoutMs,
            killSignal: "SIGTERM",
          },
        )
      : null;
    const durationMs = Math.round(performance.now() - started);
    const timedOut = child?.error?.code === "ETIMEDOUT";
    const probe = !child || timedOut ? null : parseProbe(child.stdout ?? "");
    const processError = !entryExists
      ? `published tarball does not contain its declared entry ${pin.entryModule}`
      : !timedOut && !probe
        ? (child.error?.message ??
          child.stderr?.trim() ??
          `compile probe exited ${child.status ?? "without a status"}${child.signal ? ` (${child.signal})` : ""}`)
        : null;
    const errors = (probe?.errors ?? (processError ? [{ message: processError }] : [])).filter(
      ({ message }) => !NOT_EXPORTED.test(message),
    );
    const compileSuccess = probe?.success === true;
    const validates = compileSuccess && probe.valid === true;
    const blockedReason = timedOut
      ? `compileProject exceeded the ${timeoutMs}ms budget`
      : processError
        ? `compile probe failed: ${processError}`
        : !compileSuccess
          ? (blockingError(errors)?.message ?? "compile did not emit a binary")
          : !validates
            ? (probe.validationError ?? "emitted binary failed WebAssembly validation")
            : "runtime differential harness not implemented";

    const report = {
      issue,
      generatedAt: new Date().toISOString(),
      [name]: { version, source: pin.tarball, entryModule: pin.entryModule },
      compile: {
        success: compileSuccess,
        durationMs,
        timedOut,
        timeoutMs,
        errorCount: errors.length,
        binaryBytes: probe?.binaryByteLength ?? 0,
        categories: diagnosticCategories(errors, timedOut, timeoutMs),
        ...(errors.length > 0 ? { errors } : {}),
      },
      validation: {
        validates,
        firstError: validates ? null : blockedReason,
      },
      diff: {
        runnable: false,
        skippedReason: blockedReason,
      },
      // (#4127) This harness compiles and validates; it never RUNS the package,
      // so it has no correctness evidence. Say so explicitly on the report
      // rather than leaving the axis absent — an absent field reads as "fine",
      // and a package that emits a valid module while computing the wrong
      // answer is exactly what this axis exists to surface.
      correctness: {
        status: "unverified",
        reason:
          compileSuccess && validates
            ? "no differential workload — compile/validation only; correctness is unknown"
            : "package does not compile, so no workload could run",
      },
      summary: {
        headline: !compileSuccess
          ? timedOut
            ? "compile exceeded the bounded harness budget"
            : "compile reported failure"
          : validates
            ? "compiled + valid; runtime differential proof not implemented"
            : "compiled, but binary invalid",
        compileMs: durationMs,
        compileSuccess,
        binaryValidates: validates,
        runtimeDiff: { skipped: true, reason: blockedReason },
      },
    };

    const reportPath = join(HERE, "report", `${name}-surface.json`);
    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
    log(`\n[dogfood] === ${name} surface report ===`);
    log(JSON.stringify(report.summary, null, 2));
    log(`[dogfood] full report → ${reportPath}`);
    return report;
  };
}

export function runPackageEntryHarnessCli(runHarness) {
  const jsonOnly = process.argv.includes("--json");
  runHarness({ quiet: jsonOnly })
    .then((report) => {
      if (jsonOnly) process.stdout.write(`${JSON.stringify(report)}\n`);
    })
    .catch((error) => {
      if (jsonOnly) {
        process.stdout.write(`${JSON.stringify({ fatal: error instanceof Error ? error.message : String(error) })}\n`);
      } else {
        console.error(error);
      }
      process.exitCode = 1;
    });
}
