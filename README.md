<div align="center">

<a href="https://shenkongdu.com/apps">
  <img src="docs/assets/hero-banner.jpg" alt="DeepSeek Harness × 深空渡" width="760" />
</a>

<br />
<br />

# 深空渡 · DeepSeek Harness 官方插件

**把 DeepSeek Harness 变成你的多模态创作台**  
一句人话直出 **Seedream 5.5 高清图** 与 **Kling 4.0/4.5 · Seedance 2.6 · HappyWan 短视频**，内置 **AI 漫剧 / 电商视觉 / 代码评审 4 套场景 Skill**、尾帧续拍、每日用量早报与 95% 缓存不切模型看图，一把 Key 畅切全系旗舰大模型。

<p>
  <a href="https://www.npmjs.com/package/@sinogate/dsh-plugin-shenkongdu">
    <img src="https://img.shields.io/npm/v/@sinogate/dsh-plugin-shenkongdu?style=flat-square&color=0f6a5c&label=npm" alt="npm version" />
  </a>
  <a href="https://github.com/sinogate-hq/dsh-plugin-shenkongdu/blob/main/LICENSE">
    <img src="https://img.shields.io/badge/license-MIT-c59b43?style=flat-square" alt="MIT License" />
  </a>
  <img src="https://img.shields.io/badge/DSH-%3E%3D%200.2.0-16221d?style=flat-square" alt="DSH >= 0.2.0" />
  <img src="https://img.shields.io/badge/Node-%3E%3D%2020-2b6e58?style=flat-square" alt="Node >= 20" />
  <img src="https://img.shields.io/badge/Platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Web-3b4d44?style=flat-square" alt="Platforms" />
</p>

<p>
  <a href="#-30-秒快速上手"><strong>30 秒安装</strong></a>
  &nbsp;·&nbsp;
  <a href="#-实测效果一览">实测效果</a>
  &nbsp;·&nbsp;
  <a href="#-不用记工具名直接说人话">大白话玩法</a>
  &nbsp;·&nbsp;
  <a href="#-9-大内置工具与-4-套场景化-agent-skill">内置工具</a>
  &nbsp;·&nbsp;
  <a href="https://shenkongdu.com/blog/dsh-multimodal-studio-v03">工程实战拆解</a>
  &nbsp;·&nbsp;
  <a href="https://shenkongdu.com/app/keys?utm_source=dsh"><strong>免费领 ¥1 体验券 ↗</strong></a>
</p>

</div>

---

## ✨ 装完之后，DSH 会发生什么变化？

| 维度 | 原生 DeepSeek Harness | 装上 `@sinogate/dsh-plugin-shenkongdu` 后 |
| :--- | :--- | :--- |
| **图像创作** | 偏文本与代码，生图需切出客户端 | 聊天框直出 **Seedream 5.5 / Qwen-Image 3.0**，支持多参考图融合与**异步批量抽卡拼网格接触表** |
| **视频生产** | 不支持 | 直连 **Kling 4.0（HDR）/ 4.5 Preview（样片转 1080P）/ Seedance 2.0–2.6 / HappyWan / Wan 3.0**，支持图生视频、**尾帧自动续拍**与 **2×2 四帧验收宫格** |
| **视觉看图** | 切到视觉模型会打断主会话缓存 | 视觉外挂（`ask_model`）不切主模型直接看本地图，**主会话保持 95% 上下文缓存命中** |
| **工作流与账单** | 需手写长提示词，无用量统计 | 内置 **AI 漫剧 / 电商视觉 / 多模型代码评审 4 套 Skill**，并支持**每日用量早报**对接 DSH 定时自动化 |
| **模型与计费** | 单一厂商，多平台开户繁琐 | 一把 Key 预置 **DeepSeek V4.1 / Qwen4-Max / GLM-5.4 / Kimi-K3.1 / MiniMax**，长期官价折扣，微信/支付宝 ¥1 起充 |

---

## 🎨 实测效果一览

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/showcase-image.jpg" alt="Seedream 5.5 秋窗橘猫成片" width="100%" />
      <br />
      <strong>对话生图 &amp; 保持构图改配色</strong>
      <br />
      <sub>Seedream 5.5 · 2K 原图自动落盘工作区，支持多参考图融合与批量抽卡</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/showcase-tea-room.jpg" alt="国风茶室图生视频首帧" width="100%" />
      <br />
      <strong>图生视频 · 自动轮询下载 MP4</strong>
      <br />
      <sub>Seedance 2.5 / Wan 3.0 · 零 Windows 沙箱弹窗干扰，成片自动保存本地</sub>
    </td>
  </tr>
  <tr>
    <td colspan="2" align="center">
      <img src="docs/assets/showcase-continuation.png" alt="尾帧自动续拍与四帧验收宫格" width="92%" />
      <br />
      <strong>视频尾帧自动续拍 + 2×2 四帧验收宫格</strong>
      <br />
      <sub>内置 <code>ffmpeg</code> 自动抽取尾帧接力下一镜头，生成四帧宫格图供主会话视觉验收</sub>
    </td>
  </tr>
</table>

---

## ⚡ 30 秒快速上手

### 方式一：DSH 桌面端一键安装（推荐，零命令行）

1. **安装插件**：打开 DeepSeek Harness → 左侧 **插件** → 右上角 **+ 添加插件** → 粘贴下方包名直接安装（已同步国内 npmmirror 镜像源）：
   ```text
   @sinogate/dsh-plugin-shenkongdu
   ```
2. **获取密钥**：前往 [深空渡控制台](https://shenkongdu.com/app/keys?utm_source=dsh) 创建 API Key（新用户注册即赠 ¥1 体验券）。
3. **粘贴启用**：打开 DSH **设置 → 模型 → 深空渡 Shenkongdu**，填入 API Key 并保存，立即解锁全系旗舰模型、9 大工具与 4 套场景化 Skill。

<details>
<summary><strong>⚡ 备选安装方式：懒人一键脚本 / CLI 命令行 / 官方插件索引源</strong></summary>

<br />

- **懒人一键配置脚本**（自动校验 API Key 并写入 `~/.dsh/` 配置）：
  - Windows：[下载 setup-shenkongdu.bat](https://shenkongdu.com/downloads/dsh/setup-shenkongdu.bat)
  - macOS：[下载 setup-shenkongdu.command](https://shenkongdu.com/downloads/dsh/setup-shenkongdu.command)
- **DSH 命令行安装**：
  ```bash
  dsh plugin add @sinogate/dsh-plugin-shenkongdu
  ```
- **添加深空渡官方插件索引源**：
  在 DSH **插件 → 发现 → 添加索引源** 中填入 `https://shenkongdu.com/dsh/index.json` 即可浏览与更新。

</details>

---

## 💬 不用记工具名，直接说人话

插件内置 **4 套原生场景化 Agent Skill**（通用多模态 / 电商视觉 / AI 漫剧 / 多模型代码评审），Agent 会自动挑选合适的模型与参数，直接在对话框里这样说就行：

| 想做什么 | 直接在对话框里这样说 |
| :--- | :--- |
| **AI 漫剧双镜成片** | `“按深空渡 AI 漫剧工作流，先出 2 镜分镜表和橘猫旅人定妆图，我确认后再用 480P 尾帧续拍拼成 8 秒整片”` |
| **电商主图批量抽卡** | `“按深空渡电商视觉工作流，并发画 2 张极简陶瓷咖啡杯清晨原木桌主图，拼网格让我挑”` |
| **Kling 样片转正片** | `“用 kling-4.5-preview 拍一段 3 秒 480P 样片，满意后直接帮我转成 1080P 正片”` |
| **不切模型看图** | `“主会话别切模型，帮我看下工作区里刚导出的海报构图和文字排布有没有问题”` |
| **多模型同题横评** | `“同时对比 DeepSeek-V4.1、Qwen4-Max 和 GLM-5.4 写一段 Rust 并发爬虫并统计耗时与估算费用”` |
| **每日 AI 用量早报** | `“用深空渡拉一份近 7 天的 AI 用量早报，顺便看下当前余额”`（可直接挂到 DSH 定时自动化） |

---

## 🧰 9 大内置工具与 4 套场景化 Agent Skill

| 工具 / Skill 名称 | 核心用途 | 关键特性 |
| :--- | :--- | :--- |
| `shenkongdu_generate_image` | 文生图 / 多参考图融合编辑 | 支持 Seedream 5.5 / Qwen-Image 3.0 / Wan 2.7，本地路径直传，内置 `Idempotency-Key` 防重复扣费 |
| `shenkongdu_batch_generate_images` | 异步批量抽卡出图 | 一次并发生成 2–8 张图，自动落盘并拼接网格接触表（`*_grid.jpg`） |
| `shenkongdu_generate_video` | 文生视频 / 图生视频 / 尾帧续拍 | 支持 Seedance 2.0–2.6 / Kling 4.0 & 4.5 Preview（含 HDR、样片转 1080P）/ HappyWan / Wan 3.0、100MB 本地参考视频直传与 2×2 四帧宫格 |
| `shenkongdu_check_video_status` | 并发查询视频任务状态 | 支持单 ID 或逗号分隔多 ID 并发查询，成片就绪自动落盘并生成验收宫格 |
| `shenkongdu_ask_model` | 跨模型专家会诊 & 视觉外挂 | 不切主会话调用 `qwen4-max` / `glm-5.4` / `kimi-k3.1-pro` 审题或看本地图（`image_paths`），保住 95% 缓存命中 |
| `shenkongdu_compare_models` | 多模型并发横评 | 同题并发对比 2–4 个旗舰模型（支持附加 `system` 与本地 `file_path`），输出耗时、Token 与估算费用 |
| `shenkongdu_list_models` | 实时模型与价格目录 | 免 Key 查询当前在线对话、生图、生视频模型、公开人民币单价与官网新上架模型提醒 |
| `shenkongdu_get_balance` | 实时余额与用量查询 | 查看可用余额、体验券余额与当前 Key 累计消费 / 限额 |
| `shenkongdu_get_usage_summary` | 每日 / 每周用量早报 | 一键汇总近 24h / 7d / 30d 调用次数、Token 缓存命中、多模态产出与按模型 Top 花费，适配 DSH 定时自动化 |
| **4 套内置 Agent Skill** | **开箱即用多模态与评审剧本** | 内置通用多模态工作站（`multimodal-studio`）、电商商品图→视频（`ecommerce-studio`）、AI 漫剧分镜→尾帧续拍（`short-drama`）与多模型盲测代码评审（`code-review-arena`） |

---

## 🧠 预置国产旗舰模型

安装后在 DSH「设置 → 模型 → 深空渡 Shenkongdu」自动出现，一把 Key 随时切换：

- **对话与深度推理**：`DeepSeek-V4.1-Flash-1214` · `DeepSeek-V4-Pro` · `Qwen4-Max` · `Qwen3.8-Max` · `Qwen3.6-Flash` · `GLM-5.4` · `Kimi-K3.1-Pro` · `MiniMax-M4` · `MiniMax-M3.1-Flash`（均支持多模态视觉输入）
- **图像生成与编辑**：`Seedream 5.5` · `Seedream 5.0 Flash` · `Qwen-Image 3.0` · `Wan 2.7`
- **视频生成与续拍**：`Seedance 2.6 / 2.5 / 2.0` · `Kling 4.0 / 4.5 Preview` · `HappyWan` · `Wan 3.0`

---

## 📚 延伸阅读与支持

- 📖 **完整接入文档**：[shenkongdu.com/docs/use-cases/deepseek-harness](https://shenkongdu.com/docs/use-cases/deepseek-harness)
- 🚀 **应用广场（DSH 交互预览）**：[shenkongdu.com/apps](https://shenkongdu.com/apps)
- 🛠️ **工程实战专栏**：
  - [把 DeepSeek Harness 变成多模态生产工作站：视觉外挂、多图融合与尾帧续拍实战（v0.3.3）](https://shenkongdu.com/blog/dsh-multimodal-studio-v03)
  - [开源之上，再造可能：魔数校验、多视频协议适配与 Agent 自感知更新（v0.2.14）](https://shenkongdu.com/blog/dsh-multimodal-engineering-v02)
  - [给 DSH 加上 Seedance 生视频：踩平异步轮询与 Windows 沙箱（v0.2.4）](https://shenkongdu.com/blog/dsh-seedance-video-sandbox-v02)
- 💰 **模型广场与透明定价**：[shenkongdu.com/models](https://shenkongdu.com/models)
- 📢 **产品动态**：[shenkongdu.com/docs/changelog](https://shenkongdu.com/docs/changelog)

## 📄 开源协议

基于 [MIT License](./LICENSE) 开源，欢迎提 Issue 与 PR。
