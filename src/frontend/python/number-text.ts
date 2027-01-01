// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The same Python grammar for strings known at compile time and strings supplied at run time. */
export const NUMBER_TEXT = `
def _radix_digit(code: int) -> int:
    if 48 <= code <= 57:
        return code - 48
    if 65 <= code <= 90:
        return code - 55
    if 97 <= code <= 122:
        return code - 87
    return 36

def _digits_end(text: str, start: int, radix: int) -> int:
    # Single underscores are allowed between digits.
    place = start
    size = len(text)
    while place < size and _radix_digit(_code_at(text, place)) < radix:
        place += 1
        if place + 1 < size and _code_at(text, place) == 95 and _radix_digit(_code_at(text, place + 1)) < radix:
            place += 1
    return place

def _after_sign(text: str, start: int) -> int:
    return start + 1 if start < len(text) and (text[start] == "-" or text[start] == "+") else start

def _decimal_text(text: str) -> str:
    # Keep ASCII spans intact. Each BMP decimal range starts with zero.
    start = 0
    result = ""
    for place in range(len(text)):
        code = _code_at(text, place)
        if 28 <= code <= 31:
            # str.strip accepts these separators, numeric conversion does not.
            return ""
        if code > 127 and not _is_space(code):
            borders = _decimal()
            end = _past_border(code, borders)
            if end % 2 == 0:
                return ""
            digit = code - _code_at(borders, end - 1)
            result += _part_of(text, start, place) + chr(48 + digit)
            start = place + 1
    return _strip(text if start == 0 else result + _part_of(text, start, len(text)))

def _prefix(code: int) -> int:
    if code == 120 or code == 88:
        return 16
    if code == 111 or code == 79:
        return 8
    if code == 98 or code == 66:
        return 2
    return 0

def _int_of_text(text: str, base: int) -> int:
    return _limited_int(text, base, 4300)

def _limited_int(text: str, base: int, limit: int) -> int:
    if base != 0 and not 2 <= base <= 36:
        raise ValueError("int() base must be >= 2 and <= 36, or 0")
    return _parse_int(text, _decimal_text(text), base, limit)

def _parse_int(text: str, digits: str, base: int, limit: int) -> int:
    start = _after_sign(digits, 0)
    size = len(digits)
    radix = base if base else 10
    if start < size and digits[start] == "0":
        prefix = _prefix(_code_at(digits, start + 1)) if start + 1 < size else 0
        if prefix and (not base or base == prefix):
            radix = prefix
            start += 2
            if start < size and digits[start] == "_":
                start += 1
        elif not base:
            # Without a prefix, a leading zero permits only more zeros.
            radix = 1
    if start == size or _digits_end(digits, start, radix) != size:
        raise ValueError("invalid literal for int() with base " + str(base) + ": " + repr(text))
    # Validate the full grammar before reporting the size. Power-of-two
    # conversions are linear and exempt. Radix 1 means unprefixed zeroes.
    if limit and size - start > limit and (radix == 1 or radix & (radix - 1)):
        count = size - start
        for position in range(start, size):
            if _code_at(digits, position) == 95:
                count -= 1
        if count > limit:
            raise ValueError("Exceeds the limit (" + str(limit) + " digits) for integer string conversion: value has " + str(count) + " digits; use sys.set_int_max_str_digits() to increase the limit")
    number = 0
    for place in range(start, size):
        code = _code_at(digits, place)
        if code != 95:
            number = number * radix + _radix_digit(code)
    return -number if digits[0] == "-" else number

def _float_of_text(text: str) -> float:
    return _parse_float(text, _decimal_text(text))

def _parse_float(text: str, digits: str) -> float:
    start = _after_sign(digits, 0)
    size = len(digits)
    sign = -1.0 if start == 1 and digits[0] == "-" else 1.0
    if _is_word(digits, start, "infinity") or _is_word(digits, start, "inf"):
        return sign * 1e999
    if _is_word(digits, start, "nan"):
        return _with_sign(1e999 - 1e999, sign)
    place = _digits_end(digits, start, 10)
    count = place - start
    if place < size and digits[place] == ".":
        end = _digits_end(digits, place + 1, 10)
        count += end - place - 1
        place = end
    if count > 0 and place < size and (digits[place] == "e" or digits[place] == "E"):
        exponent = _after_sign(digits, place + 1)
        place = _digits_end(digits, exponent, 10)
        if place == exponent:
            count = 0
    if count == 0 or place != size:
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
`;
