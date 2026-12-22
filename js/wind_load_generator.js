/*
 * wind_load_generator.js — IS 875 (Part 3): 2015 Wind Load Generator for RCC Frames
 * Generates 8 explicit Rectangular Clad cases (LOAD 3-10 by default: +X/-X/+Z/-Z x [+CPI]/[-CPI])
 * applying MEMBER LOAD UNI GX / UNI GZ directly on perimeter columns across all 4 faces,
 * matching standard STAAD.Pro office workflow (e.g. Koradi CWPH Electrical Annexe).
 * Zero silent engineering assumptions: all code factors remain visible & user-editable.
 */
(function (global) {
    'use strict';

    var WindLoadGenerator = {};

    // IS 875 (Part 3): 2015 — Table 2: Terrain, Height & Structure Size Factor (k2)
    // Exact tabulated heights (m) and factors for Terrain Categories 1, 2, 3, 4
    var K2_TABLE = {
        heights: [10, 15, 20, 30, 50, 100, 150, 200, 250, 300, 350, 400, 450, 500],
        cat1: [1.05, 1.09, 1.12, 1.15, 1.20, 1.26, 1.30, 1.32, 1.34, 1.35, 1.36, 1.37, 1.38, 1.39],
        cat2: [1.00, 1.05, 1.07, 1.12, 1.17, 1.24, 1.28, 1.30, 1.32, 1.34, 1.35, 1.36, 1.37, 1.38],
        cat3: [0.91, 0.97, 1.01, 1.06, 1.12, 1.20, 1.24, 1.27, 1.29, 1.31, 1.32, 1.34, 1.35, 1.36],
        cat4: [0.80, 0.80, 0.80, 0.97, 1.10, 1.15, 1.20, 1.22, 1.24, 1.26, 1.27, 1.28, 1.29, 1.30]
    };

    WindLoadGenerator.K2_TABLE = K2_TABLE;

    function numVal(v, fallback) {
        if (v === null || v === undefined || v === '') return (fallback !== undefined ? fallback : 0);
        var n = Number(v);
        return isFinite(n) ? n : (fallback !== undefined ? fallback : 0);
    }

    function hasNum(v) {
        return v !== null && v !== undefined && v !== '' && isFinite(Number(v));
    }

    function roundN(v, d) {
        var f = Math.pow(10, d === undefined ? 3 : d);
        return Math.round(v * f) / f;
    }

    // Piecewise linear interpolation per IS 875 (Part 3): 2015 Table 2 (height <= 10 m uses 10 m value)
    WindLoadGenerator.getK2 = function (heightM, terrainCat) {
        var catKey = 'cat' + String(terrainCat || 2);
        var vals = K2_TABLE[catKey] || K2_TABLE.cat2;
        var hs = K2_TABLE.heights;
        var h = Number(heightM);
        if (!isFinite(h) || h <= hs[0]) return vals[0];
        if (h >= hs[hs.length - 1]) return vals[vals.length - 1];
        for (var i = 0; i < hs.length - 1; i++) {
            if (h >= hs[i] && h <= hs[i + 1]) {
                var t = (h - hs[i]) / (hs[i + 1] - hs[i]);
                return roundN(vals[i] + t * (vals[i + 1] - vals[i]), 4);
            }
        }
        return vals[0];
    };

    // IS 875 (Part 3): 2015 Table 5 — External Pressure Coefficients (Cpe) for Rectangular Clad Building Walls
    // theta = 0° (wind normal to wall of length w; depth along wind = l)
    WindLoadGenerator.getWallCpe = function (hOverW, lOverW) {
        var hw = Number(hOverW) || 0;
        var lw = Number(lOverW) || 1;
        // Row selection by h/w ratio
        // h/w <= 0.5 | 0.5 < h/w <= 1.5 | 1.5 < h/w <= 6
        var windward = 0.7;
        var leeward = -0.2;
        var side = -0.5;
        if (hw <= 0.5) {
            if (lw >= 1.0 && lw <= 1.5) {
                windward = 0.7; leeward = -0.2; side = -0.5;
            } else if (lw > 1.5 && lw < 4.0) {
                windward = 0.7; leeward = -0.25; side = -0.6;
            } else if (lw >= 4.0) {
                windward = 0.7; leeward = -0.25; side = -0.6;
            } else {
                // l/w < 1 (wind on longer face)
                windward = 0.7; leeward = -0.2; side = -0.5;
            }
        } else if (hw <= 1.5) {
            if (lw <= 1.5) {
                windward = 0.7; leeward = -0.25; side = -0.6;
            } else {
                windward = 0.7; leeward = -0.3; side = -0.7;
            }
        } else {
            if (lw <= 1.5) {
                windward = 0.8; leeward = -0.25; side = -0.8;
            } else {
                windward = 0.8; leeward = -0.25; side = -0.8;
            }
        }
        return {
            windward: windward,
            leeward: leeward,
            side: side,
            roofUplift: (hw <= 0.5) ? -0.8 : (hw <= 1.5 ? -0.8 : -0.7) // Flat roof 0° simplified suction ref (Table 6)
        };
    };

    WindLoadGenerator.createBlankConfig = function () {
        return {
            enabled: false,
            code: 'IS 875 (Part 3): 2015',
            structureType: 'rcc_building', // 'rcc_building' | 'rcc_industrial'
            vb: null,            // Basic wind speed (m/s) — user input required
            terrainCat: 2,       // 1 | 2 | 3 | 4
            k1: 1.0,             // Risk coefficient (Table 1)
            k2Override: null,    // Optional manual k2 override
            k3: 1.0,             // Topography factor (Cl 6.3.3)
            k4: 1.0,             // Importance factor for cyclonic region (Cl 6.3.4)
            kd: 0.9,             // Wind directionality factor (Cl 7.2.1)
            ka: 0.9,             // Area averaging factor (Table 4)
            kc: 0.9,             // Combination factor (Cl 7.3.3.13)
            enclosure: 'enclosed', // 'enclosed' (Cpi=±0.2) | 'medium' (±0.5) | 'large' (±0.7) | 'custom'
            cpiAbs: 0.2,         // Magnitude of internal pressure coefficient |Cpi|
            groundLevel: null,   // Ground level elevation in active length unit (must be explicit, defaults to 0.0 only on user click)
            parapetHeightM: 0,   // Parapet height (m) for optional parapet load
            parapetCf: 1.3,      // Net pressure coefficient for free-standing parapet wall
            roofType: 'flat',    // 'flat' | 'sloping'
            intervalMode: 'storey', // 'storey' | '3m' | '5m' | 'custom'
            customIntervalM: 3.0,
            // Manual Cpe overrides (null = use Table 5 auto)
            cpeWindwardX: null,
            cpeLeewardX: null,
            cpeSideX: null,
            cpeWindwardZ: null,
            cpeLeewardZ: null,
            cpeSideZ: null,
            cpeRoofUplift: null,
            // Active directions
            dirPosX: true,
            dirNegX: true,
            dirPosZ: true,
            dirNegZ: true,
            includeParapet: false,
            includeRoofUplift: false,
            caseMode: '8case',   // '8case' (+Cpi & -Cpi per direction) | '4case' (critical net envelope)
            startLoadCase: 3     // LOAD 3..10 (matches Koradi file)
        };
    };

    WindLoadGenerator.createReferenceConfig = function (groundElev) {
        return Object.assign(WindLoadGenerator.createBlankConfig(), {
            enabled: true,
            vb: 44,              // Nagpur / Koradi region IS 875:2015 Appendix A (m/s)
            terrainCat: 2,
            k1: 1.0,
            k3: 1.0,
            k4: 1.0,
            kd: 0.9,
            ka: 0.9,
            kc: 0.9,
            enclosure: 'enclosed',
            cpiAbs: 0.2,
            groundLevel: (groundElev !== undefined && groundElev !== null) ? groundElev : 0.0,
            parapetHeightM: 1.0,
            parapetCf: 1.3,
            includeParapet: false,
            includeRoofUplift: false,
            caseMode: '8case',
            startLoadCase: 3
        });
    };

    WindLoadGenerator.getCpiMagnitude = function (cfg) {
        if (!cfg) return 0.2;
        if (cfg.enclosure === 'medium') return 0.5;
        if (cfg.enclosure === 'large') return 0.7;
        if (cfg.enclosure === 'custom') return Math.abs(numVal(cfg.cpiAbs, 0.2));
        return 0.2;
    };

    // Pure calculation: Vz, pz (kN/m²), pd (kN/m²) at height z above Ground Level (m)
    WindLoadGenerator.calcPressureAtHeight = function (zAboveGL, cfg) {
        var vb = numVal(cfg.vb, 0);
        var k1 = numVal(cfg.k1, 1.0);
        var k2 = hasNum(cfg.k2Override) ? numVal(cfg.k2Override, 1.0) : WindLoadGenerator.getK2(zAboveGL, cfg.terrainCat);
        var k3 = numVal(cfg.k3, 1.0);
        var k4 = numVal(cfg.k4, 1.0);
        var kd = numVal(cfg.kd, 1.0);
        var ka = numVal(cfg.ka, 1.0);
        var kc = numVal(cfg.kc, 1.0);

        var vz = vb * k1 * k2 * k3 * k4;            // m/s
        var pzN = 0.6 * vz * vz;                    // N/m²
        var pzKn = pzN / 1000.0;                    // kN/m²
        var pdRaw = kd * ka * kc * pzKn;            // kN/m²
        var pdMin = 0.7 * pzKn;                     // IS 875:2015 Cl 7.2 minimum
        var pd = Math.max(pdRaw, pdMin);
        var minApplied = (pdRaw < pdMin && pzKn > 0);
        return {
            heightM: roundN(Math.max(0, zAboveGL), 3),
            k2: roundN(k2, 4),
            vz: roundN(vz, 3),
            pzKn: roundN(pzKn, 4),
            pdRawKn: roundN(pdRaw, 4),
            pdKn: roundN(pd, 4),
            minApplied: minApplied
        };
    };

    // Compute unique sorted coordinate list & tributary widths along an axis
    function computeTributaryMap(coords) {
        var uniq = coords.slice().sort(function (a, b) { return a - b; });
        var dedup = [];
        for (var i = 0; i < uniq.length; i++) {
            if (dedup.length === 0 || Math.abs(uniq[i] - dedup[dedup.length - 1]) > 1e-4) {
                dedup.push(uniq[i]);
            }
        }
        var map = {};
        for (var j = 0; j < dedup.length; j++) {
            var left = (j > 0) ? (dedup[j] - dedup[j - 1]) * 0.5 : 0;
            var right = (j < dedup.length - 1) ? (dedup[j + 1] - dedup[j]) * 0.5 : 0;
            map[j] = { coord: dedup[j], trib: left + right };
        }
        return { coords: dedup, tribMap: map };
    }

    function lookupTrib(val, tribData, tol) {
        for (var i = 0; i < tribData.coords.length; i++) {
            if (Math.abs(tribData.coords[i] - val) <= tol) return tribData.tribMap[i].trib;
        }
        return 0;
    }

    // Core calculation pipeline (6 separated stages: speed -> pressure -> coeffs -> faces -> forces -> STAAD)
    WindLoadGenerator.compute = function (project, model) {
        var raw = (project && project.loadings && project.loadings.wind && project.loadings.wind.calc) || {};
        var cfg = Object.assign(WindLoadGenerator.createBlankConfig(), raw);
        var errors = [];
        var warnings = [];

        var lu = (project && project.lengthUnit) || 'METER';
        var fu = (project && project.forceUnit) || 'KN';
        var isMM = (lu === 'MILLIMETER');
        var toM = isMM ? 0.001 : 1.0;
        var lFactor = isMM ? 1000.0 : 1.0;
        var fFactor = (typeof Geometry !== 'undefined' && Geometry.forceFactor) ? Geometry.forceFactor('KN', fu) : 1.0;
        var lineFactor = fFactor / lFactor;             // kN/m -> active F/L
        var areaFactor = fFactor / (lFactor * lFactor); // kN/m² -> active F/L²
        var tol = isMM ? 5.0 : 0.005;

        if (!model || !model.members || !model.grid || model.grid.xCoords.length < 2 || model.grid.zCoords.length < 2) {
            return { cfg: cfg, valid: false, errors: ['Generate valid building geometry first.'], warnings: [], profile: [], faces: [], cases: [], lines: [], summary: null };
        }

        var grid = model.grid;
        var minX = grid.xCoords[0];
        var maxX = grid.xCoords[grid.xCoords.length - 1];
        var minZ = grid.zCoords[0];
        var maxZ = grid.zCoords[grid.zCoords.length - 1];
        // Extend bounds if additional columns sit outside main grid
        var colMembers = model.members.filter(function (m) { return m.kind === 'column'; });
        colMembers.forEach(function (m) {
            var n = model.nodeById[m.n1];
            if (!n) return;
            if (n.x < minX) minX = n.x;
            if (n.x > maxX) maxX = n.x;
            if (n.z < minZ) minZ = n.z;
            if (n.z > maxZ) maxZ = n.z;
        });

        var glU = hasNum(cfg.groundLevel) ? Number(cfg.groundLevel) : 0.0;
        var glM = glU * toM;
        var topU = glU;
        colMembers.forEach(function (m) {
            var a = model.nodeById[m.n1], b = model.nodeById[m.n2];
            if (a && a.y > topU) topU = a.y;
            if (b && b.y > topU) topU = b.y;
        });
        var lengthXM = Math.max(0.01, (maxX - minX) * toM);
        var widthZM = Math.max(0.01, (maxZ - minZ) * toM);
        var heightM = Math.max(0.01, (topU - glU) * toM);

        if (!hasNum(cfg.vb) || Number(cfg.vb) <= 0) errors.push('Basic Wind Speed (Vb) is required.');
        if (!hasNum(cfg.groundLevel)) warnings.push('Ground Level (GL) not explicitly entered — preview uses ' + glU + ' ' + (isMM ? 'mm' : 'm') + '.');
        if (heightM <= 0.1) errors.push('Building height above Ground Level must be > 0.');
        if (colMembers.length === 0) errors.push('No columns found in model to apply perimeter wind loads.');

        // 1. Pressure Profile (IS 875:2015 Table 2)
        var profileHeights = [];
        var activeLevels = (grid.activeLevels || []).filter(function (l) { return l.elevation * toM > glM + 0.05; });
        if (cfg.intervalMode === '3m' || cfg.intervalMode === '5m' || cfg.intervalMode === 'custom') {
            var step = (cfg.intervalMode === '3m') ? 3 : (cfg.intervalMode === '5m' ? 5 : Math.max(0.5, numVal(cfg.customIntervalM, 3)));
            for (var hz = step; hz < heightM - 0.05; hz += step) profileHeights.push(roundN(hz, 3));
            profileHeights.push(roundN(heightM, 3));
        } else {
            activeLevels.forEach(function (l) {
                var hAbove = (l.elevation * toM) - glM;
                if (hAbove > 0.05) profileHeights.push(roundN(hAbove, 3));
            });
            if (profileHeights.length === 0 || Math.abs(profileHeights[profileHeights.length - 1] - heightM) > 0.05) {
                profileHeights.push(roundN(heightM, 3));
            }
        }
        profileHeights.sort(function (a, b) { return a - b; });
        var dedupHeights = [];
        profileHeights.forEach(function (h) {
            if (dedupHeights.length === 0 || Math.abs(h - dedupHeights[dedupHeights.length - 1]) > 0.02) dedupHeights.push(h);
        });
        var profile = dedupHeights.map(function (h) { return WindLoadGenerator.calcPressureAtHeight(h, cfg); });

        // 2. Pressure Coefficients (Table 5 auto + manual override)
        // Wind along ±X: windward face width w = Z, depth along wind l = X
        var autoX = WindLoadGenerator.getWallCpe(heightM / widthZM, lengthXM / widthZM);
        // Wind along ±Z: windward face width w = X, depth along wind l = Z
        var autoZ = WindLoadGenerator.getWallCpe(heightM / lengthXM, widthZM / lengthXM);

        var cpe = {
            x: {
                windward: hasNum(cfg.cpeWindwardX) ? Number(cfg.cpeWindwardX) : autoX.windward,
                leeward: hasNum(cfg.cpeLeewardX) ? Number(cfg.cpeLeewardX) : autoX.leeward,
                side: hasNum(cfg.cpeSideX) ? Number(cfg.cpeSideX) : autoX.side
            },
            z: {
                windward: hasNum(cfg.cpeWindwardZ) ? Number(cfg.cpeWindwardZ) : autoZ.windward,
                leeward: hasNum(cfg.cpeLeewardZ) ? Number(cfg.cpeLeewardZ) : autoZ.leeward,
                side: hasNum(cfg.cpeSideZ) ? Number(cfg.cpeSideZ) : autoZ.side
            },
            roofUplift: hasNum(cfg.cpeRoofUplift) ? Number(cfg.cpeRoofUplift) : Math.min(autoX.roofUplift, autoZ.roofUplift)
        };
        var cpiAbs = WindLoadGenerator.getCpiMagnitude(cfg);

        // 3. Identify 4 Exterior Faces Using Per-Line Vertical-Overlap Envelope
        //    Handles regular rectangles, L/T-shapes, protruding stair shafts/wings, AND raised mumty roofs!
        var allSegs = [];
        colMembers.forEach(function (m) {
            var a = model.nodeById[m.n1], b = model.nodeById[m.n2];
            if (!a || !b) return;
            var yTop = Math.max(a.y, b.y);
            var yBot = Math.min(a.y, b.y);
            if (yTop <= glU + tol) return; // Fully below ground level — not wind exposed
            var cx = (a.x + b.x) * 0.5;
            var cz = (a.z + b.z) * 0.5;
            var yEffBotM = Math.max(yBot, glU) * toM;
            var yEffTopM = yTop * toM;
            var segHM = Math.max(0, yEffTopM - yEffBotM);
            if (segHM <= 0.01) return;
            var zTopAboveGL = Math.max(0, yEffTopM - glM);
            allSegs.push({
                id: m.id,
                xM: cx * toM,
                zM: cz * toM,
                yBotM: yEffBotM,
                yTopM: yEffTopM,
                segHM: segHM,
                zTopAboveGL: zTopAboveGL,
                fullLenM: Math.max(0.01, (yTop - yBot) * toM)
            });
        });

        function overlapsVert(r1, r2) {
            return (Math.min(r1.yTopM, r2.yTopM) - Math.max(r1.yBotM, r2.yBotM)) > 0.05;
        }

        var faceMinX = [], faceMaxX = [], faceMinZ = [], faceMaxZ = [];
        var eTol = 0.05; // 50 mm tolerance in meters
        allSegs.forEach(function (r) {
            var blockedMinX = false, blockedMaxX = false, blockedMinZ = false, blockedMaxZ = false;
            for (var i = 0; i < allSegs.length; i++) {
                var o = allSegs[i];
                if (o.id === r.id || !overlapsVert(r, o)) continue;
                if (Math.abs(o.zM - r.zM) <= eTol) {
                    if (o.xM < r.xM - eTol) blockedMinX = true;
                    if (o.xM > r.xM + eTol) blockedMaxX = true;
                }
                if (Math.abs(o.xM - r.xM) <= eTol) {
                    if (o.zM < r.zM - eTol) blockedMinZ = true;
                    if (o.zM > r.zM + eTol) blockedMaxZ = true;
                }
            }
            if (!blockedMinX) faceMinX.push(Object.assign({}, r));
            if (!blockedMaxX) faceMaxX.push(Object.assign({}, r));
            if (!blockedMinZ) faceMinZ.push(Object.assign({}, r));
            if (!blockedMaxZ) faceMaxZ.push(Object.assign({}, r));
        });

        // Compute tributary width for each exterior segment against peers overlapping it vertically on the same face
        function assignFaceTribs(faceRows, perpKey, faceLabel) {
            var singleWarned = false;
            faceRows.forEach(function (r) {
                var peers = [];
                for (var i = 0; i < faceRows.length; i++) {
                    if (overlapsVert(r, faceRows[i])) peers.push(faceRows[i][perpKey]);
                }
                var tData = computeTributaryMap(peers);
                var trib = lookupTrib(r[perpKey], tData, 0.01);
                if (trib <= 0 && tData.coords.length === 1 && !singleWarned) {
                    singleWarned = true;
                    warnings.push('Isolated single column found on ' + faceLabel + ' with zero adjacent peer at that elevation — verify wind load manually.');
                }
                r.tribM = trib;
            });
        }
        assignFaceTribs(faceMinX, 'zM', 'FACE A (MIN X)');
        assignFaceTribs(faceMaxX, 'zM', 'FACE B (MAX X)');
        assignFaceTribs(faceMinZ, 'xM', 'FACE C (MIN Z)');
        assignFaceTribs(faceMaxZ, 'xM', 'FACE D (MAX Z)');

        // Roof periphery beams & plates across ALL Roof levels (supports stepped / multi-level roofs!)
        var beamLevels = (grid.activeLevels || []).filter(function (l) { return l.hasBeams; });
        var roofLevels = beamLevels.filter(function (l) { return l.category === 'roof'; });
        if (roofLevels.length === 0 && beamLevels.length > 0) roofLevels = [beamLevels[beamLevels.length - 1]];
        var roofLevelIds = Object.create(null);
        roofLevels.forEach(function (rl) { roofLevelIds[rl.id] = true; });
        var parapetBeams = { minX: [], maxX: [], minZ: [], maxZ: [] };
        if (roofLevels.length > 0 && cfg.includeParapet && numVal(cfg.parapetHeightM) > 0) {
            roofLevels.forEach(function (rLv) {
                var rLvBeams = model.members.filter(function (m) {
                    if (m.kind !== 'main_beam' && m.kind !== 'additional_beam') return false;
                    var a = model.nodeById[m.n1], b = model.nodeById[m.n2];
                    if (!a || !b) return false;
                    return Math.abs(a.y - rLv.elevation) <= tol && Math.abs(b.y - rLv.elevation) <= tol;
                });
                if (typeof LoadingGenerator !== 'undefined' && LoadingGenerator.detectPeripheryBeams) {
                    LoadingGenerator.detectPeripheryBeams(rLvBeams, model.nodeById, tol).forEach(function (p) {
                        if (p.side === 'MIN_X') parapetBeams.minX.push(p.mem.id);
                        else if (p.side === 'MAX_X') parapetBeams.maxX.push(p.mem.id);
                        else if (p.side === 'MIN_Z') parapetBeams.minZ.push(p.mem.id);
                        else if (p.side === 'MAX_Z') parapetBeams.maxZ.push(p.mem.id);
                    });
                }
            });
        }
        var roofPlates = [];
        if (roofLevels.length > 0 && cfg.includeRoofUplift && Array.isArray(model.plates)) {
            roofPlates = model.plates.filter(function (pl) { return Boolean(roofLevelIds[pl.levelId]); }).map(function (pl) { return pl.id; });
        }

        // 4. Generate Load Cases (default 8 cases: LOAD 3..10 matching Koradi file)
        var caseSpecs = [];
        var cNum = Math.max(1, parseInt(cfg.startLoadCase, 10) || 3);
        var dirDefs = [
            { key: '+X', enabled: cfg.dirPosX !== false, axis: 'X', sign: 1, cpeSet: cpe.x, windFace: 'minX', leeFace: 'maxX' },
            { key: '-X', enabled: cfg.dirNegX !== false, axis: 'X', sign: -1, cpeSet: cpe.x, windFace: 'maxX', leeFace: 'minX' },
            { key: '+Z', enabled: cfg.dirPosZ !== false, axis: 'Z', sign: 1, cpeSet: cpe.z, windFace: 'minZ', leeFace: 'maxZ' },
            { key: '-Z', enabled: cfg.dirNegZ !== false, axis: 'Z', sign: -1, cpeSet: cpe.z, windFace: 'maxZ', leeFace: 'minZ' }
        ];
        dirDefs.forEach(function (dd) {
            if (!dd.enabled) return;
            if (cfg.caseMode === '4case') {
                // Single critical lateral case (+Cpi vs -Cpi gives same overall base shear on symmetric walls; pick -Cpi for peak windward push)
                caseSpecs.push({ num: cNum++, dir: dd, cpi: -cpiAbs, cpiLbl: 'ENV' });
            } else {
                caseSpecs.push({ num: cNum++, dir: dd, cpi: +cpiAbs, cpiLbl: '+CPI' });
                caseSpecs.push({ num: cNum++, dir: dd, cpi: -cpiAbs, cpiLbl: '-CPI' });
            }
        });

        // Helper: emit grouped UNI lines (identical format to Koradi file)
        function emitGroupedUni(faceRows, axisDir, signInward, cNet, linesArr) {
            // Inward sign convention: +Cnet pushes inward; -Cnet pulls outward
            // So net global force sign = signInward * Cnet
            var byVal = Object.create(null);
            var order = [];
            var totalForceKn = 0;
            faceRows.forEach(function (r) {
                var pdInfo = WindLoadGenerator.calcPressureAtHeight(r.zTopAboveGL, cfg);
                // Effective load intensity over exposed portion of column segment
                var exposureRatio = Math.min(1, r.segHM / r.fullLenM);
                var wKnM = pdInfo.pdKn * cNet * r.tribM * exposureRatio * signInward;
                totalForceKn += pdInfo.pdKn * cNet * r.tribM * r.segHM * signInward;
                var wAct = roundN(wKnM * lineFactor, (fu === 'NEWTON' ? 1 : (isMM ? 5 : 3)));
                if (Math.abs(wAct) < 1e-6) return;
                var key = String(wAct);
                if (!byVal[key]) { byVal[key] = { val: wAct, ids: [] }; order.push(key); }
                byVal[key].ids.push(r.id);
            });
            if (Math.abs(cNet) < 1e-6) {
                linesArr.push('* (Cnet = 0.000 — external & internal pressures cancel out)');
                return 0;
            }
            var emitted = 0;
            order.forEach(function (k) {
                var grp = byVal[k];
                var toks = (typeof PropertyGenerator !== 'undefined') ? PropertyGenerator.compressRanges(grp.ids) : grp.ids.map(String);
                var suffix = 'UNI ' + axisDir + ' ' + grp.val;
                if (typeof PropertyGenerator !== 'undefined') {
                    PropertyGenerator.wrapStaadList('', toks, suffix, 75).forEach(function (wl) { linesArr.push(wl); });
                } else {
                    linesArr.push(toks.join(' ') + ' ' + suffix);
                }
                emitted++;
            });
            return totalForceKn;
        }

        var lines = [];
        var cases = [];
        var canEmit = (cfg.enabled && errors.length === 0 && caseSpecs.length > 0);
        if (canEmit) {
            caseSpecs.forEach(function (cs) {
                var dd = cs.dir;
                var title = 'WIND (' + dd.key + ') IS875 RECT CLAD [' + cs.cpiLbl + ']';
                var cLines = [];
                cLines.push('LOAD ' + cs.num + ' LOADTYPE Wind  TITLE ' + title);
                cLines.push('MEMBER LOAD');

                // Net coefficients: Cnet = Cpe - Cpi (+ pushes inward, - pulls outward)
                var cNetMinX, cNetMaxX, cNetMinZ, cNetMaxZ;
                if (dd.axis === 'X') {
                    if (dd.sign === 1) { cNetMinX = dd.cpeSet.windward - cs.cpi; cNetMaxX = dd.cpeSet.leeward - cs.cpi; }
                    else { cNetMaxX = dd.cpeSet.windward - cs.cpi; cNetMinX = dd.cpeSet.leeward - cs.cpi; }
                    cNetMinZ = dd.cpeSet.side - cs.cpi;
                    cNetMaxZ = dd.cpeSet.side - cs.cpi;
                } else {
                    if (dd.sign === 1) { cNetMinZ = dd.cpeSet.windward - cs.cpi; cNetMaxZ = dd.cpeSet.leeward - cs.cpi; }
                    else { cNetMaxZ = dd.cpeSet.windward - cs.cpi; cNetMinZ = dd.cpeSet.leeward - cs.cpi; }
                    cNetMinX = dd.cpeSet.side - cs.cpi;
                    cNetMaxX = dd.cpeSet.side - cs.cpi;
                }

                // Inward signs: MIN_X:+1, MAX_X:-1, MIN_Z:+1, MAX_Z:-1
                cLines.push('* FACE A (MIN X)');
                var fMinX = emitGroupedUni(faceMinX, 'GX', +1, cNetMinX, cLines);
                cLines.push('* FACE B (MAX X)');
                var fMaxX = emitGroupedUni(faceMaxX, 'GX', -1, cNetMaxX, cLines);
                cLines.push('* FACE C (MIN Z)');
                var fMinZ = emitGroupedUni(faceMinZ, 'GZ', +1, cNetMinZ, cLines);
                cLines.push('* FACE D (MAX Z)');
                var fMaxZ = emitGroupedUni(faceMaxZ, 'GZ', -1, cNetMaxZ, cLines);

                // Optional parapet horizontal wind load on roof periphery beams
                var fParaKn = 0;
                if (cfg.includeParapet && numVal(cfg.parapetHeightM) > 0) {
                    var pdRoof = WindLoadGenerator.calcPressureAtHeight(heightM + numVal(cfg.parapetHeightM), cfg).pdKn;
                    var wParaKnM = pdRoof * numVal(cfg.parapetCf, 1.3) * numVal(cfg.parapetHeightM);
                    var wParaAct = roundN(wParaKnM * lineFactor, (fu === 'NEWTON' ? 1 : (isMM ? 5 : 3)));
                    var pIds = (dd.axis === 'X')
                        ? parapetBeams.minX.concat(parapetBeams.maxX)
                        : parapetBeams.minZ.concat(parapetBeams.maxZ);
                    if (pIds.length > 0 && wParaAct > 0) {
                        var pSignStr = dd.sign < 0 ? '-' : '';
                        cLines.push('* PARAPET WALL (' + dd.key + ')');
                        var pToks = (typeof PropertyGenerator !== 'undefined') ? PropertyGenerator.compressRanges(pIds) : pIds.map(String);
                        PropertyGenerator.wrapStaadList('', pToks, 'UNI G' + dd.axis + ' ' + pSignStr + wParaAct, 75)
                            .forEach(function (wl) { cLines.push(wl); });
                        fParaKn = wParaKnM * (dd.axis === 'X' ? widthZM : lengthXM) * 2 * dd.sign;
                    }
                }

                // Optional vertical roof uplift (ALWAYS along +Y, never horizontal!)
                var roofUpliftKnM2 = 0;
                if (cfg.includeRoofUplift && roofPlates.length > 0) {
                    var pdR = WindLoadGenerator.calcPressureAtHeight(heightM, cfg).pdKn;
                    var cNetRoof = cpe.roofUplift - cs.cpi; // Negative = suction upward
                    if (cNetRoof < 0) {
                        roofUpliftKnM2 = pdR * (-cNetRoof); // Positive = +GY upward
                        var rAct = roundN(roofUpliftKnM2 * areaFactor, (fu === 'NEWTON' ? 1 : (isMM ? 5 : 3)));
                        if (rAct > 0) {
                            cLines.push('ELEMENT LOAD');
                            cLines.push('* ROOF UPLIFT (+Y)');
                            var rpToks = (typeof PropertyGenerator !== 'undefined') ? PropertyGenerator.compressRanges(roofPlates) : roofPlates.map(String);
                            PropertyGenerator.wrapStaadList('', rpToks, 'PR GY ' + rAct, 75)
                                .forEach(function (wl) { cLines.push(wl); });
                        }
                    }
                }

                // Custom Wind loads applied to selected 3D members/plates for this Wind case (or 'all')
                var windRawItems = (project && project.loadings && project.loadings.wind && Array.isArray(project.loadings.wind.items))
                    ? project.loadings.wind.items : [];
                if (windRawItems.length > 0 && typeof PropertyGenerator !== 'undefined') {
                    var memByKey = Object.create(null);
                    (model.members || []).forEach(function (mm) { if (mm && mm.geomKey) memByKey[mm.geomKey] = mm.id; });
                    var plByKey = Object.create(null);
                    var plObjByKey = Object.create(null);
                    var nodeByKeyW = Object.create(null);
                    var toMW = isMM ? 0.001 : 1.0;
                    (model.nodes || []).forEach(function (nd) {
                        nodeByKeyW[Geometry.coordKey(nd.x * toMW, nd.y * toMW, nd.z * toMW, 4)] = nd.id;
                    });
                    (model.plates || []).forEach(function (pp) {
                        if (pp && pp.geomKey) {
                            plByKey[pp.geomKey] = pp.id;
                            plObjByKey[pp.geomKey] = pp;
                        }
                    });
                    var cMemLines = [];
                    var cElemLines = [];
                    var cFloorLines = [];
                    var cOneWayLines = [];
                    var cJointLines = [];
                    windRawItems.forEach(function (it) {
                        if (!it) return;
                        var tgtCase = it.windCaseNum;
                        if (tgtCase !== 'all' && Number(tgtCase) !== cs.num) return;
                        if (it.targetType === 'node') {
                            var nIdsW = [];
                            (it.nodeKeys || []).forEach(function (ck) { if (nodeByKeyW[ck]) nIdsW.push(nodeByKeyW[ck]); });
                            if (nIdsW.length === 0) return;
                            var jp = [];
                            var momFW = fFactor * (isMM ? 1000.0 : 1.0);
                            var decW = (fu === 'NEWTON' ? 1 : (isMM ? 5 : 3));
                            if (Math.abs(numVal(it.fxKn)) > 1e-6) jp.push('FX ' + roundN(numVal(it.fxKn) * fFactor, decW));
                            if (Math.abs(numVal(it.fyKn)) > 1e-6) jp.push('FY ' + roundN(numVal(it.fyKn) * fFactor, decW));
                            if (Math.abs(numVal(it.fzKn)) > 1e-6) jp.push('FZ ' + roundN(numVal(it.fzKn) * fFactor, decW));
                            if (Math.abs(numVal(it.mxKnm)) > 1e-6) jp.push('MX ' + roundN(numVal(it.mxKnm) * momFW, decW));
                            if (Math.abs(numVal(it.myKnm)) > 1e-6) jp.push('MY ' + roundN(numVal(it.myKnm) * momFW, decW));
                            if (Math.abs(numVal(it.mzKnm)) > 1e-6) jp.push('MZ ' + roundN(numVal(it.mzKnm) * momFW, decW));
                            if (jp.length === 0) return;
                            cJointLines.push('* Custom 3D Wind: ' + (it.label || 'Nodal Wind Load'));
                            PropertyGenerator.wrapStaadList('', PropertyGenerator.compressRanges(nIdsW), jp.join(' '), 75)
                                .forEach(function (wl) { cJointLines.push(wl); });
                            return;
                        }
                        if (!(numVal(it.valueKn) > 0)) return;
                        var signStr = (Number(it.sign) < 0) ? '-' : '';
                        var dirStr = String(it.direction || ('G' + dd.axis)).toUpperCase();
                        if (it.targetType === 'plate') {
                            var pObjsW = [];
                            (it.geomKeys || []).forEach(function (k) { if (plObjByKey[k]) pObjsW.push(plObjByKey[k]); });
                            if (pObjsW.length === 0) return;
                            var pvAct = roundN(numVal(it.valueKn) * areaFactor, (fu === 'NEWTON' ? 1 : (isMM ? 5 : 3)));
                            if (dirStr === 'GY' && typeof LoadingGenerator !== 'undefined' && LoadingGenerator.buildSelectedSlabFloorLines) {
                                var wFl = LoadingGenerator.buildSelectedSlabFloorLines(
                                    pObjsW, model.nodeById, signStr + pvAct, 'Custom 3D Wind: ' + (it.label || 'Wind Floor Load'),
                                    { isMM: isMM, decL: isMM ? 1 : 3 }
                                );
                                wFl.floorLines.forEach(function (l) { cFloorLines.push(l); });
                                wFl.oneWayLines.forEach(function (l) { cOneWayLines.push(l); });
                                if (wFl.fallbackPlates.length > 0) {
                                    var fbWIds = wFl.fallbackPlates.map(function (pl) { return pl.id; });
                                    cElemLines.push('* Custom 3D Wind: ' + (it.label || 'Wind Plate Load'));
                                    PropertyGenerator.wrapStaadList('', PropertyGenerator.compressRanges(fbWIds), 'PR GY ' + signStr + pvAct, 75)
                                        .forEach(function (wl) { cElemLines.push(wl); });
                                }
                            } else {
                                var pIdsW = pObjsW.map(function (pl) { return pl.id; });
                                cElemLines.push('* Custom 3D Wind: ' + (it.label || 'Wind Plate Load'));
                                var pCmdW = (dirStr === 'LOCAL') ? ('PR ' + signStr + pvAct) : ('PR ' + dirStr + ' ' + signStr + pvAct);
                                PropertyGenerator.wrapStaadList('', PropertyGenerator.compressRanges(pIdsW), pCmdW, 75)
                                    .forEach(function (wl) { cElemLines.push(wl); });
                            }
                        } else {
                            var mIdsW = [];
                            (it.geomKeys || []).forEach(function (k) { if (memByKey[k]) mIdsW.push(memByKey[k]); });
                            if (mIdsW.length === 0) return;
                            var kindW = it.kind || 'UNI';
                            var convW = (kindW === 'UNI') ? lineFactor : (kindW === 'UMOM' ? lineFactor * lFactor : fFactor);
                            var mvAct = roundN(numVal(it.valueKn) * convW, (fu === 'NEWTON' ? 1 : (isMM ? 5 : 3)));
                            cMemLines.push('* Custom 3D Wind: ' + (it.label || 'Wind Member Load'));
                            var mCmdW;
                            if (kindW === 'CON') {
                                var dStrW = (it.distM !== null && it.distM !== undefined && isFinite(Number(it.distM))) ? (' ' + roundN(Number(it.distM) * lFactor, 3)) : '';
                                mCmdW = 'CON ' + dirStr + ' ' + signStr + mvAct + dStrW;
                            } else if (kindW === 'UMOM') {
                                mCmdW = 'UMOM ' + dirStr + ' ' + signStr + mvAct;
                            } else {
                                mCmdW = 'UNI ' + dirStr + ' ' + signStr + mvAct;
                            }
                            PropertyGenerator.wrapStaadList('', PropertyGenerator.compressRanges(mIdsW), mCmdW, 75)
                                .forEach(function (wl) { cMemLines.push(wl); });
                        }
                    });
                    if (cMemLines.length > 0) {
                        var elIdx = cLines.indexOf('ELEMENT LOAD');
                        if (elIdx !== -1) {
                            Array.prototype.splice.apply(cLines, [elIdx, 0].concat(cMemLines));
                        } else {
                            cMemLines.forEach(function (l) { cLines.push(l); });
                        }
                    }
                    if (cElemLines.length > 0) {
                        if (cLines.indexOf('ELEMENT LOAD') === -1) cLines.push('ELEMENT LOAD');
                        cElemLines.forEach(function (l) { cLines.push(l); });
                    }
                    if (cFloorLines.length > 0) {
                        cLines.push('FLOOR LOAD');
                        cFloorLines.forEach(function (l) { cLines.push(l); });
                    }
                    if (cOneWayLines.length > 0) {
                        cLines.push('ONEWAY LOAD');
                        cOneWayLines.forEach(function (l) { cLines.push(l); });
                    }
                    if (cJointLines.length > 0) {
                        var mlIdx = cLines.indexOf('MEMBER LOAD');
                        var jBlock = ['JOINT LOAD'].concat(cJointLines);
                        if (mlIdx !== -1) Array.prototype.splice.apply(cLines, [mlIdx, 0].concat(jBlock));
                        else jBlock.forEach(function (l) { cLines.push(l); });
                    }
                }

                cLines.forEach(function (l) { lines.push(l); });
                cases.push({
                    num: cs.num,
                    dir: dd.key,
                    axis: dd.axis,
                    cpiLbl: cs.cpiLbl,
                    cpi: cs.cpi,
                    title: title,
                    cNet: { minX: roundN(cNetMinX, 3), maxX: roundN(cNetMaxX, 3), minZ: roundN(cNetMinZ, 3), maxZ: roundN(cNetMaxZ, 3) },
                    totalFXKn: roundN(fMinX + fMaxX + (dd.axis === 'X' ? fParaKn : 0), 2),
                    totalFZKn: roundN(fMinZ + fMaxZ + (dd.axis === 'Z' ? fParaKn : 0), 2),
                    roofUpliftKnM2: roundN(roofUpliftKnM2, 3)
                });
            });
        }

        var peakPd = profile.length ? profile[profile.length - 1] : WindLoadGenerator.calcPressureAtHeight(heightM, cfg);
        return {
            cfg: cfg,
            valid: errors.length === 0,
            enabled: canEmit,
            errors: errors,
            warnings: warnings,
            dims: {
                lengthXM: roundN(lengthXM, 3),
                widthZM: roundN(widthZM, 3),
                heightM: roundN(heightM, 3),
                glM: roundN(glM, 3),
                hwX: roundN(heightM / widthZM, 3),
                lwX: roundN(lengthXM / widthZM, 3),
                hwZ: roundN(heightM / lengthXM, 3),
                lwZ: roundN(widthZM / lengthXM, 3)
            },
            cpe: cpe,
            cpiAbs: cpiAbs,
            profile: profile,
            peak: peakPd,
            faceCounts: {
                minX: faceMinX.length,
                maxX: faceMaxX.length,
                minZ: faceMinZ.length,
                maxZ: faceMaxZ.length
            },
            cases: cases,
            lines: lines
        };
    };

    // Offline SpreadsheetML (.xls) calculation report export (zero dependencies, opens natively in Excel)
    WindLoadGenerator.buildExcelReport = function (res, project) {
        function esc(s) {
            return String(s === null || s === undefined ? '' : s)
                .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        }
        function row(cells) {
            return '<Row>' + cells.map(function (c) {
                var isNum = (typeof c === 'number' && isFinite(c));
                return '<Cell><Data ss:Type="' + (isNum ? 'Number' : 'String') + '">' + esc(c) + '</Data></Cell>';
            }).join('') + '</Row>';
        }
        var rows = [];
        rows.push(row(['IS 875 (Part 3): 2015 — WIND LOAD CALCULATION REPORT']));
        rows.push(row(['Project', (project && project.projectName) || 'Untitled']));
        rows.push(row(['Basic Wind Speed Vb (m/s)', res.cfg.vb || 0, 'Terrain Category', res.cfg.terrainCat]));
        rows.push(row(['k1', res.cfg.k1, 'k3', res.cfg.k3, 'k4', res.cfg.k4]));
        rows.push(row(['Kd', res.cfg.kd, 'Ka', res.cfg.ka, 'Kc', res.cfg.kc, '|Cpi|', res.cpiAbs]));
        rows.push(row(['Length X (m)', res.dims.lengthXM, 'Width Z (m)', res.dims.widthZM, 'Height H (m)', res.dims.heightM]));
        rows.push(row([]));
        rows.push(row(['WIND PRESSURE PROFILE']));
        rows.push(row(['Height z (m)', 'k2', 'Vz (m/s)', 'pz (kN/m2)', 'pd raw (kN/m2)', 'pd design (kN/m2)', '0.7*pz Min Applied?']));
        (res.profile || []).forEach(function (p) {
            rows.push(row([p.heightM, p.k2, p.vz, p.pzKn, p.pdRawKn, p.pdKn, p.minApplied ? 'YES' : 'NO']));
        });
        rows.push(row([]));
        rows.push(row(['PRESSURE COEFFICIENTS (Table 5)']));
        rows.push(row(['Direction', 'h/w', 'l/w', 'Cpe Windward', 'Cpe Leeward', 'Cpe Side']));
        rows.push(row(['X (+/-X)', res.dims.hwX, res.dims.lwX, res.cpe.x.windward, res.cpe.x.leeward, res.cpe.x.side]));
        rows.push(row(['Z (+/-Z)', res.dims.hwZ, res.dims.lwZ, res.cpe.z.windward, res.cpe.z.leeward, res.cpe.z.side]));
        rows.push(row([]));
        rows.push(row(['STAAD WIND LOAD CASES']));
        rows.push(row(['Load Case', 'Title', 'Cnet MinX', 'Cnet MaxX', 'Cnet MinZ', 'Cnet MaxZ', 'Total FX (kN)', 'Total FZ (kN)', 'Roof Uplift (kN/m2)']));
        (res.cases || []).forEach(function (c) {
            rows.push(row([c.num, c.title, c.cNet.minX, c.cNet.maxX, c.cNet.minZ, c.cNet.maxZ, c.totalFXKn, c.totalFZKn, c.roofUpliftKnM2]));
        });

        return '<?xml version="1.0"?>' +
            '<?mso-application progid="Excel.Sheet"?>' +
            '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">' +
            '<Worksheet ss:Name="Wind Load IS875"><Table>' + rows.join('') + '</Table></Worksheet></Workbook>';
    };

    // Offline printable HTML report (user clicks Print -> Save as PDF)
    WindLoadGenerator.buildPrintHtml = function (res, project) {
        function esc(s) { return String(s === null || s === undefined ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
        var profRows = (res.profile || []).map(function (p) {
            return '<tr><td>' + p.heightM.toFixed(2) + '</td><td>' + p.k2.toFixed(4) + '</td><td>' + p.vz.toFixed(2) + '</td><td>' + p.pzKn.toFixed(4) + '</td><td><strong>' + p.pdKn.toFixed(4) + '</strong></td><td>' + (p.minApplied ? '0.7·pz Min' : 'Kd·Ka·Kc·pz') + '</td></tr>';
        }).join('');
        var caseRows = (res.cases || []).map(function (c) {
            return '<tr><td>LOAD ' + c.num + '</td><td>' + esc(c.title) + '</td><td>' + c.cNet.minX + '</td><td>' + c.cNet.maxX + '</td><td>' + c.cNet.minZ + '</td><td>' + c.cNet.maxZ + '</td><td><strong>' + c.totalFXKn + '</strong></td><td><strong>' + c.totalFZKn + '</strong></td><td>' + c.roofUpliftKnM2 + '</td></tr>';
        }).join('');
        return '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Wind Load Report — IS 875 (Part 3): 2015</title>' +
            '<style>body{font-family:Segoe UI,Arial,sans-serif;font-size:12px;color:#0f172a;margin:24px;}h1{font-size:18px;margin:0 0 4px;}h2{font-size:13px;margin:16px 0 6px;border-bottom:1px solid #cbd5e1;padding-bottom:3px;}table{width:100%;border-collapse:collapse;margin-bottom:12px;}th,td{border:1px solid #cbd5e1;padding:5px 7px;text-align:left;}th{background:#f1f5f9;}@media print{.no-print{display:none;}}</style></head><body>' +
            '<button class="no-print" onclick="window.print()" style="float:right;padding:6px 12px;">Print / Save as PDF</button>' +
            '<h1>Wind Load Calculation Report (IS 875 Part 3: 2015)</h1>' +
            '<p>Project: <strong>' + esc((project && project.projectName) || 'Untitled') + '</strong> · Vb = <strong>' + esc(res.cfg.vb) + ' m/s</strong> · Terrain Cat <strong>' + esc(res.cfg.terrainCat) + '</strong> · k1=' + res.cfg.k1 + ', k3=' + res.cfg.k3 + ', k4=' + res.cfg.k4 + ', Kd=' + res.cfg.kd + ', Ka=' + res.cfg.ka + ', Kc=' + res.cfg.kc + ', |Cpi|=' + res.cpiAbs + '</p>' +
            '<p>Building Dimensions: L<sub>X</sub> = ' + res.dims.lengthXM + ' m, W<sub>Z</sub> = ' + res.dims.widthZM + ' m, H (above GL) = ' + res.dims.heightM + ' m · Perimeter Columns: MIN_X=' + res.faceCounts.minX + ', MAX_X=' + res.faceCounts.maxX + ', MIN_Z=' + res.faceCounts.minZ + ', MAX_Z=' + res.faceCounts.maxZ + '</p>' +
            '<h2>1. Wind Pressure Profile (Vz = Vb·k1·k2·k3·k4, pz = 0.6·Vz², pd = max(Kd·Ka·Kc·pz, 0.7·pz))</h2>' +
            '<table><thead><tr><th>Height z (m)</th><th>k2</th><th>Vz (m/s)</th><th>pz (kN/m²)</th><th>pd (kN/m²)</th><th>Basis</th></tr></thead><tbody>' + profRows + '</tbody></table>' +
            '<h2>2. External Pressure Coefficients (IS 875:2015 Table 5)</h2>' +
            '<table><thead><tr><th>Direction</th><th>h/w</th><th>l/w</th><th>Windward Cpe</th><th>Leeward Cpe</th><th>Side Cpe</th></tr></thead><tbody>' +
            '<tr><td>±X</td><td>' + res.dims.hwX + '</td><td>' + res.dims.lwX + '</td><td>' + res.cpe.x.windward + '</td><td>' + res.cpe.x.leeward + '</td><td>' + res.cpe.x.side + '</td></tr>' +
            '<tr><td>±Z</td><td>' + res.dims.hwZ + '</td><td>' + res.dims.lwZ + '</td><td>' + res.cpe.z.windward + '</td><td>' + res.cpe.z.leeward + '</td><td>' + res.cpe.z.side + '</td></tr>' +
            '</tbody></table>' +
            '<h2>3. STAAD Wind Load Cases (Total Resultant Forces &amp; Net Coefficients)</h2>' +
            '<table><thead><tr><th>Case</th><th>Title</th><th>Cnet MinX</th><th>Cnet MaxX</th><th>Cnet MinZ</th><th>Cnet MaxZ</th><th>ΣFX (kN)</th><th>ΣFZ (kN)</th><th>Roof Uplift (kN/m²)</th></tr></thead><tbody>' + caseRows + '</tbody></table>' +
            '<p style="font-size:10.5px;color:#64748b;">Verify all wind parameters, coefficients, and generated STAAD commands independently before final structural analysis or design.</p>' +
            '</body></html>';
    };

    global.WindLoadGenerator = WindLoadGenerator;
})(typeof window !== 'undefined' ? window : globalThis);
