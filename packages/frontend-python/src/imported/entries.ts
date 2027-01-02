// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What the JavaScript around an imported Python module asks of the Python code: an *entry* is a function that
 * JavaScript calls and that has its body in IR. `facade.ts` uses them, `join.ts` gives them their bodies.
 */
import type { IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import type { NumberArrays } from "@loopdive/js2-core/ir/arrays/number-arrays.js";
import { adoptedNumbers, sharedNumbers } from "./shared-lists.js";
import type { PythonBody, PythonValue } from "../body.js";
import { HOLDER, type InstanceType } from "../classes.js";
import type { PythonCode } from "../code.js";
import { construct, readField, changeField } from "../instances.js";
import type { PythonFunction } from "../module.js";
import type { Node } from "../syntax.js";
import { textOf } from "../texts.js";
import { EXTERNREF, type ListType, type ResultType, type ValueType } from "../types.js";

/** `js`: a value of JavaScript that Python only keeps. `array`: an array that an entry only looks at. */
export type BorderType = ValueType | "js" | "array";

export const isPython = (type: BorderType): type is ValueType => type !== "js" && type !== "array";

export interface Entry {
  readonly name: string;
  readonly parameters: readonly BorderType[];
  readonly returns: BorderType | "None";
  /** `args` have the types of the parameters. */
  code(body: PythonBody, args: readonly IrValueId[]): IrValueId | undefined;
}

type ValueCode = (body: PythonBody, args: readonly PythonValue[]) => PythonValue | undefined;

const NOWHERE: Node = { position: { line: 0, column: 0 } };

/** The entries of a module. Every method answers the name of one, which it makes when it is first asked for. */
export class Entries {
  private readonly byKey = new Map<string, Entry>();

  constructor(
    private readonly code: PythonCode,
    /** The arrays of JavaScript that hold nothing but numbers, where the program has them. */
    private readonly numberArrays: NumberArrays | undefined,
  ) {}

  get all(): readonly Entry[] {
    return [...this.byKey.values()];
  }

  call(callee: PythonFunction): string {
    const { name, parameters, returns, definition } = callee;
    return this.values(`call ${name}`, parameters, returns, (body, args) => body.call(callee, args, definition));
  }

  construct(type: InstanceType): string {
    const parameters = type.method("__init__")?.parameters.slice(1) ?? [];
    return this.values(`new ${type}`, parameters, type, (body, args) => construct(body, type, args, type.definition));
  }

  text(type: InstanceType): string {
    return this.values(`str ${type}`, [type], "str", (body, [self]) => ({
      type: "str",
      id: textOf(body, self!, type.definition),
    }));
  }

  read(type: InstanceType, field: string): string {
    const read: ValueCode = (body, [self]) => readField(body, self!, field, NOWHERE);
    return this.values(`get ${type}.${field}`, [type], type.field(field)!, read);
  }

  write(type: InstanceType, field: string): string {
    return this.values(`set ${type}.${field}`, [type, type.field(field)!], "None", (body, [self, value]) => {
      changeField(body, self!, field, value!, NOWHERE);
      return undefined;
    });
  }

  variable(name: string): string {
    const { type } = this.code.module.variable(name)!;
    return this.values(`variable ${name}`, [], type, (body) => body.read(name, NOWHERE));
  }

  /** The object of JavaScript that stands for an instance. */
  holder(type: InstanceType): string {
    return this.entry(`holder ${type}`, [type], "js", ({ builder }, [self]) =>
      builder.emitClassGet(builder.emitFrameHeld(self!, type.present), HOLDER, EXTERNREF),
    );
  }

  /** Makes the instance that stands for an object of JavaScript. */
  wrap(type: InstanceType): string {
    return this.entry(`wrap ${type}`, ["js"], type, ({ builder }, args) =>
      builder.emitClassNew(type.present.shape, args),
    );
  }

  hold(type: InstanceType): string {
    return this.entry(`hold ${type}`, [type, "js"], "None", ({ builder }, [self, holder]) => {
      builder.emitClassSet(builder.emitFrameHeld(self!, type.present), HOLDER, holder!);
      return undefined;
    });
  }

  /** The operation `name` of the prelude on lists of the type `list`. */
  list(name: "_new_list" | "_add" | "_count" | "_item", { element }: ListType): string {
    const callee = this.code.prelude.function(name, element)!;
    const { parameters, returns } = callee;
    return this.values(`${name} ${element}`, parameters, returns, (body, args) => body.call(callee, args, NOWHERE));
  }

  /**
   * (#9872) The list for an array of numbers, if one is there that holds what the list may: the same storage where the
   * list is only `lent`, else a copy. Otherwise null.
   */
  share(list: ListType, isLent: boolean): string {
    const key = `${isLent ? "lend" : "copy in"} ${list}`;
    return this.entry(key, ["array"], list, (body, [array]) =>
      sharedNumbers(body, array!, list, this.numberArrays, isLent),
    );
  }

  /** (#9872) An array of numbers like the one it gets, with what the list holds, or null. A list that nobody keeps is `given`. */
  adopt(list: ListType, isGiven: boolean): string {
    const key = `${isGiven ? "give" : "copy out"} ${list}`;
    return this.entry(key, [list, "array"], "array", (body, [items, array]) =>
      adoptedNumbers(body, { type: list, id: items! }, array!, this.numberArrays, isGiven),
    );
  }

  private values(key: string, parameters: readonly ValueType[], returns: ResultType, code: ValueCode): string {
    return this.entry(key, parameters, returns, (body, args) => {
      const values = args.map((id, index) => ({ type: parameters[index]!, id }));
      return code(body, values)?.id;
    });
  }

  private entry(key: string, parameters: Entry["parameters"], returns: Entry["returns"], code: Entry["code"]): string {
    let found = this.byKey.get(key);
    if (!found) {
      found = { name: `$e${this.byKey.size}`, parameters, returns, code };
      this.byKey.set(key, found);
    }
    return found.name;
  }
}
