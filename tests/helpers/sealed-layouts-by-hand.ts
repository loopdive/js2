// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8948) Sealed layouts written by hand, for the tests of what the lowering does with them. A field's type is `f64`,
 * `boolean`, `string`, `dynamic` or a constructor's name, with `?` where it may be null and `!` where it may be
 * undefined. An access's receivers are all constructors that have the key.
 */
import ts from "typescript";
import type { IrSourceId } from "../../src/shared/contracts/ir-identity.js";
import type { IrPlanningIdentityContext } from "../../src/ir/planning-identity.js";
import {
  type SealedAccess,
  type SealedConstruction,
  type SealedConstructorId,
  type SealedLayouts,
  type SealedLayoutVerdict,
  type SealedSignature,
  type SealedSource,
  sealedSite,
  type SealedValueType,
} from "../../src/ir/program/sealed-layouts.js";

export interface LayoutsByHand {
  readonly [name: string]: {
    readonly fields: Readonly<Record<string, string>>;
    /** The keys an instance finds on its prototype. */
    readonly methods?: readonly string[];
    /** Keys that it finds nowhere. */
    readonly others?: readonly string[];
  };
}

const PLAIN = ["f64", "boolean", "string", "dynamic"];

/** `nullish`: the keys whose accesses null or undefined can reach. `mixed`: those that other values can reach. */
export function layoutsByHand(
  spec: LayoutsByHand,
  identity: Pick<IrPlanningIdentityContext, "sourceFileBySourceId" | "unitIdByDeclaration">,
  { nullish = [], mixed = [] }: { readonly nullish?: readonly string[]; readonly mixed?: readonly string[] } = {},
): SealedLayouts {
  const sources = new Map<IrSourceId, SealedSource>();
  const constructors = new Map<SealedConstructorId, SealedLayoutVerdict>();
  const signatures = new Map<ReturnType<typeof unitOf>, SealedSignature>();
  const ids = new Map<string, SealedConstructorId>();
  const unitOf = (node: ts.Node) => identity.unitIdByDeclaration.get(node)!;
  const typeOf = (text: string): SealedValueType => {
    if (PLAIN.includes(text)) return { kind: text } as SealedValueType;
    const absent = text.endsWith("?") ? "null" : text.endsWith("!") ? "undefined" : undefined;
    return { kind: "object", constructors: [ids.get(text.replace(/[?!]$/, ""))!], ...(absent && { absent }) };
  };
  for (const [sourceId, file] of identity.sourceFileBySourceId) {
    for (const node of file.statements)
      if (ts.isFunctionDeclaration(node) && node.name && node.name.text in spec) ids.set(node.name.text, unitOf(node));
    const accesses = new Map<string, SealedAccess>();
    const constructions = new Map<string, SealedConstruction>();
    const visit = (node: ts.Node): void => {
      const site = sealedSite(node.getStart(file), node.end);
      if (ts.isNewExpression(node) && ids.has(node.expression.getText(file)))
        constructions.set(site, { constructor: ids.get(node.expression.getText(file))! });
      const owner = receiverOf(node, file);
      if (owner !== undefined && ids.has(owner))
        signatures.set(unitOf(node), {
          self: { kind: "object", constructors: [ids.get(owner)!] },
          parameters: [],
          result: { kind: "dynamic" },
        });
      if (ts.isPropertyAccessExpression(node)) {
        const key = node.name.text;
        const having = (keys: (row: LayoutsByHand[string]) => readonly string[]) =>
          Object.keys(spec).flatMap((name) => (keys(spec[name]!).includes(key) ? [ids.get(name)!] : []));
        for (const [target, receivers] of [
          ["field", having((row) => Object.keys(row.fields))],
          ["method", having((row) => row.methods ?? [])],
          ["other", having((row) => row.others ?? [])],
        ] as const)
          if (receivers.length)
            accesses.set(site, {
              key,
              receivers,
              target,
              hasOtherReceivers: mixed.includes(key),
              mayBeNullish: nullish.includes(key),
            });
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
    sources.set(sourceId, { accesses, constructions } as SealedSource);
  }
  for (const [name, { fields, methods = [] }] of Object.entries(spec))
    constructors.set(ids.get(name)!, {
      kind: "sealed",
      hasOnePrototype: true,
      fields: Object.entries(fields).map(([key, text]) => ({ key, type: typeOf(text), isInitialized: true })),
      methods: methods.map((key) => ({ key, target: ids.values().next().value as ReturnType<typeof unitOf> })),
    });
  return { constructors, sources, signatures };
}

/** The constructor whose instances are `this` in `node`: `function F`, or `F.prototype.m = function`. */
function receiverOf(node: ts.Node, file: ts.SourceFile): string | undefined {
  if (ts.isFunctionDeclaration(node)) return node.name?.text;
  if (!ts.isFunctionExpression(node) || !ts.isBinaryExpression(node.parent)) return undefined;
  return /^(\w+)\.prototype\.\w+$/.exec(node.parent.left.getText(file))?.[1];
}
