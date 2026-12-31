"""The operations that run on a graphics processor, with all digits."""
import torch
import torch.nn as nn
from torch.nn import functional as F

device = torch.accelerator.current_accelerator() if torch.accelerator.is_available() else "cpu"


def show(name, tensor):
    assert tensor.device.type == torch.device(device).type
    print(name, tuple(tensor.shape), tensor.reshape(-1).tolist())


torch.manual_seed(7)
a = nn.init.normal_(torch.empty(2, 3, 4)).to(device)
b = nn.init.uniform_(torch.empty(3, 4), -1.0, 1.0).to(device)
wide = nn.init.normal_(torch.empty(3, 84), std=3.0).to(device)
infinite = torch.tensor([[1.0, -float("inf"), 0.0, 2.0], [float("inf"), -0.0, 0.0, -3.0]], device=device)
whole = torch.arange(-3, 3, device=device).view(2, 3)
show("sum", a + b)
show("difference", 1.5 - a[1])
show("product", a[:, 1:] * b[1:, :])
show("quotient", b / 3)
show("transposed", a.transpose(0, 2))
show("viewed", a.transpose(1, 2).contiguous().view(4, -1))
show("rows", b[-1])
show("column", b[:, -1])
show("new axis", b[None, :, 2:])
show("matmul", b @ b.t())
show("batches", a @ a.transpose(1, 2))
show("table", whole * whole - 2 + torch.arange(3, device=device))
for name, one, two in (("floats", infinite, infinite.view(2, 2, 2).transpose(0, 1).reshape(2, 4)), ("integers", whole, whole * 0)):
    show("less " + name, (one < two).long())
    show("at most " + name, (one <= two).long())
    show("more " + name, (one > two).long())
    show("at least " + name, (one >= two).long())
    show("equal " + name, (one == two).long())
    show("unequal " + name, (one != two).long())
show("masked", b.masked_fill(b < 0, 9.0))
show("masked integers", whole.masked_fill(whole == 2, 7))
show("tril", torch.tril(torch.ones(3, 4, device=device)))
show("cat", torch.cat((b, b[:1]), dim=0))
show("columns", torch.cat((b, b[:, :1]), dim=1))
values, indices = torch.topk(b, 2)
show("topk", values)
show("indices", indices)
show("argmax", torch.argmax(b, dim=-1))
show("softmax", F.softmax(a, dim=-1))
show("softmax of infinity", F.softmax(infinite[:1], dim=-1))
show("softmax of many", F.softmax(wide, dim=-1))
show("exp", torch.exp(b))
show("gelu", F.gelu(wide))
show("gelu tanh", F.gelu(wide, approximate="tanh"))
show("relu", F.relu(wide))
show("norm", F.layer_norm(b, (4,), eps=1e-5))
show("norm of many", F.layer_norm(wide, (84,)))
show("attention", F.scaled_dot_product_attention(a, a, a))
show("causal", F.scaled_dot_product_attention(a, a, a, is_causal=True))
show("loss", F.cross_entropy(b, torch.tensor([1, -1, 3], device=device), ignore_index=-1))
for size, step in ((8, 1), (8, 3), (7, 4)):
    parts = wide[:, : 3 * size * step].reshape(3, 3, step, size).contiguous().view(3, 3 * step, size)
    show(f"matmul {size} {step}", parts @ parts.transpose(1, 2).contiguous())
    show(f"causal {size} {step}", F.scaled_dot_product_attention(parts, parts, parts, is_causal=True))
    show(f"linear {size} {step}", F.linear(parts, parts[0, :3].contiguous(), b[0, :3]))
show("linear 8", F.linear(wide[:, :8], wide[:, :32].reshape(12, 8), wide[0, :12]))
show("filled", torch.zeros(2, 2, device=device).fill_(0.25))


class Net(nn.Module):
    def __init__(self):
        super().__init__()
        self.layers = nn.Sequential(nn.Linear(4, 6), nn.ReLU(), nn.Linear(6, 2, bias=False))
        self.norm = nn.LayerNorm(2)
        self.table = nn.Embedding(5, 4)
        self.register_buffer("offset", torch.ones(2))

    def forward(self, x):
        return self.norm(self.layers(x + self.table(torch.arange(3, device=x.device)))) + self.offset


net = Net().to(device)
show("net", net(b))
show("sample", torch.multinomial(F.softmax(b, dim=-1), num_samples=1))
grown = b[:, :1]
for step in range(4):
    grown = torch.cat((grown, grown[:, -1:] * 0.5), dim=1)
print("grown", grown.numel(), [int(value * 1000000) for value in grown.reshape(-1).tolist()])
