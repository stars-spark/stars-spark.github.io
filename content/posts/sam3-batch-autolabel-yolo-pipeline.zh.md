---
title: "基于 SAM3 批量预标注的边缘 YOLO 训练与数据闭环"
date: 2026-07-31T21:30:00+08:00
draft: false
tags: ["sam3", "yolo", "auto-labeling", "computer-vision", "edge-ai"]
cover: "/images/sam3-yolo/demo.jpg"
summary: "介绍基于 facebook/sam3 的本地批量预标注与复核工作台实现，分析镜面钢珠检测中的提示词选择、嵌套反光框抑制、源图级防泄漏划分以及 YOLO11/YOLO26 两阶段训练结果。"
---

在边缘目标检测任务中，主要工程瓶颈通常在数据标注与域适应阶段。在 [MaixCAM2 上部署自定义 YOLO11 模型](/zh/posts/maixcam2-yolo-deployment-guide/) 一文中，量化后的检测模型在 AX630C NPU 上的推理速度达到 `46.5 FPS`。但当现场光照变化、背景管道更换颜色，或目标滚动至管端暗角区域时，仅依赖公开数据集与三维合成数据训练的权重会出现明显漏检和误报。

本文整理自开源仓库 [steel-ball-yolo-edge-benchmark](https://github.com/stars-spark/steel-ball-yolo-edge-benchmark)，记录板端部署之前的数据标注与训练闭环。方案利用 `facebook/sam3` 的概念分割能力在本地批量生成候选框，经人工复核后写入 YOLO 标签，再结合源图隔离的增量数据集构建与两阶段微调完成模型迭代。

> [!SUMMARY]
> 以 `.cache/*.auto.json` 隔离自动候选与人工真值，用 `metal ball` 提示词配合几何包含抑制滤除镜面嵌套反光框；经 `d05–d12` 源图防泄漏增量迭代，YOLO11n 原型在 150 轮达到 `Precision 0.9860`、`Recall 0.8933`、`mAP@0.50 0.9084`（`mAP@0.50:0.95 0.8577`），INT8 量化部署至 MaixCAM2 实测 `46.5 FPS`。

![真实赛场环境下的多颗镜面钢珠检测效果](/images/sam3-yolo/demo.jpg)

## 流程结构与数据边界

将视觉基础模型引入目标检测训练时，直接把模型推理结果写入 `labels/*.txt` 会引入系统性噪声。镜面钢珠表面类似凸面镜，顶灯反光、阴影区域和金属螺丝都会引起基础模型的固定偏差；未经复核的伪标签直接进入训练后，轻量级 YOLO 权重会拟合这些误差。

为此，整套流程将自动候选与确认标签分目录隔离。离线预标注脚本只写入 `.cache/<stem>.auto.json`，仅当人工在本地网页界面完成核对与修正并触发保存后，结果才作为真值写入 `labels/<stem>.txt`。

![SAM3 批量预标注到边缘 YOLO 部署的五阶段数据闭环](/images/sam3-yolo/pipeline_architecture.png)

整条流水线包含五个环节。

1. 部署同构采图。除常规多视角采集外，使用电机扫杆脚本在四种补光档位和不同运动速度下采集管端帧，并将 `640×112` 的管道有效区域贴入 `640×480` 黑色画布，使训练图像与板端运行时 ROI 布局一致。
2. SAM3 离线批量预标注。在本地 CUDA 设备上以 FP16 精度加载 `facebook/sam3`，先通过文本提示批量输出候选框；针对镜面反射导致文本提示召回不足的帧，切换至单框图像示例接口检出同帧其余同类目标。
3. 本地人工复核。FastAPI 服务仅绑定 `127.0.0.1:8077`，前端加载图像时直接叠加缓存的候选框，修正后保存为单类别 YOLO 归一化坐标；纯背景干扰帧在清空误检后保存为空 `.txt` 文件。
4. 增量数据集修订 `d05–d12`。按正负样本分别配置采样权重，引入真实目标裁片 copy-paste、运动模糊与光度扰动，并按源图像名排除验证集对应的增强变体。
5. 两阶段 YOLO 训练与导出。先在公开与合成数据上建立几何先验，再使用复核后的现场数据微调，导出静态 ONNX 后交由 Pulsar2 量化编译。

## 提示词选择与镜面嵌套框抑制

在批量处理现场样本前，先通过 `annotation/sam3_labeler/phrase_sweep.py` 在 6 张留出实拍图上固定置信度阈值 `0.30`，对比了 6 组相近的英文提示词。实测结果与字面含义存在明显差异。

![SAM3 提示词实测扫描结果与镜面钢珠嵌套反光框抑制规则](/images/sam3-yolo/prompt_sweep_and_suppression.png)

| 候选提示词（`thr = 0.30`） | 6 张留出图总候选框数 | 命中图数 | 表现说明 |
| :--- | :---: | :---: | :--- |
| `ball` | `32` | `6/6` | 召回最高，但圆形反光与背景杂物误检多，复核删框成本高 |
| `metal ball` | `18` | `5/6` | 误检与召回较均衡，选定为批量预标注与工作台默认词 |
| `shiny metal ball` | `11` | `4/6` | 修饰词偏具体，暗角与弱光钢珠易漏检 |
| `silver ball` | `9` | `5/6` | 对彩色环境光倒影较敏感，召回下降 |
| `steel ball` | `2` | `2/6` | 虽与中文“钢珠”字面对应，但在 SAM3 中的召回偏低 |
| `ball bearing` | `0` | `0/6` | 模型倾向匹配完整轴承组件，单颗散珠无命中 |

在确定默认词为 `metal ball` 后，后处理阶段需要解决镜面反射导致的嵌套误检问题。金属球表面常将顶灯或镜头倒映为清晰圆斑，SAM3 容易在真实钢珠外框内部再输出一个小检测框，形成嵌套重叠。从成像几何看，相邻两颗真实钢珠仅可能发生局部遮挡，不会出现一颗被另一颗完整包围的情形。

基于这一约束，`sam3_backend.py` 在后处理中按面积降序遍历候选框，当某小框与已保留较大框的交集占自身面积达到 `80%` 且面积小于大框 `95%` 时，将其作为反射伪框剔除。

```python
NESTED_CONTAIN_TH = 0.80

def _suppress_nested(dets):
    order = sorted(
        range(len(dets)),
        key=lambda i: (dets[i][2] - dets[i][0]) * (dets[i][3] - dets[i][1]),
        reverse=True,
    )
    keep, kept_boxes = [], []
    for i in order:
        x1, y1, x2, y2, _s = dets[i]
        a = (x2 - x1) * (y2 - y1)
        nested = False
        for kx1, ky1, kx2, ky2 in kept_boxes:
            inter = max(0.0, min(x2, kx2) - max(x1, kx1)) * max(0.0, min(y2, ky2) - max(y1, ky1))
            ka = (kx2 - kx1) * (ky2 - ky1)
            if a > 0 and inter / a >= NESTED_CONTAIN_TH and a < 0.95 * ka:
                nested = True
                break
        if not nested:
            keep.append(dets[i])
            kept_boxes.append((x1, y1, x2, y2))
    keep.sort(key=lambda d: -d[4])
    return keep
```

当部分帧中钢珠倒映大面积暗色背景导致文本提示失效时，工作台通过 `autolabel_box` 调用 `Sam3Processor` 的 `input_boxes` 图像示例接口，由人工先标出一颗钢珠作为示例，再由模型检出同帧中外观一致的其余目标。

## 离线批处理与本地复核工作台

`facebook/sam3` 的 FP16 权重体积约 `1.7 GB`，在 Hugging Face 上受门控许可约束，首次运行前需接受模型协议并配置 `HF_TOKEN` 或完成 CLI 登录。Web 服务采用惰性加载策略，避免页面启动阶段阻塞在权重初始化。

面对新增批次的现场图像，先执行离线预标注，再启动本地复核界面。

```bash
python annotation/sam3_labeler/prelabel.py \
  --root ./workspace --text "metal ball" --thr 0.3

python annotation/sam3_labeler/server.py --root ./workspace
```

`prelabel.py` 遍历 `workspace/images/` 并将结果缓存至 `workspace/.cache/<stem>.auto.json`。访问 `http://127.0.0.1:8077` 切换图像时，前端直接渲染缓存候选框，无需在翻页过程中等待前向推理。复核操作分为三类。

- 候选框准确的样本，按 `S` 写入 `labels/<stem>.txt` 并切换至下一张；
- 存在漏检或误检的样本，手动拖拽补框或按 `Del` 删除误检框后再保存；
- 专门采集的纯背景干扰帧，例如螺丝头、反光支架与 PCB 焊点，清除误检候选框后同样按 `S` 写入 0 字节的空 `.txt` 文件。

空标签文件在后续数据集构建中承担明确语义。`build_d10_h_field.py` 将缺失 `.txt` 的图像视为未复核样本予以跳过，将存在空 `.txt` 的图像视为已确认负样本，以 `×3` 权重纳入训练集，并按每 10 张抽取 1 张的比例进入验证集。在训练阶段显式纳入困难负样本，比在部署阶段单纯调高置信度阈值更能抑制误报。

## 增量数据版本构建（`d05` 至 `d12`）

仅依靠少量现场实拍图直接训练检测器，泛化范围受限；但若将大量合成图像和离线增强图像与实拍图随机混合划分，既会稀释真实样本占比，也会使同一源图的原始帧与增强帧分别落入训练集和验证集，造成验证指标失真。

仓库将数据迭代拆分为 `d05` 至 `d12` 八个修订版本，每次迭代控制单一主要变化。

| 数据修订 | 引入的数据与策略 | 划分权重与防泄漏约束 |
| :--- | :--- | :--- |
| `d05` / `d06` | 基础集叠加 SAM3 辅助复核的早期现场图 | 每 5–6 张留 1 张验证；训练现场图权重 `×8` |
| `d07` | 基于已复核真实钢珠裁片的 copy-paste 合成 | 尺寸偏置 `14–56 px`；合成图仅入训练集（记录 `12,186` train / `1,187` val） |
| `d08` | 以受控运动模糊和失焦 copy-paste 替换锐利合成集 | 与 `d07` 保持相同基础划分，构成对照实验 |
| `d09` | 引入曝光、色偏、对比度、暗角与眩光光度增强 | 增强样本仅进入训练集 |
| `d10` | 车载实拍集，记录 `303` 张图像，含空标签困难负样本 | 正样本 `×8`、负样本 `×3`，分别按 1/6 与 1/10 留作验证 |
| `d11` | 电机自动扫杆端区集（部署同构 ROI）及离线光度增强 | 正样本 `×6`，按 1/8 留验证；按源图前缀剔除验证源的增强图 |
| `d12` | 最终绿色 PPR 管道部署域及离线光度增强 | 绿色域正样本 `×8`，按 1/8 留验证；维持源图前缀隔离 |

两项具体实现直接关系到小目标召回与跨场地泛化表现。

其一是真实裁片 copy-paste 的尺寸偏置。与三维渲染的理想镀铬球相比，直接从已复核现场图中裁剪带有真实环境倒影的钢珠，配合内接椭圆高斯羽化掩码合成至无球背景，更能反映真实光学特征。`gen_copypaste.py` 将 `86%` 的粘贴直径采样权重分配在 `14–56 px` 区间，其中 `14–24 px` 占 `30%`、`24–34 px` 占 `32%`、`34–56 px` 占 `24%`，重点弥补远距离小目标的样本不足。

其二是源图级验证隔离。离线光度增强脚本 `augment_photometric.py` 会将 `<stem>.jpg` 派生为 `<stem>_a0.jpg`、`<stem>_a1.jpg` 等变体。在 `build_d11_sweep.py` 与 `build_d12_green.py` 生成清单时，脚本先切分出验证源图集合 `val_stems`，再按 `stem.rsplit("_a", 1)[0] not in val_stems` 过滤增强目录，防止验证样本以不同亮度或模糊形式进入训练集。

## YOLO 训练配置与收敛结果

训练入口 `training/train.py` 依据镜面球体的光学与几何特性设定增广参数。由于球面反射受环境色温与光照强度影响较大，且球体具备旋转对称性，脚本为颜色抖动和旋转设置了较宽的范围，包括 `hsv_h=0.03`、`hsv_s=0.9`、`hsv_v=0.6`、`degrees=180.0` 及随机擦除 `erasing=0.4`。相对地，球体在正常镜头投影下近似正圆，因此将 `shear=0.0` 与 `perspective=0.0` 设为零，避免产生偏离物理形态的椭圆畸变样本。

训练采用 `AdamW` 优化器与余弦学习率衰减，初始学习率 `0.002`，预热 5 轮，开启 `amp=True` 混合精度，并通过 `close_mosaic=15` 在最后 15 轮关闭马赛克拼接，使模型在收敛末期回归真实单图尺度分布。

```bash
# YOLO11n 原型训练（640 输入，150 轮）
python training/train.py \
  --model yolo11n.pt --data data/ball-d05/ball.yaml \
  --imgsz 640 --epochs 150 --batch -1 --name ball-y11-r02

# YOLO26n 增量连续微调（1024 输入，d10 -> d11 -> d12）
bash training/stages/train_y26_d10_r01.sh weights/v9_best.pt data/ball-d10/ball.yaml runs
bash training/stages/train_y26_d11_r01.sh runs/ball-y26-d10-r01-s1024/weights/best.pt data/ball-d11/ball.yaml runs
bash training/stages/train_y26_d12_r01.sh runs/ball-y26-d11-r01-s1024/weights/best.pt data/ball-d12/ball.yaml runs
```

下图根据仓库归档的 `results/yolo11/results.csv` 绘制，对应 `ball-y11-r02` 原型的 150 轮训练过程。

![YOLO11n 150 轮训练验证指标与损失收敛曲线](/images/sam3-yolo/yolo_training_curves.png)

第 135 轮关闭 Mosaic 后，训练与验证的 `box_loss` 和 `cls_loss` 均出现明显的阶梯下降，收敛末期验证损失略低于训练损失，未出现过拟合。第 150 轮收敛指标如下表所示。

| 指标（`ball-y11-r02`，Epoch 150） | 实测数值 |
| :--- | :---: |
| Precision | `0.9860` |
| Recall | `0.8933` |
| `mAP@0.50` | `0.9084` |
| `mAP@0.50:0.95` | `0.8577` |
| Train / Val Box Loss | `0.4440` / `0.4080` |
| Train / Val Cls Loss | `0.3613` / `0.3501` |

关于实验归档边界，需要说明的是 `ball-y11-r02` 的完整训练日志、权重及 MaixCAM2 实测 `46.5 FPS` 的转换配置均已保存在仓库中；后续面向绿色 PPR 管道域的 `YOLO26` 连续微调（`d10` 至 `d12`）保留了阶段脚本与最终部署的 `ball_v12` 双 AXModel，但原始训练日志未留在本地归档中，故本文不补充 `YOLO26` 的验证 mAP 数值。

模型导出静态 ONNX、100 张实拍校准集量化及 Pulsar2 编译上板的具体步骤见 [在 MaixCAM2 上部署自定义 YOLO11 模型](/zh/posts/maixcam2-yolo-deployment-guide/)。文中涉及的预标注服务、数据构建脚本与单元测试代码托管于 [steel-ball-yolo-edge-benchmark](https://github.com/stars-spark/steel-ball-yolo-edge-benchmark)。
