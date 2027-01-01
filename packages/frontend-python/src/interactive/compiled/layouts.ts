// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The types of the values that go into compiled code and come back, each once. */
import type { Annotation } from "../../syntax.js";
import type { ClassObject } from "../../staged/values.js";
import { Unfit } from "./unfit.js";

interface Known {
  /** Names the functions for its values in the program. */
  readonly id: number;
  /** As the program writes it. */
  readonly text: string;
}

export type Layout = Known &
  (
    | { readonly kind: "int" | "float" | "bool" | "str" }
    | { readonly kind: "optional"; readonly inside: Layout }
    | { readonly kind: "list"; readonly inside: Layout }
    | { readonly kind: "tuple"; readonly elements: readonly Layout[] }
    | { readonly kind: "dict"; readonly key: Layout; readonly value: Layout }
    | { readonly kind: "instance"; readonly type: ClassObject; readonly fields: Map<string, Layout> }
  );

export type LayoutOf<K extends Layout["kind"]> = Extract<Layout, { readonly kind: K }>;

/** A number stands for itself; for any other value, the place that it has among those of its type. */
export const isNumber = ({ kind }: Layout): boolean => kind === "int" || kind === "float" || kind === "bool";

export class Layouts {
  private readonly known = new Map<string, Layout>();
  private count = 0;

  constructor(
    private readonly classes: ReadonlyMap<string, ClassObject>,
    /** The types of the fields of a class. */
    private readonly fieldsOf: (name: string) => ReadonlyMap<string, Annotation>,
  ) {}

  /** Also those that stand only in others. */
  get all(): readonly Layout[] {
    return [...this.known.values()];
  }

  of(annotation: Annotation): Layout {
    const text = written(annotation);
    const found = this.known.get(text);
    if (found) return found;
    const known = { id: this.count++, text };
    const add = <L extends Layout>(layout: L): L => {
      this.known.set(text, layout);
      return layout;
    };
    switch (annotation.kind) {
      case "quoted":
        return this.of(annotation.type);
      case "optional":
        return add({ ...known, kind: "optional", inside: this.of(annotation.type) });
      case "list":
        return add({ ...known, kind: "list", inside: this.of(annotation.element) });
      case "tuple":
        return add({ ...known, kind: "tuple", elements: annotation.elements.map((each) => this.of(each)) });
      case "dict":
        return add({ ...known, kind: "dict", key: this.of(annotation.key), value: this.of(annotation.value) });
      case "name": {
        const { name } = annotation;
        const type = this.classes.get(name);
        if (type) {
          const made = add({ ...known, kind: "instance", type, fields: new Map() } as LayoutOf<"instance">);
          for (const [field, each] of this.fieldsOf(name)) made.fields.set(field, this.of(each));
          return made;
        }
        if (name === "int" || name === "float" || name === "bool" || name === "str")
          return add({ ...known, kind: name });
      }
    }
    throw new Unfit(`a value of the type ${text}`);
  }
}

/** `annotation` without quotes. An instance is optional as it is. */
function written(annotation: Annotation): string {
  switch (annotation.kind) {
    case "quoted":
      return written(annotation.type);
    case "optional":
      return `${written(annotation.type)} | None`;
    case "list":
      return `list[${written(annotation.element)}]`;
    case "tuple":
      return `tuple[${annotation.elements.map(written).join(", ")}]`;
    case "dict":
      return `dict[${written(annotation.key)}, ${written(annotation.value)}]`;
    case "name":
      return annotation.name;
    default:
      throw new Unfit(`a value of the type '${annotation.kind}'`);
  }
}
