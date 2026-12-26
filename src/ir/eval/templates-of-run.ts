// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The tagged templates of a text that may run more than once. Each run parses the text anew, so its sites are new ones
 * with template objects of their own (§13.2.8.4), while a site of the program has one for all of its runs. The tag of such
 * a text is called with an object that a `let` of the run holds from the site's first evaluation on.
 */
import { applyEdits, insertion, ownTextMark, type TextEdit } from "../../shared/written-over-source.js";
import { templateTexts } from "../../shared/template-texts.js";
import { isStringStatement } from "../../shared/use-strict-directive.js";
import { ts } from "../../ts-api.js";
import { type EvalRewrite, heldBuiltin } from "./eval-rewrite.js";
import { WRITTEN_NAME_PREFIX } from "./written-names.js";

/** A text without its tagged templates. */
export interface TemplatesOfRun {
  readonly text: string;
  /** The names of the objects, which each run of the text declares. */
  readonly names: readonly string[];
}

/**
 * `text` with its tags called. The one declaration of a text that is a `"function"` gets the text it answers from the
 * caller; another function without a place for that text (`ownTextMark`) keeps its templates.
 */
export function withoutTemplates(text: string, rewrite: EvalRewrite, kind?: "function"): TemplatesOfRun {
  if (!text.includes("`")) return { text, names: [] };
  const file = parsedText(text);
  const names: string[] = [];
  const edits: TextEdit[] = [];
  const visit = (node: ts.Node): void => {
    const before = names.length;
    const answersText = (ts.isFunctionLike(node) || ts.isClassLike(node)) && !(kind && node === file.statements[0]);
    const mark = answersText ? ownTextMark(node) : undefined;
    if (answersText && !mark) return;
    if (ts.isTaggedTemplateExpression(node)) {
      const name = `${WRITTEN_NAME_PREFIX}template_${names.length}`;
      names.push(name);
      edits.push(...callOfTag(node, `${name} ??= ${templateObject(node.template, rewrite)}`));
    }
    ts.forEachChild(node, visit);
    if (mark && names.length > before) edits.push(mark);
  };
  visit(file);
  return { text: applyEdits(text, edits), names };
}

/** The same as one text, which declares the names itself. */
export function textWithOwnTemplates(text: string, rewrite: EvalRewrite): string {
  const written = withoutTemplates(text, rewrite);
  if (written.names.length === 0) return text;
  const first = parsedText(written.text).statements.find((statement) => !isStringStatement(statement))!;
  return applyEdits(written.text, [insertion(first.getStart(), declarationOf(written))]);
}

/** Whether `text` holds a tagged template. */
export function holdsTemplate(text: string): boolean {
  const isHeld = (node: ts.Node): boolean =>
    ts.isTaggedTemplateExpression(node) || ts.forEachChild(node, isHeld) === true;
  return text.includes("`") && isHeld(parsedText(text));
}

export const declarationOf = ({ names }: TemplatesOfRun): string => `let ${names.join(", ")}; `;

/** The edits that make `` tag`a${b}c` `` the call `tag(object, (b))`, whose `this` is the same. */
function callOfTag(node: ts.TaggedTemplateExpression, object: string): readonly TextEdit[] {
  const { substitutions } = templateTexts(node.template);
  const [open, close] = isConstructed(node) ? ["(", "))"] : ["", ")"];
  const values = substitutions.flatMap((source) => [insertion(source.getStart(), "("), insertion(source.end, ")")]);
  const between = substitutions.map((source, index) => ({
    pos: index === 0 ? node.tag.end : substitutions[index - 1]!.end,
    end: source.getStart(),
    text: index === 0 ? `(${object}, ` : ", ",
  }));
  const last = substitutions.at(-1);
  return [
    insertion(node.getStart(), open),
    ...values,
    ...between,
    { pos: last?.end ?? node.tag.end, end: node.end, text: last ? close : `(${object}${close}` },
  ];
}

/** Whether `new` constructs the value of `node`, or of a member of it: the arguments of a call would be those of `new`. */
function isConstructed(node: ts.Expression): boolean {
  const { parent } = node;
  if (ts.isNewExpression(parent)) return parent.expression === node;
  const isObject =
    (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === node;
  return (isObject || (ts.isTaggedTemplateExpression(parent) && parent.tag === node)) && isConstructed(parent);
}

/** The template object, made by what the built-ins were before the program's first statement. */
function templateObject(template: ts.TemplateLiteral, rewrite: EvalRewrite): string {
  const { cooked, raw } = templateTexts(template);
  const array = (texts: readonly (string | undefined)[]): string =>
    `[${texts.map((text) => (text === undefined ? "void 0" : JSON.stringify(text))).join(", ")}]`;
  const freeze = heldBuiltin(rewrite, "Object.freeze");
  const define = heldBuiltin(rewrite, "Object.defineProperty");
  // Frozen, because the checker reports `__proto__` in a literal that is the descriptor itself.
  const descriptor = `${freeze}({ __proto__: null, value: ${freeze}(${array(raw)}) })`;
  return `${freeze}(${define}(${array(cooked)}, "raw", ${descriptor}))`;
}

export const parsedText = (text: string): ts.SourceFile =>
  ts.createSourceFile("text.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
