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

    // Check whether actual horizontal beams (possibly split into collinear segments) continuously cover
    // an edge along dir ('X' or 'Z') at fixed coordinate `fixed` from `lo` to `hi`.
    function hasFullBeamOnEdge(lvBeams, nodeById, dir, fixed, lo, hi, tol) {
        if (!Array.isArray(lvBeams) || lvBeams.length === 0 || !nodeById) return true;
        var segs = [];
        for (var i = 0; i < lvBeams.length; i++) {
            var bm = lvBeams[i];
            if (!bm) continue;
            var a = nodeById[bm.n1], b = nodeById[bm.n2];
            if (!a || !b) continue;
            if (dir === 'X') {
                if (Math.abs(a.z - fixed) > tol || Math.abs(b.z - fixed) > tol) continue;
                var x1 = Math.min(a.x, b.x), x2 = Math.max(a.x, b.x);
                if (x2 > lo + tol && x1 < hi - tol) segs.push([x1, x2]);
            } else {
                if (Math.abs(a.x - fixed) > tol || Math.abs(b.x - fixed) > tol) continue;
                var z1 = Math.min(a.z, b.z), z2 = Math.max(a.z, b.z);
                if (z2 > lo + tol && z1 < hi - tol) segs.push([z1, z2]);
            }
        }
        if (segs.length === 0) return false;
        segs.sort(function (u, v) { return u[0] - v[0]; });
        var covered = lo;
        for (var si = 0; si < segs.length; si++) {
            if (segs[si][0] > covered + tol) return false;
            if (segs[si][1] > covered) covered = segs[si][1];
            if (covered >= hi - tol) return true;
        }
        return covered >= hi - tol;
    }

    // First heal any split between adjacent rectangles where NO real beam exists along their shared edge
    // (critical when a zig-zag / stepped slab crosses an unused main gridline without a beam on it,
    // so STAAD.Pro FLOOR LOAD never cuts across a single unbroken beam-enclosed panel!).
    function healBeamlessRectSplits(rects, lvBeams, nodeById, tol) {
        var t = (tol > 0) ? tol : 0.005;
        var out = (rects || []).map(function (r) {
            return { x1: r.x1, x2: r.x2, z1: r.z1, z2: r.z2, dist: r.dist };
        }).filter(function (r) {
            return (r.x2 - r.x1) > t && (r.z2 - r.z1) > t;
        });
        if (!Array.isArray(lvBeams) || lvBeams.length === 0 || !nodeById) return out;
        var changed = true;
        var guard = 0;
        while (changed && guard < 100) {
            changed = false;
            guard++;
            for (var i = 0; i < out.length; i++) {
                for (var j = i + 1; j < out.length; j++) {
                    var a = out[i], b = out[j];
                    var sameZ = Math.abs(a.z1 - b.z1) <= t && Math.abs(a.z2 - b.z2) <= t;
                    var touchX = Math.abs(a.x2 - b.x1) <= t || Math.abs(b.x2 - a.x1) <= t;
                    if (sameZ && touchX) {
                        var sharedX = Math.abs(a.x2 - b.x1) <= t ? (a.x2 + b.x1) * 0.5 : (b.x2 + a.x1) * 0.5;
                        if (!hasFullBeamOnEdge(lvBeams, nodeById, 'Z', sharedX, a.z1, a.z2, t)) {
                            a.x1 = Math.min(a.x1, b.x1);
                            a.x2 = Math.max(a.x2, b.x2);
                            out.splice(j, 1);
                            changed = true;
                            break;
                        }
                    }
                    var sameX = Math.abs(a.x1 - b.x1) <= t && Math.abs(a.x2 - b.x2) <= t;
                    var touchZ = Math.abs(a.z2 - b.z1) <= t || Math.abs(b.z2 - a.z1) <= t;
                    if (sameX && touchZ) {
                        var sharedZ = Math.abs(a.z2 - b.z1) <= t ? (a.z2 + b.z1) * 0.5 : (b.z2 + a.z1) * 0.5;
                        if (!hasFullBeamOnEdge(lvBeams, nodeById, 'X', sharedZ, a.x1, a.x2, t)) {
                            a.z1 = Math.min(a.z1, b.z1);
                            a.z2 = Math.max(a.z2, b.z2);
                            out.splice(j, 1);
                            changed = true;
                            break;
                        }
                    }
                }
                if (changed) break;
            }
        }
        return out;
    }

    // Greedily merge adjacent aligned X-Z rectangles into minimal exact non-overlapping regions.
    // Merges along Z first (forming clean column-aligned strips), then along X, so stepped/zig-zag
    // slabs split naturally at column gridlines where Z-extents change (e.g. 1-5/A-B + 5-7/A-B').
    function mergeSlabRects(rects, tol) {
        var t = (tol > 0) ? tol : 0.005;
        var out = (rects || []).map(function (r) {
            return { x1: r.x1, x2: r.x2, z1: r.z1, z2: r.z2 };
        }).filter(function (r) {
            return (r.x2 - r.x1) > t && (r.z2 - r.z1) > t;
        });
        // Pass 1: Merge along Z to completion (same x1/x2, touching z)
        var changed = true, guard = 0;
        while (changed && guard < 100) {
            changed = false; guard++;
            for (var i = 0; i < out.length; i++) {
                for (var j = i + 1; j < out.length; j++) {
                    var a = out[i], b = out[j];
                    var sameX = Math.abs(a.x1 - b.x1) <= t && Math.abs(a.x2 - b.x2) <= t;
                    var touchZ = Math.abs(a.z2 - b.z1) <= t || Math.abs(b.z2 - a.z1) <= t;
                    if (sameX && touchZ) {
                        a.z1 = Math.min(a.z1, b.z1);
                        a.z2 = Math.max(a.z2, b.z2);
                        out.splice(j, 1);
                        changed = true; break;
                    }
                }
                if (changed) break;
            }
        }
        // Pass 2: Merge along X to completion (same z1/z2, touching x)
        changed = true; guard = 0;
        while (changed && guard < 100) {
            changed = false; guard++;
            for (var ix = 0; ix < out.length; ix++) {
                for (var jx = ix + 1; jx < out.length; jx++) {
                    var ax = out[ix], bx = out[jx];
                    var sameZ = Math.abs(ax.z1 - bx.z1) <= t && Math.abs(ax.z2 - bx.z2) <= t;
                    var touchX = Math.abs(ax.x2 - bx.x1) <= t || Math.abs(bx.x2 - ax.x1) <= t;
                    if (sameZ && touchX) {
                        ax.x1 = Math.min(ax.x1, bx.x1);
                        ax.x2 = Math.max(ax.x2, bx.x2);
                        out.splice(jx, 1);
                        changed = true; break;
                    }
                }
                if (changed) break;
            }
        }
        out.sort(function (a, b) {
            if (Math.abs(a.x1 - b.x1) > t) return a.x1 - b.x1;
            return a.z1 - b.z1;
        });
        return out;
    }

    // Collect exact active slab X-Z rectangles for a level (respecting custom zig-zag shapes,
    // partial xRange/zRange, slab openings/cutouts, deleted/merged plates, AND actual beam lines)
    // split into ONEWAY vs TWO-WAY.
    function getLevelSlabDistRects(lv, distMode, model, grid, project, decG, tol, customLoadedKeys) {
        var opt = project.options || {};
        var lvPlan = (model && model.levelPlans && model.levelPlans[lv.id]) || null;
        var hasLvBayPlans = Boolean(lvPlan && Array.isArray(lvPlan.bayPlans));
        var activeBayPlans = hasLvBayPlans
            ? lvPlan.bayPlans.filter(function (bp) { return bp && bp.bay; })
            : (grid.bays || []).map(function (bay) {
                var bKey = MemberGenerator.bayKey(lv.elevation, bay.x1, bay.z1, bay.x2, bay.z2, grid.unit);
                var ovDir = (opt.baySecDirOverrides && opt.baySecDirOverrides[bKey]) || null;
                var bayOv = (opt.baySecOverrides && opt.baySecOverrides[bKey]) || null;
                var lvSecCnt = (MemberGenerator.resolveSecCountForLevel) ? MemberGenerator.resolveSecCountForLevel(lv, opt) : opt.secondaryCountPerBay;
                var secPlan = MemberGenerator.getBaySecondaryPlan(bay, opt.beamArrangement, lvSecCnt, decG, ovDir, bayOv, grid.unit);
                return { bay: bay, sec: secPlan };
            });

        var bayInfos = activeBayPlans.map(function (bp) {
            return {
                bay: bp.bay,
                dist: classifyBaySlabDist(bp.bay, bp.sec, distMode || 'auto')
            };
        });

        // Gather ALL horizontal beams (main, additional & secondary) at this level elevation
        var lvBeams = (model && Array.isArray(model.members) && model.nodeById)
            ? model.members.filter(function (m) {
                if (!m || m.kind === 'column') return false;
                var a = model.nodeById[m.n1], b = model.nodeById[m.n2];
                if (!a || !b) return false;
                return Math.abs(a.y - lv.elevation) <= tol && Math.abs(b.y - lv.elevation) <= tol;
            })
            : [];

        var owCount = 0;
        var twCount = 0;
        bayInfos.forEach(function (bi) {
            if (bi.dist === 'ONEWAY') owCount++;
            else twCount++;
        });

        var rawItems = [];

        // If this level has actual horizontal slab plates in model.plates, use their exact extents
        // (captures partial-bay openings, deleted plates, and zig-zag/stepped boundaries exactly).
        var lvPlates = [];
        if (model && Array.isArray(model.plates) && model.nodeById) {
            for (var pi = 0; pi < model.plates.length; pi++) {
                var pl = model.plates[pi];
                if (!pl || !Array.isArray(pl.nodes) || pl.nodes.length < 3) continue;
                var pts = pl.nodes.map(function (nid) { return model.nodeById[nid]; });
                if (pts.some(function (p) { return !p; })) continue;
                var ys = pts.map(function (p) { return p.y; });
                var yMinP = Math.min.apply(null, ys), yMaxP = Math.max.apply(null, ys);
                if (yMaxP - yMinP > tol) continue;
                var yMidP = (yMinP + yMaxP) * 0.5;
                // Include ALL horizontal slab plates at this level's elevation — INCLUDING custom 4-node
                // slabs (_CUSTOMSLAB) used to fill stepped/zig-zag bays — unless a plate already has its
                // own explicit custom GY area load assigned in dead/live items.
                var sameElev = Math.abs(yMidP - lv.elevation) <= tol;
                if (pl.levelId !== lv.id && (pl.levelId === 'raised_zone' || !sameElev)) continue;
                if (pl.customSlabId && customLoadedKeys && pl.geomKey && customLoadedKeys[pl.geomKey]) continue;
                var xs = pts.map(function (p) { return p.x; });
                var zs = pts.map(function (p) { return p.z; });
                lvPlates.push({
                    x1: Math.min.apply(null, xs),
                    x2: Math.max.apply(null, xs),
                    z1: Math.min.apply(null, zs),
                    z2: Math.max.apply(null, zs),
                    isCustom: Boolean(pl.customSlabId)
                });
            }
        }

        if (lvPlates.length > 0) {
            lvPlates.forEach(function (pr) {
                var cx = (pr.x1 + pr.x2) * 0.5;
                var cz = (pr.z1 + pr.z2) * 0.5;
                var hit = null;
                for (var bi = 0; bi < bayInfos.length; bi++) {
                    var b = bayInfos[bi].bay;
                    if (cx >= b.x1 - tol && cx <= b.x2 + tol && cz >= b.z1 - tol && cz <= b.z2 + tol) {
                        hit = bayInfos[bi];
                        break;
                    }
                }
                var plateDist;
                if (hit) {
                    plateDist = hit.dist;
                } else if (distMode === 'oneway') {
                    plateDist = 'ONEWAY';
                } else if (distMode === 'twoway') {
                    plateDist = 'FLOAD';
                } else {
                    // For _CUSTOMSLAB / extra coplanar plates outside activeBayPlans, classify by true L/W ratio
                    var pdx = Math.abs(pr.x2 - pr.x1), pdz = Math.abs(pr.z2 - pr.z1);
                    var pMin = Math.min(pdx, pdz), pMax = Math.max(pdx, pdz);
                    plateDist = (pMin > 1e-6 && pMax / pMin > 2.0) ? 'ONEWAY' : 'FLOAD';
                }
                rawItems.push({
                    x1: pr.x1, x2: pr.x2, z1: pr.z1, z2: pr.z2,
                    dist: plateDist
                });
            });
        } else {
            bayInfos.forEach(function (bi) {
                var b = bi.bay;
                rawItems.push({ x1: b.x1, x2: b.x2, z1: b.z1, z2: b.z2, dist: bi.dist });
            });
        }

        // CRITICAL: First heal any split where NO real beam exists on the shared edge!
        // Guarantees every merged FLOOR LOAD / ONEWAY rectangle covers complete closed beam loops in STAAD.Pro.
        var healedItems = healBeamlessRectSplits(rawItems, lvBeams, model ? model.nodeById : null, tol);
        var onewayRaw = [];
        var twowayRaw = [];
        healedItems.forEach(function (it) {
            if (it.dist === 'ONEWAY') onewayRaw.push(it);
            else twowayRaw.push(it);
        });

        var owMerged = mergeSlabRects(onewayRaw, tol);
        var twMerged = mergeSlabRects(twowayRaw, tol);
        var allMerged = owMerged.concat(twMerged);
        var bbox = null;
        if (allMerged.length > 0) {
            bbox = { x1: Infinity, x2: -Infinity, z1: Infinity, z2: -Infinity };
            allMerged.forEach(function (r) {
                if (r.x1 < bbox.x1) bbox.x1 = r.x1;
                if (r.x2 > bbox.x2) bbox.x2 = r.x2;
                if (r.z1 < bbox.z1) bbox.z1 = r.z1;
                if (r.z2 > bbox.z2) bbox.z2 = r.z2;
            });
        }
        return {
            onewayRects: owMerged,
            twowayRects: twMerged,
            bayCount: bayInfos.length,
            onewayBayCount: owCount,
            twowayBayCount: twCount,
            bbox: bbox
        };
    }

    // Convert selected horizontal slab plates into STAAD FLOOR LOAD (two-way, L/W <= 2.0)
    // or ONEWAY LOAD (one-way, L/W > 2.0) so load transfers to the surrounding beams.
    // Contiguous rectangular selections at the same elevation are merged so L/W reflects the full panel.
    LoadingGenerator.buildSelectedSlabFloorLines = function (plateObjs, nodeById, signedValStr, label, opts) {
        var o = opts || {};
        var isMM = Boolean(o.isMM);
        var yPad = isMM ? 10 : 0.01;
        var xzPad = isMM ? 100 : 0.1; // 100 mm margin on X & Z ranges so STAAD captures all edge beams reliably
        var tol = isMM ? 5.0 : 0.005;
        var decL = (o.decL !== undefined) ? o.decL : (isMM ? 1 : 3);
        var fmt = o.fmtNum || function (n, d) {
            var p = Math.pow(10, d === undefined ? 3 : d);
            return String(Math.round(Number(n) * p) / p);
        };
        var floorLines = [];
        var oneWayLines = [];
        var fallbackPlates = [];
        var usedOneWay = false;
        var usedTwoWay = false;

        var byElev = [];
        (plateObjs || []).forEach(function (pl) {
            if (!pl || !Array.isArray(pl.nodes) || pl.nodes.length < 3) return;
            var pts = pl.nodes.map(function (nid) { return nodeById[nid]; });
            if (pts.some(function (pt) { return !pt; })) return;
            var ys = pts.map(function (pt) { return pt.y; });
            var yMin = Math.min.apply(null, ys), yMax = Math.max.apply(null, ys);
            if (yMax - yMin > tol) {
                fallbackPlates.push(pl); // vertical/sloped plate -> ELEMENT LOAD
                return;
            }
            var xs = pts.map(function (pt) { return pt.x; });
            var zs = pts.map(function (pt) { return pt.z; });
            var pInfo = {
                pl: pl,
                y: (yMin + yMax) * 0.5,
                x1: Math.min.apply(null, xs), x2: Math.max.apply(null, xs),
                z1: Math.min.apply(null, zs), z2: Math.max.apply(null, zs),
                area: Math.abs(pl.area || 0) || ((Math.max.apply(null, xs) - Math.min.apply(null, xs)) * (Math.max.apply(null, zs) - Math.min.apply(null, zs)))
            };
            var grp = byElev.find(function (g) { return Math.abs(g.y - pInfo.y) <= tol; });
            if (grp) grp.items.push(pInfo);
            else byElev.push({ y: pInfo.y, items: [pInfo] });
        });

        function emitRect(x1, x2, z1, z2, y, note) {
            var dx = Math.abs(x2 - x1), dz = Math.abs(z2 - z1);
            var lx = Math.min(dx, dz), ly = Math.max(dx, dz);
            if (lx <= 1e-6) return;
            var ratio = ly / lx;
            var isOne = (ratio > 2.0);
            var line = 'YRANGE ' + fmt(y - yPad, decL) + ' ' + fmt(y + yPad, decL) +
                ' ' + (isOne ? 'ONE' : 'FLOAD') + ' ' + signedValStr +
                ' XRANGE ' + fmt(x1 - xzPad, decL) + ' ' + fmt(x2 + xzPad, decL) +
                ' ZRANGE ' + fmt(z1 - xzPad, decL) + ' ' + fmt(z2 + xzPad, decL) + ' GY';
            var comment = '* ' + label + (note ? (' ' + note) : '') + ' (' + (isOne ? 'ONE-WAY' : 'TWO-WAY') + ', L/W=' + ratio.toFixed(2) + ')';
            if (isOne) {
                oneWayLines.push(comment);
                oneWayLines.push(line);
                usedOneWay = true;
            } else {
                floorLines.push(comment);
                floorLines.push(line);
                usedTwoWay = true;
            }
        }

        byElev.forEach(function (grp) {
            var minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, sumArea = 0;
            grp.items.forEach(function (it) {
                if (it.x1 < minX) minX = it.x1; if (it.x2 > maxX) maxX = it.x2;
                if (it.z1 < minZ) minZ = it.z1; if (it.z2 > maxZ) maxZ = it.z2;
                sumArea += it.area;
            });
            var bboxArea = (maxX - minX) * (maxZ - minZ);
            var isContiguousRect = (grp.items.length === 1) || (bboxArea > 0 && Math.abs(sumArea - bboxArea) <= 0.02 * Math.max(1e-6, bboxArea));
            if (isContiguousRect) {
                emitRect(minX, maxX, minZ, maxZ, grp.y, grp.items.length > 1 ? ('[' + grp.items.length + ' plates]') : '');
            } else {
                var mergedSel = mergeSlabRects(grp.items, tol);
                mergedSel.forEach(function (mr, idx) {
                    emitRect(mr.x1, mr.x2, mr.z1, mr.z2, grp.y, mergedSel.length > 1 ? ('[Zone ' + (idx + 1) + ']') : '');
                });
            }
        });

        var kindSummary = (usedOneWay && usedTwoWay) ? 'ONE/FLOAD' : (usedOneWay ? 'ONEWAY' : 'FLOAD');
        return { floorLines: floorLines, oneWayLines: oneWayLines, fallbackPlates: fallbackPlates, kindSummary: kindSummary };
    };

    // Collect ALL valid floor/slab targets for Special Area Zones:
    // 1) Active structural levels with slabs
    // 2) Raised / partial level framing zones (options.raisedZones)
    // 3) Custom 4-node slabs (options.customPlates)
    LoadingGenerator.getZoneTargets = function (project, grid, model) {
        var targets = [];
        var lu = (project && project.lengthUnit) || 'METER';
        var isMM = (lu === 'MILLIMETER');
        var toM = isMM ? 0.001 : 1.0;
        var mToU = isMM ? 1000.0 : 1.0;
        var uShort = isMM ? 'mm' : 'm';
        var dec = isMM ? 0 : 2;

        // 1. Standard active structural levels with slabs
        var lvSrc = (grid && Array.isArray(grid.activeLevels))
            ? grid.activeLevels
            : ((project && Array.isArray(project.levels)) ? project.levels.filter(function (l) {
                return l && l.enabled && l.elevation !== null && l.elevation !== '' && isFinite(Number(l.elevation));
            }) : []);
        lvSrc.forEach(function (l) {
            if (!l || !l.hasSlab) return;
            if (l.category === 'plinth' || l.category === 'founding' || l.category === 'tie_below' || l.category === 'tie_above') return;
            targets.push({
                id: l.id,
                group: 'Structural Levels',
                name: l.name,
                label: l.name + ' (' + Number(l.elevation).toFixed(dec) + ' ' + uShort + ')',
                elevation: Number(l.elevation),
                boundsM: null
            });
        });

        var opt = (project && project.options) || {};
        function plateBoundsM(matchFn) {
            if (!model || !Array.isArray(model.plates) || !model.nodeById) return null;
            var x1 = Infinity, x2 = -Infinity, z1 = Infinity, z2 = -Infinity;
            var found = false;
            model.plates.forEach(function (pl) {
                if (!pl || !matchFn(pl)) return;
                (pl.nodes || []).forEach(function (nid) {
                    var n = model.nodeById[nid];
                    if (!n) return;
                    var xm = n.x * toM, zm = n.z * toM;
                    if (xm < x1) x1 = xm; if (xm > x2) x2 = xm;
                    if (zm < z1) z1 = zm; if (zm > z2) z2 = zm;
                    found = true;
                });
            });
            return found ? { x1: roundN(x1, 4), x2: roundN(x2, 4), z1: roundN(z1, 4), z2: roundN(z2, 4) } : null;
        }

        // 2. Raised / partial level framing zones (additional floors/slabs between columns)
        (opt.raisedZones || []).forEach(function (rz, idx) {
            if (!rz || rz.elevation === null || rz.elevation === '' || !isFinite(Number(rz.elevation))) return;
            var rzElev = Number(rz.elevation);
            var rzName = (rz.name && String(rz.name).trim()) ? String(rz.name).trim() : ('Raised Zone ' + (idx + 1));
            var bounds = plateBoundsM(function (pl) {
                return pl.levelId === 'raised_zone' && pl.bayId === rzName;
            });
            targets.push({
                id: 'rz:' + (rz.id || idx),
                group: 'Additional / Raised Zones',
                name: rzName,
                label: rzName + ' (Raised @ ' + rzElev.toFixed(dec) + ' ' + uShort + ')',
                elevation: rzElev,
                boundsM: bounds
            });
        });

        // 3. Custom 4-node slabs (added via Pick 4 Nodes or Copy / Paste to Level)
        (opt.customPlates || []).forEach(function (cp, idx) {
            if (!cp || !Array.isArray(cp.nodesM) || cp.nodesM.length !== 4) return;
            var pts = cp.nodesM;
            var valid = pts.every(function (pt) { return pt && isFinite(Number(pt.x)) && isFinite(Number(pt.y)) && isFinite(Number(pt.z)); });
            if (!valid) return;
            var ys = pts.map(function (pt) { return Number(pt.y); });
            if (Math.max.apply(null, ys) - Math.min.apply(null, ys) > 0.05) return; // skip vertical/sloped quads
            var avgYm = (ys[0] + ys[1] + ys[2] + ys[3]) * 0.25;
            var xs = pts.map(function (pt) { return Number(pt.x); });
            var zs = pts.map(function (pt) { return Number(pt.z); });
            var cName = (cp.label && String(cp.label).trim()) ? String(cp.label).trim() : ('Custom Slab ' + (idx + 1));
            var cElevU = avgYm * mToU;
            targets.push({
                id: 'cp:' + (cp.id || idx),
                group: 'Custom 4-Node Slabs',
                name: cName,
                label: cName + ' (Custom @ ' + cElevU.toFixed(dec) + ' ' + uShort + ')',
                elevation: cElevU,
                boundsM: {
                    x1: roundN(Math.min.apply(null, xs), 4),
                    x2: roundN(Math.max.apply(null, xs), 4),
                    z1: roundN(Math.min.apply(null, zs), 4),
                    z2: roundN(Math.max.apply(null, zs), 4)
                }
            });
        });

        return targets;
    };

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
        var xzPad = isMM ? 100 : 0.1; // 100 mm margin on X & Z ranges so STAAD captures all edge beams reliably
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
        // Collect ALL roof levels so roof-specific loads (Parapet, Roof DL, Roof LL) apply to every roof slab!
        var roofLevels = beamLevels.filter(function (l) { return l.category === 'roof'; });
        if (roofLevels.length === 0 && beamLevels.length > 0) roofLevels = [beamLevels[beamLevels.length - 1]];
        var roofLv = roofLevels.length > 0 ? roofLevels[roofLevels.length - 1] : null;
        var roofLevelIds = Object.create(null);
        roofLevels.forEach(function (rl) { roofLevelIds[rl.id] = true; });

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
                if (roofLevelIds[lv.id]) continue; // All Roof levels get Parapet Wall instead of full-height Brickwork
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

        // Helper: find the lowest higher beam/slab level that directly abuts/overlaps a lower-roof periphery beam
        // (i.e. a face where the lower roof touches the main building rising above it).
        function findBuildingLevelAboveBeam(rLv, bm) {
            var a = model.nodeById[bm.n1], b = model.nodeById[bm.n2];
            if (!a || !b) return null;
            var isX = Math.abs(a.z - b.z) <= tol && Math.abs(a.x - b.x) > tol;
            var isZ = Math.abs(a.x - b.x) <= tol && Math.abs(a.z - b.z) > tol;
            if (!isX && !isZ) return null;
            var fixed = isX ? (a.z + b.z) * 0.5 : (a.x + b.x) * 0.5;
            var lo = isX ? Math.min(a.x, b.x) : Math.min(a.z, b.z);
            var hi = isX ? Math.max(a.x, b.x) : Math.max(a.z, b.z);
            var bmLen = hi - lo;
            if (bmLen <= tol) return null;

            for (var hiIdx = 0; hiIdx < beamLevels.length; hiIdx++) {
                var candLv = beamLevels[hiIdx];
                if (candLv.elevation <= rLv.elevation + tol) continue;
                var candBeams = getBeamsAtElev(candLv.elevation);
                var overlapsBeam = false;
                for (var cbi = 0; cbi < candBeams.length; cbi++) {
                    var cb = candBeams[cbi];
                    var ca = model.nodeById[cb.n1], cbn = model.nodeById[cb.n2];
                    if (!ca || !cbn) continue;
                    var cbIsX = Math.abs(ca.z - cbn.z) <= tol && Math.abs(ca.x - cbn.x) > tol;
                    var cbIsZ = Math.abs(ca.x - cbn.x) <= tol && Math.abs(ca.z - cbn.z) > tol;
                    if (isX !== cbIsX || isZ !== cbIsZ) continue;
                    var cbFixed = isX ? (ca.z + cbn.z) * 0.5 : (ca.x + cbn.x) * 0.5;
                    if (Math.abs(cbFixed - fixed) > tol) continue;
                    var cbLo = isX ? Math.min(ca.x, cbn.x) : Math.min(ca.z, cbn.z);
                    var cbHi = isX ? Math.max(ca.x, cbn.x) : Math.max(ca.z, cbn.z);
                    var ov = Math.min(hi, cbHi) - Math.max(lo, cbLo);
                    if (ov > tol) { overlapsBeam = true; break; }
                }
                if (overlapsBeam) return candLv;

                // Also check if a horizontal slab plate at candLv directly sits over this beam's midpoint
                var mx = (a.x + b.x) * 0.5, mz = (a.z + b.z) * 0.5;
                var coversByPlate = (model.plates || []).some(function (pl) {
                    if (!pl || !Array.isArray(pl.nodes) || pl.nodes.length < 3) return false;
                    var pts = pl.nodes.map(function (nid) { return model.nodeById[nid]; });
                    if (pts.some(function (p) { return !p; })) return false;
                    var ys = pts.map(function (p) { return p.y; });
                    if (Math.max.apply(null, ys) - Math.min.apply(null, ys) > tol) return false;
                    var py = (Math.min.apply(null, ys) + Math.max.apply(null, ys)) * 0.5;
                    if (Math.abs(py - candLv.elevation) > tol) return false;
                    var xs = pts.map(function (p) { return p.x; });
                    var zs = pts.map(function (p) { return p.z; });
                    return mx >= Math.min.apply(null, xs) - tol && mx <= Math.max.apply(null, xs) + tol &&
                           mz >= Math.min.apply(null, zs) - tol && mz <= Math.max.apply(null, zs) + tol;
                });
                if (coversByPlate) return candLv;
            }
            return null;
        }

        // 2. Parapet Wall UDL (+ optional eccentric UMOM) on exposed Roof periphery beams.
        //    For lower roof slabs abutting a taller part of the building, skip Parapet/UMOM on the face
        //    touching the building and apply full-height Brickwork UDL for the clear height above instead.
        if (runDead && roofLevels.length > 0 && ((dc.applyParapet !== false && r.parapet.udl > 0) || (dc.applyBrickwork !== false && r.brickWall.intensity > 0))) {
            var allParaIds = [];
            var allParaNames = [];
            var momIncludedAny = false;
            var pUdlAct = r.parapet.udl * lineFactor;
            var momIncluded = Boolean(dc.includeParapetMoment !== false && r.parapet.moment > 0);
            var maxRoofElev = Math.max.apply(null, roofLevels.map(function (rl) { return rl.elevation; }));

            roofLevels.forEach(function (rLv) {
                var rBeams = getBeamsAtElev(rLv.elevation);
                var rPeriph = LoadingGenerator.detectPeripheryBeams(rBeams, model.nodeById, tol);
                if (rPeriph.length === 0) return;

                var isLowerRoof = rLv.elevation < maxRoofElev - tol;
                var exposedPeriph = [];
                var touchingByAboveId = Object.create(null);

                rPeriph.forEach(function (p) {
                    if (isLowerRoof) {
                        var aboveLvMatch = findBuildingLevelAboveBeam(rLv, p.mem);
                        if (aboveLvMatch) {
                            if (!touchingByAboveId[aboveLvMatch.id]) {
                                touchingByAboveId[aboveLvMatch.id] = { lv: aboveLvMatch, ids: [] };
                            }
                            touchingByAboveId[aboveLvMatch.id].ids.push(p.mem.id);
                            return; // Touching the building -> Brickwork instead of Parapet/UMOM!
                        }
                    }
                    exposedPeriph.push(p);
                });

                // Apply Brickwork UDL on lower-roof beams touching the taller building above
                if (dc.applyBrickwork !== false && r.brickWall.intensity > 0) {
                    Object.keys(touchingByAboveId).forEach(function (abId) {
                        var grp = touchingByAboveId[abId];
                        var abLv = grp.lv;
                        var bIds = grp.ids;
                        var storyHM = (abLv.elevation - rLv.elevation) * toM;
                        var abBeams = getBeamsAtElev(abLv.elevation);
                        var maxDepthMm = 0;
                        abBeams.forEach(function (m) {
                            if (Number(m.depthMm) > maxDepthMm) maxDepthMm = Number(m.depthMm);
                        });
                        var dAboveM = maxDepthMm / 1000;
                        var hClearM = (manualHw !== null) ? manualHw : Math.max(0, storyHM - dAboveM);
                        if (!(hClearM > 0)) return;
                        var udlKnM = r.brickWall.intensity * hClearM * (1 - openPct / 100);
                        var udlAct = udlKnM * lineFactor;
                        memberLoadLines.push('* Brickwork UDL - ' + rLv.name + ' (face touching ' + abLv.name + ', H_clear = ' + hClearM.toFixed(3) + ' m' + (manualHw !== null ? ' manual' : (' = ' + storyHM.toFixed(3) + ' - ' + dAboveM.toFixed(3))) + (openPct > 0 ? (', -' + openPct + '% open') : '') + ')');
                        PropertyGenerator.wrapStaadList('', PropertyGenerator.compressRanges(bIds), 'UNI GY -' + fmtNum(udlAct), 72)
                            .forEach(function (wl) { memberLoadLines.push(wl); });
                        summaryRows.push({
                            level: rLv.name + ' → ' + abLv.name,
                            type: 'Brickwork UDL (Touching Roof Face)',
                            count: bIds.length,
                            beamIds: bIds.slice(),
                            hClearM: hClearM,
                            udlKnM: udlKnM,
                            udlActive: udlAct
                        });
                    });
                }

                // Apply Parapet UDL (+ optional eccentric UMOM) ONLY on exposed outer periphery beams
                if (dc.applyParapet !== false && r.parapet.udl > 0 && exposedPeriph.length > 0) {
                    var pIds = exposedPeriph.map(function (p) { return p.mem.id; });
                    allParaIds = allParaIds.concat(pIds);
                    allParaNames.push(rLv.name);
                    memberLoadLines.push('* Parapet Wall UDL - ' + rLv.name + ' Periphery Beams (' + r.parapet.materialLabel + ')');
                    PropertyGenerator.wrapStaadList('', PropertyGenerator.compressRanges(pIds), 'UNI GY -' + fmtNum(pUdlAct), 72)
                        .forEach(function (wl) { memberLoadLines.push(wl); });

                    if (momIncluded) {
                        momIncludedAny = true;
                        var momAct = r.parapet.moment * momFactor;
                        var edgeGroups = { MIN_Z: [], MAX_Z: [], MIN_X: [], MAX_X: [] };
                        exposedPeriph.forEach(function (p) { if (edgeGroups[p.side]) edgeGroups[p.side].push(p.mem.id); });
                        var momSpecs = [
                            { side: 'MIN_Z', cmd: 'UMOM GX -' + fmtNum(momAct), note: '-Z edge' },
                            { side: 'MAX_Z', cmd: 'UMOM GX ' + fmtNum(momAct), note: '+Z edge' },
                            { side: 'MIN_X', cmd: 'UMOM GZ ' + fmtNum(momAct), note: '-X edge' },
                            { side: 'MAX_X', cmd: 'UMOM GZ -' + fmtNum(momAct), note: '+X edge' }
                        ];
                        memberLoadLines.push('* Parapet Eccentric Moment - ' + rLv.name + ' (p = ' + numVal(dc.roofProjection).toFixed(3) + ' m)');
                        momSpecs.forEach(function (ms) {
                            if (edgeGroups[ms.side].length === 0) return;
                            PropertyGenerator.wrapStaadList('', PropertyGenerator.compressRanges(edgeGroups[ms.side]), ms.cmd, 72)
                                .forEach(function (wl) { memberLoadLines.push(wl); });
                        });
                    }
                }
            });
            if (allParaIds.length > 0) {
                parapetSummary = {
                    level: allParaNames.join(' + '),
                    count: allParaIds.length,
                    beamIds: allParaIds.slice(),
                    udlKnM: r.parapet.udl,
                    udlActive: pUdlAct,
                    momentKnMm: r.parapet.moment,
                    momentIncluded: momIncludedAny
                };
            }
        }

        // Collect geomKeys of custom plates that already carry an explicit GY custom load in dead/live items
        // so we don't double-load them during level-wide FLOOR LOAD emission.
        function collectCustomLoadedPlateKeys(items) {
            var set = Object.create(null);
            (Array.isArray(items) ? items : []).forEach(function (it) {
                if (!it || it.targetType !== 'plate') return;
                if (String(it.direction || 'GY').toUpperCase() !== 'GY') return;
                if (!(numVal(it.valueKn) > 0)) return;
                (it.geomKeys || []).forEach(function (gk) { if (gk) set[gk] = true; });
            });
            return set;
        }
        var deadCustomPlateKeys = collectCustomLoadedPlateKeys(deadObj.items);

        // 3. Floor Slab & Roof Slab as STAAD FLOOR LOAD (exact slab X/Z extent rectangles — safe for L-shaped, stepped, zig-zag & cutout slabs)
        if (runDead && dc.applyFloorLoad !== false && grid && grid.bays && grid.bays.length > 0) {
            var decG = isMM ? 1 : 4;
            var slabTolD = isMM ? 5.0 : 0.005;
            levels.forEach(function (lv) {
                if (!lv.hasSlab || lv.category === 'plinth') return;
                var isRoof = (lv.category === 'roof') || Boolean(roofLevelIds[lv.id]);
                var loadKnM2 = isRoof
                    ? (useSuperimposed ? r.roof.superimposed : r.roof.total)
                    : (useSuperimposed ? r.floor.superimposed : r.floor.total);
                if (!(loadKnM2 > 0)) return;

                var floadAct = loadKnM2 * areaFactor;
                var y1 = fmtNum(lv.elevation - yPad, decL);
                var y2 = fmtNum(lv.elevation + yPad, decL);

                var distRes = getLevelSlabDistRects(lv, dc.floorDistMode || 'auto', model, grid, project, decG, slabTolD, deadCustomPlateKeys);
                var owRects = distRes.onewayRects;
                var twRects = distRes.twowayRects;
                if (owRects.length === 0 && twRects.length === 0) return;

                var allOne = (owRects.length > 0 && twRects.length === 0);
                var allTwo = (twRects.length > 0 && owRects.length === 0);
                var basisLbl = useSuperimposed ? 'Superimposed Only' : 'Total Slab';

                if (owRects.length > 0) {
                    oneWayLoadLines.push('* ' + lv.name + ' (' + basisLbl + ', ONE-WAY' + (owRects.length > 1 ? (', ' + owRects.length + ' zones') : '') + ')');
                    owRects.forEach(function (b) {
                        oneWayLoadLines.push('YRANGE ' + y1 + ' ' + y2 + ' ONE -' + fmtNum(floadAct) +
                            ' XRANGE ' + fmtNum(b.x1 - xzPad, decL) + ' ' + fmtNum(b.x2 + xzPad, decL) +
                            ' ZRANGE ' + fmtNum(b.z1 - xzPad, decL) + ' ' + fmtNum(b.z2 + xzPad, decL) + ' GY');
                    });
                }
                if (twRects.length > 0) {
                    floorLoadLines.push('* ' + lv.name + ' (' + basisLbl + ', TWO-WAY' + (twRects.length > 1 ? (', ' + twRects.length + ' zones') : '') + ')');
                    twRects.forEach(function (b) {
                        floorLoadLines.push('YRANGE ' + y1 + ' ' + y2 + ' FLOAD -' + fmtNum(floadAct) +
                            ' XRANGE ' + fmtNum(b.x1 - xzPad, decL) + ' ' + fmtNum(b.x2 + xzPad, decL) +
                            ' ZRANGE ' + fmtNum(b.z1 - xzPad, decL) + ' ' + fmtNum(b.z2 + xzPad, decL) + ' GY');
                    });
                }

                floorRows.push({
                    level: lv.name,
                    basis: basisLbl,
                    dist: allOne ? ('ONEWAY' + (owRects.length > 1 ? (' (' + owRects.length + ' zones)') : ''))
                        : (allTwo ? ('TWO-WAY' + (twRects.length > 1 ? (' (' + twRects.length + ' zones)') : ''))
                            : (distRes.onewayBayCount + ' ONE / ' + distRes.twowayBayCount + ' TWO')),
                    loadKnM2: loadKnM2,
                    loadActive: floadAct
                });
            });
        }

        // Collect ALL valid floor/slab targets (structural levels + raised zones + custom 4-node slabs)
        var zoneTargets = LoadingGenerator.getZoneTargets(project, grid, model);

        // 3b. Dead Load Special Area Zones (extra X-Z dead load regions)
        var deadZoneRows = [];
        if (runDead && dc.applyZonesDead !== false && Array.isArray(dc.zones) && dc.zones.length > 0) {
            var dZoneMode = dc.zoneDistMode || 'same';
            dc.zones.forEach(function (zn) {
                if (!zn) return;
                var zLv = zoneTargets.find(function (l) { return l.id === zn.levelId; });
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
                    ' XRANGE ' + fmtNum(zx1 * lFactor - xzPad, decL) + ' ' + fmtNum(zx2 * lFactor + xzPad, decL) +
                    ' ZRANGE ' + fmtNum(zz1 * lFactor - xzPad, decL) + ' ' + fmtNum(zz2 * lFactor + xzPad, decL) + ' GY';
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
        var plateObjByGeomKey = Object.create(null);
        (model.plates || []).forEach(function (pl) {
            if (pl.geomKey) {
                plateByGeomKey[pl.geomKey] = pl.id;
                plateObjByGeomKey[pl.geomKey] = pl;
            }
        });

        var nodeByCoordKey = Object.create(null);
        (model.nodes || []).forEach(function (nd) {
            var ck = Geometry.coordKey(nd.x * toM, nd.y * toM, nd.z * toM, 4);
            nodeByCoordKey[ck] = nd.id;
        });

        function buildCustomItemsLines(items) {
            var mLines = [];
            var eLines = [];
            var fLines = [];
            var oLines = [];
            var jLines = [];
            var dispRows = [];
            (Array.isArray(items) ? items : []).forEach(function (it) {
                if (!it) return;
                if (it.targetType === 'node') {
                    var nIds = [];
                    (it.nodeKeys || []).forEach(function (ck) { if (nodeByCoordKey[ck]) nIds.push(nodeByCoordKey[ck]); });
                    if (nIds.length === 0) return;
                    var parts = [];
                    var fx = numVal(it.fxKn), fy = numVal(it.fyKn), fz = numVal(it.fzKn);
                    var mx = numVal(it.mxKnm), my = numVal(it.myKnm), mz = numVal(it.mzKnm);
                    if (Math.abs(fx) > 1e-6) parts.push('FX ' + fmtNum(fx * fFactor));
                    if (Math.abs(fy) > 1e-6) parts.push('FY ' + fmtNum(fy * fFactor));
                    if (Math.abs(fz) > 1e-6) parts.push('FZ ' + fmtNum(fz * fFactor));
                    if (Math.abs(mx) > 1e-6) parts.push('MX ' + fmtNum(mx * momFactor));
                    if (Math.abs(my) > 1e-6) parts.push('MY ' + fmtNum(my * momFactor));
                    if (Math.abs(mz) > 1e-6) parts.push('MZ ' + fmtNum(mz * momFactor));
                    if (parts.length === 0) return;
                    var nLbl = String(it.label || 'Nodal Load').trim();
                    jLines.push('* ' + nLbl + ' (' + nIds.length + ' node(s))');
                    PropertyGenerator.wrapStaadList('', PropertyGenerator.compressRanges(nIds), parts.join(' '), 72)
                        .forEach(function (wl) { jLines.push(wl); });
                    dispRows.push({
                        id: it.id, targetType: 'node', label: nLbl, kind: 'JOINT', count: nIds.length,
                        dir: parts.join(' '), sign: 1, valueKn: Math.max(Math.abs(fx), Math.abs(fy), Math.abs(fz), Math.abs(mx), Math.abs(my), Math.abs(mz)), distM: null,
                        fxKn: fx, fyKn: fy, fzKn: fz, mxKnm: mx, myKnm: my, mzKnm: mz
                    });
                    return;
                }
                if (!Array.isArray(it.geomKeys) || it.geomKeys.length === 0) return;
                var valSi = numVal(it.valueKn);
                if (!(valSi > 0)) return;
                var sign = (it.sign === 1) ? 1 : -1;
                var signStr = sign < 0 ? '-' : '';
                var dir = String(it.direction || 'GY').toUpperCase();
                var lbl = String(it.label || it.kind || 'Custom Load').trim();

                if (it.targetType === 'plate') {
                    var pObjs = [];
                    it.geomKeys.forEach(function (k) { if (plateObjByGeomKey[k]) pObjs.push(plateObjByGeomKey[k]); });
                    if (pObjs.length === 0) return;
                    var pAct = valSi * areaFactor;
                    // For vertical floor loads (GY) on horizontal plates, apply as FLOOR LOAD / ONEWAY LOAD (auto L/W)
                    // so STAAD distributes loads onto the surrounding beams instead of plate ELEMENT LOAD!
                    if (dir === 'GY') {
                        var flRes = LoadingGenerator.buildSelectedSlabFloorLines(
                            pObjs, model.nodeById, signStr + fmtNum(pAct), lbl,
                            { isMM: isMM, decL: decL, fmtNum: fmtNum }
                        );
                        flRes.floorLines.forEach(function (l) { fLines.push(l); });
                        flRes.oneWayLines.forEach(function (l) { oLines.push(l); });
                        if (flRes.fallbackPlates.length > 0) {
                            var fbIds = flRes.fallbackPlates.map(function (pl) { return pl.id; });
                            eLines.push('* ' + lbl + ' (' + fbIds.length + ' non-horizontal plate(s))');
                            PropertyGenerator.wrapStaadList('', PropertyGenerator.compressRanges(fbIds), 'PR GY ' + signStr + fmtNum(pAct), 72)
                                .forEach(function (wl) { eLines.push(wl); });
                        }
                        dispRows.push({
                            id: it.id, targetType: 'plate', label: lbl, kind: flRes.kindSummary, count: pObjs.length,
                            dir: 'GY', sign: sign, valueKn: valSi, distM: null
                        });
                    } else {
                        var pIds = pObjs.map(function (pl) { return pl.id; });
                        var pDirStr = (dir === 'LOCAL') ? '' : (dir + ' ');
                        eLines.push('* ' + lbl + ' (' + pIds.length + ' slab plate(s))');
                        var pToks = PropertyGenerator.compressRanges(pIds);
                        PropertyGenerator.wrapStaadList('', pToks, 'PR ' + pDirStr + signStr + fmtNum(pAct), 72)
                            .forEach(function (wl) { eLines.push(wl); });
                        dispRows.push({
                            id: it.id, targetType: 'plate', label: lbl, kind: 'PR', count: pIds.length,
                            dir: dir === 'LOCAL' ? 'Local Z' : dir, sign: sign, valueKn: valSi, distM: null
                        });
                    }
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
            return { memberLines: mLines, elementLines: eLines, floorLines: fLines, oneWayLines: oLines, jointLines: jLines, rows: dispRows };
        }

        var deadCustom = buildCustomItemsLines(deadObj.items);
        if (deadCustom.memberLines.length > 0) {
            deadCustom.memberLines.forEach(function (l) { memberLoadLines.push(l); });
        }
        if (deadCustom.floorLines.length > 0) {
            deadCustom.floorLines.forEach(function (l) { floorLoadLines.push(l); });
        }
        if (deadCustom.oneWayLines.length > 0) {
            deadCustom.oneWayLines.forEach(function (l) { oneWayLoadLines.push(l); });
        }
        var deadElemLoadLines = deadCustom.elementLines;
        var deadJointLoadLines = deadCustom.jointLines || [];

        var lines = [];
        var deadEnabled = Boolean((dc.applyToStaad !== false) && (dc.includeSelfWeight || deadJointLoadLines.length > 0 || memberLoadLines.length > 0 || floorLoadLines.length > 0 || oneWayLoadLines.length > 0 || deadElemLoadLines.length > 0));
        if (deadEnabled) {
            lines.push('LOAD 1 LOADTYPE Dead  TITLE DEAD LOAD');
            if (dc.includeSelfWeight) {
                lines.push('SELFWEIGHT Y -1');
            }
            if (deadJointLoadLines.length > 0) {
                lines.push('JOINT LOAD');
                deadJointLoadLines.forEach(function (l) { lines.push(l); });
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

        var liveCustomPlateKeys = collectCustomLoadedPlateKeys(liveObj.items);
        if (lc.applyToStaad !== false && grid && grid.bays && grid.bays.length > 0) {
            var decGL = isMM ? 1 : 4;
            var slabTolL = isMM ? 5.0 : 0.005;
            var toMetersL = isMM ? 0.001 : 1;
            var useFloorL = (lc.applyFloorLive !== false);
            var useRoofL = (lc.applyRoofLive !== false);
            var useZonesL = (lc.applyZonesLive !== false);

            levels.forEach(function (lv) {
                if (!lv.hasSlab || lv.category === 'plinth') return;
                var isRoof = (lv.category === 'roof') || Boolean(roofLevelIds[lv.id]);
                if (isRoof && !useRoofL) return;
                if (!isRoof && !useFloorL) return;
                var wKnM2 = isRoof ? lr.roofTotal : lr.floorTotal;
                if (!(wKnM2 > 0)) return;
                var wAct = wKnM2 * areaFactor;
                var y1 = fmtNum(lv.elevation - yPad, decL);
                var y2 = fmtNum(lv.elevation + yPad, decL);

                var distResL = getLevelSlabDistRects(lv, lc.floorDistMode || 'auto', model, grid, project, decGL, slabTolL, liveCustomPlateKeys);
                var owRectsL = distResL.onewayRects;
                var twRectsL = distResL.twowayRects;
                if (owRectsL.length === 0 && twRectsL.length === 0) return;

                var allOneL = (owRectsL.length > 0 && twRectsL.length === 0);
                var allTwoL = (twRectsL.length > 0 && owRectsL.length === 0);
                if (owRectsL.length > 0) {
                    liveOneWayLines.push('* ' + lv.name + ' Live Load (ONE-WAY' + (owRectsL.length > 1 ? (', ' + owRectsL.length + ' zones') : '') + ')');
                    owRectsL.forEach(function (b) {
                        liveOneWayLines.push('YRANGE ' + y1 + ' ' + y2 + ' ONE -' + fmtNum(wAct) +
                            ' XRANGE ' + fmtNum(b.x1 - xzPad, decL) + ' ' + fmtNum(b.x2 + xzPad, decL) +
                            ' ZRANGE ' + fmtNum(b.z1 - xzPad, decL) + ' ' + fmtNum(b.z2 + xzPad, decL) + ' GY');
                    });
                }
                if (twRectsL.length > 0) {
                    liveFloorLines.push('* ' + lv.name + ' Live Load (TWO-WAY' + (twRectsL.length > 1 ? (', ' + twRectsL.length + ' zones') : '') + ')');
                    twRectsL.forEach(function (b) {
                        liveFloorLines.push('YRANGE ' + y1 + ' ' + y2 + ' FLOAD -' + fmtNum(wAct) +
                            ' XRANGE ' + fmtNum(b.x1 - xzPad, decL) + ' ' + fmtNum(b.x2 + xzPad, decL) +
                            ' ZRANGE ' + fmtNum(b.z1 - xzPad, decL) + ' ' + fmtNum(b.z2 + xzPad, decL) + ' GY');
                    });
                }
                var areaDisp = isRoof
                    ? (lc.roofLabels.roofLoad || 'Roof Slab') + (lr.roofExtraSum > 0 ? ' (+ Extra)' : '')
                    : (lc.floorLabels.floorLoad || 'Floor Slab') + (lr.floorExtraSum > 0 ? ' (+ Extra)' : '');
                var bboxL = distResL.bbox || { x1: grid.xCoords[0], x2: grid.totalX, z1: grid.zCoords[0], z2: grid.totalZ };
                liveRows.push({
                    level: lv.name,
                    item: allOneL ? 'ONEWAY LOAD' : (allTwoL ? 'FLOOR LOAD' : 'ONEWAY + FLOOR LOAD'),
                    area: areaDisp,
                    dist: allOneL ? ('ONEWAY' + (owRectsL.length > 1 ? (' (' + owRectsL.length + ' zones)') : ''))
                        : (allTwoL ? ('TWO-WAY' + (twRectsL.length > 1 ? (' (' + twRectsL.length + ' zones)') : ''))
                            : (distResL.onewayBayCount + ' ONE / ' + distResL.twowayBayCount + ' TWO')),
                    isZone: false,
                    bayCount: distResL.bayCount,
                    x1M: bboxL.x1 * toMetersL,
                    x2M: bboxL.x2 * toMetersL,
                    z1M: bboxL.z1 * toMetersL,
                    z2M: bboxL.z2 * toMetersL,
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
                    var zLv = zoneTargets.find(function (l) { return l.id === zn.levelId; });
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
                        ' XRANGE ' + fmtNum(zx1 * lFactor - xzPad, decL) + ' ' + fmtNum(zx2 * lFactor + xzPad, decL) +
                        ' ZRANGE ' + fmtNum(zz1 * lFactor - xzPad, decL) + ' ' + fmtNum(zz2 * lFactor + xzPad, decL) + ' GY';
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
        var liveJointLoadLines = liveCustom.jointLines || [];
        if (liveCustom.floorLines.length > 0) {
            liveCustom.floorLines.forEach(function (ll) { liveFloorLines.push(ll); });
        }
        if (liveCustom.oneWayLines.length > 0) {
            liveCustom.oneWayLines.forEach(function (ll) { liveOneWayLines.push(ll); });
        }
        if (liveJointLoadLines.length > 0 || liveCustom.memberLines.length > 0 || liveCustom.elementLines.length > 0 || liveFloorLines.length > 0 || liveOneWayLines.length > 0) {
            liveEnabled = true;
            lines.push('LOAD 2 LOADTYPE Live  TITLE LIVE LOAD');
            if (liveJointLoadLines.length > 0) {
                lines.push('JOINT LOAD');
                liveJointLoadLines.forEach(function (ll) { lines.push(ll); });
            }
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
