// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../typescript.js";
import { isCurrentCompilerLibrarySourceFile } from "../../checker/index.js";
import { runsAfterUnseenCode } from "../../shared/intrinsic-prototype-writes.js";

/** The bounded source form whose argument has no evaluation effects. */
export function isDirectObjectCreateNullCall(call: ts.CallExpression): boolean {
  const access = call.expression;
  return (
    ts.isPropertyAccessExpression(access) &&
    ts.isIdentifier(access.expression) &&
    access.expression.text === "Object" &&
    access.name.text === "create" &&
    !access.questionDotToken &&
    !call.questionDotToken &&
    !call.typeArguments?.length &&
    call.arguments.length === 1 &&
    call.arguments[0]!.kind === ts.SyntaxKind.NullKeyword
  );
}

/**
 * The checker's mark on a node whose flow type it cached (the internal `NodeFlags.TypeCached`). It is the one bit of
 * `flags` that changes without an edit, while units are lowered.
 */
const TYPE_CACHED = 1 << 28;

// Scalar grammar fields and child identity catch AST edits even when SourceFile.text
// is unchanged. Of the checker's caches only `TYPE_CACHED` is read, as part of `flags`.
function facts(node: ts.Node) {
  const lexical = node as ts.Node & { text?: string; escapedText?: string; isTypeOnly?: boolean };
  const source = ts.isSourceFile(node) ? node : undefined;
  return [
    node.kind,
    node.pos,
    node.end,
    node.parent,
    lexical.text,
    lexical.escapedText,
    lexical.isTypeOnly,
    source?.fileName,
    source?.isDeclarationFile,
    source?.languageVersion,
    source?.languageVariant,
  ];
}

/** Every node of `sourceFiles` as parsed, to tell later whether the source is still the one that was proved. */
function snapshotSource(sourceFiles: readonly ts.SourceFile[]) {
  const files = [...sourceFiles];
  const nodes = new WeakSet<ts.Node>();
  const snapshots: { node: ts.Node; facts: ReturnType<typeof facts>; flags: ts.NodeFlags }[] = [];
  const capture = (node: ts.Node) => {
    nodes.add(node);
    snapshots.push({ node, facts: facts(node), flags: node.flags });
    ts.forEachChild(node, capture);
  };
  files.forEach(capture);
  return {
    files,
    owns: (root: ts.Node) => files.includes(root.getSourceFile()) && nodes.has(root),
    /**
     * Each unit starts from the checker's marks as they are when its lowering begins: a call is admitted while none
     * was added since, as when every unit scanned alone. Every other flag stays as parsed, so an edit stays one.
     */
    settleTypeCached(): void {
      for (const snapshot of snapshots)
        snapshot.flags = (snapshot.flags & ~TYPE_CACHED) | (snapshot.node.flags & TYPE_CACHED);
    },
    current(): boolean {
      if (sourceFiles.length !== files.length || sourceFiles.some((file, i) => file !== files[i])) return false;
      let index = 0;
      let valid = true;
      const compare = (node: ts.Node) => {
        const snapshot = snapshots[index++];
        if (
          !snapshot ||
          snapshot.node !== node ||
          snapshot.flags !== node.flags ||
          facts(node).some((value, i) => value !== snapshot.facts[i])
        )
          valid = false;
        ts.forEachChild(node, compare);
      };
      files.forEach(compare);
      return valid && index === snapshots.length;
    },
  };
}

/** One unit's view of the proof: its roots' original calls, re-proved against the current source at every answer. */
export interface ObjectCreateResolver {
  readonly preparedObjectCreateCall: (call: ts.CallExpression) => "null" | undefined;
}

const NO_CALLS = Object.freeze({ resolver: () => Object.freeze({ preparedObjectCreateCall: () => undefined }) });

/**
 * Admit only original, current source calls to the compiler library's Object.create.
 * Every other use of the ambient constructor revokes the whole-source proof.
 *
 * (#8372) The proof is of the whole program, so it scans the program once and each unit asks it for its own roots:
 * a scan per unit made the Prepared path quadratic in program size.
 */
export function prepareObjectCreateProof(
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
): { readonly resolver: (declaration: ts.FunctionLikeDeclaration | readonly ts.Node[]) => ObjectCreateResolver } {
  const calls = new Set<ts.CallExpression>();
  const ambient = checker.resolveName("Object", undefined, ts.SymbolFlags.Value, false);
  const ambientDeclarations = [...(ambient?.declarations ?? [])];
  const ambientLocation = ambient?.valueDeclaration ?? ambientDeclarations[0];
  const member =
    ambient && ambientLocation
      ? checker.getTypeOfSymbolAtLocation(ambient, ambientLocation).getProperty("create")
      : undefined;
  const memberDeclarations = [...(member?.declarations ?? [])];

  const currentDeclarations = (symbol: ts.Symbol | undefined, declarations: readonly ts.Declaration[]) =>
    !!symbol &&
    declarations.length > 0 &&
    symbol.declarations?.length === declarations.length &&
    declarations.every(
      (node, i) => symbol.declarations![i] === node && isCurrentCompilerLibrarySourceFile(node.getSourceFile()),
    );
  const canonical = () =>
    checker.resolveName("Object", undefined, ts.SymbolFlags.Value, false) === ambient &&
    currentDeclarations(ambient, ambientDeclarations) &&
    currentDeclarations(member, memberDeclarations) &&
    !!ambientLocation &&
    checker.getTypeOfSymbolAtLocation(ambient!, ambientLocation).getProperty("create") === member;
  const exactCall = (call: ts.CallExpression) => {
    if (!isDirectObjectCreateNullCall(call)) return false;
    const access = call.expression as ts.PropertyAccessExpression;
    if (
      checker.getSymbolAtLocation(access.expression) !== ambient ||
      checker.getSymbolAtLocation(access.name) !== member ||
      checker.getTypeAtLocation(access.expression).getProperty("create") !== member
    )
      return false;
    const signature = checker.getResolvedSignature(call);
    return (
      !!signature?.declaration &&
      memberDeclarations.includes(signature.declaration) &&
      isCurrentCompilerLibrarySourceFile(signature.declaration.getSourceFile())
    );
  };
  const noEscapes = () => {
    let valid = !sourceFiles.some(runsAfterUnseenCode);
    const inspect = (node: ts.Node) => {
      if (!valid) return;
      // Dynamic constructors can also be obtained without naming Function.
      // This bounded proof excludes constructor extraction and computed keys
      // whose value is not an immediate non-constructor String/Number literal.
      if (ts.isPropertyAccessExpression(node) && node.name.text === "constructor") valid = false;
      if (ts.isElementAccessExpression(node)) {
        const key = node.argumentExpression;
        if ((!ts.isStringLiteral(key) && !ts.isNumericLiteral(key)) || key.text === "constructor") valid = false;
      }
      if (ts.isObjectBindingPattern(node) || ts.isArrayBindingPattern(node) || ts.isComputedPropertyName(node))
        valid = false;
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        (ts.isObjectLiteralExpression(node.left) || ts.isArrayLiteralExpression(node.left))
      )
        valid = false;
      if (
        (ts.isForOfStatement(node) || ts.isForInStatement(node)) &&
        (ts.isObjectLiteralExpression(node.initializer) || ts.isArrayLiteralExpression(node.initializer))
      )
        valid = false;
      if (ts.isIdentifier(node)) {
        const parent = node.parent;
        const memberName = ts.isPropertyAccessExpression(parent) && parent.name === node;
        // Shorthand/export names can resolve to a property/export symbol rather
        // than the escaping value. Spelling may revoke authority, never grant it.
        if (checker.getSymbolAtLocation(node) === ambient || (node.text === "Object" && !memberName)) {
          if (
            !ts.isPropertyAccessExpression(parent) ||
            parent.expression !== node ||
            !ts.isCallExpression(parent.parent) ||
            parent.parent.expression !== parent ||
            !exactCall(parent.parent)
          )
            valid = false;
        }
        // A global-object alias or dynamic source execution can replace Object
        // without referring directly to the constructor symbol in this source.
        if (
          !memberName &&
          ["globalThis", "global", "window", "self", "eval", "Function", "Reflect"].includes(node.text)
        )
          valid = false;
      }
      ts.forEachChild(node, inspect);
    };
    sourceFiles.forEach(inspect);
    return valid;
  };
  const collect = (node: ts.Node) => {
    if (ts.isCallExpression(node) && exactCall(node)) calls.add(node);
    ts.forEachChild(node, collect);
  };
  if (canonical()) sourceFiles.forEach(collect);
  // (#8981) Most programs have no such call: then no unit needs the proof or the snapshot, nor the walk over it as it
  // starts.
  if (calls.size === 0 || !noEscapes()) return NO_CALLS;
  const source = snapshotSource(sourceFiles);
  return Object.freeze({
    resolver(declaration: ts.FunctionLikeDeclaration | readonly ts.Node[]): ObjectCreateResolver {
      source.settleTypeCached();
      const roots = new Set<ts.Node>("kind" in declaration ? [declaration] : declaration);
      const ownedRoots = () => [...roots].every(source.owns);
      const rooted = (call: ts.CallExpression) => {
        for (let node: ts.Node | undefined = call; node; node = node.parent) if (roots.has(node)) return true;
        return false;
      };
      return Object.freeze({
        preparedObjectCreateCall(call: ts.CallExpression): "null" | undefined {
          if (!calls.has(call) || !rooted(call) || !ownedRoots()) return undefined;
          return source.current() && canonical() && exactCall(call) && noEscapes() ? "null" : undefined;
        },
      });
    },
  });
}
