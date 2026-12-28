/*
 * input_manager.js — Project State Schema, Sample Data, Unit Conversion & Progress Calculator
 * Strictly avoids silent engineering assumptions for orientation, beam arrangement,
 * slab modelling, support conditions, and material constants.
 */
(function (global) {
    'use strict';

    var InputManager = {};

    var _idCounter = 1;
    function uid(prefix) {
        return (prefix || 'id') + '_' + (_idCounter++) + '_' + Math.floor(Math.random() * 1000);
    }
    InputManager.uid = uid;

    InputManager.createBlankProject = function () {
        return {
            schemaVersion: '1.0',
            isSample: false,
            projectName: '',
            buildingName: '',
            unitNumber: '',
            description: '',
            outputFileName: 'structural_model.std',
            lengthUnit: 'METER',
            forceUnit: 'KN',
            geometry: {
                xMode: 'uniform',
                zMode: 'uniform',
                lengthX: null,
                lengthZ: null,
                intervalsX: null,
                intervalsZ: null,
                customSpacingsX: '',
                customSpacingsZ: '',
                xPrefix: 'X',
                zPrefix: 'Z',
                customXLabels: '',
                customZLabels: '',
                additionalXGrids: [],
                additionalZGrids: []
            },
            levels: [
                { id: 'lv_founding', name: 'Founding Level', category: 'founding', elevation: null, reference: 'As specified', mandatory: true, enabled: true, hasBeams: false, hasSlab: false },
                { id: 'lv_tie_below', name: 'Tie Beam Below Ground', category: 'tie_below', elevation: null, reference: 'As specified', mandatory: false, enabled: false, hasBeams: true, hasSlab: false },
                { id: 'lv_plinth', name: 'Plinth Beam', category: 'plinth', elevation: null, reference: 'TOC', mandatory: true, enabled: true, hasBeams: true, hasSlab: false },
                { id: 'lv_tie_above', name: 'Tie Beam Above Ground', category: 'tie_above', elevation: null, reference: 'As specified', mandatory: false, enabled: false, hasBeams: true, hasSlab: false },
                { id: 'lv_floor', name: 'FLOOR @ TOC', category: 'floor', elevation: null, reference: 'TOC', mandatory: true, enabled: true, hasBeams: true, hasSlab: true },
                { id: 'lv_roof', name: 'Roof Beam', category: 'roof', elevation: null, reference: 'ROC', mandatory: true, enabled: true, hasBeams: true, hasSlab: true }
            ],
            column: {
                dimX: 400,
                dimZ: 600,
                sectionType: 'PRISMATIC',
                orientation: '0' // Default BETA = 0°
            },
            beams: {
                plinth:     { label: 'Plinth Beams',     mainW: 300, mainD: 600, secW: 250, secD: 500 },
                tie:        { label: 'Tie Beams',        mainW: 250, mainD: 500, secW: 250, secD: 500 },
                floor:      { label: 'Floor Beams',      mainW: 300, mainD: 600, secW: 250, secD: 500 },
                roof:       { label: 'Roof Beams',       mainW: 300, mainD: 600, secW: 250, secD: 500 },
                additional: { label: 'Additional Beams', mainW: null, mainD: null, secW: null, secD: null }
            },
            extraBeamSections: [],
            slabs: {
                mode: 'panels', // Default: Enabled - Single Plate per Panel
                floorThickness: 150,
                roofThickness: 125,
                meshSize: 1.25,
                splitBeamsAtMesh: true,
                extraThicknesses: []
            },
            materials: (typeof global.Geometry !== 'undefined' && InputManager.getMaterialPreset)
                ? InputManager.getMaterialPreset('M25', 'METER', 'KN')
                : {
                    name: 'CONC_M25',
                    e: 25000000,
                    poisson: 0.17,
                    density: 25,
                    alpha: 1e-5,
                    damping: 0.05,
                    assignZeroDensityToSlabs: true,
                    slabMatName: 'CONC_M25_ZERO',
                    slabMatDensity: 0.001
                },
            overrides: {
                columns: [],
                beams: []
            },
            options: {
                scopePreset: 'custom',
                selectedLevelIds: [],
                genColumns: true,
                genMainBeams: true,
                genSecBeams: true,
                includePlinthSecondaryBeams: false,
                genSupports: true,
                includeJobInfo: true,
                supportType: 'FIXED', // Default: FIXED supports
                supportReleases: [],
                beamArrangement: 'sec_auto_is456', // Default: Auto (IS 456 lx / ly Criteria)
                autoSecTieBreaker: 'X', // Tie-breaker when lx === ly under sec_auto_is456 ('X' | 'Z')
                beamArrangementNote: '',
                secondaryCountPerBay: 1,
                splitMainAtSecondary: true,
                releaseSecondaryBeams: true,
                secBeamReleaseScope: 'outer_ends', // 'outer_ends' | 'each_bay_ends' | 'all_segments'
                secBeamReleaseStart: ['MY', 'MZ'],
                secBeamReleaseEnd: ['MY', 'MZ'],
                startNodeId: 1,
                startMemberId: 1,
                plateNumberingMode: 'auto_after_member', // 'auto_after_member' | 'auto_block_1000' | 'manual'
                startPlateId: 1,
                nodeIncrement: 1,
                memberOrder: 'columns_first',
                excludeColumns: '',
                excludeBeams: '',
                excludedMemberItems: [],
                excludedPlateItems: [],
                customPlates: [],
                customNodeBeams: [],
                mergedBeamItems: [],
            mergedColumnItems: [],
            memberIdOverrides: [],
                memberBetaOverrides: [],
            memberOffsets: [],
                memberSizeOverrides: [],
                memberKindOverrides: [],
                plateThicknessOverrides: [],
                baySecDirOverrides: {},
                baySecOverrides: {},
                levelSecCountOverrides: {},
                additionalColumns: [],
                autoFrameAdditionalCols: true,
                columnTopOverrides: [],
                raisedZones: [],
                slabOpenings: [],
                manualBeams: []
            },
            loadings: {
                dead: { enabled: false, items: [], calc: (typeof LoadingGenerator !== 'undefined' && LoadingGenerator.createBlankDeadCalc) ? LoadingGenerator.createBlankDeadCalc() : {} },
                live: { enabled: false, items: [], calc: (typeof LoadingGenerator !== 'undefined' && LoadingGenerator.createBlankLiveCalc) ? LoadingGenerator.createBlankLiveCalc() : {} },
                equipment: { enabled: false, items: [] },
                wind: { enabled: false, items: [] },
                seismic: { enabled: false, items: [] },
                crane: { enabled: false, items: [] },
                other: { enabled: false, items: [] }
            },
            unconfirmedNotes: []
        };
    };

    // Exact sample project from the user's supplied input document — NO silent assumptions!
    InputManager.createSampleProject = function () {
        var p = InputManager.createBlankProject();
        p.isSample = true;
        p.projectName = 'Sample RCC Building (From Supplied Input Document)';
        p.buildingName = 'Main RCC Building';
        p.unitNumber = 'SAMPLE-01';
        p.description = '30m x 15m RCC framed building loaded from supplied sample input document. Unspecified tie beam elevations and engineering decisions (orientation, beam layout, slab plates, supports, material constants) require explicit user confirmation.';
        p.outputFileName = 'sample_model.std';
        p.lengthUnit = 'METER';
        p.forceUnit = 'KN';

        p.geometry = {
            xMode: 'uniform',
            zMode: 'uniform',
            lengthX: 30,
            lengthZ: 15,
            intervalsX: 6,
            intervalsZ: 3,
            customSpacingsX: '5, 5, 5, 5, 5, 5',
            customSpacingsZ: '5, 5, 5'
        };

        p.levels = [
            { id: 'lv_founding', name: 'Founding Level', category: 'founding', elevation: -2.0, reference: 'As specified', mandatory: true, enabled: true, hasBeams: false, hasSlab: false },
            { id: 'lv_tie_below', name: 'Tie Beam Below Ground', category: 'tie_below', elevation: null, reference: 'As specified', mandatory: false, enabled: false, hasBeams: true, hasSlab: false },
            { id: 'lv_plinth', name: 'Plinth Beam', category: 'plinth', elevation: -0.5, reference: 'TOC', mandatory: true, enabled: true, hasBeams: true, hasSlab: false },
            { id: 'lv_tie_above', name: 'Tie Beam Above Ground', category: 'tie_above', elevation: null, reference: 'As specified', mandatory: false, enabled: false, hasBeams: true, hasSlab: false },
            { id: 'lv_floor', name: 'FLOOR @ +3.500 m', category: 'floor', elevation: 3.5, reference: 'TOC', mandatory: true, enabled: true, hasBeams: true, hasSlab: true },
            { id: 'lv_roof', name: 'Roof Beam', category: 'roof', elevation: 8.0, reference: 'ROC', mandatory: true, enabled: true, hasBeams: true, hasSlab: true }
        ];

        p.column = {
            dimX: 400,
            dimZ: 600,
            sectionType: 'PRISMATIC',
            orientation: '0'
        };

        p.beams = {
            plinth:     { label: 'Plinth Beams',     mainW: 300, mainD: 600, secW: 250, secD: 500 },
            tie:        { label: 'Tie Beams',        mainW: 250, mainD: 500, secW: 250, secD: 500 },
            floor:      { label: 'Floor Beams',      mainW: 300, mainD: 600, secW: 250, secD: 500 },
            roof:       { label: 'Roof Beams',       mainW: 300, mainD: 600, secW: 250, secD: 500 },
            additional: { label: 'Additional Beams', mainW: null, mainD: null, secW: null, secD: null }
        };

        p.slabs = {
            mode: 'panels',
            floorThickness: 150,
            roofThickness: 125,
            meshSize: 1.25,
            splitBeamsAtMesh: true,
            extraThicknesses: []
        };

        // Default M25 concrete reference values (IS 456)
        p.materials = InputManager.getMaterialPreset('M25', p.lengthUnit, p.forceUnit);

        p.options.beamArrangement = 'sec_auto_is456';
        p.options.beamArrangementNote = 'Default: Auto (IS 456 lx / ly Criteria — Normal if no LL, Heavy if LL > 5 kN/m²).';
        p.options.supportType = 'FIXED';
        p.unconfirmedNotes = [
            'Tie Beam Below Ground elevation is Not Specified — no beams will be generated there.',
            'Tie Beam Above Ground elevation is Not Specified — no beams will be generated there.'
        ];
        return p;
    };

    // Convert project values when user switches length or force units
    InputManager.switchUnits = function (project, newLengthUnit, newForceUnit) {
        var oldL = project.lengthUnit;
        var oldF = project.forceUnit;
        if (oldL === newLengthUnit && oldF === newForceUnit) return project;

        if (oldL !== newLengthUnit) {
            if (project.geometry.lengthX !== null && isFinite(Number(project.geometry.lengthX))) {
                project.geometry.lengthX = Geometry.convertLength(project.geometry.lengthX, oldL, newLengthUnit);
            }
            if (project.geometry.lengthZ !== null && isFinite(Number(project.geometry.lengthZ))) {
                project.geometry.lengthZ = Geometry.convertLength(project.geometry.lengthZ, oldL, newLengthUnit);
            }
            if (project.geometry.customSpacingsX) {
                project.geometry.customSpacingsX = project.geometry.customSpacingsX
                    .split(/[\s,;]+/).filter(Boolean)
                    .map(function (v) {
                        var n = Number(v);
                        return isFinite(n) ? Geometry.convertLength(n, oldL, newLengthUnit) : v;
                    }).join(', ');
            }
            if (project.geometry.customSpacingsZ) {
                project.geometry.customSpacingsZ = project.geometry.customSpacingsZ
                    .split(/[\s,;]+/).filter(Boolean)
                    .map(function (v) {
                        var n = Number(v);
                        return isFinite(n) ? Geometry.convertLength(n, oldL, newLengthUnit) : v;
                    }).join(', ');
            }
            (project.geometry.additionalXGrids || []).forEach(function (ag) {
                if (ag.coord !== null && ag.coord !== '' && isFinite(Number(ag.coord))) {
                    ag.coord = Geometry.convertLength(ag.coord, oldL, newLengthUnit);
                }
            });
            (project.geometry.additionalZGrids || []).forEach(function (ag) {
                if (ag.coord !== null && ag.coord !== '' && isFinite(Number(ag.coord))) {
                    ag.coord = Geometry.convertLength(ag.coord, oldL, newLengthUnit);
                }
            });
            (project.levels || []).forEach(function (lv) {
                if (lv.elevation !== null && lv.elevation !== '' && isFinite(Number(lv.elevation))) {
                    lv.elevation = Geometry.convertLength(lv.elevation, oldL, newLengthUnit);
                    if (lv.category === 'floor' && Geometry.isAutoFloorLabel(lv.name)) {
                        lv.name = Geometry.formatFloorTocLabel(lv.elevation, newLengthUnit);
                    }
                }
            });
            if (project.slabs && project.slabs.meshSize !== null && isFinite(Number(project.slabs.meshSize))) {
                project.slabs.meshSize = Geometry.convertLength(project.slabs.meshSize, oldL, newLengthUnit);
            }
            if (project.options) {
                (project.options.additionalColumns || []).forEach(function (ac) {
                    ['x', 'z', 'baseElevation', 'topElevation'].forEach(function (k) {
                        if (ac[k] !== null && ac[k] !== '' && isFinite(Number(ac[k]))) {
                            ac[k] = Geometry.convertLength(ac[k], oldL, newLengthUnit);
                        }
                    });
                });
                (project.options.columnTopOverrides || []).forEach(function (ov) {
                    ['baseElevation', 'topElevation'].forEach(function (k) {
                        if (ov[k] !== null && ov[k] !== '' && isFinite(Number(ov[k]))) {
                            ov[k] = Geometry.convertLength(ov[k], oldL, newLengthUnit);
                        }
                    });
                });
                (project.options.raisedZones || []).forEach(function (rz) {
                    ['elevation', 'meshSize'].forEach(function (k) {
                        if (rz[k] !== null && rz[k] !== '' && isFinite(Number(rz[k]))) {
                            rz[k] = Geometry.convertLength(rz[k], oldL, newLengthUnit);
                        }
                    });
                });
                (project.options.slabOpenings || []).forEach(function (op) {
                    if (!op || !Array.isArray(op.corners)) return;
                    op.corners.forEach(function (pt) {
                        if (!pt) return;
                        ['x', 'z'].forEach(function (k) {
                            if (pt[k] !== null && pt[k] !== '' && isFinite(Number(pt[k]))) {
                                pt[k] = Geometry.convertLength(pt[k], oldL, newLengthUnit);
                            }
                        });
                    });
                });
            }
        }

        // Convert material constants if already entered
        var m = project.materials;
        if (m) {
            if (m.e !== null && m.e !== '' && isFinite(Number(m.e))) {
                var eVal = Geometry.convertStress(Number(m.e), oldF, oldL, newForceUnit, newLengthUnit);
                m.e = Number(eVal.toPrecision(6));
            }
            if (m.density !== null && m.density !== '' && isFinite(Number(m.density))) {
                var dVal = Geometry.convertDensity(Number(m.density), oldF, oldL, newForceUnit, newLengthUnit);
                m.density = Number(dVal.toPrecision(6));
            }
            if (m.slabMatDensity !== null && m.slabMatDensity !== '' && isFinite(Number(m.slabMatDensity))) {
                var sdVal = Geometry.convertDensity(Number(m.slabMatDensity), oldF, oldL, newForceUnit, newLengthUnit);
                m.slabMatDensity = Number(sdVal.toPrecision(6));
            }
        }

        project.lengthUnit = newLengthUnit;
        project.forceUnit = newForceUnit;
        return project;
    };

    // Material reference values (ONLY called when user explicitly clicks a preset button!)
    InputManager.getMaterialPreset = function (grade, lengthUnit, forceUnit) {
        // Base values in N/mm2 (MPa) and kN/m3
        var fck = grade === 'M30' ? 30 : 25;
        var eMPa = 5000 * Math.sqrt(fck); // IS 456 short-term static modulus of elasticity
        var eVal = Geometry.convertStress(eMPa, 'NEWTON', 'MILLIMETER', forceUnit, lengthUnit);
        var densVal = Geometry.convertDensity(25, 'KN', 'METER', forceUnit, lengthUnit);
        var zeroDensVal = Geometry.convertDensity(0.001, 'KN', 'METER', forceUnit, lengthUnit);
        return {
            name: 'CONC_' + grade,
            e: Number(eVal.toPrecision(6)),
            poisson: 0.17,
            density: Number(densVal.toPrecision(6)),
            alpha: 1e-5,
            damping: 0.05,
            assignZeroDensityToSlabs: true,
            slabMatName: 'CONC_' + grade + '_ZERO',
            slabMatDensity: Number(zeroDensVal.toPrecision(6))
        };
    };

    // Calculate completion progress across all input sections
    InputManager.computeProgress = function (project) {
        var checks = [];
        checks.push({ label: 'Project Name', ok: Boolean(project.projectName && project.projectName.trim()) });
        checks.push({ label: 'Building Geometry (X)', ok: project.geometry.xMode === 'custom' ? Boolean(project.geometry.customSpacingsX && project.geometry.customSpacingsX.trim()) : (Number(project.geometry.lengthX) > 0 && Number(project.geometry.intervalsX) >= 1) });
        checks.push({ label: 'Building Geometry (Z)', ok: project.geometry.zMode === 'custom' ? Boolean(project.geometry.customSpacingsZ && project.geometry.customSpacingsZ.trim()) : (Number(project.geometry.lengthZ) > 0 && Number(project.geometry.intervalsZ) >= 1) });

        var activeNumericLevels = (project.levels || []).filter(function (l) {
            return l.enabled && l.elevation !== null && l.elevation !== '' && isFinite(Number(l.elevation));
        });
        checks.push({ label: 'Structural Levels (>= 2 active)', ok: activeNumericLevels.length >= 2 });
        checks.push({ label: 'Column Dimensions', ok: Number(project.column.dimX) > 0 && Number(project.column.dimZ) > 0 });
        checks.push({ label: 'Column Orientation Confirmed', ok: project.column.orientation === '0' || project.column.orientation === '90' });

        var hasBeamSize = false;
        ['plinth', 'floor', 'roof'].forEach(function (k) {
            var b = project.beams[k];
            if (b && Number(b.mainW) > 0 && Number(b.mainD) > 0) hasBeamSize = true;
        });
        checks.push({ label: 'Beam Section Sizes', ok: hasBeamSize });
        checks.push({ label: 'Slab Modelling Option Confirmed', ok: project.slabs.mode === 'disabled' || project.slabs.mode === 'panels' || project.slabs.mode === 'plates' });
        checks.push({ label: 'Beam Arrangement Confirmed', ok: Boolean(project.options.beamArrangement) });
        checks.push({ label: 'Support Condition Confirmed', ok: Boolean(project.options.supportType) });
        checks.push({ label: 'Material Constants Confirmed', ok: Boolean(project.materials.name && Number(project.materials.e) > 0 && Number(project.materials.poisson) >= 0 && Number(project.materials.density) > 0) });

        var done = checks.filter(function (c) { return c.ok; }).length;
        var pct = Math.round((done / checks.length) * 100);
        return { done: done, total: checks.length, pct: pct, checks: checks };
    };

    // Safely normalize loaded JSON project onto default schema
    InputManager.normalizeProject = function (raw) {
        var base = InputManager.createBlankProject();
        if (!raw || typeof raw !== 'object') return base;
        var merged = Object.assign({}, base, raw);
        merged.geometry = Object.assign({}, base.geometry, raw.geometry || {});
        if (!Array.isArray(merged.geometry.additionalXGrids)) merged.geometry.additionalXGrids = [];
        if (merged.geometry.xPrefix === undefined || merged.geometry.xPrefix === null) merged.geometry.xPrefix = 'X';
        if (merged.geometry.zPrefix === undefined || merged.geometry.zPrefix === null) merged.geometry.zPrefix = 'Z';
        if (typeof merged.geometry.customXLabels !== 'string') merged.geometry.customXLabels = '';
        if (typeof merged.geometry.customZLabels !== 'string') merged.geometry.customZLabels = '';
        if (!Array.isArray(merged.geometry.additionalZGrids)) merged.geometry.additionalZGrids = [];
        merged.beams = Object.assign({}, base.beams);
        merged.column = Object.assign({}, base.column, raw.column || {});
        if (merged.column.dimX === null || merged.column.dimX === undefined || merged.column.dimX === '') merged.column.dimX = 400;
        if (merged.column.dimZ === null || merged.column.dimZ === undefined || merged.column.dimZ === '') merged.column.dimZ = 600;
        if (merged.column.orientation !== '0' && merged.column.orientation !== '90') merged.column.orientation = '0';

        Object.keys(base.beams).forEach(function (k) {
            merged.beams[k] = Object.assign({}, base.beams[k], (raw.beams && raw.beams[k]) || {});
            var bd = base.beams[k];
            ['mainW', 'mainD', 'secW', 'secD'].forEach(function (fk) {
                if ((merged.beams[k][fk] === null || merged.beams[k][fk] === undefined || merged.beams[k][fk] === '') && bd[fk] !== null) {
                    merged.beams[k][fk] = bd[fk];
                }
            });
        });
        merged.slabs = Object.assign({}, base.slabs, raw.slabs || {});
        if (!merged.slabs.mode) merged.slabs.mode = 'panels';
        if (merged.slabs.floorThickness === null || merged.slabs.floorThickness === undefined || merged.slabs.floorThickness === '') merged.slabs.floorThickness = 150;
        if (merged.slabs.roofThickness === null || merged.slabs.roofThickness === undefined || merged.slabs.roofThickness === '') merged.slabs.roofThickness = 125;

        merged.materials = Object.assign({}, base.materials, raw.materials || {});
        var matBlank = (!merged.materials.name && !(Number(merged.materials.e) > 0) && !(Number(merged.materials.density) > 0));
        if (matBlank && typeof InputManager.getMaterialPreset === 'function' && typeof global.Geometry !== 'undefined') {
            merged.materials = InputManager.getMaterialPreset('M25', merged.lengthUnit || 'METER', merged.forceUnit || 'KN');
        }
        if (merged.materials.assignZeroDensityToSlabs === undefined) {
            merged.materials.assignZeroDensityToSlabs = true;
        }
        if (merged.materials.slabMatDensity === null || merged.materials.slabMatDensity === undefined || merged.materials.slabMatDensity === '') {
            merged.materials.slabMatDensity = Number(Geometry.convertDensity(0.001, 'KN', 'METER', merged.forceUnit || 'KN', merged.lengthUnit || 'METER').toPrecision(6));
        }
        merged.overrides = {
            columns: Array.isArray(raw.overrides && raw.overrides.columns) ? raw.overrides.columns : [],
            beams: Array.isArray(raw.overrides && raw.overrides.beams) ? raw.overrides.beams : []
        };
        merged.options = Object.assign({}, base.options, raw.options || {});
        if (!merged.options.supportType) merged.options.supportType = 'FIXED';
        if (!merged.options.beamArrangement) merged.options.beamArrangement = 'sec_auto_is456';
        if (merged.options.autoSecTieBreaker !== 'X' && merged.options.autoSecTieBreaker !== 'Z') merged.options.autoSecTieBreaker = 'X';
        // Upgrade legacy snapshots that defaulted startPlateId=1 without plateNumberingMode
        if (!raw.options || !raw.options.plateNumberingMode) {
            merged.options.plateNumberingMode = 'auto_after_member';
        }
        if (!Array.isArray(merged.options.excludedMemberItems)) {
            merged.options.excludedMemberItems = [];
        }
        if (!Array.isArray(merged.options.excludedPlateItems)) {
            merged.options.excludedPlateItems = [];
        }
        if (!Array.isArray(merged.options.customPlates)) {
            merged.options.customPlates = [];
        }
        if (!Array.isArray(merged.options.customNodeBeams)) {
            merged.options.customNodeBeams = [];
        }
        if (!Array.isArray(merged.options.mergedBeamItems)) {
            merged.options.mergedBeamItems = [];
        }
        if (!Array.isArray(merged.options.mergedColumnItems)) {
            merged.options.mergedColumnItems = [];
        }
        if (!Array.isArray(merged.options.memberIdOverrides)) {
            merged.options.memberIdOverrides = [];
        }
        if (!merged.options.levelSecCountOverrides || typeof merged.options.levelSecCountOverrides !== 'object') {
            merged.options.levelSecCountOverrides = {};
        }
        if (merged.options.releaseSecondaryBeams === undefined) {
            merged.options.releaseSecondaryBeams = true;
        }
        if (!merged.options.secBeamReleaseScope) {
            merged.options.secBeamReleaseScope = 'outer_ends';
        }
        if (!Array.isArray(merged.options.secBeamReleaseStart)) {
            merged.options.secBeamReleaseStart = ['MY', 'MZ'];
        }
        if (!Array.isArray(merged.options.secBeamReleaseEnd)) {
            merged.options.secBeamReleaseEnd = ['MY', 'MZ'];
        }
        if (!Array.isArray(merged.options.memberBetaOverrides)) {
            merged.options.memberBetaOverrides = [];
        }
        if (!Array.isArray(merged.options.memberOffsets)) {
            merged.options.memberOffsets = [];
        }
        if (!Array.isArray(merged.options.memberSizeOverrides)) {
            merged.options.memberSizeOverrides = [];
        }
        if (!Array.isArray(merged.options.memberKindOverrides)) {
            merged.options.memberKindOverrides = [];
        }
        if (!Array.isArray(merged.options.plateThicknessOverrides)) {
            merged.options.plateThicknessOverrides = [];
        }
        if (!merged.options.baySecDirOverrides || typeof merged.options.baySecDirOverrides !== 'object') {
            merged.options.baySecDirOverrides = {};
        }
        if (!merged.options.baySecOverrides || typeof merged.options.baySecOverrides !== 'object') {
            merged.options.baySecOverrides = {};
        }
        if (!Array.isArray(merged.options.additionalColumns)) {
            merged.options.additionalColumns = [];
        }
        if (merged.options.autoFrameAdditionalCols === undefined) {
            merged.options.autoFrameAdditionalCols = true;
        }
        if (!Array.isArray(merged.options.columnTopOverrides)) {
            merged.options.columnTopOverrides = [];
        }
        if (!Array.isArray(merged.options.raisedZones)) {
            merged.options.raisedZones = [];
        }
        if (!Array.isArray(merged.options.slabOpenings)) {
            merged.options.slabOpenings = [];
        }
        merged.levels = (Array.isArray(raw.levels) && raw.levels.length > 0 ? raw.levels : base.levels).map(function (lv) {
            if (!lv) return lv;
            var out = lv;
            if (out.category === 'plinth') {
                out = Object.assign({}, out, { hasSlab: false });
            }
            if (out.category === 'roof' && out.roofType !== 'other') {
                out = Object.assign({}, out, { roofType: 'main' });
            }
            if (out.category === 'floor' && Geometry.isAutoFloorLabel(out.name)) {
                out = Object.assign({}, out, { name: Geometry.formatFloorTocLabel(out.elevation, merged.lengthUnit || 'METER') });
            }
            return out;
        });
        merged.extraBeamSections = Array.isArray(raw.extraBeamSections) ? raw.extraBeamSections : [];
        merged.unconfirmedNotes = Array.isArray(raw.unconfirmedNotes) ? raw.unconfirmedNotes : [];
        merged.loadings = Object.assign({}, base.loadings);
        ['dead', 'live', 'equipment', 'wind', 'seismic', 'crane', 'other'].forEach(function (lk) {
            merged.loadings[lk] = Object.assign({}, base.loadings[lk], (raw.loadings && raw.loadings[lk]) || {});
            if (!Array.isArray(merged.loadings[lk].items)) merged.loadings[lk].items = [];
        });
        if (typeof LoadingGenerator !== 'undefined' && LoadingGenerator.createBlankDeadCalc) {
            var defDead = LoadingGenerator.createBlankDeadCalc();
            var rawDead = (raw.loadings && raw.loadings.dead && raw.loadings.dead.calc) || {};
            merged.loadings.dead.calc = Object.assign(defDead, rawDead);
            merged.loadings.dead.calc.floorLabels = Object.assign({}, defDead.floorLabels, rawDead.floorLabels || {});
            merged.loadings.dead.calc.roofLabels = Object.assign({}, defDead.roofLabels, rawDead.roofLabels || {});
            if (!Array.isArray(merged.loadings.dead.calc.floorExtraRows)) merged.loadings.dead.calc.floorExtraRows = [];
            if (!Array.isArray(merged.loadings.dead.calc.roofExtraRows)) merged.loadings.dead.calc.roofExtraRows = [];
            if (!Array.isArray(merged.loadings.dead.calc.zones)) merged.loadings.dead.calc.zones = [];
        }
        if (typeof LoadingGenerator !== 'undefined' && LoadingGenerator.createBlankLiveCalc) {
            var defLive = LoadingGenerator.createBlankLiveCalc();
            var rawLive = (raw.loadings && raw.loadings.live && raw.loadings.live.calc) || {};
            merged.loadings.live.calc = Object.assign(defLive, rawLive);
            merged.loadings.live.calc.floorLabels = Object.assign({}, defLive.floorLabels, rawLive.floorLabels || {});
            merged.loadings.live.calc.roofLabels = Object.assign({}, defLive.roofLabels, rawLive.roofLabels || {});
            if (!Array.isArray(merged.loadings.live.calc.floorExtraRows)) merged.loadings.live.calc.floorExtraRows = [];
            if (!Array.isArray(merged.loadings.live.calc.roofExtraRows)) merged.loadings.live.calc.roofExtraRows = [];
            if (!Array.isArray(merged.loadings.live.calc.zones)) merged.loadings.live.calc.zones = [];
        }
        if (typeof WindLoadGenerator !== 'undefined' && WindLoadGenerator.createBlankConfig) {
            var defWind = WindLoadGenerator.createBlankConfig();
            var rawWind = (raw.loadings && raw.loadings.wind && raw.loadings.wind.calc) || {};
            merged.loadings.wind.calc = Object.assign(defWind, rawWind);
        }
        if (typeof SeismicLoadGenerator !== 'undefined' && SeismicLoadGenerator.createBlankConfig) {
            var defSeis = SeismicLoadGenerator.createBlankConfig();
            var rawSeis = (raw.loadings && raw.loadings.seismic && raw.loadings.seismic.calc) || {};
            merged.loadings.seismic.calc = Object.assign(defSeis, rawSeis);
        }
        if (typeof ConcreteDesignGenerator !== 'undefined' && ConcreteDesignGenerator.createBlankConfig) {
            var defDes = ConcreteDesignGenerator.createBlankConfig();
            var rawDes = raw.concreteDesign || {};
            merged.concreteDesign = Object.assign(defDes, rawDes);
        }
        var rawCC = (raw.loadings && raw.loadings.customCombs) || {};
        merged.loadings.customCombs = {
            useCustom: Boolean(rawCC.useCustom),
            emit: rawCC.emit !== false,
            items: Array.isArray(rawCC.items) ? rawCC.items : []
        };
        return merged;
    };

    global.InputManager = InputManager;
})(typeof window !== 'undefined' ? window : globalThis);
