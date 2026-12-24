// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// What the compiler's options and checked sources ask of the prepared driver, and which fields of its output a caller sees.

import type ts from "typescript";
import type { PipelineInput } from "../compiler.js";
import type { CompileResult } from "../index.js";
import type { AbortBodies } from "../ir/control-flow/abort-bodies.js";
import type { IrWholeProgramPreparationInput } from "../ir/prepared-program/program-preparation.js";
import type { PreparedIrBackendOptions } from "../ir/prepared-program/program.js";
import { isLibrarySource } from "../ir/realm-library/program-parts.js";
import { preparedBackendTarget, type resolveCompileTargetProfile } from "../target-profile.js";
import type { IrProgramPresentationRequest, PreparedIrPipelinePresentationResult } from "./ir-program-presentation.js";
import { buildLinearOptions } from "./linear-options.js";
import { preparedSourceOptions } from "./prepared-code-strictness.js";
import { preparedNumberFormatOptions, preparedPresentationPolicy } from "./prepared-provider-census.js";

export type PreparedPipelineInput = PipelineInput &
  Pick<IrWholeProgramPreparationInput, "literalDynamicCodeSources"> & {
    /** (#8894) The modules an `import()` of a single-source program may load. */
    readonly importableModules?: readonly ts.SourceFile[];
  };

export function preparedPresentationRequest(
  input: PreparedPipelineInput,
  targetProfile: ReturnType<typeof resolveCompileTargetProfile>,
  unlowerableBodies: AbortBodies | undefined,
): IrProgramPresentationRequest {
  const { options, entryAst, multiAst, errors, literalDynamicCodeSources } = input;
  const target = preparedBackendTarget(targetProfile.target);
  const backendOptions: PreparedIrBackendOptions = {
    ...(options.exceptionKindExport === true && target === "standalone" && targetProfile.backend === "wasmgc"
      ? { exceptionKindExport: true }
      : {}),
    backend: targetProfile.backend,
    target,
    sharedExceptionTag: options.sharedExceptionTag === true,
    utf8Storage: options.utf8Storage === true,
    sourceMap: options.sourceMap === true,
    moduleName: options.moduleName ?? "module",
    ...preparedNumberFormatOptions(target),
    ...(targetProfile.backend === "linear" ? { linear: buildLinearOptions(options, undefined) } : {}),
  };
  return {
    preparation: {
      // (#7363, #7487, #8373) A single-source program is its entry, the realm libraries it names, the modules it may
      // import and the sources of its literal dynamic-code sites.
      sourceFiles: multiAst?.sourceFiles ?? [
        entryAst.sourceFile,
        ...input.userSourceFiles.filter(isLibrarySource),
        ...(input.importableModules ?? []),
        ...(literalDynamicCodeSources ?? []).map((row) => row.source),
      ],
      entrySource: entryAst.sourceFile,
      checker: entryAst.checker,
      policy: preparedPresentationPolicy(backendOptions.backend, target),
      deferTopLevelInit: options.deferTopLevelInit === true,
      ...preparedSourceOptions(options, backendOptions, entryAst.sourceFile),
      unlowerableBodies,
      literalDynamicCodeSources,
    },
    backendOptions,
    output: {
      errors,
      options,
      entryAst,
      diagnosticAnchor: input.diagnosticAnchor,
      sourcesContent: input.sourcesContent,
      codegenOptions: Object.freeze({ link: input.codegenOptions.link }),
    },
  };
}

/** Preserve produced artifact fields without inventing legacy route telemetry. */
export function preparedPipelineArtifacts(
  result: CompileResult,
): Extract<PreparedIrPipelinePresentationResult, { kind: "artifacts" }>["artifacts"] {
  return {
    binary: result.binary,
    wat: result.wat,
    dts: result.dts,
    importsHelper: result.importsHelper,
    success: result.success,
    errors: result.errors,
    stringPool: result.stringPool,
    sourceMap: result.sourceMap,
    imports: result.imports,
    runtimeRecGroupFingerprint: result.runtimeRecGroupFingerprint,
    targetProfile: result.targetProfile,
    hostImportInventory: result.hostImportInventory,
    hostImportSummary: result.hostImportSummary,
    capabilityRequirements: result.capabilityRequirements,
    capabilityProviderDiagnostics: result.capabilityProviderDiagnostics,
    cHeader: result.cHeader,
    wit: result.wit,
    hasMain: result.hasMain,
    hasTopLevelStatements: result.hasTopLevelStatements,
    exportSignatures: result.exportSignatures,
    exportBoundaryPolicies: result.exportBoundaryPolicies,
    adapterManifest: result.adapterManifest,
    explanation: result.explanation,
  };
}
