// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#4365) The agent programs of a Test262 body, compiled ahead for the host's agents (tests/test262-agent-runtime.js).
 *
 * Every `$262.agent.start(text)` of the corpus passes a template literal whose substitutions stand where a number does,
 * so its text is a pattern: the literal parts around numeric holes. A text the agent runtime matches against the
 * pattern holds, in each hole, the canonical string of a non-negative finite Number; with the hole written as a
 * parameter of that value, the pattern's program is the text's program, as the hole stands in a position where an
 * identifier and a numeric literal of the same value evaluate alike ({@link admitsValue}).
 *
 * Each program becomes a generator function: its own `$262` and the agent's operations as parameters, then the holes.
 * Every Atomics call in it yields first, so other agents and the main program run between atomic operations, and
 * `Atomics.wait` and `$262.agent.sleep` become polls the runtime resumes. The program runs in the main program's realm
 * and scope, so a text may name only what it declares or a fresh realm's globals hold ({@link Names}). A text this
 * cannot write as such a program gets none: its start throws there by name.
 */
import { runInNewContext } from "node:vm";
import { ts } from "../src/ts-api.js";

/** The source of `__js2wasm_agent_programs()`, the patterns of `body`'s agent texts and their programs. */
export function agentProgramsSource(body: string): string {
  const rows = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (isStartCall(node)) {
      const row = programRow(node.arguments[0]!);
      if (row !== undefined) rows.add(row);
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(body));
  return `function __js2wasm_agent_programs() {\n  return [\n${[...rows].join(",\n")}\n  ];\n}\n`;
}

const HOLE = "__js2wasm_hole_";
const OPERATIONS = "__js2wasm_agent";
/** The members of an agent's `$262.agent` its program may call; `sleep` suspends it. */
const AGENT_MEMBERS = new Set(["leaving", "monotonicNow", "receiveBroadcast", "report", "sleep"]);

const parse = (text: string) => ts.createSourceFile("agent.js", text, ts.ScriptTarget.ESNext, true, ts.ScriptKind.JS);

const isStartCall = (node: ts.Node): node is ts.CallExpression =>
  ts.isCallExpression(node) && node.arguments.length === 1 && agentMember(node.expression) === "start";

/** `m` where `callee` is `$262.agent.m`. */
function agentMember(callee: ts.Expression): string | undefined {
  if (!ts.isPropertyAccessExpression(callee) || !ts.isPropertyAccessExpression(callee.expression)) return undefined;
  const { expression, name } = callee.expression;
  return ts.isIdentifier(expression) && expression.text === "$262" && name.text === "agent"
    ? callee.name.text
    : undefined;
}

/** `[statics, program]` of a start's text, or undefined where it is no pattern this writes as a program. */
function programRow(text: ts.Expression): string | undefined {
  const statics = ts.isTemplateExpression(text)
    ? [text.head.text, ...text.templateSpans.map((span) => span.literal.text)]
    : ts.isStringLiteralLike(text)
      ? [text.text]
      : undefined;
  if (statics === undefined || statics.some((part) => part.includes("__js2wasm_"))) return undefined;
  const holes = statics.slice(1).map((_, k) => HOLE + k);
  const body = rewritten(statics.map((part, k) => (k === 0 ? part : holes[k - 1] + part)).join(""), holes);
  if (body === undefined) return undefined;
  const row = `    [${JSON.stringify(statics)}, function* ($262, ${[OPERATIONS, ...holes].join(", ")}) {\n${body}\n}]`;
  return parse(`[${row}]`).parseDiagnostics.length === 0 ? row : undefined;
}

/** An edit of the agent text: its range [pos, end) replaced by `text`. */
interface Edit {
  readonly pos: number;
  readonly end: number;
  readonly text: string;
}
const insert = (pos: number, text: string): Edit => ({ pos, end: pos, text });

/** The broadcast callbacks of an agent text, which become generators, so that their calls may suspend. */
type Callbacks = Set<ts.Node>;

/**
 * The agent text with its holes and suspensions written for a generator, or undefined where a hole is not one
 * {@link admitsValue} admits, a suspension or an Atomics call stands outside the agent's top level and its broadcast
 * callback, or the text depends on being a script of its own (`this`, `arguments`, `return` and `yield` at its top).
 */
function rewritten(text: string, holes: readonly string[]): string | undefined {
  const source = parse(text);
  if (source.parseDiagnostics.length > 0) return undefined;
  const callbacks: Callbacks = new Set();
  const names: Names = { holes, seen: new Set(), known: knownNames(source) };
  const edits: Edit[] = [];
  const visit = (node: ts.Node): boolean => {
    const own = nodeEdits(node, source, callbacks, names);
    if (own === undefined) return false;
    edits.push(...own);
    return ts.forEachChild(node, (child) => (visit(child) ? undefined : true)) !== true;
  };
  if (!visit(source) || names.seen.size !== holes.length) return undefined;
  return edits
    .sort((a, b) => b.pos - a.pos || b.end - a.end)
    .reduce((written, { pos, end, text: by }) => written.slice(0, pos) + by + written.slice(end), text);
}

/** The function `node` runs in, where `this` and `arguments` are its own: undefined at the agent's top level. */
const scriptOwner = (node: ts.Node) =>
  ts.findAncestor(node.parent, (n) => ts.isFunctionLike(n) && !ts.isArrowFunction(n));

/** The edits `node` itself needs, or undefined where it bars the program. */
function nodeEdits(
  node: ts.Node,
  source: ts.SourceFile,
  callbacks: Callbacks,
  names: Names,
): readonly Edit[] | undefined {
  if (ts.isCallExpression(node)) return callEdits(node, source, callbacks);
  if (ts.isIdentifier(node)) return identifierAllowed(node, names) ? [] : undefined;
  if (node.kind === ts.SyntaxKind.ThisKeyword || ts.isReturnStatement(node))
    return scriptOwner(node) === undefined ? undefined : [];
  return [];
}

/**
 * A broadcast callback becomes a generator; an Atomics call yields first; `Atomics.wait` and `$262.agent.sleep` become
 * the agent's polls of the same name. Each of those calls stands at the top level or directly in a callback.
 */
function callEdits(node: ts.CallExpression, source: ts.SourceFile, callbacks: Callbacks): readonly Edit[] | undefined {
  const member = agentMember(node.expression);
  if (member === "receiveBroadcast") {
    const [callback] = node.arguments;
    if (
      node.arguments.length !== 1 ||
      !ts.isFunctionExpression(callback!) ||
      callback.asteriskToken ||
      callback.modifiers?.length ||
      ts.findAncestor(node.parent, ts.isFunctionLike)
    )
      return undefined;
    callbacks.add(callback);
    return [insert(callback.getStart(source) + "function".length, "*")];
  }
  const operation = member === "sleep" ? member : atomicsMember(node.expression);
  if (operation === undefined) return [];
  const owner = ts.findAncestor(node.parent, ts.isFunctionLike);
  if (owner !== undefined && !callbacks.has(owner)) return undefined;
  const start = node.getStart(source);
  if (operation !== "wait" && operation !== "sleep") return [insert(start, "(yield, "), insert(node.end, ")")];
  return [
    insert(start, "(yield* "),
    { pos: start, end: node.expression.end, text: `${OPERATIONS}.${operation}` },
    insert(node.end, ")"),
  ];
}

/** `name` where `callee` is `Atomics.name` and not `waitAsync`, whose jobs no agent runs yet. */
function atomicsMember(callee: ts.Expression): string | undefined {
  return ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    callee.expression.text === "Atomics" &&
    callee.name.text !== "waitAsync"
    ? callee.name.text
    : undefined;
}

/**
 * What an identifier of an agent text may name: a hole, each once (`seen`), or a name the text declares or that is a
 * global of a fresh realm (`known`). The program runs in the main program's realm and scope, so any other name could
 * reach a binding of the main program that a real agent does not see.
 */
interface Names {
  readonly holes: readonly string[];
  readonly seen: Set<string>;
  readonly known: ReadonlySet<string>;
}

/** The globals of a fresh realm but `globalThis`, whose properties the main program would share. */
const REALM_GLOBALS: readonly string[] = (runInNewContext("Object.getOwnPropertyNames(globalThis)") as string[]).filter(
  (name) => name !== "globalThis",
);

/** Where the identifier `node` declares a binding of its name. */
function declares(node: ts.Identifier): boolean {
  const { parent } = node;
  return (
    (ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isBindingElement(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isFunctionExpression(parent) ||
      ts.isClassLike(parent)) &&
    parent.name === node
  );
}

/** The names the identifiers of `source` may read without a hole: those it declares, and {@link REALM_GLOBALS}. */
function knownNames(source: ts.SourceFile): ReadonlySet<string> {
  const known = new Set(REALM_GLOBALS);
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && declares(node)) known.add(node.text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return known;
}

/** Whether the identifier `node` reads a binding: it is no member name, property key or label. */
function readsBinding(node: ts.Identifier): boolean {
  const { parent } = node;
  if (ts.isBindingElement(parent)) return parent.propertyName !== node;
  if (ts.isLabeledStatement(parent) || ts.isBreakOrContinueStatement(parent)) return parent.label !== node;
  const keyed =
    ts.isPropertyAccessExpression(parent) ||
    ts.isPropertyAssignment(parent) ||
    ts.isMethodDeclaration(parent) ||
    ts.isAccessor(parent) ||
    ts.isPropertyDeclaration(parent);
  return !(keyed && parent.name === node);
}

/**
 * Whether the identifier `node` may stand in a program: a hole once and where it {@link admitsValue}, `Atomics` and
 * `$262` only as the callee's root of an operation {@link rewritten} writes or allows, no `yield`, `arguments` only in a
 * function, and any other binding only where it is {@link Names}' `known`.
 */
function identifierAllowed(node: ts.Identifier, { holes, seen, known }: Names): boolean {
  const { text, parent } = node;
  if (holes.includes(text)) {
    if (seen.has(text) || !admitsValue(node)) return false;
    seen.add(text);
    return true;
  }
  if (text === "yield" || text.startsWith("__js2wasm_")) return false;
  if (text === "arguments") return scriptOwner(node) !== undefined;
  const callee = ts.isPropertyAccessExpression(parent) && parent.expression === node ? parent : undefined;
  if (text === "Atomics") return callee !== undefined && isCallee(callee) && atomicsMember(callee) !== undefined;
  if (text === "$262") {
    const member = callee && ts.isPropertyAccessExpression(callee.parent) ? callee.parent : undefined;
    return member !== undefined && isCallee(member) && AGENT_MEMBERS.has(agentMember(member) ?? "");
  }
  return !readsBinding(node) || known.has(text);
}

const isCallee = (node: ts.Expression) => ts.isCallExpression(node.parent) && node.parent.expression === node;

/**
 * Whether `hole` stands where its value is read and nothing else: an argument, an operand of a binary operator that
 * is no assignment, an element index, an initializer, a returned value, an array element, a branch of a conditional,
 * or in parentheses. There a numeric literal reads as the same value.
 */
function admitsValue(hole: ts.Identifier): boolean {
  const { parent } = hole;
  if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) return parent.expression !== hole;
  if (ts.isBinaryExpression(parent)) {
    const operator = parent.operatorToken.kind;
    const assigns = operator >= ts.SyntaxKind.FirstAssignment && operator <= ts.SyntaxKind.LastAssignment;
    return !(assigns && parent.left === hole) && operator !== ts.SyntaxKind.AsteriskAsteriskToken;
  }
  if (ts.isElementAccessExpression(parent)) return parent.argumentExpression === hole;
  if (ts.isVariableDeclaration(parent)) return parent.initializer === hole;
  if (ts.isConditionalExpression(parent)) return parent.condition !== hole;
  return ts.isReturnStatement(parent) || ts.isArrayLiteralExpression(parent) || ts.isParenthesizedExpression(parent);
}
