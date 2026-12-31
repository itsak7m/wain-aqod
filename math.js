/* وين أقعد؟ — math.js
 * Pure math, no DOM. Shared by app.js and tests.js (browser global `RideMath`, or CommonJS).
 * Angles are compass degrees everywhere: 0 = north, clockwise. Points are {lat, lon}.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RideMath = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var EARTH_R = 6371008.8;      // mean earth radius, metres
  var FALLBACK_KMH = 30;        // assumed bus speed when the router gives no duration
  var TIE_POINTS = 10;          // |right% − left%| ≤ 10 points → "tie"
  var MIN_SIDE_FACTOR = 0.02;   // mean window factor below this → side sun is negligible → "tie"
  var RAD = Math.PI / 180;

  function toRad(d) { return d * RAD; }
  function toDeg(r) { return r / RAD; }

  /** Normalize an angle in degrees into (−180, 180]. */
  function normalize(deg) {
    var x = ((deg % 360) + 360) % 360;   // [0, 360)
    return x > 180 ? x - 360 : x;
  }

  /** Great-circle distance in metres. */
  function haversine(a, b) {
    var p1 = toRad(a.lat), p2 = toRad(b.lat);
    var dp = p2 - p1, dl = toRad(b.lon - a.lon);
    var h = Math.sin(dp / 2) * Math.sin(dp / 2) +
            Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) * Math.sin(dl / 2);
    return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  /** Initial bearing from a to b, compass degrees in [0, 360). */
  function bearing(a, b) {
    var p1 = toRad(a.lat), p2 = toRad(b.lat), dl = toRad(b.lon - a.lon);
    var y = Math.sin(dl) * Math.cos(p2);
    var x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    return (toDeg(Math.atan2(y, x)) + 360) % 360;
  }

  /* ---- suncalc → compass: the ONE place where the library's convention is handled ----
   * suncalc 1.x: azimuth in radians measured from SOUTH, positive towards west; altitude in radians.
   * suncalc 2.x: azimuth in degrees clockwise from NORTH; altitude in degrees.
   * Getting this wrong flips every verdict, so the convention is detected, not assumed.
   */
  function suncalcToCompass(pos, convention) {
    if (convention === 'rad-from-south') {
      return { azimuth: (toDeg(pos.azimuth) + 180 + 360) % 360, altitude: toDeg(pos.altitude) };
    }
    return { azimuth: ((pos.azimuth % 360) + 360) % 360, altitude: pos.altitude };
  }

  /** Probe the library once: Amman near solar noon in June, sun ≈ 81° high.
   *  81 can't be radians (max π/2 ≈ 1.57), so the magnitude tells the units apart. */
  function detectSuncalcConvention(SunCalc) {
    var p = SunCalc.getPosition(new Date(Date.UTC(2024, 5, 21, 9, 40)), 31.95, 35.91);
    return Math.abs(p.altitude) > 1.6 ? 'deg-from-north' : 'rad-from-south';
  }

  /** Returns sunFn(timeMs, lat, lon) → {azimuth, altitude} in compass degrees. */
  function makeSunFn(SunCalc) {
    var convention = detectSuncalcConvention(SunCalc);
    var fn = function (timeMs, lat, lon) {
      return suncalcToCompass(SunCalc.getPosition(new Date(timeMs), lat, lon), convention);
    };
    fn.convention = convention;
    return fn;
  }

  /** Straight line a→b cut into n pieces, so the sun still moves along the fallback route. */
  function straightLine(a, b, n) {
    n = n || 24;
    var pts = [];
    for (var i = 0; i <= n; i++) {
      var t = i / n;
      pts.push({ lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t });
    }
    return pts;
  }

  function fallbackDuration(totalMetres) {
    return totalMetres / (FALLBACK_KMH * 1000 / 3600);
  }

  /**
   * The whole calculation.
   * coords      : [{lat, lon}, ...] along the route
   * startMs     : trip start, epoch ms
   * durationSec : total duration from the router; null/0 → 30 km/h
   * sunFn       : (timeMs, lat, lon) → {azimuth, altitude} compass degrees
   */
  function analyzeRoute(coords, startMs, durationSec, sunFn) {
    var segs = [], total = 0, i;
    for (i = 0; i + 1 < coords.length; i++) {
      var len = haversine(coords[i], coords[i + 1]);
      if (!(len > 0)) continue;                     // duplicate points have no bearing
      segs.push({ a: coords[i], b: coords[i + 1], length: len, bearing: bearing(coords[i], coords[i + 1]) });
      total += len;
    }

    var usedFallbackSpeed = !(durationSec > 0);
    var duration = usedFallbackSpeed ? fallbackDuration(total) : durationSec;

    var right = 0, left = 0, anySun = false, sunlitLength = 0;
    var sumSin = 0, sumCos = 0, sumAlt = 0, cum = 0;

    for (i = 0; i < segs.length; i++) {
      var s = segs[i];
      var frac = total > 0 ? (cum + s.length / 2) / total : 0;   // time at the segment's midpoint
      cum += s.length;
      s.timeMs = startMs + frac * duration * 1000;
      var sun = sunFn(s.timeMs, (s.a.lat + s.b.lat) / 2, (s.a.lon + s.b.lon) / 2);
      s.sunAzimuth = sun.azimuth;
      s.sunAltitude = sun.altitude;
      s.rel = normalize(sun.azimuth - s.bearing);   // > 0 → sun on the right, < 0 → on the left
      s.right = 0;
      s.left = 0;
      s.side = 'none';

      if (sun.altitude > 0) {
        anySun = true;
        sunlitLength += s.length;
        // irradiance on a vertical window facing that side
        var f = Math.cos(toRad(sun.altitude)) * Math.sin(toRad(s.rel));
        s.right = s.length * Math.max(0, f);
        s.left = s.length * Math.max(0, -f);
        if (s.right > 0) s.side = 'right';
        else if (s.left > 0) s.side = 'left';
        right += s.right;
        left += s.left;
        // same weight as the exposure, so sumSin === right − left and the drawn sun
        // can never end up on the opposite side from the window that takes the sun
        var w = s.length * Math.cos(toRad(sun.altitude));
        sumSin += w * Math.sin(toRad(s.rel));
        sumCos += w * Math.cos(toRad(s.rel));
        sumAlt += s.length * sun.altitude;
      }
    }

    // Sun dead ahead / behind for the whole trip: neither window really gets it.
    // Without this guard a 0.003° wobble would read as a confident "100% / 0%".
    var side = right + left;
    var hasSide = anySun && side > sunlitLength * MIN_SIDE_FACTOR;
    var rightShare = hasSide ? right / side * 100 : 50;
    var rightPct = Math.round(rightShare);

    // The tie is decided on the rounded numbers the rider actually sees,
    // so the same "55% / 45%" can never come with two different verdicts.
    var verdict;
    if (!anySun) verdict = 'nosun';
    else if (!hasSide || Math.abs(rightPct - (100 - rightPct)) <= TIE_POINTS) verdict = 'tie';
    else verdict = left < right ? 'left' : 'right';

    return {
      segments: segs,
      totalLength: total,
      durationSec: duration,
      usedFallbackSpeed: usedFallbackSpeed,
      right: right,
      left: left,
      rightPct: rightPct,
      leftPct: 100 - rightPct,
      verdict: verdict,                 // 'left' | 'right' | 'tie' | 'nosun'  (the side to SIT on)
      anySun: anySun,
      sunlitShare: total > 0 ? sunlitLength / total : 0,
      avgRel: anySun ? toDeg(Math.atan2(sumSin, sumCos)) : null,   // exposure-weighted circular mean
      avgAltitude: anySun ? sumAlt / sunlitLength : null
    };
  }

  return {
    EARTH_R: EARTH_R,
    FALLBACK_KMH: FALLBACK_KMH,
    TIE_POINTS: TIE_POINTS,
    toRad: toRad,
    toDeg: toDeg,
    normalize: normalize,
    haversine: haversine,
    bearing: bearing,
    suncalcToCompass: suncalcToCompass,
    detectSuncalcConvention: detectSuncalcConvention,
    makeSunFn: makeSunFn,
    straightLine: straightLine,
    fallbackDuration: fallbackDuration,
    analyzeRoute: analyzeRoute
  };
});
