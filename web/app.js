/* 累積雨量 H3 熱度圖
 * 資料（都放在 ../data/，由 GitHub Actions 每 10 分鐘更新）:
 *   latest.json   雨量站（fetcher/fetch_cwa.py），讀不到時改用 sample.json
 *   alerts.json   天氣警特報（fetcher/fetch_alerts.py）
 *   radar.json/png 雷達整合回波圖（fetcher/fetch_radar.py），去背與投影轉換在這裡做
 *   boundaries/   行政區界 TopoJSON（taiwan-atlas）
 */
(function () {
  'use strict';

  // ---------- 常數 ----------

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

  // 雷達回波色階：取自 O-A0058-003 原圖的色標，0–65 dBZ 每 1 dBZ 一色
  const RADAR_COLORS = [
    '#00ffff', '#00ecff', '#00daff', '#00c8ff', '#00b6ff', '#00a3ff', '#0091ff', '#007fff', '#006dff', '#005bff',
    '#0048ff', '#0036ff', '#0024ff', '#0012ff', '#0000ff', '#00ff00', '#00f400', '#00e900', '#00de00', '#00d300',
    '#00c800', '#00be00', '#00b400', '#00aa00', '#00a000', '#009600', '#33ab00', '#66c000', '#99d500', '#ccea00',
    '#ffff00', '#fff400', '#ffe900', '#ffde00', '#ffd300', '#ffc800', '#ffb800', '#ffa800', '#ff9800', '#ff8800',
    '#ff7800', '#ff6000', '#ff4800', '#ff3000', '#ff1800', '#ff0000', '#f40000', '#e90000', '#de0000', '#d30000',
    '#c80000', '#be0000', '#b40000', '#aa0000', '#a00000', '#960000', '#ab0033', '#c00066', '#d50099', '#ea00cc',
    '#ff00ff', '#ea00ff', '#d500ff', '#c000ff', '#ab00ff', '#9600ff',
  ];
  // 原圖上要遮掉的區塊（占寬、高的比例）：右下角色標會被誤認成回波；
  // 右上角半透明標題會把底下的回波蓋成文字形狀的破洞，乾脆整塊不畫
  const RADAR_MASKS = [
    { x0: 0.94, y0: 0.665, x1: 1, y1: 1 },
    { x0: 0.74, y0: 0, x1: 1, y1: 0.075 },
  ];
  // 初始視野：台灣本島加澎湖（離島測站不算，否則會縮得太小）
  const HOME_BOX = { lon: [119.3, 122.2], lat: [21.8, 25.4] };

  // 警特報等級：豪大雨用狀態色，其他（強風、低溫、濃霧…）用中性色
  const RAIN_LEVELS = [['超大豪雨', 'critical'], ['大豪雨', 'critical'], ['豪雨', 'serious'], ['大雨', 'warning']];
  const LEVEL_RANK = { critical: 3, serious: 2, warning: 1, neutral: 0 };
  const LEVEL_COLOR = { critical: '#dc3c3d', serious: '#f18a59', warning: '#fbb315', neutral: '#7b8794' };
  const levelOf = (text) => {
    for (const [k, lv] of RAIN_LEVELS) if (String(text).includes(k)) return lv;
    return 'neutral';
  };
  const normName = (s) => String(s || '').replace(/台/g, '臺');

  const PERIOD_LABEL = { '10m': '10 分鐘', '1h': '1 小時', '3h': '3 小時', '6h': '6 小時', '12h': '12 小時', '24h': '24 小時' };

  // ---------- 小工具 ----------

  const $ = (id) => document.getElementById(id);
  /** 建立 DOM 節點。文字一律走 textContent，不把資料內容塞進 innerHTML。 */
  function el(tag, attrs, ...children) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k === 'style') n.style.cssText = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v);
    }
    for (const c of children.flat()) {
      if (c == null || c === false) continue;
      n.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return n;
  }
  const fmt = (v) => (v == null ? '–' : (Math.round(v * 10) / 10).toLocaleString('zh-TW', { maximumFractionDigits: 1 }));
  const radioValue = (name) => document.querySelector(`input[name="${name}"]:checked`).value;
  function shortTime(s) {
    if (!s) return '';
    const m = String(s).match(/(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
    return m ? `${Number(m[2])}/${Number(m[3])} ${m[4]}:${m[5]}` : String(s);
  }
  async function loadJson(url) {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
    return r.json();
  }

  // ---------- 地圖與圖層順序 ----------

  const map = L.map('map', { preferCanvas: true, zoomControl: true }).setView([23.6, 120.9], 8);

  // 疊放順序（下→上）：警特報底色 < 網格 < 雷達 < 村里 < 鄉鎮 < 警特報框線 < 縣市 < 雨量站
  const PANES = {
    alertFill: 350, hex: 400, radar: 405, villages: 410, towns: 420, alertLine: 425, counties: 430, stations: 450,
  };
  const renderers = {};
  for (const [name, z] of Object.entries(PANES)) {
    const pane = map.createPane(name);
    pane.style.zIndex = z;
    if (name !== 'stations') pane.style.pointerEvents = 'none'; // 點擊穿透到地圖，才能查詢該點
    if (name !== 'radar') renderers[name] = L.canvas({ pane: name });
  }

  const nlsc = (layer) => L.tileLayer(
    `https://wmts.nlsc.gov.tw/wmts/${layer}/default/GoogleMapsCompatible/{z}/{y}/{x}`,
    { maxZoom: 19, attribution: '&copy; <a href="https://maps.nlsc.gov.tw/">內政部國土測繪中心</a>' });
  const basemaps = {
    emap: nlsc('EMAP'),
    emapGray: nlsc('EMAP01'),
    photo: nlsc('PHOTO2'),
    osm: L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }),
    none: null,
  };
  let currentBasemap = null;
  function setBasemap(key) {
    if (currentBasemap) map.removeLayer(currentBasemap);
    currentBasemap = basemaps[key] || null;
    if (currentBasemap) currentBasemap.addTo(map);
  }

  const hexLayer = L.layerGroup();
  const stationLayer = L.layerGroup();
  const alertLayer = L.layerGroup();

  // ---------- 狀態 ----------

  let data = null;         // 雨量站
  let alerts = null;       // 警特報
  let radarInfo = null;    // radar.json
  let radar = null;        // { overlay, grid, w, h, info }
  let cellValues = new Map(); // h3 index -> { value, n }
  let towns = null;        // [{ name, county, bbox, geom }]
  const countyFeatures = new Map(); // 正規化縣市名 -> GeoJSON feature

  // ---------- 雨量計算 ----------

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

  // ---------- 雨量繪圖 ----------

  function render() {
    if (!data) return;
    const period = radioValue('period');
    const res = Number(radioValue('res'));
    const method = radioValue('method');
    const radius = Number($('radius').value);
    const opacity = Number($('opacity').value);
    $('radiusOut').textContent = radius;
    $('opacityOut').textContent = Math.round(opacity * 100);
    $('radius').disabled = method !== 'idw';
    $('radiusField').setAttribute('aria-disabled', method !== 'idw');

    const stations = validStations(period);
    cellValues = method === 'idw' ? computeIdw(stations, period, res, radius) : computeMax(stations, period, res);

    // 同色的格子合併成一個多邊形再畫，數萬格也不會卡
    const groups = BINS.map(() => []);
    for (const [cell, { value }] of cellValues) {
      const i = binIndex(value);
      if (i >= 0) groups[i].push(cell);
    }
    hexLayer.clearLayers();
    groups.forEach((cells, i) => {
      if (!cells.length) return;
      L.polygon(h3.cellsToMultiPolygon(cells, false), {
        stroke: false, fillColor: BINS[i][1], fillOpacity: opacity, interactive: false, renderer: renderers.hex,
      }).addTo(hexLayer);
    });

    stationLayer.clearLayers();
    const r = stationRadius();
    for (const s of stations) {
      L.circleMarker([s.lat, s.lon], {
        radius: r, weight: r < 2.5 ? 0.6 : 1, color: '#1f2328', fillColor: '#fff', fillOpacity: 1, renderer: renderers.stations,
      }).bindTooltip(() => stationTip(s, period), { className: 'station-tip', direction: 'top', offset: [0, -4] })
        .addTo(stationLayer);
    }

    const ranked = stations.slice().sort((a, b) => b.rain[period] - a.rain[period]);
    renderTiles(ranked, period);
    renderRank(ranked.slice(0, 10), period);
    $('rainLegendTitle').textContent = `${PERIOD_LABEL[period]}累積雨量（mm）`;
    renderPlace();
  }

  /** 測站點大小跟著縮放：全台視野時一千多站會擠成一團，所以畫小一點。 */
  function stationRadius() {
    const z = map.getZoom();
    return z <= 7 ? 1.3 : z === 8 ? 1.8 : z === 9 ? 2.5 : z === 10 ? 3.2 : 4;
  }
  map.on('zoomend', () => {
    const r = stationRadius();
    stationLayer.eachLayer((m) => m.setStyle({ radius: r, weight: r < 2.5 ? 0.6 : 1 }));
  });

  function stationTip(s, period) {
    return el('div', null,
      el('b', null, s.name), ` ${s.county}${s.town}`, el('br'),
      `${PERIOD_LABEL[period]}：`, el('b', null, `${fmt(s.rain[period])} mm`));
  }

  function renderTiles(ranked, period) {
    const top = ranked[0];
    $('tileMaxLabel').textContent = `最大 ${PERIOD_LABEL[period]}累積雨量`;
    $('tileMax').textContent = top ? fmt(top.rain[period]) : '–';
    $('tileMaxWhere').textContent = top ? `${top.name}・${top.county}${top.town}` : '沒有資料';
    $('tileStations').textContent = ranked.length.toLocaleString();
    $('tileStationsNote').textContent = `共 ${data.stations.length.toLocaleString()} 站`;
  }

  function renderRank(rows, period) {
    $('rankTitle').textContent = `${PERIOD_LABEL[period]}雨量前 ${rows.length} 名`;
    const body = $('rankBody');
    body.replaceChildren(...rows.map((s, i) => {
      const bi = binIndex(s.rain[period]);
      const go = () => focusStation(s, period);
      return el('tr', {
        tabindex: 0, onclick: go,
        onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } },
      },
      el('td', null, i + 1),
      el('td', { title: s.name }, el('span', { class: 'sw', style: `background:${bi >= 0 ? BINS[bi][1] : 'transparent'}` }), s.name),
      el('td', { class: 'loc', title: `${s.county}${s.town}` }, `${s.county}${s.town}`),
      el('td', { class: 'num' }, fmt(s.rain[period])));
    }));
    if (!rows.length) body.append(el('tr', null, el('td', { colspan: 4, class: 'loc' }, '這個時段沒有雨量資料')));
  }

  function focusStation(s) {
    map.flyTo([s.lat, s.lon], Math.max(map.getZoom(), 12), { duration: 0.8 });
    map.once('moveend', () => openInfoPopup(L.latLng(s.lat, s.lon), s));
  }

  // ---------- 圖例 ----------

  function renderLegends() {
    $('rainBar').replaceChildren(...BINS.map(([lo, c], i) => {
      const hi = BINS[i + 1] ? BINS[i + 1][0] : null;
      return el('span', { style: `background:${c}`, title: hi ? `${lo}–${hi} mm` : `≥ ${lo} mm` });
    }));
    const rainTicks = [0, 3, 6, 8, 10, 13, 15];
    $('rainTicks').replaceChildren(...rainTicks.map((i) =>
      el('span', { style: `left:${(i / BINS.length) * 100}%` }, BINS[i][0])));

    const cv = $('radarBar');
    const ctx = cv.getContext('2d');
    const w = cv.width / RADAR_COLORS.length;
    RADAR_COLORS.forEach((c, i) => { ctx.fillStyle = c; ctx.fillRect(Math.floor(i * w), 0, Math.ceil(w), cv.height); });
    $('radarTicks').replaceChildren(...[0, 10, 20, 30, 40, 50, 60].map((d) =>
      el('span', { style: `left:${(d / RADAR_COLORS.length) * 100}%` }, d)));

    $('alertKeys').replaceChildren(
      el('span', { class: 'badge', 'data-level': 'warning' }, '大雨'),
      el('span', { class: 'badge', 'data-level': 'serious' }, '豪雨'),
      el('span', { class: 'badge', 'data-level': 'critical' }, '大豪雨以上'),
      el('span', { class: 'badge', 'data-level': 'neutral' }, '其他特報'));
  }

  // ---------- 行政區界 ----------

  const BOUNDARY_SRC = {
    towns: '../data/boundaries/towns-10t.json',      // 含 towns、counties
    villages: '../data/boundaries/villages-10t.json', // 含 villages（較大，開啟時才載入）
  };
  const BOUNDARY_STYLE = {
    counties: { color: '#1f2328', weight: 1.6, opacity: 0.85 },
    towns: { color: '#3d444d', weight: 0.9, opacity: 0.75, dashArray: '4 3' },
    villages: { color: '#59636e', weight: 0.6, opacity: 0.65 },
  };
  const BOUNDARY_LABEL = { counties: '縣市界', towns: '鄉鎮市區界', villages: '村里界' };
  const boundaryLayers = {};
  const topoCache = {};
  const pending = new Set();

  function loadTopo(url) {
    if (!topoCache[url]) topoCache[url] = loadJson(url).catch((err) => { delete topoCache[url]; throw err; });
    return topoCache[url];
  }

  /** 縣市與鄉鎮的面資料：用來判斷游標在哪個行政區、替警特報縣市上色。 */
  async function loadAreas() {
    const topo = await loadTopo(BOUNDARY_SRC.towns);
    towns = topojson.feature(topo, topo.objects.towns).features.map((f) => ({
      name: f.properties.TOWNNAME, county: normName(f.properties.COUNTYNAME), bbox: bboxOf(f.geometry), geom: f.geometry,
    }));
    for (const f of topojson.feature(topo, topo.objects.counties).features) {
      countyFeatures.set(normName(f.properties.COUNTYNAME), f);
    }
  }

  async function buildBoundary(kind) {
    const topo = await loadTopo(kind === 'villages' ? BOUNDARY_SRC.villages : BOUNDARY_SRC.towns);
    return L.geoJSON(topojson.mesh(topo, topo.objects[kind]), {
      style: BOUNDARY_STYLE[kind], interactive: false, renderer: renderers[kind],
    });
  }

  function updateLayerStatus(msg) {
    $('layerStatus').textContent = msg || (pending.size
      ? `載入中：${[...pending].map((k) => BOUNDARY_LABEL[k] || k).join('、')}…` : '');
  }

  async function toggleBoundary(kind, on) {
    if (!on) { if (boundaryLayers[kind]) map.removeLayer(boundaryLayers[kind]); return; }
    if (!boundaryLayers[kind]) {
      pending.add(kind); updateLayerStatus();
      try {
        boundaryLayers[kind] = await buildBoundary(kind);
      } catch (err) {
        pending.delete(kind);
        layerInputs[kind].checked = false;
        updateLayerStatus(`${BOUNDARY_LABEL[kind]}載入失敗：${err.message}`);
        return;
      }
      pending.delete(kind); updateLayerStatus();
    }
    if (layerInputs[kind].checked) boundaryLayers[kind].addTo(map); // 載入期間可能又被取消
  }

  function bboxOf(geom) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates;
    for (const poly of polys) for (const ring of poly) for (const [x, y] of ring) {
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    return [x0, y0, x1, y1];
  }
  /** 射線法判斷點是否在多邊形內（含洞，奇偶規則）。 */
  function inGeom(geom, x, y) {
    const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates;
    let inside = false;
    for (const poly of polys) for (const ring of poly) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i], [xj, yj] = ring[j];
        if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
      }
    }
    return inside;
  }
  function townAt(lat, lon) {
    if (!towns) return null;
    for (const t of towns) {
      const b = t.bbox;
      if (lon < b[0] || lon > b[2] || lat < b[1] || lat > b[3]) continue;
      if (inGeom(t.geom, lon, lat)) return t;
    }
    return null;
  }

  // ---------- 天氣警特報 ----------

  function countyAlerts(name) {
    return (alerts && alerts.counties[name]) || [];
  }
  function topLevel(items) {
    let best = null;
    for (const h of items) {
      const lv = levelOf(h.phenomena);
      if (!best || LEVEL_RANK[lv] > LEVEL_RANK[best]) best = lv;
    }
    return best;
  }

  function buildAlertLayer() {
    alertLayer.clearLayers();
    if (!alerts) return;
    for (const [rawName, items] of Object.entries(alerts.counties)) {
      const f = countyFeatures.get(normName(rawName));
      if (!f) continue;
      const lv = topLevel(items);
      const color = LEVEL_COLOR[lv];
      const rain = lv !== 'neutral';
      if (rain) {
        L.geoJSON(f, { style: { stroke: false, fillColor: color, fillOpacity: 0.22 }, interactive: false, renderer: renderers.alertFill })
          .addTo(alertLayer);
      }
      if (rain) { // 白色外框墊底，黃橘色框線疊在同色系網格上才看得出來
        L.geoJSON(f, { style: { color: '#ffffff', weight: 6, opacity: 0.9, fill: false }, interactive: false, renderer: renderers.alertLine })
          .addTo(alertLayer);
      }
      L.geoJSON(f, {
        style: { color, weight: rain ? 3 : 1.8, opacity: rain ? 1 : 0.8, fill: false },
        interactive: false, renderer: renderers.alertLine,
      }).addTo(alertLayer);
    }
  }

  const ICONS = {
    rain: 'M10 2.5c3.2 4.2 5.5 7.2 5.5 10.2a5.5 5.5 0 0 1-11 0C4.5 9.7 6.8 6.7 10 2.5z',
    wind: 'M3 7.5h9.5a2.5 2.5 0 1 0-2.5-2.5M3 11h12.5a2.5 2.5 0 1 1-2.5 2.5M3 14.5h6',
    other: 'M10 3 18 17H2L10 3zm0 5v4m0 2.5v.5',
  };
  function alertIcon(title, level) {
    const kind = levelOf(title) !== 'neutral' ? 'rain' : /風/.test(title) ? 'wind' : 'other';
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 20 20');
    svg.setAttribute('class', 'alert-icon');
    svg.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', ICONS[kind]);
    const c = LEVEL_COLOR[level];
    if (kind === 'rain') p.setAttribute('fill', c);
    else { p.setAttribute('fill', 'none'); p.setAttribute('stroke', c); p.setAttribute('stroke-width', '1.8'); p.setAttribute('stroke-linecap', 'round'); p.setAttribute('stroke-linejoin', 'round'); }
    svg.append(p);
    return svg;
  }

  /** 側欄的警特報清單。優先用 W-C0033-002 的內文；沒有時用縣市資料彙整。 */
  function renderAlertList() {
    const list = $('alertsList');
    if (!alerts) {
      list.replaceChildren(el('p', { class: 'empty' }, '目前沒有警特報資料（alerts.json 讀取失敗）。'));
      $('tileAlerts').textContent = '–';
      $('tileAlertsNote').textContent = '沒有資料';
      return;
    }
    let reports = alerts.reports || [];
    if (!reports.length) {
      const byKind = new Map();
      for (const [name, items] of Object.entries(alerts.counties)) {
        for (const h of items) {
          const title = h.phenomena + h.significance;
          if (!byKind.has(title)) byKind.set(title, { title, start: h.start, end: h.end, areas: [], text: '' });
          byKind.get(title).areas.push(name);
        }
      }
      reports = [...byKind.values()];
    }
    reports = reports.slice().sort((a, b) => LEVEL_RANK[levelOf(b.title)] - LEVEL_RANK[levelOf(a.title)]);
    $('alertsCount').textContent = reports.length || '';
    if (!reports.length) {
      list.replaceChildren(el('p', { class: 'empty' }, '目前沒有生效中的天氣警特報。'));
    } else {
      list.replaceChildren(...reports.map((r) => {
        const level = levelOf(r.title);
        return el('article', { class: 'alert', 'data-level': level },
          el('div', { class: 'alert-head' }, alertIcon(r.title, level), el('span', { class: 'alert-title' }, r.title)),
          el('div', { class: 'alert-time' },
            r.start || r.end ? `${shortTime(r.start)} – ${shortTime(r.end)}` : '',
            r.issued ? `（${shortTime(r.issued)} 發布）` : ''),
          r.areas && r.areas.length ? el('div', { class: 'chips' }, r.areas.map((a) => el('button', {
            type: 'button', class: 'chip', title: '移到這個縣市',
            onclick: () => { const f = countyFeatures.get(normName(a)); if (f) map.flyToBounds(L.geoJSON(f).getBounds(), { padding: [30, 30], duration: 0.8 }); },
          }, a))) : null,
          r.text ? el('details', null, el('summary', null, '內容'), el('p', null, r.text)) : null);
      }));
    }

    const rainCounties = Object.entries(alerts.counties).filter(([, v]) => topLevel(v) !== 'neutral');
    const others = Object.keys(alerts.counties).length - rainCounties.length;
    $('tileAlerts').textContent = rainCounties.length;
    $('tileAlertsNote').textContent = rainCounties.length
      ? `縣市・${shortTime(alerts.generated_at)} 更新`
      : (others ? `另有 ${others} 縣市其他特報` : '目前沒有');
  }

  // ---------- 雷達回波 ----------

  const mercY = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
  const invMercY = (y) => (Math.atan(Math.exp(y)) * 360) / Math.PI - 90;

  /** 下載原圖 → 只留色標上的顏色（去掉底圖、海岸線、文字）→ 從經緯度網格轉成 Web Mercator。 */
  async function buildRadar(info) {
    const img = new Image();
    img.decoding = 'async';
    img.src = `../data/${info.image}?t=${encodeURIComponent(info.obs_time || '')}`;
    await img.decode();
    const W = img.naturalWidth, H = img.naturalHeight;
    const src = document.createElement('canvas');
    src.width = W; src.height = H;
    const sctx = src.getContext('2d', { willReadFrequently: true });
    sctx.drawImage(img, 0, 0);
    const px = sctx.getImageData(0, 0, W, H).data;

    const lut = new Map(RADAR_COLORS.map((hex, i) => [parseInt(hex.slice(1), 16), i]));
    const rgb = RADAR_COLORS.map((hex) => [1, 3, 5].map((o) => parseInt(hex.slice(o, o + 2), 16)));
    const [lon0, lon1] = info.lon, [lat0, lat1] = info.lat;
    const yN = mercY(lat1), yS = mercY(lat0);
    const w = Math.round(W / 2);
    const h = Math.round((w * (yN - yS)) / (((lon1 - lon0) * Math.PI) / 180));
    const out = new ImageData(w, h);
    const grid = new Uint8Array(w * h).fill(255);
    const masks = RADAR_MASKS.map((m) => [m.x0 * W, m.y0 * H, m.x1 * W, m.y1 * H]);
    const masked = (x, y) => masks.some(([a, b, c, d]) => x >= a && x < c && y >= b && y < d);
    for (let j = 0; j < h; j++) {
      const lat = invMercY(yN - ((j + 0.5) / h) * (yN - yS));
      const sy = Math.min(H - 1, Math.floor(((lat1 - lat) / (lat1 - lat0)) * H));
      for (let i = 0; i < w; i++) {
        const sx = Math.min(W - 1, Math.floor(((i + 0.5) / w) * W));
        if (masked(sx, sy)) continue;
        const o = (sy * W + sx) * 4;
        const idx = lut.get((px[o] << 16) | (px[o + 1] << 8) | px[o + 2]);
        if (idx === undefined) continue;
        const q = j * w + i;
        grid[q] = idx;
        const c = rgb[idx];
        out.data[q * 4] = c[0]; out.data[q * 4 + 1] = c[1]; out.data[q * 4 + 2] = c[2]; out.data[q * 4 + 3] = 255;
      }
    }
    fillThinGaps(grid, w, h);
    for (let q = 0; q < w * h; q++) {
      if (grid[q] === 255 || out.data[q * 4 + 3]) continue;
      const c = rgb[grid[q]];
      out.data[q * 4] = c[0]; out.data[q * 4 + 1] = c[1]; out.data[q * 4 + 2] = c[2]; out.data[q * 4 + 3] = 255;
    }
    const dst = document.createElement('canvas');
    dst.width = w; dst.height = h;
    dst.getContext('2d').putImageData(out, 0, 0);
    const blob = await new Promise((ok) => dst.toBlob(ok, 'image/png'));
    const overlay = L.imageOverlay(URL.createObjectURL(blob), [[lat0, lon0], [lat1, lon1]], {
      opacity: 0.75, pane: 'radar', interactive: false,
    });
    return { overlay, grid, w, h, yN, yS, info };
  }

  /** 原圖的經緯網格線、海岸線、縣市界會在回波裡留下 1–2 像素寬的空隙：兩側都有回波就用左（上）側的值補上。 */
  function fillThinGaps(grid, w, h) {
    const src = grid.slice();
    const at = (i, j) => (i < 0 || j < 0 || i >= w || j >= h ? 255 : src[j * w + i]);
    for (let j = 0; j < h; j++) {
      for (let i = 0; i < w; i++) {
        if (src[j * w + i] !== 255) continue;
        let v = 255;
        for (const [di, dj] of [[1, 0], [0, 1]]) {
          const a = at(i - di, j - dj) !== 255 ? at(i - di, j - dj) : at(i - 2 * di, j - 2 * dj);
          const b = at(i + di, j + dj) !== 255 ? at(i + di, j + dj) : at(i + 2 * di, j + 2 * dj);
          if (a !== 255 && b !== 255) { v = a; break; }
        }
        if (v !== 255) grid[j * w + i] = v;
      }
    }
  }

  function radarAt(lat, lon) {
    if (!radar || !map.hasLayer(radar.overlay)) return null;
    const { info, w, h, yN, yS } = radar;
    if (lon < info.lon[0] || lon > info.lon[1] || lat < info.lat[0] || lat > info.lat[1]) return null;
    const i = Math.floor(((lon - info.lon[0]) / (info.lon[1] - info.lon[0])) * w);
    const j = Math.floor(((yN - mercY(lat)) / (yN - yS)) * h);
    const v = radar.grid[Math.min(h - 1, j) * w + Math.min(w - 1, i)];
    return v === 255 ? undefined : v; // undefined = 範圍內但沒有回波
  }

  let radarLoading = null;
  async function toggleRadar(on) {
    $('radarLegend').hidden = !on;
    if (!on) { if (radar) map.removeLayer(radar.overlay); renderPlace(); return; }
    if (!radarInfo) {
      layerInputs.radar.checked = false; $('radarLegend').hidden = true;
      updateLayerStatus('沒有雷達資料（radar.json 讀取失敗）。');
      return;
    }
    if (!radar) {
      pending.add('radar'); updateLayerStatus('載入中：雷達回波…');
      try {
        radar = await (radarLoading || (radarLoading = buildRadar(radarInfo)));
      } catch (err) {
        radarLoading = null; pending.delete('radar');
        layerInputs.radar.checked = false; $('radarLegend').hidden = true;
        updateLayerStatus(`雷達回波載入失敗：${err.message}`);
        return;
      }
      pending.delete('radar'); updateLayerStatus();
    }
    if (layerInputs.radar.checked) radar.overlay.addTo(map);
    renderPlace();
  }

  // ---------- 查詢某一點（滑鼠移過、點擊） ----------

  function infoAt(latlng) {
    const res = Number(radioValue('res'));
    const cell = h3.latLngToCell(latlng.lat, latlng.lng, res);
    const hit = cellValues.get(cell);
    const t = townAt(latlng.lat, latlng.lng);
    return {
      cell, hit, town: t, dbz: radarAt(latlng.lat, latlng.lng),
      alerts: t ? countyAlerts(t.county) : [],
    };
  }

  function infoNodes(info, station) {
    const period = radioValue('period');
    const place = station ? `${station.name}（${station.county}${station.town}）`
      : info.town ? `${info.town.county} ${info.town.name}` : '台灣本島以外';
    const nodes = [el('div', { class: 'pop-place' }, place)];
    if (station) {
      nodes.push(el('div', { class: 'pop-big' }, fmt(station.rain[period]), el('small', null, `mm・${PERIOD_LABEL[period]}`)));
    } else if (info.hit) {
      nodes.push(el('div', { class: 'pop-big' }, fmt(info.hit.value), el('small', null, `mm・${PERIOD_LABEL[period]}估計`)),
        el('div', { class: 'pop-muted' }, `參考 ${info.hit.n} 站`));
    } else {
      nodes.push(el('div', { class: 'pop-muted' }, '這一格沒有雨量估計（超出內插半徑）'));
    }
    if (info.dbz !== null) nodes.push(el('div', { class: 'pop-muted' }, `雷達回波：${info.dbz === undefined ? '無' : `${info.dbz} dBZ`}`));
    if (info.alerts.length) {
      nodes.push(el('div', { class: 'chips' }, info.alerts.map((h) =>
        el('span', { class: 'badge', 'data-level': levelOf(h.phenomena) }, h.phenomena + h.significance))));
    }
    return nodes;
  }

  function openInfoPopup(latlng, station) {
    const info = infoAt(latlng);
    L.popup({ maxWidth: 260 }).setLatLng(latlng).setContent(el('div', null, infoNodes(info, station))).openOn(map);
  }

  let hoverFrame = 0;
  function onHover(e) {
    if (hoverFrame) return;
    hoverFrame = requestAnimationFrame(() => {
      hoverFrame = 0;
      if (!data) return;
      const info = infoAt(e.latlng);
      const period = radioValue('period');
      const box = $('readout');
      const rows = [el('div', { class: 'r-place' }, info.town ? `${info.town.county} ${info.town.name}` : '台灣本島以外')];
      rows.push(el('div', { class: 'r-row' }, `${PERIOD_LABEL[period]}估計`,
        el('b', null, info.hit ? `${fmt(info.hit.value)} mm` : '–')));
      if (info.dbz !== null) rows.push(el('div', { class: 'r-row' }, '雷達回波', el('b', null, info.dbz === undefined ? '無' : `${info.dbz} dBZ`)));
      if (info.alerts.length) {
        rows.push(el('div', { class: 'r-alerts' }, info.alerts.map((h) =>
          el('span', { class: 'badge', 'data-level': levelOf(h.phenomena) }, h.phenomena + h.significance))));
      }
      box.replaceChildren(...rows);
      box.hidden = false;
    });
  }

  // ---------- 我的位置（定位、地圖選點、選行政區） ----------

  const PLACE_KEY = 'rain-h3:place';
  const TW_BOX = { lon: [118, 123.5], lat: [21.5, 26.6] }; // 含金門、馬祖、蘭嶼
  const PERIODS = ['10m', '1h', '3h', '6h', '12h', '24h'];
  const PERIOD_SHORT = { '10m': '10 分', '1h': '1 時', '3h': '3 時', '6h': '6 時', '12h': '12 時', '24h': '24 時' };
  let place = null;      // { lat, lon, source: 'gps'|'pick'|'area'|'link', label?, accuracy? }
  let placeMarker = null;
  let placeCircle = null;
  let picking = false;

  const pinIcon = L.divIcon({
    className: 'place-pin', iconSize: [28, 38], iconAnchor: [14, 37],
    html: '<svg viewBox="0 0 28 38" width="28" height="38"><path d="M14 37S2 23.5 2 13.5a12 12 0 0 1 24 0C26 23.5 14 37 14 37z" fill="#257de0" stroke="#fff" stroke-width="2.5"/><circle cx="14" cy="13.5" r="4.5" fill="#fff"/></svg>',
  });

  /** 單點的反距離加權估計（和網格同樣的權重與半徑，只是改用該點本身而不是格中心）。 */
  function estimateAt(lat, lon, period, radiusKm) {
    let sw = 0, swv = 0, n = 0;
    for (const s of data.stations) {
      const v = s.rain && s.rain[period];
      if (v == null) continue;
      const d = h3.greatCircleDistance([lat, lon], [s.lat, s.lon], 'km');
      if (d > radiusKm) continue;
      if (d < 0.05) return { value: v, n: 1 };
      const w = 1 / (d * d);
      sw += w; swv += w * v; n++;
    }
    return n ? { value: swv / sw, n } : null;
  }

  function nearestStations(lat, lon, period, k) {
    return data.stations
      .filter((s) => s.rain && s.rain[period] != null)
      .map((s) => ({ s, d: h3.greatCircleDistance([lat, lon], [s.lat, s.lon], 'km') }))
      .sort((a, b) => a.d - b.d)
      .slice(0, k);
  }

  function setPlace(p, { fly = true, save = true } = {}) {
    place = p;
    const ll = L.latLng(p.lat, p.lon);
    if (!placeMarker) {
      placeMarker = L.marker(ll, { icon: pinIcon, draggable: true, keyboard: true, title: '我的位置（可拖曳）', zIndexOffset: 1000 })
        .on('dragend', () => {
          const m = placeMarker.getLatLng();
          setPlace({ lat: m.lat, lon: m.lng, source: 'pick' }, { fly: false });
        })
        .on('click', () => openInfoPopup(placeMarker.getLatLng()));
    }
    placeMarker.setLatLng(ll).addTo(map);
    if (placeCircle) { map.removeLayer(placeCircle); placeCircle = null; }
    if (p.accuracy && p.accuracy > 30) {
      placeCircle = L.circle(ll, {
        radius: p.accuracy, color: '#257de0', weight: 1, fillColor: '#257de0', fillOpacity: 0.08,
        interactive: false, renderer: renderers.stations,
      }).addTo(map);
    }
    if (fly) {
      if (p.bounds) map.flyToBounds(p.bounds, { padding: [40, 40], maxZoom: 13, duration: 0.8 });
      else map.flyTo(ll, Math.max(map.getZoom(), 12), { duration: 0.8 });
    }
    if (save) {
      try { localStorage.setItem(PLACE_KEY, JSON.stringify({ lat: p.lat, lon: p.lon, source: p.source, label: p.label })); } catch (e) { /* 私密模式等情況存不了，不影響使用 */ }
    }
    syncAreaSelects();
    $('placeStatus').textContent = '';
    renderPlace();
  }

  function clearPlace() {
    place = null;
    if (placeMarker) map.removeLayer(placeMarker);
    if (placeCircle) { map.removeLayer(placeCircle); placeCircle = null; }
    try { localStorage.removeItem(PLACE_KEY); } catch (e) { /* 同上 */ }
    $('selCounty').value = ''; fillTowns('');
    $('placeBody').hidden = true;
  }

  function renderPlace() {
    const body = $('placeBody');
    if (!place || !data) { body.hidden = true; return; }
    const { lat, lon } = place;
    const period = radioValue('period');
    const radius = Number($('radius').value);
    const t = townAt(lat, lon);
    const inTw = lon >= TW_BOX.lon[0] && lon <= TW_BOX.lon[1] && lat >= TW_BOX.lat[0] && lat <= TW_BOX.lat[1];
    const name = t ? `${t.county} ${t.name}` : place.label || (inTw ? '台灣海域' : '台灣範圍以外');
    const src = { gps: place.accuracy ? `定位 ±${Math.round(place.accuracy)} m` : '定位', pick: '地圖選點', area: '行政區', link: '網址指定' }[place.source] || '';

    const nodes = [el('div', { class: 'place-head' }, el('span', { class: 'place-name' }, name), el('span', { class: 'place-src' }, src))];
    const alertsHere = t ? countyAlerts(t.county) : [];
    if (alertsHere.length) {
      nodes.push(el('div', { class: 'chips' }, alertsHere.map((h) =>
        el('span', { class: 'badge', 'data-level': levelOf(h.phenomena) }, h.phenomena + h.significance))));
    }
    if (!inTw) {
      nodes.push(el('p', { class: 'hint' }, '這個位置不在台灣範圍內，沒有雨量估計。'));
    } else {
      nodes.push(el('div', { class: 'place-periods', role: 'list', 'aria-label': '各時段估計累積雨量（mm）' }, PERIODS.map((p) => {
        const est = estimateAt(lat, lon, p, radius);
        const bi = est ? binIndex(est.value) : -1;
        return el('div', {
          class: `pp${p === period ? ' on' : ''}`, role: 'listitem',
          style: bi >= 0 ? `--sw:${BINS[bi][1]}` : null,
          title: est ? `${PERIOD_LABEL[p]}估計 ${fmt(est.value)} mm（參考 ${est.n} 站）` : `${PERIOD_LABEL[p]}：半徑 ${radius} km 內沒有測站`,
        }, el('div', { class: 'pp-label' }, PERIOD_SHORT[p]), el('div', { class: 'pp-value' }, est ? fmt(est.value) : '–'));
      })));
      nodes.push(el('div', { class: 'hint' }, `單位 mm・半徑 ${radius} km 內測站反距離加權估計`));

      const dbz = radarAt(lat, lon);
      nodes.push(el('div', { class: 'place-line' }, '雷達回波',
        dbz === null
          ? el('button', { type: 'button', class: 'btn btn-ghost', onclick: () => { layerInputs.radar.checked = true; toggleRadar(true); } }, '開啟雷達圖層查看')
          : el('b', null, dbz === undefined ? '無回波' : `${dbz} dBZ`)));

      const near = nearestStations(lat, lon, period, 3);
      if (near.length) {
        nodes.push(el('div', { class: 'place-line' }, `最近測站・${PERIOD_LABEL[period]}`, ''));
        nodes.push(el('table', { class: 'near' }, el('tbody', null, near.map(({ s, d }) => el('tr', {
          tabindex: 0, style: 'cursor:pointer', onclick: () => focusStation(s),
          onkeydown: (e) => { if (e.key === 'Enter') focusStation(s); },
        }, el('td', null, s.name, el('span', { class: 'dist' }, `${d < 10 ? d.toFixed(1) : Math.round(d)} km`)),
        el('td', { class: 'num' }, `${fmt(s.rain[period])} mm`))))));
      }
    }
    nodes.push(el('div', { class: 'place-foot' },
      el('button', { type: 'button', class: 'btn btn-ghost', onclick: () => map.flyTo([lat, lon], Math.max(map.getZoom(), 12), { duration: 0.8 }) }, '移到這裡'),
      el('button', { type: 'button', class: 'btn btn-ghost', onclick: clearPlace }, '清除位置')));
    body.replaceChildren(...nodes);
    body.hidden = false;
  }

  function locate() {
    const status = $('placeStatus');
    if (!('geolocation' in navigator)) { status.textContent = '這個瀏覽器不支援定位，請改用地圖選點或選擇行政區。'; return; }
    if (!window.isSecureContext) { status.textContent = '定位需要 https 網址，請改用地圖選點或選擇行政區。'; return; }
    const btns = [$('btnLocate'), $('mapLocate')];
    btns.forEach((b) => b.classList.add('busy'));
    status.textContent = '定位中…';
    navigator.geolocation.getCurrentPosition((pos) => {
      btns.forEach((b) => b.classList.remove('busy'));
      setPlace({ lat: pos.coords.latitude, lon: pos.coords.longitude, accuracy: pos.coords.accuracy, source: 'gps' });
    }, (err) => {
      btns.forEach((b) => b.classList.remove('busy'));
      status.textContent = {
        1: '定位權限被拒絕。請在瀏覽器的網站設定允許定位，或改用地圖選點、選擇行政區。',
        2: '目前無法取得位置（訊號不足或裝置關閉定位），請改用地圖選點或選擇行政區。',
        3: '定位逾時，請再試一次，或改用地圖選點。',
      }[err.code] || `定位失敗：${err.message}`;
    }, { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 });
  }

  function setPicking(on) {
    picking = on;
    $('btnPick').setAttribute('aria-pressed', String(on));
    $('map').classList.toggle('picking', on);
    $('pickHint').hidden = !on;
    if (on && document.body.classList.contains('panel-collapsed') === false && window.matchMedia('(max-width: 760px)').matches) {
      $('map').scrollIntoView({ block: 'start' });
    }
  }

  /** 行政區代表點：最大那塊多邊形外環的重心；落在區外（形狀太彎）時改用區內測站或外框中心。 */
  function areaPoint(t) {
    const polys = t.geom.type === 'Polygon' ? [t.geom.coordinates] : t.geom.coordinates;
    let best = null, bestA = 0;
    for (const poly of polys) {
      const ring = poly[0];
      let a = 0, cx = 0, cy = 0;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const f = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
        a += f; cx += (ring[j][0] + ring[i][0]) * f; cy += (ring[j][1] + ring[i][1]) * f;
      }
      if (Math.abs(a) > bestA) { bestA = Math.abs(a); best = [cx / (3 * a), cy / (3 * a)]; }
    }
    if (best && inGeom(t.geom, best[0], best[1])) return { lat: best[1], lon: best[0] };
    const st = data && data.stations.find((s) => inGeom(t.geom, s.lon, s.lat));
    if (st) return { lat: st.lat, lon: st.lon };
    return { lat: (t.bbox[1] + t.bbox[3]) / 2, lon: (t.bbox[0] + t.bbox[2]) / 2 };
  }

  function fillTowns(county) {
    const sel = $('selTown');
    const list = towns ? towns.filter((t) => t.county === county).sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant')) : [];
    sel.replaceChildren(el('option', { value: '' }, '鄉鎮市區'), ...list.map((t) => el('option', { value: t.name }, t.name)));
    sel.disabled = !list.length;
  }

  function syncAreaSelects() {
    if (!place || !towns) return;
    const t = townAt(place.lat, place.lon);
    if (!t) return;
    if ($('selCounty').value !== t.county) { $('selCounty').value = t.county; fillTowns(t.county); }
    $('selTown').value = t.name;
  }

  // 縣市排序：北到南、離島最後（照內政部縣市代碼的習慣順序）
  const COUNTY_ORDER = ['基隆市', '臺北市', '新北市', '桃園市', '新竹市', '新竹縣', '苗栗縣', '臺中市', '彰化縣', '南投縣', '雲林縣',
    '嘉義市', '嘉義縣', '臺南市', '高雄市', '屏東縣', '宜蘭縣', '花蓮縣', '臺東縣', '澎湖縣', '金門縣', '連江縣'];

  function initPlace() {
    $('btnLocate').addEventListener('click', locate);
    $('mapLocate').addEventListener('click', locate);
    $('btnPick').addEventListener('click', () => setPicking(!picking));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && picking) setPicking(false); });

    $('selCounty').addEventListener('change', (e) => {
      fillTowns(e.target.value);
      const f = countyFeatures.get(e.target.value);
      if (f) map.flyToBounds(L.geoJSON(f).getBounds(), { padding: [30, 30], duration: 0.8 });
    });
    $('selTown').addEventListener('change', (e) => {
      const t = towns && towns.find((x) => x.county === $('selCounty').value && x.name === e.target.value);
      if (!t) return;
      const pt = areaPoint(t);
      const b = t.bbox;
      setPlace({ ...pt, source: 'area', label: `${t.county} ${t.name}`, bounds: [[b[1], b[0]], [b[3], b[2]]] });
    });
  }

  /** 行政區資料載入後才能填選單、判斷位置所在的鄉鎮。 */
  function placeAreasReady() {
    const counties = [...new Set(towns.map((t) => t.county))]
      .sort((a, b) => (COUNTY_ORDER.indexOf(a) + 1 || 99) - (COUNTY_ORDER.indexOf(b) + 1 || 99));
    $('selCounty').replaceChildren(el('option', { value: '' }, '選擇縣市'), ...counties.map((c) => el('option', { value: c }, c)));
    syncAreaSelects();
    renderPlace();
  }

  /** 開啟頁面時的位置：網址 ?at=緯度,經度 優先，其次是上次存的位置。不會自動跳出定位權限要求。 */
  function restorePlace() {
    const at = new URLSearchParams(location.search).get('at');
    if (at) {
      const [lat, lon] = at.split(',').map(Number);
      if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
        setPlace({ lat, lon, source: 'link' }, { save: false });
        return;
      }
    }
    try {
      const saved = JSON.parse(localStorage.getItem(PLACE_KEY) || 'null');
      if (saved && Number.isFinite(saved.lat) && Number.isFinite(saved.lon)) setPlace(saved, { fly: false, save: false });
    } catch (e) { /* 存的資料壞掉就略過 */ }
  }

  // ---------- 圖層開關 ----------

  const layerInputs = {
    hex: $('layerHex'), radar: $('layerRadar'), alerts: $('layerAlerts'), stations: $('layerStations'),
    counties: $('layerCounties'), towns: $('layerTowns'), villages: $('layerVillages'),
  };
  function toggleGroup(layer, on) { if (on) layer.addTo(map); else map.removeLayer(layer); }

  function initLayers() {
    const sel = $('basemap');
    setBasemap(sel.value);
    sel.addEventListener('change', () => setBasemap(sel.value));
    map.attributionControl.setPrefix(false);
    map.attributionControl.addAttribution('行政區界：<a href="https://data.gov.tw/dataset/7438">內政部</a>');

    const simple = { hex: hexLayer, stations: stationLayer };
    for (const [k, layer] of Object.entries(simple)) {
      layerInputs[k].addEventListener('change', (e) => toggleGroup(layer, e.target.checked));
      toggleGroup(layer, layerInputs[k].checked);
    }
    $('rainLegend').hidden = !layerInputs.hex.checked;
    layerInputs.hex.addEventListener('change', (e) => { $('rainLegend').hidden = !e.target.checked; });

    layerInputs.alerts.addEventListener('change', (e) => {
      toggleGroup(alertLayer, e.target.checked);
      $('alertLegend').hidden = !e.target.checked;
    });
    layerInputs.radar.addEventListener('change', (e) => toggleRadar(e.target.checked));
    for (const kind of ['counties', 'towns', 'villages']) {
      layerInputs[kind].addEventListener('change', (e) => toggleBoundary(kind, e.target.checked));
      if (layerInputs[kind].checked) toggleBoundary(kind, true);
    }
  }

  function initPanelToggle() {
    const btn = $('panelToggle');
    btn.addEventListener('click', () => {
      const collapsed = document.body.classList.toggle('panel-collapsed');
      btn.setAttribute('aria-expanded', String(!collapsed));
      setTimeout(() => map.invalidateSize(), 280);
    });
  }

  // ---------- 啟動 ----------

  function renderFreshness() {
    const box = $('freshness');
    if (data.sample) {
      box.className = 'freshness stale';
      $('freshText').textContent = '範例資料';
      return;
    }
    const t = Date.parse(data.obs_time);
    const ageMin = (Date.now() - t) / 60000;
    box.className = `freshness ${ageMin <= 40 ? 'live' : 'stale'}`;
    $('freshText').textContent = Number.isFinite(t)
      ? `雨量觀測 ${shortTime(data.obs_time)}${ageMin > 40 ? `（${Math.round(ageMin / 60) || 1} 小時前）` : ''}`
      : `雨量觀測時間不明`;
  }

  function renderFooter() {
    const parts = [
      '資料來源：中央氣象署開放資料（',
      el('a', { href: 'https://opendata.cwa.gov.tw/dataset/observation/O-A0002-001', target: '_blank', rel: 'noopener' }, 'O-A0002-001'),
      ' 自動雨量站、W-C0033 天氣警特報、O-A0058-003 雷達整合回波圖）。',
      '網格值為測站內插估計，未考慮地形，僅供參考。',
    ];
    $('foot').replaceChildren(...parts);
  }

  async function init() {
    renderLegends();
    initLayers();
    initPanelToggle();
    initPlace();
    renderFooter();

    const params = new URLSearchParams(location.search);
    const src = params.get('data');
    const areasReady = loadAreas().catch((err) => updateLayerStatus(`行政區資料載入失敗：${err.message}`));
    const alertsReady = loadJson('../data/alerts.json').then((a) => { alerts = a; }).catch(() => { alerts = null; });
    loadJson('../data/radar.json').then((r) => {
      radarInfo = r;
      $('radarTime').textContent = shortTime(r.obs_time);
      if (layerInputs.radar.checked) toggleRadar(true);
    }).catch(() => { $('radarTime').textContent = '無資料'; });

    try {
      data = await loadJson(src || '../data/latest.json');
    } catch (err) {
      if (src) { $('freshText').textContent = `讀取失敗：${err.message}`; return; }
      data = await loadJson('../data/sample.json');
    }
    if (data.sample) {
      const b = $('banner');
      b.hidden = false;
      b.textContent = '目前顯示的是合成範例資料，不是真實觀測。';
    }
    renderFreshness();

    const home = data.stations.filter((s) => s.lon >= HOME_BOX.lon[0] && s.lon <= HOME_BOX.lon[1]
      && s.lat >= HOME_BOX.lat[0] && s.lat <= HOME_BOX.lat[1]);
    const pts = (home.length ? home : data.stations).map((s) => [s.lat, s.lon]);
    if (pts.length) map.fitBounds(pts, { padding: [24, 24] });
    for (const name of ['period', 'res', 'method']) {
      for (const r of document.querySelectorAll(`input[name="${name}"]`)) r.addEventListener('change', render);
    }
    $('radius').addEventListener('input', render);
    $('opacity').addEventListener('input', render);
    render();

    map.on('click', (e) => {
      if (picking) { setPicking(false); setPlace({ lat: e.latlng.lat, lon: e.latlng.lng, source: 'pick' }, { fly: false }); return; }
      openInfoPopup(e.latlng);
    });
    restorePlace();
    map.on('mousemove', onHover);
    map.on('mouseout', () => { $('readout').hidden = true; });

    await Promise.all([areasReady, alertsReady]);
    if (towns) placeAreasReady();
    buildAlertLayer();
    renderAlertList();
    renderPlace();
    if (layerInputs.alerts.checked) { alertLayer.addTo(map); $('alertLegend').hidden = false; }
  }

  init();
})();
