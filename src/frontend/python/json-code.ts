// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How deep lists and dictionaries can stand in each other, which is less than what an engine's stack holds. */
const DEPTH = 1000;

/**
 * Python's module `json`, written anew without types (`generic.ts`): CPython's has closures and regular expressions.
 * `dumps` is one function for each type of value, `loads` returns an `Any`. The messages are those of CPython 3.13.
 */
export const JSON_MODULE = `
def dumps(obj, *, ensure_ascii=True, check_circular=True, allow_nan=True, indent=None, separators=None, sort_keys=None) -> str:
    line = "" if indent is None else "\\n"
    if indent is None:
        step = ""
    elif isinstance(indent, str):
        step = indent
    else:
        step = " " * indent
    if separators is None:
        between = ", " if indent is None else ","
        colon = ": "
    else:
        between, colon = separators
    return _write(obj, line, (step, between, colon, ensure_ascii, allow_nan), sort_keys, 0)

def _write(obj, line, style, sort_keys, depth) -> str:
    if depth > ${DEPTH}:
        _unsupported("a value for json that is more than ${DEPTH} levels deep or contains itself")
    if obj is None:
        return "null"
    return _write_value(obj, line, style, sort_keys, depth)

def _write_value(obj, line, style, sort_keys, depth) -> str:
    if isinstance(obj, str):
        return _quoted(obj, style[3])
    if isinstance(obj, bool):
        return "true" if obj else "false"
    if isinstance(obj, int):
        return str(_plain(obj))
    if isinstance(obj, float):
        return _float(obj, style[4])
    if isinstance(obj, (list, tuple)):
        return _write_list(obj, line, style, sort_keys, depth)
    if isinstance(obj, dict):
        return _write_dict(obj, line, style, sort_keys, depth)
    raise TypeError("Object of type " + _type_name(obj) + " is not JSON serializable")

def _write_list(items, line, style, sort_keys, depth) -> str:
    if len(items) == 0:
        return "[]"
    inside = line + style[0]
    text = "["
    is_first = True
    for each in items:
        text += (inside if is_first else style[1] + inside) + _write(each, inside, style, sort_keys, depth + 1)
        is_first = False
    return text + line + "]"

def _write_dict(entries, line, style, sort_keys, depth) -> str:
    if len(entries) == 0:
        return "{}"
    inside = line + style[0]
    text = "{"
    is_first = True
    for key in _keys_in_order(entries, sort_keys):
        text += (inside if is_first else style[1] + inside) + _key(key, style) + style[2]
        text += _write(entries[key], inside, style, sort_keys, depth + 1)
        is_first = False
    return text + line + "}"

def _keys_in_order(entries, sort_keys):
    keys = list(entries)
    if sort_keys is not None:
        if sort_keys:
            return sorted(keys)
    return keys

def _key(key, style) -> str:
    if isinstance(key, str):
        return _quoted(key, style[3])
    if isinstance(key, bool):
        return '"true"' if key else '"false"'
    if isinstance(key, int):
        return '"' + str(_plain(key)) + '"'
    if isinstance(key, float):
        return '"' + _float(key, style[4]) + '"'
    raise TypeError("keys must be str, int, float, bool or None, not " + _type_name(key))

def _float(number, allow_nan) -> str:
    if number == number and abs(number) <= 1.7976931348623157e308:
        return repr(number)
    if not allow_nan:
        raise ValueError("Out of range float values are not JSON compliant: " + repr(number))
    if number != number:
        return "NaN"
    return "Infinity" if number > 0 else "-Infinity"

def _quoted(text, ensure_ascii) -> str:
    result = '"'
    start = 0
    for place in range(len(text)):
        code = _code_at(text, place)
        if 32 <= code < 127 and code != 34 and code != 92 or code > 126 and not ensure_ascii:
            continue
        # What needs no change comes in one piece.
        result += _part_of(text, start, place) + _escaped(code)
        start = place + 1
    return result + _part_of(text, start, len(text)) + '"'

def _escaped(code) -> str:
    if code == 34:
        return '\\\\"'
    if code == 92:
        return "\\\\\\\\"
    if code == 10:
        return "\\\\n"
    if code == 13:
        return "\\\\r"
    if code == 9:
        return "\\\\t"
    if code == 12:
        return "\\\\f"
    if code == 8:
        return "\\\\b"
    return "\\\\u" + _hex(code // 4096) + _hex(code // 256 % 16) + _hex(code // 16 % 16) + _hex(code % 16)

# Behind what has been read, the first element of the list at says where the text goes on.
def loads(s) -> Any:
    if not isinstance(s, str):
        raise TypeError("the JSON object must be str, bytes or bytearray, not " + _type_name(s))
    if _is_at(s, 0, 65279):
        _fail("Unexpected UTF-8 BOM (decode using utf-8-sig)", s, 0)
    at = [0]
    _skip(s, at)
    value = _read(s, at, 0)
    _skip(s, at)
    if at[0] != len(s):
        _fail("Extra data", s, at[0])
    return value

def _fail(message, text, place) -> None:
    line = 1
    column = place + 1
    for before in range(place):
        if _code_at(text, before) == 10:
            line += 1
            column = place - before
    raise JSONDecodeError(f"{message}: line {line} column {column} (char {place})")

def _is_at(text, place, code) -> bool:
    return place < len(text) and _code_at(text, place) == code

def _skip(text, at) -> None:
    place = at[0]
    size = len(text)
    while place < size:
        code = _code_at(text, place)
        if code != 32 and code != 10 and code != 13 and code != 9:
            break
        place += 1
    at[0] = place

def _read(text, at, depth) -> Any:
    if depth > ${DEPTH}:
        _unsupported("JSON that is more than ${DEPTH} levels deep")
    place = at[0]
    code = _code_at(text, place) if place < len(text) else 0
    if code == 34:
        return _read_text(text, at)
    if code == 123:
        return _read_dict(text, at, depth)
    if code == 91:
        return _read_list(text, at, depth)
    if code == 45 or 48 <= code <= 57:
        return _read_number(text, at)
    if _take(text, at, "null"):
        return None
    if _take(text, at, "true"):
        return True
    if _take(text, at, "false"):
        return False
    if _take(text, at, "NaN"):
        return float("nan")
    if _take(text, at, "Infinity"):
        return float("inf")
    _fail("Expecting value", text, place)
    return None

def _take(text, at, word) -> bool:
    start = at[0]
    size = len(word)
    if start + size > len(text):
        return False
    for place in range(size):
        if _code_at(text, start + place) != _code_at(word, place):
            return False
    at[0] = start + size
    return True

def _behind_digits(text, place) -> int:
    size = len(text)
    while place < size and 48 <= _code_at(text, place) <= 57:
        place += 1
    return place

def _read_number(text, at) -> Any:
    start = at[0]
    if _take(text, at, "-Infinity"):
        return float("-inf")
    first = start + 1 if _is_at(text, start, 45) else start
    place = first + 1 if _is_at(text, first, 48) else _behind_digits(text, first)
    if place == first:
        _fail("Expecting value", text, start)
    whole = place
    if _is_at(text, place, 46):
        stop = _behind_digits(text, place + 1)
        if stop > place + 1:
            place = stop
    if _is_at(text, place, 101) or _is_at(text, place, 69):
        digits = place + 2 if _is_at(text, place + 1, 43) or _is_at(text, place + 1, 45) else place + 1
        stop = _behind_digits(text, digits)
        if stop > digits:
            place = stop
    at[0] = place
    number = _part_of(text, start, place)
    if place == whole:
        return int(number)
    return float(number)

def _read_text(text, at) -> str:
    begin = at[0]
    start = begin + 1
    place = start
    size = len(text)
    result = ""
    while place < size:
        code = _code_at(text, place)
        if code == 34:
            at[0] = place + 1
            return result + _part_of(text, start, place)
        if code < 32:
            _fail("Invalid control character at", text, place)
        if code != 92:
            place += 1
            continue
        result += _part_of(text, start, place)
        if place + 1 >= size:
            break
        code = _code_at(text, place + 1)
        if code == 117:
            result += chr(_read_code(text, place + 2))
            place += 6
        else:
            result += _meant(text, place, code)
            place += 2
        start = place
    _fail("Unterminated string starting at", text, begin)
    return ""

def _read_code(text, start) -> int:
    code = 0
    for place in range(start, start + 4):
        digit = _digit(_code_at(text, place)) if place < len(text) else -1
        if digit < 0:
            _fail("Invalid \\\\uXXXX escape", text, start - 1)
        code = code * 16 + digit
    return code

def _digit(code) -> int:
    if 48 <= code <= 57:
        return code - 48
    if 97 <= code <= 102:
        return code - 87
    if 65 <= code <= 70:
        return code - 55
    return -1

def _meant(text, place, code) -> str:
    if code == 34 or code == 92 or code == 47:
        return chr(code)
    if code == 110:
        return "\\n"
    if code == 116:
        return "\\t"
    if code == 114:
        return "\\r"
    if code == 98:
        return "\\b"
    if code == 102:
        return "\\f"
    _fail("Invalid \\\\escape", text, place)
    return ""

def _read_list(text, at, depth) -> list[Any]:
    items: list[Any] = []
    at[0] += 1
    _skip(text, at)
    if _is_at(text, at[0], 93):
        at[0] += 1
        return items
    while True:
        items.append(_read(text, at, depth + 1))
        if _is_end(text, at, 93, "array"):
            return items

def _read_dict(text, at, depth) -> dict[str, Any]:
    entries: dict[str, Any] = {}
    at[0] += 1
    _skip(text, at)
    if _is_at(text, at[0], 125):
        at[0] += 1
        return entries
    while True:
        if not _is_at(text, at[0], 34):
            _fail("Expecting property name enclosed in double quotes", text, at[0])
        key = _read_text(text, at)
        _skip(text, at)
        if not _is_at(text, at[0], 58):
            _fail("Expecting ':' delimiter", text, at[0])
        at[0] += 1
        _skip(text, at)
        entries[key] = _read(text, at, depth + 1)
        if _is_end(text, at, 125, "object"):
            return entries

def _is_end(text, at, closing, what) -> bool:
    _skip(text, at)
    place = at[0]
    at[0] = place + 1
    if _is_at(text, place, closing):
        return True
    if not _is_at(text, place, 44):
        _fail("Expecting ',' delimiter", text, place)
    _skip(text, at)
    if _is_at(text, at[0], closing):
        _fail(f"Illegal trailing comma before end of {what}", text, place)
    return False
`;
