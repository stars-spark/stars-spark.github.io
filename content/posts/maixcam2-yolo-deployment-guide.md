---
title: "Deploying Custom YOLO11 Models on MaixCAM2 for Robotics & Electronics Contests"
date: 2027-01-01T14:56:00+08:00
draft: false
tags: ["maixcam2", "yolo", "edge-ai", "nuedc"]
cover: "/images/maixcam2/maixcam2-runtime-ui.jpg"
summary: "A practical guide to deploying custom YOLO11/YOLO26 detectors on MaixCAM2 (AX630C NPU) for vision-control contests: ONNX export, head trimming, Pulsar2 INT8 compilation, MUD setup, 46.5 FPS MaixPy inference, and UART telemetry."
---

For vision-guided robotics and National Undergraduate Electronics Design Contest (NUEDC) tasks — ball balancing, target tracking, and real-time coordinate feedback — **MaixCAM2** has become a go-to module. Its AX630C NPU runs quantized YOLO models at high frame rates, MaixPy lets you iterate in Python directly on the device, and a single UART wire feeds target coordinates straight into an MCU such as MSPM0G3507 or STM32.

This walkthrough comes from my 2026 NUEDC Problem H vision pipeline in [steel-ball-yolo-edge-benchmark](https://github.com/stars-spark/steel-ball-yolo-edge-benchmark). Starting from a trained PyTorch checkpoint, it covers static ONNX export, 100-image INT8 calibration with Pulsar2 6.0, dual NPU/VNPU `.axmodel` compilation, and on-device MaixPy execution measured at **46.5 FPS** (`640×480`, `read + detect + show`).

![2026 NUEDC Problem H vehicle and ball-rolling platform](/images/maixcam2/h-topic-vehicle-platform.jpg)

Keep Sipeed's official documentation open alongside this guide in case firmware or Pulsar2 flags change in newer releases:

- [MaixCAM2 Official Model Converter Guide](https://wiki.sipeed.com/maixpy/doc/en/ai_model_converter/maixcam2.html) — Pulsar2 Docker setup, quantization workflow, and platform flags.
- [MaixPy Official Documentation](https://wiki.sipeed.com/maixpy/doc/en/index.html) — up-to-date API reference for `nn.YOLO11`, `nn.YOLO26`, `camera`, `display`, and `uart`.

## 1. Export a static ONNX graph and verify cut nodes

The AX630C NPU requires fixed input shapes and executes only the neural network backbone and neck. Detection-head decoding and NMS run on the CPU inside MaixPy, so you need to trim the post-processing tail off the exported ONNX graph.

MaixCAM2's standard input resolution is `640×480`. Note that Ultralytics expects `[height, width]` in `imgsz`:

```python
from ultralytics import YOLO

model = YOLO("yolo11n_ball_v2.pt")
model.export(
    format="onnx",
    imgsz=[480, 640],
    dynamic=False,
    simplify=True,
    opset=17,
)
```

Do not copy cut-node names blindly from older tutorials. Different Ultralytics versions rename layers inside `model.23`. Always inspect the exported graph first (see `training/export_onnx.py`). For our YOLO11n checkpoint, the two required cut boundaries were `/model.23/dfl/conv/Conv_output_0` and `/model.23/Sigmoid_output_0`.

## 2. INT8 calibration and dual NPU/VNPU compilation in Pulsar2 6.0

MaixCAM2 expects two compiled `.axmodel` binaries — one for `NPU2` (full NPU) and one for `NPU1` (virtual NPU mode) — so the runtime can fall back cleanly when other hardware pipelines share the chip.

Calibration data matters more than most people expect. Pack 100 real images captured on MaixCAM2 under actual lighting, glare, and edge angles into `images.tar`. Generic web photos lead to noticeable INT8 confidence drops on the contest floor.

Inside the official Pulsar2 Docker container, `deploy/maixcam2/yolo11/pulsar2/convert_inside_docker.py` trims the ONNX graph, packs the calibration tar, and builds both `.axmodel` files. The key sections of `yolo11_npu.json`:

```json
{
  "model_type": "ONNX",
  "npu_mode": "NPU2",
  "quant": {
    "input_configs": [
      {
        "tensor_name": "images",
        "calibration_dataset": "/data/tmp_images/images.tar",
        "calibration_format": "Image",
        "calibration_size": 100,
        "calibration_mean": [0, 0, 0],
        "calibration_std": [255, 255, 255]
      }
    ],
    "calibration_method": "MinMax",
    "precision_analysis": true
  },
  "output_processors": [
    {
      "tensor_name": "/model.23/dfl/conv/Conv_output_0",
      "dst_perm": [0, 2, 3, 1]
    },
    {
      "tensor_name": "/model.23/Sigmoid_output_0"
    }
  ],
  "compiler": {
    "check": 3,
    "check_mode": "CheckOutput",
    "check_cosine_simularity": 0.9
  }
}
```

Switch `npu_mode` to `NPU1` for the VNPU build, target hardware `AX620E`, and check that the reported cosine similarity stays above `0.9`.

## 3. Write the `.mud` descriptor and copy to the device

Place `ball_v2_npu.axmodel`, `ball_v2_vnpu.axmodel`, and `ball_v2.mud` together in `/root/models/` on MaixCAM2:

```ini
[basic]
type = axmodel
model_npu = ball_v2_npu.axmodel
model_vnpu = ball_v2_vnpu.axmodel

[extra]
model_type = yolo11
type = detector
input_type = rgb
labels = ball

input_cache = true
output_cache = true
input_cache_flush = false
output_cache_inval = true

mean = 0,0,0
scale = 0.00392156862745098, 0.00392156862745098, 0.00392156862745098
```

For YOLO26 models, follow the same dual-model layout, set `model_type = yolo26`, and load with `nn.YOLO26`.

## 4. On-device MaixPy inference and contest-floor tuning

Once the files are in `/root/models/`, live detection takes only a few lines of MaixPy:

```python
from maix import camera, display, image, nn

detector = nn.YOLO11(model="/root/models/ball_v2.mud", dual_buff=False)
cam = camera.Camera(detector.input_width(), detector.input_height(), detector.input_format())
disp = display.Display()

while True:
    img = cam.read()
    objs = detector.detect(img, conf_th=0.25, iou_th=0.7)
    for obj in objs:
        img.draw_rect(obj.x, obj.y, obj.w, obj.h, color=image.COLOR_RED)
    disp.show(img)
```

At `640×480` with `dual_buff=False`, this loop ran at **46.5 FPS** including camera capture, NPU inference, and display output.

![MaixCAM2 on-device detection and control UI](/images/maixcam2/maixcam2-runtime-ui.jpg)

Three practical tuning lessons from contest testing mattered more than switching to a heavier backbone:

- **Lower `conf_th` for tiny distant targets and pair it with multi-frame voting.** On our holdout set, small steel balls in the `0–16 px` band had a median confidence of `0.390`, so a default `0.5` threshold dropped half of them. Lowering `conf_th` to `0.25` raised recall from `0.70` to `0.80`, while requiring a detection to appear in at least 3 of the last 5 frames filtered out transient false positives.
- **Keep `iou_th` high when targets cluster closely.** Setting NMS `iou_th=0.7` achieved `0.937` validation recall versus `0.928` at `0.5`; lower values suppressed real adjacent targets as duplicates.
- **Use a fixed-length checksummed UART frame for the MCU.** In `deploy/maixcam2/yolo11/main.py`, `/dev/ttyS4` (pins `A21`/`A22`, `9600` baud) sends an 11-byte frame (`0xCC + W + H + X + Y + BCC + 0xDD`), making MCU-side parsing deterministic and easy to debug.

The complete export script, Pulsar2 configs, MUD templates, and YOLO26 runtime are open-sourced in [steel-ball-yolo-edge-benchmark](https://github.com/stars-spark/steel-ball-yolo-edge-benchmark).
