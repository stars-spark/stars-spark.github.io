---
title: "Batch Pre-Labeling with SAM3 for Edge YOLO Training"
date: 2026-07-31T21:30:00+08:00
draft: false
tags: ["sam3", "yolo", "auto-labeling", "computer-vision", "edge-ai"]
cover: "/images/sam3-yolo/demo.jpg"
summary: "Implementation notes on building a local facebook/sam3 batch pre-labeling and verification workbench, covering prompt selection, nested reflection suppression, source-isolated dataset revisions (d05-d12), and YOLO11/YOLO26 training."
---

In edge object detection, dataset annotation and domain adaptation usually dominate iteration time. In the follow-up note on [deploying custom YOLO11 models on MaixCAM2](/posts/maixcam2-yolo-deployment-guide/), the quantized detector reaches `46.5 FPS` on the AX630C NPU. Under field conditions, however, shifts in illumination, background pipe color, or dark end-cap shadows cause detectors trained solely on public or synthetic datasets to miss targets and produce false positives.

This article documents the annotation and training workflow from [steel-ball-yolo-edge-benchmark](https://github.com/stars-spark/steel-ball-yolo-edge-benchmark). The pipeline uses `facebook/sam3` to batch-generate candidate bounding boxes locally, routes them through a browser verification tool to produce confirmed YOLO labels, and feeds source-isolated dataset revisions (`d05–d12`) into two-stage YOLO11 and YOLO26 training.

> [!SUMMARY]
> Isolating automated proposals in `.cache/*.auto.json`, selecting the `metal ball` prompt via holdout sweep, and suppressing nested specular reflection boxes feeds source-isolated dataset revisions (`d05–d12`). The 150-epoch YOLO11n prototype reaches `0.9860` precision, `0.8933` recall, `0.9084 mAP@0.50` (`0.8577 mAP@0.50:0.95`), and sustains `46.5 FPS` after INT8 compilation on MaixCAM2.

![Multi-target mirror steel-ball detection on a real competition track](/images/sam3-yolo/demo.jpg)

## Pipeline Structure and Label Boundaries

Writing raw predictions from a foundation model directly into `labels/*.txt` introduces systematic noise into downstream training. Polished steel balls behave as convex mirrors, so overhead lighting, shadows, and metallic fasteners trigger recurring false detections and misses. Without verification, lightweight YOLO models fit those teacher errors directly.

The workflow therefore separates automated proposals from ground truth on disk. Batch inference writes candidate boxes to `.cache/<stem>.auto.json`, and `labels/<stem>.txt` is created only after manual inspection and confirmation in the local web interface.

![Five-stage closed loop from field capture and SAM3 batch pre-labeling to edge YOLO deployment](/images/sam3-yolo/pipeline_architecture.png)

The workflow consists of five stages.

1. Deployment-isomorphic capture. In addition to standard multi-angle images, a motor-sweep script records end-zone motion across four LED fill levels and places the `640×112` pipe band onto a `640×480` black canvas to match the runtime ROI layout.
2. Offline SAM3 batch pre-labeling. `facebook/sam3` runs locally on CUDA in FP16 with a text prompt (`metal ball`) to cache candidate detections. When mirror reflections cause text prompting to under-detect, a single-box image exemplar endpoint (`autolabel_box`) locates matching instances from one manually drawn box.
3. Local human verification. A loopback-only FastAPI server (`127.0.0.1:8077`) overlays cached proposals on image load, exports single-class normalized YOLO coordinates on save, and writes explicit zero-byte `.txt` files for verified background-only frames.
4. Incremental dataset revisions (`d05–d12`). Each revision applies explicit positive and negative sampling weights, real-crop copy-paste (`14–56 px`), motion blur, and photometric augmentation while filtering out any augmented variant derived from validation sources.
5. Two-stage YOLO training and export. Pretraining on public and synthetic data establishes geometric priors before real-domain fine-tuning, followed by static ONNX export and Pulsar2 INT8 compilation.

## Prompt Selection and Nested Reflection Suppression

Before batch-labeling field images, `annotation/sam3_labeler/phrase_sweep.py` evaluated six English candidate phrases over 6 labeled holdout images at `threshold = 0.30`. Detection counts diverged sharply from literal naming intuition.

![SAM3 text prompt sweep on holdout field images and nested reflection box suppression geometry](/images/sam3-yolo/prompt_sweep_and_suppression.png)

| Candidate Prompt (`thr = 0.30`) | Candidate Boxes (6 Holdout Images) | Images Hit | Notes |
| :--- | :---: | :---: | :--- |
| `ball` | `32` | `6/6` | Highest recall, but produces frequent false positives on circular background reflections |
| `metal ball` | `18` | `5/6` | Balanced recall and precision; selected as the batch and workbench default |
| `shiny metal ball` | `11` | `4/6` | Narrower phrasing misses balls in shadowed areas |
| `silver ball` | `9` | `5/6` | Sensitive to colored ambient reflections, reducing recall |
| `steel ball` | `2` | `2/6` | Literally accurate label, but low recall in SAM3 |
| `ball bearing` | `0` | `0/6` | Matches assembled bearing structures rather than single loose spheres |

A second artifact arises from specular reflections on the metal surface. Ceiling fixtures and camera lenses often appear as circular highlights inside a ball's silhouette, causing SAM3 to output a smaller bounding box nested inside the true outer box. Because neighboring real spheres overlap only partially and one sphere is never contained inside another, `sam3_backend.py` sorts boxes by descending area and discards any smaller box whose overlap with a larger kept box (`a < 0.95 * ka`) reaches at least `80%` of the smaller box's area.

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

On frames where dark background reflections suppress text-prompt recall, the workbench exposes `Sam3Processor`'s `input_boxes` exemplar interface via `autolabel_box`, allowing a single manually drawn box to retrieve matching balls in the same image.

## Batch Pre-Labeling and Local Review Workbench

`facebook/sam3` requires approximately `1.7 GB` in FP16 and is distributed as a gated Hugging Face repository requiring license acceptance and CLI login or `HF_TOKEN`. The FastAPI server initializes the model lazily so the interface opens without waiting for weights to load.

For newly captured batches, offline pre-labeling runs prior to launching the review interface.

```bash
python annotation/sam3_labeler/prelabel.py \
  --root ./workspace --text "metal ball" --thr 0.3

python annotation/sam3_labeler/server.py --root ./workspace
```

`prelabel.py` iterates over `workspace/images/` and caches detections in `workspace/.cache/<stem>.auto.json`. When browsing at `http://127.0.0.1:8077`, cached boxes render immediately without per-frame inference latency. Review falls into three cases:

- frames with accurate proposals are saved directly to `labels/<stem>.txt` with `S`;
- missed targets are added by dragging and false positives are removed with `Del` before saving;
- pure-background frames containing screws, reflective brackets, or PCB pads are cleared of false boxes and saved as zero-byte `.txt` files.

Preserving empty `.txt` files separates unreviewed images from confirmed negatives during dataset assembly. `build_d10_h_field.py` skips images with no label file while including empty-label frames as verified hard negatives weighted `×3` in training, with 1 in 10 assigned to validation. Explicitly training on hard negatives suppresses false positives more reliably than raising inference confidence thresholds afterward.

## Incremental Dataset Revisions (`d05–d12`)

Training directly on a small set of field frames limits generalization, whereas mixing offline augmentations into a random split dilutes real frames and leaks augmented variants of validation images into training.

The repository organizes dataset updates into eight revisions (`d05–d12`), isolating one primary change per step.

| Revision | Added Data and Strategy | Weighting and Isolation Rules |
| :--- | :--- | :--- |
| `d05` / `d06` | Base corpus plus early SAM3-assisted verified field frames | 1/5 to 1/6 validation split; training field frames weighted `×8` |
| `d07` | Copy-paste synthesis from verified real ball crops | Diameter bias `14–56 px`; synthetic images restricted to training (`12,186` train / `1,187` val) |
| `d08` | Motion-blur and defocus copy-paste replacing sharp synthetic set | Shared base split with `d07` for controlled comparison |
| `d09` | Exposure, color-cast, contrast, vignette, and glare photometric variants | Augmented frames restricted to training |
| `d10` | On-vehicle field set (`303` images, positives and empty-label negatives) | Positives `×8` (1/6 val), negatives `×3` (1/10 val) |
| `d11` | Motor-sweep end-zone ROI set (`640×112 -> 640×480`) plus offline photometric aug | Positives `×6` (1/8 val); validation source stems excluded from augmented training set |
| `d12` | Final green PPR pipe deployment domain plus offline photometric aug | Green-domain positives `×8` (1/8 val); source-stem isolation maintained |

Two design choices address small-object recall and cross-venue robustness.

First, copy-paste synthesis uses real cropped balls rather than rendered chrome spheres. Extracting verified balls with feathered inscribed-ellipse alpha masks retains real surface reflections. `gen_copypaste.py` allocates `86%` of sampled paste diameters to the `14–56 px` band (`14–24 px`: `30%`, `24–34 px`: `32%`, `34–56 px`: `24%`) to compensate for weak distant-target recall.

Second, validation splits are enforced at the source-image level before augmentation is merged. `augment_photometric.py` names derived variants `<stem>_a0.jpg`, `<stem>_a1.jpg`, and so on. Both `build_d11_sweep.py` and `build_d12_green.py` determine `val_stems` first and filter augmented directories with `stem.rsplit("_a", 1)[0] not in val_stems` so no photometric variant of a validation source enters training.

## YOLO Training Configuration and Convergence

`training/train.py` sets augmentation ranges according to sphere geometry and reflective appearance. Because ambient color and brightness vary widely on a mirror surface and a sphere is rotationally invariant, color jitter, rotation, and erasing are set wide (`hsv_h=0.03`, `hsv_s=0.9`, `hsv_v=0.6`, `degrees=180.0`, `erasing=0.4`). Conversely, `shear=0.0` and `perspective=0.0` are disabled so circular balls are not distorted into non-physical ellipses.

Training uses `AdamW` with cosine learning-rate decay (`lr0=0.002`, `warmup_epochs=5`), mixed precision (`amp=True`), and `close_mosaic=15` to disable mosaic augmentation for the final 15 epochs.

```bash
# YOLO11n prototype (640px, 150 epochs)
python training/train.py \
  --model yolo11n.pt --data data/ball-d05/ball.yaml \
  --imgsz 640 --epochs 150 --batch -1 --name ball-y11-r02

# Continuous YOLO26n fine-tuning (1024px, d10 -> d11 -> d12)
bash training/stages/train_y26_d10_r01.sh weights/v9_best.pt data/ball-d10/ball.yaml runs
bash training/stages/train_y26_d11_r01.sh runs/ball-y26-d10-r01-s1024/weights/best.pt data/ball-d11/ball.yaml runs
bash training/stages/train_y26_d12_r01.sh runs/ball-y26-d11-r01-s1024/weights/best.pt data/ball-d12/ball.yaml runs
```

The figure below plots the archived 150-epoch training log (`results/yolo11/results.csv`) for the `ball-y11-r02` prototype.

![YOLO11n 150-epoch validation metrics and train/val loss convergence](/images/sam3-yolo/yolo_training_curves.png)

Disabling mosaic at epoch 135 produces a clear step reduction in both box and classification loss, while validation loss remains slightly below training loss through epoch 150.

| Metric (`ball-y11-r02`, Epoch 150) | Measured Value |
| :--- | :---: |
| Precision | `0.9860` |
| Recall | `0.8933` |
| `mAP@0.50` | `0.9084` |
| `mAP@0.50:0.95` | `0.8577` |
| Train / Val Box Loss | `0.4440` / `0.4080` |
| Train / Val Cls Loss | `0.3613` / `0.3501` |

Evidence boundary: the YOLO11n training CSV, weights, and MaixCAM2 `46.5 FPS` conversion configs are archived in the repository. For the subsequent `YOLO26` fine-tuning stages (`d10` through `d12`), the stage scripts and final deployed `ball_v12` AXModels are archived, while raw training CSV logs were not retained locally; accordingly, no unverified YOLO26 mAP figures are reported here.

Static ONNX export, 100-image INT8 calibration, and Pulsar2 dual-AXModel compilation are documented in [Deploying Custom YOLO11 Models on MaixCAM2](/posts/maixcam2-yolo-deployment-guide/). All labeling tools, dataset builders, and unit tests are available in [steel-ball-yolo-edge-benchmark](https://github.com/stars-spark/steel-ball-yolo-edge-benchmark).
