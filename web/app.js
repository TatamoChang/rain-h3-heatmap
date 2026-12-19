/* 累積雨量 H3 熱度圖
 * 資料: ../data/latest.json（fetcher/fetch_rain.py 產生），讀不到時改用 ../data/sample.json
 */
(function () {
  'use strict';

  // 中央氣象署累積雨量常用色階（下限 mm, 顏色）。小於 1 mm 不畫。
  const BINS = [
    [1, '#c1c1c1'], [2, '#99ffff'], [6, '#00ccff'], [10, '#0099ff'], [15, '#0166ff'],
    [20, '#329900'], [30, '#33ff00'], [40, '#ffff00'], [50, '#ffcc00'], [70, '#ff9900'],
    [90, '#ff0000'], [110, '#cc0000'], [130, '#990000'], [150, '#990099'],
    [200, '#cc00cc'], [300, '#ff00ff'],
  ];
  const binIndex = (v) => {
    for (let i = BINS.length - 1; i >= 0; i--) if (v >= BINS[i][0]) return i;
    return -1;
  };

  const $ = (id) => document.getElementById(id);
  const ui = {
    period: $('period'), res: $('res'), method: $('method'), radius: $('radius'),
    radiusOut: $('radiusOut'), opacity: $('opacity'), showStations: $('showStations'),
  };

  const map = L.map('map', { preferCanvas: true }).setView([23.0, 120.6], 9);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 18,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);

  const hexLayer = L.layerGroup().addTo(map);
  const stationLayer = L.layerGroup().addTo(map);
  let data = null;
  let cellValues = new Map(); // h3 index -> { value, n }

  // ---------- 計算 ----------

  function validStations(period) {
    return data.stations.filter((s) => s.rain && s.rain[period] != null);
  }

  /** 反距離加權：每個站把半徑內的網格都登記一次，再對每格做加權平均。 */
  function computeIdw(stations, period, res, radiusKm) {
    const spacing = h3.getHexagonEdgeLengthAvg(res, 'km') * Math.sqrt(3);
    const k = Math.ceil(radiusKm / spacing) + 1;
    const acc = new Map(); // cell -> [sumW, sumWV, n, exact]
    for (const s of stations) {
      const origin = h3.latLngToCell(s.lat, s.lon, res);
      const v = s.rain[period];
      for (const cell of h3.gridDisk(origin, k)) {
        const [clat, clon] = h3.cellToLatLng(cell);
        const d = h3.greatCircleDistance([clat, clon], [s.lat, s.lon], 'km');
        if (d > radiusKm) continue;
        let a = acc.get(cell);
        if (!a) acc.set(cell, (a = [0, 0, 0, null]));
        if (d < 0.05) { a[3] = v; a[2]++; continue; } // 站幾乎就在格中心
        const w = 1 / (d * d);
        a[0] += w; a[1] += w * v; a[2]++;
      }
    }
    const out = new Map();
    for (const [cell, [sw, swv, n, exact]] of acc) {
      out.set(cell, { value: exact != null ? exact : swv / sw, n });
    }
    return out;
  }

  /** 不內插：只畫有測站的格子，同格多站取最大值。 */
  function computeMax(stations, period, res) {
    const out = new Map();
    for (const s of stations) {
      const cell = h3.latLngToCell(s.lat, s.lon, res);
      const cur = out.get(cell);
      const v = s.rain[period];
      if (!cur) out.set(cell, { value: v, n: 1 });
      else { cur.value = Math.max(cur.value, v); cur.n++; }
    }
    return out;
  }

  // ---------- 繪圖 ----------

  function render() {
    if (!data) return;
    const period = ui.period.value;
    const res = Number(ui.res.value);
    const radius = Number(ui.radius.value);
    const opacity = Number(ui.opacity.value);
    ui.radiusOut.textContent = radius;
    ui.radius.disabled = ui.method.value !== 'idw';

    const stations = validStations(period);
    const t0 = performance.now();
    cellValues = ui.method.value === 'idw'
      ? computeIdw(stations, period, res, radius)
      : computeMax(stations, period, res);

    // 同色的格子合併成一個多邊形再畫，數萬格也不會卡
    const groups = BINS.map(() => []);
    for (const [cell, { value }] of cellValues) {
      const i = binIndex(value);
      if (i >= 0) groups[i].push(cell);
    }
    hexLayer.clearLayers();
    groups.forEach((cells, i) => {
      if (!cells.length) return;
      const polys = h3.cellsToMultiPolygon(cells, false); // [lat, lng]，Leaflet 可直接用
      L.polygon(polys, {
        stroke: false, fillColor: BINS[i][1], fillOpacity: opacity, interactive: false,
      }).addTo(hexLayer);
    });

    stationLayer.clearLayers();
    if (ui.showStations.checked) {
      for (const s of stations) {
        L.circleMarker([s.lat, s.lon], {
          radius: 3, weight: 1, color: '#333', fillColor: '#fff', fillOpacity: 1,
        }).bindTooltip(
          `<b>${escapeHtml(s.name)}</b> ${escapeHtml(s.county)}${escapeHtml(s.town)}<br>` +
          `${periodLabel(period)}：${s.rain[period]} mm`,
          { className: 'station-tip' },
        ).addTo(stationLayer);
      }
    }

    const top = stations.reduce((a, b) => (b.rain[period] > (a ? a.rain[period] : -1) ? b : a), null);
    const drawn = groups.reduce((n, g) => n + g.length, 0);
    $('stats').innerHTML =
      `有效雨量站：${stations.length} / ${data.stations.length}<br>` +
      `著色網格：${drawn.toLocaleString()} 格<br>` +
      (top ? `最大值：${escapeHtml(top.name)} ${top.rain[period]} mm<br>` : '') +
      `計算耗時：${Math.round(performance.now() - t0)} ms`;
  }

  function renderLegend() {
    const rows = BINS.map(([lo, color], i) => {
      const hi = BINS[i + 1] ? BINS[i + 1][0] : null;
      const label = hi ? `${lo} – ${hi}` : `≥ ${lo}`;
      return `<div class="row"><span class="sw" style="background:${color}"></span>${label} mm</div>`;
    });
    $('legend').innerHTML = rows.reverse().join('');
  }

  map.on('click', (e) => {
    if (!data) return;
    const cell = h3.latLngToCell(e.latlng.lat, e.latlng.lng, Number(ui.res.value));
    const hit = cellValues.get(cell);
    const body = hit
      ? `估計 ${periodLabel(ui.period.value)}累積雨量：<b>${hit.value.toFixed(1)} mm</b><br>參考測站數：${hit.n}`
      : '此格沒有測站資料（超出內插半徑）';
    L.popup().setLatLng(e.latlng).setContent(`${body}<br><small>H3：${cell}</small>`).openOn(map);
  });

  // ---------- 工具 ----------

  function periodLabel(p) {
    return { '10m': '10 分鐘', '1h': '1 小時', '3h': '3 小時', '6h': '6 小時', '12h': '12 小時', '24h': '24 小時' }[p] || p;
  }
  function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  async function loadJson(url) {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
    return r.json();
  }

  async function init() {
    renderLegend();
    const params = new URLSearchParams(location.search);
    const src = params.get('data');
    try {
      data = await loadJson(src || '../data/latest.json');
    } catch (err) {
      if (src) { $('meta').textContent = `讀取失敗：${err.message}`; return; }
      data = await loadJson('../data/sample.json');
    }
    if (data.sample) {
      const b = $('banner');
      b.hidden = false;
      b.textContent = '目前顯示的是合成範例資料，不是真實觀測。';
    }
    $('meta').innerHTML = `觀測時間：${escapeHtml(data.obs_time || '未知')}<br>` +
      `資料來源：${escapeHtml(data.source || '')}`;

    // 縮放到所有測站的範圍
    if (data.stations.length) {
      map.fitBounds(data.stations.map((s) => [s.lat, s.lon]), { padding: [20, 20] });
    }
    for (const el of Object.values(ui)) {
      if (el && el.tagName !== 'OUTPUT') el.addEventListener('input', render);
    }
    render();
  }

  init();
})();
