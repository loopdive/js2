// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { refuse } from "../../diagnostics.js";
import type { Node } from "../../syntax.js";
import { raise } from "../errors.js";
import { Cells, Instance, type Arguments, type Builtin } from "../values.js";

// CPython 3.14.6, Modules/posixmodule.c: stat_result_fields on wasm32-wasi.
// The last three tuple entries are unnamed. Their public names refer to
// separate timestamps that can carry fractional seconds.
const fields = "mode ino dev nlink uid gid size atime mtime ctime".split(" ");
const extra = [...fields.slice(7), "atime_ns", "mtime_ns", "ctime_ns", "blksize", "blocks", "rdev"];

const names = [...fields.slice(0, 7), ...extra].map((name) => "st_" + name);
const namedOnly = names.slice(7);

/** Keep the nine named fields outside the tuple's iteration and equality. */
export function statTuple({ values: [type, items, rest] }: Arguments, at: Node) {
  if (
    type?.kind !== "class" ||
    items?.kind !== "tuple" ||
    items.items.length !== 10 ||
    rest?.kind !== "tuple" ||
    rest.items.length !== extra.length
  )
    return refuse("invalid stat_result layout", at);
  const result = new Instance(type, items);
  result.slotValues = new Cells();
  for (const [i, name] of namedOnly.entries()) result.slotValues.set(name, rest.items[i]!);
  return result;
}

/** Install read-only field accessors once, just as a struct sequence type does. */
export function statFields({ values: [type] }: Arguments, at: Node) {
  if (type?.kind !== "class") return refuse("expected a stat_result type", at);
  names.forEach((name, i) => {
    const call: Builtin["call"] = ({ values: [self] }, site) => {
      if (self?.kind !== "instance" || self.type !== type)
        return raise("TypeError", "expected an os.stat_result", site);
      const value = i < 7 ? self.tupleValue?.items[i] : self.slotValues?.get(name);
      return value ?? raise("AttributeError", name, site);
    };
    type.cells.set(name, { kind: "descriptor", role: "property", callee: { kind: "builtin", name, call } });
  });
  return type;
}

export const STAT_RESULT = `
from _staged import stat_fields as _stat_fields, stat_tuple as _stat_tuple
_stat_names=${JSON.stringify(names)}
_stat_extra=_stat_names[7:]
_stat_missing=object()
_stat_dict=dict
@_stat_fields
class stat_result(tuple):
    __slots__=()
    __module__="os"
    n_fields=19
    n_sequence_fields=10
    n_unnamed_fields=3
    def __init_subclass__(cls):
        raise TypeError("type 'os.stat_result' is not an acceptable base type")
    def __new__(cls, sequence, dict=_stat_missing):
        try: source=iter(sequence)
        except TypeError: raise TypeError("constructor requires a sequence")
        values=tuple(source)
        if dict is not _stat_missing and not isinstance(dict,_stat_dict):
            raise TypeError("os.stat_result() takes a dict as second arg, if any")
        n=len(values)
        if n<10 or n>19:
            limit="least 10" if n<10 else "most 19"
            raise TypeError(f"os.stat_result() takes an at {limit}-sequence ({n}-sequence given)")
        rest=list(values[10:])
        if dict is not _stat_missing and dict:
            names=_stat_extra[n-10:]
            for key in dict:
                if key not in names:
                    raise TypeError("os.stat_result() got duplicate or unexpected field name(s)")
            rest.extend(dict.get(key) for key in names)
        else:
            rest.extend([None]*(19-n))
        for i in range(3):
            if rest[i] is None: rest[i]=values[i+7]
        return _stat_tuple(cls,values[:10],tuple(rest))
    def __repr__(self):
        return "os.stat_result(${fields.map((name) => "st_" + name + "=%r").join(", ")})" % tuple(self)
    def __reduce__(self):
        return type(self),(tuple(self),{name:getattr(self,name) for name in _stat_extra})
    def __setattr__(self,name,value):
        if name in _stat_names: raise AttributeError("readonly attribute")
        raise AttributeError(f"'os.stat_result' object has no attribute '{name}' and no __dict__ for setting new attributes")
    def __delattr__(self,name):
        if name in _stat_names: raise AttributeError("readonly attribute")
        raise AttributeError(f"'os.stat_result' object has no attribute '{name}'")

# WASI reports the effective group on writable inodes and zero on sources.
def _stat(mode,size,ino,dev,links=1,micros=0,gid=1000):
    seconds=micros//1000000
    stamp=micros/1000000
    ns=micros*1000
    return _stat_tuple(stat_result,(mode,ino,dev,links,0,gid,size,seconds,seconds,seconds),
                       (stamp,stamp,stamp,ns,ns,ns,0,0,0))
`;
