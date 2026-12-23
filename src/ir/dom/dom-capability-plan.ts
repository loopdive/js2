// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8169 — the contract of the standalone DOM capability plan: the types
// selection, lowering and codegen planning consume. The checker analyses that
// build the plan (`dom-certification.ts` and its parts) stay in the frontend;
// this module holds no logic, so its consumers do not import them.

import type { ts } from "../../ts-api.js";
import type {
  DomCapabilityActionImportName,
  DomCapabilityImportName,
} from "../../shared/contracts/dom-capability-ops.js";
import type { IrModuleCapabilityExternValueKind } from "../modules/module-binding-value-kinds.js";

/**
 * A certified handle's family, which is the `className` of its
 * `capability-extern` value kind. `HTMLElement` is the one element handle:
 * `Node`, `Element` and every lib `HTML*Element` share it, so
 * `el.innerHTML` on an `HTMLDivElement` certifies the `Element_set_innerHTML`
 * import.
 */
export type IrStandaloneDomFamily = "Document" | "HTMLElement" | "CSSStyleDeclaration";

/** How the provider receives one source argument; `nullish` is the omitted options slot. */
export type IrStandaloneDomArgumentBoundary = "native-string" | "dom-handle" | "native-callback-zero-void" | "nullish";

export type IrStandaloneDomOperation =
  | {
      readonly kind: "global-get";
      readonly importName: DomCapabilityActionImportName<"global">;
      readonly identifier: ts.Identifier;
      readonly resultFamily: "Document";
    }
  | {
      readonly kind: "member-get";
      readonly importName: DomCapabilityActionImportName<"get">;
      readonly access: ts.PropertyAccessExpression;
      readonly receiverFamily: IrStandaloneDomFamily;
      readonly resultFamily: IrStandaloneDomFamily;
    }
  | {
      readonly kind: "member-set";
      readonly importName: DomCapabilityActionImportName<"set">;
      readonly assignment: ts.BinaryExpression;
      readonly access: ts.PropertyAccessExpression;
      readonly receiverFamily: IrStandaloneDomFamily;
      /** This exact provider projects a native `$AnyString` at the boundary. */
      readonly valueBoundary: "native-string";
    }
  | {
      readonly kind: "member-call";
      readonly importName: DomCapabilityActionImportName<"method">;
      readonly call: ts.CallExpression;
      readonly access: ts.PropertyAccessExpression;
      readonly receiverFamily: IrStandaloneDomFamily;
      readonly resultFamily: IrStandaloneDomFamily | null;
      readonly argumentBoundaries: readonly IrStandaloneDomArgumentBoundary[];
    };

/** The certified storage kind of a slot declaration, or of one write to it. */
export type DomModuleBindingCertifier = (
  declaration: ts.VariableDeclaration,
  writeValue?: ts.Expression,
) => IrModuleCapabilityExternValueKind | undefined;

/**
 * Closed capability plan over one program's sources. `operation(node)` accepts
 * only nodes of `sourceFiles`; callers must not re-derive authorization from
 * names or checker types after this plan has been built.
 */
export interface IrStandaloneDomCapabilityPlan {
  readonly sourceFiles: readonly ts.SourceFile[];
  readonly imports: ReadonlySet<DomCapabilityImportName>;
  /** True only for the complete two-import interaction extension. */
  readonly requiresInteraction: boolean;
  operation(node: ts.Node): IrStandaloneDomOperation | undefined;
  /**
   * Certify a nullable DOM module slot by provenance: the declaration's null
   * initializer, or `writeValue` when it is null or a certified producer result.
   */
  readonly moduleBinding: DomModuleBindingCertifier;
}
