// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8873) Which of the methods that ECMA-402 defines outside Intl a program takes from the library of Intl:
 * `x.toLocaleString("de")`, `d.toLocaleDateString()`, `a.localeCompare(b, "sv")`, `s.toLocaleUpperCase("tr")`. A program
 * that asks only for English without options gets a small part that needs no data of Intl.
 */
import type { MultiTypedAST } from "../checker/index.js";
import { takenPropertyName } from "../ir/bindings/destructuring-pattern-shape.js";
import { outermostParenthesized } from "../shared/binding-writes.js";
import { ts } from "../ts-api.js";

/** What the name of a part has at its end which does for English without options only. */
export const ENGLISH = "/en";
/** Their elements' methods get the arguments, which the realm's own methods leave out. */
const LISTS = ["Array.toLocaleString", "TypedArray.toLocaleString"];

/** A method of some object that a program reads by its name. */
interface MethodRead {
  /** The object, or the pattern that takes its properties. */
  readonly source: ts.Node;
  readonly name: string;
  /** The arguments of the call. Undefined: the method is a value, which any call may get. */
  readonly args: readonly ts.Expression[] | undefined;
}

/** The types of the realm whose methods these are; "other" for an object with its own method or that of Object. */
type Owner = "Number" | "BigInt" | "Date" | "String" | "list" | "other";

/** What the values of a program can be where their types do not tell. */
interface Values {
  bigints: boolean;
  dates: boolean;
}

const isUndefined = (node: ts.Expression): boolean => ts.isIdentifier(node) && node.text === "undefined";
const isEnglish = (node: ts.Expression): boolean =>
  isUndefined(node) || (ts.isStringLiteralLike(node) && (node.text === "en" || node.text === "en-US"));

/** The parts of the library for a read whose object is an `owner`; undefined: anything. */
type Demand = (read: MethodRead, owner: Owner | undefined, values: Values) => readonly string[];

const formatDemand: Demand = ({ name, args }, owner, { bigints, dates }) => {
  const isPlain = args !== undefined && args.length < 2 && args.every(isEnglish);
  // The elements of a list can be anything.
  const isOpen = owner === undefined || owner === "list";
  const formats = name === "toLocaleString";
  const owners = [
    formats && (isOpen || owner === "Number") && "Number",
    formats && ((isOpen && bigints) || owner === "BigInt") && "BigInt",
    ((isOpen && dates) || owner === "Date") && "Date",
  ].filter((found) => found !== false);
  return [
    ...owners.map((found) => `${found}.toLocaleString${isPlain ? ENGLISH : ""}`),
    ...(formats && isOpen && !isPlain ? LISTS : []),
  ];
};
const ofString =
  (part: string, isNeeded: (args: MethodRead["args"]) => boolean): Demand =>
  ({ args }, owner = "String") =>
    owner === "String" && isNeeded(args) ? [part] : [];
/** Without a locale the realm's own method is right. */
const caseDemand = ofString("String.toLocaleCase", (args) => !args?.every(isUndefined));

const DEMANDS: ReadonlyMap<string, Demand> = new Map([
  ["toLocaleString", formatDemand],
  ["toLocaleDateString", formatDemand],
  ["toLocaleTimeString", formatDemand],
  ["localeCompare", ofString("String.localeCompare", () => true)],
  ["toLocaleLowerCase", caseDemand],
  ["toLocaleUpperCase", caseDemand],
]);

const isStoreTarget = (node: ts.Expression): boolean => {
  const { parent } = node;
  return (
    ts.isBinaryExpression(parent) && parent.left === node && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
  );
};

/** `x.m`, `x["m"]`, `{ m } = x` for a method of the table. */
function methodRead(node: ts.Node): MethodRead | undefined {
  if (!(ts.isIdentifier(node) || ts.isStringLiteralLike(node)) || !DEMANDS.has(node.text)) return undefined;
  const { parent, text: name } = node;
  const isAccess = ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent);
  if (!isAccess || parent.expression === node)
    return takenPropertyName(parent) === node ? { source: parent.parent, name, args: undefined } : undefined;
  const method = outermostParenthesized(parent);
  if (isStoreTarget(method)) return undefined;
  const call = method.parent;
  const args = ts.isCallExpression(call) && call.expression === method ? call.arguments : undefined;
  return { source: parent.expression, name, args };
}

function ownerOf({ parent }: ts.Declaration): Owner {
  if (!ts.isInterfaceDeclaration(parent) || !parent.getSourceFile().isDeclarationFile) return "other";
  const { text } = parent.name;
  if (text === "Number" || text === "BigInt" || text === "Date" || text === "String") return text;
  return text.endsWith("Array") ? "list" : "other";
}

/** The owner of the method by its declaration. Undefined where the type is open, a union, or lacks the method. */
function declaredOwner(checker: ts.TypeChecker, { source, name }: MethodRead): Owner | undefined {
  const type = checker.getNonNullableType(checker.getTypeAtLocation(source));
  if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return undefined;
  const owners = new Set(checker.getPropertyOfType(type, name)?.declarations?.map(ownerOf));
  return owners.size === 1 ? [...owners][0] : undefined;
}

/** Uses of Date that give no date. */
const NUMBERS_OF_DATE: ReadonlySet<string> = new Set(["now", "parse", "UTC"]);
const makesDates = (node: ts.Node): boolean =>
  ts.isIdentifier(node) &&
  node.text === "Date" &&
  !(ts.isPropertyAccessExpression(node.parent) && NUMBERS_OF_DATE.has(node.parent.name.text));
const makesBigints = (node: ts.Node): boolean =>
  ts.isBigIntLiteral(node) || (ts.isIdentifier(node) && /^Big(Int|Uint)/.test(node.text));

/** The parts of the library that the methods of the program of `ast` need, and of the texts of code that it runs. */
export function localeMethods(
  { checker, sourceFiles }: MultiTypedAST,
  dynamicCode: readonly ts.SourceFile[],
): ReadonlySet<string> {
  const own = sourceFiles.filter(({ isDeclarationFile }) => !isDeclarationFile);
  const sources = [...own, ...dynamicCode];
  if (!sources.some(({ text }) => [...DEMANDS.keys()].some((name) => text.includes(name)))) return new Set();
  const reads: { read: MethodRead; owner: Owner | undefined }[] = [];
  const values: Values = { bigints: false, dates: false };
  const visit = (node: ts.Node, isChecked: boolean): void => {
    values.bigints ||= makesBigints(node);
    values.dates ||= makesDates(node);
    const read = methodRead(node);
    // The checker does not know the texts of dynamic code.
    if (read) reads.push({ read, owner: isChecked ? declaredOwner(checker, read) : undefined });
    ts.forEachChild(node, (child) => visit(child, isChecked));
  };
  for (const source of own) visit(source, true);
  for (const source of dynamicCode) visit(source, false);
  const parts = new Set(reads.flatMap(({ read, owner }) => DEMANDS.get(read.name)!(read, owner, values)));
  // The whole part does for English too.
  return new Set([...parts].filter((part) => !(part.endsWith(ENGLISH) && parts.has(part.slice(0, -ENGLISH.length)))));
}
