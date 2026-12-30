// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The select-stage refusals of a class on the Prepared whole-program path: what its value path (`class-values.ts`)
 * does not take yet, refused by name before any body is lowered, so no unit is claimed and then withdrawn.
 *
 * - (#9161) A decorator the value path does not run (`decoratorRefusal`), or (#7500) an entry's exported class where the
 *   program's exports present no value.
 * - (#7840) A class takes part in the value path when it has members with code, a read of its binding, or is an
 *   expression, or where its program has another source, which may read it. Such a class is refused in a program with
 *   dynamic code, whose text may read it (#7842), off the standalone native lane, or for a member the path does not
 *   make yet: (#8336) a field `fieldRefusal` names or a static block `memberRefusal` names. (#8329) It may be
 *   anywhere: in a block, a function or another class. A read of its name tests the binding where
 *   it may come first: (#8825) a top-level declaration's, (#8925) its block's or (#9182) a nested class's own.
 * - (#7844) A class's constructor runs only under `new`: its function object's trampoline throws the TypeError on
 *   [[Call]] (§10.2.1 step 2, `liftTrampoline`), so any use of a class value is admitted, and a member reads its
 *   `new.target` (`this-binding.ts`). A member whose body lowering cannot take it is refused: one that (#7961) has a
 *   parameter its entry does not bind (`entryBindingRefusal`), reads `arguments`, or calls `eval` directly.
 */
import { partOf } from "../realm-library/program-parts.js";
import { anyNode } from "../../shared/identifier-positions.js";
import { ts } from "../../ts-api.js";
import { isDescendantOf } from "../../shared/identifier-positions.js";
import { materializesStableArguments, ownArgumentsObjectUse, readsOwnArgumentsEntry } from "../analysis/ast-scope.js";
import { rejectsLiteralEvalText } from "../eval/literal-eval-site.js";
import { isDirectEvalCall } from "../../shared/body-references-own-this.js";
import type { IrUnsupportedCode } from "../../shared/contracts/ir-preparation-failure.js";
import type { IrUnitInventory, IrUnitRecord } from "../../shared/contracts/ir-unit-inventory.js";
import { classDefinitionExpressions } from "./class-definition-expressions.js";
import { decoratorRefusal } from "./class-decorators.js";
import { isClassMemberDeclaration, type ClassMemberDeclaration } from "./class-values.js";
import {
  classHeritage,
  decoratorsOf,
  hasDecorators,
  isClassDefinition,
  isErasedField,
  isTopLevelClass,
  runsInitializer,
} from "../../shared/class-syntax.js";
import type { IrClassId } from "../identity.js";
import { realmConstructorId } from "../program/builtin-prototype-keys.js";
import {
  declaredClassReads,
  exportsClass,
  innerNameReads,
  keepsInnerName,
  readsAfterDefinition,
} from "./class-binding-reads.js";
import { type DynamicImports, importingParts } from "../modules/dynamic-imports.js";
import {
  exportLeavesProgram,
  exportsCarriers,
  type CarrierExportProgram,
} from "../functions/function-declaration-values.js";
import { entryBindingRefusal } from "../functions/parameter-entry-bindings.js";
import type { IrPlanningIdentityContext } from "../planning-identity.js";
import { libraryGlobals } from "../realm-library/program-parts.js";

export interface ClassRefusal {
  readonly code: IrUnsupportedCode;
  readonly detail: string;
}

/** A class refusal and the class it is located at (its constructor unit). */
export interface LocatedClassRefusal {
  readonly node: ts.ClassLikeDeclaration;
  readonly refusal: ClassRefusal;
}

const className = (node: ts.ClassLikeDeclaration) =>
  node.name?.text ?? (ts.isClassDeclaration(node) ? "<anonymous default class>" : "<anonymous class>");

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
  /** The sources that are a literal eval's or `Function` site's text: how they read a class, no rule here sees. */
  readonly dynamicTexts: ReadonlySet<ts.SourceFile>;
  /** (#8894) What the program's `import()` calls load. */
  readonly imports: DynamicImports;
  /** (#8825) The program whose entry's exports may present a class value (`exportsCarriers`). */
  readonly carrierExports: CarrierExportProgram;
}

/** (#7840) The first class of `file`, in source order, whose value the path does not make yet. */
export function classValueRefusal(
  program: ClassValueProgram,
  file: ts.SourceFile,
  programSources: readonly ts.SourceFile[],
): LocatedClassRefusal | undefined {
  const classes: ts.ClassLikeDeclaration[] = [];
  const collect = (node: ts.Node): void => {
    if (isClassDefinition(node)) classes.push(node);
    ts.forEachChild(node, collect);
  };
  collect(file);
  if (!classes.length) return undefined;
  // (#8373) A realm library is a program of its own. An importer may read a class its own source only exports.
  const sources = partOf(programSources, file);
  const alone = sources.length === 1;
  for (const node of classes) {
    const exported = exportsClass(program.checker, node);
    if (alone && !exported && !isClassValue(program, node)) continue;
    const refusal = classRefusal(program, sources, node, exported);
    if (refusal) return { node, refusal };
  }
  return undefined;
}

/** Whether an identifier of `node` is `name`. */
const names = (node: ts.Node, name: string): boolean =>
  (ts.isIdentifier(node) && node.text === name) || (ts.forEachChild(node, (child) => names(child, name)) ?? false);

function classRefusal(
  program: ClassValueProgram,
  sources: readonly ts.SourceFile[],
  node: ts.ClassLikeDeclaration,
  exported: boolean,
): ClassRefusal | undefined {
  const name = className(node);
  const unsupported = (detail: string): ClassRefusal => ({
    code: "class-value-unsupported",
    detail: `class ${name} ${detail}`,
  });
  const decorator = decoratorRefusal(node);
  if (decorator)
    return {
      code: "class-definition-evaluation",
      detail: `class ${name} has ${decorator}, which the Prepared path does not run`,
    };
  if (!program.functionObjects) return unsupported("is a value only where functions are objects (standalone)");
  const topLevel = ts.isSourceFile(node.parent);
  // A text may name a top-level declaration. A nested one is in the scope of direct evals alone, whose own
  // admission refuses the class as a binding it cannot read.
  if (topLevel && node.name && sources.some((source) => program.dynamicTexts.has(source) && names(source, name)))
    return unsupported("is in a program with dynamic code, whose text may read it (#7842)");
  // Only a sole Script or a module graph gives a declaration a home (`declarationsReadAsValues`).
  const startup = sources.filter(
    (source) => !program.imports.deferred.has(source) && !program.dynamicTexts.has(source),
  );
  const sharing = importingParts(startup, program.imports).find((part) => part.includes(node.getSourceFile()))!;
  if (topLevel && sharing.length > 1 && !sharing.every(ts.isExternalModule))
    return unsupported("is a Script's in a program of more than one source (#7842)");
  const member = node.members.map(memberRefusal).find(Boolean);
  if (member) return unsupported(`has ${member}, which the Prepared path does not define yet`);
  const heritage = heritageRefusal(program, node);
  if (heritage) return unsupported(heritage);
  const inner = innerNameReads(program.checker, node);
  // Code of a heritage or a key reads the declaration's home, which is in its TDZ then: a later write would show.
  if (topLevel && inner.some((read) => !readsAfterDefinition(read, node)) && keepsInnerName(program.checker, node))
    return unsupported("reads its name in its heritage or a key, and the program writes its binding (#7842)");
  if (topLevel && inner.some(isInDecoratorCode) && runsInitializer(node, "static"))
    return unsupported("is read by code of its decorators, which its static elements may run (#7842)");
  if (inner.some((read) => decoratorsOf(node).some((each) => isDescendantOf(read, each))))
    return unsupported("is named by its own decorator, which runs outside the scope of the name (#7842)");
  return exported && exportLeavesProgram(node, program.carrierExports) && !exportsCarriers(node, program.carrierExports)
    ? {
        code: "class-export-unsupported",
        detail: `class ${name} is exported, and the program's exports present no class value`,
      }
    : undefined;
}

/**
 * Whether the class takes part in the value path: every class but a top-level declaration that nothing reads and that
 * evaluates nothing observable, without units of its own. (#8329) A nested one is a value.
 */
const isClassValue = ({ checker, identity }: ClassValueProgram, node: ts.ClassLikeDeclaration): boolean =>
  !isTopLevelClass(node) ||
  declaredClassReads(checker, node).length > 0 ||
  node.members.some(isClassMemberDeclaration) ||
  identity.classInitializersByDeclaration.has(node) ||
  classHeritage(node) !== undefined ||
  hasDecorators(node);

/**
 * (#9161) Whether `read`, of a class's name in the class, stands in a function of an element's decorator. It reads the inner
 * binding, which is initialized before the static elements; a top-level class's only home still tests its TDZ then.
 */
const isInDecoratorCode = (read: ts.Node): boolean => {
  const code = ts.findAncestor(read, (each) => ts.isFunctionLike(each) || ts.isDecorator(each));
  return code !== undefined && ts.isFunctionLike(code) && ts.findAncestor(code, ts.isDecorator) !== undefined;
};

/** A member the value path does not define yet; a TypeScript signature, index signature or erased field defines nothing. */
function memberRefusal(member: ts.ClassElement): string | undefined {
  if (ts.isSemicolonClassElement(member) || ts.isIndexSignatureDeclaration(member)) return undefined;
  if (ts.isPropertyDeclaration(member)) return isErasedField(member) ? undefined : fieldRefusal(member);
  if (ts.isClassStaticBlockDeclaration(member)) return initializerRefusal(member.body, "a static block");
  if (!ts.isMethodDeclaration(member) && !ts.isAccessor(member) && !ts.isConstructorDeclaration(member))
    return `a ${ts.SyntaxKind[member.kind]}`;
  if (!member.body) return undefined;
  if (ts.isConstructorDeclaration(member)) {
    const isParameterProperty = (parameter: ts.ParameterDeclaration) =>
      ts.getCombinedModifierFlags(parameter) & ts.ModifierFlags.ParameterPropertyModifier;
    if (member.parameters.some(isParameterProperty)) return "a parameter property";
  }
  return bodyRefusal(member);
}

/**
 * (#8336) A field the value path does not define (`class-initializers.ts`): an auto-accessor that
 * `auto-accessor-text.ts` left, or what {@link initializerRefusal} names.
 */
function fieldRefusal(field: ts.PropertyDeclaration): string | undefined {
  if (ts.getCombinedModifierFlags(field) & ts.ModifierFlags.Accessor) return "an auto-accessor";
  return field.initializer && initializerRefusal(field.initializer, "a field initializer");
}

/** A direct `eval` that may run its text. (#8949) One whose text PerformEval rejects throws the SyntaxError anywhere. */
const runsEvalText = (node: ts.Node): boolean => isDirectEvalCall(node) && !rejectsLiteralEvalText(node);

/** What the code of an initializer (`where`) has no lowering for: {@link runsEvalText}. */
function initializerRefusal(code: ts.Node, where: string): string | undefined {
  return anyNode(code, runsEvalText) ? `a direct \`eval\` call in ${where}` : undefined;
}

/**
 * (#7844) What a member unit's body lowering (`lowerFunctionAstToIr`) refuses, refused here first so the unit is never
 * claimed: (#7961) a parameter its entry does not bind (`entryBindingRefusal`), an `arguments` use whose object its
 * entry does not build (`mappedArgumentNames`: one beside a direct `eval`), and a direct `eval` that may run its text
 * ({@link runsEvalText}).
 */
function bodyRefusal(member: ClassMemberDeclaration): string | undefined {
  const parameter = entryBindingRefusal(member.parameters, member.body!);
  if (parameter) return parameter;
  if (
    ownArgumentsObjectUse(member) !== "none" &&
    !readsOwnArgumentsEntry(member) &&
    !materializesStableArguments(member, true)
  )
    return "an `arguments` use";
  return holds(member, runsEvalText) ? "a direct `eval` call" : undefined;
}

/**
 * Whether the member's code holds a node `test` accepts: nested functions and arrows included, and of a nested class what
 * its definition evaluates.
 */
function holds(member: ts.Node, test: (node: ts.Node) => boolean): boolean {
  const visit = (child: ts.Node): boolean =>
    test(child) ||
    (ts.isClassLike(child)
      ? classDefinitionExpressions(child).some(({ expression }) => visit(expression))
      : (ts.forEachChild(child, visit) ?? false));
  return ts.forEachChild(member, visit) ?? false;
}

/**
 * (#8441) A heritage the class value does not take: a declared global that is no constructor of the realm, unless a
 * library of the program defines it as a class of JavaScript. Of a realm constructor whose object `super(…)` does not
 * make (`Function`, #9317), only that call is the run-time abort. `undefined` and any other non-constructor is
 * ClassDefinitionEvaluation's TypeError at run time, as is `Proxy`, which has no `prototype`; where the program gives it
 * one, only `super(…)` aborts too.
 */
function heritageRefusal({ checker, identity }: ClassValueProgram, node: ts.ClassLikeDeclaration): string | undefined {
  const heritage = classHeritage(node);
  if (!heritage || !ts.isIdentifier(heritage)) return undefined;
  if (realmConstructorId(heritage.text)) return undefined;
  const declarations = checker.getSymbolAtLocation(heritage)?.declarations ?? [];
  return declarations.length > 0 &&
    declarations.every((declaration) => declaration.getSourceFile().isDeclarationFile) &&
    !libraryGlobals([...identity.sourceFileBySourceId.values()]).includes(heritage.text)
    ? `extends the realm global \`${heritage.text}\`, whose instances the Prepared path does not make (#8167)`
    : undefined;
}
