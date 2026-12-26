// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8955) GetTemplateObject (§13.2.8.4) answers one array per tagged-template site, however often the site runs. The
// realm's [[TemplateMap]] is one module global per site, its home: null until the site first runs, which fills it.

import { ts } from "../../ts-api.js";
import { irModuleGlobalBindingId } from "../abi-bindings.js";
import { isLiteralDynamicCodeFile } from "../eval/literal-dynamic-code.js";
import { moduleInitDynamicHome, type FunctionValueGlobal } from "../functions/function-declaration-values.js";
import type { IrSourceId, IrUnitId } from "../identity.js";
import { irDynamic } from "../nodes.js";
import type { IrModuleInitBindingIntent, IrModuleInitPlan } from "../program/startup.js";

/**
 * The tagged templates of the sources with a module-init, which owns the homes; each source's in source order. Each run
 * of an eval's text is a site of its own, which one home cannot hold.
 */
export function templateSites(
  sources: readonly ts.SourceFile[],
  moduleInits: ReadonlyMap<ts.SourceFile, IrUnitId>,
): readonly ts.TaggedTemplateExpression[] {
  const sites: ts.TaggedTemplateExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isTaggedTemplateExpression(node)) sites.push(node);
    ts.forEachChild(node, visit);
  };
  for (const source of sources)
    if (moduleInits.has(source) && !isLiteralDynamicCodeFile(source) && source.text.includes("`")) visit(source);
  return sites;
}

/** The startup bindings of the sites' homes, numbered after `others`, whose ordinals have gaps and no order. */
export const templateBindings = (
  sourceFile: ts.SourceFile,
  sourceId: IrSourceId,
  sites: readonly ts.TaggedTemplateExpression[],
  others: readonly IrModuleInitBindingIntent[],
): IrModuleInitBindingIntent[] => {
  const firstOrdinal = 1 + others.reduce((last, row) => Math.max(last, row.declarationOrdinal), -1);
  return sites.map((site, index) =>
    Object.freeze({
      declarationOrdinal: firstOrdinal + index,
      names: Object.freeze([`*template${index}*`]),
      declarationKind: "template" as const,
      mutable: true,
      initialization: "undefined-at-instantiation" as const,
      globalBindingId: irModuleGlobalBindingId(sourceId, firstOrdinal + index),
      tdzBindingId: null,
      start: site.getStart(sourceFile),
      end: site.end,
    }),
  );
};

/** Each site's home, on the binding its source's startup plan holds for it. */
export function templateHomes(
  sites: readonly ts.TaggedTemplateExpression[],
  startup: readonly IrModuleInitPlan[],
  sourceIds: ReadonlyMap<ts.SourceFile, IrSourceId>,
): ReadonlyMap<ts.TaggedTemplateExpression, FunctionValueGlobal> {
  return new Map(
    startup.flatMap(({ unitId, sourceId, bindings }) => {
      const own = sites.filter((site) => sourceIds.get(site.getSourceFile()) === sourceId);
      const rows = bindings.filter((row) => row.declarationKind === "template");
      return rows.map(({ globalBindingId, names }, index) => {
        const options = { type: irDynamic(), mutable: true };
        return [own[index]!, moduleInitDynamicHome(unitId!, sourceId, globalBindingId!, names[0]!, options)] as const;
      });
    }),
  );
}
