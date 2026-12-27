// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10099) Links a program's modules and stands between them and the system. A module has one way out, the import that
 * `page-abi.ts` describes, and this file answers one question on it: a call of the door. It looks at no value that
 * crosses, only at who asks for what.
 */
import { createRandomHost } from "../../../src/runtime/random-host.js";
import { pageExchange } from "../../../src/runtime/page-line.js";
import { splitValueBridge } from "../../../src/runtime/value-bridge.js";
import { EMBEDDER_RANDOM } from "../../../src/shared/contracts/host-random.js";
import { EMBEDDER_CLOCK, EMBEDDER_MONOTONIC_CLOCK, EMBEDDER_WAKE } from "../../../src/shared/contracts/host-time.js";
import {
  EMBEDDER_PAGE,
  type PageReply,
  type PageRequest,
  WINDOW,
  type Wire,
} from "../../../src/shared/contracts/page-abi.js";
import { DOOR, LINK, type Operation } from "./crossing.js";

/** A module and the visitor's files in it. The first is the one that others call. */
export interface Part {
  readonly module: WebAssembly.Module;
  readonly paths: readonly string[];
}

/** What a program is started with: one part for each file, or one with all of them. The first has the program. */
export type Build = readonly Part[];

export interface System {
  /** Does what the file `caller` asks for, or throws. */
  perform(caller: string, operation: Operation, args: readonly unknown[]): Wire;
  print(text: string): void;
}

type Packed = readonly Wire[];
type Enter = (name: string, packed: Packed) => Packed;

const refuseTime = (): never => {
  throw new TypeError('Date and timers have no clock here: import { now } from "system"');
};

/** JavaScript's own clocks would tell the time to a file that may not have it. A module can ask two of them as it starts. */
const NO_CLOCKS = {
  [EMBEDDER_CLOCK.name]: refuseTime,
  [EMBEDDER_MONOTONIC_CLOCK.name]: () => 0,
  [EMBEDDER_WAKE.name]: (milliseconds: number) => (Number.isFinite(milliseconds) ? refuseTime() : undefined),
};

const refuse = (what: string): PageReply => ({ error: { e: ["TypeError", `${what} is not possible here`, false, 1] } });

/** Answers a module's requests. It gets the door once, before the code of the visitor's files runs. */
function doorFor(open: (...args: readonly Wire[]) => Packed): (request: PageRequest) => PageReply {
  let isTaken = false;
  return (request) => {
    const [operation, object, name] = request;
    if (operation === "global") {
      if (name !== DOOR || isTaken) return { value: undefined };
      isTaken = true;
      return { value: { o: WINDOW, m: DOOR } };
    }
    const member = typeof name === "string" ? name : name.m;
    if (operation !== "call" || object !== WINDOW || member !== DOOR) return refuse(`${operation} ${member}`);
    return { value: open(...(request.slice(3) as Wire[])), written: undefined };
  };
}

export class Instance {
  private readonly entered = new Map<string, Enter>();

  /** Starts every file, as JavaScript does: first those that others import. */
  constructor(
    private readonly build: Build,
    private readonly system: System,
  ) {
    for (const part of [...build].reverse()) this.enter(part);
  }

  /** Calls a function of the program with values that JSON can hold. */
  call(name: string, ...args: readonly unknown[]): unknown {
    const packed = args.flatMap((arg): Wire[] => (isPlain(arg) ? [0, arg as Wire] : [1, JSON.stringify(arg)]));
    const [kind, value, message] = this.enter(this.build[0]!)(name, packed);
    if (kind === -1) throw Object.assign(new Error(message as string), { name: value });
    return kind === 1 ? JSON.parse(value as string) : value;
  }

  /** The module's entry. */
  private enter({ module, paths }: Part): Enter {
    const known = this.entered.get(paths[0]!);
    if (known) return known;
    const exchange = pageExchange(
      doorFor((caller, operation, target, args) =>
        this.open(paths[caller as number]!, operation as string, target as string, args as Packed),
      ),
    );
    this.entered.set(paths[0]!, () => [-1, "ReferenceError", `${paths[0]} is called before it has started`]);
    const { exports } = started(module, paths, {
      env: { ...NO_CLOCKS, [EMBEDDER_PAGE.name]: exchange, [EMBEDDER_RANDOM.name]: createRandomHost() },
    });
    const { enter } = splitValueBridge(exports, true, { print: (text) => this.system.print(text) }).wrapped;
    this.entered.set(paths[0]!, enter as Enter);
    return enter as Enter;
  }

  private open(caller: string, operation: string, target: string, packed: Packed): Packed {
    try {
      if (operation === LINK) {
        const [path, name] = target.split("#") as [string, string];
        return this.enter(this.build.find(({ paths }) => paths[0] === path)!)(name, packed);
      }
      const args = packed.filter((_, index) => index % 2 === 1);
      const answer = this.system.perform(caller, operation as Operation, args);
      return typeof answer === "object" ? [1, JSON.stringify(answer)] : [0, answer];
    } catch (error) {
      const { name, message } = error as Error;
      return [-1, name, message];
    }
  }
}

/** An error of the module's code outside of functions comes without its text. */
function started(module: WebAssembly.Module, paths: readonly string[], imports: WebAssembly.Imports) {
  try {
    return new WebAssembly.Instance(module, imports);
  } catch (error) {
    if (!(error instanceof WebAssembly.Exception)) throw error;
    throw new Error(`The code outside of functions in ${paths.join(", ")} threw an error`);
  }
}

const isPlain = (value: unknown): boolean => typeof value !== "object" || value === null;
