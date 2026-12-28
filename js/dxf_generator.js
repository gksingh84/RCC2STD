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
        var dMap = o.designData || null;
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
            var cMark = (dMap && dMap.colMarkByMemberId && dMap.colMarkByMemberId[m.id]) || '';
            var cDetail = (dMap && dMap.colDetailsByMemberId && dMap.colDetailsByMemberId[m.id]) || null;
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
                designMark: cMark,
                designDetail: cDetail,
                label: cMark || (m.gridInfo ? m.gridInfo : ('C' + m.id))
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
            var bMark = (dMap && dMap.beamMarkByMemberId && dMap.beamMarkByMemberId[m.id]) || '';
            var bDetail = (bMark && dMap && dMap.beamDetailsByMark && dMap.beamDetailsByMark[bMark]) || null;
            var offSM = m.offsetStartM || null;
            var offEM = m.offsetEndM || null;
            var item = {
                id: m.id,
                kind: m.kind,
                x1: (a.x * toM + (offSM ? offSM.x : 0)) * mToDraw,
                z1: (a.z * toM + (offSM ? offSM.z : 0)) * mToDraw,
                x2: (b.x * toM + (offEM ? offEM.x : 0)) * mToDraw,
                z2: (b.z * toM + (offEM ? offEM.z : 0)) * mToDraw,
                widthMm: wMm,
                depthMm: dMm,
                wDraw: wMm * mmToDraw,
                hasSizeOverride: Boolean(m.hasSizeOverride),
                designMark: bMark,
                designDetail: bDetail,
                isHoriz: Math.abs(a.z - b.z) < 0.01,
                isVert: Math.abs(a.x - b.x) < 0.01
            };
            if (m.kind === 'secondary_beam') secBeams.push(item);
            else mainBeams.push(item);
        });

        // Deduplicate coincident overlapping beams on the exact same span (prevents double lines
        // and duplicate labels after re-importing a modified .STD file!)
        function dedupCoincidentBeams(list) {
            var tolD = 0.03 * scale;
            var out = [];
            list.forEach(function (b) {
                var bx1 = Math.min(b.x1, b.x2), bx2 = Math.max(b.x1, b.x2);
                var bz1 = Math.min(b.z1, b.z2), bz2 = Math.max(b.z1, b.z2);
                var matchIdx = out.findIndex(function (e) {
                    var ex1 = Math.min(e.x1, e.x2), ex2 = Math.max(e.x1, e.x2);
                    var ez1 = Math.min(e.z1, e.z2), ez2 = Math.max(e.z1, e.z2);
                    return Math.abs(ex1 - bx1) <= tolD && Math.abs(ex2 - bx2) <= tolD &&
                           Math.abs(ez1 - bz1) <= tolD && Math.abs(ez2 - bz2) <= tolD;
                });
                if (matchIdx === -1) {
                    out.push(b);
                } else {
                    var prev = out[matchIdx];
                    var scoreNew = (b.hasSizeOverride ? 4 : 0) + (b.designMark ? 2 : 0) + (b.id > prev.id ? 1 : 0);
                    var scoreOld = (prev.hasSizeOverride ? 4 : 0) + (prev.designMark ? 2 : 0) + (prev.id > b.id ? 1 : 0);
                    if (scoreNew >= scoreOld) out[matchIdx] = b;
                }
            });
            return out;
        }
        mainBeams = dedupCoincidentBeams(mainBeams);
        secBeams = dedupCoincidentBeams(secBeams);
        // Cross-deduplicate: if a main beam and secondary beam occupy the exact same span (e.g. after .STD re-import), keep only the higher-priority one
        var tolCrossD = 0.03 * scale;
        secBeams = secBeams.filter(function (sb) {
            var sx1 = Math.min(sb.x1, sb.x2), sx2 = Math.max(sb.x1, sb.x2);
            var sz1 = Math.min(sb.z1, sb.z2), sz2 = Math.max(sb.z1, sb.z2);
            return !mainBeams.some(function (mb) {
                var mx1 = Math.min(mb.x1, mb.x2), mx2 = Math.max(mb.x1, mb.x2);
                var mz1 = Math.min(mb.z1, mb.z2), mz2 = Math.max(mb.z1, mb.z2);
                return Math.abs(mx1 - sx1) <= tolCrossD && Math.abs(mx2 - sx2) <= tolCrossD &&
                       Math.abs(mz1 - sz1) <= tolCrossD && Math.abs(mz2 - sz2) <= tolCrossD;
            });
        });

        // Deduplicate collinear touching beam labels — NEVER merge across a column OR an intersecting main beam
        // so every label stays centered inside clear bay space (never overlapping a crossing beam)!
        function mergeLinesForLabels(list, crossingBeams) {
            var groups = [];
            list.forEach(function (b) {
                if (!b.isHoriz && !b.isVert) { groups.push({ b: b, x1: b.x1, z1: b.z1, x2: b.x2, z2: b.z2, widthMm: b.widthMm, depthMm: b.depthMm, designMark: b.designMark || '', isHoriz: false, isVert: false }); return; }
                var fixed = b.isHoriz ? b.z1 : b.x1;
                var lo = b.isHoriz ? Math.min(b.x1, b.x2) : Math.min(b.z1, b.z2);
                var hi = b.isHoriz ? Math.max(b.x1, b.x2) : Math.max(b.z1, b.z2);
                var grp = groups.find(function (g) {
                    if (g.isHoriz !== b.isHoriz || g.isVert !== b.isVert) return false;
                    if (Math.abs(g.fixed - fixed) >= 0.02 * scale) return false;
                    if (g.widthMm !== b.widthMm || g.depthMm !== b.depthMm) return false;
                    if ((g.designMark || '') !== (b.designMark || '')) return false;
                    if (Math.max(g.lo, lo) > Math.min(g.hi, hi) + 0.05 * scale) return false;
                    // Do not merge label span across an interior column sitting on the junction
                    var jCoord = (lo >= g.hi - 0.05 * scale) ? g.hi : g.lo;
                    var hasColAtJunc = cols.some(function (c) {
                        return b.isHoriz
                            ? (Math.abs(c.z - fixed) < 0.05 * scale && Math.abs(c.x - jCoord) < 0.05 * scale)
                            : (Math.abs(c.x - fixed) < 0.05 * scale && Math.abs(c.z - jCoord) < 0.05 * scale);
                    });
                    if (hasColAtJunc) return false;
                    // Do not merge secondary beam label across an intersecting perpendicular main beam
                    if (Array.isArray(crossingBeams) && crossingBeams.length > 0) {
                        var hasCrossBeam = crossingBeams.some(function (cb) {
                            if (b.isHoriz && cb.isVert) {
                                var cz1 = Math.min(cb.z1, cb.z2), cz2 = Math.max(cb.z1, cb.z2);
                                return Math.abs(cb.x1 - jCoord) < 0.05 * scale && fixed >= cz1 - 0.05 * scale && fixed <= cz2 + 0.05 * scale;
                            }
                            if (b.isVert && cb.isHoriz) {
                                var cx1 = Math.min(cb.x1, cb.x2), cx2 = Math.max(cb.x1, cb.x2);
                                return Math.abs(cb.z1 - jCoord) < 0.05 * scale && fixed >= cx1 - 0.05 * scale && fixed <= cx2 + 0.05 * scale;
                            }
                            return false;
                        });
                        if (hasCrossBeam) return false;
                    }
                    return true;
                });
                if (grp) {
                    grp.lo = Math.min(grp.lo, lo);
                    grp.hi = Math.max(grp.hi, hi);
                } else {
                    groups.push({ isHoriz: b.isHoriz, isVert: b.isVert, fixed: fixed, lo: lo, hi: hi, widthMm: b.widthMm, depthMm: b.depthMm, designMark: b.designMark || '' });
                }
            });
            return groups.map(function (g) {
                if (g.isHoriz) return { x1: g.lo, z1: g.fixed, x2: g.hi, z2: g.fixed, widthMm: g.widthMm, depthMm: g.depthMm, designMark: g.designMark || '', isHoriz: true, isVert: false };
                if (g.isVert) return { x1: g.fixed, z1: g.lo, x2: g.fixed, z2: g.hi, widthMm: g.widthMm, depthMm: g.depthMm, designMark: g.designMark || '', isHoriz: false, isVert: true };
                return g.b;
            });
        }

        // Prevent duplicate overlapping labels at the same midpoint & orientation
        // (prefers Finalised Design Mark over default FB/SB label when both exist on a span!)
        function dedupLabelsAtMidpoint(labels) {
            var tolM = 0.05 * scale;
            var out = [];
            labels.forEach(function (lb) {
                var mx = (lb.x1 + lb.x2) * 0.5, mz = (lb.z1 + lb.z2) * 0.5;
                var idx = out.findIndex(function (e) {
                    var emx = (e.x1 + e.x2) * 0.5, emz = (e.z1 + e.z2) * 0.5;
                    return e.isVert === lb.isVert && Math.abs(emx - mx) <= tolM && Math.abs(emz - mz) <= tolM;
                });
                if (idx === -1) out.push(lb);
                else if (lb.designMark && !out[idx].designMark) out[idx] = lb;
            });
            return out;
        }

        var mainLabelBeams = dedupLabelsAtMidpoint(mergeLinesForLabels(mainBeams, null));
        var secLabelBeams = dedupLabelsAtMidpoint(mergeLinesForLabels(secBeams, mainBeams));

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

    // Generate AutoCAD R12 (AC1009) ASCII DXF using layers, linetypes, text styles & dim styles
    // matched to PE-DG-434-673-C035_R0_(Floor_Beams).dwg template (mm / 1:100 standard).
    DxfGenerator.generateDxf = function (plans, opts) {
        var o = opts || {};
        var list = Array.isArray(plans) ? plans : [plans];
        if (list.length === 0) return '';
        var unit = list[0].unit || 'mm';
        var s = (unit === 'mm') ? 1000.0 : 1.0;
        var dimDec = (unit === 'mm') ? 0 : 2;
        var columnsOnly = Boolean(o.columnsOnly);
        var showBeamLabels = !columnsOnly && (o.showBeamLabels !== false);
        var showSecSpacing = !columnsOnly && (o.showSecSpacing !== false);
        var showSlabs = !columnsOnly && (o.showSlabs !== false);
        var showColLabels = (o.showColLabels !== false);

        var padGrid = 2.0 * s;
        // Exact template grid bubble radius (420mm) and text heights at 1:100 mm
        var bubbleR = 0.42 * s;
        var txtBubble = 0.50 * s;
        var txtH = 0.25 * s;
        var txtSm = 0.18 * s;
        var txtCol = 0.16 * s;
        var txtTitle = 0.40 * s;
        var txtSub = 0.20 * s;
        var dimScaleNum = (unit === 'mm') ? 100.0 : 0.1;
        var dimScaleStr = (unit === 'mm') ? '100.0' : '0.1';
        var ltScaleStr = (unit === 'mm') ? '1000.0' : '1.0';
        var dimStyleName = 'GAU_DIM-100';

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
        function addText(layer, x, y, h, str, rot, center, styleName) {
            var clean = String(str || '').replace(/\r?\n/g, ' ').replace(/×/g, 'x');
            ents.push('0\nTEXT\n8\n' + layer +
                '\n7\n' + (styleName || 'ROMANC') +
                '\n10\n' + fmtN(x, 2) + '\n20\n' + fmtN(y, 2) + '\n30\n0' +
                '\n40\n' + fmtN(h, 2) + '\n1\n' + clean +
                (rot ? ('\n50\n' + fmtN(rot, 1)) : '') +
                (center ? ('\n72\n1\n73\n2\n11\n' + fmtN(x, 2) + '\n21\n' + fmtN(y, 2) + '\n31\n0') : ''));
        }
        // True associative AutoCAD R12 DIMENSION entity using template GAU_DIM-100 style,
        // WITH full rendered geometry inside anonymous block *D<n> so dimensions display immediately
        // on open in AutoCAD (no manual DIMUPDATE required!).
        var dimSeq = 0;
        var dimBlocks = [];
        var dimTxtH = 2.5 * dimScaleNum;       // GAU_DIM-100: DIMTXT(2.5) * DIMSCALE(100) = 250mm
        var dimAsz = 2.5 * dimScaleNum;        // Arrowhead length = DIMASZ(2.5) * DIMSCALE(100) = 250mm
        var dimArrowHW = dimAsz * 0.25;        // Crisp arrow half-width (approx 4:1 aspect ratio)
        var dimExo = 1.25 * dimScaleNum;       // Extension line offset = 125mm
        var dimExe = 1.5 * dimScaleNum;        // Extension line extend = 150mm
        var dimGap = 1.0 * dimScaleNum;        // Text gap above dim line = 100mm
        function addLinearDim(x1, y1, x2, y2, dimX, dimY, isVert, overrideText) {
            dimSeq++;
            var blkName = '*D' + dimSeq;
            var mx = isVert ? dimX : (x1 + x2) * 0.5;
            var my = isVert ? (y1 + y2) * 0.5 : dimY;
            var measured = isVert ? Math.abs(y2 - y1) : Math.abs(x2 - x1);
            var txtVal = (overrideText !== undefined && overrideText !== null && overrideText !== '') ? String(overrideText) : fmtN(measured, dimDec);

            var bEnts = [];
            function bLine(layer, color, lx1, ly1, lx2, ly2) {
                bEnts.push('0\nLINE\n8\n' + layer + '\n62\n' + color +
                    '\n10\n' + fmtN(lx1, 2) + '\n20\n' + fmtN(ly1, 2) + '\n30\n0' +
                    '\n11\n' + fmtN(lx2, 2) + '\n21\n' + fmtN(ly2, 2) + '\n31\n0');
            }
            function bArrow(tipX, tipY, dirX, dirY) {
                // Closed filled triangular arrowhead pointing to (tipX, tipY) from base along (dirX, dirY)
                var bx = tipX + dirX * dimAsz, by = tipY + dirY * dimAsz;
                var nx = -dirY * dimArrowHW, ny = dirX * dimArrowHW;
                bEnts.push('0\nSOLID\n8\nDIM\n62\n1' +
                    '\n10\n' + fmtN(tipX, 2) + '\n20\n' + fmtN(tipY, 2) + '\n30\n0' +
                    '\n11\n' + fmtN(bx + nx, 2) + '\n21\n' + fmtN(by + ny, 2) + '\n31\n0' +
                    '\n12\n' + fmtN(bx - nx, 2) + '\n22\n' + fmtN(by - ny, 2) + '\n32\n0' +
                    '\n13\n' + fmtN(bx - nx, 2) + '\n23\n' + fmtN(by - ny, 2) + '\n33\n0');
            }
            if (!isVert) {
                var loX = Math.min(x1, x2), hiX = Math.max(x1, x2);
                var s1 = (dimY >= y1) ? 1 : -1;
                var s2 = (dimY >= y2) ? 1 : -1;
                // Red extension lines (DIMCLRE = 1)
                bLine('DIM', '1', x1, y1 + s1 * dimExo, x1, dimY + s1 * dimExe);
                bLine('DIM', '1', x2, y2 + s2 * dimExo, x2, dimY + s2 * dimExe);
                // Red dimension line (DIMCLRD = 1)
                bLine('DIM', '1', loX, dimY, hiX, dimY);
                // Filled red arrowheads at start and end
                bArrow(loX, dimY, 1, 0);
                bArrow(hiX, dimY, -1, 0);
                // Green dimension text above dim line (ROMANC style)
                bEnts.push('0\nTEXT\n8\nDIM\n62\n3\n7\nROMANC' +
                    '\n10\n' + fmtN(mx, 2) + '\n20\n' + fmtN(dimY + dimGap, 2) + '\n30\n0' +
                    '\n40\n' + fmtN(dimTxtH, 2) + '\n1\n' + txtVal +
                    '\n72\n1\n73\n1\n11\n' + fmtN(mx, 2) + '\n21\n' + fmtN(dimY + dimGap, 2) + '\n31\n0');
            } else {
                var loY = Math.min(y1, y2), hiY = Math.max(y1, y2);
                var sx1 = (dimX >= x1) ? 1 : -1;
                var sx2 = (dimX >= x2) ? 1 : -1;
                // Red extension lines
                bLine('DIM', '1', x1 + sx1 * dimExo, y1, dimX + sx1 * dimExe, y1);
                bLine('DIM', '1', x2 + sx2 * dimExo, y2, dimX + sx2 * dimExe, y2);
                // Red dimension line
                bLine('DIM', '1', dimX, loY, dimX, hiY);
                // Filled red arrowheads at start and end
                bArrow(dimX, loY, 0, 1);
                bArrow(dimX, hiY, 0, -1);
                // Green rotated dimension text beside dim line (ROMANC style)
                bEnts.push('0\nTEXT\n8\nDIM\n62\n3\n7\nROMANC' +
                    '\n10\n' + fmtN(dimX - dimGap, 2) + '\n20\n' + fmtN(my, 2) + '\n30\n0' +
                    '\n40\n' + fmtN(dimTxtH, 2) + '\n1\n' + txtVal + '\n50\n90' +
                    '\n72\n1\n73\n1\n11\n' + fmtN(dimX - dimGap, 2) + '\n21\n' + fmtN(my, 2) + '\n31\n0');
            }
            dimBlocks.push('0\nBLOCK\n8\n0\n2\n' + blkName + '\n70\n1\n10\n0.0\n20\n0.0\n30\n0.0\n3\n' + blkName + '\n1\n\n' + bEnts.join('\n') + '\n0\nENDBLK\n8\n0');

            ents.push('0\nDIMENSION\n8\nDIM\n2\n' + blkName + '\n3\n' + dimStyleName +
                '\n10\n' + fmtN(isVert ? dimX : x2, 2) + '\n20\n' + fmtN(isVert ? y2 : dimY, 2) + '\n30\n0' +
                '\n11\n' + fmtN(mx, 2) + '\n21\n' + fmtN(my, 2) + '\n31\n0' +
                '\n70\n32' +
                '\n1\n' +
                '\n13\n' + fmtN(x1, 2) + '\n23\n' + fmtN(y1, 2) + '\n33\n0' +
                '\n14\n' + fmtN(x2, 2) + '\n24\n' + fmtN(y2, 2) + '\n34\n0' +
                '\n50\n' + (isVert ? '90' : '0'));
        }
        // Solid filled quad on RCC_HATCH layer (R12 SOLID uses Z-order: p0, p1, p3, p2!)
        function addSolidQuad(layer, p0, p1, p2, p3) {
            ents.push('0\nSOLID\n8\n' + layer +
                '\n10\n' + fmtN(p0.x, 2) + '\n20\n' + fmtN(p0.y, 2) + '\n30\n0' +
                '\n11\n' + fmtN(p1.x, 2) + '\n21\n' + fmtN(p1.y, 2) + '\n31\n0' +
                '\n12\n' + fmtN(p3.x, 2) + '\n22\n' + fmtN(p3.y, 2) + '\n32\n0' +
                '\n13\n' + fmtN(p2.x, 2) + '\n23\n' + fmtN(p2.y, 2) + '\n33\n0');
        }
        // Solid filled circle using triangle fan of R12 SOLID entities
        function addSolidCircle(layer, cx, cy, r) {
            var segs = 24;
            for (var i = 0; i < segs; i++) {
                var a1 = (i / segs) * Math.PI * 2;
                var a2 = ((i + 1) / segs) * Math.PI * 2;
                var x1 = cx + r * Math.cos(a1), y1 = cy + r * Math.sin(a1);
                var x2 = cx + r * Math.cos(a2), y2 = cy + r * Math.sin(a2);
                ents.push('0\nSOLID\n8\n' + layer +
                    '\n10\n' + fmtN(cx, 2) + '\n20\n' + fmtN(cy, 2) + '\n30\n0' +
                    '\n11\n' + fmtN(x1, 2) + '\n21\n' + fmtN(y1, 2) + '\n31\n0' +
                    '\n12\n' + fmtN(x2, 2) + '\n22\n' + fmtN(y2, 2) + '\n32\n0' +
                    '\n13\n' + fmtN(x2, 2) + '\n23\n' + fmtN(y2, 2) + '\n33\n0');
            }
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
            addLine('CL', x1, y1, x2, y2, 'CENTER');
        }
        function bubbleTxtH(lbl) {
            var n = String(lbl || '').length;
            if (n <= 1) return txtBubble;
            if (n === 2) return 0.36 * s;
            return 0.28 * s;
        }
        function beamPrefixForLevel(lvName) {
            var up = String(lvName || '').toUpperCase();
            if (up.indexOf('PLINTH') !== -1) return 'PB ';
            if (up.indexOf('TIE') !== -1) return 'TB ';
            if (up.indexOf('ROOF') !== -1) return 'RB ';
            return 'FB ';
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
            var bPref = beamPrefixForLevel(pl.levelName);

            // 1. Grids (layer GRID, CENTER linetype, $LTSCALE=1000) + Bubbles (layer GRID_TEXT, r=420mm, ROMANC)
            pl.xGrids.forEach(function (g) {
                var gx = g.pos + ox;
                addLine('GRID', gx, botY - padGrid, gx, topY + padGrid, 'CENTER');
                addCircle('GRID_TEXT', gx, topY + padGrid + bubbleR, bubbleR);
                addText('GRID_TEXT', gx, topY + padGrid + bubbleR, bubbleTxtH(g.label), g.label, 0, true, 'ROMANC');
                addCircle('GRID_TEXT', gx, botY - padGrid - bubbleR, bubbleR);
                addText('GRID_TEXT', gx, botY - padGrid - bubbleR, bubbleTxtH(g.label), g.label, 0, true, 'ROMANC');
                track(gx - bubbleR, botY - padGrid - bubbleR * 2);
                track(gx + bubbleR, topY + padGrid + bubbleR * 2);
            });
            pl.zGrids.forEach(function (g) {
                var gy = toPlanY(g.pos);
                addLine('GRID', leftX - padGrid, gy, rightX + padGrid, gy, 'CENTER');
                addCircle('GRID_TEXT', leftX - padGrid - bubbleR, gy, bubbleR);
                addText('GRID_TEXT', leftX - padGrid - bubbleR, gy, bubbleTxtH(g.label), g.label, 0, true, 'ROMANC');
                addCircle('GRID_TEXT', rightX + padGrid + bubbleR, gy, bubbleR);
                addText('GRID_TEXT', rightX + padGrid + bubbleR, gy, bubbleTxtH(g.label), g.label, 0, true, 'ROMANC');
                track(leftX - padGrid - bubbleR * 2, gy - bubbleR);
                track(rightX + padGrid + bubbleR * 2, gy + bubbleR);
            });

            // 2. Real AutoCAD DIMENSION Entities (layer DIM, style GAU DIM-100: red lines, green text!)
            if (pl.xGrids.length >= 2) {
                var dY1 = topY + padGrid * 0.55;
                for (var xi = 0; xi < pl.xGrids.length - 1; xi++) {
                    var px = pl.xGrids[xi].pos + ox;
                    var px2 = pl.xGrids[xi + 1].pos + ox;
                    if (Math.abs(px2 - px) > 0.05 * s) addLinearDim(px, topY, px2, topY, px2, dY1, false);
                }
                var dY2 = topY + padGrid + bubbleR * 2.55;
                addLinearDim(leftX, topY, rightX, topY, rightX, dY2, false);
                track(leftX, dY2 + 0.5 * s);
            }
            if (pl.zGrids.length >= 2) {
                var dX1 = leftX - padGrid * 0.55;
                for (var zi = 0; zi < pl.zGrids.length - 1; zi++) {
                    var py = toPlanY(pl.zGrids[zi].pos);
                    var py2 = toPlanY(pl.zGrids[zi + 1].pos);
                    if (Math.abs(py - py2) > 0.05 * s) addLinearDim(leftX, py, leftX, py2, dX1, py2, true);
                }
                var dX2 = leftX - padGrid - bubbleR * 2.65;
                addLinearDim(leftX, botY, leftX, topY, dX2, topY, true);
                track(dX2 - 0.5 * s, botY);
            }

            // 3. Slab Thickness Tags (S-150) — no overlapping cyan border inside beams!
            //    Auto-nudge label into clear sub-panel space whenever a secondary beam crosses the bay center.
            if (showSlabs) {
                pl.slabs.forEach(function (sl) {
                    var sx1 = sl.x1 + ox, sx2 = sl.x2 + ox;
                    var sy1 = toPlanY(sl.z2), sy2 = toPlanY(sl.z1);
                    var tagX = (sx1 + sx2) * 0.5;
                    var tagY = (sy1 + sy2) * 0.5;
                    var bayH = Math.abs(sy2 - sy1);
                    var bayW = Math.abs(sx2 - sx1);
                    if (bayW > 0.4 * s && bayH > 0.4 * s) {
                        var hitHorizSec = pl.secBeams.some(function (sb) {
                            if (!sb.isHoriz) return false;
                            var sby = toPlanY(sb.z1);
                            var sbx1 = Math.min(sb.x1, sb.x2) + ox, sbx2 = Math.max(sb.x1, sb.x2) + ox;
                            return sbx2 > sx1 + 0.05 * s && sbx1 < sx2 - 0.05 * s && Math.abs(sby - tagY) < 0.35 * s;
                        });
                        var hitVertSec = pl.secBeams.some(function (sb) {
                            if (!sb.isVert) return false;
                            var sbx = sb.x1 + ox;
                            var sby1 = Math.min(toPlanY(sb.z1), toPlanY(sb.z2)), sby2 = Math.max(toPlanY(sb.z1), toPlanY(sb.z2));
                            return sby2 > sy1 + 0.05 * s && sby1 < sy2 - 0.05 * s && Math.abs(sbx - tagX) < 0.35 * s;
                        });
                        if (hitHorizSec) tagY = sy1 + bayH * 0.25;
                        else if (hitVertSec) tagX = sx1 + bayW * 0.65;
                        addText('TEXT', tagX, tagY, txtSm, 'S-' + Math.round(sl.thkMm), 0, true, 'ROMANC');
                    }
                });
            }

            // 4. Main & Secondary Beams (template layers FLOOR_BEAMS & BEAMS + centerlines on CL)
            if (!columnsOnly) {
                pl.mainBeams.forEach(function (b) { addBeamDouble('FLOOR_BEAMS', b, ox, toPlanY); });
                pl.secBeams.forEach(function (b) { addBeamDouble('BEAMS', b, ox, toPlanY); });
            }

            // Beam size / Design Summary mark labels centered cleanly in EACH clear bay span
            var useDesignMarks = Boolean(o.useDesignMarks);
            var showBeamSections = (o.showBeamSections !== undefined) ? Boolean(o.showBeamSections && o.designData) : Boolean(o.showRfSections && o.designData);
            var showColSections = (o.showColSections !== undefined) ? Boolean(o.showColSections && o.designData) : Boolean(o.showRfSections && o.designData);
            var showRfSections = showBeamSections || showColSections;
            if (showBeamLabels) {
                pl.mainLabelBeams.forEach(function (b) {
                    var mx = ((b.x1 + b.x2) * 0.5) + ox;
                    var my = toPlanY((b.z1 + b.z2) * 0.5);
                    var off = (b.widthMm * (unit === 'mm' ? 1 : 0.001)) * 0.5 + 0.22 * s;
                    var lbl = (useDesignMarks && b.designMark) ? (b.designMark + ' (' + b.widthMm + 'x' + b.depthMm + ')') : (bPref + b.widthMm + 'x' + b.depthMm);
                    addText('TEXT', b.isVert ? (mx - off) : mx, b.isVert ? my : (my + off), txtSm, lbl, b.isVert ? 90 : 0, true, 'ROMANC');
                });
                pl.secLabelBeams.forEach(function (b) {
                    var mx = ((b.x1 + b.x2) * 0.5) + ox;
                    var my = toPlanY((b.z1 + b.z2) * 0.5);
                    var off = (b.widthMm * (unit === 'mm' ? 1 : 0.001)) * 0.5 + 0.20 * s;
                    var lbl = (useDesignMarks && b.designMark) ? (b.designMark + ' (' + b.widthMm + 'x' + b.depthMm + ')') : ('SB ' + b.widthMm + 'x' + b.depthMm);
                    addText('TEXT', b.isVert ? (mx - off) : mx, b.isVert ? my : (my + off), txtSm * 0.9, lbl, b.isVert ? 90 : 0, true, 'ROMANC');
                });
            }

            // 5. Real AutoCAD Secondary Beam Spacing DIMENSION entities inside bays
            if (showSecSpacing) {
                pl.secSpacings.forEach(function (sp) {
                    var x1 = sp.x1 + ox, y1 = toPlanY(sp.z1);
                    var x2 = sp.x2 + ox, y2 = toPlanY(sp.z2);
                    if (sp.dir === 'Z') {
                        addLinearDim(x1, y1, x2, y2, x1, y2, true);
                    } else {
                        addLinearDim(x1, y1, x2, y2, x2, y1, false);
                    }
                });
            }

            // 6. Columns (SOLID fill on RCC_HATCH + yellow outline on COLUMNS, labels on MAIN_COL)
            pl.cols.forEach(function (c) {
                if (c.shape === 'circular') {
                    var cr = c.wDraw * 0.5;
                    var ccx = c.x + ox, ccy = toPlanY(c.z);
                    addSolidCircle('RCC_HATCH', ccx, ccy, cr);
                    addCircle('COLUMNS', ccx, ccy, cr);
                    addLine('CL', ccx - cr, ccy, ccx + cr, ccy, 'CENTER');
                    addLine('CL', ccx, ccy - cr, ccx, ccy + cr, 'CENTER');
                    if (showColLabels) {
                        var circLbl = (useDesignMarks && c.designMark) ? (c.designMark + ' (DIA ' + Math.round(c.diaMm) + ')') : ('DIA ' + Math.round(c.diaMm));
                        addText('MAIN_COL', ccx + cr + 0.20 * s, ccy + cr + 0.18 * s, txtCol, circLbl, 0, false, 'ROMANC');
                    }
                } else {
                    var pts = columnRectCorners({ x: c.x + ox, z: c.z, wDraw: c.wDraw, dDraw: c.dDraw, beta: c.beta }, toPlanY);
                    addSolidQuad('RCC_HATCH', pts[0], pts[1], pts[2], pts[3]);
                    for (var ci = 0; ci < 4; ci++) {
                        var p1 = pts[ci], p2 = pts[(ci + 1) % 4];
                        addLine('COLUMNS', p1.x, p1.y, p2.x, p2.y);
                    }
                    if (showColLabels) {
                        var rectLbl = (useDesignMarks && c.designMark) ? (c.designMark + ' (' + c.dimXMm + 'x' + c.dimZMm + ')') : (c.dimXMm + 'x' + c.dimZMm);
                        addText('MAIN_COL', c.x + ox + c.wDraw * 0.5 + 0.20 * s, toPlanY(c.z) + c.dDraw * 0.5 + 0.20 * s, txtCol, rectLbl, 0, false, 'ROMANC');
                    }
                }
            });

            // 7. Exact template underlined title (%%U..., layer MAIN_COL, style ROMANC, h=400mm)
            var tY = botY - padGrid - bubbleR * 3.4;
            var elSign = pl.elevM >= 0 ? '(+)' : '(-)';
            var elAbs = Math.abs(pl.elevM).toFixed(3);
            var titleTxt = columnsOnly
                ? ('%%UCOLUMN LAYOUT PLAN — ' + pl.levelName.toUpperCase() + ' AT EL' + elSign + elAbs + ' T.O.C.')
                : ('%%ULAYOUT OF ' + pl.levelName.toUpperCase() + ' AT EL' + elSign + elAbs + ' T.O.C.');
            addText('MAIN_COL', (leftX + rightX) * 0.5, tY, txtTitle, titleTxt, 0, true, 'ROMANC');
            addText('TEXT', (leftX + rightX) * 0.5, tY - 0.65 * s, txtSub, pl.projectName + '   |   UNITS: ' + unit.toUpperCase() + '   |   SCALE 1:100   |   DIMSTYLE: GAU_DIM-100', 0, true, 'ROMANC');
            track(rightX + padGrid + bubbleR * 2, tY - 1.2 * s);

            // 8. Beam & Column R/F Cross-Section Details (when Design Summary is finalised & option enabled)
            var extraRightX = rightX + padGrid * 2 + bubbleR * 4 + 5.0 * s;
            if (showRfSections) {
                var dsScale = (unit === 'mm') ? 6.0 : 0.006; // 6x enlarged schematic cross-section
                var txtSecH = txtSm * 1.05;
                var txtSecSub = txtSm * 0.85;
                var crossTieRule = (o.designData && o.designData.crossTieRule) || 'alternate';

                function addRectBox(layer, cx, cy, w, h) {
                    var x1 = cx - w * 0.5, y1 = cy - h * 0.5, x2 = cx + w * 0.5, y2 = cy + h * 0.5;
                    addLine(layer, x1, y1, x2, y1); addLine(layer, x2, y1, x2, y2);
                    addLine(layer, x2, y2, x1, y2); addLine(layer, x1, y2, x1, y1);
                }
                function addBarDot(cx, cy, diaMm) {
                    var r = Math.max(0.06 * s, (diaMm * 0.5) * dsScale);
                    addSolidCircle('REINF_TEXT', cx, cy, r * 0.92);
                    addCircle('REINF_TEXT', cx, cy, r);
                    return r;
                }
                function addArcPoly(layer, acx, acy, rad, degStart, degEnd, segs) {
                    var n = segs || 8;
                    var a0 = degStart * Math.PI / 180, a1 = degEnd * Math.PI / 180;
                    var px = acx + rad * Math.cos(a0), py = acy + rad * Math.sin(a0);
                    for (var k = 1; k <= n; k++) {
                        var ang = a0 + (a1 - a0) * k / n;
                        var nx = acx + rad * Math.cos(ang), ny = acy + rad * Math.sin(ang);
                        addLine(layer, px, py, nx, ny);
                        px = nx; py = ny;
                    }
                    return { x: px, y: py };
                }
                // Closing 135-degree seismic hooks wrapping around the top-right corner bar
                function addCorner135Hooks(layer, barCx, barCy, rWrap, hookLen) {
                    var diag = 0.70710678;
                    var gap = Math.max(rWrap * 0.45, 0.04 * s);
                    // Hook 1: starts tangent to top horizontal leg, wraps around bar, tail goes down-left into core
                    var e1 = addArcPoly(layer, barCx, barCy, rWrap, 90, -45, 6);
                    addLine(layer, e1.x, e1.y, e1.x - hookLen * diag, e1.y - hookLen * diag);
                    // Hook 2: parallel tail offset slightly from right vertical leg, wrapping around bar
                    var e2 = addArcPoly(layer, barCx, barCy, rWrap + gap * 0.25, 0, 135, 6);
                    addLine(layer, e2.x, e2.y, e2.x - hookLen * diag, e2.y - hookLen * diag);
                }
                // Vertical cross-tie tangent to outer bar face with 135-deg wrap hooks around both bars
                function addVertWrappedCrossTie(layer, bx, yBot, yTop, rWrap, hookLen) {
                    var diag = 0.70710678;
                    // Straight shank tangent to LEFT outer face of both bars (never through bar center!)
                    addLine(layer, bx - rWrap, yBot, bx - rWrap, yTop);
                    // Top bar 135° wrap: CW from 180° (left) -> 90° (top) -> 45° (upper-right), tail inward-down-right
                    var tEnd = addArcPoly(layer, bx, yTop, rWrap, 180, 45, 8);
                    addLine(layer, tEnd.x, tEnd.y, tEnd.x + hookLen * diag, tEnd.y - hookLen * diag);
                    // Bottom bar 135° wrap: CCW from 180° (left) -> 270° (bottom) -> 315° (lower-right), tail inward-up-right
                    var bEnd = addArcPoly(layer, bx, yBot, rWrap, 180, 315, 8);
                    addLine(layer, bEnd.x, bEnd.y, bEnd.x + hookLen * diag, bEnd.y + hookLen * diag);
                }
                // Horizontal cross-tie tangent to outer bar face with 135-deg wrap hooks around both bars
                function addHorizWrappedCrossTie(layer, by, xLeft, xRight, rWrap, hookLen) {
                    var diag = 0.70710678;
                    // Straight shank tangent to TOP outer face of both bars (never through bar center!)
                    addLine(layer, xLeft, by + rWrap, xRight, by + rWrap);
                    // Left bar 135° wrap: CCW from 90° (top) -> 180° (left) -> 225° (lower-left), tail inward-down-right
                    var lEnd = addArcPoly(layer, xLeft, by, rWrap, 90, 225, 8);
                    addLine(layer, lEnd.x, lEnd.y, lEnd.x + hookLen * diag, lEnd.y - hookLen * diag);
                    // Right bar 135° wrap: CW from 90° (top) -> 0° (right) -> -45° (lower-right), tail inward-down-left
                    var rEnd = addArcPoly(layer, xRight, by, rWrap, 90, -45, 8);
                    addLine(layer, rEnd.x, rEnd.y, rEnd.x - hookLen * diag, rEnd.y - hookLen * diag);
                }
                function drawBeamFaceLayers(cx, cy, B, D, covS, stDiaS, layers, isTop) {
                    if (!Array.isArray(layers) || !layers.length) return null;
                    var xL = cx - B * 0.5 + covS + stDiaS;
                    var xR = cx + B * 0.5 - covS - stDiaS;
                    var dir = isTop ? -1 : 1;
                    var yCur = isTop ? (cy + D * 0.5 - covS - stDiaS) : (cy - D * 0.5 + covS + stDiaS);
                    var topRightBar = null;
                    layers.forEach(function (ly, lIdx) {
                        var cnt = Math.max(0, parseInt(ly.count, 10) || 0);
                        var dia = Number(ly.dia) || 16;
                        if (cnt <= 0) return;
                        var r = Math.max(0.06 * s, (dia * 0.5) * dsScale);
                        var yRow = yCur + dir * r;
                        var lo = xL + r, hi = xR - r;
                        for (var bi = 0; bi < cnt; bi++) {
                            var bx = (cnt === 1) ? cx : (lo + (hi - lo) * bi / (cnt - 1));
                            addBarDot(bx, yRow, dia);
                            if (isTop && lIdx === 0 && bi === cnt - 1) topRightBar = { x: bx, y: yRow, r: r };
                        }
                        yCur += dir * (2 * r + Math.max(25, dia) * dsScale);
                    });
                    return topRightBar;
                }
                function drawBeamSection(cx, cy, bMm, dMm, covMm, stDiaMm, topLayers, botLayers, subTitle) {
                    var B = bMm * dsScale, D = dMm * dsScale;
                    var covS = covMm * dsScale, stDiaS = Math.max(8, stDiaMm) * dsScale;
                    addRectBox('FLOOR_BEAMS', cx, cy, B, D);
                    var stW = Math.max(0.1 * s, B - 2 * (covS + stDiaS * 0.5));
                    var stH = Math.max(0.1 * s, D - 2 * (covS + stDiaS * 0.5));
                    addRectBox('BEAMS', cx, cy, stW, stH);
                    var trBar = drawBeamFaceLayers(cx, cy, B, D, covS, stDiaS, topLayers, true);
                    drawBeamFaceLayers(cx, cy, B, D, covS, stDiaS, botLayers, false);
                    // Draw 135° seismic closing hooks wrapped around top-right corner bar
                    if (trBar) {
                        var hookLen = Math.max(0.32 * s, 10 * stDiaS);
                        addCorner135Hooks('BEAMS', trBar.x, trBar.y, trBar.r + stDiaS * 0.5, hookLen);
                    }
                    addText('MAIN_COL', cx, cy + D * 0.5 + 0.55 * s, txtSecH, subTitle, 0, true, 'ROMANC');
                    addLinearDim(cx - B * 0.5, cy - D * 0.5, cx + B * 0.5, cy - D * 0.5, cx, cy - D * 0.5 - 0.85 * s, false, String(Math.round(bMm)));
                    addLinearDim(cx - B * 0.5, cy - D * 0.5, cx - B * 0.5, cy + D * 0.5, cx - B * 0.5 - 0.85 * s, cy, true, String(Math.round(dMm)));
                    track(cx + B * 0.5 + 1.0 * s, cy + D * 0.5 + 1.0 * s);
                    track(cx - B * 0.5 - 1.2 * s, cy - D * 0.5 - 1.2 * s);
                }
                function formatLayerStr(layers) {
                    return (layers && layers.length) ? layers.map(function (l) { return l.count + 'Y' + l.dia; }).join(' + ') : 'None';
                }

                // Collect unique beam marks on this level
                var seenBM = Object.create(null);
                var uniqBeams = [];
                pl.mainBeams.concat(pl.secBeams).forEach(function (b) {
                    if (!b.designMark || !b.designDetail || seenBM[b.designMark]) return;
                    seenBM[b.designMark] = true;
                    uniqBeams.push(b.designDetail);
                });
                uniqBeams.sort(function (a, b) { return String(a.beamMark).localeCompare(String(b.beamMark), undefined, { numeric: true }); });

                // Collect unique column marks on this level
                var seenCM = Object.create(null);
                var uniqCols = [];
                pl.cols.forEach(function (c) {
                    if (!c.designMark || !c.designDetail || seenCM[c.designMark]) return;
                    seenCM[c.designMark] = true;
                    uniqCols.push(c.designDetail);
                });
                uniqCols.sort(function (a, b) { return String(a.columnMark).localeCompare(String(b.columnMark), undefined, { numeric: true }); });

                var secStartX = rightX + padGrid * 2 + bubbleR * 3 + 4.0 * s;
                var curSecY = topY;
                var maxSecX = secStartX;

                if (!columnsOnly && showBeamSections && uniqBeams.length > 0) {
                    addText('MAIN_COL', secStartX, curSecY + 1.2 * s, txtTitle * 0.85, '%%UBEAM CROSS-SECTIONS — ' + pl.levelName.toUpperCase() + ' (NOT TO PLAN SCALE, DIMS IN MM)', 0, false, 'ROMANC');
                    curSecY -= 0.8 * s;
                    uniqBeams.forEach(function (bd) {
                        var bMm = Number(bd.bMm) || 300;
                        var dMm = Number(bd.dMm) || 600;
                        var covMm = Number(bd.coverMm) || 40;
                        var stDia = Number(bd.stirrupDia) || 8;
                        var topC = bd.topCommonLayers || [];
                        var botC = bd.botCommonLayers || [];
                        var exS = bd.topStartExtraLayers || [];
                        var exE = bd.topEndExtraLayers || [];
                        var exMid = bd.botMidExtraLayers || [];
                        var sameEnds = formatLayerStr(exS) === formatLayerStr(exE);
                        var secList = [];
                        if (sameEnds) {
                            secList.push({ title: 'END SECTION', top: topC.concat(exS), bot: botC });
                            secList.push({ title: 'MIDSPAN SECTION', top: topC, bot: botC.concat(exMid) });
                        } else {
                            secList.push({ title: 'START END', top: topC.concat(exS), bot: botC });
                            secList.push({ title: 'MIDSPAN', top: topC, bot: botC.concat(exMid) });
                            secList.push({ title: 'RIGHT END', top: topC.concat(exE), bot: botC });
                        }
                        var B = bMm * dsScale, D = dMm * dsScale;
                        var stepX = Math.max(4.8 * s, B + 2.8 * s);
                        var rowH = Math.max(8.8 * s, D + 5.2 * s);
                        var topBoxY = curSecY;
                        var cy = topBoxY - 2.35 * s - D * 0.5;
                        // Neat border header with generous top & left padding INSIDE the frame
                        addText('MAIN_COL', secStartX + 0.45 * s, topBoxY - 0.72 * s, txtSecH * 1.1, bd.beamMark + '  (' + Math.round(bMm) + 'x' + Math.round(dMm) + ' mm)   [Members: ' + String(bd.memberIds || '').slice(0, 40) + ']', 0, false, 'ROMANC');
                        secList.forEach(function (sec, idx) {
                            var cx = secStartX + 1.9 * s + B * 0.5 + idx * stepX;
                            drawBeamSection(cx, cy, bMm, dMm, covMm, stDia, sec.top, sec.bot, sec.title);
                        });
                        var tx = secStartX + 1.9 * s + secList.length * stepX + 0.25 * s;
                        var ty = topBoxY - 2.15 * s, dy = 0.64 * s;
                        addText('TEXT', tx, ty, txtSecSub, 'SIZE: ' + Math.round(bMm) + ' x ' + Math.round(dMm) + ' mm  |  COVER: ' + Math.round(covMm) + ' mm', 0, false, 'ROMANC');
                        addText('TEXT', tx, ty - dy, txtSecSub, 'TOP CONT.: ' + (bd.commonTopBars || '—'), 0, false, 'ROMANC');
                        addText('TEXT', tx, ty - dy * 2, txtSecSub, 'BOT CONT.: ' + (bd.commonBottomBars || '—'), 0, false, 'ROMANC');
                        addText('TEXT', tx, ty - dy * 3, txtSecSub, 'EXTRA TOP (S / E): ' + (bd.topStartExtra || 'None') + ' / ' + (bd.topEndExtra || 'None'), 0, false, 'ROMANC');
                        addText('TEXT', tx, ty - dy * 4, txtSecSub, 'EXTRA BOT (MID): ' + (bd.botMidExtra || 'None'), 0, false, 'ROMANC');
                        addText('TEXT', tx, ty - dy * 5, txtSecSub, 'STIRRUPS: ' + bd.stirrupLegs + 'L-T' + stDia + ' @ ' + (bd.sEnd || '—') + (bd.sMid && bd.sMid !== bd.sEnd ? (' / ' + bd.sMid) : '') + ' mm c/c', 0, false, 'ROMANC');
                        addText(bd.statusClass === 'err' ? 'REINF_TEXT' : 'TEXT', tx, ty - dy * 6, txtSecSub, 'STATUS: ' + (bd.status || ''), 0, false, 'ROMANC');
                        var endBoxX = tx + 11.8 * s;
                        addRectBox('FORMAT', (secStartX + endBoxX) * 0.5, topBoxY - rowH * 0.5, endBoxX - secStartX, rowH);
                        if (endBoxX > maxSecX) maxSecX = endBoxX;
                        track(endBoxX + 0.5 * s, topBoxY - rowH);
                        curSecY -= (rowH + 0.55 * s);
                    });
                    curSecY -= 1.2 * s;
                }

                if (showColSections && uniqCols.length > 0) {
                    addText('MAIN_COL', secStartX, curSecY + 0.6 * s, txtTitle * 0.85, '%%UCOLUMN CROSS-SECTIONS — ' + pl.levelName.toUpperCase() + ' (NOT TO PLAN SCALE, DIMS IN MM)', 0, false, 'ROMANC');
                    curSecY -= 0.9 * s;
                    var colCols = 2;
                    var colCellW = 14.5 * s;
                    var colCellH = 8.2 * s;
                    uniqCols.forEach(function (cd, idx) {
                        var gc = idx % colCols, gr = Math.floor(idx / colCols);
                        var bx0 = secStartX + gc * colCellW;
                        var by0 = curSecY - gr * colCellH;
                        var dims = cd.dims || { shape: 'rectangular', b: 400, d: 400, dia: 400 };
                        var isCirc = dims.shape === 'circular';
                        var bMm = isCirc ? dims.dia : dims.b;
                        var dMm = isCirc ? dims.dia : dims.d;
                        var covMm = Number(cd.coverMm) || 40;
                        var tieDia = Number(cd.tieDia) || 8;
                        var B = bMm * dsScale, D = dMm * dsScale;
                        var cx = bx0 + 2.6 * s + B * 0.35;
                        var cy = by0 - colCellH * 0.52;
                        var barList = [];
                        var bMatch = String(cd.selectedBars || '').match(/(\d+)\s*Y\s*(\d+)/i);
                        var nBars = bMatch ? parseInt(bMatch[1], 10) : 0;
                        var dbMm = bMatch ? parseInt(bMatch[2], 10) : 16;
                        for (var bi = 0; bi < nBars; bi++) barList.push(dbMm);

                        addText('MAIN_COL', bx0 + 0.35 * s, by0 - 0.55 * s, txtSecH, cd.columnMark + '  (Member #' + cd.memberId + ', EL ' + cd.levelName + ')', 0, false, 'ROMANC');
                        var covS = covMm * dsScale, tS = tieDia * dsScale;
                        if (isCirc) {
                            var cr = B * 0.5;
                            addCircle('COLUMNS', cx, cy, cr);
                            var tr = Math.max(0.1 * s, cr - covS - tS * 0.5);
                            addCircle('BEAMS', cx, cy, tr);
                            var br = Math.max(0.1 * s, tr - tS * 0.5 - (dbMm * 0.5) * dsScale);
                            for (var ci = 0; ci < barList.length; ci++) {
                                var ang = (2 * Math.PI * ci) / barList.length;
                                addBarDot(cx + br * Math.cos(ang), cy + br * Math.sin(ang), barList[ci]);
                            }
                            addLinearDim(cx - cr, cy - cr, cx + cr, cy - cr, cx, cy - cr - 0.75 * s, false, 'DIA ' + Math.round(bMm));
                        } else {
                            addRectBox('COLUMNS', cx, cy, B, D);
                            var tw = Math.max(0.1 * s, B - 2 * (covS + tS * 0.5));
                            var th = Math.max(0.1 * s, D - 2 * (covS + tS * 0.5));
                            addRectBox('BEAMS', cx, cy, tw, th);
                            var ly = cd.layout;
                            var nb = ly && ly.barsAlongB >= 2 ? ly.barsAlongB : 2;
                            var nd = ly && ly.barsAlongD >= 2 ? ly.barsAlongD : 2;
                            if (2 * (nb + nd) - 4 === barList.length) {
                                var inset = covS + tS + (dbMm * 0.5) * dsScale;
                                var xL = cx - B * 0.5 + inset, xR = cx + B * 0.5 - inset;
                                var yB = cy - D * 0.5 + inset, yT = cy + D * 0.5 - inset;
                                var ptsC = [];
                                for (var i1 = 0; i1 < nb; i1++) ptsC.push([xL + (xR - xL) * i1 / (nb - 1), yB]);
                                for (var i2 = 1; i2 < nd - 1; i2++) ptsC.push([xR, yB + (yT - yB) * i2 / (nd - 1)]);
                                for (var i3 = nb - 1; i3 >= 0; i3--) ptsC.push([xL + (xR - xL) * i3 / (nb - 1), yT]);
                                for (var i4 = nd - 2; i4 >= 1; i4--) ptsC.push([xL, yB + (yT - yB) * i4 / (nd - 1)]);
                                ptsC.forEach(function (pt, pIdx) { addBarDot(pt[0], pt[1], barList[pIdx] || dbMm); });
                                var rBarC = Math.max(0.06 * s, (dbMm * 0.5) * dsScale);
                                var rWrapC = rBarC + tS * 0.5;
                                var hkC = Math.max(0.28 * s, Math.min(0.45 * s, Math.min(tw, th) * 0.14));
                                // Closing 135° seismic hooks on perimeter tie around top-right corner bar
                                addCorner135Hooks('BEAMS', xR, yT, rWrapC, hkC);
                                // Internal cross-ties wrapped cleanly AROUND the outer face of each intermediate bar (never through bar center!)
                                var step = (crossTieRule === 'every') ? 1 : 2;
                                for (var xb = 1; xb < nb - 1; xb += step) {
                                    var xx = xL + (xR - xL) * xb / (nb - 1);
                                    addVertWrappedCrossTie('REINF_TEXT', xx, yB, yT, rWrapC, hkC);
                                }
                                for (var xd = 1; xd < nd - 1; xd += step) {
                                    var yy = yB + (yT - yB) * xd / (nd - 1);
                                    addHorizWrappedCrossTie('REINF_TEXT', yy, xL, xR, rWrapC, hkC);
                                }
                            }
                            addLinearDim(cx - B * 0.5, cy - D * 0.5, cx + B * 0.5, cy - D * 0.5, cx, cy - D * 0.5 - 0.75 * s, false, String(Math.round(bMm)));
                            addLinearDim(cx - B * 0.5, cy - D * 0.5, cx - B * 0.5, cy + D * 0.5, cx - B * 0.5 - 0.75 * s, cy, true, String(Math.round(dMm)));
                        }
                        var ctx = bx0 + Math.max(5.8 * s, B + 2.4 * s);
                        var cty = by0 - 2.0 * s, cdy = 0.65 * s;
                        addText('TEXT', ctx, cty, txtSecSub, 'SIZE: ' + (isCirc ? ('DIA ' + Math.round(bMm)) : (Math.round(bMm) + ' x ' + Math.round(dMm))) + ' mm', 0, false, 'ROMANC');
                        addText('TEXT', ctx, cty - cdy, txtSecSub, 'COVER: ' + Math.round(covMm) + ' mm', 0, false, 'ROMANC');
                        addText('TEXT', ctx, cty - cdy * 2, txtSecSub, 'MAIN: ' + (cd.selectedBars || '—') + ' (' + (cd.steelPct !== null ? cd.steelPct + '%' : '—') + ')', 0, false, 'ROMANC');
                        addText('TEXT', ctx, cty - cdy * 3, txtSecSub, 'TIES: ' + (cd.tieLabel || '—'), 0, false, 'ROMANC');
                        addText('TEXT', ctx, cty - cdy * 4, txtSecSub, 'X-TIES: ' + (cd.crossTieNote || '—'), 0, false, 'ROMANC');
                        if (cd.loMm) addText('TEXT', ctx, cty - cdy * 5, txtSecSub, 'END ZONE lo = ' + cd.loMm + ' mm', 0, false, 'ROMANC');
                        addRectBox('FORMAT', bx0 + colCellW * 0.5, by0 - colCellH * 0.5, colCellW - 0.4 * s, colCellH - 0.4 * s);
                        if (bx0 + colCellW > maxSecX) maxSecX = bx0 + colCellW;
                        track(bx0 + colCellW + 0.5 * s, by0 - colCellH);
                    });
                }
                if (maxSecX > extraRightX) extraRightX = maxSecX + 5.0 * s;
            }

            curOffsetX += Math.max(spanX + padGrid * 2 + bubbleR * 4 + 5.0 * s, (extraRightX - leftX) + 5.0 * s);
        });

        var dimStyleEntries = [
            // GAU_DIM-100 (primary template style: red dim/ext lines, green text, 0 decimals)
            ['GAU_DIM-100', dimScaleStr, '2.5', '1.25', '1.5', '2.5', '1.0', '1', '1', '3', '0', '1'],
            // GAU_DIM-50
            ['GAU_DIM-50', (unit === 'mm') ? '50.0' : '0.05', '2.0', '1.25', '1.5', '2.5', '1.0', '1', '1', '3', '0', '1'],
            // GAU_DIM-25
            ['GAU_DIM-25', (unit === 'mm') ? '25.0' : '0.025', '2.0', '1.25', '1.5', '2.5', '1.0', '1', '1', '3', '0', '1'],
            // PH_FLOOR_PLAN_DIM
            ['PH_FLOOR_PLAN_DIM', dimScaleStr, '3.0', '1.25', '1.5', '2.5', '1.0', '4', '9', '3', '0', '1'],
            // STANDARD
            ['STANDARD', '2.0', '2.0', '1.0', '1.0', '1.25', '1.0', '0', '0', '0', '2', '1']
        ].map(function (ds) {
            // Exact canonical AutoCAD R12 (AC1009) DIMSTYLE group sequence
            return [
                '0', 'DIMSTYLE',
                '2', ds[0], '70', '0',
                '3', '', '4', '', '5', '', '6', '', '7', '',
                '40', ds[1], '41', ds[2], '42', ds[3], '43', '0.0', '44', ds[4],
                '45', '0.0', '46', '0.0', '47', '0.0', '48', '0.0',
                '140', ds[5], '141', '1.0', '142', '0.0', '143', '25.4',
                '144', '1.0', '145', '0.0', '146', '1.0', '147', ds[6],
                '71', '0', '72', '0', '73', '0', '74', '0',
                '75', '0', '76', '0', '77', ds[11], '78', '0',
                '170', '0', '171', '2', '172', '0', '173', '0', '174', '0', '175', '0',
                '176', ds[7], '177', ds[8], '178', ds[9]
            ].join('\n');
        });

        // Assemble valid R12 (AC1009) DXF matching PE-DG-434-673-C035_R0_(Floor_Beams).dwg template
        var dxf = [
            '0', 'SECTION', '2', 'HEADER',
            '9', '$ACADVER', '1', 'AC1009',
            '9', '$EXTMIN', '10', fmtN(extMinX, 2), '20', fmtN(extMinY, 2), '30', '0',
            '9', '$EXTMAX', '10', fmtN(extMaxX, 2), '20', fmtN(extMaxY, 2), '30', '0',
            '9', '$LTSCALE', '40', ltScaleStr,
            '9', '$TEXTSTYLE', '7', 'ROMANC',
            '9', '$DIMTXSTY', '7', 'ROMANC',
            '9', '$DIMSTYLE', '2', dimStyleName,
            '9', '$DIMSCALE', '40', dimScaleStr,
            '9', '$DIMTXT', '40', '2.5',
            '9', '$DIMASZ', '40', '2.5',
            '9', '$DIMEXO', '40', '1.25',
            '9', '$DIMEXE', '40', '1.5',
            '9', '$DIMGAP', '40', '1.0',
            '9', '$DIMDEC', '70', (unit === 'mm') ? '0' : '2',
            '9', '$DIMTAD', '70', '1',
            '9', '$DIMCLRD', '70', '1',
            '9', '$DIMCLRE', '70', '1',
            '9', '$DIMCLRT', '70', '3',
            '0', 'ENDSEC',
            '0', 'SECTION', '2', 'TABLES',
            '0', 'TABLE', '2', 'LTYPE', '70', '5',
            '0', 'LTYPE', '2', 'CONTINUOUS', '70', '0', '3', 'Solid line', '72', '65', '73', '0', '40', '0.0',
            '0', 'LTYPE', '2', 'CENTER', '70', '0', '3', '____ _ ____ _ ____', '72', '65', '73', '4', '40', '2.0', '49', '1.25', '49', '-0.25', '49', '0.25', '49', '-0.25',
            '0', 'LTYPE', '2', 'CENTER2', '70', '0', '3', 'Center (.5x) ___ _ ___', '72', '65', '73', '4', '40', '1.0', '49', '0.625', '49', '-0.125', '49', '0.125', '49', '-0.125',
            '0', 'LTYPE', '2', 'HIDDEN', '70', '0', '3', '_ _ _ _ _ _', '72', '65', '73', '2', '40', '0.375', '49', '0.25', '49', '-0.125',
            '0', 'LTYPE', '2', 'DASHED', '70', '0', '3', '__ __ __ __', '72', '65', '73', '2', '40', '0.75', '49', '0.5', '49', '-0.25',
            '0', 'ENDTAB',
            '0', 'TABLE', '2', 'LAYER', '70', '15',
            '0', 'LAYER', '2', 'GRID', '70', '0', '62', '8', '6', 'CENTER',
            '0', 'LAYER', '2', 'GRID_TEXT', '70', '0', '62', '2', '6', 'CONTINUOUS',
            '0', 'LAYER', '2', 'COLUMNS', '70', '0', '62', '2', '6', 'CONTINUOUS',
            '0', 'LAYER', '2', 'RCC_HATCH', '70', '0', '62', '63', '6', 'CONTINUOUS',
            '0', 'LAYER', '2', 'MAIN_COL', '70', '0', '62', '3', '6', 'CONTINUOUS',
            '0', 'LAYER', '2', 'FLOOR_BEAMS', '70', '0', '62', '4', '6', 'CONTINUOUS',
            '0', 'LAYER', '2', 'BEAMS', '70', '0', '62', '2', '6', 'CONTINUOUS',
            '0', 'LAYER', '2', 'CL', '70', '0', '62', '8', '6', 'CENTER',
            '0', 'LAYER', '2', 'FLOOR_SLAB', '70', '0', '62', '8', '6', 'HIDDEN',
            '0', 'LAYER', '2', 'DIM', '70', '0', '62', '3', '6', 'CONTINUOUS',
            '0', 'LAYER', '2', 'TEXT', '70', '0', '62', '3', '6', 'CONTINUOUS',
            '0', 'LAYER', '2', 'FORMAT', '70', '0', '62', '7', '6', 'CONTINUOUS',
            '0', 'LAYER', '2', 'H', '70', '0', '62', '7', '6', 'HIDDEN',
            '0', 'LAYER', '2', 'FOUNDATIONS', '70', '0', '62', '4', '6', 'CONTINUOUS',
            '0', 'LAYER', '2', 'REINF_TEXT', '70', '0', '62', '1', '6', 'CONTINUOUS',
            '0', 'ENDTAB',
            '0', 'TABLE', '2', 'STYLE', '70', '7',
            '0', 'STYLE', '2', 'STANDARD', '70', '0', '40', '0.0', '41', '1.0', '50', '0.0', '71', '0', '42', fmtN(txtH, 2), '3', 'romanc.shx', '4', '',
            '0', 'STYLE', '2', 'ROMANS', '70', '0', '40', '0.0', '41', '1.0', '50', '0.0', '71', '0', '42', fmtN(txtSm, 2), '3', 'romanc.shx', '4', '',
            '0', 'STYLE', '2', 'SIMPLEX', '70', '0', '40', '0.0', '41', '1.0', '50', '0.0', '71', '0', '42', fmtN(txtH, 2), '3', 'romanc.shx', '4', '',
            '0', 'STYLE', '2', 'DIM_FONT', '70', '0', '40', '0.0', '41', '1.0', '50', '0.0', '71', '0', '42', fmtN(txtSm, 2), '3', 'romanc.shx', '4', '',
            '0', 'STYLE', '2', 'ROMANC', '70', '0', '40', '0.0', '41', '1.0', '50', '0.0', '71', '0', '42', fmtN(txtBubble, 2), '3', 'romanc.shx', '4', '',
            '0', 'STYLE', '2', 'COMPLEX', '70', '0', '40', '0.0', '41', '1.0', '50', '0.0', '71', '0', '42', fmtN(txtTitle, 2), '3', 'romanc.shx', '4', '',
            '0', 'STYLE', '2', 'ROMANT', '70', '0', '40', '0.0', '41', '1.0', '50', '0.0', '71', '0', '42', fmtN(txtTitle, 2), '3', 'romanc.shx', '4', '',
            '0', 'ENDTAB',
            '0', 'TABLE', '2', 'DIMSTYLE', '70', String(dimStyleEntries.length),
            dimStyleEntries.join('\n'),
            '0', 'ENDTAB',
            '0', 'ENDSEC',
            '0', 'SECTION', '2', 'BLOCKS',
            dimBlocks.join('\n'),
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
        var columnsOnly = Boolean(o.columnsOnly);
        var showBeamLabels = !columnsOnly && (o.showBeamLabels !== false);
        var showSecSpacing = !columnsOnly && (o.showSecSpacing !== false);
        var showSlabs = !columnsOnly && (o.showSlabs !== false);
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
        if (!columnsOnly) {
            pl.mainBeams.forEach(function (bm) { drawBeamSvg(bm, '#15803d'); });
            pl.secBeams.forEach(function (bm) { drawBeamSvg(bm, '#ea580c'); });
        }
        if (showBeamLabels) {
            var useDesignMarksSvg = Boolean(o.useDesignMarks);
            pl.mainLabelBeams.forEach(function (b) {
                var mx = (b.x1 + b.x2) * 0.5, mz = (b.z1 + b.z2) * 0.5;
                var tx = b.isVert ? mx - 0.28 * s : mx, tz = b.isVert ? mz : mz - 0.28 * s;
                var lbl = (useDesignMarksSvg && b.designMark) ? (b.designMark + ' (' + b.widthMm + '×' + b.depthMm + ')') : ('B ' + b.widthMm + '×' + b.depthMm);
                parts.push('<text x="' + fmtN(tx, 1) + '" y="' + fmtN(tz, 1) + '" text-anchor="middle" font-size="' + fmtN(fs * 0.78, 1) + '" font-weight="600" fill="#14532d"' + (b.isVert ? (' transform="rotate(-90 ' + fmtN(tx, 1) + ' ' + fmtN(tz, 1) + ')"') : '') + '>' + escXml(lbl) + '</text>');
            });
            pl.secLabelBeams.forEach(function (b) {
                var mx = (b.x1 + b.x2) * 0.5, mz = (b.z1 + b.z2) * 0.5;
                var tx = b.isVert ? mx - 0.26 * s : mx, tz = b.isVert ? mz : mz - 0.26 * s;
                var lbl = (useDesignMarksSvg && b.designMark) ? (b.designMark + ' (' + b.widthMm + '×' + b.depthMm + ')') : ('SB ' + b.widthMm + '×' + b.depthMm);
                parts.push('<text x="' + fmtN(tx, 1) + '" y="' + fmtN(tz, 1) + '" text-anchor="middle" font-size="' + fmtN(fs * 0.74, 1) + '" font-weight="600" fill="#9a3412"' + (b.isVert ? (' transform="rotate(-90 ' + fmtN(tx, 1) + ' ' + fmtN(tz, 1) + ')"') : '') + '>' + escXml(lbl) + '</text>');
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
                    var clSvg = (o.useDesignMarks && c.designMark) ? (c.designMark + ' (Ø' + Math.round(c.diaMm) + ')') : ('Ø' + Math.round(c.diaMm));
                    parts.push('<text x="' + fmtN(c.x + cr + 0.12 * s, 1) + '" y="' + fmtN(c.z - cr, 1) + '" font-size="' + fmtN(fs * 0.7, 1) + '" font-weight="600" fill="#0c4a6e">' + escXml(clSvg) + '</text>');
                }
            } else {
                var pts = columnRectCorners(c, function (z) { return z; });
                var ptStr = pts.map(function (p) { return fmtN(p.x, 1) + ',' + fmtN(p.y, 1); }).join(' ');
                parts.push('<polygon points="' + ptStr + '" fill="#0284c7" stroke="#0c4a6e" stroke-width="' + fmtN(sw * 1.1, 2) + '"/>');
                if (showColLabels) {
                    var rlSvg = (o.useDesignMarks && c.designMark) ? (c.designMark + ' (' + c.dimXMm + '×' + c.dimZMm + ')') : (c.dimXMm + '×' + c.dimZMm);
                    parts.push('<text x="' + fmtN(c.x + c.wDraw * 0.65, 1) + '" y="' + fmtN(c.z - c.dDraw * 0.55, 1) + '" font-size="' + fmtN(fs * 0.7, 1) + '" font-weight="600" fill="#0c4a6e">' + escXml(rlSvg) + '</text>');
                }
            }
        });
        // Title
        parts.push('<text x="' + fmtN((pl.minX + pl.maxX) * 0.5, 1) + '" y="' + fmtN(pl.maxZ + padGrid + bubbleR * 3.1, 1) + '" text-anchor="middle" font-size="' + fmtN(fs * 1.25, 1) + '" font-weight="700" fill="#0f172a">' + escXml(pl.levelName.toUpperCase()) + (columnsOnly ? ' — COLUMN LAYOUT PLAN (TOC ' : ' — FRAMING PLAN (TOC ') + (pl.elevM >= 0 ? '+' : '') + pl.elevM.toFixed(3) + ' m)</text>');
        parts.push('</svg>');
        return parts.join('');
    };

    global.DxfGenerator = DxfGenerator;
})(typeof window !== 'undefined' ? window : globalThis);
