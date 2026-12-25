import "../../scripts/lib/direct-path.mjs";
import { performance } from "node:perf_hooks";
import { readFileSync } from "node:fs";

import { compile, compileProject } from "../../src/index.ts";
import { emitWorkerResult, signalWorkerCompileComplete } from "./upstream-suite-worker-protocol.mjs";
import {
  STANDALONE_COMPILE_OVERRIDES,
  StandaloneHostImportError,
  drainStandaloneMicrotasks,
  instantiateStandaloneResult,
  runStandaloneUpstreamTests,
} from "./upstream-standalone-lane.mjs";
import { renderHarnessThrownText } from "../../scripts/lib/wasm-exn-render.mjs";

const generatedPath = process.argv[2];
const mode = process.argv[3] ?? "project";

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

/**
 * (#7013) Instantiate a standalone binary with no imports and run its tests
 * through the numeric boundary. A retained host import is a compile-tier
 * finding (`hostImports`), never papered over with stub imports.
 */
async function runStandaloneLane(result, durationMs) {
  const compile = {
    success: true,
    validates: true,
    durationMs,
    binaryBytes: result.binary.length,
    linkPlan: result.linkPlan ?? null,
    errors: [],
    target: "standalone",
  };
  let instance;
  try {
    instance = await instantiateStandaloneResult(result);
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
  try {
    instance.exports.__module_init?.();
    drainStandaloneMicrotasks(instance.exports);
  } catch (error) {
    emit({
      compile,
      wasm: { fatal: `module init: ${renderHarnessThrownText(error, instance)}`, count: 0, statuses: [] },
    });
    return;
  }
  let run;
  try {
    run = runStandaloneUpstreamTests(instance);
  } catch (error) {
    emit({ compile, wasm: { fatal: renderHarnessThrownText(error, instance), count: 0, statuses: [] } });
    return;
  }
  emit({ compile, wasm: { count: run.count, statuses: run.statuses, errors: run.errors, names: run.names } });
}

async function main() {
  const started = performance.now();
  const platform = process.env.DOGFOOD_PLATFORM ?? "web";
  let result;
  try {
    const projectOptions = {
      allowJs: true,
      skipSemanticDiagnostics: true,
      platform,
      experimentalIR: process.env.DOGFOOD_REACT_DOM_LEGACY !== "1",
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
      ...(process.env.DOGFOOD_PACKAGE_CACHE_DIR
        ? {
            packageCacheDir: process.env.DOGFOOD_PACKAGE_CACHE_DIR,
            // A package-cache benchmark measures separate provider modules.
            // Do not silently recompile their sources monolithically when the
            // consumer itself has an unsupported compiler shape.
            packageLinking: "separate",
          }
        : {}),
      // (#7013, #8057) The standalone lane is the only lane: same module, an
      // empty import object, and the numeric test boundary.
      ...STANDALONE_COMPILE_OVERRIDES,
    };
    result =
      mode === "source"
        ? await compile(readFileSync(generatedPath, "utf8"), {
            fileName: generatedPath,
            skipSemanticDiagnostics: true,
            experimentalIR: process.env.DOGFOOD_REACT_DOM_LEGACY !== "1",
            sourceMap: true,
            platform,
            deferTopLevelInit: true,
          })
        : await compileProject(generatedPath, projectOptions);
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
        linkPlan: result.linkPlan ?? null,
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
        linkPlan: result.linkPlan ?? null,
        errors: [],
        validationError: errorText(error),
      },
      wasm: null,
    });
    return;
  }

  if (mode === "source") {
    emit({
      compile: {
        success: true,
        validates: true,
        durationMs,
        binaryBytes: result.binary.length,
        linkPlan: result.linkPlan ?? null,
        errors: [],
      },
      wasm: null,
    });
    return;
  }

  await runStandaloneLane(result, durationMs);
}

main().catch((error) => {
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
