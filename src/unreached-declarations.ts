// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9577) The functions of a program's modules that nothing reaches. A package brings every function it has, and a
 * program calls a few. The others never run, yet they cost: their code pulls in runtime functions, and their calls
 * count for the types the program proves (after one call with an unknown value a parameter is no number any more).
 *
 * A top-level function, or a class that runs no code when it is declared, does nothing by existing. In a module only
 * code that spells its name reaches it: code of the same file, or of a file that imports it. So the names are followed
 * from what runs by itself (all other top-level code) and from the exports of the entry, and what is left is blanked
 * out. The text keeps its length, so every position stays.
 *
 * Any doubt keeps a declaration: a name counts wherever it stands, also where it means another binding, and an exported
 * name counts for every module that exports one like it. A script keeps all it has, since its functions are properties
 * of the global object, and so does a file that names `eval`, whose text can also name any export.
 */
import { type Blank, isPureInitializer, withBlanks } from "./deadcode-elide.js";
import { directExportNames, hasModifier } from "./resolve/module-specifiers.js";
import { isBindingSiteName, isNonReferenceName } from "./shared/binding-writes.js";
import { isDeferredModulesFile } from "./shared/contracts/deferred-modules.js";
import { isDecorated, isStaticElement } from "./shared/class-syntax.js";
import { importedNamespaces } from "./shared/module-requests.js";
import { forEachChild, ts } from "./ts-api.js";

/** A module's namespace object is used as a value, which reaches every export. */
const EVERY_EXPORT = "export *";
const exportKey = (name: string): string => `export ${name}`;
const localKey = (name: string, node: ts.Node): string => `${node.getSourceFile().fileName} ${name}`;

/** What can be left out: a declaration, or one name of an import or an export. */
interface Unit {
  readonly node: ts.Node;
  /** The keys that reach it. */
  readonly keys: readonly string[];
  /** The keys that its code reaches. */
  readonly reaches: ReadonlySet<string>;
}

/** The text of each file that holds something unreached, without it. `anyExport`: made code can import a module. */
export function withoutUnreachedDeclarations(
  sources: readonly ts.SourceFile[],
  entry: ts.SourceFile,
  anyExport = false,
): ReadonlyMap<ts.SourceFile, string> {
  const unreached = unreachedOf(sources, entry, anyExport, new Unknowns());
  const texts = new Map<ts.SourceFile, string>();
  for (const source of sources) {
    const text = blanked(source, unreached);
    if (text !== source.text) texts.set(source, text);
  }
  return texts;
}

/** What a program keeps only because some of its code may use any function by a name that the source does not spell. */
export interface KeptByUnknowns {
  readonly places: readonly ts.Node[];
  /** With the variables that hold functions. */
  readonly functions: readonly ts.Node[];
}

/** (#9864) The same question as `withoutUnreachedDeclarations`, asked again as if those places used nothing. */
export function keptByUnknowns(
  sources: readonly ts.SourceFile[],
  entry: ts.SourceFile,
  anyExport = false,
): KeptByUnknowns {
  const unknowns = new Unknowns();
  const unreached = unreachedOf(sources, entry, anyExport, unknowns);
  const isReached = (node: ts.Node | undefined): boolean => !node || (!unreached.has(node) && isReached(node.parent));
  if (unknowns.places.size === 0) return { places: [], functions: [] };
  const known = unreachedOf(sources, entry, false, new Unknowns(true));
  const functions = [...known].filter((node) => !unreached.has(node) && declaresCode(node));
  // A file reads a namespace object as a whole, so the place can also stand in a function that is left out.
  const reached = [...unknowns.places].filter(isReached);
  return { places: reached.length > 0 ? reached : [...unknowns.places], functions };
}

const declaresCode = (node: ts.Node): boolean =>
  ts.isFunctionLike(node) ||
  ts.isClassLike(node) ||
  (ts.isVariableStatement(node) &&
    node.declarationList.declarations.some(
      ({ initializer }) => initializer && (ts.isFunctionLike(initializer) || ts.isClassLike(initializer)),
    ));

/** The places that may use every export, or everything in their file. */
class Unknowns {
  readonly places = new Set<ts.Node>();
  constructor(private readonly areIgnored = false) {}

  /** Whether `place`, if there is one, counts. */
  counts(place: ts.Node | undefined): boolean {
    if (place) this.places.add(place);
    return place !== undefined && !this.areIgnored;
  }
}

function unreachedOf(
  sources: readonly ts.SourceFile[],
  entry: ts.SourceFile,
  anyExport: boolean,
  unknowns: Unknowns,
): ReadonlySet<ts.Node> {
  const units: Unit[] = [];
  const roots = new Set<string>(anyExport ? [EVERY_EXPORT] : []);
  for (const source of sources) addSource(source, source === entry, units, roots, unknowns);
  return unreachedNodes(units, roots);
}

function unreachedNodes(units: readonly Unit[], roots: ReadonlySet<string>): ReadonlySet<ts.Node> {
  const byKey = new Map<string, Unit[]>();
  for (const unit of units) {
    for (const key of unit.keys) {
      const same = byKey.get(key);
      if (same) same.push(unit);
      else byKey.set(key, [unit]);
    }
  }
  const unreached = new Set(units.map(({ node }) => node));
  // A set also iterates what is added on the way.
  const reached = new Set(roots);
  for (const key of reached)
    for (const { node, reaches } of byKey.get(key) ?? [])
      if (unreached.delete(node)) for (const next of reaches) reached.add(next);
  return unreached;
}

function addSource(
  source: ts.SourceFile,
  isEntry: boolean,
  units: Unit[],
  roots: Set<string>,
  unknowns: Unknowns,
): void {
  const evaluates = unknowns.counts(evalName(source));
  if (evaluates) roots.add(EVERY_EXPORT);
  const keepsAll = evaluates || !ts.isExternalModule(source);
  // TypeScript leaves out an import that no code uses, and the module it names then never runs.
  const keepsImports = keepsAll || (source.flags & ts.NodeFlags.JavaScriptFile) === 0;
  const declared = new Set<string>();
  const reads = namespaceReads(source, unknowns);
  const localExports: ts.ExportSpecifier[] = [];
  const add = (node: ts.Node, names: readonly ts.Node[], exportNames: readonly string[], reaches: Set<string>) => {
    const own = [...names.map((name) => localKey((name as ts.Identifier).text, node)), ...exportNames.map(exportKey)];
    for (const key of own) {
      // A name that a file gives twice may be an error, which only both of them show.
      if (declared.has(key)) roots.add(key);
      declared.add(key);
    }
    if (isEntry) for (const name of exportNames) roots.add(exportKey(name));
    units.push({ node, keys: exportNames.length > 0 ? [...own, EVERY_EXPORT] : own, reaches });
  };
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement)) {
      const keepsNames =
        keepsImports || statement.importClause?.phaseModifier !== undefined || namesDeferred(statement);
      for (const { node, name, reaches } of importedNames(statement, reads))
        if (keepsNames) reaches.forEach((key) => roots.add(key));
        else add(node, [name], [], reaches);
    } else if (ts.isExportDeclaration(statement)) {
      const { exportClause, moduleSpecifier } = statement;
      if (exportClause && ts.isNamedExports(exportClause)) {
        if (!moduleSpecifier) localExports.push(...exportClause.elements);
        else for (const element of exportClause.elements) addExport(element, exportKey);
      } else if (exportClause || isEntry) roots.add(EVERY_EXPORT);
    } else {
      const names = keepsAll ? undefined : inertDeclarationNames(statement);
      if (!names) addUses(statement, [], roots, unknowns);
      else {
        const reaches = new Set<string>();
        addUses(statement, names, reaches, unknowns);
        add(statement, names, [...directExportNames(statement)], reaches);
      }
    }
  }
  // Only now all names of the file are known. One that it does not declare is an error, which has to stay.
  for (const element of localExports) addExport(element, (name) => localKey(name, element));

  function addExport(element: ts.ExportSpecifier, keyOf: (name: string) => string): void {
    const reached = keyOf((element.propertyName ?? element.name).text);
    const isKept = keepsAll || (keyOf !== exportKey && !declared.has(reached));
    if (isKept) roots.add(reached);
    else add(element, [], [element.name.text], new Set([reached]));
  }
}

/** The names a declaration declares that does nothing but that, if `statement` is one. */
function inertDeclarationNames(statement: ts.Statement): readonly ts.Identifier[] | undefined {
  if (hasModifier(statement, ts.SyntaxKind.DeclareKeyword)) return undefined;
  if (ts.isFunctionDeclaration(statement)) return statement.body && (statement.name ? [statement.name] : []);
  if (ts.isClassDeclaration(statement))
    return declaresOnlyMethods(statement) ? (statement.name ? [statement.name] : []) : undefined;
  if (!ts.isVariableStatement(statement)) return undefined;
  const { declarations, flags } = statement.declarationList;
  // `using` disposes of its value.
  if ((flags & ts.NodeFlags.Using) !== 0) return undefined;
  const names = declarations.flatMap(({ name, initializer }) =>
    ts.isIdentifier(name) && (!initializer || isPureInitializer(initializer)) ? [name] : [],
  );
  return names.length === declarations.length ? names : undefined;
}

/** A class whose declaration runs no code of the program. */
const declaresOnlyMethods = (declaration: ts.ClassDeclaration): boolean =>
  !declaration.heritageClauses &&
  !isDecorated(declaration) &&
  declaration.members.every(
    (member) =>
      !ts.isClassStaticBlockDeclaration(member) &&
      !(ts.isPropertyDeclaration(member) && isStaticElement(member)) &&
      !(member.name && ts.isComputedPropertyName(member.name)) &&
      !isDecorated(member) &&
      !(ts.isFunctionLike(member) && member.parameters.some(isDecorated)),
  );

/** (#10192) Whether each name of the import requests a module for a later evaluation (`test262/deferred-modules.ts`). */
const namesDeferred = ({ moduleSpecifier }: ts.ImportDeclaration): boolean =>
  ts.isStringLiteral(moduleSpecifier) && isDeferredModulesFile(moduleSpecifier.text);

/** The names an import gives, and what each of them reaches. */
function importedNames(
  { importClause }: ts.ImportDeclaration,
  reads: ReadonlyMap<string, Set<string>>,
): readonly { node: ts.Node; name: ts.Identifier; reaches: Set<string> }[] {
  if (!importClause) return [];
  const { name, namedBindings } = importClause;
  const own = name ? [{ node: name, name, reaches: new Set([exportKey("default")]) }] : [];
  if (!namedBindings) return own;
  if (ts.isNamespaceImport(namedBindings))
    return [...own, { node: namedBindings, name: namedBindings.name, reaches: reads.get(namedBindings.name.text)! }];
  const named = namedBindings.elements.map((node) => ({
    node,
    name: node.name,
    reaches: new Set([exportKey((node.propertyName ?? node.name).text)]),
  }));
  return [...own, ...named];
}

/**
 * The exports a file reads of each namespace object it imports: `ns.name`, or any where the object itself is a value.
 */
function namespaceReads(source: ts.SourceFile, unknowns: Unknowns): ReadonlyMap<string, Set<string>> {
  const bindings = importedNamespaces(source);
  const reads = new Map(bindings.map(({ text }) => [text, new Set<string>()]));
  const visit = (node: ts.Node): void => {
    const own = ts.isIdentifier(node) ? reads.get(node.text) : undefined;
    if (own && !bindings.includes(node as ts.Identifier) && !isNonReferenceName(node as ts.Identifier)) {
      const { parent } = node;
      if (ts.isPropertyAccessExpression(parent)) own.add(exportKey(parent.name.text));
      else if (unknowns.counts(node)) own.add(EVERY_EXPORT);
    }
    forEachChild(node, visit);
  };
  if (reads.size > 0) visit(source);
  return reads;
}

/** Adds what the code of `root` reaches. `own` are the names it declares itself. */
function addUses(root: ts.Node, own: readonly ts.Identifier[], reaches: Set<string>, unknowns: Unknowns): void {
  const visit = (node: ts.Node): void => {
    // A declaration of the name inside counts too: whether it hides the outer one is not asked.
    if (ts.isIdentifier(node) && !own.includes(node) && (isBindingSiteName(node) || !isNonReferenceName(node)))
      reaches.add(localKey(node.text, node));
    // `import()` and `require` answer a namespace object.
    const isWhole = node.kind === ts.SyntaxKind.ImportKeyword || ts.isExternalModuleReference(node);
    if (isWhole && unknowns.counts(node.parent)) reaches.add(EVERY_EXPORT);
    forEachChild(node, visit);
  };
  visit(root);
}

function evalName(source: ts.SourceFile): ts.Node | undefined {
  if (!source.text.includes("eval")) return undefined;
  const visit = (node: ts.Node): ts.Node | undefined =>
    ts.isIdentifier(node) && node.text === "eval" && !isNonReferenceName(node) ? node : forEachChild(node, visit);
  return visit(source);
}

/** The text of `source` with blanks for its `unreached` nodes. */
function blanked(source: ts.SourceFile, unreached: ReadonlySet<ts.Node>): string {
  const blanks: Blank[] = [];
  const blank = (start: number, end: number, text = ""): void => void blanks.push({ start, end, text });
  // Each name goes with the comma behind it, the last one also with a trailing comma.
  const blankNames = (elements: ts.NodeArray<ts.Node>): void =>
    elements.forEach((element, index) => {
      if (unreached.has(element)) blank(element.getStart(), elements[index + 1]?.getStart() ?? elements.end);
    });
  for (const statement of source.statements) {
    // Something in its place: without it the lines around it could become one statement, or the file a script.
    if (unreached.has(statement))
      blank(
        statement.getStart(),
        statement.end,
        hasModifier(statement, ts.SyntaxKind.ExportKeyword) ? "export{};" : ";",
      );
    else if (ts.isExportDeclaration(statement)) {
      if (statement.exportClause && ts.isNamedExports(statement.exportClause))
        blankNames(statement.exportClause.elements);
    } else if (ts.isImportDeclaration(statement) && statement.importClause)
      blankImport(statement, statement.importClause);
  }
  return withBlanks(source.text, blanks);

  function blankImport({ moduleSpecifier }: ts.ImportDeclaration, clause: ts.ImportClause): void {
    const { name, namedBindings } = clause;
    const isGone = (node: ts.Node | undefined): boolean =>
      !node || unreached.has(node) || (ts.isNamedImports(node) && node.elements.every(isGone));
    if (isGone(name) && isGone(namedBindings)) blank(clause.getStart(), moduleSpecifier.getStart());
    else if (!namedBindings) return;
    else if (isGone(namedBindings)) blank(name!.end, namedBindings.end);
    else {
      if (name && isGone(name)) blank(name.getStart(), namedBindings.getStart());
      if (ts.isNamedImports(namedBindings)) blankNames(namedBindings.elements);
    }
  }
}
