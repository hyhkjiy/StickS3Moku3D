# StickS3 Moku 3D

Moku 是一只住在 M5Stack StickS3 里的液态电子宠物。转动设备可以看它的侧脸，按住正面按键它会竖耳倾听，摇一摇会把它晃晕。浏览器仿真器和 ESP32-S3 固件都以 **135 × 240 原生像素**绘制。

**[打开在线仿真器](https://hyhkjiy.github.io/StickS3Moku3D/simulator/)** · 在屏幕上拖动旋转，按 `1`–`9` 切换表情。

![仿真器实录，从左到右依次是待机、倾听、工作、生气和睡眠](assets/design/simulator-states.png)

Moku 的身体由 10 个体素切片部件组成。着地时身体压扁、横向铺开；转身时五官沿脸颊曲面收窄。真机通过 BMI270 感知转动和摇晃，利用麦克风的音量与峰值特征响应人声和敲击。

<details>
<summary>查看 Moku 的九态造型设计稿</summary>

![Moku 的九态造型设计稿](assets/design/moku-screen-states-v1.png)

</details>

## 运行在 StickS3 上

安装 PlatformIO，连接 M5Stack StickS3（K150），在仓库根目录运行：

```sh
pio run -e m5stack-sticks3
pio run -e m5stack-sticks3 -t upload
pio device monitor -b 115200
```

固件资产已随仓库提供。重新建模需要 NumPy、Pillow 和提供 `articulate.py` 的 sprite-stacking 工具；运行 `tools/export_firmware.py` 导出表情还需要 Chrome 或 Chromium。

## 本地运行仿真器

```sh
# 在仓库根目录启动静态服务
python3 -m http.server 8765

# 浏览器打开
#    http://127.0.0.1:8765/simulator/
```

无需 npm、构建工具或任何运行时依赖。

## 交互

真机上轻按一下正面的 KEY1，松手时 Moku 会恢复到启动视角。按住 KEY1 仍可倾听。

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
src/ include/            真机渲染、传感器交互与 Flash 资产
```

`assets/moku3d/check.png` 是质检图：上排 8 角度 360° 环视，下排 9 态 `135×240` 预览。每次改模型都应先看它再看浏览器。
`assets/moku3d/rig_viewer.html` 是 sprite-stacking 的独立部件检视器，可逐个开关部件、拖拽铰链。


