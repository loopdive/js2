// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The classes of a session with the fields that their instances have now, and with the types of these. */
import type { ModuleTerms } from "../../annotating/module-terms.js";
import { annotationOf as annotationOfTerm } from "../../annotating/terms.js";
import { parsePython } from "../../parser.js";
import type { ClassObject } from "../../staged/values.js";
import type {
  Annotation,
  ClassDefinition,
  Declaration,
  Expression,
  FunctionDefinition,
  Parameter,
  Statement,
} from "../../syntax.js";
import { PLACE } from "./crossing-code.js";
import { firstValue } from "./first-values.js";
import { START } from "./names.js";
import { annotationOf, anyway, type Shapes } from "./shapes.js";
import { Unfit } from "./unfit.js";

/** The class with the fields that its instances have now. */
export function classCode(type: ClassObject, methods: readonly FunctionDefinition[], shapes: Shapes): ClassDefinition {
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

/** `definition` with all fields, `PLACE` among them, and with an `__init__` if the code has none because it only gets finished instances. */
export function withFields(
  definition: ClassDefinition,
  types: ReadonlyMap<string, Annotation>,
  isMentioned: boolean,
): ClassDefinition {
  const fields = [...types].map(([name, annotation]) => ({ name, annotation, ...START }));
  const { methods } = definition;
  if (methods.some(({ name }) => name === "__init__")) return { ...definition, fields };
  if (isMentioned && types.size > 1) throw new Unfit(`'${definition.name}' gets its fields from outside`);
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

export function fieldsOf(type: ClassObject, { classes }: ModuleTerms, shapes: Shapes): ReadonlyMap<string, Annotation> {
  const fields = new Map<string, Annotation>();
  const terms = classes.get(type.name)!.fields;
  const held = shapes.classes.get(type);
  for (const name of new Set([...(held?.keys() ?? []), ...terms.keys()])) {
    const term = terms.get(name);
    fields.set(name, (term && annotationOfTerm(term, START)) ?? anyway(held?.get(name) ?? { kind: "none" }, START));
  }
  return fields;
}
