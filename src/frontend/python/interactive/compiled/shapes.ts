// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The types that values have at this moment, also those of the fields of every instance that can be reached from them. */
import type { Annotation, Node } from "../../syntax.js";
import type { ClassObject, Instance, Value } from "../../staged/values.js";
import { Unfit } from "./unfit.js";

/** Undefined: nothing that is there tells it, as for the elements of an empty list. */
export type Shape =
  | { readonly kind: "int" | "float" | "bool" | "str" }
  | { readonly kind: "none" }
  | { readonly kind: "optional"; readonly inside: Shape }
  | { readonly kind: "list"; readonly element: Shape | undefined }
  | { readonly kind: "tuple"; readonly elements: readonly (Shape | undefined)[] }
  | { readonly kind: "dict"; readonly key: Shape | undefined; readonly value: Shape | undefined }
  | { readonly kind: "instance"; readonly type: ClassObject };

export type Fields = ReadonlyMap<string, Shape | undefined>;

const MOST_NESTED = 10;

export class Shapes {
  readonly classes = new Map<ClassObject, Map<string, Shape | undefined>>();
  private readonly seen = new Set<Instance>();
  private readonly waiting: Instance[] = [];

  of(value: Value): Shape {
    const shape = this.shapeOf(value, 0);
    for (let next = this.waiting.pop(); next; next = this.waiting.pop()) this.addFields(next);
    return shape;
  }

  private addFields({ type, cells }: Instance): void {
    const known = this.classes.get(type);
    const fields = known ?? new Map<string, Shape | undefined>();
    if (!known) this.classes.set(type, fields);
    if (known && known.size !== cells.size) throw new Unfit(`instances of '${type.name}' differ in their fields`);
    for (const [name, value] of cells) {
      if (known && !known.has(name)) throw new Unfit(`instances of '${type.name}' differ in their fields`);
      fields.set(name, joined(fields.get(name), this.shapeOf(value as Value, 0)));
    }
  }

  private shapeOf(value: Value, depth: number): Shape {
    if (depth > MOST_NESTED) throw new Unfit("the lists are nested too deeply");
    const common = (values: Iterable<Value>): Shape | undefined => {
      let shape: Shape | undefined;
      for (const each of values) shape = joined(shape, this.shapeOf(each, depth + 1));
      return shape;
    };
    switch (value.kind) {
      case "int":
      case "float":
      case "bool":
      case "str":
        return SCALARS[value.kind];
      case "none":
        return NOTHING;
      case "list":
        return { kind: "list", element: common(value.items) };
      case "tuple":
        if (value.shownAs) break;
        return { kind: "tuple", elements: value.items.map((item) => this.shapeOf(item, depth + 1)) };
      case "dict":
        if (value.attributes || value.isOfInstance) break;
        return { kind: "dict", key: common(value.inOrder()), value: common(value.cells.values() as Iterable<Value>) };
      case "instance":
        if (!this.seen.has(value)) {
          this.seen.add(value);
          this.waiting.push(value);
        }
        return { kind: "instance", type: value.type };
    }
    throw new Unfit(`a value of type ${value.kind} is there`);
  }
}

const SCALARS = {
  int: { kind: "int" },
  float: { kind: "float" },
  bool: { kind: "bool" },
  str: { kind: "str" },
} as const;
const NOTHING: Shape = { kind: "none" };

/** The shape of a place that has held values of both. */
function joined(one: Shape | undefined, other: Shape | undefined): Shape | undefined {
  if (!one || one === other) return other;
  if (!other) return one;
  if (one.kind === "none") return optional(other);
  if (other.kind === "none") return optional(one);
  if (one.kind === "optional" || other.kind === "optional") {
    const [a, b] = [one, other].map((each) => (each.kind === "optional" ? each.inside : each));
    return optional(joined(a, b)!);
  }
  if (one.kind === "list" && other.kind === "list")
    return { kind: "list", element: joined(one.element, other.element) };
  if (one.kind === "dict" && other.kind === "dict")
    return { kind: "dict", key: joined(one.key, other.key), value: joined(one.value, other.value) };
  if (one.kind === "tuple" && other.kind === "tuple" && one.elements.length === other.elements.length)
    return { kind: "tuple", elements: one.elements.map((each, index) => joined(each, other.elements[index])) };
  if (one.kind === "instance" && other.kind === "instance" && one.type === other.type) return one;
  throw new Unfit(`a place holds values of the types ${one.kind} and ${other.kind}`);
}

/** Every instance can be None as it is. */
const optional = (shape: Shape): Shape =>
  shape.kind === "optional" || shape.kind === "instance" || shape.kind === "none"
    ? shape
    : { kind: "optional", inside: shape };

/** `shape` as the program writes it; where a part of it is not known, that part is `open`, or there is no answer. */
export function annotationOf(shape: Shape | undefined, at: Node, open?: Annotation): Annotation | undefined {
  const { position } = at;
  const part = (each: Shape | undefined): Annotation | undefined => annotationOf(each, at, open);
  if (!shape) return open;
  switch (shape.kind) {
    case "none":
      return open && { kind: "optional", type: open, position };
    case "optional": {
      const type = part(shape.inside);
      return type && { kind: "optional", type, position };
    }
    case "list": {
      const element = part(shape.element);
      return element && { kind: "list", element, position };
    }
    case "tuple": {
      const elements = shape.elements.flatMap((each) => part(each) ?? []);
      return elements.length === shape.elements.length ? { kind: "tuple", elements, position } : undefined;
    }
    case "dict": {
      const [key, value] = [part(shape.key), part(shape.value)];
      return key && value && { kind: "dict", key, value, position };
    }
    case "instance":
      return { kind: "name", name: shape.type.name, position };
    default:
      return { kind: "name", name: shape.kind, position };
  }
}

/** For places that only hold None or nothing, and that no code tells more about: any other use of it is refused. */
export const anyway = (shape: Shape, at: Node): Annotation =>
  annotationOf(shape, at, { kind: "name", name: "int", position: at.position })!;
