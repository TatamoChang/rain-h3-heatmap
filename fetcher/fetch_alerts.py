"""抓取中央氣象署天氣警特報，整理成網頁使用的 data/alerts.json。

- W-C0033-001：各縣市目前生效的警特報（用來替縣市上色）
- W-C0033-002：各則警特報的內容與影響區域（用來顯示說明文字）

用法:
    export CWA_API_KEY=CWA-xxxx
    python fetcher/fetch_alerts.py
    python fetcher/fetch_alerts.py --input-county raw1.json --input-report raw2.json   # 讀本機原始檔
"""

import argparse
import json
import sys
from datetime import datetime
from pathlib import Path

from fetch_cwa import TPE, fetch, iget

BASE = "https://opendata.cwa.gov.tw/api/v1/rest/datastore/"
COUNTY_ID = "W-C0033-001"
REPORT_ID = "W-C0033-002"


def as_list(v):
    if v is None:
        return []
    return v if isinstance(v, list) else [v]


def normalize_counties(payload):
    """回傳 {縣市名: [{phenomena, significance, start, end}, ...]}，只列有警特報的縣市。"""
    out = {}
    for loc in as_list(iget(iget(payload, "records"), "location")):
        name = iget(loc, "locationName") or ""
        hazards = as_list(iget(iget(loc, "hazardConditions"), "hazards"))
        items = []
        for h in hazards:
            info = iget(h, "info") or {}
            valid = iget(h, "validTime") or {}
            items.append({
                "phenomena": iget(info, "phenomena") or "",
                "significance": iget(info, "significance") or "",
                "start": iget(valid, "startTime"),
                "end": iget(valid, "endTime"),
            })
        if name and items:
            out[name] = items
    return out


def normalize_reports(payload):
    """回傳各則警特報：標題、發布時間、有效時間、內文、影響區域。"""
    out = []
    for rec in as_list(iget(iget(payload, "records"), "record")):
        info = iget(rec, "datasetInfo") or {}
        valid = iget(info, "validTime") or {}
        content = iget(iget(rec, "contents"), "content") or {}
        areas = []
        hazards = iget(iget(rec, "hazardConditions"), "hazards") or {}
        for h in as_list(iget(hazards, "hazard")):
            for loc in as_list(iget(iget(iget(h, "info"), "affectedAreas"), "location")):
                name = iget(loc, "locationName")
                if name and name not in areas:
                    areas.append(name)
        out.append({
            "title": iget(info, "datasetDescription") or "",
            "issued": iget(info, "issueTime"),
            "start": iget(valid, "startTime"),
            "end": iget(valid, "endTime"),
            "text": (iget(content, "contentText") or "").strip(),
            "areas": areas,
        })
    return out


def load(path, dataset_id):
    if path:
        return json.loads(Path(path).read_text(encoding="utf-8-sig"))
    return fetch(BASE + dataset_id)


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--input-county", help=f"改讀本機的 {COUNTY_ID} 原始 JSON")
    p.add_argument("--input-report", help=f"改讀本機的 {REPORT_ID} 原始 JSON")
    p.add_argument("--out", default="data/alerts.json")
    args = p.parse_args(argv)

    county_payload = load(args.input_county, COUNTY_ID)
    if not as_list(iget(iget(county_payload, "records"), "location")):
        sys.exit(f"{COUNTY_ID} 回應中找不到 records.location。最上層欄位：{sorted(county_payload)[:10]}")
    counties = normalize_counties(county_payload)

    try:
        reports = normalize_reports(load(args.input_report, REPORT_ID))
    except Exception as e:  # 內文抓不到不影響縣市上色
        print(f"警告：{REPORT_ID} 讀取失敗，只輸出縣市警特報：{e}", file=sys.stderr)
        reports = []

    out = {
        "source": f"中央氣象署 {COUNTY_ID}、{REPORT_ID} 天氣警特報",
        "generated_at": datetime.now(TPE).isoformat(timespec="seconds"),
        "counties": counties,
        "reports": reports,
    }
    Path(args.out).parent.mkdir(parents=True, exist_ok=True)
    Path(args.out).write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
    kinds = sorted({h["phenomena"] + h["significance"] for v in counties.values() for h in v})
    print(f"寫出 {args.out}：{len(counties)} 個縣市有警特報（{'、'.join(kinds) or '無'}），{len(reports)} 則內文")


if __name__ == "__main__":
    main()
