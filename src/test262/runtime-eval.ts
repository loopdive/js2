// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { asksForEngine, withEngine } from "../compiler/joined-engine.js";
import { runTimeCode } from "../compiler/run-time-code-library.js";
import { globalEvalCallee } from "../eval-call-shape.js";
import { reachedInScript } from "../ir/eval/reached-texts.js";
import { RUN_TEXTS } from "../shared/contracts/engine-abi.js";
import { constantTexts } from "../shared/literal-string-value.js";
import { ts } from "../ts-api.js";
import { isHostsEval } from "./prepared-inlined-evals.js";
import type { Test262CompileOptions } from "./test262-prepared-entry.js";

/** Ignore the harness's own fallback for $262.evalScript, present in every Script.
 * Only run the trial when the file contains a computed eval outside that fallback. */
function needsEngine(file: ts.SourceFile): boolean {
  let reached: ReturnType<typeof reachedInScript> | undefined;
  const visit = (node: ts.Node): boolean | undefined => {
    if (ts.isCallExpression(node) && node.arguments.length) {
      const callee = globalEvalCallee(node);
      if (callee && !constantTexts(node.arguments) && !isHostsEval(node)) {
        const site = (reached ??= reachedInScript(file)).get(node);
        if (site && (!callee.direct || !site.texts.length)) return true;
      }
    }
    return ts.forEachChild(node, visit);
  };
  return visit(file) === true;
}

/** Use the same in-module engine as the public compiler for unbounded Script texts. */
export async function withRuntimeEval(
  source: string,
  name: string,
  options: Test262CompileOptions,
): Promise<Test262CompileOptions> {
  const libraries = options.realmLibraries ?? [];
  if (
    !options.scriptGoal ||
    !options.allowJs ||
    options.completeModule ||
    options.runtimeEvalProvider === false ||
    libraries.some(({ library }) => library.globals.includes(RUN_TEXTS)) ||
    !source.includes("eval")
  )
    return options;
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  if (!needsEngine(file)) return options;
  return withRunTimeCode(file, options);
}

/** `options` with the engine for the texts that only run time knows, where `file` may run one. */
export async function withRunTimeCode<Options extends Test262CompileOptions>(
  file: ts.SourceFile,
  options: Options,
): Promise<Options> {
  const runtime = await runTimeCode([file], true);
  const engine = runtime?.engine;
  if (!runtime || !engine) return options;
  return {
    ...options,
    realmLibraries: [...(options.realmLibraries ?? []), runtime.library],
    completeModule: (module) => (asksForEngine(module) ? { module: withEngine(module, engine) } : undefined),
  };
}
