// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The entries of compiled code: some passes of a loop, or a call of a function. */
import { returnsValue } from "../../annotating/flow.js";
import { localNames } from "../../names.js";
import { parsePython } from "../../parser.js";
import type { Scope } from "../../staged/scope.js";
import type { FunctionObject } from "../../staged/values.js";
import type { Expression, FunctionDefinition, Statement, StatementOf } from "../../syntax.js";
import { OWN } from "./crossing-code.js";
import type { Dependencies } from "./dependencies.js";
import { nameNode, nodesOf, rewritten, usedNames } from "./names.js";
import { Unfit } from "./unfit.js";
import { type Entry, interruptible, ITEMS, RESULT, type Variable } from "./unit-code.js";

/** How a run of `OWN + "run"` ended. */
export const End = { passes: 0, over: 1, returned: 2 } as const;

const [FROM, TO] = [`${OWN}from`, `${OWN}to`];
const slotOf = (name: string): string => `${OWN}v_${name}`;

/** What a loop goes over: numbers with this distance, the elements of a list, or nothing for a `while`. */
export type Source = { readonly kind: "range"; readonly step: number } | { readonly kind: "items" | "while" };

export function loopEntry(
  at: StatementOf<"for" | "while">,
  scope: Scope,
  source: Source,
  dependencies: Dependencies,
): Entry {
  const names = variableNames(at, scope, dependencies);
  dependencies.useAttributes(at);
  const changed = localNames([at]);
  const { shared } = dependencies;
  const changedByFunctions = globalsOf(dependencies);
  const variables = [...names].map(([name, cells]): Variable => {
    const isOfFile = cells === scope.module.cells;
    const isShared = isOfFile && shared.has(name);
    return {
      name,
      isOfFile,
      slot: isShared ? name : slotOf(name),
      isChanged: changed.has(name) || (isShared && changedByFunctions.has(name)),
    };
  });
  const own = variables.filter(({ slot, name }) => slot !== name);
  const load = own.map(({ name, slot }) => assignment(name, slot));
  const store = own.filter(({ isChanged }) => isChanged).map(({ name, slot }) => assignment(slot, name));
  const end = (how: number): readonly Statement[] => [...store, ...parsePython(`return ${how}`)];

  const body = rewritten(at.body, (each, isInLoop) => {
    if (each.kind === "break" && !isInLoop) return end(End.over);
    if (each.kind !== "return") return [each];
    return [assigning(RESULT, each.value ?? { kind: "none", position: each.position }), ...end(End.returned)];
  });
  if (nodesOf(at.body, "try").some((each) => nodesOf(each, "return", "break").length))
    throw new Unfit("a 'try' with a way out of the loop");
  const hasResult = nodesOf(at.body, "return").some(({ value }) => value && value.kind !== "none");
  const globals = variables.map(({ slot }) => slot);
  const loop = passes(at, source, body, end(End.over));
  const code = [
    ...parsePython(
      `global ${[`${OWN}fuel`, RESULT, ...(source.kind === "items" ? [ITEMS] : []), ...globals].join(", ")}`,
    ),
    ...load,
    ...interruptible(loop),
    ...end(End.passes),
  ];
  return {
    code: [runFunction([FROM, TO], hasResult ? code : withoutResult(code), at)],
    variables: [...variables, ...sharedVariables(dependencies, scope, names)],
    takesItems: source.kind === "items",
    shown: scope.running ? [] : nodesOf(at, "expression").map(({ value }) => value),
    returnsValue: hasResult,
  };
}

/** The names of `at` that have a value of the session, with the cells where it is. */
function variableNames(at: Statement, scope: Scope, dependencies: Dependencies) {
  const { module, running } = scope;
  if (running === "class" || (running && scope.outer !== module))
    throw new Unfit("code inside of a class or a closure");
  if (nodesOf(at, "function", "class", "import", "from", "nonlocal", "global", "delete", "with").length)
    throw new Unfit("a definition in a loop");
  const assigned = localNames([at]);
  const locals = running?.callee.facts.locals;
  const found = new Map<string, Scope["cells"]>();
  const outside: string[] = [];
  for (const name of new Set([...usedNames(at), ...assigned])) {
    const isLocal = running && !scope.globals.has(name) && (locals!.has(name) || scope.cells.peek(name) !== undefined);
    const cells = isLocal ? scope.cells : module.cells;
    if ((isLocal || assigned.has(name)) && !cells.peek(name)) throw new Unfit(`'${name}' has no value yet`);
    if (isLocal) found.set(name, cells);
    else outside.push(name);
  }
  for (const name of dependencies.add(outside)) found.set(name, module.cells);
  return found;
}

/** The variables of the file that the functions can change. */
function globalsOf({ functions, classes }: Dependencies): ReadonlySet<string> {
  const code = [...functions.values(), ...[...classes.values()].map(({ definition }) => definition)];
  return new Set(nodesOf(code, "global").flatMap(({ names }) => names));
}

/** The variables of the file that only functions use. */
function sharedVariables(
  dependencies: Dependencies,
  { module: { cells } }: Scope,
  known: ReadonlyMap<string, Scope["cells"]>,
): readonly Variable[] {
  const changed = globalsOf(dependencies);
  return [...dependencies.shared]
    .filter((name) => known.get(name) !== cells)
    .map((name) => ({ name, isOfFile: true, slot: name, isChanged: changed.has(name) }));
}

/** `body` for the passes from `FROM` to `TO`; `over`: what to do where the loop ends by itself. */
function passes(
  at: StatementOf<"for" | "while">,
  source: Source,
  body: readonly Statement[],
  over: readonly Statement[],
): readonly Statement[] {
  const { position } = at;
  const leave = (condition: Expression): Statement => ({
    kind: "if",
    condition,
    then: over,
    otherwise: [],
    position,
  });
  if (at.kind === "while") {
    const [loop, count] = parsePython(`while ${FROM} < ${TO}: pass\n${FROM} += 1`) as [StatementOf<"while">, Statement];
    return [{ ...loop, body: [leave({ kind: "not", operand: at.condition, position }), count, ...body] }];
  }
  if (source.kind === "range") {
    const [loop] = parsePython(`for _ in range(${FROM}, ${TO}, ${source.step}): pass`) as [StatementOf<"for">];
    return [{ ...loop, target: at.target, body, position }];
  }
  const [loop, test, item] = parsePython(
    `for ${OWN}index in range(${FROM}, ${TO}): pass\n${OWN}index >= len(${ITEMS})\n${ITEMS}[${OWN}index]`,
  ) as [StatementOf<"for">, StatementOf<"expression">, StatementOf<"expression">];
  const take: Statement = { kind: "assign", target: at.target, annotation: undefined, value: item.value, position };
  return [{ ...loop, body: [leave(test.value), take, ...body], position }];
}

const assigning = (name: string, value: Expression): Statement => ({
  kind: "assign",
  target: nameNode(name, value),
  annotation: undefined,
  value,
  position: value.position,
});
const assignment = (target: string, value: string): Statement => assigning(target, nameNode(value, START));
const START = { position: { line: 1, column: 1 } };

/** Code that only ends with None says so by the way it ends. */
const withoutResult = (code: readonly Statement[]): readonly Statement[] =>
  rewritten(code, (each) => {
    if (each.kind === "global") return [{ ...each, names: each.names.filter((name) => name !== RESULT) }];
    const isResult = each.kind === "assign" && each.target.kind === "name" && each.target.name === RESULT;
    return isResult ? [] : [each];
  });

function runFunction(
  names: readonly string[],
  body: readonly Statement[],
  { position }: Statement,
): FunctionDefinition {
  const int = { kind: "name", name: "int", position } as const;
  const parameters = names.map((name) => ({ name, annotation: int, standard: undefined, position }));
  return { kind: "function", name: `${OWN}run`, parameters, returns: int, body, position };
}

export function callEntry(callee: FunctionObject, scope: Scope, dependencies: Dependencies): Entry {
  const { parameters, owner, name } = callee;
  const definition = dependencies.addFunction(callee);
  if (name.startsWith("__")) throw new Unfit("Python calls it by itself");
  if (parameters.some(({ rest }) => rest)) throw new Unfit("a function that takes any number of arguments");
  if (owner) {
    dependencies.addClass(owner);
    dependencies.useAttribute(name);
  } else if (dependencies.add([name]).length || dependencies.functions.get(name) !== definition)
    throw new Unfit(`'${name}' is something else now`);
  const variables = parameters.map(
    (each): Variable => ({ name: each.name, isOfFile: false, slot: slotOf(each.name), isChanged: false }),
  );
  const args = parameters.map((each) => `${each.only === "keyword" ? `${each.name}=` : ""}${slotOf(each.name)}`);
  const call = `${owner ? `${args.shift()}.` : ""}${name}(${args.join(", ")})`;
  const hasResult = returnsValue(definition);
  const code = hasResult ? `global ${RESULT}\n${RESULT} = ${call}` : call;
  return {
    code: [runFunction([], parsePython(`${code}\nreturn ${End.returned}`), definition)],
    variables: [...variables, ...sharedVariables(dependencies, scope, new Map())],
    takesItems: false,
    shown: [],
    returnsValue: hasResult,
  };
}
