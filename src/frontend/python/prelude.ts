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

    def _get_short_name(self) -> str:
        return _part_of(self._name, _last_index_of(self._name, ".", len(self._name)) + 1, len(self._name))

    def _report(self) -> str:
        return self._name + ": " + self._message if self._message else self._name

def _overflow() -> None:
    raise _IntLimit("an int beyond 2**53 - 1 is not supported")

def _none_in_union() -> None:
    raise _UnionLimit("None where the type of the value has no None is not supported")

def _other_type(wanted: str) -> None:
    raise _UnionLimit(f"a value of another type than the declared {wanted} is not supported")

def _unsupported(what: str) -> None:
    raise _UnionLimit(f"{what} is not supported")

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
        raise ValueError(f"too many values to unpack (expected {wanted}, got {count})")
    if count < wanted:
        raise ValueError(f"not enough values to unpack (expected {wanted}, got {count})")

def _require_length(length: int, wanted: int) -> None:
    if length > wanted:
        raise ValueError(f"too many values to unpack (expected {wanted})")
    _require_count(length, wanted)

def _division_by_zero() -> None:
    raise ZeroDivisionError("division by zero")

def _negative_shift() -> None:
    raise ValueError("negative shift count")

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

def _no_operation(operator: str, left: str, right: str) -> None:
    if left in ("str", "list", "tuple") and operator in ("+", "+="):
        raise TypeError(f'can only concatenate {left} (not "{right}") to {left}')
    if operator in ("*", "*=") and (left in ("str", "list", "tuple") or right in ("str", "list", "tuple")):
        raise TypeError("can't multiply sequence by non-int of type 'NoneType'")
    name = "** or pow()" if operator == "**" else operator
    raise TypeError(f"unsupported operand type(s) for {name}: '{left}' and '{right}'")

def _none_not_negative() -> None:
    raise TypeError("bad operand type for unary -: 'NoneType'")

def _none_not_expected(expected: str) -> None:
    raise TypeError(f"expected {expected}, got NoneType")

def _none_no_number() -> None:
    raise TypeError("must be real number, not NoneType")

def _none_not_joinable() -> None:
    raise TypeError("can only join an iterable")

def _none_not_unpacked() -> None:
    raise TypeError("cannot unpack non-iterable NoneType object")

def _none_not_subscriptable() -> None:
    raise TypeError("'NoneType' object is not subscriptable")

def _none_takes_no_items() -> None:
    raise TypeError("'NoneType' object does not support item assignment")

def _none_not_iterable() -> None:
    raise TypeError("'NoneType' object is not iterable")

def _none_contains_nothing() -> None:
    raise TypeError("argument of type 'NoneType' is not a container or iterable")

def _none_has_no_length() -> None:
    raise TypeError("object of type 'NoneType' has no len()")

def _no_attribute(name: str) -> None:
    raise AttributeError(f"'NoneType' object has no attribute '{name}'")

def _no_attribute_to_set(name: str) -> None:
    raise AttributeError(f"'NoneType' object has no attribute '{name}' and no __dict__ for setting new attributes")

def _float_floor_division(left: float, right: float) -> float:
    if right == 0.0:
        _division_by_zero()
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
        _division_by_zero()
    rest = _remainder(left, right)
    if rest == 0.0:
        return _with_sign(0.0, right)
    return rest + right if (right < 0.0) != (rest < 0.0) else rest

def _is_infinite(size: float) -> bool:
    return size > 1.7976931348623157e308

def _int_of_float(value: float) -> int:
    if value != value:
        raise ValueError("cannot convert float NaN to integer")
    if _size(value) > 9007199254740991.0:
        if _is_infinite(_size(value)):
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

def _float_text(value: float) -> str:
    if value != value:
        return "nan"
    sign = "-" if _with_sign(1.0, value) < 0.0 else ""
    size = _size(value)
    if _is_infinite(size):
        return sign + "inf"
    text = _number_text(size)
    if size == 0.0 or 1e-4 <= size < 1e16:
        return sign + (text if "." in text else text + ".0")
    length = len(text)
    if "e" in text:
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

def _holds_floats(items: list[float]) -> bool:
    # JavaScript has a NaN for an element that is not there.
    for item in items:
        if item != item:
            return False
    return True

def _holds_ints(items: list[float]) -> bool:
    for item in items:
        if _whole(item) != item or _size(item) > 9007199254740991.0 or item == 0.0 and _with_sign(1.0, item) < 0.0:
            return False
    return True

def _str_repr(text: str) -> str:
    quote = "'"
    if "'" in text and '"' not in text:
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
        elif 32 <= code < 127 or code > 160 and _has_property(code, _printable()):
            result += char
        elif code < 256:
            result += "\\\\x" + _hex(code // 16) + _hex(code % 16)
        else:
            result += "\\\\u" + _hex(code // 4096) + _hex(code // 256 % 16) + _hex(code // 16 % 16) + _hex(code % 16)
    return result + quote

def _hex(digit: int) -> str:
    return "0123456789abcdef"[digit]

def _has_property(code: int, borders: str) -> bool:
    low = 0
    high = len(borders)
    while low < high:
        middle = (low + high) // 2
        if code < _code_at(borders, middle):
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

def _contains(items: list[T], item: T) -> bool:
    for place in range(len(items)):
        if items[place] == item:
            return True
    return False

def _text_contains(text: str, part: str) -> bool:
    return _index_of(text, part, 0) >= 0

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

def _int_hash_in_set(number: int) -> int:
    return -2 if number == -1 else number

def _number_hash_in_set(number: float) -> int:
    if _floor(number) == number and -9007199254740991.0 <= number <= 9007199254740991.0:
        return _int_hash_in_set(_whole(number))
    return _number_hash(number)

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

def _joined(left: list[T], right: list[T]) -> list[T]:
    items: list[T] = []
    for item in left:
        items.append(item)
    for item in right:
        items.append(item)
    return items

def _repeated_text(text: str, count: int) -> str:
    return _repeat(text, count) if count > 0 else ""

def _is_space(code: int) -> bool:
    if code < 128:
        return code == 32 or 9 <= code <= 13 or 28 <= code <= 31
    if code < 8192:
        return code == 133 or code == 160 or code == 5760
    return code <= 8202 or code == 8232 or code == 8233 or code == 8239 or code == 8287 or code == 12288

def _strip(text: str) -> str:
    start = 0
    stop = len(text)
    while start < stop and _is_space(_code_at(text, start)):
        start += 1
    while start < stop and _is_space(_code_at(text, stop - 1)):
        stop -= 1
    return _part_of(text, start, stop)

def _digits_end(text: str, start: int) -> int:
    # Behind the digits from start on, between which single underscores can stand.
    place = start
    size = len(text)
    while place < size and 48 <= _code_at(text, place) <= 57:
        place += 1
        if place + 1 < size and _code_at(text, place) == 95 and 48 <= _code_at(text, place + 1) <= 57:
            place += 1
    return place

def _after_sign(text: str, start: int) -> int:
    return start + 1 if start < len(text) and (text[start] == "-" or text[start] == "+") else start

def _require_ascii_digits(text: str) -> None:
    for place in range(len(text)):
        if _code_at(text, place) > 127 and _has_property(_code_at(text, place), _decimal()):
            _unsupported("a number in digits other than 0 to 9")

def _int_of_text(text: str) -> int:
    digits = _strip(text)
    start = _after_sign(digits, 0)
    if start == len(digits) or _digits_end(digits, start) != len(digits):
        _require_ascii_digits(digits)
        raise ValueError("invalid literal for int() with base 10: " + repr(text))
    number = 0
    for place in range(start, len(digits)):
        if digits[place] != "_":
            number = number * 10 + (_code_at(digits, place) - 48)
    return -number if digits[0] == "-" else number

def _float_of_text(text: str) -> float:
    digits = _strip(text)
    start = _after_sign(digits, 0)
    size = len(digits)
    sign = -1.0 if start == 1 and digits[0] == "-" else 1.0
    if _is_word(digits, start, "infinity") or _is_word(digits, start, "inf"):
        return sign * 1e999
    if _is_word(digits, start, "nan"):
        return _with_sign(1e999 - 1e999, sign)
    place = _digits_end(digits, start)
    count = place - start
    if place < size and digits[place] == ".":
        end = _digits_end(digits, place + 1)
        count += end - place - 1
        place = end
    if count > 0 and place < size and (digits[place] == "e" or digits[place] == "E"):
        exponent = _after_sign(digits, place + 1)
        place = _digits_end(digits, exponent)
        if place == exponent:
            count = 0
    if count == 0 or place != size:
        _require_ascii_digits(digits)
        raise ValueError("could not convert string to float: " + repr(text))
    return _number_of(_without_underscores(digits))

def _is_word(text: str, start: int, word: str) -> bool:
    if len(text) - start != len(word):
        return False
    for place in range(len(word)):
        code = _code_at(text, start + place)
        if code != _code_at(word, place) and code != _code_at(word, place) - 32:
            return False
    return True

def _without_underscores(text: str) -> str:
    if "_" not in text:
        return text
    result = ""
    for char in text:
        if char != "_":
            result += char
    return result

def _ord(char: str) -> int:
    if len(char) != 1:
        raise TypeError(f"ord() expected a character, but string of length {len(char)} found")
    return _code_at(char, 0)

def _chr(code: int) -> str:
    if code < 0 or code > 1114111:
        raise ValueError("chr() arg not in range(0x110000)")
    if code > 65535 or 55296 <= code <= 57343:
        _unsupported("a character beyond U+FFFF or half of one")
    return _char_of(code)

def _repeated(items: list[T], count: int) -> list[T]:
    result: list[T] = []
    length = len(items)
    for _ in range(count):
        for place in range(length):
            result.append(items[place])
    return result
`;
