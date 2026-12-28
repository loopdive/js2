// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Instantiate each provider once and pass its exports to the consumer by WIT name. */
import { forwardClocks } from "./clocks.js";
import { WasmEncoder } from "../../emit/encoder.js";
import { readU32 } from "../../emit/wasm-sections.js";
import type { ComponentWorld } from "./world.js";
import type { Value } from "./types.js";

// wasm-tools can parse a composition with empty nested components. Substitute their complete
// binaries before validation, keeping the GC modules and custom sections byte-for-byte intact.
function embed(shell: Uint8Array, components: Uint8Array[]) {
  const out = new WasmEncoder();
  out.bytes(shell.subarray(0, 8));
  let part = 0;
  for (let pos = 8; pos < shell.length; ) {
    const { value, next } = readU32(shell, pos + 1, "component section");
    const end = next + value;
    if (shell[pos] === 4) {
      const binary = components[part++];
      if (!binary) throw new Error("Unexpected nested component");
      out.section(4, (section) => section.bytes(binary));
    } else out.bytes(shell.subarray(pos, end));
    pos = end;
  }
  if (part !== components.length) throw new Error("Missing nested component");
  return out.finish();
}

// Named types in a world are type imports. Bind them once in the outer component
// so a record and its nested types have the same names at both ends of a call.
function sharedTypes(world: ComponentWorld, declarations: string[]) {
  const args: string[] = [];
  const names = new Map<string, string>();
  function declare(name: string, bound: string) {
    const key = name.replace(/^%/, "");
    const id = "$t" + names.size;
    declarations.push(`(import "${key}" (type ${id} ${bound}))`);
    names.set(name, id);
    args.push(`(with "${key}" (type ${id}))`);
  }
  function ref(t: Value): string {
    switch (t.kind) {
      case "numeric":
        return t.name;
      case "number":
        return "f64";
      case "boolean":
        return "bool";
      case "string":
      case "char":
        return t.kind;
      case "list":
        return `(list ${ref(t.element)})`;
      case "option":
        return `(option ${ref(t.some)})`;
      case "tuple":
        return `(tuple ${t.items.map(ref).join(" ")})`;
      case "handle":
        return `(${t.borrow ? "borrow" : "own"} ${names.get(t.name)})`;
      case "variant":
        if (t.result) {
          const ok = t.cases[0]!.payload;
          const err = t.cases[1]!.payload;
          return `(result ${ok ? ref(ok) : ""} ${err ? "(error " + ref(err) + ")" : ""})`;
        }
    }
    return names.get(t.name)!;
  }
  const quote = (name: string) => '"' + name.replace(/^%/, "") + '"';
  for (const resource of world.resources)
    if (typeof resource === "string" && world.owners.get(resource) === "$root") declare(resource, "(sub resource)");
  for (const t of world.named) {
    let body;
    switch (t.kind) {
      case "record":
        body = t.fields.map((f) => `(field ${quote(f.name)} ${ref(f.type)})`);
        break;
      case "flags":
        body = t.fields.map((f) => quote(f.name));
        break;
      case "enum":
        body = t.cases.map((c) => quote(c.name));
        break;
      case "variant":
        body = t.cases.map((c) => `(case ${quote(c.name)} ${c.payload ? ref(c.payload) : ""})`);
        break;
      default:
        throw new Error("Unexpected named component type");
    }
    const id = "$def" + names.size;
    declarations.push(`(type ${id} (${t.kind} ${body.join(" ")}))`);
    declare(t.name, `(eq ${id})`);
  }
  return { args, names };
}

export async function compose(
  jco: typeof import("@bytecodealliance/jco"),
  world: ComponentWorld,
  consumer: Uint8Array,
  links: Readonly<Record<string, Uint8Array>>,
) {
  const components: Uint8Array[] = [];
  const names = new Set<string>();
  const declarations: string[] = [];
  const shared = sharedTypes(world, declarations);
  const interfaces = await Promise.all([...new Set(Object.values(links))].map((bytes) => jco.componentWit(bytes)));
  forwardClocks([world.wit, ...interfaces], declarations, shared.args);
  const args = [...shared.args];
  for (const { group, name } of world.imports) {
    const key = (group ?? name).replace(/^%/, "");
    if (names.has(key)) continue;
    names.add(key);
    const binary = Object.hasOwn(links, key) && links[key];
    if (!binary) throw new Error("Missing component provider for " + key);
    let id = components.indexOf(binary);
    if (id < 0) {
      id = components.push(binary) - 1;
      declarations.push(`(component $p${id}) (instance $i${id} (instantiate $p${id} ${shared.args.join(" ")}))`);
    }
    if (group && [...world.owners.values()].includes(group)) {
      declarations.push(`(alias export $i${id} "${key}" (instance $group${args.length}))`);
      args.push(`(with "${key}" (instance $group${args.length}))`);
    } else if (group && world.imports.some((fn) => fn.group === group && fn.types.size)) {
      const exports = Array.from(
        [...shared.names].filter(([name]) => world.imports.some((fn) => fn.group === group && fn.types.has(name))),
        ([n, type]) => `(export "${n.replace(/^%/, "")}" (type ${type}))`,
      );
      for (const fn of world.imports.filter((fn) => fn.group === group)) {
        const field = fn.name.replace(/^%/, "");
        const alias = "$g" + declarations.length;
        declarations.push(`(alias export $i${id} "${field}" (func ${alias}))`);
        exports.push(`(export "${field}" (func ${alias}))`);
      }
      declarations.push(`(instance $group${args.length} ${exports.join(" ")})`);
      args.push(`(with "${key}" (instance $group${args.length}))`);
    } else if (group) args.push(`(with "${key}" (instance $i${id}))`);
    else {
      declarations.push(`(alias export $i${id} "${key}" (func $f${args.length}))`);
      args.push(`(with "${key}" (func $f${args.length}))`);
    }
  }
  for (const key of Object.keys(links)) if (!names.has(key)) throw new Error("No WIT import named " + key);
  declarations.push(`(component $app) (instance $api (instantiate $app ${args.join(" ")}))`);
  if (world.guest.size)
    declarations.push('(alias export $api "objects" (instance $out)) (export "objects" (instance $out))');
  else
    for (const [i, fn] of world.functions.entries()) {
      const name = fn.name.replace(/^%/, "");
      declarations.push(`(alias export $api "${name}" (func $out${i})) (export "${name}" (func $out${i}))`);
    }
  const shell = await jco.parse("(component " + declarations.join("\n") + ")");
  const component = embed(shell, [...components, consumer]);
  // This checks the actual import/export types, including mismatched provider signatures.
  const wit = await jco.componentWit(component);
  return { component, wit };
}
