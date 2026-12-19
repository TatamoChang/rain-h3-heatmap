"""抓取中央氣象署「自動雨量站-雨量觀測資料」(O-A0002-001)，整理成網頁使用的 JSON。

金鑰：到 https://opendata.cwa.gov.tw 註冊會員取得（免費），放在環境變數 CWA_API_KEY。
      氣象署要求 header 只放金鑰本身（Authorization: CWA-xxxx），不能加 Bearer。

用法:
    CWA_API_KEY=CWA-xxxx python fetcher/fetch_cwa.py
    python fetcher/fetch_cwa.py --county 高雄市
    python fetcher/fetch_cwa.py --dump-raw raw.json   # 另存原始回應，方便核對欄位
    python fetcher/fetch_cwa.py --input raw.json      # 讀本機原始檔（不連網）

只用標準函式庫。
"""
import argparse
import json
import os
import sys
from datetime import datetime, timezone, timedelta
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

API_URL = "https://opendata.cwa.gov.tw/api/v1/rest/datastore/O-A0002-001"
TPE = timezone(timedelta(hours=8))

# 輸出時段 -> RainfallElement 底下的欄位名稱（比對不分大小寫，
# 因為氣象署文件裡 Past6Hr / Past6hr 這類大小寫並不一致）
RAIN_FIELDS = {
    "10m": "Past10Min",
    "1h": "Past1hr",
    "3h": "Past3hr",
    "6h": "Past6hr",
    "12h": "Past12hr",
    "24h": "Past24hr",
}


def iget(obj, key, default=None):
    """不分大小寫取 dict 的值。"""
    if not isinstance(obj, dict):
        return default
    if key in obj:
        return obj[key]
    low = key.lower()
    for k, v in obj.items():
        if k.lower() == low:
            return v
    return default


def to_float(value):
    """負值是氣象署的特殊代碼（儀器故障、暫停觀測等），一律視為缺值。"""
    if isinstance(value, dict):  # 有些欄位是 {"Precipitation": 1.5}
        value = iget(value, "Precipitation")
    if value is None:
        return None
    try:
        v = float(str(value).strip())
    except ValueError:
        return None
    return v if v >= 0 else None


def wgs84(geo):
    """從 GeoInfo.Coordinates 取 WGS84 座標；沒有就退而求其次用第一組。"""
    coords = iget(geo, "Coordinates") or []
    chosen = next((c for c in coords if str(iget(c, "CoordinateName", "")).upper() == "WGS84"), None)
    chosen = chosen or (coords[0] if coords else {})
    return to_float(iget(chosen, "StationLatitude")), to_float(iget(chosen, "StationLongitude"))


def normalize(payload, county=None):
    records = iget(payload, "records") or {}
    raw_stations = iget(records, "Station") or []
    stations, skipped, obs_times = [], 0, []
    for st in raw_stations:
        geo = iget(st, "GeoInfo") or {}
        st_county = iget(geo, "CountyName") or ""
        if county and st_county != county:
            continue
        lat, lon = wgs84(geo)
        if lat is None or lon is None or not (20 < lat < 27 and 116 < lon < 123):
            skipped += 1
            continue
        rain_el = iget(st, "RainfallElement") or {}
        obs = iget(iget(st, "ObsTime") or {}, "DateTime")
        if obs:
            obs_times.append(obs)
        stations.append({
            "id": iget(st, "StationId") or "",
            "name": iget(st, "StationName") or "",
            "county": st_county,
            "town": iget(geo, "TownName") or "",
            "belong": "中央氣象署",
            "lat": lat,
            "lon": lon,
            "obs_time": obs,
            "rain": {k: to_float(iget(rain_el, f)) for k, f in RAIN_FIELDS.items()},
        })
    return stations, skipped, (max(obs_times) if obs_times else None), len(raw_stations)


def fetch(url=API_URL, timeout=60):
    headers = {"User-Agent": "rain-h3-heatmap/1.0", "Accept": "application/json"}
    key = os.environ.get("CWA_API_KEY")
    if key:
        headers["Authorization"] = key
    req = Request(url + "?format=JSON", headers=headers)
    try:
        with urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8-sig"))
    except HTTPError as e:
        if e.code in (401, 403):
            sys.exit(f"氣象署回應 {e.code}：金鑰錯誤或沒有提供。請設定環境變數 CWA_API_KEY（不要加 Bearer）。")
        raise


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--url", default=API_URL)
    p.add_argument("--input", help="改讀本機的原始 JSON 檔（不連網）")
    p.add_argument("--county", help="只保留此縣市，例如 高雄市")
    p.add_argument("--out", default="data/latest.json")
    p.add_argument("--dump-raw", help="另存原始回應到此路徑")
    args = p.parse_args(argv)

    payload = (json.loads(Path(args.input).read_text(encoding="utf-8-sig"))
               if args.input else fetch(args.url))
    if args.dump_raw:
        Path(args.dump_raw).write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")

    stations, skipped, obs_time, total = normalize(payload, args.county)
    if total and not stations:
        sys.exit("有資料但沒有任何站有可用座標，請用 --dump-raw 檢查 GeoInfo 結構。")
    if not total:
        sys.exit(f"回應中找不到 records.Station。最上層欄位：{sorted(payload)[:10]}")
    missing = [k for k in RAIN_FIELDS if all(s["rain"][k] is None for s in stations)]
    if missing:
        print(f"警告：這些時段全部沒有值，欄位名稱可能不同：{missing}", file=sys.stderr)

    out = {
        "source": "中央氣象署 O-A0002-001 自動雨量站",
        "obs_time": obs_time,
        "generated_at": datetime.now(TPE).isoformat(timespec="seconds"),
        "sample": False,
        "stations": stations,
    }
    Path(args.out).parent.mkdir(parents=True, exist_ok=True)
    Path(args.out).write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
    print(f"寫出 {len(stations)} 站到 {args.out}（共 {total} 站，略過 {skipped} 站沒有座標），觀測時間 {obs_time}")


if __name__ == "__main__":
    main()
