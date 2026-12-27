// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Copies values of the session into compiled code, and what the code has changed back. */
import { enter } from "../../staged/dicts.js";
import {
  bool,
  DictObject,
  float,
  Instance,
  int,
  ListObject,
  NONE,
  str,
  tuple,
  type Value,
} from "../../staged/values.js";
import { OWN } from "./crossing-code.js";
import type { Changes } from "./effects.js";
import type { Layout, LayoutOf } from "./layouts.js";
import { START } from "./names.js";
import { Mismatch, Unfit } from "./unfit.js";

export type Exports = Readonly<Record<string, (...args: number[]) => number>>;

type Changeable = Instance | ListObject | DictObject;
type ChangeableLayout = LayoutOf<"instance" | "list" | "dict">;

/** Finding the place of a list means to look at all others. */
const MOST_LISTS = 5000;

export class Crossing {
  private readonly places = new Map<Changeable, { readonly layout: ChangeableLayout; readonly place: number }>();
  private readonly texts = new Map<string, number>();
  /** The objects of each table by their places. */
  private readonly objects = new Map<ChangeableLayout, Changeable[]>();
  private readonly waiting: Changeable[] = [];

  constructor(private readonly program: Exports) {}

  private run(layout: Layout, name: string, ...args: number[]): number {
    return this.program[`${OWN}${name.replace("#", String(layout.id))}`]!(...args);
  }

  /** Give the variable `slot` a value, with all that can be reached from it. */
  set(slot: string, layout: Layout, value: Value): void {
    this.program[`${OWN}set_${slot}`]!(this.into(layout, value));
    for (let next = this.waiting.pop(); next; next = this.waiting.pop()) this.fill(next);
  }

  /** What the variable `slot` holds now, which held `before`. */
  get(slot: string, layout: Layout, before?: Value): Value {
    return this.outOf(layout, this.program[`${OWN}get_${slot}`]!(this.placeOf(before)));
  }

  private into(layout: Layout, value: Value): number {
    switch (layout.kind) {
      case "int":
      case "float":
      case "bool":
        if (value.kind !== layout.kind) break;
        // Python finds it in a list by its identity, which a number has none of here.
        if (value.kind === "float" && Number.isNaN(value.value)) throw new Unfit("a NaN");
        return Number((value as { readonly value: number | boolean }).value);
      case "str":
        if (value.kind !== "str") break;
        return this.text(layout, value.value);
      case "optional":
        return value.kind === "none"
          ? this.run(layout, "new#", 0, 0)
          : this.run(layout, "new#", 1, this.into(layout.inside, value));
      case "tuple":
        if (value.kind !== "tuple" || value.shownAs || value.items.length !== layout.elements.length) break;
        return this.run(layout, "new#", ...value.items.map((item, index) => this.into(layout.elements[index]!, item)));
      case "list":
        if (value.kind === "list") return this.object(layout, value);
        break;
      case "dict":
        if (value.kind === "dict" && !value.attributes && !value.isOfInstance) return this.object(layout, value);
        break;
      case "instance":
        if (value.kind === "none") return -1;
        if (value.kind === "instance" && value.type === layout.type) return this.object(layout, value);
    }
    throw new Mismatch(`a value of type ${value.kind} instead of ${layout.text}`);
  }

  private text(layout: Layout, text: string): number {
    const known = this.texts.get(text);
    if (known !== undefined) return known;
    for (let index = 0; index < text.length; index++) {
      const code = text.charCodeAt(index);
      if (code >= 0xd800 && code < 0xe000) throw new Unfit("a text with characters beyond U+FFFF");
      this.program[`${OWN}char`]!(code);
    }
    const place = this.run(layout, "new#");
    this.texts.set(text, place);
    return place;
  }

  private object(layout: ChangeableLayout, value: Changeable): number {
    const known = this.places.get(value);
    if (known) {
      if (known.layout !== layout) throw new Mismatch(`a value that is ${layout.text} and ${known.layout.text}`);
      return known.place;
    }
    const place = this.run(layout, "new#");
    this.add(layout, value, place);
    this.waiting.push(value);
    return place;
  }

  private add(layout: ChangeableLayout, value: Changeable, place: number): void {
    const objects = this.objects.get(layout) ?? [];
    if (layout.kind !== "instance" && place > MOST_LISTS) throw new Unfit("so many lists");
    this.objects.set(layout, objects);
    objects[place] = value;
    this.places.set(value, { layout, place });
  }

  private fill(value: Changeable): void {
    const { layout, place } = this.places.get(value)!;
    if (value.kind === "instance") {
      const { fields } = layout as LayoutOf<"instance">;
      if (fields.size !== value.cells.size) throw new Mismatch(`other fields of '${value.type.name}'`);
      for (const [name, each] of fields) {
        const held = value.cells.get(name);
        if (!held) throw new Mismatch(`an instance of '${value.type.name}' without '${name}'`);
        this.run(layout, `set#_${name}`, place, this.into(each, held));
      }
    } else if (value.kind === "list") {
      const { inside } = layout as LayoutOf<"list">;
      const add = this.program[`${OWN}add${layout.id}`]!;
      for (const item of value.known!) add(place, this.into(inside, item));
    } else {
      const { key, value: held } = layout as LayoutOf<"dict">;
      for (const [name, each] of value.entries())
        this.run(layout, "put#", place, this.into(key, name), this.into(held, each));
    }
  }

  /**
   * What the code has changed, as something to do: nothing happens to the session before all of it is known.
   * `variables` are read first, because what they hold can be new.
   */
  changes({ fields, contents }: Changes, variables: () => (() => void)[]): () => void {
    const old = [...this.places.keys()];
    const steps = variables();
    for (const value of old) {
      if (value.kind === "instance") {
        const layout = this.places.get(value)!.layout as LayoutOf<"instance">;
        for (const [name, each] of layout.fields)
          if (fields.has(name)) steps.push(this.fieldChange(value, layout, name, each));
      } else if (contents) steps.push(this.contentChange(value));
    }
    for (let next = this.waiting.pop(); next; next = this.waiting.pop()) steps.push(this.contentOf(next));
    return inOrder(steps);
  }

  /** All of an object that the code has made. */
  private contentOf(value: Changeable): () => void {
    if (value.kind !== "instance") return this.contentChange(value);
    const layout = this.places.get(value)!.layout as LayoutOf<"instance">;
    const steps = [...layout.fields].map(([name, each]) => this.fieldChange(value, layout, name, each));
    return inOrder(steps);
  }

  private fieldChange(object: Instance, layout: LayoutOf<"instance">, name: string, type: Layout): () => void {
    const before = object.cells.get(name);
    const { place } = this.places.get(object)!;
    const value = this.outOf(type, this.run(layout, `get#_${name}`, place, this.placeOf(before)));
    return () => object.cells.set(name, value);
  }

  private contentChange(value: ListObject | DictObject): () => void {
    const { layout, place } = this.places.get(value)!;
    if (value.kind === "list") {
      const { inside } = layout as LayoutOf<"list">;
      const items = value.known!;
      const get = this.program[`${OWN}get${layout.id}`]!;
      const now = Array.from({ length: this.run(layout, "len#", place) }, (_, index) =>
        this.outOf(inside, get(place, index, this.placeOf(items[index])), items[index]),
      );
      return () => {
        if (!isSame(now, items)) value.cells.set("items", tuple(now));
      };
    }
    const { key, value: held } = layout as LayoutOf<"dict">;
    const before = value.entries();
    const now = Array.from({ length: this.run(layout, "open#", place) }, (_, index) => {
      const [name, each] = before[index] ?? [];
      return [
        this.outOf(key, this.run(layout, "key#", index, this.placeOf(name)), name),
        this.outOf(held, this.run(layout, "get#", place, index, this.placeOf(each)), each),
      ] as const;
    });
    return () => {
      value.cells.clear();
      value.keys.clear();
      for (const [name, each] of now) enter(value, name, each, START);
    };
  }

  /** Where a value stands in its table, for the code to look there first. */
  private placeOf(value: Value | undefined): number {
    if (value?.kind === "str") return this.texts.get(value.value) ?? -1;
    return this.places.get(value as Changeable)?.place ?? -1;
  }

  /** `before` stays the value if it is equal. */
  private outOf(layout: Layout, given: number, before?: Value): Value {
    switch (layout.kind) {
      case "int":
      case "float":
        if (before?.kind === layout.kind && Object.is(before.value, given)) return before;
        return layout.kind === "int" ? int(given) : float(given);
      case "bool":
        return before?.kind === "bool" && Number(before.value) === given ? before : bool(given !== 0);
      case "str": {
        if (before?.kind === "str" && this.texts.get(before.value) === given) return before;
        const length = this.run(layout, "len#", given);
        let text = "";
        for (let index = 0; index < length; index++)
          text += String.fromCharCode(this.run(layout, "code#", given, index));
        return str(text);
      }
      case "optional":
        if (!this.run(layout, "has#", given)) return NONE;
        return this.outOf(layout.inside, this.run(layout, "get#", given, this.placeOf(before)), before);
      case "tuple": {
        const old = before?.kind === "tuple" ? before.items : [];
        const now = layout.elements.map((each, index) =>
          this.outOf(each, this.run(layout, `get#_${index}`, given, this.placeOf(old[index])), old[index]),
        );
        return isSame(now, old) ? before! : tuple(now);
      }
      default:
        if (given < 0) return NONE;
        return this.objects.get(layout)?.[given] ?? this.made(layout, given);
    }
  }

  private made(layout: ChangeableLayout, place: number): Changeable {
    const value =
      layout.kind === "instance"
        ? new Instance(layout.type)
        : layout.kind === "list"
          ? new ListObject([])
          : new DictObject();
    this.add(layout, value, place);
    this.waiting.push(value);
    return value;
  }
}

const isSame = (one: readonly Value[], other: readonly Value[]): boolean =>
  one.length === other.length && one.every((each, index) => each === other[index]);

const inOrder = (steps: readonly (() => void)[]) => (): void => {
  for (const step of steps) step();
};
