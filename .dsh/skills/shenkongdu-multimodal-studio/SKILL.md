---
name: shenkongdu-multimodal-studio
description: 使用深空渡（shenkongdu.com）DSH 插件进行多模型专家会诊、视觉看图外挂、多参考图生图/异步批量出图，以及 AI 漫剧/短视频的多镜头尾帧续拍、并发渲染与四帧宫格验收。每当用户使用深空渡模型做画图、改图、生视频、参考视频风格迁移、多镜头短片、多模型评审，或当前纯文本模型需要查看本地截图/设计稿时，优先参考本指南。
---

# 深空渡多模态与多模型工作站指南

本 Skill 随 `@sinogate/dsh-plugin-shenkongdu` 原生内置，帮助 Agent 正确组合深空渡的 8 个工具，少踩坑、省费用、出片更稳。

- **未配置 API Key 时**：`shenkongdu_list_models` 免 Key 可直接查询目录与实时报价；若任意工具返回 3 步开通指引，请将可点击链接（`https://shenkongdu.com/app/keys?utm_source=dsh`）与新用户免费 ¥1 体验券提示原样展示给用户，切勿省略网址。

## 1. 跨模型会诊与视觉外挂（`shenkongdu_ask_model`）

- 当主对话正在使用高性价比的 `deepseek-v4.1-flash-1214`（保持上下文缓存命中）或纯文本模型 `deepseek-v4-pro`，遇到**复杂架构复核**或**需要查看本地图片/报错截图/设计稿**时，**无需切换会话模型**，直接调用 `shenkongdu_ask_model`。
- 看图默认选用 `qwen4-max`（或 `glm-5.4` / `kimi-k3.1-pro`），直接把本地文件路径传进 `image_paths`，插件会自动完成魔数校验与 base64 转码。
- 需要横向对比 2–4 个旗舰模型或对某个本地代码文件做交叉代码评审时，调用 `shenkongdu_compare_models`（支持 `system` 与 `file_path`）。

## 2. 图像生产与批量抽卡（`shenkongdu_generate_image` / `shenkongdu_batch_generate_images`）

- **单图/多参考图融合**：调用 `shenkongdu_generate_image`，传单图用 `image_url`，传 2–6 张参考图（如角色三视图 + 场景构图图、电商白底图 + 风格参考图）用 `image_urls`，提示词中用「图1」「图2」指代对应参考图。
- **批量出图/分镜抽卡**：需要一次出 2–8 张候选图或分镜图时，优先使用 `shenkongdu_batch_generate_images`（走异步并发队列 `/v1/images/jobs`），默认自动生成一张 `*_grid.jpg` 网格接触表。先读取网格预览图帮用户挑出最佳候选，再呈现原图。
- **不要再用终端 `curl`/`Invoke-WebRequest` 下载图片**：插件已内置 45s 超时 + `upstream_url` 原厂直链自动容灾落盘，并按文件头魔数自动对齐 `.jpg`/`.png`/`.webp` 后缀。

## 3. 视频生成、风格迁移与多镜头续拍（`shenkongdu_generate_video` / `shenkongdu_check_video_status`）

### 模型选型实测经验（避免返工烧钱）
- **参考视频大幅改画风（如写实转水彩/二次元/油画）**：优先选用 **`happywan`** 或 **`happywan-prime`**；`seedance-2-0-mini` 在参考视频模式下更偏保持原片质感，不适合强风格重绘。
- **若希望用 Seedance 系列做强风格化**：先用 `shenkongdu_generate_image`（Seedream）把首帧改成目标画风，再用改好的图作为 `image_url` 走图生视频（i2v）。
- **成本控制**：试拍阶段默认使用 **480P 或 720P**；仅当用户明确要求高精成片时再切 **1080P / 4K**（4K 单次费用显著更高，生成前先调用 `shenkongdu_list_models` 核对单价并告知用户）。
- **可灵（Kling）系列**：`kling-4.0` 支持 720P/1080P/4K 与可选 `hdr: true`（1080P/4K 生效，额外按秒加收）；`kling-4.5-preview` 支持先用 480P 拍样片，满意后传 `draft_task_id` 直接升 1080P 正片。

### 多镜头连续短片流水线
1. 第一镜头正常调用 `shenkongdu_generate_video` 生成本地 MP4。
2. 后续镜头只需传入 `from_last_frame_of: "<上一段本地 MP4 路径>"`，插件会自动用本机 `ffmpeg` 精准抽取尾帧作为下一段首帧锚点，保持人物、场景与光影连贯。
3. **多镜头并行渲染**：需要同时生成 3–5 个独立分镜时，先以 `wait: false` 连续提交所有任务拿到 ID 列表，再调用一次 `shenkongdu_check_video_status(id="vid_1,vid_2,vid_3", wait_seconds=120)` 并发等待并自动落盘全部成片。

### 成片质检与内嵌预览规范
- 成片落盘后，插件默认自动生成 **`*_grid.jpg`（2×2 四帧验收宫格图）**与 `*_preview.jpg`。
- 直接读取 `*_grid.jpg` 即可在 1 次读图内同时检查动作连贯性与画风达标情况，无需手动拼 ffmpeg 命令抽帧。
- **回复正文务必内嵌大图预览**：无论是单图/改图、批量网格图还是视频四帧宫格图，只要已落盘到本地，最终回复正文中必须使用带感叹号的 Markdown 图片语法 `![预览说明](<本地绝对路径>)` 直接把成片或 `*_grid.jpg` 渲染在聊天气泡内（切勿漏掉 `!` 写成普通超链接），同时再附带 `present files` 交付原图/MP4。
- 若工作区同时安装了下游确定性剪辑插件（如 `dsh-timeline-studio-plugin`），可将深空渡落盘的本地 MP4 路径直接交给下游进行多轨剪辑、加字幕与画幅重构。
