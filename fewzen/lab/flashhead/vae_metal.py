"""Use Metal's faster spatial convolutions for Wan's causal video layers."""

from types import MethodType

import torch
from torch.nn import functional


def packed_forward(
    self: torch.nn.Conv3d, x: torch.Tensor, cache_x: torch.Tensor | None = None
) -> torch.Tensor:
    """Map a causal time window to channels before spatial convolution."""
    # Fold each temporal kernel window into channels so Metal can run a 2D kernel.
    px, _, py, _, past, _ = self._padding
    if past and cache_x is not None:
        x = torch.cat((cache_x, x), dim=2)
        past -= cache_x.size(2)
    if past:
        # On torch 2.9.1 MPS, time-only F.pad can truncate 384 x 384 planes.
        # Build explicit zero frames instead, including for a partial cache.
        x = torch.cat((x.new_zeros((*x.shape[:2], past, *x.shape[3:])), x), dim=2)
    b, c, _, h, w = x.shape
    t = self.kernel_size[0]
    step = self.stride[0]
    span = x.size(2) - t + 1
    windows = torch.cat([x[:, :, k : k + span : step] for k in range(t)], dim=1)
    flat = windows.transpose(1, 2).contiguous().reshape(-1, t * c, h, w)
    y = functional.conv2d(
        flat, self.packed_kernel, self.bias, self.stride[1:], (py, px)
    )
    return y.view(b, -1, *y.shape[1:]).transpose(1, 2).contiguous()


def pack(layer: torch.nn.Conv3d) -> None:
    """Pack one frozen Wan layer once for reuse across the entire clip."""
    # The pinned Wan VAE uses ungrouped filters with no dilation. Retain the
    # original implementation for any other kernel layout.
    if layer.groups != 1 or layer.dilation != (1, 1, 1):
        return
    layer.packed_kernel = layer.weight.transpose(1, 2).flatten(1, 2).contiguous()
    layer.forward = MethodType(packed_forward, layer)
