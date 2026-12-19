"""抓取水保局 246 雨量站資料，整理成網頁使用的 JSON。

用法:
    python fetcher/fetch_rain.py                       # 全台，輸出 data/latest.json
    python fetcher/fetch_rain.py --county 高雄市        # 只留某縣市
    python fetcher/fetch_rain.py --dump-raw raw.json   # 另存 API 原始回應，方便核對欄位

只用標準函式庫，不需要資料庫。
"""
import argparse
import json
import sys
from datetime import datetime, timezone, timedelta
from pathlib import Path
from urllib.request import Request, urlopen

API_URL = "https://246.swcb.gov.tw/webService/GetRainData.ashx"
TPE = timezone(timedelta(hours=8))

# 輸出欄位 -> API 可能使用的欄位名稱（依序嘗試，不分大小寫）。
# 已知的 county / rainStationName / belong / min10 / time 來自 s246 專案；
# 其餘為候選名稱，第一次連上 API 後請用 --dump-raw 核對並修正。
FIELD_CANDIDATES = {
    "name": ["rainStationName", "stationName", "name"],
    "id": ["rainStationID", "stationID", "stationId", "id", "code"],
    "county": ["county", "countyName"],
    "town": ["town", "townName", "township"],
    "belong": ["belong", "agency"],
    "time": ["time", "dataTime", "obsTime"],
    "lat": ["lat", "latitude", "y", "TWD97Lat", "wgs84Lat"],
    "lon": ["lon", "lng", "longitude", "x", "TWD97Lon", "wgs84Lon"],
}

# 累積雨量時段 -> 候選欄位名稱
RAIN_CANDIDATES = {
    "10m": ["min10", "rain10min", "10min"],
    "1h": ["hour1", "rain1hr", "1hr", "hr1", "h1"],
    "3h": ["hour3", "rain3hr", "3hr", "hr3", "h3"],
    "6h": ["hour6", "rain6hr", "6hr", "hr6", "h6"],
    "12h": ["hour12", "rain12hr", "12hr", "hr12", "h12"],
    "24h": ["hour24", "rain24hr", "24hr", "hr24", "h24", "day1"],
}


def pick(record, candidates):
    lower = {k.lower(): k for k in record}
    for c in candidates:
        key = lower.get(c.lower())
        if key is not None:
            return record[key]
    return None


def to_float(value):
    """'-'、空字串、負值（儀器異常代碼）一律視為缺值。"""
    if value is None:
        return None
    try:
        v = float(str(value).strip())
    except ValueError:
        return None
    return v if v >= 0 else None


def normalize(raw, county=None):
    stations, skipped = [], 0
    for rec in raw:
        if county and pick(rec, FIELD_CANDIDATES["county"]) != county:
            continue
        lat = to_float(pick(rec, FIELD_CANDIDATES["lat"]))
        lon = to_float(pick(rec, FIELD_CANDIDATES["lon"]))
        # 台灣本島與離島的大致範圍，擋掉座標缺漏或填錯的站
        if lat is None or lon is None or not (20 < lat < 27 and 116 < lon < 123):
            skipped += 1
            continue
        name = pick(rec, FIELD_CANDIDATES["name"]) or ""
        stations.append({
            "id": str(pick(rec, FIELD_CANDIDATES["id"]) or name),
            "name": name,
            "county": pick(rec, FIELD_CANDIDATES["county"]) or "",
            "town": pick(rec, FIELD_CANDIDATES["town"]) or "",
            "belong": pick(rec, FIELD_CANDIDATES["belong"]) or "",
            "lat": lat,
            "lon": lon,
            "rain": {k: to_float(pick(rec, c)) for k, c in RAIN_CANDIDATES.items()},
        })
    return stations, skipped


def fetch(url=API_URL, timeout=30):
    req = Request(url, headers={"User-Agent": "rain-h3-heatmap/1.0"})
    with urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8-sig"))


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--url", default=API_URL)
    p.add_argument("--input", help="改讀本機的原始 JSON 檔（不連網）")
    p.add_argument("--county", help="只保留此縣市，例如 高雄市")
    p.add_argument("--out", default="data/latest.json")
    p.add_argument("--dump-raw", help="另存 API 原始回應到此路徑")
    args = p.parse_args(argv)

    if args.input:
        raw = json.loads(Path(args.input).read_text(encoding="utf-8-sig"))
    else:
        raw = fetch(args.url)
    if isinstance(raw, dict):  # 有些 API 會包一層 {"data": [...]}
        raw = next((v for v in raw.values() if isinstance(v, list)), [])
    if args.dump_raw:
        Path(args.dump_raw).write_text(json.dumps(raw, ensure_ascii=False, indent=1), encoding="utf-8")

    stations, skipped = normalize(raw, args.county)
    if raw and not stations:
        sys.exit(f"沒有任何站有可用座標。API 欄位為: {sorted(raw[0].keys())}\n"
                 "請修改 FIELD_CANDIDATES 的 lat/lon 候選名稱。")
    missing = [k for k in RAIN_CANDIDATES if all(s["rain"][k] is None for s in stations)]
    if missing:
        print(f"警告: 找不到這些時段的雨量欄位: {missing}", file=sys.stderr)

    obs_time = pick(raw[0], FIELD_CANDIDATES["time"]) if raw else None
    out = {
        "source": args.input or args.url,
        "obs_time": obs_time,
        "generated_at": datetime.now(TPE).isoformat(timespec="seconds"),
        "sample": False,
        "stations": stations,
    }
    Path(args.out).parent.mkdir(parents=True, exist_ok=True)
    Path(args.out).write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
    print(f"寫出 {len(stations)} 站到 {args.out}（略過 {skipped} 站沒有座標）")


if __name__ == "__main__":
    main()
