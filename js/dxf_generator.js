/*
 * dxf_generator.js — Offline Pure-JS AutoCAD ASCII .DXF (R12 / AC1009) & Plan SVG Generator
 * Exports true 1:1 floor/roof framing plans with Grids, Grid Bubbles, Grid Spacings,
 * Columns (true size + BETA), Main/Additional Beams, Secondary Beams, Beam Spacings,
 * Slab tags, and Title Blocks. Zero external dependencies — opens natively in AutoCAD
 * (where File -> Save As converts losslessly to .DWG).
 */
(function (global) {
    'use strict';

    var DxfGenerator = {};

    function escXml(s) {
        return String(s === null || s === undefined ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function fmtN(v, d) {
        var n = Number(v);
        if (!isFinite(n)) return '0';
        var p = Math.pow(10, d === undefined ? 1 : d);
        return String(Math.round(n * p) / p);
    }

    function uniqSorted(arr, tol) {
        var out = [];
        arr.slice().sort(function (a, b) { return a - b; }).forEach(function (v) {
            if (!isFinite(v)) return;
            if (out.length === 0 || Math.abs(v - out[out.length - 1]) > tol) out.push(v);
        });
        return out;
    }

    // Collect all drawable framing levels (active beam levels + raised zones)
    DxfGenerator.getDrawableLevels = function (project, grid, model) {
        var out = [];
        var lu = (project && project.lengthUnit) || 'METER';
        var toM = (lu === 'MILLIMETER') ? 0.001 : 1.0;
        var seenElevM = [];

        (grid && grid.activeLevels ? grid.activeLevels : []).forEach(function (lv) {
            if (!lv || !lv.hasBeams) return;
            var eM = Number(lv.elevation) * toM;
            out.push({
                id: lv.id,
                name: lv.name,
                category: lv.category || 'floor',
                elevM: eM,
                isRaised: false,
                hasSlab: Boolean(lv.hasSlab && lv.category !== 'plinth' && lv.category !== 'tie_below' && lv.category !== 'tie_above')
            });
            seenElevM.push(eM);
        });

        // Also include raised zones whose elevation differs from main levels
        var opt = (project && project.options) || {};
        (opt.raisedZones || []).forEach(function (rz, idx) {
            if (!rz || rz.elevation === null || rz.elevation === '' || !isFinite(Number(rz.elevation))) return;
            var eM = Number(rz.elevation) * toM;
            if (seenElevM.some(function (ey) { return Math.abs(ey - eM) < 0.02; })) return;
            out.push({
                id: 'rz:' + (rz.id || idx),
                name: (rz.name && String(rz.name).trim()) ? String(rz.name).trim() : ('Raised Zone ' + (idx + 1)),
                category: 'raised',
                elevM: eM,
                isRaised: true,
                hasSlab: Boolean(rz.hasSlab)
            });
            seenElevM.push(eM);
        });

        out.sort(function (a, b) { return a.elevM - b.elevM; });
        return out;
    };

    // Build normalized plan data in MILLIMETERS (or METERS if opts.unit === 'm')
    DxfGenerator.buildLevelPlan = function (project, grid, model, levelMeta, opts) {
        var o = opts || {};
        var unit = (o.unit === 'm') ? 'm' : 'mm';
        var toM = (project.lengthUnit === 'MILLIMETER') ? 0.001 : 1.0;
        var scale = (unit === 'mm') ? 1000.0 : 1.0; // m -> drawing unit
        var mToDraw = scale;
        var mmToDraw = (unit === 'mm') ? 1.0 : 0.001;
        var tolM = 0.02;
        var eM = levelMeta.elevM;

        // X and Z grids (main + additional)
        var xGrids = (grid.xCoords || []).map(function (c, i) {
            return { pos: c * toM * mToDraw, label: grid.xLabels[i] || ('X' + (i + 1)), isAdd: false };
        });
        (grid.addXGrids || []).forEach(function (ag) {
            xGrids.push({ pos: ag.coord * toM * mToDraw, label: ag.label, isAdd: true });
        });
        xGrids.sort(function (a, b) { return a.pos - b.pos; });

        var zGrids = (grid.zCoords || []).map(function (c, i) {
            return { pos: c * toM * mToDraw, label: grid.zLabels[i] || ('Z' + (i + 1)), isAdd: false };
        });
        (grid.addZGrids || []).forEach(function (ag) {
            zGrids.push({ pos: ag.coord * toM * mToDraw, label: ag.label, isAdd: true });
        });
        zGrids.sort(function (a, b) { return a.pos - b.pos; });

        var minX = xGrids.length ? xGrids[0].pos : 0;
        var maxX = xGrids.length ? xGrids[xGrids.length - 1].pos : (10 * scale);
        var minZ = zGrids.length ? zGrids[0].pos : 0;
        var maxZ = zGrids.length ? zGrids[zGrids.length - 1].pos : (10 * scale);

        // Columns touching this level elevation (deduplicated by X,Z)
        var colMap = Object.create(null);
        var cols = [];
        (model.members || []).forEach(function (m) {
            if (!m || m.kind !== 'column') return;
            var a = model.nodeById[m.n1], b = model.nodeById[m.n2];
            if (!a || !b) return;
            var y1 = Math.min(a.y, b.y) * toM, y2 = Math.max(a.y, b.y) * toM;
            if (eM < y1 - tolM || eM > y2 + tolM) return;
            var xm = ((a.x + b.x) * 0.5) * toM;
            var zm = ((a.z + b.z) * 0.5) * toM;
            var k = fmtN(xm, 3) + '|' + fmtN(zm, 3);
            if (colMap[k]) return;
            colMap[k] = true;
            var dxMm = Number(m.dimXMm) || Number(project.column && project.column.dimX) || 400;
            var dzMm = Number(m.dimZMm) || Number(project.column && project.column.dimZ) || 400;
            var cShape = (m.shape === 'circular') ? 'circular' : 'rectangular';
            var cDiaMm = (cShape === 'circular') ? (Number(m.diaMm || dxMm) || 400) : 0;
            cols.push({
                id: m.id,
                x: xm * mToDraw,
                z: zm * mToDraw,
                shape: cShape,
                diaMm: cDiaMm,
                dimXMm: cShape === 'circular' ? cDiaMm : dxMm,
                dimZMm: cShape === 'circular' ? cDiaMm : dzMm,
                wDraw: (cShape === 'circular' ? cDiaMm : dxMm) * mmToDraw,
                dDraw: (cShape === 'circular' ? cDiaMm : dzMm) * mmToDraw,
                beta: Number(m.beta) || 0,
                label: (m.gridInfo ? m.gridInfo : ('C' + m.id))
            });
            if (xm * mToDraw < minX) minX = xm * mToDraw;
            if (xm * mToDraw > maxX) maxX = xm * mToDraw;
            if (zm * mToDraw < minZ) minZ = zm * mToDraw;
            if (zm * mToDraw > maxZ) maxZ = zm * mToDraw;
        });

        // Beams at this level elevation
        var mainBeams = [];
        var secBeams = [];
        (model.members || []).forEach(function (m) {
            if (!m || m.kind === 'column') return;
            var a = model.nodeById[m.n1], b = model.nodeById[m.n2];
            if (!a || !b) return;
            if (Math.abs(a.y * toM - eM) > tolM || Math.abs(b.y * toM - eM) > tolM) return;
            var wMm = Number(m.widthMm) || (m.kind === 'secondary_beam' ? 230 : 300);
            var dMm = Number(m.depthMm) || (m.kind === 'secondary_beam' ? 400 : 500);
            var item = {
                id: m.id,
                kind: m.kind,
                x1: a.x * toM * mToDraw,
                z1: a.z * toM * mToDraw,
                x2: b.x * toM * mToDraw,
                z2: b.z * toM * mToDraw,
                widthMm: wMm,
                depthMm: dMm,
                wDraw: wMm * mmToDraw,
                isHoriz: Math.abs(a.z - b.z) < 0.01,
                isVert: Math.abs(a.x - b.x) < 0.01
            };
            if (m.kind === 'secondary_beam') secBeams.push(item);
            else mainBeams.push(item);
        });

        // Deduplicate collinear touching beam labels by merging contiguous segments of identical size
        function mergeLinesForLabels(list) {
            var groups = [];
            list.forEach(function (b) {
                if (!b.isHoriz && !b.isVert) { groups.push({ b: b, x1: b.x1, z1: b.z1, x2: b.x2, z2: b.z2, widthMm: b.widthMm, depthMm: b.depthMm, isHoriz: false, isVert: false }); return; }
                var fixed = b.isHoriz ? b.z1 : b.x1;
                var lo = b.isHoriz ? Math.min(b.x1, b.x2) : Math.min(b.z1, b.z2);
                var hi = b.isHoriz ? Math.max(b.x1, b.x2) : Math.max(b.z1, b.z2);
                var grp = groups.find(function (g) {
                    return g.isHoriz === b.isHoriz && g.isVert === b.isVert &&
                           Math.abs(g.fixed - fixed) < 0.02 * scale &&
                           g.widthMm === b.widthMm && g.depthMm === b.depthMm &&
                           Math.max(g.lo, lo) <= Math.min(g.hi, hi) + 0.05 * scale;
                });
                if (grp) {
                    grp.lo = Math.min(grp.lo, lo);
                    grp.hi = Math.max(grp.hi, hi);
                } else {
                    groups.push({ isHoriz: b.isHoriz, isVert: b.isVert, fixed: fixed, lo: lo, hi: hi, widthMm: b.widthMm, depthMm: b.depthMm });
                }
            });
            return groups.map(function (g) {
                if (g.isHoriz) return { x1: g.lo, z1: g.fixed, x2: g.hi, z2: g.fixed, widthMm: g.widthMm, depthMm: g.depthMm, isHoriz: true, isVert: false };
                if (g.isVert) return { x1: g.fixed, z1: g.lo, x2: g.fixed, z2: g.hi, widthMm: g.widthMm, depthMm: g.depthMm, isHoriz: false, isVert: true };
                return g.b;
            });
        }

        var mainLabelBeams = mergeLinesForLabels(mainBeams);
        var secLabelBeams = mergeLinesForLabels(secBeams);

        // Compute secondary beam spacing dimension chains inside each main grid bay
        var secSpacings = [];
        var mainXs = uniqSorted(xGrids.filter(function (g) { return !g.isAdd; }).map(function (g) { return g.pos; }), 0.02 * scale);
        var mainZs = uniqSorted(zGrids.filter(function (g) { return !g.isAdd; }).map(function (g) { return g.pos; }), 0.02 * scale);
        for (var ix = 0; ix < mainXs.length - 1; ix++) {
            for (var iz = 0; iz < mainZs.length - 1; iz++) {
                var bx1 = mainXs[ix], bx2 = mainXs[ix + 1];
                var bz1 = mainZs[iz], bz2 = mainZs[iz + 1];
                // X-running secondary beams inside bay (positioned by Z)
                var zStations = [];
                var xStations = [];
                secBeams.forEach(function (sb) {
                    var mx = (sb.x1 + sb.x2) * 0.5, mz = (sb.z1 + sb.z2) * 0.5;
                    if (mx > bx1 + 0.02 * scale && mx < bx2 - 0.02 * scale && mz > bz1 + 0.02 * scale && mz < bz2 - 0.02 * scale) {
                        if (sb.isHoriz) zStations.push(mz);
                        else if (sb.isVert) xStations.push(mx);
                    }
                });
                var uZ = uniqSorted(zStations, 0.05 * scale);
                if (uZ.length > 0) {
                    var ptsZ = [bz1].concat(uZ, [bz2]);
                    var dimX = bx1 + (bx2 - bx1) * 0.25;
                    for (var zi = 0; zi < ptsZ.length - 1; zi++) {
                        secSpacings.push({ dir: 'Z', x1: dimX, z1: ptsZ[zi], x2: dimX, z2: ptsZ[zi + 1], val: Math.abs(ptsZ[zi + 1] - ptsZ[zi]) });
                    }
                }
                var uX = uniqSorted(xStations, 0.05 * scale);
                if (uX.length > 0) {
                    var ptsX = [bx1].concat(uX, [bx2]);
                    var dimZ = bz1 + (bz2 - bz1) * 0.25;
                    for (var xi = 0; xi < ptsX.length - 1; xi++) {
                        secSpacings.push({ dir: 'X', x1: ptsX[xi], z1: dimZ, x2: ptsX[xi + 1], z2: dimZ, val: Math.abs(ptsX[xi + 1] - ptsX[xi]) });
                    }
                }
            }
        }

        // Slabs at this level (deduplicated per bay/panel)
        var slabs = [];
        var slabSeen = Object.create(null);
        (model.plates || []).forEach(function (pl) {
            if (!pl || !Array.isArray(pl.nodes) || pl.nodes.length !== 4) return;
            var pts = pl.nodes.map(function (nid) { return model.nodeById[nid]; });
            if (pts.some(function (pt) { return !pt; })) return;
            var avgY = ((pts[0].y + pts[1].y + pts[2].y + pts[3].y) * 0.25) * toM;
            if (Math.abs(avgY - eM) > tolM) return;
            var key = pl.bayId || String(pl.id);
            var xs = pts.map(function (pt) { return pt.x * toM * mToDraw; });
            var zs = pts.map(function (pt) { return pt.z * toM * mToDraw; });
            var sx1 = Math.min.apply(null, xs), sx2 = Math.max.apply(null, xs);
            var sz1 = Math.min.apply(null, zs), sz2 = Math.max.apply(null, zs);
            if (!slabSeen[key]) {
                slabSeen[key] = { x1: sx1, x2: sx2, z1: sz1, z2: sz2, thkMm: pl.thicknessMm || 150, bayId: pl.bayId || '' };
            } else {
                var sObj = slabSeen[key];
                sObj.x1 = Math.min(sObj.x1, sx1); sObj.x2 = Math.max(sObj.x2, sx2);
                sObj.z1 = Math.min(sObj.z1, sz1); sObj.z2 = Math.max(sObj.z2, sz2);
            }
        });
        Object.keys(slabSeen).forEach(function (k) { slabs.push(slabSeen[k]); });

        return {
            projectName: project.projectName || 'RCC2STD Project',
            levelName: levelMeta.name,
            elevM: eM,
            unit: unit,
            scale: scale,
            minX: minX, maxX: maxX, minZ: minZ, maxZ: maxZ,
            xGrids: xGrids, zGrids: zGrids,
            cols: cols,
            mainBeams: mainBeams,
            secBeams: secBeams,
            mainLabelBeams: mainLabelBeams,
            secLabelBeams: secLabelBeams,
            secSpacings: secSpacings,
            slabs: slabs
        };
    };

    // Helper: rotated corner points of a column centered at (cx, cy) in AutoCAD XY
    function columnRectCorners(col, toPlanY) {
        var cx = col.x, cy = toPlanY(col.z);
        var hw = col.wDraw * 0.5, hh = col.dDraw * 0.5;
        var ang = (col.beta || 0) * Math.PI / 180.0;
        var ca = Math.cos(ang), sa = Math.sin(ang);
        return [
            [-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]
        ].map(function (pt) {
            return { x: cx + pt[0] * ca - pt[1] * sa, y: cy + pt[0] * sa + pt[1] * ca };
        });
    }

    // Generate AutoCAD R12 (AC1009) ASCII DXF for 1 or multiple levels laid out side-by-side
    DxfGenerator.generateDxf = function (plans, opts) {
        var o = opts || {};
        var list = Array.isArray(plans) ? plans : [plans];
        if (list.length === 0) return '';
        var unit = list[0].unit || 'mm';
        var s = (unit === 'mm') ? 1000.0 : 1.0;
        var dimDec = (unit === 'mm') ? 0 : 2;
        var showBeamLabels = (o.showBeamLabels !== false);
        var showSecSpacing = (o.showSecSpacing !== false);
        var showSlabs = (o.showSlabs !== false);
        var showColLabels = (o.showColLabels !== false);

        var padGrid = 1.6 * s;
        var bubbleR = 0.42 * s;
        var dimOff1 = 1.1 * s;   // grid spacing chain
        var dimOff2 = 2.0 * s;   // overall dimension line
        var txtH = 0.24 * s;
        var txtSm = 0.19 * s;
        var txtTitle = 0.42 * s;
        var tickLen = 0.14 * s;

        var ents = [];
        function addLine(layer, x1, y1, x2, y2, ltype) {
            ents.push('0\nLINE\n8\n' + layer + (ltype ? ('\n6\n' + ltype) : '') +
                '\n10\n' + fmtN(x1, 2) + '\n20\n' + fmtN(y1, 2) + '\n30\n0' +
                '\n11\n' + fmtN(x2, 2) + '\n21\n' + fmtN(y2, 2) + '\n31\n0');
        }
        function addCircle(layer, cx, cy, r) {
            ents.push('0\nCIRCLE\n8\n' + layer +
                '\n10\n' + fmtN(cx, 2) + '\n20\n' + fmtN(cy, 2) + '\n30\n0\n40\n' + fmtN(r, 2));
        }
        function addText(layer, x, y, h, str, rot, center) {
            var clean = String(str || '').replace(/\r?\n/g, ' ').replace(/×/g, 'x');
            ents.push('0\nTEXT\n8\n' + layer +
                '\n10\n' + fmtN(x, 2) + '\n20\n' + fmtN(y, 2) + '\n30\n0' +
                '\n40\n' + fmtN(h, 2) + '\n1\n' + clean +
                (rot ? ('\n50\n' + fmtN(rot, 1)) : '') +
                (center ? ('\n72\n1\n73\n2\n11\n' + fmtN(x, 2) + '\n21\n' + fmtN(y, 2) + '\n31\n0') : ''));
        }
        function addDimTick(x, y) {
            addLine('DIMENSIONS', x - tickLen, y - tickLen, x + tickLen, y + tickLen);
        }
        function addBeamDouble(layer, b, ox, toPlanY) {
            var x1 = b.x1 + ox, y1 = toPlanY(b.z1);
            var x2 = b.x2 + ox, y2 = toPlanY(b.z2);
            var dx = x2 - x1, dy = y2 - y1;
            var len = Math.sqrt(dx * dx + dy * dy);
            if (len < 1e-4) return;
            var nx = (-dy / len) * (b.wDraw * 0.5);
            var ny = (dx / len) * (b.wDraw * 0.5);
            addLine(layer, x1 + nx, y1 + ny, x2 + nx, y2 + ny);
            addLine(layer, x1 - nx, y1 - ny, x2 - nx, y2 - ny);
            addLine(layer, x1, y1, x2, y2, 'DASHED');
        }

        var extMinX = Infinity, extMaxX = -Infinity, extMinY = Infinity, extMaxY = -Infinity;
        function track(x, y) {
            if (x < extMinX) extMinX = x; if (x > extMaxX) extMaxX = x;
            if (y < extMinY) extMinY = y; if (y > extMaxY) extMaxY = y;
        }

        var curOffsetX = 0;
        list.forEach(function (pl) {
            var spanX = Math.max(2 * s, pl.maxX - pl.minX);
            var ox = curOffsetX - pl.minX;
            var toPlanY = function (z) { return pl.maxZ - z; }; // Z1 at TOP, +Z downward
            var topY = toPlanY(pl.minZ);
            var botY = toPlanY(pl.maxZ);
            var leftX = pl.minX + ox;
            var rightX = pl.maxX + ox;

            // 1. Grids + Bubbles (X & Z)
            pl.xGrids.forEach(function (g) {
                var gx = g.pos + ox;
                addLine('GRID', gx, botY - padGrid, gx, topY + padGrid, 'DASHDOT');
                addCircle('GRID_BUBBLE', gx, topY + padGrid + bubbleR, bubbleR);
                addText('GRID_BUBBLE', gx, topY + padGrid + bubbleR, txtH, g.label, 0, true);
                addCircle('GRID_BUBBLE', gx, botY - padGrid - bubbleR, bubbleR);
                addText('GRID_BUBBLE', gx, botY - padGrid - bubbleR, txtH, g.label, 0, true);
                track(gx - bubbleR, botY - padGrid - bubbleR * 2);
                track(gx + bubbleR, topY + padGrid + bubbleR * 2);
            });
            pl.zGrids.forEach(function (g) {
                var gy = toPlanY(g.pos);
                addLine('GRID', leftX - padGrid, gy, rightX + padGrid, gy, 'DASHDOT');
                addCircle('GRID_BUBBLE', leftX - padGrid - bubbleR, gy, bubbleR);
                addText('GRID_BUBBLE', leftX - padGrid - bubbleR, gy, txtH, g.label, 0, true);
                addCircle('GRID_BUBBLE', rightX + padGrid + bubbleR, gy, bubbleR);
                addText('GRID_BUBBLE', rightX + padGrid + bubbleR, gy, txtH, g.label, 0, true);
                track(leftX - padGrid - bubbleR * 2, gy - bubbleR);
                track(rightX + padGrid + bubbleR * 2, gy + bubbleR);
            });

            // 2. Grid Spacing Dimension Chains + Overall Dimensions
            if (pl.xGrids.length >= 2) {
                var dY1 = topY + padGrid - 0.55 * s;
                addLine('DIMENSIONS', leftX, dY1, rightX, dY1);
                for (var xi = 0; xi < pl.xGrids.length; xi++) {
                    var px = pl.xGrids[xi].pos + ox;
                    addDimTick(px, dY1);
                    if (xi < pl.xGrids.length - 1) {
                        var px2 = pl.xGrids[xi + 1].pos + ox;
                        var spX = Math.abs(px2 - px);
                        if (spX > 0.05 * s) addText('DIMENSIONS', (px + px2) * 0.5, dY1 + 0.22 * s, txtSm, fmtN(spX, dimDec), 0, true);
                    }
                }
                var dY2 = topY + padGrid + bubbleR * 2.55;
                addLine('DIMENSIONS', leftX, dY2, rightX, dY2);
                addLine('DIMENSIONS', leftX, dY1, leftX, dY2 + 0.15 * s);
                addLine('DIMENSIONS', rightX, dY1, rightX, dY2 + 0.15 * s);
                addDimTick(leftX, dY2); addDimTick(rightX, dY2);
                addText('DIMENSIONS', (leftX + rightX) * 0.5, dY2 + 0.24 * s, txtH, fmtN(Math.abs(rightX - leftX), dimDec), 0, true);
                track(leftX, dY2 + 0.5 * s);
            }
            if (pl.zGrids.length >= 2) {
                var dX1 = leftX - padGrid + 0.55 * s;
                addLine('DIMENSIONS', dX1, botY, dX1, topY);
                for (var zi = 0; zi < pl.zGrids.length; zi++) {
                    var py = toPlanY(pl.zGrids[zi].pos);
                    addDimTick(dX1, py);
                    if (zi < pl.zGrids.length - 1) {
                        var py2 = toPlanY(pl.zGrids[zi + 1].pos);
                        var spZ = Math.abs(py - py2);
                        if (spZ > 0.05 * s) addText('DIMENSIONS', dX1 - 0.25 * s, (py + py2) * 0.5, txtSm, fmtN(spZ, dimDec), 90, true);
                    }
                }
                var dX2 = leftX - padGrid - bubbleR * 2.65;
                addLine('DIMENSIONS', dX2, botY, dX2, topY);
                addLine('DIMENSIONS', dX1, topY, dX2 - 0.15 * s, topY);
                addLine('DIMENSIONS', dX1, botY, dX2 - 0.15 * s, botY);
                addDimTick(dX2, botY); addDimTick(dX2, topY);
                addText('DIMENSIONS', dX2 - 0.28 * s, (botY + topY) * 0.5, txtH, fmtN(Math.abs(topY - botY), dimDec), 90, true);
                track(dX2 - 0.5 * s, botY);
            }

            // 3. Slab Outlines & Thickness Tags
            if (showSlabs) {
                pl.slabs.forEach(function (sl) {
                    var sx1 = sl.x1 + ox, sx2 = sl.x2 + ox;
                    var sy1 = toPlanY(sl.z2), sy2 = toPlanY(sl.z1);
                    var inset = 0.08 * s;
                    if (sx2 - sx1 > inset * 3 && sy2 - sy1 > inset * 3) {
                        addLine('SLABS', sx1 + inset, sy1 + inset, sx2 - inset, sy1 + inset);
                        addLine('SLABS', sx2 - inset, sy1 + inset, sx2 - inset, sy2 - inset);
                        addLine('SLABS', sx2 - inset, sy2 - inset, sx1 + inset, sy2 - inset);
                        addLine('SLABS', sx1 + inset, sy2 - inset, sx1 + inset, sy1 + inset);
                        addText('SLABS', (sx1 + sx2) * 0.5, (sy1 + sy2) * 0.5, txtSm, 'S ' + Math.round(sl.thkMm) + 'mm', 0, true);
                    }
                });
            }

            // 4. Main & Secondary Beams (true double-line width + centerlines)
            pl.mainBeams.forEach(function (b) { addBeamDouble('MAIN_BEAMS', b, ox, toPlanY); });
            pl.secBeams.forEach(function (b) { addBeamDouble('SEC_BEAMS', b, ox, toPlanY); });

            // Beam size labels (merged contiguous spans)
            if (showBeamLabels) {
                pl.mainLabelBeams.forEach(function (b) {
                    var mx = ((b.x1 + b.x2) * 0.5) + ox;
                    var my = toPlanY((b.z1 + b.z2) * 0.5);
                    var off = (b.widthMm * (unit === 'mm' ? 1 : 0.001)) * 0.5 + 0.16 * s;
                    addText('MAIN_BEAMS', b.isVert ? (mx - off) : mx, b.isVert ? my : (my + off), txtSm * 0.9, 'B ' + b.widthMm + 'x' + b.depthMm, b.isVert ? 90 : 0, true);
                });
                pl.secLabelBeams.forEach(function (b) {
                    var mx = ((b.x1 + b.x2) * 0.5) + ox;
                    var my = toPlanY((b.z1 + b.z2) * 0.5);
                    var off = (b.widthMm * (unit === 'mm' ? 1 : 0.001)) * 0.5 + 0.15 * s;
                    addText('SEC_BEAMS', b.isVert ? (mx - off) : mx, b.isVert ? my : (my + off), txtSm * 0.85, 'SB ' + b.widthMm + 'x' + b.depthMm, b.isVert ? 90 : 0, true);
                });
            }

            // 5. Secondary Beam Spacing Dimension Strings inside bays
            if (showSecSpacing) {
                pl.secSpacings.forEach(function (sp) {
                    var x1 = sp.x1 + ox, y1 = toPlanY(sp.z1);
                    var x2 = sp.x2 + ox, y2 = toPlanY(sp.z2);
                    addLine('DIMENSIONS', x1, y1, x2, y2);
                    addDimTick(x1, y1); addDimTick(x2, y2);
                    if (sp.dir === 'Z') {
                        addText('DIMENSIONS', x1 - 0.2 * s, (y1 + y2) * 0.5, txtSm * 0.85, fmtN(sp.val, dimDec), 90, true);
                    } else {
                        addText('DIMENSIONS', (x1 + x2) * 0.5, y1 + 0.2 * s, txtSm * 0.85, fmtN(sp.val, dimDec), 0, true);
                    }
                });
            }

            // 6. Columns (true size + BETA + X hatch + label; circular uses CIRCLE)
            pl.cols.forEach(function (c) {
                if (c.shape === 'circular') {
                    var cr = c.wDraw * 0.5;
                    var ccx = c.x + ox, ccy = toPlanY(c.z);
                    addCircle('COLUMNS', ccx, ccy, cr);
                    addLine('COLUMNS', ccx - cr, ccy, ccx + cr, ccy);
                    addLine('COLUMNS', ccx, ccy - cr, ccx, ccy + cr);
                    if (showColLabels) {
                        addText('COLUMNS', ccx + cr + 0.16 * s, ccy + cr + 0.16 * s, txtSm * 0.82, 'DIA ' + Math.round(c.diaMm), 0, false);
                    }
                } else {
                    var pts = columnRectCorners({ x: c.x + ox, z: c.z, wDraw: c.wDraw, dDraw: c.dDraw, beta: c.beta }, toPlanY);
                    for (var ci = 0; ci < 4; ci++) {
                        var p1 = pts[ci], p2 = pts[(ci + 1) % 4];
                        addLine('COLUMNS', p1.x, p1.y, p2.x, p2.y);
                    }
                    // Cross-hatch inside column
                    addLine('COLUMNS', pts[0].x, pts[0].y, pts[2].x, pts[2].y);
                    addLine('COLUMNS', pts[1].x, pts[1].y, pts[3].x, pts[3].y);
                    if (showColLabels) {
                        addText('COLUMNS', c.x + ox + c.wDraw * 0.5 + 0.16 * s, toPlanY(c.z) + c.dDraw * 0.5 + 0.16 * s, txtSm * 0.82, c.dimXMm + 'x' + c.dimZMm, 0, false);
                    }
                }
            });

            // 7. Sheet Title Block below plan
            var tY = botY - padGrid - bubbleR * 3.1;
            var titleTxt = pl.levelName.toUpperCase() + ' - FRAMING PLAN  (TOC = ' + (pl.elevM >= 0 ? '+' : '') + pl.elevM.toFixed(3) + ' m)';
            addText('TEXT_TITLE', (leftX + rightX) * 0.5, tY, txtTitle, titleTxt, 0, true);
            addText('TEXT_TITLE', (leftX + rightX) * 0.5, tY - 0.55 * s, txtSm, pl.projectName + '  |  UNITS: ' + unit.toUpperCase() + '  |  SCALE 1:1  |  B=MAIN BEAM  SB=SEC. BEAM  S=SLAB  (SAVE AS .DWG IN AUTOCAD)', 0, true);
            track(rightX + padGrid + bubbleR * 2, tY - 1.0 * s);

            curOffsetX += spanX + padGrid * 2 + bubbleR * 4 + 4.0 * s;
        });

        // Assemble valid R12 (AC1009) DXF document
        var dxf = [
            '0', 'SECTION', '2', 'HEADER',
            '9', '$ACADVER', '1', 'AC1009',
            '9', '$EXTMIN', '10', fmtN(extMinX, 2), '20', fmtN(extMinY, 2), '30', '0',
            '9', '$EXTMAX', '10', fmtN(extMaxX, 2), '20', fmtN(extMaxY, 2), '30', '0',
            '0', 'ENDSEC',
            '0', 'SECTION', '2', 'TABLES',
            '0', 'TABLE', '2', 'LTYPE', '70', '3',
            '0', 'LTYPE', '2', 'CONTINUOUS', '70', '0', '3', 'Solid line', '72', '65', '73', '0', '40', '0.0',
            '0', 'LTYPE', '2', 'DASHED', '70', '0', '3', '__ __ __', '72', '65', '73', '2', '40', fmtN(0.5 * s, 2), '49', fmtN(0.32 * s, 2), '49', fmtN(-0.18 * s, 2),
            '0', 'LTYPE', '2', 'DASHDOT', '70', '0', '3', '__ . __ .', '72', '65', '73', '4', '40', fmtN(0.9 * s, 2), '49', fmtN(0.5 * s, 2), '49', fmtN(-0.15 * s, 2), '49', fmtN(0.05 * s, 2), '49', fmtN(-0.2 * s, 2),
            '0', 'ENDTAB',
            '0', 'TABLE', '2', 'LAYER', '70', '8',
            '0', 'LAYER', '2', 'GRID', '70', '0', '62', '8', '6', 'DASHDOT',
            '0', 'LAYER', '2', 'GRID_BUBBLE', '70', '0', '62', '5', '6', 'CONTINUOUS',
            '0', 'LAYER', '2', 'COLUMNS', '70', '0', '62', '4', '6', 'CONTINUOUS',
            '0', 'LAYER', '2', 'MAIN_BEAMS', '70', '0', '62', '3', '6', 'CONTINUOUS',
            '0', 'LAYER', '2', 'SEC_BEAMS', '70', '0', '62', '30', '6', 'CONTINUOUS',
            '0', 'LAYER', '2', 'SLABS', '70', '0', '62', '9', '6', 'CONTINUOUS',
            '0', 'LAYER', '2', 'DIMENSIONS', '70', '0', '62', '1', '6', 'CONTINUOUS',
            '0', 'LAYER', '2', 'TEXT_TITLE', '70', '0', '62', '7', '6', 'CONTINUOUS',
            '0', 'ENDTAB',
            '0', 'TABLE', '2', 'STYLE', '70', '1',
            '0', 'STYLE', '2', 'STANDARD', '70', '0', '40', '0.0', '41', '1.0', '50', '0.0', '71', '0', '42', fmtN(txtH, 2), '3', 'txt', '4', '',
            '0', 'ENDTAB',
            '0', 'ENDSEC',
            '0', 'SECTION', '2', 'ENTITIES',
            ents.join('\n'),
            '0', 'ENDSEC',
            '0', 'EOF'
        ].join('\n');
        return dxf;
    };

    // Light-theme live SVG preview matching the DXF layout 1:1
    DxfGenerator.buildLevelSvg = function (pl, opts) {
        var o = opts || {};
        if (!pl) return '<div class="text-muted">No plan data available.</div>';
        var s = (pl.unit === 'mm') ? 1000.0 : 1.0;
        var dimDec = (pl.unit === 'mm') ? 0 : 2;
        var showBeamLabels = (o.showBeamLabels !== false);
        var showSecSpacing = (o.showSecSpacing !== false);
        var showSlabs = (o.showSlabs !== false);
        var showColLabels = (o.showColLabels !== false);

        var padGrid = 1.5 * s;
        var bubbleR = 0.42 * s;
        var vMinX = pl.minX - padGrid - bubbleR * 3.6;
        var vMaxX = pl.maxX + padGrid + bubbleR * 3.2;
        var vMinY = pl.minZ - padGrid - bubbleR * 3.8;
        var vMaxY = pl.maxZ + padGrid + bubbleR * 4.4;
        var vw = Math.max(1, vMaxX - vMinX);
        var vh = Math.max(1, vMaxY - vMinY);
        var fs = Math.max(0.16 * s, Math.min(vw, vh) * 0.0155);
        var sw = Math.max(0.012 * s, vw * 0.0014);
        var parts = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="' + fmtN(vMinX, 1) + ' ' + fmtN(vMinY, 1) + ' ' + fmtN(vw, 1) + ' ' + fmtN(vh, 1) + '" style="width:100%;max-height:540px;background:#ffffff;border:1px solid #cbd5e1;border-radius:6px;font-family:Segoe UI,Arial,sans-serif;">'];

        // Slabs
        if (showSlabs) {
            pl.slabs.forEach(function (sl) {
                parts.push('<rect x="' + fmtN(sl.x1, 1) + '" y="' + fmtN(sl.z1, 1) + '" width="' + fmtN(sl.x2 - sl.x1, 1) + '" height="' + fmtN(sl.z2 - sl.z1, 1) + '" fill="#f8fafc" stroke="#cbd5e1" stroke-width="' + fmtN(sw, 2) + '"/>');
                parts.push('<text x="' + fmtN((sl.x1 + sl.x2) * 0.5, 1) + '" y="' + fmtN((sl.z1 + sl.z2) * 0.5, 1) + '" text-anchor="middle" dominant-baseline="middle" font-size="' + fmtN(fs * 0.9, 1) + '" fill="#64748b">S ' + Math.round(sl.thkMm) + 'mm</text>');
            });
        }
        // Grids & bubbles
        pl.xGrids.forEach(function (g) {
            var col = g.isAdd ? '#7c3aed' : '#94a3b8';
            parts.push('<line x1="' + fmtN(g.pos, 1) + '" y1="' + fmtN(pl.minZ - padGrid, 1) + '" x2="' + fmtN(g.pos, 1) + '" y2="' + fmtN(pl.maxZ + padGrid, 1) + '" stroke="' + col + '" stroke-width="' + fmtN(sw * 0.85, 2) + '" stroke-dasharray="' + fmtN(0.4 * s, 1) + ' ' + fmtN(0.2 * s, 1) + '"/>');
            [pl.minZ - padGrid - bubbleR, pl.maxZ + padGrid + bubbleR].forEach(function (by) {
                parts.push('<circle cx="' + fmtN(g.pos, 1) + '" cy="' + fmtN(by, 1) + '" r="' + fmtN(bubbleR, 1) + '" fill="#eff6ff" stroke="#1d4ed8" stroke-width="' + fmtN(sw, 2) + '"/>');
                parts.push('<text x="' + fmtN(g.pos, 1) + '" y="' + fmtN(by, 1) + '" text-anchor="middle" dominant-baseline="central" font-size="' + fmtN(fs, 1) + '" font-weight="700" fill="#1e3a8a">' + escXml(g.label) + '</text>');
            });
        });
        pl.zGrids.forEach(function (g) {
            var col = g.isAdd ? '#7c3aed' : '#94a3b8';
            parts.push('<line x1="' + fmtN(pl.minX - padGrid, 1) + '" y1="' + fmtN(g.pos, 1) + '" x2="' + fmtN(pl.maxX + padGrid, 1) + '" y2="' + fmtN(g.pos, 1) + '" stroke="' + col + '" stroke-width="' + fmtN(sw * 0.85, 2) + '" stroke-dasharray="' + fmtN(0.4 * s, 1) + ' ' + fmtN(0.2 * s, 1) + '"/>');
            [pl.minX - padGrid - bubbleR, pl.maxX + padGrid + bubbleR].forEach(function (bx) {
                parts.push('<circle cx="' + fmtN(bx, 1) + '" cy="' + fmtN(g.pos, 1) + '" r="' + fmtN(bubbleR, 1) + '" fill="#eff6ff" stroke="#1d4ed8" stroke-width="' + fmtN(sw, 2) + '"/>');
                parts.push('<text x="' + fmtN(bx, 1) + '" y="' + fmtN(g.pos, 1) + '" text-anchor="middle" dominant-baseline="central" font-size="' + fmtN(fs, 1) + '" font-weight="700" fill="#1e3a8a">' + escXml(g.label) + '</text>');
            });
        });
        // Grid spacing dimension lines
        var dY1 = pl.minZ - padGrid + 0.52 * s;
        var dY2 = pl.minZ - padGrid - bubbleR * 2.55;
        if (pl.xGrids.length >= 2) {
            parts.push('<line x1="' + fmtN(pl.minX, 1) + '" y1="' + fmtN(dY1, 1) + '" x2="' + fmtN(pl.maxX, 1) + '" y2="' + fmtN(dY1, 1) + '" stroke="#dc2626" stroke-width="' + fmtN(sw * 0.85, 2) + '"/>');
            for (var i = 0; i < pl.xGrids.length - 1; i++) {
                var a = pl.xGrids[i].pos, b = pl.xGrids[i + 1].pos;
                parts.push('<text x="' + fmtN((a + b) * 0.5, 1) + '" y="' + fmtN(dY1 - 0.14 * s, 1) + '" text-anchor="middle" font-size="' + fmtN(fs * 0.85, 1) + '" font-weight="600" fill="#b91c1c">' + fmtN(Math.abs(b - a), dimDec) + '</text>');
            }
            parts.push('<line x1="' + fmtN(pl.minX, 1) + '" y1="' + fmtN(dY2, 1) + '" x2="' + fmtN(pl.maxX, 1) + '" y2="' + fmtN(dY2, 1) + '" stroke="#dc2626" stroke-width="' + fmtN(sw, 2) + '"/>');
            parts.push('<text x="' + fmtN((pl.minX + pl.maxX) * 0.5, 1) + '" y="' + fmtN(dY2 - 0.16 * s, 1) + '" text-anchor="middle" font-size="' + fmtN(fs * 0.95, 1) + '" font-weight="700" fill="#991b1b">' + fmtN(Math.abs(pl.maxX - pl.minX), dimDec) + ' ' + pl.unit + '</text>');
        }
        var dX1 = pl.minX - padGrid + 0.52 * s;
        var dX2 = pl.minX - padGrid - bubbleR * 2.65;
        if (pl.zGrids.length >= 2) {
            parts.push('<line x1="' + fmtN(dX1, 1) + '" y1="' + fmtN(pl.minZ, 1) + '" x2="' + fmtN(dX1, 1) + '" y2="' + fmtN(pl.maxZ, 1) + '" stroke="#dc2626" stroke-width="' + fmtN(sw * 0.85, 2) + '"/>');
            for (var j = 0; j < pl.zGrids.length - 1; j++) {
                var za = pl.zGrids[j].pos, zb = pl.zGrids[j + 1].pos;
                parts.push('<text x="' + fmtN(dX1 - 0.18 * s, 1) + '" y="' + fmtN((za + zb) * 0.5, 1) + '" text-anchor="middle" font-size="' + fmtN(fs * 0.85, 1) + '" font-weight="600" fill="#b91c1c" transform="rotate(-90 ' + fmtN(dX1 - 0.18 * s, 1) + ' ' + fmtN((za + zb) * 0.5, 1) + ')">' + fmtN(Math.abs(zb - za), dimDec) + '</text>');
            }
            parts.push('<line x1="' + fmtN(dX2, 1) + '" y1="' + fmtN(pl.minZ, 1) + '" x2="' + fmtN(dX2, 1) + '" y2="' + fmtN(pl.maxZ, 1) + '" stroke="#dc2626" stroke-width="' + fmtN(sw, 2) + '"/>');
            parts.push('<text x="' + fmtN(dX2 - 0.18 * s, 1) + '" y="' + fmtN((pl.minZ + pl.maxZ) * 0.5, 1) + '" text-anchor="middle" font-size="' + fmtN(fs * 0.95, 1) + '" font-weight="700" fill="#991b1b" transform="rotate(-90 ' + fmtN(dX2 - 0.18 * s, 1) + ' ' + fmtN((pl.minZ + pl.maxZ) * 0.5, 1) + ')">' + fmtN(Math.abs(pl.maxZ - pl.minZ), dimDec) + ' ' + pl.unit + '</text>');
        }
        // Beams (true width)
        function drawBeamSvg(bm, strokeCol) {
            var dx = bm.x2 - bm.x1, dz = bm.z2 - bm.z1;
            var len = Math.sqrt(dx * dx + dz * dz);
            if (len < 1e-4) return;
            var nx = (-dz / len) * (bm.wDraw * 0.5), nz = (dx / len) * (bm.wDraw * 0.5);
            parts.push('<polygon points="' + fmtN(bm.x1 + nx, 1) + ',' + fmtN(bm.z1 + nz, 1) + ' ' + fmtN(bm.x2 + nx, 1) + ',' + fmtN(bm.z2 + nz, 1) + ' ' + fmtN(bm.x2 - nx, 1) + ',' + fmtN(bm.z2 - nz, 1) + ' ' + fmtN(bm.x1 - nx, 1) + ',' + fmtN(bm.z1 - nz, 1) + '" fill="' + strokeCol + '" fill-opacity="0.18" stroke="' + strokeCol + '" stroke-width="' + fmtN(sw, 2) + '"/>');
        }
        pl.mainBeams.forEach(function (bm) { drawBeamSvg(bm, '#15803d'); });
        pl.secBeams.forEach(function (bm) { drawBeamSvg(bm, '#ea580c'); });
        if (showBeamLabels) {
            pl.mainLabelBeams.forEach(function (b) {
                var mx = (b.x1 + b.x2) * 0.5, mz = (b.z1 + b.z2) * 0.5;
                var tx = b.isVert ? mx - 0.28 * s : mx, tz = b.isVert ? mz : mz - 0.28 * s;
                parts.push('<text x="' + fmtN(tx, 1) + '" y="' + fmtN(tz, 1) + '" text-anchor="middle" font-size="' + fmtN(fs * 0.78, 1) + '" font-weight="600" fill="#14532d"' + (b.isVert ? (' transform="rotate(-90 ' + fmtN(tx, 1) + ' ' + fmtN(tz, 1) + ')"') : '') + '>B ' + b.widthMm + '×' + b.depthMm + '</text>');
            });
            pl.secLabelBeams.forEach(function (b) {
                var mx = (b.x1 + b.x2) * 0.5, mz = (b.z1 + b.z2) * 0.5;
                var tx = b.isVert ? mx - 0.26 * s : mx, tz = b.isVert ? mz : mz - 0.26 * s;
                parts.push('<text x="' + fmtN(tx, 1) + '" y="' + fmtN(tz, 1) + '" text-anchor="middle" font-size="' + fmtN(fs * 0.74, 1) + '" font-weight="600" fill="#9a3412"' + (b.isVert ? (' transform="rotate(-90 ' + fmtN(tx, 1) + ' ' + fmtN(tz, 1) + ')"') : '') + '>SB ' + b.widthMm + '×' + b.depthMm + '</text>');
            });
        }
        // Secondary beam spacings
        if (showSecSpacing) {
            pl.secSpacings.forEach(function (sp) {
                parts.push('<line x1="' + fmtN(sp.x1, 1) + '" y1="' + fmtN(sp.z1, 1) + '" x2="' + fmtN(sp.x2, 1) + '" y2="' + fmtN(sp.z2, 1) + '" stroke="#db2777" stroke-width="' + fmtN(sw * 0.85, 2) + '"/>');
                var tx = (sp.x1 + sp.x2) * 0.5, tz = (sp.z1 + sp.z2) * 0.5;
                parts.push('<text x="' + fmtN(sp.dir === 'Z' ? tx - 0.16 * s : tx, 1) + '" y="' + fmtN(sp.dir === 'X' ? tz - 0.14 * s : tz, 1) + '" text-anchor="middle" font-size="' + fmtN(fs * 0.74, 1) + '" font-weight="700" fill="#be185d"' + (sp.dir === 'Z' ? (' transform="rotate(-90 ' + fmtN(tx - 0.16 * s, 1) + ' ' + fmtN(tz, 1) + ')"') : '') + '>' + fmtN(sp.val, dimDec) + '</text>');
            });
        }
        // Columns
        pl.cols.forEach(function (c) {
            if (c.shape === 'circular') {
                var cr = c.wDraw * 0.5;
                parts.push('<circle cx="' + fmtN(c.x, 1) + '" cy="' + fmtN(c.z, 1) + '" r="' + fmtN(cr, 1) + '" fill="#0284c7" stroke="#0c4a6e" stroke-width="' + fmtN(sw * 1.1, 2) + '"/>');
                if (showColLabels) {
                    parts.push('<text x="' + fmtN(c.x + cr + 0.12 * s, 1) + '" y="' + fmtN(c.z - cr, 1) + '" font-size="' + fmtN(fs * 0.7, 1) + '" font-weight="600" fill="#0c4a6e">Ø' + Math.round(c.diaMm) + '</text>');
                }
            } else {
                var pts = columnRectCorners(c, function (z) { return z; });
                var ptStr = pts.map(function (p) { return fmtN(p.x, 1) + ',' + fmtN(p.y, 1); }).join(' ');
                parts.push('<polygon points="' + ptStr + '" fill="#0284c7" stroke="#0c4a6e" stroke-width="' + fmtN(sw * 1.1, 2) + '"/>');
                if (showColLabels) {
                    parts.push('<text x="' + fmtN(c.x + c.wDraw * 0.65, 1) + '" y="' + fmtN(c.z - c.dDraw * 0.55, 1) + '" font-size="' + fmtN(fs * 0.7, 1) + '" font-weight="600" fill="#0c4a6e">' + c.dimXMm + '×' + c.dimZMm + '</text>');
                }
            }
        });
        // Title
        parts.push('<text x="' + fmtN((pl.minX + pl.maxX) * 0.5, 1) + '" y="' + fmtN(pl.maxZ + padGrid + bubbleR * 3.1, 1) + '" text-anchor="middle" font-size="' + fmtN(fs * 1.25, 1) + '" font-weight="700" fill="#0f172a">' + escXml(pl.levelName.toUpperCase()) + ' — FRAMING PLAN (TOC ' + (pl.elevM >= 0 ? '+' : '') + pl.elevM.toFixed(3) + ' m)</text>');
        parts.push('</svg>');
        return parts.join('');
    };

    global.DxfGenerator = DxfGenerator;
})(typeof window !== 'undefined' ? window : globalThis);
