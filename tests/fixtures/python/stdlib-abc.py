from abc import (ABC, ABCMeta, abstractmethod, abstractproperty, abstractclassmethod,
                 abstractstaticmethod, get_cache_token, update_abstractmethods)
from inspect import isabstract


class Reader(ABC):
    @classmethod
    @abstractmethod
    def label(cls):
        return cls.__name__

    @property
    @abstractmethod
    def value(self):
        return 3

    @value.setter
    @abstractmethod
    def value(self, item):
        pass


class Partial(Reader):
    @classmethod
    def label(cls):
        return super().label()

    @Reader.value.getter
    def value(self):
        return super().value


class Complete(Partial):
    @Partial.value.setter
    def value(self, item):
        self.saved = item


for cls in (Reader, Partial, Complete):
    print(cls.__name__, type(cls) is ABCMeta, isabstract(cls), sorted(cls.__abstractmethods__))
    print(type(cls.__abstractmethods__) is frozenset, cls.value.__isabstractmethod__)
    try:
        cls()
    except TypeError as error:
        print(error)

item = Complete()
item.value = 19
print(item.label(), Complete.label(), item.value, item.saved)
del Complete.value
print(isabstract(Complete), update_abstractmethods(Complete) is Complete, isabstract(Complete))
Complete.value = 11
print(update_abstractmethods(Complete)().value)


class Old(metaclass=ABCMeta):
    @abstractclassmethod
    def owner(cls):
        return cls.__name__

    @abstractstaticmethod
    def length():
        return 7

    @abstractproperty
    def number(self):
        return 5


class New(Old):
    @classmethod
    def owner(cls):
        return super().owner()

    @staticmethod
    def length():
        return Old.length()

    @property
    def number(self):
        return super().number


print(sorted(Old.__abstractmethods__), New.owner(), New().length(), New().number)
print(issubclass(abstractclassmethod, classmethod), isinstance(Old.__dict__["owner"], classmethod))
print(hasattr(ABC(), "__dict__"), hasattr(New(), "__dict__"))


class Family(ABC):
    pass


class Child(Family):
    pass


class Other:
    pass


class Derived(Other):
    pass


token = get_cache_token()
print(issubclass(Derived, Family), isinstance(Other(), Family))
print(Child.register(Other) is Other, get_cache_token() != token)
token = get_cache_token()
print(Child.register(Derived) is Derived, get_cache_token() == token)
print(issubclass(Derived, Family), isinstance(Other(), Family), Family in Other.__mro__)
try:
    Child.register(Family)
except RuntimeError as error:
    print(error)

Child.register(str)
Child.register(int)


class Text(str):
    pass


class Count(int):
    pass


print(issubclass(Text, Family), issubclass(Count, Family), isinstance(1, Family), isinstance("", Child))


class HasNumber(ABC):
    @classmethod
    def __subclasshook__(cls, candidate):
        if cls is HasNumber:
            return "number" in candidate.__dict__
        return NotImplemented


print(issubclass(New, HasNumber), issubclass(HasNumber, HasNumber))


class Options:
    def __init_subclass__(cls, **options):
        super().__init_subclass__()
        print(cls.__name__, options, isabstract(cls))


class Configured(Options, ABC, name="test", count=2):
    @abstractmethod
    def run(self):
        pass


class Forward(type):
    def __new__(cls, name, bases, namespace):
        namespace["code"] = 23
        return ABCMeta(name, (Reader,), namespace)


temporary = type.__new__(Forward, "temporary", (), {})


class Redirected(temporary):
    pass


print(type(Redirected) is ABCMeta, Redirected.__bases__ == (Reader,), Redirected.code, isabstract(Redirected))
