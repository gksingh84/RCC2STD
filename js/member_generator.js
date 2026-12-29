/*
 * member_generator.js — Column, Main Beam, Secondary Beam & Manual Beam Generator
 * Ensures bottom-to-top columns, shared FE nodes at T-junctions, optional beam splitting
 * at slab mesh nodes, exclusion rules, overrides, and zero duplicate/zero-length members.
 */
(function (global) {
    'use strict';

    var MemberGenerator = {};

    function parseList(str) {
        return String(str || '')
            .split(/[\n,;]+/)
            .map(function (s) { return s.trim().toUpperCase(); })
            .filter(Boolean);
    }

    function isColumnExcluded(excludeList, xLabel, zLabel) {
        for (var i = 0; i < excludeList.length; i++) {
            if (Geometry.matchesGridPattern(excludeList[i], xLabel, zLabel)) return true;
        }
        return false;
    }

    // Matches exclusion keys like "Z2:X1-X2", "X4:Z1-Z2", or "FLOOR BEAM:Z2:X1-X2"
    function isBeamExcluded(excludeList, levelName, lineLabel, startLabel, endLabel) {
        var ln = String(levelName || '').toUpperCase();
        var ll = String(lineLabel || '').toUpperCase();
        var s1 = String(startLabel || '').toUpperCase();
        var s2 = String(endLabel || '').toUpperCase();
        var segA = ll + ':' + s1 + '-' + s2;
        var segB = ll + ':' + s2 + '-' + s1;
        for (var i = 0; i < excludeList.length; i++) {
            var pat = excludeList[i];
            if (pat === segA || pat === segB) return true;
            if (pat === ln + ':' + segA || pat === ln + ':' + segB) return true;
            // Partial level prefix match (e.g. "FLOOR:Z2:X1-X2")
            var parts = pat.split(':');
            if (parts.length === 3 && ln.indexOf(parts[0]) !== -1) {
                var sub = parts[1] + ':' + parts[2];
                if (sub === segA || sub === segB) return true;
            }
        }
        return false;
    }

    // Resolve column section and BETA angle (with override & circular column support)
    function resolveColumnProps(project, xLabel, zLabel, storyLabel) {
        var dimX = Number(project.column.dimX) || 0;
        var dimZ = Number(project.column.dimZ) || 0;
        var beta = (project.column.orientation === '90') ? 90 : 0;
        var shape = (project.column && project.column.shape === 'circular') ? 'circular' : 'rectangular';
        var diaMm = (shape === 'circular') ? (Number(project.column.diaMm || dimX) || 0) : 0;
        var ovList = (project.overrides && project.overrides.columns) || [];
        for (var i = 0; i < ovList.length; i++) {
            var ov = ovList[i];
            if (!Geometry.matchesGridPattern(ov.location, xLabel, zLabel)) continue;
            if (ov.level && String(ov.level).trim()) {
                if (storyLabel.toUpperCase().indexOf(String(ov.level).trim().toUpperCase()) === -1) continue;
            }
            if (ov.shape === 'circular') {
                shape = 'circular';
                var ovDia = Number(ov.diaMm || ov.dimX || dimX) || 0;
                if (ovDia > 0) {
                    diaMm = ovDia;
                    dimX = ovDia;
                    dimZ = ovDia;
                }
            } else {
                if (ov.shape === 'rectangular') { shape = 'rectangular'; diaMm = 0; }
                if (Number(ov.dimX) > 0) dimX = Number(ov.dimX);
                if (Number(ov.dimZ) > 0) dimZ = Number(ov.dimZ);
            }
            if (ov.beta !== '' && ov.beta !== null && ov.beta !== undefined) beta = Number(ov.beta) || 0;
        }
        return { dimX: dimX, dimZ: dimZ, beta: beta, shape: shape, diaMm: diaMm };
    }

    // Resolve beam section (width, depth in mm) with override support
    function resolveBeamProps(project, level, isSecondary, direction, lineLabel) {
        var catKey = Geometry.beamCategoryForLevel(level.category);
        var bSet = (project.beams && project.beams[catKey]) || project.beams.floor || {};
        var w = isSecondary ? Number(bSet.secW || bSet.mainW || 0) : Number(bSet.mainW || 0);
        var d = isSecondary ? Number(bSet.secD || bSet.mainD || 0) : Number(bSet.mainD || 0);

        if (!isSecondary) {
            var ovList = (project.overrides && project.overrides.beams) || [];
            for (var i = 0; i < ovList.length; i++) {
                var ov = ovList[i];
                var matchLine = !ov.gridline || ov.gridline.toUpperCase() === '*' || ov.gridline.toUpperCase() === lineLabel.toUpperCase();
                var matchDir = !ov.direction || ov.direction === 'BOTH' || ov.direction === direction;
                var matchLvl = !ov.level || level.name.toUpperCase().indexOf(String(ov.level).trim().toUpperCase()) !== -1;
                if (matchLine && matchDir && matchLvl) {
                    if (Number(ov.width) > 0) w = Number(ov.width);
                    if (Number(ov.depth) > 0) d = Number(ov.depth);
                }
            }
        }
        return { widthMm: w, depthMm: d };
    }

    // Compute sorted unique coordinate stations between a and b, optionally subdivided by maxStep
    function subdivideSpan(a, b, maxStep, decimals) {
        var coords = [Geometry.round(a, decimals)];
        var span = b - a;
        if (maxStep && maxStep > 0 && span > maxStep + 1e-6) {
            var n = Math.ceil(span / maxStep);
            for (var i = 1; i < n; i++) {
                coords.push(Geometry.round(a + (span * i) / n, decimals));
            }
        }
        coords.push(Geometry.round(b, decimals));
        return coords;
    }

    function uniqueSorted(arr, decimals) {
        var seen = Object.create(null);
        var out = [];
        for (var i = 0; i < arr.length; i++) {
            var v = Geometry.round(arr[i], decimals);
            var k = v.toFixed(decimals);
            if (!seen[k]) {
                seen[k] = true;
                out.push(v);
            }
        }
        out.sort(function (a, b) { return a - b; });
        return out;
    }

    // Unit-independent canonical bay key (normalized to meters, 4 decimals)
    MemberGenerator.bayKey = function (elev, x1, z1, x2, z2, lengthUnit) {
        var s = (lengthUnit === 'MILLIMETER') ? 0.001 : 1.0;
        var bx1 = Math.min(x1, x2) * s, bx2 = Math.max(x1, x2) * s;
        var bz1 = Math.min(z1, z2) * s, bz2 = Math.max(z1, z2) * s;
        return Geometry.round(elev * s, 4).toFixed(4) + '|' +
               Geometry.round(bx1, 4).toFixed(4) + '|' + Geometry.round(bz1, 4).toFixed(4) + '|' +
               Geometry.round(bx2, 4).toFixed(4) + '|' + Geometry.round(bz2, 4).toFixed(4);
    };

    // Parse canonical bay key back into current project length units
    MemberGenerator.parseBayKey = function (bayKey, lengthUnit) {
        var parts = String(bayKey || '').split('|');
        if (parts.length !== 5) return null;
        var nums = parts.map(Number);
        if (nums.some(function (n) { return !isFinite(n); })) return null;
        var mToUnit = (lengthUnit === 'MILLIMETER') ? 1000.0 : 1.0;
        var dec = (lengthUnit === 'MILLIMETER') ? 1 : 4;
        return {
            elev: Geometry.round(nums[0] * mToUnit, dec),
            x1: Geometry.round(nums[1] * mToUnit, dec),
            z1: Geometry.round(nums[2] * mToUnit, dec),
            x2: Geometry.round(nums[3] * mToUnit, dec),
            z2: Geometry.round(nums[4] * mToUnit, dec)
        };
    };

    // Determine secondary beam plan for a given bay (honoring per-bay direction, auto IS 456 lx/ly criteria & custom stations/cross beams)
    function getBaySecondaryPlan(bay, arrangement, secCount, decimals, overrideDir, bayOverride, lengthUnit, autoPlan) {
        var mToUnit = (lengthUnit === 'MILLIMETER') ? 1000.0 : 1.0;
        var emptyPlan = { xStations: [], zStations: [], dir: null, crossBeams: [], crossSplitX: [], crossSplitZ: [], isCustom: false, autoEval: autoPlan || null };
        var hasCustom = Boolean(bayOverride && typeof bayOverride === 'object');
        var isAuto = (arrangement === 'sec_auto_is456');
        var k = (!hasCustom && isAuto && autoPlan) ? autoPlan.secCount : Math.max(0, parseInt(secCount, 10) || 0);

        if (!hasCustom && (k === 0 || (!overrideDir && (!arrangement || arrangement === 'main_only' || arrangement === 'all_main_no_sec')))) {
            return emptyPlan;
        }

        var dir = null;
        if (hasCustom && (bayOverride.dir === 'X' || bayOverride.dir === 'Z')) {
            dir = bayOverride.dir;
        } else if (overrideDir === 'X' || overrideDir === 'Z') {
            dir = overrideDir;
        } else if (isAuto && autoPlan && (autoPlan.dir === 'X' || autoPlan.dir === 'Z')) {
            dir = autoPlan.dir;
        } else if (arrangement === 'sec_along_x') dir = 'X';
        else if (arrangement === 'sec_along_z') dir = 'Z';
        else if (arrangement === 'sec_larger_span_auto') {
            dir = (bay.dx >= bay.dz) ? 'X' : 'Z';
        }
        if (!dir) return emptyPlan;

        var tol = (lengthUnit === 'MILLIMETER') ? 5 : 0.005;
        var xStations = [];
        var zStations = [];

        if (hasCustom && Array.isArray(bayOverride.stationsM)) {
            var rawSt = bayOverride.stationsM.map(function (v) { return Number(v) * mToUnit; }).filter(isFinite);
            if (dir === 'X') {
                zStations = uniqueSorted(rawSt.filter(function (zv) { return zv > bay.z1 + tol && zv < bay.z2 - tol; }), decimals);
            } else {
                xStations = uniqueSorted(rawSt.filter(function (xv) { return xv > bay.x1 + tol && xv < bay.x2 - tol; }), decimals);
            }
        } else if (k > 0) {
            if (dir === 'X') {
                for (var i = 1; i <= k; i++) {
                    zStations.push(Geometry.round(bay.z1 + (bay.dz * i) / (k + 1), decimals));
                }
            } else {
                for (var j = 1; j <= k; j++) {
                    xStations.push(Geometry.round(bay.x1 + (bay.dx * j) / (k + 1), decimals));
                }
            }
        }

        var crossBeams = [];
        var crossSplitX = [];
        var crossSplitZ = [];
        if (hasCustom && Array.isArray(bayOverride.crossBeams)) {
            bayOverride.crossBeams.forEach(function (cb, cIdx) {
                if (!cb || (cb.dir !== 'X' && cb.dir !== 'Z')) return;
                var pos = Geometry.round(Number(cb.posM) * mToUnit, decimals);
                var sA = Geometry.round(Number(cb.startM) * mToUnit, decimals);
                var sB = Geometry.round(Number(cb.endM) * mToUnit, decimals);
                if (!isFinite(pos) || !isFinite(sA) || !isFinite(sB)) return;
                var lo = Math.min(sA, sB);
                var hi = Math.max(sA, sB);
                if (cb.dir === 'Z') {
                    // Runs along Z at fixed X=pos, spanning z in [lo, hi]
                    if (pos <= bay.x1 + tol || pos >= bay.x2 - tol) return;
                    lo = Math.max(bay.z1, lo);
                    hi = Math.min(bay.z2, hi);
                    if (hi - lo <= tol) return;
                    crossBeams.push({
                        id: cb.id || ('cb_' + cIdx),
                        dir: 'Z', pos: pos, start: lo, end: hi,
                        widthMm: Number(cb.widthMm) > 0 ? Number(cb.widthMm) : 0,
                        depthMm: Number(cb.depthMm) > 0 ? Number(cb.depthMm) : 0
                    });
                    crossSplitX.push(pos);
                    if (lo > bay.z1 + tol && lo < bay.z2 - tol) crossSplitZ.push(lo);
                    if (hi > bay.z1 + tol && hi < bay.z2 - tol) crossSplitZ.push(hi);
                } else {
                    // Runs along X at fixed Z=pos, spanning x in [lo, hi]
                    if (pos <= bay.z1 + tol || pos >= bay.z2 - tol) return;
                    lo = Math.max(bay.x1, lo);
                    hi = Math.min(bay.x2, hi);
                    if (hi - lo <= tol) return;
                    crossBeams.push({
                        id: cb.id || ('cb_' + cIdx),
                        dir: 'X', pos: pos, start: lo, end: hi,
                        widthMm: Number(cb.widthMm) > 0 ? Number(cb.widthMm) : 0,
                        depthMm: Number(cb.depthMm) > 0 ? Number(cb.depthMm) : 0
                    });
                    crossSplitZ.push(pos);
                    if (lo > bay.x1 + tol && lo < bay.x2 - tol) crossSplitX.push(lo);
                    if (hi > bay.x1 + tol && hi < bay.x2 - tol) crossSplitX.push(hi);
                }
            });
        }

        return {
            xStations: xStations,
            zStations: zStations,
            dir: dir,
            crossBeams: crossBeams,
            crossSplitX: uniqueSorted(crossSplitX, decimals),
            crossSplitZ: uniqueSorted(crossSplitZ, decimals),
            isCustom: hasCustom,
            autoEval: autoPlan || null
        };
    }

    MemberGenerator.getBaySecondaryPlan = getBaySecondaryPlan;

    // Resolve Live Load (kN/m²) acting on a specific (level, bay) from Tab 4 Loadings
    // Returns { llKnM2, hasLoad, source } — if no load entered, returns hasLoad: false, llKnM2: 0 (caller assumes Normal <= 5 kN/m²)
    MemberGenerator.resolveBayLiveLoad = function (project, level, bay, lengthUnit) {
        var toM = (lengthUnit === 'MILLIMETER') ? 0.001 : 1.0;
        var liveObj = project && project.loadings && project.loadings.live;
        var lc = liveObj && liveObj.calc;
        if (!lc || !level || level.category === 'plinth' || level.category === 'founding' || isTieCategory(level.category)) {
            return { llKnM2: 0, hasLoad: false, source: 'Default (Normal)' };
        }
        var lr = (typeof LoadingGenerator !== 'undefined' && LoadingGenerator.computeLiveLoads)
            ? LoadingGenerator.computeLiveLoads(lc)
            : { floorTotal: Number(lc.floorLoad) || 0, roofTotal: Number(lc.roofLoad) || 0, ahuLoad: Number(lc.ahuLoad) || 0, machineRoomLoad: Number(lc.machineRoomLoad) || 0, toiletLoad: Number(lc.toiletLoad) || 0, floorExtras: [], roofExtras: [] };
        var isRoof = (level.category === 'roof');
        var baseLL = isRoof ? (Number(lr.roofTotal) || 0) : (Number(lr.floorTotal) || 0);
        var maxLL = baseLL;
        var src = (baseLL > 0) ? (isRoof ? 'Roof LL' : 'Floor LL') : '';

        // Check special area live load zones overlapping this bay
        var bx1 = Math.min(bay.x1, bay.x2) * toM, bx2 = Math.max(bay.x1, bay.x2) * toM;
        var bz1 = Math.min(bay.z1, bay.z2) * toM, bz2 = Math.max(bay.z1, bay.z2) * toM;
        (Array.isArray(lc.zones) ? lc.zones : []).forEach(function (zn) {
            if (!zn) return;
            if (zn.levelId && zn.levelId !== level.id) return;
            var zx1 = Number(zn.x1) * toM, zx2 = Number(zn.x2) * toM;
            var zz1 = Number(zn.z1) * toM, zz2 = Number(zn.z2) * toM;
            if (![zx1, zx2, zz1, zz2].every(isFinite) || zx2 <= zx1 || zz2 <= zz1) return;
            // Require meaningful overlap with bay interior
            var ovX = Math.min(bx2, zx2) - Math.max(bx1, zx1);
            var ovZ = Math.min(bz2, zz2) - Math.max(bz1, zz1);
            if (ovX <= 0.05 || ovZ <= 0.05) return;
            var zKn = (zn.areaType === 'ahu') ? (Number(lr.ahuLoad) || 0)
                : (zn.areaType === 'machine') ? (Number(lr.machineRoomLoad) || 0)
                : (zn.areaType === 'toilet') ? (Number(lr.toiletLoad) || 0)
                : (typeof zn.areaType === 'string' && zn.areaType.indexOf('extra:') === 0)
                    ? (((lr.floorExtras || []).concat(lr.roofExtras || []).find(function (x) { return x && x.id === zn.areaType.slice(6); }) || {}).loadKnM2 || 0)
                    : (Number(zn.loadKnM2) || 0);
            if (zKn > maxLL) {
                maxLL = zKn;
                src = zn.label || (zn.areaType ? String(zn.areaType).toUpperCase() : 'Zone LL');
            }
        });

        if (maxLL > 0) return { llKnM2: maxLL, hasLoad: true, source: src };
        return { llKnM2: 0, hasLoad: false, source: 'Default Normal (no LL entered)' };
    };

    // IS 456:2000 Annex D + User Secondary Beam Criteria based on lx, ly, and Live Load (Normal <= 5 vs Heavy > 5 kN/m²)
    MemberGenerator.evaluateAutoSecondaryBay = function (bay, level, project, lengthUnit) {
        var toM = (lengthUnit === 'MILLIMETER') ? 0.001 : 1.0;
        var opt = (project && project.options) || {};
        var dxM = Math.abs(bay.dx) * toM;
        var dzM = Math.abs(bay.dz) * toM;
        var lx = Math.min(dxM, dzM);
        var ly = Math.max(dxM, dzM);
        var ratio = (lx > 1e-6) ? (ly / lx) : 1;

        var llInfo = MemberGenerator.resolveBayLiveLoad(project, level, bay, lengthUnit);
        var loadClass = (llInfo.hasLoad && llInfo.llKnM2 > 5.0) ? 'heavy' : 'normal';

        function classifySlab(s, l) {
            return ((l / Math.max(s, 1e-6)) > 2.0 + 1e-6) ? 'One-Way' : 'Two-Way';
        }
        function passesRule(s, l, cls) {
            var isOneWay = ((l / Math.max(s, 1e-6)) > 2.0 + 1e-6);
            if (cls === 'heavy') {
                return isOneWay ? (s <= 3.0 + 1e-6) : (s <= 3.0 + 1e-6 || (s <= 4.5 + 1e-6 && l <= 5.5 + 1e-6));
            }
            return isOneWay ? (s <= 4.0 + 1e-6) : (s <= 4.0 + 1e-6 || (s <= 6.0 + 1e-6 && l <= 7.0 + 1e-6));
        }

        var initClass = classifySlab(lx, ly);
        var initPass = passesRule(lx, ly, loadClass);
        var N = 1;
        if (!initPass) {
            for (var nTry = 2; nTry <= 20; nTry++) {
                var subS = Math.min(lx, ly / nTry);
                var subL = Math.max(lx, ly / nTry);
                if (passesRule(subS, subL, loadClass)) { N = nTry; break; }
                N = nTry;
            }
        }
        var secCount = N - 1;
        var spacingM = ly / N;
        var subShort = Math.min(lx, spacingM);
        var subLong = Math.max(lx, spacingM);
        var subClass = classifySlab(subShort, subLong);
        var tie = (opt.autoSecTieBreaker === 'Z') ? 'Z' : 'X';
        var dir = null;
        if (secCount > 0) {
            // Span secondary beams along shorter side (lx), dividing longer side (ly)
            if (Math.abs(dxM - dzM) < 0.005) dir = tie;
            else dir = (dxM < dzM) ? 'X' : 'Z';
        }

        // Advisory warnings (no silent failures)
        var warnings = [];
        if (!llInfo.hasLoad) warnings.push('No LL entered → Normal assumed');
        if (secCount > 0 && lx > 7.0) warnings.push('Sec. beam span ' + lx.toFixed(2) + ' m > 7.0 m (check depth/col)');
        var slabThkMm = (level && level.slabThicknessMm > 0)
            ? Number(level.slabThicknessMm)
            : ((level && level.category === 'roof')
                ? (Number(project && project.slabs && project.slabs.roofThickness) || 125)
                : (Number(project && project.slabs && project.slabs.floorThickness) || 150));
        if (level && level.hasSlab && slabThkMm > 25) {
            var effDM = (slabThkMm - 25) / 1000.0;
            var spanD = subShort / effDM;
            if (spanD > 32) {
                warnings.push('Check slab thk (' + Math.round(slabThkMm) + ' mm): s/d=' + spanD.toFixed(1));
            }
        }

        return {
            bayId: bay.id,
            levelId: level ? level.id : '',
            levelName: level ? level.name : '',
            lx: Geometry.round(lx, 3),
            ly: Geometry.round(ly, 3),
            ratio: Geometry.round(ratio, 2),
            initClass: initClass,
            initPass: initPass,
            llKnM2: Geometry.round(llInfo.llKnM2, 2),
            hasLoad: llInfo.hasLoad,
            loadSource: llInfo.source,
            loadClass: loadClass,
            N: N,
            secCount: secCount,
            spacingM: Geometry.round(spacingM, 3),
            dir: dir,
            subShort: Geometry.round(subShort, 3),
            subLong: Geometry.round(subLong, 3),
            subClass: subClass,
            warnings: warnings
        };
    };

    function isTieCategory(cat) {
        return cat === 'tie_below' || cat === 'tie_above';
    }

    // Compute per-level bay mesh & secondary beam layout (shared cleanly with PlateGenerator!)
    // Resolve effective secondary beam count per bay for a given structural level (per-level override or global default)
    MemberGenerator.resolveSecCountForLevel = function (level, opt) {
        var o = opt || {};
        var ovs = o.levelSecCountOverrides || {};
        if (level && level.id && ovs[level.id] !== undefined && ovs[level.id] !== null && ovs[level.id] !== '') {
            var n = parseInt(ovs[level.id], 10);
            if (isFinite(n) && n >= 0) return n;
        }
        var defN = parseInt(o.secondaryCountPerBay, 10);
        return (isFinite(defN) && defN >= 0) ? defN : 1;
    };

    // Resolve Floor / Slab Opening definitions (grid intersections -> bounding cutout rectangles)
    MemberGenerator.resolveSlabOpenings = function (project, grid) {
        var opt = (project && project.options) || {};
        var raw = opt.slabOpenings || [];
        if (!Array.isArray(raw) || raw.length === 0) return [];
        var out = [];
        raw.forEach(function (op, idx) {
            if (!op || op.enabled === false) return;
            var pts = [];
            var isCoordMode = (op.coordMode === 'coords');
            if (isCoordMode) {
                (Array.isArray(op.corners) ? op.corners : []).forEach(function (c) {
                    if (!c) return;
                    var cx = Number(c.x), cz = Number(c.z);
                    if (c.x !== '' && c.x !== null && c.x !== undefined &&
                        c.z !== '' && c.z !== null && c.z !== undefined &&
                        isFinite(cx) && isFinite(cz)) {
                        pts.push({ x: cx, z: cz });
                    }
                });
                if (pts.length < 2) return;
            } else {
                var tokens = String(op.intersections || '').split(/[\n,;]+/).map(function (s) { return s.trim(); }).filter(Boolean);
                if (tokens.length < 2) return;
                tokens.forEach(function (tok) {
                    var hits = Geometry.resolveGridLocations(tok, grid);
                    hits.forEach(function (h) { pts.push(h); });
                });
                if (pts.length < 2) return;
            }
            var xMin = Infinity, xMax = -Infinity, zMin = Infinity, zMax = -Infinity;
            pts.forEach(function (p) {
                if (p.x < xMin) xMin = p.x;
                if (p.x > xMax) xMax = p.x;
                if (p.z < zMin) zMin = p.z;
                if (p.z > zMax) zMax = p.z;
            });
            if (xMax - xMin < 1e-4 || zMax - zMin < 1e-4) return;
            out.push({
                id: op.id || ('op_' + idx),
                name: (op.name && String(op.name).trim()) ? String(op.name).trim() : ('Opening ' + (idx + 1)),
                xMin: xMin,
                xMax: xMax,
                zMin: zMin,
                zMax: zMax,
                isCoordMode: isCoordMode,
                scope: op.scope || 'all_floors_roofs',
                levelNames: String(op.levelNames || '').split(/[,;]+/).map(function (s) { return s.trim().toUpperCase(); }).filter(Boolean),
                removeInteriorCols: op.removeInteriorCols !== false
            });
        });
        return out;
    };

    MemberGenerator.levelMatchesOpening = function (lv, op) {
        if (!lv || !op || lv.category === 'founding') return false;
        if (op.scope === 'all_levels') return true;
        if (op.scope === 'floors_only') return lv.category === 'floor' || lv.category === 'additional';
        if (op.scope === 'specific') {
            if (!op.levelNames || op.levelNames.length === 0) return false;
            var nm = String(lv.name || '').trim().toUpperCase();
            return op.levelNames.some(function (tok) { return nm === tok || nm.indexOf(tok) !== -1; });
        }
        // Default: 'all_floors_roofs'
        return lv.category === 'floor' || lv.category === 'roof' || lv.category === 'additional';
    };

    // Point-in-polygon test in XZ plane (inclusive of polygon vertices and edges within tol)
    function pointOnSeg2D(px, pz, x1, z1, x2, z2, tol) {
        var dx = x2 - x1, dz = z2 - z1;
        var len2 = dx * dx + dz * dz;
        if (len2 < 1e-12) return Math.hypot(px - x1, pz - z1) <= tol;
        var t = Math.max(0, Math.min(1, ((px - x1) * dx + (pz - z1) * dz) / len2));
        return Math.hypot(px - (x1 + t * dx), pz - (z1 + t * dz)) <= tol;
    }

    MemberGenerator.pointInPolygonXZ = function (px, pz, poly, tol) {
        if (!Array.isArray(poly) || poly.length < 3) return false;
        var eps = (tol !== undefined) ? tol : 1e-4;
        for (var e = 0, ej = poly.length - 1; e < poly.length; ej = e++) {
            if (pointOnSeg2D(px, pz, poly[ej].x, poly[ej].z, poly[e].x, poly[e].z, eps)) return true;
        }
        var inside = false;
        for (var i = 0, j = poly.length - 1; i < poly.length; j = i++) {
            var xi = poly[i].x, zi = poly[i].z;
            var xj = poly[j].x, zj = poly[j].z;
            var intersect = ((zi > pz) !== (zj > pz)) &&
                (px < ((xj - xi) * (pz - zi)) / ((zj - zi) || 1e-12) + xi);
            if (intersect) inside = !inside;
        }
        return inside;
    };

    // Resolve an optional arbitrary/zig-zag floor or roof shape (polygon of grid points OR toggled bays)
    MemberGenerator.resolveLevelShape = function (level, grid) {
        if (!level || !grid || !Array.isArray(grid.bays) || grid.bays.length === 0) return null;
        var mode = level.shapeMode || (Array.isArray(level.rangePolygon) && level.rangePolygon.length >= 3 ? 'polygon' : (Array.isArray(level.rangeBays) && level.rangeBays.length > 0 ? 'bays' : null));
        if (!mode) return null;
        var tol = (grid.unit === 'MILLIMETER') ? 1.0 : 1e-3;
        var allowedBaySet = Object.create(null);
        var allowedGridPtSet = Object.create(null);
        var polyPts = [];
        var includedCount = 0;

        if (mode === 'polygon') {
            var polyListRaw = [];
            if (Array.isArray(level.rangePolygons) && level.rangePolygons.length > 0) {
                level.rangePolygons.forEach(function (arr) {
                    if (Array.isArray(arr) && arr.length >= 3) polyListRaw.push(arr);
                });
            }
            if (polyListRaw.length === 0 && Array.isArray(level.rangePolygon) && level.rangePolygon.length >= 3) {
                polyListRaw.push(level.rangePolygon);
            }
            if (polyListRaw.length === 0) return null;
            var allResolvedPolys = [];
            polyListRaw.forEach(function (rawPoly) {
                var pts = [];
                rawPoly.forEach(function (tok) {
                    var hits = Geometry.resolveGridLocations(String(tok || '').trim(), grid);
                    if (hits && hits.length > 0) pts.push({ x: hits[0].x, z: hits[0].z, label: String(tok || '').trim() });
                });
                if (pts.length >= 3) {
                    allResolvedPolys.push(pts);
                    if (polyPts.length === 0) polyPts = pts;
                }
            });
            if (allResolvedPolys.length === 0) return null;
            for (var bi = 0; bi < grid.bays.length; bi++) {
                var bay = grid.bays[bi];
                var cx = (bay.x1 + bay.x2) * 0.5;
                var cz = (bay.z1 + bay.z2) * 0.5;
                var inAny = allResolvedPolys.some(function (pts) {
                    return MemberGenerator.pointInPolygonXZ(cx, cz, pts, tol);
                });
                if (inAny) {
                    allowedBaySet[bay.ix + ',' + bay.iz] = true;
                    allowedGridPtSet[bay.ix + ',' + bay.iz] = true;
                    allowedGridPtSet[(bay.ix + 1) + ',' + bay.iz] = true;
                    allowedGridPtSet[bay.ix + ',' + (bay.iz + 1)] = true;
                    allowedGridPtSet[(bay.ix + 1) + ',' + (bay.iz + 1)] = true;
                    includedCount++;
                }
            }
        } else if (mode === 'bays') {
            var rawBays = Array.isArray(level.rangeBays) ? level.rangeBays : [];
            if (rawBays.length === 0) return null;
            var bayKeySet = Object.create(null);
            rawBays.forEach(function (tk) { bayKeySet[String(tk || '').trim()] = true; });
            for (var bj = 0; bj < grid.bays.length; bj++) {
                var b2 = grid.bays[bj];
                var lblKey = grid.xLabels[b2.ix] + '|' + grid.zLabels[b2.iz];
                var idxKey = b2.ix + ',' + b2.iz;
                if (bayKeySet[lblKey] || bayKeySet[idxKey]) {
                    allowedBaySet[idxKey] = true;
                    allowedGridPtSet[b2.ix + ',' + b2.iz] = true;
                    allowedGridPtSet[(b2.ix + 1) + ',' + b2.iz] = true;
                    allowedGridPtSet[b2.ix + ',' + (b2.iz + 1)] = true;
                    allowedGridPtSet[(b2.ix + 1) + ',' + (b2.iz + 1)] = true;
                    includedCount++;
                }
            }
        } else {
            return null;
        }

        if (includedCount === 0) return null;
        var ixMin = Infinity, ixMax = -Infinity, izMin = Infinity, izMax = -Infinity;
        Object.keys(allowedBaySet).forEach(function (k) {
            var parts = k.split(',');
            var ix = parseInt(parts[0], 10), iz = parseInt(parts[1], 10);
            if (ix < ixMin) ixMin = ix;
            if (ix + 1 > ixMax) ixMax = ix + 1;
            if (iz < izMin) izMin = iz;
            if (iz + 1 > izMax) izMax = iz + 1;
        });
        return {
            mode: mode,
            pts: polyPts,
            allowedBaySet: allowedBaySet,
            allowedGridPtSet: allowedGridPtSet,
            includedCount: includedCount,
            ixMin: ixMin,
            ixMax: ixMax,
            izMin: izMin,
            izMax: izMax,
            hasXEdge: function (ix, iz) { return Boolean(allowedBaySet[ix + ',' + (iz - 1)] || allowedBaySet[ix + ',' + iz]); },
            hasZEdge: function (ix, iz) { return Boolean(allowedBaySet[(ix - 1) + ',' + iz] || allowedBaySet[ix + ',' + iz]); }
        };
    };

    MemberGenerator.computeLevelPlan = function (project, grid, level) {
        var opt = project.options || {};
        var slabs = project.slabs || {};
        var dec = grid.unit === 'MILLIMETER' ? 1 : 4;
        var isTieLv = isTieCategory(level.category);
        var doSec = Boolean(!isTieLv && opt.genSecBeams && level.hasBeams && opt.beamArrangement);
        if (level.category === 'plinth' && !opt.includePlinthSecondaryBeams) {
            doSec = false;
        }
        var isSlabAllowed = Boolean(!isTieLv && level.hasSlab && level.category !== 'plinth');
        var doSlabMesh = Boolean(slabs.mode === 'plates' && isSlabAllowed && Number(slabs.meshSize) > 0);
        var doSlabPanels = Boolean(slabs.mode === 'panels' && isSlabAllowed);
        var doSlab = doSlabMesh || doSlabPanels;
        var meshSize = doSlabMesh ? Number(slabs.meshSize) : 0;

        // Per-level optional X / Z grid range OR arbitrary zig-zag polygon/bay shape (floors, roofs & additional levels only)
        var allowGridRange = !isTieLv && level.category !== 'plinth' && level.category !== 'founding';
        var customShape = (allowGridRange && MemberGenerator.resolveLevelShape) ? MemberGenerator.resolveLevelShape(level, grid) : null;
        var xRng = (!customShape && allowGridRange && Geometry.parseGridRangeIndices) ? Geometry.parseGridRangeIndices(level.xRange, grid.xLabels) : null;
        var zRng = (!customShape && allowGridRange && Geometry.parseGridRangeIndices) ? Geometry.parseGridRangeIndices(level.zRange, grid.zLabels) : null;
        var ixMin = customShape ? customShape.ixMin : (xRng ? xRng.minIdx : 0);
        var ixMax = customShape ? customShape.ixMax : (xRng ? xRng.maxIdx : (grid.xCoords.length - 1));
        var izMin = customShape ? customShape.izMin : (zRng ? zRng.minIdx : 0);
        var izMax = customShape ? customShape.izMax : (zRng ? zRng.maxIdx : (grid.zCoords.length - 1));

        // Global gridline split coordinates (for T-junctions & optional slab mesh splitting)
        var xLineSplits = grid.xCoords.map(function () { return []; });
        var zLineSplits = grid.zCoords.map(function () { return []; });

        var bayPlans = [];
        var bayDirOvs = opt.baySecDirOverrides || {};
        var baySecOvs = opt.baySecOverrides || {};
        var resolvedOpenings = MemberGenerator.resolveSlabOpenings(project, grid);
        var opTol = (grid.unit === 'MILLIMETER') ? 1.0 : 1e-3;
        for (var b = 0; b < grid.bays.length; b++) {
            var bay = grid.bays[b];
            // Skip bays outside the level's optional zig-zag shape or X / Z grid range
            if (customShape) {
                if (!customShape.allowedBaySet[bay.ix + ',' + bay.iz]) continue;
            } else if (bay.ix < ixMin || bay.ix >= ixMax || bay.iz < izMin || bay.iz >= izMax) {
                continue;
            }
            // Skip bay ONLY when wholly covered by an opening; partially-cut bays trim around the exact cutout below!
            var fullyInOpening = resolvedOpenings.some(function (op) {
                return MemberGenerator.levelMatchesOpening(level, op) &&
                       bay.x1 >= op.xMin - opTol && bay.x2 <= op.xMax + opTol &&
                       bay.z1 >= op.zMin - opTol && bay.z2 <= op.zMax + opTol;
            });
            if (fullyInOpening) continue;
            var bKey = MemberGenerator.bayKey(level.elevation, bay.x1, bay.z1, bay.x2, bay.z2, grid.unit);
            var ovDir = bayDirOvs[bKey] || null;
            var bayOv = baySecOvs[bKey] || null;
            var allowSecHere = (!isTieLv && !(level.category === 'plinth' && !opt.includePlinthSecondaryBeams)) || Boolean(bayOv);
            var lvSecCnt = MemberGenerator.resolveSecCountForLevel(level, opt);
            var autoEval = (opt.beamArrangement === 'sec_auto_is456' && allowSecHere && !bayOv)
                ? MemberGenerator.evaluateAutoSecondaryBay(bay, level, project, grid.unit)
                : null;
            var sec = (allowSecHere && (doSec || bayOv)) ? getBaySecondaryPlan(bay, opt.beamArrangement, lvSecCnt, dec, ovDir, bayOv, grid.unit, autoEval) : { xStations: [], zStations: [], dir: null, crossBeams: [], crossSplitX: [], crossSplitZ: [], isCustom: false, autoEval: autoEval };

            // Register secondary beam endpoints on adjacent gridlines (T-junction splits)
            if (opt.splitMainAtSecondary !== false) {
                sec.zStations.forEach(function (zv) {
                    xLineSplits[bay.ix].push(zv);
                    xLineSplits[bay.ix + 1].push(zv);
                });
                sec.xStations.forEach(function (xv) {
                    zLineSplits[bay.iz].push(xv);
                    zLineSplits[bay.iz + 1].push(xv);
                });
                (sec.crossBeams || []).forEach(function (cb) {
                    if (cb.dir === 'Z') {
                        if (Math.abs(cb.start - bay.z1) < 1e-4) zLineSplits[bay.iz].push(cb.pos);
                        if (Math.abs(cb.end - bay.z2) < 1e-4) zLineSplits[bay.iz + 1].push(cb.pos);
                    } else {
                        if (Math.abs(cb.start - bay.x1) < 1e-4) xLineSplits[bay.ix].push(cb.pos);
                        if (Math.abs(cb.end - bay.x2) < 1e-4) xLineSplits[bay.ix + 1].push(cb.pos);
                    }
                });
            }

            // Build plate gridlines inside bay, strictly incorporating secondary, cross beam & partial-opening cutout edges
            var meshXs = [bay.x1, bay.x2];
            var meshZs = [bay.z1, bay.z2];
            (sec.crossSplitX || []).forEach(function (xv) { meshXs.push(xv); });
            (sec.crossSplitZ || []).forEach(function (zv) { meshZs.push(zv); });
            resolvedOpenings.forEach(function (op) {
                if (!MemberGenerator.levelMatchesOpening(level, op)) return;
                // Only inject cut edges if this opening actually overlaps the interior of this bay
                if (op.xMax <= bay.x1 + opTol || op.xMin >= bay.x2 - opTol ||
                    op.zMax <= bay.z1 + opTol || op.zMin >= bay.z2 - opTol) return;
                if (op.xMin > bay.x1 + opTol && op.xMin < bay.x2 - opTol) meshXs.push(op.xMin);
                if (op.xMax > bay.x1 + opTol && op.xMax < bay.x2 - opTol) meshXs.push(op.xMax);
                if (op.zMin > bay.z1 + opTol && op.zMin < bay.z2 - opTol) meshZs.push(op.zMin);
                if (op.zMax > bay.z1 + opTol && op.zMax < bay.z2 - opTol) meshZs.push(op.zMax);
            });
            if (doSlabMesh) {
                sec.xStations.forEach(function (xv) { meshXs.push(xv); });
                sec.zStations.forEach(function (zv) { meshZs.push(zv); });
                var uniqBaseX = uniqueSorted(meshXs, dec);
                var uniqBaseZ = uniqueSorted(meshZs, dec);
                var subX = [];
                var subZ = [];
                for (var ix = 0; ix < uniqBaseX.length - 1; ix++) {
                    subdivideSpan(uniqBaseX[ix], uniqBaseX[ix + 1], meshSize, dec).forEach(function (v) { subX.push(v); });
                }
                for (var iz = 0; iz < uniqBaseZ.length - 1; iz++) {
                    subdivideSpan(uniqBaseZ[iz], uniqBaseZ[iz + 1], meshSize, dec).forEach(function (v) { subZ.push(v); });
                }
                meshXs = uniqueSorted(subX, dec);
                meshZs = uniqueSorted(subZ, dec);

                if (slabs.splitBeamsAtMesh !== false) {
                    meshZs.forEach(function (zv) {
                        if (zv > bay.z1 + 1e-6 && zv < bay.z2 - 1e-6) {
                            xLineSplits[bay.ix].push(zv);
                            xLineSplits[bay.ix + 1].push(zv);
                        }
                    });
                    meshXs.forEach(function (xv) {
                        if (xv > bay.x1 + 1e-6 && xv < bay.x2 - 1e-6) {
                            zLineSplits[bay.iz].push(xv);
                            zLineSplits[bay.iz + 1].push(xv);
                        }
                    });
                }
            } else {
                meshXs = uniqueSorted(meshXs.concat(sec.xStations), dec);
                meshZs = uniqueSorted(meshZs.concat(sec.zStations), dec);
            }

            bayPlans.push({
                bay: bay,
                bayKey: bKey,
                sec: sec,
                meshXs: meshXs,
                meshZs: meshZs,
                doSlab: doSlab
            });
        }

        return {
            level: level,
            customShape: customShape,
            xRange: { minIdx: ixMin, maxIdx: ixMax },
            zRange: { minIdx: izMin, maxIdx: izMax },
            bayPlans: bayPlans,
            xLineSplits: xLineSplits.map(function (arr) { return uniqueSorted(arr, dec); }),
            zLineSplits: zLineSplits.map(function (arr) { return uniqueSorted(arr, dec); })
        };
    };

    // Unit-independent canonical geometric key (normalized to meters, 4 decimals = 0.1 mm)
    MemberGenerator.memberGeomKey = function (n1, n2, lengthUnit) {
        var s = (lengthUnit === 'MILLIMETER') ? 0.001 : 1.0;
        var k1 = Geometry.coordKey(n1.x * s, n1.y * s, n1.z * s, 4);
        var k2 = Geometry.coordKey(n2.x * s, n2.y * s, n2.z * s, 4);
        return (k1 <= k2) ? (k1 + '->' + k2) : (k2 + '->' + k1);
    };

    MemberGenerator.generate = function (project, grid, nodeRegistry) {
        var opt = project.options || {};
        var dec = grid.unit === 'MILLIMETER' ? 1 : 4;
        var nextMemId = Math.max(1, parseInt(opt.startMemberId, 10) || 1);
        var members = [];
        var usedPairKeys = Object.create(null);
        var levelPlans = {};

        var excludedCols = parseList(opt.excludeColumns);
        var excludedBeams = parseList(opt.excludeBeams);
        var excludedGeomKeys = Object.create(null);
        (opt.excludedMemberItems || []).forEach(function (it) {
            if (it && it.key) excludedGeomKeys[it.key] = true;
        });
        var betaOverrideByKey = Object.create(null);
        (opt.memberBetaOverrides || []).forEach(function (ov) {
            if (ov && ov.key && isFinite(Number(ov.beta))) {
                betaOverrideByKey[ov.key] = Geometry.round(Number(ov.beta), 2);
            }
        });
        var offsetOverrideByKey = Object.create(null);
        (opt.memberOffsets || []).forEach(function (ov) {
            if (ov && ov.key && (ov.startM || ov.endM)) {
                offsetOverrideByKey[ov.key] = ov;
            }
        });
        var sizeOverrideByKey = Object.create(null);
        (opt.memberSizeOverrides || []).forEach(function (ov) {
            if (ov && ov.key) sizeOverrideByKey[ov.key] = ov;
        });
        var kindOverrideByKey = Object.create(null);
        (opt.memberKindOverrides || []).forEach(function (ov) {
            if (ov && ov.key && (ov.kind === 'main_beam' || ov.kind === 'secondary_beam' || ov.kind === 'additional_beam')) {
                kindOverrideByKey[ov.key] = ov.kind;
            }
        });

        var levels = grid.activeLevels;
        var lowestElev = levels.length > 0 ? levels[0].elevation : null;

        function addMember(n1, n2, data) {
            if (!n1 || !n2 || n1.id === n2.id) return null;
            var len = Geometry.dist3D(n1, n2);
            if (len < 1e-5) return null;
            var geomKey = MemberGenerator.memberGeomKey(n1, n2, grid.unit);
            if (excludedGeomKeys[geomKey]) return null;
            var lo = Math.min(n1.id, n2.id);
            var hi = Math.max(n1.id, n2.id);
            var pairKey = lo + '-' + hi;
            if (usedPairKeys[pairKey]) return null;
            usedPairKeys[pairKey] = true;

            var effectiveBeta = (betaOverrideByKey[geomKey] !== undefined)
                ? betaOverrideByKey[geomKey]
                : (data.beta || 0);
            var effKind = data.kind;
            var hasKindOv = false;
            if (data.kind !== 'column' && kindOverrideByKey[geomKey]) {
                effKind = kindOverrideByKey[geomKey];
                hasKindOv = true;
            }
            var szOv = sizeOverrideByKey[geomKey];
            var effW = data.widthMm || 0;
            var effD = data.depthMm || 0;
            var effDimX = data.dimXMm || 0;
            var effDimZ = data.dimZMm || 0;
            var effShape = (data.kind === 'column' && data.shape === 'circular') ? 'circular' : 'rectangular';
            var effDiaMm = (effShape === 'circular') ? (Number(data.diaMm || effDimX) || 0) : 0;
            var hasSzOv = false;
            if (szOv) {
                if (data.kind === 'column' && szOv.shape === 'circular' && Number(szOv.diaMm || szOv.dimXMm) > 0) {
                    effShape = 'circular';
                    effDiaMm = Number(szOv.diaMm || szOv.dimXMm);
                    effDimX = effDiaMm;
                    effDimZ = effDiaMm;
                    hasSzOv = true;
                } else if (data.kind === 'column' && Number(szOv.dimXMm) > 0 && Number(szOv.dimZMm) > 0) {
                    effShape = 'rectangular';
                    effDiaMm = 0;
                    effDimX = Number(szOv.dimXMm);
                    effDimZ = Number(szOv.dimZMm);
                    hasSzOv = true;
                } else if (data.kind !== 'column' && Number(szOv.widthMm) > 0 && Number(szOv.depthMm) > 0) {
                    effW = Number(szOv.widthMm);
                    effD = Number(szOv.depthMm);
                    hasSzOv = true;
                }
            }

            var offOv = offsetOverrideByKey[geomKey] || null;
            var offStartM = null, offEndM = null, offMode = '';
            if (offOv) {
                var mScaleOff = (grid.unit === 'MILLIMETER') ? 0.001 : 1.0;
                var n1Ck = Geometry.coordKey(n1.x * mScaleOff, n1.y * mScaleOff, n1.z * mScaleOff, 4);
                var flipOff = (offOv.n1Key && offOv.n1Key !== n1Ck);
                var rawS = flipOff ? offOv.endM : offOv.startM;
                var rawE = flipOff ? offOv.startM : offOv.endM;
                offStartM = { x: Number(rawS && rawS.x) || 0, y: Number(rawS && rawS.y) || 0, z: Number(rawS && rawS.z) || 0 };
                offEndM = { x: Number(rawE && rawE.x) || 0, y: Number(rawE && rawE.y) || 0, z: Number(rawE && rawE.z) || 0 };
                offMode = offOv.mode || 'custom';
            }

            var mem = {
                id: nextMemId++,
                n1: n1.id,
                n2: n2.id,
                geomKey: geomKey,
                kind: effKind, // 'column' | 'main_beam' | 'secondary_beam' | 'additional_beam'
                hasKindOverride: hasKindOv,
                levelId: data.levelId || '',
                levelName: data.levelName || '',
                direction: data.direction || '',
                gridInfo: data.gridInfo || '',
                widthMm: effW,
                depthMm: effD,
                dimXMm: effDimX,
                dimZMm: effDimZ,
                shape: (effKind === 'column') ? effShape : 'rectangular',
                diaMm: (effKind === 'column' && effShape === 'circular') ? effDiaMm : 0,
                hasSizeOverride: hasSzOv,
                beta: effectiveBeta,
                offsetStartM: offStartM,
                offsetEndM: offEndM,
                offsetMode: offMode,
                bayKey: data.bayKey || '',
                bayLabel: data.bayLabel || '',
                secRole: data.secRole || '',
                secId: data.secId || '',
                secPos: (data.secPos !== undefined && data.secPos !== null) ? data.secPos : null,
                secStart: (data.secStart !== undefined && data.secStart !== null) ? data.secStart : null,
                secEnd: (data.secEnd !== undefined && data.secEnd !== null) ? data.secEnd : null,
                length: Geometry.round(len, 4),
                source: data.source || '',
                fromMerge: Boolean(data.fromMerge),
                preferredId: (data.preferredId && isFinite(Number(data.preferredId)) && Number(data.preferredId) > 0) ? Number(data.preferredId) : null,
                cbId: data.cbId || '',
                isCantilever: Boolean(data.isCantilever),
                isCantileverEdge: Boolean(data.isCantileverEdge)
            };
            members.push(mem);
            return mem;
        }

        // Precompute level plans (secondary beams + plate mesh splits + per-level X/Z grid ranges)
        for (var lp = 0; lp < levels.length; lp++) {
            levelPlans[levels[lp].id] = MemberGenerator.computeLevelPlan(project, grid, levels[lp]);
        }

        // Main Roof vs Other Roof (e.g. Staircase / Mumty) column-stopping rules:
        // Only columns within an "Other Roof"'s X/Z grid range continue above the highest Main Roof.
        var mainRoofElev = null;
        for (var mr = 0; mr < levels.length; mr++) {
            if (levels[mr].category === 'roof' && levels[mr].roofType !== 'other') {
                if (mainRoofElev === null || levels[mr].elevation > mainRoofElev) {
                    mainRoofElev = levels[mr].elevation;
                }
            }
        }
        function isOtherRoofAboveMain(lv) {
            return Boolean(
                lv &&
                lv.category === 'roof' &&
                lv.roofType === 'other' &&
                mainRoofElev !== null &&
                lv.elevation > mainRoofElev + 1e-5
            );
        }
        function isGridPtInLevelRange(lv, ix, iz) {
            var plan = levelPlans[lv.id];
            if (!plan) return true;
            if (plan.customShape) {
                return Boolean(plan.customShape.allowedGridPtSet[ix + ',' + iz]);
            }
            var xr = plan.xRange, zr = plan.zRange;
            return (!xr || (ix >= xr.minIdx && ix <= xr.maxIdx)) &&
                   (!zr || (iz >= zr.minIdx && iz <= zr.maxIdx));
        }
        function isColAllowedAtLevel(lv, ix, iz) {
            if (!isOtherRoofAboveMain(lv)) return true;
            return isGridPtInLevelRange(lv, ix, iz);
        }

        var activeOpenings = MemberGenerator.resolveSlabOpenings(project, grid);
        var openTol = (grid.unit === 'MILLIMETER') ? 5.0 : 0.005;
        function isMainBeamOnAnyOpeningPerimeter(lv, dir, fixedCoord, s1, s2) {
            var sLo = Math.min(s1, s2), sHi = Math.max(s1, s2);
            for (var oi = 0; oi < activeOpenings.length; oi++) {
                var op = activeOpenings[oi];
                if (!MemberGenerator.levelMatchesOpening(lv, op)) continue;
                if (dir === 'X') {
                    var onZEdge = Math.abs(fixedCoord - op.zMin) <= openTol || Math.abs(fixedCoord - op.zMax) <= openTol;
                    if (onZEdge && sHi >= op.xMin - openTol && sLo <= op.xMax + openTol) return true;
                } else {
                    var onXEdge = Math.abs(fixedCoord - op.xMin) <= openTol || Math.abs(fixedCoord - op.xMax) <= openTol;
                    if (onXEdge && sHi >= op.zMin - openTol && sLo <= op.zMax + openTol) return true;
                }
            }
            return false;
        }
        function isColOnAnyOpeningPerimeter(lv, xCoord, zCoord) {
            for (var oi = 0; oi < activeOpenings.length; oi++) {
                var op = activeOpenings[oi];
                if (!MemberGenerator.levelMatchesOpening(lv, op)) continue;
                var inXSpan = xCoord >= op.xMin - openTol && xCoord <= op.xMax + openTol;
                var inZSpan = zCoord >= op.zMin - openTol && zCoord <= op.zMax + openTol;
                var onXEdge = Math.abs(xCoord - op.xMin) <= openTol || Math.abs(xCoord - op.xMax) <= openTol;
                var onZEdge = Math.abs(zCoord - op.zMin) <= openTol || Math.abs(zCoord - op.zMax) <= openTol;
                if ((onXEdge && inZSpan) || (onZEdge && inXSpan)) return true;
            }
            return false;
        }
        function isMainBeamInsideOpening(lv, dir, fixedCoord, s1, s2) {
            if (!activeOpenings.length) return false;
            // NEVER delete beams touching or running along the periphery of any opening
            if (isMainBeamOnAnyOpeningPerimeter(lv, dir, fixedCoord, s1, s2)) return false;
            var sLo = Math.min(s1, s2), sHi = Math.max(s1, s2);
            for (var oi = 0; oi < activeOpenings.length; oi++) {
                var op = activeOpenings[oi];
                if (!MemberGenerator.levelMatchesOpening(lv, op)) continue;
                if (dir === 'X') {
                    // Only remove main beam when strictly inside the opening along BOTH axes (wholly contained)
                    if (fixedCoord > op.zMin + openTol && fixedCoord < op.zMax - openTol &&
                        sLo >= op.xMin - openTol && sHi <= op.xMax + openTol) return true;
                } else {
                    if (fixedCoord > op.xMin + openTol && fixedCoord < op.xMax - openTol &&
                        sLo >= op.zMin - openTol && sHi <= op.zMax + openTol) return true;
                }
            }
            return false;
        }
        function isInteriorColInsideOpening(lv, xCoord, zCoord) {
            if (!activeOpenings.length) return false;
            // NEVER delete columns along the periphery of any opening
            if (isColOnAnyOpeningPerimeter(lv, xCoord, zCoord)) return false;
            for (var oi = 0; oi < activeOpenings.length; oi++) {
                var op = activeOpenings[oi];
                if (!op.removeInteriorCols) continue;
                if (!MemberGenerator.levelMatchesOpening(lv, op)) continue;
                if (xCoord > op.xMin + openTol && xCoord < op.xMax - openTol &&
                    zCoord > op.zMin + openTol && zCoord < op.zMax - openTol) return true;
            }
            return false;
        }

        // Precompute primary grid nodes across all active levels (skipping outside Other Roof extents)
        for (var li = 0; li < levels.length; li++) {
            var lv = levels[li];
            var isFounding = (lv.elevation === lowestElev && opt.genSupports && opt.supportType);
            for (var ix = 0; ix < grid.xCoords.length; ix++) {
                for (var iz = 0; iz < grid.zCoords.length; iz++) {
                    if (!isColAllowedAtLevel(lv, ix, iz)) continue;
                    var xLabel = grid.xLabels[ix];
                    var zLabel = grid.zLabels[iz];
                    var colExcluded = isColumnExcluded(excludedCols, xLabel, zLabel);
                    nodeRegistry.getOrCreate(grid.xCoords[ix], lv.elevation, grid.zCoords[iz], {
                        kind: 'primary',
                        gridLabel: xLabel + '-' + zLabel,
                        levelId: lv.id,
                        levelName: lv.name,
                        isSupport: Boolean(isFounding && !colExcluded && opt.genColumns)
                    });
                }
            }
        }

        // Resolve optional base/top elevation overrides for a regular grid column
        function resolveColumnElevRange(xLabel, zLabel) {
            var ovList = opt.columnTopOverrides || [];
            var customBase = null;
            var customTop = null;
            for (var i = 0; i < ovList.length; i++) {
                var ov = ovList[i];
                if (!ov || !Geometry.matchesGridPattern(ov.location, xLabel, zLabel)) continue;
                if (ov.baseElevation !== null && ov.baseElevation !== '' && ov.baseElevation !== undefined && isFinite(Number(ov.baseElevation))) {
                    customBase = Geometry.round(Number(ov.baseElevation), dec);
                }
                if (ov.topElevation !== null && ov.topElevation !== '' && ov.topElevation !== undefined && isFinite(Number(ov.topElevation))) {
                    customTop = Geometry.round(Number(ov.topElevation), dec);
                }
            }
            return { base: customBase, top: customTop };
        }

        function emitColumnsForStory(lvBot, lvTop) {
            if (!opt.genColumns) return;
            var botLevelIdx = levels.indexOf(lvBot);
            for (var ix = 0; ix < grid.xCoords.length; ix++) {
                for (var iz = 0; iz < grid.zCoords.length; iz++) {
                    var xLabel = grid.xLabels[ix];
                    var zLabel = grid.zLabels[iz];
                    if (isColumnExcluded(excludedCols, xLabel, zLabel)) continue;
                    // Stop columns at Main Roof unless this column lies inside this Other Roof's X/Z grid range
                    if (!isColAllowedAtLevel(lvTop, ix, iz)) continue;
                    // Skip interior columns inside a Floor / Slab Opening matching this level
                    if (isInteriorColInsideOpening(lvTop, grid.xCoords[ix], grid.zCoords[iz])) continue;

                    // If lvBot is an intermediate Other Roof that doesn't cover this column, drop down to the
                    // highest valid level below it so the column connects cleanly (no gap across unrelated Mumty roofs)
                    var effBotLv = lvBot;
                    if (isOtherRoofAboveMain(lvBot) && !isColAllowedAtLevel(lvBot, ix, iz)) {
                        for (var bi = botLevelIdx - 1; bi >= 0; bi--) {
                            if (isColAllowedAtLevel(levels[bi], ix, iz)) {
                                effBotLv = levels[bi];
                                break;
                            }
                        }
                    }

                    var storyLabel = effBotLv.name + ' -> ' + lvTop.name;
                    var range = resolveColumnElevRange(xLabel, zLabel);
                    var yBot = effBotLv.elevation;
                    var yTop = lvTop.elevation;
                    if (range.base !== null && yTop <= range.base + 1e-5) continue;
                    if (range.base !== null && yBot < range.base - 1e-5) yBot = range.base;
                    if (range.top !== null && yBot >= range.top - 1e-5) continue;
                    if (range.top !== null && yTop > range.top + 1e-5) yTop = range.top;
                    if (yTop - yBot < 1e-5) continue;

                    var props = resolveColumnProps(project, xLabel, zLabel, storyLabel);
                    var segElevs = splitColElevations(grid.xCoords[ix], grid.zCoords[iz], yBot, yTop);
                    for (var se = 0; se < segElevs.length - 1; se++) {
                        var sy1 = segElevs[se], sy2 = segElevs[se + 1];
                        var nBot = nodeRegistry.getOrCreate(grid.xCoords[ix], sy1, grid.zCoords[iz], {
                            kind: 'primary',
                            gridLabel: xLabel + '-' + zLabel,
                            levelId: se === 0 ? effBotLv.id : 'zone_split',
                            levelName: se === 0 ? effBotLv.name : ('Elev ' + Geometry.fmtNum(sy1, 3))
                        });
                        var nTop = nodeRegistry.getOrCreate(grid.xCoords[ix], sy2, grid.zCoords[iz], {
                            kind: 'primary',
                            gridLabel: xLabel + '-' + zLabel,
                            levelId: se + 1 === segElevs.length - 1 ? lvTop.id : 'zone_split',
                            levelName: se + 1 === segElevs.length - 1 ? lvTop.name : ('Elev ' + Geometry.fmtNum(sy2, 3))
                        });
                        addMember(nBot, nTop, {
                            kind: 'column',
                            levelId: lvTop.id,
                            levelName: (sy2 !== lvTop.elevation || sy1 !== effBotLv.elevation)
                                ? (effBotLv.name + ' (' + Geometry.fmtNum(sy1, 3) + ') -> ' + Geometry.fmtNum(sy2, 3))
                                : storyLabel,
                            direction: 'Y',
                            gridInfo: xLabel + '-' + zLabel,
                            dimXMm: props.dimX,
                            dimZMm: props.dimZ,
                            shape: props.shape,
                            diaMm: props.diaMm,
                            widthMm: props.dimZ,
                            depthMm: props.dimX,
                            beta: props.beta,
                            source: 'Column at ' + xLabel + '-' + zLabel + ' (' + Geometry.fmtNum(sy1, 3) + ' to ' + Geometry.fmtNum(sy2, 3) + ')'
                        });
                    }
                }
            }
        }

        // Resolve raised / partial framing zone column lists & build coordinate-keyed split elevation map
        function resolveZonePoints(columnsStr) {
            var tokens = String(columnsStr || '').split(/[\n,;]+/).map(function (s) { return s.trim(); }).filter(Boolean);
            var pts = [];
            var seen = Object.create(null);
            function pushPt(x, z, label) {
                var key = Geometry.round(x, dec).toFixed(dec) + '|' + Geometry.round(z, dec).toFixed(dec);
                if (!seen[key]) {
                    seen[key] = true;
                    pts.push({ x: Geometry.round(x, dec), z: Geometry.round(z, dec), label: label, xzKey: key });
                }
            }
            var addColsList = opt.additionalColumns || [];
            tokens.forEach(function (tok) {
                // 1. Check main + additional grid location / wildcard (e.g. X2-Z2, AX1-Z2, AX1-Z*)
                var gridHits = Geometry.resolveGridLocations(tok, grid);
                if (gridHits.length > 0) {
                    gridHits.forEach(function (h) { pushPt(h.x, h.z, h.label); });
                    return;
                }
                // 2. Fallback: exact legacy additional column label
                var up = tok.toUpperCase();
                for (var i = 0; i < addColsList.length; i++) {
                    var ac = addColsList[i];
                    var lbl = String(ac.label || ('AC-' + (i + 1))).trim().toUpperCase();
                    if (lbl === up && isFinite(Number(ac.x)) && isFinite(Number(ac.z))) {
                        pushPt(Number(ac.x), Number(ac.z), ac.label || ('AC-' + (i + 1)));
                    }
                }
            });
            return pts;
        }

        var raisedZones = (opt.raisedZones || []).filter(function (rz) {
            return rz && rz.elevation !== null && rz.elevation !== '' && isFinite(Number(rz.elevation));
        });
        var zoneElevsByXZ = Object.create(null);
        var resolvedRaisedZones = raisedZones.map(function (rz, idx) {
            var y = Geometry.round(Number(rz.elevation), dec);
            var pts = resolveZonePoints(rz.columns);
            pts.forEach(function (pt) {
                if (!zoneElevsByXZ[pt.xzKey]) zoneElevsByXZ[pt.xzKey] = [];
                zoneElevsByXZ[pt.xzKey].push(y);
            });
            var xs = uniqueSorted(pts.map(function (p) { return p.x; }), dec);
            var zs = uniqueSorted(pts.map(function (p) { return p.z; }), dec);
            return {
                zone: rz,
                name: (rz.name && String(rz.name).trim()) ? String(rz.name).trim() : ('Raised Zone ' + (idx + 1)),
                elevation: y,
                points: pts,
                xs: xs,
                zs: zs
            };
        });

        function splitColElevations(x, z, yBot, yTop) {
            var xzKey = Geometry.round(x, dec).toFixed(dec) + '|' + Geometry.round(z, dec).toFixed(dec);
            var stations = [Geometry.round(yBot, dec), Geometry.round(yTop, dec)];
            var extras = zoneElevsByXZ[xzKey];
            if (extras) {
                extras.forEach(function (ye) {
                    if (ye > yBot + 1e-5 && ye < yTop - 1e-5) stations.push(ye);
                });
            }
            return uniqueSorted(stations, dec);
        }

        // Extend regular grid columns that rise HIGHER than the highest active structural level
        function emitExtendedColumns() {
            if (!opt.genColumns || levels.length === 0) return;
            var maxRegElev = levels[levels.length - 1].elevation;
            for (var ix = 0; ix < grid.xCoords.length; ix++) {
                for (var iz = 0; iz < grid.zCoords.length; iz++) {
                    var xLabel = grid.xLabels[ix];
                    var zLabel = grid.zLabels[iz];
                    if (isColumnExcluded(excludedCols, xLabel, zLabel)) continue;
                    var range = resolveColumnElevRange(xLabel, zLabel);
                    if (range.top === null || range.top <= maxRegElev + 1e-5) continue;

                    var yStart = (range.base !== null && range.base > maxRegElev) ? range.base : maxRegElev;
                    var yEnd = range.top;
                    if (yEnd - yStart < 1e-5) continue;

                    var colStations = splitColElevations(grid.xCoords[ix], grid.zCoords[iz], yStart, yEnd);
                    for (var cs = 0; cs < colStations.length - 1; cs++) {
                        var cy1 = colStations[cs];
                        var cy2 = colStations[cs + 1];
                        var extLabel = 'Top Extension (' + Geometry.fmtNum(cy1, 3) + ' -> ' + Geometry.fmtNum(cy2, 3) + ')';
                        var props = resolveColumnProps(project, xLabel, zLabel, extLabel);
                        var nBot = nodeRegistry.getOrCreate(grid.xCoords[ix], cy1, grid.zCoords[iz], {
                            kind: 'primary',
                            gridLabel: xLabel + '-' + zLabel,
                            levelName: cs === 0 ? levels[levels.length - 1].name : ('Elev ' + Geometry.fmtNum(cy1, 3))
                        });
                        var nTop = nodeRegistry.getOrCreate(grid.xCoords[ix], cy2, grid.zCoords[iz], {
                            kind: 'primary',
                            gridLabel: xLabel + '-' + zLabel,
                            levelName: 'Elev ' + Geometry.fmtNum(cy2, 3)
                        });
                        addMember(nBot, nTop, {
                            kind: 'column',
                            levelId: 'col_ext',
                            levelName: extLabel,
                            direction: 'Y',
                            gridInfo: xLabel + '-' + zLabel,
                            dimXMm: props.dimX,
                            dimZMm: props.dimZ,
                            shape: props.shape,
                            diaMm: props.diaMm,
                            widthMm: props.dimZ,
                            depthMm: props.dimX,
                            beta: props.beta,
                            source: 'Extended Column at ' + xLabel + '-' + zLabel + ' (' + Geometry.fmtNum(cy1, 3) + ' to ' + Geometry.fmtNum(cy2, 3) + ')'
                        });
                    }
                }
            }
        }

        // Pre-resolve all additional column footprints once (shared by column emitter + auto-framing!)
        var resolvedAddColEntries = [];
        var addColsRaw = opt.additionalColumns || [];
        for (var aci = 0; aci < addColsRaw.length; aci++) {
            var acItem = addColsRaw[aci];
            if (!acItem) continue;
            var ayB = Number(acItem.baseElevation), ayT = Number(acItem.topElevation);
            if (!isFinite(ayB) || !isFinite(ayT) || ayT <= ayB + 1e-5) continue;
            var acDx = Number(acItem.dimX) > 0 ? Number(acItem.dimX) : (Number(project.column.dimX) || 0);
            var acDz = Number(acItem.dimZ) > 0 ? Number(acItem.dimZ) : (Number(project.column.dimZ) || 0);
            var acBeta = (acItem.beta !== '' && acItem.beta !== null && acItem.beta !== undefined && isFinite(Number(acItem.beta)))
                ? Number(acItem.beta)
                : (project.column.orientation === '90' ? 90 : 0);
            var acTargets = Geometry.resolveGridLocations(acItem.label, grid);
            if (acTargets.length === 0) {
                var afx = Number(acItem.x), afz = Number(acItem.z);
                if (!isFinite(afx) || !isFinite(afz)) continue;
                acTargets = [{ x: afx, z: afz, label: (acItem.label && String(acItem.label).trim()) ? String(acItem.label).trim() : ('AC-' + (aci + 1)) }];
            }
            acTargets.forEach(function (tg) {
                var effBase = Geometry.round(ayB, dec);
                var effTop = Geometry.round(ayT, dec);
                // Apply Variable Column Heights overrides to additional columns too!
                var rng = resolveColumnElevRange(tg.xLabel || tg.label, tg.zLabel || '');
                if (rng.base === null && rng.top === null && tg.label) {
                    // Also check direct match against exact additional column label (e.g. "ST-C1")
                    var ovList = opt.columnTopOverrides || [];
                    var tgNorm = Geometry.normGridLabel ? Geometry.normGridLabel(tg.label) : String(tg.label).trim().toUpperCase();
                    for (var oi = 0; oi < ovList.length; oi++) {
                        var ov = ovList[oi];
                        if (!ov || !ov.location) continue;
                        var ovTokens = String(ov.location).split(/[,;]+/).map(function (s) { return Geometry.normGridLabel ? Geometry.normGridLabel(s) : s.trim().toUpperCase(); });
                        if (ovTokens.indexOf(tgNorm) !== -1) {
                            if (ov.baseElevation !== null && ov.baseElevation !== '' && ov.baseElevation !== undefined && isFinite(Number(ov.baseElevation))) {
                                rng.base = Geometry.round(Number(ov.baseElevation), dec);
                            }
                            if (ov.topElevation !== null && ov.topElevation !== '' && ov.topElevation !== undefined && isFinite(Number(ov.topElevation))) {
                                rng.top = Geometry.round(Number(ov.topElevation), dec);
                            }
                        }
                    }
                }
                if (rng.base !== null) effBase = rng.base;
                if (rng.top !== null) effTop = rng.top;
                if (effTop <= effBase + 1e-5) return;

                resolvedAddColEntries.push({
                    x: Geometry.round(tg.x, dec),
                    z: Geometry.round(tg.z, dec),
                    label: tg.label,
                    yBase: effBase,
                    yTop: effTop,
                    dimX: acDx,
                    dimZ: acDz,
                    beta: acBeta,
                    hasSupport: acItem.hasSupport !== false
                });
            });
        }

        // If an additional column lies ON a main gridline, inject its coordinate so main-grid beams split at it!
        if (opt.autoFrameAdditionalCols !== false && resolvedAddColEntries.length > 0) {
            levels.forEach(function (lv) {
                var lpObj = levelPlans[lv.id];
                if (!lpObj) return;
                resolvedAddColEntries.forEach(function (ae) {
                    if (ae.yBase > lv.elevation + 1e-5 || ae.yTop < lv.elevation - 1e-5) return;
                    grid.zCoords.forEach(function (gz, iz) {
                        if (Math.abs(ae.z - gz) < 1e-4 && lpObj.zLineSplits[iz].indexOf(ae.x) === -1) {
                            lpObj.zLineSplits[iz].push(ae.x);
                            lpObj.zLineSplits[iz] = uniqueSorted(lpObj.zLineSplits[iz], dec);
                        }
                    });
                    grid.xCoords.forEach(function (gx, ix) {
                        if (Math.abs(ae.x - gx) < 1e-4 && lpObj.xLineSplits[ix].indexOf(ae.z) === -1) {
                            lpObj.xLineSplits[ix].push(ae.z);
                            lpObj.xLineSplits[ix] = uniqueSorted(lpObj.xLineSplits[ix], dec);
                        }
                    });
                });
            });
        }

        // Additional off-grid / unsymmetric columns (uses pre-resolved footprints)
        function emitAdditionalColumns() {
            if (!opt.genColumns) return;
            for (var i = 0; i < resolvedAddColEntries.length; i++) {
                var ae = resolvedAddColEntries[i];
                var x = ae.x, z = ae.z, lbl = ae.label;
                var yBase = ae.yBase, yTop = ae.yTop;

                // Collect intermediate active structural level elevations + raised zone elevations for true FE node sharing
                var elevStations = splitColElevations(x, z, yBase, yTop);
                levels.forEach(function (lv) {
                    if (lv.elevation > yBase + 1e-5 && lv.elevation < yTop - 1e-5) {
                        elevStations.push(Geometry.round(lv.elevation, dec));
                    }
                });
                elevStations = uniqueSorted(elevStations, dec);

                for (var s = 0; s < elevStations.length - 1; s++) {
                    var ys1 = elevStations[s];
                    var ys2 = elevStations[s + 1];
                    var isBaseNode = (s === 0 && ae.hasSupport && opt.genSupports && opt.supportType);
                    var nBot = nodeRegistry.getOrCreate(x, ys1, z, {
                        kind: 'primary',
                        gridLabel: lbl,
                        levelName: 'Elev ' + Geometry.fmtNum(ys1, 3),
                        isSupport: Boolean(isBaseNode)
                    });
                    var nTop = nodeRegistry.getOrCreate(x, ys2, z, {
                        kind: 'primary',
                        gridLabel: lbl,
                        levelName: 'Elev ' + Geometry.fmtNum(ys2, 3)
                    });
                    addMember(nBot, nTop, {
                        kind: 'column',
                        levelId: 'add_col',
                        levelName: 'Additional (' + Geometry.fmtNum(ys1, 3) + ' -> ' + Geometry.fmtNum(ys2, 3) + ')',
                        direction: 'Y',
                        gridInfo: lbl,
                        dimXMm: ae.dimX,
                        dimZMm: ae.dimZ,
                        widthMm: ae.dimZ,
                        depthMm: ae.dimX,
                        beta: ae.beta,
                        source: 'Additional Column ' + lbl + ' at (' + Geometry.fmtNum(x, 3) + ', ' + Geometry.fmtNum(z, 3) + ')'
                    });
                }
            }
        }

        function emitBeamsForLevel(lv) {
            if (!lv.hasBeams) return;
            var plan = levelPlans[lv.id];
            var slabs = project.slabs || {};
            var isTieLv = isTieCategory(lv.category);
            var isPlinthLv = (lv.category === 'plinth');
            var splitAtMesh = Boolean(!isTieLv && slabs.mode === 'plates' && lv.hasSlab && !isPlinthLv && slabs.splitBeamsAtMesh !== false);
            var ixMin = (plan.xRange) ? plan.xRange.minIdx : 0;
            var ixMax = (plan.xRange) ? plan.xRange.maxIdx : (grid.xCoords.length - 1);
            var izMin = (plan.zRange) ? plan.zRange.minIdx : 0;
            var izMax = (plan.zRange) ? plan.zRange.maxIdx : (grid.zCoords.length - 1);

            // Helper: does an actual emitted column exist at main grid (xCoord, zCoord, lv.elevation)?
            // Checks both grid-label exclusions, variable heights, AND 3D geomKey exclusions!
            var colTouchTol = (grid.unit === 'MILLIMETER') ? 1.0 : 1e-3;
            function hasMainColAtLv(xL, zL, xCoord, zCoord) {
                if (isColumnExcluded(excludedCols, xL, zL)) return false;
                var rng = resolveColumnElevRange(xL, zL);
                var minC = rng.base !== null ? rng.base : levels[0].elevation;
                var maxC = rng.top !== null ? rng.top : levels[levels.length - 1].elevation;
                if (lv.elevation < minC - 1e-5 || lv.elevation > maxC + 1e-5) return false;
                if (xCoord !== undefined && zCoord !== undefined) {
                    for (var cmi = 0; cmi < members.length; cmi++) {
                        var cm = members[cmi];
                        if (cm.kind !== 'column') continue;
                        var ca = nodeRegistry.getById(cm.n1), cb = nodeRegistry.getById(cm.n2);
                        if (!ca || !cb) continue;
                        if (Math.abs(ca.x - xCoord) <= colTouchTol && Math.abs(ca.z - zCoord) <= colTouchTol) {
                            if (Math.abs(ca.y - lv.elevation) <= colTouchTol || Math.abs(cb.y - lv.elevation) <= colTouchTol) {
                                return true;
                            }
                        }
                    }
                    // Also recognize split/custom columns stored in customNodeBeams (emitted in step 4a)
                    var cbList = opt.customNodeBeams || [];
                    var cbMToUChk = (grid.unit === 'MILLIMETER') ? 1000.0 : 1.0;
                    for (var cci = 0; cci < cbList.length; cci++) {
                        var cc = cbList[cci];
                        if (!cc || cc.kind !== 'column' || !cc.n1M || !cc.n2M) continue;
                        var ccx1 = Number(cc.n1M.x) * cbMToUChk, ccz1 = Number(cc.n1M.z) * cbMToUChk;
                        var ccy1 = Number(cc.n1M.y) * cbMToUChk, ccy2 = Number(cc.n2M.y) * cbMToUChk;
                        if (Math.abs(ccx1 - xCoord) <= colTouchTol && Math.abs(ccz1 - zCoord) <= colTouchTol) {
                            if (Math.abs(ccy1 - lv.elevation) <= colTouchTol || Math.abs(ccy2 - lv.elevation) <= colTouchTol) {
                                return true;
                            }
                        }
                    }
                    return false;
                }
                return true;
            }

            // Precompute column existence matrix at this level for fast intersection & span rules
            var colGrid = [];
            for (var cgx = 0; cgx < grid.xCoords.length; cgx++) {
                colGrid[cgx] = [];
                for (var cgz = 0; cgz < grid.zCoords.length; cgz++) {
                    var inLvlShape = plan.customShape
                        ? Boolean(plan.customShape.allowedGridPtSet[cgx + ',' + cgz])
                        : (cgx >= ixMin && cgx <= ixMax && cgz >= izMin && cgz <= izMax);
                    colGrid[cgx][cgz] = inLvlShape
                        ? hasMainColAtLv(grid.xLabels[cgx], grid.zLabels[cgz], grid.xCoords[cgx], grid.zCoords[cgz])
                        : false;
                }
            }

            // Does a perpendicular Z-running main beam genuinely cross grid intersection (ix, iz)?
            function hasCrossZMainBeam(ix, iz) {
                if (isTieLv && ix !== ixMin && ix !== ixMax) return false;
                if (plan.customShape && !plan.customShape.hasZEdge(ix, iz - 1) && !plan.customShape.hasZEdge(ix, iz)) return false;
                var hasBelow = false, hasAbove = false;
                for (var zB = izMin; zB < iz; zB++) { if (colGrid[ix][zB]) { hasBelow = true; break; } }
                for (var zA = iz + 1; zA <= izMax; zA++) { if (colGrid[ix][zA]) { hasAbove = true; break; } }
                return hasBelow && hasAbove;
            }
            // Does a perpendicular X-running main beam genuinely cross grid intersection (ix, iz)?
            function hasCrossXMainBeam(ix, iz) {
                if (isTieLv && iz !== izMin && iz !== izMax) return false;
                if (plan.customShape && !plan.customShape.hasXEdge(ix - 1, iz) && !plan.customShape.hasXEdge(ix, iz)) return false;
                var hasLeft = false, hasRight = false;
                for (var xL = ixMin; xL < ix; xL++) { if (colGrid[xL][iz]) { hasLeft = true; break; } }
                for (var xR = ix + 1; xR <= ixMax; xR++) { if (colGrid[xR][iz]) { hasRight = true; break; } }
                return hasLeft && hasRight;
            }

            // Compute main beam spans along a gridline:
            // - Adjacent remaining columns connect directly (1 bay).
            // - When columns are 2+ bays apart (deleted interior column(s)), each remaining column's
            //   beam STOPS at the first intersection with a crossing perpendicular main beam,
            //   leaving any unsupported middle bay(s) open (no beam).
            // - For zig-zag / arbitrary-shape floors, NEVER emit beam edges across empty notches or courtyards!
            function computeMainBeamSpans(minIdx, maxIdx, hasColFn, hasCrossFn, keepPerimFn, edgeAllowedFn) {
                var segMap = Object.create(null);
                var segs = [];
                function addSeg(a, b) {
                    if (a >= b) return;
                    if (typeof edgeAllowedFn === 'function') {
                        // Split into maximal contiguous allowed sub-runs so concave notches/courtyards stay completely open
                        var runStart = -1;
                        for (var ek = a; ek < b; ek++) {
                            if (edgeAllowedFn(ek)) {
                                if (runStart === -1) runStart = ek;
                            } else if (runStart !== -1) {
                                var rk = runStart + '-' + ek;
                                if (!segMap[rk]) { segMap[rk] = true; segs.push({ i1: runStart, i2: ek }); }
                                runStart = -1;
                            }
                        }
                        if (runStart !== -1) {
                            var rk2 = runStart + '-' + b;
                            if (!segMap[rk2]) { segMap[rk2] = true; segs.push({ i1: runStart, i2: b }); }
                        }
                        return;
                    }
                    var key = a + '-' + b;
                    if (segMap[key]) return;
                    segMap[key] = true;
                    segs.push({ i1: a, i2: b });
                }
                var colIdxs = [];
                for (var k = minIdx; k <= maxIdx; k++) {
                    if (hasColFn(k)) colIdxs.push(k);
                }
                for (var ci = 0; ci < colIdxs.length - 1; ci++) {
                    var c1 = colIdxs[ci], c2 = colIdxs[ci + 1];
                    if (c2 === c1 + 1) {
                        addSeg(c1, c2);
                    } else {
                        var firstL = -1, firstR = -1;
                        for (var ll = c1 + 1; ll < c2; ll++) {
                            if (hasCrossFn(ll)) { firstL = ll; break; }
                        }
                        for (var rr = c2 - 1; rr > c1; rr--) {
                            if (hasCrossFn(rr)) { firstR = rr; break; }
                        }
                        if (firstL === -1) {
                            addSeg(c1, c2);
                        } else {
                            addSeg(c1, firstL);
                            if (firstR !== -1 && firstR !== c1) addSeg(firstR, c2);
                        }
                    }
                }
                // If the start or end column on this gridline was deleted, extend from the nearest
                // remaining column back to the nearest crossing perpendicular main beam (never past an empty notch).
                if (colIdxs.length > 0) {
                    var firstCol = colIdxs[0];
                    for (var bl = firstCol - 1; bl >= minIdx; bl--) {
                        if (typeof edgeAllowedFn === 'function' && !edgeAllowedFn(bl)) break;
                        if (hasCrossFn(bl)) { addSeg(bl, firstCol); break; }
                    }
                    var lastCol = colIdxs[colIdxs.length - 1];
                    for (var ar = lastCol + 1; ar <= maxIdx; ar++) {
                        if (typeof edgeAllowedFn === 'function' && !edgeAllowedFn(ar - 1)) break;
                        if (hasCrossFn(ar)) { addSeg(lastCol, ar); break; }
                    }
                }
                if (typeof keepPerimFn === 'function') {
                    for (var pk = minIdx; pk < maxIdx; pk++) {
                        if (!keepPerimFn(pk)) continue;
                        var alreadyCovered = segs.some(function (s) { return s.i1 <= pk && s.i2 >= pk + 1; });
                        if (!alreadyCovered) addSeg(pk, pk + 1);
                    }
                }
                segs.sort(function (u, v) { return u.i1 - v.i1 || u.i2 - v.i2; });
                return segs;
            }

            // 1. Main Beams along X-direction (on each Z gridline)
            //    On Tie Beam levels: STRICTLY follow the outer periphery of the Slab / Beams level IMMEDIATELY above.
            //    If no slab or beam level exists immediately above, NO tie beams are modelled.
            if (isTieLv && opt.genMainBeams) {
                var tieSortedLvs = levels.slice().sort(function (a, b) { return a.elevation - b.elevation; });
                var aboveLv = null;
                for (var tli = 0; tli < tieSortedLvs.length; tli++) {
                    var candLv = tieSortedLvs[tli];
                    if (candLv.elevation <= lv.elevation + 1e-5) continue;
                    if (isTieCategory(candLv.category)) continue;
                    aboveLv = candLv;
                    break;
                }
                var abovePlan = aboveLv ? levelPlans[aboveLv.id] : null;
                if (!aboveLv || (!aboveLv.hasSlab && !aboveLv.hasBeams) || !abovePlan) {
                    // Nothing immediately above this tie level -> model ZERO tie beams here
                } else {
                    var aboveBaySet = Object.create(null);
                    var aboveBayCnt = 0;
                    if (abovePlan.customShape && abovePlan.customShape.allowedBaySet) {
                        Object.keys(abovePlan.customShape.allowedBaySet).forEach(function (bk) {
                            aboveBaySet[bk] = true;
                            aboveBayCnt++;
                        });
                    } else if (Array.isArray(abovePlan.bayPlans)) {
                        abovePlan.bayPlans.forEach(function (bp) {
                            if (bp && bp.bay) {
                                aboveBaySet[bp.bay.ix + ',' + bp.bay.iz] = true;
                                aboveBayCnt++;
                            }
                        });
                    }
                    if (aboveBayCnt > 0) {
                        // Emit contiguous periphery runs split cleanly at existing column intersections on `lv`
                        var emitTieRun = function (dir, fixedIdx, r1, r2) {
                            var splitIdxs = [r1];
                            for (var sk = r1 + 1; sk < r2; sk++) {
                                var hasC = (dir === 'X') ? colGrid[sk][fixedIdx] : colGrid[fixedIdx][sk];
                                if (hasC) splitIdxs.push(sk);
                            }
                            splitIdxs.push(r2);
                            for (var si = 0; si < splitIdxs.length - 1; si++) {
                                var iA = splitIdxs[si], iB = splitIdxs[si + 1];
                                if (dir === 'X') {
                                    var tz = grid.zCoords[fixedIdx];
                                    var tzLbl = grid.zLabels[fixedIdx];
                                    var tx1 = grid.xCoords[iA], tx2 = grid.xCoords[iB];
                                    var txLbl1 = grid.xLabels[iA], txLbl2 = grid.xLabels[iB];
                                    if (isBeamExcluded(excludedBeams, lv.name, tzLbl, txLbl1, txLbl2)) continue;
                                    var bpTX = resolveBeamProps(project, lv, false, 'X', tzLbl);
                                    var nTa = nodeRegistry.getOrCreate(tx1, lv.elevation, tz, { kind: 'primary', levelId: lv.id, levelName: lv.name });
                                    var nTb = nodeRegistry.getOrCreate(tx2, lv.elevation, tz, { kind: 'primary', levelId: lv.id, levelName: lv.name });
                                    addMember(nTa, nTb, {
                                        kind: 'main_beam',
                                        levelId: lv.id,
                                        levelName: lv.name,
                                        direction: 'X',
                                        gridInfo: tzLbl + ':' + txLbl1 + '-' + txLbl2,
                                        widthMm: bpTX.widthMm,
                                        depthMm: bpTX.depthMm,
                                        beta: 0,
                                        source: 'Periphery Tie Beam X on ' + tzLbl + ' (' + lv.name + ')'
                                    });
                                } else {
                                    var tx = grid.xCoords[fixedIdx];
                                    var txLbl = grid.xLabels[fixedIdx];
                                    var tz1 = grid.zCoords[iA], tz2 = grid.zCoords[iB];
                                    var tzLbl1 = grid.zLabels[iA], tzLbl2 = grid.zLabels[iB];
                                    if (isBeamExcluded(excludedBeams, lv.name, txLbl, tzLbl1, tzLbl2)) continue;
                                    var bpTZ = resolveBeamProps(project, lv, false, 'Z', txLbl);
                                    var nTza = nodeRegistry.getOrCreate(tx, lv.elevation, tz1, { kind: 'primary', levelId: lv.id, levelName: lv.name });
                                    var nTzb = nodeRegistry.getOrCreate(tx, lv.elevation, tz2, { kind: 'primary', levelId: lv.id, levelName: lv.name });
                                    addMember(nTza, nTzb, {
                                        kind: 'main_beam',
                                        levelId: lv.id,
                                        levelName: lv.name,
                                        direction: 'Z',
                                        gridInfo: txLbl + ':' + tzLbl1 + '-' + tzLbl2,
                                        widthMm: bpTZ.widthMm,
                                        depthMm: bpTZ.depthMm,
                                        beta: 0,
                                        source: 'Periphery Tie Beam Z on ' + txLbl + ' (' + lv.name + ')'
                                    });
                                }
                            }
                        };

                        // X-running periphery edges (XOR of bordering bays along Z)
                        for (var tiz = 0; tiz < grid.zCoords.length; tiz++) {
                            var runStartX = -1;
                            for (var tix = 0; tix < grid.xCoords.length - 1; tix++) {
                                var isPerimX = Boolean(aboveBaySet[tix + ',' + (tiz - 1)]) !== Boolean(aboveBaySet[tix + ',' + tiz]);
                                if (isPerimX) {
                                    if (runStartX === -1) runStartX = tix;
                                } else if (runStartX !== -1) {
                                    emitTieRun('X', tiz, runStartX, tix);
                                    runStartX = -1;
                                }
                            }
                            if (runStartX !== -1) emitTieRun('X', tiz, runStartX, grid.xCoords.length - 1);
                        }
                        // Z-running periphery edges (XOR of bordering bays along X)
                        for (var tix2 = 0; tix2 < grid.xCoords.length; tix2++) {
                            var runStartZ = -1;
                            for (var tiz2 = 0; tiz2 < grid.zCoords.length - 1; tiz2++) {
                                var isPerimZ = Boolean(aboveBaySet[(tix2 - 1) + ',' + tiz2]) !== Boolean(aboveBaySet[tix2 + ',' + tiz2]);
                                if (isPerimZ) {
                                    if (runStartZ === -1) runStartZ = tiz2;
                                } else if (runStartZ !== -1) {
                                    emitTieRun('Z', tix2, runStartZ, tiz2);
                                    runStartZ = -1;
                                }
                            }
                            if (runStartZ !== -1) emitTieRun('Z', tix2, runStartZ, grid.zCoords.length - 1);
                        }
                    }
                }
            } else if (opt.genMainBeams) {
                // Whenever a Floor or Roof slab is modelled, guarantee main beams along its ENTIRE outer periphery
                var slabPerimBaySet = null;
                if (!isTieLv && !isPlinthLv && lv.hasSlab && Array.isArray(plan.bayPlans) && plan.bayPlans.length > 0) {
                    slabPerimBaySet = Object.create(null);
                    plan.bayPlans.forEach(function (bp) {
                        if (bp && bp.bay) slabPerimBaySet[bp.bay.ix + ',' + bp.bay.iz] = true;
                    });
                }
                function isXEdgeSlabPerim(k, izIdx) {
                    if (!slabPerimBaySet) return false;
                    return Boolean(slabPerimBaySet[k + ',' + (izIdx - 1)]) !== Boolean(slabPerimBaySet[k + ',' + izIdx]);
                }
                function isZEdgeSlabPerim(ixIdx, k) {
                    if (!slabPerimBaySet) return false;
                    return Boolean(slabPerimBaySet[(ixIdx - 1) + ',' + k]) !== Boolean(slabPerimBaySet[ixIdx + ',' + k]);
                }
                for (var iz = izMin; iz <= izMax; iz++) {
                    var z = grid.zCoords[iz];
                    var zLabel = grid.zLabels[iz];
                    var bpMainX = resolveBeamProps(project, lv, false, 'X', zLabel);
                    var xSpans = computeMainBeamSpans(
                        ixMin, ixMax,
                        function (k) { return colGrid[k][iz]; },
                        function (k) { return hasCrossZMainBeam(k, iz); },
                        function (k) {
                            return !isTieLv && (
                                isMainBeamOnAnyOpeningPerimeter(lv, 'X', z, grid.xCoords[k], grid.xCoords[k + 1]) ||
                                isXEdgeSlabPerim(k, iz)
                            );
                        },
                        plan.customShape ? function (k) { return plan.customShape.hasXEdge(k, iz); } : null
                    );
                    for (var xsi = 0; xsi < xSpans.length; xsi++) {
                        var spX = xSpans[xsi];
                        var x1 = grid.xCoords[spX.i1];
                        var x2 = grid.xCoords[spX.i2];
                        var xLbl1 = grid.xLabels[spX.i1];
                        var xLbl2 = grid.xLabels[spX.i2];
                        if (!isTieLv && !isPlinthLv && isMainBeamInsideOpening(lv, 'X', z, x1, x2)) continue;
                        if (isBeamExcluded(excludedBeams, lv.name, zLabel, xLbl1, xLbl2)) continue;

                        var stationsX = [x1, x2];
                        plan.zLineSplits[iz].forEach(function (sv) {
                            if (sv > x1 + 1e-6 && sv < x2 - 1e-6) stationsX.push(sv);
                        });
                        stationsX = uniqueSorted(stationsX, dec);

                        for (var sx = 0; sx < stationsX.length - 1; sx++) {
                            var a = nodeRegistry.getOrCreate(stationsX[sx], lv.elevation, z, {
                                kind: (sx === 0) ? 'primary' : 'secondary',
                                levelId: lv.id, levelName: lv.name
                            });
                            var b = nodeRegistry.getOrCreate(stationsX[sx + 1], lv.elevation, z, {
                                kind: (sx + 1 === stationsX.length - 1) ? 'primary' : 'secondary',
                                levelId: lv.id, levelName: lv.name
                            });
                            addMember(a, b, {
                                kind: 'main_beam',
                                levelId: lv.id,
                                levelName: lv.name,
                                direction: 'X',
                                gridInfo: zLabel + ':' + xLbl1 + '-' + xLbl2,
                                widthMm: bpMainX.widthMm,
                                depthMm: bpMainX.depthMm,
                                beta: 0,
                                source: (isTieLv ? 'Periphery Tie Beam X on ' : (isPlinthLv ? 'Plinth Beam X on ' : 'Main Beam X on ')) + zLabel + ' (' + lv.name + ')'
                            });
                        }
                    }
                }

                // 2. Main Beams along Z-direction (on each X gridline)
                //    On Tie Beam levels: ONLY building periphery lines (ix === ixMin || ix === ixMax).
                //    On ALL levels (Plinth, Tie, Floor, Roof): stops at first crossing main beam when interior columns are deleted.
                for (var ix2 = ixMin; ix2 <= ixMax; ix2++) {
                    if (isTieLv && ix2 !== ixMin && ix2 !== ixMax) continue;
                    var x = grid.xCoords[ix2];
                    var xLabel = grid.xLabels[ix2];
                    var bpMainZ = resolveBeamProps(project, lv, false, 'Z', xLabel);
                    var zSpans = computeMainBeamSpans(
                        izMin, izMax,
                        function (k) { return colGrid[ix2][k]; },
                        function (k) { return hasCrossXMainBeam(ix2, k); },
                        function (k) {
                            return !isTieLv && (
                                isMainBeamOnAnyOpeningPerimeter(lv, 'Z', x, grid.zCoords[k], grid.zCoords[k + 1]) ||
                                isZEdgeSlabPerim(ix2, k)
                            );
                        },
                        plan.customShape ? function (k) { return plan.customShape.hasZEdge(ix2, k); } : null
                    );
                    for (var zsi = 0; zsi < zSpans.length; zsi++) {
                        var spZ = zSpans[zsi];
                        var z1 = grid.zCoords[spZ.i1];
                        var z2 = grid.zCoords[spZ.i2];
                        var zLbl1 = grid.zLabels[spZ.i1];
                        var zLbl2 = grid.zLabels[spZ.i2];
                        if (!isTieLv && !isPlinthLv && isMainBeamInsideOpening(lv, 'Z', x, z1, z2)) continue;
                        if (isBeamExcluded(excludedBeams, lv.name, xLabel, zLbl1, zLbl2)) continue;

                        var stationsZ = [z1, z2];
                        plan.xLineSplits[ix2].forEach(function (sv) {
                            if (sv > z1 + 1e-6 && sv < z2 - 1e-6) stationsZ.push(sv);
                        });
                        stationsZ = uniqueSorted(stationsZ, dec);

                        for (var sz = 0; sz < stationsZ.length - 1; sz++) {
                            var az = nodeRegistry.getOrCreate(x, lv.elevation, stationsZ[sz], {
                                kind: (sz === 0) ? 'primary' : 'secondary',
                                levelId: lv.id, levelName: lv.name
                            });
                            var bz = nodeRegistry.getOrCreate(x, lv.elevation, stationsZ[sz + 1], {
                                kind: (sz + 1 === stationsZ.length - 1) ? 'primary' : 'secondary',
                                levelId: lv.id, levelName: lv.name
                            });
                            addMember(az, bz, {
                                kind: 'main_beam',
                                levelId: lv.id,
                                levelName: lv.name,
                                direction: 'Z',
                                gridInfo: xLabel + ':' + zLbl1 + '-' + zLbl2,
                                widthMm: bpMainZ.widthMm,
                                depthMm: bpMainZ.depthMm,
                                beta: 0,
                                source: (isTieLv ? 'Periphery Tie Beam Z on ' : (isPlinthLv ? 'Plinth Beam Z on ' : 'Main Beam Z on ')) + xLabel + ' (' + lv.name + ')'
                            });
                        }
                    }
                }
            }

            // Helper: emit cross (perpendicular) secondary beams inside any bay
            function emitCrossBeams(secPlan, bayKey, bayLabel, levelId, levelName, elev, bpDefault, mXs, mZs, gridPrefix) {
                (secPlan.crossBeams || []).forEach(function (cb, cIdx) {
                    var cw = cb.widthMm > 0 ? cb.widthMm : bpDefault.widthMm;
                    var cd = cb.depthMm > 0 ? cb.depthMm : bpDefault.depthMm;
                    if (cb.dir === 'Z') {
                        var czPts = uniqueSorted([cb.start, cb.end].concat((mZs || []).filter(function (v) { return v > cb.start + 1e-6 && v < cb.end - 1e-6; })), dec);
                        for (var cpz = 0; cpz < czPts.length - 1; cpz++) {
                            var cnA = nodeRegistry.getOrCreate(cb.pos, elev, czPts[cpz], { kind: 'secondary', levelId: levelId, levelName: levelName });
                            var cnB = nodeRegistry.getOrCreate(cb.pos, elev, czPts[cpz + 1], { kind: 'secondary', levelId: levelId, levelName: levelName });
                            addMember(cnA, cnB, {
                                kind: 'secondary_beam',
                                levelId: levelId,
                                levelName: levelName,
                                direction: 'Z',
                                gridInfo: gridPrefix + ' CSB-' + (cIdx + 1),
                                bayKey: bayKey || '',
                                bayLabel: bayLabel || '',
                                secRole: 'cross',
                                secId: cb.id,
                                secPos: cb.pos,
                                secStart: cb.start,
                                secEnd: cb.end,
                                widthMm: cw,
                                depthMm: cd,
                                beta: 0,
                                source: 'Cross Secondary Beam Z in ' + bayLabel
                            });
                        }
                    } else {
                        var cxPts = uniqueSorted([cb.start, cb.end].concat((mXs || []).filter(function (v) { return v > cb.start + 1e-6 && v < cb.end - 1e-6; })), dec);
                        for (var cpx = 0; cpx < cxPts.length - 1; cpx++) {
                            var cnAx = nodeRegistry.getOrCreate(cxPts[cpx], elev, cb.pos, { kind: 'secondary', levelId: levelId, levelName: levelName });
                            var cnBx = nodeRegistry.getOrCreate(cxPts[cpx + 1], elev, cb.pos, { kind: 'secondary', levelId: levelId, levelName: levelName });
                            addMember(cnAx, cnBx, {
                                kind: 'secondary_beam',
                                levelId: levelId,
                                levelName: levelName,
                                direction: 'X',
                                gridInfo: gridPrefix + ' CSB-' + (cIdx + 1),
                                bayKey: bayKey || '',
                                bayLabel: bayLabel || '',
                                secRole: 'cross',
                                secId: cb.id,
                                secPos: cb.pos,
                                secStart: cb.start,
                                secEnd: cb.end,
                                widthMm: cw,
                                depthMm: cd,
                                beta: 0,
                                source: 'Cross Secondary Beam X in ' + bayLabel
                            });
                        }
                    }
                });
            }

            // 3. Secondary Beams inside each bay: auto-generated when enabled; explicit manual bay overrides ALWAYS allowed (even on Tie & Plinth!)
            var hasAnyBayOv = Object.keys(opt.baySecOverrides || {}).length > 0;
            var autoSecOnLv = (!isTieLv && !(isPlinthLv && !opt.includePlinthSecondaryBeams) && opt.genSecBeams && Boolean(opt.beamArrangement));
            if (autoSecOnLv || hasAnyBayOv) {
                var secSupTol = (grid.unit === 'MILLIMETER') ? 5.0 : 0.005;
                var lvMainZSegs = [];
                var lvMainXSegs = [];
                var lvColXZ = [];
                members.forEach(function (em) {
                    if (!em) return;
                    var ea = nodeRegistry.getById(em.n1), eb = nodeRegistry.getById(em.n2);
                    if (!ea || !eb) return;
                    if (em.kind === 'column') {
                        if (Math.abs(ea.y - lv.elevation) <= secSupTol || Math.abs(eb.y - lv.elevation) <= secSupTol) {
                            lvColXZ.push({ x: ea.x, z: ea.z });
                        }
                        return;
                    }
                    if (Math.abs(ea.y - lv.elevation) > secSupTol || Math.abs(eb.y - lv.elevation) > secSupTol) return;
                    if (Math.abs(ea.x - eb.x) <= secSupTol) {
                        lvMainZSegs.push({ x: (ea.x + eb.x) * 0.5, z1: Math.min(ea.z, eb.z), z2: Math.max(ea.z, eb.z) });
                    } else if (Math.abs(ea.z - eb.z) <= secSupTol) {
                        lvMainXSegs.push({ z: (ea.z + eb.z) * 0.5, x1: Math.min(ea.x, eb.x), x2: Math.max(ea.x, eb.x) });
                    }
                });
                function hasSupportAtX(xVal, zVal) {
                    for (var i = 0; i < lvMainZSegs.length; i++) {
                        var s = lvMainZSegs[i];
                        if (Math.abs(s.x - xVal) <= secSupTol && zVal >= s.z1 - secSupTol && zVal <= s.z2 + secSupTol) return true;
                    }
                    for (var j = 0; j < lvColXZ.length; j++) {
                        if (Math.abs(lvColXZ[j].x - xVal) <= secSupTol && Math.abs(lvColXZ[j].z - zVal) <= secSupTol) return true;
                    }
                    return false;
                }
                function hasSupportAtZ(zVal, xVal) {
                    for (var i = 0; i < lvMainXSegs.length; i++) {
                        var s = lvMainXSegs[i];
                        if (Math.abs(s.z - zVal) <= secSupTol && xVal >= s.x1 - secSupTol && xVal <= s.x2 + secSupTol) return true;
                    }
                    for (var j = 0; j < lvColXZ.length; j++) {
                        if (Math.abs(lvColXZ[j].x - xVal) <= secSupTol && Math.abs(lvColXZ[j].z - zVal) <= secSupTol) return true;
                    }
                    return false;
                }
                function hasFullMainEdgeX(zVal, x1, x2) {
                    var cov = [];
                    for (var i = 0; i < lvMainXSegs.length; i++) {
                        var s = lvMainXSegs[i];
                        if (Math.abs(s.z - zVal) <= secSupTol && s.x2 >= x1 - secSupTol && s.x1 <= x2 + secSupTol) {
                            cov.push([Math.max(x1, s.x1), Math.min(x2, s.x2)]);
                        }
                    }
                    if (cov.length === 0) return false;
                    cov.sort(function (a, b) { return a[0] - b[0]; });
                    var curEnd = cov[0][1];
                    if (cov[0][0] > x1 + secSupTol) return false;
                    for (var ci = 1; ci < cov.length; ci++) {
                        if (cov[ci][0] > curEnd + secSupTol) return false;
                        if (cov[ci][1] > curEnd) curEnd = cov[ci][1];
                    }
                    return curEnd >= x2 - secSupTol;
                }
                function hasFullMainEdgeZ(xVal, z1, z2) {
                    var cov = [];
                    for (var i = 0; i < lvMainZSegs.length; i++) {
                        var s = lvMainZSegs[i];
                        if (Math.abs(s.x - xVal) <= secSupTol && s.z2 >= z1 - secSupTol && s.z1 <= z2 + secSupTol) {
                            cov.push([Math.max(z1, s.z1), Math.min(z2, s.z2)]);
                        }
                    }
                    if (cov.length === 0) return false;
                    cov.sort(function (a, b) { return a[0] - b[0]; });
                    var curEnd = cov[0][1];
                    if (cov[0][0] > z1 + secSupTol) return false;
                    for (var ci = 1; ci < cov.length; ci++) {
                        if (cov[ci][0] > curEnd + secSupTol) return false;
                        if (cov[ci][1] > curEnd) curEnd = cov[ci][1];
                    }
                    return curEnd >= z2 - secSupTol;
                }
                function splitLvMainBeamAt(xCoord, zCoord) {
                    if (opt.splitMainAtSecondary === false) return;
                    var endTol = (grid.unit === 'MILLIMETER') ? 0.5 : 1e-4;
                    var ndMid = null;
                    // First snap any near-miss stale main_beam endpoint (e.g. 0.1 mm rounding difference from raw mesh lines)
                    for (var si = 0; si < members.length; si++) {
                        var sm = members[si];
                        if (!sm || sm.kind !== 'main_beam') continue;
                        var sa = nodeRegistry.getById(sm.n1), sb = nodeRegistry.getById(sm.n2);
                        if (!sa || !sb) continue;
                        if (Math.abs(sa.y - lv.elevation) > secSupTol || Math.abs(sb.y - lv.elevation) > secSupTol) continue;
                        var saNear = Math.abs(sa.x - xCoord) <= secSupTol && Math.abs(sa.z - zCoord) <= secSupTol &&
                                     (Math.abs(sa.x - xCoord) > endTol || Math.abs(sa.z - zCoord) > endTol);
                        var sbNear = Math.abs(sb.x - xCoord) <= secSupTol && Math.abs(sb.z - zCoord) <= secSupTol &&
                                     (Math.abs(sb.x - xCoord) > endTol || Math.abs(sb.z - zCoord) > endTol);
                        if (saNear || sbNear) {
                            if (!ndMid) ndMid = nodeRegistry.getOrCreate(xCoord, lv.elevation, zCoord, { kind: 'secondary', levelId: lv.id, levelName: lv.name });
                            var staleId = saNear ? sa.id : sb.id;
                            if (staleId === ndMid.id) continue;
                            for (var ri = 0; ri < members.length; ri++) {
                                var rm = members[ri];
                                if (!rm || rm.kind !== 'main_beam') continue;
                                if (rm.n1 !== staleId && rm.n2 !== staleId) continue;
                                var oldRK = (rm.n1 < rm.n2) ? (rm.n1 + '-' + rm.n2) : (rm.n2 + '-' + rm.n1);
                                delete usedPairKeys[oldRK];
                                if (rm.n1 === staleId) rm.n1 = ndMid.id;
                                if (rm.n2 === staleId) rm.n2 = ndMid.id;
                                var ra = nodeRegistry.getById(rm.n1), rb = nodeRegistry.getById(rm.n2);
                                rm.geomKey = MemberGenerator.memberGeomKey(ra, rb, grid.unit);
                                rm.length = Geometry.round(Geometry.dist3D(ra, rb), 4);
                                var newRK = (rm.n1 < rm.n2) ? (rm.n1 + '-' + rm.n2) : (rm.n2 + '-' + rm.n1);
                                usedPairKeys[newRK] = true;
                            }
                            return;
                        }
                    }
                    for (var mi = 0; mi < members.length; mi++) {
                        var mm = members[mi];
                        if (!mm || mm.kind !== 'main_beam') continue;
                        var ma = nodeRegistry.getById(mm.n1), mb = nodeRegistry.getById(mm.n2);
                        if (!ma || !mb) continue;
                        if (Math.abs(ma.y - lv.elevation) > secSupTol || Math.abs(mb.y - lv.elevation) > secSupTol) continue;
                        var onX = Math.abs(ma.z - zCoord) <= secSupTol && Math.abs(mb.z - zCoord) <= secSupTol &&
                                  xCoord > Math.min(ma.x, mb.x) + endTol && xCoord < Math.max(ma.x, mb.x) - endTol;
                        var onZ = Math.abs(ma.x - xCoord) <= secSupTol && Math.abs(mb.x - xCoord) <= secSupTol &&
                                  zCoord > Math.min(ma.z, mb.z) + endTol && zCoord < Math.max(ma.z, mb.z) - endTol;
                        if (!onX && !onZ) continue;
                        if (!ndMid) ndMid = nodeRegistry.getOrCreate(xCoord, lv.elevation, zCoord, { kind: 'secondary', levelId: lv.id, levelName: lv.name });
                        if (ndMid.id === mm.n1 || ndMid.id === mm.n2) continue;
                        // Replace mm with (ma -> ndMid) and (ndMid -> mb)
                        var oldKey = (mm.n1 < mm.n2) ? (mm.n1 + '-' + mm.n2) : (mm.n2 + '-' + mm.n1);
                        delete usedPairKeys[oldKey];
                        var origLenNodeB = mb;
                        mm.n2 = ndMid.id;
                        mm.geomKey = MemberGenerator.memberGeomKey(ma, ndMid, grid.unit);
                        mm.length = Geometry.round(Geometry.dist3D(ma, ndMid), 4);
                        var k1 = (mm.n1 < mm.n2) ? (mm.n1 + '-' + mm.n2) : (mm.n2 + '-' + mm.n1);
                        usedPairKeys[k1] = true;
                        addMember(ndMid, origLenNodeB, {
                            kind: mm.kind,
                            levelId: mm.levelId,
                            levelName: mm.levelName,
                            direction: mm.direction,
                            gridInfo: mm.gridInfo,
                            widthMm: mm.widthMm,
                            depthMm: mm.depthMm,
                            beta: mm.beta,
                            source: mm.source
                        });
                        break;
                    }
                }

                // Build TRUE structural panels bounded by ACTUAL emitted main beams:
                // Merge adjacent raw grid.bays cells whenever their shared interior edge has NO emitted main beam!
                var effBayPlans = plan.bayPlans.map(function (bpl) {
                    return {
                        bay: Object.assign({}, bpl.bay),
                        bayKey: bpl.bayKey,
                        sec: bpl.sec,
                        meshXs: bpl.meshXs,
                        meshZs: bpl.meshZs,
                        doSlab: Boolean(bpl.doSlab),
                        merged: false,
                        locked: Boolean((bpl.sec && bpl.sec.isCustom) || (opt.baySecDirOverrides && opt.baySecDirOverrides[bpl.bayKey]))
                    };
                });
                var anyBayMerged = false;
                if (autoSecOnLv) {
                    var didMerge = true, mGuard = 0;
                    while (didMerge && mGuard < 200) {
                        didMerge = false;
                        mGuard++;
                        for (var pa = 0; pa < effBayPlans.length && !didMerge; pa++) {
                            var A = effBayPlans[pa];
                            if (A.locked) continue;
                            for (var pb = pa + 1; pb < effBayPlans.length; pb++) {
                                var B = effBayPlans[pb];
                                if (B.locked) continue;
                                if (Boolean(A.doSlab) !== Boolean(B.doSlab)) continue;
                                var ba = A.bay, bb = B.bay;
                                // Merge along Z (shared horizontal X-running edge with NO main beam)
                                var sameX = Math.abs(ba.x1 - bb.x1) <= secSupTol && Math.abs(ba.x2 - bb.x2) <= secSupTol;
                                if (sameX && Math.abs(ba.z2 - bb.z1) <= secSupTol && !hasFullMainEdgeX(ba.z2, ba.x1, ba.x2)) {
                                    ba.z2 = bb.z2; ba.dz = Geometry.round(ba.z2 - ba.z1, dec);
                                    A.merged = true; anyBayMerged = true; effBayPlans.splice(pb, 1); didMerge = true; break;
                                }
                                if (sameX && Math.abs(bb.z2 - ba.z1) <= secSupTol && !hasFullMainEdgeX(bb.z2, ba.x1, ba.x2)) {
                                    ba.z1 = bb.z1; ba.dz = Geometry.round(ba.z2 - ba.z1, dec);
                                    A.merged = true; anyBayMerged = true; effBayPlans.splice(pb, 1); didMerge = true; break;
                                }
                                // Merge along X (shared vertical Z-running edge with NO main beam)
                                var sameZ = Math.abs(ba.z1 - bb.z1) <= secSupTol && Math.abs(ba.z2 - bb.z2) <= secSupTol;
                                if (sameZ && Math.abs(ba.x2 - bb.x1) <= secSupTol && !hasFullMainEdgeZ(ba.x2, ba.z1, ba.z2)) {
                                    ba.x2 = bb.x2; ba.dx = Geometry.round(ba.x2 - ba.x1, dec);
                                    A.merged = true; anyBayMerged = true; effBayPlans.splice(pb, 1); didMerge = true; break;
                                }
                                if (sameZ && Math.abs(bb.x2 - ba.x1) <= secSupTol && !hasFullMainEdgeZ(bb.x2, ba.z1, ba.z2)) {
                                    ba.x1 = bb.x1; ba.dx = Geometry.round(ba.x2 - ba.x1, dec);
                                    A.merged = true; anyBayMerged = true; effBayPlans.splice(pb, 1); didMerge = true; break;
                                }
                            }
                        }
                    }
                    // Recompute equal-spaced secondary beams AND matching slab mesh lines on every merged true panel!
                    var lvSecCntEff = MemberGenerator.resolveSecCountForLevel(lv, opt);
                    var doSlabMeshLv = Boolean(!isTieLv && !isPlinthLv && lv.hasSlab && slabs.mode === 'plates' && Number(slabs.meshSize) > 0);
                    var meshSizeLv = Number(slabs.meshSize) || 0;
                    var resolvedOpeningsLv = MemberGenerator.resolveSlabOpenings(project, grid);
                    var opTolLv = (grid.unit === 'MILLIMETER') ? 1.0 : 1e-3;
                    effBayPlans.forEach(function (ep) {
                        if (!ep.merged) return;
                        // Recompute bayKey for the TRUE merged panel so baySecOverrides / baySecDirOverrides apply cleanly!
                        var mergedKey = MemberGenerator.bayKey(lv.elevation, ep.bay.x1, ep.bay.z1, ep.bay.x2, ep.bay.z2, grid.unit);
                        ep.bayKey = mergedKey;
                        var mOvDir = (opt.baySecDirOverrides && opt.baySecDirOverrides[mergedKey]) || null;
                        var mBayOv = (opt.baySecOverrides && opt.baySecOverrides[mergedKey]) || null;
                        var mAuto = (opt.beamArrangement === 'sec_auto_is456' && !mBayOv)
                            ? MemberGenerator.evaluateAutoSecondaryBay(ep.bay, lv, project, grid.unit)
                            : null;
                        ep.sec = getBaySecondaryPlan(ep.bay, opt.beamArrangement, lvSecCntEff, dec, mOvDir, mBayOv, grid.unit, mAuto);
                        var mXs = [ep.bay.x1, ep.bay.x2].concat(ep.sec.xStations || []).concat(ep.sec.crossSplitX || []);
                        var mZs = [ep.bay.z1, ep.bay.z2].concat(ep.sec.zStations || []).concat(ep.sec.crossSplitZ || []);
                        resolvedOpeningsLv.forEach(function (op) {
                            if (!MemberGenerator.levelMatchesOpening(lv, op)) return;
                            if (op.xMax <= ep.bay.x1 + opTolLv || op.xMin >= ep.bay.x2 - opTolLv ||
                                op.zMax <= ep.bay.z1 + opTolLv || op.zMin >= ep.bay.z2 - opTolLv) return;
                            if (op.xMin > ep.bay.x1 + opTolLv && op.xMin < ep.bay.x2 - opTolLv) mXs.push(op.xMin);
                            if (op.xMax > ep.bay.x1 + opTolLv && op.xMax < ep.bay.x2 - opTolLv) mXs.push(op.xMax);
                            if (op.zMin > ep.bay.z1 + opTolLv && op.zMin < ep.bay.z2 - opTolLv) mZs.push(op.zMin);
                            if (op.zMax > ep.bay.z1 + opTolLv && op.zMax < ep.bay.z2 - opTolLv) mZs.push(op.zMax);
                        });
                        if (doSlabMeshLv && meshSizeLv > 0) {
                            var baseX = uniqueSorted(mXs, dec);
                            var baseZ = uniqueSorted(mZs, dec);
                            var subX = [], subZ = [];
                            for (var ixM = 0; ixM < baseX.length - 1; ixM++) {
                                subdivideSpan(baseX[ixM], baseX[ixM + 1], meshSizeLv, dec).forEach(function (v) { subX.push(v); });
                            }
                            for (var izM = 0; izM < baseZ.length - 1; izM++) {
                                subdivideSpan(baseZ[izM], baseZ[izM + 1], meshSizeLv, dec).forEach(function (v) { subZ.push(v); });
                            }
                            ep.meshXs = uniqueSorted(subX, dec);
                            ep.meshZs = uniqueSorted(subZ, dec);
                        } else {
                            ep.meshXs = uniqueSorted(mXs, dec);
                            ep.meshZs = uniqueSorted(mZs, dec);
                        }
                    });
                    // Keep plan.bayPlans in exact sync so PlateGenerator & UI see the merged true panels (zero stale mesh lines!)
                    if (anyBayMerged) {
                        plan.bayPlans = effBayPlans.map(function (ep) {
                            return {
                                bay: ep.bay,
                                bayKey: ep.bayKey,
                                sec: ep.sec,
                                meshXs: ep.meshXs,
                                meshZs: ep.meshZs,
                                doSlab: ep.doSlab
                            };
                        });
                    }
                }

                for (var bi = 0; bi < effBayPlans.length; bi++) {
                    var bpl = effBayPlans[bi];
                    var bay = bpl.bay;
                    var sec = bpl.sec;
                    if (!sec.dir) continue;
                    if (!sec.isCustom && !autoSecOnLv) continue;
                    var bpSec = resolveBeamProps(project, lv, true, sec.dir, bay.id);

                    if (sec.dir === 'X') {
                        var ptsXBase = splitAtMesh ? bpl.meshXs : uniqueSorted([bay.x1, bay.x2].concat(sec.crossSplitX || []), dec);
                        if (bpl.merged && splitAtMesh) {
                            bpl.meshZs.forEach(function (mzv) {
                                if (mzv > bay.z1 + secSupTol && mzv < bay.z2 - secSupTol) {
                                    splitLvMainBeamAt(bay.x1, mzv);
                                    splitLvMainBeamAt(bay.x2, mzv);
                                }
                            });
                        }
                        sec.zStations.forEach(function (zv, idx) {
                            // Never emit a floating secondary beam if either boundary main beam is missing (e.g. deleted columns)
                            if (!sec.isCustom && (!hasSupportAtX(bay.x1, zv) || !hasSupportAtX(bay.x2, zv))) return;
                            if (bpl.merged) {
                                splitLvMainBeamAt(bay.x1, zv);
                                splitLvMainBeamAt(bay.x2, zv);
                            }
                            for (var p = 0; p < ptsXBase.length - 1; p++) {
                                var nA = nodeRegistry.getOrCreate(ptsXBase[p], lv.elevation, zv, { kind: 'secondary', levelId: lv.id, levelName: lv.name });
                                var nB = nodeRegistry.getOrCreate(ptsXBase[p + 1], lv.elevation, zv, { kind: 'secondary', levelId: lv.id, levelName: lv.name });
                                addMember(nA, nB, {
                                    kind: 'secondary_beam',
                                    levelId: lv.id,
                                    levelName: lv.name,
                                    direction: 'X',
                                    gridInfo: bay.id + ' SB-' + (idx + 1),
                                    bayKey: bpl.bayKey || '',
                                    bayLabel: bay.id + ' (' + lv.name + ')',
                                    secRole: 'parallel',
                                    secPos: zv,
                                    secStart: bay.x1,
                                    secEnd: bay.x2,
                                    widthMm: bpSec.widthMm,
                                    depthMm: bpSec.depthMm,
                                    beta: 0,
                                    source: 'Secondary Beam X in ' + bay.id + ' (' + lv.name + ')'
                                });
                            }
                        });
                    } else if (sec.dir === 'Z') {
                        var ptsZBase = splitAtMesh ? bpl.meshZs : uniqueSorted([bay.z1, bay.z2].concat(sec.crossSplitZ || []), dec);
                        if (bpl.merged && splitAtMesh) {
                            bpl.meshXs.forEach(function (mxv) {
                                if (mxv > bay.x1 + secSupTol && mxv < bay.x2 - secSupTol) {
                                    splitLvMainBeamAt(mxv, bay.z1);
                                    splitLvMainBeamAt(mxv, bay.z2);
                                }
                            });
                        }
                        sec.xStations.forEach(function (xv, idx) {
                            // Never emit a floating secondary beam if either boundary main beam is missing (e.g. deleted columns)
                            if (!sec.isCustom && (!hasSupportAtZ(bay.z1, xv) || !hasSupportAtZ(bay.z2, xv))) return;
                            if (bpl.merged) {
                                splitLvMainBeamAt(xv, bay.z1);
                                splitLvMainBeamAt(xv, bay.z2);
                            }
                            for (var pz = 0; pz < ptsZBase.length - 1; pz++) {
                                var nAz = nodeRegistry.getOrCreate(xv, lv.elevation, ptsZBase[pz], { kind: 'secondary', levelId: lv.id, levelName: lv.name });
                                var nBz = nodeRegistry.getOrCreate(xv, lv.elevation, ptsZBase[pz + 1], { kind: 'secondary', levelId: lv.id, levelName: lv.name });
                                addMember(nAz, nBz, {
                                    kind: 'secondary_beam',
                                    levelId: lv.id,
                                    levelName: lv.name,
                                    direction: 'Z',
                                    gridInfo: bay.id + ' SB-' + (idx + 1),
                                    bayKey: bpl.bayKey || '',
                                    bayLabel: bay.id + ' (' + lv.name + ')',
                                    secRole: 'parallel',
                                    secPos: xv,
                                    secStart: bay.z1,
                                    secEnd: bay.z2,
                                    widthMm: bpSec.widthMm,
                                    depthMm: bpSec.depthMm,
                                    beta: 0,
                                    source: 'Secondary Beam Z in ' + bay.id + ' (' + lv.name + ')'
                                });
                            }
                        });
                    }
                    emitCrossBeams(sec, bpl.bayKey, bay.id + ' (' + lv.name + ')', lv.id, lv.name, lv.elevation, bpSec, bpl.meshXs, bpl.meshZs, bay.id);
                }
            }
        }

        // Emit members according to requested ordering
        if (opt.memberOrder === 'by_level') {
            for (var k = 0; k < levels.length; k++) {
                if (k > 0) emitColumnsForStory(levels[k - 1], levels[k]);
                emitBeamsForLevel(levels[k]);
            }
            emitExtendedColumns();
            emitAdditionalColumns();
        } else {
            // columns_first (default clean engineering order)
            for (var c = 1; c < levels.length; c++) {
                emitColumnsForStory(levels[c - 1], levels[c]);
            }
            emitExtendedColumns();
            emitAdditionalColumns();
            for (var b = 0; b < levels.length; b++) {
                emitBeamsForLevel(levels[b]);
            }
        }

        // Helper for manual beams: matches either "X1-Z1" grid ref OR an additional column label (e.g. "ST-C1")
        function resolveManualEndpoint(ref) {
            var p = Geometry.parseGridRef(ref, grid);
            if (p) return p;
            var rUp = String(ref || '').trim().toUpperCase();
            var acList = opt.additionalColumns || [];
            for (var i = 0; i < acList.length; i++) {
                var lbl = String(acList[i].label || ('AC-' + (i + 1))).trim().toUpperCase();
                if (lbl === rUp && isFinite(Number(acList[i].x)) && isFinite(Number(acList[i].z))) {
                    return { x: Number(acList[i].x), z: Number(acList[i].z), xLabel: lbl, zLabel: '' };
                }
            }
            return null;
        }

        // 4. Additional manual beams
        var manuals = opt.manualBeams || [];
        for (var m = 0; m < manuals.length; m++) {
            var mb = manuals[m];
            var targetElev = null;
            var targetLvName = '';
            var targetLvId = '';
            var targetLv = levels.find(function (l) {
                return l.id === mb.level || l.name.toUpperCase() === String(mb.level || '').toUpperCase();
            });
            if (targetLv) {
                targetElev = targetLv.elevation;
                targetLvName = targetLv.name;
                targetLvId = targetLv.id;
            } else if (mb.level !== '' && mb.level !== null && isFinite(Number(mb.level))) {
                targetElev = Number(mb.level);
                targetLvName = 'Elev ' + Geometry.fmtNum(targetElev, 3);
                targetLvId = 'custom_elev';
            }
            if (targetElev === null) continue;
            var pStart = resolveManualEndpoint(mb.startGrid);
            var pEnd = resolveManualEndpoint(mb.endGrid);
            if (!pStart || !pEnd) continue;
            var nS = nodeRegistry.getOrCreate(pStart.x, targetElev, pStart.z, { kind: 'primary', levelId: targetLvId, levelName: targetLvName });
            var nE = nodeRegistry.getOrCreate(pEnd.x, targetElev, pEnd.z, { kind: 'primary', levelId: targetLvId, levelName: targetLvName });
            var gLbl1 = pStart.zLabel ? (pStart.xLabel + '-' + pStart.zLabel) : pStart.xLabel;
            var gLbl2 = pEnd.zLabel ? (pEnd.xLabel + '-' + pEnd.zLabel) : pEnd.xLabel;
            addMember(nS, nE, {
                kind: 'additional_beam',
                levelId: targetLvId,
                levelName: targetLvName,
                direction: 'MANUAL',
                gridInfo: gLbl1 + ' to ' + gLbl2,
                widthMm: Number(mb.width) || 0,
                depthMm: Number(mb.depth) || 0,
                beta: 0,
                source: 'Manual Beam: ' + (mb.label || 'Additional') + ' (' + targetLvName + ')'
            });
        }

        // 4a-0. Merged Main Beams (created by merging collinear split main beams after deleting secondary beams)
        var mergedItems = opt.mergedBeamItems || [];
        if (mergedItems.length > 0) {
            var mgMToU = (grid.unit === 'MILLIMETER') ? 1000.0 : 1.0;
            for (var mgi = 0; mgi < mergedItems.length; mgi++) {
                var mg = mergedItems[mgi];
                if (!mg || !mg.n1M || !mg.n2M) continue;
                var mx1 = Number(mg.n1M.x) * mgMToU, my1 = Number(mg.n1M.y) * mgMToU, mz1 = Number(mg.n1M.z) * mgMToU;
                var mx2 = Number(mg.n2M.x) * mgMToU, my2 = Number(mg.n2M.y) * mgMToU, mz2 = Number(mg.n2M.z) * mgMToU;
                if (![mx1, my1, mz1, mx2, my2, mz2].every(isFinite)) continue;
                var mgA = nodeRegistry.getOrCreate(mx1, my1, mz1, { kind: 'primary', levelId: mg.levelId || '', levelName: mg.levelName || '' });
                var mgB = nodeRegistry.getOrCreate(mx2, my2, mz2, { kind: 'primary', levelId: mg.levelId || '', levelName: mg.levelName || '' });
                if (mgA.id === mgB.id) continue;
                addMember(mgA, mgB, {
                    kind: mg.kind || 'main_beam',
                    levelId: mg.levelId || '',
                    levelName: mg.levelName || '',
                    direction: mg.direction || '',
                    gridInfo: mg.gridInfo || 'Merged Beam',
                    widthMm: Number(mg.widthMm) || 0,
                    depthMm: Number(mg.depthMm) || 0,
                    beta: Number(mg.beta) || 0,
                    source: 'Merged Beam: ' + (mg.gridInfo || 'Continuous'),
                    fromMerge: true,
                    preferredId: (mg.preferredId && isFinite(Number(mg.preferredId)) && Number(mg.preferredId) > 0) ? Number(mg.preferredId) : null
                });
            }
        }

        // 4a-0b. Merged Columns (created by merging collinear touching vertical columns without intermediate beams)
        var mergedCols = opt.mergedColumnItems || [];
        if (mergedCols.length > 0) {
            var mcMToU = (grid.unit === 'MILLIMETER') ? 1000.0 : 1.0;
            for (var mci = 0; mci < mergedCols.length; mci++) {
                var mc = mergedCols[mci];
                if (!mc || !mc.n1M || !mc.n2M) continue;
                var cx1 = Number(mc.n1M.x) * mcMToU, cy1 = Number(mc.n1M.y) * mcMToU, cz1 = Number(mc.n1M.z) * mcMToU;
                var cx2 = Number(mc.n2M.x) * mcMToU, cy2 = Number(mc.n2M.y) * mcMToU, cz2 = Number(mc.n2M.z) * mcMToU;
                if (![cx1, cy1, cz1, cx2, cy2, cz2].every(isFinite)) continue;
                var botY = Math.min(cy1, cy2), topY = Math.max(cy1, cy2);
                var mcBot = nodeRegistry.getOrCreate(cx1, botY, cz1, { kind: 'primary', levelId: mc.levelId || '', levelName: mc.levelName || '' });
                var mcTop = nodeRegistry.getOrCreate(cx2, topY, cz2, { kind: 'primary', levelId: mc.levelId || '', levelName: mc.levelName || '' });
                if (mcBot.id === mcTop.id) continue;
                addMember(mcBot, mcTop, {
                    kind: 'column',
                    levelId: mc.levelId || '',
                    levelName: mc.levelName || '',
                    direction: 'Y',
                    gridInfo: mc.gridInfo || 'Merged Column',
                    shape: mc.shape || 'rectangular',
                    diaMm: Number(mc.diaMm) || 0,
                    dimXMm: Number(mc.dimXMm) || 0,
                    dimZMm: Number(mc.dimZMm) || 0,
                    widthMm: Number(mc.dimZMm) || 0,
                    depthMm: Number(mc.dimXMm) || 0,
                    beta: Number(mc.beta) || 0,
                    source: 'Merged Column: ' + (mc.gridInfo || 'Continuous'),
                    fromMerge: true,
                    preferredId: (mc.preferredId && isFinite(Number(mc.preferredId)) && Number(mc.preferredId) > 0) ? Number(mc.preferredId) : null
                });
            }
        }

        // 4a. Custom 2-node beams added directly in 3D Model Preview (unit-independent coordinates in meters)
        var customBeams = opt.customNodeBeams || [];
        if (customBeams.length > 0) {
            var cbMToU = (grid.unit === 'MILLIMETER') ? 1000.0 : 1.0;
            var cbTol = (grid.unit === 'MILLIMETER') ? 5.0 : 0.005;
            var minFoundingY = (levels.length > 0) ? levels[0].elevation : -Infinity;
            for (var cbi = 0; cbi < customBeams.length; cbi++) {
                var cb = customBeams[cbi];
                if (!cb || !cb.n1M || !cb.n2M) continue;
                var x1u = Number(cb.n1M.x) * cbMToU, y1u = Number(cb.n1M.y) * cbMToU, z1u = Number(cb.n1M.z) * cbMToU;
                var x2u = Number(cb.n2M.x) * cbMToU, y2u = Number(cb.n2M.y) * cbMToU, z2u = Number(cb.n2M.z) * cbMToU;
                if (![x1u, y1u, z1u, x2u, y2u, z2u].every(isFinite)) continue;
                var dLen = Math.sqrt((x2u - x1u) * (x2u - x1u) + (y2u - y1u) * (y2u - y1u) + (z2u - z1u) * (z2u - z1u));
                if (dLen < cbTol) continue;

                var cbKind = (['main_beam', 'secondary_beam', 'additional_beam', 'column'].indexOf(cb.kind) !== -1)
                    ? cb.kind : 'additional_beam';
                var cbDir = 'INCLINED';
                var adx = Math.abs(x2u - x1u), ady = Math.abs(y2u - y1u), adz = Math.abs(z2u - z1u);
                if (ady > cbTol && adx <= cbTol && adz <= cbTol) cbDir = 'VERTICAL';
                else if (ady <= cbTol && adz <= cbTol && adx > cbTol) cbDir = 'X';
                else if (ady <= cbTol && adx <= cbTol && adz > cbTol) cbDir = 'Z';

                var botY = Math.min(y1u, y2u);
                var n1IsSup = (cbKind === 'column' && cb.hasSupport !== false && y1u <= y2u && botY <= minFoundingY + cbTol);
                var n2IsSup = (cbKind === 'column' && cb.hasSupport !== false && y2u < y1u && botY <= minFoundingY + cbTol);
                var cbNodeA = nodeRegistry.getOrCreate(x1u, y1u, z1u, { kind: 'primary', levelId: cb.levelId || 'custom_2node', levelName: cb.levelName || 'Custom 3D', isSupport: n1IsSup });
                var cbNodeB = nodeRegistry.getOrCreate(x2u, y2u, z2u, { kind: 'primary', levelId: cb.levelId || 'custom_2node', levelName: cb.levelName || 'Custom 3D', isSupport: n2IsSup });
                if (cbNodeA.id === cbNodeB.id) continue;

                var cbLabel = String(cb.label || ('B-3D-' + (cbi + 1))).trim();
                var cbW = Number(cb.widthMm) || 0;
                var cbD = Number(cb.depthMm) || 0;
                var avgElev = (y1u + y2u) * 0.5;
                var cbData = {
                    kind: cbKind,
                    levelId: cb.levelId || 'custom_2node',
                    levelName: cb.levelName || ((cbDir === 'VERTICAL') ? 'Custom Column' : ('Elev ' + Geometry.fmtNum(avgElev, 3))),
                    direction: cbDir,
                    gridInfo: cbLabel,
                    beta: Number(cb.beta) || 0,
                    source: 'Custom 2-Node ' + (cbKind === 'column' ? 'Column' : 'Beam') + ': ' + cbLabel,
                    preferredId: (cb.preferredId && isFinite(Number(cb.preferredId)) && Number(cb.preferredId) > 0) ? Number(cb.preferredId) : null,
                    cbId: cb.id || '',
                    isCantilever: Boolean(cb.isCantilever),
                    isCantileverEdge: Boolean(cb.isCantileverEdge)
                };
                if (cbKind === 'column') {
                    cbData.shape = (cb.shape === 'circular') ? 'circular' : 'rectangular';
                    cbData.diaMm = (cbData.shape === 'circular') ? (Number(cb.diaMm || cb.dimXMm || cbD) || Number(project.column && project.column.dimX) || 0) : 0;
                    cbData.dimXMm = cbData.diaMm > 0 ? cbData.diaMm : (cb.dimXMm > 0 ? Number(cb.dimXMm) : (cbD > 0 ? cbD : (Number(project.column && project.column.dimX) || 0)));
                    cbData.dimZMm = cbData.diaMm > 0 ? cbData.diaMm : (cb.dimZMm > 0 ? Number(cb.dimZMm) : (cbW > 0 ? cbW : (Number(project.column && project.column.dimZ) || 0)));
                    addMember(y1u <= y2u ? cbNodeA : cbNodeB, y1u <= y2u ? cbNodeB : cbNodeA, cbData);
                } else {
                    cbData.widthMm = cbW;
                    cbData.depthMm = cbD;
                    addMember(cbNodeA, cbNodeB, cbData);
                }
            }
        }

        // 5. Raised / Partial Level Framing Zones (main beams, optional secondary beams & optional slabs between selected raised columns)
        var raisedZonePlans = [];

        // 4b. Auto-add Beams & Slabs between Additional Columns at every active structural level (per Member Properties!)
        if (opt.autoFrameAdditionalCols !== false && resolvedAddColEntries.length > 0) {
            var slabsCfg = project.slabs || {};
            var isSlabModeOn = (slabsCfg.mode === 'plates' || slabsCfg.mode === 'panels');
            var isMeshModeOn = (slabsCfg.mode === 'plates' && Number(slabsCfg.meshSize) > 0);
            var splitAddAtMesh = Boolean(isMeshModeOn && slabsCfg.splitBeamsAtMesh !== false);

            var mainXZSet = Object.create(null);
            grid.xCoords.forEach(function (gx) {
                grid.zCoords.forEach(function (gz) {
                    mainXZSet[Geometry.round(gx, dec).toFixed(dec) + '|' + Geometry.round(gz, dec).toFixed(dec)] = true;
                });
            });

            function xzKeyFn(x, z) {
                return Geometry.round(x, dec).toFixed(dec) + '|' + Geometry.round(z, dec).toFixed(dec);
            }

            function resolveSlabThkForLv(lv) {
                if (lv.slabThicknessMm && Number(lv.slabThicknessMm) > 0) return Number(lv.slabThicknessMm);
                if (lv.category === 'roof') return Number(slabsCfg.roofThickness) || 0;
                return Number(slabsCfg.floorThickness) || 0;
            }

            for (var fli = 0; fli < levels.length; fli++) {
                var flv = levels[fli];
                if (!flv.hasBeams) continue;

                // All columns (main + additional) present at flv.elevation
                var colPresentXZ = Object.create(null);
                var colLabelAtXZ = Object.create(null);
                var xsRaw = [];
                var zsRaw = [];

                // Main grid columns present at this level
                for (var gix = 0; gix < grid.xCoords.length; gix++) {
                    for (var giz = 0; giz < grid.zCoords.length; giz++) {
                        var gxL = grid.xLabels[gix], gzL = grid.zLabels[giz];
                        if (isColumnExcluded(excludedCols, gxL, gzL)) continue;
                        var rng = resolveColumnElevRange(gxL, gzL);
                        var minC = rng.base !== null ? rng.base : levels[0].elevation;
                        var maxC = rng.top !== null ? rng.top : levels[levels.length - 1].elevation;
                        if (flv.elevation >= minC - 1e-5 && flv.elevation <= maxC + 1e-5) {
                            var mk = xzKeyFn(grid.xCoords[gix], grid.zCoords[giz]);
                            colPresentXZ[mk] = true;
                            colLabelAtXZ[mk] = gxL + '-' + gzL;
                            xsRaw.push(grid.xCoords[gix]);
                            zsRaw.push(grid.zCoords[giz]);
                        }
                    }
                }
                // Additional columns present at this level
                var hasAddAtLv = false;
                resolvedAddColEntries.forEach(function (ae) {
                    if (flv.elevation >= ae.yBase - 1e-5 && flv.elevation <= ae.yTop + 1e-5) {
                        var ak = xzKeyFn(ae.x, ae.z);
                        colPresentXZ[ak] = true;
                        colLabelAtXZ[ak] = ae.label;
                        xsRaw.push(ae.x);
                        zsRaw.push(ae.z);
                        hasAddAtLv = true;
                    }
                });
                if (!hasAddAtLv) continue;

                var allXs = uniqueSorted(xsRaw, dec);
                var allZs = uniqueSorted(zsRaw, dec);

                var isAddTieLv = isTieCategory(flv.category);
                var allowAddSec = Boolean(!isAddTieLv && opt.genSecBeams && opt.beamArrangement && !(flv.category === 'plinth' && !opt.includePlinthSecondaryBeams));
                var allowAddSlab = Boolean(!isAddTieLv && isSlabModeOn && flv.hasSlab && flv.category !== 'plinth');
                var addSlabThk = allowAddSlab ? resolveSlabThkForLv(flv) : 0;

                // Collect edge splits caused by secondary beams or slab mesh in the new enclosed bays
                var xEdgeSplits = Object.create(null); // zKey -> array of x
                var zEdgeSplits = Object.create(null); // xKey -> array of z
                function pushSplit(map, lineVal, ptVal) {
                    var k = Geometry.round(lineVal, dec).toFixed(dec);
                    if (!map[k]) map[k] = [];
                    map[k].push(Geometry.round(ptVal, dec));
                }

                // Enclosed rectangular bays involving at least 1 non-main column
                var addBays = [];
                for (var ax = 0; ax < allXs.length - 1; ax++) {
                    for (var az = 0; az < allZs.length - 1; az++) {
                        var bx1 = allXs[ax], bx2 = allXs[ax + 1];
                        var bz1 = allZs[az], bz2 = allZs[az + 1];
                        var k11 = xzKeyFn(bx1, bz1), k12 = xzKeyFn(bx1, bz2);
                        var k21 = xzKeyFn(bx2, bz1), k22 = xzKeyFn(bx2, bz2);
                        if (!colPresentXZ[k11] || !colPresentXZ[k12] || !colPresentXZ[k21] || !colPresentXZ[k22]) continue;
                        if (mainXZSet[k11] && mainXZSet[k12] && mainXZSet[k21] && mainXZSet[k22]) continue;

                        var nBay = {
                            id: 'ADD-B' + (ax + 1) + '-' + (az + 1),
                            x1: bx1, x2: bx2, z1: bz1, z2: bz2,
                            dx: Geometry.round(bx2 - bx1, dec),
                            dz: Geometry.round(bz2 - bz1, dec)
                        };
                        var addBKey = MemberGenerator.bayKey(flv.elevation, nBay.x1, nBay.z1, nBay.x2, nBay.z2, grid.unit);
                        var addOvDir = (opt.baySecDirOverrides && opt.baySecDirOverrides[addBKey]) || null;
                        var addBayOv = (opt.baySecOverrides && opt.baySecOverrides[addBKey]) || null;
                        var addLvSecCnt = MemberGenerator.resolveSecCountForLevel(flv, opt);
                        var addAutoEval = (opt.beamArrangement === 'sec_auto_is456' && allowAddSec && !addBayOv)
                            ? MemberGenerator.evaluateAutoSecondaryBay(nBay, flv, project, grid.unit)
                            : null;
                        var nSec = allowAddSec ? getBaySecondaryPlan(nBay, opt.beamArrangement, addLvSecCnt, dec, addOvDir, addBayOv, grid.unit, addAutoEval) : { xStations: [], zStations: [], dir: null, crossBeams: [], crossSplitX: [], crossSplitZ: [], isCustom: false, autoEval: addAutoEval };

                        // Register secondary T-junction splits on bay boundary edges
                        if (opt.splitMainAtSecondary !== false) {
                            nSec.zStations.forEach(function (zv) {
                                pushSplit(zEdgeSplits, bx1, zv);
                                pushSplit(zEdgeSplits, bx2, zv);
                            });
                            nSec.xStations.forEach(function (xv) {
                                pushSplit(xEdgeSplits, bz1, xv);
                                pushSplit(xEdgeSplits, bz2, xv);
                            });
                            (nSec.crossBeams || []).forEach(function (cb) {
                                if (cb.dir === 'Z') {
                                    if (Math.abs(cb.start - bz1) < 1e-4) pushSplit(xEdgeSplits, bz1, cb.pos);
                                    if (Math.abs(cb.end - bz2) < 1e-4) pushSplit(xEdgeSplits, bz2, cb.pos);
                                } else {
                                    if (Math.abs(cb.start - bx1) < 1e-4) pushSplit(zEdgeSplits, bx1, cb.pos);
                                    if (Math.abs(cb.end - bx2) < 1e-4) pushSplit(zEdgeSplits, bx2, cb.pos);
                                }
                            });
                        }

                        var bMeshXs = uniqueSorted([bx1, bx2].concat(nSec.xStations).concat(nSec.crossSplitX || []), dec);
                        var bMeshZs = uniqueSorted([bz1, bz2].concat(nSec.zStations).concat(nSec.crossSplitZ || []), dec);
                        if (allowAddSlab && isMeshModeOn && addSlabThk > 0) {
                            var smX = [], smZ = [];
                            for (var smi = 0; smi < bMeshXs.length - 1; smi++) {
                                subdivideSpan(bMeshXs[smi], bMeshXs[smi + 1], Number(slabsCfg.meshSize), dec).forEach(function (v) { smX.push(v); });
                            }
                            for (var smj = 0; smj < bMeshZs.length - 1; smj++) {
                                subdivideSpan(bMeshZs[smj], bMeshZs[smj + 1], Number(slabsCfg.meshSize), dec).forEach(function (v) { smZ.push(v); });
                            }
                            bMeshXs = uniqueSorted(smX, dec);
                            bMeshZs = uniqueSorted(smZ, dec);
                            if (splitAddAtMesh) {
                                bMeshXs.forEach(function (xv) {
                                    if (xv > bx1 + 1e-6 && xv < bx2 - 1e-6) {
                                        pushSplit(xEdgeSplits, bz1, xv);
                                        pushSplit(xEdgeSplits, bz2, xv);
                                    }
                                });
                                bMeshZs.forEach(function (zv) {
                                    if (zv > bz1 + 1e-6 && zv < bz2 - 1e-6) {
                                        pushSplit(zEdgeSplits, bx1, zv);
                                        pushSplit(zEdgeSplits, bx2, zv);
                                    }
                                });
                            }
                        }

                        addBays.push({ bay: nBay, bayKey: addBKey, sec: nSec, meshXs: bMeshXs, meshZs: bMeshZs });
                        if (allowAddSlab && addSlabThk > 0) {
                            raisedZonePlans.push({
                                name: flv.name + ' ' + nBay.id,
                                elevation: flv.elevation,
                                meshXs: bMeshXs,
                                meshZs: bMeshZs,
                                thicknessMm: addSlabThk,
                                meshMode: isMeshModeOn ? 'mesh' : 'panel'
                            });
                        }
                    }
                }

                // Emit main beams along X connecting any consecutive column pair involving >=1 additional column
                if (opt.genMainBeams) {
                    var bpMX = resolveBeamProps(project, flv, false, 'X', 'ADD');
                    var bpMZ = resolveBeamProps(project, flv, false, 'Z', 'ADD');
                    for (var fz = 0; fz < allZs.length; fz++) {
                        if (isAddTieLv && fz !== 0 && fz !== allZs.length - 1) continue;
                        var zVal = allZs[fz];
                        var zKey = Geometry.round(zVal, dec).toFixed(dec);
                        for (var fx = 0; fx < allXs.length - 1; fx++) {
                            var fx1 = allXs[fx], fx2 = allXs[fx + 1];
                            var fk1 = xzKeyFn(fx1, zVal), fk2 = xzKeyFn(fx2, zVal);
                            if (!colPresentXZ[fk1] || !colPresentXZ[fk2]) continue;
                            if (mainXZSet[fk1] && mainXZSet[fk2]) continue;
                            var stX = uniqueSorted([fx1, fx2].concat((xEdgeSplits[zKey] || []).filter(function (v) { return v > fx1 + 1e-6 && v < fx2 - 1e-6; })), dec);
                            for (var sx = 0; sx < stX.length - 1; sx++) {
                                var na = nodeRegistry.getOrCreate(stX[sx], flv.elevation, zVal, { kind: 'primary', levelId: flv.id, levelName: flv.name });
                                var nb = nodeRegistry.getOrCreate(stX[sx + 1], flv.elevation, zVal, { kind: 'primary', levelId: flv.id, levelName: flv.name });
                                addMember(na, nb, {
                                    kind: 'main_beam',
                                    levelId: flv.id,
                                    levelName: flv.name,
                                    direction: 'X',
                                    gridInfo: colLabelAtXZ[fk1] + ' to ' + colLabelAtXZ[fk2],
                                    widthMm: bpMX.widthMm,
                                    depthMm: bpMX.depthMm,
                                    beta: 0,
                                    source: 'Auto Main Beam X between Additional Cols (' + flv.name + ')'
                                });
                            }
                        }
                    }
                    // Emit main beams along Z connecting any consecutive column pair involving >=1 additional column
                    for (var fx2i = 0; fx2i < allXs.length; fx2i++) {
                        if (isAddTieLv && fx2i !== 0 && fx2i !== allXs.length - 1) continue;
                        var xVal = allXs[fx2i];
                        var xKey = Geometry.round(xVal, dec).toFixed(dec);
                        for (var fz2 = 0; fz2 < allZs.length - 1; fz2++) {
                            var fz1 = allZs[fz2], fz2v = allZs[fz2 + 1];
                            var fzk1 = xzKeyFn(xVal, fz1), fzk2 = xzKeyFn(xVal, fz2v);
                            if (!colPresentXZ[fzk1] || !colPresentXZ[fzk2]) continue;
                            if (mainXZSet[fzk1] && mainXZSet[fzk2]) continue;
                            var stZ = uniqueSorted([fz1, fz2v].concat((zEdgeSplits[xKey] || []).filter(function (v) { return v > fz1 + 1e-6 && v < fz2v - 1e-6; })), dec);
                            for (var sz = 0; sz < stZ.length - 1; sz++) {
                                var naz = nodeRegistry.getOrCreate(xVal, flv.elevation, stZ[sz], { kind: 'primary', levelId: flv.id, levelName: flv.name });
                                var nbz = nodeRegistry.getOrCreate(xVal, flv.elevation, stZ[sz + 1], { kind: 'primary', levelId: flv.id, levelName: flv.name });
                                addMember(naz, nbz, {
                                    kind: 'main_beam',
                                    levelId: flv.id,
                                    levelName: flv.name,
                                    direction: 'Z',
                                    gridInfo: colLabelAtXZ[fzk1] + ' to ' + colLabelAtXZ[fzk2],
                                    widthMm: bpMZ.widthMm,
                                    depthMm: bpMZ.depthMm,
                                    beta: 0,
                                    source: 'Auto Main Beam Z between Additional Cols (' + flv.name + ')'
                                });
                            }
                        }
                    }

                    // Fallback: for every additional column at this level, if no column was found along a cardinal
                    // direction (±X / ±Z), connect its main beam directly to the nearest perpendicular main beam
                    // encountered in that direction — splitting that main beam for exact shared FE connectivity.
                    var rayTol = (grid.unit === 'MILLIMETER') ? 1.0 : 1e-3;
                    var rayDirs = [
                        { dx: 1, dz: 0, dir: 'X' },
                        { dx: -1, dz: 0, dir: 'X' },
                        { dx: 0, dz: 1, dir: 'Z' },
                        { dx: 0, dz: -1, dir: 'Z' }
                    ];

                    function splitMainBeamAtNode(targetMem, hitNode) {
                        if (!targetMem || !hitNode) return;
                        if (hitNode.id === targetMem.n1 || hitNode.id === targetMem.n2) return;
                        var nOld1 = nodeRegistry.getById(targetMem.n1);
                        var nOld2 = nodeRegistry.getById(targetMem.n2);
                        if (!nOld1 || !nOld2) return;
                        var oldLo = Math.min(nOld1.id, nOld2.id);
                        var oldHi = Math.max(nOld1.id, nOld2.id);
                        delete usedPairKeys[oldLo + '-' + oldHi];

                        // Reuse targetMem for nOld1 -> hitNode
                        targetMem.n2 = hitNode.id;
                        targetMem.geomKey = MemberGenerator.memberGeomKey(nOld1, hitNode, grid.unit);
                        targetMem.length = Geometry.round(Geometry.dist3D(nOld1, hitNode), 4);
                        var p1Lo = Math.min(nOld1.id, hitNode.id);
                        var p1Hi = Math.max(nOld1.id, hitNode.id);
                        usedPairKeys[p1Lo + '-' + p1Hi] = true;

                        // Add new collinear segment hitNode -> nOld2
                        addMember(hitNode, nOld2, {
                            kind: targetMem.kind,
                            levelId: targetMem.levelId,
                            levelName: targetMem.levelName,
                            direction: targetMem.direction,
                            gridInfo: targetMem.gridInfo,
                            widthMm: targetMem.widthMm,
                            depthMm: targetMem.depthMm,
                            beta: targetMem.beta,
                            source: targetMem.source
                        });
                    }

                    if (!isAddTieLv) resolvedAddColEntries.forEach(function (ae) {
                        if (flv.elevation < ae.yBase - 1e-5 || flv.elevation > ae.yTop + 1e-5) return;
                        var aeNode = nodeRegistry.getOrCreate(ae.x, flv.elevation, ae.z, { kind: 'primary', levelId: flv.id, levelName: flv.name });

                        rayDirs.forEach(function (rd) {
                            // 1. Check if a main beam already leaves ae in this exact direction
                            for (var mi = 0; mi < members.length; mi++) {
                                var em = members[mi];
                                if (em.kind !== 'main_beam' && em.kind !== 'additional_beam') continue;
                                var ea = nodeRegistry.getById(em.n1);
                                var eb = nodeRegistry.getById(em.n2);
                                if (!ea || !eb) continue;
                                if (Math.abs(ea.y - flv.elevation) > rayTol || Math.abs(eb.y - flv.elevation) > rayTol) continue;
                                var other = null;
                                if (Math.abs(ea.x - ae.x) < rayTol && Math.abs(ea.z - ae.z) < rayTol) other = eb;
                                else if (Math.abs(eb.x - ae.x) < rayTol && Math.abs(eb.z - ae.z) < rayTol) other = ea;
                                if (!other) continue;
                                if (rd.dx !== 0) {
                                    if (Math.abs(other.z - ae.z) < rayTol && (other.x - ae.x) * rd.dx > rayTol) return;
                                } else {
                                    if (Math.abs(other.x - ae.x) < rayTol && (other.z - ae.z) * rd.dz > rayTol) return;
                                }
                            }

                            // 2. Find nearest column along this ray (so we don't shoot past an existing column)
                            var nearestColDist = Infinity;
                            Object.keys(colPresentXZ).forEach(function (ck) {
                                var cParts = ck.split('|');
                                var cx = Number(cParts[0]), cz = Number(cParts[1]);
                                if (rd.dx !== 0) {
                                    if (Math.abs(cz - ae.z) < rayTol && (cx - ae.x) * rd.dx > rayTol) {
                                        var dcx = Math.abs(cx - ae.x);
                                        if (dcx < nearestColDist) nearestColDist = dcx;
                                    }
                                } else {
                                    if (Math.abs(cx - ae.x) < rayTol && (cz - ae.z) * rd.dz > rayTol) {
                                        var dcz = Math.abs(cz - ae.z);
                                        if (dcz < nearestColDist) nearestColDist = dcz;
                                    }
                                }
                            });

                            // 3. Find nearest perpendicular main beam strictly ahead along this ray
                            var bestBeam = null;
                            var bestDist = Infinity;
                            var hitX = 0, hitZ = 0;
                            for (var mj = 0; mj < members.length; mj++) {
                                var cm = members[mj];
                                if (cm.kind !== 'main_beam' && cm.kind !== 'additional_beam') continue;
                                var ca = nodeRegistry.getById(cm.n1);
                                var cb = nodeRegistry.getById(cm.n2);
                                if (!ca || !cb) continue;
                                if (Math.abs(ca.y - flv.elevation) > rayTol || Math.abs(cb.y - flv.elevation) > rayTol) continue;

                                if (rd.dx !== 0) {
                                    // Ray along ±X intersects perpendicular Z-beam
                                    if (Math.abs(ca.x - cb.x) > rayTol) continue;
                                    var bx = ca.x;
                                    var dxAhead = (bx - ae.x) * rd.dx;
                                    if (dxAhead <= rayTol) continue;
                                    var zMin = Math.min(ca.z, cb.z), zMax = Math.max(ca.z, cb.z);
                                    if (ae.z < zMin - rayTol || ae.z > zMax + rayTol) continue;
                                    if (dxAhead < bestDist) {
                                        bestDist = dxAhead;
                                        bestBeam = cm;
                                        hitX = Geometry.round(bx, dec);
                                        hitZ = Geometry.round(ae.z, dec);
                                    }
                                } else {
                                    // Ray along ±Z intersects perpendicular X-beam
                                    if (Math.abs(ca.z - cb.z) > rayTol) continue;
                                    var bz = ca.z;
                                    var dzAhead = (bz - ae.z) * rd.dz;
                                    if (dzAhead <= rayTol) continue;
                                    var xMin = Math.min(ca.x, cb.x), xMax = Math.max(ca.x, cb.x);
                                    if (ae.x < xMin - rayTol || ae.x > xMax + rayTol) continue;
                                    if (dzAhead < bestDist) {
                                        bestDist = dzAhead;
                                        bestBeam = cm;
                                        hitX = Geometry.round(ae.x, dec);
                                        hitZ = Geometry.round(bz, dec);
                                    }
                                }
                            }

                            if (!bestBeam) return;
                            if (nearestColDist < bestDist - rayTol) return;

                            var candHit = { x: hitX, y: Geometry.round(flv.elevation, dec), z: hitZ };
                            var candKey = MemberGenerator.memberGeomKey(aeNode, candHit, grid.unit);
                            if (excludedGeomKeys[candKey]) return;

                            var hitNode = nodeRegistry.getOrCreate(hitX, flv.elevation, hitZ, { kind: 'secondary', levelId: flv.id, levelName: flv.name });
                            splitMainBeamAtNode(bestBeam, hitNode);
                            var bpConn = (rd.dir === 'X') ? bpMX : bpMZ;
                            addMember(aeNode, hitNode, {
                                kind: 'main_beam',
                                levelId: flv.id,
                                levelName: flv.name,
                                direction: rd.dir,
                                gridInfo: ae.label + ' to MainBeam-' + (rd.dir === 'X' ? 'Z' : 'X'),
                                widthMm: bpConn.widthMm,
                                depthMm: bpConn.depthMm,
                                beta: 0,
                                source: 'Auto Main Beam ' + rd.dir + ' (Column to Main Beam, ' + flv.name + ')'
                            });
                        });
                    });
                }

                // Emit secondary beams inside enclosed additional bays (per level's Secondary Beam W x D!)
                if (allowAddSec) {
                    addBays.forEach(function (ab) {
                        var b = ab.bay, sec = ab.sec;
                        if (!sec.dir) return;
                        var bpS = resolveBeamProps(project, flv, true, sec.dir, b.id);
                        if (sec.dir === 'X') {
                            var ptsAddX = splitAddAtMesh ? ab.meshXs : uniqueSorted([b.x1, b.x2].concat(sec.crossSplitX || []), dec);
                            sec.zStations.forEach(function (zv, idx) {
                                for (var p = 0; p < ptsAddX.length - 1; p++) {
                                    var sa = nodeRegistry.getOrCreate(ptsAddX[p], flv.elevation, zv, { kind: 'secondary', levelId: flv.id, levelName: flv.name });
                                    var sb = nodeRegistry.getOrCreate(ptsAddX[p + 1], flv.elevation, zv, { kind: 'secondary', levelId: flv.id, levelName: flv.name });
                                    addMember(sa, sb, {
                                        kind: 'secondary_beam',
                                        levelId: flv.id,
                                        levelName: flv.name,
                                        direction: 'X',
                                        gridInfo: b.id + ' SB-' + (idx + 1),
                                        bayKey: ab.bayKey || '',
                                        bayLabel: b.id + ' (' + flv.name + ')',
                                        secRole: 'parallel',
                                        secPos: zv,
                                        secStart: b.x1,
                                        secEnd: b.x2,
                                        widthMm: bpS.widthMm,
                                        depthMm: bpS.depthMm,
                                        beta: 0,
                                        source: 'Auto Secondary Beam X in ' + b.id + ' (' + flv.name + ')'
                                    });
                                }
                            });
                        } else if (sec.dir === 'Z') {
                            var ptsAddZ = splitAddAtMesh ? ab.meshZs : uniqueSorted([b.z1, b.z2].concat(sec.crossSplitZ || []), dec);
                            sec.xStations.forEach(function (xv, idx) {
                                for (var pz = 0; pz < ptsAddZ.length - 1; pz++) {
                                    var saz = nodeRegistry.getOrCreate(xv, flv.elevation, ptsAddZ[pz], { kind: 'secondary', levelId: flv.id, levelName: flv.name });
                                    var sbz = nodeRegistry.getOrCreate(xv, flv.elevation, ptsAddZ[pz + 1], { kind: 'secondary', levelId: flv.id, levelName: flv.name });
                                    addMember(saz, sbz, {
                                        kind: 'secondary_beam',
                                        levelId: flv.id,
                                        levelName: flv.name,
                                        direction: 'Z',
                                        gridInfo: b.id + ' SB-' + (idx + 1),
                                        bayKey: ab.bayKey || '',
                                        bayLabel: b.id + ' (' + flv.name + ')',
                                        secRole: 'parallel',
                                        secPos: xv,
                                        secStart: b.z1,
                                        secEnd: b.z2,
                                        widthMm: bpS.widthMm,
                                        depthMm: bpS.depthMm,
                                        beta: 0,
                                        source: 'Auto Secondary Beam Z in ' + b.id + ' (' + flv.name + ')'
                                    });
                                }
                            });
                        }
                        // Cross secondary beams in additional bay
                        (sec.crossBeams || []).forEach(function (cb, cIdx) {
                            var cw = cb.widthMm > 0 ? cb.widthMm : bpS.widthMm;
                            var cd = cb.depthMm > 0 ? cb.depthMm : bpS.depthMm;
                            if (cb.dir === 'Z') {
                                var czp = uniqueSorted([cb.start, cb.end].concat(ab.meshZs.filter(function (v) { return v > cb.start + 1e-6 && v < cb.end - 1e-6; })), dec);
                                for (var cp = 0; cp < czp.length - 1; cp++) {
                                    var ca = nodeRegistry.getOrCreate(cb.pos, flv.elevation, czp[cp], { kind: 'secondary', levelId: flv.id, levelName: flv.name });
                                    var cbn = nodeRegistry.getOrCreate(cb.pos, flv.elevation, czp[cp + 1], { kind: 'secondary', levelId: flv.id, levelName: flv.name });
                                    addMember(ca, cbn, {
                                        kind: 'secondary_beam', levelId: flv.id, levelName: flv.name, direction: 'Z',
                                        gridInfo: b.id + ' CSB-' + (cIdx + 1), bayKey: ab.bayKey || '', bayLabel: b.id + ' (' + flv.name + ')',
                                        secRole: 'cross', secId: cb.id, secPos: cb.pos, secStart: cb.start, secEnd: cb.end,
                                        widthMm: cw, depthMm: cd, beta: 0, source: 'Cross Secondary Beam Z in ' + b.id + ' (' + flv.name + ')'
                                    });
                                }
                            } else {
                                var cxp = uniqueSorted([cb.start, cb.end].concat(ab.meshXs.filter(function (v) { return v > cb.start + 1e-6 && v < cb.end - 1e-6; })), dec);
                                for (var cpx = 0; cpx < cxp.length - 1; cpx++) {
                                    var cax = nodeRegistry.getOrCreate(cxp[cpx], flv.elevation, cb.pos, { kind: 'secondary', levelId: flv.id, levelName: flv.name });
                                    var cbx = nodeRegistry.getOrCreate(cxp[cpx + 1], flv.elevation, cb.pos, { kind: 'secondary', levelId: flv.id, levelName: flv.name });
                                    addMember(cax, cbx, {
                                        kind: 'secondary_beam', levelId: flv.id, levelName: flv.name, direction: 'X',
                                        gridInfo: b.id + ' CSB-' + (cIdx + 1), bayKey: ab.bayKey || '', bayLabel: b.id + ' (' + flv.name + ')',
                                        secRole: 'cross', secId: cb.id, secPos: cb.pos, secStart: cb.start, secEnd: cb.end,
                                        widthMm: cw, depthMm: cd, beta: 0, source: 'Cross Secondary Beam X in ' + b.id + ' (' + flv.name + ')'
                                    });
                                }
                            }
                        });
                    });
                }
            }
        }
        for (var rzIdx = 0; rzIdx < resolvedRaisedZones.length; rzIdx++) {
            var rzp = resolvedRaisedZones[rzIdx];
            var rz = rzp.zone;
            if (rzp.points.length < 2) continue;

            var doRzSec = Boolean(rz.addSecBeams && rzp.xs.length >= 2 && rzp.zs.length >= 2 &&
                Number(rz.secCount !== undefined ? rz.secCount : 1) > 0 &&
                Number(rz.secW) > 0 && Number(rz.secD) > 0);
            var rzSecDir = rz.secDir || 'sec_larger_span_auto';
            var rzSecCount = Math.max(0, parseInt(rz.secCount !== undefined ? rz.secCount : 1, 10) || 0);
            var rzSecW = Number(rz.secW) || 0;
            var rzSecD = Number(rz.secD) || 0;

            var rzSecXStations = []; // secondary beams running along Z (at fixed X)
            var rzSecZStations = []; // secondary beams running along X (at fixed Z)
            var rzSubBays = [];

            if (doRzSec) {
                for (var bix = 0; bix < rzp.xs.length - 1; bix++) {
                    for (var biz = 0; biz < rzp.zs.length - 1; biz++) {
                        var subBay = {
                            x1: rzp.xs[bix], x2: rzp.xs[bix + 1],
                            z1: rzp.zs[biz], z2: rzp.zs[biz + 1],
                            dx: Geometry.round(rzp.xs[bix + 1] - rzp.xs[bix], dec),
                            dz: Geometry.round(rzp.zs[biz + 1] - rzp.zs[biz], dec)
                        };
                        var rzBKey = MemberGenerator.bayKey(rzp.elevation, subBay.x1, subBay.z1, subBay.x2, subBay.z2, grid.unit);
                        var rzOvDir = (opt.baySecDirOverrides && opt.baySecDirOverrides[rzBKey]) || null;
                        var rzBayOv = (opt.baySecOverrides && opt.baySecOverrides[rzBKey]) || null;
                        var rzAutoEval = (rzSecDir === 'sec_auto_is456' && !rzBayOv)
                            ? MemberGenerator.evaluateAutoSecondaryBay(subBay, { id: 'rz', name: rzp.name, category: 'floor', hasSlab: rzp.hasSlab, slabThicknessMm: rzp.thicknessMm }, project, grid.unit)
                            : null;
                        var secPlan = getBaySecondaryPlan(subBay, rzSecDir, rzSecCount, dec, rzOvDir, rzBayOv, grid.unit, rzAutoEval);
                        secPlan.xStations.forEach(function (xv) { rzSecXStations.push(xv); });
                        secPlan.zStations.forEach(function (zv) { rzSecZStations.push(zv); });
                        (secPlan.crossSplitX || []).forEach(function (xv) { rzSecXStations.push(xv); });
                        (secPlan.crossSplitZ || []).forEach(function (zv) { rzSecZStations.push(zv); });
                        rzSubBays.push({ bay: subBay, bayKey: rzBKey, sec: secPlan });
                    }
                }
            }

            // Base X/Z stations include zone column lines + any secondary beam lines
            var baseXs = uniqueSorted(rzp.xs.concat(rzSecXStations), dec);
            var baseZs = uniqueSorted(rzp.zs.concat(rzSecZStations), dec);

            var useMesh = Boolean(rz.addSlab && rz.meshMode === 'mesh' && Number(rz.meshSize) > 0);
            var meshXs = [];
            var meshZs = [];
            if (useMesh) {
                for (var mx = 0; mx < baseXs.length - 1; mx++) {
                    subdivideSpan(baseXs[mx], baseXs[mx + 1], Number(rz.meshSize), dec).forEach(function (v) { meshXs.push(v); });
                }
                for (var mz = 0; mz < baseZs.length - 1; mz++) {
                    subdivideSpan(baseZs[mz], baseZs[mz + 1], Number(rz.meshSize), dec).forEach(function (v) { meshZs.push(v); });
                }
                meshXs = uniqueSorted(meshXs, dec);
                meshZs = uniqueSorted(meshZs, dec);
            } else {
                meshXs = baseXs.slice();
                meshZs = baseZs.slice();
            }

            if (rz.addBeams !== false && Number(rz.beamW) > 0 && Number(rz.beamD) > 0) {
                var bw = Number(rz.beamW), bd = Number(rz.beamD);
                // Main beams along X on each zone Z gridline (split at secondary beam & mesh nodes)
                for (var jz = 0; jz < rzp.zs.length; jz++) {
                    var zv = rzp.zs[jz];
                    for (var ixS = 0; ixS < meshXs.length - 1; ixS++) {
                        var na = nodeRegistry.getOrCreate(meshXs[ixS], rzp.elevation, zv, { kind: 'primary', levelId: 'raised_zone', levelName: rzp.name });
                        var nb = nodeRegistry.getOrCreate(meshXs[ixS + 1], rzp.elevation, zv, { kind: 'primary', levelId: 'raised_zone', levelName: rzp.name });
                        addMember(na, nb, {
                            kind: 'additional_beam',
                            levelId: 'raised_zone',
                            levelName: rzp.name + ' (' + Geometry.fmtNum(rzp.elevation, 3) + ')',
                            direction: 'X',
                            gridInfo: rzp.name + ' X',
                            widthMm: bw,
                            depthMm: bd,
                            beta: 0,
                            source: 'Raised Zone Beam X: ' + rzp.name + ' (' + Geometry.fmtNum(rzp.elevation, 3) + ')'
                        });
                    }
                }
                // Main beams along Z on each zone X gridline (split at secondary beam & mesh nodes)
                for (var jx = 0; jx < rzp.xs.length; jx++) {
                    var xv = rzp.xs[jx];
                    for (var izS = 0; izS < meshZs.length - 1; izS++) {
                        var naz = nodeRegistry.getOrCreate(xv, rzp.elevation, meshZs[izS], { kind: 'primary', levelId: 'raised_zone', levelName: rzp.name });
                        var nbz = nodeRegistry.getOrCreate(xv, rzp.elevation, meshZs[izS + 1], { kind: 'primary', levelId: 'raised_zone', levelName: rzp.name });
                        addMember(naz, nbz, {
                            kind: 'additional_beam',
                            levelId: 'raised_zone',
                            levelName: rzp.name + ' (' + Geometry.fmtNum(rzp.elevation, 3) + ')',
                            direction: 'Z',
                            gridInfo: rzp.name + ' Z',
                            widthMm: bw,
                            depthMm: bd,
                            beta: 0,
                            source: 'Raised Zone Beam Z: ' + rzp.name + ' (' + Geometry.fmtNum(rzp.elevation, 3) + ')'
                        });
                    }
                }
            }

            // Secondary beams inside each sub-bay of the raised zone (split cleanly at mesh/crossing nodes)
            if (doRzSec) {
                rzSubBays.forEach(function (sb) {
                    var bay = sb.bay;
                    var sec = sb.sec;
                    if (sec.dir === 'X') {
                        sec.zStations.forEach(function (szv, idx) {
                            var ptsX = meshXs.filter(function (v) { return v >= bay.x1 - 1e-6 && v <= bay.x2 + 1e-6; });
                            for (var p = 0; p < ptsX.length - 1; p++) {
                                var sA = nodeRegistry.getOrCreate(ptsX[p], rzp.elevation, szv, { kind: 'secondary', levelId: 'raised_zone', levelName: rzp.name });
                                var sB = nodeRegistry.getOrCreate(ptsX[p + 1], rzp.elevation, szv, { kind: 'secondary', levelId: 'raised_zone', levelName: rzp.name });
                                addMember(sA, sB, {
                                    kind: 'secondary_beam',
                                    levelId: 'raised_zone',
                                    levelName: rzp.name + ' (' + Geometry.fmtNum(rzp.elevation, 3) + ')',
                                    direction: 'X',
                                    gridInfo: rzp.name + ' SB-' + (idx + 1),
                                    bayKey: sb.bayKey || '',
                                    bayLabel: rzp.name + ' (' + Geometry.fmtNum(rzp.elevation, 3) + ')',
                                    secRole: 'parallel',
                                    secPos: szv,
                                    secStart: bay.x1,
                                    secEnd: bay.x2,
                                    widthMm: rzSecW,
                                    depthMm: rzSecD,
                                    beta: 0,
                                    source: 'Raised Zone Secondary Beam X: ' + rzp.name + ' (' + Geometry.fmtNum(rzp.elevation, 3) + ')'
                                });
                            }
                        });
                    } else if (sec.dir === 'Z') {
                        sec.xStations.forEach(function (sxv, idx) {
                            var ptsZ = meshZs.filter(function (v) { return v >= bay.z1 - 1e-6 && v <= bay.z2 + 1e-6; });
                            for (var pz = 0; pz < ptsZ.length - 1; pz++) {
                                var sAz = nodeRegistry.getOrCreate(sxv, rzp.elevation, ptsZ[pz], { kind: 'secondary', levelId: 'raised_zone', levelName: rzp.name });
                                var sBz = nodeRegistry.getOrCreate(sxv, rzp.elevation, ptsZ[pz + 1], { kind: 'secondary', levelId: 'raised_zone', levelName: rzp.name });
                                addMember(sAz, sBz, {
                                    kind: 'secondary_beam',
                                    levelId: 'raised_zone',
                                    levelName: rzp.name + ' (' + Geometry.fmtNum(rzp.elevation, 3) + ')',
                                    direction: 'Z',
                                    gridInfo: rzp.name + ' SB-' + (idx + 1),
                                    bayKey: sb.bayKey || '',
                                    bayLabel: rzp.name + ' (' + Geometry.fmtNum(rzp.elevation, 3) + ')',
                                    secRole: 'parallel',
                                    secPos: sxv,
                                    secStart: bay.z1,
                                    secEnd: bay.z2,
                                    widthMm: rzSecW,
                                    depthMm: rzSecD,
                                    beta: 0,
                                    source: 'Raised Zone Secondary Beam Z: ' + rzp.name + ' (' + Geometry.fmtNum(rzp.elevation, 3) + ')'
                                });
                            }
                        });
                    }
                    // Cross secondary beams in raised zone sub-bay
                    (sec.crossBeams || []).forEach(function (cb, cIdx) {
                        var cw = cb.widthMm > 0 ? cb.widthMm : rzSecW;
                        var cd = cb.depthMm > 0 ? cb.depthMm : rzSecD;
                        if (cb.dir === 'Z') {
                            var czp = uniqueSorted([cb.start, cb.end].concat(meshZs.filter(function (v) { return v > cb.start + 1e-6 && v < cb.end - 1e-6; })), dec);
                            for (var cp = 0; cp < czp.length - 1; cp++) {
                                var ca = nodeRegistry.getOrCreate(cb.pos, rzp.elevation, czp[cp], { kind: 'secondary', levelId: 'raised_zone', levelName: rzp.name });
                                var cbn = nodeRegistry.getOrCreate(cb.pos, rzp.elevation, czp[cp + 1], { kind: 'secondary', levelId: 'raised_zone', levelName: rzp.name });
                                addMember(ca, cbn, {
                                    kind: 'secondary_beam', levelId: 'raised_zone',
                                    levelName: rzp.name + ' (' + Geometry.fmtNum(rzp.elevation, 3) + ')', direction: 'Z',
                                    gridInfo: rzp.name + ' CSB-' + (cIdx + 1), bayKey: sb.bayKey || '',
                                    bayLabel: rzp.name + ' (' + Geometry.fmtNum(rzp.elevation, 3) + ')',
                                    secRole: 'cross', secId: cb.id, secPos: cb.pos, secStart: cb.start, secEnd: cb.end,
                                    widthMm: cw, depthMm: cd, beta: 0,
                                    source: 'Raised Zone Cross Secondary Beam Z: ' + rzp.name + ' (' + Geometry.fmtNum(rzp.elevation, 3) + ')'
                                });
                            }
                        } else {
                            var cxp = uniqueSorted([cb.start, cb.end].concat(meshXs.filter(function (v) { return v > cb.start + 1e-6 && v < cb.end - 1e-6; })), dec);
                            for (var cpx = 0; cpx < cxp.length - 1; cpx++) {
                                var cax = nodeRegistry.getOrCreate(cxp[cpx], rzp.elevation, cb.pos, { kind: 'secondary', levelId: 'raised_zone', levelName: rzp.name });
                                var cbx = nodeRegistry.getOrCreate(cxp[cpx + 1], rzp.elevation, cb.pos, { kind: 'secondary', levelId: 'raised_zone', levelName: rzp.name });
                                addMember(cax, cbx, {
                                    kind: 'secondary_beam', levelId: 'raised_zone',
                                    levelName: rzp.name + ' (' + Geometry.fmtNum(rzp.elevation, 3) + ')', direction: 'X',
                                    gridInfo: rzp.name + ' CSB-' + (cIdx + 1), bayKey: sb.bayKey || '',
                                    bayLabel: rzp.name + ' (' + Geometry.fmtNum(rzp.elevation, 3) + ')',
                                    secRole: 'cross', secId: cb.id, secPos: cb.pos, secStart: cb.start, secEnd: cb.end,
                                    widthMm: cw, depthMm: cd, beta: 0,
                                    source: 'Raised Zone Cross Secondary Beam X: ' + rzp.name + ' (' + Geometry.fmtNum(rzp.elevation, 3) + ')'
                                });
                            }
                        }
                    });
                });
            }

            if (rz.addSlab && rzp.xs.length >= 2 && rzp.zs.length >= 2 && Number(rz.slabThk) > 0) {
                raisedZonePlans.push({
                    name: rzp.name,
                    elevation: rzp.elevation,
                    meshXs: meshXs,
                    meshZs: meshZs,
                    thicknessMm: Number(rz.slabThk),
                    meshMode: rz.meshMode || 'panel'
                });
            }
        }

        return {
            members: members,
            levelPlans: levelPlans,
            raisedZonePlans: raisedZonePlans,
            nextMemberId: nextMemId
        };
    };

    global.MemberGenerator = MemberGenerator;
})(typeof window !== 'undefined' ? window : globalThis);
