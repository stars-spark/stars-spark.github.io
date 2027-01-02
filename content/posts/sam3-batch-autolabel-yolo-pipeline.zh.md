---
title: "用 SAM3 批量预标注样本并训练边缘 YOLO，钢珠检测数据闭环实录"
date: 2026-07-31T21:30:00+08:00
draft: false
tags: ["sam3", "yolo", "auto-labeling", "computer-vision", "edge-ai"]
cover: "/images/sam3-yolo/demo.jpg"
summary: "记录如何把 facebook/sam3 改造成本机批量预标注与人工复核工作台，解决镜面钢珠提示词飘移、反光框中框与增强集数据泄漏问题，跑通从现场采图、SAM3 预标、增量数据版本 d05-d12 到 YOLO11/YOLO26 边缘训练的完整工程闭环。"
---

做边缘端目标检测，真正拖慢进度的往往在于数据标注与域适应。在后一篇 [MaixCAM2 上部署自定义 YOLO11 模型](/zh/posts/maixcam2-yolo-deployment-guide/) 里，我们把量化后的模型跑到了 `46.5 FPS`。但板端推理跑得再快，现场灯光一变、管道换个颜色、或者小球滚到端盖附近，原来靠公开图和合成图训出来的权重就会开始漏检和误报。

这篇文章回到板端部署之前的那一半工程，整理自开源仓库 [steel-ball-yolo-edge-benchmark](https://github.com/stars-spark/steel-ball-yolo-edge-benchmark)。核心做法是用 `facebook/sam3` 的 Promptable Concept Segmentation 能力，把原本耗时最长的手工画框压缩成“本机批量预标注 + 人工快速修框”，再接上严格按源图隔离的增量数据构建与两阶段 YOLO 训练。

![真实赛场环境下的多颗镜面钢珠检测效果](/images/sam3-yolo/demo.jpg)

## 整体闭环，让 SAM3 做候选、让人做真值

把视觉基础模型接入目标检测训练，最容易踩的坑是直接把模型输出原样写成 YOLO 标签丢进训练器。金属钢珠表面像一面凸面镜，强反光、暗角、端盖阴影和螺丝反光都会让基础模型产生系统性偏差。如果未加复核就把这些误检和漏检当成真值，轻量级 YOLO 会很快把老师的坏习惯学走。

因此整条链路把“自动候选”和“已确认标签”物理拆开。离线脚本先把候选框写进 `.cache/<stem>.auto.json`，只有经过人在浏览器工作台增删、微调并按下保存之后，才落盘成 `labels/<stem>.txt`。

![SAM3 批量预标注到边缘 YOLO 部署的五阶段数据闭环](/images/sam3-yolo/pipeline_architecture.png)

五个阶段各守一道边界。

1. **部署同构采图**。不仅拍普通多角度场景，还用电机扫杆脚本在四种补光和不同运动速度下自动采集端区帧，直接裁出 `640×112` 管道带并贴到 `640×480` 黑底，保证训练输入和板端运行时看到相同的画面结构。
2. **SAM3 批量预标注**。本机单卡 FP16 加载 `facebook/sam3`，先跑文本提示批量生成候选框；遇到镜面反射怪异、文本提示召回不足的帧，切到单框图像示例模式补捞同类目标。
3. **本机工作台人工复核**。FastAPI 服务只监听 `127.0.0.1:8077`，浏览器打开即显示蓝色预标框，快捷键修完直接保存成 YOLO 归一化坐标；纯背景图显式写入空 `.txt`，保留困难负样本。
4. **增量数据修订 `d05–d12`**。按正负样本分别加权，叠加真实裁片 copy-paste、运动模糊与光度扰动，并按源图名把验证集对应的增强样本一并剔除。
5. **两阶段 YOLO 训练与导出**。先用公开和合成数据建立几何先验，再用复核后的现场数据微调，配合“强色彩抖动 + 零剪切透视”的增广策略，导出静态 ONNX 交给 Pulsar2 量化。

## 为什么选 `metal ball`，以及怎么干掉反光“框中框”

在真正批量跑几百张现场图之前，我先写了 `annotation/sam3_labeler/phrase_sweep.py`，在 6 张留出实拍图上固定阈值 `0.30`，把 6 个直觉上相近的英文提示词扫了一遍。结果和字面直觉反差很大。

![SAM3 提示词实测扫描结果与镜面钢珠嵌套反光框抑制规则](/images/sam3-yolo/prompt_sweep_and_suppression.png)

| 候选提示词（`thr = 0.30`） | 6 张留出图总候选框数 | 命中图数 | 工程表现与取舍 |
| :--- | :---: | :---: | :--- |
| `ball` | `32` | `6/6` | 召回最高，但圆形反光与背景杂物误检多，人工删框慢 |
| `metal ball` | `18` | `5/6` | 误检与召回较平衡，定为工作台和批量预标默认词 |
| `shiny metal ball` | `11` | `4/6` | 修饰词偏长后暗角钢珠容易漏检 |
| `silver ball` | `9` | `5/6` | 在偏色环境光下对倒影敏感，召回下降 |
| `steel ball` | `2` | `2/6` | 最贴近中文“钢珠”字面，但在 SAM3 里召回反而不佳 |
| `ball bearing` | `0` | `0/6` | 易被理解成完整轴承组件，单颗散珠零命中 |

这个扫描解释了为什么不能拍脑袋选词。换成别的工业零件或自定义目标时，先拿 5 到 10 张留出图扫一轮提示词，通常五分钟就能省掉后面数小时的返工。

提示词定下来之后，马上遇到第二个现场特有问题。镜面钢珠会把天花板灯盘或镜头倒映成一个清晰的小圆斑，SAM3 时常在真实钢珠大框里面再套一个小框，形成“回”字形嵌套检测。相邻的两颗真钢珠在透视下只会局部重叠，几乎不会出现一颗完整落进另一颗内部的情况。基于这一几何约束，`sam3_backend.py` 在后处理阶段按面积从大到小遍历候选框，把被更大框包含比例达到 `80%` 且面积小于大框 `95%` 的内部小框直接滤掉。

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

遇到某张图里的钢珠倒映出整片暗色背景、连 `metal ball` 也漏检时，工作台还接通了 `Sam3Processor` 的 `input_boxes` 示例推理接口 `autolabel_box`。人工在图上拖出其中一个钢珠的框，SAM3 就能把同张图里外观相似的其余钢珠一次性找齐。

## 批量预标注与本机人工复核怎么配合最快

`facebook/sam3` 权重在 FP16 下约 `1.7 GB`，属于 Hugging Face 门控模型，首次使用需先在页面接受许可并配置 `HF_TOKEN` 或登录 CLI。工作台把模型加载做成惰性初始化，打开网页不用等模型进显存。

真正处理新拍回来的几百帧图片时，先在命令行跑一遍离线批处理：

```bash
python annotation/sam3_labeler/prelabel.py \
  --root ./workspace --text "metal ball" --thr 0.3

python annotation/sam3_labeler/server.py --root ./workspace
```

`prelabel.py` 遍历 `workspace/images/`，把每张图的候选框提前算好写进 `workspace/.cache/<stem>.auto.json`。随后打开 `http://127.0.0.1:8077`，浏览器切到哪张图就立刻浮出缓存好的蓝色候选框，没有等待推理的停顿感。复核节奏只剩三件事：

- 框得准的图，直接按 `S` 写入 `labels/<stem>.txt` 并自动跳下一张；
- 漏掉的小球拖一下补框，点选误检框按 `Del` 删除；
- 故意拍进来对抗误报的纯背景图，包含螺丝头、反光支架和 PCB 焊点，清掉误检后同样按 `S` 保存，生成 0 字节的空 `.txt` 文件。

空标签文件这一步很容易被忽略。在后续的数据构建脚本 `build_d10_h_field.py` 里，程序会区分两种状态：如果连 `.txt` 都不存在，视为尚未复核并直接跳过；如果存在空 `.txt`，则视为已复核负样本，按权重 `×3` 编入训练集，并按每 10 张抽 1 张的比例进入验证集。把困难负样本显式喂给 YOLO，比事后在推理端硬抬置信度阈值管用得多。

## 从 `d05` 到 `d12`，小样本现场图如何不泄漏、不偏科

只靠几十上百张复核后的现场图直接训检测器，泛化边界仍然很窄；但把大量合成图和增强图一锅烩进去，又容易把少量现场图淹没，或者把同一张源图的原图和增强图分别分进训练集与验证集，导致验证 mAP 虚高。

仓库里把数据演进拆成了 `d05` 到 `d12` 八个明确修订，每一步只改变一个主要变量：

| 数据修订 | 引入的数据与策略 | 划分权重与防泄漏措施 |
| :--- | :--- | :--- |
| `d05` / `d06` | 基础集叠加 SAM3 辅助复核的早期现场图 | 每 5–6 张留 1 张验证；训练现场图重复 `×8` |
| `d07` | 从真实已标图中抠出钢珠做 copy-paste 合成 | 按弱尺寸段偏置 `14–56 px`；合成图仅进训练（记录 `12,186` train / `1,187` val） |
| `d08` | 用受控运动模糊和失焦 copy-paste 替换锐利合成集 | 与 `d07` 共享同一基础划分，做对照实验 |
| `d09` | 增加曝光、色偏、对比度、暗角与眩光光度增强 | 增强样本仅进入训练集 |
| `d10` | 车载实拍集（脚本记录 `303` 图，含空标签困难负样本） | 正样本 `×8`、负样本 `×3`，分别每 6 / 10 张留验证 |
| `d11` | 电机自动扫杆端区集（部署同构 ROI）及离线光度增强 | 正样本 `×6`，每 8 张留验证；按源图前缀剔除验证源的增强图 |
| `d12` | 最终绿色 PPR 管道部署域及离线增强 | 绿色域正样本 `×8`，每 8 张留验证；继续按源图前缀防泄漏 |

其中有两段工程细节对小目标和换场地泛化作用最直接。

第一是**真实裁片 Copy-Paste 的尺寸偏置**。相比纯三维渲染的镀铬球，直接从复核好的真实照片里按检测框抠出带真实环境倒影的钢珠，用内接椭圆高斯羽化掩码贴到无球背景上，跨域迁移效果好得多。`gen_copypaste.py` 把粘贴直径权重集中压在 `14–56 px` 区间，其中 `14–24 px` 占 `30%`、`24–34 px` 占 `32%`、`34–56 px` 占 `24%`，专门补强远距离和小目标召回。

第二是**源图级验证隔离**。离线光度增强脚本 `augment_photometric.py` 会把原图 `<stem>.jpg` 生成 `<stem>_a0.jpg`、`<stem>_a1.jpg` 等变体，在 `build_d11_sweep.py` 和 `build_d12_green.py` 构建列表时，先切出验证源图集合 `val_stems`，再通过 `stem.rsplit("_a", 1)[0] not in val_stems` 过滤增强目录，确保验证集里的每一帧都不会以换过亮度或模糊的形式偷偷出现在训练集里。

## YOLO 训练配方与实测收敛曲线

数据备齐后，训练脚本 `training/train.py` 面向镜面球物理特征做了一组很有针对性的增广取舍。钢珠倒影的颜色和明暗随环境千变万化，而且球体旋转对称，所以把 `hsv_h=0.03`、`hsv_s=0.9`、`hsv_v=0.6`、`degrees=180.0` 和随机擦除 `erasing=0.4` 开得比较大；反过来，金属球在镜头里接近正圆，因此把 `shear=0.0`、`perspective=0.0` 直接锁死，避免几何剪切造出违背物理形态的椭圆假样本。

优化器采用 `AdamW` 搭配余弦学习率衰减，初始学习率设为 `0.002`，前 5 轮热身，开启 `amp=True` 混合精度，并在最后 15 轮通过 `close_mosaic=15` 关闭马赛克拼接，让模型在收尾阶段回归真实单图构图。

```bash
# 原型训练（YOLO11n，640 输入，150 轮）
python training/train.py \
  --model yolo11n.pt --data data/ball-d05/ball.yaml \
  --imgsz 640 --epochs 150 --batch -1 --name ball-y11-r02

# 增量连续微调（YOLO26n，1024 输入，d10 -> d11 -> d12）
bash training/stages/train_y26_d10_r01.sh weights/v9_best.pt data/ball-d10/ball.yaml runs
bash training/stages/train_y26_d11_r01.sh runs/ball-y26-d10-r01-s1024/weights/best.pt data/ball-d11/ball.yaml runs
bash training/stages/train_y26_d12_r01.sh runs/ball-y26-d11-r01-s1024/weights/best.pt data/ball-d12/ball.yaml runs
```

下面这张曲线直接绘制自仓库留存的 150 轮原始训练日志 `results/yolo11/results.csv`，对应 `ball-y11-r02` 原型。

![YOLO11n 150 轮训练验证指标与损失收敛曲线](/images/sam3-yolo/yolo_training_curves.png)

可以看到第 135 轮关闭 Mosaic 之后，训练与验证的 `box_loss` 和 `cls_loss` 同步出现一次干净的台阶式下降，且验证损失略低于训练损失，没有过拟合迹象。到第 150 轮收敛时，各项实测指标整理如下。

| 指标（`ball-y11-r02`，Epoch 150） | 实测数值 |
| :--- | :---: |
| Precision | `0.9860` |
| Recall | `0.8933` |
| `mAP@0.50` | `0.9084` |
| `mAP@0.50:0.95` | `0.8577` |
| Train / Val Box Loss | `0.4440` / `0.4080` |
| Train / Val Cls Loss | `0.3613` / `0.3501` |

需要如实说明边界。`ball-y11-r02` 的完整训练日志、权重和 MaixCAM2 实测 `46.5 FPS` 的转换配置均已归档可复查；后续面向最终管道域的 `YOLO26` 连续微调（`d10 → d11 → d12`）在仓库里保留了阶段脚本和最终部署的 `ball_v12` 双 AXModel，但当时的原始训练 CSV 未留在本地归档中，因此这里不补写 `YOLO26` 的验证 mAP。

## 几点可以复用到其他场景的经验

把这套 SAM3 到 YOLO 的闭环跑完一轮，有四条做法在换到别的视觉任务时同样适用。

- **先扫提示词再跑全量**。视觉基础模型对近义英文词组敏感，先拿几张留出图跑完 `phrase_sweep`，再定默认提示词和阈值。
- **把后处理规则建立在物理几何上**。针对镜面反光写了 20 行嵌套抑制，比调阈值有效得多；同类思路也适用于嵌套文本、玻璃倒影等高频伪框。
- **缓存与真值分目录，空文件显式存负样本**。`prelabel.py` 只写 `.cache/*.auto.json`，复核后的空背景图落盘为空 `.txt`，既防止模型噪声污染标签库，又把困难负样本稳定保留进了每一版训练集。
- **增强前先定源图划分**。一旦使用离线光度增强或 copy-paste，必须按源图 ID 把验证源及其派生图一并隔离开，否则验证集分数会失去参考价值。

训练好的权重如何截断输出节点、准备 100 张实拍校准集并通过 Pulsar2 编译成双 AXModel 跑在板端 NPU 上，可以接着看下一篇 [在 MaixCAM2 上部署自定义 YOLO11 模型](/zh/posts/maixcam2-yolo-deployment-guide/)。完整代码和测试脚本都在 [steel-ball-yolo-edge-benchmark](https://github.com/stars-spark/steel-ball-yolo-edge-benchmark)。
