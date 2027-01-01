---
title: "电赛视觉常用指南，在 MaixCAM2 上部署自定义 YOLO11 模型"
date: 2026-08-29T13:55:00+08:00
draft: false
tags: ["maixcam2", "yolo", "edge-ai", "nuedc"]
cover: "/images/maixcam2/maixcam2-runtime-ui.jpg"
summary: "面向全国大学生电子设计竞赛视觉题的 MaixCAM2 部署实录，涵盖 ONNX 导出、输出节点截断、Pulsar2 INT8 双模型编译、MUD 配置、MaixPy 板端 46.5 FPS 运行与串口联调。"
---

全国大学生电子设计竞赛的视觉与控制结合题，比如滚球、追踪、巡线加目标定位，近两年越来越多人选 MaixCAM2。它板载 AX630C NPU，自带屏幕和摄像头，板端直接写 MaixPy，通过串口就能把目标坐标发给 MSPM0G3507 或 STM32 主控，比自己从零配嵌入式 Linux 省出很多时间。

这篇教程整理自我在 2026 电赛 H 题里实际跑通的工程 [steel-ball-yolo-edge-benchmark](https://github.com/stars-spark/steel-ball-yolo-edge-benchmark)。整套链路从电脑端导出静态 ONNX 开始，经过 100 张真实场景图 INT8 校准和 Pulsar2 6.0 编译，最后在 MaixCAM2 上用 640×480 分辨率跑完采集、检测和显示，现场实测 46.5 FPS。

![2026 电赛 H 题整车与滚球平台](/images/maixcam2/h-topic-vehicle-platform.jpg)

动手之前建议先把 Sipeed 的两份官方文档开在旁边对照，板端固件和工具链版本更新时，参数和命令行以官方为准。

- [MaixCAM2 模型转换官方文档](https://wiki.sipeed.com/maixpy/doc/zh/ai_model_converter/maixcam2.html)，包含 Pulsar2 Docker 镜像获取、编译环境搭建和转换步骤。
- [MaixPy 官方文档总览](https://wiki.sipeed.com/maixpy/doc/zh/index.html)，可以查 `nn.YOLO11`、`nn.YOLO26`、`camera`、`display` 和 `uart` 的最新接口。

## 先把权重导出成静态 ONNX 并核对截断节点

电脑上训练出来的 `.pt` 权重不能直接丢进板子。AX630C NPU 要求输入尺寸固定，而且检测头后面的解码和 NMS 不适合在 NPU 里跑，需要把网络在检测头输出处截断，把后处理留给板端 MaixPy 在 CPU 上完成。

MaixCAM2 常用输入分辨率是 640×480。导出时注意 Ultralytics 的 `imgsz` 顺序是高在前、宽在后，同时关掉动态尺寸并打开图简化。仓库里的 `training/export_onnx.py` 做法如下。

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

这里有一个电赛通宵时最容易踩的坑。不同版本 Ultralytics 导出的检测头节点名字可能不一样，千万不要直接照抄网上文章里的节点名。导出后先用 `onnx` 把 `model.23` 附近的输出节点逐条打印出来确认。我这版 YOLO11n 实际需要保留的两个输出边界是 `/model.23/dfl/conv/Conv_output_0` 和 `/model.23/Sigmoid_output_0`。

## 用 Pulsar2 6.0 校准并编译 NPU 与 VNPU 双模型

MaixCAM2 运行时需要同时准备两份 `.axmodel`，分别对应 NPU2 和 NPU1 虚拟模式，这样不管系统当前是否占用了一半 NPU 资源，板端都能正常加载。

量化校准集决定了板端精度会不会掉。准备 100 张从 MaixCAM2 实拍出来的训练图打成 `images.tar`，尽量覆盖比赛现场会遇到的反光、暗角和边缘位置。千万别拿网上找的通用图片去校准，现场光照一变，INT8 量化后的置信度会明显下滑。

在官方 Pulsar2 Docker 容器里，我用 `deploy/maixcam2/yolo11/pulsar2/convert_inside_docker.py` 自动完成截断、简化、打包和双模型编译。核心编译配置 `yolo11_npu.json` 的关键段落如下。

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

编译虚拟模式时，把 `npu_mode` 改成 `NPU1` 再跑一次即可。命令行目标硬件填 `AX620E`，最后检查编译日志里的余弦相似度，只要过 0.9 以上，INT8 量化损失通常在可接受范围内。

## 写一份 MUD 描述文件放进板子

编译完成后，你会得到 `ball_v2_npu.axmodel` 和 `ball_v2_vnpu.axmodel` 两个文件。在同目录下新建一份 `ball_v2.mud`，告诉 MaixPy 怎么加载和归一化。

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

把这 3 个文件一起拷进 MaixCAM2 的 `/root/models/` 目录，文件必须放在同一层，否则 `.mud` 找不到相对路径下的 `.axmodel`。如果你用的是 YOLO26，只需按相同思路编译并把 `model_type` 换成 `yolo26`，板端用 `nn.YOLO26` 加载即可。

## 板端 MaixPy 运行与电赛现场调参

模型放好之后，板端几行 MaixPy 就能跑出实时检测画面。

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

这套配置在 640×480 分辨率、关闭双缓冲 `dual_buff=False` 下，完成读取、推理和屏幕显示一共跑出 46.5 FPS。板端实拍运行界面见下图。

![MaixCAM2 板端钢珠检测与控制运行界面](/images/maixcam2/maixcam2-runtime-ui.jpg)

真正到电赛现场联调时，有三个细节比换更大的模型管用。

- 远距离小目标不要死守 0.5 置信度。我在留出集上统计过，0 到 16 像素档的小钢珠中位置信度只有 0.390，阈值设 0.5 会直接漏掉一半目标。把 `conf_th` 降到 0.25 后，小目标召回从 0.70 提到 0.80。零星误检交给连续 5 帧里命中至少 3 帧的多帧投票去滤掉，效果比硬抬阈值稳得多。
- 相邻目标容易重叠时，不要把 NMS 的 `iou_th` 压太低。验证集实测 `iou_th=0.7` 的召回 0.937 高于 `0.5` 的 0.928，压太低会把紧挨着的真目标当重复框删掉。
- 串口协议尽量做成定长带校验帧。我们在 `deploy/maixcam2/yolo11/main.py` 里用 `/dev/ttyS4` 的 A21 和 A22 引脚，以 9600 波特率发 11 字节帧，帧头 `0xCC`、画面宽高、目标坐标、前 9 字节异或校验和帧尾 `0xDD`，主控端解析起来非常省心。

整套脚本、Pulsar2 配置、MUD 样例和后续 YOLO26 最小运行时都在 [steel-ball-yolo-edge-benchmark](https://github.com/stars-spark/steel-ball-yolo-edge-benchmark) 里开源，准备电赛视觉题的同学可以直接拿去改模型路径和标签名。
