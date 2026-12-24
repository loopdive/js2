// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9123) The template objects of tagged templates (§13.2.8.4 GetTemplateObject). Each site of a realm has one, which
 * every evaluation of the site hands to its tag. A site that may run again holds it in a home of the source's
 * module-init, as the declaration values are held: a global that is null until the first evaluation.
 */
import { ts } from "../../ts-api.js";
import { irModuleGlobalBindingId } from "../abi-bindings.js";
import { moduleInitDynamicHome, type FunctionValueGlobal } from "../functions/function-declaration-values.js";
import type { IrSourceId } from "../identity.js";
import { irVal } from "../nodes.js";
import type { IrPlanningIdentityContext } from "../planning-identity.js";
import type { IrModuleInitBindingIntent, IrModuleInitPlan } from "../program/startup.js";

/** A home's adapter name. `#` cannot occur in a binding's name, so no source identifier collides with it. */
const homeName = (index: number): string => `template#${index}`;

/** Code that may run again: a function's, a loop's, or a field's, which each instance evaluates. */
const mayRunAgain = (node: ts.Node): boolean =>
  ts.isFunctionLike(node) || ts.isIterationStatement(node, false) || ts.isPropertyDeclaration(node);

/** The text of an `eval` or `Function` call: each call runs it anew, with template objects of its own. */
const isCalledText = (source: ts.SourceFile): boolean => source.fileName.startsWith("<");

/** Whether a tagged template may be evaluated more than once. */
export const isRepeatedTemplate = (site: ts.TaggedTemplateExpression): boolean =>
  isCalledText(site.getSourceFile()) || ts.findAncestor(site.parent, mayRunAgain) !== undefined;

/** The tagged templates of `source` that need a home, in source order: none in a called text, where it would last. */
export function repeatedTemplates(source: ts.SourceFile): readonly ts.TaggedTemplateExpression[] {
  if (isCalledText(source)) return [];
  const sites: ts.TaggedTemplateExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isTaggedTemplateExpression(node) && isRepeatedTemplate(node)) sites.push(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return sites;
}

/** The startup bindings of the sites' homes, numbered after the source's `others`. */
export function templateObjectBindings(
  sourceFile: ts.SourceFile,
  sourceId: IrSourceId,
  sites: readonly ts.TaggedTemplateExpression[],
  others: readonly IrModuleInitBindingIntent[],
): IrModuleInitBindingIntent[] {
  const firstOrdinal = 1 + Math.max(-1, ...others.map((binding) => binding.declarationOrdinal));
  return sites.map((site, index) =>
    Object.freeze({
      declarationOrdinal: firstOrdinal + index,
      names: Object.freeze([homeName(index)]),
      declarationKind: "template-object",
      mutable: true,
      initialization: "undefined-at-instantiation",
      globalBindingId: irModuleGlobalBindingId(sourceId, firstOrdinal + index),
      tdzBindingId: null,
      start: site.getStart(sourceFile),
      end: site.end,
    }),
  );
}

/** Each site's home, on the binding its source's plan holds for it. */
export function templateObjectHomes(
  startup: readonly IrModuleInitPlan[],
  { sourceFileBySourceId }: Pick<IrPlanningIdentityContext, "sourceFileBySourceId">,
): ReadonlyMap<ts.TaggedTemplateExpression, FunctionValueGlobal> {
  return new Map(
    startup.flatMap(({ unitId, sourceId, bindings }) => {
      const homes = bindings.filter((binding) => binding.declarationKind === "template-object");
      if (homes.length === 0) return [];
      return repeatedTemplates(sourceFileBySourceId.get(sourceId)!).map((site, index) => {
        const home = moduleInitDynamicHome(unitId!, sourceId, homes[index]!.globalBindingId!, homeName(index), {
          type: irVal({ kind: "externref" }),
          mutable: true,
        });
        return [site, home] as const;
      });
    }),
  );
}
