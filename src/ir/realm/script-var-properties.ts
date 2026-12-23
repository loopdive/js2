// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { sourceDirectEvalCallees } from "../../shared/intrinsic-prototype-writes.js";
import { annexBWritesScriptBinding } from "../../shared/annexb-block-functions.js";
import { blockVarProperties } from "../functions/annexb-block-function-values.js";
import { scriptGlobalDeclarationKeys } from "../../shared/eval-declaration-names.js";
import {
  identifierValueSymbol,
  isExpandoSymbol,
  isNonReferenceName,
  outermostParenthesized,
  skipOuterExpressions,
} from "../../shared/binding-writes.js";
import { isProvidedGlobalName } from "../../shared/always-undefined-binding.js";
import { isModuleInitVarList, type RepeatedGlobals } from "../../shared/var-declaration-lists.js";
import { isAssignedByPatternOrForOfHead, isForInHeadName } from "../bindings/destructuring-pattern-shape.js";
import { ts } from "../../ts-api.js";
import { evalMayDeclareAround, readsGlobalThisObject } from "./builtin-global-binding.js";
import { globalObjectEscapesAt, KEYED_OBJECT_STATICS, mayBeGlobalFunctionThis } from "./global-object-escape.js";
import { PROPERTY_DESCRIPTOR_FIELDS } from "../objects/descriptor-literal.js";
import { mayReadDescriptorOperand, type RealmGlobals } from "./realm-static-call.js";
import { literalFieldName } from "../objects/literal-field-name.js";
import { moduleInitBindings } from "../modules/module-init-vars.js";
import { BUILTIN_RUNG_NAMES, OBJECT_PROTOTYPE_KEYS, REALM_GLOBAL_NAMES } from "../program/builtin-prototype-keys.js";
import { moduleDeclares } from "../modules/module-declares.js";

const NO_SITES: ReadonlySet<ts.Node> = new Set();

/** Connect var declarations to their property on the one fresh Script realm. */
export function scriptVarProperties(
  checker: ts.TypeChecker,
  script: ts.SourceFile,
  sources: readonly ts.SourceFile[],
  isScriptThis: (node: ts.Expression) => boolean,
  globals: RealmGlobals,
  scriptReceiverWrites: boolean,
  scriptGoal: boolean,
  evalGlobalNames: ReadonlySet<string>,
  repeatedGlobals: RepeatedGlobals,
  libraryNames: readonly string[],
) {
  const declarations = new Set<ts.VariableDeclaration>();
  const names = new Set<string>();
  // The conversion methods OrdinaryToPrimitive reads from the global object when a call coerces it.
  const conversions = new Set<string>();
  const implicit = new Set<string>();
  const withReceiverSymbols = new Map<string, ts.Symbol>();
  // What the checker binds a reference to a created property to: a "declaration" that created none of its own.
  const createdSymbols = new Set<ts.Symbol>();
  const receiverProperties = new Map<string, boolean>();
  let blockVars: ReturnType<typeof blockVarProperties> | undefined;
  let readsUnstoredKeys = false;
  if (!script.isDeclarationFile) {
    // (#8042) A global eval's var of the same name is the script var's property: it reads and writes its storage.
    const observed = new Set<string>([...evalGlobalNames, ...libraryNames]);
    // The keys the source spells next to the global object.
    const spelled = new Set<string>();
    // (#8414) Those of them whose presence it tests (`"x" in this`, `Object.hasOwn(this, "x")`).
    const tested = new Set<string>();
    const receiverWrites = new Map<string, Set<ts.Node>>();
    const otherMemberUses = new Set<string>();
    let dynamicScope = false;
    let dynamicCode = false;
    let globalDescriptor = false;
    let globalEscapes = false;
    const keyOf = (expression: ts.Expression | undefined, testsPresence: boolean) => {
      const key = expression && skipOuterExpressions(expression);
      if (key && ts.isStringLiteralLike(key)) {
        observed.add(key.text);
        spelled.add(key.text);
        if (testsPresence) tested.add(key.text);
      }
    };
    const inScriptActivation = (node: ts.Node) =>
      node.getSourceFile() === script &&
      !ts.findAncestor(node.parent, (parent) => ts.isFunctionLike(parent) || ts.isClassLike(parent));
    const isGlobalObject = (node: ts.Expression) =>
      isScriptThis(node) || readsGlobalThisObject(node, globals.isPristineGlobal);
    const visit = (node: ts.Node): void => {
      const globalObject = ts.isExpression(node) && isGlobalObject(node);
      if (
        !globalEscapes &&
        (globalObject || mayBeGlobalFunctionThis(node)) &&
        globalObjectEscapesAt(node as ts.Expression, globals.isPristineGlobal)
      )
        globalEscapes = true;
      if (scriptReceiverWrites && !globalDescriptor && globalObject && mayReadDescriptorOperand(node, globals)) {
        globalDescriptor = true;
        for (const key of PROPERTY_DESCRIPTOR_FIELDS) observed.add(key);
      }
      if (ts.isIdentifier(node) && node.text === "eval" && !isNonReferenceName(node)) dynamicCode = true;
      if (ts.isWithStatement(node)) dynamicScope = true;
      if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        const receiver = skipOuterExpressions(node.expression);
        const key = literalFieldName(node);
        if (key !== undefined) {
          if (isGlobalObject(receiver)) {
            observed.add(key);
            spelled.add(key);
          }
          const target = outermostParenthesized(node);
          const site = target.parent;
          if (
            scriptReceiverWrites &&
            receiver.kind === ts.SyntaxKind.ThisKeyword &&
            ts.isBinaryExpression(site) &&
            site.left === target &&
            site.operatorToken.kind === ts.SyntaxKind.EqualsToken
          ) {
            const sites = receiverWrites.get(key);
            if (sites) sites.add(site);
            else receiverWrites.set(key, new Set([site]));
          } else if (scriptReceiverWrites) otherMemberUses.add(key);
        }
      } else if (
        (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) ||
        // (#8403) A `for (p in o)` head's PutValue of each key creates the property as an assignment does.
        (ts.isIdentifier(node) && (isForInHeadName(node) || isAssignedByPatternOrForOfHead(node)))
      ) {
        const name = ts.isIdentifier(node) ? node : skipOuterExpressions(node.left);
        if (
          ts.isIdentifier(name) &&
          !excludedGlobalKey(name.text) &&
          name.getSourceFile() === script &&
          // A block function's var binding exists before the write, though the checker has no symbol for it here.
          !annexBWritesScriptBinding(script, name.text) &&
          identifierValueSymbol(checker, name) === undefined
        )
          implicit.add(name.text);
      } else if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.InKeyword &&
        isGlobalObject(skipOuterExpressions(node.right))
      ) {
        keyOf(node.left, true);
      } else if (
        (ts.isCallExpression(node) || ts.isNewExpression(node)) &&
        node.arguments?.length &&
        isGlobalObject(skipOuterExpressions(node.arguments[0]!)) &&
        coercesArgument(skipOuterExpressions(node.expression), globals)
      ) {
        // OrdinaryToPrimitive reads both methods from the live receiver.
        for (const name of BUILTIN_RUNG_NAMES.conversions) {
          observed.add(name);
          conversions.add(name);
        }
      } else if (
        ts.isCallExpression(node) &&
        node.arguments.length >= 2 &&
        isGlobalObject(skipOuterExpressions(node.arguments[0]!))
      ) {
        const callee = skipOuterExpressions(node.expression);
        if (ts.isPropertyAccessExpression(callee) && KEYED_OBJECT_STATICS.has(callee.name.text))
          keyOf(node.arguments[1], callee.name.text === "hasOwn");
      }
      ts.forEachChild(node, visit);
    };
    // A sloppy assignment to an unbound name creates a property even if the script never spells `this`.
    visit(script);
    // (#8135) A write in a `with` body creates the same property when no record has the name. A direct eval in the
    // Script may declare the name; one in a function only there, where a read is refused (`resolvesImplicit`).
    const scriptEval = dynamicCode && sourceDirectEvalCallees(script).some(inScriptActivation);
    if (scriptEval) implicit.clear();
    for (const source of sources)
      if (
        source !== script &&
        (source.text.includes("this") ||
          source.text.includes("globalThis") ||
          source.text.includes("\\") ||
          (scriptReceiverWrites && (source.text.includes("eval") || source.text.includes("with"))))
      )
        visit(source);
    // (#8373) A realm library creates its properties before the Script runs; a `var` of the name finds them there.
    for (const name of libraryNames) implicit.add(name);
    const unavailable = new Set<string>();
    // A module's `var` is no property of the global object.
    for (const statement of scriptGoal ? script.statements : []) {
      for (const entry of moduleInitBindings(statement, "with-for-in-of-heads")) {
        if (!("name" in entry)) continue;
        const { name, declaration } = entry;
        const fromLibrary = libraryNames.includes(name.text);
        if ((dynamicScope && !fromLibrary) || !(globalEscapes || observed.has(name.text))) continue;
        const symbol = checker.getSymbolAtLocation(name);
        if (
          (!fromLibrary &&
            (isProvidedGlobalName(name.text) || REALM_GLOBAL_NAMES.has(name.text) || name.text === "globalThis")) ||
          !ts.isVariableDeclaration(declaration) ||
          !isModuleInitVarList(declaration.parent, "with-for-in-of-heads") ||
          !ts.isVariableStatement(declaration.parent.parent) ||
          declaration.parent.parent.parent !== script ||
          declaration.type ||
          moduleDeclares(script, name.text, true) ||
          annexBWritesScriptBinding(script, name.text) ||
          !symbol?.declarations?.includes(declaration)
        ) {
          unavailable.add(name.text);
          continue;
        }
        declarations.add(declaration);
        if (fromLibrary) createdSymbols.add(symbol);
        else names.add(name.text);
      }
    }
    for (const name of unavailable) names.delete(name);
    blockVars = blockVarProperties(
      checker,
      script,
      (name) => (globalEscapes || observed.has(name)) && !excludedGlobalKey(name),
    );
    for (const name of blockVars.names) names.add(name);
    for (const declaration of declarations) {
      const { text } = declaration.name as ts.Identifier;
      if (unavailable.has(text) || !(names.has(text) || libraryNames.includes(text))) declarations.delete(declaration);
    }
    // ToPropertyDescriptor consults the live object, including fields absent until a write creates them.
    // These are property keys only. A reference to eval still prevents claiming bare identifiers.
    if (globalDescriptor && !dynamicScope) {
      for (const key of PROPERTY_DESCRIPTOR_FIELDS)
        if (
          !names.has(key) &&
          !unavailable.has(key) &&
          !moduleDeclares(script, key, true) &&
          !annexBWritesScriptBinding(script, key)
        )
          receiverProperties.set(key, true);
    }
    // An ordinary write on a function receiver can reach the same global object a Script reads.
    // Grant the key while absent; the runtime checks the actual receiver on every access.
    for (const [key, sites] of receiverWrites) {
      const observedOnGlobal = observed.has(key);
      if (
        (!observedOnGlobal && (dynamicScope || !otherMemberUses.has(key))) ||
        excludedGlobalKey(key) ||
        unavailable.has(key) ||
        names.has(key) ||
        annexBWritesScriptBinding(script, key)
      )
        continue;
      // TypeScript can bind a top-level property assignment as if the assignment declared a variable.
      const symbol = checker.resolveName(key, script, ts.SymbolFlags.Value, false);
      if (symbol && (!symbol.declarations?.length || !symbol.declarations.every((d) => sites.has(d)))) continue;
      if (dynamicScope && (scriptEval || !symbol)) continue;
      receiverProperties.set(key, observedOnGlobal);
      if (!observedOnGlobal || (!dynamicScope && dynamicCode)) continue;
      if (dynamicScope && symbol) withReceiverSymbols.set(key, symbol);
      else {
        implicit.add(key);
        if (symbol) createdSymbols.add(symbol);
      }
    }
    // (#8143) Only an escaped global object or a spelled key nothing creates reads a key its storage may lack. (#8414)
    // A presence test of a function declaration's or a realm global's name reads one too: the storage has no such key.
    const declaredKeys = new Set(scriptGlobalDeclarationKeys(script));
    readsUnstoredKeys =
      globalEscapes ||
      [...spelled].some(
        (key) =>
          !implicit.has(key) &&
          !receiverProperties.has(key) &&
          (tested.has(key)
            ? !names.has(key)
            : !declaredKeys.has(key) && !isProvidedGlobalName(key) && !REALM_GLOBAL_NAMES.has(key)),
      );
  }
  const resolvesImplicit = (node: ts.Identifier) => {
    if (implicit.has(node.text)) {
      if (isNonReferenceName(node) || evalMayDeclareAround(node, NO_SITES)) return false;
      const symbol = identifierValueSymbol(checker, node);
      return symbol === undefined || createdSymbols.has(symbol) || isExpandoSymbol(symbol);
    }
    const expected = withReceiverSymbols.get(node.text);
    if (!expected || node.getSourceFile() !== script || isNonReferenceName(node)) return false;
    // The global lookup is valid outside object environments (#8135: a function or class in a `with` body would
    // capture one). Block, catch and function scopes may still shadow the property; require the exact write symbol.
    for (let child: ts.Node = node; child.parent; child = child.parent) {
      const parent = child.parent;
      if (ts.isWithStatement(parent) && parent.statement === child) return false;
    }
    return (
      (identifierValueSymbol(checker, node) ?? checker.resolveName(node.text, node, ts.SymbolFlags.Value, false)) ===
      expected
    );
  };
  return {
    source: script,
    names,
    owns: (declaration: ts.Node) =>
      (ts.isVariableDeclaration(declaration) && declarations.has(declaration)) || blockVars?.owns(declaration) === true,
    resolves: (node: ts.Identifier) => {
      if (resolvesImplicit(node)) return true;
      if (!names.has(node.text) || isNonReferenceName(node)) return false;
      if (blockVars?.resolves(node)) return true;
      const resolved = identifierValueSymbol(checker, node)?.declarations;
      if (!resolved?.length) return false;
      // The checker can prefer a declaration-file global over a real Script var.
      // An intervening source binding still keeps its own scope.
      return (
        resolved.some((declaration) => ts.isVariableDeclaration(declaration) && declarations.has(declaration)) ||
        (conversions.has(node.text) && resolved.every((declaration) => declaration.getSourceFile().isDeclarationFile))
      );
    },
    /** The property exists only once a sloppy write created it: a read before that is a ReferenceError. */
    mayBeAbsent: resolvesImplicit,
    /** A property read through an alias can reach a sloppy function's global receiver after it escapes. */
    createdIn: (file: ts.SourceFile, receiverMayEscape: boolean) => {
      if (file !== script) return undefined;
      const keys = new Set(implicit);
      for (const [key, observedOnGlobal] of receiverProperties)
        if (observedOnGlobal || receiverMayEscape) keys.add(key);
      return keys.size ? [...keys].sort() : undefined;
    },
    /**
     * (#8045) The keys GlobalDeclarationInstantiation creates on the global object, in creation order; (#8143) whether
     * code may read a key of the global object that neither they nor the created keys name; (#7672) the `var`s that bind
     * nothing.
     */
    declaredIn: (file: ts.SourceFile) =>
      file === script && scriptGoal
        ? {
            declaredProperties: createdDeclarationKeys(script, [...repeatedGlobals.values(), ...libraryNames]),
            readsUnstoredKeys,
            repeatedGlobals,
          }
        : undefined,
  };
}

/** {@link scriptGlobalDeclarationKeys} without the names the global object has `existing` properties of (#7672, #8373). */
const createdDeclarationKeys = (script: ts.SourceFile, existing: readonly string[]): readonly string[] | undefined =>
  scriptGlobalDeclarationKeys(script)?.filter((name) => !existing.includes(name));

export function excludedGlobalKey(name: string): boolean {
  return (
    isProvidedGlobalName(name) ||
    REALM_GLOBAL_NAMES.has(name) ||
    OBJECT_PROTOTYPE_KEYS.has(name) ||
    name === "arguments" ||
    !name.length
  );
}

function coercesArgument(callee: ts.Expression, globals: RealmGlobals): boolean {
  return (
    ts.isIdentifier(callee) &&
    (callee.text === "String" || callee.text === "Number") &&
    globals.isPristineGlobal(callee)
  );
}
