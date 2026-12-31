// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Public Python protocol for the staged _struct operations. */
export const STRUCT_TYPES = `
import _struct_ops as _ops
__doc__ = "Functions to convert between Python values and C structs represented as Python bytes objects."
_clearcache = _ops.clear

class error(Exception):
    __module__ = "struct"

class Struct:
    def __init__(self, format):
        self._format, self._size = _ops.describe(format)

    @property
    def format(self):
        return self._format

    @property
    def size(self):
        return self._size

    def __repr__(self):
        return f"Struct({self.format!r})"

    def pack(self, *values):
        return _ops.pack(self.format, values)

    def pack_into(self, buffer, offset, *values):
        _ops.pack_into(self.format, buffer, offset, values)

    def unpack(self, buffer):
        return _ops.unpack(self.format, buffer)

    def unpack_from(self, buffer, offset=0):
        return _ops.unpack(self.format, buffer, offset)

    def iter_unpack(self, buffer):
        if not self.size:
            raise error("cannot iteratively unpack with a struct of length 0")
        view = memoryview(buffer)
        if not view.c_contiguous:
            view.release()
            raise BufferError("memoryview: underlying buffer is not C-contiguous")
        if view.nbytes % self.size:
            view.release()
            raise error(f"iterative unpacking requires a buffer of a multiple of {self.size} bytes")
        return _Records(self, view)

class _Records:
    def __init__(self, layout, view):
        self.layout = layout
        self.view = view
        self.offset = 0

    def __iter__(self):
        return self

    def __length_hint__(self):
        if self.view is None:
            return 0
        return (self.view.nbytes - self.offset) // self.layout.size

    def __next__(self):
        if self.view is None:
            raise StopIteration
        if self.offset >= self.view.nbytes:
            self.view.release()
            self.view = None
            raise StopIteration
        result = self.layout.unpack_from(self.view, self.offset)
        self.offset += self.layout.size
        return result

def calcsize(format):
    return _ops.describe(format)[1]

def pack(format, *values):
    return _ops.pack(format, values)

def pack_into(format, buffer, offset, *values):
    _ops.pack_into(format, buffer, offset, values)

def unpack(format, buffer):
    return _ops.unpack(format, buffer)

def unpack_from(format, buffer, offset=0):
    return _ops.unpack(format, buffer, offset)

def iter_unpack(format, buffer):
    return Struct(format).iter_unpack(buffer)
`;
