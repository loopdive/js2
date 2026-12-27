// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The support code of Python programs, written in the Python this frontend compiles. A program gets the functions it
 * uses. The functions it calls and does not define are those of `runtime-calls.ts`. `T` is any type a list can hold: a
 * program gets one function for each that it uses.
 */
export const PRELUDE = `
def _overflow() -> None:
    raise OverflowError("an int beyond 2**53 - 1 is not supported")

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

def _fixed_text(value: float, digits: int) -> str:
    size = _size(value)
    if value != value or size > 1.7976931348623157e308:
        return _float_text(value)
    scale = 1.0
    for _ in range(digits):
        scale *= 10.0
    product = size * scale
    if product >= 9007199254740992.0:
        raise OverflowError("a format of a number with more than 15 digits is not supported")
    # What the product lost when it was rounded, from the halves of its factors (Dekker).
    high = size * 134217729.0
    high -= high - size
    scale_high = scale * 134217729.0
    scale_high -= scale_high - scale
    low = size - high
    scale_low = scale - scale_high
    lost = high * scale_high - product + high * scale_low + low * scale_high + low * scale_low
    whole = _int_of_float(product)
    beyond = product - whole - 0.5
    if beyond > 0.0 or (beyond == 0.0 and (lost > 0.0 or (lost == 0.0 and whole % 2 == 1))):
        whole += 1
    text = str(whole)
    while len(text) <= digits:
        text = "0" + text
    if digits > 0:
        point = len(text) - digits
        text = _part(text, 0, point) + "." + _part(text, point, len(text))
    return "-" + text if _with_sign(1.0, value) < 0.0 else text

def _right_aligned(text: str, size: int) -> str:
    while len(text) < size:
        text = " " + text
    return text

def _list_text(items: list[T]) -> str:
    text = "["
    place = 0
    # The text of an element can come from code that changes the list.
    while place < len(items):
        text += repr(items[place]) if place == 0 else ", " + repr(items[place])
        place += 1
    return text + "]"

def _new_list() -> list[T]:
    items: list[T] = []
    return items

def _add(items: list[T], item: T) -> None:
    items.append(item)

def _count(items: list[T]) -> int:
    return len(items)

def _item(items: list[T], place: int) -> T:
    return items[place]

def _repeated(items: list[T], count: int) -> list[T]:
    result: list[T] = []
    length = len(items)
    for _ in range(count):
        for place in range(length):
            result.append(items[place])
    return result
`;
