// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8839) The type of every declared name, function result and expression of a file, and how far it is proven. Three
// preparations of the same text tell the sources of a type apart: as written, with its annotations erased, and with
// them erased and none of TypeScript's types.
import { stripTypeScriptTypes } from "node:module";
import type ts from "typescript";
import { type SealedLayouts, sealedLayouts } from "../../../src/ir/analysis/object-flow/sealed-layouts.ts";
import { ts as api } from "../../../src/ts-api.ts";
import { isNumber, type Known, map } from "../../../src/ir/analysis/object-flow/known.ts";
import { contradicts, knownTypes } from "../../../src/ir/analysis/object-flow/known-types.ts";
import { type Observation, observeTypes, typeIn } from "./observe.mts";
import {
  type Binding,
  type FunctionNode,
  isBinding,
  isFunction,
} from "../../../src/ir/analysis/object-flow/source-index.ts";
import { withoutTypeScriptTypes } from "./without-typescript.mts";

export type Evidence =
  /** The compiler proves it alone, and holds the value in that type. */
  | "proven"
  /** The compiler holds the value in that type because TypeScript infers it, or an annotation says so. */
  | "TypeScript"
  | "annotation"
  /** The file shows the one type, or the few types, a value has, but the compiler holds it as a general value. */
  | "unused"
  | "partly"
  | "open"
  /** No value ever arrives: the code around it does not run, or never gets that far. */
  | "unreached"
  /** `any` or `unknown` is written in the source. */
  | "source any";

export interface Spot {
  readonly kind: "parameter" | "result" | "variable" | "expression";
  /** A node of the text without annotations, which has the positions of the text as written. */
  readonly node: Binding | FunctionNode | ts.Expression;
  readonly type: string;
  readonly evidence: Evidence;
  readonly known: Known;
  /** The type is written in the source. */
  readonly annotated: boolean;
}

export interface TypeView {
  readonly spots: readonly Spot[];
  /** The functions the compiler cannot lower, by their start, with its reason. */
  readonly refused: ReadonlyMap<number, string>;
  /** What each constructor makes, for a compiler that uses all that is known. */
  readonly layouts: SealedLayouts["all"];
}

export function viewTypes(fileName: string, text: string): TypeView {
  const hasAnnotations = /\.[cm]?ts$/.test(fileName);
  const erased = hasAnnotations ? stripTypeScriptTypes(text) : text;
  const written = observeTypes(fileName, text);
  const inferred = hasAnnotations ? observeTypes(fileName, erased) : written;
  const bare = observeTypes(fileName, erased, withoutTypeScriptTypes);
  const known = knownTypes(bare.source, bare.checker, { proven: (node) => typeIn(bare, node) });
  const annotations = annotationsOf(fileName, text);

  const spotOf = (kind: Spot["kind"], node: Spot["node"], found: Known): Spot => {
    const what = withoutInt32(found);
    const annotation = kind === "expression" ? undefined : annotations.get(annotationKey(node));
    const given = (types: Observation): string | undefined => {
      const type = typeIn(types, node);
      return type !== undefined && contradicts(type === "void" ? "undefined" : type, what) ? undefined : type;
    };
    const proven = given(bare);
    const held = proven ?? given(written);
    const [type, evidence] = ((): [string, Evidence] => {
      if (annotation && isAny(annotation)) return ["any", "source any"];
      if (proven) return [proven, "proven"];
      if (annotation) return [annotation.getText(), "annotation"];
      if (held) return [held, typeIn(inferred, node) ? "TypeScript" : "annotation"];
      if (what.open) return ["any", "open"];
      if (what.types.size === 0) return ["never", "unreached"];
      return [typeName(what, kind), what.types.size === 1 ? "unused" : "partly"];
    })();
    return { kind, node, type, evidence, known: what, annotated: annotation !== undefined };
  };

  const spots: Spot[] = [];
  const visit = (node: ts.Node): void => {
    if (isBinding(node)) {
      const kind = api.isParameter(node) ? "parameter" : "variable";
      if (api.isIdentifier(node.name)) spots.push(spotOf(kind, node, known.declared(node)));
    } else if (isFunction(node)) {
      if (hasResult(node)) spots.push(spotOf("result", node, known.declared(node)));
    } else if (api.isExpression(node) && !isFunctionName(node) && written.reached(node)) {
      spots.push(spotOf("expression", node, known.expression(node)));
    }
    api.forEachChild(node, visit);
  };
  visit(bare.source);
  return { spots, refused: written.refused, layouts: sealedLayouts(known).all };
}

/** (#9018) An exported function's entry for the host calls it from the place of its name. */
const isFunctionName = (node: ts.Expression): boolean => isFunction(node.parent) && node.parent.name === node;

const hasResult = (fn: FunctionNode): boolean => !api.isConstructorDeclaration(fn) && !api.isSetAccessorDeclaration(fn);

const isAny = ({ kind }: ts.TypeNode): boolean =>
  kind === api.SyntaxKind.AnyKeyword || kind === api.SyntaxKind.UnknownKeyword;

/** The file shows the type too, without the evidence it is held for. */
export const isShownByFile = ({ known, kind, type }: Spot): boolean => !known.open && typeName(known, kind) === type;

/** The same without telling int32 from other numbers. */
const withoutInt32 = (known: Known): Known => map(known, (type) => (isNumber(type) ? "number" : type));

export function typeName({ types }: Known, kind: Spot["kind"]): string {
  const names = [...new Set([...types].map((type) => (typeof type === "string" ? type : type.name)))].sort(
    (a, b) => Number(isNullishName(a)) - Number(isNullishName(b)) || (a < b ? -1 : 1),
  );
  return kind === "result" && names.join() === "undefined" ? "void" : names.join(" | ");
}

const isNullishName = (type: string): boolean => type === "undefined" || type === "null";

/** A binding by its name, which starts where it did before its annotation was erased, and a function by its start. */
const annotationKey = (node: ts.Node): string =>
  isBinding(node) ? `name:${node.name.getStart()}` : `function:${node.getStart()}`;

/** Read from the text: the compiler takes the annotations out of its own parse (#9018). */
function annotationsOf(fileName: string, text: string): Map<string, ts.TypeNode> {
  const annotations = new Map<string, ts.TypeNode>();
  const visit = (node: ts.Node): void => {
    const type = api.isFunctionLike(node) || (isBinding(node) && !api.isBindingElement(node)) ? node.type : undefined;
    if (type) annotations.set(annotationKey(node), type);
    api.forEachChild(node, visit);
  };
  visit(api.createSourceFile(fileName, text, api.ScriptTarget.Latest, true));
  return annotations;
}
