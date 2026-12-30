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

        var resolvedOpenings = (typeof MemberGenerator !== 'undefined' && MemberGenerator.resolveSlabOpenings)
            ? MemberGenerator.resolveSlabOpenings(project, grid)
            : [];
        var opTolP = (grid.unit === 'MILLIMETER') ? 5.0 : 0.005;

        if (hasMainSlabs) for (var li = 0; li < levels.length; li++) {
            var lv = levels[li];
            // Never model slab plates at Plinth or Tie Beam levels
            if (!lv.hasSlab || lv.category === 'plinth' || lv.category === 'tie_below' || lv.category === 'tie_above') continue;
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
                        // Skip any sub-plate cell strictly inside a slab opening (supports exact X/Z coordinate cutouts!)
                        var pcxOp = (x1 + x2) * 0.5, pczOp = (z1 + z2) * 0.5;
                        var cellInOpening = resolvedOpenings.some(function (op) {
                            return MemberGenerator.levelMatchesOpening(lv, op) &&
                                   pcxOp > op.xMin + opTolP && pcxOp < op.xMax - opTolP &&
                                   pczOp > op.zMin + opTolP && pczOp < op.zMax - opTolP;
                        });
                        if (cellInOpening) continue;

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

    // Split horizontal axis-aligned rectangular slab plates & ALL supporting main/additional beams
    // wherever a secondary beam connects to or intersects a main beam (T-junctions, full crossings,
    // inclined/diagonal beams, custom/manual beams, and Frame-Only models with zero plates).
    PlateGenerator.splitSlabsAtSecondaryBeams = function (members, plates, nodeRegistry, grid, project, startNextId) {
        if (!Array.isArray(members)) {
            return { splitPlateCount: 0, splitBeamCount: 0, nextId: startNextId };
        }
        if (!Array.isArray(plates)) plates = [];
        var opt = (project && project.options) || {};
        var isMM = (grid.unit === 'MILLIMETER');
        var tol = isMM ? 5.0 : 0.005;
        var dec = isMM ? 1 : 4;

        var excludedPlateKeys = Object.create(null);
        (opt.excludedPlateItems || []).forEach(function (it) {
            if (it && it.key) excludedPlateKeys[it.key] = true;
        });

        // Include ALL beams (secondary, main, and additional — e.g. manually added main beams between columns)
        // so slabs and crossing beams always split cleanly at every beam-slab / beam-beam intersection.
        var allSecBeams = members.filter(function (m) {
            if (!m || (m.kind !== 'secondary_beam' && m.kind !== 'main_beam' && m.kind !== 'additional_beam')) return false;
            var a = nodeRegistry.getById(m.n1), b = nodeRegistry.getById(m.n2);
            if (!a || !b) return false;
            return Geometry.dist3D(a, b) > tol;
        });
        var secBeams = allSecBeams.filter(function (m) {
            var a = nodeRegistry.getById(m.n1), b = nodeRegistry.getById(m.n2);
            if (!a || !b) return false;
            if (Math.abs(a.y - b.y) > tol) return false;
            return (Math.abs(a.z - b.z) <= tol && Math.abs(a.x - b.x) > tol) ||
                   (Math.abs(a.x - b.x) <= tol && Math.abs(a.z - b.z) > tol);
        });

        // Single global ID counter strictly above all existing member & plate IDs (STAAD shares 1 namespace)
        var maxId = Math.max(0, (parseInt(startNextId, 10) || 1) - 1);
        members.forEach(function (m) { if (m && m.id > maxId) maxId = m.id; });
        plates.forEach(function (p) { if (p && p.id > maxId) maxId = p.id; });
        var nextId = maxId + 1;

        function getRectInfo(pl) {
            if (!pl || !Array.isArray(pl.nodes) || pl.nodes.length !== 4) return null;
            var pts = pl.nodes.map(function (nid) { return nodeRegistry.getById(nid); });
            if (pts.some(function (pt) { return !pt; })) return null;
            var minY = Math.min(pts[0].y, pts[1].y, pts[2].y, pts[3].y);
            var maxY = Math.max(pts[0].y, pts[1].y, pts[2].y, pts[3].y);
            if (maxY - minY > tol) return null;
            var xs = [], zs = [];
            pts.forEach(function (pt) {
                if (!xs.some(function (v) { return Math.abs(v - pt.x) <= tol; })) xs.push(pt.x);
                if (!zs.some(function (v) { return Math.abs(v - pt.z) <= tol; })) zs.push(pt.z);
            });
            if (xs.length !== 2 || zs.length !== 2) return null;
            xs.sort(function (a, b) { return a - b; });
            zs.sort(function (a, b) { return a - b; });
            return {
                y: Geometry.round((minY + maxY) * 0.5, dec),
                x1: Geometry.round(xs[0], dec),
                x2: Geometry.round(xs[1], dec),
                z1: Geometry.round(zs[0], dec),
                z2: Geometry.round(zs[1], dec)
            };
        }

        function makeCCWPlate(x1, x2, z1, z2, y, template, useId) {
            var n1 = nodeRegistry.getOrCreate(x1, y, z1, { kind: 'mesh', levelId: template.levelId, levelName: template.levelName });
            var n2 = nodeRegistry.getOrCreate(x1, y, z2, { kind: 'mesh', levelId: template.levelId, levelName: template.levelName });
            var n3 = nodeRegistry.getOrCreate(x2, y, z2, { kind: 'mesh', levelId: template.levelId, levelName: template.levelName });
            var n4 = nodeRegistry.getOrCreate(x2, y, z1, { kind: 'mesh', levelId: template.levelId, levelName: template.levelName });
            var uq = [n1.id, n2.id, n3.id, n4.id];
            if (new Set(uq).size !== 4) return null;
            var gk = PlateGenerator.plateGeomKey(n1, n2, n3, n4, grid.unit);
            if (excludedPlateKeys[gk]) return null;
            return {
                id: useId,
                geomKey: gk,
                customSlabId: template.customSlabId,
                nodes: uq,
                thicknessMm: template.thicknessMm,
                hasSizeOverride: template.hasSizeOverride,
                levelId: template.levelId,
                levelName: template.levelName,
                bayId: template.bayId,
                area: Geometry.round((x2 - x1) * (z2 - z1), 4),
                source: template.source
            };
        }

        // Track extra split nodes created along secondary beams (for full beam-slab FE compatibility)
        var secBeamSplits = Object.create(null); // secBeam.id -> array of coord along its span
        var beamEdgeSplits = []; // [{ y, dir: 'X'|'Z', fixed, coord }]
        var splitPlateCount = 0;

        // 1. Iteratively split every horizontal rectangular plate crossed by any interior beam (main, additional, or secondary)
        var changed = (secBeams.length > 0 && plates.length > 0);
        var guard = 0;
        while (changed && guard < 60) {
            changed = false;
            guard++;
            var nextPlates = [];
            for (var pi = 0; pi < plates.length; pi++) {
                var pl = plates[pi];
                var r = getRectInfo(pl);
                if (!r) { nextPlates.push(pl); continue; }

                var cutX = null, cutZ = null;
                for (var si = 0; si < secBeams.length; si++) {
                    var sb = secBeams[si];
                    var a = nodeRegistry.getById(sb.n1), b = nodeRegistry.getById(sb.n2);
                    if (!a || !b) continue;
                    var by = (a.y + b.y) * 0.5;
                    if (Math.abs(by - r.y) > tol) continue;

                    if (Math.abs(a.z - b.z) <= tol) {
                        // Secondary beam along X at z = bz
                        var bz = Geometry.round((a.z + b.z) * 0.5, dec);
                        var bx1 = Math.min(a.x, b.x), bx2 = Math.max(a.x, b.x);
                        var ovX = Math.min(bx2, r.x2) - Math.max(bx1, r.x1);
                        if (bz > r.z1 + tol && bz < r.z2 - tol && ovX > tol) {
                            cutZ = bz;
                            beamEdgeSplits.push({ y: r.y, dir: 'Z', fixed: r.x1, coord: bz });
                            beamEdgeSplits.push({ y: r.y, dir: 'Z', fixed: r.x2, coord: bz });
                            if (!secBeamSplits[sb.id]) secBeamSplits[sb.id] = [];
                            if (r.x1 > bx1 + tol && r.x1 < bx2 - tol) secBeamSplits[sb.id].push(r.x1);
                            if (r.x2 > bx1 + tol && r.x2 < bx2 - tol) secBeamSplits[sb.id].push(r.x2);
                            break;
                        }
                    } else if (Math.abs(a.x - b.x) <= tol) {
                        // Secondary beam along Z at x = bx
                        var bx = Geometry.round((a.x + b.x) * 0.5, dec);
                        var bz1 = Math.min(a.z, b.z), bz2 = Math.max(a.z, b.z);
                        var ovZ = Math.min(bz2, r.z2) - Math.max(bz1, r.z1);
                        if (bx > r.x1 + tol && bx < r.x2 - tol && ovZ > tol) {
                            cutX = bx;
                            beamEdgeSplits.push({ y: r.y, dir: 'X', fixed: r.z1, coord: bx });
                            beamEdgeSplits.push({ y: r.y, dir: 'X', fixed: r.z2, coord: bx });
                            if (!secBeamSplits[sb.id]) secBeamSplits[sb.id] = [];
                            if (r.z1 > bz1 + tol && r.z1 < bz2 - tol) secBeamSplits[sb.id].push(r.z1);
                            if (r.z2 > bz1 + tol && r.z2 < bz2 - tol) secBeamSplits[sb.id].push(r.z2);
                            break;
                        }
                    }
                }

                if (cutZ !== null) {
                    var c1 = makeCCWPlate(r.x1, r.x2, r.z1, cutZ, r.y, pl, pl.id);
                    var c2 = makeCCWPlate(r.x1, r.x2, cutZ, r.z2, r.y, pl, nextId++);
                    if (c1) nextPlates.push(c1);
                    if (c2) nextPlates.push(c2);
                    splitPlateCount++;
                    changed = true;
                } else if (cutX !== null) {
                    var d1 = makeCCWPlate(r.x1, cutX, r.z1, r.z2, r.y, pl, pl.id);
                    var d2 = makeCCWPlate(cutX, r.x2, r.z1, r.z2, r.y, pl, nextId++);
                    if (d1) nextPlates.push(d1);
                    if (d2) nextPlates.push(d2);
                    splitPlateCount++;
                    changed = true;
                } else {
                    nextPlates.push(pl);
                }
            }
            plates.length = 0;
            for (var npi = 0; npi < nextPlates.length; npi++) plates.push(nextPlates[npi]);
        }

        // Also register secondary beam endpoints as splits on perpendicular supporting beams (even if no slab)
        secBeams.forEach(function (sb) {
            var a = nodeRegistry.getById(sb.n1), b = nodeRegistry.getById(sb.n2);
            if (!a || !b) return;
            var by = Geometry.round((a.y + b.y) * 0.5, dec);
            if (Math.abs(a.z - b.z) <= tol) {
                var bz = Geometry.round((a.z + b.z) * 0.5, dec);
                beamEdgeSplits.push({ y: by, dir: 'Z', fixed: Geometry.round(a.x, dec), coord: bz });
                beamEdgeSplits.push({ y: by, dir: 'Z', fixed: Geometry.round(b.x, dec), coord: bz });
            } else if (Math.abs(a.x - b.x) <= tol) {
                var bx = Geometry.round((a.x + b.x) * 0.5, dec);
                beamEdgeSplits.push({ y: by, dir: 'X', fixed: Geometry.round(a.z, dec), coord: bx });
                beamEdgeSplits.push({ y: by, dir: 'X', fixed: Geometry.round(b.z, dec), coord: bx });
            }
        });

        // 2. Split perpendicular main/additional/secondary beams at registered split coords for exact shared FE nodes
        var splitBeamCount = 0;
        function splitMemberAtCoords(mem, isDirX, coords) {
            var a = nodeRegistry.getById(mem.n1), b = nodeRegistry.getById(mem.n2);
            if (!a || !b) return null;
            var loPt = isDirX ? (a.x <= b.x ? a : b) : (a.z <= b.z ? a : b);
            var hiPt = isDirX ? (a.x <= b.x ? b : a) : (a.z <= b.z ? b : a);
            var loV = isDirX ? loPt.x : loPt.z;
            var hiV = isDirX ? hiPt.x : hiPt.z;
            var fixedV = isDirX ? Geometry.round((loPt.z + hiPt.z) * 0.5, dec) : Geometry.round((loPt.x + hiPt.x) * 0.5, dec);
            var yV = Geometry.round((loPt.y + hiPt.y) * 0.5, dec);

            var cuts = [];
            coords.forEach(function (cv) {
                if (cv > loV + tol && cv < hiV - tol) {
                    if (!cuts.some(function (u) { return Math.abs(u - cv) <= tol; })) cuts.push(Geometry.round(cv, dec));
                }
            });
            if (cuts.length === 0) return null;
            cuts.sort(function (p, q) { return p - q; });
            var stations = [loV].concat(cuts, [hiV]);
            var outSegs = [];
            for (var si = 0; si < stations.length - 1; si++) {
                var s1 = stations[si], s2 = stations[si + 1];
                var na = isDirX
                    ? nodeRegistry.getOrCreate(s1, yV, fixedV, { kind: 'secondary', levelId: mem.levelId, levelName: mem.levelName })
                    : nodeRegistry.getOrCreate(fixedV, yV, s1, { kind: 'secondary', levelId: mem.levelId, levelName: mem.levelName });
                var nb = isDirX
                    ? nodeRegistry.getOrCreate(s2, yV, fixedV, { kind: 'secondary', levelId: mem.levelId, levelName: mem.levelName })
                    : nodeRegistry.getOrCreate(fixedV, yV, s2, { kind: 'secondary', levelId: mem.levelId, levelName: mem.levelName });
                if (na.id === nb.id) continue;
                var seg = Object.assign({}, mem, {
                    id: (si === 0) ? mem.id : nextId++,
                    n1: na.id,
                    n2: nb.id,
                    geomKey: MemberGenerator.memberGeomKey(na, nb, grid.unit),
                    length: Geometry.round(Geometry.dist3D(na, nb), 4)
                });
                outSegs.push(seg);
            }
            return outSegs.length > 1 ? outSegs : null;
        }

        if (beamEdgeSplits.length > 0 || Object.keys(secBeamSplits).length > 0) {
            var nextMembers = [];
            for (var mi = 0; mi < members.length; mi++) {
                var m = members[mi];
                if (!m || m.kind === 'column') { nextMembers.push(m); continue; }
                var ma = nodeRegistry.getById(m.n1), mb = nodeRegistry.getById(m.n2);
                if (!ma || !mb || Math.abs(ma.y - mb.y) > tol) { nextMembers.push(m); continue; }
                var my = (ma.y + mb.y) * 0.5;
                var mIsX = Math.abs(ma.z - mb.z) <= tol;
                var mIsZ = Math.abs(ma.x - mb.x) <= tol;
                if (!mIsX && !mIsZ) { nextMembers.push(m); continue; }

                var candCoords = [];
                if (secBeamSplits[m.id]) {
                    secBeamSplits[m.id].forEach(function (v) { candCoords.push(v); });
                }
                if (m.kind !== 'secondary_beam') {
                    var mDir = mIsX ? 'X' : 'Z';
                    var mFixed = mIsX ? (ma.z + mb.z) * 0.5 : (ma.x + mb.x) * 0.5;
                    for (var esi = 0; esi < beamEdgeSplits.length; esi++) {
                        var es = beamEdgeSplits[esi];
                        if (es.dir === mDir && Math.abs(es.y - my) <= tol && Math.abs(es.fixed - mFixed) <= tol) {
                            candCoords.push(es.coord);
                        }
                    }
                }
                if (candCoords.length === 0) { nextMembers.push(m); continue; }
                var segs = splitMemberAtCoords(m, mIsX, candCoords);
                if (segs) {
                    segs.forEach(function (sg) { nextMembers.push(sg); });
                    splitBeamCount++;
                } else {
                    nextMembers.push(m);
                }
            }
            members.length = 0;
            for (var nmi = 0; nmi < nextMembers.length; nmi++) members.push(nextMembers[nmi]);
        }

        // 3. Universal 3D Beam-to-Beam intersection check (Main ↔ Main, Main/Additional ↔ Secondary):
        //    Handles full X-crossings, T-junctions, diagonal/skewed beams, custom 2-node beams,
        //    manual beams, spanning Plinth beams, and Frame-Only models (no plates).
        //    Guarantees a single shared node at every intersection.
        function closestParams3D(p1, p2, q1, q2) {
            var d1x = p2.x - p1.x, d1y = p2.y - p1.y, d1z = p2.z - p1.z;
            var d2x = q2.x - q1.x, d2y = q2.y - q1.y, d2z = q2.z - q1.z;
            var rx = p1.x - q1.x, ry = p1.y - q1.y, rz = p1.z - q1.z;
            var a = d1x * d1x + d1y * d1y + d1z * d1z;
            var e = d2x * d2x + d2y * d2y + d2z * d2z;
            var f = d2x * rx + d2y * ry + d2z * rz;
            if (a <= tol * tol || e <= tol * tol) return null;
            var c = d1x * rx + d1y * ry + d1z * rz;
            var b = d1x * d2x + d1y * d2y + d1z * d2z;
            var denom = a * e - b * b;
            // Nearly parallel/collinear segments: skip crossing test (endpoint tests handle touching ends)
            if (Math.abs(denom) <= 1e-8 * a * e) return null;
            var s = (b * f - c * e) / denom;
            var t = (b * s + f) / e;
            if (s < -1e-4 || s > 1.0001 || t < -1e-4 || t > 1.0001) return null;
            s = Math.max(0, Math.min(1, s));
            t = Math.max(0, Math.min(1, t));
            var c1x = p1.x + d1x * s, c1y = p1.y + d1y * s, c1z = p1.z + d1z * s;
            var c2x = q1.x + d2x * t, c2y = q1.y + d2y * t, c2z = q1.z + d2z * t;
            var dist = Math.sqrt((c1x - c2x) * (c1x - c2x) + (c1y - c2y) * (c1y - c2y) + (c1z - c2z) * (c1z - c2z));
            if (dist > tol) return null;
            return {
                s: s, t: t,
                x: Geometry.round((c1x + c2x) * 0.5, dec),
                y: Geometry.round((c1y + c2y) * 0.5, dec),
                z: Geometry.round((c1z + c2z) * 0.5, dec)
            };
        }

        function pointParamOnSeg(pt, p1, p2) {
            var dx = p2.x - p1.x, dy = p2.y - p1.y, dz = p2.z - p1.z;
            var lenSq = dx * dx + dy * dy + dz * dz;
            if (lenSq <= tol * tol) return null;
            var len = Math.sqrt(lenSq);
            var t = ((pt.x - p1.x) * dx + (pt.y - p1.y) * dy + (pt.z - p1.z) * dz) / lenSq;
            if (t * len <= tol || (1 - t) * len <= tol) return null;
            var px = p1.x + dx * t, py = p1.y + dy * t, pz = p1.z + dz * t;
            var d = Math.sqrt((pt.x - px) * (pt.x - px) + (pt.y - py) * (pt.y - py) + (pt.z - pz) * (pt.z - pz));
            return (d <= tol) ? t : null;
        }

        var splitTsByIdx = Object.create(null);
        function addSplitT(idx, t, exactNode) {
            if (!splitTsByIdx[idx]) splitTsByIdx[idx] = [];
            if (!splitTsByIdx[idx].some(function (u) { return Math.abs(u.t - t) <= 1e-4; })) {
                splitTsByIdx[idx].push({ t: t, node: exactNode || null });
            }
        }

        for (var sIdx = 0; sIdx < members.length; sIdx++) {
            var sbm = members[sIdx];
            if (!sbm || sbm.kind === 'column') continue;
            var sa = nodeRegistry.getById(sbm.n1), sb = nodeRegistry.getById(sbm.n2);
            if (!sa || !sb) continue;
            var sLen = Geometry.dist3D(sa, sb);
            if (sLen <= tol) continue;

            for (var mIdx = sIdx + 1; mIdx < members.length; mIdx++) {
                var mbm = members[mIdx];
                if (!mbm || mbm.kind === 'column') continue;
                // Cover Main/Additional <-> Main/Additional AND Secondary <-> Main/Additional
                if (sbm.kind === 'secondary_beam' && mbm.kind === 'secondary_beam') continue;
                // Skip if they already share a node (already connected!)
                if (mbm.n1 === sbm.n1 || mbm.n1 === sbm.n2 || mbm.n2 === sbm.n1 || mbm.n2 === sbm.n2) continue;
                var ma2 = nodeRegistry.getById(mbm.n1), mb2 = nodeRegistry.getById(mbm.n2);
                if (!ma2 || !mb2) continue;
                var mLen = Geometry.dist3D(ma2, mb2);
                if (mLen <= tol) continue;

                // Fast bounding-box reject
                if (Math.max(sa.x, sb.x) < Math.min(ma2.x, mb2.x) - tol || Math.min(sa.x, sb.x) > Math.max(ma2.x, mb2.x) + tol ||
                    Math.max(sa.y, sb.y) < Math.min(ma2.y, mb2.y) - tol || Math.min(sa.y, sb.y) > Math.max(ma2.y, mb2.y) + tol ||
                    Math.max(sa.z, sb.z) < Math.min(ma2.z, mb2.z) - tol || Math.min(sa.z, sb.z) > Math.max(ma2.z, mb2.z) + tol) {
                    continue;
                }

                // A. Check secondary beam endpoints touching main beam interior (T-junction — reuse exact node!)
                var tSa = pointParamOnSeg(sa, ma2, mb2);
                if (tSa !== null) addSplitT(mIdx, tSa, sa);
                var tSb = pointParamOnSeg(sb, ma2, mb2);
                if (tSb !== null) addSplitT(mIdx, tSb, sb);

                // B. Check main beam endpoints touching secondary beam interior (reuse exact node!)
                var tMa = pointParamOnSeg(ma2, sa, sb);
                if (tMa !== null) addSplitT(sIdx, tMa, ma2);
                var tMb = pointParamOnSeg(mb2, sa, sb);
                if (tMb !== null) addSplitT(sIdx, tMb, mb2);

                // C. Check general interior X-crossing between secondary beam and main beam (single shared node!)
                if (tSa === null && tSb === null && tMa === null && tMb === null) {
                    var hit = closestParams3D(sa, sb, ma2, mb2);
                    if (hit) {
                        var sOff = hit.s * sLen;
                        var mOff = hit.t * mLen;
                        var hitNode = nodeRegistry.getOrCreate(hit.x, hit.y, hit.z, { kind: 'secondary', levelId: mbm.levelId, levelName: mbm.levelName });
                        if (sOff > tol && sOff < sLen - tol) addSplitT(sIdx, hit.s, hitNode);
                        if (mOff > tol && mOff < mLen - tol) addSplitT(mIdx, hit.t, hitNode);
                    }
                }
            }
        }

        var idxKeys = Object.keys(splitTsByIdx);
        if (idxKeys.length > 0) {
            var rebuilt = [];
            for (var ri = 0; ri < members.length; ri++) {
                var rm = members[ri];
                var ts = splitTsByIdx[ri];
                if (!ts || ts.length === 0) { rebuilt.push(rm); continue; }
                var ra = nodeRegistry.getById(rm.n1), rb = nodeRegistry.getById(rm.n2);
                if (!ra || !rb) { rebuilt.push(rm); continue; }
                ts.sort(function (u, v) { return u.t - v.t; });
                var segNodes = [ra];
                for (var ti = 0; ti < ts.length; ti++) {
                    var entry = ts[ti];
                    if (entry.node) {
                        segNodes.push(entry.node);
                    } else {
                        var ix = Geometry.round(ra.x + (rb.x - ra.x) * entry.t, dec);
                        var iy = Geometry.round(ra.y + (rb.y - ra.y) * entry.t, dec);
                        var iz = Geometry.round(ra.z + (rb.z - ra.z) * entry.t, dec);
                        segNodes.push(nodeRegistry.getOrCreate(ix, iy, iz, { kind: 'secondary', levelId: rm.levelId, levelName: rm.levelName }));
                    }
                }
                segNodes.push(rb);
                var emittedAny = false;
                for (var ki = 0; ki < segNodes.length - 1; ki++) {
                    var sn1 = segNodes[ki], sn2 = segNodes[ki + 1];
                    if (sn1.id === sn2.id) continue;
                    rebuilt.push(Object.assign({}, rm, {
                        id: !emittedAny ? rm.id : nextId++,
                        n1: sn1.id,
                        n2: sn2.id,
                        geomKey: MemberGenerator.memberGeomKey(sn1, sn2, grid.unit),
                        length: Geometry.round(Geometry.dist3D(sn1, sn2), 4)
                    }));
                    emittedAny = true;
                }
                if (emittedAny) splitBeamCount++;
            }
            members.length = 0;
            for (var rj = 0; rj < rebuilt.length; rj++) members.push(rebuilt[rj]);
        }

        return { splitPlateCount: splitPlateCount, splitBeamCount: splitBeamCount, nextId: nextId };
    };

    global.PlateGenerator = PlateGenerator;
})(typeof window !== 'undefined' ? window : globalThis);
