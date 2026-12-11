# StickS3 Moku 3D（Sprite-Stacking 液态电子宠物）

从原 `StickS3Demo` 独立拉出的新一代 **3D 液态电子宠物 Moku** 工程，原仓库保持不动。

当前里程碑：**桌面浏览器仿真器跑通**。造型确认后再移植真机固件（`src/` 目前为空）。

## 核心升级

1. **体量降两个数量级**：原本占 61.7% Flash 的 54 张 `135×240` 整帧 PNG，换成 **10 个 3D 体素切片部件 + 10 张曲面五官贴花**，原始切片与贴花 PNG 合计约 **4.7 KB**。
2. **`45×80 → 3×` 整数像素管线**：内部 `45×80` 1x 艺术像素共享深度缓冲（`zBuf`），单次外轮廓描边 + Bayer 4×4 有序抖动荧光光晕，再以 `3×` 最近邻放大严丝合缝铺满 StickS3 的 `135×240`。
3. **体积守恒果冻物理**：竖直挤压 `squashZ` 与横向铺开 `spreadXY = 1/√squashZ` 联动，`SLEEPING` 自然融化成宽软墨饼，`HAPPY` 两段弹跳落地 Q 弹回弹。
4. **曲面五官贴花**：22×14 像素表达式逐 texel 前向投影到椭球前表面（`bodyShape`），任意 3D 旋转与挤压下眼睛、眼镜、蚊香眼保持像素锐利，背面零穿透。
5. **共享 `zBuf` 的 3D 特效**：眩晕光环绕着耳朵做真正的前后遮挡公转、甩飞的立体墨珠撞壁回弹并被身体重新吸收、睡眠时漂浮的程序化 `Z`。
6. **`WORKING` 全息键盘同步敲击**：小键盘逐层 `slice-bloom` 展开并向上倾斜迎向镜头，每次按键交替驱动左/右小爪下压并点亮对应键帽。

## 快速开始

```sh
# 1. （可选）重新生成全部 3D 资产与质检图
python3 tools/build_moku_3d.py

# 2. 起静态服务
python3 -m http.server 8765

# 3. 浏览器打开
#    http://127.0.0.1:8765/simulator/
```

无需 npm、构建工具或任何运行时依赖。

## 交互

| 操作 | 效果 |
| --- | --- |
| 屏幕上拖拽 | 360° 旋转 `Yaw` / 俯仰 `Pitch` |
| 快速来回甩动 | 猛摇机身，甩出立体墨珠并进入 `ANGRY` |
| 单击屏幕 | 戳一下果冻（Q 弹回弹） |
| `KEY1` / 按住空格 | `LISTENING`，右耳竖成雷达耳并向外发射 3D 声波弧 |
| `KEY2` 单击 / 长按 | 单击 `HAPPY` 两段起跳；长按 0.6s 进入 `SLEEPY → SLEEPING` 并调暗屏幕 |
| 直接打字 | `WORKING`，每次按键驱动小爪敲全息键盘并点亮键帽 |
| `1`–`9` | 切换 9 种状态 |
| `Shift + S` | 猛摇机身 |
| 倒拿 StickS3 开关 | 满 1.8s 抓不住地面，滑向天花板并触发 `DIZZY` |
| 开启真机麦克风 | 用电脑麦克风 RMS / Crest 驱动魂火与语音/敲击识别 |

## 目录

```
tools/build_moku_3d.py   体素建模 → 切片 → 贴花 → bundle → 质检图（单一数据源）
assets/moku3d/           生成的切片条带、法线、自发光、贴花、moku3d.json、check.png、rig_viewer.html
assets/design/           原始 9 态设计稿
simulator/               桌面仿真器（index.html / simulator.js / simulator.css）
reference/               原 Moku 电子宠物固件的 main.cpp，仅作移植参考
src/ include/            预留真机固件位置
```

`assets/moku3d/check.png` 是质检图：上排 8 角度 360° 环视，下排 9 态 `135×240` 预览。每次改模型都应先看它再看浏览器。
`assets/moku3d/rig_viewer.html` 是 sprite-stacking 的独立部件检视器，可逐个开关部件、拖拽铰链。

移植计划与渲染架构约束见 `AGENTS.md`。
