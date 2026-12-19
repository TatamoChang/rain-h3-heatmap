# 累積雨量 H3 熱度圖

把雨量站的累積雨量內插到 [H3](https://h3geo.org/) 六角網格上，畫成熱度圖。

![畫面](docs/screenshot.png)

> 截圖使用的是 `data/sample.json` 合成範例資料，不是真實觀測。

這是由以下幾個舊專案整合出來的第一步（方案 1：坡地災害整合儀表板的「累積雨量圖」部分）：

| 來源專案 | 沿用的東西 |
|---|---|
| s246 | 水保局 246 雨量 API 的抓取方式與欄位（`county`、`rainStationName`、`min10`、`time`） |
| H3-Map | Leaflet + h3-js 的六角網格做法 |
| LocalWeatherStationSystem | 定時更新資料的流程（這裡改用 GitHub Actions 排程，不需要資料庫） |

## 架構

```
fetcher/fetch_rain.py   抓 246 API → data/latest.json（只用 Python 標準函式庫）
fetcher/make_sample.py  產生合成範例資料 data/sample.json
web/                    純前端網頁（Leaflet + h3-js，已放在 web/vendor，不靠 CDN）
.github/workflows/      每 10 分鐘抓資料並部署到 GitHub Pages
```

網頁會先讀 `data/latest.json`，讀不到時自動改用 `data/sample.json`，並在畫面上標示「範例資料」。
也可以用網址參數指定資料檔：`web/?data=../data/xxx.json`。

## 網頁功能

- 累積時段：1 / 3 / 6 / 12 / 24 小時
- 網格大小：H3 解析度 6、7、8（邊長約 3.7 / 1.4 / 0.5 km）
- 計算方式
  - **內插（反距離加權，IDW）**：每格用內插半徑內所有測站加權平均，權重為距離平方的倒數；半徑外沒有測站的格子不著色。
  - **只看格內測站**：不內插，只畫有測站的格子，同格多站取最大值。
- 色階：中央氣象署累積雨量常用色階，小於 1 mm 不著色
- 點擊網格顯示估計雨量、參考測站數與 H3 編號

同一色階的格子會用 `cellsToMultiPolygon` 合併成一個多邊形再畫，所以解析度 8、上萬格也能順暢操作。

## 本機執行

```bash
python fetcher/fetch_rain.py --county 高雄市   # 抓真實資料（可省略 --county 抓全台）
python -m http.server 8000
# 開 http://localhost:8000/web/
```

沒有網路或 API 抓不到時，直接啟動 http.server 就會顯示範例資料。

## 待確認事項

- **246 API 的座標與累積雨量欄位名稱尚未核對。** s246 只用到 `min10`，其他欄位（經緯度、1/3/6/12/24 小時）目前用候選名稱自動比對，
  定義在 `fetcher/fetch_rain.py` 的 `FIELD_CANDIDATES`、`RAIN_CANDIDATES`。第一次執行時請加 `--dump-raw raw.json` 看實際欄位，並修正候選名稱。
  如果 API 沒有提供座標，需要另外準備一份「站名 → 經緯度」對照表。
- GitHub Actions 的機器在國外，政府網站有可能擋海外連線。若排程一直抓不到資料，可改在國內主機用 cron 執行 `fetch_rain.py`。
- 內插只做簡單的 IDW，沒有考慮地形。山區測站稀疏時，估計值僅供參考。

## 授權

`web/vendor/` 內的 Leaflet（BSD-2-Clause）與 h3-js（Apache-2.0）授權檔一併附上。
