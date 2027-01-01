// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Values that a place in the source holds and no binding names: each has one module global, its home, which is null until
 * the place first runs and fills it.
 *
 * - (#8955) A tagged template: GetTemplateObject (§13.2.8.4) answers one array per site, however often the site runs.
 *   The homes are the realm's [[TemplateMap]].
 * - (#9735) A top-level class whose binding the program writes, while the class reads its own name: that name is a
 *   binding of the class's own scope (§15.7.14 step 3), which keeps the class.
 * - (#11014) A name that a library defines on the global object and no code can change, such as `performance`: each read
 *   finds the same value. All reads of the name in the program share one home.
 */

import { ts } from "../../ts-api.js";
import { isTopLevelClass } from "../../shared/class-syntax.js";
import { irModuleGlobalBindingId } from "../abi-bindings.js";
import { isLiteralDynamicCodeFile } from "../eval/literal-dynamic-code.js";
import { moduleInitDynamicHome, type FunctionValueGlobal } from "../functions/function-declaration-values.js";
import type { IrSourceId } from "../identity.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irDynamic, type IrGlobalRef, type IrValueId } from "../nodes.js";
import { keepsInnerName } from "../classes/class-binding-reads.js";
import type { IrModuleInitBindingIntent, IrModuleInitPlan } from "../program/startup.js";

export type HomeSite = ts.TaggedTemplateExpression | ts.ClassDeclaration | ts.Identifier;

export const homeKey = (site: HomeSite): HomeSite | string => (ts.isIdentifier(site) ? site.text : site);

/**
 * The sites of the sources with a module-init, which owns the homes (a source's classes first). Each run of an eval's
 * text is a site of its own, which one home cannot hold.
 */
export function homeSites(checker: ts.TypeChecker, sources: readonly ts.SourceFile[]): HomeSite[] {
  const sites: HomeSite[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isTaggedTemplateExpression(node)) sites.push(node);
    ts.forEachChild(node, visit);
  };
  for (const source of sources) {
    if (isLiteralDynamicCodeFile(source)) continue;
    sites.push(...source.statements.filter(isTopLevelClass).filter((node) => keepsInnerName(checker, node)));
    if (source.text.includes("`")) visit(source);
  }
  return sites;
}

/** One read for each of `names` that `sources` read off the global object. */
export function globalSites(
  sources: readonly ts.SourceFile[],
  names: readonly string[],
  isGlobalRead: (name: ts.Identifier) => boolean,
): readonly ts.Identifier[] {
  const missing = new Set(names);
  const sites: ts.Identifier[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && missing.has(node.text) && isGlobalRead(node)) {
      missing.delete(node.text);
      sites.push(node);
    }
    ts.forEachChild(node, visit);
  };
  if (names.length > 0) sources.forEach(visit);
  return sites;
}

/**
 * The value of a place: what `home` holds, or what `make` answers, which `home` then holds. A value that counts as false is
 * made anew.
 */
export const heldValue = (b: IrFunctionBuilder, home: IrGlobalRef, make: () => IrValueId): IrValueId =>
  b.emitIfElseValue(
    b.emitDynTruthy(b.emitGlobalGet(home, irDynamic())),
    () => b.emitGlobalGet(home, irDynamic()),
    () => {
      const made = make();
      b.emitGlobalSet(home, made);
      return made;
    },
    irDynamic(),
  );

/** The startup bindings of the sites' homes, numbered after `others`, whose ordinals have gaps and no order. */
export const siteBindings = (
  sourceFile: ts.SourceFile,
  sourceId: IrSourceId,
  sites: readonly HomeSite[],
  others: readonly IrModuleInitBindingIntent[],
): IrModuleInitBindingIntent[] => {
  const firstOrdinal = 1 + others.reduce((last, row) => Math.max(last, row.declarationOrdinal), -1);
  return sites.map((site, index) =>
    Object.freeze({
      declarationOrdinal: firstOrdinal + index,
      names: Object.freeze([`*site${index}*`]),
      declarationKind: "site" as const,
      mutable: true,
      initialization: "undefined-at-instantiation" as const,
      globalBindingId: irModuleGlobalBindingId(sourceId, firstOrdinal + index),
      tdzBindingId: null,
      start: site.getStart(sourceFile),
      end: site.end,
    }),
  );
};

/** Each site's home by its {@link homeKey}, on the binding its source's startup plan holds for it. */
export function siteHomes(
  startup: readonly IrModuleInitPlan[],
  sitesIn: (source: IrSourceId) => readonly HomeSite[],
): ReadonlyMap<ReturnType<typeof homeKey>, FunctionValueGlobal> {
  return new Map(
    startup.flatMap(({ unitId, sourceId, bindings }) => {
      const own = sitesIn(sourceId);
      const rows = bindings.filter((row) => row.declarationKind === "site");
      return rows.map(({ globalBindingId, names }, index) => {
        const options = { type: irDynamic(), mutable: true };
        const home = moduleInitDynamicHome(unitId!, sourceId, globalBindingId!, names[0]!, options);
        return [homeKey(own[index]!), home] as const;
      });
    }),
  );
}
