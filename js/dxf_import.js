/*
 * dxf_import.js — 100% Offline Pure-JS ASCII .DXF Grid & Elevation Importer
 * Extracts orthogonal grid lines, grid bubble labels, exact bay spacings,
 * and level/elevation annotations from AutoCAD R12–R2018 ASCII .DXF files.
 * Handles multi-plan DXF sheets (spatial clustering) so side-by-side plans never merge.
 */
(function (global) {
    'use strict';

    var DxfImport = {};

    function roundN(v, d) {
        var p = Math.pow(10, d === undefined ? 3 : d);
        return Math.round(Number(v) * p) / p;
    }

    function cleanDxfText(raw) {
        var s = String(raw || '');
        // Strip AutoCAD MTEXT formatting & control codes
        s = s.replace(/\\P/gi, ' ')
             .replace(/\\~|\\&nbsp;/gi, ' ')
             .replace(/\\[fFhHwWcCqQtTaApPoOlLkKsS][^;]*;/g, '')
             .replace(/[{}]/g, '')
             .replace(/%%[uUoOcCdDpP]/g, '')
             .replace(/\s+/g, ' ')
             .trim();
        return s;
    }

    function dedupCoords(arr, tol) {
        var sorted = arr.slice().sort(function (a, b) { return a - b; });
        var out = [];
        for (var i = 0; i < sorted.length; i++) {
            if (!isFinite(sorted[i])) continue;
            if (!out.length || Math.abs(sorted[i] - out[out.length - 1]) > tol) {
                out.push(sorted[i]);
            } else {
                // Keep average of clustered positions
                out[out.length - 1] = (out[out.length - 1] + sorted[i]) * 0.5;
            }
        }
        return out;
    }

    // -------------------------------------------------------------------------
    // 1. STREAMING ASCII .DXF PARSER (Fast on 10–30 MB real architectural DXFs)
    // -------------------------------------------------------------------------
    DxfImport.parseDxf = function (dxfText, fileName) {
        var lines = String(dxfText || '').split(/\r?\n/);
        var len = lines.length;
        var acadVer = '';
        var insUnits = 0;

        // Read HEADER hints
        var i = 0;
        while (i < len - 3 && i < 30000) {
            var hc = lines[i].trim(), hv = lines[i + 1].trim();
            if (hc === '0' && hv === 'ENDSEC') break;
            if (hc === '9' && hv === '$ACADVER') acadVer = lines[i + 3].trim();
            if (hc === '9' && hv === '$INSUNITS') insUnits = parseInt(lines[i + 3].trim(), 10) || 0;
            i += 2;
        }

        // Locate ENTITIES section
        var entStart = -1;
        for (var s = 0; s < len - 3; s += 2) {
            if (lines[s].trim() === '0' && lines[s + 1].trim() === 'SECTION' &&
                lines[s + 2].trim() === '2' && lines[s + 3].trim() === 'ENTITIES') {
                entStart = s + 4;
                break;
            }
        }
        if (entStart < 0) {
            throw new Error('Invalid ASCII .DXF file (no ENTITIES section found). If this is a binary DXF or DWG, re-save as ASCII DXF in AutoCAD or DWG TrueView.');
        }

        var layerCounts = Object.create(null);
        var layerLineCounts = Object.create(null);
        var layerTextCounts = Object.create(null);
        var linesOut = [];
        var textsOut = [];

        i = entStart;
        while (i < len - 1) {
            var code = lines[i].trim(), val = lines[i + 1].trim();
            i += 2;
            if (code === '0' && val === 'ENDSEC') break;
            if (code !== '0') continue;
            var et = val;
            var lay = '0', lt = '';

            if (et === 'LINE') {
                var x1 = null, y1 = null, x2 = null, y2 = null;
                while (i < len - 1 && lines[i].trim() !== '0') {
                    var c = lines[i].trim(), v = lines[i + 1].trim(); i += 2;
                    if (c === '8') lay = v;
                    else if (c === '6') lt = v;
                    else if (c === '10') x1 = Number(v);
                    else if (c === '20') y1 = Number(v);
                    else if (c === '11') x2 = Number(v);
                    else if (c === '21') y2 = Number(v);
                }
                layerCounts[lay] = (layerCounts[lay] || 0) + 1;
                layerLineCounts[lay] = (layerLineCounts[lay] || 0) + 1;
                if (x1 !== null && y1 !== null && x2 !== null && y2 !== null) {
                    var dx = x2 - x1, dy = y2 - y1;
                    var dist = Math.sqrt(dx * dx + dy * dy);
                    if (dist > 1e-4) {
                        linesOut.push({ lay: lay, lt: lt, x1: x1, y1: y1, x2: x2, y2: y2, len: dist });
                    }
                }
            } else if (et === 'LWPOLYLINE') {
                var pts = [], curX = null, closed = false;
                while (i < len - 1 && lines[i].trim() !== '0') {
                    var lc = lines[i].trim(), lv = lines[i + 1].trim(); i += 2;
                    if (lc === '8') lay = lv;
                    else if (lc === '6') lt = lv;
                    else if (lc === '70') closed = (parseInt(lv, 10) & 1) === 1;
                    else if (lc === '10') curX = Number(lv);
                    else if (lc === '20' && curX !== null) { pts.push([curX, Number(lv)]); curX = null; }
                }
                layerCounts[lay] = (layerCounts[lay] || 0) + 1;
                if (pts.length >= 2 && /grid|axis|cl|cent/i.test(lay + ' ' + lt)) {
                    for (var pi = 0; pi < pts.length - (closed ? 0 : 1); pi++) {
                        var pa = pts[pi], pb = pts[(pi + 1) % pts.length];
                        var dl = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]);
                        if (dl > 1e-4) {
                            layerLineCounts[lay] = (layerLineCounts[lay] || 0) + 1;
                            linesOut.push({ lay: lay, lt: lt, x1: pa[0], y1: pa[1], x2: pb[0], y2: pb[1], len: dl });
                        }
                    }
                }
            } else if (et === 'TEXT' || et === 'MTEXT') {
                var tx = null, ty = null, tx2 = null, ty2 = null, halign = 0, txt = '', th = 0;
                while (i < len - 1 && lines[i].trim() !== '0') {
                    var tc = lines[i].trim(), tv = lines[i + 1].trim(); i += 2;
                    if (tc === '8') lay = tv;
                    else if (tc === '1' || tc === '3') txt += tv;
                    else if (tc === '10' && tx === null) tx = Number(tv);
                    else if (tc === '20' && ty === null) ty = Number(tv);
                    else if (tc === '11') tx2 = Number(tv);
                    else if (tc === '21') ty2 = Number(tv);
                    else if (tc === '72') halign = parseInt(tv, 10) || 0;
                    else if (tc === '40') th = Number(tv) || 0;
                }
                layerCounts[lay] = (layerCounts[lay] || 0) + 1;
                var cleaned = cleanDxfText(txt);
                if (cleaned) {
                    layerTextCounts[lay] = (layerTextCounts[lay] || 0) + 1;
                    // For centered/aligned TEXT, (11,21) is the visual center
                    var ux = (et === 'TEXT' && halign > 0 && tx2 !== null) ? tx2 : tx;
                    var uy = (et === 'TEXT' && halign > 0 && ty2 !== null) ? ty2 : ty;
                    if (ux !== null && uy !== null) {
                        textsOut.push({ lay: lay, txt: cleaned, x: ux, y: uy, h: th });
                    }
                }
            } else {
                while (i < len - 1 && lines[i].trim() !== '0') {
                    var oc = lines[i].trim(), ov = lines[i + 1].trim(); i += 2;
                    if (oc === '8') lay = ov;
                }
                layerCounts[lay] = (layerCounts[lay] || 0) + 1;
            }
        }

        // Rank probable grid-line and grid-text layers
        var lineLayers = Object.keys(layerLineCounts).sort(function (a, b) {
            var sa = (/^grids?$|^axis$/i.test(a) ? 100 : (/grid|axis/i.test(a) ? 60 : (/^cl$|center/i.test(a) ? 30 : 0)));
            var sb = (/^grids?$|^axis$/i.test(b) ? 100 : (/grid|axis/i.test(b) ? 60 : (/^cl$|center/i.test(b) ? 30 : 0)));
            return sb - sa || layerLineCounts[b] - layerLineCounts[a];
        });
        var textLayers = Object.keys(layerTextCounts).sort(function (a, b) {
            var sa = (/grid.*(text|lbl|bub|name)|axis.*text/i.test(a) ? 100 : (/grid|axis/i.test(a) ? 60 : (/text/i.test(a) ? 20 : 0)));
            var sb = (/grid.*(text|lbl|bub|name)|axis.*text/i.test(b) ? 100 : (/grid|axis/i.test(b) ? 60 : (/text/i.test(b) ? 20 : 0)));
            return sb - sa || layerTextCounts[b] - layerTextCounts[a];
        });

        return {
            fileName: fileName || 'drawing.dxf',
            acadVer: acadVer,
            insUnits: insUnits,
            layerCounts: layerCounts,
            layerLineCounts: layerLineCounts,
            layerTextCounts: layerTextCounts,
            lineLayers: lineLayers,
            textLayers: textLayers,
            lines: linesOut,
            texts: textsOut
        };
    };

    // -------------------------------------------------------------------------
    // 2. UNIT DETECTION, MULTI-PLAN CLUSTERING & LABEL MATCHING
    // -------------------------------------------------------------------------
    function detectScaleToMeters(parsed, gridLines) {
        if (parsed.insUnits === 4) return { unit: 'mm', toM: 0.001 };
        if (parsed.insUnits === 5) return { unit: 'cm', toM: 0.01 };
        if (parsed.insUnits === 6) return { unit: 'm', toM: 1.0 };
        // Infer from grid line lengths
        var lens = gridLines.map(function (l) { return l.len; }).filter(function (v) { return v > 0; }).sort(function (a, b) { return a - b; });
        var med = lens.length ? lens[Math.floor(lens.length * 0.5)] : 1000;
        if (med > 500) return { unit: 'mm', toM: 0.001 };
        if (med > 120) return { unit: 'cm', toM: 0.01 };
        return { unit: 'm', toM: 1.0 };
    }

    function clusterGridPlans(gridLines, scaleToM) {
        var gapTol = 2.5 / scaleToM; // Plans separated by > 2.5 m are distinct plans!
        // Keep only orthogonal lines longer than 1.5 m
        var minLen = 1.5 / scaleToM;
        var ortho = gridLines.filter(function (l) {
            if (l.len < minLen) return false;
            var dx = Math.abs(l.x2 - l.x1), dy = Math.abs(l.y2 - l.y1);
            return dx <= l.len * 0.02 || dy <= l.len * 0.02;
        });
        if (!ortho.length) return [];

        // Union-find by bounding-box proximity (expanded by gapTol)
        var boxes = ortho.map(function (l) {
            return {
                x1: Math.min(l.x1, l.x2), x2: Math.max(l.x1, l.x2),
                y1: Math.min(l.y1, l.y2), y2: Math.max(l.y1, l.y2)
            };
        });
        var n = ortho.length;
        var par = []; for (var k = 0; k < n; k++) par.push(k);
        function find(x) { return par[x] === x ? x : (par[x] = find(par[x])); }
        function join(a, b) { a = find(a); b = find(b); if (a !== b) par[b] = a; }
        for (var i = 0; i < n; i++) {
            var bi = boxes[i];
            for (var j = i + 1; j < n; j++) {
                var bj = boxes[j];
                if (bi.x1 <= bj.x2 + gapTol && bi.x2 + gapTol >= bj.x1 &&
                    bi.y1 <= bj.y2 + gapTol && bi.y2 + gapTol >= bj.y1) {
                    join(i, j);
                }
            }
        }
        var groups = Object.create(null);
        for (var m = 0; m < n; m++) {
            var r = find(m);
            if (!groups[r]) groups[r] = { lines: [], x1: Infinity, x2: -Infinity, y1: Infinity, y2: -Infinity };
            var g = groups[r], bb = boxes[m];
            g.lines.push(ortho[m]);
            if (bb.x1 < g.x1) g.x1 = bb.x1; if (bb.x2 > g.x2) g.x2 = bb.x2;
            if (bb.y1 < g.y1) g.y1 = bb.y1; if (bb.y2 > g.y2) g.y2 = bb.y2;
        }

        // Convert each cluster into candidate X/Y grid coords
        var cTol = 0.08 / scaleToM; // 80 mm merge tolerance
        var plans = [];
        Object.keys(groups).forEach(function (k) {
            var g = groups[k];
            var vx = [], hy = [];
            g.lines.forEach(function (l) {
                if (Math.abs(l.x2 - l.x1) <= l.len * 0.02) vx.push((l.x1 + l.x2) * 0.5);
                else hy.push((l.y1 + l.y2) * 0.5);
            });
            var uX = dedupCoords(vx, cTol);
            var uY = dedupCoords(hy, cTol).sort(function (a, b) { return b - a; }); // top -> bottom = +Z
            if (uX.length >= 2 && uY.length >= 2) {
                plans.push({
                    xCoordsRaw: uX,
                    yCoordsRaw: uY,
                    bbox: { x1: g.x1, x2: g.x2, y1: g.y1, y2: g.y2 },
                    lineCount: g.lines.length,
                    gridCount: uX.length + uY.length
                });
            }
        });
        // Sort left-to-right (so Ground Floor Plan is usually Plan 1), preferring richer 2D plans
        plans.sort(function (a, b) {
            return (Math.abs(b.gridCount - a.gridCount) > 3 ? b.gridCount - a.gridCount : 0) || (a.bbox.x1 - b.bbox.x1);
        });
        return plans;
    }

    function matchGridLabels(plan, labelTexts, scaleToM) {
        var perpTol = 0.9 / scaleToM;   // allow bubble text offset up to 0.9 m perpendicular
        var reachTol = 8.0 / scaleToM;  // search up to 8 m outside gridline extents
        var bb = plan.bbox;

        var nearby = labelTexts.filter(function (t) {
            return t.txt.length >= 1 && t.txt.length <= 5 &&
                   /^[A-Za-z0-9'’\-]+$/.test(t.txt) &&
                   t.x >= bb.x1 - reachTol && t.x <= bb.x2 + reachTol &&
                   t.y >= bb.y1 - reachTol && t.y <= bb.y2 + reachTol;
        });

        // Match X labels (vertical gridlines) — prefer texts ABOVE/BELOW plan box
        var xLabels = plan.xCoordsRaw.map(function (gx, idx) {
            var best = null, bestScore = Infinity;
            nearby.forEach(function (t) {
                var dx = Math.abs(t.x - gx);
                if (dx > perpTol) return;
                var outsideY = (t.y > bb.y2 - 0.5 / scaleToM) || (t.y < bb.y1 + 0.5 / scaleToM);
                if (!outsideY) return;
                var sc = dx + Math.min(Math.abs(t.y - bb.y2), Math.abs(t.y - bb.y1)) * 0.02;
                if (sc < bestScore) { bestScore = sc; best = t.txt; }
            });
            return best || ('X' + (idx + 1));
        });

        // Match Z labels (horizontal gridlines, top -> bottom) — prefer texts LEFT/RIGHT of plan box
        var zLabels = plan.yCoordsRaw.map(function (gy, idx) {
            var best = null, bestScore = Infinity;
            nearby.forEach(function (t) {
                var dy = Math.abs(t.y - gy);
                if (dy > perpTol) return;
                var outsideX = (t.x < bb.x1 + 0.5 / scaleToM) || (t.x > bb.x2 - 0.5 / scaleToM);
                if (!outsideX) return;
                var sc = dy + Math.min(Math.abs(t.x - bb.x1), Math.abs(t.x - bb.x2)) * 0.02;
                if (sc < bestScore) { bestScore = sc; best = t.txt; }
            });
            return best || ('Z' + (idx + 1));
        });

        return { xLabels: xLabels, zLabels: zLabels };
    }

    function extractLevels(texts) {
        var found = [];
        var seen = [];

        function pushLevel(elevM, name, category, reference, isPrimary) {
            if (!isFinite(elevM) || elevM < -30 || elevM > 300) return;
            var rElev = roundN(elevM, 3);
            for (var i = 0; i < seen.length; i++) {
                if (Math.abs(seen[i].elevation - rElev) <= 0.08) {
                    if (isPrimary && !seen[i].checked) {
                        seen[i].checked = true;
                        seen[i].name = name;
                        seen[i].category = category;
                        seen[i].reference = reference;
                    }
                    return;
                }
            }
            var obj = {
                elevation: rElev,
                name: name,
                category: category,
                reference: reference,
                checked: Boolean(isPrimary)
            };
            seen.push(obj);
            found.push(obj);
        }

        texts.forEach(function (t) {
            var s = t.txt;
            if (!s) return;
            // 1. Plan titles (highest priority, auto-checked!)
            var tm = s.match(/([A-Z0-9 ._-]{2,30}?)\s*(?:PLAN|LEVEL|SLAB)?\s*AT\s*EL\.?\s*\(?([+\-])?\)?\s*(\d+(?:\.\d+)?)\s*(?:M\.?|MM)?\s*(?:\.?\s*(T\.?O\.?C\.?|F\.?F\.?L\.?|R\.?O\.?C\.?|S\.?S\.?L\.?))?/i);
            if (tm && /PLAN|FLOOR|ROOF|TERRACE|PLINTH|TIE|TANK|MEZZANINE/i.test(s)) {
                var sign = tm[2] === '-' ? -1 : 1;
                var val = Number(tm[3]) * sign;
                if (Math.abs(val) > 200) val = val / 1000;
                var rawTitle = s.replace(/\s+/g, ' ').trim();
                var ref = /R\.?O\.?C/i.test(s) ? 'ROC' : (/F\.?F\.?L/i.test(s) ? 'FFL' : 'TOC');
                var cat = /PLINTH/i.test(rawTitle) ? 'plinth'
                    : (/TIE/i.test(rawTitle) ? (val < 0 ? 'tie_below' : 'tie_above')
                    : (/ROOF|TERRACE|TANK/i.test(rawTitle) ? 'roof' : 'floor'));
                var label = cat === 'plinth' ? 'Plinth Beam'
                    : (cat === 'roof' ? (/TERRACE/i.test(rawTitle) ? 'Terrace / Roof' : (/TANK/i.test(rawTitle) ? 'Tank Top' : 'Roof Beam'))
                    : ('FLOOR @ ' + (val >= 0 ? '+' : '') + val.toFixed(3) + ' m'));
                pushLevel(val, label, cat, ref, true);
                return;
            }
            // 2. Standalone EL(+)16.250M tags (deduplicated, unchecked by default unless major)
            var em = s.match(/^@?\s*EL\.?\s*\(?([+\-])?\)?\s*(\d+(?:\.\d+)?)\s*(M\.?|MM)?$/i);
            if (em) {
                var sg = em[1] === '-' ? -1 : 1;
                var ev = Number(em[2]) * sg;
                if (em[3] && /^mm$/i.test(em[3])) ev = ev / 1000;
                else if (!em[3] && Math.abs(ev) > 200) ev = ev / 1000;
                pushLevel(ev, 'EL ' + (ev >= 0 ? '+' : '') + ev.toFixed(3) + ' m', 'floor', 'TOC', false);
            }
        });

        found.sort(function (a, b) { return a.elevation - b.elevation; });
        return found;
    }

    DxfImport.detectGeometry = function (parsed, opts) {
        var o = opts || {};
        var defGridLay = parsed.lineLayers.filter(function (l) { return /^grids?$|^axis$/i.test(l); });
        if (!defGridLay.length) defGridLay = parsed.lineLayers.slice(0, 1);
        var defTextLay = parsed.textLayers.filter(function (l) { return /grid.*(text|lbl|bub|name)|axis.*text/i.test(l); });
        if (!defTextLay.length) defTextLay = parsed.textLayers.slice(0, 2);

        var gridLayers = (Array.isArray(o.gridLayers) && o.gridLayers.length) ? o.gridLayers : defGridLay;
        var textLayers = (Array.isArray(o.textLayers) && o.textLayers.length) ? o.textLayers : defTextLay;

        var gSet = Object.create(null); gridLayers.forEach(function (l) { gSet[l] = true; });
        var tSet = Object.create(null); textLayers.forEach(function (l) { tSet[l] = true; });

        var selLines = parsed.lines.filter(function (l) { return gSet[l.lay]; });
        var selTexts = parsed.texts.filter(function (t) { return tSet[t.lay]; });

        var scaleInfo = detectScaleToMeters(parsed, selLines);
        var plans = clusterGridPlans(selLines, scaleInfo.toM);
        var planIdx = (o.planIndex !== undefined && o.planIndex >= 0 && o.planIndex < plans.length) ? o.planIndex : 0;

        // Enhance each plan summary with nearest title text for easy selection in the UI
        var titleCandidates = parsed.texts.filter(function (t) {
            return /PLAN\s+AT|FRAMING\s+PLAN|FLOOR\s+PLAN|TERRACE\s+PLAN|ROOF\s+PLAN|FOUNDATION\s+PLAN/i.test(t.txt);
        });
        var planSummaries = plans.map(function (pl, idx) {
            var bb = pl.bbox;
            var midX = (bb.x1 + bb.x2) * 0.5;
            var padX = 5 / scaleInfo.toM;
            var padY = 12 / scaleInfo.toM;
            var bestTitle = null, bestDist = Infinity;
            titleCandidates.forEach(function (t) {
                if (t.x < bb.x1 - padX || t.x > bb.x2 + padX) return;
                if (t.y < bb.y1 - padY || t.y > bb.y2 + padY * 0.5) return;
                // Prefer titles just below the plan (standard CAD convention)
                var dy = t.y <= bb.y1 ? (bb.y1 - t.y) : (t.y - bb.y2) + 8 / scaleInfo.toM;
                var d = dy + Math.abs(t.x - midX) * 0.35;
                if (d < bestDist) { bestDist = d; bestTitle = t.txt; }
            });
            return {
                index: idx,
                label: bestTitle ? bestTitle.slice(0, 56) : ('Plan ' + (idx + 1) + ' (' + pl.xCoordsRaw.length + '×' + pl.yCoordsRaw.length + ' grids)'),
                xCount: pl.xCoordsRaw.length,
                zCount: pl.yCoordsRaw.length
            };
        });

        var xSpacingsM = [], zSpacingsM = [], xLabels = [], zLabels = [];
        if (plans[planIdx]) {
            var pl = plans[planIdx];
            var matched = matchGridLabels(pl, selTexts, scaleInfo.toM);
            xLabels = matched.xLabels;
            zLabels = matched.zLabels;
            for (var xi = 0; xi < pl.xCoordsRaw.length - 1; xi++) {
                xSpacingsM.push(roundN(Math.abs(pl.xCoordsRaw[xi + 1] - pl.xCoordsRaw[xi]) * scaleInfo.toM, 3));
            }
            for (var zi = 0; zi < pl.yCoordsRaw.length - 1; zi++) {
                zSpacingsM.push(roundN(Math.abs(pl.yCoordsRaw[zi] - pl.yCoordsRaw[zi + 1]) * scaleInfo.toM, 3));
            }
        }

        var levels = extractLevels(parsed.texts);

        return {
            fileName: parsed.fileName,
            detectedUnit: scaleInfo.unit,
            gridLayers: gridLayers,
            textLayers: textLayers,
            planIndex: planIdx,
            plans: planSummaries,
            xLabels: xLabels,
            xSpacingsM: xSpacingsM,
            totalXM: roundN(xSpacingsM.reduce(function (s, v) { return s + v; }, 0), 3),
            zLabels: zLabels,
            zSpacingsM: zSpacingsM,
            totalZM: roundN(zSpacingsM.reduce(function (s, v) { return s + v; }, 0), 3),
            levels: levels
        };
    };

    // Apply user-confirmed DXF grid & level selection into RCC2STD project
    DxfImport.applyToProject = function (project, sel) {
        if (!project || !sel) return;
        // Preserve user settings & units: convert existing project values cleanly to METER instead of overwriting lengthUnit
        if (project.lengthUnit && project.lengthUnit !== 'METER' && typeof InputManager !== 'undefined' && InputManager.switchUnits) {
            InputManager.switchUnits(project, 'METER', project.forceUnit || 'KN');
        } else {
            project.lengthUnit = 'METER';
        }
        if (!project.geometry) project.geometry = {};

        if (sel.applyX && Array.isArray(sel.xSpacingsM) && sel.xSpacingsM.length >= 1) {
            var lx = roundN(sel.xSpacingsM.reduce(function (s, v) { return s + Number(v); }, 0), 3);
            var unifX = sel.xSpacingsM.every(function (v) { return Math.abs(v - sel.xSpacingsM[0]) < 0.01; });
            project.geometry.xMode = unifX ? 'uniform' : 'custom';
            project.geometry.lengthX = lx;
            project.geometry.intervalsX = sel.xSpacingsM.length;
            project.geometry.customSpacingsX = sel.xSpacingsM.join(', ');
            if (Array.isArray(sel.xLabels) && sel.xLabels.length === sel.xSpacingsM.length + 1) {
                project.geometry.customXLabels = sel.xLabels.join(', ');
            }
            project.geometry.additionalXGrids = [];
        }
        if (sel.applyZ && Array.isArray(sel.zSpacingsM) && sel.zSpacingsM.length >= 1) {
            var lz = roundN(sel.zSpacingsM.reduce(function (s, v) { return s + Number(v); }, 0), 3);
            var unifZ = sel.zSpacingsM.every(function (v) { return Math.abs(v - sel.zSpacingsM[0]) < 0.01; });
            project.geometry.zMode = unifZ ? 'uniform' : 'custom';
            project.geometry.lengthZ = lz;
            project.geometry.intervalsZ = sel.zSpacingsM.length;
            project.geometry.customSpacingsZ = sel.zSpacingsM.join(', ');
            if (Array.isArray(sel.zLabels) && sel.zLabels.length === sel.zSpacingsM.length + 1) {
                project.geometry.customZLabels = sel.zLabels.join(', ');
            }
            project.geometry.additionalZGrids = [];
        }
        if (sel.applyLevels && Array.isArray(sel.levels) && sel.levels.length >= 1) {
            var sorted = sel.levels.slice().sort(function (a, b) { return a.elevation - b.elevation; });
            var existingFounding = (project.levels || []).find(function (l) { return l.category === 'founding'; });
            var foundElev = existingFounding && isFinite(Number(existingFounding.elevation)) ? Number(existingFounding.elevation) : roundN(sorted[0].elevation - 1.5, 3);
            var newLevels = [{
                id: 'lv_founding',
                name: 'Founding Level',
                category: 'founding',
                elevation: foundElev,
                reference: 'As specified',
                mandatory: true,
                enabled: true,
                hasBeams: false,
                hasSlab: false
            }];
            sorted.forEach(function (lv, idx) {
                var cat = lv.category || (idx === sorted.length - 1 ? 'roof' : 'floor');
                newLevels.push({
                    id: 'lv_dxf_' + (idx + 1),
                    name: lv.name || ('Level ' + (idx + 1)),
                    category: cat,
                    elevation: roundN(lv.elevation, 3),
                    reference: lv.reference || (cat === 'roof' ? 'ROC' : 'TOC'),
                    mandatory: true,
                    enabled: true,
                    hasBeams: true,
                    hasSlab: (cat === 'plinth' || cat === 'tie_below' || cat === 'tie_above') ? false : true
                });
            });
            project.levels = newLevels;
        }
        if (typeof global.InputManager !== 'undefined' && global.InputManager.normalizeProject) {
            global.InputManager.normalizeProject(project);
        }
    };

    global.DxfImport = DxfImport;
})(typeof window !== 'undefined' ? window : globalThis);
