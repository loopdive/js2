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
 * `Atomics.wait`, `$262.agent.sleep` and (#9146) the await of what `Atomics.waitAsync` answers become polls the runtime
 * resumes, so that no agent queues a job in the main program's realm. The program runs in the main program's realm
 * and scope, so a read of a name the text does not declare and a fresh realm does not hold throws, as in a real agent
 * ({@link Names}). A text this cannot write as such a program gets none: its start throws there by name.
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

/** The {@link AgentFunction}s of an agent text, which become generators, so that their calls may suspend. */
type AgentFunctions = Set<ts.Node>;

/** A function that only the agent itself runs: its broadcast callback, or the async function its text ends by calling. */
type AgentFunction = ts.FunctionExpression | (ts.ArrowFunction & { readonly body: ts.Block });

/**
 * The agent text with its holes and suspensions written for a generator, or undefined where a hole is not one
 * {@link admitsValue} admits, a suspension or an Atomics call stands outside the agent's top level and its
 * {@link AgentFunction}s, or the text depends on being a script of its own (`this`, `arguments`, `return` and `yield` at its top).
 */
function rewritten(text: string, holes: readonly string[]): string | undefined {
  const source = parse(text);
  if (source.parseDiagnostics.length > 0) return undefined;
  const functions: AgentFunctions = new Set();
  const names: Names = { holes, seen: new Set(), known: knownNames(source) };
  const edits: Edit[] = [];
  const visit = (node: ts.Node): boolean => {
    const own = nodeEdits(node, source, functions, names);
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
  functions: AgentFunctions,
  names: Names,
): readonly Edit[] | undefined {
  if (ts.isCallExpression(node)) return callEdits(node, source, functions);
  if (ts.isAwaitExpression(node)) return awaitEdits(node, source, functions);
  if (ts.isForOfStatement(node) && node.awaitModifier !== undefined) return undefined;
  if (ts.isIdentifier(node)) return identifierEdits(node, source, names);
  if (node.kind === ts.SyntaxKind.ThisKeyword || ts.isReturnStatement(node))
    return scriptOwner(node) === undefined ? undefined : [];
  return [];
}

/**
 * An {@link AgentFunction} becomes a generator; an Atomics call yields first; `Atomics.wait` and `$262.agent.sleep`
 * become the agent's polls of the same name. Each of those calls stands at the top level or directly in such a function.
 */
function callEdits(
  node: ts.CallExpression,
  source: ts.SourceFile,
  functions: AgentFunctions,
): readonly Edit[] | undefined {
  const member = agentMember(node.expression);
  if (member === "receiveBroadcast") {
    const [callback] = node.arguments;
    if (node.arguments.length !== 1 || !isAgentFunction(callback!) || ts.findAncestor(node.parent, ts.isFunctionLike))
      return undefined;
    functions.add(callback);
    return generatorEdits(callback, source);
  }
  const last = lastCallee(node, source);
  if (last !== undefined) {
    functions.add(last);
    return [insert(node.getStart(source), "yield* "), ...generatorEdits(last, source)];
  }
  const operation = member === "sleep" ? member : atomicsMember(node.expression);
  if (operation === undefined) return [];
  if (!suspends(node, functions)) return undefined;
  if (operation !== "wait" && operation !== "sleep") return wrapped(node, source, "(yield, ");
  return [
    ...wrapped(node, source, "(yield* "),
    { pos: node.getStart(source), end: node.expression.end, text: `${OPERATIONS}.${operation}` },
  ];
}

const wrapped = (node: ts.Node, source: ts.SourceFile, open: string): readonly Edit[] => [
  insert(node.getStart(source), open),
  insert(node.end, ")"),
];

/** Whether `node` stands at the agent's top level or directly in one of its `functions`, all of them generators. */
function suspends(node: ts.Node, functions: AgentFunctions): boolean {
  const owner = ts.findAncestor(node.parent, ts.isFunctionLike);
  return owner === undefined || functions.has(owner);
}

function isAgentFunction(node: ts.Expression): node is AgentFunction {
  if (ts.isArrowFunction(node)) return ts.isBlock(node.body);
  return ts.isFunctionExpression(node) && node.asteriskToken === undefined;
}

/**
 * The async function `node` calls where that call is the last statement of the text: nothing of the agent runs beside
 * it, so the agent may run it to its end.
 */
function lastCallee(node: ts.CallExpression, source: ts.SourceFile): AgentFunction | undefined {
  const callee = ts.skipParentheses(node.expression);
  const last = source.statements.at(-1);
  const ends = last !== undefined && ts.isExpressionStatement(last) && last.expression === node;
  return ends && isAgentFunction(callee) && isAsync(callee) ? callee : undefined;
}

const isAsync = (fn: AgentFunction) => fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ?? false;

/** `fn` written as a generator. An arrow's own `this` and `arguments` are the script's, which {@link nodeEdits} bars. */
function generatorEdits(fn: AgentFunction, source: ts.SourceFile): readonly Edit[] {
  const start = fn.getStart(source);
  if (ts.isFunctionExpression(fn)) {
    const keyword = fn.getChildren(source).find((child) => child.kind === ts.SyntaxKind.FunctionKeyword)!;
    return [{ pos: start, end: keyword.end, text: "function*" }];
  }
  const parameters = fn.parameters.map((parameter) => parameter.getText(source)).join(", ");
  return [{ pos: start, end: fn.equalsGreaterThanToken.end, text: `function* (${parameters})` }];
}

/**
 * (#9146) `await Atomics.waitAsync(…).value` directly in an async {@link AgentFunction}: the agent's poll of that wait.
 * Its operand is a string or a waiter's promise, which only a notify or its timeout fulfils. Another operand could need
 * a job, and no agent runs jobs.
 */
function awaitEdits(
  node: ts.AwaitExpression,
  source: ts.SourceFile,
  functions: AgentFunctions,
): readonly Edit[] | undefined {
  const operand = ts.skipParentheses(node.expression);
  const waits =
    ts.isPropertyAccessExpression(operand) &&
    operand.name.text === "value" &&
    ts.isCallExpression(operand.expression) &&
    atomicsMember(operand.expression.expression) === "waitAsync";
  if (!waits || !suspends(node, functions)) return undefined;
  return [
    { pos: node.getStart(source), end: node.expression.getStart(source), text: `(yield* ${OPERATIONS}.outcome(` },
    insert(node.end, "))"),
  ];
}

/** `name` where `callee` is `Atomics.name`. */
function atomicsMember(callee: ts.Expression): string | undefined {
  return ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    callee.expression.text === "Atomics"
    ? callee.name.text
    : undefined;
}

/**
 * What an identifier of an agent text may name: a hole, each once (`seen`), or a name the text declares or that is a
 * global of a fresh realm (`known`). The program runs in the main program's realm and scope, so any other name would
 * reach a binding of the main program that a real agent does not see ({@link identifierEdits}).
 */
interface Names {
  readonly holes: readonly string[];
  readonly seen: Set<string>;
  readonly known: ReadonlySet<string>;
}

/** The globals of a fresh realm. */
const REALM_GLOBALS: readonly string[] = runInNewContext("Object.getOwnPropertyNames(globalThis)");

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

const allowed = (holds: boolean): readonly Edit[] | undefined => (holds ? [] : undefined);

/**
 * Whether reading the identifier `node` is all its position does with it, so that a read that throws is the program's
 * behaviour there: it {@link admitsValue}, or it is a callee or the object of a member access.
 */
const onlyRead = (node: ts.Identifier): boolean =>
  admitsValue(node) ||
  ((ts.isCallExpression(node.parent) ||
    ts.isNewExpression(node.parent) ||
    ts.isPropertyAccessExpression(node.parent) ||
    ts.isElementAccessExpression(node.parent)) &&
    node.parent.expression === node);

/**
 * The edits of the identifier `node`, or undefined where it bars the program: a hole stands once and where it
 * {@link admitsValue}, `Atomics` and `$262` only as the callee's root of an operation {@link rewritten} writes or
 * allows, no `yield` or `globalThis`, `arguments` only in a function. A binding not in {@link Names}' `known` is one a
 * real agent does not have: where it is {@link onlyRead}, its read throws the agent's ReferenceError (`unbound`);
 * elsewhere (`typeof`, a write) the text has no program.
 */
function identifierEdits(
  node: ts.Identifier,
  source: ts.SourceFile,
  { holes, seen, known }: Names,
): readonly Edit[] | undefined {
  const { text, parent } = node;
  if (holes.includes(text)) {
    if (seen.has(text) || !admitsValue(node)) return undefined;
    seen.add(text);
    return [];
  }
  // `globalThis` here is the main program's global object, whose properties a real agent does not share.
  if (text === "yield" || text === "globalThis" || text.startsWith("__js2wasm_")) return undefined;
  if (text === "arguments") return allowed(scriptOwner(node) !== undefined);
  const callee = ts.isPropertyAccessExpression(parent) && parent.expression === node ? parent : undefined;
  if (text === "Atomics")
    return allowed(callee !== undefined && isCallee(callee) && atomicsMember(callee) !== undefined);
  if (text === "$262") {
    const member = callee && ts.isPropertyAccessExpression(callee.parent) ? callee.parent : undefined;
    return allowed(member !== undefined && isCallee(member) && AGENT_MEMBERS.has(agentMember(member) ?? ""));
  }
  if (!readsBinding(node) || known.has(text)) return [];
  if (!onlyRead(node)) return undefined;
  return [{ pos: node.getStart(source), end: node.end, text: `(${OPERATIONS}.unbound(${JSON.stringify(text)}))` }];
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
