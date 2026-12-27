# @sinogate/dsh-plugin-shenkongdu

**深空渡（[shenkongdu.com](https://shenkongdu.com)）** 的 [DeepSeek Harness (`dsh`)](https://github.com/deepseek-ai/deepseek-harness) 官方插件。

> **快速开始**：前往 [获取深空渡 API Key（新用户免费赠 ¥1 体验券）](https://shenkongdu.com/app/keys?utm_source=dsh) → 在 DSH **设置 → 模型 → 深空渡 Shenkongdu** 粘贴保存即可启用全部旗舰模型与 8 个工具。

## 核心能力（v0.3）

- **一套 Key 调齐国产旗舰**：预置 `DeepSeek-V4.1-Flash-1214`、`DeepSeek-V4-Pro`、`Qwen4-Max`、`Qwen3.8-Max`、`Qwen3.6-Flash`、`GLM-5.4`、`Kimi-K3.1-Pro`、`MiniMax-M4`、`MiniMax-M3.1-Flash`，完整支持多模态视觉输入。
- **优于官价 + 多上游防限流**：长期享官方牌价折扣，透传上游闲时与上下文缓存优惠，支持微信 / 支付宝 ¥1 起充与企业对公发票。
- **内置 8 个 Agent 工具 + 原生 Agent Skill**：
  - `shenkongdu_list_models`：免 Key 实时查询在线对话、生图与生视频模型目录、人民币公开定价与最新动态
  - `shenkongdu_ask_model`：**跨模型专家会诊 & 视觉外挂** — 不切主会话直接请 `qwen4-max` / `glm-5.4` / `kimi-k3.1-pro` 审题或看本地图片（`image_paths`）
  - `shenkongdu_generate_image`：Seedream 5.5 / Qwen-Image 3.0 / Wan 2.7 文生图与**多参考图融合编辑（`image_urls`，支持本地路径直传）**，内置 `Idempotency-Key` 与容灾自动落盘
  - `shenkongdu_batch_generate_images`：异步队列**一次并发出 2–8 张图**，自动落盘并拼接网格接触表（`*_grid.jpg`）方便一眼挑图
  - `shenkongdu_generate_video`：HappyWan / Seedance 2.0–2.6 / Wan 3.0 文生视频、图生视频、本地 MP4 参考视频编辑与**尾帧续拍（`from_last_frame_of`）**，自动落盘并生成 **2×2 四帧验收宫格图**
  - `shenkongdu_check_video_status`：支持**单 ID 或逗号分隔多 ID 并发查询**，成片就绪自动落盘并生成四帧宫格图
  - `shenkongdu_get_balance`：实时查询可用余额、体验券余额与当前 Key 累计消费/上限
  - `shenkongdu_compare_models`：同一提示词（支持附加 `system` 与本地 `file_path`）并发对比 2–4 个国产旗舰模型，输出耗时与 Token 用量
  - **原生内置 Agent Skill（`shenkongdu-multimodal-studio`）**：自动为 Agent 装配模型选型建议、多镜头尾帧衔接与四帧宫格验收规范。

## 配置 API Key

1. 前往 [深空渡控制台](https://shenkongdu.com/app/keys?utm_source=dsh) 创建 API Key（新注册赠 ¥1 体验券）。
2. 在 DSH 的 **设置 → 模型 → 深空渡 Shenkongdu** 卡片中粘贴密钥并保存（或设置环境变量 `SHENKONGDU_API_KEY`）。
3. 直接在模型选择器切换任意国产旗舰模型，或直接对 Agent 下达下方指令试试：
   - **跨模型看图**：「不切模型，用 `shenkongdu_ask_model` 让 `qwen4-max` 看看工作区里的设计稿，给出优化建议」
   - **异步批量出图**：「用 `shenkongdu_batch_generate_images` 并发画 4 张不同季节的窗台橘猫，拼成网格图让我挑」
   - **视频尾帧续拍**：「以刚才生成的本地 MP4 尾帧续拍下一段 4 秒镜头，输出四帧宫格图验收」

## 安装方式

- **DSH 桌面端（推荐）**：打开左侧 **插件** → 点击右上角 **+ 添加插件** → 输入 `@sinogate/dsh-plugin-shenkongdu` 直接安装。
- **DSH 命令行（可选）**：

```bash
dsh plugin add @sinogate/dsh-plugin-shenkongdu
```

## 文档与支持

- 接入文档：[https://shenkongdu.com/docs/use-cases/deepseek-harness](https://shenkongdu.com/docs/use-cases/deepseek-harness)
- 产品动态：[https://shenkongdu.com/docs/changelog](https://shenkongdu.com/docs/changelog)
- 模型广场：[https://shenkongdu.com/models](https://shenkongdu.com/models)
- License: MIT
