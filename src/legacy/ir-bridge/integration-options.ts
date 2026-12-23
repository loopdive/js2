// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { ts } from "../../ts-api.js";
import type { IrBindingId, IrUnitId } from "../../ir/identity.js";
import type { IrIntegrationLoweringPlans } from "../../ir/ast-lowering-plans.js";
import type { IrClassShape, IrType } from "../../ir/nodes.js";
import type { IrSelection } from "./selection/select.js";
import type {
  PendingPreparedProgramComponentReceipt,
  PreparedComponentModuleCallableAliasDescriptor,
  PreparedComponentPublicationDraft,
} from "./prepared-component-publication.js";
import type { PreparedCallableBoundaryCandidate } from "./prepared-callable-boundary.js";

/** Configuration shared by single-source and aggregate IR integration. */
export interface IrIntegrationOptions {
  /**
   * Derive post-pass R2 components and seal every dependency-complete ABI
   * component before lowering. Components with still-implicit runtime/layout
   * support retain the established transitional route.
   */
  readonly sealPreparedComponents?: boolean;
  /** Source files participating in one aggregate IR integration. */
  readonly integrationSourceFiles?: readonly ts.SourceFile[];
  /** Seal and withdraw the exact aggregate as one component. */
  readonly atomicComponent?: boolean;
  /** Exact non-source bindings included in the component seal. */
  readonly preparedBindingIdsByTerminalUnitId?: ReadonlyMap<IrUnitId, ReadonlySet<IrBindingId>>;
  /** Keep the exact aggregate scope open and return detached body patches. */
  readonly deferPreparedPublication?: boolean;
  /**
   * The initializer batch owns source-local module-init artifacts.  This
   * keeps the detached receipt path's function-only compatibility preflight
   * from rejecting an already exact [] -> [] initializer slot.
   */
  readonly preparedModuleInitBatch?: boolean;
  /**
   * Exact source-owned initializer inputs for one P2A build.  The integration
   * pass lowers these entries into one shared BuiltFn vector before running
   * any common passes or resource preparation; callers must provide the same
   * identity inventory and semantic source order for every entry.
   */
  readonly preparedModuleInitBatchSources?: readonly {
    readonly sourceFile: ts.SourceFile;
    readonly selection: IrSelection;
    readonly overrides?: {
      readonly get: (
        name: string,
      ) => { readonly params: readonly IrType[]; readonly returnType: IrType | null } | undefined;
    };
    readonly classShapes?: ReadonlyMap<string, IrClassShape>;
    readonly loweringPlans: IrIntegrationLoweringPlans;
  }[];
  /** Sink used by the aggregate-only integration entry to receive a receipt. */
  readonly preparedComponentPublicationSink?: {
    readonly publish: (draft: PreparedComponentPublicationDraft) => PendingPreparedProgramComponentReceipt;
    readonly abort?: () => void;
  };
  /** Opaque module-callable-alias descriptor staged with the open scope. */
  readonly preparedModuleCallableAliasDescriptor?: PreparedComponentModuleCallableAliasDescriptor;
  /** Source-qualified callable boundaries awaiting final pre-seal proof. */
  readonly preparedCallableBoundaryCandidates?: ReadonlyMap<IrUnitId, PreparedCallableBoundaryCandidate>;
  /**
   * (#3523 R4 gap 3) Construct the module-init body around the reserved WASI
   * `__init_done` idempotence guard (`ctx.preparedWasiModuleInitGuard`).
   *
   * Set ONLY by the prepared module-init preparation call, so the post-direct
   * overlay integration — which patches the same unit on the legacy WASI lane —
   * can never plant a second guard. Planting is a body-CONSTRUCTION step, not a
   * later splice: the wrapping `if` is inside the body the preparation snapshot
   * seals, and carries no return-class op, so `bodyContainsReturnClassOp` does
   * not withdraw the patch and every later appended epilogue still runs.
   */
  readonly plantPreparedWasiModuleInitGuard?: boolean;
}
