import { performance } from "node:perf_hooks";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { emitWorkerResult, signalWorkerCompileComplete } from "./upstream-suite-worker-protocol.mjs";
import {
  STANDALONE_COMPILE_OVERRIDES,
  StandaloneHostImportError,
  initializeStandaloneProgram,
  instantiateStandaloneResult,
  runStandaloneUpstreamTests,
} from "./upstream-standalone-lane.mjs";
import { renderHarnessThrownText } from "../../scripts/lib/wasm-exn-render.mjs";

const [, , generatedPath, binaryPath, compileDuration] = process.argv;
/** Both run through the same boundary: a module for linear memory has the same exports and imports. */
const target = process.env.DOGFOOD_TARGET ?? "standalone";

const emit = emitWorkerResult;

function errorText(error, instance) {
  let text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  if (error && typeof error.getArg === "function" && instance?.exports) {
    for (const tagName of ["__exn_tag", "__tag"]) {
      const tag = instance.exports[tagName];
      if (!tag) continue;
      try {
        const payload = error.getArg(tag, 0);
        if (payload !== undefined && payload !== null) text += ` payload=${String(payload)}`;
      } catch {
        // The exception may belong to a host tag rather than the module tag.
      }
    }
  }
  if (error?.stack && !text.includes(error.stack)) text += `\n${error.stack}`;
  return text;
}

/** The document of a suite that asks for a page with DOGFOOD_PAGE, as the native oracle has it. */
async function suitePage() {
  if (process.env.DOGFOOD_PAGE !== "1") return undefined;
  const { createTestPage } = await import("./react-test-environment.mjs");
  return createTestPage().window.document;
}

/**
 * (#7013) Instantiate a standalone binary with the suites' embedder and run its tests
 * through the numeric boundary. A retained host import is a compile-tier
 * finding (`hostImports`), never papered over with stub imports.
 */
async function runStandaloneLane(binary, durationMs) {
  const compile = {
    success: true,
    validates: true,
    durationMs,
    binaryBytes: binary.length,
    errors: [],
    target,
  };
  let program;
  try {
    program = await instantiateStandaloneResult({ binary }, await suitePage());
  } catch (error) {
    if (error instanceof StandaloneHostImportError) {
      emit({
        compile: { ...compile, hostImports: error.imports },
        wasm: { fatal: `host-import: ${error.message}`, count: 0, statuses: [] },
      });
    } else {
      emit({ compile, wasm: { fatal: `instantiate: ${errorText(error)}`, count: 0, statuses: [] } });
    }
    return;
  }
  const { instance } = program;
  let unhandledRejections;
  try {
    unhandledRejections = await initializeStandaloneProgram(program);
  } catch (error) {
    emit({
      compile,
      wasm: { fatal: `module init: ${renderHarnessThrownText(error, instance)}`, count: 0, statuses: [] },
    });
    return;
  }
  let run;
  try {
    run = await runStandaloneUpstreamTests(program);
  } catch (error) {
    emit({ compile, wasm: { fatal: renderHarnessThrownText(error, instance), count: 0, statuses: [] } });
    return;
  }
  emit({ compile, wasm: { ...run, unhandledRejections } });
}

/** An empty filesystem of the program's own (`1`), or one with the texts that a JSON file holds by their paths. */
const privateFiles = (value) => value === "1" || JSON.parse(readFileSync(value, "utf8"));

/**
 * Goes on as a new program that runs the binary. The compiler's memory, several gigabytes for a large package, is free
 * then; the parent keeps the process and its pipes.
 */
function runInNewProgram(binary, durationMs) {
  const file = process.env.DOGFOOD_BINARY ?? `${generatedPath}.wasm`;
  writeFileSync(file, binary);
  const worker = [fileURLToPath(import.meta.url), generatedPath, file, String(durationMs)];
  process.execve(process.execPath, [process.execPath, ...process.execArgv, ...worker], process.env);
}

function takeBinary() {
  const binary = readFileSync(binaryPath);
  if (!process.env.DOGFOOD_BINARY) rmSync(binaryPath);
  return binary;
}

async function compileAndValidate() {
  const { compileProject } = await import("../../src/index.ts");
  const started = performance.now();
  const platform = process.env.DOGFOOD_PLATFORM ?? "web";
  let result;
  try {
    const projectOptions = {
      allowJs: true,
      skipSemanticDiagnostics: true,
      platform,
      ...(process.env.DOGFOOD_PREFER && { prefer: process.env.DOGFOOD_PREFER }),
      ...(process.env.DOGFOOD_PRIVATE_FS && { privateFs: privateFiles(process.env.DOGFOOD_PRIVATE_FS) }),
      // The upstream compatibility lane only needs the binary. WAT is a
      // diagnostic artifact and can become quadratic for large generated
      // closed-dispatch functions, turning a valid compile into a watchdog
      // timeout without affecting validation or execution.
      emitWat: false,
      sourceMap: process.env.DOGFOOD_SOURCE_DIAG === "1",
      // Original suites frequently initialize object graphs at module load.
      // Run that initializer through `__module_init` after instantiation
      // instead of inside WebAssembly.start, so a throw there is reported as a
      // module-init failure rather than an instantiation failure.
      deferTopLevelInit: true,
      // (#7013, #8057) No JavaScript host: an empty import object and the
      // numeric test boundary, on either memory.
      ...STANDALONE_COMPILE_OVERRIDES,
      target,
    };
    result = await compileProject(generatedPath, projectOptions);
  } catch (error) {
    emit({
      compile: {
        success: false,
        validates: false,
        durationMs: Math.round(performance.now() - started),
        binaryBytes: 0,
        errors: [{ message: errorText(error) }],
      },
      wasm: null,
    });
    return;
  }

  const durationMs = Math.round(performance.now() - started);
  // The parent owns two independent deadlines. Signal the stage boundary
  // before validation, instantiation, or an upstream async test can wait on
  // runtime behavior and be mislabeled as a compile timeout.
  signalWorkerCompileComplete(durationMs);
  if (!result.success || !result.binary?.length) {
    emit({
      compile: {
        success: false,
        validates: false,
        durationMs,
        binaryBytes: 0,
        errors: result.errors ?? [],
      },
      wasm: null,
    });
    return;
  }

  try {
    await WebAssembly.compile(result.binary);
  } catch (error) {
    emit({
      compile: {
        success: true,
        validates: false,
        durationMs,
        binaryBytes: result.binary.length,
        errors: [],
        validationError: errorText(error),
      },
      wasm: null,
    });
    return;
  }

  runInNewProgram(result.binary, durationMs);
}

const main = binaryPath ? runStandaloneLane(takeBinary(), Number(compileDuration)) : compileAndValidate();
main.catch((error) => {
  emit(
    {
      compile: {
        success: false,
        validates: false,
        durationMs: 0,
        binaryBytes: 0,
        errors: [{ message: errorText(error) }],
      },
      wasm: null,
    },
    1,
  );
});
