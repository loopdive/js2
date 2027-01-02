// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10208) A large module written as several that run one after the other. A piece takes the values that stay as they
// are when it starts, under their own names. Any other name of another piece is read and written where it is, through
// accessors that the piece which declares it makes at its start.

import { outermostParenthesized } from "../shared/binding-writes.js";
import { SLOPPY_DIRECTIVE } from "../shared/contracts/cjs-loader-abi.js";
import { isSloppyModule } from "../shared/is-strict-function.js";
import { isAnonymousFunctionDefinition, namesFunction } from "../shared/named-evaluation.js";
import { ownTextMark } from "../shared/written-over-source.js";
import { ts } from "../ts-api.js";
import { type EditedText, editText, type TextEdit } from "./edited-text.js";
import { type FileCut, type NameUse, requestsModule } from "./file-cut.js";

export interface FilePieces {
  /** The text of the module that has the object by which the pieces reach each other's names. */
  readonly shared: string;
  /** In the order they run in. The last one has the exports. */
  readonly pieces: readonly EditedText[];
}

/** The name of that object where the text of the module does not have it. */
const SHARED = "js2Names";

const insertion = (at: number, text: string): TextEdit => [at, at, text];

/** Whether `use` is what a call calls. Then what stands there must not give the call a receiver. */
function isCalled(use: ts.Identifier): boolean {
  const callee = outermostParenthesized(use);
  const { parent } = callee;
  return (
    (ts.isCallExpression(parent) && parent.expression === callee) ||
    (ts.isTaggedTemplateExpression(parent) && parent.tag === callee)
  );
}

/** Whether a statement before `use` that lacks its semicolon would go on with a parenthesis there. */
function beginsStatement(use: ts.Identifier): boolean {
  const statement = ts.findAncestor(use, ts.isExpressionStatement);
  return statement?.getStart() === use.getStart() && "statements" in statement.parent;
}

/** An anonymous function takes its name from what it is assigned to, and a property gives none: `{ name: … }` does. */
function named(name: string, value: ts.Expression): TextEdit[] {
  return isAnonymousFunctionDefinition(value)
    ? [insertion(value.getStart(), `({ ${name}: `), insertion(value.end, ` }).${name}`)]
    : [];
}

const endsByItself = (node: ts.Node): boolean =>
  ts.isExpressionStatement(node) ||
  ts.isVariableStatement(node) ||
  ts.isReturnStatement(node) ||
  ts.isThrowStatement(node) ||
  ts.isExportAssignment(node) ||
  ts.isPropertyDeclaration(node);

/** The semicolon that the statement around `use` lacks. An arrow function ends it at a new line, a property does not. */
function ending({ at }: NameUse): number[] {
  const { end } = ts.findAncestor(at, endsByItself) ?? {};
  return namesFunction(at) && end !== undefined && at.getSourceFile().text[end - 1] !== ";" ? [end] : [];
}

/** The edits that make `use` name `property` instead. */
function reachedThrough(use: ts.Identifier, property: string): TextEdit[] {
  const { parent, text } = use;
  const place = [use.getStart(), use.end] as const;
  if (ts.isShorthandPropertyAssignment(parent)) {
    const byDefault = parent.objectAssignmentInitializer;
    return [[...place, `${text}: ${property}`], ...(byDefault ? named(text, byDefault) : [])];
  }
  if (isCalled(use)) return [[...place, `${beginsStatement(use) ? ";" : ""}(0, ${property})`]];
  const assigned = namesFunction(use) ? named(text, (parent as ts.BinaryExpression).right) : [];
  return [[...place, property], ...assigned];
}

/** Lets the functions and classes around `uses` answer the text they had, or nothing where one of them cannot. */
function textMarks(uses: readonly NameUse[]): TextEdit[] | undefined {
  const around = new Set<ts.Node>();
  for (const { at } of uses)
    for (let node: ts.Node = at.parent; !ts.isSourceFile(node) && !around.has(node); node = node.parent)
      around.add(node);
  const marks: TextEdit[] = [];
  for (const node of around) {
    if (!(ts.isFunctionLike(node) || ts.isClassLike(node)) || ts.isConstructorDeclaration(node)) continue;
    const mark = ownTextMark(node);
    if (!mark) return undefined;
    marks.push(insertion(mark.pos, mark.text));
  }
  return marks;
}

/** What one piece has to do with the names of the others. */
class PieceNames {
  /** What it takes when it starts, with the piece that has it. */
  readonly taken = new Map<string, number>();
  /** The uses that reach a name in another piece. */
  readonly reached: NameUse[] = [];
  /** Its own names that others take or reach. */
  readonly given = new Set<string>();
  /** Those that another piece writes. */
  readonly written = new Set<string>();
  /** Those that an earlier piece reaches. */
  readonly early = new Set<string>();
  /** Those of earlier pieces that it exports. */
  readonly exported: string[] = [];
}

/** The names that cross from piece to piece, or nothing where the module exports one that changes in another piece. */
function crossingNames(cut: FileCut): readonly PieceNames[] | undefined {
  const pieces = Array.from({ length: cut.last + 1 }, () => new PieceNames());
  const last = pieces.at(-1)!;
  for (const [name, { kind, declared, isExported, uses }] of cut.names) {
    if (kind === "import") continue;
    const home = cut.pieceOf[declared]!;
    const { given, written, early } = pieces[home]!;
    const changes = cut.changesLater(name);
    const take = (piece: number): void => {
      given.add(name);
      pieces[piece]!.taken.set(name, home);
    };
    if (home < cut.last && isExported) {
      if (changes) return undefined;
      take(cut.last);
      last.exported.push(name);
    }
    for (const use of uses) {
      const piece = cut.pieceOf[use.statement]!;
      if (piece === home) continue;
      if (piece > home && !changes) {
        take(piece);
        continue;
      }
      if (ts.isExportSpecifier(use.at.parent)) return undefined;
      given.add(name);
      if (use.isWrite) written.add(name);
      if (piece < home) early.add(name);
      pieces[piece]!.reached.push(use);
    }
  }
  return pieces;
}

/** A getter and, where another piece writes `name`, a setter. `scope` declares it for them alone. */
function accessors(name: string, isWritten: boolean, scope = ""): string {
  const read = `get ${name}() { return ${name}; ${scope}}`;
  // The parameter must not hide the name.
  return isWritten ? `${read}, set ${name}(${name}_) { ${name} = ${name}_; ${scope}}` : read;
}

/** The names of `own` that an earlier piece reaches and another one writes. */
const writtenEarly = ({ early, written }: PieceNames): string[] => [...early].filter((name) => written.has(name));

/**
 * The module with the object of all pieces. Until a piece starts, its names there are what a declaration later in the
 * text is. A write that waits, as `v = await x`, takes the object before it waits: so what is written early has one more
 * (`e0`) that stays.
 */
function sharedModule(shared: string, pieces: readonly PieceNames[], cut: FileCut): string {
  const properties = pieces.flatMap((own, piece) => {
    const names = Array.from(own.early, (name) =>
      cut.names.get(name)!.kind === "var" ? `${name}: void 0` : accessors(name, own.written.has(name), `let ${name}; `),
    );
    const staying = writtenEarly(own).map((name) => {
      const now = `${shared}.p${piece}.${name}`;
      return `get ${name}() { return ${now}; }, set ${name}(_) { ${now} = _; }`;
    });
    return Object.entries({ p: names, e: staying }).flatMap(([kind, all]) =>
      all.length > 0 ? [`${kind}${piece}: { __proto__: null, ${all.join(", ")} }`] : [],
    );
  });
  return `export const ${shared} = { ${["__proto__: null", ...properties].join(", ")} };\n`;
}

/** What a piece does before its own code. */
function pieceStart(shared: string, piece: number, own: PieceNames, cut: FileCut): string {
  const taken = Array.from(own.taken, ([name, home]) => `${name} = ${shared}.p${home}.${name}`);
  const writtenBefore = writtenEarly(own).filter((name) => cut.names.get(name)!.kind === "var");
  const given = Array.from(own.given, (name) => accessors(name, own.written.has(name)));
  return [
    taken.length > 0 ? `const ${taken.join(", ")};` : "",
    ...writtenBefore.map((name) => `${name} = ${shared}.p${piece}.${name};`),
    given.length > 0 ? `${shared}.p${piece} = { __proto__: null, ${given.join(", ")} };` : "",
  ].join("");
}

const requestOf = (file: string): string => `import ${JSON.stringify(file)};`;

/** The pieces that use what each statement imports. */
function importedIn(cut: FileCut): ReadonlyMap<number, ReadonlySet<number>> {
  const found = new Map<number, Set<number>>();
  for (const { kind, declared, uses } of cut.names.values()) {
    if (kind !== "import") continue;
    const pieces = found.get(declared) ?? new Set();
    for (const { statement } of uses) pieces.add(cut.pieceOf[statement]!);
    found.set(declared, pieces);
  }
  return found;
}

/** The statement at `place` as `piece` has it. The first piece requests all that the module does, in its order. */
function statementEdits(
  statement: ts.Statement,
  place: number,
  piece: number,
  cut: FileCut,
  importing: ReturnType<typeof importedIn>,
): TextEdit[] {
  const isLast = piece === cut.last;
  const all = [statement.getStart(), statement.end] as const;
  if (requestsModule(statement)) {
    if (importing.get(place)?.has(piece) || (isLast && ts.isExportDeclaration(statement))) return [];
    return [[...all, piece === 0 ? `import ${statement.moduleSpecifier!.getText()};` : ";"]];
  }
  // Without the semicolon the statement before could go on with the one after.
  if (cut.pieceOf[place] !== piece) return [[...all, ";"]];
  const modifiers = !isLast && ts.canHaveModifiers(statement) ? ts.getModifiers(statement) : undefined;
  const word = modifiers?.find(({ kind }) => kind === ts.SyntaxKind.ExportKeyword);
  return word ? [[word.getStart(), word.end, ""]] : [];
}

/** The edits that reach the names of `own` in the other pieces. */
function reachingEdits(shared: string, own: PieceNames, pieces: readonly PieceNames[], cut: FileCut): TextEdit[] {
  // The last one comes first, so that of two that end at one place the inner one does.
  const uses = [...own.reached].sort((a, b) => b.at.pos - a.at.pos);
  const reached = uses.flatMap(({ at }) => {
    const home = cut.pieceOf[cut.names.get(at.text)!.declared]!;
    const { early, written } = pieces[home]!;
    const kind = early.has(at.text) && written.has(at.text) ? "e" : "p";
    return reachedThrough(at, `${shared}.${kind}${home}.${at.text}`);
  });
  return [...reached, ...Array.from(new Set(uses.flatMap(ending)), (end) => insertion(end, ";"))];
}

/**
 * `module` as several, or nothing where its pieces would not do what it does. `fileOf` names the module of a piece but
 * for the last, and `sharedFile` the one that they all import.
 */
export function piecesOf(
  module: ts.SourceFile,
  cut: FileCut,
  sharedFile: string,
  fileOf: (piece: number) => string,
): FilePieces | undefined {
  const pieces = crossingNames(cut);
  if (!pieces) return undefined;
  let shared = SHARED;
  while (module.text.includes(shared)) shared += "_";
  const importing = importedIn(cut);
  const strictness = isSloppyModule(module) ? SLOPPY_DIRECTIVE : "";
  const texts = pieces.map((own, piece) => {
    const marks = textMarks(own.reached);
    if (!marks) return undefined;
    const isLast = piece === cut.last;
    const earlier = isLast ? pieces.slice(0, -1).map((_, before) => requestOf(fileOf(before))) : [];
    const edits = [
      ...module.statements.flatMap((statement, place) => statementEdits(statement, place, piece, cut, importing)),
      ...marks,
      ...reachingEdits(shared, own, pieces, cut),
    ].sort(([a, aEnd], [b, bEnd]) => a - b || aEnd - bEnd);
    // After the module's own imports, so that this one is compiled with the first piece.
    const end = [
      `import { ${shared} } from ${JSON.stringify(sharedFile)};`,
      own.exported.length > 0 ? `export { ${own.exported.join(", ")} };` : "",
    ];
    return editText(module.text, [
      insertion(
        module.statements[0]!.getStart(),
        [strictness, ...earlier, pieceStart(shared, piece, own, cut)].join(""),
      ),
      ...edits,
      insertion(module.text.length, `\n${end.join("")}`),
    ]);
  });
  if (!texts.every((text) => text !== undefined)) return undefined;
  return { shared: sharedModule(shared, pieces, cut), pieces: texts };
}
