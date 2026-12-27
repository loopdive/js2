// ═══════════════════════════════════════════════════════
// Decorators — @memoize, @log("…"), @clamp(…), @register
// ═══════════════════════════════════════════════════════
//
// A decorator is a function that receives a class or one of its members and may
// return a replacement. These are the standard JavaScript decorators, not
// TypeScript's older `experimentalDecorators`.

type Method = (this: any, n: number) => number;

// Replaces a method by one that remembers its results.
function memoize(method: Method, _context: ClassMethodDecoratorContext): Method {
  const results = new Map<number, number>();
  return function (this: any, n: number): number {
    const known = results.get(n);
    if (known !== undefined) return known;
    const result = method.call(this, n);
    results.set(n, result);
    return result;
  };
}

// A decorator with an argument: `log("…")` returns the decorator.
function log(label: string) {
  return function (method: Method, context: ClassMethodDecoratorContext): Method {
    const name = String(context.name);
    return function (this: any, n: number): number {
      const result = method.call(this, n);
      console.log(label + " " + name + "(" + n + ") = " + result);
      return result;
    };
  };
}

// On a setter: keeps the value in a range.
function clamp(low: number, high: number) {
  return function (set: (this: any, value: number) => void, _context: ClassSetterDecoratorContext) {
    return function (this: any, value: number): void {
      set.call(this, Math.min(high, Math.max(low, value)));
    };
  };
}

// On a field: changes the value it starts with.
function doubled(_value: undefined, _context: ClassFieldDecoratorContext) {
  return (initial: number): number => initial * 2;
}

// On a class: runs once, when the class is defined.
const registry: string[] = [];
function register(_target: unknown, context: ClassDecoratorContext): void {
  registry.push(String(context.name));
}

let plainCalls = 0;
let memoizedCalls = 0;

@register
class Fibonacci {
  plain(n: number): number {
    plainCalls++;
    return n < 2 ? n : this.plain(n - 1) + this.plain(n - 2);
  }

  @memoize
  fast(n: number): number {
    memoizedCalls++;
    return n < 2 ? n : this.fast(n - 1) + this.fast(n - 2);
  }

  // Several decorators apply from the bottom up: `log` wraps the memoized method.
  @log("→")
  @memoize
  square(n: number): number {
    console.log("  computing…");
    return n * n;
  }
}

@register
class Speaker {
  #volume = 5;

  @doubled
  watts = 20;

  get volume(): number {
    return this.#volume;
  }

  @clamp(0, 11)
  set volume(value: number) {
    this.#volume = value;
  }
}

export function main(): void {
  const fibonacci = new Fibonacci();

  // One line, @memoize, turns 21,891 calls into 21.
  console.log("plain(20) = " + fibonacci.plain(20) + " in " + plainCalls + " calls");
  console.log("fast(20)  = " + fibonacci.fast(20) + " in " + memoizedCalls + " calls");

  // The second call is logged, but not computed again.
  fibonacci.square(12);
  fibonacci.square(12);

  const speaker = new Speaker();
  speaker.volume = 99;
  console.log("volume = " + speaker.volume);
  console.log("watts  = " + speaker.watts);

  console.log("registered: " + registry.join(", "));
}
