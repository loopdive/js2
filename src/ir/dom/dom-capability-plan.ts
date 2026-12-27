// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8169 — the contract of the standalone DOM capability plan: the types
// selection, lowering and codegen planning consume. The checker analyses that
// build the plan (`dom-certification.ts` and its parts) stay in the frontend;
// this module holds no logic, so its consumers do not import them.

import type { ts } from "../../ts-api.js";
import type { DomCapabilityActionImportName } from "../../shared/contracts/dom-capability-ops.js";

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
