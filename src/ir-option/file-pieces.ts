// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10208) A large module written as several that run one after the other. A piece takes the values that stay as they
// are when it starts, under their own names. Any other name of another piece is read and written where it is, through
// accessors that the piece which declares it makes at its start.

import { outermostParenthesized } from "../shared/binding-writes.js";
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

const isExported = (statement: ts.Statement): boolean =>
  ts.canHaveModifiers(statement) &&
  ts.getModifiers(statement)?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword) === true;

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
function crossingNames({ statements }: ts.SourceFile, cut: FileCut): readonly PieceNames[] | undefined {
  const pieces = Array.from({ length: cut.last + 1 }, () => new PieceNames());
  const last = pieces.at(-1)!;
  for (const [name, { kind, declared, uses }] of cut.names) {
    if (kind === "import") continue;
    const home = cut.pieceOf[declared]!;
    const { given, written, early } = pieces[home]!;
    const changes = cut.changesLater(name);
    const take = (piece: number): void => {
      given.add(name);
      pieces[piece]!.taken.set(name, home);
    };
    if (home < cut.last && isExported(statements[declared]!)) {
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

/** The module with the object of all pieces. Until a piece starts, its names there are what a declaration later in the text is. */
function sharedModule(shared: string, pieces: readonly PieceNames[], cut: FileCut): string {
  const properties = pieces.flatMap(({ early, written }, piece) => {
    const names = Array.from(early, (name) =>
      cut.names.get(name)!.kind === "var" ? `${name}: void 0` : accessors(name, written.has(name), `let ${name}; `),
    );
    return names.length > 0 ? [`p${piece}: { __proto__: null, ${names.join(", ")} }`] : [];
  });
  return `export const ${shared} = { ${["__proto__: null", ...properties].join(", ")} };\n`;
}

/** What a piece does before its own code. */
function pieceStart(shared: string, piece: number, own: PieceNames, cut: FileCut): string {
  const taken = Array.from(own.taken, ([name, home]) => `${name} = ${shared}.p${home}.${name}`);
  const writtenBefore = [...own.early].filter((name) => own.written.has(name) && cut.names.get(name)!.kind === "var");
  const given = Array.from(own.given, (name) => accessors(name, own.written.has(name)));
  return [
    taken.length > 0 ? `const ${taken.join(", ")};` : "",
    ...writtenBefore.map((name) => `${name} = ${shared}.p${piece}.${name};`),
    given.length > 0 ? `${shared}.p${piece} = { __proto__: null, ${given.join(", ")} };` : "",
  ].join("");
}

const requestOf = (file: string): string => `import ${JSON.stringify(file)};`;

/** The statement as `piece` has it: the first piece requests all that the module does, in its order. */
function requestEdits(
  statement: ts.ImportDeclaration | ts.ExportDeclaration,
  isUsed: boolean,
  isFirst: boolean,
): TextEdit[] {
  if (isUsed) return [];
  return [[statement.getStart(), statement.end, isFirst ? `import ${statement.moduleSpecifier!.getText()};` : ";"]];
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
  const pieces = crossingNames(module, cut);
  if (!pieces) return undefined;
  let shared = SHARED;
  while (module.text.includes(shared)) shared += "_";
  const { statements } = module;
  const importedIn = new Map<number, Set<number>>();
  for (const { kind, declared, uses } of cut.names.values())
    if (kind === "import") {
      const using = importedIn.get(declared) ?? new Set();
      for (const { statement } of uses) using.add(cut.pieceOf[statement]!);
      importedIn.set(declared, using);
    }
  const texts = pieces.map((own, piece) => {
    const isLast = piece === cut.last;
    const marks = textMarks(own.reached);
    if (!marks) return undefined;
    const start = [
      ...(isLast ? pieces.slice(0, -1).map((_, earlier) => requestOf(fileOf(earlier))) : []),
      `import { ${shared} } from ${JSON.stringify(sharedFile)};`,
      pieceStart(shared, piece, own, cut),
    ];
    const edits = statements.flatMap((statement, place): TextEdit[] => {
      if (requestsModule(statement)) {
        const isUsed = importedIn.get(place)?.has(piece) || (isLast && ts.isExportDeclaration(statement));
        return requestEdits(statement as ts.ImportDeclaration, isUsed, piece === 0);
      }
      // Without the semicolon the statement before could go on with the one after.
      if (cut.pieceOf[place] !== piece) return [[statement.getStart(), statement.end, ";"]];
      if (isLast || !isExported(statement)) return [];
      const word = (statement as ts.FunctionDeclaration).modifiers!.find(
        ({ kind }) => kind === ts.SyntaxKind.ExportKeyword,
      )!;
      return [[word.getStart(), word.end, ""]];
    });
    const exported = own.exported.length > 0 ? `\nexport { ${own.exported.join(", ")} };` : "";
    const reached = own.reached.flatMap(({ at }) => {
      const home = cut.pieceOf[cut.names.get(at.text)!.declared]!;
      return reachedThrough(at, `${shared}.p${home}.${at.text}`);
    });
    const inOrder = [...edits, ...marks, ...reached].sort(([a, aEnd], [b, bEnd]) => a - b || aEnd - bEnd);
    const first = statements[0]!.getStart();
    return editText(module.text, [
      insertion(first, start.join("")),
      ...inOrder,
      insertion(module.text.length, exported),
    ]);
  });
  if (!texts.every((text) => text !== undefined)) return undefined;
  return { shared: sharedModule(shared, pieces, cut), pieces: texts };
}
