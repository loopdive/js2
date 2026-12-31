// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `@cache` and `@lru_cache`: the function under another name, a dictionary with its results, and a function that looks
 * there first, as a program could write them itself.
 */
import { boundArguments } from "./arguments.js";
import { refuse } from "./diagnostics.js";
import { DICTIONARIES_MODULE, FUNCTOOLS_MODULE, libraryCode } from "./library.js";
import { parsePython } from "./parser.js";
import type {
  Annotation,
  Expression,
  ExpressionOf,
  FunctionDefinition,
  Node,
  Statement,
  StatementOf,
} from "./syntax.js";

/** The names of the code below, which become ones that no program can write. */
const MADE = ["RUN", "RESULTS", "COUNTS", "INFO", "CALL", "COUNT", "CLEAR"] as const;

/** `passed` and `key` have names such as `A0` for the parameters. `limit`: below 0 there is none. */
const codeOf = (passed: string, key: string, limit: number): string => `
from MODULE import cached_call as CALL, cached_count as COUNT, cached_clear as CLEAR

class INFO:
    def __init__(self, hits: int, misses: int, maxsize: int | None, currsize: int) -> None:
        self.hits = hits
        self.misses = misses
        self.maxsize = maxsize
        self.currsize = currsize

    def __repr__(self) -> str:
        return f"CacheInfo(hits={self.hits}, misses={self.misses}, maxsize={self.maxsize}, currsize={self.currsize})"

    def __eq__(self, other: "INFO") -> bool:
        return (self.hits, self.misses, self.maxsize, self.currsize) == (
            other.hits, other.misses, other.maxsize, other.currsize)

COUNTS: list[int] = [0, 0]
RESULTS = {}

def FUNCTION():
    return CALL(RESULTS, COUNTS, ${key}, ${limit}, lambda: RUN(${passed}))

def FUNCTION_cache_info() -> INFO:
    return INFO(COUNTS[0], COUNTS[1], ${limit < 0 ? "None" : limit}, COUNT(RESULTS))

def FUNCTION_cache_clear() -> None:
    CLEAR(RESULTS, COUNTS)
`;

/** `statements` with other code for each function that has one of the two decorators. */
export function withCaches(statements: readonly Statement[]): readonly Statement[] {
  const decorators = decoratorsIn(statements);
  if (!decorators.size) return statements;
  return statements.flatMap((statement) => {
    if (statement.kind !== "function" || statement.decorators?.length !== 1) return statement;
    const limit = limitOf(decorators, statement.decorators[0]!);
    return limit === undefined ? statement : cached(statement, limit);
  });
}

/** What the program calls the two decorators. */
function decoratorsIn(statements: readonly Statement[]): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  for (const statement of statements)
    if (statement.kind === "from" && statement.module === FUNCTOOLS_MODULE)
      for (const { name, local } of statement.names) found.set(local, name);
    else if (statement.kind === "import" && statement.module === FUNCTOOLS_MODULE)
      for (const name of ["cache", "lru_cache"]) found.set(`${statement.local ?? statement.module}.${name}`, name);
  return found;
}

/** How many results a function with `decorator` keeps, below 0 for all; undefined for another decorator. */
function limitOf(decorators: ReadonlyMap<string, string>, decorator: Expression): number | undefined {
  const call = decorator.kind === "call" ? decorator : undefined;
  const callee = call?.callee ?? decorator;
  const written =
    callee.kind === "attribute" && callee.object.kind === "name"
      ? `${callee.object.name}.${callee.name}`
      : callee.kind === "name"
        ? callee.name
        : "";
  const name = decorators.get(written);
  if (name === "cache" && !call) return -1;
  if (name !== "lru_cache") return undefined;
  const at: ExpressionOf<"call"> = call ?? {
    kind: "call",
    callee,
    args: [],
    keywords: [],
    position: callee.position,
  };
  const { parameters } = libraryCode(FUNCTOOLS_MODULE)!.find(
    (each): each is StatementOf<"function"> => each.kind === "function" && each.name === name,
  )!;
  const [most, typed] = boundArguments(name, parameters, at, (value) => value);
  if (typed!.kind !== "bool" || typed!.value) refuse("typed=True is not supported", typed!);
  if (most!.kind === "none") return -1;
  if (most!.kind === "negate" && most!.operand.kind === "int") return 0;
  return most!.kind === "int" ? most!.value : refuse("maxsize has to be a number or None here", most!);
}

function cached(definition: FunctionDefinition, limit: number): readonly Statement[] {
  const { name, parameters, returns, position, decorators: _, ...rest } = definition;
  if (!returns || returns.kind === "none")
    return refuse(`${name}() has to declare what it returns to be cached`, definition);
  if (definition.isGenerator || definition.isAsync) refuse("only a function with a result can be cached", definition);
  const types = parameters.map((each) => {
    if (each.rest) refuse(`the parameter '${each.rest}${each.name}' is not supported`, each);
    return each.annotation ?? refuse(`the parameter '${each.name}' needs a type for the cache`, each);
  });
  const names = parameters.map((_, index) => `A${index}`);
  const key = names.length === 1 ? names[0]! : names.length ? `(${names.join(", ")})` : "0";
  const passed = parameters.map(({ only }, index) => (only === "keyword" ? `${names[index]}=` : "") + names[index]!);
  const keyType: Annotation =
    types.length === 1
      ? types[0]!
      : types.length
        ? { kind: "tuple", elements: types, isLong: false, position }
        : { kind: "name", name: "int", position };
  const others = new Map<string, string>([
    ...MADE.map((each): [string, string] => [each, `_<${each.toLowerCase()} ${name}>`]),
    ...parameters.map((each, index): [string, string] => [names[index]!, each.name]),
    ["MODULE", DICTIONARIES_MODULE],
    ["FUNCTION", name],
    ["FUNCTION_cache_info", `${name}.cache_info`],
    ["FUNCTION_cache_clear", `${name}.cache_clear`],
  ]);
  const isItself = (each: Statement): boolean => each.kind === "function" && each.name === name;
  const made = parsePython(codeOf(passed.join(", "), key, limit)).map((statement): Statement => {
    const own = placedAt(statement, position, others) as Statement;
    if (own.kind === "assign" && !own.annotation)
      return { ...own, annotation: { kind: "dict", key: keyType, value: returns, position } };
    if (own.kind === "class")
      return { ...own, methods: own.methods.map((each) => ({ ...each, isWritten: each.name !== "__init__" })) };
    if (own.kind !== "function") return own;
    return own.name === name ? { ...own, parameters, returns } : { ...own, isWritten: true };
  });
  const run: Statement = { ...rest, name: others.get("RUN")!, parameters, returns, position };
  // The function itself comes first, so that a second one of its name is refused under this name.
  return [...made.filter(isItself), run, ...made.filter((each) => !isItself(each))];
}

/** A copy of `part` of the code above at the place `position` of the program, with `names` in place of its own. */
function placedAt(part: unknown, position: Node["position"], names: ReadonlyMap<string, string>): unknown {
  if (typeof part === "string") return names.get(part) ?? part;
  if (Array.isArray(part)) return part.map((each) => placedAt(each, position, names));
  if (typeof part !== "object" || part === null) return part;
  return Object.fromEntries(
    Object.entries(part).map(([key, value]) => [key, key === "position" ? position : placedAt(value, position, names)]),
  );
}
