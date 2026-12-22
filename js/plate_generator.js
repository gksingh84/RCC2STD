/*
 * plate_generator.js — Quadrilateral Shell/Plate Slab Mesh Generator
 * Uses consistent CCW winding around Global +Y normal:
 *   n1(x1,z1) -> n2(x1,z2) -> n3(x2,z2) -> n4(x2,z1)
 * Cross product (n2-n1) x (n3-n1) = (0, +dx*dz, 0) = Global +Y (Upward).
 */
(function (global) {
    'use strict';

    var PlateGenerator = {};

    function resolveSlabThicknessMm(project, level) {
        var slabs = project.slabs || {};
        if (level.slabThicknessMm && Number(level.slabThicknessMm) > 0) {
            return Number(level.slabThicknessMm);
        }
        if (level.category === 'roof') return Number(slabs.roofThickness) || 0;
        if (level.category === 'floor') return Number(slabs.floorThickness) || 0;
        // For additional levels, check if user defined extra thickness matching level name
        var extras = slabs.extraThicknesses || [];
        for (var i = 0; i < extras.length; i++) {
            if (extras[i].label && level.name.toUpperCase().indexOf(extras[i].label.toUpperCase()) !== -1) {
                return Number(extras[i].thickness) || 0;
            }
        }
        return Number(slabs.floorThickness) || 0;
    }

    // Unit-independent canonical geometric key for a 4-node plate (normalized to meters, 4 decimals)
    PlateGenerator.plateGeomKey = function (n1, n2, n3, n4, lengthUnit) {
        var s = (lengthUnit === 'MILLIMETER') ? 0.001 : 1.0;
        return [n1, n2, n3, n4]
            .map(function (n) { return Geometry.coordKey(n.x * s, n.y * s, n.z * s, 4); })
            .sort()
            .join('||');
    };

    // Order any 4 non-collinear 3D points into a non-self-intersecting CCW quad.
    // For horizontal slabs, orders strictly CCW around Global +Y upward normal.
    PlateGenerator.orderQuadCCW = function (pts) {
        if (!Array.isArray(pts) || pts.length !== 4) return null;
        var cx = 0, cy = 0, cz = 0;
        for (var i = 0; i < 4; i++) { cx += pts[i].x; cy += pts[i].y; cz += pts[i].z; }
        cx /= 4; cy /= 4; cz /= 4;

        // Check if roughly horizontal (all Y within small tolerance)
        var minY = Math.min(pts[0].y, pts[1].y, pts[2].y, pts[3].y);
        var maxY = Math.max(pts[0].y, pts[1].y, pts[2].y, pts[3].y);
        var ordered;
        if (maxY - minY < 1e-3) {
            // Horizontal: sort CCW looking down from +Y (increasing atan2(z-cz, x-cx) reversed -> (x1,z1)->(x1,z2)->(x2,z2)->(x2,z1))
            ordered = pts.slice().sort(function (a, b) {
                return Math.atan2(a.x - cx, a.z - cz) - Math.atan2(b.x - cx, b.z - cz);
            });
            // Verify cross product (p1-p0) x (p2-p0) has positive Y
            var v1x = ordered[1].x - ordered[0].x, v1z = ordered[1].z - ordered[0].z;
            var v2x = ordered[2].x - ordered[0].x, v2z = ordered[2].z - ordered[0].z;
            var ny = v1z * v2x - v1x * v2z;
            if (ny < 0) ordered = [ordered[0], ordered[3], ordered[2], ordered[1]];
            if (Math.abs(ny) < 1e-6) return null;
            return ordered;
        }

        // General inclined/vertical quad: build local orthonormal basis from first non-collinear triple
        var a = pts[0], b = pts[1], c = pts[2], d = pts[3];
        var ab = [b.x - a.x, b.y - a.y, b.z - a.z];
        var ac = [c.x - a.x, c.y - a.y, c.z - a.z];
        var nx = ab[1] * ac[2] - ab[2] * ac[1];
        var ny2 = ab[2] * ac[0] - ab[0] * ac[2];
        var nz = ab[0] * ac[1] - ab[1] * ac[0];
        var nLen = Math.sqrt(nx * nx + ny2 * ny2 + nz * nz);
        if (nLen < 1e-6) {
            var ad = [d.x - a.x, d.y - a.y, d.z - a.z];
            nx = ab[1] * ad[2] - ab[2] * ad[1];
            ny2 = ab[2] * ad[0] - ab[0] * ad[2];
            nz = ab[0] * ad[1] - ab[1] * ad[0];
            nLen = Math.sqrt(nx * nx + ny2 * ny2 + nz * nz);
        }
        if (nLen < 1e-6) return null;
        nx /= nLen; ny2 /= nLen; nz /= nLen;
        // Local U axis along p0 - centroid, V = N x U
        var ux = a.x - cx, uy = a.y - cy, uz = a.z - cz;
        var uLen = Math.sqrt(ux * ux + uy * uy + uz * uz) || 1;
        ux /= uLen; uy /= uLen; uz /= uLen;
        var vx = ny2 * uz - nz * uy, vy = nz * ux - nx * uz, vz = nx * uy - ny2 * ux;
        ordered = pts.slice().sort(function (p, q) {
            var px = p.x - cx, py = p.y - cy, pz = p.z - cz;
            var qx = q.x - cx, qy = q.y - cy, qz = q.z - cz;
            return Math.atan2(px * vx + py * vy + pz * vz, px * ux + py * uy + pz * uz) -
                   Math.atan2(qx * vx + qy * vy + qz * vz, qx * ux + qy * uy + qz * uz);
        });
        return ordered;
    };

    function quadArea3D(p0, p1, p2, p3) {
        function triArea(a, b, c) {
            var abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
            var acx = c.x - a.x, acy = c.y - a.y, acz = c.z - a.z;
            var cx = aby * acz - abz * acy;
            var cy = abz * acx - abx * acz;
            var cz = abx * acy - aby * acx;
            return 0.5 * Math.sqrt(cx * cx + cy * cy + cz * cz);
        }
        return triArea(p0, p1, p2) + triArea(p0, p2, p3);
    }

    PlateGenerator.generate = function (project, grid, nodeRegistry, levelPlans, nextMemberId, raisedZonePlans) {
        var opt = project.options || {};
        var slabs = project.slabs || {};
        var plates = [];
        var usedPlateKeys = Object.create(null);

        var excludedPlateKeys = Object.create(null);
        (opt.excludedPlateItems || []).forEach(function (it) {
            if (it && it.key) excludedPlateKeys[it.key] = true;
        });
        var thkOverrideByKey = Object.create(null);
        (opt.plateThicknessOverrides || []).forEach(function (ov) {
            if (ov && ov.key && Number(ov.thicknessMm) > 0) {
                thkOverrideByKey[ov.key] = Number(ov.thicknessMm);
            }
        });

        var hasMainSlabs = (slabs.mode === 'plates' || slabs.mode === 'panels');
        var hasRaisedSlabs = Array.isArray(raisedZonePlans) && raisedZonePlans.length > 0;
        var customPlatesList = Array.isArray(opt.customPlates) ? opt.customPlates : [];
        var hasCustomPlates = customPlatesList.length > 0;

        // Strictly disabled unless user explicitly chose 'plates'/'panels' OR added a raised-zone/custom slab
        if (!hasMainSlabs && !hasRaisedSlabs && !hasCustomPlates) {
            return { plates: plates, enabled: false, startPlateId: null };
        }

        var isPanelMode = (slabs.mode === 'panels');
        // In STAAD.Pro, members, plates, and solids share ONE global element-ID namespace.
        var minSafePlateId = Math.max(1, parseInt(nextMemberId, 10) || 1);
        var mode = opt.plateNumberingMode || 'auto_after_member';
        var nextPlateId;
        if (mode === 'manual') {
            nextPlateId = Math.max(1, parseInt(opt.startPlateId, 10) || 1);
        } else if (mode === 'auto_block_1000') {
            nextPlateId = (Math.floor((minSafePlateId - 1) / 1000) + 1) * 1000 + 1;
        } else {
            // Default: immediately follow the highest member ID (zero collision guaranteed)
            nextPlateId = minSafePlateId;
        }
        var actualStartPlateId = nextPlateId;
        var levels = grid.activeLevels;

        if (hasMainSlabs) for (var li = 0; li < levels.length; li++) {
            var lv = levels[li];
            // Never model slab plates at Plinth level
            if (!lv.hasSlab || lv.category === 'plinth') continue;
            var thkMm = resolveSlabThicknessMm(project, lv);
            if (!(thkMm > 0)) continue;

            var plan = levelPlans[lv.id];
            if (!plan) continue;

            for (var bi = 0; bi < plan.bayPlans.length; bi++) {
                var bpl = plan.bayPlans[bi];
                if (!bpl.doSlab) continue;
                var xs = bpl.meshXs;
                var zs = bpl.meshZs;

                for (var ix = 0; ix < xs.length - 1; ix++) {
                    for (var iz = 0; iz < zs.length - 1; iz++) {
                        var x1 = xs[ix];
                        var x2 = xs[ix + 1];
                        var z1 = zs[iz];
                        var z2 = zs[iz + 1];
                        if (Math.abs(x2 - x1) < 1e-5 || Math.abs(z2 - z1) < 1e-5) continue;

                        // CCW winding around +Y upward normal
                        var n1 = nodeRegistry.getOrCreate(x1, lv.elevation, z1, { kind: 'mesh', levelId: lv.id, levelName: lv.name });
                        var n2 = nodeRegistry.getOrCreate(x1, lv.elevation, z2, { kind: 'mesh', levelId: lv.id, levelName: lv.name });
                        var n3 = nodeRegistry.getOrCreate(x2, lv.elevation, z2, { kind: 'mesh', levelId: lv.id, levelName: lv.name });
                        var n4 = nodeRegistry.getOrCreate(x2, lv.elevation, z1, { kind: 'mesh', levelId: lv.id, levelName: lv.name });

                        var uniqueCheck = [n1.id, n2.id, n3.id, n4.id];
                        if (new Set(uniqueCheck).size !== 4) continue;

                        var gKey = PlateGenerator.plateGeomKey(n1, n2, n3, n4, grid.unit);
                        if (excludedPlateKeys[gKey]) continue;

                        var canonKey = uniqueCheck.slice().sort(function (a, b) { return a - b; }).join('-');
                        if (usedPlateKeys[canonKey]) continue;
                        usedPlateKeys[canonKey] = true;

                        var effThk = thkOverrideByKey[gKey] || thkMm;
                        plates.push({
                            id: nextPlateId++,
                            geomKey: gKey,
                            nodes: [n1.id, n2.id, n3.id, n4.id],
                            thicknessMm: effThk,
                            hasSizeOverride: Boolean(thkOverrideByKey[gKey]),
                            levelId: lv.id,
                            levelName: lv.name,
                            bayId: bpl.bay.id,
                            area: Geometry.round((x2 - x1) * (z2 - z1), 4),
                            source: (isPanelMode ? 'Slab Panel in ' : 'Slab Mesh Plate in ') + bpl.bay.id + ' (' + lv.name + ', ' + effThk + 'mm)'
                        });
                    }
                }
            }
        }

        // Raised / Partial Level Framing Zone Slabs (CCW +Y upward winding, shared non-overlapping plate IDs!)
        if (hasRaisedSlabs) {
            for (var r = 0; r < raisedZonePlans.length; r++) {
                var rzp = raisedZonePlans[r];
                var rxs = rzp.meshXs;
                var rzs = rzp.meshZs;
                var rThk = Number(rzp.thicknessMm) || 0;
                if (!(rThk > 0) || rxs.length < 2 || rzs.length < 2) continue;

                for (var rix = 0; rix < rxs.length - 1; rix++) {
                    for (var riz = 0; riz < rzs.length - 1; riz++) {
                        var rx1 = rxs[rix], rx2 = rxs[rix + 1];
                        var rz1 = rzs[riz], rz2 = rzs[riz + 1];
                        if (Math.abs(rx2 - rx1) < 1e-5 || Math.abs(rz2 - rz1) < 1e-5) continue;

                        var rn1 = nodeRegistry.getOrCreate(rx1, rzp.elevation, rz1, { kind: 'mesh', levelId: 'raised_zone', levelName: rzp.name });
                        var rn2 = nodeRegistry.getOrCreate(rx1, rzp.elevation, rz2, { kind: 'mesh', levelId: 'raised_zone', levelName: rzp.name });
                        var rn3 = nodeRegistry.getOrCreate(rx2, rzp.elevation, rz2, { kind: 'mesh', levelId: 'raised_zone', levelName: rzp.name });
                        var rn4 = nodeRegistry.getOrCreate(rx2, rzp.elevation, rz1, { kind: 'mesh', levelId: 'raised_zone', levelName: rzp.name });

                        var rCheck = [rn1.id, rn2.id, rn3.id, rn4.id];
                        if (new Set(rCheck).size !== 4) continue;
                        var rGKey = PlateGenerator.plateGeomKey(rn1, rn2, rn3, rn4, grid.unit);
                        if (excludedPlateKeys[rGKey]) continue;

                        var rKey = rCheck.slice().sort(function (a, b) { return a - b; }).join('-');
                        if (usedPlateKeys[rKey]) continue;
                        usedPlateKeys[rKey] = true;

                        var effRThk = thkOverrideByKey[rGKey] || rThk;
                        plates.push({
                            id: nextPlateId++,
                            geomKey: rGKey,
                            nodes: [rn1.id, rn2.id, rn3.id, rn4.id],
                            thicknessMm: effRThk,
                            hasSizeOverride: Boolean(thkOverrideByKey[rGKey]),
                            levelId: 'raised_zone',
                            levelName: rzp.name + ' (' + Geometry.fmtNum(rzp.elevation, 3) + ')',
                            bayId: rzp.name,
                            area: Geometry.round((rx2 - rx1) * (rz2 - rz1), 4),
                            source: 'Raised Zone Slab: ' + rzp.name + ' (' + effRThk + 'mm)'
                        });
                    }
                }
            }
        }

        // Custom 4-Node Slabs added manually or picked in 3D preview (unit-independent, stored in meters)
        if (hasCustomPlates) {
            var mToU = (grid.unit === 'MILLIMETER') ? 1000.0 : 1.0;
            var dec = (grid.unit === 'MILLIMETER') ? 1 : 4;
            for (var ci = 0; ci < customPlatesList.length; ci++) {
                var cp = customPlatesList[ci];
                if (!cp || !Array.isArray(cp.nodesM) || cp.nodesM.length !== 4) continue;
                var cThk = Number(cp.thicknessMm) || 0;
                if (!(cThk > 0)) continue;
                var rawPts = cp.nodesM.map(function (pt) {
                    return {
                        x: Geometry.round(Number(pt.x) * mToU, dec),
                        y: Geometry.round(Number(pt.y) * mToU, dec),
                        z: Geometry.round(Number(pt.z) * mToU, dec)
                    };
                });
                if (rawPts.some(function (pt) { return !isFinite(pt.x) || !isFinite(pt.y) || !isFinite(pt.z); })) continue;
                var orderedPts = PlateGenerator.orderQuadCCW(rawPts);
                if (!orderedPts) continue;
                var cLabel = (cp.label && String(cp.label).trim()) ? String(cp.label).trim() : ('Custom Slab ' + (ci + 1));

                // Optional mesh subdivision if horizontal axis-aligned rectangle
                var isHoriz = Math.max(orderedPts[0].y, orderedPts[1].y, orderedPts[2].y, orderedPts[3].y) -
                              Math.min(orderedPts[0].y, orderedPts[1].y, orderedPts[2].y, orderedPts[3].y) < (grid.unit === 'MILLIMETER' ? 2 : 0.002);
                var uniqX = [];
                var uniqZ = [];
                orderedPts.forEach(function (p) {
                    if (!uniqX.some(function (v) { return Math.abs(v - p.x) < 1e-3; })) uniqX.push(p.x);
                    if (!uniqZ.some(function (v) { return Math.abs(v - p.z) < 1e-3; })) uniqZ.push(p.z);
                });
                uniqX.sort(function (a, b) { return a - b; });
                uniqZ.sort(function (a, b) { return a - b; });

                if (cp.meshMode === 'mesh' && Number(cp.meshSizeM) > 0 && isHoriz && uniqX.length === 2 && uniqZ.length === 2) {
                    var stepU = Number(cp.meshSizeM) * mToU;
                    var cy = orderedPts[0].y;
                    var nxDiv = Math.max(1, Math.ceil((uniqX[1] - uniqX[0]) / stepU));
                    var nzDiv = Math.max(1, Math.ceil((uniqZ[1] - uniqZ[0]) / stepU));
                    var mXs = [], mZs = [];
                    for (var sx = 0; sx <= nxDiv; sx++) mXs.push(Geometry.round(uniqX[0] + ((uniqX[1] - uniqX[0]) * sx) / nxDiv, dec));
                    for (var sz = 0; sz <= nzDiv; sz++) mZs.push(Geometry.round(uniqZ[0] + ((uniqZ[1] - uniqZ[0]) * sz) / nzDiv, dec));
                    for (var ix2 = 0; ix2 < mXs.length - 1; ix2++) {
                        for (var iz2 = 0; iz2 < mZs.length - 1; iz2++) {
                            var mn1 = nodeRegistry.getOrCreate(mXs[ix2], cy, mZs[iz2], { kind: 'mesh', levelId: 'custom_slab', levelName: cLabel });
                            var mn2 = nodeRegistry.getOrCreate(mXs[ix2], cy, mZs[iz2 + 1], { kind: 'mesh', levelId: 'custom_slab', levelName: cLabel });
                            var mn3 = nodeRegistry.getOrCreate(mXs[ix2 + 1], cy, mZs[iz2 + 1], { kind: 'mesh', levelId: 'custom_slab', levelName: cLabel });
                            var mn4 = nodeRegistry.getOrCreate(mXs[ix2 + 1], cy, mZs[iz2], { kind: 'mesh', levelId: 'custom_slab', levelName: cLabel });
                            var mCheck = [mn1.id, mn2.id, mn3.id, mn4.id];
                            if (new Set(mCheck).size !== 4) continue;
                            var mGKey = PlateGenerator.plateGeomKey(mn1, mn2, mn3, mn4, grid.unit);
                            if (excludedPlateKeys[mGKey]) continue;
                            var mKey = mCheck.slice().sort(function (a, b) { return a - b; }).join('-');
                            if (usedPlateKeys[mKey]) continue;
                            usedPlateKeys[mKey] = true;
                            var effCMThk = thkOverrideByKey[mGKey] || cThk;
                            plates.push({
                                id: nextPlateId++,
                                geomKey: mGKey,
                                customSlabId: cp.id,
                                nodes: [mn1.id, mn2.id, mn3.id, mn4.id],
                                thicknessMm: effCMThk,
                                hasSizeOverride: Boolean(thkOverrideByKey[mGKey]),
                                levelId: 'custom_slab',
                                levelName: cLabel,
                                bayId: cLabel,
                                area: Geometry.round((mXs[ix2 + 1] - mXs[ix2]) * (mZs[iz2 + 1] - mZs[iz2]), 4),
                                source: 'Custom 4-Node Slab (Mesh): ' + cLabel + ' (' + effCMThk + 'mm)'
                            });
                        }
                    }
                    continue;
                }

                // Single 4-node plate (works for horizontal, sloped/ramp, or vertical shear/wall quad!)
                var cn1 = nodeRegistry.getOrCreate(orderedPts[0].x, orderedPts[0].y, orderedPts[0].z, { kind: 'primary', levelId: 'custom_slab', levelName: cLabel });
                var cn2 = nodeRegistry.getOrCreate(orderedPts[1].x, orderedPts[1].y, orderedPts[1].z, { kind: 'primary', levelId: 'custom_slab', levelName: cLabel });
                var cn3 = nodeRegistry.getOrCreate(orderedPts[2].x, orderedPts[2].y, orderedPts[2].z, { kind: 'primary', levelId: 'custom_slab', levelName: cLabel });
                var cn4 = nodeRegistry.getOrCreate(orderedPts[3].x, orderedPts[3].y, orderedPts[3].z, { kind: 'primary', levelId: 'custom_slab', levelName: cLabel });
                var cCheck = [cn1.id, cn2.id, cn3.id, cn4.id];
                if (new Set(cCheck).size !== 4) continue;
                var cGKey = PlateGenerator.plateGeomKey(cn1, cn2, cn3, cn4, grid.unit);
                if (excludedPlateKeys[cGKey]) continue;
                var cKey = cCheck.slice().sort(function (a, b) { return a - b; }).join('-');
                if (usedPlateKeys[cKey]) continue;
                usedPlateKeys[cKey] = true;

                var effCThk = thkOverrideByKey[cGKey] || cThk;
                plates.push({
                    id: nextPlateId++,
                    geomKey: cGKey,
                    customSlabId: cp.id,
                    nodes: [cn1.id, cn2.id, cn3.id, cn4.id],
                    thicknessMm: effCThk,
                    hasSizeOverride: Boolean(thkOverrideByKey[cGKey]),
                    levelId: 'custom_slab',
                    levelName: cLabel,
                    bayId: cLabel,
                    area: Geometry.round(quadArea3D(cn1, cn2, cn3, cn4), 4),
                    source: 'Custom 4-Node Slab: ' + cLabel + ' (' + effCThk + 'mm)'
                });
            }
        }

        return { plates: plates, enabled: true, startPlateId: actualStartPlateId };
    };

    global.PlateGenerator = PlateGenerator;
})(typeof window !== 'undefined' ? window : globalThis);
