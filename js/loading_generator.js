/*
 * loading_generator.js — STAAD.Pro Loading Generator Module
 * Modular container for Dead, Live, Equipment, Wind, Seismic, Crane, and Other loads.
 * Loads emit commands ONLY when explicitly configured by the user.
 */
(function (global) {
    'use strict';

    var LoadingGenerator = {};

    LoadingGenerator.createBlankDeadCalc = function () {
        return {
            rccUnitWt: null,          // pc (kN/m³)
            floorFinishUnitWt: null,  // pf (kN/m³)
            floorSlabThk: null,       // ts (m)
            floorFinishThk: null,     // tf (m)
            floorLabels: {
                rccWt: 'Unit weight of R.C.C',
                ffWt: 'Unit weight of Floor Finish',
                slabThk: 'Thickness of the Floor Slab',
                ffThk: 'Thickness of the Floor Finish'
            },
            floorExtraRows: [],       // [{ id, label, mode: 'thk_uw'|'direct', thkM, uwKnM3, directKnM2 }]

            screedUnitWt: null,       // ps (kN/m³)
            roofSlabThk: null,        // ts (m)
            screedThk: null,          // m
            wearingCourseThk: null,   // m
            chequeredTileThk: null,   // m
            waterproofingLoad: null,  // kN/m²
            roofLabels: {
                rccWt: 'Unit weight of R.C.C',
                screedWt: 'Unit weight of Screed / P.C.C.',
                slabThk: 'Thickness of Roof Slab',
                screedThk: 'Thickness of Screed (P.C.C. 1:2:4)',
                wcThk: 'Thickness of Wearing Course (M20)',
                tileThk: 'Thickness of Chequered Cement Tiles',
                wpLoad: 'Load due to Water Proofing Membrane'
            },
            roofExtraRows: [],        // [{ id, label, mode: 'thk_uw'|'direct', thkM, uwKnM3, directKnM2 }]

            brickUnitWt: null,        // pb (kN/m³)
            plasterUnitWt: null,      // pcp (kN/m³)
            wallThk: null,            // m
            plasterOutThk: null,      // m
            plasterInThk: null,       // m
            wallClearHeight: null,    // optional m (for UDL in kN/m)
            wallOpeningPct: 0,        // optional % deduction

            parapetMaterial: 'rcc',   // 'rcc' | 'brick'
            parapetThk: null,         // tw (m)
            parapetHeight: null,      // H (m)
            roofProjection: null,     // p (m)

            // STAAD LOAD 1 application settings
            applyToStaad: true,
            includeSelfWeight: true,
            applyBrickwork: true,
            applyFloorLoad: true,
            applyZonesDead: true,
            applyParapet: true,
            includeParapetMoment: true,
            slabLoadBasis: 'auto',    // 'auto' | 'total' | 'superimposed'
            floorDistMode: 'auto',    // 'auto' | 'twoway' | 'oneway'
            zoneDistMode: 'same',     // 'same' | 'twoway' | 'oneway'
            zones: []                 // [{ id, label, levelId, x1, x2, z1, z2, loadKnM2 }]
        };
    };

    // Reference values directly from the user's 4 uploaded Dead Load calculation sheets
    LoadingGenerator.createReferenceDeadCalc = function () {
        return {
            rccUnitWt: 25,
            floorFinishUnitWt: 24,
            floorSlabThk: 0.15,
            floorFinishThk: 0.05,

            screedUnitWt: 24,
            roofSlabThk: 0.15,
            screedThk: 0.040,
            wearingCourseThk: 0.025,
            chequeredTileThk: 0.025,
            waterproofingLoad: 0.150,

            brickUnitWt: 19,
            plasterUnitWt: 21,
            wallThk: 0.230,
            plasterOutThk: 0.020,
            plasterInThk: 0.018,
            wallClearHeight: null,
            wallOpeningPct: 0,

            parapetMaterial: 'rcc',
            parapetThk: 0.125,
            parapetHeight: 1.000,
            roofProjection: 0.75,

            applyToStaad: true,
            includeSelfWeight: true,
            applyBrickwork: true,
            applyFloorLoad: true,
            applyParapet: true,
            includeParapetMoment: true,
            slabLoadBasis: 'auto',
            floorDistMode: 'auto'
        };
    };

    function numVal(v) {
        if (v === null || v === '' || v === undefined) return 0;
        var n = Number(v);
        return isFinite(n) ? n : 0;
    }

    function hasNum(v) {
        return v !== null && v !== '' && v !== undefined && isFinite(Number(v));
    }

    function roundN(v, d) {
        var f = Math.pow(10, d || 2);
        return Math.round(v * f) / f;
    }

    // Pure calculation engine matching the user's 4 sheets exactly
    LoadingGenerator.computeDeadLoads = function (raw) {
        var d = Object.assign(LoadingGenerator.createBlankDeadCalc(), raw || {});

        // 1. Floor Slab
        var pc = numVal(d.rccUnitWt);
        var pf = numVal(d.floorFinishUnitWt);
        var fTs = numVal(d.floorSlabThk);
        var fTf = numVal(d.floorFinishThk);
        var floorSelfWt = fTs * pc;
        var floorFinish = fTf * pf;
        var floorExtras = (Array.isArray(d.floorExtraRows) ? d.floorExtraRows : []).map(function (er) {
            var val = (er && er.mode === 'direct') ? numVal(er.directKnM2) : (numVal(er && er.thkM) * numVal(er && er.uwKnM3));
            return { id: er.id, label: er.label || 'Extra Load', mode: er.mode || 'direct', loadKnM2: roundN(val, 4) };
        });
        var floorExtraTotal = floorExtras.reduce(function (s, x) { return s + x.loadKnM2; }, 0);
        var floorSuper = floorFinish + floorExtraTotal;
        var floorTotal = floorSelfWt + floorSuper;

        // 2. Roof Slab
        var ps = numVal(d.screedUnitWt);
        var rTs = numVal(d.roofSlabThk);
        var rScreed = numVal(d.screedThk);
        var rWC = numVal(d.wearingCourseThk);
        var rTile = numVal(d.chequeredTileThk);
        var rWP = numVal(d.waterproofingLoad);
        var roofSelfWt = rTs * pc;
        var roofScreedLoad = rScreed * ps;
        var roofWCLoad = rWC * ps;
        var roofTileLoad = rTile * ps;
        var roofExtras = (Array.isArray(d.roofExtraRows) ? d.roofExtraRows : []).map(function (er) {
            var val = (er && er.mode === 'direct') ? numVal(er.directKnM2) : (numVal(er && er.thkM) * numVal(er && er.uwKnM3));
            return { id: er.id, label: er.label || 'Extra Load', mode: er.mode || 'direct', loadKnM2: roundN(val, 4) };
        });
        var roofExtraTotal = roofExtras.reduce(function (s, x) { return s + x.loadKnM2; }, 0);
        var roofSuper = roofScreedLoad + roofWCLoad + roofTileLoad + rWP + roofExtraTotal;
        var roofTotal = roofSelfWt + roofSuper;

        // 3. Brick Wall
        var pb = numVal(d.brickUnitWt);
        var pcp = numVal(d.plasterUnitWt);
        var wThk = numVal(d.wallThk);
        var wOut = numVal(d.plasterOutThk);
        var wIn = numVal(d.plasterInThk);
        var wallBrickPart = pb * wThk;
        var wallPlasterPart = (wOut + wIn) * pcp;
        var wallIntensity = wallBrickPart + wallPlasterPart;
        var wallH = hasNum(d.wallClearHeight) ? Math.max(0, numVal(d.wallClearHeight)) : null;
        var openPct = Math.max(0, Math.min(100, numVal(d.wallOpeningPct)));
        var wallUdl = (wallH !== null) ? (wallIntensity * wallH * (1 - openPct / 100)) : null;

        // 4. Parapet Wall
        var paraGamma = (d.parapetMaterial === 'brick') ? pb : pc;
        var pTw = numVal(d.parapetThk);
        var pH = numVal(d.parapetHeight);
        var pProj = numVal(d.roofProjection);
        var parapetUdl = paraGamma * pTw * pH;
        var parapetMoment = parapetUdl * pProj;

        return {
            floor: {
                selfWt: roundN(floorSelfWt, 4),
                finish: roundN(floorFinish, 4),
                extras: floorExtras,
                extraTotal: roundN(floorExtraTotal, 4),
                superimposed: roundN(floorSuper, 4),
                total: roundN(floorTotal, 4),
                selfWtFormula: fTs + ' × ' + pc,
                finishFormula: fTf + ' × ' + pf
            },
            roof: {
                selfWt: roundN(roofSelfWt, 4),
                screed: roundN(roofScreedLoad, 4),
                wearingCourse: roundN(roofWCLoad, 4),
                tiles: roundN(roofTileLoad, 4),
                waterproofing: roundN(rWP, 4),
                extras: roofExtras,
                extraTotal: roundN(roofExtraTotal, 4),
                superimposed: roundN(roofSuper, 4),
                total: roundN(roofTotal, 4),
                formula: rTs + '×' + pc + ' + ' + rScreed + '×' + ps + ' + ' + rWC + '×' + ps + ' + ' + rTile + '×' + ps + ' + ' + rWP + (roofExtraTotal ? (' + ' + roundN(roofExtraTotal, 3)) : '')
            },
            brickWall: {
                brickPart: roundN(wallBrickPart, 4),
                plasterPart: roundN(wallPlasterPart, 4),
                intensity: roundN(wallIntensity, 4),
                udl: wallUdl !== null ? roundN(wallUdl, 4) : null,
                formula: pb + ' × ' + wThk + ' + (' + wOut + ' + ' + wIn + ') × ' + pcp
            },
            parapet: {
                unitWt: paraGamma,
                materialLabel: d.parapetMaterial === 'brick' ? 'Brick Wall (pb)' : 'R.C.C. (pc)',
                udl: roundN(parapetUdl, 4),
                moment: roundN(parapetMoment, 4),
                udlFormula: paraGamma + ' × ' + pTw + ' × ' + pH,
                momentFormula: roundN(parapetUdl, 2) + ' × ' + pProj
            }
        };
    };

    LoadingGenerator.createBlankLiveCalc = function () {
        return {
            floorLoad: null,          // kN/m² (general Floor Slabs)
            ahuLoad: null,            // kN/m² (A.H.U. area)
            machineRoomLoad: null,    // kN/m² (Machine Room Slab)
            toiletLoad: null,         // kN/m² (Toilet Area)
            roofLoad: null,           // kN/m² (Roof Slab)
            floorLabels: {
                floorLoad: 'Live load on Floor Slabs',
                ahuLoad: 'Live load on Floor Slab in A.H.U. area',
                machineRoomLoad: 'Live load on Machine Room Slab',
                toiletLoad: 'Live load in Toilet Area'
            },
            roofLabels: {
                roofLoad: 'Live load on Roof Slab'
            },
            floorExtraRows: [],       // [{ id, label, loadKnM2, applyMode: 'zone' | 'sum' }]
            roofExtraRows: [],        // [{ id, label, loadKnM2, applyMode: 'zone' | 'sum' }]
            applyToStaad: true,
            applyFloorLive: true,
            applyRoofLive: true,
            applyZonesLive: true,
            floorDistMode: 'auto',    // 'auto' | 'twoway' | 'oneway'
            zoneDistMode: 'same',     // 'same' | 'twoway' | 'oneway'
            zones: []                 // optional { id, areaType, label, levelId, x1, x2, z1, z2, loadKnM2 }
        };
    };

    LoadingGenerator.computeLiveLoads = function (raw) {
        var l = Object.assign(LoadingGenerator.createBlankLiveCalc(), raw || {});
        var floorBase = numVal(l.floorLoad);
        var roofBase = numVal(l.roofLoad);
        var floorExtras = (Array.isArray(l.floorExtraRows) ? l.floorExtraRows : []).map(function (er) {
            return {
                id: er && er.id,
                label: (er && er.label) || 'Extra Floor Live Load',
                applyMode: (er && er.applyMode === 'sum') ? 'sum' : 'zone',
                loadKnM2: roundN(numVal(er && er.loadKnM2), 4)
            };
        });
        var roofExtras = (Array.isArray(l.roofExtraRows) ? l.roofExtraRows : []).map(function (er) {
            return {
                id: er && er.id,
                label: (er && er.label) || 'Extra Roof Live Load',
                applyMode: (er && er.applyMode === 'sum') ? 'sum' : 'zone',
                loadKnM2: roundN(numVal(er && er.loadKnM2), 4)
            };
        });
        var floorExtraSum = floorExtras.reduce(function (s, x) { return s + (x.applyMode === 'sum' ? x.loadKnM2 : 0); }, 0);
        var roofExtraSum = roofExtras.reduce(function (s, x) { return s + (x.applyMode === 'sum' ? x.loadKnM2 : 0); }, 0);
        return {
            floorLoad: floorBase,
            floorExtraSum: roundN(floorExtraSum, 4),
            floorTotal: roundN(floorBase + floorExtraSum, 4),
            floorExtras: floorExtras,
            ahuLoad: numVal(l.ahuLoad),
            machineRoomLoad: numVal(l.machineRoomLoad),
            toiletLoad: numVal(l.toiletLoad),
            roofLoad: roofBase,
            roofExtraSum: roundN(roofExtraSum, 4),
            roofTotal: roundN(roofBase + roofExtraSum, 4),
            roofExtras: roofExtras
        };
    };

    LoadingGenerator.createDefaultLoadings = function () {
        return {
            dead: { enabled: false, items: [], calc: LoadingGenerator.createBlankDeadCalc() },
            live: { enabled: false, items: [], calc: LoadingGenerator.createBlankLiveCalc() },
            equipment: { enabled: false, items: [] },
            wind: { enabled: false, items: [] },
            seismic: { enabled: false, items: [] },
            crane: { enabled: false, items: [] },
            other: { enabled: false, items: [] }
        };
    };

    // Detect periphery horizontal beams at a given level (works for rectangles, L-shapes, wings & courtyards!)
    // Returns list of { mem, side: 'MIN_Z'|'MAX_Z'|'MIN_X'|'MAX_X' }
    LoadingGenerator.detectPeripheryBeams = function (levelBeams, nodeById, tol) {
        var xBeams = [];
        var zBeams = [];
        levelBeams.forEach(function (m) {
            var a = nodeById[m.n1], b = nodeById[m.n2];
            if (!a || !b) return;
            var mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2;
            var x1 = Math.min(a.x, b.x), x2 = Math.max(a.x, b.x);
            var z1 = Math.min(a.z, b.z), z2 = Math.max(a.z, b.z);
            if (Math.abs(a.z - b.z) < tol && x2 - x1 > tol) {
                xBeams.push({ mem: m, z: mz, mx: mx, x1: x1, x2: x2 });
            } else if (Math.abs(a.x - b.x) < tol && z2 - z1 > tol) {
                zBeams.push({ mem: m, x: mx, mz: mz, z1: z1, z2: z2 });
            }
        });

        var out = [];
        // An X-beam at midpoint mx is on the outer edge if no other X-beam covering mx lies strictly on its -Z or +Z side
        xBeams.forEach(function (xb) {
            var hasNegZ = false, hasPosZ = false;
            xBeams.forEach(function (ob) {
                if (xb.mx >= ob.x1 - tol && xb.mx <= ob.x2 + tol) {
                    if (ob.z < xb.z - tol) hasNegZ = true;
                    if (ob.z > xb.z + tol) hasPosZ = true;
                }
            });
            if (!hasNegZ) out.push({ mem: xb.mem, side: 'MIN_Z' });
            else if (!hasPosZ) out.push({ mem: xb.mem, side: 'MAX_Z' });
        });
        // A Z-beam at midpoint mz is on the outer edge if no other Z-beam covering mz lies strictly on its -X or +X side
        zBeams.forEach(function (zb) {
            var hasNegX = false, hasPosX = false;
            zBeams.forEach(function (ob) {
                if (zb.mz >= ob.z1 - tol && zb.mz <= ob.z2 + tol) {
                    if (ob.x < zb.x - tol) hasNegX = true;
                    if (ob.x > zb.x + tol) hasPosX = true;
                }
            });
            if (!hasNegX) out.push({ mem: zb.mem, side: 'MIN_X' });
            else if (!hasPosX) out.push({ mem: zb.mem, side: 'MAX_X' });
        });
        return out;
    };

    // Determine whether a bay's slab acts ONEWAY or TWOWAY based on actual secondary beam arrangement & aspect ratio
    function classifyBaySlabDist(bay, secPlan, floorDistMode) {
        if (floorDistMode === 'oneway') return 'ONEWAY';
        if (floorDistMode === 'twoway') return 'FLOAD';
        var dx = bay.dx;
        var dz = bay.dz;
        var px = dx, pz = dz;
        if (secPlan && secPlan.dir === 'X' && secPlan.zStations && secPlan.zStations.length > 0) {
            var zPts = [bay.z1].concat(secPlan.zStations).concat([bay.z2]);
            var maxStrip = 0;
            for (var i = 0; i < zPts.length - 1; i++) maxStrip = Math.max(maxStrip, zPts[i + 1] - zPts[i]);
            pz = maxStrip;
        } else if (secPlan && secPlan.dir === 'Z' && secPlan.xStations && secPlan.xStations.length > 0) {
            var xPts = [bay.x1].concat(secPlan.xStations).concat([bay.x2]);
            var maxStripX = 0;
            for (var j = 0; j < xPts.length - 1; j++) maxStripX = Math.max(maxStripX, xPts[j + 1] - xPts[j]);
            px = maxStripX;
        }
        var lx = Math.min(px, pz);
        var ly = Math.max(px, pz);
        if (lx <= 1e-6) return 'FLOAD';
        return (ly / lx > 2.0) ? 'ONEWAY' : 'FLOAD';
    }

    // Emits STAAD LOAD 1 (Dead Load) commands + detailed engineering summary for UI display
    LoadingGenerator.generateCommands = function (project, model) {
        var emptyRes = { lines: [], summary: { enabled: false, rows: [], floorRows: [], parapet: null, selfWeight: false } };
        if (!project || !model || !model.members || model.members.length === 0) return emptyRes;

        var deadObj = (project.loadings && project.loadings.dead) || {};
        var dc = Object.assign(LoadingGenerator.createBlankDeadCalc(), deadObj.calc || {});
        var r = LoadingGenerator.computeDeadLoads(dc);
        var hasDeadZones = Array.isArray(dc.zones) && dc.zones.some(function (z) { return z && numVal(z.loadKnM2) > 0; });
        var hasDeadCustomItems = Array.isArray(deadObj.items) && deadObj.items.some(function (it) { return it && numVal(it.valueKn) > 0; });
        var hasAnyVal = (r.floor.total > 0 || r.roof.total > 0 || r.brickWall.intensity > 0 || r.parapet.udl > 0 || hasDeadZones || hasDeadCustomItems);
        var runDead = Boolean(dc.applyToStaad !== false && (hasAnyVal || dc.includeSelfWeight));

        var lu = project.lengthUnit || 'METER';
        var fu = project.forceUnit || 'KN';
        var isMM = (lu === 'MILLIMETER');
        var lFactor = isMM ? 1000 : 1;             // m -> active len
        var toM = isMM ? 0.001 : 1;                // active len -> m
        var fFactor = Geometry.forceFactor('KN', fu); // kN -> active force
        var areaFactor = fFactor / (lFactor * lFactor);   // kN/m² -> F/L²
        var lineFactor = fFactor / lFactor;               // kN/m  -> F/L
        var momFactor = fFactor;                          // kN-m/m -> F-L/L
        var tol = isMM ? 5.0 : 0.005;
        var yPad = isMM ? 10 : 0.01;
        var decL = isMM ? 1 : 3;
        var decF = (fu === 'NEWTON') ? 1 : (isMM ? 5 : 3);

        function fmtNum(v, dec) {
            var n = Number(v);
            if (!isFinite(n) || Math.abs(n) < 1e-12) return '0';
            if (Math.abs(n) < 0.001) return n.toExponential(3).replace('e+', 'E+').replace('e-', 'E-');
            return String(Number(n.toFixed(dec !== undefined ? dec : decF)));
        }

        var grid = model.grid;
        var levels = (grid && grid.activeLevels) ? grid.activeLevels : [];
        var beamLevels = levels.filter(function (l) { return l.hasBeams; }).slice().sort(function (a, b) { return a.elevation - b.elevation; });
        var roofLv = null;
        for (var ri = beamLevels.length - 1; ri >= 0; ri--) {
            if (beamLevels[ri].category === 'roof') { roofLv = beamLevels[ri]; break; }
        }
        if (!roofLv && beamLevels.length > 0) roofLv = beamLevels[beamLevels.length - 1];

        var hasPlateSlabs = Boolean(project.slabs && (project.slabs.mode === 'plates' || project.slabs.mode === 'panels'));
        var slabsZeroDensity = Boolean(project.materials && project.materials.assignZeroDensityToSlabs !== false);
        var useSuperimposed = (dc.slabLoadBasis === 'superimposed') ||
            (dc.slabLoadBasis !== 'total' && Boolean(dc.includeSelfWeight) && hasPlateSlabs && !slabsZeroDensity);

        var memberLoadLines = [];
        var floorLoadLines = [];
        var oneWayLoadLines = [];
        var summaryRows = [];
        var floorRows = [];
        var parapetSummary = null;

        function getBeamsAtElev(elev) {
            return model.members.filter(function (m) {
                if (m.kind !== 'main_beam' && m.kind !== 'additional_beam') return false;
                var a = model.nodeById[m.n1], b = model.nodeById[m.n2];
                if (!a || !b) return false;
                return Math.abs(a.y - elev) <= tol && Math.abs(b.y - elev) <= tol;
            });
        }

        // 1. Brickwork UDL on ALL periphery beams (except Roof) based on clear height between beams
        var openPct = Math.max(0, Math.min(100, numVal(dc.wallOpeningPct)));
        var manualHw = hasNum(dc.wallClearHeight) ? Math.max(0, numVal(dc.wallClearHeight)) : null;

        if (runDead && dc.applyBrickwork !== false && r.brickWall.intensity > 0 && beamLevels.length >= 2) {
            for (var li = 0; li < beamLevels.length; li++) {
                var lv = beamLevels[li];
                if (roofLv && lv.id === roofLv.id) continue; // Roof gets Parapet Wall
                var lvAbove = beamLevels[li + 1];
                if (!lvAbove) continue;

                var lvBeams = getBeamsAtElev(lv.elevation);
                var periph = LoadingGenerator.detectPeripheryBeams(lvBeams, model.nodeById, tol);
                if (periph.length === 0) continue;

                // Clear height = (story height in m) - (max main beam depth at level above in m)
                var storyHM = (lvAbove.elevation - lv.elevation) * toM;
                var aboveBeams = getBeamsAtElev(lvAbove.elevation);
                var maxDepthMm = 0;
                aboveBeams.forEach(function (m) {
                    if (Number(m.depthMm) > maxDepthMm) maxDepthMm = Number(m.depthMm);
                });
                var dAboveM = maxDepthMm / 1000;
                var hClearM = (manualHw !== null) ? manualHw : Math.max(0, storyHM - dAboveM);
                if (!(hClearM > 0)) continue;

                var udlKnM = r.brickWall.intensity * hClearM * (1 - openPct / 100);
                var udlAct = udlKnM * lineFactor;
                var ids = periph.map(function (p) { return p.mem.id; });
                var tokens = PropertyGenerator.compressRanges(ids);

                memberLoadLines.push('* Brickwork UDL - ' + lv.name + ' (H_clear = ' + hClearM.toFixed(3) + ' m' + (manualHw !== null ? ' manual' : (' = ' + storyHM.toFixed(3) + ' - ' + dAboveM.toFixed(3))) + (openPct > 0 ? (', -' + openPct + '% open') : '') + ')');
                PropertyGenerator.wrapStaadList('', tokens, 'UNI GY -' + fmtNum(udlAct), 72)
                    .forEach(function (wl) { memberLoadLines.push(wl); });

                summaryRows.push({
                    level: lv.name,
                    type: 'Brickwork UDL',
                    count: ids.length,
                    beamIds: ids.slice(),
                    hClearM: hClearM,
                    udlKnM: udlKnM,
                    udlActive: udlAct
                });
            }
        }

        // 2. Parapet Wall UDL (+ optional eccentric UMOM) on ALL Roof periphery beams
        if (runDead && dc.applyParapet !== false && r.parapet.udl > 0 && roofLv) {
            var rBeams = getBeamsAtElev(roofLv.elevation);
            var rPeriph = LoadingGenerator.detectPeripheryBeams(rBeams, model.nodeById, tol);
            if (rPeriph.length > 0) {
                var pIds = rPeriph.map(function (p) { return p.mem.id; });
                var pUdlAct = r.parapet.udl * lineFactor;
                memberLoadLines.push('* Parapet Wall UDL - ' + roofLv.name + ' Periphery Beams (' + r.parapet.materialLabel + ')');
                PropertyGenerator.wrapStaadList('', PropertyGenerator.compressRanges(pIds), 'UNI GY -' + fmtNum(pUdlAct), 72)
                    .forEach(function (wl) { memberLoadLines.push(wl); });

                var momIncluded = Boolean(dc.includeParapetMoment !== false && r.parapet.moment > 0);
                if (momIncluded) {
                    var momAct = r.parapet.moment * momFactor;
                    // Right-hand rule for downward (-Y) parapet load offset outward from beam centerline:
                    // MIN_Z (-Z): UMOM GX -M | MAX_Z (+Z): UMOM GX +M | MIN_X (-X): UMOM GZ +M | MAX_X (+X): UMOM GZ -M
                    var edgeGroups = { MIN_Z: [], MAX_Z: [], MIN_X: [], MAX_X: [] };
                    rPeriph.forEach(function (p) { if (edgeGroups[p.side]) edgeGroups[p.side].push(p.mem.id); });
                    var momSpecs = [
                        { side: 'MIN_Z', cmd: 'UMOM GX -' + fmtNum(momAct), note: '-Z edge' },
                        { side: 'MAX_Z', cmd: 'UMOM GX ' + fmtNum(momAct), note: '+Z edge' },
                        { side: 'MIN_X', cmd: 'UMOM GZ ' + fmtNum(momAct), note: '-X edge' },
                        { side: 'MAX_X', cmd: 'UMOM GZ -' + fmtNum(momAct), note: '+X edge' }
                    ];
                    memberLoadLines.push('* Parapet Eccentric Moment (p = ' + numVal(dc.roofProjection).toFixed(3) + ' m)');
                    momSpecs.forEach(function (ms) {
                        if (edgeGroups[ms.side].length === 0) return;
                        PropertyGenerator.wrapStaadList('', PropertyGenerator.compressRanges(edgeGroups[ms.side]), ms.cmd, 72)
                            .forEach(function (wl) { memberLoadLines.push(wl); });
                    });
                }
                parapetSummary = {
                    level: roofLv.name,
                    count: pIds.length,
                    beamIds: pIds.slice(),
                    udlKnM: r.parapet.udl,
                    udlActive: pUdlAct,
                    momentKnMm: r.parapet.moment,
                    momentIncluded: momIncluded
                };
            }
        }

        // 3. Floor Slab & Roof Slab as STAAD FLOOR LOAD (ONEWAY or TWO-WAY based on beam arrangement)
        if (runDead && dc.applyFloorLoad !== false && grid && grid.bays && grid.bays.length > 0) {
            var opt = project.options || {};
            var decG = isMM ? 1 : 4;
            levels.forEach(function (lv) {
                if (!lv.hasSlab || lv.category === 'plinth') return;
                var isRoof = (lv.category === 'roof') || (roofLv && lv.id === roofLv.id);
                var loadKnM2 = isRoof
                    ? (useSuperimposed ? r.roof.superimposed : r.roof.total)
                    : (useSuperimposed ? r.floor.superimposed : r.floor.total);
                if (!(loadKnM2 > 0)) return;

                var floadAct = loadKnM2 * areaFactor;
                var y1 = fmtNum(lv.elevation - yPad, decL);
                var y2 = fmtNum(lv.elevation + yPad, decL);

                var onewayBays = [];
                var twowayBays = [];
                grid.bays.forEach(function (bay) {
                    var bKey = MemberGenerator.bayKey(lv.elevation, bay.x1, bay.z1, bay.x2, bay.z2, grid.unit);
                    var ovDir = (opt.baySecDirOverrides && opt.baySecDirOverrides[bKey]) || null;
                    var bayOv = (opt.baySecOverrides && opt.baySecOverrides[bKey]) || null;
                    var secPlan = MemberGenerator.getBaySecondaryPlan(bay, opt.beamArrangement, opt.secondaryCountPerBay, decG, ovDir, bayOv, grid.unit);
                    var dist = classifyBaySlabDist(bay, secPlan, dc.floorDistMode || 'auto');
                    if (dist === 'ONEWAY') onewayBays.push(bay);
                    else twowayBays.push(bay);
                });

                var allOne = (onewayBays.length > 0 && twowayBays.length === 0);
                var allTwo = (twowayBays.length > 0 && onewayBays.length === 0);
                var basisLbl = useSuperimposed ? 'Superimposed Only' : 'Total Slab';

                if (allOne) {
                    oneWayLoadLines.push('* ' + lv.name + ' (' + basisLbl + ', ONE-WAY)');
                    oneWayLoadLines.push('YRANGE ' + y1 + ' ' + y2 + ' ONE -' + fmtNum(floadAct) +
                        ' XRANGE ' + fmtNum(grid.xCoords[0], decL) + ' ' + fmtNum(grid.totalX, decL) +
                        ' ZRANGE ' + fmtNum(grid.zCoords[0], decL) + ' ' + fmtNum(grid.totalZ, decL) + ' GY');
                } else if (allTwo) {
                    floorLoadLines.push('* ' + lv.name + ' (' + basisLbl + ', TWO-WAY)');
                    floorLoadLines.push('YRANGE ' + y1 + ' ' + y2 + ' FLOAD -' + fmtNum(floadAct) +
                        ' XRANGE ' + fmtNum(grid.xCoords[0], decL) + ' ' + fmtNum(grid.totalX, decL) +
                        ' ZRANGE ' + fmtNum(grid.zCoords[0], decL) + ' ' + fmtNum(grid.totalZ, decL) + ' GY');
                } else {
                    if (onewayBays.length > 0) {
                        oneWayLoadLines.push('* ' + lv.name + ' (' + basisLbl + ', ONE-WAY bays)');
                        onewayBays.forEach(function (b) {
                            oneWayLoadLines.push('YRANGE ' + y1 + ' ' + y2 + ' ONE -' + fmtNum(floadAct) +
                                ' XRANGE ' + fmtNum(b.x1, decL) + ' ' + fmtNum(b.x2, decL) +
                                ' ZRANGE ' + fmtNum(b.z1, decL) + ' ' + fmtNum(b.z2, decL) + ' GY');
                        });
                    }
                    if (twowayBays.length > 0) {
                        floorLoadLines.push('* ' + lv.name + ' (' + basisLbl + ', TWO-WAY bays)');
                        twowayBays.forEach(function (b) {
                            floorLoadLines.push('YRANGE ' + y1 + ' ' + y2 + ' FLOAD -' + fmtNum(floadAct) +
                                ' XRANGE ' + fmtNum(b.x1, decL) + ' ' + fmtNum(b.x2, decL) +
                                ' ZRANGE ' + fmtNum(b.z1, decL) + ' ' + fmtNum(b.z2, decL) + ' GY');
                        });
                    }
                }

                floorRows.push({
                    level: lv.name,
                    basis: basisLbl,
                    dist: allOne ? 'ONEWAY' : (allTwo ? 'TWO-WAY' : (onewayBays.length + ' ONE / ' + twowayBays.length + ' TWO')),
                    loadKnM2: loadKnM2,
                    loadActive: floadAct
                });
            });
        }

        // 3b. Dead Load Special Area Zones (extra X-Z dead load regions)
        var deadZoneRows = [];
        if (runDead && dc.applyZonesDead !== false && Array.isArray(dc.zones) && dc.zones.length > 0) {
            var dZoneMode = dc.zoneDistMode || 'same';
            dc.zones.forEach(function (zn) {
                if (!zn) return;
                var zLv = levels.find(function (l) { return l.id === zn.levelId && l.hasSlab && l.category !== 'plinth'; });
                if (!zLv) return;
                var zKn = numVal(zn.loadKnM2);
                if (!(zKn > 0)) return;
                var zx1 = Number(zn.x1), zx2 = Number(zn.x2), zz1 = Number(zn.z1), zz2 = Number(zn.z2);
                if (![zx1, zx2, zz1, zz2].every(isFinite) || zx2 <= zx1 || zz2 <= zz1) return;
                var zAct = zKn * areaFactor;
                var isOneZ = (dZoneMode === 'oneway') || (dZoneMode === 'same' && dc.floorDistMode === 'oneway');
                var zName = (zn.label && String(zn.label).trim()) || 'Dead Load Zone';
                var zLine = 'YRANGE ' + fmtNum(zLv.elevation - yPad, decL) + ' ' + fmtNum(zLv.elevation + yPad, decL) +
                    ' ' + (isOneZ ? 'ONE' : 'FLOAD') + ' -' + fmtNum(zAct) +
                    ' XRANGE ' + fmtNum(zx1 * lFactor, decL) + ' ' + fmtNum(zx2 * lFactor, decL) +
                    ' ZRANGE ' + fmtNum(zz1 * lFactor, decL) + ' ' + fmtNum(zz2 * lFactor, decL) + ' GY';
                if (isOneZ) {
                    oneWayLoadLines.push('* ' + zLv.name + ' - ' + zName + ' Zone');
                    oneWayLoadLines.push(zLine);
                } else {
                    floorLoadLines.push('* ' + zLv.name + ' - ' + zName + ' Zone');
                    floorLoadLines.push(zLine);
                }
                deadZoneRows.push({
                    level: zLv.name,
                    item: isOneZ ? 'ONEWAY LOAD' : 'FLOOR LOAD',
                    area: zName,
                    dist: isOneZ ? 'ONEWAY' : 'TWO-WAY',
                    isZone: true,
                    x1M: zx1, x2M: zx2, z1M: zz1, z2M: zz2,
                    loadKnM2: zKn,
                    loadActive: zAct
                });
            });
        }

        // Helper: emit custom 3D-selected beam/slab load items (stored in SI: kN, m; keyed by geomKey)
        var memByGeomKey = Object.create(null);
        model.members.forEach(function (m) { if (m.geomKey) memByGeomKey[m.geomKey] = m.id; });
        var plateByGeomKey = Object.create(null);
        (model.plates || []).forEach(function (pl) { if (pl.geomKey) plateByGeomKey[pl.geomKey] = pl.id; });

        function buildCustomItemsLines(items) {
            var mLines = [];
            var eLines = [];
            var dispRows = [];
            (Array.isArray(items) ? items : []).forEach(function (it) {
                if (!it || !Array.isArray(it.geomKeys) || it.geomKeys.length === 0) return;
                var valSi = numVal(it.valueKn);
                if (!(valSi > 0)) return;
                var sign = (it.sign === 1) ? 1 : -1;
                var signStr = sign < 0 ? '-' : '';
                var dir = String(it.direction || 'GY').toUpperCase();
                var lbl = String(it.label || it.kind || 'Custom Load').trim();

                if (it.targetType === 'plate') {
                    var pIds = [];
                    it.geomKeys.forEach(function (k) { if (plateByGeomKey[k]) pIds.push(plateByGeomKey[k]); });
                    if (pIds.length === 0) return;
                    var pAct = valSi * areaFactor;
                    var pDirStr = (dir === 'LOCAL') ? '' : (dir + ' ');
                    eLines.push('* ' + lbl + ' (' + pIds.length + ' slab plate(s))');
                    var pToks = PropertyGenerator.compressRanges(pIds);
                    PropertyGenerator.wrapStaadList('', pToks, 'PR ' + pDirStr + signStr + fmtNum(pAct), 72)
                        .forEach(function (wl) { eLines.push(wl); });
                    dispRows.push({
                        id: it.id, targetType: 'plate', label: lbl, kind: 'PR', count: pIds.length,
                        dir: dir === 'LOCAL' ? 'Local Z' : dir, sign: sign, valueKn: valSi, distM: null
                    });
                } else {
                    var mIds = [];
                    it.geomKeys.forEach(function (k) { if (memByGeomKey[k]) mIds.push(memByGeomKey[k]); });
                    if (mIds.length === 0) return;
                    var kind = (it.kind === 'UMOM' || it.kind === 'CON') ? it.kind : 'UNI';
                    var mToks = PropertyGenerator.compressRanges(mIds);
                    var suffix = '';
                    if (kind === 'UNI') {
                        suffix = 'UNI ' + dir + ' ' + signStr + fmtNum(valSi * lineFactor);
                    } else if (kind === 'UMOM') {
                        suffix = 'UMOM ' + dir + ' ' + signStr + fmtNum(valSi * momFactor);
                    } else {
                        var dTxt = hasNum(it.distM) ? (' ' + fmtNum(numVal(it.distM) * lFactor, decL)) : '';
                        suffix = 'CON ' + dir + ' ' + signStr + fmtNum(valSi * fFactor) + dTxt;
                    }
                    mLines.push('* ' + lbl + ' (' + mIds.length + ' beam(s))');
                    PropertyGenerator.wrapStaadList('', mToks, suffix, 72)
                        .forEach(function (wl) { mLines.push(wl); });
                    dispRows.push({
                        id: it.id, targetType: 'member', label: lbl, kind: kind, count: mIds.length,
                        dir: dir, sign: sign, valueKn: valSi, distM: hasNum(it.distM) ? numVal(it.distM) : null
                    });
                }
            });
            return { memberLines: mLines, elementLines: eLines, rows: dispRows };
        }

        var deadCustom = buildCustomItemsLines(deadObj.items);
        if (deadCustom.memberLines.length > 0) {
            deadCustom.memberLines.forEach(function (l) { memberLoadLines.push(l); });
        }
        var deadElemLoadLines = deadCustom.elementLines;

        var lines = [];
        var deadEnabled = Boolean((dc.applyToStaad !== false) && (dc.includeSelfWeight || memberLoadLines.length > 0 || floorLoadLines.length > 0 || oneWayLoadLines.length > 0 || deadElemLoadLines.length > 0));
        if (deadEnabled) {
            lines.push('LOAD 1 LOADTYPE Dead  TITLE DEAD LOAD');
            if (dc.includeSelfWeight) {
                lines.push('SELFWEIGHT Y -1');
            }
            if (memberLoadLines.length > 0) {
                lines.push('MEMBER LOAD');
                memberLoadLines.forEach(function (l) { lines.push(l); });
            }
            if (deadElemLoadLines.length > 0) {
                lines.push('ELEMENT LOAD');
                deadElemLoadLines.forEach(function (l) { lines.push(l); });
            }
            if (floorLoadLines.length > 0) {
                lines.push('FLOOR LOAD');
                floorLoadLines.forEach(function (l) { lines.push(l); });
            }
            if (oneWayLoadLines.length > 0) {
                lines.push('ONEWAY LOAD');
                oneWayLoadLines.forEach(function (l) { lines.push(l); });
            }
        }

        // --- LOAD 2: LIVE LOAD ---
        var liveObj = (project.loadings && project.loadings.live) || {};
        var defLive = LoadingGenerator.createBlankLiveCalc();
        var rawLiveCalc = liveObj.calc || {};
        var lc = Object.assign({}, defLive, rawLiveCalc);
        lc.floorLabels = Object.assign({}, defLive.floorLabels, rawLiveCalc.floorLabels || {});
        lc.roofLabels = Object.assign({}, defLive.roofLabels, rawLiveCalc.roofLabels || {});
        var lr = LoadingGenerator.computeLiveLoads(lc);
        var liveFloorLines = [];
        var liveOneWayLines = [];
        var liveRows = [];
        var liveEnabled = false;

        if (lc.applyToStaad !== false && grid && grid.bays && grid.bays.length > 0) {
            var optL = project.options || {};
            var decGL = isMM ? 1 : 4;
            var toMetersL = isMM ? 0.001 : 1;
            var useFloorL = (lc.applyFloorLive !== false);
            var useRoofL = (lc.applyRoofLive !== false);
            var useZonesL = (lc.applyZonesLive !== false);

            levels.forEach(function (lv) {
                if (!lv.hasSlab || lv.category === 'plinth') return;
                var isRoof = (lv.category === 'roof') || (roofLv && lv.id === roofLv.id);
                if (isRoof && !useRoofL) return;
                if (!isRoof && !useFloorL) return;
                var wKnM2 = isRoof ? lr.roofTotal : lr.floorTotal;
                if (!(wKnM2 > 0)) return;
                var wAct = wKnM2 * areaFactor;
                var y1 = fmtNum(lv.elevation - yPad, decL);
                var y2 = fmtNum(lv.elevation + yPad, decL);

                var owBays = [], twBays = [];
                grid.bays.forEach(function (bay) {
                    var bKey = MemberGenerator.bayKey(lv.elevation, bay.x1, bay.z1, bay.x2, bay.z2, grid.unit);
                    var ovDir = (optL.baySecDirOverrides && optL.baySecDirOverrides[bKey]) || null;
                    var bayOv = (optL.baySecOverrides && optL.baySecOverrides[bKey]) || null;
                    var secPlan = MemberGenerator.getBaySecondaryPlan(bay, optL.beamArrangement, optL.secondaryCountPerBay, decGL, ovDir, bayOv, grid.unit);
                    var dist = classifyBaySlabDist(bay, secPlan, lc.floorDistMode || 'auto');
                    if (dist === 'ONEWAY') owBays.push(bay); else twBays.push(bay);
                });
                var allOneL = (owBays.length > 0 && twBays.length === 0);
                var allTwoL = (twBays.length > 0 && owBays.length === 0);
                if (allOneL) {
                    liveOneWayLines.push('* ' + lv.name + ' Live Load (ONE-WAY)');
                    liveOneWayLines.push('YRANGE ' + y1 + ' ' + y2 + ' ONE -' + fmtNum(wAct) +
                        ' XRANGE ' + fmtNum(grid.xCoords[0], decL) + ' ' + fmtNum(grid.totalX, decL) +
                        ' ZRANGE ' + fmtNum(grid.zCoords[0], decL) + ' ' + fmtNum(grid.totalZ, decL) + ' GY');
                } else if (allTwoL) {
                    liveFloorLines.push('* ' + lv.name + ' Live Load (TWO-WAY)');
                    liveFloorLines.push('YRANGE ' + y1 + ' ' + y2 + ' FLOAD -' + fmtNum(wAct) +
                        ' XRANGE ' + fmtNum(grid.xCoords[0], decL) + ' ' + fmtNum(grid.totalX, decL) +
                        ' ZRANGE ' + fmtNum(grid.zCoords[0], decL) + ' ' + fmtNum(grid.totalZ, decL) + ' GY');
                } else {
                    if (owBays.length > 0) {
                        liveOneWayLines.push('* ' + lv.name + ' Live Load (ONE-WAY bays)');
                        owBays.forEach(function (b) {
                            liveOneWayLines.push('YRANGE ' + y1 + ' ' + y2 + ' ONE -' + fmtNum(wAct) +
                                ' XRANGE ' + fmtNum(b.x1, decL) + ' ' + fmtNum(b.x2, decL) +
                                ' ZRANGE ' + fmtNum(b.z1, decL) + ' ' + fmtNum(b.z2, decL) + ' GY');
                        });
                    }
                    if (twBays.length > 0) {
                        liveFloorLines.push('* ' + lv.name + ' Live Load (TWO-WAY bays)');
                        twBays.forEach(function (b) {
                            liveFloorLines.push('YRANGE ' + y1 + ' ' + y2 + ' FLOAD -' + fmtNum(wAct) +
                                ' XRANGE ' + fmtNum(b.x1, decL) + ' ' + fmtNum(b.x2, decL) +
                                ' ZRANGE ' + fmtNum(b.z1, decL) + ' ' + fmtNum(b.z2, decL) + ' GY');
                        });
                    }
                }
                var areaDisp = isRoof
                    ? (lc.roofLabels.roofLoad || 'Roof Slab') + (lr.roofExtraSum > 0 ? ' (+ Extra)' : '')
                    : (lc.floorLabels.floorLoad || 'Floor Slab') + (lr.floorExtraSum > 0 ? ' (+ Extra)' : '');
                liveRows.push({
                    level: lv.name,
                    item: allOneL ? 'ONEWAY LOAD' : (allTwoL ? 'FLOOR LOAD' : 'ONEWAY + FLOOR LOAD'),
                    area: areaDisp,
                    dist: allOneL ? 'ONEWAY' : (allTwoL ? 'TWO-WAY' : (owBays.length + ' ONE / ' + twBays.length + ' TWO')),
                    isZone: false,
                    bayCount: grid.bays.length,
                    x1M: grid.xCoords[0] * toMetersL,
                    x2M: grid.totalX * toMetersL,
                    z1M: grid.zCoords[0] * toMetersL,
                    z2M: grid.totalZ * toMetersL,
                    loadKnM2: wKnM2,
                    loadActive: wAct
                });
            });

            // Optional special area zones (A.H.U., Machine Room, Toilet, Extra Lines)
            if (useZonesL) {
                var allLiveExtras = lr.floorExtras.concat(lr.roofExtras);
                var zoneMode = lc.zoneDistMode || 'same';
                (lc.zones || []).forEach(function (zn) {
                    if (!zn) return;
                    var zLv = levels.find(function (l) { return l.id === zn.levelId && l.hasSlab && l.category !== 'plinth'; });
                    if (!zLv) return;
                    var zKn = 0;
                    var zName = zn.label || 'Zone';
                    if (zn.areaType === 'ahu') {
                        zKn = lr.ahuLoad;
                        zName = lc.floorLabels.ahuLoad || 'A.H.U. Area';
                    } else if (zn.areaType === 'machine') {
                        zKn = lr.machineRoomLoad;
                        zName = lc.floorLabels.machineRoomLoad || 'Machine Room';
                    } else if (zn.areaType === 'toilet') {
                        zKn = lr.toiletLoad;
                        zName = lc.floorLabels.toiletLoad || 'Toilet Area';
                    } else if (typeof zn.areaType === 'string' && zn.areaType.indexOf('extra:') === 0) {
                        var exId = zn.areaType.slice(6);
                        var exRow = allLiveExtras.find(function (x) { return x && x.id === exId; });
                        if (exRow) {
                            zKn = exRow.loadKnM2;
                            zName = exRow.label || 'Custom Zone';
                        }
                    } else {
                        zKn = numVal(zn.loadKnM2);
                    }
                    if (!(zKn > 0)) return;
                    var zx1 = Number(zn.x1), zx2 = Number(zn.x2), zz1 = Number(zn.z1), zz2 = Number(zn.z2);
                    if (![zx1, zx2, zz1, zz2].every(isFinite) || zx2 <= zx1 || zz2 <= zz1) return;
                    var zAct = zKn * areaFactor;
                    var isOneZ = (zoneMode === 'oneway') || (zoneMode === 'same' && lc.floorDistMode === 'oneway');
                    var zLine = 'YRANGE ' + fmtNum(zLv.elevation - yPad, decL) + ' ' + fmtNum(zLv.elevation + yPad, decL) +
                        ' ' + (isOneZ ? 'ONE' : 'FLOAD') + ' -' + fmtNum(zAct) +
                        ' XRANGE ' + fmtNum(zx1 * lFactor, decL) + ' ' + fmtNum(zx2 * lFactor, decL) +
                        ' ZRANGE ' + fmtNum(zz1 * lFactor, decL) + ' ' + fmtNum(zz2 * lFactor, decL) + ' GY';
                    if (isOneZ) {
                        liveOneWayLines.push('* ' + zLv.name + ' - ' + zName + ' Zone');
                        liveOneWayLines.push(zLine);
                    } else {
                        liveFloorLines.push('* ' + zLv.name + ' - ' + zName + ' Zone');
                        liveFloorLines.push(zLine);
                    }
                    liveRows.push({
                        level: zLv.name,
                        item: isOneZ ? 'ONEWAY LOAD' : 'FLOOR LOAD',
                        area: zName,
                        dist: isOneZ ? 'ONEWAY' : 'TWO-WAY',
                        isZone: true,
                        x1M: zx1,
                        x2M: zx2,
                        z1M: zz1,
                        z2M: zz2,
                        loadKnM2: zKn,
                        loadActive: zAct
                    });
                });
            }
        }

        var liveCustom = buildCustomItemsLines(liveObj.items);
        if (liveCustom.memberLines.length > 0 || liveCustom.elementLines.length > 0 || liveFloorLines.length > 0 || liveOneWayLines.length > 0) {
            liveEnabled = true;
            lines.push('LOAD 2 LOADTYPE Live  TITLE LIVE LOAD');
            if (liveCustom.memberLines.length > 0) {
                lines.push('MEMBER LOAD');
                liveCustom.memberLines.forEach(function (ll) { lines.push(ll); });
            }
            if (liveCustom.elementLines.length > 0) {
                lines.push('ELEMENT LOAD');
                liveCustom.elementLines.forEach(function (ll) { lines.push(ll); });
            }
            if (liveFloorLines.length > 0) {
                lines.push('FLOOR LOAD');
                liveFloorLines.forEach(function (ll) { lines.push(ll); });
            }
            if (liveOneWayLines.length > 0) {
                lines.push('ONEWAY LOAD');
                liveOneWayLines.forEach(function (ll) { lines.push(ll); });
            }
        }

        if (!deadEnabled && !liveEnabled) return emptyRes;

        return {
            lines: lines,
            summary: {
                enabled: deadEnabled,
                selfWeight: Boolean(dc.includeSelfWeight),
                useSuperimposed: useSuperimposed,
                rows: summaryRows,
                parapet: parapetSummary,
                floorRows: floorRows,
                zoneRows: deadZoneRows,
                customItems: deadCustom.rows,
                live: {
                    enabled: liveEnabled,
                    rows: liveRows,
                    customItems: liveCustom.rows
                }
            }
        };
    };

    global.LoadingGenerator = LoadingGenerator;
})(typeof window !== 'undefined' ? window : globalThis);
