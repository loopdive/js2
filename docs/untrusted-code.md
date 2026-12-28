# Running code you do not trust

A WebAssembly program reaches only what its host gives it: no files, no network, no memory but its own. That stops
ordinary attacks. It does not stop Spectre: a processor that guesses ahead may touch memory the program must not read,
and the program can find out what was touched by measuring how long its own accesses take.

`--hide-time` (`compile(source, { hideTime: true })`) takes away the program's means to measure that. **It makes such
attacks harder. It does not prevent them.** If secrets such as keys or other customers' data are at stake, run the program in
a process of its own that does not hold them.

## Granting access to a JavaScript host

The `page@1` import uses object capabilities by default on both Wasm backends. Pass the grants as the third
argument of `buildCompiledImports`. Use a fresh set of imports for each instance.

```ts
const imports = buildCompiledImports(result, {}, {
  domRoot: document.querySelector("#output")!,
  pageGlobals: {
    async fetch(path: unknown, ...extra: unknown[]) {
      if (path !== "/rates" || extra.length) throw new TypeError("Only /rates is available");
      const response = await fetch("/rates", { credentials: "omit", redirect: "error" });
      return { ok: response.ok, text: () => response.text() };
    },
  },
});
```

- `window` and `self` refer to the same frozen view. Without a DOM grant there is no `document`.
  Even a `Document` grants only its body. To share less, pass a dedicated container or shadow root.
- Supply functions and plain data objects. The host snapshots own enumerable data properties, skips accessors
  and reserved prototype names, and never forwards JavaScript prototypes or constructors. Give native APIs
  small wrappers as above. Native objects such as a browser response, storage or a DOM node returned by a
  wrapper are hidden. Promises, errors and byte buffers have dedicated bridge representations.
- A grant includes the authority of its implementation, its results and what it passes to callbacks. Validate
  arguments in the host. A general evaluator, unrestricted fetch or a wrapper that returns secrets directly
  would give the program those powers. `onRequest` can further restrict operations.
- The DOM view supports simple tag, class and ID queries, text, basic layout, a small set of elements and
  events, range inputs and drawing on canvases the program creates. Only program-created nodes can move.
  The host checks membership again on use, including styles, drawing contexts and event delivery. Clearing
  `innerHTML` works. Inserting HTML, arbitrary attributes, custom elements and accessing native events do not.
- Use an empty, dedicated mount. Its contents are readable and replaceable. The bridge does not isolate
  layout, resource use, or effects triggered by the surrounding page's own scripts and styles.
  Use a separate security boundary for sensitive pages.

For **trusted code only**, `pageAccess: "trusted"` restores the previous Web API bridge, including native
prototypes and, for a document, its entire window. Its subtree checks alone cannot confine hostile programs.

## What the option does

| Means to measure time | With `--hide-time` |
| --- | --- |
| `Date.now()`, `new Date()`, `performance.now()`, `Temporal.Now`, time stamps of events | stand still while the program runs |
| `setTimeout`, `setInterval` | fire, and the clocks then show the time the timer was due, not how late it came |
| `setImmediate` | takes a fixed time on the clocks: a millisecond, in a WASI command a sixteenth of one |
| `Atomics.wait` with a time limit | moves the clocks by the limit; only a WASI command really waits, an embedded program goes on at once |
| Output and input, such as `console.log` or `readFileSync` in a WASI command | do not move the clocks: a clock that a quick call moves on is as good as a running one |
| A web page (`document`, `fetch`, `Worker`), whose own clocks run | the program does not compile, or has no page (`--target wasi`) |

js2's programs have one thread, and no memory that anything else writes to meanwhile, with or without the option. So a second
thread that counts cannot serve as a clock. A `SharedArrayBuffer` works, but nothing shares it.

The clocks move on

- when the host calls an exported function: to the host's time, before any code of the program runs;
- when a timer is due: to its deadline.

What follows from that for a program:

- One that only waits for timers, which includes every WASI command, falls behind the real time by as much as it computes, and
  its intervals come later by as much.
- A loop that waits for the clock, `while (Date.now() < end);`, never ends.
- The host still provides the clock, `deps.dateNow` or WASI's `clock_time_get`.

## What it does not do

- **Whoever sees from outside how long the program runs can measure it.** The program repeats a tiny difference until it is
  large enough to see in the time an answer takes. Researchers did so on Cloudflare Workers in 2026, whose clocks stand still
  too: up to 12 bits per second, with a server elsewhere as the clock
  ([report](https://blog.cloudflare.com/revisiting-spectre-attacks-on-workers/)). Cloudflare therefore adds further
  barriers, such as separate processes for conspicuous programs.
- **A host that calls the program often gives it a clock.** Each call of an exported function shows the program a
  new time, and so how long the call before took.
  Pass `dateNow: () => 0` if the program needs no date.
- **What the host passes in can tell the time**, such as a time stamp among the arguments, or the input a WASI command reads.
- **It limits neither computing time nor memory.** An endless loop stays one.
- The compiled module is what is protected. If the code arrives as WebAssembly that somebody else compiled, the option
  says nothing about it: compile the source yourself.
