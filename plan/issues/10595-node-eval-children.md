---
id: 10595
title: "Link CommonJS eval children with their own package map and working directory"
status: in-progress
assignee: ttraenkler/codex
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: medium
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
layer-budget-allow-middle:
  count: 25
  reason: "2027-01-01: Node requires host metadata, JSON import attributes and evaluation ordering. Sharing the existing import lowering keeps these checks local and preserves ordinary ECMAScript imports."
sprint: current
related: [10591, 10593]
---

# Link CommonJS eval children with their own package map and working directory

## Implementation Plan

- Compile declared CommonJS eval sources through the project loader from a
  virtual entry in the child directory. Use the existing package map worker.
- Register the resulting commands by guest working directory and exact
  Node arguments through the source. Keep the executable, command flags
  and guest environment away from the host launcher.
- Compare real synchronous child launches with Node on both backends.
  Check changed source, flags, directory, unregistered requests and
  ordinary script launches separately.

## Result

A parent started a compiled child with an explicit directory, package map
and trailing argument. Each WASI backend matched Node 24.24.0 on the
printed process fields, resolved package and child status after translating
the executable and project paths. The ten command port tests passed.
Guest-created maps and full Node eval semantics remain open. The parent
package map test is a separate measurement.

## Explicit ES module eval

The same command registration also accepts `--input-type=module`. Both
forms use a virtual entry and the existing project and package resolver.
The ES entry has Node's guest URL, filename and main flag. The IR and
the analysis of computed `createRequire` arguments now use the same path
and URL rules. A regular dependency keeps its own location.

For mapped ES imports, the build worker asks Node for import conditions.
A rejected static import reachable from the entry fails before any module
body runs. The guest reports the linker code and message, without a host
stack. CommonJS lookups still resolve on demand. A command must be
registered with its exact source, options and directory. This does not
cover syntax detection, all implicit eval globals or `import.meta.resolve`.

The focused tests compare the same metadata and CommonJS parent filename
with Node 24.24.0 on standalone and linear WASI. For the unmodified Node
package-map tests the harness registers the observed commands in advance.
It compares the binary sent to each child with the compiled image and checks
the launch order, exit codes, stdout and diagnostic codes. Missing maps
retain the underlying filesystem error, with the temporary path translated
back to the guest path.

## Automatic eval syntax detection

The command builder first parses an untyped eval as a script. Only an
explicit module, an explicit typed input or a syntax rejection needs the
isolated Node syntax checker. It constructs VM scripts and modules without
linking or running them. Node's own type stripper handles erasable TypeScript.
The original arguments, including the unmodified source, still select the
registered Wasm command. Explicit input types take precedence over detection.
The launch record distinguishes an automatically detected module job from
an explicit main module.

A CommonJS eval uses the existing module loader. Its top-level receiver
is the global object, its lexical declarations can shadow wrapper names
and its parent record stays outside require.cache. The graph links known
calls through the global require property and keeps the property read at
runtime. This preserves replacements by the program.

The comparison uses Node 24.24.0. It covers the first three eval commands
from the upstream syntax detection test, plus independent cases for typed
inputs, top-level await, global bindings and invalid syntax. It does not
run the entire upstream test file. General runtime code generation, all
implicit builtin bindings and unresolved dynamic imports remain open.

## Deferred import failures

Track the case where a valid script declares a function containing an
unresolvable dynamic import. Node only rejects the promise when the call
runs. Compare both execution and non-execution on standalone and linear,
including relative paths, directories, repeated calls, typed attributes
and the distinction between static and dynamic loading. Preserve existing
guest loader registrations and compiler refusals for unknown targets.

### Implementation

The Node WASI graph resolves literal relative URLs from the declaring
file. It retains separate edges for an import and a require of the same
file. Both reach the same CommonJS and JSON records. ES modules still
use the IR module evaluator. The loader distinguishes optional evaluation
from static startup and preserves lazy targets when declaration elision
removes the last import call. A Node command schedules the lookup and
the linked graph's evaluation as separate jobs.

A proven missing path or directory rejects at the call site. The error
uses guest paths and a URL, and the CommonJS lookup can suggest a filename.
The existing package error formatter is shared with import errors.
JavaScript and JSON check explicit import types before execution.
The original runtime guest loader still owns commands that register
file copies.

These checks do not establish timing parity for every chain of promise
jobs. New runtime sources, all computed URLs, all attribute diagnostics,
query-specific module instances and links through symlinks remain open.
The path probe deliberately leaves ambiguous cases for the compiler.

### Computed local imports

Use the bounded CommonJS request analysis for dynamic imports in Node
commands. Check both targets against Node for path builders, file URLs,
lazy execution, cache identity, option getters and rejected lookups.
Keep the original arguments in their lexical scope and dispatch only
when every candidate can be linked.

### Implementation and evidence

The loader reads helpers without preparing their imports recursively.
It shares the finite request analysis and the runtime guard with
CommonJS. A separate path probe handles exact relative paths, absolute
guest paths and local file URLs. A computed call evaluates its original
arguments once. A branch then invokes the same deferred import or error
helper as the corresponding literal call. Static imports are unchanged.

The focused suite compares require.resolve, JSON identity, conditional
choices, exported path builders, attribute getters and URL objects
against Node 24.24.0 on standalone and linear. It also checks that a
mixed set with an unknown choice is left alone. A separate negative
probe replaced an exported path builder with one returning a previously
unlinked name. Both commands reported the unsupported computed import
and exited with status 1. Node could load that new target. This remains
a compatibility gap.

A 17-file CommonJS chain produced the same program as before this change.
Over 60 alternating pairs of 25 resolutions, the median paired CPU time
ratio was 0.996. This measures project resolution only.

### Reassigned path builders

Collect possible exports and caller-side replacements without running
them during graph construction. Share the result across require,
require.resolve and import. Check aliases, missing targets and module
identity against Node, and keep an explicit stop for a runtime name
outside the known set.

### Implementation and evidence

The graph caches each parsed CommonJS helper for one build. A shared
index records writes to module exports and to attributes of the required
object. It follows const aliases, destructured names, literal properties,
Object.assign and data descriptors in Object.defineProperty. Module
identity distinguishes two spellings of the same file from writes to
an unrelated object. The analysis considers early returns inside control
flow, skips nested functions and resolves parameter names by lexical
scope. The existing dispatch still evaluates the actual call once.

All 40 selected replacement and alias commands matched Node 24.24.0 on
standalone and linear, including the nine previously failing commands.
The earlier negative example with a literal replacement now loads its
target and catches the module's own error as Node does. A replacement
whose return value is opaque to the compiler still needs the explicit
runtime guard. The cache suite checks both cases separately. This does
not discover arbitrary new source code or mutations in unrelated files.

### Data-driven module requests

Discover finite sets of module names stored in JSON and local lookup
tables. Keep the original calls, field access and choice of runtime key
in the command. Do not execute user code during linking. Verify both
targets against Node for replaced functions, imported JSON, command-line
keys, malformed input, cache identity and unselected modules.

### Results for data-driven requests

The resolver now follows literal tables, JSON.parse with a known input
and imports of JSON within the guest project. It shares the discovery
logic across require, require.resolve and import(). The graph reuses
helper and JSON lookups within a build. Runtime changes to require.cache
still go through the loader. A missing key or non-string primitive passed
to a CommonJS API produces the corresponding Node argument error.

Across 47 selected commands and 49 inputs, stdout and exit status matched
Node 24.24.0 on both standalone and linear. Two commands each selected
different modules with argv values 0 and 1 using the same compiled bytes
per target. The previously rejected replacement using JSON.parse with a
literal string now works. Names that cannot be bounded at build time,
including opaque replacements made at runtime, remain unsupported.
Discovery limits table expansion to 64 candidates.
