// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9317) Classes that extend a function constructor: `class F extends Function {}` and `new F("return 1")`. Its
 * `super(…)` makes a function of texts whose [[Prototype]] comes from new.target (§20.2.1.1.1). Where the texts are
 * known, the constructor returns the function that they make instead, with that prototype. This is the same where the
 * `super(…)` ends the constructor and the class defines nothing on its instances: a returned object is the result of
 * the `new`. A `super(…)` with other texts stays, and the program aborts there.
 *
 * A heritage that names the global `Function` becomes a constant with that value, so that select takes the class.
 */
import { classHeritage, isClassConstructor, isStaticElement } from "../../shared/class-syntax.js";
import { nodesOf } from "../../shared/syntax-nodes.js";
import { insertion, type TextEdit } from "../../shared/written-over-source.js";
import { ts } from "../../ts-api.js";
import { type EvalRewrite, heldAtScriptStart } from "./eval-rewrite.js";
import { isBuiltInFunction } from "./eval-value-calls.js";
import { functionConstructor, functionOfHeld, keywordOfConstructor } from "./function-constructor-calls.js";
import type { FunctionKeyword } from "./function-kinds.js";
import { argumentTexts, type FunctionSite } from "./function-site-texts.js";
import { hidesGlobal } from "./sloppy-function-call.js";
import { WRITTEN_NAME_PREFIX } from "./written-names.js";

const TEXTS = `${WRITTEN_NAME_PREFIX}texts`;

/** The edits of the class `node`; none where it extends no function constructor, or is not served. */
export function functionSubclassEdits(node: ts.ClassLikeDeclaration, rewrite: EvalRewrite): readonly TextEdit[] {
  const { isBuiltin } = rewrite.facts;
  const heritage = classHeritage(node);
  const keyword = heritage && keywordOfHeritage(heritage, isBuiltin);
  const file = node.getSourceFile();
  if (!keyword || hidesGlobal(file, "Object")) return [];
  const known = constructorEdit(node, keyword, rewrite);
  return [
    // Any other spelling is a guess, which the constructor tests where it runs.
    ...(isBuiltInFunction(heritage, isBuiltin)
      ? [{ pos: heritage.getStart(), end: heritage.end, text: functionConstructor(keyword, file, rewrite) }]
      : []),
    ...(known ? [...(node.name ? [] : [insertion(node.heritageClauses!.pos, ` ${classNameOf(node)}`)]), known] : []),
  ];
}

/**
 * The name of `node`, or the one it can get: that of the `const` it is the value of, whose name the class has already,
 * where no code of the class, nor a text that it runs, would find its own binding in place of the constant.
 */
function classNameOf(node: ts.ClassLikeDeclaration): string | undefined {
  if (node.name) return node.name.text;
  const { parent } = node;
  if (!ts.isVariableDeclaration(parent) || !ts.isIdentifier(parent.name) || !(parent.parent.flags & ts.NodeFlags.Const))
    return undefined;
  const { text } = parent.name;
  const mayName = (at: ts.Node): boolean =>
    ts.isIdentifier(at)
      ? at.text === text || at.text === "eval"
      : (ts.isStringLiteralLike(at) || ts.isTemplateLiteralToken(at)) && at.text.includes(text);
  return nodesOf(node, (at): at is ts.Node => mayName(at)).length > 0 ? undefined : text;
}

/** What makes the constructor of `node` return the functions of the known texts while the class extends what `keyword` says. */
function constructorEdit(
  node: ts.ClassLikeDeclaration,
  keyword: FunctionKeyword,
  rewrite: EvalRewrite,
): TextEdit | undefined {
  const file = node.getSourceFile();
  const name = classNameOf(node);
  if (name === undefined || node.members.some(definesOnInstance)) return undefined;
  const whereParent = (then: string): string => {
    const parentOf = heldAtScriptStart(rewrite, "getPrototypeOf", "Object.getPrototypeOf");
    return `if (${parentOf}(${name}) === ${functionConstructor(keyword, file, rewrite)}) ${then}`;
  };
  const returned = (texts: readonly string[]): string | undefined => {
    const made = functionOfHeld(keyword, texts, file, rewrite);
    return made && `return ${heldAtScriptStart(rewrite, "heir", HEIR)}(${made}, new.target);`;
  };
  const own = node.members.find(isClassConstructor);
  if (own) {
    const last = finalSuper(own, name);
    const texts = last && argumentTexts(last, false);
    const made = texts && returned(texts);
    return made ? insertion(last.getStart(), `${whereParent(made)} `) : undefined;
  }
  const cases = textsOfInstances(file, name).flatMap((texts) => {
    const made = returned(texts);
    return made ? [`if (${areTexts(texts)}) ${made}`] : [];
  });
  if (cases.length === 0) return undefined;
  const convert = `for (let i = 0; i < ${TEXTS}.length; i++) ${TEXTS}[i] = \`\${${TEXTS}[i]}\`;`;
  const known = whereParent(`{ ${[convert, ...cases].join(" ")} }`);
  return insertion(node.members.pos, ` constructor(...${TEXTS}) { ${known} super(...${TEXTS}); } `);
}

/** The texts of `site` where it may make an instance of such a class, or is the `super(…)` of one. */
export function functionSubclassTexts(site: FunctionSite): readonly string[] {
  const { expression } = site;
  const extendsFunction = (node: ts.ClassLikeDeclaration | undefined): boolean => {
    const heritage = node && classHeritage(node);
    return heritage !== undefined && keywordOfHeritage(heritage, () => true) !== undefined;
  };
  const isSuper = expression.kind === ts.SyntaxKind.SuperKeyword;
  if (!isSuper && !(ts.isNewExpression(site) && ts.isIdentifier(expression))) return [];
  const texts = argumentTexts(site, false);
  if (!texts?.length) return [];
  const served = isSuper
    ? extendsFunction(ts.findAncestor(site, ts.isClassLike))
    : nodesOf(site.getSourceFile(), ts.isClassLike).some(
        (node) => classNameOf(node) === expression.getText() && extendsFunction(node),
      );
  return served ? texts : [];
}

const keywordOfHeritage = (
  heritage: ts.Expression,
  isBuiltin: (name: ts.Identifier) => boolean,
): FunctionKeyword | undefined =>
  isBuiltInFunction(heritage, isBuiltin) ? "function" : keywordOfConstructor(heritage);

/** `made` with the prototype that GetPrototypeFromConstructor finds; its own is the default one. */
const HEIR = `((set) => (made, { prototype }) =>
  typeof prototype === "function" || (typeof prototype === "object" && prototype !== null) ? set(made, prototype) : made
)(Object.setPrototypeOf)`;

/** A field or a private method, which the constructor defines once its `super(…)` returned. */
const definesOnInstance = (member: ts.ClassElement): boolean =>
  !isStaticElement(member) &&
  (ts.isPropertyDeclaration(member) || (member.name !== undefined && ts.isPrivateIdentifier(member.name)));

/**
 * The `super(…)` that ends `code`, a constructor, where no other code of it uses `this` or `super`, runs a text, or spells the
 * name of the class, which it may bind.
 */
function finalSuper(code: ts.ConstructorDeclaration, name: string): ts.CallExpression | undefined {
  const last = code.body?.statements.at(-1);
  const call = last && ts.isExpressionStatement(last) ? last.expression : undefined;
  if (!call || !ts.isCallExpression(call) || call.expression.kind !== ts.SyntaxKind.SuperKeyword) return undefined;
  const reaches = (node: ts.Node): boolean =>
    node.kind === ts.SyntaxKind.ThisKeyword ||
    (node.kind === ts.SyntaxKind.SuperKeyword && node !== call.expression) ||
    (ts.isIdentifier(node) && (node.text === "eval" || node.text === name)) ||
    ts.forEachChild(node, reaches) === true;
  return reaches(code) ? undefined : call;
}

/** The constant texts, distinct, that each `new` of a class called `name` passes. */
function textsOfInstances(file: ts.SourceFile, name: string): readonly (readonly string[])[] {
  const instances = nodesOf(file, ts.isNewExpression).filter(
    ({ expression }) => ts.isIdentifier(expression) && expression.text === name,
  );
  const texts = instances.flatMap((instance) => {
    const passed = argumentTexts(instance, false);
    return passed ? [[JSON.stringify(passed), passed] as const] : [];
  });
  return [...new Map(texts).values()];
}

const areTexts = (expected: readonly string[]): string =>
  [
    `${TEXTS}.length === ${expected.length}`,
    ...expected.map((text, index) => `${TEXTS}[${index}] === ${JSON.stringify(text)}`),
  ].join(" && ");
