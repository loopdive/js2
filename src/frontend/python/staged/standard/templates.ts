// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The two runtime types that CPython's string.templatelib discovers from a literal. */
export const TEMPLATES = `
class Interpolation:
    __module__ = 'string.templatelib'
    __slots__ = ('_value', '_expression', '_conversion', '_format_spec')
    __match_args__ = ('value', 'expression', 'conversion', 'format_spec')

    def __init_subclass__(cls):
        raise TypeError("type 'string.templatelib.Interpolation' is not an acceptable base type")

    def __init__(self, value, expression='', conversion=None, format_spec=''):
        if not isinstance(expression, str):
            raise TypeError("Interpolation() argument 'expression' must be str, not " + type(expression).__name__)
        if not isinstance(format_spec, str):
            raise TypeError("Interpolation() argument 'format_spec' must be str, not " + type(format_spec).__name__)
        if conversion is not None:
            if not isinstance(conversion, str):
                raise TypeError("Interpolation() argument 'conversion' must be str, not " + type(conversion).__name__)
            if conversion not in ('a', 'r', 's'):
                raise ValueError("Interpolation() argument 'conversion' must be one of 's', 'a' or 'r'")
        self._value = value
        self._expression = expression
        self._conversion = conversion
        self._format_spec = format_spec

    @property
    def value(self): return self._value

    @property
    def expression(self): return self._expression

    @property
    def conversion(self): return self._conversion

    @property
    def format_spec(self): return self._format_spec

    def __repr__(self):
        return f'Interpolation({self.value!r}, {self.expression!r}, {self.conversion!r}, {self.format_spec!r})'


class Template:
    __module__ = 'string.templatelib'
    __slots__ = ('_strings', '_interpolations')

    def __init_subclass__(cls):
        raise TypeError("type 'string.templatelib.Template' is not an acceptable base type")

    def __init__(self, *args):
        strings = ['']
        fields = []
        for part in args:
            if isinstance(part, str):
                strings[-1] += part
            elif isinstance(part, Interpolation):
                fields.append(part)
                strings.append('')
            else:
                raise TypeError("Template.__new__ *args need to be of type 'str' or 'Interpolation', got " + type(part).__name__)
        self._strings = tuple(strings)
        self._interpolations = tuple(fields)

    @property
    def strings(self): return self._strings

    @property
    def interpolations(self): return self._interpolations

    @property
    def values(self):
        return tuple(i.value for i in self._interpolations)

    def __iter__(self):
        return TemplateIter(self)

    def __add__(self, other):
        if not isinstance(other, Template):
            raise TypeError('can only concatenate string.templatelib.Template (not "' + type(other).__name__ + '") to string.templatelib.Template')
        return Template(*self, *other)

    def __radd__(self, other):
        if isinstance(other, str):
            raise TypeError('can only concatenate str (not "string.templatelib.Template") to str')
        return NotImplemented

    def __repr__(self):
        return f'Template(strings={self.strings!r}, interpolations={self.interpolations!r})'

class TemplateIter:
    __module__ = "string.templatelib"
    __slots__ = ('_template', '_index')

    def __init_subclass__(cls):
        raise TypeError("type 'string.templatelib.TemplateIter' is not an acceptable base type")

    def __init__(self, template):
        self._template = template
        self._index = 0

    def __iter__(self): return self

    def __next__(self):
        t = self._template
        while self._index < len(t.strings) + len(t.interpolations):
            i = self._index
            self._index += 1
            if i % 2:
                return t.interpolations[i // 2]
            text = t.strings[i // 2]
            if text:
                return text
        raise StopIteration
`;
