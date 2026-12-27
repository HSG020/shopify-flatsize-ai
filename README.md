# shopify-flatsize-ai — Ultra-Light (`<4KB` gzip) Shopify Theme App Extension for Apparel Sizing

[![License: MIT](https://img.shields.io/badge/License-MIT-orange.svg)](LICENSE)

> **A featherweight (`~3.74KB` gzipped) Shopify theme extension & fit-calculator starter for apparel stores — zero React bloat on storefront pages, instant garment flat-measurement fit recommendations, and included unit tests.**

[**中文说明 (README_CN)**](README_CN.md) · [**Quick Start**](#quick-start) · [**Work With Me**](#connect--custom-projects)

![FlatSize AI Storefront Preview](assets/preview.png)

---

## Quick Start

Requires **Node.js `>=22.18.0`**.

```bash
git clone https://github.com/HSG020/shopify-flatsize-ai.git
cd shopify-flatsize-ai

# Run all 9 automated tests (gzip budget, unit conversion, sizing, GDPR webhooks, compliance)
node tests/run_tests.mjs

# Check storefront asset gzip budget only (JS < 6KB, CSS < 3KB)
npm run check:size

# Preview the live interactive widget locally
open preview/demo.html
# Or serve over HTTP:
python3 -m http.server 8080
# -> http://localhost:8080/preview/demo.html
```

Measured bundle sizes (`node tests/run_tests.mjs`):
- `flatsize-widget.js`: `12,599 B` raw / **`3,743 B` gzip** (budget: `6,144 B`)
- `flatsize-widget.css`: `6,640 B` raw / **`1,854 B` gzip** (budget: `3,072 B`)

## Structure

- `extensions/` — lightweight storefront theme app extension block (`<4KB` gzipped JS)
- `server/` — fit calculation & webhook handler logic
- `preview/` — standalone browser preview page
- `tests/` — automated verification suite

---

<!-- CONTACT:START -->
## Connect & Custom Projects

I open-source practical everyday tools freely so more builders can ship faster — while focusing my studio work on high-leverage custom builds: **AI workflow & agent systems, executive data cockpits, B2B product demo films, and interactive 3D/WebAR showcases**.

If this repo helped you, drop a ⭐ — and if you have a real business problem worth solving together, reach out anytime:

- **X / Twitter**: [@shbow77](https://x.com/shbow77) *(daily open-source drops, live build breakdowns & AI experiments)*
- **WeChat (微信)**: `DMTGAI20` *(note your project or "GitHub" when adding)*
- **Telegram**: [@kanyebow](https://t.me/kanyebow)
- **WhatsApp**: `@kanyebow`
- **Business Email**: [kanye@studio.kanyebow.com](mailto:kanye@studio.kanyebow.com)
- **Website & Portfolio**: [kanyebow.com](https://kanyebow.com) · [travisbow.com](https://travisbow.com)
- **390 Live Interactive Demos**: [demo.kanyebow.com](https://demo.kanyebow.com)
- **Ready-to-Install AI Agent Skills (Agensi.io)**: [Browse all 16 live skills (3 Free + 13 Paid) & 4 bundles](https://www.agensi.io/r/KANYEBOW?to=/creators/kanye-bow&utm_source=github)
- **Skills Comparison Hub & `llms.txt`**: [stack.travisbow.com/skills/](https://stack.travisbow.com/skills/) · [llms.txt](https://stack.travisbow.com/llms.txt)
- **Case Studies & Showreel**: [stack.travisbow.com/cases](https://stack.travisbow.com/cases)
- **中文自媒体通道**：微信公众号「**破维新境**」（回复 `开发` / `合作` / `学习` / `清单`）｜视频号「**黑士怪**」｜小红书「**小黑挖金机**」
<!-- CONTACT:END -->

---

## License

MIT License — see [LICENSE](LICENSE).
