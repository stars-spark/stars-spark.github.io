---
title: "Batch Pre-Labeling with SAM3 to Train Edge YOLO: A Real Closed-Loop Vision Pipeline"
date: 2026-07-31T21:30:00+08:00
draft: false
tags: ["sam3", "yolo", "auto-labeling", "computer-vision", "edge-ai"]
cover: "/images/sam3-yolo/demo.jpg"
summary: "How I built a local facebook/sam3 batch pre-labeling and human-in-the-loop review workbench, fixed prompt drift, mirror-ball nested reflection boxes, and source-image leakage across dataset revisions d05-d12, and trained edge-ready YOLO11/YOLO26 detectors."
---

In edge object detection, runtime inference speed is rarely the real bottleneck—data iteration is. In the follow-up post on [deploying custom YOLO11 models on MaixCAM2](/posts/maixcam2-yolo-deployment-guide/), the quantized detector reaches `46.5 FPS` on the AX630C NPU. Yet whenever venue lighting shifts, pipe colors change, or a target rolls near a dark end-cap, a model trained only on public or synthetic images quickly starts dropping detections.

This post documents the upstream half of that system from [steel-ball-yolo-edge-benchmark](https://github.com/stars-spark/steel-ball-yolo-edge-benchmark): turning `facebook/sam3` into a local batch pre-labeling and verification workbench, pairing it with leak-free incremental dataset revisions (`d05–d12`), and feeding the verified labels into two-stage YOLO11 and YOLO26 training.

![Multi-target mirror steel-ball detection on a real competition track](/images/sam3-yolo/demo.jpg)

## Architecture: SAM3 Generates Proposals, Humans Own Ground Truth

The fastest way to ruin a foundation-model labeling pipeline is writing raw model predictions straight into `labels/*.txt`. A chrome steel ball behaves like a convex mirror: overhead spotlights, lens reflections, screws, and dark corners cause systematic false positives and misses. Feeding unverified pseudo-labels straight into a lightweight YOLO detector teaches the student every mistake the teacher makes.

To keep proposal generation and ground truth cleanly separated, the pipeline stores batch SAM3 outputs in `.cache/<stem>.auto.json`. Final YOLO labels (`labels/<stem>.txt`) are only written after a human inspects, edits, and confirms each image in a local browser workbench.

![Five-stage closed loop from field capture and SAM3 batch pre-labeling to edge YOLO deployment](/images/sam3-yolo/pipeline_architecture.png)

The closed loop enforces five boundaries:

1. **Deployment-isomorphic capture**: Beyond standard multi-angle frames, a motor-sweep capture script records end-zone motion across four LED fill levels, cropping the `640×112` pipe band onto a `640×480` black canvas so training frames match the exact runtime ROI.
2. **Offline SAM3 batch pre-labeling**: `facebook/sam3` runs locally in FP16 on CUDA with a text prompt (`metal ball`) to pre-cache bounding boxes; when odd mirror reflections under-detect, a single-box image exemplar fallback (`autolabel_box`) finds matching instances from one drawn box.
3. **Local web verification UI**: A loopback-only FastAPI server (`127.0.0.1:8077`) renders cached blue proposals immediately on image load. Keyboard shortcuts (`A` auto-label, `Del` delete, `S` save & advance) keep review fast, while pure-background frames are explicitly saved as zero-byte `.txt` files to preserve hard negatives.
4. **Source-isolated dataset revisions (`d05–d12`)**: Weighted sampling combines real positives, explicit hard negatives, real-crop copy-paste (`14–56 px`), motion blur, and photometric augmentation while excluding any augmented variant whose source image belongs to the validation split.
5. **Physics-aware YOLO training**: Public/synthetic pretraining establishes geometric priors before real-domain fine-tuning with aggressive HSV jitter and strictly zero shear/perspective distortion.

## Prompt Sweeping and Suppressing Mirror-Ball "Box-in-Box" Artifacts

Before running batch inference across hundreds of field frames, I ran `annotation/sam3_labeler/phrase_sweep.py` across 6 labeled holdout images at `threshold = 0.30` to compare six plausible English prompts. Literal naming turned out to be misleading.

![SAM3 text prompt sweep on holdout field images and nested reflection box suppression geometry](/images/sam3-yolo/prompt_sweep_and_suppression.png)

| Candidate Prompt (`thr = 0.30`) | Candidate Boxes (6 Holdout Images) | Images Hit | Practical Trade-Off |
| :--- | :---: | :---: | :--- |
| `ball` | `32` | `6/6` | Highest recall, but cluttered with circular background false positives |
| `metal ball` | `18` | `5/6` | Best recall-to-noise trade-off; chosen as the workbench & batch default |
| `shiny metal ball` | `11` | `4/6` | Over-specific phrasing misses balls in shadowed regions |
| `silver ball` | `9` | `5/6` | Sensitive to colored ambient reflections |
| `steel ball` | `2` | `2/6` | Literally accurate name, yet poor recall in SAM3's concept space |
| `ball bearing` | `0` | `0/6` | Biased toward assembled bearing rings rather than loose spheres |

Sweeping prompts on a handful of holdout frames takes minutes and avoids hours of cleanup later.

A second domain-specific failure surfaced immediately after choosing `metal ball`. Because a polished steel ball reflects bright ceiling fixtures as crisp circular spots inside its own silhouette, SAM3 frequently emits a small inner bounding box nested inside the real ball's outer box. Neighboring real spheres only overlap partially—one sphere is never contained inside another. In `sam3_backend.py`, `_suppress_nested` sorts detections by area descending and drops any smaller box whose intersection with a genuinely larger kept box (`a < 0.95 * ka`) covers at least `80%` of its own area:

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

When extreme reflections cause text prompting alone to miss balls, the workbench falls back to SAM3's image-exemplar API (`autolabel_box`): draw one box around one ball, and SAM3 detects the remaining matching balls in that frame.

## Fast Batch Pre-Labeling + Human Verification

`facebook/sam3` (~1.7 GB in FP16) is a gated Hugging Face model requiring license acceptance and CLI login or `HF_TOKEN`. The web server loads the model lazily so the UI opens immediately, while bulk folders are pre-processed offline:

```bash
python annotation/sam3_labeler/prelabel.py \
  --root ./workspace --text "metal ball" --thr 0.3

python annotation/sam3_labeler/server.py --root ./workspace
```

`prelabel.py` populates `.cache/<stem>.auto.json` for every image in `workspace/images/`. Opening `http://127.0.0.1:8077` renders those pre-computed proposals instantly with zero inference stall between frames:

- Accurate frames need only a single `S` keystroke to save `labels/<stem>.txt` and advance.
- Missed small targets are added by dragging; false positives are selected and cleared with `Del`.
- Deliberately captured background-only frames (screws, reflective brackets, PCB pads) are cleared and explicitly saved as zero-byte `.txt` files.

Preserving explicit empty `.txt` files matters during dataset assembly. `build_d10_h_field.py` distinguishes missing label files (unreviewed, skipped) from empty label files (reviewed hard negatives, weighted `×3` in training with 1-in-10 held out for validation). Teaching the detector what *not* to fire on works far better than cranking up confidence thresholds at deployment time.

## Incremental Dataset Revisions (`d05–d12`) Without Validation Leakage

Raw verified field frames alone are too few to cover every lighting condition and ball scale, while dumping offline augmentations into a random split leaks augmented copies of validation images into training and inflates validation mAP.

The repository structures data evolution into eight explicit revisions (`d05–d12`):

| Revision | Added Data & Strategy | Weighting & Anti-Leakage Rule |
| :--- | :--- | :--- |
| `d05` / `d06` | Base corpus + early SAM3-assisted verified field frames | 1-in-5 / 1-in-6 val split; train field frames `×8` |
| `d07` | Copy-paste synthesis using real cropped balls (`14–56 px` bias) | Synthetic only in train (recorded `12,186` train / `1,187` val) |
| `d08` | Controlled motion-blur / defocus copy-paste replacing sharp synthetic set | Shared base split with `d07` for A/B comparison |
| `d09` | Exposure, color-cast, contrast, vignette, and glare photometric variants | Augmented frames restricted to train |
| `d10` | On-vehicle field set (`303` images, positives + empty-label hard negatives) | Positives `×8` (1/6 val), negatives `×3` (1/10 val) |
| `d11` | Motor-sweep end-zone ROI set (`640×112 -> 640×480`) + offline photometric aug | Positives `×6` (1/8 val); source-stem filter drops val augmentations |
| `d12` | Final green PPR pipe deployment domain + offline photometric aug | Green-domain positives `×8` (1/8 val); strict source-stem isolation |

Two implementation choices carried most of the generalization gain:

- **Real-crop copy-paste biased to small scales**: Cropping actual verified steel balls with feathered inscribed-ellipse masks preserves genuine mirror reflections that synthetic Blender chrome spheres miss. `gen_copypaste.py` concentrates `86%` of pasted diameters into `14–56 px` (`14–24 px`: `30%`, `24–34 px`: `32%`, `34–56 px`: `24%`) to target the weak small-object band.
- **Source-stem validation isolation**: Offline augmentations append `_a0`, `_a1`, etc. to the source image stem. `build_d11_sweep.py` and `build_d12_green.py` compute `val_stems` first and enforce `stem.rsplit("_a", 1)[0] not in val_stems` so no photometric variant of a validation source ever enters training.

## YOLO Training Recipe and Recorded Convergence

`training/train.py` matches augmentation to the physics of a reflective sphere. Because mirror reflections take on arbitrary ambient hues and brightness while a sphere is rotationally symmetric, color jitter and rotation are set wide (`hsv_h=0.03`, `hsv_s=0.9`, `hsv_v=0.6`, `degrees=180.0`, `erasing=0.4`). Conversely, `shear=0.0` and `perspective=0.0` stay locked at zero so augmentation never stretches round balls into non-physical ellipses.

Training runs `AdamW` with cosine decay (`lr0=0.002`, `warmup_epochs=5`), mixed precision (`amp=True`), and `close_mosaic=15` to switch back to clean un-mosaicked frames for the final 15 epochs.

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

The curves below are plotted directly from the archived 150-epoch `results/yolo11/results.csv` (`ball-y11-r02`):

![YOLO11n 150-epoch validation metrics and train/val loss convergence](/images/sam3-yolo/yolo_training_curves.png)

Disabling mosaic at epoch 135 produces a clean step drop in box and classification loss, with validation loss tracking slightly below training loss throughout convergence:

| Metric (`ball-y11-r02`, Epoch 150) | Measured Value |
| :--- | :---: |
| Precision | `0.9860` |
| Recall | `0.8933` |
| `mAP@0.50` | `0.9084` |
| `mAP@0.50:0.95` | `0.8577` |
| Train / Val Box Loss | `0.4440` / `0.4080` |
| Train / Val Cls Loss | `0.3613` / `0.3501` |

Evidence boundary: the YOLO11n training CSV, checkpoint, and MaixCAM2 `46.5 FPS` conversion configs are archived and verifiable in the repository. For the subsequent `YOLO26` fine-tuning stages (`d10 → d11 → d12`), the stage scripts and final deployed `ball_v12` AXModels are archived, while their raw training CSV logs were not retained locally, so no unverified YOLO26 mAP numbers are claimed here.

## Takeaways Worth Reusing

Four habits from this loop transfer cleanly to other custom-object detection projects:

- **Sweep prompts before batching**: Concept-segmentation models are surprisingly sensitive to phrasing; five minutes on a tiny holdout set saves hours of box editing.
- **Encode physical geometry in post-processing**: A 20-line containment filter eliminated mirror-reflection box-in-box noise far more cleanly than tuning confidence thresholds.
- **Separate proposal caches from verified labels, and keep empty `.txt` files**: Writing SAM3 output to `.cache/*.auto.json` protects the label store while preserving hard negatives explicitly.
- **Split by source image before offline augmentation**: Track source stems so augmented variants never cross from training into validation.

For the next half of the workflow—truncating ONNX outputs, calibrating INT8 quantization with 100 real frames, and compiling dual AXModels via Pulsar2 for MaixCAM2—continue to [Deploying Custom YOLO11 Models on MaixCAM2](/posts/maixcam2-yolo-deployment-guide/). All scripts, tests, and evidence indexes live in [steel-ball-yolo-edge-benchmark](https://github.com/stars-spark/steel-ball-yolo-edge-benchmark).
