# ADR-0017: Linear-backend bump/arena allocator; one fixed GC strategy, not a pluggable one

Status: Accepted. `allocator: "arena-reset"` left with the older compiler (#8896); the
IR path frees at the end of a call by itself.

## Context

The linear-memory backend (`src/codegen-linear/`, the alternative to the
WasmGC backend per [ADR-0003](./0003-wasmgc.md) and the codegen-axes split)
owns its own allocation — there is no host GC underneath it. We had to decide
both *which* allocation strategy it uses and whether to leave that strategy
**pluggable**.

The field consensus for AOT source→Wasm compilers, captured as recommendation
**R10** in `docs/architecture/compiler-design-lessons.md`, is twofold:

1. **Do not build a pluggable / interchangeable GC.** Supporting tracing and
   reference-counting as swappable strategies is documented as *not viable* —
   reference counting cannot collect cycles, so a real system bolts tracing on
   anyway and ends up maintaining both. The GC subsystem is the
   most-redesigned part of every compiler in this space; over-abstracting it
   is a known trap.
2. **A bump/arena "allocate-and-never-free" mode is a near-free win for
   short-lived programs.** Most conformance- and CLI-style WASI programs
   allocate and then exit; for them a tracing collector is pure overhead and
   code size.

## Decision

- The linear backend's allocator is a **bump/arena**: `__malloc` advances a
  single `__heap_ptr` global (8-byte aligned) and **frees nothing**.
  Reclamation happens implicitly when the Wasm instance is dropped — the
  allocate-and-exit model. This remains the **default** mode (#1856).
- `__malloc` **grows linear memory on demand** (`memory.grow`) when a request
  would exceed the current pages, so the arena is usable for non-trivial
  programs rather than silently overflowing the initial 64 KiB page.
- An opt-in `allocator: "arena-reset"` (`--allocator arena-reset`) adds
  `__arena_reset()` (O(1) rewind of the whole arena) and `__arena_used()` for
  embedders that reuse one instance across many short-lived tasks. It also
  reclaims automatically at eligible host-call boundaries: when every export
  has primitive parameters/results and every module global is primitive, a
  wrapper rewinds immediately before entering each exported function. Internal
  calls target the unwrapped function and never rewind a live caller's arena.
- Eligibility is deliberately module-wide. Any aggregate export boundary or
  heap-backed module global disables automatic rewinds for all exports, keeping
  returned or escaped pointers live. The explicit management exports remain
  available for embedders that can establish those lifetimes themselves.
- We **do not** ship a pluggable GC abstraction. If reclamation within a
  single long-lived run is ever genuinely needed, we will commit to **one**
  fixed strategy (tracing, or RC-with-a-cycle-collector) — chosen and recorded
  then, not abstracted now. **This need is deferred**: no current standalone /
  WASI workload requires intra-run reclamation, and the WasmGC backend already
  covers long-lived, cyclic-graph workloads by delegating to the host GC.

## Consequences

- Smallest-binary, fastest path for standalone/WASI programs; the bump
  runtime is ~135 bytes and adds no per-allocation metadata. The reset runtime
  and one small wrapper per eligible export are emitted only when requested.
- Automatic reset preserves a completed call's arena until the next eligible
  host call begins. It does not reclaim within one call; workloads that exhaust
  memory inside a single invocation still need an algorithmic fix or a future
  fixed collection strategy.
- No cycle-collection or fragmentation handling on the linear backend — by
  design. Workloads that need that target the WasmGC backend instead.
- The "one fixed strategy, decided later" stance keeps the door open without
  paying the abstraction tax up front. Revisit only when a concrete workload
  demonstrates the need.

## Amendment 2026-12-22 (#8513): the linear backend under the IR gives back per call

The backend in `src/backend/linear/` uses the same allocator and the same model: no single block is freed. It gives the
memory of a call from the host back when the call ends, without an option and for each call on its own:

- Blocks lie in the order of their allocation, so one comparison tells whether an object is older than the call.
- A write of a newer reference into an older object, a global or a result that refers to something new, and an exception that
  leaves the call keep its memory. Nothing else does.
- The memory given back is cleared, because the allocator hands out zeros.

So modules with globals and results that are references are not excluded, as they are for `arena-reset`.

## Amendment 2026-12-23 (#8531): and per pass of a loop

While a call still runs, a loop of the program gives back what its passes allocated, by the same comparison. It looks each
time it has allocated 16 KB, and it also keeps the memory when a variable that is read again refers to something new. Regions
lie inside each other; the call from the host is the outermost. Freeing a single object stays deferred.

## Amendment 2026-12-25 (#9183): a loop that builds something stops looking

A loop whose memory had to stay closes its region and opens the next one only after twice as many bytes as before, 16 KB at
first and 256 MB at most. Bytes count from one run of the loop to the next. A region that gives something back brings the
wait down to 16 KB again. (#9466) A collection halves the wait: where it comes first each time, no region would ever show that
the loop has stopped building.

## Amendment 2026-12-25 (#9441): one collector, only for programs that keep objects

The need deferred above has come: a server that keeps one object per request ran out of memory. The strategy is one
tracing collector, not reference counts, and it is not pluggable.

- It copies what is in use, and only between two calls from the host. No function is active then, so compiled code neither
  counts references nor describes its variables, and pays nothing.
- A module whose calls provably keep no object, and one that hands references to its host, gets none. Values that cross as
  numbers are no references. Nothing is collected while a call waits for the page, which may call the program.
- Regions stay the first choice: they free memory at a known place and need no search.

## Amendment 2026-12-25 (#9466): the collector also runs in loops

A loop that runs for the whole life of a program never gets to the end of a call. The collector therefore also runs before
a pass of a loop, for what the loop has allocated since it began to run. The functions that called this one got their
values before that, so their variables need no description. An inner loop leaves the work to one around it unless it
allocated at least half of the heap. This place also exists in modules whose host holds references: those objects are
older, and stay where they are. So a module whose calls keep no object, or whose host holds references, also has the
collector when one of its loops allocates.

## Amendment 2026-12-27 (#10017): and where a recursive function ends

Recursion can allocate as much as a loop, and without a loop around it nothing was freed before the outermost call ended.
The collector therefore also runs where a function ends that leads back to itself by calls that name their function, for
what it has allocated since it began. Only its results, globals and older objects can refer to that. It collects when it
has allocated 1 MB, and four times as much as the work costs: to read what is older, and to copy twice what the last such
function kept. The functions that have ended since the last collection must have allocated as much as the work, too: on the
way up of a chain of calls nobody needs the memory. Recursion through function values is not covered, because such a call may reach every function.

## Amendment 2026-12-27 (#10157): and where a function ends that may have built much

What a function had built stayed until the host's next call when the function ran outside a loop. So the collector also
runs where a function ends that has an allocating loop, and where one ends that gets an object from such a function. It
collects when the function has allocated 32 MB and when what is new is at least half of the work. What the last such
collection kept counts as new, too, but at fewer and fewer ends, so that data in use is not copied at each. The threshold is higher
than the one in a recursion, because such a function may have built what the program goes on using, and then the copy is in
vain. `memory-at-end.ts` decides which functions look.

## Amendment 2026-12-27 (#10191): much memory moves in place

Copies need as much room again as what is in use, so above 2 GB nothing could be freed. More than 256 MB now move without
copies: a bitmap behind the heap marks what is in use, a table says how much of that lies before each place, and the objects
move down in the order of their addresses. That goes twice over all references, and takes a 43rd of the memory instead of
as much again.
