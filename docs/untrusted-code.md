# Running code you do not trust

A WebAssembly program reaches only what its host gives it: no files, no network, no memory but its own. That stops
ordinary attacks. It does not stop Spectre: a processor that guesses ahead may touch memory the program must not read,
and the program can find out what was touched by measuring how long its own accesses take.

`--hide-time` (`compile(source, { hideTime: true })`) takes away the program's means to measure that. **It makes such
attacks harder. It does not prevent them.** If secrets such as keys or other customers' data are at stake, run the program in
a process of its own that does not hold them.

## What the option does

| Means to measure time | With `--hide-time` |
| --- | --- |
| `Date.now()`, `new Date()`, `performance.now()`, `Temporal.Now`, time stamps of events | stand still while the program runs |
| `setTimeout`, `setInterval` | fire, and the clocks then show the time the timer was due, not how late it came |
| `setImmediate` | takes a fixed time on the clocks: a millisecond, in a WASI command a sixteenth of one |
| `Atomics.wait` with a time limit | moves the clocks by the limit; only a WASI command really waits, an embedded program goes on at once |
| Output and input, such as `console.log` or `readFileSync` in a WASI command | do not move the clocks: a clock that a quick call moves on is as good as a running one |
| A web page (`document`, `fetch`, `Worker`), whose own clocks run | the program does not compile, or has no page (`--target wasi`) |
| The older compiler (`--no-ir`), whose clocks run | refused |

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
