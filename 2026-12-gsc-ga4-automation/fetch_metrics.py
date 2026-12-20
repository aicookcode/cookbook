import datetime as dt
import json
import os
import traceback
from collections import defaultdict
from typing import Dict, List, Tuple

from google.oauth2.credentials import Credentials
from google.auth.transport.requests import Request
from google.analytics.data_v1beta import BetaAnalyticsDataClient
from google.analytics.data_v1beta.types import (
    DateRange,
    Dimension,
    Metric,
    RunReportRequest,
)
from googleapiclient.discovery import build

SCOPES = [
    "https://www.googleapis.com/auth/analytics.readonly",
    "https://www.googleapis.com/auth/webmasters.readonly",
    "https://www.googleapis.com/auth/spreadsheets",
]

TAB_HEADERS: Dict[str, List[str]] = {
    "GA4_Daily": [
        "date", "domain", "sessions", "totalUsers", "newUsers",
        "engagedSessions", "engagementRate", "screenPageViews", "avgSessionDuration",
    ],
    "GA4_NewVsReturning": [
        "date", "domain", "newVsReturning", "sessions",
        "totalUsers", "engagementRate", "avgSessionDuration",
    ],
    "GA4_Channels": [
        "date", "domain", "channelGroup", "sessions", "totalUsers", "engagementRate",
    ],
    "GA4_LandingPages": [
        "date", "domain", "landingPage", "sessions", "totalUsers",
        "engagementRate", "avgSessionDuration",
    ],
    "GA4_Devices": [
        "date", "domain", "deviceCategory", "sessions", "totalUsers", "engagementRate",
    ],
    "GA4_Events": [
        "date", "domain", "eventName", "eventCount", "totalUsers",
    ],
    "GSC_Daily": [
        "date", "domain", "clicks", "impressions", "ctr", "position",
    ],
    "GSC_Pages": [
        "date", "domain", "page", "clicks", "impressions", "ctr", "position",
    ],
    "GSC_QueryPage": [
        "date", "domain", "query", "page", "clicks", "impressions", "ctr", "position",
    ],
    "Action_Items": [
        "id", "week", "domain", "category", "finding", "action",
        "priority", "status", "owner", "evidence_tab", "result_note",
    ],
    "Reviews": [
        "week", "domain", "summary", "anomalies", "top_wins", "top_risks", "next_week_focus",
    ],
}

DATA_TABS = [t for t in TAB_HEADERS if t not in ("Action_Items", "Reviews")]


def get_credentials() -> Credentials:
    creds = Credentials(
        token=None,
        refresh_token=os.environ["GOOGLE_REFRESH_TOKEN"],
        token_uri="https://oauth2.googleapis.com/token",
        client_id=os.environ["GOOGLE_CLIENT_ID"],
        client_secret=os.environ["GOOGLE_CLIENT_SECRET"],
        scopes=SCOPES,
    )
    creds.refresh(Request())
    return creds


def ensure_tabs(sheets_service, spreadsheet_id: str) -> None:
    meta = sheets_service.spreadsheets().get(spreadsheetId=spreadsheet_id).execute()
    existing = {s["properties"]["title"] for s in meta.get("sheets", [])}

    requests = []
    for title in TAB_HEADERS:
        if title not in existing:
            requests.append({"addSheet": {"properties": {"title": title}}})

    if requests:
        sheets_service.spreadsheets().batchUpdate(
            spreadsheetId=spreadsheet_id,
            body={"requests": requests},
        ).execute()

    # 仅在表头为空时写入第一行表头
    for title, headers in TAB_HEADERS.items():
        res = sheets_service.spreadsheets().values().get(
            spreadsheetId=spreadsheet_id,
            range=f"{title}!A1:Z1",
        ).execute()
        if not res.get("values"):
            sheets_service.spreadsheets().values().update(
                spreadsheetId=spreadsheet_id,
                range=f"{title}!A1",
                valueInputOption="RAW",
                body={"values": [headers]},
            ).execute()


def upsert_rows_by_date_domain(
    sheets_service,
    spreadsheet_id: str,
    tab_name: str,
    target_keys: set,
    new_rows: List[List],
) -> None:
    """按 (date, domain) 幂等覆盖更新，避免重复行并允许 Google 修订旧数据。"""
    headers = TAB_HEADERS[tab_name]
    res = sheets_service.spreadsheets().values().get(
        spreadsheetId=spreadsheet_id,
        range=f"{tab_name}!A1:Z",
    ).execute()
    all_values = res.get("values", [])
    existing_data = all_values[1:] if len(all_values) > 1 else []

    kept_rows = [
        row for row in existing_data
        if len(row) < 2 or (str(row[0]), str(row[1])) not in target_keys
    ]
    merged = [headers] + kept_rows + new_rows
    merged[1:] = sorted(merged[1:], key=lambda r: (str(r[0]), str(r[1])))

    # 清空后重写，防止旧行数多于新行数时留下脏尾行
    sheets_service.spreadsheets().values().clear(
        spreadsheetId=spreadsheet_id,
        range=f"{tab_name}!A1:Z",
    ).execute()
    sheets_service.spreadsheets().values().update(
        spreadsheetId=spreadsheet_id,
        range=f"{tab_name}!A1",
        valueInputOption="RAW",
        body={"values": merged},
    ).execute()


def run_ga4_report(
    client: BetaAnalyticsDataClient,
    property_id: str,
    date_str: str,
    dimensions: List[str],
    metrics: List[str],
    limit: int = 250,
):
    req = RunReportRequest(
        property=f"properties/{property_id}",
        date_ranges=[DateRange(start_date=date_str, end_date=date_str)],
        dimensions=[Dimension(name=d) for d in dimensions],
        metrics=[Metric(name=m) for m in metrics],
        limit=limit,
    )
    resp = client.run_report(req)
    rows = []
    for row in resp.rows:
        dims = [v.value for v in row.dimension_values]
        mets = [v.value for v in row.metric_values]
        rows.append(dims + mets)
    return rows


def fetch_ga4_for_site_day(
    ga4_client: BetaAnalyticsDataClient,
    domain: str,
    property_id: str,
    date_str: str,
) -> Dict[str, List[List]]:
    out: Dict[str, List[List]] = defaultdict(list)

    # 1. GA4_Daily
    daily = run_ga4_report(
        ga4_client, property_id, date_str,
        dimensions=[],
        metrics=[
            "sessions", "totalUsers", "newUsers", "engagedSessions",
            "engagementRate", "screenPageViews", "averageSessionDuration",
        ],
        limit=1,
    )
    for r in daily:
        out["GA4_Daily"].append([date_str, domain] + r)

    # 2. GA4_NewVsReturning
    for r in run_ga4_report(
        ga4_client, property_id, date_str,
        dimensions=["newVsReturning"],
        metrics=["sessions", "totalUsers", "engagementRate", "averageSessionDuration"],
        limit=20,
    ):
        out["GA4_NewVsReturning"].append([date_str, domain] + r)

    # 3. GA4_Channels
    for r in run_ga4_report(
        ga4_client, property_id, date_str,
        dimensions=["sessionDefaultChannelGroup"],
        metrics=["sessions", "totalUsers", "engagementRate"],
        limit=50,
    ):
        out["GA4_Channels"].append([date_str, domain] + r)

    # 4. GA4_LandingPages
    for r in run_ga4_report(
        ga4_client, property_id, date_str,
        dimensions=["landingPagePlusQueryString"],
        metrics=["sessions", "totalUsers", "engagementRate", "averageSessionDuration"],
        limit=200,
    ):
        out["GA4_LandingPages"].append([date_str, domain] + r)

    # 5. GA4_Devices
    for r in run_ga4_report(
        ga4_client, property_id, date_str,
        dimensions=["deviceCategory"],
        metrics=["sessions", "totalUsers", "engagementRate"],
        limit=20,
    ):
        out["GA4_Devices"].append([date_str, domain] + r)

    # 6. GA4_Events
    for r in run_ga4_report(
        ga4_client, property_id, date_str,
        dimensions=["eventName"],
        metrics=["eventCount", "totalUsers"],
        limit=200,
    ):
        out["GA4_Events"].append([date_str, domain] + r)

    return out


def fetch_gsc_for_site_day(
    gsc_service,
    domain: str,
    site_url: str,
    date_str: str,
) -> Dict[str, List[List]]:
    out: Dict[str, List[List]] = defaultdict(list)

    def _query(dimensions: List[str], row_limit: int = 250):
        body = {
            "startDate": date_str,
            "endDate": date_str,
            "dimensions": dimensions,
            "rowLimit": row_limit,
            "dataState": "all",
        }
        res = gsc_service.searchanalytics().query(siteUrl=site_url, body=body).execute()
        return res.get("rows", [])

    # 7. GSC_Daily
    daily_rows = _query(["date"], row_limit=5)
    for row in daily_rows:
        out["GSC_Daily"].append([
            date_str, domain,
            row.get("clicks", 0),
            row.get("impressions", 0),
            round(row.get("ctr", 0), 6),
            round(row.get("position", 0), 2),
        ])

    # 8. GSC_Pages
    for row in _query(["page"], row_limit=200):
        out["GSC_Pages"].append([
            date_str, domain,
            row["keys"][0],
            row.get("clicks", 0),
            row.get("impressions", 0),
            round(row.get("ctr", 0), 6),
            round(row.get("position", 0), 2),
        ])

    # 9. GSC_QueryPage（挖高曝光0点击、4-20潜力词、关键词内耗）
    for row in _query(["query", "page"], row_limit=500):
        out["GSC_QueryPage"].append([
            date_str, domain,
            row["keys"][0],
            row["keys"][1],
            row.get("clicks", 0),
            row.get("impressions", 0),
            round(row.get("ctr", 0), 6),
            round(row.get("position", 0), 2),
        ])

    return out


def compute_target_dates(backfill_days: int) -> List[str]:
    # 以太平洋时间近似对齐：UTC 14:00 触发时，太平洋时间已是当日清晨，
    # 昨日（T-1）的数据已完整封账。GSC 通常有 2-3 天延迟，如需自动覆盖可同时拉 T-1~T-3。
    today_utc = dt.datetime.now(dt.timezone.utc).date()
    end_date = today_utc - dt.timedelta(days=1)
    start_date = end_date - dt.timedelta(days=max(backfill_days, 1) - 1)
    dates = []
    cur = start_date
    while cur <= end_date:
        dates.append(cur.isoformat())
        cur += dt.timedelta(days=1)
    return dates


def main() -> None:
    spreadsheet_id = os.environ["GOOGLE_SHEET_ID"]
    sites = json.loads(os.environ["SITES_CONFIG_JSON"])
    # 定时任务默认回落为 1（推荐平时设 1 或 3，手动补数传 30）
    backfill_days = int(os.environ.get("BACKFILL_DAYS") or "1")
    target_dates = compute_target_dates(backfill_days)
    print(f"Target dates ({len(target_dates)}): {target_dates[0]} .. {target_dates[-1]}")

    creds = get_credentials()
    sheets_service = build("sheets", "v4", credentials=creds, cache_discovery=False)
    gsc_service = build("searchconsole", "v1", credentials=creds, cache_discovery=False)
    ga4_client = BetaAnalyticsDataClient(credentials=creds)

    ensure_tabs(sheets_service, spreadsheet_id)

    collected: Dict[str, List[List]] = defaultdict(list)
    processed_keys = set()
    failures: List[Tuple[str, str]] = []

    for site in sites:
        domain = site["domain"]
        property_id = site["ga4_property_id"]
        site_url = site["gsc_site_url"]
        try:
            for date_str in target_dates:
                ga4_data = fetch_ga4_for_site_day(ga4_client, domain, property_id, date_str)
                gsc_data = fetch_gsc_for_site_day(gsc_service, domain, site_url, date_str)
                for tab, rows in ga4_data.items():
                    collected[tab].extend(rows)
                for tab, rows in gsc_data.items():
                    collected[tab].extend(rows)
                processed_keys.add((date_str, domain))
            print(f"[OK] {domain}: fetched {len(target_dates)} day(s)")
        except Exception as exc:
            # 单站异常隔离，不中断其他站点写入
            failures.append((domain, str(exc)))
            print(f"[ERROR] {domain}: {exc}")
            traceback.print_exc()

    if processed_keys:
        for tab in DATA_TABS:
            upsert_rows_by_date_domain(
                sheets_service,
                spreadsheet_id,
                tab,
                processed_keys,
                collected.get(tab, []),
            )
            print(f"[UPSERT] {tab}: wrote {len(collected.get(tab, []))} row(s)")

    if failures:
        print("Partial failures:", failures)
        raise SystemExit(1)


if __name__ == "__main__":
    main()
