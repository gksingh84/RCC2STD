/*
 * validation.js — Comprehensive Input & Structural Model Validation Engine
 * Returns categorised results: errors (block export), warnings (require review), info.
 */
(function (global) {
    'use strict';

    var Validation = {};

    Validation.validateInputs = function (project, grid) {
        var errors = [];
        var warnings = [];
        var info = [];

        function err(title, detail, tab) { errors.push({ severity: 'error', title: title, detail: detail, tab: tab || 'new-project' }); }
        function warn(title, detail, tab) { warnings.push({ severity: 'warning', title: title, detail: detail, tab: tab || 'new-project' }); }
        function inf(title, detail, tab) { info.push({ severity: 'info', title: title, detail: detail, tab: tab || 'new-project' }); }

        // 1. Project info
        if (!project.projectName || !project.projectName.trim()) {
            warn('Project name is blank', 'Enter a project name for traceability in the STAAD file header.', 'new-project');
        }

        // 2. Geometry & grids
        if (grid && grid.errors && grid.errors.length > 0) {
            grid.errors.forEach(function (msg) { err('Grid Geometry Error', msg, 'geometry'); });
        }
        if (project.geometry.xMode === 'uniform') {
            if (!(Number(project.geometry.lengthX) > 0)) err('Missing or invalid Building Length X', 'Must be a positive number.', 'geometry');
            if (!(Number(project.geometry.intervalsX) >= 1)) err('Missing or invalid Grid Intervals X', 'Must be an integer >= 1.', 'geometry');
        }
        if (project.geometry.zMode === 'uniform') {
            if (!(Number(project.geometry.lengthZ) > 0)) err('Missing or invalid Building Width Z', 'Must be a positive number.', 'geometry');
            if (!(Number(project.geometry.intervalsZ) >= 1)) err('Missing or invalid Grid Intervals Z', 'Must be an integer >= 1.', 'geometry');
        }
        if (grid && grid.xCoords.length > 1 && grid.zCoords.length > 1) {
            // Check duplicate coordinates
            if (new Set(grid.xCoords.map(String)).size !== grid.xCoords.length) {
                err('Duplicate X grid coordinates', 'Verify grid spacings along X.', 'geometry');
            }
            if (new Set(grid.zCoords.map(String)).size !== grid.zCoords.length) {
                err('Duplicate Z grid coordinates', 'Verify grid spacings along Z.', 'geometry');
            }
            inf('Grid layout resolved', grid.xCoords.length + ' X-grid lines (' + grid.totalX + ' ' + Geometry.unitShort(grid.unit) + ') × ' +
                grid.zCoords.length + ' Z-grid lines (' + grid.totalZ + ' ' + Geometry.unitShort(grid.unit) + ') = ' + grid.bays.length + ' bays.', 'geometry');
        }

        // 3. Structural levels
        var allLevels = project.levels || [];
        var activeLevels = [];
        var elevMap = Object.create(null);

        // Helper: check if two levels at the same Y elevation have non-overlapping X/Z bay ranges
        // (e.g. Stair-1 Roof @ 25.30 m on X1-X2 and Stair-2 Roof @ 25.30 m on X5-X6)
        function levelBayRangeIndices(lv) {
            if (!lv || lv.category === 'founding' || lv.category === 'plinth' || lv.category === 'tie_below' || lv.category === 'tie_above') {
                return null;
            }
            var hasCustomX = Boolean(lv.xRange && String(lv.xRange).trim());
            var hasCustomZ = Boolean(lv.zRange && String(lv.zRange).trim());
            if (!hasCustomX && !hasCustomZ) return null;
            var xRng = (Geometry.parseGridRangeIndices && grid.xLabels) ? Geometry.parseGridRangeIndices(lv.xRange, grid.xLabels) : null;
            var zRng = (Geometry.parseGridRangeIndices && grid.zLabels) ? Geometry.parseGridRangeIndices(lv.zRange, grid.zLabels) : null;
            return {
                xMin: xRng ? xRng.minIdx : 0,
                xMax: xRng ? xRng.maxIdx : Math.max(0, (grid.xCoords || []).length - 1),
                zMin: zRng ? zRng.minIdx : 0,
                zMax: zRng ? zRng.maxIdx : Math.max(0, (grid.zCoords || []).length - 1)
            };
        }
        function areDisjointPartialLevels(a, b) {
            var ra = levelBayRangeIndices(a);
            var rb = levelBayRangeIndices(b);
            if (!ra || !rb) return false;
            return ra.xMax <= rb.xMin || rb.xMax <= ra.xMin || ra.zMax <= rb.zMin || rb.zMax <= ra.zMin;
        }

        allLevels.forEach(function (lv) {
            var hasVal = lv.elevation !== null && lv.elevation !== '' && lv.elevation !== undefined && isFinite(Number(lv.elevation));
            if (lv.enabled && !hasVal) {
                if (lv.mandatory) {
                    err('Mandatory level missing elevation: ' + lv.name, 'Enter a numeric elevation or disable this level if not applicable.', 'levels');
                } else {
                    warn('Enabled optional level has no elevation: ' + lv.name, 'No beams or columns will be generated at this blank level.', 'levels');
                }
            } else if (!hasVal) {
                inf('Optional level not specified: ' + lv.name, 'Excluded safely — no beams will be generated at this level.', 'levels');
            } else if (lv.enabled && hasVal) {
                var eKey = Geometry.round(Number(lv.elevation), 4).toFixed(4);
                if (!elevMap[eKey]) {
                    elevMap[eKey] = [lv];
                } else {
                    elevMap[eKey].forEach(function (prevLv) {
                        var isFloorRoofTerrace = (prevLv.category === 'floor' && lv.category === 'roof') || (prevLv.category === 'roof' && lv.category === 'floor');
                        var hasCustomShape = Boolean(prevLv.shapeMode || lv.shapeMode);
                        if (isFloorRoofTerrace || hasCustomShape) {
                            // Allowed: open terrace / stepped roof / zig-zag co-planar levels at same Y elevation
                        } else if (areDisjointPartialLevels(prevLv, lv)) {
                            inf('Co-planar partial levels (' + eKey + ')', 'Levels "' + prevLv.name + '" and "' + lv.name + '" share Y elevation on separate grid ranges.', 'levels');
                        } else {
                            err('Duplicate structural elevation (' + eKey + ')', 'Levels "' + prevLv.name + '" and "' + lv.name + '" share the same Y elevation.', 'levels');
                        }
                    });
                    elevMap[eKey].push(lv);
                }
                activeLevels.push(lv);
            }
        });

        if (activeLevels.length < 2) {
            err('Insufficient active structural levels', 'At least 2 active levels with numeric elevations are required to generate columns.', 'levels');
        }

        // Check if founding level is lowest
        var founding = activeLevels.find(function (l) { return l.category === 'founding'; });
        if (founding && activeLevels.length > 0) {
            var minElev = Math.min.apply(null, activeLevels.map(function (l) { return Number(l.elevation); }));
            if (Number(founding.elevation) > minElev + 1e-5) {
                warn('Founding level is not the lowest elevation', 'Check level elevations: supports are placed at the lowest active elevation (' + minElev + ').', 'levels');
            }
        }

        // 4. Column properties
        if (project.options.genColumns) {
            if (!(Number(project.column.dimX) > 0) || !(Number(project.column.dimZ) > 0)) {
                err('Missing or invalid column dimensions', 'Both X and Z column dimensions must be > 0 mm.', 'properties');
            }
            if (project.column.orientation !== '0' && project.column.orientation !== '90') {
                err('Column orientation not confirmed', 'Explicitly select BETA = 0° or BETA = 90° in Member Properties → Columns.', 'properties');
            }
        }

        // 5. Beam properties for active beam levels
        if (project.options.genMainBeams || project.options.genSecBeams) {
            var usedCats = {};
            activeLevels.forEach(function (lv) {
                if (lv.hasBeams) usedCats[Geometry.beamCategoryForLevel(lv.category)] = lv.name;
            });
            Object.keys(usedCats).forEach(function (cat) {
                var bp = project.beams[cat];
                if (!bp) return;
                if (project.options.genMainBeams && (!(Number(bp.mainW) > 0) || !(Number(bp.mainD) > 0))) {
                    err('Missing Main Beam size for ' + bp.label, 'Required because level "' + usedCats[cat] + '" generates beams.', 'properties');
                }
                if (project.options.genSecBeams && project.options.beamArrangement &&
                    project.options.beamArrangement !== 'main_only' && project.options.beamArrangement !== 'all_main_no_sec' &&
                    Number(project.options.secondaryCountPerBay) > 0) {
                    if (cat === 'tie') {
                        return;
                    }
                    if (cat === 'plinth' && !project.options.includePlinthSecondaryBeams) {
                        return;
                    }
                    if (!(Number(bp.secW) > 0) || !(Number(bp.secD) > 0)) {
                        err('Missing Secondary Beam size for ' + bp.label, 'Enter secondary beam width and depth (mm).', 'properties');
                    }
                }
            });
        }

        // 6. Beam arrangement confirmation
        if ((project.options.genMainBeams || project.options.genSecBeams) && !project.options.beamArrangement) {
            err('Beam arrangement not confirmed', 'Explicitly select the beam layout arrangement in Modelling Options.', 'options');
        }
        if (project.options.genMainBeams && project.options.genSecBeams && project.options.splitMainAtSecondary === false &&
            project.options.beamArrangement && project.options.beamArrangement !== 'main_only' && project.options.beamArrangement !== 'all_main_no_sec') {
            warn('Main beams are NOT split at secondary junctions', 'Secondary beams may attach mid-span without shared nodes. Enable splitting for valid FEA connectivity.', 'options');
        }

        // 7. Slabs
        var hasPlinthSlabFlag = activeLevels.some(function (l) { return l.category === 'plinth' && l.hasSlab; });
        if (hasPlinthSlabFlag) {
            inf('Plinth level slab excluded', 'Slabs are never modelled at Plinth level and will be skipped automatically.', 'levels');
        }
        if (project.slabs.mode !== 'disabled' && project.slabs.mode !== 'panels' && project.slabs.mode !== 'plates') {
            err('Slab modelling option not confirmed', 'Explicitly choose Frame Only (Disabled), Single Plate per Panel, or Meshed Plates in Member Properties → Slabs.', 'properties');
        } else if (project.slabs.mode === 'panels' || project.slabs.mode === 'plates') {
            var hasFloorSlabLvl = activeLevels.some(function (l) { return l.hasSlab && l.category === 'floor'; });
            var hasRoofSlabLvl = activeLevels.some(function (l) { return l.hasSlab && l.category === 'roof'; });
            if (hasFloorSlabLvl && !(Number(project.slabs.floorThickness) > 0)) {
                err('Missing Floor Slab thickness', 'Enter a positive thickness (mm) or disable slab modelling.', 'properties');
            }
            if (hasRoofSlabLvl && !(Number(project.slabs.roofThickness) > 0)) {
                err('Missing Roof Slab thickness', 'Enter a positive thickness (mm) or disable slab modelling.', 'properties');
            }
            if (project.slabs.mode === 'plates') {
                if (!(Number(project.slabs.meshSize) > 0)) {
                    err('Invalid slab plate mesh size', 'Target max mesh size must be greater than zero.', 'properties');
                }
                if (project.slabs.splitBeamsAtMesh === false) {
                    warn('Beams are NOT split at slab mesh nodes', 'Plates and beams will only share corner nodes unless beam splitting is enabled.', 'properties');
                }
            } else {
                inf('Panel slab modelling enabled', 'Generating 1 quadrilateral plate per panel between main and secondary beams (excluding Plinth level).', 'properties');
            }
        } else {
            inf('Slab plate modelling disabled', 'Generating beam-column frame model without shell/plate elements.', 'properties');
        }

        // 8. Supports
        if (project.options.genSupports) {
            if (!project.options.supportType) {
                err('Foundation support condition not confirmed', 'Explicitly select FIXED, PINNED, or user-defined FIXED BUT in Modelling Options.', 'options');
            } else if (project.options.supportType === 'CUSTOM' && (!project.options.supportReleases || project.options.supportReleases.length === 0)) {
                warn('Custom support has no releases selected', 'All 6 DOFs remain restrained — equivalent to FIXED.', 'options');
            }
        } else {
            warn('Foundation supports disabled', 'No SUPPORTS command will be emitted — structure may be unstable in STAAD.Pro.', 'options');
        }

        // 9. Material constants
        var mat = project.materials || {};
        if (!mat.name || !mat.name.trim()) {
            err('Material name not specified', 'Enter a STAAD material name (or load a reference preset) in Member Properties → Materials.', 'properties');
        }
        if (!(Number(mat.e) > 0)) {
            err('Modulus of Elasticity (E) not confirmed', 'Enter E in active units (' + Geometry.forceShort(project.forceUnit) + '/' + Geometry.unitShort(project.lengthUnit) + '²).', 'properties');
        }
        if (mat.poisson === null || mat.poisson === '' || !isFinite(Number(mat.poisson)) || Number(mat.poisson) < 0 || Number(mat.poisson) >= 0.5) {
            err('Poisson\'s Ratio (ν) missing or invalid', 'Enter a valid value in [0, 0.5).', 'properties');
        }
        if (!(Number(mat.density) > 0)) {
            err('Material Density not confirmed', 'Enter Density in active units (' + Geometry.forceShort(project.forceUnit) + '/' + Geometry.unitShort(project.lengthUnit) + '³).', 'properties');
        }

        // 10. Unsymmetric / stepped geometry checks (additional grids, off-grid columns & variable column heights)
        var rawAddX = (project.geometry && project.geometry.additionalXGrids) || [];
        var rawAddZ = (project.geometry && project.geometry.additionalZGrids) || [];
        rawAddX.forEach(function (ag, idx) {
            if (ag.coord === null || ag.coord === '' || !isFinite(Number(ag.coord))) {
                err('Invalid Additional X Grid coordinate (#' + (idx + 1) + ')', 'Enter a numeric X coordinate in Project Geometry.', 'geometry');
            } else if (grid && grid.xCoords.some(function (c) { return Math.abs(c - Number(ag.coord)) < 1e-4; })) {
                warn('Additional X Grid "' + (ag.label || ('AX' + (idx + 1))) + '" matches a main X grid', 'Coordinate ' + ag.coord + ' already exists on the main grid.', 'geometry');
            }
        });
        rawAddZ.forEach(function (ag, idx) {
            if (ag.coord === null || ag.coord === '' || !isFinite(Number(ag.coord))) {
                err('Invalid Additional Z Grid coordinate (#' + (idx + 1) + ')', 'Enter a numeric Z coordinate in Project Geometry.', 'geometry');
            } else if (grid && grid.zCoords.some(function (c) { return Math.abs(c - Number(ag.coord)) < 1e-4; })) {
                warn('Additional Z Grid "' + (ag.label || ('AZ' + (idx + 1))) + '" matches a main Z grid', 'Coordinate ' + ag.coord + ' already exists on the main grid.', 'geometry');
            }
        });
        var addCols = (project.options && project.options.additionalColumns) || [];
        addCols.forEach(function (ac, idx) {
            var lbl = (ac.label && String(ac.label).trim()) ? ac.label : ('Additional Column #' + (idx + 1));
            var gridHits = grid ? Geometry.resolveGridLocations(ac.label, grid) : [];
            if (gridHits.length === 0) {
                if (ac.x === null || ac.x === '' || !isFinite(Number(ac.x)) || ac.z === null || ac.z === '' || !isFinite(Number(ac.z))) {
                    err('Invalid grid location / coordinates for ' + lbl, 'Enter a valid Grid Location (e.g. AX1-Z2 or X1-Z*) or numeric X and Z coordinates in Project Geometry.', 'geometry');
                }
            }
            if (ac.baseElevation === null || ac.baseElevation === '' || !isFinite(Number(ac.baseElevation)) ||
                ac.topElevation === null || ac.topElevation === '' || !isFinite(Number(ac.topElevation))) {
                err('Missing elevations for ' + lbl, 'Enter both Base and Top elevations in Project Geometry.', 'geometry');
            } else if (Number(ac.topElevation) <= Number(ac.baseElevation)) {
                err('Invalid height for ' + lbl, 'Top elevation must be higher than Base elevation.', 'geometry');
            }
            if (!(Number(ac.dimX) > 0) || !(Number(ac.dimZ) > 0)) {
                err('Missing section size for ' + lbl, 'Enter positive Dim X and Dim Z (mm).', 'geometry');
            }
        });
        var colTopOvs = (project.options && project.options.columnTopOverrides) || [];
        colTopOvs.forEach(function (ov, idx) {
            if (!ov.location || !String(ov.location).trim()) {
                err('Column height override #' + (idx + 1) + ' missing grid location', 'Enter a grid pattern like X2-Z2 or X1-Z*.', 'geometry');
            }
            var hasB = ov.baseElevation !== null && ov.baseElevation !== '' && ov.baseElevation !== undefined && isFinite(Number(ov.baseElevation));
            var hasT = ov.topElevation !== null && ov.topElevation !== '' && ov.topElevation !== undefined && isFinite(Number(ov.topElevation));
            if (!hasB && !hasT) {
                warn('Column height override "' + (ov.location || '') + '" has no elevation set', 'Enter Base and/or Top elevation or delete the row.', 'geometry');
            } else if (hasB && hasT && Number(ov.topElevation) <= Number(ov.baseElevation)) {
                err('Invalid height override for ' + ov.location, 'Top elevation must be higher than Base elevation.', 'geometry');
            }
            if (ov.location && String(ov.location).trim() && grid) {
                var matchedAny = false;
                for (var mx = 0; mx < grid.xLabels.length && !matchedAny; mx++) {
                    for (var mz = 0; mz < grid.zLabels.length && !matchedAny; mz++) {
                        if (Geometry.matchesGridPattern(ov.location, grid.xLabels[mx], grid.zLabels[mz])) matchedAny = true;
                    }
                }
                if (!matchedAny && Geometry.resolveGridLocations(ov.location, grid).length > 0) matchedAny = true;
                if (!matchedAny) {
                    var normLoc = Geometry.normGridLabel ? Geometry.normGridLabel(ov.location) : String(ov.location).trim().toUpperCase();
                    var tokSet = normLoc.split(/[,;]+/).map(function (s) { return s.trim(); });
                    matchedAny = addCols.some(function (ac) {
                        var acl = Geometry.normGridLabel ? Geometry.normGridLabel(ac.label) : String(ac.label || '').trim().toUpperCase();
                        return tokSet.indexOf(acl) !== -1;
                    });
                }
                if (!matchedAny) {
                    warn('Column height override "' + ov.location + '" matched no columns', 'Check the grid label spelling (supports X1-Z1, X1-Z1\', X1-Z12, Z1\', Z12, X1-Z*, and comma-separated lists).', 'geometry');
                }
            }
        });
        var rzList = (project.options && project.options.raisedZones) || [];
        rzList.forEach(function (rz, idx) {
            var rName = (rz.name && String(rz.name).trim()) ? rz.name : ('Raised Zone #' + (idx + 1));
            if (rz.elevation === null || rz.elevation === '' || !isFinite(Number(rz.elevation))) {
                err('Missing elevation for ' + rName, 'Enter a numeric elevation in Project Geometry.', 'geometry');
            }
            if (!rz.columns || !String(rz.columns).trim()) {
                err('No columns specified for ' + rName, 'Enter at least 2 column labels (e.g. X2-Z2, X3-Z2, X2-Z3, X3-Z3 or ST-C1).', 'geometry');
            }
            if (rz.addBeams !== false && (!(Number(rz.beamW) > 0) || !(Number(rz.beamD) > 0))) {
                err('Missing beam size for ' + rName, 'Enter positive Beam Width and Depth (mm) or uncheck Beams.', 'geometry');
            }
            if (rz.addSecBeams && (!(Number(rz.secW) > 0) || !(Number(rz.secD) > 0))) {
                err('Missing secondary beam size for ' + rName, 'Enter positive Sec W and Sec D (mm) or uncheck Sec Beams.', 'geometry');
            }
            if (rz.addSecBeams && !(Number(rz.secCount !== undefined ? rz.secCount : 1) >= 1)) {
                err('Invalid secondary beam count for ' + rName, 'Enter at least 1 secondary beam per bay or uncheck Sec Beams.', 'geometry');
            }
            if (rz.addSlab && !(Number(rz.slabThk) > 0)) {
                err('Missing slab thickness for ' + rName, 'Enter positive Slab Thickness (mm) or uncheck Slab.', 'geometry');
            }
            if (rz.addSlab && rz.meshMode === 'mesh' && !(Number(rz.meshSize) > 0)) {
                err('Invalid slab mesh size for ' + rName, 'Enter positive mesh size or switch to Panel mode.', 'geometry');
            }
        });
        if (addCols.length > 0 || colTopOvs.length > 0 || rzList.length > 0) {
            inf('Unsymmetric / stepped geometry active', addCols.length + ' additional off-grid column(s), ' + colTopOvs.length + ' column height override(s), ' + rzList.length + ' raised/partial framing zone(s).', 'geometry');
        }

        return { errors: errors, warnings: warnings, info: info };
    };

    Validation.validateModel = function (project, model) {
        var errors = [];
        var warnings = [];
        var info = [];

        function err(title, detail, tab) { errors.push({ severity: 'error', title: title, detail: detail, tab: tab || 'generate' }); }
        function warn(title, detail, tab) { warnings.push({ severity: 'warning', title: title, detail: detail, tab: tab || 'generate' }); }
        function inf(title, detail, tab) { info.push({ severity: 'info', title: title, detail: detail, tab: tab || 'generate' }); }

        var nodes = model.nodes || [];
        var members = model.members || [];
        var plates = model.plates || [];
        var props = model.properties || {};

        if (nodes.length === 0) {
            err('No nodes generated', 'Check geometry and active levels.', 'geometry');
            return { errors: errors, warnings: warnings, info: info };
        }

        // Duplicate node IDs / coordinates
        var seenIds = Object.create(null);
        var seenCoords = Object.create(null);
        var nodeMap = Object.create(null);
        var dupNodes = 0;
        nodes.forEach(function (n) {
            if (seenIds[n.id]) err('Duplicate Node ID: ' + n.id, 'Internal numbering collision detected.', 'options');
            seenIds[n.id] = true;
            nodeMap[n.id] = n;
            if (seenCoords[n.key]) dupNodes++;
            seenCoords[n.key] = true;
        });
        if (dupNodes > 0) err('Duplicate node coordinates detected', dupNodes + ' duplicate coordinate entries found.', 'generate');

        // Member integrity checks
        var connectedNodes = Object.create(null);
        var seenPairs = Object.create(null);
        var memberIdSet = Object.create(null);
        var zeroLenCount = 0;
        var invalidRefCount = 0;
        var dupMemCount = 0;

        members.forEach(function (m) {
            memberIdSet[m.id] = true;
            var a = nodeMap[m.n1];
            var b = nodeMap[m.n2];
            if (!a || !b) {
                invalidRefCount++;
                return;
            }
            connectedNodes[m.n1] = true;
            connectedNodes[m.n2] = true;
            var len = Geometry.dist3D(a, b);
            if (len < 1e-5) zeroLenCount++;
            var pk = Math.min(m.n1, m.n2) + '-' + Math.max(m.n1, m.n2);
            if (seenPairs[pk]) dupMemCount++;
            seenPairs[pk] = true;
        });

        if (invalidRefCount > 0) err('Invalid member node references', invalidRefCount + ' members reference missing nodes.', 'generate');
        if (zeroLenCount > 0) err('Zero-length members detected', zeroLenCount + ' members have zero length.', 'generate');
        if (dupMemCount > 0) err('Duplicate members detected', dupMemCount + ' overlapping member incidences found.', 'generate');

        // Plate integrity checks (including STAAD shared Member/Plate ID namespace check)
        var invalidPlateRefs = 0;
        var dupPlateCount = 0;
        var badWinding = 0;
        var seenPlateKeys = Object.create(null);
        var seenPlateIds = Object.create(null);
        var dupPlateIds = 0;
        var memberPlateCollisions = [];

        plates.forEach(function (p) {
            if (seenPlateIds[p.id]) dupPlateIds++;
            seenPlateIds[p.id] = true;
            if (memberIdSet[p.id]) memberPlateCollisions.push(p.id);
            var pns = p.nodes.map(function (nid) { return nodeMap[nid]; });
            if (pns.some(function (x) { return !x; }) || new Set(p.nodes).size !== 4) {
                invalidPlateRefs++;
                return;
            }
            p.nodes.forEach(function (nid) { connectedNodes[nid] = true; });
            var ck = p.nodes.slice().sort(function (a, b) { return a - b; }).join('-');
            if (seenPlateKeys[ck]) dupPlateCount++;
            seenPlateKeys[ck] = true;

            // Check normal Y > 0 (CCW upward)
            var ax = pns[1].x - pns[0].x, az = pns[1].z - pns[0].z;
            var bx = pns[2].x - pns[0].x, bz = pns[2].z - pns[0].z;
            var ny = az * bx - ax * bz;
            if (ny < 0) badWinding++;
        });

        if (dupPlateIds > 0) err('Duplicate Plate IDs detected', dupPlateIds + ' duplicate plate element numbers found.', 'options');
        if (memberPlateCollisions.length > 0) {
            var sampleIds = memberPlateCollisions.slice(0, 5).join(', ');
            err('Plate Number already used by Member (STAAD.Pro Error)',
                memberPlateCollisions.length + ' plate(s) collide with member IDs (e.g. ' + sampleIds + '). ' +
                'In STAAD.Pro, members, plates, and solids share one numbering namespace. Set Plate Numbering to Auto or raise Start Plate ID above the highest member number.',
                'options');
        }
        if (invalidPlateRefs > 0) err('Invalid plate connectivity', invalidPlateRefs + ' plates have missing or repeated nodes.', 'generate');
        if (dupPlateCount > 0) err('Duplicate plate elements', dupPlateCount + ' overlapping plates found.', 'generate');
        if (badWinding > 0) warn('Inconsistent plate winding', badWinding + ' plates have downward normals.', 'generate');

        if (members.length > 0 && plates.length > 0 && memberPlateCollisions.length === 0) {
            var mMin = members[0].id, mMax = members[members.length - 1].id;
            var pMin = plates[0].id, pMax = plates[plates.length - 1].id;
            inf('Element numbering verified (disjoint)', 'Members: ' + mMin + ' TO ' + mMax + ' | Plates: ' + pMin + ' TO ' + pMax + ' (no STAAD ID overlap).', 'options');
        }

        // Unassigned properties
        if (props.unassignedMembers && props.unassignedMembers.length > 0) {
            err('Members missing section properties', props.unassignedMembers.length + ' members have no valid PRISMATIC property assigned.', 'properties');
        }
        if (props.unassignedPlates && props.unassignedPlates.length > 0) {
            err('Plates missing thickness properties', props.unassignedPlates.length + ' plates have no valid thickness assigned.', 'properties');
        }

        // Disconnected (orphan) nodes
        var orphanCount = 0;
        nodes.forEach(function (n) {
            if (!connectedNodes[n.id]) orphanCount++;
        });
        if (orphanCount > 0) {
            warn('Disconnected (orphan) nodes detected', orphanCount + ' nodes are not connected to any member or plate. Check column/beam exclusions.', 'options');
        }

        // Support count check
        var supportNodes = nodes.filter(function (n) { return n.isSupport; });
        if (project.options.genSupports && project.options.supportType && supportNodes.length === 0) {
            err('No foundation support nodes assigned', 'Ensure columns exist and extend down to the Founding Level.', 'options');
        } else if (supportNodes.length > 0) {
            inf('Foundation supports verified', supportNodes.length + ' base nodes assigned ' + project.options.supportType + ' supports.', 'options');
        }

        // Member release summary / internal hinge warning for secondary beams
        if (model.memberReleases && model.memberReleases.enabled) {
            var mr = model.memberReleases;
            if (mr.startIds.length === 0 && mr.endIds.length === 0) {
                warn('Secondary beam release enabled with no DOFs/beams', 'Select at least one release DOF (e.g. MY, MZ) for START or END.', 'options');
            } else {
                var scopeLabel = mr.scope === 'outer_ends'
                    ? 'Continuous Line Outer Ends'
                    : (mr.scope === 'each_bay_ends' ? 'Per-Bay Ends' : 'All Segments');
                inf('Secondary beam releases applied',
                    'START (' + (mr.startDofs.join(' ') || 'none') + '): ' + mr.startIds.length + ' member(s) | ' +
                    'END (' + (mr.endDofs.join(' ') || 'none') + '): ' + mr.endIds.length + ' member(s) [Scope: ' +
                    scopeLabel + '].', 'options');
                if (mr.scope === 'all_segments' && project.slabs && project.slabs.mode === 'plates' && project.slabs.splitBeamsAtMesh !== false) {
                    warn('Check for internal hinges on mesh-split secondary beams',
                        'START & END releases are applied to every segment, including interior mesh-split nodes. Use "Outer Ends Only" in Modelling Options unless intended.', 'options');
                }
            }
        }

        // Model stats info
        var colCnt = members.filter(function (m) { return m.kind === 'column'; }).length;
        var mainCnt = members.filter(function (m) { return m.kind === 'main_beam'; }).length;
        var secCnt = members.filter(function (m) { return m.kind === 'secondary_beam'; }).length;
        var addCnt = members.filter(function (m) { return m.kind === 'additional_beam'; }).length;
        inf('Model generation summary',
            nodes.length + ' nodes | ' + colCnt + ' columns | ' + mainCnt + ' main beams | ' +
            secCnt + ' secondary beams | ' + addCnt + ' manual beams | ' + plates.length + ' slab plates.', 'generate');

        return { errors: errors, warnings: warnings, info: info };
    };

    Validation.combine = function (inputRes, modelRes) {
        return {
            errors: inputRes.errors.concat(modelRes.errors),
            warnings: inputRes.warnings.concat(modelRes.warnings),
            info: inputRes.info.concat(modelRes.info)
        };
    };

    global.Validation = Validation;
})(typeof window !== 'undefined' ? window : globalThis);
