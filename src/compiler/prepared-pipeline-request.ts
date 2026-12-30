// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// What the compiler's options and checked sources ask of the prepared driver, and which fields of its output a caller sees.

import type { PipelineInput } from "../compiler.js";
import type { CompileError, CompileOptions, CompileResult } from "../index.js";
import type { AbortBodies } from "../ir/control-flow/abort-bodies.js";
import type { IrWholeProgramPreparationInput } from "../ir/prepared-program/program-preparation.js";
import type { WasmModule } from "../ir/types.js";
import {
  type CompileTargetProfile,
  defersTopLevelInit,
  linearMemoryOf,
  preparedBackendTarget,
  resolveCompileTargetProfile,
} from "../target-profile.js";
import {
  preparedBackendOptions,
  type IrProgramPresentationRequest,
  type PreparedIrPipelinePresentationResult,
} from "./ir-program-presentation.js";
import { standsApart } from "../ir/realm-library/program-parts.js";
import { preparedSourceOptions } from "./prepared-code-strictness.js";
import { preparedPresentationPolicy } from "./prepared-provider-census.js";

export type PreparedPipelineInput = PipelineInput &
  Pick<
    IrWholeProgramPreparationInput,
    "virtualFilenames" | "importableModules" | "literalDynamicCodeSources" | "joinSources" | "tellLinearOnlyStep"
  > & {
    /** (#9668) Lower the program for linear memory too, or (#9840) make a library that such programs can be on. */
    readonly besideLinear?: boolean;
    /** A property-read profile fingerprints the emitted binary, so the second emission needs its own. */
    readonly linearPropertyReadProfiling?: CompileOptions["propertyReadProfiling"];
  };

export function preparedPresentationRequest(
  input: PreparedPipelineInput,
  targetProfile: CompileTargetProfile,
  unlowerableBodies: AbortBodies | undefined,
): IrProgramPresentationRequest {
  const { options, entryAst, multiAst, errors, literalDynamicCodeSources } = input;
  const target = preparedBackendTarget(targetProfile.target);
  const backendOptions = preparedBackendOptions(options, targetProfile.backend, target);
  return {
    preparation: {
      // (#7363, #7487, #8373) A single-source program is its entry, the realm libraries it names, (#10175) the code it
      // has for other realms, the modules it may import and the sources of its literal dynamic-code sites.
      sourceFiles: multiAst?.sourceFiles ?? [
        entryAst.sourceFile,
        ...input.userSourceFiles.filter(standsApart),
        ...(input.importableModules ?? []),
        ...(literalDynamicCodeSources ?? []).map((row) => row.source),
      ],
      entrySource: entryAst.sourceFile,
      checker: entryAst.checker,
      policy: preparedPresentationPolicy(backendOptions.backend, target),
      deferTopLevelInit: defersTopLevelInit(options),
      ...preparedSourceOptions(options, backendOptions, entryAst.sourceFile),
      ...(input.virtualFilenames && { virtualFilenames: input.virtualFilenames }),
      unlowerableBodies,
      isCommand: targetProfile.environment === "wasi",
      yieldsToHost: options.hostServices === true && targetProfile.environment !== "wasi",
      importableModules: input.importableModules,
      literalDynamicCodeSources,
      joinSources: input.joinSources,
      tellLinearOnlyStep: input.tellLinearOnlyStep,
    },
    backendOptions,
    output: {
      errors,
      options,
      entryAst,
      diagnosticAnchor: input.diagnosticAnchor,
      sourcesContent: input.sourcesContent,
      completeModule: input.completeModule,
    },
  };
}

/** Preserve produced artifact fields without inventing legacy route telemetry. */
export function preparedPipelineArtifacts(
  result: CompileResult,
): Extract<PreparedIrPipelinePresentationResult, { kind: "artifacts" }>["artifacts"] {
  return {
    binary: result.binary,
    ...(result.regExpModule && { regExpModule: result.regExpModule }),
    ...(result.libraryModule && { libraryModule: result.libraryModule }),
    ...(result.programPart && { programPart: result.programPart }),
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
    wit: result.wit,
    hasMain: result.hasMain,
    hasTopLevelStatements: result.hasTopLevelStatements,
    startedWhileCompiling: result.startedWhileCompiling,
    exportSignatures: result.exportSignatures,
    adapterManifest: result.adapterManifest,
    explanation: result.explanation,
  };
}

/** (#9668) What finalizes a module for linear memory, from what finalized it for WasmGC. */
export function inLinearMemory<
  Output extends { readonly options: CompileOptions; readonly errors: CompileError[] },
  Form extends { targetProfile: CompileTargetProfile },
>(
  output: Output,
  form: Form,
  propertyReadProfiling = output.options.propertyReadProfiling,
): { output: Output; form: Form } {
  const options: CompileOptions = {
    ...output.options,
    ...linearMemoryOf(output.options),
    ...(propertyReadProfiling && { propertyReadProfiling }),
  };
  const targetProfile = resolveCompileTargetProfile(options);
  return { output: { ...output, options, errors: [...output.errors] }, form: { ...form, targetProfile } };
}
