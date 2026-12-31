// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9503) The time of a program that must not measure its own work (`hideTime`). It stands still while the program runs,
 * whatever that calls: a clock that a synchronous call of the host moves on is as good as a running one. It moves
 * - to the deadline of a wait, not to when the host came back: how late that was tells what ran meanwhile;
 * - to the host's time where the host calls an exported function, before any code of the program runs. No program can
 *   make its host do so.
 */
import { isValueBridgeName, RESUME, VALUE_BRIDGE_WRAPPER } from "../../shared/contracts/value-bridge-abi.js";
import type { Instr, LocalDef } from "../../wasm/model/instructions.js";
import type { PhysicalModuleStorage } from "../../wasm/physical/module-reservations.js";
import { f64Const, globalGet, globalSet, ifEmpty, localGet, localSet, localTee } from "../wasmgc/values/emit-idioms.js";
import { ensureGlobal, exportBehind } from "./host-functions.js";

const F64 = { kind: "f64" } as const;
/** The parameter of a wait, and the local of its body for when it really ends. */
const [DEADLINE, END] = [1, 2];

/**
 * How many milliseconds a wait takes at least. The deadline of `setImmediate` is a thousandth away, so that a program that
 * always has one more of those would hardly ever see its timers fire. A host that is entered again waits no less.
 */
const SHORTEST_WAIT = { inside: 1 / 16, atHost: 1 } as const;

type Code = { locals: LocalDef[]; body: Instr[] };

export class StillTime {
  /** The host's time at the start of the instance. */
  readonly #origin: number;
  /** The milliseconds since then, as far as the program knows. */
  readonly #passed: number;
  /** When the host is to enter the program again; infinite where nobody asked it to. */
  readonly #due: number;

  /** `hostTime`: `[] -> [f64]`, the host's milliseconds since the epoch. */
  constructor(
    private readonly module: PhysicalModuleStorage,
    private readonly hostTime: readonly Instr[],
  ) {
    this.#origin = ensureGlobal(module, "__origin", F64, f64Const(0));
    this.#passed = ensureGlobal(module, "__passed", F64, f64Const(0));
    this.#due = ensureGlobal(module, "__due", F64, f64Const(Infinity));
  }

  /** Time never goes back. */
  #passTo(time: readonly Instr[]): Instr[] {
    return [globalGet(this.#passed), ...time, { op: "f64.max" }, globalSet(this.#passed)];
  }

  /** `[] -> [f64]`: the end of a wait. */
  #endOfWait(shortest: number): Instr[] {
    return [localGet(DEADLINE), globalGet(this.#passed), f64Const(shortest), { op: "f64.add" }, { op: "f64.max" }];
  }

  /** `[] -> []`, before any other code of the program. */
  begin(): Instr[] {
    return [...this.hostTime, globalSet(this.#origin), f64Const(0), globalSet(this.#passed)];
  }

  /** `[] -> []`, before a function that the host calls for a user of the program. */
  called(): Instr[] {
    return this.#passTo([...this.hostTime, globalGet(this.#origin), { op: "f64.sub" }]);
  }

  /** `[f64] -> []`: so many milliseconds pass. */
  passBy(): Instr[] {
    return [globalGet(this.#passed), { op: "f64.add" }, globalSet(this.#passed)];
  }

  /** The code of `CLOCK_NOW`: a time value is a whole number. */
  clockNow(): Code {
    return {
      locals: [],
      body: [globalGet(this.#origin), globalGet(this.#passed), { op: "f64.add" }, { op: "f64.floor" }],
    };
  }

  /** The code of `AGENT_NOW`. */
  agentNow(): Code {
    return { locals: [], body: [globalGet(this.#passed)] };
  }

  /** The code of a wait inside the program; `suspend` makes the host wait for the milliseconds. */
  wait(suspend: (milliseconds: Instr[]) => Instr[]): Code {
    return {
      locals: [{ name: "end", type: F64 }],
      body: [
        ...this.#endOfWait(SHORTEST_WAIT.inside),
        localSet(END),
        ...suspend([localGet(END), globalGet(this.#passed), { op: "f64.sub" }]),
        localGet(END),
        globalSet(this.#passed),
        globalGet(this.#passed),
      ],
    };
  }

  /** The code of a wait for which the program returns to its host, which `wakeAfter`: `[f64] -> []` tells of it. */
  waitAtHost(wakeAfter: Instr): Code {
    return {
      locals: [{ name: "end", type: F64 }],
      body: [
        ...this.#endOfWait(SHORTEST_WAIT.atHost),
        localTee(END),
        globalGet(this.#due),
        { op: "f64.ne" },
        // Asked again for the same time, a host whose clock stands still would begin the wait anew.
        ifEmpty<Instr>([
          localGet(END),
          globalSet(this.#due),
          localGet(END),
          globalGet(this.#passed),
          { op: "f64.sub" },
          wakeAfter,
        ]),
        globalGet(this.#passed),
      ],
    };
  }

  /** The code of a wait that nothing else may interrupt, for a host that cannot wait. */
  skip(): Code {
    return { locals: [], body: [...this.#passTo([localGet(DEADLINE)]), globalGet(this.#passed)] };
  }

  /** Puts in front of the exports what moves the time. */
  connectExports(): void {
    const { module } = this;
    module.exports = module.exports.map((entry) => {
      if (entry.desc.kind !== "func") return entry;
      if (entry.name === RESUME) return exportBehind(module, entry, this.#resumed());
      return isCalledByUsers(entry.name) ? exportBehind(module, entry, this.called()) : entry;
    });
  }

  /** The host may also come without having been asked to. */
  #resumed(): Instr[] {
    return [
      globalGet(this.#due),
      f64Const(Infinity),
      { op: "f64.lt" },
      ifEmpty<Instr>([...this.#passTo([globalGet(this.#due)]), f64Const(Infinity), globalSet(this.#due)]),
    ];
  }
}

/**
 * Whether the export is one of the program's own. The others serve the host between the calls, some by the program's
 * doing: reading a result runs its getters, and one more promise in it brings one more reading; an error of a timer is
 * read too. A program's own name with two underscores in front counts as one of them, on the safe side.
 */
const isCalledByUsers = (name: string): boolean =>
  isValueBridgeName(name) ? VALUE_BRIDGE_WRAPPER.test(name) : !name.startsWith("__");
