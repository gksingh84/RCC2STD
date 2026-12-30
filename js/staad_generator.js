/*
 * staad_generator.js — Orchestrates Analytical Model Pipeline & Generates STAAD.Pro .STD File
 */
(function (global) {
    'use strict';

    var StaadGenerator = {};

    function staadUnitLine(lengthUnit, forceUnit) {
        var l = lengthUnit === 'MILLIMETER' ? 'MMS' : 'METER';
        var f = forceUnit === 'NEWTON' ? 'NEWTON' : (forceUnit === 'KG' ? 'KG' : (forceUnit === 'MTON' ? 'MTON' : 'KN'));
        return 'UNIT ' + l + ' ' + f;
    }

    function fmtSciOrNum(val) {
        var n = Number(val);
        if (!isFinite(n)) return '0';
        var abs = Math.abs(n);
        if (abs !== 0 && (abs >= 1e6 || abs < 1e-3)) {
            return n.toExponential(4).replace('e+', 'E+').replace('e-', 'E-');
        }
        return Geometry.fmtNum(n, 6);
    }

    StaadGenerator.buildModel = function (project) {
        var grid = Geometry.buildGrid(project);
        var inputVal = Validation.validateInputs(project, grid);

        var opt = project.options || {};
        var nodeRegistry = new NodeRegistry(opt.startNodeId, opt.nodeIncrement, project.lengthUnit);
        var members = [];
        var levelPlans = {};
        var plates = [];
        var properties = { memberGroups: [], betaGroups: [], plateGroups: [], unassignedMembers: [], unassignedPlates: [] };

        var nextMemberId = 1;
        var plateStartId = null;

        if (grid.errors.length === 0 && grid.xCoords.length >= 2 && grid.zCoords.length >= 2 && grid.activeLevels.length >= 1) {
            var memRes = MemberGenerator.generate(project, grid, nodeRegistry);
            members = memRes.members;
            levelPlans = memRes.levelPlans;
            nextMemberId = memRes.nextMemberId || (members.length + 1);

            var plateRes = PlateGenerator.generate(project, grid, nodeRegistry, levelPlans, nextMemberId, memRes.raisedZonePlans);
            plates = plateRes.plates;
            plateStartId = plateRes.startPlateId !== undefined ? plateRes.startPlateId : null;

            // Break/split horizontal slab plates & supporting beams wherever beams intersect
            if (typeof PlateGenerator.splitSlabsAtSecondaryBeams === 'function') {
                var splitRes = PlateGenerator.splitSlabsAtSecondaryBeams(members, plates, nodeRegistry, grid, project, Math.max(nextMemberId, (plateStartId || 1) + plates.length));
                if (splitRes && splitRes.nextId > nextMemberId) nextMemberId = splitRes.nextId;
            }

            // Re-apply excludedMemberItems AFTER splitting so removing any split beam segment actually removes it!
            // Skip merged-beam replacements and 'merged' exclusions so Merge Selected Beams can NEVER delete a merged beam.
            if (Array.isArray(opt.excludedMemberItems) && opt.excludedMemberItems.length > 0) {
                var postExclKeys = Object.create(null);
                opt.excludedMemberItems.forEach(function (it) {
                    if (!it || !it.key) return;
                    if (it.reason === 'merged' || /\(merged\)\s*$/i.test(String(it.label || ''))) return;
                    postExclKeys[it.key] = true;
                });
                members = members.filter(function (m) {
                    if (!m) return false;
                    if (m.fromMerge) return true;
                    return !postExclKeys[m.geomKey];
                });
            }

            // Re-apply excludedPlateItems AFTER splitting so removing any split slab plate actually removes it!
            if (Array.isArray(opt.excludedPlateItems) && opt.excludedPlateItems.length > 0) {
                var postExclPlateKeys = Object.create(null);
                opt.excludedPlateItems.forEach(function (it) { if (it && it.key) postExclPlateKeys[it.key] = true; });
                plates = plates.filter(function (p) { return p && !postExclPlateKeys[p.geomKey]; });
            }

            // Post-exclusion merge reconciliation:
            // If an intersecting Plinth/Tie/Floor beam was deleted (e.g. via "Remove Intersecting Beam(s) & Merge"),
            // the intersection splitter ran BEFORE postExclKeys removed that crossing beam.
            // Re-merge collinear segments covered by opt.mergedBeamItems when no column or remaining beam touches the interior split node(s).
            if (Array.isArray(opt.mergedBeamItems) && opt.mergedBeamItems.length > 0 && members.length > 0) {
                var mToU = (project.lengthUnit === 'MILLIMETER') ? 1000.0 : 1.0;
                var mTol = (project.lengthUnit === 'MILLIMETER') ? 5.0 : 0.005;
                opt.mergedBeamItems.forEach(function (mg) {
                    if (!mg || !mg.n1M || !mg.n2M) return;
                    var x1 = Number(mg.n1M.x) * mToU, y1 = Number(mg.n1M.y) * mToU, z1 = Number(mg.n1M.z) * mToU;
                    var x2 = Number(mg.n2M.x) * mToU, y2 = Number(mg.n2M.y) * mToU, z2 = Number(mg.n2M.z) * mToU;
                    if (![x1, y1, z1, x2, y2, z2].every(isFinite)) return;
                    if (Math.abs(y1 - y2) > mTol) return;
                    var dir = (Math.abs(z1 - z2) <= mTol && Math.abs(x1 - x2) > mTol) ? 'X'
                        : ((Math.abs(x1 - x2) <= mTol && Math.abs(z1 - z2) > mTol) ? 'Z' : '');
                    if (!dir) return;
                    var yAvg = (y1 + y2) * 0.5;
                    var fixed = (dir === 'X') ? (z1 + z2) * 0.5 : (x1 + x2) * 0.5;
                    var lo = (dir === 'X') ? Math.min(x1, x2) : Math.min(z1, z2);
                    var hi = (dir === 'X') ? Math.max(x1, x2) : Math.max(z1, z2);

                    var insideSegs = [];
                    members.forEach(function (m, idx) {
                        if (!m || m.kind === 'column') return;
                        var a = nodeRegistry.getById(m.n1), b = nodeRegistry.getById(m.n2);
                        if (!a || !b) return;
                        if (Math.abs(a.y - yAvg) > mTol || Math.abs(b.y - yAvg) > mTol) return;
                        var af = (dir === 'X') ? a.z : a.x;
                        var bf = (dir === 'X') ? b.z : b.x;
                        if (Math.abs(af - fixed) > mTol || Math.abs(bf - fixed) > mTol) return;
                        var sLo = (dir === 'X') ? Math.min(a.x, b.x) : Math.min(a.z, b.z);
                        var sHi = (dir === 'X') ? Math.max(a.x, b.x) : Math.max(a.z, b.z);
                        if (sLo >= lo - mTol && sHi <= hi + mTol && sHi - sLo > mTol) {
                            insideSegs.push({ idx: idx, m: m, a: a, b: b, sLo: sLo, sHi: sHi });
                        }
                    });
                    if (insideSegs.length < 2) return;
                    insideSegs.sort(function (u, v) { return u.sLo - v.sLo; });
                    // Confirm contiguous coverage of [lo, hi]
                    var cov = lo;
                    var insideIdxSet = Object.create(null);
                    var okCov = true;
                    for (var ii = 0; ii < insideSegs.length; ii++) {
                        if (insideSegs[ii].sLo > cov + mTol) { okCov = false; break; }
                        if (insideSegs[ii].sHi > cov) cov = insideSegs[ii].sHi;
                        insideIdxSet[insideSegs[ii].idx] = true;
                    }
                    if (!okCov || cov < hi - mTol) return;

                    // Confirm NO remaining column or beam outside insideSegs touches any interior split node
                    var hasInteriorBlocker = false;
                    var interiorNodeIds = Object.create(null);
                    insideSegs.forEach(function (sg) {
                        [sg.a, sg.b].forEach(function (pt) {
                            var c = (dir === 'X') ? pt.x : pt.z;
                            if (c > lo + mTol && c < hi - mTol) interiorNodeIds[pt.id] = true;
                        });
                    });
                    for (var mi = 0; mi < members.length; mi++) {
                        if (insideIdxSet[mi]) continue;
                        var om = members[mi];
                        if (interiorNodeIds[om.n1] || interiorNodeIds[om.n2]) { hasInteriorBlocker = true; break; }
                    }
                    if (hasInteriorBlocker) return;

                    // Replace split segments with 1 continuous merged member, retaining the smallest original beam ID
                    var minSegId = insideSegs.reduce(function (mn, sg) {
                        var sid = Number(sg.m && sg.m.id);
                        return (isFinite(sid) && sid > 0 && sid < mn) ? sid : mn;
                    }, Infinity);
                    var firstA = (dir === 'X')
                        ? (insideSegs[0].a.x <= insideSegs[0].b.x ? insideSegs[0].a : insideSegs[0].b)
                        : (insideSegs[0].a.z <= insideSegs[0].b.z ? insideSegs[0].a : insideSegs[0].b);
                    var lastS = insideSegs[insideSegs.length - 1];
                    var lastB = (dir === 'X')
                        ? (lastS.a.x >= lastS.b.x ? lastS.a : lastS.b)
                        : (lastS.a.z >= lastS.b.z ? lastS.a : lastS.b);
                    var mergedMem = Object.assign({}, insideSegs[0].m, {
                        id: isFinite(minSegId) ? minSegId : insideSegs[0].m.id,
                        n1: firstA.id,
                        n2: lastB.id,
                        geomKey: MemberGenerator.memberGeomKey(firstA, lastB, project.lengthUnit),
                        length: Geometry.round(Geometry.dist3D(firstA, lastB), 4),
                        fromMerge: true,
                        gridInfo: mg.gridInfo || insideSegs[0].m.gridInfo,
                        source: 'Merged Beam: ' + (mg.gridInfo || 'Continuous')
                    });
                    members = members.filter(function (m, idx) { return !insideIdxSet[idx]; });
                    members.push(mergedMem);
                });
            }

            // Ensure merged beams/columns AND .STD-imported members retain their exact target/STAAD ID
            // (swap cleanly if another member slid into that numeric slot during sequential numbering)
            var idOvByKey = Object.create(null);
            (opt.memberIdOverrides || []).forEach(function (ov) {
                if (ov && ov.key && isFinite(Number(ov.id)) && Number(ov.id) > 0) {
                    idOvByKey[ov.key] = Math.round(Number(ov.id));
                }
            });
            members.forEach(function (m) {
                if (!m) return;
                if (m.geomKey && idOvByKey[m.geomKey]) {
                    m.preferredId = idOvByKey[m.geomKey];
                }
            });
            var reassignedPrefId = false;
            if (members.some(function (m) { return m && m.preferredId > 0; })) {
                var memById = Object.create(null);
                var maxMemId = 0;
                members.forEach(function (m) {
                    if (!m) return;
                    memById[m.id] = m;
                    if (m.id > maxMemId) maxMemId = m.id;
                });
                var claimedPref = Object.create(null);
                var withPref = members.filter(function (m) {
                    return m && m.preferredId > 0;
                }).sort(function (a, b) { return a.preferredId - b.preferredId; });
                withPref.forEach(function (m) {
                    var targetId = m.preferredId;
                    if (claimedPref[targetId] || m.id === targetId) {
                        claimedPref[m.id] = true;
                        return;
                    }
                    var oldId = m.id;
                    var occupant = memById[targetId];
                    if (occupant && occupant !== m) {
                        var newOccId = oldId;
                        if (memById[newOccId] && memById[newOccId] !== m) newOccId = ++maxMemId;
                        occupant.id = newOccId;
                        memById[newOccId] = occupant;
                    } else {
                        delete memById[oldId];
                    }
                    m.id = targetId;
                    memById[targetId] = m;
                    claimedPref[targetId] = true;
                    reassignedPrefId = true;
                });
                if (reassignedPrefId) {
                    members.sort(function (a, b) { return a.id - b.id; });
                }
            }

            // Auto-remove duplicate / collinear overlapping members: keep the EARLIER member (smaller ID), drop later duplicates
            if (members.length >= 2) {
                var dmTol = (project.lengthUnit === 'MILLIMETER') ? 5.0 : 0.005;
                var keptMems = [];
                var keptMeta = [];
                var seenDmKey = Object.create(null);
                var sortedMems = members.slice().sort(function (a, b) { return (a.id || 0) - (b.id || 0); });
                for (var dmi = 0; dmi < sortedMems.length; dmi++) {
                    var cm = sortedMems[dmi];
                    if (!cm) continue;
                    if (cm.geomKey && seenDmKey[cm.geomKey]) continue;
                    var ca = nodeRegistry.getById(cm.n1), cb = nodeRegistry.getById(cm.n2);
                    if (!ca || !cb) { keptMems.push(cm); continue; }
                    var dx = cb.x - ca.x, dy = cb.y - ca.y, dz = cb.z - ca.z;
                    var clen = Math.sqrt(dx * dx + dy * dy + dz * dz);
                    if (clen < 1e-6) continue;
                    var ux = dx / clen, uy = dy / clen, uz = dz / clen;
                    var isColCm = (cm.kind === 'column');
                    var isLaterDup = false;
                    for (var kmi = 0; kmi < keptMeta.length; kmi++) {
                        var km = keptMeta[kmi];
                        if (km.isCol !== isColCm) continue;
                        var dot = Math.abs(ux * km.ux + uy * km.uy + uz * km.uz);
                        if (dot < 0.999) continue;
                        var vx = ca.x - km.ax, vy = ca.y - km.ay, vz = ca.z - km.az;
                        var proj = vx * km.ux + vy * km.uy + vz * km.uz;
                        var px = vx - proj * km.ux, py = vy - proj * km.uy, pz = vz - proj * km.uz;
                        if (Math.sqrt(px * px + py * py + pz * pz) > dmTol) continue;
                        var p2 = (cb.x - km.ax) * km.ux + (cb.y - km.ay) * km.uy + (cb.z - km.az) * km.uz;
                        var ovStart = Math.max(0, Math.min(proj, p2));
                        var ovEnd = Math.min(km.len, Math.max(proj, p2));
                        if (ovEnd - ovStart > dmTol) {
                            isLaterDup = true;
                            break;
                        }
                    }
                    if (!isLaterDup) {
                        if (cm.geomKey) seenDmKey[cm.geomKey] = true;
                        keptMems.push(cm);
                        keptMeta.push({ isCol: isColCm, ax: ca.x, ay: ca.y, az: ca.z, ux: ux, uy: uy, uz: uz, len: clen });
                    }
                }
                if (keptMems.length !== members.length) {
                    members.length = 0;
                    keptMems.forEach(function (km) { members.push(km); });
                }
            }

            // Auto-merge adjacent coplanar rectangular slab plates when a separating beam has been deleted
            // (either directly deleted OR disappeared because a supporting column was deleted!)
            var isMeshMode = Boolean(project.slabs && project.slabs.mode === 'plates');
            var hasDeletedCol = Boolean(
                (opt.excludeColumns && String(opt.excludeColumns).trim()) ||
                (opt.excludedMemberItems && opt.excludedMemberItems.some(function (ex) { return ex && ex.kind === 'column'; }))
            );
            var hasDeletedBeam = Boolean(
                hasDeletedCol ||
                (opt.excludedMemberItems && opt.excludedMemberItems.length > 0) ||
                (opt.excludeBeams && opt.excludeBeams.trim())
            );
            if (hasDeletedBeam && plates.length >= 2) {
                var smTol = (project.lengthUnit === 'MILLIMETER') ? 5.0 : 0.005;
                var smDec = (project.lengthUnit === 'MILLIMETER') ? 1 : 4;
                var smMToU = (project.lengthUnit === 'MILLIMETER') ? 1000.0 : 1.0;
                // In meshed 'plates' mode, restrict merging strictly to edges matching an excluded beam line
                // OR a main gridline where a column touching this elevation was deleted.
                var deletedBeamSegs = [];
                var deletedColSegs = [];
                if (isMeshMode) {
                    (opt.excludedMemberItems || []).forEach(function (ex) {
                        if (!ex || !ex.key || ex.reason === 'merged') return;
                        var parts = String(ex.key).split('->');
                        if (parts.length !== 2) return;
                        var p1 = parts[0].split('|').map(Number);
                        var p2 = parts[1].split('|').map(Number);
                        if (p1.length !== 3 || p2.length !== 3 || p1.concat(p2).some(function (v) { return !isFinite(v); })) return;
                        var ax = p1[0] * smMToU, ay = p1[1] * smMToU, az = p1[2] * smMToU;
                        var bx = p2[0] * smMToU, by = p2[1] * smMToU, bz = p2[2] * smMToU;
                        if (ex.kind === 'column' || (Math.abs(ax - bx) <= smTol && Math.abs(az - bz) <= smTol && Math.abs(ay - by) > smTol)) {
                            deletedColSegs.push({ x: (ax + bx) * 0.5, z: (az + bz) * 0.5, yLo: Math.min(ay, by), yHi: Math.max(ay, by) });
                            return;
                        }
                        if (Math.abs(ay - by) > smTol) return;
                        if (Math.abs(az - bz) <= smTol) deletedBeamSegs.push({ dir: 'X', y: (ay + by) * 0.5, fixed: (az + bz) * 0.5, lo: Math.min(ax, bx), hi: Math.max(ax, bx) });
                        else if (Math.abs(ax - bx) <= smTol) deletedBeamSegs.push({ dir: 'Z', y: (ay + by) * 0.5, fixed: (ax + bx) * 0.5, lo: Math.min(az, bz), hi: Math.max(az, bz) });
                    });
                    // Also include columns excluded via Tab "Exclude Columns" text field
                    if (opt.excludeColumns && String(opt.excludeColumns).trim()) {
                        String(opt.excludeColumns).split(/[,;\n]+/).forEach(function (tok) {
                            var hits = Geometry.resolveGridLocations(tok.trim(), grid);
                            hits.forEach(function (h) {
                                deletedColSegs.push({ x: h.x, z: h.z, yLo: -Infinity, yHi: Infinity });
                            });
                        });
                    }
                }
                function edgeWasDeletedBeam(dir, y, fixed, lo, hi) {
                    if (!isMeshMode) return true;
                    for (var di = 0; di < deletedBeamSegs.length; di++) {
                        var ds = deletedBeamSegs[di];
                        if (ds.dir !== dir) continue;
                        if (Math.abs(ds.y - y) > smTol || Math.abs(ds.fixed - fixed) > smTol) continue;
                        if (Math.min(ds.hi, hi) - Math.max(ds.lo, lo) > smTol) return true;
                    }
                    // Also allow merge across main gridline edge vacated when its supporting column was deleted
                    for (var ci = 0; ci < deletedColSegs.length; ci++) {
                        var dc = deletedColSegs[ci];
                        if (y < dc.yLo - smTol || y > dc.yHi + smTol) continue;
                        if (dir === 'X' && Math.abs(dc.z - fixed) <= smTol && dc.x >= lo - smTol && dc.x <= hi + smTol) return true;
                        if (dir === 'Z' && Math.abs(dc.x - fixed) <= smTol && dc.z >= lo - smTol && dc.z <= hi + smTol) return true;
                    }
                    return false;
                }
                // Index all active horizontal beam segments for fast edge-blocking check
                var activeBeamSegs = [];
                members.forEach(function (bm) {
                    if (!bm || bm.kind === 'column') return;
                    var ba = nodeRegistry.getById(bm.n1), bb = nodeRegistry.getById(bm.n2);
                    if (!ba || !bb || Math.abs(ba.y - bb.y) > smTol) return;
                    if (Math.abs(ba.z - bb.z) <= smTol) {
                        activeBeamSegs.push({ dir: 'X', y: (ba.y + bb.y) * 0.5, fixed: (ba.z + bb.z) * 0.5, lo: Math.min(ba.x, bb.x), hi: Math.max(ba.x, bb.x) });
                    } else if (Math.abs(ba.x - bb.x) <= smTol) {
                        activeBeamSegs.push({ dir: 'Z', y: (ba.y + bb.y) * 0.5, fixed: (ba.x + bb.x) * 0.5, lo: Math.min(ba.z, bb.z), hi: Math.max(ba.z, bb.z) });
                    }
                });
                function edgeHasActiveBeam(dir, y, fixed, lo, hi) {
                    for (var bi = 0; bi < activeBeamSegs.length; bi++) {
                        var s = activeBeamSegs[bi];
                        if (s.dir !== dir) continue;
                        if (Math.abs(s.y - y) > smTol || Math.abs(s.fixed - fixed) > smTol) continue;
                        // Any overlap with the shared edge blocks merging
                        if (Math.min(s.hi, hi) - Math.max(s.lo, lo) > smTol) return true;
                    }
                    return false;
                }
                function plateRect(pl) {
                    if (!pl || !Array.isArray(pl.nodes) || pl.nodes.length !== 4) return null;
                    var pts = pl.nodes.map(function (nid) { return nodeRegistry.getById(nid); });
                    if (pts.some(function (pt) { return !pt; })) return null;
                    var ys = pts.map(function (p) { return p.y; });
                    var yMin = Math.min.apply(null, ys), yMax = Math.max.apply(null, ys);
                    if (yMax - yMin > smTol) return null;
                    var xs = pts.map(function (p) { return p.x; });
                    var zs = pts.map(function (p) { return p.z; });
                    var x1 = Math.min.apply(null, xs), x2 = Math.max.apply(null, xs);
                    var z1 = Math.min.apply(null, zs), z2 = Math.max.apply(null, zs);
                    if (x2 - x1 <= smTol || z2 - z1 <= smTol) return null;
                    // Confirm truly axis-aligned rectangle (corners only at x1/x2, z1/z2)
                    var okRect = pts.every(function (p) {
                        return (Math.abs(p.x - x1) <= smTol || Math.abs(p.x - x2) <= smTol) &&
                               (Math.abs(p.z - z1) <= smTol || Math.abs(p.z - z2) <= smTol);
                    });
                    if (!okRect) return null;
                    return { y: (yMin + yMax) * 0.5, x1: x1, x2: x2, z1: z1, z2: z2 };
                }
                var mergedAny = true;
                var guard = 0;
                while (mergedAny && guard < 200) {
                    mergedAny = false;
                    guard++;
                    var rects = plates.map(plateRect);
                    outerMerge:
                    for (var pa = 0; pa < plates.length; pa++) {
                        var ra = rects[pa], pA = plates[pa];
                        if (!ra || !pA) continue;
                        for (var pb = pa + 1; pb < plates.length; pb++) {
                            var rb = rects[pb], pB = plates[pb];
                            if (!rb || !pB) continue;
                            if (pA.levelId !== pB.levelId) continue;
                            if (Math.abs(ra.y - rb.y) > smTol) continue;
                            if (Math.abs((pA.thicknessMm || 0) - (pB.thicknessMm || 0)) > 0.5) continue;
                            var nx1 = null, nx2 = null, nz1 = null, nz2 = null;
                            // Side-by-side along X (sharing a vertical Z-running edge)
                            if (Math.abs(ra.z1 - rb.z1) <= smTol && Math.abs(ra.z2 - rb.z2) <= smTol) {
                                var sharedX = (Math.abs(ra.x2 - rb.x1) <= smTol) ? ra.x2 : ((Math.abs(rb.x2 - ra.x1) <= smTol) ? rb.x2 : null);
                                if (sharedX !== null && edgeWasDeletedBeam('Z', ra.y, sharedX, ra.z1, ra.z2) && !edgeHasActiveBeam('Z', ra.y, sharedX, ra.z1, ra.z2)) {
                                    nx1 = Math.min(ra.x1, rb.x1); nx2 = Math.max(ra.x2, rb.x2);
                                    nz1 = ra.z1; nz2 = ra.z2;
                                }
                            }
                            // Side-by-side along Z (sharing a horizontal X-running edge)
                            if (nx1 === null && Math.abs(ra.x1 - rb.x1) <= smTol && Math.abs(ra.x2 - rb.x2) <= smTol) {
                                var sharedZ = (Math.abs(ra.z2 - rb.z1) <= smTol) ? ra.z2 : ((Math.abs(rb.z2 - ra.z1) <= smTol) ? rb.z2 : null);
                                if (sharedZ !== null && edgeWasDeletedBeam('X', ra.y, sharedZ, ra.x1, ra.x2) && !edgeHasActiveBeam('X', ra.y, sharedZ, ra.x1, ra.x2)) {
                                    nx1 = ra.x1; nx2 = ra.x2;
                                    nz1 = Math.min(ra.z1, rb.z1); nz2 = Math.max(ra.z2, rb.z2);
                                }
                            }
                            if (nx1 !== null) {
                                var my = Geometry.round(ra.y, smDec);
                                var n1 = nodeRegistry.getOrCreate(Geometry.round(nx1, smDec), my, Geometry.round(nz1, smDec), { kind: 'mesh', levelId: pA.levelId, levelName: pA.levelName });
                                var n2 = nodeRegistry.getOrCreate(Geometry.round(nx1, smDec), my, Geometry.round(nz2, smDec), { kind: 'mesh', levelId: pA.levelId, levelName: pA.levelName });
                                var n3 = nodeRegistry.getOrCreate(Geometry.round(nx2, smDec), my, Geometry.round(nz2, smDec), { kind: 'mesh', levelId: pA.levelId, levelName: pA.levelName });
                                var n4 = nodeRegistry.getOrCreate(Geometry.round(nx2, smDec), my, Geometry.round(nz1, smDec), { kind: 'mesh', levelId: pA.levelId, levelName: pA.levelName });
                                var keepId = Math.min(pA.id, pB.id);
                                var mergedPlate = Object.assign({}, pA, {
                                    id: keepId,
                                    nodes: [n1.id, n2.id, n3.id, n4.id],
                                    geomKey: PlateGenerator.plateGeomKey(n1, n2, n3, n4, grid.unit),
                                    area: Geometry.round((nx2 - nx1) * (nz2 - nz1), 4),
                                    source: 'Merged Slab Plate (' + (pA.bayId || pA.levelName || '') + ', ' + (pA.thicknessMm || 150) + 'mm)'
                                });
                                plates[pa] = mergedPlate;
                                plates.splice(pb, 1);
                                mergedAny = true;
                                break outerMerge;
                            }
                        }
                    }
                }
            }

            // Post-merge safety passes:
            // 1) Re-apply excludedPlateItems AFTER slab merging so deleting ANY merged slab removes it permanently!
            if (Array.isArray(opt.excludedPlateItems) && opt.excludedPlateItems.length > 0 && plates.length > 0) {
                var postMergeExclPlateKeys = Object.create(null);
                opt.excludedPlateItems.forEach(function (it) { if (it && it.key) postMergeExclPlateKeys[it.key] = true; });
                plates = plates.filter(function (p) { return p && !postMergeExclPlateKeys[p.geomKey]; });
            }
            // 2) Deduplicate any coincident/duplicate slab plates created by merging or overlapping sources
            if (plates.length > 1) {
                var ddToM = (project.lengthUnit === 'MILLIMETER') ? 0.001 : 1.0;
                var seenPlKeys = Object.create(null);
                var seenPlBounds = Object.create(null);
                var uniquePlates = [];
                plates.forEach(function (pl) {
                    if (!pl || !Array.isArray(pl.nodes) || pl.nodes.length < 3) return;
                    if (pl.geomKey && seenPlKeys[pl.geomKey]) return;
                    var nSort = pl.nodes.slice().sort(function (a, b) { return a - b; }).join('-');
                    if (seenPlKeys['N:' + nSort]) return;
                    var pts = pl.nodes.map(function (nid) { return nodeRegistry.getById(nid); });
                    var bKey = '';
                    if (pts.every(Boolean)) {
                        var xs = pts.map(function (q) { return q.x * ddToM; });
                        var ys = pts.map(function (q) { return q.y * ddToM; });
                        var zs = pts.map(function (q) { return q.z * ddToM; });
                        bKey = [
                            Math.round(Math.min.apply(null, xs) * 100),
                            Math.round(Math.max.apply(null, xs) * 100),
                            Math.round(Math.min.apply(null, ys) * 100),
                            Math.round(Math.max.apply(null, ys) * 100),
                            Math.round(Math.min.apply(null, zs) * 100),
                            Math.round(Math.max.apply(null, zs) * 100)
                        ].join('|');
                        if (seenPlBounds[bKey]) return;
                        seenPlBounds[bKey] = true;
                    }
                    if (pl.geomKey) seenPlKeys[pl.geomKey] = true;
                    seenPlKeys['N:' + nSort] = true;
                    uniquePlates.push(pl);
                });
                plates = uniquePlates;
            }

            // Auto-heal / merge the two halves of a main beam (or any collinear beam) whenever NO column,
            // NO secondary/perpendicular beam, and NO plate corner uses that interior split node!
            var orthoKeepKeys = Object.create(null);
            (opt.excludedMemberItems || []).forEach(function (ex) {
                if (!ex || !ex.key) return;
                if (ex.reason === 'ortho_split' || /\(ortho split\)\s*$/i.test(String(ex.label || ''))) {
                    var opParts = String(ex.key).split('->');
                    if (opParts.length === 2) {
                        orthoKeepKeys[opParts[0]] = true;
                        orthoKeepKeys[opParts[1]] = true;
                    }
                }
            });
            var rawDelExcl = (opt.excludedMemberItems || []).filter(function (ex) {
                return ex && ex.key && ex.reason !== 'merged' && ex.reason !== 'ortho_split' &&
                    !/\(merged\)\s*$/i.test(String(ex.label || '')) &&
                    !/\(ortho split\)\s*$/i.test(String(ex.label || ''));
            });
            var healedBeamsCount = 0;
            if (members.length >= 2) {
                var bmTol = (project.lengthUnit === 'MILLIMETER') ? 5.0 : 0.005;
                var bmToM = (project.lengthUnit === 'MILLIMETER') ? 0.001 : 1.0;
                var freedNodeKeys = Object.create(null);
                rawDelExcl.forEach(function (ex) {
                    var parts = String(ex.key).split('->');
                    if (parts.length === 2) {
                        freedNodeKeys[parts[0]] = true;
                        freedNodeKeys[parts[1]] = true;
                    }
                });
                var plateUsedNodes = Object.create(null);
                plates.forEach(function (pl) {
                    if (pl && Array.isArray(pl.nodes)) pl.nodes.forEach(function (nid) { plateUsedNodes[nid] = true; });
                });

                var healedAny = true;
                var healGuard = 0;
                while (healedAny && healGuard < 200) {
                    healedAny = false;
                    healGuard++;
                    var memsAtNode = Object.create(null);
                    for (var hi = 0; hi < members.length; hi++) {
                        var hm = members[hi];
                        if (!hm) continue;
                        if (!memsAtNode[hm.n1]) memsAtNode[hm.n1] = [];
                        if (!memsAtNode[hm.n2]) memsAtNode[hm.n2] = [];
                        memsAtNode[hm.n1].push(hm);
                        memsAtNode[hm.n2].push(hm);
                    }
                    var nodeIds = Object.keys(memsAtNode);
                    for (var ni = 0; ni < nodeIds.length; ni++) {
                        var midId = parseInt(nodeIds[ni], 10);
                        if (plateUsedNodes[midId]) continue; // Never detach a plate corner!
                        var inc = memsAtNode[midId];
                        if (!inc || inc.length !== 2) continue; // Column, cross beam, or other-side sec beam still attached!
                        var midNd = nodeRegistry.getById(midId);
                        if (!midNd || midNd.isSupport) continue;
                        var mKey = Geometry.coordKey(midNd.x * bmToM, midNd.y * bmToM, midNd.z * bmToM, 4);
                        if (orthoKeepKeys[mKey]) continue;

                        var m1 = inc[0], m2 = inc[1];
                        if (!m1 || !m2 || m1 === m2) continue;
                        if (m1.kind === 'column' || m2.kind === 'column') continue;
                        if (m1.kind !== m2.kind) continue;
                        // For non-main beams, only auto-heal nodes explicitly freed by a deleted beam
                        if (m1.kind !== 'main_beam' && !freedNodeKeys[mKey]) continue;
                        if (Math.abs((m1.widthMm || 0) - (m2.widthMm || 0)) > 0.5 || Math.abs((m1.depthMm || 0) - (m2.depthMm || 0)) > 0.5) continue;
                        if (Math.abs((Number(m1.beta) || 0) - (Number(m2.beta) || 0)) > 0.1) continue;

                        var o1Id = (m1.n1 === midId) ? m1.n2 : m1.n1;
                        var o2Id = (m2.n1 === midId) ? m2.n2 : m2.n1;
                        if (o1Id === o2Id) continue;
                        var nA = nodeRegistry.getById(o1Id);
                        var nB = nodeRegistry.getById(o2Id);
                        if (!nA || !nB) continue;

                        // Must be horizontal and collinear along X or Z passing straight through midNd
                        if (Math.abs(nA.y - midNd.y) > bmTol || Math.abs(nB.y - midNd.y) > bmTol) continue;
                        var colX = Math.abs(nA.z - midNd.z) <= bmTol && Math.abs(nB.z - midNd.z) <= bmTol &&
                                   ((nA.x < midNd.x - bmTol && nB.x > midNd.x + bmTol) || (nB.x < midNd.x - bmTol && nA.x > midNd.x + bmTol));
                        var colZ = Math.abs(nA.x - midNd.x) <= bmTol && Math.abs(nB.x - midNd.x) <= bmTol &&
                                   ((nA.z < midNd.z - bmTol && nB.z > midNd.z + bmTol) || (nB.z < midNd.z - bmTol && nA.z > midNd.z + bmTol));
                        if (!colX && !colZ) continue;

                        var firstN = colX ? (nA.x <= nB.x ? nA : nB) : (nA.z <= nB.z ? nA : nB);
                        var lastN = (firstN === nA) ? nB : nA;
                        var keepBmId = Math.min(m1.id, m2.id);
                        var mergedBm = Object.assign({}, m1, {
                            id: keepBmId,
                            n1: firstN.id,
                            n2: lastN.id,
                            geomKey: MemberGenerator.memberGeomKey(firstN, lastN, project.lengthUnit),
                            length: Geometry.round(Geometry.dist3D(firstN, lastN), 4),
                            source: freedNodeKeys[mKey]
                                ? ('Auto-merged after deleting intersecting beam (' + (m1.levelName || '') + ')')
                                : ('Auto-merged continuous main beam (' + (m1.levelName || '') + ')')
                        });
                        members = members.filter(function (x) { return x !== m1 && x !== m2; });
                        members.push(mergedBm);
                        healedBeamsCount++;
                        healedAny = true;
                        break;
                    }
                }
            }

            // Auto-heal / merge collinear vertical column segments whenever NO beam, NO slab plate corner,
            // NO support, and NO ortho-split marker touches the intermediate level node (e.g. partial Floor/Roof
            // covering only a few grids, or double-height void around an interior column).
            var mergedColsCount = 0;
            if (members.length >= 2) {
                var colTol = (project.lengthUnit === 'MILLIMETER') ? 5.0 : 0.005;
                var colToM = (project.lengthUnit === 'MILLIMETER') ? 0.001 : 1.0;
                var plateUsedNodesCol = Object.create(null);
                plates.forEach(function (pl) {
                    if (pl && Array.isArray(pl.nodes)) pl.nodes.forEach(function (nid) { plateUsedNodesCol[nid] = true; });
                });

                var healedCol = true;
                var colGuard = 0;
                while (healedCol && colGuard < 500) {
                    healedCol = false;
                    colGuard++;
                    var colMemsAtNode = Object.create(null);
                    for (var chi = 0; chi < members.length; chi++) {
                        var chm = members[chi];
                        if (!chm) continue;
                        if (!colMemsAtNode[chm.n1]) colMemsAtNode[chm.n1] = [];
                        if (!colMemsAtNode[chm.n2]) colMemsAtNode[chm.n2] = [];
                        colMemsAtNode[chm.n1].push(chm);
                        colMemsAtNode[chm.n2].push(chm);
                    }
                    var colNodeKeys = Object.keys(colMemsAtNode);
                    for (var cni = 0; cni < colNodeKeys.length; cni++) {
                        var cMidId = parseInt(colNodeKeys[cni], 10);
                        if (plateUsedNodesCol[cMidId]) continue; // Never drop a slab corner node
                        var cInc = colMemsAtNode[cMidId];
                        if (!cInc || cInc.length !== 2) continue; // Beam, cantilever, or other member connects here
                        var cMidNd = nodeRegistry.getById(cMidId);
                        if (!cMidNd || cMidNd.isSupport) continue;
                        var cmKey = Geometry.coordKey(cMidNd.x * colToM, cMidNd.y * colToM, cMidNd.z * colToM, 4);
                        if (orthoKeepKeys[cmKey]) continue;

                        var c1 = cInc[0], c2 = cInc[1];
                        if (!c1 || !c2 || c1 === c2) continue;
                        if (c1.kind !== 'column' || c2.kind !== 'column') continue;
                        if (c1.shape !== c2.shape) continue;
                        if (Math.abs((Number(c1.diaMm) || 0) - (Number(c2.diaMm) || 0)) > 0.5) continue;
                        if (Math.abs((Number(c1.dimXMm) || 0) - (Number(c2.dimXMm) || 0)) > 0.5) continue;
                        if (Math.abs((Number(c1.dimZMm) || 0) - (Number(c2.dimZMm) || 0)) > 0.5) continue;
                        if (Math.abs((Number(c1.beta) || 0) - (Number(c2.beta) || 0)) > 0.1) continue;

                        var co1Id = (c1.n1 === cMidId) ? c1.n2 : c1.n1;
                        var co2Id = (c2.n1 === cMidId) ? c2.n2 : c2.n1;
                        if (co1Id === co2Id) continue;
                        var cnA = nodeRegistry.getById(co1Id);
                        var cnB = nodeRegistry.getById(co2Id);
                        if (!cnA || !cnB) continue;

                        // Must be strictly vertical & collinear along Y passing straight through cMidNd
                        var colVert = Math.abs(cnA.x - cMidNd.x) <= colTol && Math.abs(cnB.x - cMidNd.x) <= colTol &&
                                      Math.abs(cnA.z - cMidNd.z) <= colTol && Math.abs(cnB.z - cMidNd.z) <= colTol &&
                                      ((cnA.y < cMidNd.y - colTol && cnB.y > cMidNd.y + colTol) ||
                                       (cnB.y < cMidNd.y - colTol && cnA.y > cMidNd.y + colTol));
                        if (!colVert) continue;

                        var cBotN = (cnA.y <= cnB.y) ? cnA : cnB;
                        var cTopN = (cBotN === cnA) ? cnB : cnA;
                        var cBotMem = (c1.n1 === cBotN.id || c1.n2 === cBotN.id) ? c1 : c2;
                        var cTopMem = (cBotMem === c1) ? c2 : c1;
                        var botLbl = String(cBotMem.levelName || '').split('->')[0].trim();
                        var topParts = String(cTopMem.levelName || '').split('->');
                        var topLbl = String(topParts[topParts.length - 1] || '').trim();
                        var mergedLvlName = (botLbl && topLbl) ? (botLbl + ' -> ' + topLbl) : (cBotMem.levelName || cTopMem.levelName || '');
                        var keepColId = Math.min(c1.id, c2.id);
                        var mergedCol = Object.assign({}, cBotMem, {
                            id: keepColId,
                            n1: cBotN.id,
                            n2: cTopN.id,
                            geomKey: MemberGenerator.memberGeomKey(cBotN, cTopN, project.lengthUnit),
                            length: Geometry.round(Geometry.dist3D(cBotN, cTopN), 4),
                            levelName: mergedLvlName,
                            source: 'Column at ' + (cBotMem.gridInfo || '') + ' (' + Geometry.fmtNum(cBotN.y, 3) + ' to ' + Geometry.fmtNum(cTopN.y, 3) + ')'
                        });
                        members = members.filter(function (x) { return x !== c1 && x !== c2; });
                        members.push(mergedCol);
                        mergedColsCount++;
                        healedCol = true;
                        break;
                    }
                }
            }

            // Clear dangling supports & orphan nodes (always run when exclusions exist or any column was auto-merged)
            var hasMemberExclusions = Boolean((opt.excludedMemberItems && opt.excludedMemberItems.length > 0) ||
                (opt.excludedPlateItems && opt.excludedPlateItems.length > 0) ||
                (opt.excludeColumns && opt.excludeColumns.trim()) ||
                (opt.excludeBeams && opt.excludeBeams.trim()) ||
                (opt.columnTopOverrides && opt.columnTopOverrides.length > 0) ||
                (opt.slabOpenings && opt.slabOpenings.length > 0));
            if (hasMemberExclusions || mergedColsCount > 0 || healedBeamsCount > 0) {
                var usedNodeIds = Object.create(null);
                var colNodeIds = Object.create(null);
                members.forEach(function (m) {
                    usedNodeIds[m.n1] = true;
                    usedNodeIds[m.n2] = true;
                    if (m.kind === 'column') {
                        colNodeIds[m.n1] = true;
                        colNodeIds[m.n2] = true;
                    }
                });
                plates.forEach(function (p) {
                    p.nodes.forEach(function (nid) { usedNodeIds[nid] = true; });
                });
                var keptNodes = [];
                var keptById = Object.create(null);
                var keptByKey = Object.create(null);
                nodeRegistry.nodes.forEach(function (n) {
                    if (!usedNodeIds[n.id]) return;
                    if (n.isSupport && !colNodeIds[n.id]) n.isSupport = false;
                    keptNodes.push(n);
                    keptById[n.id] = n;
                    if (n.key) keptByKey[n.key] = n;
                });
                nodeRegistry.nodes = keptNodes;
                nodeRegistry.byId = keptById;
                nodeRegistry.byKey = keptByKey;
            }

            properties = PropertyGenerator.build(project, members, plates);
        }

        var model = {
            grid: grid,
            levelPlans: levelPlans,
            nodes: nodeRegistry.nodes,
            nodeById: nodeRegistry.byId,
            members: members,
            plates: plates,
            plateStartId: plateStartId,
            nextMemberId: nextMemberId,
            supports: nodeRegistry.getSupportNodes(),
            properties: properties,
            memberReleases: { startIds: [], endIds: [], startDofs: [], endDofs: [], enabled: false, scope: opt.secBeamReleaseScope || 'outer_ends', splitSkippedCount: 0 },
            loadingsSummary: null,
            windSummary: null,
            seismicSummary: null,
            concreteDesignSummary: null
        };

        // Compute Member Releases:
        // 1) Secondary beams (when opt.releaseSecondaryBeams is enabled)
        // 2) Main beams with one node on a column and the other node resting on a beam (release the beam-supported end)
        var sDofs = (Array.isArray(opt.secBeamReleaseStart) && opt.secBeamReleaseStart.length ? opt.secBeamReleaseStart : ['MY', 'MZ']).filter(Boolean);
        var eDofs = (Array.isArray(opt.secBeamReleaseEnd) && opt.secBeamReleaseEnd.length ? opt.secBeamReleaseEnd : ['MY', 'MZ']).filter(Boolean);
        var scope = opt.secBeamReleaseScope || 'outer_ends';
        var startIds = [];
        var endIds = [];
        var startIdSet = Object.create(null);
        var endIdSet = Object.create(null);
        var splitSkipped = 0;

        function pushRelStart(id) { if (!startIdSet[id]) { startIdSet[id] = true; startIds.push(id); } }
        function pushRelEnd(id) { if (!endIdSet[id]) { endIdSet[id] = true; endIds.push(id); } }

        // Map nodeId -> collinear members & column/beam connectivity
        var secByNode = Object.create(null);
        var mainByNode = Object.create(null);
        var beamsByNode = Object.create(null);
        var colNodes = Object.create(null);
        var primarySupportNodes = Object.create(null);
        members.forEach(function (m) {
            if (m.kind === 'column') {
                colNodes[m.n1] = true;
                colNodes[m.n2] = true;
                primarySupportNodes[m.n1] = true;
                primarySupportNodes[m.n2] = true;
                return;
            }
            if (!beamsByNode[m.n1]) beamsByNode[m.n1] = [];
            if (!beamsByNode[m.n2]) beamsByNode[m.n2] = [];
            beamsByNode[m.n1].push(m);
            beamsByNode[m.n2].push(m);
            if (m.kind === 'secondary_beam') {
                if (!secByNode[m.n1]) secByNode[m.n1] = [];
                if (!secByNode[m.n2]) secByNode[m.n2] = [];
                secByNode[m.n1].push(m);
                secByNode[m.n2].push(m);
            } else {
                if (!mainByNode[m.n1]) mainByNode[m.n1] = [];
                if (!mainByNode[m.n2]) mainByNode[m.n2] = [];
                mainByNode[m.n1].push(m);
                mainByNode[m.n2].push(m);
                primarySupportNodes[m.n1] = true;
                primarySupportNodes[m.n2] = true;
            }
        });

        // True if another member in `adjMap` continues straight through `nodeId` along the same line (opposite side of `mem`)
        function hasCollinearInMap(adjMap, mem, nodeId, otherEndId) {
            var nAt = nodeRegistry.getById(nodeId);
            var nOpp = nodeRegistry.getById(otherEndId);
            if (!nAt || !nOpp) return false;
            var dx1 = nAt.x - nOpp.x, dy1 = nAt.y - nOpp.y, dz1 = nAt.z - nOpp.z;
            var len1 = Math.sqrt(dx1 * dx1 + dy1 * dy1 + dz1 * dz1);
            if (len1 < 1e-6) return false;

            var list = adjMap[nodeId] || [];
            for (var i = 0; i < list.length; i++) {
                var o = list[i];
                if (o.id === mem.id) continue;
                var oOtherId = (o.n1 === nodeId) ? o.n2 : o.n1;
                var nO = nodeRegistry.getById(oOtherId);
                if (!nO) continue;
                var dx2 = nO.x - nAt.x, dy2 = nO.y - nAt.y, dz2 = nO.z - nAt.z;
                var len2 = Math.sqrt(dx2 * dx2 + dy2 * dy2 + dz2 * dz2);
                if (len2 < 1e-6) continue;
                var cosAng = (dx1 * dx2 + dy1 * dy2 + dz1 * dz2) / (len1 * len2);
                if (cosAng > 0.99) return true;
            }
            return false;
        }
        function hasCollinearContinuation(mem, nodeId, otherEndId) {
            return hasCollinearInMap(secByNode, mem, nodeId, otherEndId);
        }
        function hasNonCollinearBeamAtNode(mem, nodeId, otherEndId) {
            var nAt = nodeRegistry.getById(nodeId);
            var nOpp = nodeRegistry.getById(otherEndId);
            if (!nAt || !nOpp) return false;
            var dx1 = nAt.x - nOpp.x, dy1 = nAt.y - nOpp.y, dz1 = nAt.z - nOpp.z;
            var len1 = Math.sqrt(dx1 * dx1 + dy1 * dy1 + dz1 * dz1);
            if (len1 < 1e-6) return false;
            var list = beamsByNode[nodeId] || [];
            for (var i = 0; i < list.length; i++) {
                var o = list[i];
                if (o.id === mem.id) continue;
                var oOtherId = (o.n1 === nodeId) ? o.n2 : o.n1;
                var nO = nodeRegistry.getById(oOtherId);
                if (!nO) continue;
                var dx2 = nO.x - nAt.x, dy2 = nO.y - nAt.y, dz2 = nO.z - nAt.z;
                var len2 = Math.sqrt(dx2 * dx2 + dy2 * dy2 + dz2 * dz2);
                if (len2 < 1e-6) continue;
                var cosAng = Math.abs((dx1 * dx2 + dy1 * dy2 + dz1 * dz2) / (len1 * len2));
                if (cosAng < 0.98) return true;
            }
            return false;
        }

        if (opt.releaseSecondaryBeams) {
            members.forEach(function (m) {
                if (m.kind !== 'secondary_beam') return;
                var relS = false, relE = false;
                if (scope === 'all_segments') {
                    relS = (sDofs.length > 0);
                    relE = (eDofs.length > 0);
                } else if (scope === 'each_bay_ends') {
                    var contS = !primarySupportNodes[m.n1] && hasCollinearContinuation(m, m.n1, m.n2);
                    var contE = !primarySupportNodes[m.n2] && hasCollinearContinuation(m, m.n2, m.n1);
                    if (contS || contE) splitSkipped++;
                    relS = (sDofs.length > 0 && !contS);
                    relE = (eDofs.length > 0 && !contE);
                } else {
                    var contLineS = hasCollinearContinuation(m, m.n1, m.n2);
                    var contLineE = hasCollinearContinuation(m, m.n2, m.n1);
                    if (contLineS || contLineE) splitSkipped++;
                    relS = (sDofs.length > 0 && !contLineS);
                    relE = (eDofs.length > 0 && !contLineE);
                }
                if (relS) pushRelStart(m.id);
                if (relE) pushRelEnd(m.id);
                m.releaseStart = relS ? sDofs.join(' ') : '';
                m.releaseEnd = relE ? eDofs.join(' ') : '';
            });
        }

        // Main beams with ONE node on a column and the OTHER node resting on a beam (not a mid-span split):
        // automatically release the beam-supported end!
        if (opt.releaseMainOnBeam !== false && (sDofs.length > 0 || eDofs.length > 0)) {
            members.forEach(function (m) {
                if (m.kind !== 'main_beam') return;
                var n1Col = Boolean(colNodes[m.n1]);
                var n2Col = Boolean(colNodes[m.n2]);
                if (n1Col === n2Col) return;
                if (n1Col && !n2Col) {
                    if (hasNonCollinearBeamAtNode(m, m.n2, m.n1) && !hasCollinearInMap(mainByNode, m, m.n2, m.n1)) {
                        if (eDofs.length > 0) {
                            pushRelEnd(m.id);
                            m.releaseEnd = eDofs.join(' ');
                        }
                    }
                } else if (n2Col && !n1Col) {
                    if (hasNonCollinearBeamAtNode(m, m.n1, m.n2) && !hasCollinearInMap(mainByNode, m, m.n1, m.n2)) {
                        if (sDofs.length > 0) {
                            pushRelStart(m.id);
                            m.releaseStart = sDofs.join(' ');
                        }
                    }
                }
            });
        }

        if (startIds.length > 0 || endIds.length > 0 || opt.releaseSecondaryBeams) {
            startIds.sort(function (a, b) { return a - b; });
            endIds.sort(function (a, b) { return a - b; });
            model.memberReleases = {
                enabled: (startIds.length > 0 || endIds.length > 0),
                scope: scope,
                startIds: startIds,
                endIds: endIds,
                startDofs: sDofs,
                endDofs: eDofs,
                splitSkippedCount: splitSkipped
            };
        }

        var modelVal = Validation.validateModel(project, model);
        var validation = Validation.combine(inputVal, modelVal);

        var stdData = StaadGenerator.generateStdText(project, model, validation);

        return {
            grid: grid,
            model: model,
            validation: validation,
            stdText: stdData.text,
            sectionLines: stdData.sectionLines,
            lineCount: stdData.lineCount,
            canExportFinal: validation.errors.length === 0
        };
    };

    StaadGenerator.buildGroups = function (project, model) {
        var usedNames = Object.create(null);
        function makeGroupName(base) {
            var cleaned = '_' + String(base || 'GROUP').toUpperCase().replace(/^_+/, '').replace(/[^A-Z0-9_]/g, '_').replace(/_+/g, '_');
            cleaned = cleaned.replace(/_+$/, '');
            if (cleaned.length < 2) cleaned = '_GROUP';
            var cand = cleaned.slice(0, 24);
            var n = 2;
            while (usedNames[cand]) {
                var suf = '_' + n;
                cand = cleaned.slice(0, 24 - suf.length) + suf;
                n++;
            }
            usedNames[cand] = true;
            return cand;
        }

        var levels = (project && Array.isArray(project.levels) ? project.levels : []).slice();
        var levelById = Object.create(null);
        levels.forEach(function (l) { if (l && l.id) levelById[l.id] = l; });

        var catOrder = { plinth: 1, tie_below: 2, tie_above: 3, tie: 4, floor: 5, roof: 6 };
        var byElevAsc = function (a, b) {
            var ea = Number(a.elevation), eb = Number(b.elevation);
            if (!isFinite(ea)) ea = 0;
            if (!isFinite(eb)) eb = 0;
            return ea - eb;
        };

        var members = (model && model.members) || [];
        var plates = (model && model.plates) || [];
        var nodeById = (model && model.nodeById) || {};
        var gTol = (project && project.lengthUnit === 'MILLIMETER') ? 5.0 : 0.005;

        function matchMainLevelByElev(yVal, slabOnly) {
            if (!isFinite(yVal)) return null;
            for (var li = 0; li < levels.length; li++) {
                var lv = levels[li];
                if (!lv || !lv.enabled || lv.elevation === null || lv.elevation === '' || !isFinite(Number(lv.elevation))) continue;
                var cat = lv.category || '';
                if (slabOnly) {
                    if (cat !== 'floor' && cat !== 'roof') continue;
                } else {
                    if (cat !== 'floor' && cat !== 'roof' && cat !== 'plinth' && cat !== 'tie_below' && cat !== 'tie_above' && cat !== 'tie') continue;
                }
                if (Math.abs(Number(lv.elevation) - yVal) <= gTol) return lv;
            }
            return null;
        }

        // Bucket members
        var colIds = [];
        var memByLevelId = Object.create(null);
        var raisedFloorMemIds = [];
        var extraMemIds = [];

        members.forEach(function (m) {
            if (m.kind === 'column') {
                colIds.push(m.id);
            } else if (m.levelId && levelById[m.levelId]) {
                if (!memByLevelId[m.levelId]) memByLevelId[m.levelId] = [];
                memByLevelId[m.levelId].push(m.id);
            } else if (m.levelId === 'raised_zone') {
                var nA = nodeById[m.n1], nB = nodeById[m.n2];
                var mY = (nA && nB) ? ((nA.y + nB.y) * 0.5) : NaN;
                var matchedLv = matchMainLevelByElev(mY, false);
                if (matchedLv) {
                    if (!memByLevelId[matchedLv.id]) memByLevelId[matchedLv.id] = [];
                    memByLevelId[matchedLv.id].push(m.id);
                } else {
                    raisedFloorMemIds.push(m.id);
                }
            } else {
                extraMemIds.push(m.id);
            }
        });

        var memberGroups = [];
        if (colIds.length > 0) {
            memberGroups.push({ name: makeGroupName('COLUMN'), ids: colIds, label: 'All Columns' });
        }

        // Count active levels per category that actually have members
        var activeBeamLevels = Object.keys(memByLevelId)
            .map(function (id) { return levelById[id]; })
            .filter(Boolean)
            .sort(function (a, b) {
                var oa = catOrder[a.category] || 9, ob = catOrder[b.category] || 9;
                if (oa !== ob) return oa - ob;
                return byElevAsc(a, b);
            });

        var memCatCounts = Object.create(null);
        activeBeamLevels.forEach(function (lv) {
            var c = lv.category || 'floor';
            memCatCounts[c] = (memCatCounts[c] || 0) + 1;
        });
        var memCatIdx = Object.create(null);

        activeBeamLevels.forEach(function (lv) {
            var c = lv.category || 'floor';
            memCatIdx[c] = (memCatIdx[c] || 0) + 1;
            var total = memCatCounts[c];
            var idx = memCatIdx[c];
            var base = 'BEAMS';
            if (c === 'plinth') base = total > 1 ? ('PLINTHBEAMS_' + idx) : 'PLINTHBEAMS';
            else if (c === 'tie_below') base = total > 1 ? ('TIEBEAMS_BG_' + idx) : 'TIEBEAMS_BG';
            else if (c === 'tie_above') base = total > 1 ? ('TIEBEAMS_AG_' + idx) : 'TIEBEAMS_AG';
            else if (c === 'tie') base = total > 1 ? ('TIEBEAMS_' + idx) : 'TIEBEAMS';
            else if (c === 'floor') base = total > 1 ? ('FLOORBEAMS_' + idx) : 'FLOORBEAMS';
            else if (c === 'roof') base = total > 1 ? ('ROOFBEAMS_' + idx) : 'ROOFBEAMS';
            else base = total > 1 ? ('BEAMS_' + idx) : 'BEAMS';
            memberGroups.push({ name: makeGroupName(base), ids: memByLevelId[lv.id], label: lv.name });
        });

        if (raisedFloorMemIds.length > 0) {
            memberGroups.push({ name: makeGroupName('RAISED_FLOORS'), ids: raisedFloorMemIds, label: 'Raised Floors (separate from main floors/roof)' });
        }

        if (extraMemIds.length > 0) {
            memberGroups.push({ name: makeGroupName('ADDITIONALBEAMS'), ids: extraMemIds, label: 'Additional / Custom Beams' });
        }

        // Bucket slab plates (ELEMENT groups)
        var plateByLevelId = Object.create(null);
        var raisedFloorPlateIds = [];
        var customPlateIds = [];

        plates.forEach(function (pl) {
            if (pl.levelId && levelById[pl.levelId]) {
                if (!plateByLevelId[pl.levelId]) plateByLevelId[pl.levelId] = [];
                plateByLevelId[pl.levelId].push(pl.id);
            } else if (pl.levelId === 'raised_zone') {
                var pYs = (pl.nodes || []).map(function (nid) { return nodeById[nid] ? nodeById[nid].y : NaN; }).filter(isFinite);
                var pY = pYs.length ? (pYs.reduce(function (s, v) { return s + v; }, 0) / pYs.length) : NaN;
                var matchedPlLv = matchMainLevelByElev(pY, true);
                if (matchedPlLv) {
                    if (!plateByLevelId[matchedPlLv.id]) plateByLevelId[matchedPlLv.id] = [];
                    plateByLevelId[matchedPlLv.id].push(pl.id);
                } else {
                    raisedFloorPlateIds.push(pl.id);
                }
            } else {
                customPlateIds.push(pl.id);
            }
        });

        var elementGroups = [];
        var activeSlabLevels = Object.keys(plateByLevelId)
            .map(function (id) { return levelById[id]; })
            .filter(Boolean)
            .sort(function (a, b) {
                var oa = catOrder[a.category] || 9, ob = catOrder[b.category] || 9;
                if (oa !== ob) return oa - ob;
                return byElevAsc(a, b);
            });

        var plateCatCounts = Object.create(null);
        activeSlabLevels.forEach(function (lv) {
            var c = lv.category || 'floor';
            plateCatCounts[c] = (plateCatCounts[c] || 0) + 1;
        });
        var plateCatIdx = Object.create(null);

        activeSlabLevels.forEach(function (lv) {
            var c = lv.category || 'floor';
            plateCatIdx[c] = (plateCatIdx[c] || 0) + 1;
            var total = plateCatCounts[c];
            var idx = plateCatIdx[c];
            var base = 'SLAB';
            if (c === 'floor') base = total > 1 ? ('FLOORSLAB_' + idx) : 'FLOORSLAB';
            else if (c === 'roof') base = total > 1 ? ('ROOFSLAB_' + idx) : 'ROOFSLAB';
            else base = total > 1 ? ('SLAB_' + idx) : 'SLAB';
            elementGroups.push({ name: makeGroupName(base), ids: plateByLevelId[lv.id], label: lv.name + ' Slab' });
        });

        if (raisedFloorPlateIds.length > 0) {
            elementGroups.push({ name: makeGroupName('RAISED_SLABS'), ids: raisedFloorPlateIds, label: 'Raised Floor Slabs' });
        }

        if (customPlateIds.length > 0) {
            elementGroups.push({ name: makeGroupName('CUSTOMSLAB'), ids: customPlateIds, label: 'Custom 4-Node Slabs' });
        }

        // FLOOR groups (beam members on each active floor/roof slab level) — used by Seismic LOAD R1 FLOAD
        var floorGroups = [];
        var floorGroupIdx = 0;
        var activeFloorRefLevels = activeBeamLevels.filter(function (lv) {
            return lv && lv.category !== 'plinth' && lv.category !== 'tie_below' && lv.category !== 'tie_above' &&
                (lv.hasSlab || lv.category === 'floor' || lv.category === 'roof');
        });
        activeFloorRefLevels.forEach(function (lv) {
            var bIds = memByLevelId[lv.id] || [];
            if (bIds.length === 0) return;
            floorGroupIdx++;
            var base = (lv.category === 'roof') ? 'ROOF_FLOOR' : ('FLOOR_L' + floorGroupIdx);
            floorGroups.push({ name: makeGroupName(base), ids: bIds.slice(), label: lv.name });
        });

        return { memberGroups: memberGroups, elementGroups: elementGroups, floorGroups: floorGroups };
    };

    StaadGenerator.generateStdText = function (project, model, validation) {
        var lines = [];
        var sectionLines = {};
        var opt = project.options || {};
        var mat = project.materials || {};
        var unit = project.lengthUnit || 'METER';
        var forceUnit = project.forceUnit || 'KN';

        function mark(key) {
            sectionLines[key] = lines.length; // 0-indexed
        }

        lines.push('STAAD SPACE');
        if (opt.includeJobInfo) {
            lines.push('START JOB INFORMATION');
            var jobName = (project.projectName || 'UNTITLED PROJECT').replace(/\r?\n/g, ' ').slice(0, 68);
            var bldgName = (project.buildingName || 'RCC BUILDING').replace(/\r?\n/g, ' ').slice(0, 68);
            lines.push('ENGINEER DATE ' + new Date().toISOString().slice(0, 10));
            lines.push('JOB NAME ' + jobName);
            lines.push('JOB COMMENT ' + bldgName + (project.unitNumber ? ' (' + project.unitNumber + ')' : ''));
            lines.push('END JOB INFORMATION');
        }

        lines.push('* ------------------------------------------------------------------');
        lines.push('* Generated by RCC2STD (Standalone Offline App)');
        lines.push('* Project: ' + (project.projectName || 'Not Specified'));
        lines.push('* Building: ' + (project.buildingName || 'Not Specified'));
        if (project.description) {
            lines.push('* Notes: ' + project.description.replace(/\r?\n/g, ' ').slice(0, 68));
        }
        lines.push('* Coordinate System: X=Length, Y=Elevation (Up), Z=Width');
        if (validation.errors.length > 0) {
            lines.push('* [WARNING] MODEL HAS ' + validation.errors.length + ' VALIDATION ERROR(S) - DO NOT ANALYSE');
            validation.errors.slice(0, 5).forEach(function (e) {
                lines.push('*   ERR: ' + e.title.slice(0, 68));
            });
        }
        lines.push('* ------------------------------------------------------------------');
        lines.push('INPUT WIDTH 79');
        lines.push(staadUnitLine(unit, forceUnit));

        // 1. JOINT COORDINATES
        mark('JOINTS');
        lines.push('JOINT COORDINATES');
        var nodes = model.nodes || [];
        var jointRow = '';
        for (var i = 0; i < nodes.length; i++) {
            var n = nodes[i];
            var entry = n.id + ' ' + Geometry.fmtCoord(n.x, unit) + ' ' + Geometry.fmtCoord(n.y, unit) + ' ' + Geometry.fmtCoord(n.z, unit) + ';';
            if (jointRow.length + entry.length + 1 > 75 && jointRow.length > 0) {
                lines.push(jointRow);
                jointRow = entry;
            } else {
                jointRow = jointRow ? (jointRow + ' ' + entry) : entry;
            }
        }
        if (jointRow) lines.push(jointRow);

        // 2. MEMBER INCIDENCES
        if (model.members && model.members.length > 0) {
            mark('MEMBERS');
            lines.push('MEMBER INCIDENCES');
            var memRow = '';
            for (var m = 0; m < model.members.length; m++) {
                var mem = model.members[m];
                var mEntry = mem.id + ' ' + mem.n1 + ' ' + mem.n2 + ';';
                if (memRow.length + mEntry.length + 1 > 75 && memRow.length > 0) {
                    lines.push(memRow);
                    memRow = mEntry;
                } else {
                    memRow = memRow ? (memRow + ' ' + mEntry) : mEntry;
                }
            }
            if (memRow) lines.push(memRow);
        }

        // 3. ELEMENT INCIDENCES SHELL (if slabs enabled)
        if (model.plates && model.plates.length > 0) {
            mark('PLATES');
            lines.push('ELEMENT INCIDENCES SHELL');
            var plRow = '';
            for (var p = 0; p < model.plates.length; p++) {
                var pl = model.plates[p];
                var pEntry = pl.id + ' ' + pl.nodes[0] + ' ' + pl.nodes[1] + ' ' + pl.nodes[2] + ' ' + pl.nodes[3] + ';';
                if (plRow.length + pEntry.length + 1 > 75 && plRow.length > 0) {
                    lines.push(plRow);
                    plRow = pEntry;
                } else {
                    plRow = plRow ? (plRow + ' ' + pEntry) : pEntry;
                }
            }
            if (plRow) lines.push(plRow);
        }

        // 3b. START GROUP DEFINITION (Separate groups for Columns, Plinth, Tie, Floor, Roof Beams & Slabs per level; FLOOR groups when Seismic enabled)
        var seismicEnabled = Boolean(project.loadings && project.loadings.seismic && project.loadings.seismic.calc && project.loadings.seismic.calc.enabled);
        var emitStandardGroups = (opt.generateGroups !== false);
        if ((emitStandardGroups || seismicEnabled) && ((model.members && model.members.length > 0) || (model.plates && model.plates.length > 0))) {
            var grpData = StaadGenerator.buildGroups(project, model);
            model.groups = grpData;
            var hasMemberGrp = emitStandardGroups && grpData.memberGroups.length > 0;
            var hasElemGrp = emitStandardGroups && grpData.elementGroups.length > 0;
            var hasFloorGrp = seismicEnabled && grpData.floorGroups && grpData.floorGroups.length > 0;
            if (hasMemberGrp || hasElemGrp || hasFloorGrp) {
                mark('GROUPS');
                lines.push('START GROUP DEFINITION');
                var emitGroupEntry = function (gName, ids) {
                    var toks = PropertyGenerator.compressRanges(ids);
                    var maxLen = 75;
                    var cur = gName;
                    for (var gi = 0; gi < toks.length; gi++) {
                        var t = toks[gi];
                        var needed = cur.length + 1 + t.length + (gi === toks.length - 1 ? 0 : 2);
                        if (needed > maxLen && cur !== gName) {
                            lines.push(cur + ' -');
                            cur = t;
                        } else {
                            cur += ' ' + t;
                        }
                    }
                    if (cur) lines.push(cur);
                };
                if (hasMemberGrp) {
                    lines.push('MEMBER');
                    grpData.memberGroups.forEach(function (g) { emitGroupEntry(g.name, g.ids); });
                }
                if (hasElemGrp) {
                    lines.push('ELEMENT');
                    grpData.elementGroups.forEach(function (g) { emitGroupEntry(g.name, g.ids); });
                }
                if (hasFloorGrp) {
                    lines.push('FLOOR');
                    grpData.floorGroups.forEach(function (g) { emitGroupEntry(g.name, g.ids); });
                }
                lines.push('END GROUP DEFINITION');
            }
        }

        // 4. DEFINE MATERIAL
        var matName = (mat.name || '').trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_');
        var hasCompleteMat = Boolean(matName && Number(mat.e) > 0 && mat.poisson !== null && mat.poisson !== '' && Number(mat.density) > 0);
        var useSlabZeroMat = Boolean(hasCompleteMat && mat.assignZeroDensityToSlabs !== false);
        var slabMatName = ((mat.slabMatName || '').trim() || (matName + '_ZERO')).toUpperCase().replace(/[^A-Z0-9_]/g, '_');
        var slabZeroDens = (mat.slabMatDensity !== null && mat.slabMatDensity !== '' && isFinite(Number(mat.slabMatDensity)) && Number(mat.slabMatDensity) > 0)
            ? Number(mat.slabMatDensity)
            : Number(Geometry.convertDensity(0.001, 'KN', 'METER', forceUnit, unit).toPrecision(6));
        mark('MATERIAL');
        if (hasCompleteMat) {
            var matType = /^STEEL/i.test(matName) ? 'STEEL'
                : (/^ALUM/i.test(matName) ? 'ALUMINUM'
                    : (/^TIMB/i.test(matName) ? 'TIMBER' : 'CONCRETE'));
            var gVal = Number(mat.e) / (2 * (1 + Number(mat.poisson)));
            lines.push('DEFINE MATERIAL START');
            lines.push('ISOTROPIC ' + matName);
            lines.push('E ' + fmtSciOrNum(mat.e));
            lines.push('POISSON ' + Geometry.fmtNum(mat.poisson, 4));
            lines.push('DENSITY ' + fmtSciOrNum(mat.density));
            if (mat.alpha !== null && mat.alpha !== '' && isFinite(Number(mat.alpha)) && Number(mat.alpha) > 0) {
                lines.push('ALPHA ' + fmtSciOrNum(mat.alpha));
            }
            if (mat.damping !== null && mat.damping !== '' && isFinite(Number(mat.damping)) && Number(mat.damping) > 0) {
                lines.push('DAMP ' + Geometry.fmtNum(mat.damping, 4));
            }
            if (isFinite(gVal) && gVal > 0) {
                lines.push('G ' + fmtSciOrNum(gVal));
            }
            lines.push('TYPE ' + matType);
            if (useSlabZeroMat) {
                lines.push('ISOTROPIC ' + slabMatName);
                lines.push('E ' + fmtSciOrNum(mat.e));
                lines.push('POISSON ' + Geometry.fmtNum(mat.poisson, 4));
                lines.push('DENSITY ' + fmtSciOrNum(slabZeroDens));
                if (mat.alpha !== null && mat.alpha !== '' && isFinite(Number(mat.alpha)) && Number(mat.alpha) > 0) {
                    lines.push('ALPHA ' + fmtSciOrNum(mat.alpha));
                }
                if (mat.damping !== null && mat.damping !== '' && isFinite(Number(mat.damping)) && Number(mat.damping) > 0) {
                    lines.push('DAMP ' + Geometry.fmtNum(mat.damping, 4));
                }
                if (isFinite(gVal) && gVal > 0) {
                    lines.push('G ' + fmtSciOrNum(gVal));
                }
                lines.push('TYPE ' + matType);
            }
            lines.push('END DEFINE MATERIAL');
        } else {
            lines.push('* [MISSING] MATERIAL CONSTANTS NOT CONFIRMED - DEFINE MATERIAL OMITTED');
        }

        // 5. MEMBER PROPERTY
        if (model.properties && model.properties.memberGroups.length > 0) {
            mark('PROPERTIES');
            lines.push('MEMBER PROPERTY');
            var kindLabels = {
                column: 'Column',
                main_beam: 'Main Beam',
                secondary_beam: 'Secondary Beam',
                additional_beam: 'Additional Beam'
            };
            model.properties.memberGroups.forEach(function (grp) {
                var label = kindLabels[grp.kind] || grp.kind;
                var desc = grp.isCircular
                    ? (label + ' Circular (Dia=' + grp.diaMm + ' mm: YD=Diameter)')
                    : (grp.kind === 'column'
                        ? (label + ' (' + grp.ydMm + 'x' + grp.zdMm + ' mm: YD=DimX, ZD=DimZ)')
                        : (label + ' (W=' + grp.zdMm + ' x D=' + grp.ydMm + ' mm: YD=Depth, ZD=Width)'));
                lines.push('* ' + desc);
                var tokens = PropertyGenerator.compressRanges(grp.memberIds);
                var suffix = grp.isCircular
                    ? ('PRIS YD ' + Geometry.fmtCoord(grp.yd, unit))
                    : ('PRIS YD ' + Geometry.fmtCoord(grp.yd, unit) + ' ZD ' + Geometry.fmtCoord(grp.zd, unit));
                var wrapped = PropertyGenerator.wrapStaadList('', tokens, suffix, 72);
                wrapped.forEach(function (wl) { lines.push(wl); });
            });
        }

        // 6. ELEMENT PROPERTY
        if (model.properties && model.properties.plateGroups.length > 0) {
            lines.push('ELEMENT PROPERTY');
            model.properties.plateGroups.forEach(function (pg) {
                lines.push('* Slab Plate Thickness = ' + pg.thicknessMm + ' mm');
                var tokens = PropertyGenerator.compressRanges(pg.plateIds);
                var suffix = 'THICKNESS ' + Geometry.fmtCoord(pg.thicknessModel, unit);
                PropertyGenerator.wrapStaadList('', tokens, suffix, 72).forEach(function (wl) { lines.push(wl); });
            });
        }

        // 7. CONSTANTS (Material & Beta angles)
        var hasBeta = model.properties && model.properties.betaGroups.length > 0;
        if (hasCompleteMat || hasBeta) {
            mark('CONSTANTS');
            lines.push('CONSTANTS');
            if (hasCompleteMat) {
                if (useSlabZeroMat && model.plates && model.plates.length > 0) {
                    // Per Bentley TR.26.2: MATERIAL <name> accepts ONLY ALL or MEMB <member/element-list> (NOT PLATE keyword!)
                    var allMemIds = (model.members || []).map(function (m) { return m.id; });
                    var allPlateIds = model.plates.map(function (pl) { return pl.id; });
                    if (allMemIds.length > 0) {
                        var mMatTokens = PropertyGenerator.compressRanges(allMemIds);
                        PropertyGenerator.wrapStaadList('MATERIAL ' + matName + ' MEMB', mMatTokens, '', 72)
                            .forEach(function (wl) { lines.push(wl); });
                    }
                    var pMatTokens = PropertyGenerator.compressRanges(allPlateIds);
                    PropertyGenerator.wrapStaadList('MATERIAL ' + slabMatName + ' MEMB', pMatTokens, '', 72)
                        .forEach(function (wl) { lines.push(wl); });
                } else {
                    lines.push('MATERIAL ' + matName + ' ALL');
                }
            }
            if (hasBeta) {
                model.properties.betaGroups.forEach(function (bg) {
                    var tokens = PropertyGenerator.compressRanges(bg.memberIds);
                    PropertyGenerator.wrapStaadList('BETA ' + Geometry.fmtNum(bg.beta, 2) + ' MEMB', tokens, '', 72)
                        .forEach(function (wl) { lines.push(wl); });
                });
            }
        }

        // 8. SUPPORTS
        mark('SUPPORTS');
        if (opt.genSupports && model.supports && model.supports.length > 0) {
            if (opt.supportType) {
                lines.push('SUPPORTS');
                var sIds = model.supports.map(function (s) { return s.id; });
                var sTokens = PropertyGenerator.compressRanges(sIds);
                var sSuffix = opt.supportType;
                if (opt.supportType === 'CUSTOM') {
                    var rels = (opt.supportReleases || []).filter(Boolean);
                    sSuffix = rels.length > 0 ? ('FIXED BUT ' + rels.join(' ')) : 'FIXED';
                }
                PropertyGenerator.wrapStaadList('', sTokens, sSuffix, 72).forEach(function (wl) { lines.push(wl); });
            } else {
                lines.push('* [MISSING] SUPPORT CONDITION NOT CONFIRMED - SUPPORTS OMITTED');
            }
        } else if (opt.genSupports) {
            lines.push('* [WARNING] NO SUPPORT NODES IDENTIFIED');
        }

        // 8b. MEMBER RELEASE (Secondary Beam Start / End Releases — exact STAAD.Pro syntax)
        if (model.memberReleases && model.memberReleases.enabled) {
            var mr = model.memberReleases;
            var hasStart = (mr.startIds.length > 0 && mr.startDofs.length > 0);
            var hasEnd = (mr.endIds.length > 0 && mr.endDofs.length > 0);
            if (hasStart || hasEnd) {
                mark('MEMBER RELEASE');
                lines.push('MEMBER RELEASE');
                var emitReleaseCommand = function (ids, suffix) {
                    var toks = PropertyGenerator.compressRanges(ids);
                    var maxLen = 75;
                    var cur = '';
                    for (var ri = 0; ri < toks.length; ri++) {
                        var t = toks[ri];
                        var isLast = (ri === toks.length - 1);
                        var needed = (cur ? (cur.length + 1) : 0) + t.length + (isLast ? (suffix.length + 1) : 2);
                        if (needed > maxLen && cur) {
                            lines.push(cur + ' -');
                            cur = t;
                        } else {
                            cur = cur ? (cur + ' ' + t) : t;
                        }
                    }
                    if (cur) {
                        if (cur.length + 1 + suffix.length > maxLen + 4) {
                            lines.push(cur + ' -');
                            lines.push(suffix);
                        } else {
                            lines.push(cur + ' ' + suffix);
                        }
                    }
                };
                if (hasStart) emitReleaseCommand(mr.startIds, 'START ' + mr.startDofs.join(' '));
                if (hasEnd) emitReleaseCommand(mr.endIds, 'END ' + mr.endDofs.join(' '));
            }
        }

        // 8c. MEMBER OFFSET (Beams flushed to Inner / Outer Face of Columns — exact STAAD.Pro GLOBAL syntax)
        var offMems = (model.members || []).filter(function (mm) {
            if (!mm || (!mm.offsetStartM && !mm.offsetEndM)) return false;
            var s = mm.offsetStartM || { x: 0, y: 0, z: 0 };
            var e = mm.offsetEndM || { x: 0, y: 0, z: 0 };
            return Math.abs(s.x) > 1e-5 || Math.abs(s.y) > 1e-5 || Math.abs(s.z) > 1e-5 ||
                   Math.abs(e.x) > 1e-5 || Math.abs(e.y) > 1e-5 || Math.abs(e.z) > 1e-5;
        });
        if (offMems.length > 0) {
            var offMToU = (project.lengthUnit === 'MILLIMETER') ? 1000.0 : 1.0;
            var offDec = (project.lengthUnit === 'MILLIMETER') ? 1 : 4;
            mark('MEMBER OFFSET');
            lines.push('MEMBER OFFSET');
            var fmtOff = function (v) { return Geometry.fmtNum(v * offMToU, offDec); };
            var startGroups = Object.create(null);
            var endGroups = Object.create(null);
            offMems.forEach(function (mm) {
                var s = mm.offsetStartM || { x: 0, y: 0, z: 0 };
                var e = mm.offsetEndM || { x: 0, y: 0, z: 0 };
                if (Math.abs(s.x) > 1e-5 || Math.abs(s.y) > 1e-5 || Math.abs(s.z) > 1e-5) {
                    var sk = fmtOff(s.x) + ' ' + fmtOff(s.y) + ' ' + fmtOff(s.z);
                    if (!startGroups[sk]) startGroups[sk] = [];
                    startGroups[sk].push(mm.id);
                }
                if (Math.abs(e.x) > 1e-5 || Math.abs(e.y) > 1e-5 || Math.abs(e.z) > 1e-5) {
                    var ek = fmtOff(e.x) + ' ' + fmtOff(e.y) + ' ' + fmtOff(e.z);
                    if (!endGroups[ek]) endGroups[ek] = [];
                    endGroups[ek].push(mm.id);
                }
            });
            Object.keys(startGroups).forEach(function (vec) {
                var sToks = PropertyGenerator.compressRanges(startGroups[vec]);
                var sCur = '';
                var sSuf = ' START GLOBAL ' + vec;
                for (var si = 0; si < sToks.length; si++) {
                    var st = sToks[si];
                    var lastS = (si === sToks.length - 1);
                    var needS = (sCur ? sCur.length + 1 : 0) + st.length + (lastS ? sSuf.length : 2);
                    if (needS > 75 && sCur) { lines.push(sCur + ' -'); sCur = st; }
                    else { sCur = sCur ? (sCur + ' ' + st) : st; }
                }
                if (sCur) lines.push(sCur + sSuf);
            });
            Object.keys(endGroups).forEach(function (vec) {
                var eToks = PropertyGenerator.compressRanges(endGroups[vec]);
                var eCur = '';
                var eSuf = ' END GLOBAL ' + vec;
                for (var ei = 0; ei < eToks.length; ei++) {
                    var et = eToks[ei];
                    var lastE = (ei === eToks.length - 1);
                    var needE = (eCur ? eCur.length + 1 : 0) + et.length + (lastE ? eSuf.length : 2);
                    if (needE > 75 && eCur) { lines.push(eCur + ' -'); eCur = et; }
                    else { eCur = eCur ? (eCur + ' ' + et) : et; }
                }
                if (eCur) lines.push(eCur + eSuf);
            });
        }

        // 9. LOAD CASES — Koradi Exact Order:
        //    CUT OFF MODE SHAPE + DEFINE REFERENCE LOADS (LOAD R1) ->
        //    LOAD 1 (DL), LOAD 2 (LL) -> LOAD 3-10 (Wind IS 875:2015) ->
        //    LOAD 11-13 (Seismic IS 1893:2016) -> LOAD COMB -> PERFORM ANALYSIS PRINT STATICS CHECK -> FINISH
        var loadRes = null;
        if (typeof LoadingGenerator !== 'undefined' && LoadingGenerator.generateCommands) {
            loadRes = LoadingGenerator.generateCommands(project, model);
            model.loadingsSummary = loadRes && loadRes.summary ? loadRes.summary : null;
        }
        var windRes = (typeof WindLoadGenerator !== 'undefined' && WindLoadGenerator.compute)
            ? WindLoadGenerator.compute(project, model)
            : null;
        model.windSummary = windRes;
        var seisResPre = (typeof SeismicLoadGenerator !== 'undefined' && SeismicLoadGenerator.generate)
            ? SeismicLoadGenerator.generate(project, model, loadRes, windRes, null)
            : null;
        var tempRes = (typeof TemperatureLoadGenerator !== 'undefined' && TemperatureLoadGenerator.generate)
            ? TemperatureLoadGenerator.generate(project, model, windRes, seisResPre ? seisResPre.cases : [])
            : null;
        model.temperatureSummary = tempRes;
        var seisRes = (tempRes && tempRes.enabled && typeof SeismicLoadGenerator !== 'undefined' && SeismicLoadGenerator.generate)
            ? SeismicLoadGenerator.generate(project, model, loadRes, windRes, tempRes)
            : seisResPre;
        model.seismicSummary = seisRes;

        if (seisRes && Array.isArray(seisRes.refLines) && seisRes.refLines.length > 0) {
            mark('REF MASS');
            seisRes.refLines.forEach(function (rl) { lines.push(rl); });
        }
        if (loadRes && Array.isArray(loadRes.lines) && loadRes.lines.length > 0) {
            mark('LOAD 1');
            loadRes.lines.forEach(function (ll) { lines.push(ll); });
        }
        if (windRes && windRes.enabled && Array.isArray(windRes.lines) && windRes.lines.length > 0) {
            mark('WIND');
            windRes.lines.forEach(function (wl) { lines.push(wl); });
        }
        if (seisRes && Array.isArray(seisRes.specLines) && seisRes.specLines.length > 0) {
            mark('SEISMIC');
            seisRes.specLines.forEach(function (sl) { lines.push(sl); });
        }
        if (tempRes && tempRes.enabled && Array.isArray(tempRes.lines) && tempRes.lines.length > 0) {
            mark('TEMP');
            tempRes.lines.forEach(function (tl) { lines.push(tl); });
        }
        if (seisRes && Array.isArray(seisRes.combLines) && seisRes.combLines.length > 0) {
            mark('LOAD COMB');
            seisRes.combLines.forEach(function (cl) { lines.push(cl); });
        }
        var designRes = (typeof ConcreteDesignGenerator !== 'undefined' && ConcreteDesignGenerator.generate)
            ? ConcreteDesignGenerator.generate(project, model, seisRes)
            : null;
        model.concreteDesignSummary = designRes;

        if ((seisRes && seisRes.performAnalysis) || (designRes && designRes.enabled)) {
            mark('ANALYSIS');
            lines.push('PERFORM ANALYSIS PRINT STATICS CHECK');
            lines.push('PRINT SUPPORT REACTIONS');
        }
        if (designRes && designRes.enabled && Array.isArray(designRes.lines) && designRes.lines.length > 0) {
            mark('DESIGN');
            designRes.lines.forEach(function (dl) { lines.push(dl); });
        }

        lines.push('FINISH');

        return {
            text: lines.join('\r\n'),
            lines: lines,
            sectionLines: sectionLines,
            lineCount: lines.length
        };
    };

    function escapeHtml(s) {
        return String(s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
    }

    // Syntax highlighter for STAAD Command Preview
    StaadGenerator.highlightLine = function (line) {
        var trimmed = line.trim();
        if (trimmed.indexOf('*') === 0) {
            var isErr = /\[MISSING\]|\[WARNING\]|\bERR:/.test(trimmed);
            return '<span class="' + (isErr ? 'tok-err' : 'tok-comment') + '">' + escapeHtml(line) + '</span>';
        }
        var html = escapeHtml(line);
        // Keywords
        html = html.replace(/\b(STAAD|SPACE|START|JOB|INFORMATION|ENGINEER|DATE|NAME|COMMENT|END|INPUT|WIDTH|UNIT|JOINT|COORDINATES|MEMBER|INCIDENCES|ELEMENT|SHELL|GROUP|DEFINITION|DEFINE|MATERIAL|ISOTROPIC|PROPERTY|CONSTANTS|RELEASE|RELEASES|OFFSET|GLOBAL|LOCAL|SUPPORTS|CUT|OFF|MODE|SHAPE|REFERENCE|LOADS|LOAD|LIST|LOADTYPE|TITLE|SELFWEIGHT|FLOOR|YRANGE|XRANGE|ZRANGE|FLOAD|ONEWAY|ONE|UNI|UMOM|CON|PR|SPECTRUM|SRSS|CQC|ACC|SCALE|DAMP|SOIL|TYPE|COMB|PERFORM|ANALYSIS|PRINT|STATICS|CHECK|CONCRETE|DESIGN|CODE|INDIAN|FYMAIN|FYSEC|FC|CLEAR|RATIO|RFACE|BRACE|ELY|ELZ|MINMAIN|MAXMAIN|MINSEC|COLUMN|BEAM|TRACK|Mass|Wind|Seismic-H|Seismic-V|Seismic|R1|FINISH|ALL|MEMB|PLATE|TO)\b/g, '<span class="tok-kw">$1</span>');
        // Properties & restraints
        html = html.replace(/\b(PRIS|YD|ZD|THICKNESS|BETA|POISSON|DENSITY|ALPHA|DAMP|FIXED|PINNED|BUT|FX|FY|FZ|MX|MY|MZ)\b/g, '<span class="tok-prop">$1</span>');
        // Units
        html = html.replace(/\b(METER|MMS|KN|NEWTON|KG|MTON)\b/g, '<span class="tok-unit">$1</span>');
        // Numbers (standalone)
        html = html.replace(/(^|\s)(-?\d+(?:\.\d+)?(?:E[+-]?\d+)?)(?=[\s;]|$)/gi, '$1<span class="tok-num">$2</span>');
        return html;
    };

    global.StaadGenerator = StaadGenerator;
})(typeof window !== 'undefined' ? window : globalThis);
