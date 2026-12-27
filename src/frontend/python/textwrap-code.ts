// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** What `wrap`, `fill` and `shorten` take by name, with the values that CPython gives them. */
const OPTIONS: Readonly<Record<string, string>> = {
  initial_indent: '""',
  subsequent_indent: '""',
  expand_tabs: "True",
  replace_whitespace: "True",
  fix_sentence_endings: "False",
  break_long_words: "True",
  drop_whitespace: "True",
  break_on_hyphens: "True",
  tabsize: "8",
  placeholder: '" [...]"',
};
const PARAMETERS = Object.entries(OPTIONS)
  .map((option) => option.join("="))
  .join(", ");
const PASSED = Object.keys(OPTIONS).join(", ");

/**
 * Python's module `textwrap`, written anew without types (`generic.ts`): CPython's has regular expressions and a class
 * that takes values of any type.
 */
export const TEXTWRAP_MODULE = `
def wrap(text, width=70, *, max_lines=None, ${PARAMETERS}) -> list[str]:
    return _wrapped(text, width, max_lines, ${PASSED})

def fill(text, width=70, *, max_lines=None, ${PARAMETERS}) -> str:
    return "\\n".join(_wrapped(text, width, max_lines, ${PASSED}))

def shorten(text, width, *, ${PARAMETERS}) -> str:
    return "\\n".join(_wrapped(" ".join(text.split()), width, 1, ${PASSED}))

def _wrapped(text, width, max_lines, ${PASSED}) -> list[str]:
    if expand_tabs:
        text = text.expandtabs(tabsize)
    if replace_whitespace:
        text = _with_spaces(text)
    chunks = _chunks(text, break_on_hyphens)
    if fix_sentence_endings:
        _fix_sentence_endings(chunks)
    if width <= 0:
        raise ValueError(f"invalid width {width} (must be > 0)")
    if max_lines is None:
        most = 9007199254740991
    else:
        most = max_lines
        first_indent = subsequent_indent if most > 1 else initial_indent
        if len(first_indent) + len(placeholder.lstrip()) > width:
            raise ValueError("placeholder too large for max width")
    lines: list[str] = []
    # The next chunk is the last one.
    chunks.reverse()
    while len(chunks) > 0:
        indent = subsequent_indent if len(lines) > 0 else initial_indent
        free = width - len(indent)
        if drop_whitespace and len(lines) > 0 and _is_blank(chunks[-1]):
            chunks.pop()
        line = _line(chunks, free, break_long_words, break_on_hyphens)
        if drop_whitespace and len(line) > 0 and _is_blank(line[-1]):
            line.pop()
        if len(line) == 0:
            continue
        is_last = len(chunks) == 0 or drop_whitespace and len(chunks) == 1 and _is_blank(chunks[0])
        if len(lines) + 1 < most or is_last and _length(line) <= free:
            lines.append(indent + "".join(line))
            continue
        _end(lines, line, indent, width, placeholder)
        break
    return lines

def _length(line) -> int:
    length = 0
    for chunk in line:
        length += len(chunk)
    return length

def _line(chunks, free, break_long_words, break_on_hyphens) -> list[str]:
    # Take the chunks for the next line, whose last one can be a part of a chunk.
    line: list[str] = []
    length = 0
    while len(chunks) > 0 and length + len(chunks[-1]) <= free:
        length += len(chunks[-1])
        line.append(chunks.pop())
    if len(chunks) > 0 and len(chunks[-1]) > free:
        space = 1 if free < 1 else free - length
        if break_long_words and space > 0:
            end = _break(chunks[-1], space, break_on_hyphens)
            long = chunks.pop()
            line.append(long[:end])
            chunks.append(long[end:])
        elif len(line) == 0:
            line.append(chunks.pop())
    return line

def _end(lines, line, indent, width, placeholder) -> None:
    # The last line that there can be, with the placeholder for what does not fit.
    length = _length(line)
    while len(line) > 0 and (_is_blank(line[-1]) or len(indent) + length + len(placeholder) > width):
        length -= len(line.pop())
    if len(line) > 0:
        lines.append(indent + "".join(line) + placeholder)
    elif len(lines) > 0 and len(lines[-1].rstrip()) + len(placeholder) <= width:
        lines[-1] = lines[-1].rstrip() + placeholder
    else:
        lines.append(indent + placeholder.lstrip())

def _is_blank(text) -> bool:
    return text.strip() == ""

def _break(chunk, space, break_on_hyphens) -> int:
    # Where the first part of a chunk ends that is too long for a line with this much space.
    if break_on_hyphens and len(chunk) > space:
        hyphen = chunk.rfind("-", 0, space)
        if hyphen > 0 and chunk[:hyphen].strip("-") != "":
            return hyphen + 1
    return space

def _is_white(code) -> bool:
    return code == 32 or 9 <= code <= 13

def _with_spaces(text) -> str:
    result = ""
    start = 0
    for place in range(len(text)):
        if 9 <= _code_at(text, place) <= 13:
            result += text[start:place] + " "
            start = place + 1
    return result + text[start:]

def _chunks(text, break_on_hyphens) -> list[str]:
    chunks: list[str] = []
    start = 0
    while start < len(text):
        stop = start + 1
        if _is_white(_code_at(text, start)):
            while stop < len(text) and _is_white(_code_at(text, stop)):
                stop += 1
        elif break_on_hyphens:
            stop = _dash_end(text, start)
            if stop < 0:
                stop = _word_end(text, start + 1)
        else:
            while stop < len(text) and not _is_white(_code_at(text, stop)):
                stop += 1
        chunks.append(text[start:stop])
        start = stop
    return chunks

def _dash_end(text, start) -> int:
    # The end of the two or more hyphens that stand at start as a dash between two words, or -1.
    stop = start
    while stop < len(text) and _code_at(text, stop) == 45:
        stop += 1
    if stop < start + 2 or start == 0 or stop == len(text) or not _is_of_word(text[stop]):
        return -1
    return stop if _is_of_word(text[start - 1]) or text[start - 1] in "!\\"'&.,?" else -1

def _word_end(text, stop) -> int:
    # The end of the chunk that goes to stop at least: behind a hyphen in a word, before a dash, or before a space.
    while stop < len(text) and not _is_white(_code_at(text, stop)):
        if _code_at(text, stop) == 45:
            if _breaks(text, stop):
                return stop + 1
            if _dash_end(text, stop) > 0:
                return stop
        stop += 1
    return stop

def _breaks(text, place) -> bool:
    # Whether a line can end behind the hyphen at this place: it has letters on both sides, not only one.
    if not _is_letter(text, place - 1) or not _is_letter(text, place + 1):
        return False
    before = _is_letter(text, place - 2) or _is_hyphen(text, place - 2) and _is_letter(text, place - 3)
    return before and (_is_letter(text, place + 2) or _is_hyphen(text, place + 2) and _is_letter(text, place + 3))

def _is_hyphen(text, place) -> bool:
    return 0 <= place < len(text) and _code_at(text, place) == 45

def _is_letter(text, place) -> bool:
    return 0 <= place < len(text) and _is_of_word(text[place]) and not text[place].isdecimal()

def _is_of_word(char) -> bool:
    return char == "_" or char.isalnum()

def _fix_sentence_endings(chunks) -> None:
    place = 0
    while place < len(chunks) - 1:
        if chunks[place + 1] == " " and _ends_sentence(chunks[place]):
            chunks[place + 1] = "  "
            place += 1
        place += 1

def _ends_sentence(chunk) -> bool:
    stop = len(chunk)
    if chunk.endswith(('"', "'")):
        stop -= 1
    return stop > 1 and chunk[stop - 1] in ".!?" and "a" <= chunk[stop - 2] <= "z"

def dedent(text) -> str:
    lines: list[str] = []
    margin = ""
    is_first = True
    for line in text.split("\\n"):
        rest = line.lstrip(" \\t")
        if rest == "":
            lines.append("")
            continue
        lines.append(line)
        indent = line[:len(line) - len(rest)]
        if is_first:
            margin = indent
        else:
            same = 0
            while same < len(margin) and same < len(indent) and margin[same] == indent[same]:
                same += 1
            margin = margin[:same]
        is_first = False
    return "\\n".join([line.removeprefix(margin) for line in lines])

def indent(text, prefix, predicate=None) -> str:
    result = ""
    for line in text.splitlines(True):
        if predicate is None:
            is_wanted = not line.isspace()
        else:
            is_wanted = predicate(line)
        result += prefix + line if is_wanted else line
    return result
`;
