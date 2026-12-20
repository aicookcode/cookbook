# GSC & GA4 自动每日监控模板（GitHub Actions + Google Sheets）

零服务器成本、全托管、幂等覆盖更新的多站点 **Google Search Console (GSC) + Google Analytics 4 (GA4)** 每日数据采集模板。

> 配套详细实战教程与踩坑复盘：[`https://aicookcode.com/articles/gsc-ga4-automation/`](https://aicookcode.com/articles/gsc-ga4-automation/)
>
> **单独下载本目录**：可直接在 [downloadgit](https://downgit.github.io/#/home) 输入本目录地址 `https://github.com/aicookcode/cookbook/tree/main/2026-12-gsc-ga4-automation` 下载。

## 安全提醒（必读）

- **本目录（Public）**：仅用于分享脱敏后的脚本与工作流结构，**切勿**在此提交任何真实域名、密钥、Refresh Token 或业务数据。
- **你的实际运行仓库（Private）**：复制本目录内容到你自己的 **Private Repository**（私有仓库）根目录，并在 GitHub Secrets 中配置以下 5 个密钥。

## 目录结构

```text
.
├── .github/workflows/daily-metrics.yml  # 每日 UTC 14:00 定时任务 + 手动补数入口
├── fetch_metrics.py                     # 9 张诊断表自动建表 + 按 (date, domain) 幂等写入
├── requirements.txt                     # Python 依赖清单
└── README.md
```

## 快速开始

1. **创建私有仓库并上传文件**：新建一个 **Private Repo**（私有仓库），通过上方的 [downloadgit](https://downgit.github.io/#/home) 单独下载本目录（或直接克隆本仓库后取出该目录），将目录内的**全部文件（含隐藏的 `.github/` 文件夹）**推送到你私有仓库的**根目录**下。
2. **签发正式版 OAuth Refresh Token**：
   - 在 Google Cloud Console 的 **Google Auth Platform → Branding** 填写首页、隐私政策与 Authorized domains，在 **Audience** 页面将应用切至 **`In production`**（个人自用**无需**点 Submit for verification）。
   - 使用 `access_type="offline"` 与 `prompt="consent"` 重新签发包含以下 3 个 Scope 的专属 Refresh Token：
     - `https://www.googleapis.com/auth/analytics.readonly`
     - `https://www.googleapis.com/auth/webmasters.readonly`
     - `https://www.googleapis.com/auth/spreadsheets`
3. **准备空白 Google Sheet**：复制 URL 中的 `YOUR_SHEET_ID`（首次运行时脚本会自动创建 9 张诊断表 + `Action_Items` + `Reviews` 共 11 个标签页及表头）。
4. **配置 GitHub Secrets**：在私有仓库 `Settings → Secrets and variables → Actions` 添加下表 5 个 Secrets。

## GitHub Secrets 配置表

| Secret 名称 | 说明 | 示例（脱敏占位符） |
| --- | --- | --- |
| `GOOGLE_CLIENT_ID` | OAuth 2.0 客户端 ID | `YOUR_OAUTH_CLIENT_ID` |
| `GOOGLE_CLIENT_SECRET` | OAuth 2.0 客户端密钥 | `YOUR_OAUTH_CLIENT_SECRET` |
| `GOOGLE_REFRESH_TOKEN` | 正式版（`In production`）三权限合一 Refresh Token | `YOUR_REFRESH_TOKEN` |
| `GOOGLE_SHEET_ID` | 目标 Google 表格 ID | `YOUR_SHEET_ID` |
| `SITES_CONFIG_JSON` | 监控站点配置 JSON 数组 | 见下方示例 |

### `SITES_CONFIG_JSON` 示例

```json
[
  {
    "domain": "example-a.com",
    "ga4_property_id": "111111111",
    "gsc_site_url": "sc-domain:example-a.com"
  },
  {
    "domain": "example-b.com",
    "ga4_property_id": "222222222",
    "gsc_site_url": "sc-domain:example-b.com"
  },
  {
    "domain": "example-c.com",
    "ga4_property_id": "333333333",
    "gsc_site_url": "sc-domain:example-c.com"
  }
]
```

## 首次补数与日常运行

- **一次性补齐 30 天基线**：进入仓库 `Actions → Daily GSC & GA4 Metrics → Run workflow`，将 `backfill_days` 填入 `30` 并触发。
- **日常自动采集**：工作流默认按 `cron: "0 14 * * *"`（UTC 14:00 = 太平洋时间 06:00/07:00 = 北京时间 22:00）自动运行，`backfill_days` 自动回落为 `1`，避免因太平洋时区未封账导致日期错位。
- **幂等覆盖**：重跑同一天不会产生重复行，脚本会按 `(date, domain)` 自动覆盖旧数据。
