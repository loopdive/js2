import torch
import torch.nn as nn
import torch.nn.functional as F
from collections import OrderedDict

class Net(nn.Module):
    def __init__(self):
        super().__init__()
        self.body = nn.Sequential(OrderedDict([("one", nn.Linear(4, 6)), ("act", nn.GELU(approximate="tanh")), ("two", nn.Linear(6, 4, bias=False))]))
        self.norm = nn.LayerNorm(4, eps=1e-6)
        self.scale = nn.Parameter(torch.ones(1))
        self.none = None
        self.register_parameter("nothing", None)
        self.extra = nn.ParameterList([nn.Parameter(torch.zeros(2)), nn.Parameter(torch.ones(3))])
        self.named = nn.ParameterDict({"a": nn.Parameter(torch.zeros(1))})
    def forward(self, x, *, twice=False):
        y = self.norm(self.body(x)) * self.scale
        return self.norm(y) if twice else y

net = Net()
print(net)
print(nn.Sequential(nn.Linear(2, 2), nn.ReLU(), nn.Dropout(0.1), nn.Embedding(3, 4, padding_idx=0), nn.Softmax(dim=1), nn.Identity()))
print(nn.ModuleList([nn.Linear(2, 3), nn.Linear(2, 3), nn.ReLU()]))
print(nn.ModuleDict({"x": nn.ReLU(), "y": nn.LayerNorm((2, 3), bias=False)}))
print([(n, tuple(p.shape)) for n, p in net.named_parameters(prefix="net")])
print([n for n, _ in net.named_children()], net.nothing, net.none)
print(net.get_submodule("body.two").weight.shape, net.get_parameter("body.one.bias").shape)
s = nn.Sequential(nn.ReLU(), nn.Identity(), nn.GELU())
print(len(s[1:]), s[-1], type(s[0]).__name__, s[0] is s[0])
s.append(nn.Tanh()); s.insert(0, nn.Identity()); del s[1]; print(s)
l = nn.ModuleList(); l += [nn.ReLU()]; l.extend([nn.Identity()]); print(len(l), len(l + [nn.ReLU()]), l[0:1])
d = nn.ModuleDict(); d["k"] = nn.ReLU(); d.update({"z": nn.Identity()}); print(list(d.keys()), "k" in d, len(d), [type(v).__name__ for v in d.values()]); d.pop("k"); print(d)
def report(what):
    try:
        print(what())
    except (AttributeError, KeyError, TypeError, RuntimeError, IndexError, ValueError, NotImplementedError) as e:
        print(type(e).__name__, e)
report(lambda: net.missing)
report(lambda: net.register_buffer("body", torch.ones(1)))
report(lambda: net.register_buffer("a.b", torch.ones(1)))
report(lambda: net.add_module("", nn.ReLU()))
report(lambda: nn.Module()(1))
report(lambda: setattr(net, "scale", 3))
report(lambda: s[9])
report(lambda: nn.Dropout(1.5))
report(lambda: net.get_submodule("body.nine"))
class Early(nn.Module):
    def __init__(self):
        self.l = nn.Linear(1, 1)
report(lambda: Early())
print(net.training, net.eval().training, net.body.one.training, net.train().body.act.training)
print(net.scale.requires_grad, net.requires_grad_(False).scale.requires_grad, any(p.requires_grad for p in net.parameters()))
log = []
h1 = net.body.register_forward_pre_hook(lambda m, a: log.append(("pre", len(a))))
h2 = net.register_forward_hook(lambda m, a, k, o: log.append(("post", sorted(k.keys()))), with_kwargs=True)
x = torch.ones(2, 4)
r = net(x, twice=True); print(r.shape, log)
h1.remove(); h2.remove(); net(x); print(len(log))
state = net.state_dict()
print(isinstance(state, OrderedDict), list(state.keys()), state["scale"].tolist())
state["scale"] = torch.zeros(1)
print(net.load_state_dict(state), net.scale.tolist())
bad = {"scale": torch.zeros(2), "more": torch.zeros(1)}
report(lambda: net.load_state_dict(bad))
report(lambda: net.load_state_dict({"more": torch.zeros(1), "scale": torch.ones(1)}, strict=False).unexpected_keys)
print(net.scale.tolist(), isinstance(net.scale, nn.Parameter), isinstance(net.scale, torch.Tensor), isinstance(x, nn.Parameter))
p = nn.Parameter(torch.ones(2), requires_grad=False); print(p.requires_grad, p.shape, (p * 2).tolist())
report(lambda: F.softmax(torch.tensor([[1.0, 2.0]]), dim=1).tolist())
report(lambda: F.relu(torch.tensor([-1.0, 2.0])).tolist())
report(lambda: F.dropout(torch.ones(2), p=2.0))
print(F.cross_entropy(torch.tensor([[1.0, 2.0]]), torch.tensor([1]), reduction="mean").tolist())
report(lambda: F.cross_entropy(torch.tensor([[1.0, 2.0]]), torch.tensor([1]), reduction="wrong"))
class Shared(nn.Module):
    def __init__(self):
        super().__init__()
        self.a = nn.Linear(2, 2, bias=False); self.b = nn.Linear(2, 2, bias=False); self.b.weight = self.a.weight
print(len(list(Shared().parameters())), len(Shared().state_dict()), len(list(Shared().named_parameters(remove_duplicate=False))))

class Block(nn.Module):
    def __init__(self, n):
        super().__init__()
        self.ln = nn.LayerNorm(n)
        self.mlp = nn.ModuleDict(dict(a=nn.Linear(n, 2 * n), act=nn.GELU(), b=nn.Linear(2 * n, n, bias=False)))
        self.drop = nn.Dropout(0.0)
        self.register_buffer("mask", torch.ones(n, n), persistent=False)
        self.register_buffer("kept", torch.zeros(2))
        self.count = 3
    def forward(self, x):
        m = self.mlp
        return x + self.drop(m.b(m.act(m.a(self.ln(x)))))

class Whole(nn.Module):
    def __init__(self):
        super().__init__()
        self.emb = nn.Embedding(5, 4)
        self.h = nn.ModuleList([Block(4) for _ in range(2)])
        self.head = nn.Linear(4, 5, bias=False)
        self.emb.weight = self.head.weight
        self.seq = nn.Sequential(nn.ReLU(), nn.Linear(5, 2), nn.Softmax(dim=-1))
        self.apply(self._init)
    def _init(self, m):
        if isinstance(m, nn.Linear):
            nn.init.normal_(m.weight, mean=0.0, std=0.5)
            if m.bias is not None:
                nn.init.zeros_(m.bias)
    def forward(self, i):
        x = self.emb(i)
        for b in self.h:
            x = b(x)
        return self.seq(self.head(x))

torch.manual_seed(3)
net = Whole()
print([n for n, _ in net.named_parameters()])
print([n for n, _ in net.named_modules()])
print([n for n, _ in net.named_buffers()], list(net.state_dict().keys()))
print(sum(p.numel() for p in net.parameters()), len(list(net.modules())), len(net.h), len(net.seq))
out = net(torch.tensor([[1, 2, 3]]))
print(out.shape, out.view(-1).tolist())
net.eval()
print(net.training, net.h[0].drop.training, net.h[-1] is net.h[1], net.h[0].count)
other = Whole()
print(other.load_state_dict(net.state_dict()))
print(other(torch.tensor([[1, 2, 3]])).view(-1).tolist())
try:
    net.nothing
except AttributeError as e:
    print(e)
hook = net.head.register_forward_hook(lambda module, args, output: output * 2)
print(net(torch.tensor([[1]])).view(-1).tolist())
hook.remove()
print(net(torch.tensor([[1]])).view(-1).tolist())
try:
    other.load_state_dict({"head.weight": net.head.weight})
except RuntimeError as e:
    print(e)
del net.seq
print(hasattr(net, "seq"), "mask" in dict(net.h[0].named_buffers()))
net.to("cpu")
