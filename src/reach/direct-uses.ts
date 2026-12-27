// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9859) What a file asks for by a name that it spells: global names and modules. This reads the text as it stands, also
 * code that may never run, and follows no value.
 */
import { isWrapperName, memberName, type WrapperNames } from "../cjs-wrapper-names.js";
import { isTested } from "../compiler/typed-operations.js";
import { isGlobalObjectName } from "../ir/analysis/object-flow/audit.js";
import { nameBoundBelow } from "../ir/analysis/ast-scope.js";
import { isNonReferenceName, isTypePosition } from "../shared/binding-writes.js";
import { isOperandUse } from "../shared/intrinsic-prototype-writes.js";
import { ts } from "../ts-api.js";
import { type Reach, reachOfGlobal, reachOfModule, reachOfProcess } from "./capabilities.js";
import { type LinkedFile, MADE_UP, requestsOf } from "./link-package.js";

/** Takes what was found, and the places where nothing can be said. */
export interface Notes {
  reach(reach: Reach): void;
  unknown(what: string, at: ts.Node): void;
}

const WRAPPER: ReadonlySet<string> = new Set(["require", "module", "exports", "__filename", "__dirname", "arguments"]);
const ALTERNATIVES: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
]);
/** What `cjs-wrapper-names.ts` reports, and leads to no other module. */
const HARMLESS = /^(__filename|__dirname|module\.(filename|id|isPreloading|loaded|path|paths))$/;
/** Members of `module` that `cjs-wrapper-names.ts` reads or reports, and those that only a bundler or a browser has. */
const MODULE_MEMBER = /^(exports|require|parent|children|filename|id|isPreloading|loaded|path|paths|hot|nodeType)$/;

export function noteDirectUses(linked: LinkedFile, notes: Notes): void {
  const { file, source, names } = linked;
  // An error of the parser, or a name that `link-package.ts` uses, would make the analysis see another program.
  const [error] = (source as unknown as { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics;
  if (error) notes.unknown("js2 cannot parse the file", source);
  if (file.text.includes(MADE_UP)) notes.unknown(`the file uses names that start with ${MADE_UP}`, source);
  for (const specifier of requestsOf(linked)) noteModule(specifier, linked, notes);
  for (const { at, specifier } of linked.lateRequests) {
    if (specifier !== undefined) noteModule(specifier, linked, notes);
    else notes.unknown("imports a module whose name is made at run time", at);
  }
  if (names) noteLoaderUses(names, source, notes);
  // Each element is a call of a function that a setting of the build names.
  const isElement = (node: ts.Node): boolean => ts.isJsxOpeningLikeElement(node) || ts.isJsxFragment(node);
  const visit = (node: ts.Node): void => {
    if (isTypePosition(node)) return;
    if (isElement(node)) notes.unknown("makes JSX elements", node);
    if (names && isWrapperName(node, "module", source)) noteModuleObject(node, notes);
    else if (ts.isIdentifier(node) && !isJsxName(node)) noteName(node, names !== undefined, notes);
    if (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword) noteImportMeta(node, notes);
    ts.forEachChild(node, visit);
  };
  visit(source);
}

/** The name of an attribute, or of an element that is no variable, such as `div`. */
const isJsxName = ({ parent, text }: ts.Identifier): boolean =>
  ts.isJsxAttribute(parent) ||
  ((ts.isJsxOpeningLikeElement(parent) || ts.isJsxClosingElement(parent)) && /^[a-z]/.test(text));

function noteModule(specifier: string, { file, source }: LinkedFile, notes: Notes): void {
  const target = file.target(specifier);
  if (target) {
    if ("package" in target) notes.reach(`packages: ${target.package}`);
    return;
  }
  const reached = reachOfModule(specifier);
  if (reached) for (const each of reached) notes.reach(each);
  else if (/^[./#]|^\w+:/.test(specifier)) notes.unknown(`loads ${specifier}, which is not in the build`, source);
  else notes.reach(`packages: ${specifier} (not linked)`);
}

function noteLoaderUses({ passesRequire, unsupported, mainReads }: WrapperNames, source: ts.SourceFile, notes: Notes) {
  if (passesRequire) notes.unknown("requires a module whose name is made at run time", source);
  for (const { node, what } of unsupported) if (!HARMLESS.test(what)) notes.unknown(`uses ${what}`, node);
  for (const node of mainReads) if (!isCompared(node)) notes.unknown("uses require.main", node);
}

/** Its class loads any module, and `module.parent` and `module.children` lead to those that are loaded. */
function noteModuleObject(module: ts.Identifier, notes: Notes): void {
  const member = memberName(module.parent);
  if (member === undefined && !isOnlyTested(module)) notes.unknown("uses module as a whole", module);
  if (member !== undefined && !MODULE_MEMBER.test(member)) notes.unknown(`uses module.${member}`, module);
}

/** Nothing gets the value where there is one, as in `module && module.exports`, but not in `module || other`. */
function isOnlyTested(node: ts.Expression): boolean {
  const { parent } = node;
  if (isOperandUse(parent)) return true;
  const isAlternative = ts.isBinaryExpression(parent) && ALTERNATIVES.has(parent.operatorToken.kind);
  return isTested(isAlternative ? parent : node);
}

const isCompared = ({ parent }: ts.Node): boolean =>
  ts.isBinaryExpression(parent) && /^[!=]==?$/.test(parent.operatorToken.getText());

/** `a` in `const { a: b } = …`, `import { a as b }` and `new.target`. */
function isKeyOfPattern(name: ts.Identifier): boolean {
  const { parent } = name;
  if (ts.isBindingElement(parent) || ts.isImportSpecifier(parent)) return parent.propertyName === name;
  return ts.isMetaProperty(parent) || ts.isNamespaceExport(parent) || ts.isImportAttribute(parent);
}

function noteName(name: ts.Identifier, isCommonJs: boolean, notes: Notes): void {
  const { text, parent } = name;
  if (isNonReferenceName(name) || isKeyOfPattern(name) || nameBoundBelow(name, text, undefined)) return;
  // `typeof fetch` asks only whether there is one.
  if (ts.isTypeOfExpression(parent)) return;
  // `export { a as b }` reads `a`, and nothing where the names are those of another module.
  if (ts.isExportSpecifier(parent) && (parent.parent.parent.moduleSpecifier || parent.propertyName !== name)) return;
  if (text === "undefined" || text === "arguments" || (isCommonJs && WRAPPER.has(text))) return;
  // The analysis says which globals the code gets from it.
  if (isGlobalObjectName(text)) return;
  if (text !== "process") for (const each of reachOfGlobal(text)) notes.reach(each);
  else noteProcess(name, notes);
}

function noteImportMeta(meta: ts.MetaProperty, notes: Notes): void {
  const member = memberName(meta.parent);
  if (member === undefined) notes.unknown("uses import.meta as a whole", meta);
  else if (!/^(url|dirname|filename|main|resolve)$/.test(member)) notes.reach(`environment: import.meta.${member}`);
}

function noteProcess(name: ts.Node, notes: Notes): void {
  const member = memberName(name.parent);
  const isOfProcess = member !== undefined && (name.parent as ts.AccessExpression).expression === name;
  if (isOfProcess) for (const each of reachOfProcess(member)) notes.reach(each);
  else notes.unknown("uses process as a whole", name);
}
