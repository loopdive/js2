// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The `var`s and functions that a direct eval may or may not give the function around it: only some of its texts
 * declare them, or code deletes them (§19.2.1.3). Until one is there its name means what it means around the function.
 *
 * Such a function gets two `var`s for each, one that says whether the name is there and one for its value. The texts
 * are written with the names they have. Then every reference to one, in the texts and in the code around them, chooses:
 * `x` becomes `(there ? own : x)`.
 */
import {
  isAssignmentOperator,
  isNonReferenceName,
  isStoreTarget,
  outermostParenthesized,
} from "../../shared/binding-writes.js";
import { isAnonymousFunctionDefinition } from "../../shared/named-evaluation.js";
import {
  applyEdits,
  insertion,
  isBroughtIn,
  markedText,
  markWrittenOver,
  overWritten,
  suppliedText,
  textMark,
  type TextEdit,
} from "../../shared/written-over-source.js";
import { ts } from "../../ts-api.js";
import { bindsBelow } from "../analysis/ast-scope.js";
import { inPlaceOfName } from "./guarded-eval-call.js";
import { placeOfMark } from "./place-of-mark.js";
import { isPrivateName, WRITTEN_NAME_PREFIX, WRITTEN_VALUE } from "./written-names.js";

/** The names that hold one optional `var` of a function. */
export interface OptionalVar {
  readonly there: string;
  readonly own: string;
}

const THERE = `${WRITTEN_NAME_PREFIX}there_`;
const OWN = `${WRITTEN_NAME_PREFIX}own_`;

/** What stands for the number of a body in a text whose caller is not seen yet. */
const CALLERS = "of_caller";
const callersPairs = new RegExp(`(${THERE}|${OWN})${CALLERS}_([\\w$\\u0080-\\uffff]+)`, "g");

/** The names that `text` may give the function around its eval. */
export const givenToCaller = (text: string): ReadonlySet<string> =>
  new Set([...text.matchAll(callersPairs)].map(([, , name]) => name!));

/** The optional `var`s that the rewrite of a file, or of a text in it, makes, by the body of their function. */
export class OptionalVars {
  /** Names came up that the texts written until then took for others. */
  grew = false;
  private readonly bodies = new Map<ts.Node, { readonly number: number; readonly names: Set<string> }>();

  /** `counter`: no two bodies of a program have the same number. */
  constructor(private readonly counter = { next: 0 }) {}

  /** Those of a text in the file. */
  ofText = (): OptionalVars => new OptionalVars(this.counter);

  namesOf = (body: ts.Node): ReadonlySet<string> | undefined => this.bodies.get(body)?.names;

  add(body: ts.Node, name: string): void {
    let made = this.bodies.get(body);
    if (!made) this.bodies.set(body, (made = { number: this.counter.next++, names: new Set() }));
    this.grew ||= !made.names.has(name);
    made.names.add(name);
  }

  /** `body`: that of a function that has `name`, or the text itself for the function around its eval. */
  of(body: ts.Node, name: string): OptionalVar {
    const suffix = `${this.numberOf(body)}_${name}`;
    return { there: THERE + suffix, own: OWN + suffix };
  }

  /** `text` in the function with `body`, which has every name that the text gives it. */
  inBody = (body: ts.Node, text: string): string =>
    text.replace(callersPairs, (_, half: string, name: string) => `${half}${this.numberOf(body)}_${name}`);

  private numberOf = (body: ts.Node): number | string => this.bodies.get(body)?.number ?? CALLERS;

  /** The declarations, at the end of each body: they hold nothing until an eval runs. */
  declarations(): readonly TextEdit[] {
    return [...this.bodies].map(([body, { names }]) =>
      insertion(
        body.end - 1,
        `\nvar ${[...names].flatMap((name) => Object.values(this.of(body, name) as object)).join(", ")};`,
      ),
    );
  }
}

/** What stores `value` as the `var`, which is there from then on. */
export const optionalStore = ({ there, own }: OptionalVar, value: string): string =>
  `${there} = true; ${own} = ${value};`;

/** What declares the `var` of a text, which keeps the value it has. */
export const optionalDeclaration = (pair: OptionalVar): string =>
  `if (!${pair.there}) { ${optionalStore(pair, "void 0")} }`;

/**
 * `edits` of `file`, and in the program they make those of every reference to one of its optional `var`s; undefined
 * where one has no such form.
 */
export function withOptionalReads(file: ts.SourceFile, edits: readonly TextEdit[]): readonly TextEdit[] | undefined {
  if (!edits.some(({ text }) => text.includes(THERE))) return edits;
  const made = { source: file.text, edits };
  const written = ts.createSourceFile(
    file.fileName,
    applyEdits(file.text, edits),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  markWrittenOver([written], new Map([[file.fileName, made]]));
  const further = referenceEdits(written);
  return further && overWritten(edits, further);
}

/** Every reference to an optional `var` below `file`, and the marks of the functions that hold one. */
function referenceEdits(file: ts.SourceFile): readonly TextEdit[] | undefined {
  const edits: TextEdit[] = [];
  /** `owners`: the functions around `node` that have optional `var`s, innermost first. False where one has no form. */
  const visit = (node: ts.Node, owners: readonly Owner[]): boolean => {
    const own = ownerOf(node);
    const around = own ? [own, ...owners] : owners;
    const before = edits.length;
    const pairs = ts.isIdentifier(node) ? pairsOf(node, around) : [];
    if (pairs.length > 0) {
      const written = editsOfReference(node as ts.Identifier, pairs);
      if (!written) return false;
      edits.push(...written);
    }
    if (ts.isStringLiteral(node) && node.text.includes(THERE)) {
      const text = textOfFunction(node.text);
      if (text === undefined) return false;
      edits.push({ pos: node.getStart(), end: node.end, text: JSON.stringify(text) });
    }
    if (ts.forEachChild(node, (child) => !visit(child, around)) === true) return false;
    if (edits.length === before || !ts.isFunctionLike(node) || !answersItsText(node, file)) return true;
    const place = placeOfMark(node);
    if (place !== undefined)
      edits.push(insertion(place, ` ${textMark(suppliedText(file, node.getStart(), node.end))}`));
    return place !== undefined;
  };
  return visit(file, []) ? edits : undefined;
}

/** The body `text` of a function that `Function` makes, with its own references written. */
function textOfFunction(text: string): string | undefined {
  const [head, tail] = ["(function () {\n", "\n})"];
  const source = head + text + tail;
  const edits = referenceEdits(ts.createSourceFile("text.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS));
  return edits && applyEdits(source, edits).slice(head.length, -tail.length);
}

/** Whether nothing but the code of `fn` says what its `toString` answers: a function of a text without a mark. */
function answersItsText(fn: ts.SignatureDeclaration, file: ts.SourceFile): boolean {
  if (!isBroughtIn(file, fn.getStart()) || markedText(fn.getText()) !== undefined) return false;
  // No code gets hold of a function that is called where it stands, or of one that js2 wrote.
  const { parent } = outermostParenthesized(fn as ts.ArrowFunction);
  return !(ts.isCallExpression(parent) || (ts.isVariableDeclaration(parent) && isPrivateName(parent.name.getText())));
}

/** A function with optional `var`s. */
interface Owner {
  readonly node: ts.Node;
  readonly pairs: ReadonlyMap<string, OptionalVar>;
}

function ownerOf(node: ts.Node): Owner | undefined {
  const body = ts.isFunctionLike(node) ? (node as ts.FunctionLikeDeclaration).body : undefined;
  if (!body || !ts.isBlock(body)) return undefined;
  const pairs = new Map<string, OptionalVar>();
  for (const statement of body.statements)
    if (ts.isVariableStatement(statement))
      for (const { name } of statement.declarationList.declarations) {
        const [, suffix, held] = (ts.isIdentifier(name) && DECLARED.exec(name.text)) || [];
        if (held !== undefined) pairs.set(held, { there: THERE + suffix, own: OWN + suffix });
      }
  return pairs.size > 0 ? { node, pairs } : undefined;
}

const DECLARED = new RegExp(`^${THERE}(\\d+_(.+))$`);

/** The `var`s that `name` may mean, in the order of the scopes around it. */
function pairsOf(name: ts.Identifier, owners: readonly Owner[]): readonly OptionalVar[] {
  const pairs: OptionalVar[] = [];
  if (isNonReferenceName(name) || (ts.isBindingElement(name.parent) && name.parent.propertyName === name)) return pairs;
  for (const owner of owners) {
    if (bindsBelow(name, owner.node)) break;
    const pair = owner.pairs.get(name.text);
    if (pair) pairs.push(pair);
  }
  return pairs;
}

const choose = (pairs: readonly OptionalVar[], form: (name: string, pair?: OptionalVar) => string, name: string) =>
  `(${pairs.map((pair) => `${pair.there} ? ${form(pair.own, pair)} : `).join("")}${form(name)})`;

/** What stands in place of `name` and of the operation it is the operand of; undefined where that has no form. */
function editsOfReference(name: ts.Identifier, pairs: readonly OptionalVar[]): readonly TextEdit[] | undefined {
  // The object of a `with` may hold the name.
  if (isInHoldingWith(name)) return undefined;
  const operand = outermostParenthesized(name);
  const { parent } = operand;
  const chosen = (form: (name: string, pair?: OptionalVar) => string) => choose(pairs, form, name.text);
  const inPlace = (node: ts.Node, text: string): TextEdit[] => [
    { pos: node.getStart(), end: node.end, text: inPlaceOfName(node, text) },
  ];
  const read = chosen((each) => each);
  const store = chosen((each) => `(${WRITTEN_VALUE}) => ${each} = ${WRITTEN_VALUE}`);
  if (ts.isTypeOfExpression(parent))
    return inPlace(
      parent,
      chosen((each) => `typeof ${each}`),
    );
  if (ts.isDeleteExpression(parent))
    return inPlace(
      parent,
      chosen((each, pair) => (pair ? `(${pair.there} = false, true)` : `delete ${each}`)),
    );
  if ((ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) && isStoreTarget(name)) {
    const operator = ts.tokenToString(parent.operator)!;
    return inPlace(
      parent,
      chosen((each) => (ts.isPrefixUnaryExpression(parent) ? operator + each : each + operator)),
    );
  }
  const isAssigned =
    ts.isBinaryExpression(parent) && parent.left === operand && isAssignmentOperator(parent.operatorToken.kind);
  // `x = 1` in a pattern is a target with a default.
  if (isAssigned && !isStoreTarget(parent)) return editsOfAssignment(parent, name.text, read, store);
  if (isStoreTarget(name)) return editsOfTarget(name, store);
  if (ts.isShorthandPropertyAssignment(name.parent)) return [insertion(name.end, `: ${read}`)];
  return inPlace(name, read);
}

/** `x = v` as `store(v)`, `x += v` as `store(read + (v))` and `x ||= v` as `read || store(v)`. */
function editsOfAssignment(
  { left, operatorToken, right }: ts.BinaryExpression,
  name: string,
  read: string,
  store: string,
): readonly TextEdit[] {
  const operator = operatorToken.getText().slice(0, -1);
  const isLogical = /^(?:&&|\|\||\?\?)$/.test(operator);
  const isNamed = (operator === "" || isLogical) && isAnonymousFunctionDefinition(right);
  const [open, close] = isNamed ? [`({ ${name}: `, ` }).${name}`] : ["(", ")"];
  const before = isLogical ? `(${read} ${operator} ${store}(` : `${store}(${operator && `${read} ${operator} `}`;
  return [
    { pos: left.getStart(), end: right.getStart(), text: inPlaceOfName(left, before + open) },
    insertion(right.end, `${close})${isLogical ? ")" : ""}`),
  ];
}

/** A target in a pattern, or of a loop, as a member whose setter is the store. */
function editsOfTarget(name: ts.Identifier, store: string): readonly TextEdit[] | undefined {
  const element = outermostParenthesized(name).parent;
  if (ts.isBinaryExpression(element) && isAnonymousFunctionDefinition(element.right)) return undefined;
  const target = `({ set to(${WRITTEN_VALUE}) { ${store}(${WRITTEN_VALUE}); } }).to`;
  if (!ts.isShorthandPropertyAssignment(element)) return [{ pos: name.getStart(), end: name.end, text: target }];
  if (element.objectAssignmentInitializer && isAnonymousFunctionDefinition(element.objectAssignmentInitializer))
    return undefined;
  return [insertion(name.end, `: ${target}`)];
}

/** Whether a `with` around `name` may have an object that holds it: every one but `{}`. */
const isInHoldingWith = (name: ts.Identifier): boolean =>
  ts.findAncestor(
    name,
    (node) =>
      ts.isWithStatement(node) &&
      node.statement.pos <= name.pos &&
      !(
        ts.isObjectLiteralExpression(node.expression) &&
        node.expression.properties.length === 0 &&
        !(name.text in Object.prototype)
      ),
  ) !== undefined;
