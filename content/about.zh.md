---
title: "关于"
url: "/zh/about/"
showtoc: false
---

你好，我是 [stars-spark](https://github.com/stars-spark)，一名正在学习计算机体系结构与大模型推理系统的本科生。

目前主要关注长上下文推理中的存储层次与硬件效率问题，包括 KV cache 的 NVMe/SSD 分层卸载、底层 I/O 路径优化、GPU 计算与 PCIe 数据搬运的并发干扰以及请求调度。这个小站用作公开的个人研究与工程作品集，记录平时读论文、做实测、写开源工具以及带队参加学科竞赛沉淀下来的工作，如有疏漏欢迎指正。

### 独立开源工具

- [kv-offload-bench](https://github.com/stars-spark/kv-offload-bench)，独立开发的 C++20 / CUDA KV 缓存落盘基准与审计工具，支持 `io_uring`、`libaio`、`O_DIRECT` 等 6 种原生后端与 7 套上游引擎适配器，定位了 LMCache 小块元数据瓶颈与消费级 NVMe 队列过载拐点。
- [cuda-overlap-bench](https://github.com/stars-spark/cuda-overlap-bench)，独立开发的 C++20 / CUDA 并发干扰测量套件，用稳态钳位法量化 LLM 算子与 PCIe DMA / NVMe 预取的竞争，并自动审计 5 类 CUDA 异步重叠陷阱。
- [asw-spc-rice-counting](https://github.com/stars-spark/asw-spc-rice-counting)，独立开发的粘连目标计数评测仓库，对比零可学习参数的尺度自标定分水岭与 SAM 3 伪标签蒸馏 27 万参数 U-Net。
- [steel-ball-yolo-edge-benchmark](https://github.com/stars-spark/steel-ball-yolo-edge-benchmark)，独立开发的本地 `facebook/sam3` 批量预标注复核工作台与边缘 YOLO11 / YOLO26 两阶段训练流水线。

### 上游开源参与

在阅读与测试开源推理和传输系统源码的过程中，提交并推进了若干性能与正确性修复，涉及 [Mooncake](https://github.com/kvcache-ai/Mooncake)、[FlexKV](https://github.com/taco-project/FlexKV)、[LMCache](https://github.com/LMCache/LMCache)、[ktransformers](https://github.com/kvcache-ai/ktransformers)、[NIXL](https://github.com/ai-dynamo/nixl)、[SGLang](https://github.com/sgl-project/sglang)、[llama.cpp](https://github.com/ggml-org/llama.cpp) 以及 [LLMServingSim](https://github.com/casys-kaist/llmservingsim)。

### 学科竞赛（均任队长）

- 2026 年第十三届全国大学生物联网设计竞赛（国家级 A 类），任队长，凭云边协同视觉水位监测与闭环控制系统 CloudRuler v1.4 获华东赛区一等奖与全国总决赛一等奖。
- 2026 年美国大学生数学建模竞赛（MCM，国际级），任队长，C 题获 Meritorious Winner（国际一等奖，前约 `8.5%`）。

### 从哪里开始读

如果时间有限，可以按兴趣方向直接看以下几篇代表记录：

- 推理系统与硬件实测：[GPU 计算与 PCIe 异步传输真的能免费重叠吗](/zh/posts/cuda-overlap-bench-findings/)、[大模型 KV 缓存 NVMe 落盘实测分析](/zh/posts/kv-offload-bench-nvme-findings/)
- 边缘视觉与算法对比：[粘连米粒计数，尺度自标定分水岭与 SAM 3 蒸馏小模型对比](/zh/posts/touching-rice-grain-counting/)、[基于 SAM3 批量预标注的边缘 YOLO 训练与数据闭环](/zh/posts/sam3-batch-autolabel-yolo-pipeline/)
- 完整系统工程与建模竞赛：[云尺观澜低功耗视觉水位监测与闭环控制系统](/zh/posts/cloudruler-iot-water-level-system/)、[2026 美赛 C 题贝叶斯隐变量反演与三层安全网设计](/zh/posts/mcm-2026-problem-c-dwts-modeling/)

### 联系

- GitHub：[github.com/stars-spark](https://github.com/stars-spark)
- X：[@JackLee450530](https://x.com/JackLee450530)
- 邮箱：[3560701871lijiale@gmail.com](mailto:3560701871lijiale@gmail.com)
