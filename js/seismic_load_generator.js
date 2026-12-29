/*
 * seismic_load_generator.js — IS 1893:2016 Seismic Mass Reference Model + Response Spectrum Generator
 * Matches office STAAD.Pro workflow (e.g. Koradi CWPH Electrical Annexe):
 *   CUT OFF MODE SHAPE <n>
 *   DEFINE REFERENCE LOADS
 *   LOAD R1 LOADTYPE Mass  TITLE REF MASS MODEL
 *     (100% DL + 25%/50% LL applied positively in X, Y, Z using FLOOR groups)
 *   END DEFINE REFERENCE LOADS
 *   LOAD 11..13: SPECTRUM SRSS/CQC 1893 X/Z/Y <factor> ACC SCALE 1 DAMP 0.05 SOIL TYPE <1|2|3>
 *   Optional LOAD COMB (IS 456 / IS 1893 combinations) + PERFORM ANALYSIS PRINT STATICS CHECK
 */
(function (global) {
    'use strict';

    var SeismicLoadGenerator = {};

    var ZONE_FACTORS = { 'II': 0.10, 'III': 0.16, 'IV': 0.24, 'V': 0.36 };
    SeismicLoadGenerator.ZONE_FACTORS = ZONE_FACTORS;

    function numVal(v, fb) {
        if (v === null || v === undefined || v === '') return (fb !== undefined ? fb : 0);
        var n = Number(v);
        return isFinite(n) ? n : (fb !== undefined ? fb : 0);
    }

    function hasNum(v) {
        return v !== null && v !== undefined && v !== '' && isFinite(Number(v));
    }

    function roundN(v, d) {
        var f = Math.pow(10, d === undefined ? 4 : d);
        return Math.round(v * f) / f;
    }

    SeismicLoadGenerator.createBlankConfig = function () {
        return {
            enabled: false,
            code: 'IS 1893:2016',
            zone: 'II',              // 'II' (0.10) | 'III' (0.16) | 'IV' (0.24) | 'V' (0.36)
            importanceFactor: 1.5,   // I (Table 8: 1.0 / 1.2 / 1.5)
            responseReduction: 5.0,  // R (Table 9: OMRF=3, SMRF=5)
            soilType: 2,             // 1 (Hard/Rock) | 2 (Medium) | 3 (Soft)
            damping: 0.05,
            combMethod: 'SRSS',      // 'SRSS' | 'CQC'
            cutOffModes: 50,
            llMassMode: 'auto',      // 'auto' (25% if <=3 kN/m², 50% if >3 kN/m²) | '0.25' | '0.50' | '0' | 'custom'
            llMassCustom: 0.50,
            scaleOverrideX: null,    // Optional direct override (e.g. 0.032 for base-shear scaling)
            scaleOverrideZ: null,    // Optional direct override (e.g. 0.013)
            scaleOverrideY: null,    // Optional direct override (e.g. 0.014)
            includeVerticalY: true,
            scaleGlobal: 1.0,
            startLoadCase: 11,       // LOAD 11 (+X), LOAD 12 (+Z), LOAD 13 (+Y)
            // Optional Load Combinations & Perform Analysis checkboxes
            includeLoadCombs: false,
            combStartNum: 20,
            includeServiceComb: true,
            seismicUpliftFactor: 1.0, // 1.0 or 1.5 in 0.9DL +/- factor*SL
            performAnalysis: false
        };
    };

    SeismicLoadGenerator.computeFactors = function (cfg) {
        var c = Object.assign(SeismicLoadGenerator.createBlankConfig(), cfg || {});
        var Z = ZONE_FACTORS[c.zone] || 0.10;
        var I = Math.max(0.1, numVal(c.importanceFactor, 1.0));
        var R = Math.max(0.5, numVal(c.responseReduction, 5.0));
        var baseHoriz = (Z / 2.0) * (I / R);      // IS 1893:2016 design horizontal spectrum factor
        var baseVert = (2.0 / 3.0) * baseHoriz;   // IS 1893:2016 Cl 6.4.6 vertical component
        return {
            Z: Z,
            I: I,
            R: R,
            autoX: roundN(baseHoriz, 5),
            autoZ: roundN(baseHoriz, 5),
            autoY: roundN(baseVert, 5),
            effX: hasNum(c.scaleOverrideX) ? numVal(c.scaleOverrideX, baseHoriz) : roundN(baseHoriz, 5),
            effZ: hasNum(c.scaleOverrideZ) ? numVal(c.scaleOverrideZ, baseHoriz) : roundN(baseHoriz, 5),
            effY: hasNum(c.scaleOverrideY) ? numVal(c.scaleOverrideY, baseVert) : roundN(baseVert, 5)
        };
    };

    SeismicLoadGenerator.getLiveMassFactor = function (wKnM2, cfg) {
        var mode = (cfg && cfg.llMassMode) || 'auto';
        if (mode === '0') return 0;
        if (mode === '0.25') return 0.25;
        if (mode === '0.50') return 0.50;
        if (mode === 'custom') return Math.max(0, Math.min(1, numVal(cfg && cfg.llMassCustom, 0.5)));
        // IS 1893:2016 Table 10: <= 3 kN/m² -> 25%, > 3 kN/m² -> 50%
        return (Number(wKnM2) > 3.0) ? 0.50 : 0.25;
    };

    // Build REF MASS MODEL (LOAD R1) mirroring 100% DL + (25%/50%) LL positively in X, Y, Z
    SeismicLoadGenerator.buildRefMassLines = function (project, model, cfg, loadRes) {
        var rLines = [];
        var lu = (project && project.lengthUnit) || 'METER';
        var fu = (project && project.forceUnit) || 'KN';
        var isMM = (lu === 'MILLIMETER');
        var lFactor = isMM ? 1000.0 : 1.0;
        var fFactor = (typeof Geometry !== 'undefined' && Geometry.forceFactor) ? Geometry.forceFactor('KN', fu) : 1.0;
        var lineFactor = fFactor / lFactor;
        var areaFactor = fFactor / (lFactor * lFactor);
        var decF = (fu === 'NEWTON') ? 1 : (isMM ? 5 : 3);
        var fmt = function (v) {
            var n = Number(v);
            if (!isFinite(n) || Math.abs(n) < 1e-12) return '0';
            return String(Number(n.toFixed(decF)));
        };

        rLines.push('LOAD R1 LOADTYPE Mass  TITLE REF MASS MODEL');
        rLines.push('SELFWEIGHT X 1');
        rLines.push('SELFWEIGHT Y 1');
        rLines.push('SELFWEIGHT Z 1');

        // Helper: find FLOOR group name matching a level name
        var floorGrps = (model && model.groups && model.groups.floorGroups) || [];
        function findFloorGrp(levelName) {
            var lv = String(levelName || '').trim();
            var hit = floorGrps.find(function (g) { return g.label === lv; });
            return hit ? hit.name : null;
        }

        // 100% Dead Load components from loadingsSummary (positive in X, Y, Z)
        var dSum = loadRes && loadRes.summary;
        if (dSum && dSum.enabled) {
            // Brickwork UDLs
            (dSum.rows || []).forEach(function (rw) {
                var uAct = Math.abs(rw.udlKnM * lineFactor);
                if (uAct > 0 && Array.isArray(rw.beamIds) && rw.beamIds.length > 0) {
                    var toks = PropertyGenerator.compressRanges(rw.beamIds);
                    rLines.push('MEMBER LOAD');
                    ['GX', 'GY', 'GZ'].forEach(function (ax) {
                        PropertyGenerator.wrapStaadList('', toks, 'UNI ' + ax + ' ' + fmt(uAct), 72).forEach(function (l) { rLines.push(l); });
                    });
                }
            });
            // Parapet UDL
            if (dSum.parapet && Array.isArray(dSum.parapet.beamIds) && dSum.parapet.beamIds.length > 0) {
                var puAct = Math.abs(dSum.parapet.udlKnM * lineFactor);
                if (puAct > 0) {
                    var pToks = PropertyGenerator.compressRanges(dSum.parapet.beamIds);
                    rLines.push('MEMBER LOAD');
                    ['GX', 'GY', 'GZ'].forEach(function (ax) {
                        PropertyGenerator.wrapStaadList('', pToks, 'UNI ' + ax + ' ' + fmt(puAct), 72).forEach(function (l) { rLines.push(l); });
                    });
                }
            }
            // Floor & Roof Dead Loads (100%)
            (dSum.floorRows || []).forEach(function (fr) {
                var fAct = Math.abs(fr.loadKnM2 * areaFactor);
                if (!(fAct > 0)) return;
                var fg = findFloorGrp(fr.level);
                if (fg) {
                    rLines.push('FLOOR LOAD');
                    ['GX', 'GY', 'GZ'].forEach(function (ax) {
                        rLines.push(fg + ' FLOAD ' + fmt(fAct) + ' ' + ax);
                    });
                }
            });
            // Custom 3D-applied Dead Loads (100%)
            (dSum.customItems || []).forEach(function (it) {
                var src = (project.loadings && project.loadings.dead && project.loadings.dead.items || []).find(function (x) { return x && x.id === it.id; });
                if (!src || !Array.isArray(src.geomKeys)) return;
                var valSi = Math.abs(numVal(it.valueKn));
                if (!(valSi > 0)) return;
                if (it.targetType === 'member') {
                    var mIds = [];
                    model.members.forEach(function (m) { if (src.geomKeys.indexOf(m.geomKey) !== -1) mIds.push(m.id); });
                    if (mIds.length === 0) return;
                    var mToks = PropertyGenerator.compressRanges(mIds);
                    rLines.push('MEMBER LOAD');
                    ['GX', 'GY', 'GZ'].forEach(function (ax) {
                        var sfx = (it.kind === 'UNI')
                            ? ('UNI ' + ax + ' ' + fmt(valSi * lineFactor))
                            : (it.kind === 'CON' ? ('CON ' + ax + ' ' + fmt(valSi * fFactor) + (it.distM !== null ? (' ' + fmt(it.distM * lFactor)) : '')) : '');
                        if (sfx) PropertyGenerator.wrapStaadList('', mToks, sfx, 72).forEach(function (l) { rLines.push(l); });
                    });
                }
            });
        }

        // 25% or 50% Live Load components (IS 1893:2016 Table 10)
        var lSum = dSum && dSum.live;
        if (lSum && lSum.enabled) {
            (lSum.rows || []).forEach(function (rw) {
                if (rw.isZone) return;
                var fac = SeismicLoadGenerator.getLiveMassFactor(rw.loadKnM2, cfg);
                if (!(fac > 0)) return;
                var lAct = Math.abs(rw.loadKnM2 * fac * areaFactor);
                if (!(lAct > 0)) return;
                var fg = findFloorGrp(rw.level);
                if (fg) {
                    rLines.push('FLOOR LOAD');
                    ['GX', 'GY', 'GZ'].forEach(function (ax) {
                        rLines.push(fg + ' FLOAD ' + fmt(lAct) + ' ' + ax);
                    });
                }
            });
        }

        return rLines;
    };

    // Build structured IS 456 / IS 1893 LOAD COMB objects (editable in Load Combinations UI)
    SeismicLoadGenerator.buildLoadCombObjects = function (opts) {
        var list = [];
        var cNum = Math.max(1, parseInt(opts.combStartNum, 10) || 20);
        var dl = opts.deadCase || 1;
        var ll = opts.liveCase || 2;
        var windCases = opts.windCases || [];
        var slx = opts.slxCase || null;
        var slz = opts.slzCase || null;
        var sly = opts.slyCase || null;
        var hasSL = Boolean(slx && slz);
        var tempCases = Array.isArray(opts.tempCases) ? opts.tempCases.filter(function (tc) { return tc && tc.num; }) : [];
        var upliftF = numVal(opts.seismicUpliftFactor, 1.0);
        var seq = 1;
        function formatCombWithTemp(title, tempFac, sign) {
            var op = sign > 0 ? ' + ' : ' - ';
            var f = roundN(Math.abs(tempFac), 3);
            if (title.slice(-1) === ')' && /^\d+(?:\.\d+)?\*\(/.test(title)) {
                return title.slice(0, -1) + op + 'TL)';
            }
            return title + op + f + 'TL';
        }
        function pushComb(title, kind, terms, tempFac) {
            if (tempCases.length === 0) {
                list.push({ id: 'cmb_' + (seq++), num: cNum++, title: title, kind: kind || 'strength', terms: terms });
                return;
            }
            var tf = (isFinite(Number(tempFac)) && Number(tempFac) > 0) ? Number(tempFac) : 1.0;
            tempCases.forEach(function (tc) {
                [1, -1].forEach(function (sgn) {
                    var tCopy = terms.slice();
                    tCopy.push({ caseNum: tc.num, factor: roundN(sgn * tf, 3) });
                    list.push({
                        id: 'cmb_' + (seq++),
                        num: cNum++,
                        title: formatCombWithTemp(title, tf, sgn),
                        kind: kind || 'strength',
                        terms: tCopy
                    });
                });
            });
        }

        // 1. 1.5 * (DL + LL)
        pushComb('1.5*(DL + LL)', 'strength', [{ caseNum: dl, factor: 1.5 }, { caseNum: ll, factor: 1.5 }], 1.5);

        // 2. 1.2 * (DL + LL + WL)
        windCases.forEach(function (wc) {
            pushComb('1.2*(DL + LL + WL' + wc.dir + '(' + wc.cpiLbl + '))', 'strength', [
                { caseNum: dl, factor: 1.2 }, { caseNum: ll, factor: 1.2 }, { caseNum: wc.num, factor: 1.2 }
            ], 1.2);
        });

        // 3. 100/30/30 seismic block helper
        function pushSLBlock(dlFac, llFac, mainFac, secFac, titlePrefix) {
            if (!hasSL) return;
            var dirs = [
                { main: 'X', fx: mainFac, fz: secFac, fy: secFac },
                { main: 'Z', fx: secFac, fz: mainFac, fy: secFac }
            ];
            if (sly) dirs.push({ main: 'Y', fx: secFac, fz: secFac, fy: mainFac });
            var signs2 = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
            dirs.forEach(function (d) {
                [1, -1].forEach(function (sMain) {
                    signs2.forEach(function (ss) {
                        var axX = d.main === 'X' ? sMain * d.fx : ss[0] * d.fx;
                        var axZ = d.main === 'Z' ? sMain * d.fz : (d.main === 'X' ? ss[0] * d.fz : ss[1] * d.fz);
                        var axY = sly ? (d.main === 'Y' ? sMain * d.fy : ss[1] * d.fy) : 0;
                        var lbl = titlePrefix +
                            (axX >= 0 ? ' + ' : ' - ') + Math.abs(axX) + 'SLX' +
                            (sly ? ((axY >= 0 ? ' + ' : ' - ') + Math.abs(axY) + 'SLY') : '') +
                            (axZ >= 0 ? ' + ' : ' - ') + Math.abs(axZ) + 'SLZ';
                        var terms = [{ caseNum: dl, factor: dlFac }];
                        if (llFac > 0) terms.push({ caseNum: ll, factor: llFac });
                        terms.push({ caseNum: slx, factor: roundN(axX, 3) });
                        terms.push({ caseNum: slz, factor: roundN(axZ, 3) });
                        if (sly) terms.push({ caseNum: sly, factor: roundN(axY, 3) });
                        pushComb(lbl, 'strength', terms, mainFac);
                    });
                });
            });
        }

        pushSLBlock(1.2, 0.6, 1.2, 0.36, '1.2DL + 0.6LL');

        // 4. 1.5 * (DL + WL)
        windCases.forEach(function (wc) {
            pushComb('1.5*(DL + WL' + wc.dir + '(' + wc.cpiLbl + '))', 'strength', [
                { caseNum: dl, factor: 1.5 }, { caseNum: wc.num, factor: 1.5 }
            ], 1.5);
        });

        // 5. 1.5 * (DL +/- SL)
        pushSLBlock(1.5, 0, 1.5, 0.45, '1.5DL');

        // 6. 0.9 * DL + 1.5 * WL
        windCases.forEach(function (wc) {
            pushComb('0.9DL + 1.5WL' + wc.dir + '(' + wc.cpiLbl + ')', 'strength', [
                { caseNum: dl, factor: 0.9 }, { caseNum: wc.num, factor: 1.5 }
            ], 1.5);
        });

        // 7. 0.9 * DL +/- upliftF * SL (Strength — overturning/stability)
        pushSLBlock(0.9, 0, upliftF, roundN(0.3 * upliftF, 3), '0.9DL');

        // 8. Unfactored / Serviceability Load Combinations (IS 456 Table 18 / IS 1893 — tagged kind: 'service', excluded from Concrete Design LOAD LIST)
        if (opts.includeServiceComb !== false) {
            // 8a. 1.0*(DL + LL)
            pushComb('1.0*(DL + LL)', 'service', [
                { caseNum: dl, factor: 1.0 }, { caseNum: ll, factor: 1.0 }
            ], 1.0);
            // 8b. 1.0*(DL + WL)
            windCases.forEach(function (wc) {
                pushComb('1.0*(DL + WL' + wc.dir + '(' + wc.cpiLbl + '))', 'service', [
                    { caseNum: dl, factor: 1.0 }, { caseNum: wc.num, factor: 1.0 }
                ], 1.0);
            });
            // 8c. 1.0*(DL + 0.8LL + 0.8WL)
            windCases.forEach(function (wc) {
                pushComb('1.0DL + 0.8LL + 0.8WL' + wc.dir + '(' + wc.cpiLbl + ')', 'service', [
                    { caseNum: dl, factor: 1.0 }, { caseNum: ll, factor: 0.8 }, { caseNum: wc.num, factor: 0.8 }
                ], 0.8);
            });
            // 8d. Unfactored Seismic 100/30/30: 1.0DL +/- 1.0SL & 1.0DL + 0.8LL +/- 0.8SL
            function pushSLService(llFac, mainFac, secFac, titlePrefix) {
                if (!hasSL) return;
                var dirs = [
                    { main: 'X', fx: mainFac, fz: secFac, fy: secFac },
                    { main: 'Z', fx: secFac, fz: mainFac, fy: secFac }
                ];
                if (sly) dirs.push({ main: 'Y', fx: secFac, fz: secFac, fy: mainFac });
                var signs2 = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
                dirs.forEach(function (d) {
                    [1, -1].forEach(function (sMain) {
                        signs2.forEach(function (ss) {
                            var axX = d.main === 'X' ? sMain * d.fx : ss[0] * d.fx;
                            var axZ = d.main === 'Z' ? sMain * d.fz : (d.main === 'X' ? ss[0] * d.fz : ss[1] * d.fz);
                            var axY = sly ? (d.main === 'Y' ? sMain * d.fy : ss[1] * d.fy) : 0;
                            var lbl = titlePrefix +
                                (axX >= 0 ? ' + ' : ' - ') + Math.abs(axX) + 'SLX' +
                                (sly ? ((axY >= 0 ? ' + ' : ' - ') + Math.abs(axY) + 'SLY') : '') +
                                (axZ >= 0 ? ' + ' : ' - ') + Math.abs(axZ) + 'SLZ';
                            var terms = [{ caseNum: dl, factor: 1.0 }];
                            if (llFac > 0) terms.push({ caseNum: ll, factor: llFac });
                            terms.push({ caseNum: slx, factor: roundN(axX, 3) });
                            terms.push({ caseNum: slz, factor: roundN(axZ, 3) });
                            if (sly) terms.push({ caseNum: sly, factor: roundN(axY, 3) });
                            pushComb(lbl, 'service', terms, mainFac);
                        });
                    });
                });
            }
            pushSLService(0, 1.0, 0.3, '1.0DL');
            pushSLService(0.8, 0.8, 0.24, '1.0DL + 0.8LL');
            // 8e. Sustained long-term deflection check: 1.0DL + 0.5LL
            pushComb('1.0DL + 0.5LL', 'service', [
                { caseNum: dl, factor: 1.0 }, { caseNum: ll, factor: 0.5 }
            ], 1.0);
        }
        return list;
    };

    SeismicLoadGenerator.formatCombLines = function (combObjs) {
        var cLines = [];
        var strength = [];
        var service = [];
        (Array.isArray(combObjs) ? combObjs : []).forEach(function (c) {
            if (!c || !Array.isArray(c.terms) || c.terms.length === 0) return;
            var k = c.kind || (/Serviceability/i.test(c.title || '') ? 'service' : 'strength');
            if (k === 'service') service.push(c);
            else strength.push(c);
        });
        function emitOne(c) {
            var num = Math.max(1, parseInt(c.num, 10) || 1);
            var title = String(c.title || ('COMB ' + num))
                .replace(/\s*\(Serviceability\)\s*/gi, ' ')
                .replace(/\r?\n/g, ' ')
                .trim();
            var parts = [];
            c.terms.forEach(function (t) {
                if (!t) return;
                var cn = parseInt(t.caseNum, 10);
                var fac = Number(t.factor);
                if (!isFinite(cn) || cn < 1 || !isFinite(fac) || Math.abs(fac) < 1e-9) return;
                parts.push(cn + ' ' + roundN(fac, 4));
            });
            if (parts.length === 0) return;
            cLines.push('LOAD COMB ' + num + ' ' + title);
            cLines.push(parts.join(' '));
        }
        if (strength.length > 0) {
            cLines.push('* ------------------------------------------------------------------');
            cLines.push('* Strength Loads');
            cLines.push('* ------------------------------------------------------------------');
            strength.forEach(emitOne);
        }
        if (service.length > 0) {
            cLines.push('* ------------------------------------------------------------------');
            cLines.push('* Serviceability Loads');
            cLines.push('* ------------------------------------------------------------------');
            service.forEach(emitOne);
        }
        return cLines;
    };

    // Build IS 456 / IS 1893 LOAD COMB matrix matching Koradi file
    SeismicLoadGenerator.buildLoadCombs = function (opts) {
        var objs = SeismicLoadGenerator.buildLoadCombObjects(opts);
        var cLines = SeismicLoadGenerator.formatCombLines(objs);
        return { lines: cLines, objects: objs, count: objs.length };
    };

    SeismicLoadGenerator.generate = function (project, model, loadRes, windRes, tempRes) {
        var raw = (project && project.loadings && project.loadings.seismic && project.loadings.seismic.calc) || {};
        var cfg = Object.assign(SeismicLoadGenerator.createBlankConfig(), raw);
        var f = SeismicLoadGenerator.computeFactors(cfg);

        var refLines = [];
        var specLines = [];
        var cases = [];
        var slxCase = null, slzCase = null, slyCase = null;

        if (cfg.enabled) {
            var cutOff = Math.max(6, parseInt(cfg.cutOffModes, 10) || 50);
            refLines.push('CUT OFF MODE SHAPE ' + cutOff);
            refLines.push('DEFINE REFERENCE LOADS');
            SeismicLoadGenerator.buildRefMassLines(project, model, cfg, loadRes).forEach(function (l) { refLines.push(l); });
            refLines.push('END DEFINE REFERENCE LOADS');

            var cStart = Math.max(1, parseInt(cfg.startLoadCase, 10) || 11);
            // Auto-bump past wind cases to guarantee zero conflict
            if (windRes && windRes.cases && windRes.cases.length > 0) {
                var maxWind = windRes.cases[windRes.cases.length - 1].num;
                if (cStart <= maxWind) cStart = maxWind + 1;
            }
            var combM = (cfg.combMethod === 'CQC') ? 'CQC' : 'SRSS';
            var soil = (cfg.soilType === 1 || cfg.soilType === 3) ? cfg.soilType : 2;
            var damp = roundN(Math.max(0.01, Math.min(0.2, numVal(cfg.damping, 0.05))), 3);
            var gScale = roundN(Math.max(0.01, numVal(cfg.scaleGlobal, 1.0)), 4);

            slxCase = cStart++;
            specLines.push('LOAD ' + slxCase + ' LOADTYPE Seismic-H  TITLE SEISMIC (+X)');
            specLines.push('SPECTRUM ' + combM + ' 1893 X ' + f.effX + ' ACC SCALE ' + gScale + ' DAMP ' + damp);
            specLines.push('SOIL TYPE ' + soil);
            cases.push({ num: slxCase, dir: 'X', title: 'SEISMIC (+X)', factor: f.effX });

            slzCase = cStart++;
            specLines.push('LOAD ' + slzCase + ' LOADTYPE Seismic-H  TITLE SEISMIC (+Z)');
            specLines.push('SPECTRUM ' + combM + ' 1893 Z ' + f.effZ + ' ACC SCALE ' + gScale + ' DAMP ' + damp);
            specLines.push('SOIL TYPE ' + soil);
            cases.push({ num: slzCase, dir: 'Z', title: 'SEISMIC (+Z)', factor: f.effZ });

            if (cfg.includeVerticalY !== false) {
                slyCase = cStart++;
                specLines.push('LOAD ' + slyCase + ' LOADTYPE Seismic-V  TITLE SEISMIC (+Y)');
                specLines.push('SPECTRUM ' + combM + ' 1893 Y ' + f.effY + ' ACC SCALE ' + gScale + ' DAMP ' + damp);
                specLines.push('SOIL TYPE ' + soil);
                cases.push({ num: slyCase, dir: 'Y', title: 'SEISMIC (+Y)', factor: f.effY });
            }
        }

        // Support custom editable Load Combinations (Load Combinations tab) with seamless fallback to auto IS 456/IS 1893 matrix
        var customCombs = (project && project.loadings && project.loadings.customCombs) || null;
        var windList = (windRes && windRes.enabled && Array.isArray(windRes.cases)) ? windRes.cases : [];
        var tempList = (tempRes && tempRes.enabled && Array.isArray(tempRes.cases)) ? tempRes.cases : [];
        var autoObjs = SeismicLoadGenerator.buildLoadCombObjects({
            combStartNum: cfg.combStartNum || 20,
            deadCase: 1,
            liveCase: 2,
            windCases: windList,
            tempCases: tempList,
            slxCase: slxCase,
            slzCase: slzCase,
            slyCase: slyCase,
            includeServiceComb: cfg.includeServiceComb !== false,
            seismicUpliftFactor: cfg.seismicUpliftFactor || 1.0
        });
        var combRes = { lines: [], objects: [], count: 0 };
        var combSource = 'auto';
        if (customCombs && customCombs.useCustom && Array.isArray(customCombs.items)) {
            combSource = 'custom';
            if (customCombs.emit !== false) {
                var cLinesCustom = SeismicLoadGenerator.formatCombLines(customCombs.items);
                combRes = {
                    lines: cLinesCustom,
                    objects: customCombs.items,
                    count: cLinesCustom.filter(function (l) { return l.indexOf('LOAD COMB ') === 0; }).length
                };
            }
        } else if (cfg.includeLoadCombs) {
            combRes = {
                lines: SeismicLoadGenerator.formatCombLines(autoObjs),
                objects: autoObjs,
                count: autoObjs.length
            };
        }

        return {
            cfg: cfg,
            enabled: Boolean(cfg.enabled),
            factors: f,
            refLines: refLines,
            specLines: specLines,
            cases: cases,
            combLines: combRes.lines,
            combObjects: combRes.objects,
            autoCombObjects: autoObjs,
            combSource: combSource,
            combCount: combRes.count,
            performAnalysis: Boolean(cfg.performAnalysis)
        };
    };

    global.SeismicLoadGenerator = SeismicLoadGenerator;
})(typeof window !== 'undefined' ? window : globalThis);
