/*
 * geometry.js — Coordinate System, Unit Conversions & Grid Generation Helpers
 * In STAAD SPACE: X = Length (horiz), Y = Elevation (vertical up), Z = Width (horiz).
 */
(function (global) {
    'use strict';

    var Geometry = {};

    Geometry.round = function (val, decimals) {
        if (decimals === undefined) decimals = 4;
        var f = Math.pow(10, decimals);
        var r = Math.round((Number(val) + Number.EPSILON) * f) / f;
        return Object.is(r, -0) ? 0 : r;
    };

    Geometry.coordKey = function (x, y, z, decimals) {
        if (decimals === undefined) decimals = 4;
        return Geometry.round(x, decimals).toFixed(decimals) + '|' +
               Geometry.round(y, decimals).toFixed(decimals) + '|' +
               Geometry.round(z, decimals).toFixed(decimals);
    };

    // Convert length between METER and MILLIMETER
    Geometry.convertLength = function (val, fromUnit, toUnit) {
        var n = Number(val);
        if (!isFinite(n)) return NaN;
        if (fromUnit === toUnit) return n;
        if (fromUnit === 'METER' && toUnit === 'MILLIMETER') return Geometry.round(n * 1000, 4);
        if (fromUnit === 'MILLIMETER' && toUnit === 'METER') return Geometry.round(n / 1000, 6);
        if (fromUnit === 'MM' && toUnit === 'METER') return Geometry.round(n / 1000, 6);
        if (fromUnit === 'MM' && toUnit === 'MILLIMETER') return n;
        if (fromUnit === 'METER' && toUnit === 'MM') return Geometry.round(n * 1000, 4);
        return n;
    };

    Geometry.unitShort = function (lengthUnit) {
        return lengthUnit === 'MILLIMETER' ? 'mm' : 'm';
    };

    Geometry.forceShort = function (forceUnit) {
        if (forceUnit === 'NEWTON') return 'N';
        if (forceUnit === 'KG') return 'kgf';
        if (forceUnit === 'MTON') return 'MT';
        return 'kN';
    };

    // Force conversion helper (returns multiplier from fromForce -> toForce)
    // Note: STAAD MTON = metric ton-force = 1000 kgf = 9806.65 N (distinct from US short TON).
    Geometry.forceFactor = function (fromForce, toForce) {
        var toNewton = { KN: 1000, NEWTON: 1, KG: 9.80665, MTON: 9806.65 };
        var a = toNewton[fromForce] || 1000;
        var b = toNewton[toForce] || 1000;
        return a / b;
    };

    // Pressure / Young's modulus conversion (force / length^2)
    Geometry.convertStress = function (val, fromForce, fromLen, toForce, toLen) {
        var n = Number(val);
        if (!isFinite(n)) return NaN;
        var f = Geometry.forceFactor(fromForce, toForce);
        var lScale = Geometry.convertLength(1, toLen, fromLen); // 1 toLen in fromLen
        return n * f * lScale * lScale;
    };

    // Density conversion (force / length^3)
    Geometry.convertDensity = function (val, fromForce, fromLen, toForce, toLen) {
        var n = Number(val);
        if (!isFinite(n)) return NaN;
        var f = Geometry.forceFactor(fromForce, toForce);
        var lScale = Geometry.convertLength(1, toLen, fromLen);
        return n * f * lScale * lScale * lScale;
    };

    // Format STAAD numeric output cleanly
    Geometry.fmtNum = function (val, decimals) {
        if (decimals === undefined) decimals = 3;
        var n = Number(val);
        if (!isFinite(n)) return '0';
        var r = Geometry.round(n, decimals);
        if (Math.abs(r) < 1e-9) return '0';
        return r.toFixed(decimals).replace(/\.?0+$/, '');
    };

    Geometry.fmtCoord = function (val, lengthUnit) {
        var dec = lengthUnit === 'MILLIMETER' ? 1 : 4;
        var r = Geometry.round(val, dec);
        if (Math.abs(r) < 1e-9) return lengthUnit === 'MILLIMETER' ? '0.0' : '0.000';
        return r.toFixed(lengthUnit === 'MILLIMETER' ? 1 : 3);
    };

    // Compute grid coordinates along one axis from project geometry axis config
    Geometry.computeAxisCoords = function (mode, totalLen, intervals, customSpacingsStr) {
        var result = { coords: [], spacings: [], errors: [], total: 0 };
        if (mode === 'custom') {
            var rawParts = String(customSpacingsStr || '')
                .split(/[\s,;]+/)
                .map(function (s) { return s.trim(); })
                .filter(function (s) { return s.length > 0; });
            if (rawParts.length === 0) {
                result.errors.push('Custom grid spacings are empty.');
                return result;
            }
            var cum = 0;
            result.coords.push(0);
            for (var i = 0; i < rawParts.length; i++) {
                var sp = Number(rawParts[i]);
                if (!isFinite(sp) || sp <= 0) {
                    result.errors.push('Invalid custom spacing "' + rawParts[i] + '" at bay ' + (i + 1) + ' (must be > 0).');
                    return result;
                }
                result.spacings.push(Geometry.round(sp, 4));
                cum = Geometry.round(cum + sp, 4);
                result.coords.push(cum);
            }
            result.total = cum;
            return result;
        }

        // Uniform mode
        var len = Number(totalLen);
        var n = Math.floor(Number(intervals));
        if (!isFinite(len) || len <= 0) {
            result.errors.push('Total building dimension must be greater than zero.');
            return result;
        }
        if (!isFinite(n) || n < 1 || Number(intervals) !== n) {
            result.errors.push('Number of grid intervals must be a positive integer (>= 1).');
            return result;
        }
        var spacing = len / n;
        result.coords.push(0);
        for (var j = 1; j <= n; j++) {
            result.spacings.push(Geometry.round(spacing, 4));
            var c = (j === n) ? Geometry.round(len, 4) : Geometry.round(j * spacing, 4);
            result.coords.push(c);
        }
        result.total = Geometry.round(len, 4);
        return result;
    };

    // Build complete grid structure in active project length unit
    Geometry.buildGrid = function (project) {
        var g = project.geometry;
        var xAxis = Geometry.computeAxisCoords(g.xMode, g.lengthX, g.intervalsX, g.customSpacingsX);
        var zAxis = Geometry.computeAxisCoords(g.zMode, g.lengthZ, g.intervalsZ, g.customSpacingsZ);

        var xPref = (g.xPrefix !== undefined && g.xPrefix !== null && String(g.xPrefix).trim() !== '') ? String(g.xPrefix).trim() : 'X';
        var zPref = (g.zPrefix !== undefined && g.zPrefix !== null && String(g.zPrefix).trim() !== '') ? String(g.zPrefix).trim() : 'Z';
        var custX = String(g.customXLabels || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
        var custZ = String(g.customZLabels || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
        var xLabels = xAxis.coords.map(function (_, i) { return (custX[i] !== undefined) ? custX[i] : (xPref + (i + 1)); });
        var zLabels = zAxis.coords.map(function (_, i) { return (custZ[i] !== undefined) ? custZ[i] : (zPref + (i + 1)); });

        var bays = [];
        for (var ix = 0; ix < xAxis.coords.length - 1; ix++) {
            for (var iz = 0; iz < zAxis.coords.length - 1; iz++) {
                var dx = Geometry.round(xAxis.coords[ix + 1] - xAxis.coords[ix], 4);
                var dz = Geometry.round(zAxis.coords[iz + 1] - zAxis.coords[iz], 4);
                bays.push({
                    id: 'B' + (ix + 1) + '-' + (iz + 1),
                    ix: ix,
                    iz: iz,
                    x1: xAxis.coords[ix],
                    x2: xAxis.coords[ix + 1],
                    z1: zAxis.coords[iz],
                    z2: zAxis.coords[iz + 1],
                    dx: dx,
                    dz: dz,
                    labelX1: xLabels[ix],
                    labelX2: xLabels[ix + 1],
                    labelZ1: zLabels[iz],
                    labelZ2: zLabels[iz + 1]
                });
            }
        }

        // Active, valid, numerically specified levels sorted ascending by elevation
        var opt = project.options || {};
        var selectedFilter = (opt.scopePreset === 'selected_levels' && Array.isArray(opt.selectedLevelIds))
            ? opt.selectedLevelIds
            : null;

        var activeLevels = [];
        var allLevels = project.levels || [];
        for (var l = 0; l < allLevels.length; l++) {
            var lv = allLevels[l];
            if (!lv.enabled) continue;
            if (lv.elevation === null || lv.elevation === '' || lv.elevation === undefined) continue;
            var elev = Number(lv.elevation);
            if (!isFinite(elev)) continue;
            if (selectedFilter && selectedFilter.indexOf(lv.id) === -1) continue;
            activeLevels.push(Object.assign({}, lv, { elevation: Geometry.round(elev, 4) }));
        }
        activeLevels.sort(function (a, b) { return a.elevation - b.elevation; });

        var addXGrids = (g.additionalXGrids || []).filter(function (ag) {
            return ag && ag.coord !== null && ag.coord !== '' && isFinite(Number(ag.coord));
        }).map(function (ag, idx) {
            return {
                id: ag.id || ('ax_' + idx),
                label: (ag.label && String(ag.label).trim()) ? String(ag.label).trim() : ('AX' + (idx + 1)),
                coord: Geometry.round(Number(ag.coord), 4)
            };
        });
        var addZGrids = (g.additionalZGrids || []).filter(function (ag) {
            return ag && ag.coord !== null && ag.coord !== '' && isFinite(Number(ag.coord));
        }).map(function (ag, idx) {
            return {
                id: ag.id || ('az_' + idx),
                label: (ag.label && String(ag.label).trim()) ? String(ag.label).trim() : ('AZ' + (idx + 1)),
                coord: Geometry.round(Number(ag.coord), 4)
            };
        });

        return {
            xCoords: xAxis.coords,
            zCoords: zAxis.coords,
            xSpacings: xAxis.spacings,
            zSpacings: zAxis.spacings,
            xLabels: xLabels,
            zLabels: zLabels,
            addXGrids: addXGrids,
            addZGrids: addZGrids,
            totalX: xAxis.total,
            totalZ: zAxis.total,
            bays: bays,
            activeLevels: activeLevels,
            errors: xAxis.errors.concat(zAxis.errors),
            unit: project.lengthUnit
        };
    };

    // Normalize grid labels so curly quotes / primes / backticks match ASCII apostrophe (e.g. Z1’ / Z1′ -> Z1')
    function normGridLabel(s) {
        return String(s === null || s === undefined ? '' : s)
            .trim()
            .toUpperCase()
            .replace(/[\u2018\u2019\u201B\u2032\u0060]/g, "'");
    }
    Geometry.normGridLabel = normGridLabel;

    function isZToken(tok) {
        return tok === 'Z*' || /^Z\d/.test(tok) || /^AZ\d/.test(tok) || tok.indexOf('Z') === 0;
    }
    function isXToken(tok) {
        return tok === 'X*' || /^X\d/.test(tok) || /^AX\d/.test(tok) || tok.indexOf('X') === 0;
    }

    function matchSingleGridToken(token, xNorm, zNorm) {
        var t = normGridLabel(token);
        if (!t) return false;
        if (t === '*' || t === 'ALL') return true;

        // Direct full label match (e.g. custom additional column name "ST-C1" or exact "X1-Z1'")
        var fullXZ = xNorm + '-' + zNorm;
        var fullZX = zNorm + '-' + xNorm;
        if (t === fullXZ || t === fullZX) return true;

        var parts = t.split(/[-:\s]+/).filter(Boolean);
        if (parts.length === 1) {
            // Single gridline shorthand: e.g. "Z1'", "Z12", "X1", "AX1", "AZ1"
            var single = parts[0];
            if (single === zNorm || single === 'Z*') return true;
            if (single === xNorm || single === 'X*') return true;
            return false;
        }
        if (parts.length !== 2) return false;

        var p1 = parts[0], p2 = parts[1];
        // Normal order: X-Z (also supports wildcards X*, Z*, *)
        var okDirectX = (p1 === xNorm) || (p1 === 'X*' || p1 === '*');
        var okDirectZ = (p2 === zNorm) || (p2 === 'Z*' || p2 === '*');
        if (okDirectX && okDirectZ) return true;

        // Swapped order: Z-X (e.g. "Z1'-X1" or "Z12-X2")
        if (isZToken(p1) && isXToken(p2)) {
            var okSwapZ = (p1 === zNorm) || (p1 === 'Z*' || p1 === '*');
            var okSwapX = (p2 === xNorm) || (p2 === 'X*' || p2 === '*');
            if (okSwapZ && okSwapX) return true;
        }
        return false;
    }

    // Match grid location pattern like "X1-Z1", "X1-Z1'", "X1-Z12", "Z1'", "Z12", "Z1'-X1",
    // "X1-Z*", "X1-Z1, X2-Z1'", or "*"
    Geometry.matchesGridPattern = function (pattern, xLabel, zLabel) {
        if (!pattern) return false;
        var xNorm = normGridLabel(xLabel);
        var zNorm = normGridLabel(zLabel);
        var items = String(pattern).split(/[,;]+/).map(function (s) { return s.trim(); }).filter(Boolean);
        if (items.length === 0) return false;
        for (var i = 0; i < items.length; i++) {
            if (matchSingleGridToken(items[i], xNorm, zNorm)) return true;
        }
        return false;
    };

    // Resolve a grid location pattern (e.g. "X2-Z2", "X1-Z1'", "X1-Z12", "Z1'", "Z12", "AX1-Z*", "X1-Z1, X2-Z1'")
    // against BOTH main grids (X1..Xn, Z1..Zn) and additional grids (AX1.., AZ1.., Z1'.., Z12..).
    Geometry.resolveGridLocations = function (locStr, grid) {
        if (!locStr || !grid) return [];
        var items = String(locStr).split(/[,;]+/).map(function (s) { return s.trim(); }).filter(Boolean);
        if (items.length === 0) return [];

        var xList = grid.xCoords.map(function (c, i) { return { coord: c, label: grid.xLabels[i] }; })
            .concat((grid.addXGrids || []).map(function (ag) { return { coord: ag.coord, label: ag.label }; }));
        var zList = grid.zCoords.map(function (c, i) { return { coord: c, label: grid.zLabels[i] }; })
            .concat((grid.addZGrids || []).map(function (ag) { return { coord: ag.coord, label: ag.label }; }));

        var hits = [];
        var seen = Object.create(null);
        items.forEach(function (tok) {
            xList.forEach(function (xo) {
                zList.forEach(function (zo) {
                    if (!matchSingleGridToken(tok, normGridLabel(xo.label), normGridLabel(zo.label))) return;
                    var key = Geometry.round(xo.coord, 4).toFixed(4) + '|' + Geometry.round(zo.coord, 4).toFixed(4);
                    if (!seen[key]) {
                        seen[key] = true;
                        hits.push({ x: xo.coord, z: zo.coord, label: xo.label + '-' + zo.label, xLabel: xo.label, zLabel: zo.label });
                    }
                });
            });
        });
        return hits;
    };

    // Parse "X2-Z3", "X2-Z1'", "X2-Z12", or "Z1'-X2" into { ix, iz, x, z, xLabel, zLabel } or null
    Geometry.parseGridRef = function (ref, grid) {
        if (!ref || !grid) return null;
        var norm = normGridLabel(ref);
        var parts = norm.split(/[-,\s]+/).filter(Boolean);
        if (parts.length !== 2) return null;
        var px = parts[0], pz = parts[1];
        if (isZToken(px) && isXToken(pz)) {
            var tmp = px; px = pz; pz = tmp;
        }
        var xList = grid.xCoords.map(function (c, i) { return { ix: i, coord: c, label: grid.xLabels[i] }; })
            .concat((grid.addXGrids || []).map(function (ag) { return { ix: -1, coord: ag.coord, label: ag.label }; }));
        var zList = grid.zCoords.map(function (c, i) { return { iz: i, coord: c, label: grid.zLabels[i] }; })
            .concat((grid.addZGrids || []).map(function (ag) { return { iz: -1, coord: ag.coord, label: ag.label }; }));
        var xHit = xList.find(function (xo) { return normGridLabel(xo.label) === px; });
        var zHit = zList.find(function (zo) { return normGridLabel(zo.label) === pz; });
        if (!xHit || !zHit) return null;
        return { ix: xHit.ix, iz: zHit.iz, x: xHit.coord, z: zHit.coord, xLabel: xHit.label, zLabel: zHit.label };
    };

    // Convert mm section dimension to active STAAD length unit
    Geometry.mmToModelUnit = function (mm, lengthUnit) {
        var n = Number(mm);
        if (!isFinite(n)) return 0;
        return lengthUnit === 'MILLIMETER' ? Geometry.round(n, 2) : Geometry.round(n / 1000, 4);
    };

    // Distance between two 3D points
    Geometry.dist3D = function (a, b) {
        var dx = b.x - a.x;
        var dy = b.y - a.y;
        var dz = b.z - a.z;
        return Math.sqrt(dx * dx + dy * dy + dz * dz);
    };

    // Determine level category mapping for beam properties
    Geometry.beamCategoryForLevel = function (levelCategory) {
        if (levelCategory === 'plinth') return 'plinth';
        if (levelCategory === 'tie_below' || levelCategory === 'tie_above') return 'tie';
        if (levelCategory === 'floor') return 'floor';
        if (levelCategory === 'roof') return 'roof';
        if (levelCategory === 'additional') return 'additional';
        return 'floor';
    };

    // Format standard level description based on Category & Elevation:
    // e.g. "Floor @ +5.100 m", "Plinth @ -0.500 m", "Tie @ +2.600 m", "Roof @ +22.300 m"
    Geometry.formatLevelLabel = function (category, elev, lengthUnit) {
        var catMap = {
            founding: 'Founding',
            plinth: 'Plinth',
            tie_below: 'Tie',
            tie_above: 'Tie',
            floor: 'Floor',
            roof: 'Roof',
            additional: 'Level'
        };
        var prefix = catMap[String(category || 'floor').toLowerCase()] || 'Floor';
        if (elev === null || elev === undefined || elev === '' || !isFinite(Number(elev))) {
            return prefix + ' @ TOC';
        }
        var n = Number(elev);
        var isMM = (lengthUnit === 'MILLIMETER');
        var numTxt = isMM ? String(Math.round(n)) : n.toFixed(3);
        var sign = n > 0 ? '+' : '';
        return prefix + ' @ ' + sign + numTxt + ' ' + Geometry.unitShort(lengthUnit || 'METER');
    };

    // Format standard floor label using its actual TOC elevation (kept for backward compatibility)
    Geometry.formatFloorTocLabel = function (elev, lengthUnit) {
        return Geometry.formatLevelLabel('floor', elev, lengthUnit);
    };

    // True if a level name is blank or matches any auto-generated category/elevation label
    // (preserves custom user-entered names like "Mumty Roof", "Stair-1 Roof", "Mezzanine")
    Geometry.isAutoLevelLabel = function (name) {
        var s = String(name || '').trim();
        if (!s) return true;
        return /^(FOUNDING\s+LEVEL|PLINTH\s+BEAM|TIE\s+BEAM(\s+(BELOW|ABOVE|PLINTH))?|FLOOR\s+BEAM|ROOF\s+BEAM|ADDITIONAL\s+LEVEL)(\s+\d+)?(\s+Copy)?$/i.test(s) ||
               /^(FOUNDING|PLINTH|TIE|FLOOR|ROOF|LEVEL)\s*@\s*(TOC|[+-]?\d+(\.\d+)?(\s*(m|mm))?)(\s+Copy)?$/i.test(s);
    };

    Geometry.isAutoFloorLabel = function (name) {
        return Geometry.isAutoLevelLabel(name);
    };

    // Parse optional grid range string (e.g. "X1-X4", "Z1 to Z3", "2-5") into { minIdx, maxIdx } (0-indexed inclusive).
    // Returns null if blank (meaning full grid range).
    Geometry.parseGridRangeIndices = function (rangeStr, labels) {
        if (!rangeStr || !Array.isArray(labels) || labels.length < 2) return null;
        var s = String(rangeStr).trim().toUpperCase();
        if (!s) return null;
        var parts = s.split(/\s*(?:TO|[-–—:,])\s*/i).filter(Boolean);
        if (parts.length === 0) return null;
        function resolveIdx(tok) {
            var t = tok.trim().toUpperCase();
            for (var i = 0; i < labels.length; i++) {
                if (String(labels[i]).toUpperCase() === t) return i;
            }
            var m = t.match(/(\d+)/);
            if (m) {
                var num = parseInt(m[1], 10);
                if (num >= 1 && num <= labels.length) return num - 1;
            }
            return -1;
        }
        var i1 = resolveIdx(parts[0]);
        var i2 = (parts.length > 1) ? resolveIdx(parts[parts.length - 1]) : i1;
        if (i1 < 0 || i2 < 0) return null;
        var lo = Math.max(0, Math.min(i1, i2));
        var hi = Math.min(labels.length - 1, Math.max(i1, i2));
        if (hi <= lo) return null;
        return { minIdx: lo, maxIdx: hi };
    };

    global.Geometry = Geometry;
})(typeof window !== 'undefined' ? window : globalThis);
