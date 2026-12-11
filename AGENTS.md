# StickS3 Moku 3D 开发指南

本仓库是 **StickS3 3D 液态电子宠物 Moku** 的独立工程，由原 `StickS3Demo`（USB 空中鼠标固件）派生而来，原仓库保持不动。

当前阶段目标：**在桌面浏览器仿真器里跑通 3D 体素切片堆叠 + 果冻软体物理 + 曲面五官贴花**，确认造型与手感后再移植到真机固件。

硬件事实与管脚定义沿用 M5Stack StickS3（SKU: K150）官方文档，核对日期 2026-07-16：

- 产品文档：https://docs.m5stack.com/zh_CN/core/StickS3

若官方文档、原理图与本文冲突，以当前硬件版本的官方原理图和官方文档为准，同时更新本文。不要凭其他 M5Stick 型号或通用 ESP32-S3 开发板经验猜测管脚。

## 项目结构

```
tools/build_moku_3d.py     体素建模 / 切片导出 / 五官贴花 / 质检图 / bundle 生成（单一数据源）
assets/moku3d/             生成的切片条带、法线、自发光、贴花、moku3d.json、check.png
assets/design/             原始 9 态设计稿（造型参考）
simulator/                 桌面仿真器（HTTP 静态页，无依赖）
reference/                 派生自原 Moku 电子宠物固件的旧 main.cpp，仅作移植参考，不参与构建
src/ include/              预留给真机固件移植，当前为空
```

重新生成全部资产与质检图：

```sh
python3 tools/build_moku_3d.py
```

跑仿真器：

```sh
python3 -m http.server 8765
# 打开 http://127.0.0.1:8765/simulator/
```

## 渲染架构约束

1. **内部渲染分辨率固定 45 × 80 艺术像素，整数 3 倍放大到 135 × 240 LCD。** 任何新增部件都必须在这套缓冲里绘制，不要另起 Canvas 或第二套渲染管线。
2. **切片条带尺寸必须在加载时校验**：`sheet.width % count === 0` 且 `sheet.width / count === w`。改切片数量却不同步改加载器会静默切错帧。
3. **旋转以对称中心 `(w - 1) * 0.5` 采样**，避免偶数尺寸切片在 90°/180°/270° 出现半像素抖动。运动量保持浮点，只在最后一次 1 像素落笔时取整。
4. **外轮廓只描一次**：先画到 1x 艺术缓冲，再按 alpha 描 1px 边，最后整体放大。逐层描边会画出内部接缝。
5. **五官走曲面贴花，不烧进体素**：22 × 14 像素网格逐 texel 前向投影到 `bodyShape` 描述的椭球前表面。1–2px 的睫线、蚊香眼、眼镜框若做成体素，旋转时必然碎裂。
6. **颜色分档由烘焙 albedo + 平滑法线光照共同决定**：不要再用 4 档硬阈值 cel 着色，在 1 体素 = 1 像素的密度下会变成噪点。
7. **新增部件时同时更新质检图渲染器**（`render_verification_sheet`）与 `simulator.js`，两边必须与 `build_moku_3d.py` 的几何参数保持一致。

## 运行时数据约定（仿真器）

- 状态机 9 态：`idle / happy / listening / working / angry / dizzy / sleepy / sleeping / waking`，one-shot 状态的时长与 `next` 定义在 `moku3d.json` 的 `animations` 里，由构建脚本生成。
- 竖直挤压 `squashZ` 与横向铺开 `spreadXY` **体积守恒**：`spreadXY = 1 / √squashZ`。
- 摄像头 `squash = sin(pitch)`、`lift = cos(pitch)`；层间距等价于 `lift`，不要另设常量。
- 音频只做 RMS / 峰值因子（Crest）两个特征，用于区分持续人声与敲击瞬态，与真机 `main.cpp` 里的分类思路一致。

## 真机移植（下一步，尚未开始）

- 目标设备：M5Stack StickS3，PlatformIO `m5stack-sticks3`，`espressif32@6.12.0` + Arduino + M5Unified。
- 计划：把 `moku3d.json` 里的切片数组转成 `const uint16_t[]` 放进 Flash，移植同一个软件光栅化器到 `M5Canvas`，用 BMI270 三轴角速度驱动 `yaw/pitch`、加速度模长驱动摇晃，用现有麦克风特征驱动 `listening/working`。
- 移植前必须真机确认：LCD 方向与 135 × 240 映射、PSRAM 画布分配、60 FPS 预算（当前 45 × 80 缓冲 + 单次放大在桌面端约 3k 体素/帧）。

## 核心硬件规格（StickS3 / K150）

| 项目 | 规格 |
| --- | --- |
| SoC | ESP32-S3-PICO-1-N8R8，双核 Xtensa LX7，最高 240 MHz |
| Flash | 8 MB |
| PSRAM | 8 MB Octal PSRAM |
| 显示屏 | 1.14 英寸 LCD，ST7789P3，135 × 240 |
| IMU | BMI270，6 轴，I2C 地址 `0x68` |
| 电源管理 | M5PM1，I2C 地址 `0x6E` |
| 音频编解码器 | ES8311，单声道、24 位、I2S，I2C 地址 `0x18` |
| 麦克风 | MEMS，SNR 65 dB |
| 扬声器 | AW8737 功放 + 8 Ω / 1 W 腔体扬声器 |
| 红外 | 独立红外发射管和接收管（TX G46 / RX G42，RX 必须用 RMT） |
| 电池 | 250 mAh 锂电池 |

### 板载 LCD（ST7789P3）

| 信号 | GPIO |
| --- | ---: |
| MOSI | G39 |
| SCK | G40 |
| RS / DC | G45 |
| CS | G41 |
| RST | G21 |
| BL | G38 |

### 板载 I2C 总线

| 信号 | GPIO | 总线设备 |
| --- | ---: | --- |
| SCL | G48 | BMI270 `0x68`、M5PM1 `0x6E`、ES8311 `0x18` |
| SDA | G47 | 同上 |

### 音频（ES8311 + AW8737）

| 信号 | GPIO |
| --- | ---: |
| MCLK | G18 |
| DOUT（Codec → SoC） | G14 |
| BCLK | G17 |
| LRCK / WS | G15 |
| DIN（SoC → Codec） | G16 |

### 按键

| 信号 | GPIO |
| --- | ---: |
| KEY1 | G11 |
| KEY2 | G12 |

### Grove / Hat2-Bus

- Grove（PORT.CUSTOM）：黑 GND、红 5V/EXT_5V、黄 G9、白 G10；G9/G10 是自定义数字信号，不是标准 I2C。
- Hat2-Bus 含 `BAT`、`5V_IN`、`EXT_5V` 三个不同电源网络，不可当普通 GPIO；`Boot` 也不是通用扩展脚。
- 修改 `M5.Power.setExtOutput()` 必须在调用处说明模式、允许的供电入口与预计电流。

## 电源与安全约束

- 电池供电且未接 USB 时，扬声器音量建议 75% 以下；过高功率可能导致重启。
- 启用 IR_RX 前必须关闭扬声器功放。
- 进入深睡眠或关机前，有序停止 I2S、关闭功放/背光/不需要的外设。
- 不要拆解外壳；不要热插拔未确认供电方向的 Hat/Grove 外设。

## 修改后的验证清单

仿真器侧：

- `python3 tools/build_moku_3d.py` 无异常，`assets/moku3d/check.png` 的 8 角度环视里轮廓连续、45° 无横向条纹或内部噪点、背面不出现正面贴花。
- 浏览器控制台无错误，`135 × 240` 画布按整数倍放大，帧率达到目标。
- 9 态逐一确认：表情、耳手位置、魂火颜色、挤压/铺开比例正确。

真机侧（移植后）：

- `pio run -e m5stack-sticks3` 无错误。
- 冷启动/复位无重启循环，串口诊断日志正常。
- 显示方向、分辨率、背光可控；IMU `0x68` 可读，轴方向以官方“三轴方向示意图”在真机确认。
- 麦克风与按键事件无抖动误触；音频播放方向正确且电池供电下无欠压重启。
- 提交说明必须区分“仅编译验证”和“StickS3 真机验证”，并列出未验证的硬件路径。
