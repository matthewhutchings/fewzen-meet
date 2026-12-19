"""Compare Apple GPU kernels with the float32 CPU implementations."""

import torch
from metal import PackedConv, sampler


@torch.inference_mode()
def check():
    torch.manual_seed(178)
    for width, n, c in [(64, 1, 32), (64, 22, 4), (32, 88, 4)]:
        sample = sampler(width)
        x = torch.randn(n, c, 16, width, width).half()
        g = (torch.rand(n, 16, width, width, 3) * 2.4 - 1.2).half()
        expected = torch.nn.functional.grid_sample(
            x.float(), g.float(), align_corners=False
        )
        actual = sample(x.to("mps"), g.to("mps")).cpu().float()
        torch.testing.assert_close(actual, expected, atol=0.003, rtol=0.001)
    for k in (1, 3, 7):
        m = torch.nn.Conv3d(4, 8, k, padding=k // 2).eval()
        x = torch.randn(2, 4, 16, 16, 16)
        expected = m(x)
        actual = PackedConv(m.to("mps"))(x.half().to("mps")).cpu().float()
        torch.testing.assert_close(actual, expected, atol=0.005, rtol=0.002)
    print("All sampling shapes and all depth kernels passed.")


if __name__ == "__main__":
    check()
