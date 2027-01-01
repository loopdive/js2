// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python objects for the native _sre operations. The public API, caches and parser live in Lib/re. */
export const SRE = `
import _staged

MAGIC = 20230612
CODESIZE = 4
MAXREPEAT = 2147483647
MAXGROUPS = 268435455
unicode_iscased = _staged.sre_iscased
unicode_tolower = _staged.sre_lower

def ascii_iscased(n):
    return 65 <= n <= 90 or 97 <= n <= 122

def ascii_tolower(n):
    return n + 32 if 65 <= n <= 90 else n

class _Immutable:
    def __copy__(self):
        return self

    def __deepcopy__(self, memo):
        return self

class Match(_Immutable):
    __module__ = "re"

    def __init__(self, pattern, string, pos, endpos, result):
        self.re = pattern
        self.string = string
        self.pos = pos
        self.endpos = endpos
        self.lastindex, self.regs = result
        self.lastgroup = None if self.lastindex is None else pattern._names[self.lastindex]

    def __repr__(self):
        return f"<re.Match object; span={self.span()}, match={self[0]!r}>"

    def span(self, group=0, /):
        if hasattr(group, "__index__"):
            group = group.__index__()
        if not isinstance(group, int):
            group = self.re.groupindex.get(group, -1)
        if not 0 <= group <= self.re.groups:
            raise IndexError("no such group")
        return self.regs[group]

    def start(self, group=0, /):
        return self.span(group)[0]

    def end(self, group=0, /):
        return self.span(group)[1]

    def _value(self, group, default):
        a, b = self.span(group)
        if a < 0:
            return default
        part = _staged.sre_text(self.string)[a:b]
        return part if isinstance(part, str) else bytes(part)

    def __getitem__(self, group):
        return self._value(group, None)

    def group(self, *groups):
        if not groups:
            return self[0]
        if len(groups) == 1:
            return self[groups[0]]
        return tuple(self[i] for i in groups)

    def groups(self, default=None):
        return tuple(self._value(i, default) for i in range(1, len(self.regs)))

    def groupdict(self, default=None):
        return {key: self._value(i, default) for key, i in self.re.groupindex.items()}

    def expand(self, template):
        import re
        return re._compile_template(self.re, template)(self)

class Pattern(_Immutable):
    __module__ = "re"

    def __init__(self, pattern, flags, code, groups, groupindex, indexgroup):
        self.pattern = pattern
        self.flags = flags
        self.groups = groups
        from types import MappingProxyType
        self._index = MappingProxyType(groupindex) if groupindex else None
        self._names = indexgroup
        self._code = tuple(code)
        _staged.sre_execute(self._code, groups, None)

    @property
    def groupindex(self):
        return self._index if self._index is not None else {}

    def __repr__(self):
        flags = self.flags
        if isinstance(self.pattern, str):
            flags &= ~32
        names = []
        for bit, name in ((2, "IGNORECASE"), (4, "LOCALE"), (8, "MULTILINE"), (16, "DOTALL"), (32, "UNICODE"), (64, "VERBOSE"), (128, "DEBUG"), (256, "ASCII")):
            if flags & bit:
                names.append("re." + name)
                flags ^= bit
        if flags:
            names.append(hex(flags))
        suffix = ", " + "|".join(names) if names else ""
        return "re.compile(" + repr(self.pattern)[:200] + suffix + ")"

    def _text(self, string):
        string = _staged.sre_text(string)
        if isinstance(string, str):
            if isinstance(self.pattern, bytes):
                raise TypeError("cannot use a bytes pattern on a string-like object")
            text = string
        else:
            if not isinstance(string, (bytes, bytearray, memoryview)):
                raise TypeError(f"expected string or bytes-like object, got '{type(string).__name__}'")
            if isinstance(self.pattern, str):
                raise TypeError("cannot use a string pattern on a bytes-like object")
            text = bytes(string)
        return text

    def _search(self, string, pos, endpos, mode, advance=0, begin=None):
        text = self._text(string)
        pos = max(0, min(len(text), pos))
        endpos = max(0, min(len(text), endpos))
        result = _staged.sre_execute(self._code, self.groups, text, pos, endpos, mode, advance)
        if result is not None:
            return Match(self, string, pos if begin is None else begin, endpos, result)

    def search(self, string, pos=0, endpos=2147483647):
        return self._search(string, pos, endpos, 0)

    def match(self, string, pos=0, endpos=2147483647):
        return self._search(string, pos, endpos, 1)

    def fullmatch(self, string, pos=0, endpos=2147483647):
        return self._search(string, pos, endpos, 2)

    def scanner(self, string, pos=0, endpos=2147483647):
        return _Scanner(self, string, pos, endpos)

    def finditer(self, string, pos=0, endpos=2147483647):
        return self.scanner(string, pos, endpos)._matches()

    def findall(self, string, pos=0, endpos=2147483647):
        empty = "" if isinstance(string, str) else b""
        items = []
        for m in self.finditer(string, pos, endpos):
            if not self.groups:
                items.append(m[0])
            elif self.groups == 1:
                items.append(m._value(1, empty))
            else:
                items.append(m.groups(empty))
        return items

    def split(self, string, maxsplit=0):
        return self._parts(string, maxsplit, None, True)[0]

    def sub(self, repl, string, count=0):
        return self.subn(repl, string, count)[0]

    def subn(self, repl, string, count=0):
        if not callable(repl):
            repl = _staged.sre_text(repl)
            if isinstance(repl, (bytearray, memoryview)):
                repl = bytes(repl)
            import re
            repl = re._compile_template(self, repl)
        parts, n = self._parts(string, count, repl, False)
        empty = "" if isinstance(string, str) else b""
        return empty.join(parts), n

    def _parts(self, string, limit, repl, split):
        scan = self.scanner(string)
        parts = []
        last = n = 0
        while not limit or n < limit:
            m = scan.search()
            if m is None:
                break
            parts.append(scan._text[last:m.start()])
            if split:
                parts.extend(m.groups())
            else:
                part = repl(m)
                if part is not None:
                    parts.append(part)
            last = m.end()
            n += 1
        parts.append(scan._text[last:])
        return parts, n

class _Scanner:
    def __init__(self, pattern, string, pos, endpos):
        self.pattern = pattern
        self._text = pattern._text(string)
        self._string = string
        self._buffer = memoryview(string) if isinstance(string, bytearray) else None
        self._begin = self._pos = max(0, min(len(self._text), pos))
        self._end = max(0, min(len(self._text), endpos))
        self._advance = 0

    def _next(self, mode):
        if self._pos is None:
            return None
        m = self.pattern._search(self._string, self._pos, self._end, mode, self._advance, self._begin)
        if m is None:
            self._pos = None
        else:
            self._pos = m.end()
            self._advance = int(m.start() == self._pos)
        return m

    def search(self):
        return self._next(0)

    def match(self):
        return self._next(1)

    def _matches(self):
        while True:
            m = self.search()
            if m is None:
                break
            yield m

def template(pattern, parts, /):
    def expand(match):
        empty = "" if isinstance(match.string, str) else b""
        return empty.join(match._value(p, empty) if isinstance(p, int) else p for p in parts)
    return expand

def compile(pattern, flags, code, groups, groupindex, indexgroup):
    return Pattern(pattern, flags, code, groups, groupindex, indexgroup)
`;
