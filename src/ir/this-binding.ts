// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * (#7106 S3c, #7354 C2, #7609) The `this` from-ast lowers (ResolveThisBinding, §9.4.4). A function that reads its own
 * `this` binds the receiver its caller installed, once at entry (OrdinaryCallBindThis, `bindEntryThis`); a class
 * method's is its `__self` parameter, which the integration loop binds. (#7609) At script level, in strict and sloppy
 * code alike, it is the global Environment Record's [[GlobalThisValue]]. Module code binds it to undefined.
 */
import { isReceiverBindingFunction } from "../shared/body-references-own-this.js";
import { isModuleSourceFile } from "../shared/is-strict-function.js";
import { ts } from "../ts-api.js";
import type { IrFunctionBuilder } from "./builder.js";
import type { IrFromAstResolver } from "./from-ast.js";
import { irDynamic, type IrType, type IrValueId } from "./nodes.js";
import { JS_TAG_IDS } from "./js-tag-domain.js";
import { demoteToLegacy } from "./outcomes.js";

interface LocalThis {
  readonly kind: "local";
  readonly value: IrValueId;
  readonly type: IrType;
}

/** OrdinaryCallBindThis: `this` bound once at entry through `dyn.current_this`, read with `strict`'s rule. */
export function bindEntryThis(
  scope: { set(name: "this", binding: LocalThis): unknown },
  builder: IrFunctionBuilder,
  strict: boolean,
): void {
  scope.set("this", { kind: "local", value: builder.emitDynCurrentThis(strict), type: irDynamic() });
}

/**
 * (#7687) A `this` that `bindEntryThis` binds, the dynamic receiver: a function declaration's or function
 * expression's own, or one an arrow inherits from it. A class member's is its typed `__self`; an object-literal
 * method's or accessor's, and the script's, are not claimed here.
 */
export function isAmbientThis(node: ts.Expression): boolean {
  if (node.kind !== ts.SyntaxKind.ThisKeyword) return false;
  const binder = ts.findAncestor(node, (ancestor) => isReceiverBindingFunction(ancestor) || ts.isClassLike(ancestor));
  return binder !== undefined && (ts.isFunctionExpression(binder) || ts.isFunctionDeclaration(binder));
}

export type TopLevelThisPlan = (node: ts.Node) => "script" | "module" | "undetermined" | undefined;

export type SourceGoalPlan = (source: ts.SourceFile) => "script" | "module" | "undetermined";

/** Use the entry's explicit goal, or the source's own module evidence. */
export function planSourceGoal(
  entry?: ts.SourceFile,
  entryGoal?: "script" | "module",
  startupSources: readonly ts.SourceFile[] = [],
): SourceGoalPlan {
  const ambiguous = startupSources.length > 1 ? new Set(startupSources) : undefined;
  return (source) => {
    if (source === entry && entryGoal !== undefined) return entryGoal;
    if (isModuleSourceFile(source)) return "module";
    // A markerless graph member could be a side-effect-only module or a separate script.
    return source !== entry && ambiguous?.has(source) ? "undetermined" : "script";
  };
}

/** The goal of the source whose top-level `this` `node` is; undefined for any other node. */
export function planTopLevelThis(sourceGoal: SourceGoalPlan = planSourceGoal()): TopLevelThisPlan {
  return (node) => {
    if (node.kind !== ts.SyntaxKind.ThisKeyword) return undefined;
    for (let parent = node.parent; parent !== undefined; parent = parent.parent) {
      if (ts.isSourceFile(parent)) return sourceGoal(parent);
      if ((ts.isFunctionLike(parent) && !ts.isArrowFunction(parent)) || ts.isClassLike(parent)) return undefined;
    }
    return undefined;
  };
}

/** The value of the `this` expression `expr`, from the binding `scope` holds or the script's global object. */
export function lowerThis(
  expr: ts.Expression,
  cx: {
    readonly scope: ReadonlyMap<string, { readonly kind: string }>;
    readonly builder: IrFunctionBuilder;
    readonly resolver?: Pick<IrFromAstResolver, "topLevelThis">;
    readonly funcName: string;
  },
): IrValueId {
  const bound = cx.scope.get("this");
  if (bound === undefined) {
    const goal = cx.resolver?.topLevelThis?.(expr);
    if (goal === "script") return cx.builder.emitDynGlobalObject();
    if (goal === "module") return cx.builder.emitDynUndefined(JS_TAG_IDS.Undefined);
    demoteToLegacy(
      "body-shape-rejected",
      goal === "undetermined"
        ? `ir/from-ast: source goal is unknown for top-level 'this' (${cx.funcName})`
        : `ir/from-ast: 'this' reference outside an instance method body (${cx.funcName})`,
    );
  }
  if (bound.kind !== "local")
    demoteToLegacy(
      "body-shape-rejected",
      `ir/from-ast: unexpected 'this' binding kind ${bound.kind} in ${cx.funcName}`,
    );
  return (bound as LocalThis).value;
}
