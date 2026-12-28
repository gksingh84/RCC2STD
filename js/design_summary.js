/*
 * design_summary.js — Offline STAAD.Pro IS 456:2000 & IS 13920:2016 Design Summary, BBS & BOQ Engine
 *
 * Compatible with RCC2STD:
 *  - Auto-links to the active in-memory RCC2STD model (preserves level labels, member kinds,
 *    circular columns, BETA angles, and grid coordinates).
 *  - Or imports an external .STD file using existing StdSync.parseStd() (zero duplicate .STD parser).
 *  - Parses one or more STAAD .ANL / .OUT / .TXT design output files (columns incl. circular,
 *    beams, station-wise Ast, shear schedules, torsion warnings, deep-beam & tauc_max failures).
 *  - Applies IS 456:2000 design checks with optional IS 13920:2016 ductile detailing rules (default ON).
 *  - Supports live inline bar overrides for beams and columns with instant Ast / % / BBS / BOQ recalc.
 */
(function (global) {
    'use strict';

    var DesignSummary = {};

    var DEFAULT_BEAM_DIAS = [12, 16, 20, 25, 28, 32];
    var DEFAULT_COL_DIAS = [12, 16, 20, 25, 28, 32, 36];
    var STIRRUP_DIAS = [8, 10, 12];

    function num(v) {
        if (v === null || v === undefined) return null;
        var s = String(v).replace(/,/g, '').trim();
        if (s === '') return null;
        var n = Number(s);
        return isFinite(n) ? n : null;
    }

    function round(v, d) {
        if (!isFinite(v)) return null;
        var p = Math.pow(10, d === undefined ? 2 : d);
        return Math.round(v * p) / p;
    }

    function barArea(dia) {
        return Math.PI * dia * dia / 4;
    }

    function weightKg(dia, lenMm, qty) {
        return qty * (lenMm / 1000) * (dia * dia / 162);
    }

    function coordKey(v) {
        return isFinite(v) ? Number(v.toFixed(3)) : 0;
    }

    function expandIds(s) {
        var out = [];
        var seen = Object.create(null);
        var text = String(s || '').replace(/,/g, ' ');
        var re = /(\d+)\s+TO\s+(\d+)|(\d+)/gi;
        var m;
        while ((m = re.exec(text)) !== null) {
            if (m[1]) {
                var a = parseInt(m[1], 10), b = parseInt(m[2], 10);
                var step = a <= b ? 1 : -1;
                if (Math.abs(b - a) > 25000) continue;
                for (var i = a; i !== b + step; i += step) {
                    if (!seen[i]) { seen[i] = true; out.push(i); }
                }
            } else {
                var id = parseInt(m[3], 10);
                if (!seen[id]) { seen[id] = true; out.push(id); }
            }
        }
        return out;
    }

    function normalizeFy(rawFy, snapMton) {
        var fy = num(rawFy);
        if (!fy || fy <= 0) return 500;
        if (snapMton) {
            if (fy >= 485 && fy <= 505) return 500;
            if (fy >= 402 && fy <= 420) return 415;
            if (fy >= 540 && fy <= 560) return 550;
            if (fy >= 242 && fy <= 255) return 250;
        }
        return fy;
    }

    function parseSteelGradeFy(str, fallback, snapMton) {
        var m = String(str || '').match(/(\d+(?:\.\d+)?)/);
        return m ? normalizeFy(m[1], snapMton) : (fallback || 500);
    }

    // Parse user or generated bar text like "2Y20 + 2Y16", "4-20d", "8Y20", "None", "—"
    DesignSummary.parseBarText = function (text) {
        var raw = String(text || '').trim();
        if (!raw || /^(none|—|-|0|nil|n\/a)$/i.test(raw)) {
            return { ok: true, empty: true, layers: [], count: 0, ast: 0, maxDia: 0, minDia: 0, text: 'None' };
        }
        var layers = [];
        var re = /(\d+)\s*(?:[YyTt#]|-\s*|nos?\.?\s*(?:of\s*)?)\s*(\d+)(?:\s*(?:d|dia|mm))?/g;
        var m;
        while ((m = re.exec(raw)) !== null) {
            var cnt = parseInt(m[1], 10);
            var dia = parseInt(m[2], 10);
            if (cnt > 0 && dia >= 6 && dia <= 50) {
                layers.push({ count: cnt, dia: dia });
            }
        }
        if (!layers.length) {
            return { ok: false, empty: false, layers: [], count: 0, ast: 0, maxDia: 0, minDia: 0, text: raw, error: 'Use format like 2Y20 or 2Y20 + 2Y16' };
        }
        var count = 0, ast = 0, maxDia = 0, minDia = Infinity;
        for (var i = 0; i < layers.length; i++) {
            count += layers[i].count;
            ast += layers[i].count * barArea(layers[i].dia);
            if (layers[i].dia > maxDia) maxDia = layers[i].dia;
            if (layers[i].dia < minDia) minDia = layers[i].dia;
        }
        return {
            ok: true,
            empty: false,
            layers: layers,
            count: count,
            ast: ast,
            dia: layers[0].dia,
            maxDia: maxDia,
            minDia: minDia === Infinity ? 0 : minDia,
            layerCount: layers.length,
            text: layers.map(function (l) { return l.count + 'Y' + l.dia; }).join(' + ')
        };
    };

    function formatBars(bar) {
        if (!bar) return 'NO VALID COMBO';
        if (bar.empty) return 'None';
        var layers = (Array.isArray(bar.layers) && bar.layers.length) ? bar.layers : [{ count: bar.count, dia: bar.dia }];
        return layers.map(function (l) { return l.count + 'Y' + l.dia; }).join(' + ');
    }

    DesignSummary.defaultSettings = function () {
        return {
            ductileMode: true,            // true = IS 456:2000 + IS 13920:2016 ductile detailing
            coverBeamMm: 40,
            coverColMm: 40,
            aggSizeMm: 20,
            hookAllowanceMm: 160,         // used if autoHook135 is false
            autoHook135: true,            // IS 13920 135° hook allowance = 24 * tieDia (min 150 mm)
            lapFactorD: 48,               // lap length = lapFactorD * maxBarDia (when explicit lapMm == 0)
            explicitLapMm: 0,             // > 0 overrides lapFactorD
            curtailmentMode: 'is13920',   // 'is13920' (0.30L top extra, 0.70L bot extra) | 'full_length'
            minMarginPct: 0,
            maxMarginPct: '',             // '' = unlimited
            colMinPct: 0.8,
            colMaxPctDuctile: 4.0,        // IS 13920 / lap splice zone
            colMaxPctOrdinary: 6.0,       // IS 456 Cl. 26.5.3.1(a)
            beamMaxPctDuctile: 2.5,       // IS 13920 Cl. 6.2.2
            beamMaxPctOrdinary: 4.0,      // IS 456 Cl. 26.5.1.1(b)
            beamMinBars: 2,
            allowedBeamDias: DEFAULT_BEAM_DIAS.slice(),
            allowedColDias: DEFAULT_COL_DIAS.slice(),
            crossTieRule: 'alternate',    // 'alternate' | 'every'
            snapMtonFy: true,             // Snap Fe490->Fe500, Fe407->Fe415
            duplicatePolicy: 'overwrite_latest' // 'overwrite_latest' | 'keep_first'
        };
    };

    // -------------------------------------------------------------------------
    // 1. GEOMETRY ADAPTERS (Active RCC2STD Model OR External .STD via StdSync)
    // -------------------------------------------------------------------------

    function parseStdGroupsAndUnit(stdText) {
        var rawLines = String(stdText || '').split(/\r?\n/);
        var logical = [];
        for (var i = 0; i < rawLines.length; i++) {
            var ln = rawLines[i].trim();
            while (ln.endsWith('-') && i + 1 < rawLines.length) {
                ln = ln.slice(0, -1).trim() + ' ' + rawLines[++i].trim();
            }
            if (ln && ln.charAt(0) !== '*') logical.push(ln);
        }
        var unit = '';
        var inGroup = false;
        var groups = Object.create(null);
        var groupByMember = Object.create(null);
        for (var li = 0; li < logical.length; li++) {
            var line = logical[li];
            if (!unit) {
                var um = line.match(/^UNIT\s+(\S+)\s+(\S+)/i);
                if (um) unit = um[1].toUpperCase() + ' ' + um[2].toUpperCase();
            }
            if (/^START\s+GROUP\s+DEFINITION/i.test(line)) { inGroup = true; continue; }
            if (/^END\s+GROUP\s+DEFINITION/i.test(line)) { inGroup = false; continue; }
            if (inGroup) {
                var gm = line.match(/^(_[A-Za-z0-9_]+|[A-Za-z][A-Za-z0-9_]*)\s+(.+)$/);
                if (gm && !/^(MEMBER|JOINT|PLATE|ELEMENT)$/i.test(gm[1])) {
                    var gName = gm[1];
                    var rest = gm[2].replace(/^(MEMBER|JOINT|PLATE|ELEMENT)\s+/i, '');
                    var isMembGroup = !/^(JOINT|PLATE|ELEMENT)\s+/i.test(gm[2]);
                    if (isMembGroup) {
                        var ids = expandIds(rest);
                        if (!groups[gName]) groups[gName] = [];
                        for (var k = 0; k < ids.length; k++) {
                            groups[gName].push(ids[k]);
                            if (!groupByMember[ids[k]]) groupByMember[ids[k]] = gName;
                        }
                    }
                }
            }
        }
        return { unit: unit, groups: groups, groupByMember: groupByMember };
    }

    function cleanGroupLabel(gName) {
        return String(gName || '').replace(/^_+/, '').replace(/_/g, ' ').trim();
    }

    function computeMemberGeom(a, b) {
        var dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
        var L = Math.sqrt(dx * dx + dy * dy + dz * dz);
        var horiz = Math.sqrt(dx * dx + dz * dz);
        var isVert = Math.abs(dy) > Math.max(horiz, 1e-6) * 1.5;
        var isHoriz = Math.abs(dy) <= Math.max(L * 0.025, 1e-4);
        var axis = isVert ? 'Y' : (Math.abs(dx) >= Math.abs(dz) ? 'X' : 'Z');
        return {
            dx: dx, dy: dy, dz: dz, lengthM: L,
            classification: isVert ? 'column' : (isHoriz ? 'beam' : 'inclined'),
            axis: axis,
            startElev: coordKey(a.y),
            endElev: coordKey(b.y),
            midElev: coordKey((a.y + b.y) / 2)
        };
    }

    DesignSummary.buildGeometryFromStd = function (stdText, sourceName) {
        if (typeof global.StdSync === 'undefined' || !global.StdSync.parseStd) {
            throw new Error('StdSync module is not loaded. Ensure js/std_sync.js is included.');
        }
        var parsed = global.StdSync.parseStd(stdText);
        var extra = parseStdGroupsAndUnit(stdText);
        var nodes = Object.create(null);
        var nodeIds = Object.keys(parsed.nodes || {});
        for (var i = 0; i < nodeIds.length; i++) {
            var nd = parsed.nodes[nodeIds[i]];
            nodes[nd.id] = {
                id: nd.id,
                x: nd.xM,
                y: nd.yM,
                z: nd.zM,
                isSupport: Boolean(parsed.supports && parsed.supports[nd.id]),
                gridLabel: ''
            };
        }
        var members = Object.create(null);
        var membIds = Object.keys(parsed.members || {});
        for (var j = 0; j < membIds.length; j++) {
            var mm = parsed.members[membIds[j]];
            var a = nodes[mm.n1], b = nodes[mm.n2];
            if (!a || !b) continue;
            var gm = computeMemberGeom(a, b);
            var prop = (parsed.memberProps && parsed.memberProps[mm.id]) || null;
            var isCirc = Boolean(prop && prop.shape === 'circular');
            var gName = extra.groupByMember[mm.id] || '';
            var kind = (gm.classification === 'column') ? 'column' : (gm.classification === 'beam' ? 'main_beam' : 'inclined');
            if (gName && /SEC/i.test(gName) && kind !== 'column') kind = 'secondary_beam';
            var levelLabel = gName && kind !== 'column' ? cleanGroupLabel(gName) : (kind === 'column' ? (gm.startElev.toFixed(2) + ' to ' + gm.endElev.toFixed(2) + ' m') : ('EL ' + (gm.midElev >= 0 ? '+' : '') + gm.midElev.toFixed(3) + ' m'));
            members[mm.id] = {
                id: mm.id,
                n1: mm.n1,
                n2: mm.n2,
                lengthM: gm.lengthM,
                classification: gm.classification,
                kind: kind,
                axis: gm.axis,
                startElev: gm.startElev,
                endElev: gm.endElev,
                midElev: gm.midElev,
                levelName: levelLabel,
                groupName: gName,
                gridInfo: '',
                betaDeg: (parsed.memberBeta && parsed.memberBeta[mm.id] !== undefined) ? parsed.memberBeta[mm.id] : 0,
                shape: isCirc ? 'circular' : 'rectangular',
                diaMm: isCirc ? (prop.diaMm || prop.ydMm || 0) : 0,
                ydMm: prop ? (prop.ydMm || 0) : 0,
                zdMm: prop ? (prop.zdMm || 0) : 0
            };
        }
        var plates = [];
        var plateIds = Object.keys(parsed.plates || {});
        for (var pi = 0; pi < plateIds.length; pi++) {
            var pl = parsed.plates[plateIds[pi]];
            if (!pl || !Array.isArray(pl.nodes) || pl.nodes.length < 3) continue;
            var pProp = parsed.plateProps && parsed.plateProps[pl.id];
            plates.push({
                id: pl.id,
                nodes: pl.nodes.slice(),
                thicknessMm: (pProp && pProp.thicknessMm) ? pProp.thicknessMm : 150
            });
        }
        return {
            sourceType: 'std_file',
            sourceName: sourceName || 'Uploaded .STD',
            rawStdText: String(stdText || ''),
            unit: extra.unit || 'METER KN',
            nodes: nodes,
            members: members,
            plates: plates,
            groups: extra.groups,
            nodeCount: Object.keys(nodes).length,
            memberCount: Object.keys(members).length,
            plateCount: plates.length,
            warnings: parsed.warnings || []
        };
    };

    // Convert parsed external .STD geometry into a full { project, result: { grid, model } } bundle
    // compatible with ThreePreview, DxfGenerator, and DesignDocGenerator (canonical meters).
    DesignSummary.toPreviewBundle = function (geom) {
        if (!geom || !geom.nodes || !geom.members) return null;
        var nodesArr = [];
        var nodeById = Object.create(null);
        Object.keys(geom.nodes).forEach(function (nid) {
            var n = geom.nodes[nid];
            var obj = {
                id: Number(n.id),
                x: Number(n.x) || 0,
                y: Number(n.y) || 0,
                z: Number(n.z) || 0,
                key: coordKey(n.x) + '|' + coordKey(n.y) + '|' + coordKey(n.z),
                kind: 'primary',
                gridLabel: n.gridLabel || '',
                levelName: '',
                isSupport: Boolean(n.isSupport)
            };
            nodesArr.push(obj);
            nodeById[obj.id] = obj;
        });
        nodesArr.sort(function (a, b) { return a.id - b.id; });

        var membersArr = [];
        var elevMap = Object.create(null);
        var xSet = [], zSet = [];
        function pushUniq(arr, val, tol) {
            for (var k = 0; k < arr.length; k++) if (Math.abs(arr[k] - val) <= tol) return;
            arr.push(val);
        }

        Object.keys(geom.members).forEach(function (mid) {
            var m = geom.members[mid];
            var a = nodeById[m.n1], b = nodeById[m.n2];
            if (!a || !b) return;
            var isCol = m.classification === 'column' || m.kind === 'column';
            var isCirc = isCol && m.shape === 'circular';
            if (isCol) {
                pushUniq(xSet, (a.x + b.x) * 0.5, 0.05);
                pushUniq(zSet, (a.z + b.z) * 0.5, 0.05);
            } else if (m.classification === 'beam') {
                var eKey = coordKey((a.y + b.y) * 0.5).toFixed(3);
                if (!elevMap[eKey]) elevMap[eKey] = { elevM: coordKey((a.y + b.y) * 0.5), label: m.levelName || ('EL ' + eKey + ' m'), hasSlab: false };
            }
            var wMm = isCol ? 0 : (Number(m.zdMm) || 300);
            var dMm = isCol ? 0 : (Number(m.ydMm) || 500);
            var dxMm = isCol ? (isCirc ? (Number(m.diaMm || m.ydMm) || 400) : (Number(m.zdMm || m.ydMm) || 400)) : 0;
            var dzMm = isCol ? (isCirc ? (Number(m.diaMm || m.ydMm) || 400) : (Number(m.ydMm || m.zdMm) || 400)) : 0;
            membersArr.push({
                id: Number(m.id),
                n1: a.id,
                n2: b.id,
                kind: isCol ? 'column' : (m.kind === 'secondary_beam' ? 'secondary_beam' : 'main_beam'),
                levelName: m.levelName || '',
                direction: m.axis || '',
                gridInfo: m.gridInfo || '',
                widthMm: wMm,
                depthMm: dMm,
                dimXMm: dxMm,
                dimZMm: dzMm,
                shape: isCol ? (isCirc ? 'circular' : 'rectangular') : 'rectangular',
                diaMm: isCirc ? (Number(m.diaMm || m.ydMm) || 400) : 0,
                beta: Number(m.betaDeg) || 0,
                length: Number(m.lengthM) || 0
            });
        });
        membersArr.sort(function (a, b) { return a.id - b.id; });

        var platesArr = (geom.plates || []).map(function (pl) {
            var pts = pl.nodes.map(function (nid) { return nodeById[nid]; }).filter(Boolean);
            var avgY = pts.length ? pts.reduce(function (s, p) { return s + p.y; }, 0) / pts.length : 0;
            var ek = coordKey(avgY).toFixed(3);
            if (elevMap[ek]) elevMap[ek].hasSlab = true;
            return {
                id: Number(pl.id),
                nodes: pl.nodes.slice(),
                thicknessMm: Number(pl.thicknessMm) || 150,
                bayId: String(pl.id),
                levelName: elevMap[ek] ? elevMap[ek].label : ('EL ' + ek + ' m')
            };
        });

        // Fall back to all nodes if no columns found for grid detection
        if (!xSet.length || !zSet.length) {
            nodesArr.forEach(function (n) { pushUniq(xSet, n.x, 0.05); pushUniq(zSet, n.z, 0.05); });
        }
        xSet.sort(function (a, b) { return a - b; });
        zSet.sort(function (a, b) { return a - b; });
        var xLabels = xSet.map(function (_, i) { return 'X' + (i + 1); });
        var zLabels = zSet.map(function (_, i) { return 'Z' + (i + 1); });

        var activeLevels = Object.keys(elevMap).map(function (k) { return elevMap[k]; })
            .sort(function (a, b) { return a.elevM - b.elevM; })
            .map(function (lv, idx) {
                return {
                    id: 'ext_lv_' + idx,
                    name: lv.label,
                    category: 'floor',
                    elevation: lv.elevM,
                    hasBeams: true,
                    hasSlab: lv.hasSlab
                };
            });

        var cleanName = String(geom.sourceName || 'External_STD').replace(/\.(std|txt)$/i, '');
        var synthProject = {
            projectName: cleanName,
            buildingName: 'External STAAD Model (' + geom.sourceName + ')',
            lengthUnit: 'METER',
            forceUnit: 'KN',
            column: { shape: 'rectangular', dimX: 400, dimZ: 400 },
            options: { supportType: 'FIXED', raisedZones: [] },
            materials: { concreteGrade: 'M25', steelGrade: 'Fe500' },
            loadings: {}
        };
        var grid = {
            unit: 'METER',
            xCoords: xSet,
            zCoords: zSet,
            xLabels: xLabels,
            zLabels: zLabels,
            addXGrids: [],
            addZGrids: [],
            activeLevels: activeLevels
        };
        var model = {
            nodes: nodesArr,
            nodeById: nodeById,
            members: membersArr,
            plates: platesArr
        };
        return {
            project: synthProject,
            result: { grid: grid, model: model, validation: { errors: [], warnings: [] } }
        };
    };

    DesignSummary.buildGeometryFromActiveModel = function (model, project) {
        if (!model || !Array.isArray(model.nodes) || !Array.isArray(model.members)) {
            return null;
        }
        var unitTok = (project && project.units && project.units.length) ? String(project.units.length).toUpperCase() : 'METER';
        var lenScale = unitTok === 'MILLIMETER' ? 0.001 : (unitTok === 'CENTIMETER' ? 0.01 : (unitTok === 'FEET' ? 0.3048 : (unitTok === 'INCH' ? 0.0254 : 1.0)));
        var nodes = Object.create(null);
        for (var i = 0; i < model.nodes.length; i++) {
            var nd = model.nodes[i];
            nodes[nd.id] = {
                id: nd.id,
                x: coordKey(nd.x * lenScale),
                y: coordKey(nd.y * lenScale),
                z: coordKey(nd.z * lenScale),
                isSupport: Boolean(nd.isSupport),
                gridLabel: nd.gridLabel || ''
            };
        }
        var members = Object.create(null);
        var groups = Object.create(null);
        for (var j = 0; j < model.members.length; j++) {
            var m = model.members[j];
            var a = nodes[m.n1], b = nodes[m.n2];
            if (!a || !b) continue;
            var gm = computeMemberGeom(a, b);
            var isCol = m.kind === 'column' || gm.classification === 'column';
            var isCirc = isCol && m.shape === 'circular';
            var ydMm = isCol ? (isCirc ? (Number(m.diaMm || m.dimXMm) || 0) : (Number(m.dimZMm || m.dimXMm) || 0)) : (Number(m.depthMm) || 0);
            var zdMm = isCol ? (isCirc ? (Number(m.diaMm || m.dimXMm) || 0) : (Number(m.dimXMm || m.dimZMm) || 0)) : (Number(m.widthMm) || 0);
            var lvl = m.levelName || (isCol ? (gm.startElev.toFixed(2) + ' to ' + gm.endElev.toFixed(2) + ' m') : ('EL ' + (gm.midElev >= 0 ? '+' : '') + gm.midElev.toFixed(3) + ' m'));
            var gKey = isCol ? '_COLUMNS' : ('_' + String(lvl).toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, ''));
            if (!groups[gKey]) groups[gKey] = [];
            groups[gKey].push(m.id);
            members[m.id] = {
                id: m.id,
                n1: m.n1,
                n2: m.n2,
                lengthM: gm.lengthM,
                classification: isCol ? 'column' : gm.classification,
                kind: m.kind || (isCol ? 'column' : 'main_beam'),
                axis: gm.axis,
                startElev: gm.startElev,
                endElev: gm.endElev,
                midElev: gm.midElev,
                levelName: lvl,
                groupName: gKey,
                gridInfo: m.gridInfo || m.bayLabel || '',
                betaDeg: Number(m.beta) || 0,
                shape: isCirc ? 'circular' : 'rectangular',
                diaMm: isCirc ? (Number(m.diaMm || m.dimXMm) || 0) : 0,
                ydMm: ydMm,
                zdMm: zdMm
            };
        }
        return {
            sourceType: 'active_model',
            sourceName: (project && project.meta && project.meta.projectName) ? ('Active Model: ' + project.meta.projectName) : 'Active RCC2STD Model',
            unit: unitTok + ' ' + ((project && project.units && project.units.force) ? String(project.units.force).toUpperCase() : 'KN'),
            nodes: nodes,
            members: members,
            groups: groups,
            nodeCount: Object.keys(nodes).length,
            memberCount: Object.keys(members).length,
            warnings: []
        };
    };

    // -------------------------------------------------------------------------
    // 2. STAAD .ANL / .OUT DESIGN REPORT PARSER
    // -------------------------------------------------------------------------

    function parseDimsFromText(s, isColumn) {
        if (!s) return null;
        var txt = String(s);
        if (isColumn && /\b(DIA|DIAMETER|CIRC|ROUND)\b/i.test(txt)) {
            var dm = txt.match(/([\d,.]+)\s*mm/i);
            if (dm) {
                var dia = num(dm[1]);
                if (dia > 0) return { shape: 'circular', dia: dia, b: dia, d: dia };
            }
        }
        var m2 = txt.match(/([\d,.]+)\s*(?:mm)?\s*[xX×]\s*([\d,.]+)\s*(?:mm)?/);
        if (m2) {
            var b = num(m2[1]), d = num(m2[2]);
            if (b > 0 && d > 0) return { shape: 'rectangular', dia: 0, b: b, d: d };
        }
        var single = txt.match(/([\d,.]+)\s*mm/i);
        if (isColumn && single) {
            var sd = num(single[1]);
            if (sd > 0) return { shape: 'circular', dia: sd, b: sd, d: sd };
        }
        return null;
    }

    function parseTieString(s) {
        if (!s) return null;
        var txt = String(s);
        var type = /spiral|helical/i.test(txt) ? 'spiral' : (/circular/i.test(txt) ? 'circular' : 'rectangular');
        var m = txt.match(/(\d+(?:\.\d+)?)\s*mm\s*dia[\s\S]{0,80}?@\s*(\d+(?:\.\d+)?)\s*mm/i);
        if (m) return { type: type, dia: Number(m[1]), spacing: Number(m[2]) };
        m = txt.match(/(\d+(?:\.\d+)?)\s*d\s*@\s*(\d+(?:\.\d+)?)\s*mm/i);
        if (m) return { type: type, dia: Number(m[1]), spacing: Number(m[2]) };
        return null;
    }

    function parseBeamShearStationSchedules(txt) {
        var lines = String(txt || '').replace(/\r/g, '').split('\n');
        var out = [];
        var stations = [];
        for (var i = 0; i < lines.length; i++) {
            var line = lines[i];
            if (/\bSECTION\b/i.test(line) && /\bmm\b/i.test(line)) {
                stations = [];
                var sm = line.matchAll(/([\d,.]+)\s*mm/gi);
                for (var s of sm) stations.push(num(s[1]));
            }
            if (/^\s*SHEAR\s+/i.test(line)) {
                var next = '';
                for (var j = i + 1; j < Math.min(lines.length, i + 4); j++) {
                    if (/^\s*REINF\.\s*/i.test(lines[j])) { next = lines[j]; break; }
                }
                var bars = [];
                var bm = line.matchAll(/(\d+)\s*legged\s*(\d+(?:\.\d+)?)\s*d\b/gi);
                for (var b of bm) bars.push({ legs: parseInt(b[1], 10), dia: Number(b[2]) });
                var spaces = [];
                var spm = next.matchAll(/@\s*([\d,.]+)\s*mm\s*c\s*\/\s*c/gi);
                for (var sp of spm) spaces.push(num(sp[1]));
                var count = Math.min(bars.length, spaces.length, stations.length);
                for (var k = 0; k < count; k++) {
                    out.push({ stationMm: stations[k], legs: bars[k].legs, dia: bars[k].dia, spacingMm: spaces[k] });
                }
            }
        }
        return out;
    }

    function parseSupportShearDesigns(txt) {
        var out = [];
        var re = /SHEAR\s+DESIGN\s+RESULTS\s+AT\s+([\d,.]+)\s*mm\s+AWAY\s+FROM\s+(START|END)\s+SUPPORT([\s\S]{0,360}?)(?=SHEAR\s+DESIGN\s+RESULTS\s+AT|={5,}|$)/gi;
        var m;
        while ((m = re.exec(String(txt || ''))) !== null) {
            var b = m[3];
            var v = b.match(/\bVY\s*=\s*([+-]?[\d,.]+)/i);
            var mx = b.match(/\bMX\s*=\s*([+-]?[\d,.]+)/i);
            var ld = b.match(/\bLD\s*=\s*(\d+)/i);
            var pr = b.match(/Provide\s+(\d+)\s*Legged\s+(\d+(?:\.\d+)?)\s*d\s*@\s*([\d,.]+)\s*mm\s*c\/c/i);
            out.push({
                distMm: num(m[1]),
                end: m[2].toUpperCase(),
                vy: v ? num(v[1]) : null,
                mx: mx ? num(mx[1]) : null,
                ld: ld ? parseInt(ld[1], 10) : null,
                legs: pr ? parseInt(pr[1], 10) : null,
                diaMm: pr ? Number(pr[2]) : null,
                spacingMm: pr ? num(pr[3]) : null
            });
        }
        return out;
    }

    function parseBeamRowStations(areaTxt, label) {
        if (!areaTxt) return [];
        var headM = areaTxt.match(/SECTION\s+((?:[\d,.]+\s*mm\s*)+)/i);
        var stations = [];
        if (headM) {
            var sm = headM[1].match(/[\d,.]+(?=\s*mm)/g) || [];
            for (var i = 0; i < sm.length; i++) stations.push(num(sm[i]));
        }
        var rowRe = new RegExp('^\\s*' + label + '\\s+((?:[\\d,.]+\\s*)+)$', 'im');
        var rm = areaTxt.match(rowRe);
        if (!rm) return [];
        var vals = rm[1].trim().split(/\s+/).map(num);
        var out = [];
        for (var j = 0; j < vals.length; j++) {
            if (isFinite(vals[j])) {
                out.push({ stationMm: (stations[j] !== undefined && isFinite(stations[j])) ? stations[j] : null, requiredAst: vals[j] });
            }
        }
        return out;
    }

    DesignSummary.parseAnl = function (text, sourceName) {
        var clean = String(text || '').replace(/\r/g, '').replace(/[\x00-\x09\x0B-\x1F]/g, ' ');
        var headRe = /(C\s*O\s*L\s*U\s*M\s*N\s+N\s*O\s*\.?\s*(\d+)\s+D\s*E\s*S\s*I\s*G\s*N\s+R\s*E\s*S\s*U\s*L\s*T\s*S|B\s*E\s*A\s*M\s+N\s*O\s*\.?\s*(\d+)\s+D\s*E\s*S\s*I\s*G\s*N\s+R\s*E\s*S\s*U\s*L\s*T\s*S)/gi;
        var heads = [];
        var hm;
        while ((hm = headRe.exec(clean)) !== null) heads.push(hm);

        var columns = [];
        var beams = [];
        var warnings = [];

        // Capture global pre-block member warnings (STAAD prints these immediately BEFORE each beam/column block!)
        var torsionIgnoredSet = Object.create(null);
        var deepBeamSet = Object.create(null);
        var reTI = /DESIGN\s+FOR\s+TORSION\s+IS\s+IGNORED\s+FOR\s+BEAM\s*#?\s*(\d+)/gi;
        var tim;
        while ((tim = reTI.exec(clean)) !== null) torsionIgnoredSet[parseInt(tim[1], 10)] = true;
        var reDB = /LENGTH\s+TO\s+DEPTH\s+RATIO\s+FOR\s+MEMBER\s+(\d+)\s+IS\s+LESS\s+THAN/gi;
        var dbm;
        while ((dbm = reDB.exec(clean)) !== null) deepBeamSet[parseInt(dbm[1], 10)] = true;

        var get = function (b, re) { var x = b.match(re); return x ? x[1].trim() : null; };

        for (var i = 0; i < heads.length; i++) {
            var h = heads[i];
            var nextIdx = (i + 1 < heads.length) ? heads[i + 1].index : clean.length;
            var rawBlock = clean.slice(h.index + h[0].length, nextIdx);
            // Stop at next major section header or trailing pre-warning for the NEXT member
            var block = rawBlock.split(/(?:IS\s*456\s*-\s*2000\s+)?(?:C\s*O\s*L\s*U\s*M\s*N\s+D\s*E\s*S\s*I\s*G\s*N\s+R\s*E\s*S\s*U\s*L\s*T\s*S|B\s*E\s*A\s*M\s+D\s*E\s*S\s*I\s*G\s*N\s+R\s*E\s*S\s*U\s*L\s*T\s*S)/i)[0];
            // Also trim anything after closing === line so next beam's warning doesn't bleed into this beam
            var endSep = block.indexOf('============================================================================');
            if (endSep > 50) block = block.slice(0, endSep);

            var isCol = /^C/i.test(h[0].trim());
            var id = parseInt(isCol ? h[2] : h[3], 10);
            var grade = block.match(/\b(M\d+)\s+(Fe[\d.]+)\s*\(Main\)\s+(Fe[\d.]+)\s*\(Sec\.?\)/i) || [];

            if (isCol) {
                var secTxt = get(block, /CROSS\s+SECTION\s*:\s*([^\n]+)/i);
                var dims = parseDimsFromText(secTxt, true);
                var cap = block.match(/WORST\s+LOAD\s+CASE\s*:\s*(\d+)[\s\S]{0,60}?END\s+JOINT\s*:\s*(\d+)\s+Puz\s*:\s*([\d,.]+)\s+Muz\s*:\s*([\d,.]+)\s+Muy\s*:\s*([\d,.]+)\s+IR\s*:\s*([\d.]+)/i);
                var irReq = num(get(block, /INTERACTION\s+RATIO\s*:\s*([\d.]+)/i));
                var colFail = /\b(FAILS|EXCEEDS|NOT\s+DESIGNED|CANNOT\s+BE\s+DESIGNED|INSUFFICIENT)\b/i.test(block);
                var tieTxt = get(block, /TIE\s+REINFORCEMENT\s*:\s*Provide\s*([^\n]+)/i);
                var colRec = {
                    designType: 'Column',
                    memberId: id,
                    lengthMm: num(get(block, /LENGTH\s*:\s*([\d,.]+)\s*mm/i)),
                    sectionRaw: secTxt ? secTxt.replace(/\s+COVER.*$/i, '').trim() : null,
                    dims: dims,
                    coverMm: num(get(block, /COVER\s*:\s*([\d,.]+)\s*mm/i)),
                    concreteGrade: grade[1] || null,
                    mainSteel: grade[2] || null,
                    secSteel: grade[3] || null,
                    guidingLoadCase: num(get(block, /GUIDING\s+LOAD\s+CASE\s*:\s*(\d+)/i)),
                    endJoint: num(get(block, /END\s+JOINT\s*:\s*(\d+)/i)),
                    columnType: get(block, /END\s+JOINT\s*:\s*\d+\s+([A-Z ]+COLUMN)/i),
                    requiredSteelMm2: num(get(block, /REQD\.\s*STEEL\s+AREA\s*:\s*([\d,.]+)/i)),
                    requiredConcMm2: num(get(block, /REQD\.\s*CONCRETE\s+AREA\s*:\s*([\d,.]+)/i)),
                    providedMainRaw: get(block, /MAIN\s+REINFORCEMENT\s*:\s*Provide\s*([^\n]+)/i),
                    tiesRaw: tieTxt,
                    tieParsed: parseTieString(tieTxt),
                    interactionRatio: irReq,
                    worstLoadCase: cap ? num(cap[1]) : num(get(block, /WORST\s+LOAD\s+CASE\s*:\s*(\d+)/i)),
                    providedPuz: cap ? num(cap[3]) : null,
                    providedMuz: cap ? num(cap[4]) : null,
                    providedMuy: cap ? num(cap[5]) : null,
                    providedCapacityIR: cap ? num(cap[6]) : num(get(block, /\bIR\s*:\s*([\d.]+)/i)),
                    hasFailure: colFail || (irReq !== null && irReq > 1.001),
                    source: sourceName || 'ANL'
                };
                if (colRec.hasFailure) warnings.push({ source: colRec.source, memberId: id, severity: 'error', message: 'Column ' + id + ': STAAD reports design failure or IR > 1.0 (IR=' + (irReq !== null ? irReq : '?') + ').' });
                columns.push(colRec);
            } else {
                var sizeTxt = get(block, /SIZE\s*:\s*([^\n]+)/i);
                var bDims = parseDimsFromText(sizeTxt, false);
                var areaM = block.match(/SUMMARY\s+OF\s+REINF\.\s+AREA\s*\(Sq\.mm\)([\s\S]*?)(?=SUMMARY\s+OF\s+PROVIDED\s+REINF\.\s+AREA|$)/i);
                var provM = block.match(/SUMMARY\s+OF\s+PROVIDED\s+REINF\.\s+AREA([\s\S]*?)(?=SHEAR\s+DESIGN\s+RESULTS|$)/i);
                var topSt = parseBeamRowStations(areaM ? areaM[1] : '', 'TOP');
                var botSt = parseBeamRowStations(areaM ? areaM[1] : '', 'BOTTOM');
                var stationComplete = topSt.length > 0 && botSt.length > 0 &&
                    topSt.every(function (x) { return x.stationMm !== null; }) &&
                    botSt.every(function (x) { return x.stationMm !== null; });

                var shearSt = parseBeamShearStationSchedules(provM ? provM[1] : block);
                var shearSup = parseSupportShearDesigns(block);
                var provideLines = [];
                var pm = block.matchAll(/Provide\s+([^\n]+)/gi);
                for (var p of pm) provideLines.push(p[1].trim());
                var topProvM = provM ? provM[1].match(/^\s*TOP\s+([^\n]+)/im) : null;
                var botProvM = provM ? provM[1].match(/^\s*BOTTOM\s+([^\n]+)/im) : null;

                var taucFail = /tauc_max|exceeds\s+tauc|section\s+fails\s+while\s+designing/i.test(block);
                var beamFail = taucFail || /\b(FAILS\s+TO|INSUFFICIENT\s+DEPTH|CANNOT\s+BE\s+DESIGNED)\b/i.test(block);
                var torsionDes = /\b(TORSION\s+REINF|EQUIVALENT\s+MOMENT|LONGITUDINAL\s+TORSION|Mt\s*=)\b/i.test(block);
                var torIgn = Boolean(torsionIgnoredSet[id]);
                var deepW = Boolean(deepBeamSet[id]);

                var beamRec = {
                    designType: 'Beam',
                    memberId: id,
                    lengthMm: num(get(block, /LENGTH\s*:\s*([\d,.]+)\s*mm/i)),
                    sizeRaw: sizeTxt ? sizeTxt.replace(/\s+COVER.*$/i, '').trim() : null,
                    dims: bDims,
                    coverMm: num(get(block, /COVER\s*:\s*([\d,.]+)\s*mm/i)),
                    concreteGrade: grade[1] || null,
                    mainSteel: grade[2] || null,
                    secSteel: grade[3] || null,
                    topStations: topSt,
                    bottomStations: botSt,
                    stationComplete: stationComplete,
                    topProvidedRaw: topProvM ? topProvM[1].trim() : null,
                    bottomProvidedRaw: botProvM ? botProvM[1].trim() : null,
                    shearStationSchedules: shearSt,
                    shearSupportDesigns: shearSup,
                    shearProvideNotes: provideLines,
                    torsionIgnored: torIgn,
                    torsionDesigned: torsionDes,
                    deepBeamWarning: deepW,
                    shearFailTaucMax: taucFail,
                    hasFailure: beamFail,
                    source: sourceName || 'ANL'
                };
                if (!stationComplete) warnings.push({ source: beamRec.source, memberId: id, severity: 'warning', message: 'Beam ' + id + ': station-wise TOP/BOTTOM Ast or positions incomplete.' });
                if (taucFail) warnings.push({ source: beamRec.source, memberId: id, severity: 'error', message: 'Beam ' + id + ': Nominal shear force exceeds τc,max limit (section fails in shear!). Increase section size.' });
                if (torIgn) warnings.push({ source: beamRec.source, memberId: id, severity: 'warning', message: 'Beam ' + id + ': STAAD ignored torsion design — verify torsional reinforcement manually.' });
                if (torsionDes) warnings.push({ source: beamRec.source, memberId: id, severity: 'warning', message: 'Beam ' + id + ': Torsion design block detected — verify longitudinal & closed-stirrup torsion steel.' });
                if (deepW) warnings.push({ source: beamRec.source, memberId: id, severity: 'warning', message: 'Beam ' + id + ': L/D < 2.5 (Deep beam warning from STAAD) — ordinary beam detailing may be inadequate.' });
                beams.push(beamRec);
            }
        }

        // Capture global FC warnings (like MTON FC=30.4006)
        var fcWarn = clean.match(/\*\*WARNING-\s*FC VALUE[^\n]*/gi) || [];
        fcWarn.forEach(function (w) { warnings.push({ source: sourceName || 'ANL', memberId: null, severity: 'warning', message: w.trim() }); });

        if (!columns.length && !beams.length) {
            warnings.push({ source: sourceName || 'ANL', memberId: null, severity: 'error', message: 'No IS 456 column or beam design result blocks found in ' + (sourceName || 'file') + '.' });
        }

        return {
            sourceName: sourceName || 'ANL',
            columns: columns,
            beams: beams,
            warnings: warnings
        };
    };

    DesignSummary.mergeAnlResults = function (anlList, duplicatePolicy) {
        var policy = duplicatePolicy || 'overwrite_latest';
        var colMap = Object.create(null);
        var beamMap = Object.create(null);
        var warnings = [];
        var sources = [];
        for (var i = 0; i < (anlList || []).length; i++) {
            var a = anlList[i];
            if (!a) continue;
            sources.push(a.sourceName);
            warnings = warnings.concat(a.warnings || []);
            (a.columns || []).forEach(function (c) {
                if (colMap[c.memberId]) {
                    if (policy === 'keep_first') {
                        warnings.push({ source: a.sourceName, memberId: c.memberId, severity: 'warning', message: 'Duplicate column ' + c.memberId + ' skipped (kept ' + colMap[c.memberId].source + ').' });
                        return;
                    }
                    warnings.push({ source: a.sourceName, memberId: c.memberId, severity: 'info', message: 'Duplicate column ' + c.memberId + ' updated from ' + colMap[c.memberId].source + ' → ' + a.sourceName + '.' });
                }
                colMap[c.memberId] = c;
            });
            (a.beams || []).forEach(function (b) {
                if (beamMap[b.memberId]) {
                    if (policy === 'keep_first') {
                        warnings.push({ source: a.sourceName, memberId: b.memberId, severity: 'warning', message: 'Duplicate beam ' + b.memberId + ' skipped (kept ' + beamMap[b.memberId].source + ').' });
                        return;
                    }
                    warnings.push({ source: a.sourceName, memberId: b.memberId, severity: 'info', message: 'Duplicate beam ' + b.memberId + ' updated from ' + beamMap[b.memberId].source + ' → ' + a.sourceName + '.' });
                }
                beamMap[b.memberId] = b;
            });
        }
        return {
            sources: sources,
            columns: Object.keys(colMap).map(function (k) { return colMap[k]; }).sort(function (a, b) { return a.memberId - b.memberId; }),
            beams: Object.keys(beamMap).map(function (k) { return beamMap[k]; }).sort(function (a, b) { return a.memberId - b.memberId; }),
            warnings: warnings
        };
    };

    // -------------------------------------------------------------------------
    // 3. REINFORCEMENT SELECTION HELPERS (IS 456:2000 + IS 13920:2016)
    // -------------------------------------------------------------------------

    function beamLayerFits(count, dia, b, cover, stirrupDia, aggSize) {
        var clear = Math.max(dia, aggSize + 5);
        var inside = b - 2 * (cover + stirrupDia);
        return {
            fits: inside > 0 && (count * dia + Math.max(0, count - 1) * clear) <= inside + 1e-6,
            clear: clear,
            inside: inside
        };
    }

    // Allows 2–4 bars/layer (including 2Y16, 2Y20, 2Y25!), up to 2 layers directly, checks width/depth & steel %
    function selectBeamBars(reqAst, b, D, cover, stirrupDia, aggSize, settings, maxAst) {
        if (!isFinite(reqAst) || reqAst <= 0 || !b || !D) return null;
        var dias = (settings.allowedBeamDias && settings.allowedBeamDias.length) ? settings.allowedBeamDias : DEFAULT_BEAM_DIAS;
        var minBars = Math.max(2, parseInt(settings.beamMinBars, 10) || 2);
        var minM = Number(settings.minMarginPct); if (!isFinite(minM) || minM < 0) minM = 0;
        var maxMRaw = String(settings.maxMarginPct === undefined || settings.maxMarginPct === null ? '' : settings.maxMarginPct).trim();
        var maxM = maxMRaw === '' ? Infinity : Number(maxMRaw);
        var Ag = b * D;
        var single = [];

        for (var di = 0; di < dias.length; di++) {
            var dia = dias[di];
            for (var cnt = minBars; cnt <= 4; cnt++) {
                var fit = beamLayerFits(cnt, dia, b, cover, stirrupDia, aggSize);
                if (!fit.fits) continue;
                var ast = cnt * barArea(dia);
                var margin = (ast / reqAst - 1) * 100;
                if (ast + 1e-6 >= reqAst && ast <= maxAst + 1e-6 && margin + 1e-6 >= minM && margin <= maxM + 1e-6) {
                    single.push({ count: cnt, dia: dia, ast: ast, pct: ast / Ag * 100, margin: margin, clearH: fit.clear, clearV: null, layerCount: 1, layers: [{ count: cnt, dia: dia }] });
                }
            }
        }
        single.sort(function (x, y) { return x.margin - y.margin || x.dia - y.dia || x.count - y.count; });
        if (single.length) return single[0];

        // 2-layer fallback
        var availD = D - 2 * (cover + stirrupDia);
        var two = [];
        for (var i = 0; i < dias.length; i++) {
            var d1 = dias[i];
            for (var n1 = minBars; n1 <= 4; n1++) {
                var f1 = beamLayerFits(n1, d1, b, cover, stirrupDia, aggSize);
                if (!f1.fits) continue;
                for (var j = 0; j < dias.length; j++) {
                    var d2 = dias[j];
                    for (var n2 = 2; n2 <= 4; n2++) {
                        var f2 = beamLayerFits(n2, d2, b, cover, stirrupDia, aggSize);
                        if (!f2.fits) continue;
                        var vGap = Math.max(15, 2 * aggSize / 3, d1, d2);
                        if (d1 + vGap + d2 > availD + 1e-6) continue;
                        var ast2 = n1 * barArea(d1) + n2 * barArea(d2);
                        var margin2 = (ast2 / reqAst - 1) * 100;
                        if (ast2 + 1e-6 >= reqAst && ast2 <= maxAst + 1e-6 && margin2 + 1e-6 >= minM && margin2 <= maxM + 1e-6) {
                            two.push({ count: n1 + n2, dia: d1, ast: ast2, pct: ast2 / Ag * 100, margin: margin2, clearH: Math.min(f1.clear, f2.clear), clearV: vGap, layerCount: 2, layers: [{ count: n1, dia: d1 }, { count: n2, dia: d2 }] });
                        }
                    }
                }
            }
        }
        two.sort(function (x, y) { return x.margin - y.margin || x.ast - y.ast; });
        return two[0] || null;
    }

    function selectBeamSupplement(reqAst, baseBar, b, D, cover, stirrupDia, aggSize, settings, maxAst) {
        if (!isFinite(reqAst) || !baseBar || reqAst <= baseBar.ast + 1e-6 || !b || !D) return null;
        var existing = baseBar.layers || [];
        if (existing.length >= 3) return null;
        var dias = (settings.allowedBeamDias && settings.allowedBeamDias.length) ? settings.allowedBeamDias : DEFAULT_BEAM_DIAS;
        var minM = Number(settings.minMarginPct); if (!isFinite(minM) || minM < 0) minM = 0;
        var maxMRaw = String(settings.maxMarginPct === undefined || settings.maxMarginPct === null ? '' : settings.maxMarginPct).trim();
        var maxM = maxMRaw === '' ? Infinity : Number(maxMRaw);
        var availD = D - 2 * (cover + stirrupDia);
        var existDepth = existing.reduce(function (s, l) { return s + l.dia; }, 0);
        var existMaxDia = existing.reduce(function (m, l) { return Math.max(m, l.dia); }, 0);
        var one = [];

        for (var i = 0; i < dias.length; i++) {
            var dia = dias[i];
            for (var cnt = 2; cnt <= 4; cnt++) {
                var fit = beamLayerFits(cnt, dia, b, cover, stirrupDia, aggSize);
                if (!fit.fits) continue;
                var vGap = Math.max(15, 2 * aggSize / 3, existMaxDia, dia);
                if (existDepth + vGap * existing.length + dia > availD + 1e-6) continue;
                var addAst = cnt * barArea(dia);
                var tot = baseBar.ast + addAst;
                var margin = (tot / reqAst - 1) * 100;
                if (tot + 1e-6 >= reqAst && tot <= maxAst + 1e-6 && margin + 1e-6 >= minM && margin <= maxM + 1e-6) {
                    one.push({ count: cnt, dia: dia, ast: addAst, totalAst: tot, margin: margin, clearH: fit.clear, clearV: vGap, layerCount: 1, layers: [{ count: cnt, dia: dia }] });
                }
            }
        }
        one.sort(function (x, y) { return x.margin - y.margin || x.dia - y.dia || x.count - y.count; });
        if (one.length) return one[0];

        if (existing.length + 2 > 3) return null;
        var two = [];
        for (var a = 0; a < dias.length; a++) {
            var d1 = dias[a];
            for (var n1 = 2; n1 <= 4; n1++) {
                var f1 = beamLayerFits(n1, d1, b, cover, stirrupDia, aggSize);
                if (!f1.fits) continue;
                for (var c = 0; c < dias.length; c++) {
                    var d2 = dias[c];
                    for (var n2 = 2; n2 <= 4; n2++) {
                        var f2 = beamLayerFits(n2, d2, b, cover, stirrupDia, aggSize);
                        if (!f2.fits) continue;
                        var g1 = Math.max(15, 2 * aggSize / 3, existMaxDia, d1);
                        var g2 = Math.max(15, 2 * aggSize / 3, d1, d2);
                        if (existDepth + g1 * existing.length + d1 + g2 + d2 > availD + 1e-6) continue;
                        var add2 = n1 * barArea(d1) + n2 * barArea(d2);
                        var tot2 = baseBar.ast + add2;
                        var m2 = (tot2 / reqAst - 1) * 100;
                        if (tot2 + 1e-6 >= reqAst && tot2 <= maxAst + 1e-6 && m2 + 1e-6 >= minM && m2 <= maxM + 1e-6) {
                            two.push({ count: n1 + n2, dia: d1, ast: add2, totalAst: tot2, margin: m2, clearH: Math.min(f1.clear, f2.clear), clearV: Math.max(g1, g2), layerCount: 2, layers: [{ count: n1, dia: d1 }, { count: n2, dia: d2 }] });
                        }
                    }
                }
            }
        }
        two.sort(function (x, y) { return x.margin - y.margin || x.totalAst - y.totalAst; });
        return two[0] || null;
    }

    function columnLayoutDetail(count, dia, dims, cover, tieDia, aggSize) {
        if (!dims) return null;
        var minClear = Math.max(40, 1.5 * dia, 1.5 * aggSize);
        if (dims.shape === 'circular') {
            if (count < 6) return null; // IS 456 Cl. 26.5.3.1(d)
            var pitchDia = dims.dia - 2 * (cover + tieDia + dia / 2);
            if (pitchDia <= 0) return null;
            var circ = Math.PI * pitchDia;
            var pitchArc = circ / count;
            var clearArc = pitchArc - dia;
            if (clearArc < minClear - 1e-6 || clearArc > 300 + 1e-6) return null;
            return {
                shape: 'circular',
                pitchDiaMm: round(pitchDia, 1),
                clearSpacingArcMm: round(clearArc, 1),
                symmetric: true,
                maxClearSpacingMm: 300
            };
        }
        var coreB = dims.b - 2 * (cover + tieDia + dia / 2);
        var coreD = dims.d - 2 * (cover + tieDia + dia / 2);
        if (coreB <= 0 || coreD <= 0) return null;
        var opts = [];
        for (var nb = 2; nb <= count; nb++) {
            for (var nd = 2; nd <= count; nd++) {
                if (2 * (nb + nd) - 4 !== count) continue;
                var pB = coreB / (nb - 1), pD = coreD / (nd - 1);
                var cB = pB - dia, cD = pD - dia;
                if (cB < minClear - 1e-6 || cD < minClear - 1e-6 || cB > 300 + 1e-6 || cD > 300 + 1e-6) continue;
                opts.push({
                    shape: 'rectangular',
                    barsAlongB: nb,
                    barsAlongD: nd,
                    clearSpacingBMm: round(cB, 1),
                    clearSpacingDMm: round(cD, 1),
                    symmetric: true,
                    maxClearSpacingMm: 300
                });
            }
        }
        opts.sort(function (a, b) {
            return Math.max(a.clearSpacingBMm, a.clearSpacingDMm) - Math.max(b.clearSpacingBMm, b.clearSpacingDMm) ||
                   Math.abs(a.clearSpacingBMm - a.clearSpacingDMm) - Math.abs(b.clearSpacingBMm - b.clearSpacingDMm);
        });
        return opts[0] || null;
    }

    // Matches schedule, BBS, and drawing cross-tie rule 1:1
    function columnCrossTieInfo(layout, dims, cover, tieDia, hookMm, rule) {
        if (!layout) return { countPerSet: 0, totalLenMmPerSet: 0, legsB: 0, legsD: 0, note: 'Layout unavailable' };
        if (layout.shape === 'circular') {
            return { countPerSet: 0, totalLenMmPerSet: 0, legsB: 0, legsD: 0, note: 'Circular/spiral tie engages all bars radially' };
        }
        var interB = Math.max(0, layout.barsAlongB - 2);
        var interD = Math.max(0, layout.barsAlongD - 2);
        var isEvery = (rule === 'every');
        var legsB = isEvery ? interB : Math.ceil(interB / 2); // cross-ties spanning along D engaging intermediate bars on B faces
        var legsD = isEvery ? interD : Math.ceil(interD / 2); // cross-ties spanning along B engaging intermediate bars on D faces
        var lenAlongD = Math.max(0, dims.d - 2 * cover - tieDia) + hookMm;
        var lenAlongB = Math.max(0, dims.b - 2 * cover - tieDia) + hookMm;
        return {
            countPerSet: legsB + legsD,
            legsB: legsB,
            legsD: legsD,
            lenAlongDMm: round(lenAlongD, 0),
            lenAlongBMm: round(lenAlongB, 0),
            totalLenMmPerSet: round(legsB * lenAlongD + legsD * lenAlongB, 0),
            rule: isEvery ? 'Every intermediate bar' : 'Alternate intermediate bars (IS 13920)',
            note: (legsB + legsD) > 0 ? (legsB + ' along D + ' + legsD + ' along B') : 'Perimeter tie only'
        };
    }

    function selectColumnBars(reqAst, dims, cover, tieDia, aggSize, settings, prevBar) {
        if (!isFinite(reqAst) || reqAst <= 0 || !dims) return null;
        var isCirc = dims.shape === 'circular';
        var Ag = isCirc ? (Math.PI * dims.dia * dims.dia / 4) : (dims.b * dims.d);
        var dias = (settings.allowedColDias && settings.allowedColDias.length) ? settings.allowedColDias : DEFAULT_COL_DIAS;
        var minPct = Number(settings.colMinPct); if (!isFinite(minPct)) minPct = 0.8;
        var maxPct = settings.ductileMode ? (Number(settings.colMaxPctDuctile) || 4.0) : (Number(settings.colMaxPctOrdinary) || 6.0);
        var minM = Number(settings.minMarginPct); if (!isFinite(minM) || minM < 0) minM = 0;
        var maxMRaw = String(settings.maxMarginPct === undefined || settings.maxMarginPct === null ? '' : settings.maxMarginPct).trim();
        var maxM = maxMRaw === '' ? Infinity : Number(maxMRaw);
        var minCnt = isCirc ? 6 : 4;
        var maxCnt = prevBar ? prevBar.count : 48;
        var maxAst = prevBar ? prevBar.ast : Infinity;
        var maxDia = prevBar ? prevBar.dia : Infinity;
        var choices = [];

        for (var c = minCnt; c <= maxCnt; c++) {
            if (prevBar) {
                var drop = prevBar.count - c;
                if (isCirc) {
                    if (drop < 0) continue;
                } else {
                    if (!(drop === 0 || drop === 2 || drop === 4)) continue;
                }
            }
            for (var i = 0; i < dias.length; i++) {
                var d = dias[i];
                if (d > maxDia) continue;
                var layout = columnLayoutDetail(c, d, dims, cover, tieDia, aggSize);
                if (!layout) continue;
                if (prevBar && prevBar.layout && !isCirc && layout.shape === 'rectangular' && prevBar.layout.shape === 'rectangular') {
                    if (layout.barsAlongB > prevBar.layout.barsAlongB || layout.barsAlongD > prevBar.layout.barsAlongD) continue;
                }
                var ast = c * barArea(d);
                var pct = ast / Ag * 100;
                var margin = (ast / reqAst - 1) * 100;
                if (ast + 1e-6 >= reqAst && ast <= maxAst + 1e-6 && margin + 1e-6 >= minM && margin <= maxM + 1e-6 && pct + 1e-6 >= minPct && pct <= maxPct + 1e-6) {
                    choices.push({ count: c, dia: d, ast: ast, pct: pct, margin: margin, layout: layout, layers: [{ count: c, dia: d }] });
                }
            }
        }
        choices.sort(function (a, b) {
            return a.margin - b.margin || a.dia - b.dia || a.count - b.count;
        });
        return choices[0] || null;
    }

    function unionFind(n) {
        var p = [];
        for (var i = 0; i < n; i++) p.push(i);
        var find = function (x) { return p[x] === x ? x : (p[x] = find(p[x])); };
        var join = function (a, b) { a = find(a); b = find(b); if (a !== b) p[b] = a; };
        return { find: find, join: join };
    }

    function getHookMm(tieDia, settings) {
        if (settings.autoHook135) return Math.max(150, 24 * tieDia);
        return Math.max(0, Number(settings.hookAllowanceMm) || 160);
    }

    function getLapMm(barDia, settings) {
        var exp = Number(settings.explicitLapMm) || 0;
        if (exp > 0) return exp;
        return Math.round((Number(settings.lapFactorD) || 48) * barDia);
    }

    // -------------------------------------------------------------------------
    // 4. MAIN CALCULATION ENGINE
    // -------------------------------------------------------------------------

    DesignSummary.buildSchedules = function (geometry, anlData, userSettings, overrides) {
        var settings = Object.assign({}, DesignSummary.defaultSettings(), userSettings || {});
        var ovBeams = (overrides && overrides.beams) || {};
        var ovCols = (overrides && overrides.columns) || {};
        var warnings = (anlData && anlData.warnings ? anlData.warnings.slice() : []);
        var bbs = [];
        var qtyMap = Object.create(null);

        function addQty(type, dia, kg) {
            var k = type + '|' + dia;
            if (!qtyMap[k]) qtyMap[k] = { memberType: type, diaMm: dia, lengthM: 0, weightKg: 0 };
            qtyMap[k].weightKg += kg;
            qtyMap[k].lengthM += kg / (dia * dia / 162);
        }

        function addBbs(o) {
            if (!o.cutLengthMm || o.cutLengthMm <= 0 || !o.dia || !o.qty || o.qty <= 0) return;
            var w = weightKg(o.dia, o.cutLengthMm, o.qty);
            bbs.push({
                memberType: o.type,
                mark: o.groupMark,
                barMark: o.barMark,
                memberId: o.memberId,
                description: o.description,
                diaMm: o.dia,
                qty: o.qty,
                cutLengthMm: Math.round(o.cutLengthMm),
                totalLengthM: round(o.cutLengthMm * o.qty / 1000, 3),
                unitWtKgM: round(o.dia * o.dia / 162, 3),
                totalWtKg: round(w, 2),
                basis: o.basis || ''
            });
            addQty(o.type, o.dia, w);
        }

        var gNodes = (geometry && geometry.nodes) || {};
        var gMembers = (geometry && geometry.members) || {};
        var hasGeom = Object.keys(gMembers).length > 0;
        var tol = 0.01; // 10 mm tolerance in meters

        var columns = (anlData && anlData.columns) || [];
        var beams = (anlData && anlData.beams) || [];

        // Cross-check ANL vs geometry mismatches
        function resolveDims(rec, gMem, isCol) {
            var d = rec.dims ? Object.assign({}, rec.dims) : null;
            if (!d && gMem) {
                if (isCol && gMem.shape === 'circular' && gMem.diaMm > 0) d = { shape: 'circular', dia: gMem.diaMm, b: gMem.diaMm, d: gMem.diaMm };
                else if (gMem.ydMm > 0 && gMem.zdMm > 0) d = { shape: 'rectangular', dia: 0, b: gMem.zdMm, d: gMem.ydMm };
            } else if (d && gMem && isCol && gMem.shape === 'circular' && d.shape !== 'circular') {
                d = { shape: 'circular', dia: gMem.diaMm || d.b, b: gMem.diaMm || d.b, d: gMem.diaMm || d.b };
            }
            return d;
        }

        // Map support joints (explicit supports + column joints + transverse beam joints)
        var supportJoints = Object.create(null);
        Object.keys(gNodes).forEach(function (nid) { if (gNodes[nid].isSupport) supportJoints[nid] = 'Support'; });
        var jointMemMap = Object.create(null);
        Object.keys(gMembers).forEach(function (mid) {
            var mm = gMembers[mid];
            [mm.n1, mm.n2].forEach(function (nid) {
                if (!jointMemMap[nid]) jointMemMap[nid] = [];
                jointMemMap[nid].push(mm);
            });
            if (mm.classification === 'column') {
                supportJoints[mm.n1] = 'Column';
                supportJoints[mm.n2] = 'Column';
            }
        });
        Object.keys(jointMemMap).forEach(function (nid) {
            var list = jointMemMap[nid].filter(function (m) { return m.classification === 'beam'; });
            if (list.length > 1) {
                var axes = {};
                list.forEach(function (m) { axes[m.axis] = true; });
                if (Object.keys(axes).length > 1 && !supportJoints[nid]) supportJoints[nid] = 'Beam';
            }
        });

        // -----------------------------------------------------------------
        // A. COLUMNS: Vertical Stacks + Descending Envelope + Circular OK
        // -----------------------------------------------------------------
        var colClusters = [];
        var unmatchedCols = 0;
        var colConcreteM3 = 0;

        columns.forEach(function (r) {
            var g = gMembers[r.memberId] || null;
            var dims = resolveDims(r, g, true);
            var L_m = r.lengthMm ? r.lengthMm / 1000 : (g ? g.lengthM : 0);
            if (dims && L_m > 0) {
                var Ag_m2 = dims.shape === 'circular' ? (Math.PI * Math.pow(dims.dia / 1000, 2) / 4) : ((dims.b / 1000) * (dims.d / 1000));
                colConcreteM3 += Ag_m2 * L_m;
            }
            if (!g) {
                unmatchedCols++;
                if (hasGeom) warnings.push({ source: 'Match', memberId: r.memberId, severity: 'warning', message: 'Column ' + r.memberId + ' in .ANL not found in active geometry.' });
                colClusters.push({ x: null, z: null, key: 'UNMATCHED-' + r.memberId, items: [{ r: r, g: null, dims: dims, L_m: L_m, bottom: 0, top: L_m, n1: null, n2: null }] });
                return;
            }
            // Length mismatch check
            if (r.lengthMm && g.lengthM > 0 && Math.abs(r.lengthMm - g.lengthM * 1000) > 25) {
                warnings.push({ source: 'Match', memberId: r.memberId, severity: 'warning', message: 'Column ' + r.memberId + ' length mismatch: ANL ' + Math.round(r.lengthMm) + ' mm vs model ' + Math.round(g.lengthM * 1000) + ' mm.' });
            }
            var a = gNodes[g.n1], b = gNodes[g.n2];
            var lo = a.y <= b.y ? a : b, hi = a.y <= b.y ? b : a;
            var cl = null;
            for (var i = 0; i < colClusters.length; i++) {
                if (colClusters[i].x !== null && Math.abs(colClusters[i].x - lo.x) <= tol && Math.abs(colClusters[i].z - lo.z) <= tol) { cl = colClusters[i]; break; }
            }
            if (!cl) { cl = { x: coordKey(lo.x), z: coordKey(lo.z), key: coordKey(lo.x) + '|' + coordKey(lo.z), items: [] }; colClusters.push(cl); }
            cl.items.push({ r: r, g: g, dims: dims, L_m: L_m, bottom: coordKey(lo.y), top: coordKey(hi.y), n1: lo.id, n2: hi.id });
        });

        colClusters.sort(function (a, b) {
            if (a.x === null) return 1;
            if (b.x === null) return -1;
            return a.x - b.x || a.z - b.z;
        });

        var columnGroups = [];
        var columnRows = [];
        var stackNo = 0;

        colClusters.forEach(function (cl) {
            cl.items.sort(function (a, b) { return a.bottom - b.bottom || a.top - b.top; });
            var runs = [];
            cl.items.forEach(function (it) {
                var run = runs[runs.length - 1];
                var prev = run ? run[run.length - 1] : null;
                var gap = prev ? (it.bottom - prev.top) : Infinity;
                var broken = !prev || it.n1 === null || Math.abs(gap) > tol || (prev.n2 !== it.n1);
                if (broken) { run = []; runs.push(run); }
                run.push(it);
            });

            runs.forEach(function (run) {
                stackNo++;
                var groupId = 'C-STACK-' + String(stackNo).padStart(3, '0');
                var colMark = 'C' + stackNo;
                var reqArr = run.map(function (it) { return isFinite(it.r.requiredSteelMm2) && it.r.requiredSteelMm2 > 0 ? it.r.requiredSteelMm2 : null; });
                var govArr = new Array(run.length);
                var govAbove = 0;
                for (var ri = run.length - 1; ri >= 0; ri--) {
                    if (reqArr[ri] !== null) govAbove = Math.max(govAbove, reqArr[ri]);
                    govArr[ri] = govAbove > 0 ? govAbove : reqArr[ri];
                }
                var segs = [];
                var prevBar = null;

                for (var si = 0; si < run.length; si++) {
                    var it = run[si], r = it.r, g = it.g, dims = it.dims, L_mm = it.L_m * 1000;
                    var isCirc = dims && dims.shape === 'circular';
                    var cover = isFinite(r.coverMm) ? r.coverMm : settings.coverColMm;
                    var staadTie = r.tieParsed;
                    var tieDiaDef = (staadTie && staadTie.dia >= 8 && staadTie.dia <= 12) ? staadTie.dia : 8;
                    var staadReq = reqArr[si];
                    var govReq = govArr[si];
                    var ov = ovCols[r.memberId] || null;

                    var bar = null;
                    var isOverride = false;
                    var ovError = null;
                    if (ov && ov.bars) {
                        var parsedOv = DesignSummary.parseBarText(ov.bars);
                        if (parsedOv.ok && !parsedOv.empty) {
                            isOverride = true;
                            var ovLayout = columnLayoutDetail(parsedOv.count, parsedOv.maxDia, dims, cover, tieDiaDef, settings.aggSizeMm);
                            var ovAg = dims ? (isCirc ? Math.PI * dims.dia * dims.dia / 4 : dims.b * dims.d) : 0;
                            bar = {
                                count: parsedOv.count,
                                dia: parsedOv.dia,
                                maxDia: parsedOv.maxDia,
                                ast: parsedOv.ast,
                                pct: ovAg ? parsedOv.ast / ovAg * 100 : null,
                                margin: govReq ? (parsedOv.ast / govReq - 1) * 100 : null,
                                layout: ovLayout,
                                layers: parsedOv.layers,
                                text: parsedOv.text
                            };
                        } else {
                            ovError = parsedOv.error || 'Invalid override';
                        }
                    }
                    if (!bar && govReq) {
                        bar = selectColumnBars(govReq, dims, cover, tieDiaDef, settings.aggSizeMm, settings, prevBar);
                    }

                    var mainDia = bar ? (bar.maxDia || bar.dia) : 16;
                    var tieDia = (ov && Number(ov.tieDia) >= 6) ? Number(ov.tieDia) : ((staadTie && staadTie.dia >= 8 && staadTie.dia <= 12) ? staadTie.dia : (STIRRUP_DIAS.find(function (d) { return d >= Math.max(8, mainDia / 4); }) || 10));
                    var hookMm = getHookMm(tieDia, settings);
                    var lapMm = getLapMm(mainDia, settings);
                    var Ag = dims ? (isCirc ? Math.PI * dims.dia * dims.dia / 4 : dims.b * dims.d) : 0;
                    var providedAst = bar ? bar.ast : null;
                    var pct = (providedAst && Ag) ? providedAst / Ag * 100 : null;
                    var margin = (providedAst && govReq) ? (providedAst / govReq - 1) * 100 : null;
                    var maxColPct = settings.ductileMode ? settings.colMaxPctDuctile : settings.colMaxPctOrdinary;

                    // Tie spacing per IS 13920:2016 vs IS 456:2000
                    var sEnd = null, sMid = null, lo = 0, endN = 0, midN = 0, perimCut = 0, crossInfo = null;
                    if (dims && L_mm > 0) {
                        var minDim = isCirc ? dims.dia : Math.min(dims.b, dims.d);
                        var maxDim = isCirc ? dims.dia : Math.max(dims.b, dims.d);
                        var staadSp = staadTie ? staadTie.spacing : Infinity;
                        if (settings.ductileMode) {
                            lo = Math.min(L_mm / 2, Math.max(maxDim, L_mm / 6, 450));
                            sEnd = Math.max(1, Math.min(minDim / 4, 6 * mainDia, 100, staadSp));
                            sMid = Math.max(1, Math.min(minDim / 2, 150, staadSp)); // IS 13920:2016 Cl. 7.3.1 / 7.6 (middle zone)
                        } else {
                            lo = 0;
                            sEnd = Math.max(1, Math.min(minDim, 16 * mainDia, 300, staadSp));
                            sMid = sEnd;
                        }
                        if (ov && Number(ov.sEnd) > 0) sEnd = Number(ov.sEnd);
                        if (ov && Number(ov.sMid) > 0) sMid = Number(ov.sMid);
                        sEnd = Math.round(sEnd);
                        sMid = Math.round(sMid);

                        perimCut = isCirc
                            ? Math.round(Math.PI * Math.max(0, dims.dia - 2 * cover - tieDia) + hookMm)
                            : Math.round(2 * (Math.max(0, dims.b - 2 * cover - tieDia) + Math.max(0, dims.d - 2 * cover - tieDia)) + hookMm);
                        crossInfo = columnCrossTieInfo(bar ? bar.layout : null, dims, cover, tieDia, hookMm, settings.crossTieRule);

                        if (lo > 0) {
                            var perEnd = Math.ceil(lo / sEnd) + 1;
                            endN = 2 * perEnd;
                            var midLen = Math.max(0, L_mm - 2 * lo);
                            midN = midLen > 0 ? Math.ceil(midLen / sMid) : 0;
                        } else {
                            endN = 0;
                            midN = Math.ceil(L_mm / sMid) + 1;
                        }

                        if (endN > 0) {
                            addBbs({ type: 'Column', groupMark: colMark, barMark: colMark + '-TIE-END', memberId: r.memberId, description: (isCirc ? 'Circular' : 'Rect.') + ' perimeter ties — end zone (lo=' + Math.round(lo) + ' mm)', dia: tieDia, qty: endN, cutLengthMm: perimCut, basis: (settings.ductileMode ? 'IS 13920' : 'IS 456') + ' @ ' + sEnd + ' mm c/c' });
                            if (crossInfo.countPerSet > 0) {
                                addBbs({ type: 'Column', groupMark: colMark, barMark: colMark + '-XTIE-END', memberId: r.memberId, description: 'Cross-ties — end zone (' + crossInfo.note + ')', dia: tieDia, qty: endN * crossInfo.countPerSet, cutLengthMm: Math.round(crossInfo.totalLenMmPerSet / crossInfo.countPerSet), basis: crossInfo.rule + ' @ ' + sEnd + ' mm c/c' });
                            }
                        }
                        if (midN > 0) {
                            addBbs({ type: 'Column', groupMark: colMark, barMark: colMark + '-TIE-MID', memberId: r.memberId, description: (isCirc ? 'Circular' : 'Rect.') + ' perimeter ties — mid zone', dia: tieDia, qty: midN, cutLengthMm: perimCut, basis: (settings.ductileMode ? 'IS 13920' : 'IS 456') + ' @ ' + sMid + ' mm c/c' });
                            if (crossInfo.countPerSet > 0) {
                                addBbs({ type: 'Column', groupMark: colMark, barMark: colMark + '-XTIE-MID', memberId: r.memberId, description: 'Cross-ties — mid zone (' + crossInfo.note + ')', dia: tieDia, qty: midN * crossInfo.countPerSet, cutLengthMm: Math.round(crossInfo.totalLenMmPerSet / crossInfo.countPerSet), basis: crossInfo.rule + ' @ ' + sMid + ' mm c/c' });
                            }
                        }
                    }

                    // Longitudinal BBS
                    if (bar && L_mm > 0) {
                        var mainCut = L_mm + lapMm;
                        (bar.layers || [{ count: bar.count, dia: bar.dia }]).forEach(function (ly, li) {
                            addBbs({ type: 'Column', groupMark: colMark, barMark: colMark + '-MAIN' + (bar.layers.length > 1 ? '-L' + (li + 1) : ''), memberId: r.memberId, description: ly.count + 'Y' + ly.dia + ' main vertical bars (incl. ' + lapMm + ' mm lap)', dia: ly.dia, qty: ly.count, cutLengthMm: mainCut, basis: isOverride ? 'User override' : ('Descending envelope Ast=' + Math.round(govReq) + ' mm²') });
                        });
                    }

                    // Status
                    var status = 'OK';
                    var statusClass = 'ok';
                    if (r.hasFailure) { status = 'FAIL – STAAD IR>1 / Error'; statusClass = 'err'; }
                    else if (ovError) { status = 'OVERRIDE ERR – ' + ovError; statusClass = 'err'; }
                    else if (!govReq) { status = 'NOT VERIFIED – Ast missing'; statusClass = 'warn'; }
                    else if (!bar) { status = 'REVIEW – No valid bar combo'; statusClass = 'err'; }
                    else if (providedAst + 1e-6 < govReq) { status = isOverride ? 'OVERRIDE – Ast < Req!' : 'FAIL – Ast < Req'; statusClass = 'err'; }
                    else if (pct !== null && pct > maxColPct + 1e-6) { status = (isOverride ? 'OVERRIDE – ' : 'REVIEW – ') + 'Steel ' + pct.toFixed(2) + '% > ' + maxColPct + '%'; statusClass = 'warn'; }
                    else if (pct !== null && pct < settings.colMinPct - 1e-6) { status = 'REVIEW – Steel < ' + settings.colMinPct + '%'; statusClass = 'warn'; }
                    else if (isOverride) { status = 'OVERRIDE – OK'; statusClass = 'info'; }
                    else if (!bar.layout) { status = 'REVIEW – Spacing/layout check'; statusClass = 'warn'; }
                    else { status = 'OK – ' + (settings.ductileMode ? 'IS 456 / 13920' : 'IS 456'); statusClass = 'ok'; }

                    var row = {
                        groupId: groupId,
                        columnMark: colMark,
                        memberId: r.memberId,
                        levelName: g ? (it.bottom.toFixed(2) + ' to ' + it.top.toFixed(2) + ' m') : '—',
                        bottomElev: it.bottom,
                        topElev: it.top,
                        gridInfo: g && g.gridInfo ? g.gridInfo : (cl.x !== null ? ('X=' + cl.x + ', Z=' + cl.z) : 'Unmatched'),
                        betaDeg: g ? g.betaDeg : 0,
                        shape: isCirc ? 'Circular' : 'Rect.',
                        sectionLabel: dims ? (isCirc ? ('Ø' + Math.round(dims.dia)) : (Math.round(dims.b) + '×' + Math.round(dims.d))) : (r.sectionRaw || '—'),
                        lengthMm: Math.round(L_mm),
                        coverMm: cover,
                        concreteGrade: r.concreteGrade || '—',
                        columnType: r.columnType || '—',
                        ir: r.interactionRatio,
                        staadReqAst: staadReq !== null ? round(staadReq, 1) : null,
                        governingAst: govReq !== null ? round(govReq, 1) : null,
                        selectedBars: bar ? (bar.text || formatBars(bar)) : 'NO VALID COMBO',
                        providedAst: providedAst !== null ? round(providedAst, 1) : null,
                        marginPct: margin !== null ? round(margin, 1) : null,
                        steelPct: pct !== null ? round(pct, 2) : null,
                        tieDia: tieDia,
                        sEnd: sEnd,
                        sMid: sMid,
                        loMm: Math.round(lo),
                        tieLabel: sEnd ? ('Tie ' + tieDia + ' @ ' + sEnd + (sMid && sMid !== sEnd ? ('/' + sMid) : '') + (isCirc ? ' (circ)' : '')) : '—',
                        crossTieNote: crossInfo ? crossInfo.note : '—',
                        staadBarsRef: r.providedMainRaw || '—',
                        staadTiesRef: r.tiesRaw || '—',
                        isOverride: isOverride,
                        status: status,
                        statusClass: statusClass,
                        dims: dims,
                        layout: bar ? bar.layout : null,
                        source: r.source
                    };
                    segs.push(row);
                    columnRows.push(row);
                    prevBar = bar;
                }
                columnGroups.push({
                    groupId: groupId,
                    columnMark: colMark,
                    locationXZ: cl.key,
                    memberCount: segs.length,
                    segments: segs
                });
            });
        });

        // -----------------------------------------------------------------
        // B. BEAMS: Collinear Chains + 0.15L Zoning + IS 456 / 13920 Rules
        // -----------------------------------------------------------------
        var beamItems = [];
        var beamConcreteM3 = 0;
        var unmatchedBeams = 0;

        beams.forEach(function (r) {
            var g = gMembers[r.memberId] || null;
            var dims = resolveDims(r, g, false);
            var L_m = r.lengthMm ? r.lengthMm / 1000 : (g ? g.lengthM : 0);
            var L_mm = L_m * 1000;
            if (dims && L_m > 0) beamConcreteM3 += (dims.b / 1000) * (dims.d / 1000) * L_m;
            if (!g) {
                unmatchedBeams++;
                if (hasGeom) warnings.push({ source: 'Match', memberId: r.memberId, severity: 'warning', message: 'Beam ' + r.memberId + ' in .ANL not found in active geometry.' });
                beamItems.push({ r: r, g: null, dims: dims, L_mm: L_mm, axis: 'X', floor: 0, levelName: 'Unmatched', line: 0, start: 0, end: L_m, unmatched: true });
                return;
            }
            if (r.lengthMm && g.lengthM > 0 && Math.abs(r.lengthMm - g.lengthM * 1000) > 25) {
                warnings.push({ source: 'Match', memberId: r.memberId, severity: 'warning', message: 'Beam ' + r.memberId + ' length mismatch: ANL ' + Math.round(r.lengthMm) + ' mm vs model ' + Math.round(g.lengthM * 1000) + ' mm.' });
            }
            var a = gNodes[g.n1], b = gNodes[g.n2];
            var axis = Math.abs(b.x - a.x) >= Math.abs(b.z - a.z) ? 'X' : 'Z';
            var floor = coordKey((a.y + b.y) / 2);
            var line = axis === 'X' ? coordKey((a.z + b.z) / 2) : coordKey((a.x + b.x) / 2);
            beamItems.push({
                r: r, g: g, dims: dims, L_mm: L_mm, axis: axis,
                floor: floor, levelName: g.levelName || ('EL ' + floor.toFixed(3) + ' m'),
                line: line, start: axis === 'X' ? a.x : a.z, end: axis === 'X' ? b.x : b.z,
                unmatched: false
            });
        });

        var uf = unionFind(beamItems.length);
        for (var i = 0; i < beamItems.length; i++) {
            for (var j = i + 1; j < beamItems.length; j++) {
                var bi = beamItems[i], bj = beamItems[j];
                if (bi.unmatched || bj.unmatched) continue;
                if (bi.axis !== bj.axis || Math.abs(bi.floor - bj.floor) > tol || Math.abs(bi.line - bj.line) > tol) continue;
                if (bi.g.n1 === bj.g.n1 || bi.g.n1 === bj.g.n2 || bi.g.n2 === bj.g.n1 || bi.g.n2 === bj.g.n2) uf.join(i, j);
            }
        }
        var compMap = Object.create(null);
        for (var ci = 0; ci < beamItems.length; ci++) {
            var root = uf.find(ci);
            if (!compMap[root]) compMap[root] = [];
            compMap[root].push(beamItems[ci]);
        }

        var beamGroups = [];
        var beamRows = [];
        var detailedStations = [];
        var beamNo = 0;

        Object.keys(compMap).forEach(function (rk) {
            var comp = compMap[rk];
            beamNo++;
            var groupId = 'B-SPAN-' + String(beamNo).padStart(3, '0');
            var beamMark = 'MB' + beamNo;
            var first = comp[0];
            var ov = ovBeams[groupId] || ovBeams[beamMark] || null;

            // Check branch/loop for matched chains
            var deg = Object.create(null);
            if (!first.unmatched) {
                comp.forEach(function (it) {
                    deg[it.g.n1] = (deg[it.g.n1] || 0) + 1;
                    deg[it.g.n2] = (deg[it.g.n2] || 0) + 1;
                });
            }
            var isBranch = !first.unmatched && Object.keys(deg).some(function (k) { return deg[k] > 2; });

            // Gather stations for the whole chain (0.15L end zones vs midspan)
            var allSt = [];
            var minB = Infinity, minD = Infinity, maxCov = 0, maxStaadStirDia = 8, fy = 500;
            var anyTorsionIgn = false, anyTorsionDes = false, anyDeep = false, anyTaucFail = false;

            comp.forEach(function (it) {
                var r = it.r;
                if (it.dims) {
                    if (it.dims.b < minB) minB = it.dims.b;
                    if (it.dims.d < minD) minD = it.dims.d;
                }
                var cov = isFinite(r.coverMm) ? r.coverMm : settings.coverBeamMm;
                if (cov > maxCov) maxCov = cov;
                (r.shearStationSchedules || []).forEach(function (s) { if (s.dia >= 8 && s.dia <= 12 && s.dia > maxStaadStirDia) maxStaadStirDia = s.dia; });
                if (r.mainSteel) fy = parseSteelGradeFy(r.mainSteel, fy, settings.snapMtonFy);
                if (r.torsionIgnored) anyTorsionIgn = true;
                if (r.torsionDesigned) anyTorsionDes = true;
                if (r.deepBeamWarning) anyDeep = true;
                if (r.shearFailTaucMax) anyTaucFail = true;

                var lim = 0.15 * it.L_mm;
                [['TOP', r.topStations || []], ['BOTTOM', r.bottomStations || []]].forEach(function (pair) {
                    var zone = pair[0];
                    pair[1].forEach(function (st) {
                        var loc = (st.stationMm === null) ? 0 : Math.max(0, Math.min(it.L_mm, st.stationMm));
                        var inStart = st.stationMm !== null && loc <= lim + 1e-4;
                        var inEnd = st.stationMm !== null && (it.L_mm - loc) <= lim + 1e-4;
                        var pos = 'MIDSPAN';
                        if (inStart && (!inEnd || loc <= (it.L_mm - loc))) pos = 'SUPPORT START';
                        else if (inEnd) pos = 'SUPPORT END';
                        allSt.push({ memberId: r.memberId, zone: zone, stationMm: st.stationMm, reqAst: st.requiredAst, pos: pos, L_mm: it.L_mm });
                    });
                });
            });

            if (!isFinite(minB)) minB = null;
            if (!isFinite(minD)) minD = null;
            var stirDia = maxStaadStirDia || 8;
            var dEff = (minD && maxCov !== null) ? Math.max(1, minD - maxCov - stirDia - 10) : null;
            var minBeamAst = (minB && dEff) ? (0.85 * minB * dEff / fy) : 0;
            var maxBeamAst = (minB && minD) ? (settings.ductileMode ? (settings.beamMaxPctDuctile / 100 * minB * dEff) : (settings.beamMaxPctOrdinary / 100 * minB * minD)) : Infinity;

            var maxOf = function (arr) { return arr.length ? Math.max.apply(null, arr) : null; };
            var topCommonReq = maxOf(allSt.filter(function (x) { return x.zone === 'TOP' && x.pos === 'MIDSPAN'; }).map(function (x) { return x.reqAst; }));
            var botCommonReq = maxOf(allSt.filter(function (x) { return x.zone === 'BOTTOM' && x.pos !== 'MIDSPAN'; }).map(function (x) { return x.reqAst; }));
            var topStartReq = maxOf(allSt.filter(function (x) { return x.zone === 'TOP' && x.pos === 'SUPPORT START'; }).map(function (x) { return x.reqAst; }));
            var topEndReq = maxOf(allSt.filter(function (x) { return x.zone === 'TOP' && x.pos === 'SUPPORT END'; }).map(function (x) { return x.reqAst; }));
            var botMidReq = maxOf(allSt.filter(function (x) { return x.zone === 'BOTTOM' && x.pos === 'MIDSPAN'; }).map(function (x) { return x.reqAst; }));

            var topDesBase = topCommonReq !== null ? Math.max(topCommonReq, minBeamAst) : (minBeamAst > 0 ? minBeamAst : null);
            var botDesBase = botCommonReq !== null ? Math.max(botCommonReq, minBeamAst) : (minBeamAst > 0 ? minBeamAst : null);

            var topCommon = null, botCommon = null, isOv = false, ovErr = null;
            if (ov && ov.commonTop) {
                var pTop = DesignSummary.parseBarText(ov.commonTop);
                if (pTop.ok && !pTop.empty) { topCommon = pTop; isOv = true; } else ovErr = pTop.error || 'Invalid Top bar override';
            }
            if (!topCommon && topDesBase !== null && minB && minD) {
                topCommon = selectBeamBars(topDesBase, minB, minD, maxCov, stirDia, settings.aggSizeMm, settings, maxBeamAst);
            }
            if (ov && ov.commonBottom) {
                var pBot = DesignSummary.parseBarText(ov.commonBottom);
                if (pBot.ok && !pBot.empty) { botCommon = pBot; isOv = true; } else ovErr = pBot.error || 'Invalid Bottom bar override';
            }
            if (!botCommon && botDesBase !== null && minB && minD) {
                botCommon = selectBeamBars(botDesBase, minB, minD, maxCov, stirDia, settings.aggSizeMm, settings, maxBeamAst);
            }

            // Extras (group-level envelope across chain)
            var pickExtra = function (ovKey, reqVal, baseBar) {
                if (ov && ov[ovKey] !== undefined && ov[ovKey] !== '') {
                    var pe = DesignSummary.parseBarText(ov[ovKey]);
                    if (pe.ok) { isOv = true; return pe.empty ? null : pe; }
                    ovErr = pe.error || ('Invalid override for ' + ovKey);
                }
                if (!reqVal || !baseBar || reqVal <= baseBar.ast + 1e-6 || !minB || !minD) return null;
                return selectBeamSupplement(reqVal, baseBar, minB, minD, maxCov, stirDia, settings.aggSizeMm, settings, maxBeamAst);
            };
            var topStartExtra = pickExtra('topStartExtra', topStartReq, topCommon);
            var topEndExtra = pickExtra('topEndExtra', topEndReq, topCommon);
            var botMidExtra = pickExtra('bottomMidExtra', botMidReq, botCommon);

            // IS 13920 Cl. 6.2.3 positive-to-negative face steel ratio check (>= 50%)
            var maxTopSupportAst = (topCommon ? topCommon.ast : 0) + Math.max(topStartExtra ? topStartExtra.ast : 0, topEndExtra ? topEndExtra.ast : 0);
            var botFaceAst = botCommon ? botCommon.ast : 0;
            var faceRatioWarn = settings.ductileMode && maxTopSupportAst > 0 && botFaceAst > 0 && (botFaceAst < 0.5 * maxTopSupportAst - 1e-3);

            // Member-wise stirrups & BBS
            var totalLenMm = 0;
            var minSEnd = Infinity, minSMid = Infinity, maxLegs = 2;
            var repStirDia = stirDia;
            var groupSteelKg = 0;
            function addBeamBbs(o) {
                if (!o.cutLengthMm || o.cutLengthMm <= 0 || !o.dia || !o.qty || o.qty <= 0) return;
                groupSteelKg += weightKg(o.dia, o.cutLengthMm, o.qty);
                addBbs(o);
            }

            comp.forEach(function (it) {
                var r = it.r, L_mm = it.L_mm, dims = it.dims;
                totalLenMm += L_mm;
                var cov = isFinite(r.coverMm) ? r.coverMm : settings.coverBeamMm;
                var shRows = r.shearStationSchedules || [];
                var shSup = r.shearSupportDesigns || [];
                var staadEndSp = Infinity, staadMidSp = Infinity, staadLegs = 2, staadDia = stirDia;
                shRows.forEach(function (s) {
                    var inEnd = s.stationMm <= 0.2 * L_mm || (L_mm - s.stationMm) <= 0.2 * L_mm;
                    if (inEnd && s.spacingMm > 0) staadEndSp = Math.min(staadEndSp, s.spacingMm);
                    if (!inEnd && s.spacingMm > 0) staadMidSp = Math.min(staadMidSp, s.spacingMm);
                    if (s.legs > staadLegs) staadLegs = s.legs;
                    if (s.dia >= 8 && s.dia <= 12) staadDia = Math.max(staadDia, s.dia);
                });
                shSup.forEach(function (s) {
                    if (s.spacingMm > 0) staadEndSp = Math.min(staadEndSp, s.spacingMm);
                    if (s.legs > staadLegs) staadLegs = s.legs;
                    if (s.diaMm >= 8 && s.diaMm <= 12) staadDia = Math.max(staadDia, s.diaMm);
                });
                if (ov && Number(ov.stirrupLegs) >= 2) staadLegs = Number(ov.stirrupLegs);
                var mStirDia = (ov && Number(ov.stirrupEndDia) >= 6) ? Number(ov.stirrupEndDia) : staadDia;
                repStirDia = Math.max(repStirDia, mStirDia);
                maxLegs = Math.max(maxLegs, staadLegs);

                var longDias = [];
                if (topCommon && topCommon.layers) topCommon.layers.forEach(function (l) { longDias.push(l.dia); });
                if (botCommon && botCommon.layers) botCommon.layers.forEach(function (l) { longDias.push(l.dia); });
                var smallDb = longDias.length ? Math.min.apply(null, longDias) : 16;
                var mDeff = dims ? Math.max(1, dims.d - cov - mStirDia - smallDb / 2) : 400;

                var sEnd, sMid, zoneLen;
                if (settings.ductileMode) {
                    zoneLen = Math.min(L_mm / 2, 2 * mDeff);
                    sEnd = Math.max(1, Math.min(mDeff / 4, 8 * smallDb, 100, staadEndSp));
                    sMid = Math.max(1, Math.min(mDeff / 2, 300, staadMidSp));
                } else {
                    zoneLen = 0;
                    sEnd = Math.max(1, Math.min(0.75 * mDeff, 300, staadEndSp));
                    sMid = Math.max(1, Math.min(0.75 * mDeff, 300, staadMidSp));
                }
                if (ov && Number(ov.stirrupEndSp) > 0) { sEnd = Number(ov.stirrupEndSp); isOv = true; }
                if (ov && Number(ov.stirrupMidSp) > 0) { sMid = Number(ov.stirrupMidSp); isOv = true; }
                sEnd = Math.round(sEnd); sMid = Math.round(sMid);
                minSEnd = Math.min(minSEnd, sEnd);
                minSMid = Math.min(minSMid, sMid);

                // Longitudinal BBS per member
                var curTopLen = (settings.curtailmentMode === 'is13920') ? Math.round(0.30 * L_mm) : L_mm;
                var curBotLen = (settings.curtailmentMode === 'is13920') ? Math.round(0.70 * L_mm) : L_mm;
                if (topCommon && L_mm > 0) {
                    (topCommon.layers || []).forEach(function (ly, li) {
                        addBeamBbs({ type: 'Beam', groupMark: beamMark, barMark: beamMark + '-TOP-C' + (topCommon.layers.length > 1 ? '-L' + (li + 1) : ''), memberId: r.memberId, description: ly.count + 'Y' + ly.dia + ' continuous top', dia: ly.dia, qty: ly.count, cutLengthMm: L_mm, basis: isOv ? 'User override' : 'Chain envelope' });
                    });
                }
                if (botCommon && L_mm > 0) {
                    (botCommon.layers || []).forEach(function (ly, li) {
                        addBeamBbs({ type: 'Beam', groupMark: beamMark, barMark: beamMark + '-BOT-C' + (botCommon.layers.length > 1 ? '-L' + (li + 1) : ''), memberId: r.memberId, description: ly.count + 'Y' + ly.dia + ' continuous bottom', dia: ly.dia, qty: ly.count, cutLengthMm: L_mm, basis: isOv ? 'User override' : 'Chain envelope' });
                    });
                }
                if (topStartExtra && curTopLen > 0) {
                    (topStartExtra.layers || []).forEach(function (ly) {
                        addBeamBbs({ type: 'Beam', groupMark: beamMark, barMark: beamMark + '-TOP-EX-S', memberId: r.memberId, description: ly.count + 'Y' + ly.dia + ' extra top @ start support', dia: ly.dia, qty: ly.count, cutLengthMm: curTopLen, basis: settings.curtailmentMode === 'is13920' ? '0.30L (verify Ld)' : 'Full L (conservative)' });
                    });
                }
                if (topEndExtra && curTopLen > 0) {
                    (topEndExtra.layers || []).forEach(function (ly) {
                        addBeamBbs({ type: 'Beam', groupMark: beamMark, barMark: beamMark + '-TOP-EX-E', memberId: r.memberId, description: ly.count + 'Y' + ly.dia + ' extra top @ end support', dia: ly.dia, qty: ly.count, cutLengthMm: curTopLen, basis: settings.curtailmentMode === 'is13920' ? '0.30L (verify Ld)' : 'Full L (conservative)' });
                    });
                }
                if (botMidExtra && curBotLen > 0) {
                    (botMidExtra.layers || []).forEach(function (ly) {
                        addBeamBbs({ type: 'Beam', groupMark: beamMark, barMark: beamMark + '-BOT-EX-M', memberId: r.memberId, description: ly.count + 'Y' + ly.dia + ' extra bottom @ midspan', dia: ly.dia, qty: ly.count, cutLengthMm: curBotLen, basis: settings.curtailmentMode === 'is13920' ? '0.70L (verify Ld)' : 'Full L (conservative)' });
                    });
                }
                // Stirrups BBS
                if (dims && L_mm > 0) {
                    var hookMm = getHookMm(mStirDia, settings);
                    var stirCut = 2 * (Math.max(0, dims.b - 2 * cov - mStirDia) + Math.max(0, dims.d - 2 * cov - mStirDia)) + hookMm;
                    var endN = 0, midN = 0;
                    if (zoneLen > 0) {
                        endN = 2 * (Math.ceil(zoneLen / sEnd) + 1);
                        var midL = Math.max(0, L_mm - 2 * zoneLen);
                        midN = midL > 0 ? Math.ceil(midL / sMid) : 0;
                    } else {
                        midN = Math.ceil(L_mm / sMid) + 1;
                    }
                    if (endN > 0) addBeamBbs({ type: 'Beam', groupMark: beamMark, barMark: beamMark + '-STIR-END', memberId: r.memberId, description: staadLegs + 'L-' + mStirDia + ' mm stirrups — end zone (2d)', dia: mStirDia, qty: endN, cutLengthMm: stirCut, basis: 'IS 13920 @ ' + sEnd + ' mm c/c' });
                    if (midN > 0) addBeamBbs({ type: 'Beam', groupMark: beamMark, barMark: beamMark + '-STIR-MID', memberId: r.memberId, description: staadLegs + 'L-' + mStirDia + ' mm stirrups — midspan', dia: mStirDia, qty: midN, cutLengthMm: stirCut, basis: (settings.ductileMode ? 'IS 13920' : 'IS 456') + ' @ ' + sMid + ' mm c/c' });
                }
            });

            if (!isFinite(minSEnd)) minSEnd = null;
            if (!isFinite(minSMid)) minSMid = null;

            // Detailed station rows
            allSt.forEach(function (st) {
                var base = st.zone === 'TOP' ? topCommon : botCommon;
                var extra = st.zone === 'TOP' ? (st.pos === 'SUPPORT START' ? topStartExtra : (st.pos === 'SUPPORT END' ? topEndExtra : null)) : (st.pos === 'MIDSPAN' ? botMidExtra : null);
                var prov = (base ? base.ast : 0) + (extra ? extra.ast : 0);
                var ok = prov + 1e-6 >= st.reqAst;
                detailedStations.push({
                    groupId: groupId,
                    beamMark: beamMark,
                    memberId: st.memberId,
                    levelName: first.levelName,
                    zone: st.zone,
                    position: st.pos,
                    stationMm: st.stationMm !== null ? Math.round(st.stationMm) : null,
                    reqAst: round(st.reqAst, 1),
                    commonBars: formatBars(base),
                    extraBars: extra ? formatBars(extra) : 'None',
                    providedAst: round(prov, 1),
                    marginPct: st.reqAst > 0 ? round((prov / st.reqAst - 1) * 100, 1) : null,
                    status: ok ? 'OK' : 'Ast < Req'
                });
            });

            var provTopSup = (topCommon ? topCommon.ast : 0) + Math.max(topStartExtra ? topStartExtra.ast : 0, topEndExtra ? topEndExtra.ast : 0);
            var provBotMid = (botCommon ? botCommon.ast : 0) + (botMidExtra ? botMidExtra.ast : 0);
            var reqTopSup = maxOf([topStartReq, topEndReq].filter(function (v) { return v !== null; }));
            var status = 'OK', statusClass = 'ok';
            var flags = [];
            if (anyTaucFail) flags.push('τc,max FAIL');
            if (anyTorsionIgn) flags.push('Torsion Ignored');
            if (anyTorsionDes) flags.push('Torsion');
            if (anyDeep) flags.push('Deep Beam');
            if (faceRatioWarn) flags.push('IS13920 Bot<0.5Top');

            if (anyTaucFail) { status = 'FAIL – Shear > τc,max'; statusClass = 'err'; }
            else if (ovErr) { status = 'OVERRIDE ERR – ' + ovErr; statusClass = 'err'; }
            else if (!topCommon || !botCommon) { status = 'REVIEW – Common bar unavailable'; statusClass = 'err'; }
            else if ((reqTopSup && provTopSup + 1e-6 < reqTopSup) || (botMidReq && provBotMid + 1e-6 < botMidReq) || (topCommonReq && topCommon.ast + 1e-6 < topCommonReq) || (botCommonReq && botCommon.ast + 1e-6 < botCommonReq)) { status = isOv ? 'OVERRIDE – Ast < Req!' : 'FAIL – Ast < Req'; statusClass = 'err'; }
            else if (isBranch) { status = 'REVIEW – Branch/loop'; statusClass = 'warn'; }
            else if (faceRatioWarn) { status = 'REVIEW – Bot@face < 50% Top'; statusClass = 'warn'; }
            else if (anyTorsionIgn || anyTorsionDes || anyDeep) { status = 'REVIEW – ' + flags.join(', '); statusClass = 'warn'; }
            else if (isOv) { status = 'OVERRIDE – OK'; statusClass = 'info'; }
            else { status = 'OK – ' + (settings.ductileMode ? 'IS 456 / 13920' : 'IS 456'); statusClass = 'ok'; }

            var stirLabel = minSEnd ? (maxLegs + 'L-T' + repStirDia + ' @ ' + minSEnd + (minSMid && minSMid !== minSEnd ? ('/' + minSMid) : '')) : '—';
            var brow = {
                groupId: groupId,
                beamMark: beamMark,
                memberIds: comp.map(function (c) { return c.r.memberId; }).join(', '),
                memberCount: comp.length,
                levelName: first.levelName,
                floorElev: first.floor,
                direction: first.axis,
                sectionLabel: (minB && minD) ? (Math.round(minB) + '×' + Math.round(minD)) : (first.r.sizeRaw || '—'),
                totalLengthMm: Math.round(totalLenMm),
                coverMm: maxCov,
                fy: fy,
                reqTopCommon: topCommonReq !== null ? round(topCommonReq, 1) : null,
                commonTopBars: topCommon ? (topCommon.text || formatBars(topCommon)) : 'NO VALID COMBO',
                provTopCommon: topCommon ? round(topCommon.ast, 1) : null,
                reqTopSupport: reqTopSup !== null ? round(reqTopSup, 1) : null,
                topStartExtra: topStartExtra ? (topStartExtra.text || formatBars(topStartExtra)) : 'None',
                topEndExtra: topEndExtra ? (topEndExtra.text || formatBars(topEndExtra)) : 'None',
                provTopSupport: round(provTopSup, 1),
                reqBotCommon: botCommonReq !== null ? round(botCommonReq, 1) : null,
                commonBottomBars: botCommon ? (botCommon.text || formatBars(botCommon)) : 'NO VALID COMBO',
                provBotCommon: botCommon ? round(botCommon.ast, 1) : null,
                reqBotMid: botMidReq !== null ? round(botMidReq, 1) : null,
                botMidExtra: botMidExtra ? (botMidExtra.text || formatBars(botMidExtra)) : 'None',
                provBotMid: round(provBotMid, 1),
                stirrupDia: repStirDia,
                stirrupLegs: maxLegs,
                sEnd: minSEnd,
                sMid: minSMid,
                stirrupLabel: stirLabel,
                steelQtyKg: round(groupSteelKg, 2),
                flags: flags,
                isOverride: isOv,
                status: status,
                statusClass: statusClass,
                bMm: minB,
                dMm: minD,
                topCommonLayers: topCommon ? topCommon.layers : [],
                botCommonLayers: botCommon ? botCommon.layers : [],
                topStartExtraLayers: topStartExtra ? topStartExtra.layers : [],
                topEndExtraLayers: topEndExtra ? topEndExtra.layers : [],
                botMidExtraLayers: botMidExtra ? botMidExtra.layers : []
            };
            beamRows.push(brow);
            beamGroups.push(brow);
        });

        beamRows.sort(function (a, b) { return a.floorElev - b.floorElev || a.levelName.localeCompare(b.levelName) || a.direction.localeCompare(b.direction) || a.beamMark.localeCompare(b.beamMark, undefined, { numeric: true }); });

        // -----------------------------------------------------------------
        // C. BOQ (Concrete m³ + Dia-wise Reinforcement kg / MT)
        // -----------------------------------------------------------------
        var boq = [
            { category: 'Concrete', item: 'Column Concrete (Gross Volume)', unit: 'm³', quantity: round(colConcreteM3, 3), basis: 'Gross Ag × L (no junction deduction)' },
            { category: 'Concrete', item: 'Beam Concrete (Gross Volume)', unit: 'm³', quantity: round(beamConcreteM3, 3), basis: 'Gross b × D × L (no junction deduction)' },
            { category: 'Concrete', item: 'Total RCC Frame Concrete (Cols + Beams)', unit: 'm³', quantity: round(colConcreteM3 + beamConcreteM3, 3), basis: 'Excludes slabs/footings' }
        ];
        var steelKeys = Object.keys(qtyMap).sort(function (a, b) {
            var xa = qtyMap[a], xb = qtyMap[b];
            return xa.memberType.localeCompare(xb.memberType) || xa.diaMm - xb.diaMm;
        });
        var totalSteelKg = 0;
        steelKeys.forEach(function (k) {
            var q = qtyMap[k];
            totalSteelKg += q.weightKg;
            boq.push({
                category: q.memberType + ' Steel',
                item: q.memberType + ' Rebar — Ø' + q.diaMm + ' mm (Fe)',
                unit: 'kg',
                quantity: round(q.weightKg, 2),
                mt: round(q.weightKg / 1000, 4),
                lengthM: round(q.lengthM, 2),
                basis: 'd²/162 kg/m (incl. ' + (settings.curtailmentMode === 'is13920' ? '0.30L/0.70L curtailment' : 'full length') + ' & cross-ties)'
            });
        });
        boq.push({
            category: 'Summary',
            item: 'Total Reinforcement Steel',
            unit: 'kg',
            quantity: round(totalSteelKg, 2),
            mt: round(totalSteelKg / 1000, 4),
            basis: (colConcreteM3 + beamConcreteM3 > 0) ? ('Steel intensity: ' + round(totalSteelKg / (colConcreteM3 + beamConcreteM3), 1) + ' kg/m³') : '—'
        });

        // Distinct levels list for UI filter
        var levelSet = Object.create(null);
        beamRows.forEach(function (b) { levelSet[b.levelName] = true; });
        var beamLevels = Object.keys(levelSet).sort();

        var errCount = warnings.filter(function (w) { return w.severity === 'error'; }).length +
                       beamRows.filter(function (r) { return r.statusClass === 'err'; }).length +
                       columnRows.filter(function (r) { return r.statusClass === 'err'; }).length;
        var revCount = beamRows.filter(function (r) { return r.statusClass === 'warn'; }).length +
                       columnRows.filter(function (r) { return r.statusClass === 'warn'; }).length;

        return {
            meta: {
                geometrySource: geometry ? geometry.sourceName : 'None',
                anlSources: (anlData && anlData.sources) || [],
                codeLabel: settings.ductileMode ? 'IS 456:2000 + IS 13920:2016 (Ductile)' : 'IS 456:2000 (Ordinary)',
                generatedAt: new Date().toISOString()
            },
            settings: settings,
            kpis: {
                columnCount: columnRows.length,
                columnStacks: columnGroups.length,
                beamCount: beams.length,
                beamGroups: beamRows.length,
                totalConcreteM3: round(colConcreteM3 + beamConcreteM3, 2),
                totalSteelMT: round(totalSteelKg / 1000, 3),
                steelKgPerM3: (colConcreteM3 + beamConcreteM3 > 0) ? round(totalSteelKg / (colConcreteM3 + beamConcreteM3), 1) : 0,
                unmatchedCount: unmatchedCols + unmatchedBeams,
                errorCount: errCount,
                reviewCount: revCount
            },
            beamLevels: beamLevels,
            columnGroups: columnGroups,
            columnRows: columnRows,
            beamGroups: beamGroups,
            beamRows: beamRows,
            detailedStations: detailedStations,
            bbs: bbs,
            boq: boq,
            warnings: warnings
        };
    };

    // -------------------------------------------------------------------------
    // 5. EXPORTS (CSV + Print-Ready HTML / PDF Report)
    // -------------------------------------------------------------------------

    function csvCell(v) {
        var s = (v === null || v === undefined) ? '' : String(v);
        if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
        return s;
    }

    DesignSummary.tableToCsv = function (headers, rows) {
        var lines = [headers.map(function (h) { return csvCell(h.label); }).join(',')];
        (rows || []).forEach(function (r) {
            lines.push(headers.map(function (h) { return csvCell(r[h.key]); }).join(','));
        });
        return lines.join('\r\n');
    };

    function esc(s) {
        return String(s === null || s === undefined ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    DesignSummary.buildPrintReportHtml = function (result, projectName) {
        var s = result.settings;
        var k = result.kpis;
        var beamTr = result.beamRows.map(function (b) {
            return '<tr><td>' + esc(b.beamMark) + '</td><td>' + esc(b.memberIds) + '</td><td>' + esc(b.levelName) + '</td><td>' + esc(b.sectionLabel) + '</td>' +
                '<td>' + esc(b.commonTopBars) + '</td><td>' + esc(b.topStartExtra) + ' / ' + esc(b.topEndExtra) + '</td>' +
                '<td>' + esc(b.commonBottomBars) + '</td><td>' + esc(b.botMidExtra) + '</td><td>' + esc(b.stirrupLabel) + '</td><td>' + esc(b.status) + '</td></tr>';
        }).join('');
        var colTr = result.columnRows.map(function (c) {
            return '<tr><td>' + esc(c.columnMark) + '</td><td>' + esc(c.memberId) + '</td><td>' + esc(c.levelName) + '</td><td>' + esc(c.sectionLabel) + '</td>' +
                '<td>' + esc(c.governingAst !== null ? c.governingAst : '—') + '</td><td>' + esc(c.selectedBars) + '</td><td>' + esc(c.steelPct !== null ? c.steelPct + '%' : '—') + '</td>' +
                '<td>' + esc(c.tieLabel) + '</td><td>' + esc(c.ir !== null ? c.ir : '—') + '</td><td>' + esc(c.status) + '</td></tr>';
        }).join('');
        var boqTr = result.boq.map(function (q) {
            return '<tr><td>' + esc(q.category) + '</td><td>' + esc(q.item) + '</td><td>' + esc(q.unit) + '</td><td style="text-align:right">' + esc(q.quantity) + '</td>' +
                '<td style="text-align:right">' + esc(q.mt !== undefined ? q.mt : '—') + '</td><td>' + esc(q.basis) + '</td></tr>';
        }).join('');

        return '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Design Summary & BOQ — ' + esc(projectName || 'RCC2STD') + '</title>' +
            '<style>body{font-family:"Segoe UI",Arial,sans-serif;font-size:11px;color:#0f172a;margin:20px;}' +
            'h1{font-size:18px;margin:0 0 4px;color:#1e3a8a;}h2{font-size:13px;margin:18px 0 6px;border-bottom:2px solid #cbd5e1;padding-bottom:3px;color:#1e293b;}' +
            '.meta{color:#475569;margin-bottom:12px;}.kpis{display:flex;gap:12px;margin-bottom:14px;flex-wrap:wrap;}' +
            '.kpi{border:1px solid #cbd5e1;border-radius:6px;padding:7px 12px;background:#f8fafc;}.kpi b{display:block;font-size:15px;color:#1d4ed8;}' +
            'table{width:100%;border-collapse:collapse;font-size:10px;margin-bottom:10px;}th,td{border:1px solid #cbd5e1;padding:4px 5px;text-align:left;}th{background:#f1f5f9;}' +
            '.note{background:#fffbeb;border:1px solid #fde68a;padding:8px 10px;border-radius:6px;font-size:10px;margin-bottom:10px;}' +
            '@media print{button{display:none!important;}body{margin:8mm;}}</style></head><body>' +
            '<button onclick="window.print()" style="float:right;padding:6px 12px;cursor:pointer;">Print / Save PDF</button>' +
            '<h1>RCC Beam &amp; Column Design Summary &amp; Preliminary BOQ</h1>' +
            '<div class="meta"><strong>Project:</strong> ' + esc(projectName || 'RCC2STD') + ' | <strong>Code:</strong> ' + esc(result.meta.codeLabel) +
            ' | <strong>ANL:</strong> ' + esc(result.meta.anlSources.join(', ')) + ' | <strong>Generated:</strong> ' + esc(new Date().toLocaleString()) + '</div>' +
            '<div class="note"><strong>Engineering Notice:</strong> Preliminary reinforcement grouping, BBS, and BOQ derived from STAAD.Pro output. ' +
            'Curtailment mode: <strong>' + esc(s.curtailmentMode === 'is13920' ? '0.30L top extra / 0.70L bot extra' : 'Full member length') + '</strong>; ' +
            'Lap: <strong>' + esc(s.explicitLapMm > 0 ? (s.explicitLapMm + ' mm') : (s.lapFactorD + 'd')) + '</strong>; ' +
            'Cross-tie rule: <strong>' + esc(s.crossTieRule) + '</strong>. Verify all anchorage, lap splices, torsion, and ductile detailing before issuing GFC drawings.</div>' +
            '<div class="kpis">' +
            '<div class="kpi"><b>' + k.columnCount + '</b>Columns (' + k.columnStacks + ' stacks)</div>' +
            '<div class="kpi"><b>' + k.beamCount + '</b>Beams (' + k.beamGroups + ' chains)</div>' +
            '<div class="kpi"><b>' + k.totalConcreteM3 + ' m³</b>Gross Concrete</div>' +
            '<div class="kpi"><b>' + k.totalSteelMT + ' MT</b>Est. Rebar (' + k.steelKgPerM3 + ' kg/m³)</div>' +
            '<div class="kpi"><b>' + k.errorCount + ' / ' + k.reviewCount + '</b>Errors / Review</div></div>' +
            '<h2>1. Beam Design Summary</h2><table><thead><tr><th>Mark</th><th>Members</th><th>Level</th><th>Size (mm)</th><th>Top Cont.</th><th>Top Extra (S / E)</th><th>Bot Cont.</th><th>Bot Extra (Mid)</th><th>Stirrups</th><th>Status</th></tr></thead><tbody>' + beamTr + '</tbody></table>' +
            '<h2>2. Column Design Summary</h2><table><thead><tr><th>Mark</th><th>Member</th><th>Elev. (m)</th><th>Size (mm)</th><th>Gov. Ast (mm²)</th><th>Main Bars</th><th>% Steel</th><th>Ties</th><th>IR</th><th>Status</th></tr></thead><tbody>' + colTr + '</tbody></table>' +
            '<h2>3. Preliminary BOQ Summary</h2><table><thead><tr><th>Category</th><th>Item</th><th>Unit</th><th>Quantity</th><th>MT</th><th>Basis</th></tr></thead><tbody>' + boqTr + '</tbody></table>' +
            '</body></html>';
    };

    global.DesignSummary = DesignSummary;
})(typeof window !== 'undefined' ? window : globalThis);
