// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8446) A sealed Prepared program holds neutral operations. This is the one place that turns it into the form of its
// backend, which decides how objects are stored.
import { lowerToLinearMemory } from "../backend/linear/module-lowering.js";
import { finalizeInternalGcProgram } from "../backend/wasmgc/program/internal-gc-carriers.js";
import { type ColdRegionProfile, outlineColdRegions } from "../backend/wasmgc/program/outline-cold-regions.js";
import { orderProfiledFields } from "../backend/wasmgc/program/profiled-field-order.js";
import { bundleArtifactHash } from "../bundle-manifest.js";
import { emitBinary } from "../emit/binary.js";
import type { WasmModule } from "../ir/types.js";
import { emittedFunctionBodies } from "../wasm/code-immediates.js";
import { neutralProgram } from "../wasm/physical/neutral-program.js";
import { gcProgram } from "../wasm/physical/neutral-to-gc.js";
import type { CompileTargetProfile } from "../target-profile.js";

/** Offline profiles and switches of the passes over a Prepared program without WASI. */
export interface PreparedProfileOptions {
  /** Map final Prepared ToBoolean sites or consume native Boolean training counts. */
  truthinessProfiling?: import("../backend/wasmgc/program/truthiness-profile.js").TruthinessProfiling;
  /** Profiled source targets for the guarded native Function.prototype.call path. */
  callTargetProfiling?: import("../backend/wasmgc/program/call-target-profile.js").CallTargetProfile;
  /** Train or consume a profile of guarded own data reads. */
  propertyReadProfiling?: import("../backend/wasmgc/program/property-read-profile.js").PropertyReadProfiling;
  /** Outline closed arms observed cold in every replay of an exact raw build of the same backend. */
  coldRegionProfile?: ColdRegionProfile;
  /** Order the private fields of a closed executable. */
  fieldOrderProfile?: import("../backend/wasmgc/program/profiled-field-order.js").FieldOrderProfile;
  /** Attach an offline Wasm branch profile after async optimization. Requires `optimize`.
   * Compilation does not train the profile or instantiate the module. */
  wasmBranchProfile?: import("../wasm/branch-hints.js").WasmBranchProfile;
  /**
   * Enable the two-prototype absence cache for eligible records.
   * Enabled by default. Set to false to compile without the cache.
   */
  experimentalCompactRecordParentCache?: boolean;
}

/** The hashes of the bodies a profile names, by function index. */
function profiledBodies(profile: ColdRegionProfile, raw: WasmModule): Map<number, string> {
  const names = new Set(profile.functions.map(({ name }) => name));
  const hashes = new Map<number, string>();
  let index = 0;
  for (const body of names.size ? emittedFunctionBodies(emitBinary(raw)) : []) {
    if (names.has(raw.functions[index]!.name)) hashes.set(index, bundleArtifactHash(body));
    index++;
  }
  return hashes;
}

export function lowerPreparedProgram(
  mod: WasmModule,
  { backend, target }: CompileTargetProfile,
  options: PreparedProfileOptions,
  relocatableObject: boolean,
): WasmModule {
  const program = neutralProgram(mod);
  const lower = backend === "linear" ? lowerToLinearMemory<typeof program> : gcProgram<typeof program>;
  // The passes are for a closed module; a WASI program calls its host.
  if (target === "wasi") return lower(program);
  const { propertyReadProfiling: request, coldRegionProfile, fieldOrderProfile } = options;
  const passed = finalizeInternalGcProgram(
    program,
    request && { request, fingerprint: (baseline) => bundleArtifactHash(emitBinary(lower(baseline))) },
    options.experimentalCompactRecordParentCache !== false,
  );
  const ordersFields =
    fieldOrderProfile &&
    !relocatableObject &&
    request?.mode !== "instrument" &&
    options.truthinessProfiling?.mode !== "map";
  const lowered = lower(ordersFields ? orderProfiledFields(passed, fieldOrderProfile) : passed);
  // A cold arm is named by its place in the emitted body, so it is moved behind the lowering, and the body it was
  // measured in has the fields in their declared order.
  return coldRegionProfile?.schema === "wasmgc-cold-if-v1"
    ? outlineColdRegions(lowered, coldRegionProfile, profiledBodies(coldRegionProfile, lower(passed)))
    : lowered;
}
