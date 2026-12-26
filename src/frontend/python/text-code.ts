// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The methods of `str`, written in Python without types (`generic.ts`). A name with `_` in front is no method. `start`
 * and `stop` are None where the program gives none.
 */

/** `is…` of a whole text: every character has the property, and there is one. */
const forAll = ([method, test]: readonly [string, string]): string => `
def ${method}(text) -> bool:
    for place in range(len(text)):
        code = _code_at(text, place)
        if not (${test}):
            return False
    return len(text) > 0
`;

const PROPERTIES: Readonly<Record<string, string>> = {
  isspace: "_is_space(code)",
  isalpha: "_is_alpha(code)",
  isalnum: "_is_alpha(code) or _is_numeric(code)",
  isdecimal: "48 <= code <= 57 or code > 127 and _has_property(code, _decimal())",
  isdigit: "48 <= code <= 57 or code > 127 and _has_property(code, _digit())",
  isnumeric: "_is_numeric(code)",
};

export const TEXTS = `
def _from(start, size) -> int:
    if start is None:
        return 0
    return max(0, start + size) if start < 0 else start

def _to(stop, size) -> int:
    if stop is None:
        return size
    return max(0, stop + size) if stop < 0 else min(stop, size)

def _next(text, part, start, stop) -> int:
    # The first place of part from start on that ends before stop, or -1.
    if start + len(part) > stop:
        return -1
    if stop == len(text):
        return _index_of(text, part, start)
    place = _index_of(_part_of(text, start, stop), part, 0)
    return place + start if place >= 0 else -1

def _last(text, part, start, stop) -> int:
    if start + len(part) > stop:
        return -1
    if start == 0:
        return _last_index_of(text, part, stop - len(part))
    place = _last_index_of(_part_of(text, start, stop), part, stop - start)
    return place + start if place >= 0 else -1

def find(text, part, start=None, stop=None) -> int:
    return _next(text, part, _from(start, len(text)), _to(stop, len(text)))

def rfind(text, part, start=None, stop=None) -> int:
    return _last(text, part, _from(start, len(text)), _to(stop, len(text)))

def _found(place) -> int:
    if place < 0:
        raise ValueError("substring not found")
    return place

def index(text, part, start=None, stop=None) -> int:
    return _found(find(text, part, start, stop))

def rindex(text, part, start=None, stop=None) -> int:
    return _found(rfind(text, part, start, stop))

def count(text, part, start=None, stop=None) -> int:
    first = _from(start, len(text))
    last = _to(stop, len(text))
    if len(part) == 0:
        return max(0, last - first + 1)
    number = 0
    place = _next(text, part, first, last)
    while place >= 0:
        number += 1
        place = _next(text, part, place + len(part), last)
    return number

def startswith(text, prefix, start=None, stop=None) -> bool:
    first = _from(start, len(text))
    last = _to(stop, len(text))
    if isinstance(prefix, tuple):
        for each in prefix:
            if first + len(each) <= last and _starts_with(text, each, first):
                return True
        return False
    return first + len(prefix) <= last and _starts_with(text, prefix, first)

def endswith(text, suffix, start=None, stop=None) -> bool:
    first = _from(start, len(text))
    last = _to(stop, len(text))
    if isinstance(suffix, tuple):
        for each in suffix:
            if first + len(each) <= last and _starts_with(text, each, last - len(each)):
                return True
        return False
    return first + len(suffix) <= last and _starts_with(text, suffix, last - len(suffix))

def removeprefix(text, prefix) -> str:
    return text[len(prefix):] if startswith(text, prefix) else text

def removesuffix(text, suffix) -> str:
    return text[:len(text) - len(suffix)] if endswith(text, suffix) else text

def replace(text, old, new, count=-1) -> str:
    if len(old) == 0:
        return _between(text, new, count)
    result = ""
    start = 0
    place = _next(text, old, 0, len(text)) if count != 0 else -1
    while place >= 0:
        result += _part_of(text, start, place) + new
        start = place + len(old)
        count -= 1
        place = _next(text, old, start, len(text)) if count != 0 else -1
    return result + _part_of(text, start, len(text)) if start > 0 else text

def _between(text, new, count) -> str:
    # new in front of every character and at the end, at most count times.
    result = ""
    for place in range(len(text)):
        if count != 0:
            result += new
            count -= 1
        result += _part_of(text, place, place + 1)
    return result + new if count != 0 else result

def split(text, sep=None, maxsplit=-1) -> list[str]:
    parts: list[str] = []
    size = len(text)
    start = 0
    if sep is None:
        while start < size:
            if _is_space(_code_at(text, start)):
                start += 1
                continue
            stop = start + 1
            while stop < size and (maxsplit == 0 or not _is_space(_code_at(text, stop))):
                stop += 1
            parts.append(_part_of(text, start, stop))
            maxsplit -= 1
            start = stop
        return parts
    _require_separator(sep)
    place = _next(text, sep, 0, size) if maxsplit != 0 else -1
    while place >= 0:
        parts.append(_part_of(text, start, place))
        start = place + len(sep)
        maxsplit -= 1
        place = _next(text, sep, start, size) if maxsplit != 0 else -1
    parts.append(_part_of(text, start, size))
    return parts

def rsplit(text, sep=None, maxsplit=-1) -> list[str]:
    if maxsplit < 0:
        return split(text, sep)
    parts: list[str] = []
    stop = len(text)
    if sep is None:
        while stop > 0:
            if _is_space(_code_at(text, stop - 1)):
                stop -= 1
                continue
            start = stop - 1
            while start > 0 and (maxsplit == 0 or not _is_space(_code_at(text, start - 1))):
                start -= 1
            parts.append(_part_of(text, start, stop))
            maxsplit -= 1
            stop = start
    else:
        _require_separator(sep)
        place = _last(text, sep, 0, stop) if maxsplit != 0 else -1
        while place >= 0:
            parts.append(_part_of(text, place + len(sep), stop))
            stop = place
            maxsplit -= 1
            place = _last(text, sep, 0, stop) if maxsplit != 0 else -1
        parts.append(_part_of(text, 0, stop))
    parts.reverse()
    return parts

def _require_separator(sep) -> None:
    if len(sep) == 0:
        raise ValueError("empty separator")

def partition(text, sep) -> tuple[str, str, str]:
    _require_separator(sep)
    place = _next(text, sep, 0, len(text))
    if place < 0:
        return text, "", ""
    return text[:place], sep, text[place + len(sep):]

def rpartition(text, sep) -> tuple[str, str, str]:
    _require_separator(sep)
    place = _last(text, sep, 0, len(text))
    if place < 0:
        return "", "", text
    return text[:place], sep, text[place + len(sep):]

def _ends_line(code) -> bool:
    return 10 <= code <= 13 or 28 <= code <= 30 or code == 133 or code == 8232 or code == 8233

def splitlines(text, keepends=False) -> list[str]:
    lines: list[str] = []
    size = len(text)
    start = 0
    while start < size:
        stop = start
        while stop < size and not _ends_line(_code_at(text, stop)):
            stop += 1
        end = stop
        if stop < size:
            end += 2 if _code_at(text, stop) == 13 and stop + 1 < size and _code_at(text, stop + 1) == 10 else 1
        lines.append(_part_of(text, start, end if keepends else stop))
        start = end
    return lines

def join(text, items) -> str:
    result = ""
    place = 0
    for each in list(items):
        if not isinstance(each, str):
            raise TypeError(f"sequence item {place}: expected str instance, {_type_name(each)} found")
        result += each if place == 0 else text + each
        place += 1
    return result

def _is_one_of(code, characters) -> bool:
    if characters is None:
        return _is_space(code)
    for place in range(len(characters)):
        if _code_at(characters, place) == code:
            return True
    return False

def lstrip(text, characters=None) -> str:
    start = 0
    while start < len(text) and _is_one_of(_code_at(text, start), characters):
        start += 1
    return _part_of(text, start, len(text))

def rstrip(text, characters=None) -> str:
    stop = len(text)
    while stop > 0 and _is_one_of(_code_at(text, stop - 1), characters):
        stop -= 1
    return _part_of(text, 0, stop)

def strip(text, characters=None) -> str:
    return lstrip(rstrip(text, characters), characters)

def _padding(count, fill) -> str:
    if len(fill) != 1:
        raise TypeError("The fill character must be exactly one character long")
    return _repeated_text(fill, count)

def ljust(text, width, fill=" ") -> str:
    return text + _padding(width - len(text), fill)

def rjust(text, width, fill=" ") -> str:
    return _padding(width - len(text), fill) + text

def center(text, width, fill=" ") -> str:
    free = max(0, width - len(text))
    left = free // 2 + (1 if free % 2 == 1 and width % 2 == 1 else 0)
    return _padding(left, fill) + text + _padding(free - left, fill)

def zfill(text, width) -> str:
    zeros = _repeated_text("0", width - len(text))
    if len(text) > 0 and (text[0] == "-" or text[0] == "+"):
        return text[0] + zeros + text[1:]
    return zeros + text

def expandtabs(text, tabsize=8) -> str:
    result = ""
    column = 0
    for char in text:
        if char == "\\t":
            count = tabsize - column % tabsize if tabsize > 0 else 0
            result += _repeated_text(" ", count)
            column += count
        else:
            result += char
            column = 0 if char == "\\n" or char == "\\r" else column + 1
    return result

def lower(text) -> str:
    return _lower(text)

def upper(text) -> str:
    return _upper(text)

def _is_lower(char) -> bool:
    code = _code_at(char, 0)
    if code < 128:
        return 97 <= code <= 122
    return _lower(char) == char and _upper(char) != char or _has_property(code, _lower_alone())

def _is_upper(char) -> bool:
    code = _code_at(char, 0)
    if code < 128:
        return 65 <= code <= 90
    return _upper(char) == char and _lower(char) != char or _has_property(code, _upper_alone())

def _is_title(char) -> bool:
    return _code_at(char, 0) > 127 and _upper(char) != char and _lower(char) != char

def _is_cased(char) -> bool:
    return _is_lower(char) or _is_upper(char) or _is_title(char)

def _title(char) -> str:
    code = _code_at(char, 0)
    if 4304 <= code <= 4351:
        return char
    if code == 329 or 452 <= code <= 460 or 497 <= code <= 499 or 8064 <= code <= 8191:
        _unsupported("the title case of this letter")
    result = _upper(char)
    return result if len(result) == 1 else result[0] + _lower(result[1:])

def capitalize(text) -> str:
    return _title(text[0]) + _lower(text)[len(_lower(text[0])):] if len(text) > 0 else ""

def title(text) -> str:
    small = _lower(text)
    # Only a few letters have another number of characters when they are small.
    if len(small) != len(text):
        _unsupported("title() of a text with a letter that becomes two")
    result = ""
    is_inside = False
    for place in range(len(text)):
        char = text[place]
        result += small[place] if is_inside else _title(char)
        is_inside = _is_cased(char)
    return result

def swapcase(text) -> str:
    small = _lower(text)
    result = ""
    for place in range(len(text)):
        char = text[place]
        if _is_upper(char):
            result += small[place] if len(small) == len(text) else _lower(char)
        elif _is_lower(char):
            result += _upper(char)
        else:
            result += char
    return result

def isupper(text) -> bool:
    is_cased = False
    for char in text:
        if _is_lower(char) or _is_title(char):
            return False
        is_cased = is_cased or _is_upper(char)
    return is_cased

def islower(text) -> bool:
    is_cased = False
    for char in text:
        if _is_upper(char) or _is_title(char):
            return False
        is_cased = is_cased or _is_lower(char)
    return is_cased

def istitle(text) -> bool:
    is_cased = False
    is_inside = False
    for char in text:
        if _is_lower(char):
            if not is_inside:
                return False
        elif _is_upper(char) or _is_title(char):
            if is_inside:
                return False
            is_inside = True
            is_cased = True
        else:
            is_inside = False
    return is_cased

def isascii(text) -> bool:
    for place in range(len(text)):
        if _code_at(text, place) > 127:
            return False
    return True

def isprintable(text) -> bool:
    for place in range(len(text)):
        if not _has_property(_code_at(text, place), _printable()):
            return False
    return True

def _is_alpha(code) -> bool:
    if code < 128:
        return 65 <= code <= 90 or 97 <= code <= 122
    return _has_property(code, _alpha())

def _is_numeric(code) -> bool:
    if code < 128:
        return 48 <= code <= 57
    return _has_property(code, _numeric())
${Object.entries(PROPERTIES).map(forAll).join("")}`;
