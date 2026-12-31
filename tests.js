/* وين أقعد؟ — tests.js
 * No framework. Open test.html in a browser, or run `node tests.js`.
 * Every line is PASS or FAIL; the last line is "RESULT: n PASS · m FAIL".
 */
(function () {
  'use strict';

  var isNode = typeof module === 'object' && typeof require === 'function' && typeof window === 'undefined';
  var M = isNode ? require('./math.js') : window.RideMath;
  var SunCalc = isNode ? require('./lib/suncalc.js') : window.SunCalc;

  var lines = [], passed = 0, failed = 0;

  function report(ok, name, detail) {
    if (ok) passed++; else failed++;
    lines.push({ ok: ok, text: (ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? '  — ' + detail : '') });
  }
  function ok(name, cond, detail) { report(!!cond, name, cond ? '' : detail); }
  function near(name, actual, expected, tol) {
    var good = typeof actual === 'number' && Math.abs(actual - expected) <= tol;
    report(good, name, 'got ' + actual + ', expected ' + expected + ' ±' + tol);
  }
  function section(title) { lines.push({ ok: null, text: '\n# ' + title }); }
  function angleDiff(a, b) { return Math.abs(M.normalize(a - b)); }

  var AMMAN = { lat: 31.95, lon: 35.91 };
  function fixedSun(az, alt) { return function () { return { azimuth: az, altitude: alt }; }; }
  function leg(dLat, dLon) { return [AMMAN, { lat: AMMAN.lat + dLat, lon: AMMAN.lon + dLon }]; }
  var NORTH = leg(0.01, 0), SOUTH = leg(-0.01, 0), EAST = leg(0, 0.01), WEST = leg(0, -0.01);
  var T0 = Date.UTC(2026, 8, 21, 9, 0);

  try {
    /* ---------- normalize ---------- */
    section('normalize → (−180, 180]');
    near('normalize(0) = 0', M.normalize(0), 0, 1e-9);
    near('normalize(180) = 180', M.normalize(180), 180, 1e-9);
    near('normalize(−180) = 180', M.normalize(-180), 180, 1e-9);
    near('normalize(190) = −170', M.normalize(190), -170, 1e-9);
    near('normalize(−190) = 170', M.normalize(-190), 170, 1e-9);
    near('normalize(360) = 0', M.normalize(360), 0, 1e-9);
    near('normalize(540) = 180', M.normalize(540), 180, 1e-9);
    near('normalize(725) = 5', M.normalize(725), 5, 1e-9);
    near('normalize(−725) = −5', M.normalize(-725), -5, 1e-9);
    near('normalize(90 − 350) = 100 (sun E, heading 350°)', M.normalize(90 - 350), 100, 1e-9);

    /* ---------- bearing ---------- */
    section('bearing (0° = north, clockwise)');
    near('due north = 0°', M.bearing({ lat: 0, lon: 0 }, { lat: 1, lon: 0 }), 0, 1e-9);
    near('due east = 90°', M.bearing({ lat: 0, lon: 0 }, { lat: 0, lon: 1 }), 90, 1e-9);
    near('due south = 180°', M.bearing({ lat: 1, lon: 0 }, { lat: 0, lon: 0 }), 180, 1e-9);
    near('due west = 270°', M.bearing({ lat: 0, lon: 1 }, { lat: 0, lon: 0 }), 270, 1e-9);
    near('north-east on the equator ≈ 45°', M.bearing({ lat: 0, lon: 0 }, { lat: 0.01, lon: 0.01 }), 45, 0.01);
    near('Amman: short hop east ≈ 90°', M.bearing(EAST[0], EAST[1]), 90, 0.01);
    near('Amman → Aqaba ≈ 197° (south-south-west)', M.bearing(AMMAN, { lat: 29.53, lon: 35.0 }), 197, 3);
    ok('bearing stays in [0, 360)', (function () {
      var b = M.bearing(AMMAN, { lat: 31.96, lon: 35.9099 }); return b >= 0 && b < 360 && b > 350;
    })(), 'north-north-west should be just under 360');

    /* ---------- haversine ---------- */
    section('haversine');
    near('1° of latitude ≈ 111.19 km', M.haversine({ lat: 0, lon: 0 }, { lat: 1, lon: 0 }), 111195, 20);
    near('1° of longitude at 60°N ≈ half of that', M.haversine({ lat: 60, lon: 0 }, { lat: 60, lon: 1 }), 55597, 60);
    near('same point = 0', M.haversine(AMMAN, AMMAN), 0, 1e-9);
    near('Amman → Aqaba ≈ 282 km', M.haversine(AMMAN, { lat: 29.53, lon: 35.0 }) / 1000, 282, 6);

    /* ---------- suncalc → compass ---------- */
    section('suncalc → compass conversion');
    var c1 = function (az) { return M.suncalcToCompass({ azimuth: az, altitude: 0.5 }, 'rad-from-south').azimuth; };
    near('1.x: 0 rad (south) → 180°', c1(0), 180, 1e-9);
    near('1.x: +π/2 (west) → 270°', c1(Math.PI / 2), 270, 1e-9);
    near('1.x: −π/2 (east) → 90°', c1(-Math.PI / 2), 90, 1e-9);
    near('1.x: π (north) → 0°', c1(Math.PI), 0, 1e-9);
    near('1.x: −3π/4 (north-east) → 45°', c1(-3 * Math.PI / 4), 45, 1e-9);
    near('1.x: altitude π/6 rad → 30°', M.suncalcToCompass({ azimuth: 0, altitude: Math.PI / 6 }, 'rad-from-south').altitude, 30, 1e-9);
    near('2.x: 90° stays 90°', M.suncalcToCompass({ azimuth: 90, altitude: 30 }, 'deg-from-north').azimuth, 90, 1e-9);
    near('2.x: 360° wraps to 0°', M.suncalcToCompass({ azimuth: 360, altitude: 30 }, 'deg-from-north').azimuth, 0, 1e-9);
    near('2.x: altitude passes through', M.suncalcToCompass({ azimuth: 90, altitude: 30 }, 'deg-from-north').altitude, 30, 1e-9);

    // a fake 1.x library must be detected as such, and give the same compass answer
    var fake1x = { getPosition: function (d, lat, lon) {
      var p = SunCalc.getPosition(d, lat, lon), conv = M.detectSuncalcConvention(SunCalc);
      var c = M.suncalcToCompass(p, conv);
      return { azimuth: M.toRad(c.azimuth - 180), altitude: M.toRad(c.altitude) };
    } };
    ok('a radians-from-south library is detected', M.detectSuncalcConvention(fake1x) === 'rad-from-south', 'got ' + M.detectSuncalcConvention(fake1x));
    near('…and converts to the same compass azimuth', angleDiff(M.makeSunFn(fake1x)(T0, 31.95, 35.91).azimuth, M.makeSunFn(SunCalc)(T0, 31.95, 35.91).azimuth), 0, 1e-6);

    /* ---------- the vendored suncalc, for real ---------- */
    section('vendored lib/suncalc.js');
    var sunFn = M.makeSunFn(SunCalc);
    lines.push({ ok: null, text: '      detected convention: ' + sunFn.convention });
    [[2026, 2, 20], [2026, 5, 21], [2026, 8, 21], [2026, 11, 21]].forEach(function (d) {
      var day = new Date(Date.UTC(d[0], d[1], d[2], 9, 0));
      var noon = SunCalc.getTimes(day, AMMAN.lat, AMMAN.lon).solarNoon;
      var s = sunFn(noon.getTime(), AMMAN.lat, AMMAN.lon);
      var label = d[0] + '-' + (d[1] + 1) + '-' + d[2];
      near('solar noon in Amman ' + label + ': azimuth ≈ 180° (south)', s.azimuth, 180, 2);
      ok('solar noon in Amman ' + label + ': sun is high (' + s.altitude.toFixed(1) + '°)', s.altitude > 30 && s.altitude < 90, 'altitude ' + s.altitude);
    });
    var morning = sunFn(Date.UTC(2026, 8, 21, 4, 30), AMMAN.lat, AMMAN.lon);   // 07:30 in Amman (UTC+3)
    var evening = sunFn(Date.UTC(2026, 8, 21, 13, 0), AMMAN.lat, AMMAN.lon);   // 16:00 in Amman
    var night = sunFn(Date.UTC(2026, 8, 21, 21, 0), AMMAN.lat, AMMAN.lon);     // 00:00 in Amman
    ok('07:30 Amman: sun in the east (' + morning.azimuth.toFixed(0) + '°), above horizon', morning.azimuth > 60 && morning.azimuth < 130 && morning.altitude > 0, JSON.stringify(morning));
    ok('16:00 Amman: sun in the west (' + evening.azimuth.toFixed(0) + '°), above horizon', evening.azimuth > 220 && evening.azimuth < 290 && evening.altitude > 0, JSON.stringify(evening));
    ok('midnight Amman: sun below horizon', night.altitude < 0, JSON.stringify(night));

    /* ---------- exposure: sun due east (az 90°, alt 30°) ---------- */
    section('side exposure — sun due east, altitude 30°');
    var sunE = fixedSun(90, 30), k = Math.cos(M.toRad(30));
    var rN = M.analyzeRoute(NORTH, T0, 600, sunE);
    var rS = M.analyzeRoute(SOUTH, T0, 600, sunE);
    var rE = M.analyzeRoute(EAST, T0, 600, sunE);
    var rW = M.analyzeRoute(WEST, T0, 600, sunE);
    ok('heading north → sun on the RIGHT', rN.right > 0 && rN.left === 0 && rN.segments[0].side === 'right', JSON.stringify([rN.right, rN.left]));
    near('heading north → right = length × cos(30°)', rN.right / rN.totalLength, k, 1e-6);
    near('heading north → rel = +90°', rN.segments[0].rel, 90, 1e-6);
    ok('heading north → verdict: sit LEFT, 100/0', rN.verdict === 'left' && rN.rightPct === 100 && rN.leftPct === 0, rN.verdict + ' ' + rN.rightPct);
    ok('heading south → sun on the LEFT', rS.left > 0 && rS.right === 0 && rS.segments[0].side === 'left', JSON.stringify([rS.right, rS.left]));
    near('heading south → left = length × cos(30°)', rS.left / rS.totalLength, k, 1e-6);
    near('heading south → rel = −90°', rS.segments[0].rel, -90, 1e-6);
    ok('heading south → verdict: sit RIGHT, 0/100', rS.verdict === 'right' && rS.rightPct === 0 && rS.leftPct === 100, rS.verdict + ' ' + rS.rightPct);
    near('heading east (into the sun) → right ≈ 0', rE.right / rE.totalLength, 0, 1e-3);
    near('heading east (into the sun) → left ≈ 0', rE.left / rE.totalLength, 0, 1e-3);
    near('heading west (sun behind) → right ≈ 0', rW.right / rW.totalLength, 0, 1e-3);
    near('heading west (sun behind) → left ≈ 0', rW.left / rW.totalLength, 0, 1e-3);
    near('heading west → |rel| ≈ 180°', Math.abs(rW.segments[0].rel), 180, 0.01);
    var rNE = M.analyzeRoute(leg(0.01, 0.01), T0, 600, sunE);
    ok('heading north-east → some sun on the right, none on the left', rNE.right > 0 && rNE.left === 0 && rNE.right / rNE.totalLength < k, JSON.stringify([rNE.right, rNE.left]));
    var rHigh = M.analyzeRoute(NORTH, T0, 600, fixedSun(90, 80));
    ok('a high sun (80°) hits the side window less than a low one (30°)', rHigh.right < rN.right && rHigh.right > 0, rHigh.right + ' vs ' + rN.right);

    /* ---------- verdicts ---------- */
    section('verdicts');
    var there_back = [AMMAN, { lat: 31.96, lon: 35.91 }, AMMAN];
    var rTie = M.analyzeRoute(there_back, T0, 600, sunE);
    ok('north then back south → tie, 50/50', rTie.verdict === 'tie' && rTie.rightPct === 50, rTie.verdict + ' ' + rTie.rightPct);
    var r5545 = M.analyzeRoute([AMMAN, { lat: 31.9608, lon: 35.91 }, { lat: 31.9516, lon: 35.91 }], T0, 600, sunE);
    ok('54/46 split (within 10 points) → still a tie', r5545.verdict === 'tie' && r5545.rightPct === 54, r5545.verdict + ' ' + r5545.rightPct);
    var r4654 = M.analyzeRoute([AMMAN, { lat: 31.9592, lon: 35.91 }, { lat: 31.9484, lon: 35.91 }], T0, 600, sunE);
    ok('46/54 split the other way → tie too', r4654.verdict === 'tie' && r4654.rightPct === 46, r4654.verdict + ' ' + r4654.rightPct);
    // the boundary is decided on the DISPLAYED numbers: 55.4% shows as "55 / 45" and must read as a tie
    var r554 = M.analyzeRoute([AMMAN, { lat: 31.96108, lon: 35.91 }, { lat: 31.95216, lon: 35.91 }], T0, 600, sunE);
    ok('55.4% shows as 55/45 → tie (decided on what the rider sees)', r554.rightPct === 55 && r554.verdict === 'tie', r554.verdict + ' ' + r554.rightPct);
    var r5644 = M.analyzeRoute([AMMAN, { lat: 31.9612, lon: 35.91 }, { lat: 31.9524, lon: 35.91 }], T0, 600, sunE);
    ok('56/44 → first split that is NOT a tie', r5644.rightPct === 56 && r5644.verdict === 'left', r5644.verdict + ' ' + r5644.rightPct);
    // low sun on the right for 45% of the way, high sun on the left for 55%: the right window still takes more
    var lowHigh = function (t) { return (t - T0) / 1000 < 270 ? { azimuth: 90, altitude: 10 } : { azimuth: 270, altitude: 60 }; };
    var rLH = M.analyzeRoute([AMMAN, { lat: 31.959, lon: 35.91 }, { lat: 31.97, lon: 35.91 }], T0, 600, lowHigh);
    ok('diagram sun sits on the side of the hotter window even when that side is the shorter stretch', rLH.right > rLH.left && rLH.avgRel > 0 && rLH.verdict === 'left', JSON.stringify([rLH.rightPct, rLH.avgRel, rLH.verdict]));
    var r4060 = M.analyzeRoute([AMMAN, { lat: 31.958, lon: 35.91 }, { lat: 31.946, lon: 35.91 }], T0, 600, sunE);
    ok('40/60 split → not a tie, sit right', r4060.verdict === 'right' && r4060.leftPct === 60, r4060.verdict + ' ' + r4060.leftPct);
    var r6040 = M.analyzeRoute([AMMAN, { lat: 31.962, lon: 35.91 }, { lat: 31.954, lon: 35.91 }], T0, 600, sunE);
    ok('60/40 split → not a tie, sit left', r6040.verdict === 'left' && r6040.rightPct === 60, r6040.verdict + ' ' + r6040.rightPct);
    var rNight = M.analyzeRoute(NORTH, T0, 600, fixedSun(90, -5));
    ok('sun below horizon all trip → nosun', rNight.verdict === 'nosun' && !rNight.anySun && rNight.right === 0 && rNight.left === 0 && rNight.avgRel === null, rNight.verdict);
    ok('sun exactly on the horizon (0°) counts as no sun', M.analyzeRoute(NORTH, T0, 600, fixedSun(90, 0)).verdict === 'nosun', '');
    ok('sun up but (almost) dead ahead all trip → tie 50/50, not a fake 100/0', rE.verdict === 'tie' && rE.rightPct === 50 && rW.verdict === 'tie', rE.verdict + ' ' + rE.rightPct + ' / ' + rW.verdict);
    var rAhead = M.analyzeRoute(NORTH, T0, 600, fixedSun(0, 30));
    ok('sun exactly ahead → tie 50/50', rAhead.verdict === 'tie' && rAhead.rightPct === 50 && rAhead.anySun, rAhead.verdict + ' ' + rAhead.rightPct);
    ok('percentages always sum to 100', [rN, rS, rTie, r5545, r6040, rAhead].every(function (r) { return r.rightPct + r.leftPct === 100; }), '');
    near('average relative azimuth, heading north, sun east = +90°', rN.avgRel, 90, 1e-6);
    near('average relative azimuth, heading south, sun east = −90°', rS.avgRel, -90, 1e-6);

    /* ---------- time along the route ---------- */
    section('time along the route');
    var seen = [];
    var spy = function (t, lat, lon) { seen.push({ t: t, lat: lat, lon: lon }); return { azimuth: 90, altitude: 30 }; };
    var four = [AMMAN, { lat: 31.96, lon: 35.91 }, { lat: 31.97, lon: 35.91 }, { lat: 31.98, lon: 35.91 }, { lat: 31.99, lon: 35.91 }];
    M.analyzeRoute(four, T0, 4000, spy);
    ok('one sun lookup per segment', seen.length === 4, 'got ' + seen.length);
    near('segment 1 time = start + 1/8 of the trip', (seen[0].t - T0) / 1000, 500, 1);
    near('segment 4 time = start + 7/8 of the trip', (seen[3].t - T0) / 1000, 3500, 1);
    near('sun is looked up at the segment midpoint', seen[0].lat, 31.955, 1e-9);
    var rFb = M.analyzeRoute([{ lat: 0, lon: 0 }, { lat: 0.1349, lon: 0 }], T0, null, sunE);   // ≈ 15 km
    ok('no duration → falls back to 30 km/h', rFb.usedFallbackSpeed === true, '');
    near('15 km at 30 km/h = 1800 s', rFb.durationSec, 1800, 5);
    near('fallbackDuration(30 km) = 3600 s', M.fallbackDuration(30000), 3600, 1e-6);
    var dup = M.analyzeRoute([AMMAN, AMMAN, { lat: 31.96, lon: 35.91 }], T0, 600, sunE);
    ok('duplicate points are skipped, no NaN', dup.segments.length === 1 && dup.right === dup.right && dup.verdict === 'left', JSON.stringify([dup.segments.length, dup.right]));
    var empty = M.analyzeRoute([AMMAN], T0, 600, sunE);
    ok('a single point does not crash', empty.verdict === 'nosun' && empty.totalLength === 0, empty.verdict);

    // sunset half way: only the sunlit half counts
    var half = function (t) { return (t - T0) / 1000 < 2000 ? { azimuth: 270, altitude: 10 } : { azimuth: 280, altitude: -3 }; };
    var rHalf = M.analyzeRoute(four, T0, 4000, half);
    ok('sun sets mid-trip → only sunlit segments count', rHalf.anySun && rHalf.left > 0 && rHalf.right === 0 && rHalf.segments[3].side === 'none' && rHalf.verdict === 'right', JSON.stringify([rHalf.left, rHalf.right, rHalf.verdict]));
    near('…and sunlit share = 50%', rHalf.sunlitShare, 0.5, 1e-6);

    /* ---------- straight-line fallback ---------- */
    section('straight-line fallback');
    var sl = M.straightLine(AMMAN, { lat: 31.89, lon: 35.84 }, 24);
    ok('24 pieces = 25 points, endpoints kept', sl.length === 25 && sl[0].lat === AMMAN.lat && Math.abs(sl[24].lat - 31.89) < 1e-12 && Math.abs(sl[24].lon - 35.84) < 1e-12, 'len ' + sl.length);
    near('straight line keeps the total length', M.analyzeRoute(sl, T0, null, sunE).totalLength, M.haversine(AMMAN, { lat: 31.89, lon: 35.84 }), 1);

    /* ---------- end to end with the real sun ---------- */
    section('end to end with the real sun (Amman, 21 Sep 2026)');
    var am = M.analyzeRoute(NORTH, Date.UTC(2026, 8, 21, 4, 30), 600, sunFn);
    var pm = M.analyzeRoute(NORTH, Date.UTC(2026, 8, 21, 13, 0), 600, sunFn);
    var mid = M.analyzeRoute(NORTH, Date.UTC(2026, 8, 21, 21, 0), 600, sunFn);
    ok('07:30 heading north → sun on the right → sit LEFT', am.verdict === 'left' && am.rightPct === 100, am.verdict + ' ' + am.rightPct);
    ok('16:00 heading north → sun on the left → sit RIGHT', pm.verdict === 'right' && pm.leftPct === 100, pm.verdict + ' ' + pm.leftPct);
    ok('midnight → no sun', mid.verdict === 'nosun', mid.verdict);
    var amBack = M.analyzeRoute(SOUTH, Date.UTC(2026, 8, 21, 4, 30), 600, sunFn);
    ok('07:30 heading south (the way back) → sit RIGHT', amBack.verdict === 'right', amBack.verdict);
  } catch (e) {
    report(false, 'test run crashed', (e && e.stack) || String(e));
  }

  var summary = 'RESULT: ' + passed + ' PASS · ' + failed + ' FAIL';

  if (isNode) {
    lines.forEach(function (l) { console.log(l.text); });
    console.log('\n' + summary);
    process.exitCode = failed ? 1 : 0;
    return;
  }

  var out = document.getElementById('out');
  lines.forEach(function (l) {
    var div = document.createElement('div');
    div.className = l.ok === null ? 'sec' : (l.ok ? 'pass' : 'fail');
    div.textContent = l.text;
    out.appendChild(div);
  });
  var sum = document.getElementById('summary');
  sum.textContent = summary;
  sum.className = failed ? 'fail' : 'pass';
  document.title = summary;
})();
