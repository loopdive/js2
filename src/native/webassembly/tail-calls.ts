// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Tail calls that stay tail calls. LLVM guarantees one only between equal signatures here. Any other it may turn into a
// plain call, and does so wherever a function returns in several places. Such a call goes through a relay: a function
// with the caller's signature that does nothing but the call, and so has a single place to return.

import type { Signature, ValueType } from "../decode-module.js";
import type { Cell, Lines, TailCall } from "../machine.js";
import { parameters, resultType, typed } from "../signature-text.js";
import { type NamedCell, numeric } from "./border.js";
import { CELL_ACCESS, cellSymbol } from "./wasm-machine.js";

/** How a relay gets an argument: as a parameter of its own, or in a cell where the caller has no such parameter. */
type Way = { readonly parameter: number } | { readonly cell: Cell };

function waysFor(caller: Signature, wanted: readonly ValueType[]): Way[] {
  const free = caller.params.map((type, parameter) => ({ type, parameter }));
  let handed = 0;
  return wanted.map((type) => {
    const at = free.findIndex((parameter) => parameter.type === type);
    if (at < 0) return { cell: { handed: handed++ } };
    return { parameter: free.splice(at, 1)[0]!.parameter };
  });
}

export class TailCalls {
  readonly #relays = new Map<string, { readonly name: string; readonly text: string }>();
  readonly #cells = new Map<string, NamedCell>();

  /** What the functions that were written so far need. */
  relays(): string[] {
    return [...this.#relays.values()].map(({ text }) => text);
  }
  cells(): NamedCell[] {
    return [...this.#cells.values()];
  }

  /** The instruction that makes the call, in front of the caller's `ret`. */
  instruction(lines: Lines, { caller, called, convention, callee, operands }: TailCall): string {
    const call = (to: string, given: readonly string[]): string =>
      `musttail call ${convention} ${resultType(caller)} ${to}(${typed(caller.params, given)})`;
    if (caller.key === called.key) return call(callee, operands);

    // The number of an entry of the table is one more argument.
    const direct = callee.startsWith("@");
    const wanted: ValueType[] = direct ? [...called.params] : [...called.params, "i32"];
    const values = direct ? operands : [...operands, lines.define(`ptrtoint ptr ${callee} to i32`)];
    const ways = waysFor(caller, wanted);
    const given = caller.params.map(() => "poison");
    ways.forEach((way, i) => {
      if ("parameter" in way) given[way.parameter] = values[i]!;
      else {
        const type = wanted[i]!;
        const symbol = cellSymbol(way.cell, type);
        this.#cells.set(symbol, { symbol, type: numeric(type) });
        lines.emit(CELL_ACCESS.write(way.cell, type, values[i]!));
      }
    });
    return call(this.#relay(caller, called, convention, direct ? callee : undefined, wanted, ways), given);
  }

  #relay(
    caller: Signature,
    called: Signature,
    convention: string,
    callee: string | undefined,
    wanted: readonly ValueType[],
    ways: readonly Way[],
  ): string {
    const key = `${caller.key} ${called.key} ${callee}`;
    const known = this.#relays.get(key);
    if (known) return known.name;
    const name = `@relay${this.#relays.size}`;
    const result = resultType(caller);
    const taken = ways.map((way, i) => ("parameter" in way ? `%p${way.parameter}` : `%a${i}`));
    const text = [
      `define internal ${convention} ${result} ${name}(${parameters(caller)}) noinline nounwind {`,
      ...ways.flatMap((way, i) => ("cell" in way ? [`  %a${i} = ${CELL_ACCESS.read(way.cell, wanted[i]!)}`] : [])),
      ...(callee ? [] : [`  %callee = inttoptr i32 ${taken.at(-1)} to ptr`]),
      // With the callee's body in its place, the relay would return in several places too.
      `  ${result === "void" ? "" : "%r = "}tail call ${convention} ${result} ${callee ?? "%callee"}(${typed(called.params, taken)}) noinline`,
      `  ret ${result}${result === "void" ? "" : " %r"}`,
      "}",
    ].join("\n");
    this.#relays.set(key, { name, text });
    return name;
  }
}
