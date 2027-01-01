// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The functions of a compiled program through which values go in and out, in Python. They take and return numbers only:
 * for each type there is a table with its values, and a number stands for the place in it. -1 is None for an instance.
 */
import type { Layout, LayoutOf } from "./layouts.js";
import { isNumber } from "./layouts.js";

/** In front of every name that is not the program's. */
export const OWN = "_js2_";
/** The field with the place of an instance in its table, counted from 1. */
export const PLACE = `${OWN}place`;

/** Makes an instance without running its `__init__`. */
export const blank = ({ id }: Layout): string => `${OWN}blank${id}`;
const table = ({ id }: Layout): string => `${OWN}table${id}`;

const parameter = (layout: Layout): string => (isNumber(layout) ? layout.text : "int");
/** The value that the parameter `name` stands for. */
const into = (layout: Layout, name: string): string =>
  isNumber(layout) ? name : layout.kind === "instance" ? `${OWN}ref${layout.id}(${name})` : `${table(layout)}[${name}]`;
/** What stands for `value`; `hint`: the place where it was. */
const out = (layout: Layout, value: string): string =>
  isNumber(layout) ? value : `${OWN}at${layout.id}(${value}, hint)`;

export function crossingCode(layouts: readonly Layout[], variables: ReadonlyMap<string, Layout>): string {
  const tables = layouts.filter((layout) => !isNumber(layout));
  const strings = tables.some(({ kind }) => kind === "str");
  const reset = ["pass", ...tables.flatMap((each) => [`global ${table(each)}`, `${table(each)} = []`])];
  return [
    ...tables.map((each) => `${table(each)}: list[${each.text}] = []`),
    `def ${OWN}reset() -> None:\n    ${reset.join("\n    ")}`,
    ...(strings ? [TEXTS] : []),
    ...tables.map(codeOf),
    ...[...variables].map(([name, layout]) => variable(name, layout)),
  ].join("\n");
}

const TEXTS = `
${OWN}text: str = ""
def ${OWN}char(code: int) -> None:
    global ${OWN}text
    ${OWN}text += chr(code)
`;

const variable = (name: string, layout: Layout): string => `
def ${OWN}set_${name}(value: ${parameter(layout)}) -> None:
    global ${name}
    ${name} = ${into(layout, "value")}
def ${OWN}get_${name}(hint: int) -> ${parameter(layout)}:
    return ${out(layout, name)}
`;

function codeOf(layout: Layout): string {
  switch (layout.kind) {
    case "str":
      return textCode(layout);
    case "optional":
      return optionalCode(layout);
    case "list":
      return listCode(layout);
    case "tuple":
      return tupleCode(layout);
    case "dict":
      return dictCode(layout);
    case "instance":
      return instanceCode(layout);
    default:
      return "";
  }
}

const textCode = (layout: Layout): string => `
def ${OWN}new${layout.id}() -> int:
    global ${OWN}text
    ${table(layout)}.append(${OWN}text)
    ${OWN}text = ""
    return len(${table(layout)}) - 1
def ${OWN}len${layout.id}(at: int) -> int:
    return len(${table(layout)}[at])
def ${OWN}code${layout.id}(at: int, index: int) -> int:
    return ord(${table(layout)}[at][index])
${kept(layout, "==")}`;

const optionalCode = (layout: LayoutOf<"optional">): string => `
def ${OWN}new${layout.id}(given: bool, value: ${parameter(layout.inside)}) -> int:
    if given:
        ${table(layout)}.append(${into(layout.inside, "value")})
    else:
        ${table(layout)}.append(None)
    return len(${table(layout)}) - 1
def ${OWN}has${layout.id}(at: int) -> bool:
    value = ${table(layout)}[at]
    return value is not None
def ${OWN}get${layout.id}(at: int, hint: int) -> ${parameter(layout.inside)}:
    value = ${table(layout)}[at]
    if value is None:
        raise ValueError("None")
    return ${out(layout.inside, "value")}
${added(layout)}`;

const listCode = (layout: LayoutOf<"list">): string => `
def ${OWN}new${layout.id}() -> int:
    ${table(layout)}.append([])
    return len(${table(layout)}) - 1
def ${OWN}add${layout.id}(at: int, value: ${parameter(layout.inside)}) -> None:
    ${table(layout)}[at].append(${into(layout.inside, "value")})
def ${OWN}len${layout.id}(at: int) -> int:
    return len(${table(layout)}[at])
def ${OWN}get${layout.id}(at: int, index: int, hint: int) -> ${parameter(layout.inside)}:
    return ${out(layout.inside, `${table(layout)}[at][index]`)}
${kept(layout, "is")}`;

const tupleCode = (layout: LayoutOf<"tuple">): string => `
def ${OWN}new${layout.id}(${layout.elements.map((each, index) => `v${index}: ${parameter(each)}`).join(", ")}) -> int:
    ${table(layout)}.append((${layout.elements.map((each, index) => `${into(each, `v${index}`)},`).join(" ")}))
    return len(${table(layout)}) - 1
${layout.elements
  .map(
    (each, index) => `
def ${OWN}get${layout.id}_${index}(at: int, hint: int) -> ${parameter(each)}:
    return ${out(each, `${table(layout)}[at][${index}]`)}`,
  )
  .join("\n")}
${added(layout)}`;

/** The keys stay in a list while the host reads the dict. */
const dictCode = (layout: LayoutOf<"dict">): string => `
${OWN}keys${layout.id}: list[${layout.key.text}] = []
def ${OWN}new${layout.id}() -> int:
    ${table(layout)}.append({})
    return len(${table(layout)}) - 1
def ${OWN}put${layout.id}(at: int, key: ${parameter(layout.key)}, value: ${parameter(layout.value)}) -> None:
    ${table(layout)}[at][${into(layout.key, "key")}] = ${into(layout.value, "value")}
def ${OWN}open${layout.id}(at: int) -> int:
    global ${OWN}keys${layout.id}
    ${OWN}keys${layout.id} = [key for key in ${table(layout)}[at]]
    return len(${OWN}keys${layout.id})
def ${OWN}key${layout.id}(index: int, hint: int) -> ${parameter(layout.key)}:
    return ${out(layout.key, `${OWN}keys${layout.id}[index]`)}
def ${OWN}get${layout.id}(at: int, index: int, hint: int) -> ${parameter(layout.value)}:
    return ${out(layout.value, `${table(layout)}[at][${OWN}keys${layout.id}[index]]`)}
${kept(layout, "is")}`;

const instanceCode = (layout: LayoutOf<"instance">): string => `
def ${OWN}ref${layout.id}(at: int) -> ${layout.text}:
    if at < 0:
        return None
    return ${table(layout)}[at]
def ${OWN}at${layout.id}(value: ${layout.text}, hint: int) -> int:
    if value is None:
        return -1
    if value.${PLACE} == 0:
        ${table(layout)}.append(value)
        value.${PLACE} = len(${table(layout)})
    return value.${PLACE} - 1
def ${OWN}new${layout.id}() -> int:
    return ${OWN}at${layout.id}(${blank(layout)}(), 0)
${[...layout.fields]
  .map(
    ([name, each]) => `
def ${OWN}set${layout.id}_${name}(at: int, value: ${parameter(each)}) -> None:
    ${table(layout)}[at].${name} = ${into(each, "value")}
def ${OWN}get${layout.id}_${name}(at: int, hint: int) -> ${parameter(each)}:
    return ${out(each, `${table(layout)}[at].${name}`)}`,
  )
  .join("\n")}
`;

/** Finds the place of a value, which gets one if it has none yet: `same` compares it with those that have. */
const kept = (layout: Layout, same: "is" | "=="): string => `
def ${OWN}at${layout.id}(value: ${layout.text}, hint: int) -> int:
    if hint >= 0 and ${table(layout)}[hint] ${same} value:
        return hint
    ${
      same === "is"
        ? `for index in range(len(${table(layout)})):
        if ${table(layout)}[index] is value:
            return index`
        : "pass"
    }
    ${table(layout)}.append(value)
    return len(${table(layout)}) - 1
`;

/** Of a type whose values cannot change, so that a second one does no harm. */
const added = (layout: Layout): string => `
def ${OWN}at${layout.id}(value: ${layout.text}, hint: int) -> int:
    ${table(layout)}.append(value)
    return len(${table(layout)}) - 1
`;
