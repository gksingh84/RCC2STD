/*
 * slab_design.js — Offline IS 456:2000 Annex D Slab Design Module
 * Automatically designs every One-Way, Two-Way & Cantilever slab panel across active levels:
 *  - IS 456 Table 26 bending moment coefficients (αx, αy) for all 9 edge conditions
 *  - Required/provided Ast (main short-span, distribution/long-span, negative/top extra)
 *  - Bar spacing selection (<= min(3d, 300) main, <= min(5d, 450) dist)
 *  - Span/depth deflection check (IS 456 Cl. 23.2.1 with Ft modification factor)
 *  - Shear check (τv <= k·τc)
 *  - Slab Schedule (S1, S2, ...), BBS entries & BOQ (concrete, shuttering, steel kg)
 */
(function (global) {
    'use strict';

    var SlabDesign = {};

    // IS 456:2000 Table 26 — Two-way restrained slab bending moment coefficients
    // ratio = ly / lx: [1.0, 1.1, 1.2, 1.3, 1.4, 1.5, 1.75, 2.0]
    var RATIOS = [1.0, 1.1, 1.2, 1.3, 1.4, 1.5, 1.75, 2.0];
    var TABLE26 = {
        // Case 1: Interior panel (all 4 edges continuous)
        1: { negX: [0.032, 0.037, 0.043, 0.047, 0.051, 0.053, 0.060, 0.065], posX: [0.024, 0.028, 0.032, 0.036, 0.039, 0.041, 0.045, 0.049], negY: 0.032, posY: 0.024 },
        // Case 2: One short edge discontinuous
        2: { negX: [0.037, 0.043, 0.048, 0.051, 0.055, 0.057, 0.064, 0.068], posX: [0.028, 0.032, 0.036, 0.039, 0.041, 0.044, 0.048, 0.052], negY: 0.037, posY: 0.028 },
        // Case 3: One long edge discontinuous
        3: { negX: [0.037, 0.044, 0.052, 0.057, 0.063, 0.067, 0.077, 0.085], posX: [0.028, 0.033, 0.039, 0.044, 0.047, 0.051, 0.059, 0.065], negY: 0.037, posY: 0.028 },
        // Case 4: Two adjacent edges discontinuous
        4: { negX: [0.047, 0.053, 0.060, 0.065, 0.071, 0.075, 0.084, 0.091], posX: [0.035, 0.040, 0.045, 0.049, 0.053, 0.056, 0.063, 0.069], negY: 0.047, posY: 0.035 },
        // Case 5: Two short edges discontinuous
        5: { negX: [0.045, 0.049, 0.052, 0.056, 0.059, 0.060, 0.065, 0.069], posX: [0.035, 0.037, 0.040, 0.043, 0.044, 0.045, 0.049, 0.052], negY: 0, posY: 0.035 },
        // Case 6: Two long edges discontinuous
        6: { negX: [0, 0, 0, 0, 0, 0, 0, 0], posX: [0.035, 0.043, 0.051, 0.057, 0.063, 0.068, 0.080, 0.088], negY: 0.045, posY: 0.035 },
        // Case 7: Three edges discontinuous (one long edge continuous)
        7: { negX: [0.057, 0.064, 0.071, 0.076, 0.080, 0.084, 0.091, 0.097], posX: [0.043, 0.048, 0.053, 0.057, 0.060, 0.064, 0.069, 0.073], negY: 0, posY: 0.043 },
        // Case 8: Three edges discontinuous (one short edge continuous)
        8: { negX: [0, 0, 0, 0, 0, 0, 0, 0], posX: [0.043, 0.051, 0.059, 0.065, 0.071, 0.076, 0.087, 0.096], negY: 0.057, posY: 0.043 },
        // Case 9: Four edges discontinuous (simply supported w/ corners held down)
        9: { negX: [0, 0, 0, 0, 0, 0, 0, 0], posX: [0.056, 0.064, 0.072, 0.079, 0.085, 0.089, 0.100, 0.107], negY: 0, posY: 0.056 }
    };

    var CASE_LABELS = {
        1: 'Interior (All 4 Cont.)',
        2: '1 Short Disc.',
        3: '1 Long Disc.',
        4: '2 Adj. Disc.',
        5: '2 Short Disc.',
        6: '2 Long Disc.',
        7: '3 Disc. (1 Long Cont.)',
        8: '3 Disc. (1 Short Cont.)',
        9: 'All 4 Disc. (SS)'
    };

    function interpArray(arr, r) {
        var x = Math.max(1.0, Math.min(2.0, Number(r) || 1.0));
        for (var i = 0; i < RATIOS.length - 1; i++) {
            if (x >= RATIOS[i] && x <= RATIOS[i + 1]) {
                var t = (x - RATIOS[i]) / (RATIOS[i + 1] - RATIOS[i]);
                return arr[i] + t * (arr[i + 1] - arr[i]);
            }
        }
        return arr[arr.length - 1];
    }

    // IS 456 Cl. 23.2.1 Fig. 4 — tension steel modification factor Ft
    function getFtFactor(ptPct, fs) {
        var pt = Math.max(0.15, Math.min(2.0, ptPct));
        var denom = 0.225 + 0.00322 * fs + 0.625 * Math.log(pt) / Math.LN10;
        if (denom <= 0.1) return 2.0;
        return Math.max(0.7, Math.min(2.0, 1.0 / denom));
    }

    // IS 456 Cl. 40.2.1.1 — solid slab thickness factor k
    function getSlabShearK(D) {
        if (D >= 300) return 1.0;
        if (D >= 275) return 1.05;
        if (D >= 250) return 1.10;
        if (D >= 225) return 1.15;
        if (D >= 200) return 1.20;
        if (D >= 175) return 1.25;
        return 1.30;
    }

    function calcAst(muKnM, dMm, fck, fy) {
        if (muKnM <= 0 || dMm <= 0) return 0;
        var mu = muKnM * 1e6;
        var disc = 1 - (4.6 * mu) / (fck * 1000 * dMm * dMm);
        if (disc <= 0.01) return -1;
        return (0.5 * fck / fy) * (1 - Math.sqrt(disc)) * 1000 * dMm;
    }

    function pickSlabBar(astReq, dMm, isDist, settings) {
        var dias = (settings.allowedDias && settings.allowedDias.length) ? settings.allowedDias : [8, 10, 12];
        var maxSp = isDist ? Math.min(450, Math.round(5 * dMm)) : Math.min(300, Math.round(3 * dMm));
        for (var i = 0; i < dias.length; i++) {
            var db = dias[i];
            if (!isDist && db < (settings.minMainDia || 8)) continue;
            var ab = Math.PI * db * db * 0.25;
            var spRaw = (ab * 1000) / Math.max(1, astReq);
            var sp = Math.min(maxSp, Math.floor(spRaw / 25) * 25);
            if (sp >= 100) return { dia: db, spacing: sp, astProv: (ab * 1000) / sp, label: 'T' + db + ' @ ' + sp + ' c/c' };
        }
        var maxDb = dias[dias.length - 1] || 12;
        var abM = Math.PI * maxDb * maxDb * 0.25;
        var spMin = Math.max(75, Math.floor(((abM * 1000) / Math.max(1, astReq)) / 10) * 10);
        return { dia: maxDb, spacing: spMin, astProv: (abM * 1000) / spMin, label: 'T' + maxDb + ' @ ' + spMin + ' c/c' };
    }

    SlabDesign.defaultSettings = function () {
        return {
            fck: 25,
            fy: 500,
            coverMm: 20,           // IS 456 Table 16 Mild exposure
            floorThkMm: 150,
            roofThkMm: 125,
            floorFinishKnM2: 1.5,
            floorLiveKnM2: 3.0,
            roofLiveKnM2: 1.5,
            roofFinishKnM2: 2.0,
            minMainDia: 8,
            allowedDias: [8, 10, 12, 16]
        };
    };

    // Determine IS 456 Table 26 edge case (1..9) from discontinuous flags
    function detectEdgeCase(s1Disc, s2Disc, l1Disc, l2Disc) {
        var nS = (s1Disc ? 1 : 0) + (s2Disc ? 1 : 0);
        var nL = (l1Disc ? 1 : 0) + (l2Disc ? 1 : 0);
        var tot = nS + nL;
        if (tot === 0) return 1;
        if (tot === 1) return nS === 1 ? 2 : 3;
        if (tot === 2) {
            if (nS === 1 && nL === 1) return 4;
            if (nS === 2) return 5;
            return 6;
        }
        if (tot === 3) return nL === 1 ? 7 : 8;
        return 9;
    }

    // Design a single slab panel
    SlabDesign.designPanel = function (panel, settings) {
        var fck = Number(settings.fck) || 25;
        var fy = Number(settings.fy) || 500;
        var cov = Number(settings.coverMm) || 20;
        var D = Number(panel.thkMm) || 150;
        var lx = Math.max(0.5, Number(panel.lxM) || 3.0);
        var ly = Math.max(lx, Number(panel.lyM) || lx);
        var ratio = ly / lx;
        var isCant = Boolean(panel.isCantilever);
        var isOneWay = isCant || ratio > 2.0;

        var dlSelf = (D / 1000) * 25.0;
        var ff = Number(panel.ffKnM2 !== undefined ? panel.ffKnM2 : (panel.isRoof ? settings.roofFinishKnM2 : settings.floorFinishKnM2));
        var ll = Number(panel.llKnM2 !== undefined ? panel.llKnM2 : (panel.isRoof ? settings.roofLiveKnM2 : settings.floorLiveKnM2));
        var wServ = dlSelf + ff + ll;
        var wu = 1.5 * wServ; // factored kN/m²

        var dEff = Math.max(40, D - cov - 5);
        var edgeCase = isCant ? 0 : (panel.edgeCase || 4);
        var edgeLabel = isCant ? 'Cantilever' : (isOneWay ? 'One-Way Cont.' : CASE_LABELS[edgeCase]);

        var mxPos = 0, mxNeg = 0, myPos = 0, myNeg = 0;
        if (isCant) {
            mxNeg = wu * lx * lx * 0.5;
            mxPos = 0;
        } else if (isOneWay) {
            // IS 456 Table 12 (continuous vs simply supported)
            mxPos = (edgeCase === 9) ? (wu * lx * lx / 8) : (wu * lx * lx / 10);
            mxNeg = (edgeCase === 9) ? 0 : (wu * lx * lx / 10);
        } else {
            var tc = TABLE26[edgeCase] || TABLE26[4];
            mxPos = interpArray(tc.posX, ratio) * wu * lx * lx;
            mxNeg = interpArray(tc.negX, ratio) * wu * lx * lx;
            myPos = tc.posY * wu * lx * lx;
            myNeg = tc.negY * wu * lx * lx;
        }

        var astMin = (fy <= 250 ? 0.0015 : 0.0012) * 1000 * D;
        var astXPosRaw = calcAst(mxPos, dEff, fck, fy);
        var astXNegRaw = calcAst(mxNeg, dEff, fck, fy);
        var astYPosRaw = calcAst(myPos, dEff - 8, fck, fy);
        var astYNegRaw = calcAst(myNeg, dEff - 8, fck, fy);
        var flexOk = (astXPosRaw >= 0 && astXNegRaw >= 0 && astYPosRaw >= 0 && astYNegRaw >= 0);

        var astXReq = Math.max(astMin, Math.max(0, astXPosRaw));
        var astXTopReq = mxNeg > 0 ? Math.max(astMin, Math.max(0, astXNegRaw)) : 0;
        var astYReq = isOneWay ? astMin : Math.max(astMin, Math.max(0, astYPosRaw));
        var astYTopReq = (!isOneWay && myNeg > 0) ? Math.max(astMin, Math.max(0, astYNegRaw)) : 0;

        var mainBar = pickSlabBar(isCant ? astXTopReq : astXReq, dEff, false, settings);
        var distBar = pickSlabBar(astYReq, dEff - 8, isOneWay, settings);
        var topExtraX = (!isCant && astXTopReq > 0) ? pickSlabBar(astXTopReq, dEff, false, settings) : null;
        var topExtraY = (!isOneWay && astYTopReq > 0) ? pickSlabBar(astYTopReq, dEff - 8, false, settings) : null;

        // Deflection check (IS 456 Cl. 23.2.1)
        var basicLd = isCant ? 7 : (edgeCase === 9 ? 20 : 26);
        var ptPct = (mainBar.astProv / (1000 * dEff)) * 100;
        var fs = 0.58 * fy * ((isCant ? astXTopReq : astXReq) / Math.max(1, mainBar.astProv));
        var ft = getFtFactor(ptPct, fs);
        var allowLd = basicLd * ft;
        var actualLd = (lx * 1000) / dEff;
        var deflOk = actualLd <= allowLd;

        // Shear check (IS 456 Cl. 40.2.1.1)
        var vuN = (isCant ? wu * lx : wu * lx * 0.5) * 1000;
        var tauV = vuN / (1000 * dEff);
        var tauC = (global.FootingDesign && global.FootingDesign.getTauC)
            ? global.FootingDesign.getTauC(fck, ptPct)
            : 0.36;
        var kTauC = getSlabShearK(D) * tauC;
        var shearOk = tauV <= kTauC;

        // Quantities & steel weight
        var areaM2 = lx * ly;
        var concM3 = areaM2 * (D / 1000);
        var shutM2 = areaM2;
        var mainKgPerM2 = (1000 / mainBar.spacing) * ((mainBar.dia * mainBar.dia) / 162);
        var distKgPerM2 = (1000 / distBar.spacing) * ((distBar.dia * distBar.dia) / 162);
        var topExKgPerM2 = 0;
        if (topExtraX) topExKgPerM2 += 0.35 * (1000 / topExtraX.spacing) * ((topExtraX.dia * topExtraX.dia) / 162);
        if (topExtraY) topExKgPerM2 += 0.35 * (1000 / topExtraY.spacing) * ((topExtraY.dia * topExtraY.dia) / 162);
        var steelKg = areaM2 * (mainKgPerM2 + distKgPerM2 + topExKgPerM2);

        var ok = flexOk && deflOk && shearOk;
        var note = [];
        if (!flexOk) note.push('Increase thickness (Mu > Mu,lim)');
        if (!deflOk) note.push('Deflection FAIL (L/d ' + actualLd.toFixed(1) + ' > ' + allowLd.toFixed(1) + ')');
        if (!shearOk) note.push('Shear FAIL');

        return {
            levelName: panel.levelName || 'Floor',
            panelName: panel.panelName || '',
            type: isCant ? 'Cantilever' : (isOneWay ? 'One-Way' : 'Two-Way'),
            edgeCase: edgeCase,
            edgeLabel: edgeLabel,
            lxM: Number(lx.toFixed(2)),
            lyM: Number(ly.toFixed(2)),
            ratio: Number(ratio.toFixed(2)),
            thkMm: D,
            effDepthMm: Math.round(dEff),
            wServKnM2: Number(wServ.toFixed(2)),
            wuKnM2: Number(wu.toFixed(2)),
            mxPosKnM: Number(mxPos.toFixed(2)),
            mxNegKnM: Number(mxNeg.toFixed(2)),
            myPosKnM: Number(myPos.toFixed(2)),
            myNegKnM: Number(myNeg.toFixed(2)),
            astMainReq: Math.round(isCant ? astXTopReq : astXReq),
            astDistReq: Math.round(astYReq),
            mainBar: mainBar,
            distBar: distBar,
            topExtraX: topExtraX,
            topExtraY: topExtraY,
            actualLd: Number(actualLd.toFixed(1)),
            allowLd: Number(allowLd.toFixed(1)),
            ftFactor: Number(ft.toFixed(2)),
            tauV: Number(tauV.toFixed(3)),
            kTauC: Number(kTauC.toFixed(3)),
            areaM2: Number(areaM2.toFixed(2)),
            concM3: Number(concM3.toFixed(3)),
            shutM2: Number(shutM2.toFixed(2)),
            steelKg: Number(steelKg.toFixed(1)),
            mainKg: Number((areaM2 * mainKgPerM2).toFixed(1)),
            distKg: Number((areaM2 * distKgPerM2).toFixed(1)),
            topExKg: Number((areaM2 * topExKgPerM2).toFixed(1)),
            status: ok ? 'OK' : (!flexOk || !shearOk ? 'FAIL' : 'WARN'),
            notes: note.join('; ') || 'PASS'
        };
    };

    // Extract slab panels automatically from active model/grid + project loads
    SlabDesign.extractPanelsFromModel = function (project, grid, model) {
        var panels = [];
        if (!grid || !project) return panels;
        var toM = (project.lengthUnit === 'MILLIMETER') ? 0.001 : 1.0;
        var loads = project.loads || {};
        var sec = project.sections || {};
        var lPlans = (model && model.levelPlans) || {};

        (grid.activeLevels || []).forEach(function (lv) {
            if (!lv || !lv.hasSlab) return;
            var cat = lv.category || 'floor';
            if (cat === 'plinth' || cat === 'tie_below' || cat === 'tie_above') return;
            var isRoof = (cat === 'roof' || cat === 'other_roof');
            var thkMm = Number(isRoof ? (lv.slabThk || sec.roofSlabThk || 125) : (lv.slabThk || sec.floorSlabThk || 150));
            var ff = Number(isRoof ? (loads.roofFinish !== undefined ? loads.roofFinish : 2.0) : (loads.floorFinish !== undefined ? loads.floorFinish : 1.5));
            var ll = Number(isRoof ? (loads.roofLive !== undefined ? loads.roofLive : 1.5) : (loads.floorLive !== undefined ? loads.floorLive : 3.0));

            var lp = lPlans[lv.id];
            var bayList = (lp && lp.bayPlans && lp.bayPlans.length) ? lp.bayPlans : (grid.bays || []).map(function (b) {
                return { x1: b.x1, x2: b.x2, z1: b.z1, z2: b.z2, doSlab: true, key: b.label || '' };
            });

            // Collect active slab bays bounds to detect continuous vs discontinuous edges
            var activeBays = bayList.filter(function (b) { return b && b.doSlab !== false; });
            var minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
            activeBays.forEach(function (b) {
                minX = Math.min(minX, b.x1); maxX = Math.max(maxX, b.x2);
                minZ = Math.min(minZ, b.z1); maxZ = Math.max(maxZ, b.z2);
            });
            var tol = (toM === 0.001) ? 50 : 0.05;

            activeBays.forEach(function (b, idx) {
                var wX = Math.abs(b.x2 - b.x1) * toM;
                var wZ = Math.abs(b.z2 - b.z1) * toM;
                if (wX < 0.3 || wZ < 0.3) return;
                var xIsShort = (wX <= wZ);
                var lxM = Math.min(wX, wZ);
                var lyM = Math.max(wX, wZ);
                var x1Disc = Math.abs(b.x1 - minX) <= tol;
                var x2Disc = Math.abs(b.x2 - maxX) <= tol;
                var z1Disc = Math.abs(b.z1 - minZ) <= tol;
                var z2Disc = Math.abs(b.z2 - maxZ) <= tol;
                var edgeCase = xIsShort
                    ? detectEdgeCase(z1Disc, z2Disc, x1Disc, x2Disc)
                    : detectEdgeCase(x1Disc, x2Disc, z1Disc, z2Disc);
                panels.push({
                    levelId: lv.id,
                    levelName: lv.name,
                    panelName: b.bayKey || b.key || ('Bay ' + (idx + 1)),
                    isRoof: isRoof,
                    isCantilever: Boolean(b.isCantilever),
                    lxM: lxM,
                    lyM: lyM,
                    thkMm: thkMm,
                    ffKnM2: ff,
                    llKnM2: ll,
                    edgeCase: edgeCase
                });
            });
        });
        return panels;
    };

    // Main entry point: design all slab panels and group into S1, S2, ...
    SlabDesign.runDesign = function (project, grid, model, userSettings, manualPanels) {
        var mat = (project && project.materials) || {};
        var defFck = parseInt(String(mat.concreteGrade || 'M25').replace(/[^0-9]/g, ''), 10) || 25;
        var defFy = parseInt(String(mat.rebarGrade || 'Fe500').replace(/[^0-9]/g, ''), 10) || 500;
        var settings = Object.assign({}, SlabDesign.defaultSettings(), { fck: defFck, fy: defFy }, userSettings || {});

        var panels = SlabDesign.extractPanelsFromModel(project, grid, model);
        if (Array.isArray(manualPanels) && manualPanels.length) panels = panels.concat(manualPanels);

        var designed = panels.map(function (p) {
            var res = SlabDesign.designPanel(p, settings);
            res.panelName = p.panelName || '';
            return res;
        });

        // Assign grouped Slab Marks S1, S2, ...
        var sigMap = Object.create(null);
        var sSeq = 0;
        designed.forEach(function (d) {
            var sig = [d.type, d.thkMm, d.mainBar.label, d.distBar.label, d.topExtraX ? d.topExtraX.label : '-'].join('|');
            if (!sigMap[sig]) sigMap[sig] = 'S' + (++sSeq);
            d.mark = sigMap[sig];
        });

        var grpMap = Object.create(null);
        var boq = { areaM2: 0, concM3: 0, shutM2: 0, steelKg: 0 };
        var bbsRows = [];
        designed.forEach(function (d) {
            boq.areaM2 += d.areaM2;
            boq.concM3 += d.concM3;
            boq.shutM2 += d.shutM2;
            boq.steelKg += d.steelKg;
            if (!grpMap[d.mark]) {
                grpMap[d.mark] = {
                    mark: d.mark, type: d.type, thkMm: d.thkMm, count: 0,
                    levels: [], mainBar: d.mainBar.label, distBar: d.distBar.label,
                    topExtra: d.topExtraX ? d.topExtraX.label : '-',
                    areaM2: 0, concM3: 0, steelKg: 0, status: 'OK'
                };
            }
            var g = grpMap[d.mark];
            g.count++;
            if (g.levels.indexOf(d.levelName) === -1) g.levels.push(d.levelName);
            g.areaM2 += d.areaM2;
            g.concM3 += d.concM3;
            g.steelKg += d.steelKg;
            if (d.status === 'FAIL') g.status = 'FAIL';
            else if (d.status === 'WARN' && g.status !== 'FAIL') g.status = 'WARN';
        });
        var schedule = Object.keys(grpMap).sort(function (a, b) {
            return a.localeCompare(b, undefined, { numeric: true });
        }).map(function (k) { return grpMap[k]; });

        // Aggregate BBS rows by mark + bar type
        schedule.forEach(function (g) {
            var sample = designed.find(function (d) { return d.mark === g.mark; });
            if (!sample) return;
            var scaleC = g.count;
            bbsRows.push({
                mark: g.mark, part: 'Main Short-Span', shape: 'S1 (Straight)',
                dia: sample.mainBar.dia, count: scaleC,
                cutLenMm: Math.round(sample.lxM * 1000 + 200),
                totalLenM: Number((g.areaM2 * (1000 / sample.mainBar.spacing)).toFixed(1)),
                weightKg: Number((sample.mainKg * scaleC).toFixed(1))
            });
            bbsRows.push({
                mark: g.mark, part: 'Dist. Long-Span', shape: 'S1 (Straight)',
                dia: sample.distBar.dia, count: scaleC,
                cutLenMm: Math.round(sample.lyM * 1000 + 200),
                totalLenM: Number((g.areaM2 * (1000 / sample.distBar.spacing)).toFixed(1)),
                weightKg: Number((sample.distKg * scaleC).toFixed(1))
            });
            if (sample.topExtraX) {
                bbsRows.push({
                    mark: g.mark, part: 'Top Extra (Support)', shape: 'S1 (0.35L)',
                    dia: sample.topExtraX.dia, count: scaleC,
                    cutLenMm: Math.round(sample.lxM * 350 + 200),
                    totalLenM: Number((g.areaM2 * 0.35 * (1000 / sample.topExtraX.spacing)).toFixed(1)),
                    weightKg: Number((sample.topExKg * scaleC).toFixed(1))
                });
            }
        });

        return {
            settings: settings,
            panels: designed,
            schedule: schedule,
            bbsRows: bbsRows,
            boq: {
                areaM2: Number(boq.areaM2.toFixed(2)),
                concM3: Number(boq.concM3.toFixed(2)),
                shutM2: Number(boq.shutM2.toFixed(2)),
                steelKg: Number(boq.steelKg.toFixed(1))
            },
            summary: {
                total: designed.length,
                oneWay: designed.filter(function (x) { return x.type === 'One-Way'; }).length,
                twoWay: designed.filter(function (x) { return x.type === 'Two-Way'; }).length,
                cantilever: designed.filter(function (x) { return x.type === 'Cantilever'; }).length,
                pass: designed.filter(function (x) { return x.status === 'OK'; }).length,
                warn: designed.filter(function (x) { return x.status === 'WARN'; }).length,
                fail: designed.filter(function (x) { return x.status === 'FAIL'; }).length
            }
        };
    };

    global.SlabDesign = SlabDesign;
})(typeof window !== 'undefined' ? window : globalThis);
