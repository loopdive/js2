// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9290) What a stage of the prepared pipeline read is garbage once the stage is done.
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { beforeEach, expect, it, vi } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { runPreparedIrPipelinePresentation } from "../src/compiler.js";
import { UnsupportedThrows } from "../src/ir/control-flow/unsupported-throws.js";
import { subscribePreparedIrProgram } from "../src/ir/prepared-program/program-observation.js";
import * as demands from "../src/ir/program/native-string-value-demands.js";

vi.mock(import("../src/ir/program/native-string-value-demands.js"), async (original) => {
  const module = await original();
  return { ...module, collectNativeStringValueDemands: vi.fn(module.collectNativeStringValueDemands) };
});

setFlagsFromString("--expose-gc");
const collectGarbage = runInNewContext("gc") as () => void;

const ENTRY = "./main.ts";
const SOURCE = 'const word = String(4 * 5); console.log("hello " + word);';
/** No provider has this RegExp, so the function that holds it is lowered again with a throw in its place. */
const REFUSED = SOURCE + "function refused() { return /a{10001}/; } if (word.length > 9) refused();";

beforeEach(() => {
  const limit = Error.stackTraceLimit;
  // An error holds what the functions on its stack had captured: as many of them as an embedder asks for.
  Error.stackTraceLimit = 100;
  return () => void (Error.stackTraceLimit = limit);
});

it.each([
  ["standalone", "", SOURCE],
  ["linear", "", SOURCE],
  ["standalone", ", with a refused function", REFUSED],
] as const)(
  "%s: the presented module keeps no prepared program and no instruction list%s",
  async (target, _case, source) => {
    const gone: WeakRef<object>[] = [];
    const present = () => {
      const unsubscribe = subscribePreparedIrProgram((event) => gone.push(new WeakRef(event.program)));
      try {
        const multiAst = analyzeMultiSource({ [ENTRY]: source }, ENTRY);
        const { sourceFiles, entryFile, checker, program, diagnostics, syntacticDiagnostics } = multiAst;
        const throws = new UnsupportedThrows();
        const result = runPreparedIrPipelinePresentation(
          {
            userSourceFiles: sourceFiles,
            entryAst: { sourceFile: entryFile, checker, program, diagnostics, syntacticDiagnostics },
            multiAst,
            errors: [],
            codegenOptions: { link: [], sourceMap: false },
            sourcesContent: new Map(sourceFiles.map((source) => [source.fileName, source.text])),
            diagnosticAnchor: entryFile,
            options: { target, sourceMap: false, optimize: false },
          },
          throws,
        );
        expect(throws.unsupported().filter(({ kind }) => kind === "code")).toHaveLength(source === REFUSED ? 1 : 0);
        return { result, throws };
      } finally {
        unsubscribe();
        for (const { value } of vi.mocked(demands.collectNativeStringValueDemands).mock.results)
          gone.push(new WeakRef(value));
        vi.mocked(demands.collectNativeStringValueDemands).mockReset();
      }
    };
    const { result, throws } = present();
    if (result.kind !== "artifacts") throw new Error(JSON.stringify(result));
    expect(gone.length).toBeGreaterThan(1);
    await new Promise((resolve) => setTimeout(resolve));
    collectGarbage();
    expect(gone.filter((ref) => ref.deref())).toEqual([]);
    expect(throws).toBeDefined();
  },
);
