// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8932) The JavaScript half of the value bridge: `wrapExports` hands a call
 * to an export that `src/value-bridge-prelude.ts` wrapped over to this driver,
 * which copies the arguments into the module and the result out of it.
 */
import { type PrintOptions, printConsoleOutput } from "./console-output.js";
import { scheduleNativeMicrotaskCheckpoint } from "./native-microtask-checkpoint.js";
import { hostError } from "./thrown-value.js";
import { type TextTransfer, textTransfer } from "./value-bridge-text.js";
import {
  ABSENT_PREFIX,
  isValueBridgeName,
  RUN_JOBS,
  TYPED_ARRAY_NAMES,
  VALUE_BRIDGE_PREFIX,
  VALUE_BRIDGE_WRAPPER,
  VALUE_KIND as K,
  VALUES_BEGIN,
  VALUES_END,
} from "../shared/contracts/value-bridge-abi.js";

type Exports = Record<string, any>;
type Handle = unknown;

interface PendingPromise {
  readonly state: Handle;
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason: unknown) => void;
}

function typeName(value: unknown): string {
  return typeof value === "object" ? Object.prototype.toString.call(value).slice(8, -1) : typeof value;
}

/**
 * Gives a result, or what a promise resolves to, the typed array type its export declares, where the engine has it: Node
 * 22 lacks `Float16Array`.
 */
function asTypedArray(value: unknown, name: string): unknown {
  if (value instanceof Promise) return value.then((settled) => asTypedArray(settled, name));
  return Array.isArray(value) ? ((globalThis as Exports)[name]?.from(value) ?? value) : value;
}

/** Only the typed scalar ABI encodes an optional trailing `undefined` as omission. */
function scalarCount(args: readonly unknown[]): number {
  let count = args.length;
  while (count > 0 && args[count - 1] === undefined) count--;
  return count;
}

/** The bridge of each module that is in use, by its exports. */
const bridges = new WeakMap<Exports, ValueBridge>();

/** To call after a call of the module that did not go through its bridge: it may have settled a promise or printed. */
export function settleAfterCall(exports: Exports): void {
  bridges.get(exports)?.checkpoint();
  printConsoleOutput(exports);
}

class ValueBridge {
  private pending: PendingPromise[] = [];

  private pollQueued = false;

  // One past the largest live watch handle in modules with a numbered value table.
  private retained = 0;

  private depth = 0;

  private readonly texts: TextTransfer;

  constructor(private readonly exports: Exports) {
    bridges.set(exports, this);
    this.texts = textTransfer(exports);
  }

  /** An export of the bridge; the module has only those that its source needs. */
  private helper(name: string): Function | undefined {
    return this.exports[VALUE_BRIDGE_PREFIX + name];
  }

  private invoke(name: string, ...args: unknown[]): any {
    return this.helper(name)!(...args);
  }

  /** A value of a built-in the module's source never names has no builder there. */
  private build(name: string, value: unknown, ...args: unknown[]): any {
    if (!this.helper(name)) {
      throw new TypeError(`This Wasm module cannot take a ${typeName(value)}: its source does not use that type`);
    }
    return this.invoke(name, ...args);
  }

  call(wrapper: Function, hasRest: boolean, result: string, args: readonly unknown[]): unknown {
    return this.withValues(() => {
      const value = this.callWithValues(wrapper, hasRest, args);
      return result === "any" ? value : asTypedArray(value, result);
    });
  }

  /** The values that `carry` names stay until the outermost of such calls ends: JavaScript may call from within one. */
  private withValues<T>(carry: () => T): T {
    if (this.depth === 0) this.exports[VALUES_BEGIN]?.();
    this.depth++;
    try {
      return carry();
    } finally {
      if (--this.depth === 0) this.release();
    }
  }

  private callWithValues(wrapper: Function, hasRest: boolean, args: readonly unknown[]): unknown {
    const seen = new Map<object, Handle>();
    const params: Handle[] = [];
    const slots = wrapper.length - 1;
    const restAt = hasRest ? slots - 1 : slots;
    for (let index = 0; index < slots; index++) {
      params.push(this.toModule(index < restAt ? args[index] : args.slice(index), seen));
    }
    // The values in padded slots cannot distinguish a missing argument from an explicit undefined.
    const handle = this.run(wrapper, args.length, ...params);
    const threw = this.invoke("take_threw") === 1;
    const value = this.toHost(handle, new Map());
    this.checkpoint();
    if (threw) throw value;
    return value;
  }

  /** Says so when a program on the IR path reaches a gap in that path's own runtime: it traps there. */
  private run(code: Function, ...args: unknown[]): Handle {
    try {
      return code(...args);
    } catch (error) {
      printConsoleOutput(this.exports);
      // Only that path's bridge runs the module's jobs.
      const onIrPath = VALUES_END in this.exports;
      if (!onIrPath || !(error instanceof WebAssembly.RuntimeError) || !/unreachable/i.test(error.message)) throw error;
      throw new Error("The program reached something that the IR path cannot compile yet", { cause: error });
    }
  }

  /** The typed form: only strings need carrying, every other argument crosses as it is. */
  callScalar(wrapper: Function, types: string, args: readonly unknown[]): unknown {
    const count = scalarCount(args);
    const params = Array.from(types.slice(0, -1), (type, index) => {
      const omitted = index >= count && type === type.toUpperCase();
      if (type.toLowerCase() !== "s") return omitted ? 0 : args[index];
      const text = omitted ? "" : args[index];
      if (typeof text !== "string") throw new TypeError(`Argument ${index + 1} must be a string, got ${typeof text}`);
      this.texts.write(text);
      return this.invoke("text_end");
    });
    const result = this.run(wrapper, count, ...params);
    this.checkpoint();
    if (types.endsWith("s")) return this.texts.read(result);
    return types.endsWith("b") ? result !== 0 : result;
  }

  private toModule(value: unknown, seen: Map<object, Handle>): Handle {
    switch (typeof value) {
      case "undefined":
        return this.invoke("from_undefined");
      case "number":
        return this.invoke("from_number", value);
      case "boolean":
        return this.invoke("from_boolean", value ? 1 : 0);
      case "string":
        this.texts.write(value);
        return this.invoke("text_end");
      case "bigint":
        this.texts.write(String(value));
        return this.build("bigint", value);
      case "object":
        return value === null ? this.invoke("from_null") : (seen.get(value) ?? this.objectToModule(value, seen));
      default:
        throw new TypeError(`This Wasm module cannot take a ${typeof value} from JavaScript`);
    }
  }

  private objectToModule(value: object, seen: Map<object, Handle>): Handle {
    const remember = (handle: Handle): Handle => {
      seen.set(value, handle);
      return handle;
    };
    if (Array.isArray(value)) {
      const array = remember(this.invoke("array"));
      // Copy own indexed values once, not named properties, descriptors or the source prototype.
      // An older module only knows how to append values. A new one can skip a whole gap per call.
      const gap = this.helper("array_gap");
      const length = value.length;
      let next = 0;
      for (let index = 0; index < length; index++) {
        if (gap && !Object.hasOwn(value, index)) continue;
        if (next !== index) gap!(array, index);
        this.invoke("push", array, this.toModule(value[index], seen));
        next = index + 1;
      }
      if (next !== length) gap!(array, length);
      return array;
    }
    if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
      const name = TYPED_ARRAY_NAMES.find((candidate) => value instanceof (globalThis as Exports)[candidate])!;
      const elements = value as unknown as ArrayLike<number | bigint>;
      const array = remember(this.build(`new_${name}`, value, elements.length));
      for (let index = 0; index < elements.length; index++) {
        const element = elements[index]!;
        this.invoke(`put_${name}`, array, index, typeof element === "bigint" ? this.toModule(element, seen) : element);
      }
      return array;
    }
    if (value instanceof Date) return remember(this.build("date", value, value.getTime()));
    if (value instanceof RegExp) {
      const [source, flags] = [this.toModule(value.source, seen), this.toModule(value.flags, seen)];
      return remember(this.build("regexp", value, source, flags));
    }
    if (value instanceof Map) {
      const map = remember(this.build("map", value));
      for (const [key, item] of value) this.invoke("map_set", map, this.toModule(key, seen), this.toModule(item, seen));
      return map;
    }
    if (value instanceof Set) {
      const set = remember(this.build("new_set", value));
      for (const item of value) this.invoke("set_add", set, this.toModule(item, seen));
      return set;
    }
    // An `arguments` object and a class instance cross as their own properties; another built-in would lose its value.
    if (!["Object", "Arguments"].includes(typeName(value))) {
      throw new TypeError(`This Wasm module cannot take a ${typeName(value)} from JavaScript`);
    }
    const object = remember(this.invoke("object"));
    for (const key of Object.keys(value)) {
      this.invoke("set", object, this.toModule(key, seen), this.toModule((value as Exports)[key], seen));
    }
    return object;
  }

  private elements(handle: Handle, seen: Map<Handle, unknown>, into: unknown[] = []): unknown[] {
    const length = this.invoke("count", handle) as number;
    for (let index = 0; index < length; index++) into.push(this.toHost(this.invoke("at", handle, index), seen));
    return into;
  }

  private toHost(handle: Handle, seen: Map<Handle, unknown>): unknown {
    const kind = this.invoke("kind", handle) as number;
    switch (kind) {
      case K.undefined:
        return undefined;
      case K.null:
        return null;
      case K.boolean:
        return this.invoke("number", handle) === 1;
      case K.number:
        return this.invoke("number", handle);
      case K.string:
        return this.texts.read(handle);
      case K.bigint:
        return BigInt(this.texts.read(handle));
      case K.symbol:
      case K.function:
        throw new TypeError(
          `This Wasm module cannot hand a ${kind === K.symbol ? "symbol" : "function"} to JavaScript`,
        );
      default:
        return seen.has(handle) ? seen.get(handle) : this.objectToHost(kind, handle, seen);
    }
  }

  private objectToHost(kind: number, handle: Handle, seen: Map<Handle, unknown>): unknown {
    const remember = <T>(value: T): T => {
      seen.set(handle, value);
      return value;
    };
    switch (kind) {
      case K.array: {
        const array = remember<unknown[]>([]);
        const at = this.helper("array_at");
        if (!at) return this.elements(this.invoke("list", handle), seen, array);
        const length = this.invoke("count", handle);
        for (let index = 0; index < length; index++) {
          const child = at(handle, index);
          if (child !== -1) array[index] = this.toHost(child, seen);
        }
        array.length = length;
        return array;
      }
      case K.bytes:
        return remember(this.typedArray(handle, seen));
      case K.map: {
        const map = remember(new Map());
        const entries = this.elements(this.invoke("map_entries", handle), seen);
        for (let index = 0; index < entries.length; index += 2) map.set(entries[index], entries[index + 1]);
        return map;
      }
      case K.set: {
        const set = remember(new Set());
        for (const item of this.elements(this.invoke("set_values", handle), seen)) set.add(item);
        return set;
      }
      case K.date:
        return remember(new Date(this.invoke("date_time", handle)));
      case K.regexp:
        return remember(
          new RegExp(this.read(handle, "source", seen) as string, this.read(handle, "flags", seen) as string),
        );
      case K.promise:
        return remember(this.promise(handle));
      case K.error:
        return this.error(handle, remember, seen);
      default:
        return this.properties(handle, remember({}), seen);
    }
  }

  private typedArray(handle: Handle, seen: Map<Handle, unknown>): unknown {
    const name = this.helper("view_name")?.(handle);
    return asTypedArray(this.elements(handle, seen), name === undefined ? "Uint8Array" : this.texts.read(name));
  }

  private read(handle: Handle, key: string, seen: Map<Handle, unknown>): unknown {
    return this.toHost(this.invoke("get", handle, this.toModule(key, new Map())), seen);
  }

  private properties<T extends object>(handle: Handle, target: T, seen: Map<Handle, unknown>): T {
    const keys = this.invoke("keys", handle);
    const count = this.invoke("count", keys) as number;
    for (let index = 0; index < count; index++) {
      const key = this.invoke("at", keys, index);
      Object.defineProperty(target, this.texts.read(key), {
        value: this.toHost(this.invoke("get", handle, key), seen),
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
    return target;
  }

  private error(handle: Handle, remember: (value: Error) => Error, seen: Map<Handle, unknown>): Error {
    const name = String(this.read(handle, "name", seen));
    const error = remember(hostError(name, this.read(handle, "message", seen) as string));
    return this.properties(handle, error, seen);
  }

  /** The module settles its promises itself; look again after each of its microtask checkpoints. */
  private promise(handle: Handle): Promise<unknown> {
    const state = this.invoke("watch", handle);
    return new Promise((resolve, reject) => {
      this.keep({ state, resolve, reject });
    });
  }

  private keep(entry: PendingPromise): void {
    this.pending.push(entry);
    if (typeof entry.state === "number") this.retained = Math.max(this.retained, entry.state + 1);
  }

  /** A module that names its values by number forgets them after a call, up to the last one a promise waits for. */
  private release(): void {
    const release = this.exports[VALUES_END];
    if (!release) return;
    release(this.retained);
  }

  /** Runs the promise jobs that a call left and looks at the promises JavaScript waits for; shows what was printed. */
  checkpoint(): void {
    scheduleNativeMicrotaskCheckpoint(this.exports, this.afterDrain);
    const jobs = this.exports[RUN_JOBS];
    if (jobs) this.run(jobs);
    printConsoleOutput(this.exports);
    if (!this.pending.length || this.pollQueued) return;
    this.pollQueued = true;
    queueMicrotask(() => {
      this.pollQueued = false;
      this.withValues(() => this.settle());
    });
  }

  // A native drain after the observation point can settle more watches.
  // Empty drains must not each rescan the same open promises.
  private readonly afterDrain = (): void => {
    if (!this.pollQueued && this.pending.length) this.withValues(() => this.settle());
  };

  private settle(): void {
    const waiting = this.pending;
    this.pending = [];
    this.retained = 0;
    let unresolved = 0;
    for (const entry of waiting) {
      const done = this.invoke("watch_done", entry.state) as number;
      if (done === 0) {
        this.keep(entry);
        unresolved++;
        continue;
      }
      try {
        const value = this.toHost(this.invoke("watch_value", entry.state), new Map());
        (done === 1 ? entry.resolve : entry.reject)(value);
      } catch (error) {
        entry.reject(error);
      }
    }
    // A settled promise can hold another one, which nothing has looked at yet.
    if (this.pending.length > unresolved) this.checkpoint();
  }
}

/**
 * Splits a module's exports: `wrapped` holds the bridged ones by their public names, `remaining` the names that
 * `wrapExports` treats as before. The bridge copies values, so a caller that asked for handles or live views gets
 * the module's own exports. What a call of a remaining export returns has to go through `afterCall`: it may stand for
 * `undefined`, and the call may have settled a promise that an earlier one answered. Shows what the module printed so far, as `printing` says.
 */
export function splitValueBridge(
  exports: Exports,
  copies: boolean,
  printing?: PrintOptions,
): { wrapped: Record<string, any>; remaining: string[]; afterCall: (name: string, result: unknown) => unknown } {
  const wrapped: Record<string, any> = Object.create(null);
  const names = Object.keys(exports);
  const bridge = new ValueBridge(exports);
  printConsoleOutput(exports, printing);
  for (const key of copies ? names : []) {
    const [, form, types, name] = VALUE_BRIDGE_WRAPPER.exec(key) ?? [];
    if (name === undefined) continue;
    wrapped[name] = (...args: unknown[]) =>
      form === "scalar"
        ? bridge.callScalar(exports[key], types!, args)
        : bridge.call(exports[key], form === "rest", types!, args);
  }
  return {
    wrapped,
    remaining: names.filter((name) => !(name in wrapped) && !isValueBridgeName(name)),
    afterCall(name, result) {
      const isAbsent = Number.isNaN(result) && exports[ABSENT_PREFIX + name]?.() === 1;
      bridge.checkpoint();
      return isAbsent ? undefined : result;
    },
  };
}
