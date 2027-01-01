'use strict';
/*
 * Minimal QR Code generator (byte mode, error-correction level M, versions 1-10).
 * Written for CanteenLive so student-connect QR codes are generated locally —
 * no external QR service, works fully offline.
 * Exposes: window.CanteenQR = { matrix(text) -> {size, modules[][]}, draw(canvas, text, opts) }
 */
(function () {
  // [totalCodewords, ecPerBlock, [[blockCount, dataPerBlock], ...]] for level M
  var TABLE = [
    null,
    [26, 10, [[1, 16]]],
    [44, 16, [[1, 28]]],
    [70, 26, [[1, 44]]],
    [100, 18, [[2, 32]]],
    [134, 24, [[2, 43]]],
    [172, 16, [[4, 27]]],
    [196, 18, [[4, 31]]],
    [242, 22, [[2, 38], [2, 39]]],
    [292, 22, [[3, 36], [2, 37]]],
    [346, 26, [[4, 43], [1, 44]]]
  ];
  var ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
    [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
  var REMAINDER = [0, 0, 7, 7, 7, 7, 7, 0, 0, 0, 0];

  // GF(256) tables, primitive polynomial 0x11d
  var EXP = new Array(512), LOG = new Array(256);
  (function () {
    var x = 1;
    for (var i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
    for (var j = 255; j < 512; j++) EXP[j] = EXP[j - 255];
  })();
  function gmul(a, b) { return a && b ? EXP[LOG[a] + LOG[b]] : 0; }

  function rsGenerator(deg) {
    var poly = [1];
    for (var i = 0; i < deg; i++) {
      var next = new Array(poly.length + 1).fill(0);
      for (var j = 0; j < poly.length; j++) {
        next[j] ^= gmul(poly[j], EXP[i]);
        next[j + 1] ^= poly[j];
      }
      poly = next;
    }
    return poly; // coefficients, highest degree last
  }
  function rsEncode(data, deg) {
    // Polynomial long division: remainder of data*x^deg / generator
    var genDesc = rsGenerator(deg).slice().reverse(); // descending coefficients
    var msg = data.concat(new Array(deg).fill(0));
    for (var i = 0; i < data.length; i++) {
      var coef = msg[i];
      if (!coef) continue;
      for (var j = 0; j < genDesc.length; j++) msg[i + j] ^= gmul(genDesc[j], coef);
    }
    return msg.slice(-deg);
  }

  function utf8Bytes(str) {
    var out = [];
    var encoded = unescape(encodeURIComponent(str));
    for (var i = 0; i < encoded.length; i++) out.push(encoded.charCodeAt(i));
    return out;
  }

  function dataCodewords(bytes, version) {
    var spec = TABLE[version];
    var totalData = spec[2].reduce(function (s, g) { return s + g[0] * g[1]; }, 0);
    var bits = [];
    function push(val, len) { for (var i = len - 1; i >= 0; i--) bits.push((val >> i) & 1); }
    push(0x4, 4);                              // byte mode
    push(bytes.length, version >= 10 ? 16 : 8); // length
    bytes.forEach(function (b) { push(b, 8); });
    var cap = totalData * 8;
    if (bits.length > cap) return null;
    push(0, Math.min(4, cap - bits.length));    // terminator
    while (bits.length % 8) bits.push(0);
    var pads = [0xec, 0x11], pi = 0;
    while (bits.length < cap) { push(pads[pi++ % 2], 8); }
    var cw = [];
    for (var i = 0; i < bits.length; i += 8) {
      var v = 0;
      for (var j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
      cw.push(v);
    }
    return cw;
  }

  function finalBits(bytes, version) {
    var spec = TABLE[version], ecLen = spec[1];
    var data = dataCodewords(bytes, version);
    if (!data) return null;
    var blocks = [], offset = 0;
    spec[2].forEach(function (g) {
      for (var i = 0; i < g[0]; i++) {
        var block = data.slice(offset, offset + g[1]);
        offset += g[1];
        blocks.push({ data: block, ec: rsEncode(block, ecLen) });
      }
    });
    var out = [];
    var maxData = Math.max.apply(null, blocks.map(function (b) { return b.data.length; }));
    for (var i = 0; i < maxData; i++)
      blocks.forEach(function (b) { if (i < b.data.length) out.push(b.data[i]); });
    for (var j = 0; j < ecLen; j++)
      blocks.forEach(function (b) { out.push(b.ec[j]); });
    var bits = [];
    out.forEach(function (cw) { for (var k = 7; k >= 0; k--) bits.push((cw >> k) & 1); });
    for (var r = 0; r < REMAINDER[version]; r++) bits.push(0);
    return bits;
  }

  function matrix(text) {
    var bytes = utf8Bytes(String(text));
    var version = 0, bits = null;
    for (var v = 1; v <= 10; v++) {
      bits = finalBits(bytes, v);
      if (bits) { version = v; break; }
    }
    if (!version) throw new Error('Text too long for QR code');
    var size = version * 4 + 17;
    var mod = [], reserved = [];
    for (var y = 0; y < size; y++) { mod.push(new Array(size).fill(0)); reserved.push(new Array(size).fill(false)); }
    function set(x, y, val, res) {
      if (x < 0 || y < 0 || x >= size || y >= size) return;
      mod[y][x] = val; if (res) reserved[y][x] = true;
    }
    function finder(cx, cy) {
      for (var dy = -4; dy <= 4; dy++) for (var dx = -4; dx <= 4; dx++) {
        var d = Math.max(Math.abs(dx), Math.abs(dy));
        set(cx + dx, cy + dy, (d !== 2 && d !== 4) ? 1 : 0, true);
      }
    }
    finder(3, 3); finder(size - 4, 3); finder(3, size - 4);
    // timing patterns
    for (var i = 8; i < size - 8; i++) {
      set(i, 6, i % 2 === 0 ? 1 : 0, true);
      set(6, i, i % 2 === 0 ? 1 : 0, true);
    }
    // alignment patterns
    var centers = ALIGN[version];
    centers.forEach(function (cy) {
      centers.forEach(function (cx) {
        if ((cx === 6 && cy === 6) || (cx === 6 && cy === size - 7) || (cx === size - 7 && cy === 6)) return;
        for (var dy = -2; dy <= 2; dy++) for (var dx = -2; dx <= 2; dx++)
          set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1 ? 1 : 0, true);
      });
    });
    // reserve format info areas + dark module
    for (var f = 0; f < 9; f++) { reserved[8][f] = true; reserved[f][8] = true; }
    for (var f2 = 0; f2 < 8; f2++) { reserved[8][size - 1 - f2] = true; reserved[size - 1 - f2][8] = true; }
    set(8, size - 8, 1, true);
    // reserve version info areas
    if (version >= 7) {
      for (var vi = 0; vi < 6; vi++) for (var vj = 0; vj < 3; vj++) {
        reserved[vi][size - 11 + vj] = true;
        reserved[size - 11 + vj][vi] = true;
      }
    }
    // place data bits (zigzag), mask pattern 0: (row + col) % 2 === 0
    var bitIdx = 0, upward = true;
    for (var col = size - 1; col > 0; col -= 2) {
      if (col === 6) col = 5;
      for (var rowStep = 0; rowStep < size; rowStep++) {
        var row = upward ? size - 1 - rowStep : rowStep;
        for (var cOff = 0; cOff < 2; cOff++) {
          var x = col - cOff;
          if (reserved[row][x]) continue;
          var bit = bitIdx < bits.length ? bits[bitIdx++] : 0;
          if ((row + x) % 2 === 0) bit ^= 1;
          mod[row][x] = bit;
        }
      }
      upward = !upward;
    }
    // format information (level M = 00, mask 0)
    var fmtData = 0; // (ecBits << 3) | mask
    var fmt = fmtData << 10, g = 0x537;
    for (var fi = 14; fi >= 10; fi--) if ((fmt >> fi) & 1) fmt ^= g << (fi - 10);
    var formatBits = ((fmtData << 10) | fmt) ^ 0x5412;
    function fmtBit(i) { return (formatBits >> i) & 1; }
    var pos1 = [[0,8],[1,8],[2,8],[3,8],[4,8],[5,8],[7,8],[8,8],[8,7],[8,5],[8,4],[8,3],[8,2],[8,1],[8,0]];
    pos1.forEach(function (p, i) { mod[p[1]][p[0]] = fmtBit(14 - i); });
    for (var k = 0; k < 8; k++) mod[8][size - 8 + k] = fmtBit(7 - k);
    for (var k2 = 0; k2 < 7; k2++) mod[size - 7 + k2][8] = fmtBit(8 + k2);
    mod[size - 8][8] = 1; // dark module
    // version information
    if (version >= 7) {
      var rem = version;
      for (var vb = 0; vb < 12; vb++) rem = (rem << 1) ^ (((rem >> 11) & 1) ? 0x1f25 : 0);
      var vbits = (version << 12) | (rem & 0xfff);
      for (var vi2 = 0; vi2 < 18; vi2++) {
        var bit2 = (vbits >> vi2) & 1;
        mod[Math.floor(vi2 / 3)][size - 11 + (vi2 % 3)] = bit2;
        mod[size - 11 + (vi2 % 3)][Math.floor(vi2 / 3)] = bit2;
      }
    }
    return { size: size, version: version, modules: mod };
  }

  function draw(canvas, text, opts) {
    opts = opts || {};
    var qr = matrix(text);
    var quiet = 4;
    var scale = opts.scale || Math.max(4, Math.floor((opts.pixels || 320) / (qr.size + quiet * 2)));
    var dim = (qr.size + quiet * 2) * scale;
    canvas.width = dim; canvas.height = dim;
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = opts.light || '#ffffff';
    ctx.fillRect(0, 0, dim, dim);
    ctx.fillStyle = opts.dark || '#111111';
    for (var y = 0; y < qr.size; y++)
      for (var x = 0; x < qr.size; x++)
        if (qr.modules[y][x])
          ctx.fillRect((x + quiet) * scale, (y + quiet) * scale, scale, scale);
    return qr;
  }

  window.CanteenQR = { matrix: matrix, draw: draw };
})();
