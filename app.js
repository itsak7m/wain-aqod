/* وين أقعد؟ — app.js
 * UI, place search, map, routing, clouds, share card. The math lives in math.js.
 * Plain ES2017-ish on purpose: this has to run inside Instagram's in-app browser.
 */
(function () {
  'use strict';

  var M = window.RideMath;
  function $(id) { return document.getElementById(id); }

  /* ------------------------------------------------------------------ constants */

  var COLORS = { paper: '#EEE6D3', ink: '#1C1A16', ink2: '#5C574C', print: '#FAF6EC', accent: '#C2371C', grey: '#A39C8B' };
  var FONT = {
    title: 'Amiri, "Noto Naskh Arabic", "Geeza Pro", "Traditional Arabic", serif',
    text: '"IBM Plex Sans Arabic", "Noto Sans Arabic", "Segoe UI", Tahoma, sans-serif',
    // Plex Mono has no Arabic glyphs: name the Arabic face right after it, or "يمين 78%" falls back to a random system font
    mono: '"IBM Plex Mono", "IBM Plex Sans Arabic", ui-monospace, Menlo, Consolas, monospace'
  };

  // "جرّب مثال" — fixed coordinates so the example never depends on the geocoder.
  var EXAMPLE = {
    from: { label: 'شارع الجامعة الأردنية', lat: 32.0138, lon: 35.8722 },
    to: { label: 'دوار الدلة، مرج الحمام', lat: 31.8914, lon: 35.8444 }
  };

  var VERDICT_TEXT = {
    left: 'اقعد يسار',
    right: 'اقعد يمين',
    tie: 'متعادلة تقريبًا، ما بفرق كثير',
    nosun: 'ما في شمس، اقعد وين ما بدك'
  };

  var AMMAN = [31.9539, 35.9106];
  var KEY_MINE = 'wain.myRoute';
  var KEY_LAST = 'wain.last';
  var IN_APP = /Instagram|FBAN|FBAV|FB_IAB|Line\/|TikTok|musical_ly|Snapchat/i.test(navigator.userAgent || '');
  var FROM_FILE = window.location.protocol === 'file:';     // opened by double-click, not from a web address

  /* ------------------------------------------------------------------ storage (never throws) */

  var store = {
    get: function (key) {
      try { var raw = window.localStorage.getItem(key); return raw ? JSON.parse(raw) : null; } catch (e) { return null; }
    },
    set: function (key, value) {
      try { window.localStorage.setItem(key, JSON.stringify(value)); return true; } catch (e) { return false; }
    },
    del: function (key) {
      try { window.localStorage.removeItem(key); } catch (e) { /* private mode, blocked storage… */ }
    }
  };

  function validPoint(p) {
    return !!p && typeof p.lat === 'number' && typeof p.lon === 'number' && isFinite(p.lat) && isFinite(p.lon) &&
      Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180;
  }
  function cleanPoint(p) {
    return validPoint(p) ? { label: String(p.label || 'نقطة عالخريطة').slice(0, 120), lat: p.lat, lon: p.lon } : null;
  }

  /* ------------------------------------------------------------------ state */

  var state = {
    from: null, to: null,          // {label, lat, lon}
    result: null,                  // { res, route, when, from, to, clouds }
    calcToken: 0,
    routeCache: null               // { key, route }
  };
  var sunFn = M.makeSunFn(window.SunCalc);

  /* ------------------------------------------------------------------ small helpers */

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function sleep(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }
  function noop() {}
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
  }
  function userError(message) { var e = new Error(message); e.userMessage = message; return e; }

  function toInputValue(d) {
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  /** Parse "YYYY-MM-DDTHH:mm" as device-local time by hand (old Safari reads it as UTC). */
  function parseInputValue(str) {
    var m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(str || '');
    if (!m) return null;
    var d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], 0, 0);
    return isNaN(d.getTime()) ? null : d;
  }
  function hhmm(d) { return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function stamp(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + hhmm(d); }

  function fetchJson(url, opts, timeoutMs) {
    if (typeof window.fetch !== 'function') return Promise.reject(new Error('no fetch'));
    opts = opts || {};
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    if (ctrl) opts.signal = ctrl.signal;
    var timer;
    var timeout = new Promise(function (resolve, reject) {
      timer = setTimeout(function () { if (ctrl) ctrl.abort(); reject(new Error('timeout')); }, timeoutMs);
    });
    var request = window.fetch(url, opts).then(function (r) {
      if (!r.ok) throw new Error('http ' + r.status);
      return r.json();
    });
    return Promise.race([request, timeout]).then(
      function (v) { clearTimeout(timer); return v; },
      function (e) { clearTimeout(timer); throw e; }
    );
  }

  function setStatus(text, bad) {
    var el = $('status');
    el.textContent = text || '';
    el.className = 'status' + (bad ? ' is-bad' : '');
  }

  /* ------------------------------------------------------------------ place search (Nominatim) */
  /* Usage policy: ≤ 1 request/second, identify the app, cache results.
   * A browser cannot override User-Agent; the app identifies itself through the Referer header,
   * which the fetch below sends explicitly (origin only). Requests are strictly serialized. */

  var geo = { chain: Promise.resolve(), last: 0, cache: {}, GAP: 1100 };

  function shortLabel(item) {
    var parts = String(item.display_name || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    var name = item.name || parts[0] || 'مكان';
    var rest = parts.filter(function (p) { return p !== name; }).slice(0, 3).join('، ');
    return { name: name, detail: rest };
  }

  function nominatim(query, isStale) {
    var key = query.trim().replace(/\s+/g, ' ').toLowerCase();
    if (geo.cache[key]) return Promise.resolve(geo.cache[key]);
    var url = 'https://nominatim.openstreetmap.org/search?format=json&q=' + encodeURIComponent(key) +
      '&countrycodes=jo&limit=5&accept-language=ar';
    var job = geo.chain.then(function () {
      if (geo.cache[key]) return geo.cache[key];            // the same query may have landed while we were queued
      if (isStale && isStale()) throw { stale: true };
      return sleep(Math.max(0, geo.GAP - (Date.now() - geo.last))).then(function () {
        if (isStale && isStale()) throw { stale: true };
        geo.last = Date.now();
        return fetchJson(url, { referrerPolicy: 'strict-origin-when-cross-origin', headers: { 'Accept': 'application/json' } }, 9000);
      }).then(function (list) {
        geo.last = Date.now();
        var out = (Array.isArray(list) ? list : []).map(function (item) {
          var l = shortLabel(item);
          return { label: l.name, detail: l.detail, lat: parseFloat(item.lat), lon: parseFloat(item.lon) };
        }).filter(validPoint);
        geo.cache[key] = out;
        return out;
      });
    });
    geo.chain = job.then(noop, noop);
    return job;
  }

  function makeSearchField(which) {
    var input = $(which), list = $(which + '-suggest'), stateEl = $(which + '-state');
    var timer = null, seq = 0, current = [], shownFor = '';   // shownFor: the query the visible list answers
    var MSG_NONE = 'ما لقيت إشي بهالاسم. جرّب اسم ثاني أو اكبس عالخريطة.';
    var MSG_DOWN = 'البحث مش راضي يشتغل هسا. اكبس عالخريطة بداله.';

    function setState(text, bad, ltr) {
      stateEl.textContent = text || '';
      stateEl.className = 'field-state' + (bad ? ' is-bad' : '') + (ltr ? ' is-coords mono' : '');
      stateEl.dir = ltr ? 'ltr' : 'rtl';                   // coordinates must not be reordered by the RTL line
    }
    function close() { list.hidden = true; list.innerHTML = ''; current = []; shownFor = ''; }

    function show(items) {
      current = items;
      list.innerHTML = items.map(function (p, i) {
        return '<li><button type="button" data-i="' + i + '">' + escapeHtml(p.label) +
          (p.detail ? '<small>' + escapeHtml(p.detail) + '</small>' : '') + '</button></li>';
      }).join('');
      list.hidden = items.length === 0;
    }

    function search(q) {
      var mine = ++seq;
      setState('بدوّر…');
      nominatim(q, function () { return mine !== seq; }).then(function (items) {
        if (mine !== seq) return;
        if (!items.length) { close(); setState(MSG_NONE, true); return; }
        setState('');
        show(items);
        shownFor = q;
      }, function (err) {
        if (mine !== seq || (err && err.stale)) return;
        close();
        setState(MSG_DOWN, true);
      });
    }

    input.addEventListener('input', function () {
      clearTimeout(timer);
      seq++;                                           // anything in flight is now stale
      if (state[which]) { state[which] = null; syncMarker(which); setState(''); onPointsChanged(); }   // the text no longer names the pinned point
      input.classList.remove('is-set');
      var q = input.value.trim();
      if (q.length < 3) { close(); setState(''); return; }
      timer = setTimeout(function () { search(q); }, 600);   // debounce
    });

    input.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      var q = input.value.trim();
      if (current.length && shownFor === q) { pick(0); return; }   // never pick from a list that answers older text
      if (q.length >= 3 && !state[which]) { clearTimeout(timer); search(q); }
    });

    function pick(i) {
      var p = current[i];
      if (!p) return;
      clearTimeout(timer); seq++;
      close(); setState('');
      setPoint(which, { label: p.label, lat: p.lat, lon: p.lon }, { pan: true });
      input.blur();
    }

    list.addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('button[data-i]') : null;
      if (btn) pick(+btn.getAttribute('data-i'));
    });

    return {
      close: function () { clearTimeout(timer); seq++; close(); },
      setState: setState,
      /** Used by "احسبلي": typed a name but never picked a suggestion → take the best match. */
      resolve: function () {
        if (state[which]) return Promise.resolve();
        var q = input.value.trim();
        if (q.length < 2) return Promise.resolve();
        clearTimeout(timer);
        var mine = ++seq;
        setState('بدوّر…');
        return nominatim(q, null).then(function (items) {
          if (mine !== seq) return;
          close();
          if (!items.length) { setState(MSG_NONE, true); return; }
          setState('');
          setPoint(which, { label: items[0].label, lat: items[0].lat, lon: items[0].lon }, {});
        }, function () {
          if (mine !== seq) return;
          close();
          setState(MSG_DOWN, true);
        });
      }
    };
  }

  /* ------------------------------------------------------------------ map */

  var map = null, markers = { from: null, to: null }, routeLayer = null;

  function initMap() {
    if (!window.L) { $('map-block').hidden = true; $('goto-map').hidden = true; return; }
    try {
      map = L.map('map', { zoomControl: true, attributionControl: true, scrollWheelZoom: false }).setView(AMMAN, 11);
      // OSM's tile servers answer "403 Access blocked" to any page that sends no Referer (tile usage policy).
      // A page opened straight from disk (file://) can never send one, so there we skip the tiles and say why;
      // the route and the pins still draw on plain paper. On a real site the Referer is sent explicitly.
      if (FROM_FILE) {
        $('map-note').hidden = false;
      } else {
        L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
          maxZoom: 19,
          referrerPolicy: 'strict-origin-when-cross-origin',
          attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>'
        }).addTo(map);
      }
      map.attributionControl.setPrefix(false);
      routeLayer = L.layerGroup().addTo(map);
      // A double tap / double click is a zoom, but Leaflet still fires two 'click's for it.
      // So a pick waits 280 ms (Leaflet's double-tap window is 200 ms) and a second click cancels it.
      var tapTimer = null;
      map.on('click', function (e) {
        if (tapTimer) { clearTimeout(tapTimer); tapTimer = null; return; }
        var ll = e.latlng;
        tapTimer = setTimeout(function () {
          tapTimer = null;
          var pt = { label: 'نقطة عالخريطة', lat: +ll.lat.toFixed(6), lon: +ll.lng.toFixed(6) };
          if (!state.from) setPoint('from', pt, {});
          else if (!state.to) setPoint('to', pt, {});
          else { setPoint('to', null, {}); setPoint('from', pt, {}); }   // third tap starts over
        }, 280);
      });
      map.on('dblclick', function () { clearTimeout(tapTimer); tapTimer = null; });
    } catch (e) {
      map = null;
      $('map-block').hidden = true; $('goto-map').hidden = true;
    }
  }

  function pinIcon(which) {
    return L.divIcon({
      className: '', iconSize: [34, 34], iconAnchor: [17, 17],
      html: '<span class="pin ' + (which === 'to' ? 'pin-to' : 'pin-from') + '">' + (which === 'to' ? 'إلى' : 'من') + '</span>'
    });
  }

  function syncMarker(which) {
    if (!map) return;
    var p = state[which];
    if (markers[which]) { map.removeLayer(markers[which]); markers[which] = null; }
    if (p) markers[which] = L.marker([p.lat, p.lon], { icon: pinIcon(which), keyboard: false, interactive: false }).addTo(map);
  }

  function clearRoute() { if (routeLayer) routeLayer.clearLayers(); }

  function drawRoute(res) {
    if (!map) return;
    clearRoute();
    var color = { right: COLORS.accent, left: COLORS.ink, none: COLORS.grey };
    var all = [], runs = [], run = null;
    res.segments.forEach(function (s) {
      if (!run || run.side !== s.side) {
        run = { side: s.side, pts: [[s.a.lat, s.a.lon]] };
        runs.push(run);
      }
      run.pts.push([s.b.lat, s.b.lon]);
      all.push([s.a.lat, s.a.lon], [s.b.lat, s.b.lon]);
    });
    if (!all.length) return;
    L.polyline(all, { color: COLORS.print, weight: 9, opacity: 0.9, interactive: false }).addTo(routeLayer);   // casing
    runs.forEach(function (r) {
      L.polyline(r.pts, { color: color[r.side], weight: 5, opacity: 1, lineCap: 'butt', interactive: false }).addTo(routeLayer);
    });
    map.invalidateSize();
    map.fitBounds(L.latLngBounds(all), { padding: [28, 28], maxZoom: 16 });
  }

  function updateTapHint() {
    var el = $('tap-hint');
    if (!state.from) el.textContent = 'اكبس على الخريطة: أول كبسة «من»، ثاني كبسة «إلى».';
    else if (!state.to) el.textContent = 'تمام. هسا اكبس على المكان اللي رايح عليه «إلى».';
    else el.textContent = 'النقطتين محددات. كبسة جديدة عالخريطة بتبدأ رحلة من أول.';
  }

  /* ------------------------------------------------------------------ points */

  var fields = {};

  function setPoint(which, pt, opts) {
    state[which] = pt ? cleanPoint(pt) : null;
    var input = $(which);
    input.value = state[which] ? state[which].label : '';
    input.classList.toggle('is-set', !!state[which]);
    if (fields[which]) {
      fields[which].close();
      if (state[which]) fields[which].setState(state[which].lat.toFixed(4) + ', ' + state[which].lon.toFixed(4), false, true);
      else fields[which].setState('');
    }
    syncMarker(which);
    if (map && state[which] && opts && opts.pan) map.setView([state[which].lat, state[which].lon], Math.max(map.getZoom(), 14));
    onPointsChanged();
  }

  /** Any change to from/to makes the shown result stale: hide it rather than let it lie. */
  function onPointsChanged() {
    state.calcToken++;
    if (state.result) { state.result = null; $('result').hidden = true; clearRoute(); }
    setStatus('');
    updateTapHint();
    store.set(KEY_LAST, { from: state.from, to: state.to });
  }

  function loadTrip(trip, thenCalculate) {
    setPoint('from', trip.from, {});
    setPoint('to', trip.to, {});
    if (map) map.fitBounds(L.latLngBounds([[trip.from.lat, trip.from.lon], [trip.to.lat, trip.to.lon]]), { padding: [36, 36] });
    if (thenCalculate) calculate();
  }

  /* ------------------------------------------------------------------ routing (OSRM, straight-line fallback) */

  function getRoute(from, to) {
    var key = [from.lat, from.lon, to.lat, to.lon].join(',');
    if (state.routeCache && state.routeCache.key === key) return Promise.resolve(state.routeCache.route);
    var url = 'https://router.project-osrm.org/route/v1/driving/' +
      from.lon.toFixed(6) + ',' + from.lat.toFixed(6) + ';' + to.lon.toFixed(6) + ',' + to.lat.toFixed(6) +
      '?overview=full&geometries=geojson';
    return fetchJson(url, {}, 12000).then(function (data) {
      var r = data && data.code === 'Ok' && data.routes && data.routes[0];
      if (!r || !r.geometry || !r.geometry.coordinates || r.geometry.coordinates.length < 2) throw new Error('no route');
      var coords = r.geometry.coordinates.map(function (c) { return { lat: c[1], lon: c[0] }; });
      var route = { coords: coords, durationSec: r.duration > 0 ? r.duration : null, source: 'osrm' };
      state.routeCache = { key: key, route: route };      // only real routes are cached; a failure is retried next time
      return route;
    }).catch(function () {
      return { coords: M.straightLine(from, to, 24), durationSec: null, source: 'line' };
    });
  }

  /* ------------------------------------------------------------------ clouds (Open-Meteo, optional) */

  function getClouds(pt, timeMs) {
    var now = Date.now();
    if (timeMs < now - 24 * 3600e3 || timeMs > now + 15 * 24 * 3600e3) return Promise.resolve(null);
    var url = 'https://api.open-meteo.com/v1/forecast?latitude=' + pt.lat.toFixed(4) + '&longitude=' + pt.lon.toFixed(4) +
      '&hourly=cloud_cover&timezone=auto' + (timeMs > now + 6 * 24 * 3600e3 ? '&forecast_days=16' : '');
    return fetchJson(url, {}, 8000).then(function (d) {
      var times = d.hourly.time, cover = d.hourly.cloud_cover, offset = (d.utc_offset_seconds || 0) * 1000;
      for (var i = 0; i < times.length; i++) {
        var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(times[i]);
        if (!m) continue;
        var t = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - offset;   // the API answers in the place's local time
        if (timeMs >= t && timeMs < t + 3600e3) return typeof cover[i] === 'number' ? Math.round(cover[i]) : null;
      }
      return null;
    });
  }

  /** "78%" inside an RTL line: without the isolate, bidi rules print it as "%78". Returns safe HTML. */
  function ltrPct(n) { return '<bdi dir="ltr">' + Math.round(n) + '%</bdi>'; }

  function cloudsHtml(pct) {
    if (pct <= 20) return 'غيوم ' + ltrPct(pct) + ' · السما صاحية، الشمس عحالها';
    if (pct <= 60) return 'غيوم ' + ltrPct(pct) + ' · شمس نص نص';
    return 'غيوم ' + ltrPct(pct) + ' · مغيمة، الشمس أخف من الحساب';
  }

  /* ------------------------------------------------------------------ calculate */

  // "Default now" has to stay now: a tab resumed an hour later must not calculate for the hour it was opened.
  var whenAuto = true;                                      // true until the rider picks a time themselves

  function readWhen() {
    var d = whenAuto ? null : parseInputValue($('when').value);
    if (!d) { d = new Date(); $('when').value = toInputValue(d); }
    return d;
  }

  var busyCount = 0;                                        // presets can start a second run while one is in flight
  function setBusy(busy) {
    busyCount = Math.max(0, busyCount + (busy ? 1 : -1));
    var b = $('go');
    b.disabled = busyCount > 0;
    b.textContent = busyCount > 0 ? 'بحسب…' : 'احسبلي';
  }

  function calculate(opts) {
    var quiet = !!(opts && opts.quiet === true);            // quiet: refresh in place, don't scroll the page
    fields.from.close(); fields.to.close();
    setBusy(true);
    setStatus('لحظة، بجيب الطريق…');
    var token;


    var PROGRESS = 'لحظة، بجيب الطريق…';                  // resolving a typed name resets the status; put it back
    fields.from.resolve().then(function () { setStatus(PROGRESS); return fields.to.resolve(); }).then(function () {
      if (!state.from || !state.to) throw userError('حدد من وين ولوين أول: اكتب الاسم واختار من القائمة، أو اكبس عالخريطة.');
      if (M.haversine(state.from, state.to) < 50) throw userError('النقطتين فوق بعض. اختار مكانين مختلفين.');
      setStatus(PROGRESS);
      token = ++state.calcToken;
      return getRoute(state.from, state.to);
    }).then(function (route) {
      if (token !== state.calcToken) return;               // the trip changed while we were waiting
      var when = readWhen();
      var res = M.analyzeRoute(route.coords, when.getTime(), route.durationSec, sunFn);
      state.result = { res: res, route: route, when: when, from: state.from, to: state.to, clouds: null };
      renderResult();
      drawRoute(res);
      setStatus('');
      if (!quiet) revealResult();

      var shown = state.result;
      var mid = route.coords[Math.floor(route.coords.length / 2)];
      getClouds(mid, when.getTime()).then(function (pct) {
        if (state.result !== shown || pct === null) return;
        shown.clouds = pct;
        var el = $('clouds');
        el.innerHTML = cloudsHtml(pct);
        el.hidden = false;
      }, noop);                                            // clouds are a bonus; never block or complain
    }).catch(function (e) {
      setStatus((e && e.userMessage) || 'صار إشي غلط. جرّب كمان مرة.', true);
    }).then(function () { setBusy(false); });
  }

  function revealResult() {
    var el = $('result');
    try { el.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) { el.scrollIntoView(); }
  }

  /* ------------------------------------------------------------------ result */

  function renderResult() {
    var r = state.result, res = r.res;
    var v = $('verdict');
    v.textContent = VERDICT_TEXT[res.verdict];
    v.className = 'verdict' + (res.verdict === 'tie' || res.verdict === 'nosun' ? ' is-long' : '');

    var pct = $('pct');
    pct.hidden = res.verdict === 'nosun';
    pct.innerHTML = 'يمين ' + ltrPct(res.rightPct) + ' · يسار ' + ltrPct(res.leftPct);

    var end = new Date(r.when.getTime() + res.durationSec * 1000);
    $('trip-meta').textContent = (res.totalLength / 1000).toFixed(1) + ' KM · ' + Math.max(1, Math.round(res.durationSec / 60)) +
      ' MIN · ' + hhmm(r.when) + ' → ' + hhmm(end) + (r.route.source === 'line' ? ' · STRAIGHT LINE' : '');

    $('fallback-note').hidden = r.route.source !== 'line';
    $('clouds').hidden = true;
    $('clouds').textContent = '';

    var d = $('diagram');
    d.hidden = res.verdict === 'nosun';
    d.innerHTML = res.verdict === 'nosun' ? '' : shapesToSvg(diagramShapes(res));

    $('result').hidden = false;
  }

  /* ------------------------------------------------------------------ diagram
   * One display list, two renderers (inline SVG on the page, canvas on the card), so they can't drift apart.
   * Coordinate space 340 × 300, bus in the middle pointing up, sun on a circle at the average relative azimuth. */

  var DIAGRAM = { w: 380, h: 340, cx: 190, cy: 170, orbit: 140 };

  function diagramShapes(res) {
    var cx = DIAGRAM.cx, cy = DIAGRAM.cy, R = DIAGRAM.orbit, s = [], k;
    var hasSun = res.verdict !== 'nosun' && res.avgRel !== null;
    var rightHot = hasSun && (res.verdict === 'tie' || res.rightPct > res.leftPct);
    var leftHot = hasSun && (res.verdict === 'tie' || res.leftPct > res.rightPct);

    s.push({ t: 'circle', cx: cx, cy: cy, r: R, stroke: COLORS.grey, width: 1, dash: [2, 6] });

    if (hasSun) {
      var a = M.toRad(res.avgRel);                       // 0 = straight ahead (up), clockwise → right
      var sx = cx + R * Math.sin(a), sy = cy - R * Math.cos(a);
      for (k = 0; k < 8; k++) {
        var ra = k * Math.PI / 4;
        s.push({ t: 'line', x1: sx + 19 * Math.cos(ra), y1: sy + 19 * Math.sin(ra), x2: sx + 26 * Math.cos(ra), y2: sy + 26 * Math.sin(ra), stroke: COLORS.accent, width: 2.5 });
      }
      s.push({ t: 'circle', cx: sx, cy: sy, r: 13, fill: COLORS.accent });
    }

    // wheels, body, windshield
    [[-41, -50], [36, -50], [-41, 32], [36, 32]].forEach(function (w) {
      s.push({ t: 'rect', x: cx + w[0], y: cy + w[1], w: 5, h: 20, fill: COLORS.ink });
    });
    s.push({ t: 'rect', x: cx - 36, y: cy - 75, w: 72, h: 150, rx: 11, fill: COLORS.print, stroke: COLORS.ink, width: 2.5 });
    s.push({ t: 'rect', x: cx - 27, y: cy - 66, w: 54, h: 14, rx: 4, fill: COLORS.ink });
    // side windows: red = the side that takes the sun
    s.push({ t: 'rect', x: cx + 24, y: cy - 42, w: 6, h: 104, fill: rightHot ? COLORS.accent : COLORS.grey });
    s.push({ t: 'rect', x: cx - 30, y: cy - 42, w: 6, h: 104, fill: leftHot ? COLORS.accent : COLORS.grey });
    // the seat to take
    if (res.verdict === 'left' || res.verdict === 'right') {
      s.push({ t: 'rect', x: res.verdict === 'right' ? cx + 4 : cx - 19, y: cy - 3, w: 15, h: 15, fill: COLORS.ink });
    }
    // direction of travel
    s.push({ t: 'poly', pts: [[cx, cy - 102], [cx - 10, cy - 85], [cx + 10, cy - 85]], fill: COLORS.ink });

    // labels
    s.push({ t: 'text', x: cx + 80, y: cy - 5, text: 'يمين', size: 18, weight: 500, font: 'text', fill: COLORS.ink });
    s.push({ t: 'text', x: cx - 80, y: cy - 5, text: 'يسار', size: 18, weight: 500, font: 'text', fill: COLORS.ink });
    if (hasSun) {
      s.push({ t: 'text', x: cx + 80, y: cy + 24, text: res.rightPct + '%', size: 24, weight: 700, font: 'mono', ltr: true, fill: rightHot && res.verdict !== 'tie' ? COLORS.accent : COLORS.ink });
      s.push({ t: 'text', x: cx - 80, y: cy + 24, text: res.leftPct + '%', size: 24, weight: 700, font: 'mono', ltr: true, fill: leftHot && res.verdict !== 'tie' ? COLORS.accent : COLORS.ink });
    } else {
      s.push({ t: 'text', x: cx, y: cy + 118, text: 'NO SUN', size: 15, weight: 500, font: 'mono', ltr: true, fill: COLORS.ink2 });
    }
    return s;
  }

  function shapesToSvg(shapes) {
    var n = function (v) { return (+v).toFixed(1); };
    var paint = function (o) {
      return ' fill="' + (o.fill || 'none') + '"' + (o.stroke ? ' stroke="' + o.stroke + '" stroke-width="' + (o.width || 1) + '"' : '') +
        (o.dash ? ' stroke-dasharray="' + o.dash.join(' ') + '"' : '');
    };
    var body = shapes.map(function (o) {
      if (o.t === 'circle') return '<circle cx="' + n(o.cx) + '" cy="' + n(o.cy) + '" r="' + o.r + '"' + paint(o) + '/>';
      if (o.t === 'line') return '<line x1="' + n(o.x1) + '" y1="' + n(o.y1) + '" x2="' + n(o.x2) + '" y2="' + n(o.y2) + '"' + paint(o) + ' stroke-linecap="round"/>';
      if (o.t === 'rect') return '<rect x="' + n(o.x) + '" y="' + n(o.y) + '" width="' + o.w + '" height="' + o.h + '"' + (o.rx ? ' rx="' + o.rx + '"' : '') + paint(o) + '/>';
      if (o.t === 'poly') return '<polygon points="' + o.pts.map(function (p) { return n(p[0]) + ',' + n(p[1]); }).join(' ') + '"' + paint(o) + '/>';
      if (o.t === 'text') return '<text x="' + n(o.x) + '" y="' + n(o.y) + '" text-anchor="middle" font-size="' + o.size + '" font-weight="' + o.weight + '"' +
        (o.font === 'mono' ? ' class="t-mono"' : '') + ' direction="' + (o.ltr ? 'ltr' : 'rtl') + '" fill="' + o.fill + '">' + escapeHtml(o.text) + '</text>';
      return '';
    }).join('');
    return '<svg viewBox="0 0 ' + DIAGRAM.w + ' ' + DIAGRAM.h + '" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="' +
      escapeHtml('رسم من فوق: الباص رايح لقدام والشمس ' + sunSideWords()) + '">' + body + '</svg>';
  }

  function sunSideWords() {
    var res = state.result && state.result.res;
    if (!res || res.avgRel === null) return 'مش طالعة';
    var rel = res.avgRel, abs = Math.abs(rel);
    if (abs < 20) return 'قدامه';
    if (abs > 160) return 'وراه';
    return rel > 0 ? 'على يمينه' : 'على يساره';
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    r = Math.min(r || 0, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y); ctx.arcTo(x + w, y, x + w, y + r, r);
    ctx.lineTo(x + w, y + h - r); ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
    ctx.lineTo(x + r, y + h); ctx.arcTo(x, y + h, x, y + h - r, r);
    ctx.lineTo(x, y + r); ctx.arcTo(x, y, x + r, y, r);
    ctx.closePath();
  }

  function shapesToCanvas(ctx, shapes, ox, oy, k) {
    shapes.forEach(function (o) {
      ctx.save();
      ctx.setLineDash(o.dash ? o.dash.map(function (d) { return d * k; }) : []);
      ctx.lineWidth = (o.width || 1) * k;
      ctx.lineCap = o.t === 'line' ? 'round' : 'butt';
      if (o.t === 'text') {
        setDirection(ctx, o.ltr ? 'ltr' : 'rtl');
        ctx.font = o.weight + ' ' + Math.round(o.size * k) + 'px ' + FONT[o.font];
        ctx.textAlign = 'center';
        ctx.textBaseline = 'alphabetic';
        ctx.fillStyle = o.fill;
        ctx.fillText(o.text, ox + o.x * k, oy + o.y * k);
        ctx.restore();
        return;
      }
      if (o.t === 'circle') { ctx.beginPath(); ctx.arc(ox + o.cx * k, oy + o.cy * k, o.r * k, 0, Math.PI * 2); }
      else if (o.t === 'line') { ctx.beginPath(); ctx.moveTo(ox + o.x1 * k, oy + o.y1 * k); ctx.lineTo(ox + o.x2 * k, oy + o.y2 * k); }
      else if (o.t === 'rect') roundRectPath(ctx, ox + o.x * k, oy + o.y * k, o.w * k, o.h * k, (o.rx || 0) * k);
      else if (o.t === 'poly') {
        ctx.beginPath();
        o.pts.forEach(function (p, i) { if (i) ctx.lineTo(ox + p[0] * k, oy + p[1] * k); else ctx.moveTo(ox + p[0] * k, oy + p[1] * k); });
        ctx.closePath();
      }
      if (o.fill) { ctx.fillStyle = o.fill; ctx.fill(); }
      if (o.stroke) { ctx.strokeStyle = o.stroke; ctx.stroke(); }
      ctx.restore();
    });
  }

  /* ------------------------------------------------------------------ share card (1080 × 1350 PNG) */

  function setDirection(ctx, dir) { try { ctx.direction = dir; } catch (e) { /* old engines: inherits from the canvas element */ } }

  /** Wait for the web fonts (Arabic subsets included), but never longer than ~3.5 s. */
  function ensureFonts() {
    if (!document.fonts || typeof document.fonts.load !== 'function') return Promise.resolve(false);
    var wants = [
      ['700 100px Amiri', 'اقعد يسار يمين متعادلة شمس'],
      ['400 40px "IBM Plex Sans Arabic"', 'تقدير بدون حساب'],
      ['500 40px "IBM Plex Sans Arabic"', 'وين أقعد يمين يسار'],
      ['700 40px "IBM Plex Sans Arabic"', 'وين أقعد'],
      ['500 30px "IBM Plex Mono"', 'RIDE 0123456789 %'],
      ['700 30px "IBM Plex Mono"', 'RIDE 0123456789 %']
    ];
    var all;
    try { all = Promise.all(wants.map(function (w) { return document.fonts.load(w[0], w[1]); })); }
    catch (e) { return Promise.resolve(false); }
    return Promise.race([all.then(function () { return true; }), sleep(3500).then(function () { return false; })])
      .catch(function () { return false; });                // no fonts? the stacks fall back to system fonts
  }

  /** Draw text no wider than maxWidth: shrink first, then cut with an ellipsis. */
  function fitText(ctx, text, x, y, maxWidth, size, minSize, weight, family) {
    var s = size;
    ctx.font = weight + ' ' + s + 'px ' + family;
    while (s > minSize && ctx.measureText(text).width > maxWidth) { s -= 2; ctx.font = weight + ' ' + s + 'px ' + family; }
    var t = text;
    while (t.length > 4 && ctx.measureText(t).width > maxWidth) t = t.slice(0, -2).trim() + '…';
    ctx.fillText(t, x, y);
    return s;
  }

  function isolate(s) { return '⁨' + s + '⁩'; }   // keep a Latin place name from scrambling the RTL line

  function drawCard(r) {
    var W = 1080, H = 1350, res = r.res;
    var canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    canvas.dir = 'rtl';
    var ctx = canvas.getContext('2d');
    var L_ = 96, R_ = W - 96;                               // text margins

    // paper, sheet, double rule
    ctx.fillStyle = COLORS.paper; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = COLORS.print; ctx.fillRect(40, 40, W - 80, H - 80);
    ctx.strokeStyle = COLORS.ink;
    ctx.lineWidth = 3; ctx.strokeRect(40, 40, W - 80, H - 80);
    ctx.lineWidth = 1.5; ctx.strokeRect(56, 56, W - 112, H - 112);

    function rule(y, dashed) {
      ctx.save();
      ctx.setLineDash(dashed ? [8, 8] : []);
      ctx.lineWidth = 2; ctx.strokeStyle = COLORS.ink;
      ctx.beginPath(); ctx.moveTo(L_, y); ctx.lineTo(R_, y); ctx.stroke();
      ctx.restore();
    }

    // RIDE · date time
    ctx.textBaseline = 'alphabetic';
    setDirection(ctx, 'ltr');
    ctx.fillStyle = COLORS.ink2;
    ctx.font = '500 30px ' + FONT.mono;
    ctx.textAlign = 'left';
    ctx.fillText('RIDE · ' + stamp(r.when), L_, 132);
    ctx.textAlign = 'right';
    ctx.fillText('JUST_AMEER7', R_, 132);
    rule(160);

    // from ← to
    setDirection(ctx, 'rtl');
    ctx.textAlign = 'right';
    ctx.fillStyle = COLORS.ink;
    fitText(ctx, isolate(r.from.label) + ' ← ' + isolate(r.to.label), R_, 232, R_ - L_, 42, 28, 500, FONT.text);

    // verdict
    ctx.fillStyle = COLORS.ink;
    var long = res.verdict === 'tie' || res.verdict === 'nosun';
    if (long) {
      var parts = VERDICT_TEXT[res.verdict].split('، ');
      fitText(ctx, parts[0] + '،', R_, 365, R_ - L_, 112, 60, 700, FONT.title);
      fitText(ctx, parts[1] || '', R_, 492, R_ - L_, 112, 60, 700, FONT.title);
    } else {
      fitText(ctx, VERDICT_TEXT[res.verdict], R_, 452, R_ - L_, 230, 120, 700, FONT.title);
    }

    // percentages — drawn run by run, right to left, so no bidi engine gets to turn "78%" into "%78"
    if (res.verdict !== 'nosun') {
      ctx.font = '700 50px ' + FONT.mono;
      var x = R_;
      [['يمين', false, COLORS.ink], [res.rightPct + '%', true, COLORS.ink], ['·', true, COLORS.ink2],
       ['يسار', false, COLORS.ink], [res.leftPct + '%', true, COLORS.ink]].forEach(function (run) {
        setDirection(ctx, run[1] ? 'ltr' : 'rtl');
        ctx.textAlign = 'right';
        ctx.fillStyle = run[2];
        ctx.fillText(run[0], x, 566);
        x -= ctx.measureText(run[0]).width + 20;
      });
    }
    rule(608);

    // diagram: 380 × 340 units → 600 × 537 px, between the two rules
    var k = 1.58, dw = DIAGRAM.w * k;
    shapesToCanvas(ctx, diagramShapes(res), (W - dw) / 2, 616, k);
    rule(1160, true);

    // estimate (+ clouds) line
    setDirection(ctx, 'rtl');
    ctx.textAlign = 'right';
    ctx.fillStyle = COLORS.ink2;
    var note = 'تقدير: بدون حساب المباني والأشجار' + (r.route.source === 'line' ? ' · على خط مستقيم' : '') +
      (r.clouds !== null ? ' · غيوم ⁦' + r.clouds + '%⁩' : '');      // LRI…PDI keeps "47%" in that order
    fitText(ctx, note, R_, 1212, R_ - L_ - 210, 30, 22, 400, FONT.text);

    // signature
    ctx.fillStyle = COLORS.ink;
    fitText(ctx, 'وين أقعد؟ · just_ameer7', R_, 1270, R_ - L_ - 210, 36, 26, 700, FONT.text);

    // RIDE stamp
    ctx.save();
    ctx.translate(L_ + 92, 1236);
    ctx.rotate(-7 * Math.PI / 180);
    ctx.strokeStyle = COLORS.accent; ctx.lineWidth = 5;
    ctx.strokeRect(-88, -36, 176, 72);
    setDirection(ctx, 'ltr');
    ctx.fillStyle = COLORS.accent;
    ctx.font = '700 42px ' + FONT.mono;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    var letters = ['R', 'I', 'D', 'E'];
    letters.forEach(function (ch, i) { ctx.fillText(ch, (i - 1.5) * 36, 2); });     // manual letter-spacing
    ctx.restore();

    return canvas;
  }

  var cardUrl = null;

  function saveCard() {
    var r = state.result;
    if (!r) return;
    var btn = $('save-card');
    btn.disabled = true; btn.textContent = 'برسم الكرت…';

    ensureFonts().then(function () {
      var canvas = drawCard(r);
      var name = 'wain-aqod-' + stamp(r.when).replace(/[-: ]/g, '').replace(/(\d{8})(\d{4})/, '$1-$2') + '.png';
      var dataUrl = canvas.toDataURL('image/png');
      var img = $('card-img'), link = $('card-download'), share = $('card-share');

      img.src = dataUrl;                                   // data: URL → long-press "save image" works in WebViews
      // In-app browsers don't download: a tap on a blob:/data: link does nothing (Android) or replaces the page (iOS).
      // There the link is hidden; long-press on the image and the share button do the job.
      link.hidden = IN_APP;
      if (IN_APP) link.removeAttribute('href'); else link.href = dataUrl;
      link.setAttribute('download', name);
      share.hidden = true;
      $('card-hint').textContent = IN_APP
        ? 'متصفح انستغرام ما بنزّل ملفات: اكبس عالصورة كبسة مطوّلة واختار «حفظ الصورة»، أو افتح الصفحة بالمتصفح العادي.'
        : 'إذا ما نزلت لحالها: اكبس «نزّل الصورة»، أو كبسة مطوّلة عالصورة و«حفظ الصورة».';
      openModal();

      var finish = function (blob) {
        if (blob) {
          if (cardUrl) { try { URL.revokeObjectURL(cardUrl); } catch (e) {} }
          try { cardUrl = URL.createObjectURL(blob); if (!IN_APP) link.href = cardUrl; } catch (e) { cardUrl = null; }
          try {
            var file = new File([blob], name, { type: 'image/png' });
            if (navigator.canShare && navigator.canShare({ files: [file] })) {
              share.hidden = false;
              share.onclick = function () { navigator.share({ files: [file], title: 'وين أقعد؟' }).catch(noop); };
            }
          } catch (e) { /* no File / no share: the download link and long-press still work */ }
        }
        // In-app browsers tend to navigate to the blob instead of downloading it, which would lose the page.
        if (!IN_APP) { try { link.click(); } catch (e) {} }
      };
      if (canvas.toBlob) canvas.toBlob(finish, 'image/png'); else finish(null);
    }).catch(function () {
      setStatus('ما زبط رسم الكرت. جرّب كمان مرة.', true);
    }).then(function () {
      btn.disabled = false; btn.textContent = 'حفظ الكرت';
    });
  }

  var lastFocus = null;
  function openModal() {
    lastFocus = document.activeElement;
    $('card-modal').hidden = false;
    document.body.classList.add('modal-open');
    try { $('card-close').focus(); } catch (e) {}
  }
  function closeModal() {
    $('card-modal').hidden = true;
    document.body.classList.remove('modal-open');
    if (lastFocus && lastFocus.focus) { try { lastFocus.focus(); } catch (e) {} }
  }

  /* ------------------------------------------------------------------ "طريقي" */

  function shortName(label) { return String(label).split(/[،,]/)[0].trim(); }

  function refreshMine() {
    var mine = store.get(KEY_MINE), chip = $('my-load');
    var ok = mine && validPoint(mine.from) && validPoint(mine.to);
    chip.hidden = !ok;
    // <bdi>: two Latin names around the arrow would otherwise swap places in the RTL line and show the trip backwards
    if (ok) chip.innerHTML = '<b>طريقي</b> · <bdi>' + escapeHtml(shortName(mine.from.label)) + '</bdi> ← <bdi>' + escapeHtml(shortName(mine.to.label)) + '</bdi>';
  }

  function saveMine() {
    if (!state.from || !state.to) return;
    var btn = $('my-save');
    var ok = store.set(KEY_MINE, { from: state.from, to: state.to });
    refreshMine();
    btn.textContent = ok ? 'انحفظ' : 'الجهاز ما سمح بالحفظ';
    btn.classList.add('is-done');
    setTimeout(function () { btn.textContent = 'احفظه «طريقي»'; btn.classList.remove('is-done'); }, 1800);
  }

  /* ------------------------------------------------------------------ time presets */

  function setWhen(d) {
    whenAuto = false;
    $('when').value = toInputValue(d);
    if (state.result) calculate();                          // the route is normally cached, so this is instant
  }
  function tomorrowAt(h, m) { var d = new Date(); d.setDate(d.getDate() + 1); d.setHours(h, m, 0, 0); return d; }
  function todayAt(h, m) { var d = new Date(); d.setHours(h, m, 0, 0); return d; }

  /* ------------------------------------------------------------------ init */

  function init() {
    $('when').value = toInputValue(new Date());
    initMap();
    fields.from = makeSearchField('from');
    fields.to = makeSearchField('to');

    var last = store.get(KEY_LAST);
    if (last) {
      if (validPoint(last.from)) setPoint('from', last.from, {});
      if (validPoint(last.to)) setPoint('to', last.to, {});
      if (map && state.from && state.to) map.fitBounds(L.latLngBounds([[state.from.lat, state.from.lon], [state.to.lat, state.to.lon]]), { padding: [36, 36] });
      else if (map && (state.from || state.to)) { var p = state.from || state.to; map.setView([p.lat, p.lon], 13); }
    }
    updateTapHint();
    refreshMine();

    $('go').addEventListener('click', calculate);
    $('swap').addEventListener('click', function () {
      var hadResult = !!state.result, a = state.from, b = state.to;
      var ta = $('from').value, tb = $('to').value;
      setPoint('from', b, {}); setPoint('to', a, {});
      if (!b) $('from').value = tb;                         // keep half-typed text when swapping
      if (!a) $('to').value = ta;
      if (hadResult && state.from && state.to) calculate();
    });
    $('example').addEventListener('click', function () {
      // at night the example would just say "no sun": show tomorrow morning instead
      var nowSun = sunFn(Date.now(), EXAMPLE.from.lat, EXAMPLE.from.lon);
      if (!(nowSun.altitude > 5)) { whenAuto = false; $('when').value = toInputValue(tomorrowAt(7, 30)); }
      loadTrip(EXAMPLE, true);
    });
    $('my-load').addEventListener('click', function () {
      var mine = store.get(KEY_MINE);
      if (mine && validPoint(mine.from) && validPoint(mine.to)) loadTrip(mine, true);
    });
    $('my-save').addEventListener('click', saveMine);
    $('preset-tomorrow').addEventListener('click', function () { setWhen(tomorrowAt(7, 30)); });
    $('preset-today').addEventListener('click', function () { setWhen(todayAt(16, 0)); });
    $('when').addEventListener('change', function () {
      whenAuto = !parseInputValue($('when').value);         // cleared the field → back to "now"
      if (state.result) calculate();
    });
    document.addEventListener('visibilitychange', function () {
      if (document.hidden || !whenAuto) return;             // back from the background: "now" has moved on
      $('when').value = toInputValue(new Date());
      if (state.result) calculate({ quiet: true });
    });
    $('goto-map').addEventListener('click', function () {
      var el = $('map-block');
      try { el.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) { el.scrollIntoView(); }
      if (map) setTimeout(function () { map.invalidateSize(); }, 350);
    });
    $('save-card').addEventListener('click', saveCard);
    $('card-close').addEventListener('click', closeModal);
    $('card-modal').addEventListener('click', function (e) { if (e.target === this) closeModal(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('card-modal').hidden) closeModal(); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
