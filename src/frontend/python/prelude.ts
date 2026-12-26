// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The support code of Python programs, written in the Python this frontend compiles. A program gets the functions it
 * uses. The functions it calls and does not define are those of `runtime-calls.ts`. `T` is any type a list can hold: a
 * program gets one function for each that it uses.
 */
export const PRELUDE = `
class Exception:
    def __init__(self, name: str, message: str) -> None:
        self._name = name
        self._message = message

    def __str__(self) -> str:
        return self._message

    def _get_name(self) -> str:
        return self._name

    def _report(self) -> str:
        return self._name + ": " + self._message if self._message else self._name

def _overflow() -> None:
    raise _IntLimit("an int beyond 2**53 - 1 is not supported")

def _none_in_union() -> None:
    raise _UnionLimit("None where the type of the value has no None is not supported")

def _no_exception() -> None:
    raise TypeError("exceptions must derive from BaseException")

def _no_order(operator: str, left: str, right: str) -> None:
    raise TypeError(f"'{operator}' not supported between instances of '{left}' and '{right}'")

def _generator_runs() -> None:
    raise ValueError("generator already executing")

def _generator_stops() -> None:
    raise RuntimeError("generator raised StopIteration")

def _no_next() -> None:
    raise StopIteration

def _require_count(count: int, wanted: int) -> None:
    if count > wanted:
        raise ValueError(f"too many values to unpack (expected {wanted})")
    if count < wanted:
        raise ValueError(f"not enough values to unpack (expected {wanted}, got {count})")

def _division_by_zero() -> None:
    raise ZeroDivisionError("division by zero")

def _floor_division_by_zero() -> None:
    raise ZeroDivisionError("integer division or modulo by zero")

def _modulo_by_zero() -> None:
    raise ZeroDivisionError("integer modulo by zero")

def _float_division_by_zero() -> None:
    raise ZeroDivisionError("float division by zero")

def _range_step_error() -> None:
    raise ValueError("range() arg 3 must not be zero")

def _list_index_error() -> None:
    raise IndexError("list index out of range")

def _list_assignment_error() -> None:
    raise IndexError("list assignment index out of range")

def _string_index_error() -> None:
    raise IndexError("string index out of range")

def _empty_pop() -> None:
    raise IndexError("pop from empty list")

def _math_domain_error() -> None:
    raise ValueError("math domain error")

def _no_attribute(name: str) -> None:
    raise AttributeError(f"'NoneType' object has no attribute '{name}'")

def _no_attribute_to_set(name: str) -> None:
    raise AttributeError(f"'NoneType' object has no attribute '{name}' and no __dict__ for setting new attributes")

def _float_floor_division(left: float, right: float) -> float:
    if right == 0.0:
        raise ZeroDivisionError("float floor division by zero")
    rest = _remainder(left, right)
    quotient = (left - rest) / right
    if rest != 0.0 and (right < 0.0) != (rest < 0.0):
        quotient = quotient - 1.0
    if quotient == 0.0:
        return _with_sign(0.0, left / right)
    floored = _floor(quotient)
    return floored + 1.0 if quotient - floored > 0.5 else floored

def _float_modulo(left: float, right: float) -> float:
    if right == 0.0:
        raise ZeroDivisionError("float modulo by zero")
    rest = _remainder(left, right)
    if rest == 0.0:
        return _with_sign(0.0, right)
    return rest + right if (right < 0.0) != (rest < 0.0) else rest

def _int_of_float(value: float) -> int:
    if value != value:
        raise ValueError("cannot convert float NaN to integer")
    if _size(value) > 9007199254740991.0:
        if _size(value) > 1.7976931348623157e308:
            raise OverflowError("cannot convert float infinity to integer")
        _overflow()
    return _whole(value) + 0

def _floor_of_float(value: float) -> int:
    whole = _int_of_float(value)
    return whole - 1 if whole > value else whole

def _part(text: str, start: int, stop: int) -> str:
    part = ""
    for place in range(start, stop):
        part += text[place]
    return part

def _has(text: str, char: str) -> bool:
    for other in text:
        if other == char:
            return True
    return False

def _float_text(value: float) -> str:
    if value != value:
        return "nan"
    sign = "-" if _with_sign(1.0, value) < 0.0 else ""
    size = _size(value)
    if size > 1.7976931348623157e308:
        return sign + "inf"
    text = _number_text(size)
    if size == 0.0 or 1e-4 <= size < 1e16:
        return sign + (text if _has(text, ".") else text + ".0")
    length = len(text)
    if _has(text, "e"):
        # Python writes an exponent with at least two digits.
        if text[-2] == "-":
            text = _part(text, 0, length - 1) + "0" + text[-1]
        return sign + text
    # JavaScript writes the numbers from 1e-6 to 1e21 without an exponent.
    start = 0
    while text[start] == "0" or text[start] == ".":
        start += 1
    stop = length
    while text[stop - 1] == "0":
        stop -= 1
    digits = text[start]
    if stop > start + 1:
        digits += "." + _part(text, start + 1, stop)
    return sign + digits + (f"e+{length - 1}" if start == 0 else f"e-0{start - 1}")

def _list_text(items: list[T]) -> str:
    text = "["
    place = 0
    # The text of an element can come from code that changes the list.
    while place < len(items):
        text += repr(items[place]) if place == 0 else ", " + repr(items[place])
        place += 1
    return text + "]"

def _str_repr(text: str) -> str:
    quote = "'"
    if _has(text, "'") and not _has(text, '"'):
        quote = '"'
    result = quote
    for char in text:
        code = _code(char)
        if char == quote or char == "\\\\":
            result += "\\\\" + char
        elif char == "\\n":
            result += "\\\\n"
        elif char == "\\r":
            result += "\\\\r"
        elif char == "\\t":
            result += "\\\\t"
        elif 32 <= code < 127 or code > 160 and _is_printable(char):
            result += char
        elif code < 256:
            result += "\\\\x" + _hex(code // 16) + _hex(code % 16)
        else:
            result += "\\\\u" + _hex(code // 4096) + _hex(code // 256 % 16) + _hex(code // 16 % 16) + _hex(code % 16)
    return result + quote

def _hex(digit: int) -> str:
    return "0123456789abcdef"[digit]

def _is_printable(char: str) -> bool:
    borders = _printable_borders()
    low = 0
    high = len(borders)
    while low < high:
        middle = (low + high) // 2
        if char < borders[middle]:
            high = middle
        else:
            low = middle + 1
    return low % 2 == 1

def _bound(place: int, length: int) -> int:
    return max(0, place + length) if place < 0 else min(place, length)

def _slice(items: list[T], start: int, stop: int) -> list[T]:
    length = len(items)
    part: list[T] = []
    for place in range(_bound(start, length), _bound(stop, length)):
        part.append(items[place])
    return part

def _text_slice(text: str, start: int, stop: int) -> str:
    length = len(text)
    first = _bound(start, length)
    last = _bound(stop, length)
    return _part_of(text, first, last) if first < last else ""

def _reverse(items: list[T]) -> None:
    last = len(items) - 1
    for place in range(len(items) // 2):
        items[place], items[last - place] = items[last - place], items[place]

def _contains(items: list[T], item: T) -> bool:
    for place in range(len(items)):
        if items[place] == item:
            return True
    return False

def _text_contains(text: str, part: str) -> bool:
    size = len(part)
    for place in range(len(text) - size + 1):
        if _part_of(text, place, place + size) == part:
            return True
    return False

def _text_hash(text: str) -> int:
    hash = -2128831035
    for place in range(len(text)):
        hash = _mix(hash, _code_at(text, place))
    return _spread(hash)

def _number_hash(number: float) -> int:
    whole = _floor(number)
    if whole == number and -2147483648.0 <= number <= 2147483647.0:
        return _spread(_mix(whole, 0))
    high = _floor(whole / 4294967296.0)
    hash = _mix(_word(whole - high * 4294967296.0), _word(high))
    if whole != number:
        hash = _mix(hash, _word((number - whole) * 4294967296.0))
    return _spread(hash)

def _int_hash(number: int) -> int:
    if -2147483648 <= number <= 2147483647:
        return _spread(_mix(number, 0))
    return _number_hash(float(number))

def _mixed(left: int, right: int) -> int:
    return _spread(_mix(left, right))

def _equal_lists(left: list[T], right: list[T]) -> bool:
    if len(left) != len(right):
        return False
    for place in range(len(left)):
        if left[place] != right[place]:
            return False
    return True

def _new_list() -> list[T]:
    items: list[T] = []
    return items

def _add(items: list[T], item: T) -> None:
    items.append(item)

def _count(items: list[T]) -> int:
    return len(items)

def _item(items: list[T], place: int) -> T:
    return items[place]

def _insert(items: list[T], place: int, item: T) -> None:
    length = len(items)
    if place < 0:
        place = max(0, place + length)
    items.append(item)
    while length > place:
        items[length] = items[length - 1]
        length -= 1
    items[length] = item

def _repeated(items: list[T], count: int) -> list[T]:
    result: list[T] = []
    length = len(items)
    for _ in range(count):
        for place in range(length):
            result.append(items[place])
    return result
`;
