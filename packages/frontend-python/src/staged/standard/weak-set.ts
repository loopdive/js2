// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Class keys live for the evaluation. Instance membership follows the same lifetime proof as weakref.ref. */
export const WEAK_SET = `
class WeakSet:
    def __init__(self, data=None):
        self.data = {}
        self._refs = []
        if data is not None:
            for value in data: self.add(value)
    def add(self, item):
        if isinstance(item, type):
            self.data[item] = None
        elif item not in self:
            from weakref import ref
            self._refs.append(ref(item))

    def __contains__(self, item):
        if isinstance(item, type): return item in self.data
        for ref in self._refs:
            obj=ref()
            if obj is not None and (obj is item or obj == item): return True
        return False

    def discard(self,item):
        if isinstance(item,type):
            self.data.pop(item,None)
        else:
            remaining=[]
            for ref in self._refs:
                obj=ref()
                if obj is not None and obj != item: remaining.append(ref)
            self._refs=remaining

    def remove(self,item):
        if item not in self: raise KeyError(item)
        self.discard(item)

    def __iter__(self):
        if not self._refs: return iter(self.data.copy())
        values = list(self.data)
        for ref in self._refs:
            obj = ref()
            if obj is not None: values.append(obj)
        return iter(values)

    def __len__(self):
        if not self._refs: return len(self.data)
        return len(list(iter(self)))

    def clear(self):
        self.data.clear()
        self._refs.clear()
`;
