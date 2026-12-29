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

    // ---- Built-in / Custom DXF Template Support (Option 2: R12 / AC1009 Merger) ----
    var _SKIP_META_BLOCKS = {
        CADCRAFT_DIMSTYLES: true,
        CADCRAFT_PLOTSTYLES: true,
        CADCRAFT_SESSION: true
    };
    var _COORD_PAIRS = [['10', '20'], ['11', '21'], ['12', '22'], ['13', '23'], ['14', '24'], ['15', '25'], ['16', '26']];

    function parseDxfPairs(raw) {
        var lines = String(raw || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
        var pairs = [];
        for (var i = 0; i + 1 < lines.length; i += 2) {
            pairs.push([lines[i].trim(), lines[i + 1]]);
        }
        return pairs;
    }

    function parseTemplateDxf(raw) {
        if (!raw || typeof raw !== 'string') return null;
        var sample = raw.slice(0, 4096);
        if (sample.indexOf('SECTION') === -1 || sample.indexOf('EOF') === -1 && raw.indexOf('EOF') === -1) return null;
        var pairs = parseDxfPairs(raw);
        if (pairs.length < 20) return null;

        var header = Object.create(null); // varName -> [[code,val],...]
        var tables = { LTYPE: [], LAYER: [], STYLE: [], DIMSTYLE: [] };
        var namedBlocks = []; // [{ name, rawPairs }]
        var anonBlocks = Object.create(null); // '*D1' -> { name, headerPairs, ents: [{type, pairs}] }
        var entities = []; // [{ type, pairs }]
        var maxAnonD = 0;
        var texts = [];

        var i = 0;
        while (i < pairs.length) {
            if (pairs[i][0] === '0' && pairs[i][1] === 'SECTION' && i + 1 < pairs.length && pairs[i + 1][0] === '2') {
                var secName = pairs[i + 1][1].trim();
                i += 2;
                if (secName === 'HEADER') {
                    var curVar = null;
                    while (i < pairs.length && !(pairs[i][0] === '0' && pairs[i][1] === 'ENDSEC')) {
                        if (pairs[i][0] === '9') {
                            curVar = pairs[i][1].trim();
                            if (!header[curVar]) header[curVar] = [];
                        } else if (curVar) {
                            header[curVar].push(pairs[i]);
                        }
                        i++;
                    }
                } else if (secName === 'TABLES') {
                    var curTab = null;
                    var curRec = null;
                    while (i < pairs.length && !(pairs[i][0] === '0' && pairs[i][1] === 'ENDSEC')) {
                        var tc = pairs[i][0], tv = pairs[i][1].trim();
                        if (tc === '0' && tv === 'TABLE' && i + 1 < pairs.length && pairs[i + 1][0] === '2') {
                            curTab = pairs[i + 1][1].trim();
                            curRec = null;
                            i += 2;
                            continue;
                        }
                        if (tc === '0' && tv === 'ENDTAB') {
                            if (curTab && curRec && tables[curTab]) tables[curTab].push(curRec);
                            curTab = null;
                            curRec = null;
                            i++;
                            continue;
                        }
                        if (curTab && tables[curTab]) {
                            if (tc === '0' && tv === curTab) {
                                if (curRec) tables[curTab].push(curRec);
                                curRec = { name: '', pairs: [pairs[i]] };
                            } else if (curRec) {
                                curRec.pairs.push(pairs[i]);
                                if (tc === '2' && !curRec.name) curRec.name = tv;
                            }
                        }
                        i++;
                    }
                } else if (secName === 'BLOCKS') {
                    while (i < pairs.length && !(pairs[i][0] === '0' && pairs[i][1] === 'ENDSEC')) {
                        if (pairs[i][0] === '0' && pairs[i][1].trim() === 'BLOCK') {
                            var blkName = '';
                            var headerPairs = [pairs[i]];
                            i++;
                            while (i < pairs.length && pairs[i][0] !== '0') {
                                headerPairs.push(pairs[i]);
                                if (pairs[i][0] === '2' && !blkName) blkName = pairs[i][1].trim();
                                i++;
                            }
                            var bEnts = [];
                            var rawBlkPairs = headerPairs.slice();
                            while (i < pairs.length && !(pairs[i][0] === '0' && (pairs[i][1].trim() === 'ENDBLK' || pairs[i][1].trim() === 'ENDSEC'))) {
                                var eType = pairs[i][1].trim();
                                var ePairs = [pairs[i]];
                                rawBlkPairs.push(pairs[i]);
                                i++;
                                while (i < pairs.length && pairs[i][0] !== '0') {
                                    ePairs.push(pairs[i]);
                                    rawBlkPairs.push(pairs[i]);
                                    i++;
                                }
                                bEnts.push({ type: eType, pairs: ePairs });
                            }
                            if (i < pairs.length && pairs[i][0] === '0' && pairs[i][1].trim() === 'ENDBLK') {
                                rawBlkPairs.push(pairs[i]);
                                i++;
                                while (i < pairs.length && pairs[i][0] !== '0') {
                                    rawBlkPairs.push(pairs[i]);
                                    i++;
                                }
                            }
                            var dMatch = blkName.match(/^\*D(\d+)$/);
                            if (dMatch) {
                                maxAnonD = Math.max(maxAnonD, parseInt(dMatch[1], 10));
                                anonBlocks[blkName] = { name: blkName, headerPairs: headerPairs, ents: bEnts };
                            } else if (blkName && blkName.charAt(0) !== '*' && !_SKIP_META_BLOCKS[blkName.toUpperCase()]) {
                                namedBlocks.push({ name: blkName, rawPairs: rawBlkPairs });
                            }
                            continue;
                        }
                        i++;
                    }
                } else if (secName === 'ENTITIES') {
                    while (i < pairs.length && !(pairs[i][0] === '0' && pairs[i][1] === 'ENDSEC')) {
                        if (pairs[i][0] === '0') {
                            var et = pairs[i][1].trim();
                            var ep = [pairs[i]];
                            i++;
                            while (i < pairs.length && pairs[i][0] !== '0') {
                                ep.push(pairs[i]);
                                i++;
                            }
                            if (et !== 'VIEWPORT') {
                                entities.push({ type: et, pairs: ep });
                                if (et === 'TEXT') {
                                    var txObj = ep.find(function (p) { return p[0] === '1'; });
                                    if (txObj) texts.push(txObj[1]);
                                }
                            }
                            continue;
                        }
                        i++;
                    }
                } else {
                    while (i < pairs.length && !(pairs[i][0] === '0' && pairs[i][1] === 'ENDSEC')) i++;
                }
            }
            i++;
        }

        // Compute tight visual bounding box from geometric entities (excluding DIMENSION dummy defpoints)
        var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        function scanGeom(list, allowDim) {
            list.forEach(function (ent) {
                var ok = (ent.type === 'LINE' || ent.type === 'VERTEX' || ent.type === 'TEXT' ||
                          ent.type === 'ARC' || ent.type === 'CIRCLE' || ent.type === 'SOLID' || ent.type === 'POINT');
                if (!ok && !(allowDim && ent.type === 'MTEXT')) return;
                for (var k = 0; k < ent.pairs.length; k++) {
                    var c = ent.pairs[k][0], v = ent.pairs[k][1];
                    if (c === '10' || c === '11' || c === '12' || c === '13') {
                        var nx = parseFloat(v);
                        if (isFinite(nx) && Math.abs(nx) > 1e-3) { if (nx < minX) minX = nx; if (nx > maxX) maxX = nx; }
                    } else if (c === '20' || c === '21' || c === '22' || c === '23') {
                        var ny = parseFloat(v);
                        if (isFinite(ny) && Math.abs(ny) > 1e-3) { if (ny < minY) minY = ny; if (ny > maxY) maxY = ny; }
                    }
                }
            });
        }
        scanGeom(entities, false);
        Object.keys(anonBlocks).forEach(function (bk) { scanGeom(anonBlocks[bk].ents, false); });
        if (!isFinite(minX)) { minX = 0; minY = 0; maxX = 0; maxY = 0; }

        var acadVer = (header.$ACADVER && header.$ACADVER[0]) ? header.$ACADVER[0][1].trim() : 'AC1009';
        var dimStyle = (header.$DIMSTYLE && header.$DIMSTYLE[0]) ? header.$DIMSTYLE[0][1].trim() : '';
        var ltScale = (header.$LTSCALE && header.$LTSCALE[0]) ? parseFloat(header.$LTSCALE[0][1]) : 1000;
        var hasTypBeamDetails = texts.some(function (t) { return /TYP\.\s*RENF\.\s*DETAILS\s*OF\s*MAIN\s*BEAMS/i.test(t); });

        return {
            acadVer: acadVer,
            isR12: (!acadVer || acadVer === 'AC1009'),
            dimStyle: dimStyle,
            ltScale: isFinite(ltScale) ? ltScale : 1000,
            header: header,
            tables: tables,
            namedBlocks: namedBlocks,
            anonBlocks: anonBlocks,
            maxAnonD: maxAnonD,
            entities: entities,
            texts: texts,
            hasTypBeamDetails: hasTypBeamDetails,
            bbox: { minX: minX, minY: minY, maxX: maxX, maxY: maxY, w: maxX - minX, h: maxY - minY },
            sizeBytes: raw.length
        };
    }

    DxfGenerator.getDefaultTemplate = function () {
        return (global && global.RCC_DEFAULT_DXF_TEMPLATE) ? global.RCC_DEFAULT_DXF_TEMPLATE : null;
    };

    DxfGenerator.inspectTemplate = function (raw, name) {
        var tpl = parseTemplateDxf(raw);
        if (!tpl) return null;
        return {
            name: name || 'Custom.dxf',
            acadVer: tpl.acadVer,
            isR12: tpl.isR12,
            dimStyle: tpl.dimStyle,
            ltypeCount: tpl.tables.LTYPE.length,
            layerCount: tpl.tables.LAYER.length,
            styleCount: tpl.tables.STYLE.length,
            dimStyleCount: tpl.tables.DIMSTYLE.length,
            entityCount: tpl.entities.length,
            namedBlockCount: tpl.namedBlocks.length,
            anonDimCount: Object.keys(tpl.anonBlocks).length,
            hasTypBeamDetails: tpl.hasTypBeamDetails,
            bbox: tpl.bbox,
            sizeBytes: tpl.sizeBytes
        };
    };

    function computeMarkRangeLabel(marks, fallbackPrefix) {
        if (!marks || marks.length === 0) return null;
        var sorted = marks.slice().sort(function (a, b) { return String(a).localeCompare(String(b), undefined, { numeric: true }); });
        if (sorted.length === 1) return String(sorted[0]);
        return String(sorted[0]) + ' TO ' + String(sorted[sorted.length - 1]);
    }

    function replaceTemplateText(str, pl, rows) {
        if (!str || !pl) return str;
        var out = String(str);
        var elSign = pl.elevM >= 0 ? '(+)' : '(-)';
        var elAbs = Math.abs(pl.elevM).toFixed(3);
        out = out.replace(/EL\s*\([+-]\)\s*[\d.]+\s*M/gi, 'EL' + elSign + elAbs + 'M');
        if (/FOR\s+BEAMS\s+MKD\.\s+AS\s+FB\d+\s+TO\s+FB\d+/i.test(out)) {
            var mainMarks = (rows || []).filter(function (r) { return !/^(\*)?SB/i.test(r.rawMark); }).map(function (r) { return r.rawMark; });
            var mRng = computeMarkRangeLabel(mainMarks);
            out = mRng ? out.replace(/FB\d+\s+TO\s+FB\d+/i, mRng) : '(FOR MAIN BEAMS - REFER SCHEDULE TABLE-A)';
        } else if (/FOR\s+BEAMS\s+MKD\.\s+AS\s+SB\d+\s+TO\s+SB\d+/i.test(out)) {
            var secMarks = (rows || []).filter(function (r) { return /^(\*)?SB/i.test(r.rawMark); }).map(function (r) { return r.rawMark; });
            var sRng = computeMarkRangeLabel(secMarks);
            out = sRng ? out.replace(/SB\d+\s+TO\s+SB\d+/i, sRng) : '(FOR SECONDARY BEAMS - REFER SCHEDULE TABLE-A)';
        }
        return out;
    }

    function formatPairs(pairs) {
        var out = [];
        for (var i = 0; i < pairs.length; i++) {
            out.push(pairs[i][0]);
            out.push(pairs[i][1]);
        }
        return out.join('\n');
    }

    function transformTemplateEnt(ent, dx, dy, tplScale, dimMap, pl, rows, trackFn) {
        var t = ent.type;
        var skipXY = (t === 'POLYLINE'); // R12 POLYLINE stores dummy 0,0; actual XY is on VERTEX
        var isGeom = (t === 'LINE' || t === 'VERTEX' || t === 'TEXT' || t === 'ARC' || t === 'CIRCLE' || t === 'SOLID' || t === 'POINT');
        var hasStyle7 = false;
        var newPairs = ent.pairs.map(function (p) {
            var c = p[0], v = p[1];
            if (t === 'DIMENSION' && c === '2' && dimMap && dimMap[v.trim()]) {
                return [c, dimMap[v.trim()]];
            }
            if (t === 'TEXT' && c === '7') {
                hasStyle7 = true;
                return [c, 'ROMANC'];
            }
            if (t === 'TEXT' && c === '1') {
                return [c, replaceTemplateText(v, pl, rows)];
            }
            if (!skipXY) {
                for (var k = 0; k < _COORD_PAIRS.length; k++) {
                    if (c === _COORD_PAIRS[k][0]) {
                        var nx = parseFloat(v);
                        if (isFinite(nx)) {
                            var tx = nx * tplScale + dx;
                            if (trackFn && isGeom && k < 4) trackFn(tx, null);
                            return [c, fmtN(tx, 3)];
                        }
                    } else if (c === _COORD_PAIRS[k][1]) {
                        var ny = parseFloat(v);
                        if (isFinite(ny)) {
                            var ty = ny * tplScale + dy;
                            if (trackFn && isGeom && k < 4) trackFn(null, ty);
                            return [c, fmtN(ty, 3)];
                        }
                    }
                }
            }
            if (tplScale !== 1.0 && (c === '40' || c === '41') && (t === 'TEXT' || t === 'ARC' || t === 'CIRCLE' || t === 'POLYLINE')) {
                var ns = parseFloat(v);
                if (isFinite(ns)) return [c, fmtN(ns * tplScale, 4)];
            }
            return p;
        });
        if (t === 'TEXT' && !hasStyle7) newPairs.push(['7', 'ROMANC']);
        return formatPairs(newPairs);
    }

    function emitTemplateInstance(tpl, targetX, targetTopY, tplScale, pl, rows, allocDimName, trackFn) {
        var dx = targetX - tpl.bbox.minX * tplScale;
        var dy = targetTopY - tpl.bbox.maxY * tplScale;
        var dimMap = Object.create(null);
        var clonedBlocks = [];
        // Clone every referenced *D<k> anonymous block with a fresh unique name
        tpl.entities.forEach(function (ent) {
            if (ent.type !== 'DIMENSION') return;
            var bp = ent.pairs.find(function (p) { return p[0] === '2'; });
            if (!bp) return;
            var oldName = bp[1].trim();
            if (!tpl.anonBlocks[oldName] || dimMap[oldName]) return;
            var newName = allocDimName();
            dimMap[oldName] = newName;
            var blk = tpl.anonBlocks[oldName];
            var hdr = blk.headerPairs.map(function (p) {
                return (p[0] === '2' || p[0] === '3') ? [p[0], newName] : p;
            });
            var blkLines = [formatPairs(hdr)];
            blk.ents.forEach(function (be) {
                blkLines.push(transformTemplateEnt(be, dx, dy, tplScale, null, null, null, trackFn));
            });
            blkLines.push('0\nENDBLK');
            clonedBlocks.push(blkLines.join('\n'));
        });
        var entLines = tpl.entities.map(function (ent) {
            return transformTemplateEnt(ent, dx, dy, tplScale, dimMap, pl, rows, trackFn);
        });
        return {
            blocks: clonedBlocks,
            entities: entLines,
            maxX: targetX + tpl.bbox.w * tplScale,
            minY: targetTopY - tpl.bbox.h * tplScale
        };
    }

    function mergeTableRecords(tplRecords, baseRecords) {
        // Template records win on name match (preserving office colors, linetypes, styles, dimstyles).
        // Base RCC2STD records are appended only if missing from the template.
        var seen = Object.create(null);
        var out = [];
        (tplRecords || []).forEach(function (r) {
            var k = String(r.name || '').toUpperCase();
            if (!k || seen[k]) return;
            seen[k] = true;
            out.push(formatPairs(r.pairs));
        });
        (baseRecords || []).forEach(function (r) {
            var k = String(r.name || '').toUpperCase();
            if (!k || seen[k]) return;
            seen[k] = true;
            out.push(r.raw);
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

        // Link finalised Slab Design Summary marks (S1, S2, ...) when available
        var slabPanelsRef = (o.slabData && Array.isArray(o.slabData.panels))
            ? o.slabData.panels
            : ((dMap && dMap.slabData && Array.isArray(dMap.slabData.panels)) ? dMap.slabData.panels : []);
        if (slabPanelsRef.length) {
            var lvPanels = slabPanelsRef.filter(function (sp) {
                return (sp.levelId && levelMeta.id && sp.levelId === levelMeta.id) ||
                       String(sp.levelName || '').toLowerCase() === String(levelMeta.name || '').toLowerCase();
            });
            slabs.forEach(function (sl) {
                var cxM = ((sl.x1 + sl.x2) * 0.5) / scale;
                var czM = ((sl.z1 + sl.z2) * 0.5) / scale;
                var hit = lvPanels.find(function (sp) {
                    return isFinite(sp.x1M) && isFinite(sp.x2M) && isFinite(sp.z1M) && isFinite(sp.z2M) &&
                        cxM >= sp.x1M - 0.15 && cxM <= sp.x2M + 0.15 && czM >= sp.z1M - 0.15 && czM <= sp.z2M + 0.15;
                });
                if (!hit && sl.bayId) {
                    hit = lvPanels.find(function (sp) { return sp.panelKey && sp.panelKey === sl.bayId; });
                }
                if (hit) {
                    sl.designMark = hit.mark;
                    sl.designDetail = hit;
                }
            });
        }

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

        // Active DXF template (Option 2: built-in TEMPLATE.dxf by default, or user-uploaded custom .DXF)
        var useTemplate = (o.useTemplate !== false);
        var tplRaw = null;
        if (useTemplate) {
            if (typeof o.templateRaw === 'string' && o.templateRaw.length > 0) tplRaw = o.templateRaw;
            else if (DxfGenerator.getDefaultTemplate() && DxfGenerator.getDefaultTemplate().raw) tplRaw = DxfGenerator.getDefaultTemplate().raw;
        }
        var tpl = null;
        if (tplRaw) {
            try { tpl = parseTemplateDxf(tplRaw); } catch (e) { tpl = null; }
        }
        var tplScale = (unit === 'mm') ? 1.0 : 0.001;
        var tplInsertedInBeamSummary = false;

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
        function isBeamOnMainGrid(b, pl) {
            if (!pl) return false;
            var tol = (pl.unit === 'mm') ? 15.0 : 0.015;
            var isHoriz = Math.abs(b.z2 - b.z1) <= tol;
            var isVert = Math.abs(b.x2 - b.x1) <= tol;
            if (isHoriz) {
                var zMid = (b.z1 + b.z2) * 0.5;
                return (pl.zGrids || []).some(function (g) { return !g.isAdd && Math.abs(g.pos - zMid) <= tol; });
            }
            if (isVert) {
                var xMid = (b.x1 + b.x2) * 0.5;
                return (pl.xGrids || []).some(function (g) { return !g.isAdd && Math.abs(g.pos - xMid) <= tol; });
            }
            return false;
        }
        function addBeamDouble(layer, b, ox, toPlanY, pl) {
            var x1 = b.x1 + ox, y1 = toPlanY(b.z1);
            var x2 = b.x2 + ox, y2 = toPlanY(b.z2);
            var dx = x2 - x1, dy = y2 - y1;
            var len = Math.sqrt(dx * dx + dy * dy);
            if (len < 1e-4) return;
            var nx = (-dy / len) * (b.wDraw * 0.5);
            var ny = (dx / len) * (b.wDraw * 0.5);
            addLine(layer, x1 + nx, y1 + ny, x2 + nx, y2 + ny);
            addLine(layer, x1 - nx, y1 - ny, x2 - nx, y2 - ny);
            // Draw beam centerline ONLY when beam is NOT along a main grid, using crisp CENTER2 linetype
            if (!isBeamOnMainGrid(b, pl)) {
                addLine('CL', x1, y1, x2, y2, 'CENTER2');
            }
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

        var showBeamSummary = !columnsOnly && Boolean(o.showBeamSummary || o.beamSummaryOnly);
        var beamSummaryOnly = Boolean(o.beamSummaryOnly);

        function collectBeamSummaryRows(pl) {
            var seen = Object.create(null);
            var out = [];
            (pl.mainBeams || []).concat(pl.secBeams || []).forEach(function (b) {
                if (!b.designMark || !b.designDetail || seen[b.designMark]) return;
                seen[b.designMark] = true;
                var bd = b.designDetail;
                var bMm = Math.round(Number(bd.bMm) || Number(b.widthMm) || 300);
                var dMm = Math.round(Number(bd.dMm) || Number(b.depthMm) || 600);
                var hasSfr = Boolean(dMm > 750 || bd.sideFaceBars);
                var topEx = bd.topStartExtra && bd.topEndExtra
                    ? (bd.topStartExtra === bd.topEndExtra ? bd.topStartExtra : (bd.topStartExtra + '/' + bd.topEndExtra))
                    : (bd.topStartExtra || bd.topEndExtra || '-');
                var legs = Number(bd.stirrupLegs) || 2;
                var stDia = Number(bd.stirrupDia) || 8;
                var s1 = bd.sEnd ? (legs + 'L-' + stDia + 'Y-' + bd.sEnd + 'C/C') : (legs + 'L-' + stDia + 'Y-100C/C');
                var s2 = bd.sMid ? (legs + 'L-' + stDia + 'Y-' + bd.sMid + 'C/C') : (legs + 'L-' + stDia + 'Y-150C/C');
                out.push({
                    mark: (hasSfr ? '*' : '') + String(bd.beamMark),
                    rawMark: String(bd.beamMark),
                    hasSfr: hasSfr,
                    bMm: bMm,
                    dMm: dMm,
                    size: bMm + ' x ' + dMm,
                    supTopCont: bd.commonTopBars || '-',
                    supTopExtra: topEx,
                    supBotCont: bd.commonBottomBars || '-',
                    s1: s1,
                    spanTopCont: bd.commonTopBars || '-',
                    spanBotCont: bd.commonBottomBars || '-',
                    spanBotExtra: bd.botMidExtra || '-',
                    s2: s2
                });
            });
            out.sort(function (a, b) { return a.rawMark.localeCompare(b.rawMark, undefined, { numeric: true }); });
            return out;
        }

        function drawBeamSummarySheetAt(pl, originX, originY) {
            var u = s; // 1000 in mm mode, 1 in m mode
            var rows = collectBeamSummaryRows(pl);
            var elSignL = pl.elevM >= 0 ? '(+)' : '(-)';
            var elAbsL = Math.abs(pl.elevM).toFixed(2);
            var hasAnySfr = rows.some(function (r) { return r.hasSfr; });
            var maxX = originX, minY = originY;
            function tPt(x, y) { track(x, y); if (x > maxX) maxX = x; if (y < minY) minY = y; }
            function addRect(layer, x1, y1, x2, y2) {
                addLine(layer, x1, y1, x2, y1); addLine(layer, x2, y1, x2, y2);
                addLine(layer, x2, y2, x1, y2); addLine(layer, x1, y2, x1, y1);
            }
            function addDimArrow(layer, x1, y1, x2, y2) {
                addLine(layer, x1, y1, x2, y2);
                var dx = x2 - x1, dy = y2 - y1, len = Math.sqrt(dx * dx + dy * dy);
                if (len < 1e-4) return;
                var ux = dx / len, uy = dy / len, aL = 0.24 * u, aW = 0.08 * u;
                addLine(layer, x1, y1, x1 + ux * aL - uy * aW, y1 + uy * aL + ux * aW);
                addLine(layer, x1, y1, x1 + ux * aL + uy * aW, y1 + uy * aL - ux * aW);
                addLine(layer, x2, y2, x2 - ux * aL - uy * aW, y2 - uy * aL + ux * aW);
                addLine(layer, x2, y2, x2 - ux * aL + uy * aW, y2 - uy * aL - ux * aW);
            }

            // ---- PART 1: TABLE-A SCHEDULE OF BEAMS (exact 4-row nested header, red grid, cyan text) ----
            var tbX = originX;
            var tbY = originY;
            var colW = [2.6 * u, 3.0 * u, 2.5 * u, 2.5 * u, 2.5 * u, 4.1 * u, 2.5 * u, 2.5 * u, 2.5 * u, 4.1 * u];
            var colX = [tbX];
            colW.forEach(function (w) { colX.push(colX[colX.length - 1] + w); });
            var tbW = colX[colX.length - 1] - tbX;
            var hdrH1 = 1.0 * u, hdrH2 = 0.85 * u, hdrH3 = 0.85 * u, hdrH4 = 0.7 * u;
            var hdrTotH = hdrH1 + hdrH2 + hdrH3 + hdrH4;
            var rowH = 0.95 * u;
            var th = 0.28 * u, thSm = 0.24 * u;

            var tblTitle = '%%UTABLE-A: SCHEDULE OF ' + pl.levelName.toUpperCase() + ' AT EL ' + elSignL + elAbsL + ' (TOC)';
            addText('FLOOR_BEAMS', tbX, tbY + 0.5 * u, 0.42 * u, tblTitle, 0, false, 'ROMANC');

            // Outer header border & vertical dividers
            var yH0 = tbY, yH1 = tbY - hdrH1, yH2 = yH1 - hdrH2, yH3 = yH2 - hdrH3, yH4 = yH3 - hdrH4;
            addRect('REINF_TEXT', tbX, yH0, tbX + tbW, yH4);
            addLine('REINF_TEXT', colX[1], yH0, colX[1], yH4);
            addLine('REINF_TEXT', colX[2], yH0, colX[2], yH4);
            addLine('REINF_TEXT', colX[6], yH0, colX[6], yH4);
            // Sub-horizontal lines inside SUPPORT (2..6) and SPAN (6..10)
            addLine('REINF_TEXT', colX[2], yH1, colX[10], yH1);
            addLine('REINF_TEXT', colX[4], yH1, colX[4], yH4);
            addLine('REINF_TEXT', colX[5], yH1, colX[5], yH4);
            addLine('REINF_TEXT', colX[7], yH1, colX[7], yH4);
            addLine('REINF_TEXT', colX[9], yH1, colX[9], yH4);
            addLine('REINF_TEXT', colX[2], yH2, colX[4], yH2);
            addLine('REINF_TEXT', colX[3], yH2, colX[3], yH4);
            addLine('REINF_TEXT', colX[2], yH3, colX[4], yH3);
            addLine('REINF_TEXT', colX[7], yH2, colX[9], yH2);
            addLine('REINF_TEXT', colX[8], yH2, colX[8], yH4);
            addLine('REINF_TEXT', colX[7], yH3, colX[9], yH3);

            // Header labels
            addText('FLOOR_BEAMS', (colX[0] + colX[1]) * 0.5, (yH0 + yH4) * 0.5 + 0.25 * u, th, 'BEAM', 0, true, 'ROMANC');
            addText('FLOOR_BEAMS', (colX[0] + colX[1]) * 0.5, (yH0 + yH4) * 0.5 - 0.25 * u, th, 'MKD.', 0, true, 'ROMANC');
            addText('FLOOR_BEAMS', (colX[1] + colX[2]) * 0.5, (yH0 + yH4) * 0.5 + 0.4 * u, th, 'SIZE', 0, true, 'ROMANC');
            addText('FLOOR_BEAMS', (colX[1] + colX[2]) * 0.5, (yH0 + yH4) * 0.5, th, 'WxD', 0, true, 'ROMANC');
            addText('FLOOR_BEAMS', (colX[1] + colX[2]) * 0.5, (yH0 + yH4) * 0.5 - 0.4 * u, thSm, 'mmxmm', 0, true, 'ROMANC');

            addText('FLOOR_BEAMS', (colX[2] + colX[6]) * 0.5, (yH0 + yH1) * 0.5, th, 'SUPPORT REINFORCEMENT (SECTION B-B)', 0, true, 'ROMANC');
            addText('FLOOR_BEAMS', (colX[6] + colX[10]) * 0.5, (yH0 + yH1) * 0.5, th, 'SPAN REINFORCEMENT (SECTION A-A)', 0, true, 'ROMANC');

            addText('FLOOR_BEAMS', (colX[2] + colX[4]) * 0.5, (yH1 + yH2) * 0.5, thSm, 'TOP', 0, true, 'ROMANC');
            addText('FLOOR_BEAMS', (colX[2] + colX[3]) * 0.5, (yH2 + yH3) * 0.5, thSm, 'CONT.', 0, true, 'ROMANC');
            addText('FLOOR_BEAMS', (colX[2] + colX[3]) * 0.5, (yH3 + yH4) * 0.5, thSm, 'c', 0, true, 'ROMANC');
            addText('FLOOR_BEAMS', (colX[3] + colX[4]) * 0.5, (yH2 + yH3) * 0.5, thSm, 'EXTRA', 0, true, 'ROMANC');
            addText('FLOOR_BEAMS', (colX[3] + colX[4]) * 0.5, (yH3 + yH4) * 0.5, thSm, 'd', 0, true, 'ROMANC');

            addText('FLOOR_BEAMS', (colX[4] + colX[5]) * 0.5, (yH1 + yH4) * 0.5 + 0.42 * u, thSm, 'BOTTOM', 0, true, 'ROMANC');
            addText('FLOOR_BEAMS', (colX[4] + colX[5]) * 0.5, (yH1 + yH4) * 0.5, thSm, '(CONT.)', 0, true, 'ROMANC');
            addText('FLOOR_BEAMS', (colX[4] + colX[5]) * 0.5, (yH1 + yH4) * 0.5 - 0.42 * u, thSm, 'a', 0, true, 'ROMANC');

            addText('FLOOR_BEAMS', (colX[5] + colX[6]) * 0.5, (yH1 + yH4) * 0.5 + 0.42 * u, thSm, 'SHEAR', 0, true, 'ROMANC');
            addText('FLOOR_BEAMS', (colX[5] + colX[6]) * 0.5, (yH1 + yH4) * 0.5, thSm, 'REINFORCEMENT', 0, true, 'ROMANC');
            addText('FLOOR_BEAMS', (colX[5] + colX[6]) * 0.5, (yH1 + yH4) * 0.5 - 0.42 * u, thSm, 'S1', 0, true, 'ROMANC');

            addText('FLOOR_BEAMS', (colX[6] + colX[7]) * 0.5, (yH1 + yH4) * 0.5 + 0.42 * u, thSm, 'TOP', 0, true, 'ROMANC');
            addText('FLOOR_BEAMS', (colX[6] + colX[7]) * 0.5, (yH1 + yH4) * 0.5, thSm, '(CONT.)', 0, true, 'ROMANC');
            addText('FLOOR_BEAMS', (colX[6] + colX[7]) * 0.5, (yH1 + yH4) * 0.5 - 0.42 * u, thSm, 'c', 0, true, 'ROMANC');

            addText('FLOOR_BEAMS', (colX[7] + colX[9]) * 0.5, (yH1 + yH2) * 0.5, thSm, 'BOTTOM', 0, true, 'ROMANC');
            addText('FLOOR_BEAMS', (colX[7] + colX[8]) * 0.5, (yH2 + yH3) * 0.5, thSm, 'CONT.', 0, true, 'ROMANC');
            addText('FLOOR_BEAMS', (colX[7] + colX[8]) * 0.5, (yH3 + yH4) * 0.5, thSm, 'a', 0, true, 'ROMANC');
            addText('FLOOR_BEAMS', (colX[8] + colX[9]) * 0.5, (yH2 + yH3) * 0.5, thSm, 'EXTRA', 0, true, 'ROMANC');
            addText('FLOOR_BEAMS', (colX[8] + colX[9]) * 0.5, (yH3 + yH4) * 0.5, thSm, 'b', 0, true, 'ROMANC');

            addText('FLOOR_BEAMS', (colX[9] + colX[10]) * 0.5, (yH1 + yH4) * 0.5 + 0.42 * u, thSm, 'SHEAR', 0, true, 'ROMANC');
            addText('FLOOR_BEAMS', (colX[9] + colX[10]) * 0.5, (yH1 + yH4) * 0.5, thSm, 'REINFORCEMENT', 0, true, 'ROMANC');
            addText('FLOOR_BEAMS', (colX[9] + colX[10]) * 0.5, (yH1 + yH4) * 0.5 - 0.42 * u, thSm, 'S2', 0, true, 'ROMANC');

            // Data rows (if no .ANL loaded yet, emit 1 clean sample/placeholder row so template is immediately usable)
            var drawRows = rows.length > 0 ? rows : [{
                mark: 'FB1', size: '300 x 600', supTopCont: '-', supTopExtra: '-', supBotCont: '-',
                s1: '2L-8Y-100C/C', spanTopCont: '-', spanBotCont: '-', spanBotExtra: '-', s2: '2L-8Y-150C/C'
            }];
            var ry = yH4;
            drawRows.forEach(function (r) {
                var rBot = ry - rowH;
                addRect('REINF_TEXT', tbX, ry, tbX + tbW, rBot);
                for (var ci = 1; ci < colX.length - 1; ci++) addLine('REINF_TEXT', colX[ci], ry, colX[ci], rBot);
                var vals = [r.mark, r.size, r.supTopCont, r.supTopExtra, r.supBotCont, r.s1, r.spanTopCont, r.spanBotCont, r.spanBotExtra, r.s2];
                vals.forEach(function (val, vi) {
                    addText('FLOOR_BEAMS', (colX[vi] + colX[vi + 1]) * 0.5, (ry + rBot) * 0.5, thSm, String(val || '-'), 0, true, 'ROMANC');
                });
                ry = rBot;
            });
            if (hasAnySfr) {
                addText('FLOOR_BEAMS', tbX + 0.8 * u, ry - 0.55 * u, 0.24 * u, '*  -  3-12Y SIDE FACE REINFORCEMENT ON BOTH FACE (FOR DEPTH > 750 mm)', 0, false, 'ROMANC');
                ry -= 1.0 * u;
            }
            if (rows.length === 0) {
                addText('TEXT', tbX, ry - 0.55 * u, 0.22 * u, 'Note: Upload & finalise .ANL in Tab 8 (Design Summary & BOQ) to auto-populate all beam marks.', 0, false, 'ROMANC');
                ry -= 0.9 * u;
            }
            tPt(tbX + tbW, ry);

            // ---- PART 2: TYP. RC DET. OF BEAMS (SECTION A-A & SECTION B-B) ----
            var secTopY = ry - 2.0 * u;
            var sW = 2.1 * u, sD = 4.2 * u, sCov = 0.24 * u;
            function drawTypSection(cx, cy, isSupport) {
                addRect('MAIN_COL', cx - sW * 0.5, cy + sD * 0.5, cx + sW * 0.5, cy - sD * 0.5);
                addRect('BEAMS', cx - sW * 0.5 + sCov, cy + sD * 0.5 - sCov, cx + sW * 0.5 - sCov, cy - sD * 0.5 + sCov);
                // Corner bars + mid bars
                var bxL = cx - sW * 0.5 + sCov + 0.14 * u, bxR = cx + sW * 0.5 - sCov - 0.14 * u;
                var byT = cy + sD * 0.5 - sCov - 0.14 * u, byB = cy - sD * 0.5 + sCov + 0.14 * u;
                [bxL, cx, bxR].forEach(function (bx) {
                    addSolidCircle('REINF_TEXT', bx, byT, 0.08 * u);
                    addSolidCircle('REINF_TEXT', bx, byB, 0.08 * u);
                });
                if (isSupport) {
                    // Extra top layer (bar d)
                    var yExT = byT - 0.45 * u;
                    addLine('BEAMS', bxL, yExT, bxR, yExT);
                    [bxL, cx, bxR].forEach(function (bx) { addSolidCircle('REINF_TEXT', bx, yExT, 0.08 * u); });
                    addLine('REINF_TEXT', bxL, yExT, bxR + 0.9 * u, yExT);
                    addText('MAIN_COL', bxR + 1.0 * u, yExT, 0.21 * u, 'EXTRA(d)', 0, false, 'ROMANC');
                } else {
                    // Extra bottom layer (bar b)
                    var yExB = byB + 0.45 * u;
                    addLine('BEAMS', bxL, yExB, bxR, yExB);
                    [bxL, cx, bxR].forEach(function (bx) { addSolidCircle('REINF_TEXT', bx, yExB, 0.08 * u); });
                    addLine('REINF_TEXT', bxL, yExB, bxR + 0.9 * u, yExB);
                    addText('MAIN_COL', bxR + 1.0 * u, yExB, 0.21 * u, 'EXTRA(b)', 0, false, 'ROMANC');
                }
                // SFR side-face bars
                addSolidCircle('REINF_TEXT', bxL, cy, 0.07 * u);
                addSolidCircle('REINF_TEXT', bxR, cy, 0.07 * u);
                addLine('REINF_TEXT', bxL, cy, bxR + 0.9 * u, cy);
                addText('MAIN_COL', bxR + 1.0 * u, cy, 0.21 * u, 'SFR', 0, false, 'ROMANC');
                // Stirrup callout S1 / S2
                var sy = isSupport ? (cy - 0.9 * u) : (cy + 0.9 * u);
                addLine('REINF_TEXT', cx + sW * 0.5 - sCov, sy, bxR + 0.9 * u, sy);
                addText('MAIN_COL', bxR + 1.0 * u, sy, 0.21 * u, isSupport ? 'S1' : 'S2', 0, false, 'ROMANC');
                // Top & bottom continuous callouts
                addLine('REINF_TEXT', cx, byT, cx, byT + 0.75 * u);
                addLine('REINF_TEXT', cx, byT + 0.75 * u, bxR + 0.9 * u, byT + 0.75 * u);
                addText('MAIN_COL', bxR + 1.0 * u, byT + 0.75 * u, 0.21 * u, 'CONT.(c)', 0, false, 'ROMANC');
                addLine('REINF_TEXT', cx, byB, cx, byB - 0.75 * u);
                addLine('REINF_TEXT', cx, byB - 0.75 * u, bxR + 0.9 * u, byB - 0.75 * u);
                addText('MAIN_COL', bxR + 1.0 * u, byB - 0.75 * u, 0.21 * u, 'CONT.(a)', 0, false, 'ROMANC');
                // Width & Depth dims
                addDimArrow('REINF_TEXT', cx - sW * 0.5, cy + sD * 0.5 + 1.15 * u, cx + sW * 0.5, cy + sD * 0.5 + 1.15 * u);
                addText('MAIN_COL', cx, cy + sD * 0.5 + 1.42 * u, 0.22 * u, 'W', 0, true, 'ROMANC');
                addDimArrow('REINF_TEXT', cx - sW * 0.5 - 0.65 * u, cy - sD * 0.5, cx - sW * 0.5 - 0.65 * u, cy + sD * 0.5);
                addText('MAIN_COL', cx - sW * 0.5 - 0.98 * u, cy, 0.22 * u, 'D', 90, true, 'ROMANC');
                // Section title
                addText('MAIN_COL', cx, cy - sD * 0.5 - 1.35 * u, 0.30 * u, isSupport ? '%%USECTION B-B' : '%%USECTION A-A', 0, true, 'ROMANC');
            }
            var secCenterY = secTopY - 3.6 * u;
            drawTypSection(tbX + 3.0 * u, secCenterY, false);
            drawTypSection(tbX + 10.5 * u, secCenterY, true);
            addText('FLOOR_BEAMS', tbX + 6.75 * u, secCenterY - 4.15 * u, 0.28 * u, 'TYP. RC DET. OF BEAMS', 0, true, 'ROMANC');

            // ---- PART 3: Use authentic TEMPLATE.dxf Typical Beam Details when available ----
            if (tpl && tpl.hasTypBeamDetails && tpl.entities.length > 0) {
                var tplTopY = secCenterY - 5.4 * u;
                var inst = emitTemplateInstance(
                    tpl, tbX, tplTopY, tplScale, pl, rows,
                    function () { dimSeq++; return '*D' + dimSeq; },
                    function (tx, ty) { if (tx !== null && tx !== undefined) { if (tx < extMinX) extMinX = tx; if (tx > extMaxX) extMaxX = tx; } if (ty !== null && ty !== undefined) { if (ty < extMinY) extMinY = ty; if (ty > extMaxY) extMaxY = ty; } }
                );
                inst.blocks.forEach(function (b) { dimBlocks.push(b); });
                inst.entities.forEach(function (e) { ents.push(e); });
                tplInsertedInBeamSummary = true;
                tPt(inst.maxX + 1.0 * u, inst.minY - 0.8 * u);
                return { maxX: maxX, minY: minY };
            }

            // ---- PART 3 (Fallback): TYP. DETAIL OF BEAMS (LONGITUDINAL ELEVATION — End Support + Span L1 + Mid Support + Span L2) ----
            var elX0 = tbX + 1.5 * u;
            var elY = secCenterY - 9.0 * u; // beam centerline
            var colWEl = 1.2 * u, colHExt = 1.9 * u;
            var bD = 1.8 * u, bTop = elY + bD * 0.5, bBot = elY - bD * 0.5;
            var span1 = 15.0 * u, span2 = 6.5 * u;
            var g1X = elX0, g2X = g1X + span1, end2X = g2X + span2;
            var g1R = g1X + colWEl * 0.5, g2L = g2X - colWEl * 0.5, g2R = g2X + colWEl * 0.5;

            // Grid centerlines & bubbles
            addLine('GRID', g1X, bBot - colHExt - 0.6 * u, g1X, bTop + colHExt + 1.8 * u, 'CENTER');
            addLine('GRID', g2X, bBot - colHExt - 0.6 * u, g2X, bTop + colHExt + 1.8 * u, 'CENTER');
            addCircle('REINF_TEXT', g1X, bTop + colHExt + 2.35 * u, 0.55 * u);
            addText('MAIN_COL', g1X, bTop + colHExt + 2.35 * u, 0.26 * u, 'GRID', 0, true, 'ROMANC');
            addCircle('REINF_TEXT', g2X, bTop + colHExt + 2.35 * u, 0.55 * u);
            addText('MAIN_COL', g2X, bTop + colHExt + 2.35 * u, 0.26 * u, 'GRID', 0, true, 'ROMANC');

            // Support columns (end + mid)
            addLine('REINF_TEXT', g1X - colWEl * 0.5, bBot - colHExt, g1X - colWEl * 0.5, bTop + colHExt);
            addLine('REINF_TEXT', g1R, bTop, g1R, bTop + colHExt);
            addLine('REINF_TEXT', g1R, bBot, g1R, bBot - colHExt);
            addLine('REINF_TEXT', g2L, bTop, g2L, bTop + colHExt);
            addLine('REINF_TEXT', g2L, bBot, g2L, bBot - colHExt);
            addLine('REINF_TEXT', g2R, bTop, g2R, bTop + colHExt);
            addLine('REINF_TEXT', g2R, bBot, g2R, bBot - colHExt);

            // Beam soffit & top lines
            addLine('REINF_TEXT', g1R, bTop, g2L, bTop);
            addLine('REINF_TEXT', g1R, bBot, g2L, bBot);
            addLine('REINF_TEXT', g2R, bTop, end2X, bTop);
            addLine('REINF_TEXT', g2R, bBot, end2X, bBot);
            addLine('BEAMS', end2X, bTop + 0.25 * u, end2X, bBot - 0.25 * u); // break line

            // Main bars (magenta / BEAMS layer)
            var cOff = 0.18 * u;
            // Top continuous bar (c) with L-hook at left support
            addLine('BEAMS', g1X - 0.35 * u, bTop - cOff, end2X, bTop - cOff);
            addLine('BEAMS', g1X - 0.35 * u, bTop - cOff, g1X - 0.35 * u, bBot + cOff);
            // Bottom continuous bar (a)
            addLine('BEAMS', g1X - 0.25 * u, bBot + cOff, end2X, bBot + cOff);
            // Top extra bar (d): 0.25 L1 from end & mid supports
            var d1End = g1R + 0.25 * span1, d2Start = g2L - 0.25 * span1, d3End = g2R + 0.25 * span2;
            var yDT = bTop - cOff - 0.18 * u;
            addLine('BEAMS', g1X - 0.2 * u, yDT, d1End, yDT);
            addLine('BEAMS', d1End, yDT, d1End + 0.15 * u, yDT - 0.15 * u);
            addLine('BEAMS', d2Start, yDT, d3End, yDT);
            addLine('BEAMS', d2Start, yDT, d2Start - 0.15 * u, yDT - 0.15 * u);
            addLine('BEAMS', d3End, yDT, d3End + 0.15 * u, yDT - 0.15 * u);
            // Bottom extra bar (b): 0.1 L1 from end, 0.15 L1 from mid, 0.15 L2 in span 2
            var b1S = g1X + 0.1 * span1, b1E = g2X - 0.15 * span1, b2S = g2X + 0.15 * span2;
            var yDB = bBot + cOff + 0.18 * u;
            addLine('BEAMS', b1S, yDB, b1E, yDB);
            addLine('BEAMS', b1S, yDB, b1S - 0.12 * u, yDB + 0.15 * u);
            addLine('BEAMS', b1E, yDB, b1E + 0.12 * u, yDB + 0.15 * u);
            addLine('BEAMS', b2S, yDB, end2X, yDB);
            addLine('BEAMS', b2S, yDB, b2S - 0.12 * u, yDB + 0.15 * u);

            // Span & detailing dimensions
            addDimArrow('REINF_TEXT', g1X, bTop + colHExt + 1.15 * u, g2X, bTop + colHExt + 1.15 * u);
            addText('MAIN_COL', (g1X + g2X) * 0.5, bTop + colHExt + 1.42 * u, 0.24 * u, 'L1 (EFFECTIVE SPAN)', 0, true, 'ROMANC');
            addDimArrow('REINF_TEXT', g2X, bTop + colHExt + 1.15 * u, end2X, bTop + colHExt + 1.15 * u);
            addText('MAIN_COL', (g2X + end2X) * 0.5, bTop + colHExt + 1.42 * u, 0.24 * u, 'L2 (EFFECTIVE SPAN)', 0, true, 'ROMANC');

            addDimArrow('REINF_TEXT', g1R, bTop + colHExt + 0.45 * u, g2L, bTop + colHExt + 0.45 * u);
            addText('MAIN_COL', (g1R + g2L) * 0.5, bTop + colHExt + 0.72 * u, 0.21 * u, 'CLEAR SPAN', 0, true, 'ROMANC');
            addDimArrow('REINF_TEXT', g2R, bTop + colHExt + 0.45 * u, end2X, bTop + colHExt + 0.45 * u);
            addText('MAIN_COL', (g2R + end2X) * 0.5, bTop + colHExt + 0.72 * u, 0.21 * u, 'CLEAR SPAN', 0, true, 'ROMANC');

            // 0.25 L1 / 0.25 L2 top extra bar dims
            addDimArrow('REINF_TEXT', g1R, bTop + 0.9 * u, d1End, bTop + 0.9 * u);
            addText('MAIN_COL', (g1R + d1End) * 0.5, bTop + 1.15 * u, 0.20 * u, '0.25 L1', 0, true, 'ROMANC');
            addDimArrow('REINF_TEXT', d2Start, bTop + 0.9 * u, g2L, bTop + 0.9 * u);
            addText('MAIN_COL', (d2Start + g2L) * 0.5, bTop + 1.15 * u, 0.20 * u, '0.25 L1', 0, true, 'ROMANC');
            addDimArrow('REINF_TEXT', g2R, bTop + 0.9 * u, d3End, bTop + 0.9 * u);
            addText('MAIN_COL', (g2R + d3End) * 0.5, bTop + 1.15 * u, 0.20 * u, '0.25 L2', 0, true, 'ROMANC');

            // Shear zones S1 (2d) / S2 / S1 (2d)
            var z1E = g1R + 3.0 * u, z2S = g2L - 3.0 * u, z3E = g2R + 3.0 * u;
            var ySZ = bBot - 1.55 * u;
            addLine('REINF_TEXT', g1R, bBot, g1R, ySZ - 0.15 * u);
            addLine('REINF_TEXT', z1E, bBot, z1E, ySZ - 0.15 * u);
            addLine('REINF_TEXT', z2S, bBot, z2S, ySZ - 0.15 * u);
            addLine('REINF_TEXT', g2L, bBot, g2L, ySZ - 0.15 * u);
            addLine('REINF_TEXT', g2R, bBot, g2R, ySZ - 0.15 * u);
            addLine('REINF_TEXT', z3E, bBot, z3E, ySZ - 0.15 * u);
            addDimArrow('REINF_TEXT', g1R, ySZ, z1E, ySZ);
            addText('MAIN_COL', (g1R + z1E) * 0.5, ySZ + 0.25 * u, 0.20 * u, 'S1 (2d)', 0, true, 'ROMANC');
            addDimArrow('REINF_TEXT', z1E, ySZ, z2S, ySZ);
            addText('MAIN_COL', (z1E + z2S) * 0.5, ySZ + 0.25 * u, 0.22 * u, 'S2', 0, true, 'ROMANC');
            addDimArrow('REINF_TEXT', z2S, ySZ, g2L, ySZ);
            addText('MAIN_COL', (z2S + g2L) * 0.5, ySZ + 0.25 * u, 0.20 * u, 'S1 (2d)', 0, true, 'ROMANC');
            addDimArrow('REINF_TEXT', g2R, ySZ, z3E, ySZ);
            addText('MAIN_COL', (g2R + z3E) * 0.5, ySZ + 0.25 * u, 0.20 * u, 'S1 (2d)', 0, true, 'ROMANC');

            // 0.1 L1 & 0.15 L1 / 0.15 L2 bottom extra dims
            var yBD = bBot - 2.4 * u;
            addDimArrow('REINF_TEXT', g1X, yBD, b1S, yBD);
            addText('MAIN_COL', (g1X + b1S) * 0.5, yBD - 0.30 * u, 0.20 * u, '0.1 L1', 0, true, 'ROMANC');
            addDimArrow('REINF_TEXT', b1E, yBD, g2X, yBD);
            addText('MAIN_COL', (b1E + g2X) * 0.5, yBD - 0.30 * u, 0.20 * u, '0.15 L1', 0, true, 'ROMANC');
            addDimArrow('REINF_TEXT', g2X, yBD, b2S, yBD);
            addText('MAIN_COL', (g2X + b2S) * 0.5, yBD - 0.30 * u, 0.20 * u, '0.15 L2', 0, true, 'ROMANC');

            // Bar callouts
            addText('FLOOR_BEAMS', g1R + 1.5 * u, bTop + 0.4 * u, 0.21 * u, 'bar d (EXTRA)', 0, false, 'ROMANC');
            addText('FLOOR_BEAMS', (g1R + g2L) * 0.5 - 1.2 * u, bTop + 0.4 * u, 0.21 * u, 'bar c (CONT)', 0, false, 'ROMANC');
            addText('FLOOR_BEAMS', g1R + 3.2 * u, bBot - 0.55 * u, 0.21 * u, 'bar a (CONT)', 0, false, 'ROMANC');
            addText('FLOOR_BEAMS', (g1R + g2L) * 0.5 + 0.6 * u, bBot - 0.55 * u, 0.21 * u, 'bar b (EXTRA)', 0, false, 'ROMANC');
            addText('MAIN_COL', g2L - 1.45 * u, elY, 0.20 * u, 'D', 90, true, 'ROMANC');
            addText('MAIN_COL', g2L - 0.55 * u, bBot - 0.85 * u, 0.19 * u, '50 TYP.', 0, true, 'ROMANC');

            // Section cut markers A-A & B-B
            var secAX = (g1X + g2X) * 0.5, secBX = g2L - 1.8 * u;
            addCircle('MAIN_COL', secAX, bTop + colHExt + 1.9 * u, 0.35 * u);
            addText('MAIN_COL', secAX, bTop + colHExt + 1.9 * u, 0.24 * u, 'A', 0, true, 'ROMANC');
            addCircle('MAIN_COL', secAX, yBD - 0.7 * u, 0.35 * u);
            addText('MAIN_COL', secAX, yBD - 0.7 * u, 0.24 * u, 'A', 0, true, 'ROMANC');
            addCircle('MAIN_COL', secBX, bTop + colHExt + 1.9 * u, 0.35 * u);
            addText('MAIN_COL', secBX, bTop + colHExt + 1.9 * u, 0.24 * u, 'B', 0, true, 'ROMANC');
            addCircle('MAIN_COL', secBX, yBD - 0.7 * u, 0.35 * u);
            addText('MAIN_COL', secBX, yBD - 0.7 * u, 0.24 * u, 'B', 0, true, 'ROMANC');

            // Title block under elevation
            var tElY = yBD - 1.65 * u;
            addText('MAIN_COL', (g1X + end2X) * 0.5, tElY, 0.42 * u, '%%UTYP. DETAIL OF BEAMS', 0, true, 'ROMANC');
            addText('MAIN_COL', (g1X + end2X) * 0.5, tElY - 0.55 * u, 0.22 * u, '(FOR EXTRA BOTTOM BAR IN MID SPAN)', 0, true, 'ROMANC');
            addText('MAIN_COL', (g1X + end2X) * 0.5, tElY - 0.95 * u, 0.22 * u, '(FOR L REFER PLAN)', 0, true, 'ROMANC');
            addText('MAIN_COL', g1X, yBD - 1.05 * u, 0.21 * u, 'CL OF END SUPPORT', 0, true, 'ROMANC');
            addText('MAIN_COL', g2X, yBD - 1.05 * u, 0.21 * u, 'CL OF MID SUPPORT', 0, true, 'ROMANC');
            tPt(end2X + 1.0 * u, tElY - 1.3 * u);
            return { maxX: maxX, minY: minY };
        }

        var colScheduleOnly = Boolean(o.colScheduleOnly);
        var footingScheduleOnly = Boolean(o.footingScheduleOnly);
        var foundationPlanOnly = Boolean(o.foundationPlanOnly);
        var slabScheduleOnly = Boolean(o.slabScheduleOnly);
        var notesTitleOnly = Boolean(o.notesTitleOnly);
        var showTitleBlock = Boolean(o.showTitleBlock || notesTitleOnly);
        var specialSheetOnly = colScheduleOnly || footingScheduleOnly || foundationPlanOnly || slabScheduleOnly || notesTitleOnly;

        function addBoxAt(layer, cx, cy, w, h) {
            var x1 = cx - w * 0.5, y1 = cy - h * 0.5, x2 = cx + w * 0.5, y2 = cy + h * 0.5;
            addLine(layer, x1, y1, x2, y1); addLine(layer, x2, y1, x2, y2);
            addLine(layer, x2, y2, x1, y2); addLine(layer, x1, y2, x1, y1);
        }

        function drawTableGridAt(originX, originY, titleTxt, colWidths, headers, rows, footerNote) {
            var u = s;
            var th = 0.28 * u, td = 0.25 * u;
            var hdrH = 1.6 * u, rowH = 0.95 * u;
            var colX = [originX];
            colWidths.forEach(function (w) { colX.push(colX[colX.length - 1] + w * u); });
            var tbW = colX[colX.length - 1] - originX;
            var maxX = colX[colX.length - 1], minY = originY;
            function tPt(x, y) { track(x, y); if (x > maxX) maxX = x; if (y < minY) minY = y; }
            addText('FLOOR_BEAMS', originX, originY + 0.5 * u, 0.40 * u, '%%U' + titleTxt, 0, false, 'ROMANC');
            var y0 = originY, y1 = y0 - hdrH;
            addLine('REINF_TEXT', originX, y0, originX + tbW, y0);
            addLine('REINF_TEXT', originX, y1, originX + tbW, y1);
            headers.forEach(function (h, ci) {
                var cx = (colX[ci] + colX[ci + 1]) * 0.5;
                var parts = String(h).split('|');
                if (parts.length === 1) addText('FLOOR_BEAMS', cx, (y0 + y1) * 0.5, th, parts[0], 0, true, 'ROMANC');
                else parts.forEach(function (pt, pi) {
                    var py = (y0 + y1) * 0.5 + ((parts.length - 1) * 0.5 - pi) * 0.34 * u;
                    addText('FLOOR_BEAMS', cx, py, th * 0.92, pt, 0, true, 'ROMANC');
                });
            });
            var ry = y1;
            rows.forEach(function (r) {
                var rBot = ry - rowH;
                addLine('REINF_TEXT', originX, rBot, originX + tbW, rBot);
                r.forEach(function (val, ci) {
                    addText('FLOOR_BEAMS', (colX[ci] + colX[ci + 1]) * 0.5, (ry + rBot) * 0.5, td, String(val === null || val === undefined ? '-' : val), 0, true, 'ROMANC');
                });
                ry = rBot;
            });
            colX.forEach(function (vx) { addLine('REINF_TEXT', vx, y0, vx, ry); });
            if (footerNote) {
                addText('TEXT', originX, ry - 0.55 * u, 0.22 * u, footerNote, 0, false, 'ROMANC');
                ry -= 1.0 * u;
            }
            tPt(maxX + 1.0 * u, ry - 0.6 * u);
            return { maxX: maxX, minY: minY };
        }

        function drawColumnScheduleAt(originX, originY) {
            var dMap = o.designData || null;
            var colsMap = (dMap && dMap.colDetailsByMemberId) ? dMap.colDetailsByMemberId : {};
            var rows = [];
            var seen = Object.create(null);
            Object.keys(colsMap).forEach(function (mid) {
                var cd = colsMap[mid];
                if (!cd) return;
                var mk = String(cd.columnMark || ('C' + mid));
                if (seen[mk]) return;
                seen[mk] = true;
                var dims = cd.dims || { shape: 'rectangular', b: 400, d: 400, dia: 400 };
                var sz = dims.shape === 'circular' ? ('DIA ' + Math.round(dims.dia)) : (Math.round(dims.b) + ' x ' + Math.round(dims.d));
                rows.push([
                    mk,
                    cd.levelName || '-',
                    sz,
                    cd.selectedBars || '-',
                    cd.steelPct !== null && cd.steelPct !== undefined ? (cd.steelPct + '%') : '-',
                    cd.tieLabel || '-',
                    cd.crossTieNote || '-',
                    cd.loMm ? (cd.loMm + ' mm') : '-',
                    (cd.coverMm || 40) + ' mm'
                ]);
            });
            rows.sort(function (a, b) { return a[0].localeCompare(b[0], undefined, { numeric: true }); });
            if (!rows.length) {
                rows.push(['C1', 'ALL LEVELS', '400 x 600', 'UPLOAD .ANL', '-', '-', '-', '-', '40 mm']);
            }
            return drawTableGridAt(
                originX, originY,
                'TABLE-B: SCHEDULE OF COLUMNS (IS 456:2000 / IS 13920:2016)',
                [2.2, 3.2, 3.0, 3.4, 1.8, 3.8, 3.0, 2.2, 2.0],
                ['COL|MKD.', 'LEVEL', 'SIZE|mmxmm', 'MAIN|BARS', 'STEEL|%', 'LATERAL|TIES', 'CROSS-|TIES', 'END ZONE|lo', 'CLEAR|COVER'],
                rows,
                'ALL DIMENSIONS IN mm. PROVIDE 135 DEG SEISMIC HOOKS ON ALL TIES. LAP MAIN BARS AT MID-HEIGHT (STAGGERED 50%).'
            );
        }

        function drawFootingScheduleAt(originX, originY) {
            var fres = o.footingData || null;
            var sched = (fres && Array.isArray(fres.schedule)) ? fres.schedule : [];
            var rows = sched.map(function (g) {
                return [
                    g.mark,
                    g.type === 'combined' ? 'COMBINED' : 'ISOLATED',
                    g.count,
                    Math.round(g.lengthM * 1000) + ' x ' + Math.round(g.widthM * 1000) + ' x ' + g.depthMm,
                    g.barsTopX || '-',
                    g.barsTopZ || '-',
                    g.barsX,
                    g.barsZ,
                    g.critLc ? ('L/C ' + g.critLc) : '-',
                    g.pServMax.toFixed(0),
                    g.qMax.toFixed(1),
                    g.status
                ];
            });
            if (!rows.length) {
                rows.push(['F1', 'ISOLATED', '-', 'RUN FOOTING DESIGN', '-', '-', '-', '-', '-', '-', '-', '-']);
            }
            var res = drawTableGridAt(
                originX, originY,
                'TABLE-C: SCHEDULE OF FOUNDATIONS (IS 456:2000)',
                [1.6, 2.2, 1.3, 3.6, 2.9, 2.9, 2.9, 2.9, 1.8, 1.9, 1.9, 1.6],
                ['MARK', 'TYPE', 'NOS.', 'SIZE LxBxD|mm', 'TOP X|MIN 0.12%', 'TOP Z|MIN 0.12%', 'BOT X|MIN 0.17%', 'BOT Z|MIN 0.17%', 'CRIT.|L/C', 'P SERV|kN', 'q MAX|kN/m2', 'STATUS'],
                rows,
                fres ? ('SBC = ' + fres.settings.sbcKnM2 + ' kN/m2 | DEPTH = ' + fres.settings.footingDepthM + ' m | PCC 1:4:8 = ' + fres.settings.pccThkMm + ' mm | COVER = ' + fres.settings.coverMm + ' mm | M' + fres.settings.fck + ' / Fe' + fres.settings.fy)
                     : 'Run Footing Design in Tab 8 (Footings IS 456) with .ANL reactions to populate TABLE-C.'
            );
            // Draw compact Footing Layout Plan below TABLE-C when node coordinates exist
            if (fres && Array.isArray(fres.items) && fres.items.length > 0) {
                var u = s;
                var minFx = Infinity, maxFx = -Infinity, minFz = Infinity, maxFz = -Infinity;
                fres.items.forEach(function (it) {
                    minFx = Math.min(minFx, it.x - it.lengthM * 0.5);
                    maxFx = Math.max(maxFx, it.x + it.lengthM * 0.5);
                    minFz = Math.min(minFz, it.z - it.widthM * 0.5);
                    maxFz = Math.max(maxFz, it.z + it.widthM * 0.5);
                });
                var fTopY = res.minY - 2.6 * u;
                addText('MAIN_COL', originX, fTopY + 0.9 * u, 0.38 * u, '%%UFOUNDATION LAYOUT PLAN (1:1)', 0, false, 'ROMANC');
                var fxOff = originX - minFx * u + 1.0 * u;
                var fzMax = maxFz * u;
                fres.items.forEach(function (it) {
                    var cx = it.x * u + fxOff;
                    var cy = fTopY - (fzMax - it.z * u);
                    var fw = it.lengthM * u, fd = it.widthM * u;
                    addBoxAt('FOUNDATIONS', cx, cy, fw, fd);
                    var fColsSch = (Array.isArray(it.columns) && it.columns.length)
                        ? it.columns
                        : [{ x: it.x, z: it.z, bMm: it.colBMm, dMm: it.colDMm }];
                    fColsSch.forEach(function (col) {
                        addBoxAt('COLUMNS', col.x * u + fxOff, fTopY - (fzMax - col.z * u), (col.bMm / 1000) * u, (col.dMm / 1000) * u);
                    });
                    addText('MAIN_COL', cx, cy + fd * 0.5 + 0.25 * u, 0.24 * u, it.mark + ' (' + Math.round(it.lengthM * 1000) + 'x' + Math.round(it.widthM * 1000) + ')', 0, true, 'ROMANC');
                    track(cx + fw * 0.5 + 1.0 * u, cy - fd * 0.5 - 1.0 * u);
                    if (cx + fw * 0.5 + 1.0 * u > res.maxX) res.maxX = cx + fw * 0.5 + 1.0 * u;
                    if (cy - fd * 0.5 - 1.0 * u < res.minY) res.minY = cy - fd * 0.5 - 1.0 * u;
                });
            }
            return res;
        }

        function drawSlabScheduleAt(originX, originY) {
            var sres = o.slabData || (o.designData && o.designData.slabData) || null;
            var sched = (sres && Array.isArray(sres.schedule)) ? sres.schedule : [];
            var rows = sched.map(function (g) {
                return [
                    g.mark,
                    g.type.toUpperCase(),
                    g.thkMm,
                    g.count,
                    (g.levels || []).join(', ').slice(0, 26) || '-',
                    g.mainBar || '-',
                    g.distBar || '-',
                    g.topExtra || '-',
                    Number(g.areaM2 || 0).toFixed(1),
                    g.status
                ];
            });
            if (!rows.length) {
                rows.push(['S1', 'TWO-WAY', 150, '-', '-', 'GENERATE MODEL', '-', '-', '-', '-']);
            }
            return drawTableGridAt(
                originX, originY,
                'TABLE-D: SCHEDULE OF SLABS (IS 456:2000 ANNEX D)',
                [1.6, 2.2, 1.5, 1.3, 4.2, 3.0, 3.0, 3.0, 1.8, 1.6],
                ['SLAB|MKD.', 'TYPE', 'THK|mm', 'NOS.', 'LEVELS', 'MAIN SHORT|BOTTOM', 'DIST. LONG|BOTTOM', 'TOP EXTRA|SUPPORT', 'AREA|m2', 'STATUS'],
                rows,
                sres ? ('CONCRETE: M' + sres.settings.fck + ' | STEEL: Fe' + sres.settings.fy + ' | CLEAR COVER = ' + sres.settings.coverMm + ' mm | TOTAL AREA = ' + sres.boq.areaM2 + ' m2 | STEEL = ' + sres.boq.steelKg + ' kg')
                     : 'Generate building model & open Tab 8 -> Slabs (Annex D) to populate TABLE-D.'
            );
        }

        function drawTitleBlockAndNotesAt(originX, originY) {
            var u = s;
            var pm = o.projectMeta || {};
            var pName = String(pm.projectName || 'RCC BUILDING PROJECT').toUpperCase();
            var client = String(pm.clientName || '-').toUpperCase();
            var conc = String(pm.concreteGrade || 'M25');
            var steel = String(pm.rebarGrade || 'Fe500');
            var covB = pm.beamClearBelowMm || 40;
            var covA = pm.beamClearAboveMm || 30;
            var covC = pm.colClearMm || 40;
            var covF = pm.footCoverMm || 50;
            var exposure = String(pm.exposure || 'MODERATE').toUpperCase();
            var dateStr = String(pm.dateStr || new Date().toISOString().slice(0, 10));

            var W = 18.0 * u, H = 16.5 * u;
            var x0 = originX, y0 = originY, x1 = x0 + W, y1 = y0 - H;
            // Outer border
            addBoxAt('FORMAT', (x0 + x1) * 0.5, (y0 + y1) * 0.5, W, H);
            addText('MAIN_COL', x0 + 0.6 * u, y0 - 0.85 * u, 0.38 * u, '%%UGENERAL NOTES', 0, false, 'ROMANC');
            var notes = [
                '1. ALL DIMENSIONS ARE IN mm UNLESS OTHERWISE STATED.',
                '2. DO NOT SCALE THE DRAWING. FOLLOW WRITTEN DIMENSIONS ONLY.',
                '3. DESIGN CODES: IS 456:2000, IS 1893:2016, IS 13920:2016, IS 875:2015.',
                '4. CONCRETE GRADE: ' + conc + ' | EXPOSURE: ' + exposure + '.',
                '5. REINFORCEMENT STEEL: ' + steel + ' HYSD (IS 1786).',
                '6. CLEAR COVER: FOOTING=' + covF + 'mm | COL=' + covC + 'mm | BEAM(BG/AG)=' + covB + '/' + covA + 'mm | SLAB=20mm.',
                '7. PROVIDE 135 DEG SEISMIC HOOKS ON ALL STIRRUPS & TIES (IS 13920).',
                '8. LAP LENGTH = 48d (TENSION), STAGGER LAPS 50% MAX AT ANY SECTION.',
                '9. PCC 1:4:8 (100mm THK) SHALL BE PROVIDED BELOW ALL FOOTINGS.',
                '10. VERIFY ALL LEVELS, OPENINGS & MEP SLEEVES BEFORE CONCRETING.'
            ];
            var ny = y0 - 1.65 * u;
            notes.forEach(function (nt) {
                addText('TEXT', x0 + 0.55 * u, ny, 0.22 * u, nt, 0, false, 'ROMANC');
                ny -= 0.62 * u;
            });

            // Revision table
            var rvTop = y0 - 8.4 * u;
            addLine('FORMAT', x0, rvTop, x1, rvTop);
            addLine('FORMAT', x0, rvTop - 0.7 * u, x1, rvTop - 0.7 * u);
            addLine('FORMAT', x0, rvTop - 1.5 * u, x1, rvTop - 1.5 * u);
            addLine('FORMAT', x0 + 2.2 * u, rvTop, x0 + 2.2 * u, rvTop - 1.5 * u);
            addLine('FORMAT', x0 + 5.2 * u, rvTop, x0 + 5.2 * u, rvTop - 1.5 * u);
            addText('FLOOR_BEAMS', x0 + 1.1 * u, rvTop - 0.35 * u, 0.22 * u, 'REV', 0, true, 'ROMANC');
            addText('FLOOR_BEAMS', x0 + 3.7 * u, rvTop - 0.35 * u, 0.22 * u, 'DATE', 0, true, 'ROMANC');
            addText('FLOOR_BEAMS', x0 + 11.6 * u, rvTop - 0.35 * u, 0.22 * u, 'DESCRIPTION', 0, true, 'ROMANC');
            addText('TEXT', x0 + 1.1 * u, rvTop - 1.1 * u, 0.22 * u, 'R0', 0, true, 'ROMANC');
            addText('TEXT', x0 + 3.7 * u, rvTop - 1.1 * u, 0.22 * u, dateStr, 0, true, 'ROMANC');
            addText('TEXT', x0 + 11.6 * u, rvTop - 1.1 * u, 0.22 * u, 'ISSUED FOR APPROVAL / GFC', 0, true, 'ROMANC');

            // Title block section
            var tbTop = y0 - 10.2 * u;
            addLine('FORMAT', x0, tbTop, x1, tbTop);
            addLine('FORMAT', x0, tbTop - 1.9 * u, x1, tbTop - 1.9 * u);
            addLine('FORMAT', x0, tbTop - 3.6 * u, x1, tbTop - 3.6 * u);
            addLine('FORMAT', x0, tbTop - 5.0 * u, x1, tbTop - 5.0 * u);
            addText('TEXT', x0 + 0.55 * u, tbTop - 0.55 * u, 0.19 * u, 'PROJECT:', 0, false, 'ROMANC');
            addText('MAIN_COL', x0 + 0.55 * u, tbTop - 1.25 * u, 0.34 * u, pName.slice(0, 42), 0, false, 'ROMANC');
            addText('TEXT', x0 + 0.55 * u, tbTop - 2.4 * u, 0.19 * u, 'CLIENT / OWNER:', 0, false, 'ROMANC');
            addText('FLOOR_BEAMS', x0 + 0.55 * u, tbTop - 3.05 * u, 0.26 * u, client.slice(0, 42), 0, false, 'ROMANC');
            addText('TEXT', x0 + 0.55 * u, tbTop - 4.05 * u, 0.19 * u, 'DRAWING TITLE:', 0, false, 'ROMANC');
            addText('MAIN_COL', x0 + 0.55 * u, tbTop - 4.55 * u, 0.26 * u, String(pm.drawingTitle || 'STRUCTURAL FRAMING & SCHEDULES').toUpperCase(), 0, false, 'ROMANC');
            addText('TEXT', x0 + 0.55 * u, tbTop - 5.65 * u, 0.22 * u, 'SCALE: 1:100  |  UNITS: ' + unit.toUpperCase() + '  |  GENERATED BY RCC2STD', 0, false, 'ROMANC');
            track(x0, y1); track(x1, y0);
            return { maxX: x1, minY: y1 };
        }

        function drawFoundationPlanAt(originX, originY, pl, includeSchedule) {
            var u = s;
            var fres = o.footingData || null;
            var items = (fres && Array.isArray(fres.items)) ? fres.items : [];
            var fouling = (fres && Array.isArray(fres.foulingPairs)) ? fres.foulingPairs : [];
            var pccOffM = (fres && fres.settings ? (Number(fres.settings.pccOffsetMm) || 100) : 100) / 1000;
            var ox = originX - (pl ? pl.minX : 0);
            var maxZDraw = pl ? pl.maxZ : (6 * u);
            var toPlanY = function (zDraw) { return originY + (maxZDraw - zDraw); };
            var leftX = (pl ? pl.minX : 0) + ox, rightX = (pl ? pl.maxX : 10 * u) + ox;
            var topY = toPlanY(pl ? pl.minZ : 0), botY = toPlanY(maxZDraw);
            var maxX = rightX, minY = botY;
            function tPt(x, y) { track(x, y); if (x > maxX) maxX = x; if (y < minY) minY = y; }

            // 1. Grids + Bubbles + Spacing dims
            if (pl) {
                (pl.xGrids || []).forEach(function (g) {
                    var gx = g.pos + ox;
                    addLine('GRID', gx, botY - padGrid, gx, topY + padGrid, 'CENTER');
                    addCircle('GRID_TEXT', gx, topY + padGrid + bubbleR, bubbleR);
                    addText('GRID_TEXT', gx, topY + padGrid + bubbleR, bubbleTxtH(g.label), g.label, 0, true, 'ROMANC');
                    addCircle('GRID_TEXT', gx, botY - padGrid - bubbleR, bubbleR);
                    addText('GRID_TEXT', gx, botY - padGrid - bubbleR, bubbleTxtH(g.label), g.label, 0, true, 'ROMANC');
                    tPt(gx + bubbleR, botY - padGrid - bubbleR * 2);
                });
                (pl.zGrids || []).forEach(function (g) {
                    var gy = toPlanY(g.pos);
                    addLine('GRID', leftX - padGrid, gy, rightX + padGrid, gy, 'CENTER');
                    addCircle('GRID_TEXT', leftX - padGrid - bubbleR, gy, bubbleR);
                    addText('GRID_TEXT', leftX - padGrid - bubbleR, gy, bubbleTxtH(g.label), g.label, 0, true, 'ROMANC');
                    addCircle('GRID_TEXT', rightX + padGrid + bubbleR, gy, bubbleR);
                    addText('GRID_TEXT', rightX + padGrid + bubbleR, gy, bubbleTxtH(g.label), g.label, 0, true, 'ROMANC');
                    tPt(rightX + padGrid + bubbleR * 2, gy);
                });
                for (var ix = 0; ix < (pl.xGrids || []).length - 1; ix++) {
                    var x1 = pl.xGrids[ix].pos + ox, x2 = pl.xGrids[ix + 1].pos + ox;
                    addLinearDim(x1, topY + padGrid * 0.45, x2, topY + padGrid * 0.45, (x1 + x2) * 0.5, topY + padGrid * 0.72, false);
                }
                for (var iz = 0; iz < (pl.zGrids || []).length - 1; iz++) {
                    var y1 = toPlanY(pl.zGrids[iz].pos), y2 = toPlanY(pl.zGrids[iz + 1].pos);
                    addLinearDim(leftX - padGrid * 0.45, y1, leftX - padGrid * 0.45, y2, leftX - padGrid * 0.72, (y1 + y2) * 0.5, true);
                }
            }

            // 2. Footing Pads (true L x B) + dashed PCC blinding + Column + Mark labels
            items.forEach(function (it) {
                var cx = it.x * u + ox;
                var cy = toPlanY(it.z * u);
                var fw = it.lengthM * u, fd = it.widthM * u;
                var pw = (it.lengthM + 2 * pccOffM) * u, pd = (it.widthM + 2 * pccOffM) * u;
                // PCC outline (dashed HIDDEN on H layer)
                var px1 = cx - pw * 0.5, py1 = cy - pd * 0.5, px2 = cx + pw * 0.5, py2 = cy + pd * 0.5;
                addLine('H', px1, py1, px2, py1, 'HIDDEN'); addLine('H', px2, py1, px2, py2, 'HIDDEN');
                addLine('H', px2, py2, px1, py2, 'HIDDEN'); addLine('H', px1, py2, px1, py1, 'HIDDEN');
                // RCC footing pad
                addBoxAt('FOUNDATIONS', cx, cy, fw, fd);
                // Actual column(s) at their true coordinates & sizes (supports combined footings with 2+ columns)
                var fColsPlan = (Array.isArray(it.columns) && it.columns.length)
                    ? it.columns
                    : [{ x: it.x, z: it.z, bMm: it.colBMm, dMm: it.colDMm }];
                fColsPlan.forEach(function (col) {
                    addBoxAt('COLUMNS', col.x * u + ox, toPlanY(col.z * u), (col.bMm / 1000) * u, (col.dMm / 1000) * u);
                });
                // Diagonal corner ticks for combined/isolated visual clarity
                addText('MAIN_COL', cx, cy + fd * 0.5 + 0.28 * u, 0.25 * u, it.mark + ' (' + Math.round(it.lengthM * 1000) + 'x' + Math.round(it.widthM * 1000) + 'x' + it.depthMm + ')', 0, true, 'ROMANC');
                addText('TEXT', cx, cy - fd * 0.5 - 0.26 * u, 0.19 * u, 'X:' + it.barsX.label + ' | Z:' + it.barsZ.label, 0, true, 'ROMANC');
                tPt(px2 + 0.8 * u, py1 - 0.8 * u);
            });

            // 3. Highlight FOULING pairs with red dashed warning boxes + callout
            fouling.forEach(function (fp) {
                var fx1 = fp.minX * u + ox - 0.15 * u, fx2 = fp.maxX * u + ox + 0.15 * u;
                var fy1 = toPlanY(fp.maxZ * u) - 0.15 * u, fy2 = toPlanY(fp.minZ * u) + 0.15 * u;
                addLine('REINF_TEXT', fx1, fy1, fx2, fy1, 'DASHED');
                addLine('REINF_TEXT', fx2, fy1, fx2, fy2, 'DASHED');
                addLine('REINF_TEXT', fx2, fy2, fx1, fy2, 'DASHED');
                addLine('REINF_TEXT', fx1, fy2, fx1, fy1, 'DASHED');
                var wLbl = (fp.severity === 'FAIL' ? 'FOULING: ' : 'PCC CLOSE: ') + fp.aMark + '/' + fp.bMark + ' - COMBINE';
                addText('REINF_TEXT', (fx1 + fx2) * 0.5, fy2 + 0.58 * u, 0.26 * u, wLbl, 0, true, 'ROMANC');
                tPt(fx2 + 0.5 * u, fy1 - 0.5 * u);
            });

            // Title
            var tY = botY - padGrid - bubbleR * 3.0;
            addText('MAIN_COL', (leftX + rightX) * 0.5, tY, txtTitle, '%%UFOUNDATION LAYOUT PLAN (1:1)', 0, true, 'ROMANC');
            addText('TEXT', (leftX + rightX) * 0.5, tY - 0.65 * u, txtSub,
                (fres ? ('SBC = ' + fres.settings.sbcKnM2 + ' kN/m2  |  DEPTH = ' + fres.settings.footingDepthM + ' m  |  PCC = ' + fres.settings.pccThkMm + ' mm  |  FOULING: ' + fouling.length) : 'RUN FOOTING DESIGN IN TAB 8'),
                0, true, 'ROMANC');
            tPt(rightX + padGrid + bubbleR * 3, tY - 1.2 * u);

            if (includeSchedule) {
                var schX = maxX + 4.5 * u;
                var sRes = drawFootingScheduleAt(schX, topY);
                if (sRes.maxX > maxX) maxX = sRes.maxX;
                if (sRes.minY < minY) minY = sRes.minY;
            }
            return { maxX: maxX, minY: minY };
        }

        var curOffsetX = 0;
        if (colScheduleOnly) {
            var csRes = drawColumnScheduleAt(0, 0);
            curOffsetX = csRes.maxX + 4.0 * s;
        } else if (foundationPlanOnly) {
            var fpRes = drawFoundationPlanAt(0, 0, list[0], true);
            curOffsetX = fpRes.maxX + 4.0 * s;
        } else if (footingScheduleOnly) {
            var fsRes = drawFootingScheduleAt(0, 0);
            curOffsetX = fsRes.maxX + 4.0 * s;
        } else if (slabScheduleOnly) {
            var ssRes = drawSlabScheduleAt(0, 0);
            curOffsetX = ssRes.maxX + 4.0 * s;
        } else if (notesTitleOnly) {
            var ntRes = drawTitleBlockAndNotesAt(0, 0);
            curOffsetX = ntRes.maxX + 4.0 * s;
        } else list.forEach(function (pl) {
            if (beamSummaryOnly) {
                var bsRes = drawBeamSummarySheetAt(pl, curOffsetX, 0);
                curOffsetX = bsRes.maxX + 6.0 * s;
                return;
            }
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

            function getUnoSlabThkMm(slabsArr) {
                var cnt = Object.create(null);
                var bestT = 150, bestC = 0;
                (slabsArr || []).forEach(function (sl) {
                    var t = Math.round(Number(sl.thkMm) || 150);
                    cnt[t] = (cnt[t] || 0) + 1;
                    if (cnt[t] > bestC) { bestC = cnt[t]; bestT = t; }
                });
                return bestT;
            }
            var unoSlabThkMm = getUnoSlabThkMm(pl.slabs);

            // 3. Slab Tags — omit per-panel thickness when matching U.N.O. thickness shown below heading!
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
                        var slThkR = Math.round(Number(sl.thkMm) || unoSlabThkMm);
                        var slabTag = (o.useDesignMarks && sl.designMark)
                            ? (slThkR !== unoSlabThkMm ? (sl.designMark + ' (' + slThkR + 'mm)') : sl.designMark)
                            : (slThkR !== unoSlabThkMm ? ('S-' + slThkR) : '');
                        if (slabTag) addText('TEXT', tagX, tagY, txtSm, slabTag, 0, true, 'ROMANC');
                    }
                });
            }

            // 4. Main & Secondary Beams (template layers FLOOR_BEAMS & BEAMS; CL only when off main grids)
            if (!columnsOnly) {
                pl.mainBeams.forEach(function (b) { addBeamDouble('FLOOR_BEAMS', b, ox, toPlanY, pl); });
                pl.secBeams.forEach(function (b) { addBeamDouble('BEAMS', b, ox, toPlanY, pl); });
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
                    addLine('CL', ccx - cr, ccy, ccx + cr, ccy, 'CENTER2');
                    addLine('CL', ccx, ccy - cr, ccx, ccy + cr, 'CENTER2');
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
            var subY = tY - 0.65 * s;
            if (!columnsOnly && pl.slabs && pl.slabs.length > 0) {
                addText('MAIN_COL', (leftX + rightX) * 0.5, subY, txtSub * 1.15, 'Slab Thickness = ' + unoSlabThkMm + 'mm U.N.O.', 0, true, 'ROMANC');
                subY -= 0.55 * s;
            }
            addText('TEXT', (leftX + rightX) * 0.5, subY, txtSub, pl.projectName + '   |   UNITS: ' + unit.toUpperCase() + '   |   SCALE 1:100   |   DIMSTYLE: GAU_DIM-100', 0, true, 'ROMANC');
            track(rightX + padGrid + bubbleR * 2, subY - 0.6 * s);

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

            if (showBeamSummary && !beamSummaryOnly) {
                var bsStartX = Math.max(extraRightX, rightX + padGrid * 2 + bubbleR * 4 + 5.0 * s);
                var bsRes2 = drawBeamSummarySheetAt(pl, bsStartX, topY);
                extraRightX = Math.max(extraRightX, bsRes2.maxX + 5.0 * s);
            }

            curOffsetX += Math.max(spanX + padGrid * 2 + bubbleR * 4 + 5.0 * s, (extraRightX - leftX) + 5.0 * s);
        });

        // Append Title Block & General Notes cleanly beside exported drawings when checked
        if (showTitleBlock && !notesTitleOnly) {
            var tbXPos = isFinite(extMaxX) ? (extMaxX + 5.0 * s) : curOffsetX;
            var tbYPos = isFinite(extMaxY) ? extMaxY : 0;
            drawTitleBlockAndNotesAt(tbXPos, tbYPos);
        }

        // If a custom template (non-beam-summary geometry) is active and wasn't already embedded inside Beam Summary,
        // place one clean copy of its entities beside/below the generated drawings so nothing overlaps.
        if (tpl && !tpl.hasTypBeamDetails && tpl.entities.length > 0 && !tplInsertedInBeamSummary) {
            var tplX = isFinite(extMaxX) ? (extMaxX + 6.0 * s) : 0;
            var tplY = isFinite(extMaxY) ? extMaxY : 0;
            var custInst = emitTemplateInstance(
                tpl, tplX, tplY, tplScale, list[0], collectBeamSummaryRows(list[0]),
                function () { dimSeq++; return '*D' + dimSeq; },
                function (tx, ty) { if (tx !== null && tx !== undefined) { if (tx < extMinX) extMinX = tx; if (tx > extMaxX) extMaxX = tx; } if (ty !== null && ty !== undefined) { if (ty < extMinY) extMinY = ty; if (ty > extMaxY) extMaxY = ty; } }
            );
            custInst.blocks.forEach(function (b) { dimBlocks.push(b); });
            custInst.entities.forEach(function (e) { ents.push(e); });
        }

        // Preserve any user-defined named blocks from the template (title blocks, logos, etc.)
        var extraNamedBlocks = (tpl && tpl.namedBlocks && tpl.namedBlocks.length)
            ? tpl.namedBlocks.map(function (nb) { return formatPairs(nb.rawPairs); })
            : [];

        var baseDimStyles = [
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
            return {
                name: ds[0],
                raw: [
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
                ].join('\n')
            };
        });

        var baseLTypes = [
            { name: 'CONTINUOUS', raw: ['0', 'LTYPE', '2', 'CONTINUOUS', '70', '0', '3', 'Solid line', '72', '65', '73', '0', '40', '0.0'].join('\n') },
            { name: 'CENTER', raw: ['0', 'LTYPE', '2', 'CENTER', '70', '0', '3', '____ _ ____ _ ____', '72', '65', '73', '4', '40', '2.0', '49', '1.25', '49', '-0.25', '49', '0.25', '49', '-0.25'].join('\n') },
            { name: 'CENTER2', raw: ['0', 'LTYPE', '2', 'CENTER2', '70', '0', '3', 'Center (fine) __ _ __ _ __', '72', '65', '73', '4', '40', '0.6', '49', '0.375', '49', '-0.075', '49', '0.075', '49', '-0.075'].join('\n') },
            { name: 'HIDDEN', raw: ['0', 'LTYPE', '2', 'HIDDEN', '70', '0', '3', '_ _ _ _ _ _', '72', '65', '73', '2', '40', '0.375', '49', '0.25', '49', '-0.125'].join('\n') },
            { name: 'DASHED', raw: ['0', 'LTYPE', '2', 'DASHED', '70', '0', '3', '__ __ __ __', '72', '65', '73', '2', '40', '0.75', '49', '0.5', '49', '-0.25'].join('\n') }
        ];
        var baseLayers = [
            ['GRID', '8', 'CENTER'], ['GRID_TEXT', '2', 'CONTINUOUS'], ['COLUMNS', '2', 'CONTINUOUS'],
            ['RCC_HATCH', '63', 'CONTINUOUS'], ['MAIN_COL', '3', 'CONTINUOUS'], ['FLOOR_BEAMS', '4', 'CONTINUOUS'],
            ['BEAMS', '2', 'CONTINUOUS'], ['CL', '8', 'CENTER2'], ['FLOOR_SLAB', '8', 'HIDDEN'],
            ['DIM', '3', 'CONTINUOUS'], ['TEXT', '3', 'CONTINUOUS'], ['FORMAT', '7', 'CONTINUOUS'],
            ['H', '7', 'HIDDEN'], ['FOUNDATIONS', '4', 'CONTINUOUS'], ['REINF_TEXT', '1', 'CONTINUOUS']
        ].map(function (lr) {
            return { name: lr[0], raw: ['0', 'LAYER', '2', lr[0], '70', '0', '62', lr[1], '6', lr[2]].join('\n') };
        });
        var baseStyles = [
            ['STANDARD', txtH], ['ROMANS', txtSm], ['SIMPLEX', txtH],
            ['DIM_FONT', txtSm], ['ROMANC', txtBubble], ['COMPLEX', txtTitle], ['ROMANT', txtTitle]
        ].map(function (st) {
            return { name: st[0], raw: ['0', 'STYLE', '2', st[0], '70', '0', '40', '0.0', '41', '1.0', '50', '0.0', '71', '0', '42', fmtN(st[1], 2), '3', 'romanc.shx', '4', ''].join('\n') };
        });

        var mergedLTypes = mergeTableRecords(tpl ? tpl.tables.LTYPE : null, baseLTypes);
        var mergedLayers = mergeTableRecords(tpl ? tpl.tables.LAYER : null, baseLayers).map(function (raw) {
            // Ensure CL layer always uses crisp CENTER2 linetype even if inherited template CL used CENTER/CONTINUOUS
            if (/^0\nLAYER\n2\nCL\n/i.test(raw)) {
                return raw.replace(/\n6\n[^\n]+/, '\n6\nCENTER2');
            }
            return raw;
        });
        var mergedStyles = mergeTableRecords(tpl ? tpl.tables.STYLE : null, baseStyles).map(function (raw) {
            // Ensure ROMANC style explicitly resolves to romanc.shx across all AutoCAD versions
            if (/^0\nSTYLE\n2\nROMANC\n/i.test(raw)) {
                return raw.replace(/\n3\n[^\n]+/, '\n3\nromanc.shx');
            }
            return raw;
        });
        var mergedDimStyles = mergeTableRecords(tpl ? tpl.tables.DIMSTYLE : null, baseDimStyles);
        var allBlocks = extraNamedBlocks.concat(dimBlocks);

        // Assemble valid R12 (AC1009) DXF merging template HEADER, TABLES & BLOCKS with generated geometry
        var dxfParts = [
            '0', 'SECTION', '2', 'HEADER',
            '9', '$ACADVER', '1', 'AC1009',
            '9', '$DWGCODEPAGE', '3', 'ANSI_1252',
            '9', '$EXTMIN', '10', fmtN(extMinX, 2), '20', fmtN(extMinY, 2), '30', '0',
            '9', '$EXTMAX', '10', fmtN(extMaxX, 2), '20', fmtN(extMaxY, 2), '30', '0',
            '9', '$LTSCALE', '40', (tpl && isFinite(tpl.ltScale) && unit === 'mm') ? fmtN(tpl.ltScale, 1) : ltScaleStr,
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
            '9', '$TILEMODE', '70', '1',
            '0', 'ENDSEC',
            '0', 'SECTION', '2', 'TABLES',
            '0', 'TABLE', '2', 'LTYPE', '70', String(mergedLTypes.length),
            mergedLTypes.join('\n'),
            '0', 'ENDTAB',
            '0', 'TABLE', '2', 'LAYER', '70', String(mergedLayers.length),
            mergedLayers.join('\n'),
            '0', 'ENDTAB',
            '0', 'TABLE', '2', 'STYLE', '70', String(mergedStyles.length),
            mergedStyles.join('\n'),
            '0', 'ENDTAB',
            '0', 'TABLE', '2', 'DIMSTYLE', '70', String(mergedDimStyles.length),
            mergedDimStyles.join('\n'),
            '0', 'ENDTAB',
            '0', 'ENDSEC',
            '0', 'SECTION', '2', 'BLOCKS'
        ];
        if (allBlocks.length) dxfParts.push(allBlocks.join('\n'));
        dxfParts.push('0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES');
        if (ents.length) dxfParts.push(ents.join('\n'));
        dxfParts.push('0', 'ENDSEC', '0', 'EOF');
        return dxfParts.join('\n');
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

        // Compute U.N.O. (most common) slab thickness for this plan
        var unoCntSvg = Object.create(null), unoThkSvg = 150, unoBestSvg = 0;
        (pl.slabs || []).forEach(function (sl) {
            var t = Math.round(Number(sl.thkMm) || 150);
            unoCntSvg[t] = (unoCntSvg[t] || 0) + 1;
            if (unoCntSvg[t] > unoBestSvg) { unoBestSvg = unoCntSvg[t]; unoThkSvg = t; }
        });

        // Slabs (omit per-panel thickness when matching U.N.O. thickness shown below heading)
        if (showSlabs) {
            pl.slabs.forEach(function (sl) {
                parts.push('<rect x="' + fmtN(sl.x1, 1) + '" y="' + fmtN(sl.z1, 1) + '" width="' + fmtN(sl.x2 - sl.x1, 1) + '" height="' + fmtN(sl.z2 - sl.z1, 1) + '" fill="#f8fafc" stroke="#cbd5e1" stroke-width="' + fmtN(sw, 2) + '"/>');
                var slThkSvg = Math.round(Number(sl.thkMm) || unoThkSvg);
                var slabSvgLbl = (o.useDesignMarks && sl.designMark)
                    ? (slThkSvg !== unoThkSvg ? (sl.designMark + ' (' + slThkSvg + 'mm)') : sl.designMark)
                    : (slThkSvg !== unoThkSvg ? ('S-' + slThkSvg + 'mm') : '');
                if (slabSvgLbl) {
                    parts.push('<text x="' + fmtN((sl.x1 + sl.x2) * 0.5, 1) + '" y="' + fmtN((sl.z1 + sl.z2) * 0.5, 1) + '" text-anchor="middle" dominant-baseline="middle" font-size="' + fmtN(fs * 0.9, 1) + '" font-weight="' + (o.useDesignMarks && sl.designMark ? '700' : '400') + '" fill="' + (o.useDesignMarks && sl.designMark ? '#0e7490' : '#64748b') + '">' + escXml(slabSvgLbl) + '</text>');
                }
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
        // Beams (true width; centerline shown ONLY when beam is not along a main grid)
        function isBeamOnMainGridSvg(bm) {
            var tol = (pl.unit === 'mm') ? 15.0 : 0.015;
            if (Math.abs(bm.z2 - bm.z1) <= tol) {
                var zm = (bm.z1 + bm.z2) * 0.5;
                return pl.zGrids.some(function (g) { return !g.isAdd && Math.abs(g.pos - zm) <= tol; });
            }
            if (Math.abs(bm.x2 - bm.x1) <= tol) {
                var xm = (bm.x1 + bm.x2) * 0.5;
                return pl.xGrids.some(function (g) { return !g.isAdd && Math.abs(g.pos - xm) <= tol; });
            }
            return false;
        }
        function drawBeamSvg(bm, strokeCol) {
            var dx = bm.x2 - bm.x1, dz = bm.z2 - bm.z1;
            var len = Math.sqrt(dx * dx + dz * dz);
            if (len < 1e-4) return;
            var nx = (-dz / len) * (bm.wDraw * 0.5), nz = (dx / len) * (bm.wDraw * 0.5);
            parts.push('<polygon points="' + fmtN(bm.x1 + nx, 1) + ',' + fmtN(bm.z1 + nz, 1) + ' ' + fmtN(bm.x2 + nx, 1) + ',' + fmtN(bm.z2 + nz, 1) + ' ' + fmtN(bm.x2 - nx, 1) + ',' + fmtN(bm.z2 - nz, 1) + ' ' + fmtN(bm.x1 - nx, 1) + ',' + fmtN(bm.z1 - nz, 1) + '" fill="' + strokeCol + '" fill-opacity="0.18" stroke="' + strokeCol + '" stroke-width="' + fmtN(sw, 2) + '"/>');
            if (!isBeamOnMainGridSvg(bm)) {
                parts.push('<line x1="' + fmtN(bm.x1, 1) + '" y1="' + fmtN(bm.z1, 1) + '" x2="' + fmtN(bm.x2, 1) + '" y2="' + fmtN(bm.z2, 1) + '" stroke="#64748b" stroke-width="' + fmtN(sw * 0.7, 2) + '" stroke-dasharray="' + fmtN(0.375 * s, 1) + ' ' + fmtN(0.075 * s, 1) + ' ' + fmtN(0.075 * s, 1) + ' ' + fmtN(0.075 * s, 1) + '"/>');
            }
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
        // Title + U.N.O. slab thickness line below heading
        parts.push('<text x="' + fmtN((pl.minX + pl.maxX) * 0.5, 1) + '" y="' + fmtN(pl.maxZ + padGrid + bubbleR * 2.95, 1) + '" text-anchor="middle" font-size="' + fmtN(fs * 1.25, 1) + '" font-weight="700" fill="#0f172a">' + escXml(pl.levelName.toUpperCase()) + (columnsOnly ? ' — COLUMN LAYOUT PLAN (TOC ' : ' — FRAMING PLAN (TOC ') + (pl.elevM >= 0 ? '+' : '') + pl.elevM.toFixed(3) + ' m)</text>');
        if (!columnsOnly && pl.slabs && pl.slabs.length > 0) {
            parts.push('<text x="' + fmtN((pl.minX + pl.maxX) * 0.5, 1) + '" y="' + fmtN(pl.maxZ + padGrid + bubbleR * 3.85, 1) + '" text-anchor="middle" font-size="' + fmtN(fs * 0.98, 1) + '" font-weight="600" fill="#15803d">Slab Thickness = ' + unoThkSvg + 'mm U.N.O.</text>');
        }
        parts.push('</svg>');
        return parts.join('');
    };

    // Crisp light-theme HTML/SVG preview of the Beam R/F Summary Sheet (TABLE-A + Typ. Sections + Elevation)
    DxfGenerator.buildBeamSummarySvg = function (pl, opts) {
        if (!pl) return '<div class="text-muted">No plan data available.</div>';
        var o = opts || {};
        var tplNote = '';
        if (o.useTemplate !== false && o.templateInfo) {
            var ti = o.templateInfo;
            tplNote = '<div style="font-size:11.5px;padding:6px 10px;background:#eff6ff;border:1px solid #bfdbfe;border-radius:6px;color:#1e3a8a;">' +
                '<strong>✓ DXF Template Active:</strong> <code>' + escXml(ti.name) + '</code> (' + escXml(ti.acadVer) + ' · ' + ti.layerCount + ' layers' +
                (ti.hasTypBeamDetails ? ' · embeds authentic Main Beam, Secondary Beam &amp; Shear Reinf. details with <code>EL' + (pl.elevM >= 0 ? '(+)' : '(-)') + Math.abs(pl.elevM).toFixed(3) + 'M</code> &amp; mark ranges auto-updated' : (' · ' + ti.entityCount + ' template entities included')) +
                ').</div>';
        }
        var seen = Object.create(null);
        var rows = [];
        (pl.mainBeams || []).concat(pl.secBeams || []).forEach(function (b) {
            if (!b.designMark || !b.designDetail || seen[b.designMark]) return;
            seen[b.designMark] = true;
            var bd = b.designDetail;
            var bMm = Math.round(Number(bd.bMm) || Number(b.widthMm) || 300);
            var dMm = Math.round(Number(bd.dMm) || Number(b.depthMm) || 600);
            var hasSfr = Boolean(dMm > 750 || bd.sideFaceBars);
            var topEx = bd.topStartExtra && bd.topEndExtra
                ? (bd.topStartExtra === bd.topEndExtra ? bd.topStartExtra : (bd.topStartExtra + '/' + bd.topEndExtra))
                : (bd.topStartExtra || bd.topEndExtra || '-');
            var legs = Number(bd.stirrupLegs) || 2, stDia = Number(bd.stirrupDia) || 8;
            rows.push({
                mark: (hasSfr ? '*' : '') + String(bd.beamMark),
                rawMark: String(bd.beamMark),
                hasSfr: hasSfr,
                size: bMm + ' × ' + dMm,
                supTopCont: bd.commonTopBars || '-',
                supTopExtra: topEx,
                supBotCont: bd.commonBottomBars || '-',
                s1: bd.sEnd ? (legs + 'L-' + stDia + 'Y-' + bd.sEnd + 'C/C') : (legs + 'L-' + stDia + 'Y-100C/C'),
                spanTopCont: bd.commonTopBars || '-',
                spanBotCont: bd.commonBottomBars || '-',
                spanBotExtra: bd.botMidExtra || '-',
                s2: bd.sMid ? (legs + 'L-' + stDia + 'Y-' + bd.sMid + 'C/C') : (legs + 'L-' + stDia + 'Y-150C/C')
            });
        });
        rows.sort(function (a, b) { return a.rawMark.localeCompare(b.rawMark, undefined, { numeric: true }); });
        var elSign = pl.elevM >= 0 ? '(+)' : '(-)';
        var elAbs = Math.abs(pl.elevM).toFixed(2);
        var drawRows = rows.length > 0 ? rows : [{
            mark: 'FB1', size: '300 × 600', supTopCont: '-', supTopExtra: '-', supBotCont: '-',
            s1: '2L-8Y-100C/C', spanTopCont: '-', spanBotCont: '-', spanBotExtra: '-', s2: '2L-8Y-150C/C'
        }];
        var hasSfr = rows.some(function (r) { return r.hasSfr; });
        var trHtml = drawRows.map(function (r) {
            return '<tr>' +
                '<td style="font-weight:700;color:#0e7490;">' + escXml(r.mark) + '</td>' +
                '<td>' + escXml(r.size) + '</td>' +
                '<td>' + escXml(r.supTopCont) + '</td><td>' + escXml(r.supTopExtra) + '</td><td>' + escXml(r.supBotCont) + '</td><td>' + escXml(r.s1) + '</td>' +
                '<td>' + escXml(r.spanTopCont) + '</td><td>' + escXml(r.spanBotCont) + '</td><td>' + escXml(r.spanBotExtra) + '</td><td>' + escXml(r.s2) + '</td>' +
                '</tr>';
        }).join('');
        var elevSvg =
            '<svg viewBox="0 0 920 340" style="width:100%;max-width:960px;background:#ffffff;border:1px solid #cbd5e1;border-radius:6px;font-family:ROMANC,\'Times New Roman\',Georgia,serif;">' +
            // Section A-A & B-B
            '<g transform="translate(20,16)">' +
              '<rect x="30" y="34" width="54" height="100" fill="none" stroke="#16a34a" stroke-width="2"/>' +
              '<rect x="36" y="40" width="42" height="88" fill="none" stroke="#a21caf" stroke-width="1.5"/>' +
              '<circle cx="42" cy="46" r="3" fill="#dc2626"/><circle cx="57" cy="46" r="3" fill="#dc2626"/><circle cx="72" cy="46" r="3" fill="#dc2626"/>' +
              '<circle cx="42" cy="122" r="3" fill="#dc2626"/><circle cx="57" cy="122" r="3" fill="#dc2626"/><circle cx="72" cy="122" r="3" fill="#dc2626"/>' +
              '<line x1="42" y1="110" x2="72" y2="110" stroke="#a21caf" stroke-width="1.5"/>' +
              '<circle cx="42" cy="110" r="2.8" fill="#dc2626"/><circle cx="72" cy="110" r="2.8" fill="#dc2626"/>' +
              '<line x1="78" y1="110" x2="108" y2="110" stroke="#dc2626" stroke-width="1"/><text x="111" y="114" font-size="10" fill="#15803d">EXTRA(b)</text>' +
              '<line x1="57" y1="46" x2="108" y2="32" stroke="#dc2626" stroke-width="1"/><text x="111" y="36" font-size="10" fill="#15803d">CONT.(c)</text>' +
              '<line x1="78" y1="74" x2="108" y2="74" stroke="#dc2626" stroke-width="1"/><text x="111" y="78" font-size="10" fill="#15803d">S2 / SFR</text>' +
              '<line x1="57" y1="122" x2="108" y2="138" stroke="#dc2626" stroke-width="1"/><text x="111" y="142" font-size="10" fill="#15803d">CONT.(a)</text>' +
              '<text x="57" y="158" font-size="11" font-weight="700" text-anchor="middle" fill="#15803d" text-decoration="underline">SECTION A-A (SPAN)</text>' +
              '<text x="57" y="24" font-size="10" text-anchor="middle" fill="#dc2626">W</text><text x="16" y="88" font-size="10" text-anchor="middle" fill="#dc2626">D</text>' +
            '</g>' +
            '<g transform="translate(220,16)">' +
              '<rect x="30" y="34" width="54" height="100" fill="none" stroke="#16a34a" stroke-width="2"/>' +
              '<rect x="36" y="40" width="42" height="88" fill="none" stroke="#a21caf" stroke-width="1.5"/>' +
              '<circle cx="42" cy="46" r="3" fill="#dc2626"/><circle cx="57" cy="46" r="3" fill="#dc2626"/><circle cx="72" cy="46" r="3" fill="#dc2626"/>' +
              '<line x1="42" y1="58" x2="72" y2="58" stroke="#a21caf" stroke-width="1.5"/>' +
              '<circle cx="42" cy="58" r="2.8" fill="#dc2626"/><circle cx="72" cy="58" r="2.8" fill="#dc2626"/>' +
              '<circle cx="42" cy="122" r="3" fill="#dc2626"/><circle cx="57" cy="122" r="3" fill="#dc2626"/><circle cx="72" cy="122" r="3" fill="#dc2626"/>' +
              '<line x1="78" y1="58" x2="108" y2="58" stroke="#dc2626" stroke-width="1"/><text x="111" y="62" font-size="10" fill="#15803d">EXTRA(d)</text>' +
              '<line x1="57" y1="46" x2="108" y2="32" stroke="#dc2626" stroke-width="1"/><text x="111" y="36" font-size="10" fill="#15803d">CONT.(c)</text>' +
              '<line x1="78" y1="88" x2="108" y2="88" stroke="#dc2626" stroke-width="1"/><text x="111" y="92" font-size="10" fill="#15803d">S1 / SFR</text>' +
              '<line x1="57" y1="122" x2="108" y2="138" stroke="#dc2626" stroke-width="1"/><text x="111" y="142" font-size="10" fill="#15803d">CONT.(a)</text>' +
              '<text x="57" y="158" font-size="11" font-weight="700" text-anchor="middle" fill="#15803d" text-decoration="underline">SECTION B-B (SUPPORT)</text>' +
              '<text x="57" y="24" font-size="10" text-anchor="middle" fill="#dc2626">W</text><text x="16" y="88" font-size="10" text-anchor="middle" fill="#dc2626">D</text>' +
            '</g>' +
            // Longitudinal elevation
            '<g transform="translate(20,185)">' +
              '<line x1="50" y1="-10" x2="50" y2="130" stroke="#94a3b8" stroke-dasharray="5 3"/>' +
              '<line x1="570" y1="-10" x2="570" y2="130" stroke="#94a3b8" stroke-dasharray="5 3"/>' +
              '<circle cx="50" cy="-2" r="14" fill="#fff" stroke="#dc2626" stroke-width="1.3"/><text x="50" y="2" font-size="8" text-anchor="middle" fill="#15803d" font-weight="700">GRID</text>' +
              '<circle cx="570" cy="-2" r="14" fill="#fff" stroke="#dc2626" stroke-width="1.3"/><text x="570" y="2" font-size="8" text-anchor="middle" fill="#15803d" font-weight="700">GRID</text>' +
              '<rect x="34" y="25" width="32" height="80" fill="none" stroke="#dc2626" stroke-width="1.2"/>' +
              '<rect x="554" y="25" width="32" height="80" fill="none" stroke="#dc2626" stroke-width="1.2"/>' +
              '<line x1="66" y1="45" x2="554" y2="45" stroke="#dc2626" stroke-width="1.4"/><line x1="66" y1="85" x2="554" y2="85" stroke="#dc2626" stroke-width="1.4"/>' +
              '<line x1="586" y1="45" x2="860" y2="45" stroke="#dc2626" stroke-width="1.4"/><line x1="586" y1="85" x2="860" y2="85" stroke="#dc2626" stroke-width="1.4"/>' +
              '<line x1="42" y1="51" x2="860" y2="51" stroke="#a21caf" stroke-width="1.8"/><line x1="42" y1="51" x2="42" y2="79" stroke="#a21caf" stroke-width="1.8"/>' +
              '<line x1="44" y1="79" x2="860" y2="79" stroke="#a21caf" stroke-width="1.8"/>' +
              '<line x1="44" y1="57" x2="196" y2="57" stroke="#a21caf" stroke-width="1.5"/>' +
              '<line x1="424" y1="57" x2="670" y2="57" stroke="#a21caf" stroke-width="1.5"/>' +
              '<line x1="102" y1="73" x2="492" y2="73" stroke="#a21caf" stroke-width="1.5"/>' +
              '<line x1="628" y1="73" x2="860" y2="73" stroke="#a21caf" stroke-width="1.5"/>' +
              '<text x="310" y="16" font-size="10" text-anchor="middle" fill="#15803d" font-weight="700">L1 (EFFECTIVE SPAN) · CLEAR SPAN</text>' +
              '<text x="720" y="16" font-size="10" text-anchor="middle" fill="#15803d" font-weight="700">L2 (EFFECTIVE SPAN)</text>' +
              '<text x="128" y="40" font-size="9" text-anchor="middle" fill="#0e7490">0.25 L1 · bar d</text>' +
              '<text x="310" y="40" font-size="9" text-anchor="middle" fill="#0e7490">bar c (CONT)</text>' +
              '<text x="490" y="40" font-size="9" text-anchor="middle" fill="#0e7490">0.25 L1 · bar d</text>' +
              '<text x="630" y="40" font-size="9" text-anchor="middle" fill="#0e7490">0.25 L2</text>' +
              '<text x="310" y="102" font-size="9" text-anchor="middle" fill="#0e7490">bar a (CONT) · bar b (EXTRA)</text>' +
              '<text x="125" y="118" font-size="9" text-anchor="middle" fill="#15803d">S1 (2d)</text>' +
              '<text x="310" y="118" font-size="9" text-anchor="middle" fill="#15803d">S2 (MID SPAN)</text>' +
              '<text x="495" y="118" font-size="9" text-anchor="middle" fill="#15803d">S1 (2d)</text>' +
              '<text x="650" y="118" font-size="9" text-anchor="middle" fill="#15803d">S1 (2d)</text>' +
              '<text x="440" y="142" font-size="12" text-anchor="middle" font-weight="700" fill="#15803d" text-decoration="underline">TYP. DETAIL OF BEAMS (FOR EXTRA BOTTOM BAR IN MID SPAN)</text>' +
            '</g>' +
            '</svg>';

        return '<div style="display:flex;flex-direction:column;gap:12px;font-family:ROMANC,\'Times New Roman\',Georgia,serif;">' +
            '<div style="overflow-x:auto;">' +
              '<div style="font-weight:700;color:#0e7490;text-decoration:underline;margin-bottom:6px;font-size:13px;">TABLE-A: SCHEDULE OF ' + escXml(pl.levelName.toUpperCase()) + ' AT EL ' + elSign + elAbs + ' (TOC)</div>' +
              '<table style="width:100%;border-collapse:collapse;font-family:ROMANC,\'Times New Roman\',Georgia,serif;font-size:11.5px;text-align:center;">' +
                '<thead style="color:#0e7490;">' +
                  '<tr>' +
                    '<th rowspan="4" style="border:1.5px solid #dc2626;padding:4px 6px;">BEAM<br>MKD.</th>' +
                    '<th rowspan="4" style="border:1.5px solid #dc2626;padding:4px 6px;">SIZE<br>W×D<br>mm×mm</th>' +
                    '<th colspan="4" style="border:1.5px solid #dc2626;padding:4px 6px;">SUPPORT REINFORCEMENT (SECTION B-B)</th>' +
                    '<th colspan="4" style="border:1.5px solid #dc2626;padding:4px 6px;">SPAN REINFORCEMENT (SECTION A-A)</th>' +
                  '</tr>' +
                  '<tr>' +
                    '<th colspan="2" style="border:1.5px solid #dc2626;padding:3px 5px;">TOP</th>' +
                    '<th rowspan="3" style="border:1.5px solid #dc2626;padding:3px 5px;">BOTTOM<br>(CONT.)<br>a</th>' +
                    '<th rowspan="3" style="border:1.5px solid #dc2626;padding:3px 5px;">SHEAR<br>REINF.<br>S1</th>' +
                    '<th rowspan="3" style="border:1.5px solid #dc2626;padding:3px 5px;">TOP<br>(CONT.)<br>c</th>' +
                    '<th colspan="2" style="border:1.5px solid #dc2626;padding:3px 5px;">BOTTOM</th>' +
                    '<th rowspan="3" style="border:1.5px solid #dc2626;padding:3px 5px;">SHEAR<br>REINF.<br>S2</th>' +
                  '</tr>' +
                  '<tr>' +
                    '<th style="border:1.5px solid #dc2626;padding:3px 5px;">CONT.</th><th style="border:1.5px solid #dc2626;padding:3px 5px;">EXTRA</th>' +
                    '<th style="border:1.5px solid #dc2626;padding:3px 5px;">CONT.</th><th style="border:1.5px solid #dc2626;padding:3px 5px;">EXTRA</th>' +
                  '</tr>' +
                  '<tr>' +
                    '<th style="border:1.5px solid #dc2626;padding:2px 5px;">c</th><th style="border:1.5px solid #dc2626;padding:2px 5px;">d</th>' +
                    '<th style="border:1.5px solid #dc2626;padding:2px 5px;">a</th><th style="border:1.5px solid #dc2626;padding:2px 5px;">b</th>' +
                  '</tr>' +
                '</thead>' +
                '<tbody style="color:#0891b2;">' + trHtml.replace(/<td /g, '<td style="border:1px solid #dc2626;padding:4px 6px;" ') + '</tbody>' +
              '</table>' +
              (hasSfr ? '<div style="font-size:11px;color:#0e7490;margin-top:4px;font-family:ROMANC,\'Times New Roman\',Georgia,serif;">*  -  3-12Y SIDE FACE REINFORCEMENT ON BOTH FACE (FOR DEPTH &gt; 750 mm)</div>' : '') +
              (rows.length === 0 ? '<div style="font-size:11px;color:#64748b;margin-top:4px;">Tip: Upload &amp; finalise <code>.ANL</code> in Tab 8 (Design Summary &amp; BOQ) to auto-fill all beam marks.</div>' : '') +
            '</div>' +
            tplNote +
            elevSvg +
            '</div>';
    };

    // HTML/SVG previews for Column Schedule (TABLE-B), Footing Schedule (TABLE-C) & General Notes / Title Block
    DxfGenerator.buildColumnScheduleSvg = function (dMap) {
        var colsMap = (dMap && dMap.colDetailsByMemberId) ? dMap.colDetailsByMemberId : {};
        var seen = Object.create(null), rows = [];
        Object.keys(colsMap).forEach(function (mid) {
            var cd = colsMap[mid]; if (!cd) return;
            var mk = String(cd.columnMark || ('C' + mid)); if (seen[mk]) return; seen[mk] = true;
            var d = cd.dims || { shape: 'rectangular', b: 400, d: 400, dia: 400 };
            rows.push([mk, cd.levelName || '-', d.shape === 'circular' ? ('DIA ' + Math.round(d.dia)) : (Math.round(d.b) + ' × ' + Math.round(d.d)),
                cd.selectedBars || '-', cd.steelPct !== null && cd.steelPct !== undefined ? (cd.steelPct + '%') : '-',
                cd.tieLabel || '-', cd.crossTieNote || '-', cd.loMm ? (cd.loMm + ' mm') : '-', (cd.coverMm || 40) + ' mm']);
        });
        rows.sort(function (a, b) { return a[0].localeCompare(b[0], undefined, { numeric: true }); });
        var body = rows.length
            ? rows.map(function (r) { return '<tr>' + r.map(function (c) { return '<td style="border:1px solid #dc2626;padding:4px 6px;">' + escXml(c) + '</td>'; }).join('') + '</tr>'; }).join('')
            : '<tr><td colspan="9" style="border:1px solid #dc2626;padding:8px;color:#64748b;">Upload &amp; finalise .ANL in Tab 8 to populate Column Schedule (TABLE-B).</td></tr>';
        return '<div style="font-family:ROMANC,\'Times New Roman\',Georgia,serif;overflow-x:auto;">' +
            '<div style="font-weight:700;color:#0e7490;text-decoration:underline;margin-bottom:6px;font-size:13px;">TABLE-B: SCHEDULE OF COLUMNS (IS 456:2000 / IS 13920:2016)</div>' +
            '<table style="width:100%;border-collapse:collapse;font-size:11.5px;text-align:center;">' +
            '<thead style="color:#0e7490;"><tr>' + ['COL MKD.', 'LEVEL', 'SIZE (mm)', 'MAIN BARS', 'STEEL %', 'LATERAL TIES', 'CROSS-TIES', 'END ZONE lo', 'COVER'].map(function (h) {
                return '<th style="border:1.5px solid #dc2626;padding:5px 6px;">' + h + '</th>';
            }).join('') + '</tr></thead><tbody style="color:#0891b2;">' + body + '</tbody></table></div>';
    };

    // Crisp light-theme SVG preview for Foundation Plan (true LxB + dashed PCC + fouling warnings!)
    DxfGenerator.buildFoundationPlanSvg = function (pl, fres) {
        var items = (fres && Array.isArray(fres.items)) ? fres.items : [];
        var fouling = (fres && Array.isArray(fres.foulingPairs)) ? fres.foulingPairs : [];
        if (!pl && !items.length) return '<div class="text-muted">Generate model &amp; run Footing Design in Tab 8 first.</div>';
        var s = (pl && pl.unit === 'mm') ? 1000.0 : 1.0;
        var pccOffM = (fres && fres.settings ? (Number(fres.settings.pccOffsetMm) || 100) : 100) / 1000;
        var minX = pl ? pl.minX : 0, maxX = pl ? pl.maxX : 10 * s, minZ = pl ? pl.minZ : 0, maxZ = pl ? pl.maxZ : 8 * s;
        items.forEach(function (it) {
            minX = Math.min(minX, (it.x - it.lengthM * 0.5 - pccOffM) * s);
            maxX = Math.max(maxX, (it.x + it.lengthM * 0.5 + pccOffM) * s);
            minZ = Math.min(minZ, (it.z - it.widthM * 0.5 - pccOffM) * s);
            maxZ = Math.max(maxZ, (it.z + it.widthM * 0.5 + pccOffM) * s);
        });
        var pad = Math.max(1.8 * s, Math.max(maxX - minX, maxZ - minZ) * 0.14);
        var vw = Math.max(1, (maxX - minX) + 2 * pad), vh = Math.max(1, (maxZ - minZ) + 2 * pad);
        var fs = Math.max(0.18 * s, Math.min(vw, vh) * 0.022);
        var sw = Math.max(0.015 * s, Math.min(vw, vh) * 0.0022);
        var warnBanner = fouling.length
            ? '<div style="margin-bottom:8px;padding:7px 10px;background:#fef2f2;border:1px solid #fca5a5;border-radius:6px;color:#991b1b;font-size:12px;"><strong>⚠ ' + fouling.length + ' Foundation Fouling Warning(s):</strong> ' + fouling.map(function (f) { return escXml(f.aMark + ' / ' + f.bMark + ' (' + (f.severity === 'FAIL' ? ('RCC overlap ' + f.overlapXMm + '×' + f.overlapZMm + ' mm') : 'PCC close') + ')'); }).join(' · ') + '</div>'
            : (items.length ? '<div style="margin-bottom:8px;padding:6px 10px;background:#ecfdf5;border:1px solid #86efac;border-radius:6px;color:#166534;font-size:12px;"><strong>✓ No Footing Fouling Detected</strong> — all pads and PCC blinding have safe clearance.</div>' : '');
        var parts = [warnBanner, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="' + fmtN(minX - pad, 1) + ' ' + fmtN(minZ - pad, 1) + ' ' + fmtN(vw, 1) + ' ' + fmtN(vh, 1) + '" style="width:100%;max-height:520px;background:#fff;border:1px solid #cbd5e1;border-radius:6px;font-family:ROMANC,\'Times New Roman\',Georgia,serif;">'];
        if (pl) {
            (pl.xGrids || []).forEach(function (g) {
                parts.push('<line x1="' + fmtN(g.pos, 1) + '" y1="' + fmtN(minZ - pad * 0.65, 1) + '" x2="' + fmtN(g.pos, 1) + '" y2="' + fmtN(maxZ + pad * 0.65, 1) + '" stroke="#94a3b8" stroke-width="' + fmtN(sw * 0.7, 2) + '" stroke-dasharray="' + fmtN(0.4 * s, 1) + ' ' + fmtN(0.2 * s, 1) + '"/>');
                parts.push('<circle cx="' + fmtN(g.pos, 1) + '" cy="' + fmtN(minZ - pad * 0.75, 1) + '" r="' + fmtN(fs * 0.9, 1) + '" fill="#eff6ff" stroke="#1d4ed8" stroke-width="' + fmtN(sw, 2) + '"/>');
                parts.push('<text x="' + fmtN(g.pos, 1) + '" y="' + fmtN(minZ - pad * 0.75, 1) + '" text-anchor="middle" dominant-baseline="central" font-size="' + fmtN(fs * 0.9, 1) + '" font-weight="700" fill="#1e3a8a">' + escXml(g.label) + '</text>');
            });
            (pl.zGrids || []).forEach(function (g) {
                parts.push('<line x1="' + fmtN(minX - pad * 0.65, 1) + '" y1="' + fmtN(g.pos, 1) + '" x2="' + fmtN(maxX + pad * 0.65, 1) + '" y2="' + fmtN(g.pos, 1) + '" stroke="#94a3b8" stroke-width="' + fmtN(sw * 0.7, 2) + '" stroke-dasharray="' + fmtN(0.4 * s, 1) + ' ' + fmtN(0.2 * s, 1) + '"/>');
                parts.push('<circle cx="' + fmtN(minX - pad * 0.75, 1) + '" cy="' + fmtN(g.pos, 1) + '" r="' + fmtN(fs * 0.9, 1) + '" fill="#eff6ff" stroke="#1d4ed8" stroke-width="' + fmtN(sw, 2) + '"/>');
                parts.push('<text x="' + fmtN(minX - pad * 0.75, 1) + '" y="' + fmtN(g.pos, 1) + '" text-anchor="middle" dominant-baseline="central" font-size="' + fmtN(fs * 0.9, 1) + '" font-weight="700" fill="#1e3a8a">' + escXml(g.label) + '</text>');
            });
        }
        items.forEach(function (it) {
            var cx = it.x * s, cz = it.z * s;
            var fw = it.lengthM * s, fd = it.widthM * s;
            var pw = (it.lengthM + 2 * pccOffM) * s, pd = (it.widthM + 2 * pccOffM) * s;
            var cw = (it.colBMm / 1000) * s, cd = (it.colDMm / 1000) * s;
            var isComb = it.type === 'combined';
            parts.push('<rect x="' + fmtN(cx - pw * 0.5, 1) + '" y="' + fmtN(cz - pd * 0.5, 1) + '" width="' + fmtN(pw, 1) + '" height="' + fmtN(pd, 1) + '" fill="none" stroke="#64748b" stroke-width="' + fmtN(sw * 0.8, 2) + '" stroke-dasharray="' + fmtN(0.18 * s, 1) + ' ' + fmtN(0.10 * s, 1) + '"/>');
            parts.push('<rect x="' + fmtN(cx - fw * 0.5, 1) + '" y="' + fmtN(cz - fd * 0.5, 1) + '" width="' + fmtN(fw, 1) + '" height="' + fmtN(fd, 1) + '" fill="' + (isComb ? '#fef3c7' : '#e0f2fe') + '" fill-opacity="0.65" stroke="' + (isComb ? '#b45309' : '#0284c7') + '" stroke-width="' + fmtN(sw * 1.4, 2) + '"/>');
            var fColsSvg = (Array.isArray(it.columns) && it.columns.length)
                ? it.columns
                : [{ x: it.x, z: it.z, bMm: it.colBMm, dMm: it.colDMm }];
            fColsSvg.forEach(function (col) {
                var ccw = (col.bMm / 1000) * s, ccd = (col.dMm / 1000) * s;
                parts.push('<rect x="' + fmtN(col.x * s - ccw * 0.5, 1) + '" y="' + fmtN(col.z * s - ccd * 0.5, 1) + '" width="' + fmtN(ccw, 1) + '" height="' + fmtN(ccd, 1) + '" fill="#0c4a6e"/>');
            });
            parts.push('<text x="' + fmtN(cx, 1) + '" y="' + fmtN(cz - fd * 0.5 - fs * 0.35, 1) + '" text-anchor="middle" font-size="' + fmtN(fs * 0.85, 1) + '" font-weight="700" fill="#0f172a">' + escXml(it.mark + ' (' + Math.round(it.lengthM * 1000) + '×' + Math.round(it.widthM * 1000) + ')') + '</text>');
        });
        fouling.forEach(function (fp) {
            var fx1 = fp.minX * s - 0.12 * s, fx2 = fp.maxX * s + 0.12 * s, fz1 = fp.minZ * s - 0.12 * s, fz2 = fp.maxZ * s + 0.12 * s;
            parts.push('<rect x="' + fmtN(fx1, 1) + '" y="' + fmtN(fz1, 1) + '" width="' + fmtN(fx2 - fx1, 1) + '" height="' + fmtN(fz2 - fz1, 1) + '" fill="#ef4444" fill-opacity="0.12" stroke="#dc2626" stroke-width="' + fmtN(sw * 1.8, 2) + '" stroke-dasharray="' + fmtN(0.25 * s, 1) + ' ' + fmtN(0.12 * s, 1) + '"/>');
            parts.push('<text x="' + fmtN((fx1 + fx2) * 0.5, 1) + '" y="' + fmtN(fz2 + fs * 0.95, 1) + '" text-anchor="middle" font-size="' + fmtN(fs * 0.82, 1) + '" font-weight="700" fill="#dc2626">' + escXml((fp.severity === 'FAIL' ? 'FOULING: ' : 'PCC CLOSE: ') + fp.aMark + '/' + fp.bMark) + '</text>');
        });
        if (!items.length) {
            parts.push('<text x="' + fmtN((minX + maxX) * 0.5, 1) + '" y="' + fmtN((minZ + maxZ) * 0.5, 1) + '" text-anchor="middle" font-size="' + fmtN(fs * 1.1, 1) + '" fill="#64748b">Upload .ANL with SUPPORT REACTIONS in Tab 8 → Footings (IS 456)</text>');
        }
        parts.push('<text x="' + fmtN((minX + maxX) * 0.5, 1) + '" y="' + fmtN(maxZ + pad * 0.78, 1) + '" text-anchor="middle" font-size="' + fmtN(fs * 1.1, 1) + '" font-weight="700" fill="#0f172a">FOUNDATION LAYOUT PLAN (1:1)</text>');
        parts.push('</svg>');
        return parts.join('');
    };

    DxfGenerator.buildFootingScheduleSvg = function (fres) {
        var sched = (fres && Array.isArray(fres.schedule)) ? fres.schedule : [];
        var body = sched.length
            ? sched.map(function (g) {
                return '<tr>' + [g.mark, g.type.toUpperCase(), g.count, Math.round(g.lengthM * 1000) + '×' + Math.round(g.widthM * 1000) + '×' + g.depthMm, g.barsTopX || '-', g.barsTopZ || '-', g.barsX, g.barsZ, g.critLc ? ('L/C ' + g.critLc) : '-', g.pServMax.toFixed(0), g.qMax.toFixed(1), g.status]
                    .map(function (c) { return '<td style="border:1px solid #dc2626;padding:4px 6px;">' + escXml(c) + '</td>'; }).join('') + '</tr>';
            }).join('')
            : '<tr><td colspan="12" style="border:1px solid #dc2626;padding:8px;color:#64748b;">Run Footing Design in Tab 8 (Footings IS 456) with .ANL support reactions to populate TABLE-C.</td></tr>';
        return '<div style="font-family:ROMANC,\'Times New Roman\',Georgia,serif;overflow-x:auto;">' +
            '<div style="font-weight:700;color:#0e7490;text-decoration:underline;margin-bottom:6px;font-size:13px;">TABLE-C: SCHEDULE OF FOUNDATIONS (IS 456:2000)</div>' +
            '<table style="width:100%;border-collapse:collapse;font-size:11.5px;text-align:center;">' +
            '<thead style="color:#0e7490;"><tr>' + ['MARK', 'TYPE', 'NOS.', 'SIZE L×B×D (mm)', 'TOP X (≥0.12%)', 'TOP Z (≥0.12%)', 'BOT X (≥0.17%)', 'BOT Z (≥0.17%)', 'CRIT. L/C', 'P SERV (kN)', 'q MAX (kN/m²)', 'STATUS'].map(function (h) {
                return '<th style="border:1.5px solid #dc2626;padding:5px 6px;">' + h + '</th>';
            }).join('') + '</tr></thead><tbody style="color:#0891b2;">' + body + '</tbody></table></div>';
    };

    DxfGenerator.buildSlabScheduleSvg = function (sres) {
        var sched = (sres && Array.isArray(sres.schedule)) ? sres.schedule : [];
        var body = sched.length
            ? sched.map(function (g) {
                return '<tr>' + [g.mark, g.type.toUpperCase(), g.thkMm, g.count, (g.levels || []).join(', ') || '-', g.mainBar || '-', g.distBar || '-', g.topExtra || '-', Number(g.areaM2 || 0).toFixed(1), g.status]
                    .map(function (c) { return '<td style="border:1px solid #dc2626;padding:4px 6px;">' + escXml(c) + '</td>'; }).join('') + '</tr>';
            }).join('')
            : '<tr><td colspan="10" style="border:1px solid #dc2626;padding:8px;color:#64748b;">Generate building model to populate Slab R/F Schedule (TABLE-D).</td></tr>';
        return '<div style="font-family:ROMANC,\'Times New Roman\',Georgia,serif;overflow-x:auto;">' +
            '<div style="font-weight:700;color:#0e7490;text-decoration:underline;margin-bottom:6px;font-size:13px;">TABLE-D: SCHEDULE OF SLABS (IS 456:2000 ANNEX D)</div>' +
            '<table style="width:100%;border-collapse:collapse;font-size:11.5px;text-align:center;">' +
            '<thead style="color:#0e7490;"><tr>' + ['SLAB MKD.', 'TYPE', 'THK (mm)', 'NOS.', 'LEVELS', 'MAIN SHORT', 'DIST. LONG', 'TOP EXTRA', 'AREA (m²)', 'STATUS'].map(function (h) {
                return '<th style="border:1.5px solid #dc2626;padding:5px 6px;">' + h + '</th>';
            }).join('') + '</tr></thead><tbody style="color:#0891b2;">' + body + '</tbody></table></div>';
    };

    DxfGenerator.buildNotesTitleBlockSvg = function (pm) {
        var m = pm || {};
        return '<div style="font-family:ROMANC,\'Times New Roman\',Georgia,serif;border:2px solid #0f172a;padding:14px 16px;background:#fff;max-width:760px;">' +
            '<div style="font-weight:700;color:#15803d;text-decoration:underline;font-size:13px;margin-bottom:6px;">GENERAL NOTES</div>' +
            '<ol style="margin:0 0 12px 18px;font-size:11.5px;line-height:1.55;color:#0f172a;">' +
            '<li>ALL DIMENSIONS ARE IN mm UNLESS OTHERWISE STATED. DO NOT SCALE.</li>' +
            '<li>DESIGN CODES: IS 456:2000, IS 1893:2016, IS 13920:2016, IS 875:2015.</li>' +
            '<li>CONCRETE: <strong>' + escXml(m.concreteGrade || 'M25') + '</strong> | STEEL: <strong>' + escXml(m.rebarGrade || 'Fe500') + '</strong> | EXPOSURE: <strong>' + escXml(m.exposure || 'MODERATE') + '</strong>.</li>' +
            '<li>CLEAR COVER: FOOTING ' + (m.footCoverMm || 50) + 'mm | COL ' + (m.colClearMm || 40) + 'mm | BEAM (BG/AG) ' + (m.beamClearBelowMm || 40) + '/' + (m.beamClearAboveMm || 30) + 'mm | SLAB 20mm.</li>' +
            '<li>135° SEISMIC HOOKS ON ALL STIRRUPS &amp; TIES. LAP = 48d (STAGGERED 50%).</li>' +
            '</ol>' +
            '<table style="width:100%;border-collapse:collapse;font-size:11.5px;">' +
            '<tr><td style="border:1px solid #0f172a;padding:4px 8px;"><strong>PROJECT:</strong> ' + escXml(m.projectName || 'RCC BUILDING') + '</td>' +
            '<td style="border:1px solid #0f172a;padding:4px 8px;"><strong>CLIENT:</strong> ' + escXml(m.clientName || '-') + '</td></tr>' +
            '<tr><td style="border:1px solid #0f172a;padding:4px 8px;"><strong>REV R0:</strong> ' + escXml(m.dateStr || new Date().toISOString().slice(0, 10)) + ' — ISSUED FOR APPROVAL</td>' +
            '<td style="border:1px solid #0f172a;padding:4px 8px;"><strong>SCALE:</strong> 1:100 · RCC2STD</td></tr></table></div>';
    };

    global.DxfGenerator = DxfGenerator;
})(typeof window !== 'undefined' ? window : globalThis);
