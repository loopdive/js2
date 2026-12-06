// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The select-stage refusals of a class on the Prepared whole-program path: what its value path (`class-values.ts`)
 * does not take yet, refused by name before any body is lowered, so no unit is claimed and then withdrawn.
 *
 * - (#7488) A definition that runs code (an `extends` clause, a computed key, a decorator) or (#7500) an exported
 *   class.
 * - (#7840) A class takes part in the value path when it has member units, a read of its binding, or is an expression.
 *   Such a class is refused when it is not a top-level declaration or an expression in top-level code of a program's
 *   only source (#7842), off the standalone native lane, or for a member the path does not make yet: an accessor or a
 *   static member (#7841), a computed key (#7842), a field, a static block, a private name, or a generator or async
 *   method. A read of its binding must follow the class statement (its TDZ, #7842), and nothing may write it.
 * - (#7840) A class's constructor runs only under `new`: a call without it throws a TypeError (§10.2.1 step 2), which
 *   needs the new.target protocol (#7844). Until then each read of a class binding is a `new` callee or the receiver
 *   of a read of one of the class's own keys (`prototype`, `name`, `length`): any other key may be one the program
 *   gives Function.prototype or Object.prototype (`Object.prototype.k = function () { return this; }`), whose value
 *   is the class again. A member that reads `new.target` is refused by name. In a program that holds a class value, a
 *   `constructor` key read, through which an instance or a prototype reaches the class, is held to the same rule or
 *   strictly compared, and so is every `"constructor"` string in expression position. A computed key whose value is
 *   `"constructor"` (`C.prototype[k]`, `Object.getOwnPropertyDescriptor(C.prototype, k).value`) stays a hole until
 *   #7844.
 */
import { ts } from "../ts-api.js";
import { isNonReferenceName, occurrenceIsWriteTarget, stripParens } from "../shared/binding-writes.js";
import { isStrictEqualityOperator } from "./analysis/operand-admissibility.js";
import type { IrUnsupportedCode } from "../shared/contracts/ir-preparation-failure.js";
import type { IrUnitInventory, IrUnitRecord } from "../shared/contracts/ir-unit-inventory.js";
import { classDefinitionExpressions, type ClassDefinitionExpression } from "./class-definition-expressions.js";
import { isClassMemberDeclaration } from "./class-values.js";
import { isClassDefinition } from "../shared/class-syntax.js";
import type { IrClassId } from "./identity.js";
import { preparedBindingRewritten } from "./module-binding-script-var.js";
import type { IrPlanningIdentityContext } from "./planning-identity.js";

const EVALUATED = {
  decorator: "a decorator",
  extends: "its extends clause",
  "computed-key": "a computed key",
} as const;

/** The own keys of a class's constructor a read may name in step 1; #7841's static members widen the list. */
const CLASS_VALUE_KEYS: ReadonlySet<string> = new Set(["prototype", "name", "length"]);

export interface ClassRefusal {
  readonly code: IrUnsupportedCode;
  readonly detail: string;
}

/** A class refusal and the class it is located at (its constructor unit). */
export interface LocatedClassRefusal {
  readonly node: ts.ClassLikeDeclaration;
  readonly refusal: ClassRefusal;
}

/**
 * A key that evaluates nothing. Syntactic on purpose: `[('x')]` and `[-1]` evaluate nothing either, and are still
 * refused, because admitting them means evaluating expressions here, which is the lowering this rule stands in for.
 */
function isLiteralKey(expression: ts.Expression): boolean {
  return (
    ts.isStringLiteral(expression) || ts.isNumericLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression)
  );
}

type EvaluatingExpression = ClassDefinitionExpression & { readonly kind: keyof typeof EVALUATED };

function runsCode(entry: ClassDefinitionExpression): entry is EvaluatingExpression {
  if (entry.kind === "implements") return false;
  return entry.kind !== "computed-key" || !isLiteralKey(entry.expression);
}

const className = (node: ts.ClassLikeDeclaration) =>
  node.name?.text ?? (ts.isClassDeclaration(node) ? "<anonymous default class>" : "<anonymous class>");

/** (#7500) An exported class: its export is its value, which #7842 plans. */
const exported = (name: string): ClassRefusal => ({
  code: "class-export-unsupported",
  detail: `class ${name} is exported, and the Prepared path has no class value to export`,
});

/** (#7488, #7500) A class whose definition runs code, or an exported class declaration. */
export function classDefinitionRefusal(node: ts.ClassLikeDeclaration): ClassRefusal | undefined {
  const name = className(node);
  const entry = classDefinitionExpressions(node).find(runsCode);
  if (entry)
    return {
      code: "class-definition-evaluation",
      detail: `class ${name} evaluates ${EVALUATED[entry.kind]} at its definition, which no Prepared body lowers`,
    };
  // `export class C` aliases the export to the class's constructor callable, which no Prepared producer plans.
  if (
    ts.isClassDeclaration(node) &&
    node.name &&
    ts.getModifiers(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
  )
    return exported(name);
  return undefined;
}

/** The class's constructor unit: explicit, or implicit (a root support unit when nothing else owns it). */
export function constructorUnit(inventory: IrUnitInventory, classId: IrClassId | undefined): IrUnitRecord | undefined {
  return inventory.allUnits.find(
    (unit) =>
      unit.lexicalOwnerId === classId &&
      (unit.kind === "class-constructor" || unit.kind === "class-implicit-constructor"),
  );
}

/** What the class value rules read of the program. */
export interface ClassValueProgram {
  readonly checker: ts.TypeChecker;
  readonly identity: IrPlanningIdentityContext;
  /** Closures are function objects: the standalone native lane (`source-dynamic-contracts.ts`). */
  readonly functionObjects: boolean;
}

/** (#7840) The first class of `file`, in source order, whose value the path does not make yet. */
export function classValueRefusal(program: ClassValueProgram, file: ts.SourceFile): LocatedClassRefusal | undefined {
  const classes: ts.ClassLikeDeclaration[] = [];
  const collect = (node: ts.Node): void => {
    if (isClassDefinition(node)) classes.push(node);
    ts.forEachChild(node, collect);
  };
  collect(file);
  // Another source (a literal eval's or `Function` site's text included) may read any class, which no rule here sees.
  const alone = program.identity.sourceFileBySourceId.size === 1;
  let value: ts.ClassLikeDeclaration | undefined;
  for (const node of classes) {
    const reads = bindingReads(program.checker, node);
    if (reads === undefined && alone) continue;
    value ??= node;
    const refusal = classRefusal(program, file, node, reads ?? { reads: [], written: false }, alone);
    if (refusal) return { node, refusal };
  }
  if (!value) return undefined;
  const key = programKeyRefusal(file);
  return key && { node: value, refusal: key };
}

function classRefusal(
  program: ClassValueProgram,
  file: ts.SourceFile,
  node: ts.ClassLikeDeclaration,
  reads: ClassBindingReads,
  alone: boolean,
): ClassRefusal | undefined {
  const name = className(node);
  const unsupported = (detail: string): ClassRefusal => ({
    code: "class-value-unsupported",
    detail: `class ${name} ${detail}`,
  });
  const definition = classDefinitionRefusal(node);
  if (definition) return definition;
  if (!program.functionObjects) return unsupported("is a value only where functions are objects (standalone)");
  if (!alone) return unsupported("is in a program of more than one source, where another source may read it (#7842)");
  const placement = misplaced(node);
  if (placement) return unsupported(`is ${placement}, where the Prepared path makes no class value yet (#7842)`);
  if (reads.reads.length > 0 && !program.identity.moduleInitUnitIdBySourceFile.has(file))
    return unsupported("is read in a script that runs no top-level code, which makes no class value");
  const member = node.members.map((element) => memberRefusal(program.identity, element)).find(Boolean);
  if (member) return unsupported(`has ${member}, which the Prepared path does not define yet`);
  if (reads.written) return unsupported("has a binding the program writes (#7842)");
  const early = ts.isClassDeclaration(node) ? reads.reads.find((read) => !readsAfterDefinition(read, node)) : undefined;
  if (early)
    return unsupported(`is read before its definition may have run (\`${early.parent.getText()}\`, its TDZ: #7842)`);
  const target = newTargetRead(node);
  if (target)
    return unsupported(`reads \`${target.getText()}\` in a member, which needs the new.target protocol (#7844)`);
  const inner =
    node.name && ts.isClassExpression(node)
      ? symbolReads(program.checker, program.checker.getSymbolAtLocation(node.name), node, node.name)[0]
      : undefined;
  if (inner)
    return unsupported(`reads its inner name binding (\`${inner.parent.getText()}\`), which is not made yet (#7842)`);
  const use = reads.reads.find((read) => !isConstructOrMemberRead(read));
  // `export default C` exports the class value, the export #7842 plans (`export { C }` refuses at its specifier).
  if (use && ts.isExportAssignment(use.parent)) return exported(name);
  return use && valueUse(`class ${name}: \`${use.parent.getText()}\``);
}

/** (#7844) A use of a class value the step does not take: it may call the constructor without `new`. */
function valueUse(what: string): ClassRefusal {
  return {
    code: "class-value-unsupported",
    detail: `${what} may call a class constructor without \`new\`, whose TypeError needs the new.target protocol (#7844)`,
  };
}

/**
 * The reads of a class's value: a declaration's binding's, or the binding a class expression initializes, or the
 * expression itself in any other position. Undefined: the class takes no part in the value path (an unread
 * declaration without member units, which evaluates nothing observable).
 */
interface ClassBindingReads {
  readonly reads: readonly ts.Node[];
  readonly written: boolean;
}

function bindingReads(checker: ts.TypeChecker, node: ts.ClassLikeDeclaration): ClassBindingReads | undefined {
  const site = ts.isClassExpression(node) ? outermost(node) : undefined;
  const name = ts.isClassDeclaration(node)
    ? node.name
    : site &&
        ts.isVariableDeclaration(site.parent) &&
        site.parent.initializer === site &&
        ts.isIdentifier(site.parent.name)
      ? site.parent.name
      : undefined;
  if (!name) return site ? { reads: [site], written: false } : membersOnly(node);
  const reads = symbolReads(checker, checker.getSymbolAtLocation(name), name.getSourceFile(), name);
  if (ts.isClassDeclaration(node) && reads.length === 0) return membersOnly(node);
  return { reads, written: preparedBindingRewritten(checker, name) };
}

const membersOnly = (node: ts.ClassLikeDeclaration): ClassBindingReads | undefined =>
  node.members.some(isClassMemberDeclaration) ? { reads: [], written: false } : undefined;

const outermost = (node: ts.Expression): ts.Expression => {
  let current = node;
  while (ts.isParenthesizedExpression(current.parent)) current = current.parent;
  return current;
};

/** Where the class is, when that is not a top-level declaration or an expression outside every function. */
function misplaced(node: ts.ClassLikeDeclaration): string | undefined {
  if (ts.isClassDeclaration(node))
    return ts.isSourceFile(node.parent) ? undefined : "declared inside a block or function";
  const owner = ts.findAncestor(node.parent, (ancestor) => ts.isFunctionLike(ancestor) || ts.isClassLike(ancestor));
  return owner ? "defined inside a function or class" : undefined;
}

/** A member the value path does not define yet; a TypeScript signature or index signature defines nothing. */
function memberRefusal(identity: IrPlanningIdentityContext, member: ts.ClassElement): string | undefined {
  if (ts.isSemicolonClassElement(member) || ts.isIndexSignatureDeclaration(member)) return undefined;
  if (ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)) return "an accessor (#7841)";
  if (ts.isPropertyDeclaration(member)) return "a field";
  if (ts.isClassStaticBlockDeclaration(member)) return "a static block";
  if (!ts.isMethodDeclaration(member) && !ts.isConstructorDeclaration(member)) return `a ${ts.SyntaxKind[member.kind]}`;
  if (!member.body) return undefined;
  if (ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Static) return "a static method (#7841)";
  if (ts.isConstructorDeclaration(member))
    return member.parameters.some(
      (parameter) => ts.getCombinedModifierFlags(parameter) & ts.ModifierFlags.ParameterPropertyModifier,
    )
      ? "a parameter property"
      : unitless(identity, member);
  if (member.name && ts.isComputedPropertyName(member.name)) return "a computed key (#7842)";
  if (ts.isPrivateIdentifier(member.name)) return "a private name";
  if (member.asteriskToken) return "a generator method";
  if (ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Async) return "an async method";
  return unitless(identity, member);
}

const unitless = (identity: IrPlanningIdentityContext, member: ts.ClassElement): string | undefined => {
  const unitId = identity.unitIdByDeclaration.get(member);
  return unitId && identity.terminalByUnitId.has(unitId)
    ? undefined
    : "a member the unit inventory gives no unit of its own (a nested class's members are units only in its bounded shape, `isBoundedPreparedNestedOrdinaryClass`; #7842)";
};

/**
 * A read that runs after the class statement: inside the class's own body (whose code runs only after the class
 * exists), or in a later top-level statement outside every function declaration, which may run earlier when hoisted.
 */
function readsAfterDefinition(read: ts.Node, declaration: ts.ClassDeclaration): boolean {
  if (ts.findAncestor(read, (ancestor) => ancestor === declaration)) return true;
  if (ts.findAncestor(read, ts.isFunctionDeclaration)) return false;
  const statement = ts.findAncestor(read, (ancestor) => ts.isSourceFile(ancestor.parent))!;
  return statement.pos >= declaration.end;
}

/**
 * The reads of `symbol` under `root` but `exclude` (its declaring name). The `target` of a `new.target` is no read: the
 * checker resolves it to the enclosing class ({@link newTargetRead} refuses it by name).
 */
function symbolReads(
  checker: ts.TypeChecker,
  symbol: ts.Symbol | undefined,
  root: ts.Node,
  exclude: ts.Identifier,
): ts.Identifier[] {
  const reads: ts.Identifier[] = [];
  const visit = (child: ts.Node): void => {
    if (
      ts.isIdentifier(child) &&
      child !== exclude &&
      !isNonReferenceName(child) &&
      !ts.isMetaProperty(child.parent) &&
      checker.getSymbolAtLocation(child) === symbol
    )
      reads.push(child);
    ts.forEachChild(child, visit);
  };
  visit(root);
  return reads;
}

/** A `new.target` of a member of `node` (also inside an arrow, whose `new.target` is its member's). */
function newTargetRead(node: ts.ClassLikeDeclaration): ts.MetaProperty | undefined {
  let found: ts.MetaProperty | undefined;
  const visit = (child: ts.Node): void => {
    if (found || (ts.isFunctionLike(child) && !ts.isArrowFunction(child)) || ts.isClassLike(child)) return;
    if (ts.isMetaProperty(child) && child.keywordToken === ts.SyntaxKind.NewKeyword) found = child;
    else ts.forEachChild(child, visit);
  };
  for (const member of node.members) if (isClassMemberDeclaration(member)) ts.forEachChild(member, visit);
  return found;
}

/** `new C(…)`, or `C.k` / `C["k"]` read (not written) where `k` is one of the class's own keys. */
function isConstructOrMemberRead(read: ts.Node): boolean {
  const { parent } = read;
  if (ts.isNewExpression(parent)) return parent.expression === read;
  const key = ts.isPropertyAccessExpression(parent)
    ? parent.name.text
    : ts.isElementAccessExpression(parent) && ts.isStringLiteralLike(stripParens(parent.argumentExpression))
      ? (stripParens(parent.argumentExpression) as ts.StringLiteralLike).text
      : undefined;
  return (
    key !== undefined &&
    (parent as ts.AccessExpression).expression === read &&
    CLASS_VALUE_KEYS.has(key) &&
    !occurrenceIsWriteTarget(parent)
  );
}

/**
 * (#7844) In a program that holds a class value, the first key read that may reach a class: an `o.constructor` read
 * whose value goes anywhere but a strict equality operand (`==` converts, and ToPrimitive may call it), a `new` callee
 * or a read of one of the class's own keys ({@link isConstructOrMemberRead}); or any `"constructor"` string in
 * expression position, parentheses and commas aside, but the key of such an element read (`o["constructor"]`): as an
 * argument (`Reflect.get(o, "constructor")`, `.apply(null, [o, "constructor"])`) its value goes where no rule follows.
 * The harness's `thrown.constructor !== E` and `thrown.constructor.name` reach none. A class binding itself as an
 * equality operand is refused before this ({@link classRefusal}). A computed key that is `"constructor"` (`o[k]`) is
 * a known hole until #7844: refusing every computed element read costs every class row, through the harness's `b[i]`.
 */
function programKeyRefusal(file: ts.SourceFile): ClassRefusal | undefined {
  let found: ClassRefusal | undefined;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isPropertyAccessExpression(node) && node.name.text === "constructor" && !isComparedOrRead(node))
      found = valueUse(`a \`constructor\` key read (\`${node.getText()}\`)`);
    else if (isConstructorKeyLiteral(node) && !isAdmittedElementKey(node))
      found = valueUse(`a \`"constructor"\` key (\`${outermost(node).parent.getText()}\`)`);
    else if (destructuresConstructor(node)) found = valueUse(`a \`constructor\` destructuring (\`${node.getText()}\`)`);
    else ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** A `"constructor"` string in expression position: not a declared name (`{ "constructor": v }`) nor a type. */
function isConstructorKeyLiteral(node: ts.Node): node is ts.StringLiteralLike {
  if (!ts.isStringLiteralLike(node) || node.text !== "constructor") return false;
  const { parent } = node;
  return (
    (parent as { readonly name?: ts.Node }).name !== node &&
    !ts.isLiteralTypeNode(parent) &&
    !ts.isImportDeclaration(parent) &&
    !ts.isExportDeclaration(parent) &&
    !ts.isExternalModuleReference(parent)
  );
}

/** A pattern element that reads a `constructor` key: `var { constructor: K } = o`, `({ constructor } = o)`. */
function destructuresConstructor(node: ts.Node): boolean {
  const key = (element: ts.PropertyName | ts.BindingName | undefined) =>
    element !== undefined &&
    (ts.isIdentifier(element) || ts.isStringLiteralLike(element)) &&
    element.text === "constructor";
  if (ts.isBindingElement(node)) return key(node.propertyName ?? node.name);
  return (
    (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) &&
    key(node.name) &&
    occurrenceIsWriteTarget(node.parent)
  );
}

/** The key of an element read `o["constructor"]`, parentheses aside, whose value is compared or read. */
function isAdmittedElementKey(key: ts.Expression): boolean {
  const access = outermost(key).parent;
  return (
    ts.isElementAccessExpression(access) && stripParens(access.argumentExpression) === key && isComparedOrRead(access)
  );
}

function isComparedOrRead(read: ts.Node): boolean {
  const { parent } = read;
  return (
    (ts.isBinaryExpression(parent) && isStrictEqualityOperator(parent.operatorToken.kind)) ||
    isConstructOrMemberRead(read)
  );
}
