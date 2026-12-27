// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A loop or a function of a session as a program of its own: what it uses, and an entry that the host calls. */
import { inferred } from "../../annotating/annotated.js";
import { returnsValue } from "../../annotating/flow.js";
import type { ModuleTerms } from "../../annotating/module-terms.js";
import { annotationOf as annotationOfTerm } from "../../annotating/terms.js";
import { parsePython } from "../../parser.js";
import type { Scope } from "../../staged/scope.js";
import type { Cells, ClassObject, ListObject, Value } from "../../staged/values.js";
import type {
  Annotation,
  ClassDefinition,
  Declaration,
  Expression,
  ExpressionOf,
  FunctionDefinition,
  Node,
  Parameter,
  Statement,
  StatementOf,
} from "../../syntax.js";
import { blank, crossingCode, OWN, PLACE } from "./crossing-code.js";
import { type Dependencies, recursive } from "./dependencies.js";
import { type Layout, type LayoutOf, Layouts } from "./layouts.js";
import { nodesOf, rewritten } from "./names.js";
import { annotationOf, anyway, type Shape, Shapes } from "./shapes.js";
import { Unfit } from "./unfit.js";

/** A variable of the session that the code reads or changes. */
export interface Variable {
  readonly name: string;
  /** It is one of the file, not one of the function that runs. */
  readonly isOfFile: boolean;
  /** The variable of the compiled module that holds it before and behind a run. */
  readonly slot: string;
  readonly isChanged: boolean;
}

/** What the host calls, `OWN + "run"`; its result says how the run ended. */
export interface Entry {
  readonly code: readonly Statement[];
  readonly variables: readonly Variable[];
  /** The code uses `ITEMS`, what a loop goes over. */
  readonly takesItems: boolean;
  /** What expressions outside of functions give, which the prompt shows, also in a loop. */
  readonly shown: readonly Expression[];
  readonly returnsValue: boolean;
}

/** Where the variables of an entry are at the moment. */
export interface Values {
  readonly scope: Scope;
  readonly items?: ListObject;
}

export const cellsOf = ({ isOfFile }: Variable, { scope }: Values): Cells =>
  isOfFile ? scope.module.cells : scope.cells;

export interface UnitProgram {
  readonly statements: readonly Statement[];
  /** Those among them that are the session's own code. */
  readonly code: readonly Statement[];
  readonly layouts: ReadonlyMap<string, Layout>;
  /** By the names of the functions that make them. */
  readonly blanks: ReadonlyMap<string, LayoutOf<"instance">>;
}

export const ITEMS = `${OWN}items`;
export const RESULT = `${OWN}result`;
export const ASK = `${OWN}ask`;
const FUEL = `${OWN}fuel`;
const LEFT = `${OWN}left`;
/** How often the code gets to a loop or a function before it asks the host whether to stop. */
const FULL = 1_000_000;

const START: Node = { position: { line: 1, column: 1 } };
const TICK = parsePython(`${FUEL} -= 1\nif ${FUEL} < 0:\n    ${OWN}pause()`);
const global = (...names: readonly string[]): Statement => ({ kind: "global", names, ...START });

const SUPPORT = parsePython(`
${FUEL}: int = ${FULL}
${LEFT}: int = 0
def ${OWN}pause() -> None:
    global ${FUEL}
    ${FUEL} = ${FULL}
    ${ASK}()
def ${OWN}allow(calls: int) -> None:
    global ${LEFT}
    ${LEFT} = calls
`);

/** `entryWith` answers the entry for what is known of the dependencies by then. */
export function unitProgram(
  entryWith: (dependencies: Dependencies) => Entry,
  dependencies: Dependencies,
  values: Values,
): { readonly entry: Entry; readonly program: UnitProgram } {
  for (;;) {
    const entry = entryWith(dependencies);
    const { size } = dependencies.shared;
    const shapes = new Shapes();
    const variables = shapesOf(entry, values, shapes);
    for (const type of shapes.classes.keys()) dependencies.addClass(type);
    // The methods of those classes can use other variables, which can hold instances of other classes.
    if (dependencies.shared.size !== size) continue;
    requireSilent(entry.shown, dependencies);
    return { entry, program: typed(entry, dependencies, shapes, variables) };
  }
}

const GIVING_NONE: ReadonlySet<string> = new Set("append extend insert remove clear sort reverse update".split(" "));

/** The prompt shows what `values` are, unless they are None. */
function requireSilent(values: readonly Expression[], { functions, classes }: Dependencies): void {
  const methods = [...classes.values()].flatMap(({ definition }) => definition!.methods);
  const giveNone = (name: string, known: readonly FunctionDefinition[], isBuiltin: boolean): boolean => {
    const found = known.filter((each) => each.name === name);
    return found.length ? !found.some(returnsValue) : isBuiltin;
  };
  for (const value of values) {
    const callee = value.kind === "call" ? value.callee : undefined;
    const isSilent =
      callee?.kind === "attribute"
        ? giveNone(callee.name, methods, GIVING_NONE.has(callee.name))
        : callee?.kind === "name" && giveNone(callee.name, [...functions.values()], false);
    if (!isSilent) throw new Unfit("the prompt shows a value of an expression in it");
  }
}

/** The shapes of what the variables of the module hold, by their names. */
function shapesOf(entry: Entry, values: Values, shapes: Shapes): ReadonlyMap<string, Shape> {
  const held = entry.variables.map((each) => [each.slot, cellsOf(each, values).get(each.name)!] as const);
  if (values.items) held.push([ITEMS, values.items]);
  return new Map(held.map(([slot, value]) => [slot, shapes.of(value)]));
}

function typed(
  entry: Entry,
  dependencies: Dependencies,
  shapes: Shapes,
  held: ReadonlyMap<string, Shape>,
): UnitProgram {
  const variables = [...held].map(([slot, shape]) =>
    variable(slot, annotationOf(shape, START), shape.kind === "list" ? EMPTY_LIST : NONE),
  );
  // Its type is what the code gives it, so no value may say anything about it.
  if (entry.returnsValue) variables.push(variable(RESULT, undefined, { kind: "ellipsis", ...START }));
  const classes = [...dependencies.classes.values()].map((type) =>
    classCode(type, dependencies.methodsOf(type), shapes),
  );
  const cyclic = recursive(dependencies.functions, classes);
  const functions = [...dependencies.functions.values()].flatMap((each) => functionCode(each, cyclic));
  if (cyclic.size && nodesOf([functions, classes], "try").length)
    throw new Unfit("a 'try' where functions call themselves");
  const own = [
    ...dependencies.imports.values(),
    ...classes.map((each) => ({
      ...each,
      methods: each.methods.flatMap((method) => functionCode(method, cyclic, method.parameters[0])),
    })),
    ...variables,
    // Before the functions, because it knows the types of what it gives them.
    ...entry.code,
    ...functions,
  ];
  const { statements: found, module } = inferred(own, []);
  const fields = new Map(
    [...dependencies.classes.values()].map((type) => [type.name, fieldsOf(type, module, shapes)] as const),
  );
  // What only the compiled code knows does not go out.
  const layouts = new Layouts(dependencies.classes, (name) => {
    return new Map([...fields.get(name)!].filter(([field]) => field !== PLACE));
  });
  const roots = new Map<string, Layout>();
  const statements = found.map((each) => {
    if (each.kind === "function") return withParameters(each);
    if (each.kind === "class")
      return withFields({ ...each, methods: each.methods.map(withParameters) }, fields.get(each.name)!);
    if (each.kind !== "assign" || each.target.kind !== "name") return each;
    const { name } = each.target;
    const term = module.variables.get(name);
    const annotation =
      each.annotation ?? (term && annotationOfTerm(term, START)) ?? anyway(held.get(name) ?? { kind: "none" }, START);
    roots.set(name, layouts.of(annotation));
    return { ...each, annotation, value: firstValue(annotation) };
  });

  const instances = layouts.all.filter((each) => each.kind === "instance");
  const blanks = new Map(instances.map((each) => [blank(each), each]));
  const imported = [ASK, ...blanks.keys()].map((name) => ({ name, local: name, ...START }));
  return {
    statements: [
      // Classes can name each other in any order.
      { kind: "future", ...START },
      { kind: "from", module: OWN, names: imported, ...START },
      ...SUPPORT,
      ...statements,
      ...parsePython(crossingCode(layouts.all, roots)),
    ],
    code: statements,
    layouts: roots,
    blanks,
  };
}

/** `definition` with a type for the parameters that only get None, or that no code uses. */
const withParameters = (definition: FunctionDefinition): FunctionDefinition => ({
  ...definition,
  parameters: definition.parameters.map((each) => ({
    ...each,
    annotation: each.annotation ?? anyway({ kind: "none" }, START),
  })),
});

function fieldsOf(type: ClassObject, { classes }: ModuleTerms, shapes: Shapes): ReadonlyMap<string, Annotation> {
  const fields = new Map<string, Annotation>();
  const terms = classes.get(type.name)!.fields;
  const held = shapes.classes.get(type);
  for (const name of new Set([...(held?.keys() ?? []), ...terms.keys()])) {
    const term = terms.get(name);
    fields.set(name, (term && annotationOfTerm(term, START)) ?? anyway(held?.get(name) ?? { kind: "none" }, START));
  }
  return fields;
}

const NONE: Expression = { kind: "none", ...START };
const EMPTY_LIST: Expression = { kind: "list", elements: [], ...START };

type Declared = StatementOf<"assign"> & { readonly target: ExpressionOf<"name"> };

const variable = (name: string, annotation: Annotation | undefined, empty: Expression): Declared => ({
  kind: "assign",
  target: { kind: "name", name, ...START },
  annotation,
  value: annotation ? firstValue(annotation) : empty,
  ...START,
});

/** Any value of the type. */
function firstValue(annotation: Annotation): Expression {
  if (annotation.kind === "quoted") return firstValue(annotation.type);
  if (annotation.kind === "list") return EMPTY_LIST;
  if (annotation.kind === "dict") return { kind: "dict", entries: [], ...START };
  if (annotation.kind === "tuple") return { kind: "tuple", elements: annotation.elements.map(firstValue), ...START };
  if (annotation.kind !== "name") return NONE;
  switch (annotation.name) {
    case "int":
    case "float":
      return { kind: annotation.name, value: 0, ...START };
    case "bool":
      return { kind: "bool", value: false, ...START };
    case "str":
      return { kind: "str", value: "", ...START };
    default:
      return NONE;
  }
}

/** The class with the fields that its instances have now. */
function classCode(type: ClassObject, methods: readonly FunctionDefinition[], shapes: Shapes): ClassDefinition {
  const definition = type.definition!;
  const found = [...(shapes.classes.get(type) ?? [])].flatMap(([name, shape]) => {
    const annotation = annotationOf(shape, START);
    return annotation ? [{ name, annotation, ...START }] : [];
  });
  const known = new Set(found.map(({ name }) => name));
  const place: Declaration = { name: PLACE, annotation: { kind: "name", name: "int", ...START }, ...START };
  const fields = [...found, ...definition.fields.filter(({ name }) => !known.has(name)), place];
  return { ...definition, fields, methods: methods.map(withPlace) };
}

function withPlace(method: FunctionDefinition): FunctionDefinition {
  const [self] = method.parameters;
  if (method.name !== "__init__" || !self) return method;
  return { ...method, body: [...parsePython(`${self.name}.${PLACE} = 0`), ...method.body] };
}

/** `definition` with all fields, and with an `__init__` if the code has none because it only gets finished instances. */
function withFields(definition: ClassDefinition, types: ReadonlyMap<string, Annotation>): ClassDefinition {
  const fields = [...types].map(([name, annotation]) => ({ name, annotation, ...START }));
  const { methods } = definition;
  if (methods.some(({ name }) => name === "__init__")) return { ...definition, fields };
  const self: Parameter = {
    name: "self",
    annotation: { kind: "name", name: definition.name, ...START },
    ...NO_DEFAULT,
  };
  const body = fields.map(({ name, annotation }): Statement => {
    const target: Expression = { kind: "attribute", object: { kind: "name", name: "self", ...START }, name, ...START };
    return { kind: "assign", target, annotation: undefined, value: firstValue(annotation), ...START };
  });
  const returns: Annotation = { kind: "none", ...START };
  const initializer: Statement = { kind: "function", name: "__init__", parameters: [self], returns, body, ...START };
  return { ...definition, fields, methods: [initializer, ...methods] };
}
const NO_DEFAULT = { standard: undefined, ...START };

/** Let `body` ask the host from time to time whether to stop. */
export const interruptible = (body: readonly Statement[]): readonly Statement[] =>
  rewritten(body, (each) =>
    each.kind === "for" || each.kind === "while" ? [{ ...each, body: [...TICK, ...each.body] }] : [each],
  );

/** `definition` with pauses; one that can call itself counts its calls, because Python ends them at some depth. */
function functionCode(
  definition: FunctionDefinition,
  cyclic: ReadonlySet<string>,
  self?: Parameter,
): readonly FunctionDefinition[] {
  const { name, parameters, body } = definition;
  const paused = { ...definition, body: [global(FUEL), ...TICK, ...interruptible(body)] };
  if (!cyclic.has(name)) return [paused];
  if (name === "__init__") throw new Unfit("an '__init__' that can call itself");
  const inner = `${OWN}inside_${name}`;
  const args = parameters.map((each) => each.name);
  const callee = self ? `${self.name}.${inner}(${args.slice(1).join(", ")})` : `${inner}(${args.join(", ")})`;
  const [take, give] = returnsValue(definition) ? [`${OWN}answer = `, `return ${OWN}answer`] : ["", ""];
  const counted = parsePython(
    `global ${LEFT}\n${LEFT} -= 1\nif ${LEFT} < 0:\n    raise ValueError("depth")\n${take}${callee}\n${LEFT} += 1\n${give}`,
  );
  return [
    { ...paused, name: inner },
    { ...definition, body: counted },
  ];
}
