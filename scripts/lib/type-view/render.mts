// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8839) A file with the types of `viewTypes` written into it as annotations, and a note behind the line for each type
// that is not proven.
import type ts from "typescript";
import { annotateSource } from "../../../src/ir/text/annotate-source.ts";
import { ts as api } from "../../../src/ts-api.ts";
import type { Open } from "../../../src/ir/analysis/object-flow/known.ts";
import { isFunction } from "../../../src/ir/analysis/object-flow/source-index.ts";
import { isShownByFile, type Spot, typeName, type TypeView } from "./spots.mts";

const LEGEND = "//| A type without a note is proven by the compiler alone.\n";
const MAX_EXCERPT = 40;
const MAX_REFUSAL = 100;

export function renderTypes(text: string, { spots, refused }: TypeView): string {
  const inserts: { at: number; text: string }[] = [];
  const notes = new Map<number, string[]>();
  const note = (node: ts.Node, at: number, text: string): void => {
    const line = lineAt(node, at);
    notes.set(line, [...(notes.get(line) ?? []), text]);
  };
  for (const spot of spots) {
    const { node, type } = spot;
    if (spot.kind === "expression") continue;
    const refusal = isFunction(node) ? refused.get(node.getStart()) : undefined;
    if (refusal) note(node, node.getStart(), `${nameOf(node)} is refused: ${refusal.slice(0, MAX_REFUSAL)}`);
    const place = spot.annotated ? undefined : annotationPlace(node, text);
    if (place) inserts.push(...place(type));
    const remark = remarkOn(spot);
    const isShown = spot.annotated || place !== undefined;
    const notable = remark ?? (isShown ? undefined : "proven");
    if (notable) note(node, noteAt(node), `${nameOf(node)}${isShown ? "" : ` is ${type}`}: ${notable}`);
  }
  let typed = text;
  for (const { at, text: insert } of inserts.sort((a, b) => b.at - a.at))
    typed = typed.slice(0, at) + insert + typed.slice(at);
  const annotated = annotateSource(typed, notes);
  const shebang = /^#!.*\n/.exec(annotated)?.[0] ?? "";
  return shebang + LEGEND + annotated.slice(shebang.length);
}

function remarkOn(spot: Spot): string | undefined {
  const { kind, node, evidence, known, annotated } = spot;
  switch (evidence) {
    case "proven":
      return undefined;
    case "TypeScript":
      return isShownByFile(spot) ? "from TypeScript, the file shows it too" : "from TypeScript";
    case "annotation":
      return annotated ? "annotated, not proven" : "follows from an annotation, not proven";
    case "unused":
      return "known, but held as any";
    case "partly":
      return "one of these, held as any";
    case "source any":
      return known.open || known.types.size === 0
        ? "any in the source"
        : `any in the source, holds ${typeName(known, kind)}`;
    case "open":
      return describe(known.open!, node);
    case "unreached":
      return "no value ever reaches it";
  }
}

function describe({ reason, at }: Open, spot: ts.Node): string {
  const text = (api.isParameter(at) ? at.name : at).getText().replace(/\s+/g, " ");
  const excerpt = text.length > MAX_EXCERPT ? `${text.slice(0, MAX_EXCERPT)}…` : text;
  return at === spot || excerpt === reason ? reason : `${reason}, ${excerpt}`;
}

const lineAt = (node: ts.Node, at: number): number => node.getSourceFile().getLineAndCharacterOfPosition(at).line + 1;

const noteAt = (node: ts.Node): number => (isFunction(node) ? closingParenthesis(node) : node.getStart());

function nameOf(node: ts.Node): string {
  if (!isFunction(node)) return (node as ts.NamedDeclaration).name!.getText();
  const holder = node.parent;
  const name =
    node.name ?? (api.isVariableDeclaration(holder) || api.isPropertyAssignment(holder) ? holder.name : undefined);
  if (name) return `${name.getText()}()`;
  return api.isBinaryExpression(holder) && holder.right === node ? `${holder.left.getText()}()` : "result";
}

/** Where the parameter list ends: at its parenthesis, or behind the bare parameter of an arrow function. */
function closingParenthesis(fn: ts.SignatureDeclaration): number {
  const parenthesis = fn.getChildren().find(({ kind }) => kind === api.SyntaxKind.CloseParenToken);
  return parenthesis?.end ?? fn.parameters.end;
}

const isBareParameter = (node: ts.Node): boolean =>
  api.isParameter(node) &&
  api.isArrowFunction(node.parent) &&
  !node.parent.getChildren().some(({ kind }) => kind === api.SyntaxKind.CloseParenToken);

type Place = (type: string) => { at: number; text: string }[];

/** How an annotation is written at `node`, or undefined where TypeScript allows none. */
function annotationPlace(node: Spot["node"], text: string): Place | undefined {
  if (isFunction(node)) return (type) => [{ at: closingParenthesis(node), text: `: ${type}` }];
  if (api.isParameter(node) && isBareParameter(node))
    return (type) => [
      { at: node.getStart(), text: "(" },
      { at: node.end, text: `: ${type})` },
    ];
  if (api.isParameter(node) || (api.isVariableDeclaration(node) && !isLoopHead(node))) {
    const { end } = node.name;
    return (type) => [{ at: text[end] === "?" ? end + 1 : end, text: `: ${type}` }];
  }
  return undefined;
}

const isLoopHead = ({ parent: { parent } }: ts.VariableDeclaration): boolean =>
  api.isForInStatement(parent) || api.isForOfStatement(parent);
