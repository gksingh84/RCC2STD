/*
 * concrete_design_generator.js — IS 456:2000 RCC Concrete Design Parameters for STAAD.Pro
 * Mirrors office STAAD.Pro workflow (e.g. Koradi CWPH Electrical Annexe):
 *   LOAD LIST <strength combs>
 *   START CONCRETE DESIGN
 *   CODE INDIAN
 *   FYMAIN / FYSEC / FC (auto-converted from MPa to active force/length² unit)
 *   Columns: CLEAR, RATIO, RFACE, BRACE, ELY, ELZ (+ optional MINMAIN, MAXMAIN, MINSEC)
 *   Beams:   CLEAR, RATIO (+ optional MINMAIN, MAXMAIN, MINSEC)
 *   DESIGN COLUMN <ids> / DESIGN BEAM <ids> (+ optional DESIGN ELEMENT <ids>)
 *   TRACK <0|1|2> ALL
 *   END CONCRETE DESIGN
 */
(function (global) {
    'use strict';

    var ConcreteDesignGenerator = {};

    function hasNum(v) {
        return v !== null && v !== undefined && v !== '' && isFinite(Number(v));
    }

    function numVal(v, fb) {
        return hasNum(v) ? Number(v) : (fb !== undefined ? fb : 0);
    }

    function roundN(v, d) {
        var f = Math.pow(10, d === undefined ? 4 : d);
        return Math.round(v * f) / f;
    }

    ConcreteDesignGenerator.createBlankConfig = function () {
        return {
            enabled: false,
            code: 'INDIAN',
            loadList: '',          // '' = auto from strength LOAD COMB (excludes 1.0DL+0.5LL)
            // Material strengths (entered in MPa = N/mm², auto-converted to STAAD active units)
            fckMpa: 25,            // FC (e.g. 25 for M25, 30 for M30)
            fyMainMpa: 500,        // FYMAIN (e.g. 415, 500, 550)
            fySecMpa: 500,         // FYSEC (stirrups / ties)
            // Column design parameters
            colClearMm: 40,        // CLEAR (mm)
            colRatioPct: 4.0,      // RATIO (% max main steel)
            colRface: 4,           // RFACE (4 = bars on all 4 faces, 2 = 2 faces)
            colBrace: 3,           // BRACE (0=unbraced, 1=Y, 2=Z, 3=both Y&Z)
            colEly: 1.2,           // Base ELY (effective length factor about local Y)
            colElz: 1.2,           // Base ELZ (effective length factor about local Z)
            autoCalcEl: true,      // Auto scale ELY/ELZ = base * L_actual(no beam in dir) / L_staad
            colMinMainMm: null,    // Optional MINMAIN (mm, e.g. 12)
            colMaxMainMm: null,    // Optional MAXMAIN (mm, e.g. 32)
            colMinSecMm: null,     // Optional MINSEC (mm, e.g. 8)
            // Beam design parameters (separate clear covers for below-ground vs above-ground beams)
            beamClearMm: 30,       // Legacy fallback CLEAR (mm)
            beamClearBelowMm: 40,  // CLEAR (mm) for Below-Ground / Plinth / Tie-Below beams
            beamClearAboveMm: 30,  // CLEAR (mm) for Above-Ground / Tie-Above / Floor / Roof beams
            beamRatioPct: 2.5,     // RATIO (% max steel)
            beamMinMainMm: null,   // Optional MINMAIN (mm, e.g. 12)
            beamMaxMainMm: null,   // Optional MAXMAIN (mm, e.g. 25)
            beamMinSecMm: null,    // Optional MINSEC (mm, e.g. 8)
            // Design commands & output detail
            designColumns: true,
            designBeams: true,
            designSlabs: false,
            track: 0               // 0, 1, or 2
        };
    };

    ConcreteDesignGenerator.createReferenceConfig = function () {
        return Object.assign(ConcreteDesignGenerator.createBlankConfig(), {
            enabled: true,
            code: 'INDIAN',
            fckMpa: 25,
            fyMainMpa: 500,
            fySecMpa: 500,
            colClearMm: 40,
            colRatioPct: 4.0,
            colRface: 4,
            colBrace: 3,
            colEly: 1.2,
            colElz: 1.2,
            beamClearMm: 30,
            beamRatioPct: 2.5,
            designColumns: true,
            designBeams: true,
            designSlabs: false,
            track: 0
        });
    };

    function convertStressFromMpa(valMpa, forceUnit, lengthUnit) {
        if (typeof Geometry !== 'undefined' && Geometry.convertStress) {
            return Number(Geometry.convertStress(valMpa, 'NEWTON', 'MILLIMETER', forceUnit, lengthUnit).toPrecision(6));
        }
        return valMpa * 1000;
    }

    function convertLenFromMm(valMm, lengthUnit) {
        var n = Number(valMm);
        if (!isFinite(n)) return 0;
        return (lengthUnit === 'MILLIMETER') ? roundN(n, 2) : roundN(n / 1000.0, 4);
    }

    function deriveStrengthLoadList(seisRes) {
        if (!seisRes) return '';
        var nums = [];
        if (Array.isArray(seisRes.combObjects) && seisRes.combObjects.length > 0) {
            seisRes.combObjects.forEach(function (c) {
                if (!c || c.kind === 'service' || /Serviceability/i.test(c.title || '')) return;
                var n = parseInt(c.num, 10);
                if (isFinite(n) && n >= 1) nums.push(n);
            });
        } else if (Array.isArray(seisRes.combLines) && seisRes.combLines.length > 0) {
            seisRes.combLines.forEach(function (l) {
                var m = /^LOAD COMB (\d+)\s*(.*)$/.exec(l);
                if (!m) return;
                if (/Serviceability/i.test(m[2] || '')) return;
                nums.push(parseInt(m[1], 10));
            });
        }
        if (nums.length === 0) return '';
        if (typeof PropertyGenerator !== 'undefined' && PropertyGenerator.compressRanges) {
            return PropertyGenerator.compressRanges(nums).join(' ');
        }
        return nums[0] + ' TO ' + nums[nums.length - 1];
    }

    function wrapMembLine(prefix, ids, suffix, maxLen) {
        var toks = (typeof PropertyGenerator !== 'undefined' && PropertyGenerator.compressRanges)
            ? PropertyGenerator.compressRanges(ids)
            : ids.map(String);
        if (typeof PropertyGenerator !== 'undefined' && PropertyGenerator.wrapStaadList) {
            return PropertyGenerator.wrapStaadList(prefix, toks, suffix || '', maxLen || 74);
        }
        return [(prefix ? (prefix + ' ') : '') + toks.join(' ') + (suffix ? (' ' + suffix) : '')];
    }

    ConcreteDesignGenerator.generate = function (project, model, seisRes) {
        var raw = (project && project.concreteDesign) || {};
        var cfg = Object.assign(ConcreteDesignGenerator.createBlankConfig(), raw);
        var lu = (project && project.lengthUnit) || 'METER';
        var fu = (project && project.forceUnit) || 'KN';

        var legacyBeamClear = numVal(cfg.beamClearMm, 30);
        var beamClearBelowMm = hasNum(cfg.beamClearBelowMm) ? Number(cfg.beamClearBelowMm) : legacyBeamClear;
        var beamClearAboveMm = hasNum(cfg.beamClearAboveMm) ? Number(cfg.beamClearAboveMm) : legacyBeamClear;

        var conv = {
            fck: convertStressFromMpa(numVal(cfg.fckMpa, 25), fu, lu),
            fyMain: convertStressFromMpa(numVal(cfg.fyMainMpa, 500), fu, lu),
            fySec: convertStressFromMpa(numVal(cfg.fySecMpa, 500), fu, lu),
            colClear: convertLenFromMm(numVal(cfg.colClearMm, 40), lu),
            beamClear: convertLenFromMm(beamClearAboveMm, lu),
            beamClearBelow: convertLenFromMm(beamClearBelowMm, lu),
            beamClearAbove: convertLenFromMm(beamClearAboveMm, lu),
            loadList: (cfg.loadList && String(cfg.loadList).trim()) ? String(cfg.loadList).trim().toUpperCase() : deriveStrengthLoadList(seisRes)
        };

        var members = (model && model.members) || [];
        var colMembers = members.filter(function (m) { return m.kind === 'column'; });
        var beamMembers = members.filter(function (m) { return m.kind !== 'column'; });
        var colIds = colMembers.map(function (m) { return m.id; });
        var beamIds = beamMembers.map(function (m) { return m.id; });
        var plateIds = ((model && model.plates) || []).map(function (p) { return p.id; });

        // Classify beams into ordered structural level groups + Below/Above Ground clear cover buckets
        function buildBeamDesignGroups() {
            var levelsList = (project && Array.isArray(project.levels)) ? project.levels : [];
            var lvById = Object.create(null);
            levelsList.forEach(function (lv) { if (lv && lv.id) lvById[lv.id] = lv; });
            var nodeById = (model && model.nodeById) || {};
            var toM = (lu === 'MILLIMETER') ? 0.001 : 1.0;
            var tolM = 0.05;

            // Reference ground/plinth elevation for classifying custom/untagged beams
            var windGnd = project && project.loadings && project.loadings.wind && project.loadings.wind.calc
                ? project.loadings.wind.calc.groundLevel : null;
            var plinthLv = levelsList.find(function (l) { return l && l.category === 'plinth' && hasNum(l.elevation); });
            var groundElevM = hasNum(windGnd)
                ? (Number(windGnd) * toM)
                : (plinthLv ? Number(plinthLv.elevation) * toM : 0.0);

            var groupMap = Object.create(null);
            var belowIds = [];
            var aboveIds = [];

            beamMembers.forEach(function (bm) {
                var na = nodeById[bm.n1], nb = nodeById[bm.n2];
                var avgYU = (na && nb) ? ((na.y + nb.y) * 0.5) : 0;
                var avgYM = avgYU * toM;
                var lvObj = bm.levelId ? lvById[bm.levelId] : null;
                // Fallback match by elevation when levelId is custom/missing (e.g. cantilevers, custom beams)
                if (!lvObj && levelsList.length > 0) {
                    lvObj = levelsList.find(function (l) {
                        return l && l.enabled !== false && hasNum(l.elevation) && Math.abs(Number(l.elevation) * toM - avgYM) <= tolM;
                    }) || null;
                }
                var cat = lvObj ? lvObj.category : '';
                var elevKey = roundN(avgYM, 3).toFixed(3);
                var elevLabel = 'EL ' + (avgYM >= 0 ? '+' : '') + roundN(avgYM, 3).toFixed(3) + ' m';

                var isBelow = false;
                var gKey, gLabel, gOrder;
                if (cat === 'tie_below') {
                    isBelow = true;
                    gKey = '1_tie_below_' + elevKey;
                    gLabel = (bm.levelName || 'Tie Beams Below Ground') + ' (' + elevLabel + ')';
                    gOrder = 1;
                } else if (cat === 'plinth') {
                    isBelow = true;
                    gKey = '2_plinth_' + elevKey;
                    gLabel = (bm.levelName || 'Plinth Beams') + ' (' + elevLabel + ')';
                    gOrder = 2;
                } else if (cat === 'tie_above') {
                    isBelow = false;
                    gKey = '3_tie_above_' + elevKey;
                    gLabel = (bm.levelName || 'Tie Beams Above Ground') + ' (' + elevLabel + ')';
                    gOrder = 3;
                } else if (cat === 'floor') {
                    isBelow = false;
                    gKey = '4_floor_' + elevKey + '_' + (bm.levelId || '');
                    gLabel = (lvObj && lvObj.name ? lvObj.name : (bm.levelName || 'Floor Beams')) + ' (' + elevLabel + ')';
                    gOrder = 4;
                } else if (cat === 'roof') {
                    isBelow = false;
                    var isOther = lvObj && lvObj.roofType === 'other';
                    gKey = (isOther ? '6_other_roof_' : '5_roof_') + elevKey + '_' + (bm.levelId || '');
                    gLabel = (lvObj && lvObj.name ? lvObj.name : (bm.levelName || 'Roof Beams')) + ' (' + elevLabel + ')';
                    gOrder = isOther ? 6 : 5;
                } else {
                    isBelow = (avgYM <= groundElevM + tolM);
                    var nm = bm.levelName || (isBelow ? 'Beams Below Ground' : 'Beams Above Ground');
                    gKey = '7_other_' + elevKey + '_' + nm.toLowerCase().replace(/[^a-z0-9]/g, '');
                    gLabel = nm + ' (' + elevLabel + ')';
                    gOrder = 7;
                }

                if (isBelow) belowIds.push(bm.id);
                else aboveIds.push(bm.id);

                if (!groupMap[gKey]) {
                    groupMap[gKey] = { key: gKey, label: gLabel, order: gOrder, elevM: avgYM, isBelow: isBelow, ids: [] };
                }
                groupMap[gKey].ids.push(bm.id);
            });

            var groups = Object.keys(groupMap).map(function (k) { return groupMap[k]; });
            groups.sort(function (a, b) {
                if (Math.abs(a.elevM - b.elevM) > 0.01) return a.elevM - b.elevM;
                if (a.order !== b.order) return a.order - b.order;
                return a.label.localeCompare(b.label);
            });
            return { groups: groups, belowIds: belowIds, aboveIds: aboveIds };
        }
        var beamGrpData = buildBeamDesignGroups();

        // Compute per-column ELY & ELZ using:
        //   effEL = baseEL * Actual Unbraced Length (no beam in that direction) / STAAD Length (node-to-node)
        // STAAD.Pro vertical column (+Y) at BETA=0:
        //   Local Y lies along Global X -> restrained by beams along Global X -> governs ELZ (buckling about Local Z)
        //   Local Z lies along Global Z -> restrained by beams along Global Z -> governs ELY (buckling about Local Y)
        function computeColumnElMaps() {
            var baseEly = numVal(cfg.colEly, 1.2);
            var baseElz = numVal(cfg.colElz, 1.2);
            var nodeById = (model && model.nodeById) || {};
            var elyById = Object.create(null);
            var elzById = Object.create(null);
            var scaledCount = 0;

            if (cfg.autoCalcEl === false || !nodeById || Object.keys(nodeById).length === 0) {
                colIds.forEach(function (id) { elyById[id] = roundN(baseEly, 2); elzById[id] = roundN(baseElz, 2); });
                return { elyById: elyById, elzById: elzById, scaledCount: 0, maxEly: roundN(baseEly, 2), maxElz: roundN(baseElz, 2) };
            }

            // Build horizontal beam unit vectors attached to each node
            var beamsAtNode = Object.create(null);
            beamMembers.forEach(function (bm) {
                var a = nodeById[bm.n1], b = nodeById[bm.n2];
                if (!a || !b) return;
                var dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
                var len = Math.sqrt(dx * dx + dy * dy + dz * dz);
                if (len < 1e-6 || Math.abs(dy) > 0.25 * len) return; // skip vertical/steep braces
                var hLen = Math.sqrt(dx * dx + dz * dz);
                if (hLen < 1e-6) return;
                var ux = dx / hLen, uz = dz / hLen;
                if (!beamsAtNode[bm.n1]) beamsAtNode[bm.n1] = [];
                if (!beamsAtNode[bm.n2]) beamsAtNode[bm.n2] = [];
                beamsAtNode[bm.n1].push({ ux: ux, uz: uz });
                beamsAtNode[bm.n2].push({ ux: ux, uz: uz });
            });

            function hasBeamInDir(nodeId, dirX, dirZ) {
                var list = beamsAtNode[nodeId];
                if (!list || list.length === 0) return false;
                for (var i = 0; i < list.length; i++) {
                    var dot = Math.abs(list[i].ux * dirX + list[i].uz * dirZ);
                    if (dot >= 0.7) return true; // within ~45° of target local axis
                }
                return false;
            }

            // Map each nodeId -> vertical column segments touching it
            var colsAtNode = Object.create(null);
            var segInfo = Object.create(null);
            colMembers.forEach(function (cm) {
                var a = nodeById[cm.n1], b = nodeById[cm.n2];
                if (!a || !b) return;
                var nBot = (a.y <= b.y) ? a : b;
                var nTop = (a.y <= b.y) ? b : a;
                var staadLen = Math.abs(nTop.y - nBot.y);
                var betaDeg = numVal(cm.beta, 0);
                var betaRad = betaDeg * Math.PI / 180;
                // Local Y (governs ELZ) and Local Z (governs ELY) projected in Global (X, Z)
                var rec = {
                    id: cm.id,
                    nBotId: nBot.id,
                    nTopId: nTop.id,
                    yBot: nBot.y,
                    yTop: nTop.y,
                    staadLen: staadLen,
                    locYx: Math.cos(betaRad),
                    locYz: Math.sin(betaRad),
                    locZx: -Math.sin(betaRad),
                    locZz: Math.cos(betaRad)
                };
                segInfo[cm.id] = rec;
                if (!colsAtNode[nBot.id]) colsAtNode[nBot.id] = [];
                if (!colsAtNode[nTop.id]) colsAtNode[nTop.id] = [];
                colsAtNode[nBot.id].push(rec);
                colsAtNode[nTop.id].push(rec);
            });

            function findActualLen(startRec, dirX, dirZ) {
                // Walk downward while intermediate node has NO beam in (dirX, dirZ) and is not a support
                var yStart = startRec.yBot;
                var curBotId = startRec.nBotId;
                var seenDown = Object.create(null);
                seenDown[startRec.id] = true;
                while (true) {
                    var nObj = nodeById[curBotId];
                    if (!nObj || nObj.isSupport || hasBeamInDir(curBotId, dirX, dirZ)) break;
                    var below = (colsAtNode[curBotId] || []).find(function (c) {
                        return !seenDown[c.id] && c.nTopId === curBotId;
                    });
                    if (!below) break;
                    seenDown[below.id] = true;
                    yStart = below.yBot;
                    curBotId = below.nBotId;
                }
                // Walk upward while intermediate node has NO beam in (dirX, dirZ)
                var yEnd = startRec.yTop;
                var curTopId = startRec.nTopId;
                var seenUp = Object.create(null);
                seenUp[startRec.id] = true;
                while (true) {
                    if (hasBeamInDir(curTopId, dirX, dirZ)) break;
                    var above = (colsAtNode[curTopId] || []).find(function (c) {
                        return !seenUp[c.id] && c.nBotId === curTopId;
                    });
                    if (!above) break;
                    seenUp[above.id] = true;
                    yEnd = above.yTop;
                    curTopId = above.nTopId;
                }
                return Math.max(startRec.staadLen, yEnd - yStart);
            }

            var maxEly = 0, maxElz = 0;
            var elRows = [];
            colIds.forEach(function (id) {
                var r = segInfo[id];
                if (!r || r.staadLen <= 1e-6) {
                    elyById[id] = roundN(baseEly, 2);
                    elzById[id] = roundN(baseElz, 2);
                    return;
                }
                // ELY (buckling about Local Y -> deflection along Local Z)
                var actLenY = findActualLen(r, r.locZx, r.locZz);
                var valEly = roundN(baseEly * (actLenY / r.staadLen), 2);
                // ELZ (buckling about Local Z -> deflection along Local Y)
                var actLenZ = findActualLen(r, r.locYx, r.locYz);
                var valElz = roundN(baseElz * (actLenZ / r.staadLen), 2);

                elyById[id] = valEly;
                elzById[id] = valElz;
                var scaled = (valEly > roundN(baseEly, 2) + 0.005 || valElz > roundN(baseElz, 2) + 0.005);
                if (scaled) scaledCount++;
                if (valEly > maxEly) maxEly = valEly;
                if (valElz > maxElz) maxElz = valElz;
                var nBotObj = nodeById[r.nBotId];
                elRows.push({
                    id: id,
                    gridLabel: (nBotObj && nBotObj.gridLabel) || '',
                    yBot: roundN(r.yBot, 3),
                    yTop: roundN(r.yTop, 3),
                    staadLen: roundN(r.staadLen, 3),
                    actLenEly: roundN(actLenY, 3),
                    ely: valEly,
                    actLenElz: roundN(actLenZ, 3),
                    elz: valElz,
                    scaled: scaled
                });
            });

            return { elyById: elyById, elzById: elzById, scaledCount: scaledCount, maxEly: maxEly, maxElz: maxElz, rows: elRows };
        }

        function emitPerColumnParam(paramName, valById, ids, targetLines) {
            ids.forEach(function (id) {
                targetLines.push(paramName + ' ' + valById[id] + ' MEMB ' + id);
            });
        }

        var elData = computeColumnElMaps();

        var lines = [];
        var errors = [];
        if (cfg.enabled) {
            if (!(numVal(cfg.fckMpa) > 0)) errors.push('Concrete grade FC (MPa) must be > 0.');
            if (!(numVal(cfg.fyMainMpa) > 0)) errors.push('Main steel FYMAIN (MPa) must be > 0.');
            if (!(numVal(cfg.fySecMpa) > 0)) errors.push('Secondary steel FYSEC (MPa) must be > 0.');
        }

        if (cfg.enabled && errors.length === 0) {
            lines.push('* ------------------------------------------------------------------');
            if (conv.loadList) {
                lines.push('LOAD LIST ' + conv.loadList);
            }
            lines.push('START CONCRETE DESIGN');
            lines.push('CODE ' + (cfg.code || 'INDIAN'));
            lines.push('FYMAIN ' + conv.fyMain + ' ALL');
            lines.push('FYSEC ' + conv.fySec + ' ALL');
            lines.push('FC ' + conv.fck + ' ALL');

            // Column parameters
            if (colIds.length > 0 && cfg.designColumns !== false) {
                lines.push('* Column Design Parameters');
                wrapMembLine('CLEAR ' + conv.colClear + ' MEMB', colIds, '', 74).forEach(function (l) { lines.push(l); });
                wrapMembLine('RATIO ' + numVal(cfg.colRatioPct, 4) + ' MEMB', colIds, '', 74).forEach(function (l) { lines.push(l); });
                wrapMembLine('RFACE ' + (parseInt(cfg.colRface, 10) || 4) + ' MEMB', colIds, '', 74).forEach(function (l) { lines.push(l); });
                wrapMembLine('BRACE ' + (hasNum(cfg.colBrace) ? parseInt(cfg.colBrace, 10) : 3) + ' MEMB', colIds, '', 74).forEach(function (l) { lines.push(l); });
                lines.push('* ELY/ELZ per column piece = base * Actual Length (no beam in dir) / STAAD Length');
                emitPerColumnParam('ELY', elData.elyById, colIds, lines);
                emitPerColumnParam('ELZ', elData.elzById, colIds, lines);
                if (hasNum(cfg.colMinMainMm) && Number(cfg.colMinMainMm) > 0) {
                    wrapMembLine('MINMAIN ' + roundN(cfg.colMinMainMm, 1) + ' MEMB', colIds, '', 74).forEach(function (l) { lines.push(l); });
                }
                if (hasNum(cfg.colMaxMainMm) && Number(cfg.colMaxMainMm) > 0) {
                    wrapMembLine('MAXMAIN ' + roundN(cfg.colMaxMainMm, 1) + ' MEMB', colIds, '', 74).forEach(function (l) { lines.push(l); });
                }
                if (hasNum(cfg.colMinSecMm) && Number(cfg.colMinSecMm) > 0) {
                    wrapMembLine('MINSEC ' + roundN(cfg.colMinSecMm, 1) + ' MEMB', colIds, '', 74).forEach(function (l) { lines.push(l); });
                }
            }

            // Beam parameters (separate clear cover for Below-Ground vs Above-Ground beams)
            if (beamIds.length > 0 && cfg.designBeams !== false) {
                lines.push('* Beam Design Parameters');
                if (beamGrpData.belowIds.length > 0) {
                    lines.push('* Below-Ground / Plinth / Tie-Below Beam CLEAR Cover (' + beamClearBelowMm + ' mm)');
                    wrapMembLine('CLEAR ' + conv.beamClearBelow + ' MEMB', beamGrpData.belowIds, '', 74).forEach(function (l) { lines.push(l); });
                }
                if (beamGrpData.aboveIds.length > 0) {
                    lines.push('* Above-Ground / Tie-Above / Floor / Roof Beam CLEAR Cover (' + beamClearAboveMm + ' mm)');
                    wrapMembLine('CLEAR ' + conv.beamClearAbove + ' MEMB', beamGrpData.aboveIds, '', 74).forEach(function (l) { lines.push(l); });
                }
                wrapMembLine('RATIO ' + numVal(cfg.beamRatioPct, 2.5) + ' MEMB', beamIds, '', 74).forEach(function (l) { lines.push(l); });
                if (hasNum(cfg.beamMinMainMm) && Number(cfg.beamMinMainMm) > 0) {
                    wrapMembLine('MINMAIN ' + roundN(cfg.beamMinMainMm, 1) + ' MEMB', beamIds, '', 74).forEach(function (l) { lines.push(l); });
                }
                if (hasNum(cfg.beamMaxMainMm) && Number(cfg.beamMaxMainMm) > 0) {
                    wrapMembLine('MAXMAIN ' + roundN(cfg.beamMaxMainMm, 1) + ' MEMB', beamIds, '', 74).forEach(function (l) { lines.push(l); });
                }
                if (hasNum(cfg.beamMinSecMm) && Number(cfg.beamMinSecMm) > 0) {
                    wrapMembLine('MINSEC ' + roundN(cfg.beamMinSecMm, 1) + ' MEMB', beamIds, '', 74).forEach(function (l) { lines.push(l); });
                }
            }

            if (colIds.length > 0 && cfg.designColumns !== false) {
                wrapMembLine('DESIGN COLUMN', colIds, '', 74).forEach(function (l) { lines.push(l); });
            }
            if (beamIds.length > 0 && cfg.designBeams !== false) {
                // Separate DESIGN BEAM command per structural level group
                beamGrpData.groups.forEach(function (grp) {
                    lines.push('* --- ' + grp.label + ' — ' + grp.ids.length + ' beam(s) [' + (grp.isBelow ? 'Below Ground' : 'Above Ground') + ' CLEAR] ---');
                    wrapMembLine('DESIGN BEAM', grp.ids, '', 74).forEach(function (l) { lines.push(l); });
                });
            }
            if (plateIds.length > 0 && cfg.designSlabs) {
                wrapMembLine('DESIGN ELEMENT', plateIds, '', 74).forEach(function (l) { lines.push(l); });
            }
            var trk = hasNum(cfg.track) ? Math.max(0, Math.min(2, parseInt(cfg.track, 10))) : 0;
            lines.push('TRACK ' + trk + ' ALL');
            lines.push('END CONCRETE DESIGN');
        }

        return {
            cfg: cfg,
            enabled: Boolean(cfg.enabled && errors.length === 0),
            errors: errors,
            converted: conv,
            counts: { columns: colIds.length, beams: beamIds.length, beamsBelow: beamGrpData.belowIds.length, beamsAbove: beamGrpData.aboveIds.length, beamGroups: beamGrpData.groups.length, plates: plateIds.length },
            beamGroups: beamGrpData.groups,
            elStats: { scaledCount: elData.scaledCount, maxEly: elData.maxEly, maxElz: elData.maxElz },
            elRows: elData.rows || [],
            lines: lines
        };
    };

    global.ConcreteDesignGenerator = ConcreteDesignGenerator;
})(typeof window !== 'undefined' ? window : globalThis);
