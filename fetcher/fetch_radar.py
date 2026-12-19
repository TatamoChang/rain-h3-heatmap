"""抓取中央氣象署雷達整合回波圖（O-A0058-003，臺灣鄰近地區、無地形），
存成 data/radar.png 與 data/radar.json。

原圖是一張完整的成品圖（白底、灰色陸地、海岸線、標題、色標），去背與投影轉換
在網頁端做（web/app.js 的 radar 區段），這裡只負責下載，維持只用標準函式庫。

用法:
    export CWA_API_KEY=CWA-xxxx
    python fetcher/fetch_radar.py
"""

import argparse
import json
import os
import sys
from datetime import datetime
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urljoin
from urllib.request import HTTPRedirectHandler, Request, build_opener

from fetch_cwa import TPE, iget

DATASET = "O-A0058-003"
META_URL = f"https://opendata.cwa.gov.tw/fileapi/v1/opendataapi/{DATASET}?format=JSON"
UA = "rain-h3-heatmap/1.0"


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def get(url, auth=False, timeout=60):
    """下載 url。fileapi 會 302 轉到 S3，轉址後不能再帶 Authorization（S3 會拒絕），所以自己處理轉址。"""
    headers = {"User-Agent": UA}
    key = os.environ.get("CWA_API_KEY")
    if auth and key:
        headers["Authorization"] = key
    opener = build_opener(NoRedirect)
    try:
        with opener.open(Request(url, headers=headers), timeout=timeout) as resp:
            return resp.read()
    except HTTPError as e:
        if e.code in (301, 302, 303, 307, 308) and e.headers.get("Location"):
            return get(urljoin(url, e.headers["Location"]), auth=False, timeout=timeout)
        if e.code in (401, 403) and auth:
            sys.exit(f"氣象署回應 {e.code}：金鑰錯誤或沒有提供。請設定環境變數 CWA_API_KEY（不要加 Bearer）。")
        raise


def parse_range(text):
    """'118.0-124.0' -> [118.0, 124.0]"""
    lo, hi = str(text).split("-")
    return [float(lo), float(hi)]


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--out-dir", default="data")
    args = p.parse_args(argv)

    meta = json.loads(get(META_URL, auth=True).decode("utf-8-sig"))
    dataset = iget(iget(meta, "cwaopendata"), "dataset") or {}
    params = iget(iget(dataset, "datasetInfo"), "parameterSet") or {}
    resource = iget(dataset, "resource") or {}
    url = iget(resource, "ProductURL")
    if not url:
        sys.exit(f"{DATASET} 回應中找不到 ProductURL：{json.dumps(meta, ensure_ascii=False)[:300]}")

    png = get(url)
    if not png.startswith(b"\x89PNG"):
        sys.exit(f"{url} 不是 PNG（前幾個位元組：{png[:16]!r}）")
    width = int.from_bytes(png[16:20], "big")
    height = int.from_bytes(png[20:24], "big")

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "radar.png").write_bytes(png)
    info = {
        "source": f"中央氣象署 {DATASET} 雷達整合回波圖",
        "obs_time": iget(dataset, "DateTime"),
        "generated_at": datetime.now(TPE).isoformat(timespec="seconds"),
        "image": "radar.png",
        "width": width,
        "height": height,
        "lon": parse_range(iget(params, "LongitudeRange")),
        "lat": parse_range(iget(params, "LatitudeRange")),
    }
    (out_dir / "radar.json").write_text(json.dumps(info, ensure_ascii=False), encoding="utf-8")
    print(f"寫出 {out_dir / 'radar.png'}（{width}x{height}，{len(png) // 1024} KB），觀測時間 {info['obs_time']}")


if __name__ == "__main__":
    main()
