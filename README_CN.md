# shopify-flatsize-ai · 超轻量（`<4KB` gzip）Shopify 服装尺码推荐主题插件

> 面向独立站服装卖家的极简开源 Shopify 主题扩展模板：店面端零框架臃肿（约 `3.74KB` gzip），根据平铺尺寸即时给出尺码建议，自带本地预览页与测试套件。

[**English README**](README.md) · [**快速开始**](#快速开始) · [**联系与定制合作**](#联系我与定制合作)

![FlatSize AI 门店预览](assets/preview.png)

---

## 快速开始

需要 **Node.js `>=22.18.0`**。

```bash
git clone https://github.com/HSG020/shopify-flatsize-ai.git
cd shopify-flatsize-ai

# 运行全部 9 项自动化测试（gzip 体积预算、单位换算、尺码推荐、GDPR Webhook 与合规契约）
node tests/run_tests.mjs

# 仅检查店面端资源 gzip 预算（JS < 6KB、CSS < 3KB）
npm run check:size

# 本地预览交互式尺码弹窗
open preview/demo.html
# 或启动本地静态服务：
python3 -m http.server 8080
# 访问 http://localhost:8080/preview/demo.html
```

实测产物体积：JS **`3,743 B` gzip**（上限 `6KB`），CSS **`1,854 B` gzip**（上限 `3KB`）。

## 目录结构

- `extensions/` — 轻量店面端主题扩展块（`<4KB` gzip JS）
- `server/` — 尺码推荐计算、AI 抽取与 Webhook 处理逻辑
- `preview/` — 零外网请求的本地独立预览页（`preview/demo.html`）
- `tests/` — 自动化验证套件（`node tests/run_tests.mjs`）

---

<!-- CONTACT_CN:START -->
## 联系我与定制合作

日常顺手、通用、能帮到大家的小工具我会持续免费开源；如果你有更复杂、高价值的商业项目需要落地，欢迎直接找我聊：

- **专注方向**：企业 AI 工作流与多智能体落地 · 数据清洗与决策驾驶舱定制 · 商业产品演示片与 3D/WebAR 视觉交付
- **微信直连（WeChat）**：`DMTGAI20`（加好友备注来意或「开源」）
- **Telegram**：[@kanyebow](https://t.me/kanyebow)
- **WhatsApp**：`@kanyebow`
- **X / Twitter**：[@shbow77](https://x.com/shbow77)
- **商务合作邮箱**：[kanye@studio.kanyebow.com](mailto:kanye@studio.kanyebow.com)
- **个人官网 & 390 个在线体验站**：[kanyebow.com](https://kanyebow.com) · [travisbow.com](https://travisbow.com) · [demo.kanyebow.com](https://demo.kanyebow.com)
- **AI 技能商店与全量对比目录**：[Agensi 16 套技能（含 3 免费）与 4 套组合包](https://www.agensi.io/r/KANYEBOW?to=/creators/kanye-bow&utm_source=github_cn) · [技能对比页](https://stack.travisbow.com/skills/)
- **作品与案例展厅**：[stack.travisbow.com/cases](https://stack.travisbow.com/cases)
- **中文自媒体入口**：微信公众号「**破维新境**」（回复 `开发` / `合作` / `学习` / `清单`）｜视频号「**黑士怪**」｜小红书「**小黑挖金机**」
<!-- CONTACT_CN:END -->
