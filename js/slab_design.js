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

    // Parse user-entered slab bar string e.g. "8 @ 150 c/c", "T10@175", "10-200"
    SlabDesign.parseBarSpacing = function (txt) {
        if (!txt) return null;
        var m = String(txt).match(/(\d+)\s*(?:mm|Y|T|#|\s)*[@\/\-]\s*(\d+)/i);
        if (!m) return null;
        var dia = parseInt(m[1], 10), sp = parseInt(m[2], 10);
        if (!(dia >= 6 && dia <= 25 && sp >= 50 && sp <= 450)) return null;
        var ab = Math.PI * dia * dia * 0.25;
        return { dia: dia, spacing: sp, astProv: (ab * 1000) / sp, label: dia + ' @ ' + sp + ' c/c' };
    };

    function pickSlabBar(astReq, dMm, isDist, settings) {
        var dias = (settings.allowedDias && settings.allowedDias.length) ? settings.allowedDias : [8, 10, 12];
        var maxSp = isDist ? Math.min(450, Math.round(5 * dMm)) : Math.min(300, Math.round(3 * dMm));
        for (var i = 0; i < dias.length; i++) {
            var db = dias[i];
            if (!isDist && db < (settings.minMainDia || 8)) continue;
            var ab = Math.PI * db * db * 0.25;
            var spRaw = (ab * 1000) / Math.max(1, astReq);
            var sp = Math.min(maxSp, Math.floor(spRaw / 25) * 25);
            if (sp >= 100) return { dia: db, spacing: sp, astProv: (ab * 1000) / sp, label: db + ' @ ' + sp + ' c/c' };
        }
        var maxDb = dias[dias.length - 1] || 12;
        var abM = Math.PI * maxDb * maxDb * 0.25;
        var spMin = Math.max(75, Math.floor(((abM * 1000) / Math.max(1, astReq)) / 10) * 10);
        return { dia: maxDb, spacing: spMin, astProv: (abM * 1000) / spMin, label: maxDb + ' @ ' + spMin + ' c/c' };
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

    // Design a single slab panel (optional override: { mainBar, distBar, topExtraX })
    SlabDesign.designPanel = function (panel, settings, override) {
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

        // Apply user inline R/F overrides if supplied
        var isOverride = false;
        var ovUnderReq = [];
        if (override) {
            if (override.mainBar) {
                var om = SlabDesign.parseBarSpacing(override.mainBar);
                if (om) { mainBar = om; isOverride = true; }
            }
            if (override.distBar) {
                var od = SlabDesign.parseBarSpacing(override.distBar);
                if (od) { distBar = od; isOverride = true; }
            }
            if (override.topExtraX !== undefined) {
                var tx = String(override.topExtraX || '').trim();
                if (tx === '' || tx === '-') { topExtraX = null; isOverride = true; }
                else {
                    var ot = SlabDesign.parseBarSpacing(tx);
                    if (ot) { topExtraX = ot; isOverride = true; }
                }
            }
        }
        var hasMainOverride = Boolean(override && override.mainBar && SlabDesign.parseBarSpacing(override.mainBar));
        var mainReqUse = isCant ? astXTopReq : astXReq;
        if (mainBar.astProv + 0.5 < mainReqUse) ovUnderReq.push('Main < req');
        if (distBar.astProv + 0.5 < astYReq) ovUnderReq.push('Dist < req');
        if (!isCant && astXTopReq > 0 && (!topExtraX || topExtraX.astProv + 0.5 < astXTopReq)) ovUnderReq.push('Top extra < req');

        // Deflection check (IS 456 Cl. 23.2.1)
        var basicLd = isCant ? 7 : (edgeCase === 9 ? 20 : 26);
        var actualLd = (lx * 1000) / dEff;
        function evalDefl(bar) {
            var pPct = (bar.astProv / (1000 * dEff)) * 100;
            var fS = 0.58 * fy * (mainReqUse / Math.max(1, bar.astProv));
            var fT = getFtFactor(pPct, fS);
            return { ptPct: pPct, fs: fS, ft: fT, allowLd: basicLd * fT, ok: actualLd <= basicLd * fT };
        }
        var dc = evalDefl(mainBar);
        var deflAutoBumped = false;
        var origMainLabel = mainBar.label;
        // Auto-increase Main R/F (tighten spacing / step up dia) when deflection fails and user hasn't manually locked Main R/F
        if (!dc.ok && !hasMainOverride) {
            var cands = [];
            var dPool = (settings.allowedDias && settings.allowedDias.length) ? settings.allowedDias : [8, 10, 12, 16];
            var maxSpMain = Math.min(300, Math.round(3 * dEff));
            dPool.forEach(function (db) {
                if (db < (settings.minMainDia || 8)) return;
                var ab = Math.PI * db * db * 0.25;
                for (var sp = maxSpMain; sp >= 100; sp -= 25) {
                    var astP = (ab * 1000) / sp;
                    if (astP + 0.5 < mainReqUse || astP <= mainBar.astProv + 1) continue;
                    // Cap steel % at 1.5% for practical economy in solid slabs
                    if ((astP / (1000 * dEff)) * 100 > 1.5) continue;
                    cands.push({ dia: db, spacing: sp, astProv: astP, label: db + ' @ ' + sp + ' c/c' });
                }
            });
            // Sort by lowest Ast first (most economical solution that passes deflection!)
            cands.sort(function (a, b) { return a.astProv - b.astProv || b.spacing - a.spacing; });
            var bestFail = null, bestFailDc = dc;
            for (var ci = 0; ci < cands.length; ci++) {
                var tDc = evalDefl(cands[ci]);
                if (tDc.ok) {
                    mainBar = cands[ci];
                    dc = tDc;
                    deflAutoBumped = true;
                    break;
                }
                if (tDc.allowLd > bestFailDc.allowLd) {
                    bestFail = cands[ci];
                    bestFailDc = tDc;
                }
            }
            if (!dc.ok && bestFail) {
                mainBar = bestFail;
                dc = bestFailDc;
                deflAutoBumped = true;
            }
        }
        var ptPct = dc.ptPct, fs = dc.fs, ft = dc.ft, allowLd = dc.allowLd, deflOk = dc.ok;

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

        var ok = flexOk && deflOk && shearOk && ovUnderReq.length === 0;
        var note = [];
        if (!flexOk) note.push('Increase thickness (Mu > Mu,lim)');
        if (!deflOk) note.push('Deflection FAIL (L/d ' + actualLd.toFixed(1) + ' > ' + allowLd.toFixed(1) + ') — increase slab thickness');
        if (!shearOk) note.push('Shear FAIL');
        if (ovUnderReq.length) note.push(ovUnderReq.join(', '));

        return {
            levelId: panel.levelId || '',
            levelName: panel.levelName || 'Floor',
            panelKey: panel.panelKey || (panel.levelName + '|' + panel.panelName),
            panelName: panel.panelName || '',
            x1M: panel.x1M, x2M: panel.x2M, z1M: panel.z1M, z2M: panel.z2M,
            isOverride: isOverride,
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
            astTopXReq: Math.round(astXTopReq),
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
            status: ok ? 'OK' : ((!flexOk || !shearOk || ovUnderReq.length > 0) ? 'FAIL' : 'WARN'),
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
            var rawList = (lp && lp.bayPlans && lp.bayPlans.length)
                ? lp.bayPlans
                : (grid.bays || []).map(function (b) { return { bay: b, bayKey: b.label || '', doSlab: true }; });

            // Helper to turn raw coordinates into clean human-readable grid labels like "1–2 / A–B"
            function nearestGridLabel(coord, coords, labels) {
                if (!Array.isArray(coords) || !coords.length) return (coord * toM).toFixed(1) + 'm';
                var bestI = 0, bestD = Infinity;
                for (var gi = 0; gi < coords.length; gi++) {
                    var dd = Math.abs(coords[gi] - coord);
                    if (dd < bestD) { bestD = dd; bestI = gi; }
                }
                if (bestD <= (toM === 0.001 ? 80 : 0.08) && labels && labels[bestI]) return String(labels[bestI]);
                return (coord * toM).toFixed(1) + 'm';
            }

            // Unwrap real { bay: { x1, x2, z1, z2 }, sec, doSlab } objects AND split by secondary beams into true slab sub-panels
            var tol = (toM === 0.001) ? 50 : 0.05;
            var activePanels = [];
            rawList.forEach(function (bp, idx) {
                if (!bp || bp.doSlab === false) return;
                var b = bp.bay || bp;
                var x1 = Number(b.x1 !== undefined ? b.x1 : bp.x1);
                var x2 = Number(b.x2 !== undefined ? b.x2 : bp.x2);
                var z1 = Number(b.z1 !== undefined ? b.z1 : bp.z1);
                var z2 = Number(b.z2 !== undefined ? b.z2 : bp.z2);
                if (!isFinite(x1) || !isFinite(x2) || !isFinite(z1) || !isFinite(z2)) return;
                if (x2 < x1) { var tx = x1; x1 = x2; x2 = tx; }
                if (z2 < z1) { var tz = z1; z1 = z2; z2 = tz; }
                // Human-readable name: convert raw internal "elev|x1|z1|x2|z2" bayKey to "1–2 / A–B"
                var rawKey = bp.bayKey || bp.key || b.label || '';
                var baseName = (rawKey && String(rawKey).indexOf('|') === -1)
                    ? String(rawKey)
                    : (nearestGridLabel(x1, grid.xCoords, grid.xLabels) + '–' + nearestGridLabel(x2, grid.xCoords, grid.xLabels) +
                       ' / ' + nearestGridLabel(z1, grid.zCoords, grid.zLabels) + '–' + nearestGridLabel(z2, grid.zCoords, grid.zLabels));

                // Split along secondary beam stations when present so each designed slab matches framing!
                var xs = [x1];
                if (bp.sec && Array.isArray(bp.sec.xStations)) {
                    bp.sec.xStations.forEach(function (sx) {
                        var v = Number(sx);
                        if (isFinite(v) && v > x1 + tol && v < x2 - tol) xs.push(v);
                    });
                }
                xs.push(x2);
                xs.sort(function (a, c) { return a - c; });

                var zs = [z1];
                if (bp.sec && Array.isArray(bp.sec.zStations)) {
                    bp.sec.zStations.forEach(function (sz) {
                        var v = Number(sz);
                        if (isFinite(v) && v > z1 + tol && v < z2 - tol) zs.push(v);
                    });
                }
                zs.push(z2);
                zs.sort(function (a, c) { return a - c; });

                var nSub = (xs.length - 1) * (zs.length - 1);
                var subIdx = 0;
                for (var ix = 0; ix < xs.length - 1; ix++) {
                    for (var iz = 0; iz < zs.length - 1; iz++) {
                        subIdx++;
                        var px1 = xs[ix], px2 = xs[ix + 1], pz1 = zs[iz], pz2 = zs[iz + 1];
                        if (Math.abs(px2 - px1) * toM < 0.3 || Math.abs(pz2 - pz1) * toM < 0.3) continue;
                        activePanels.push({
                            x1: px1, x2: px2, z1: pz1, z2: pz2,
                            name: nSub > 1 ? (baseName + ' (#' + subIdx + ')') : baseName,
                            panelKey: lv.id + '|' + Math.round(px1 * 100) + '|' + Math.round(pz1 * 100) + '|' + Math.round(px2 * 100) + '|' + Math.round(pz2 * 100),
                            isCantilever: Boolean(bp.isCantilever || b.isCantilever)
                        });
                    }
                }
            });

            // True neighbor-based edge continuity (accurate for openings, L-shapes & zig-zag floors!)
            function hasNeighborOnEdge(p, side) {
                return activePanels.some(function (q) {
                    if (q === p) return false;
                    var ovZ = Math.min(p.z2, q.z2) - Math.max(p.z1, q.z1);
                    var ovX = Math.min(p.x2, q.x2) - Math.max(p.x1, q.x1);
                    if (side === 'x1') return Math.abs(q.x2 - p.x1) <= tol && ovZ > tol;
                    if (side === 'x2') return Math.abs(q.x1 - p.x2) <= tol && ovZ > tol;
                    if (side === 'z1') return Math.abs(q.z2 - p.z1) <= tol && ovX > tol;
                    if (side === 'z2') return Math.abs(q.z1 - p.z2) <= tol && ovX > tol;
                    return false;
                });
            }

            activePanels.forEach(function (p) {
                var wX = Math.abs(p.x2 - p.x1) * toM;
                var wZ = Math.abs(p.z2 - p.z1) * toM;
                var xIsShort = (wX <= wZ);
                var lxM = Math.min(wX, wZ);
                var lyM = Math.max(wX, wZ);
                var x1Disc = !hasNeighborOnEdge(p, 'x1');
                var x2Disc = !hasNeighborOnEdge(p, 'x2');
                var z1Disc = !hasNeighborOnEdge(p, 'z1');
                var z2Disc = !hasNeighborOnEdge(p, 'z2');
                var edgeCase = xIsShort
                    ? detectEdgeCase(z1Disc, z2Disc, x1Disc, x2Disc)
                    : detectEdgeCase(x1Disc, x2Disc, z1Disc, z2Disc);
                panels.push({
                    levelId: lv.id,
                    levelName: lv.name,
                    panelKey: p.panelKey,
                    panelName: p.name,
                    x1M: p.x1 * toM, x2M: p.x2 * toM, z1M: p.z1 * toM, z2M: p.z2 * toM,
                    isRoof: isRoof,
                    isCantilever: p.isCantilever,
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

    // Main entry point: design all slab panels (optional 6th arg: userOverrides { [panelKey]: { mainBar, distBar, topExtraX } })
    SlabDesign.runDesign = function (project, grid, model, userSettings, manualPanels, userOverrides) {
        var mat = (project && project.materials) || {};
        var defFck = parseInt(String(mat.concreteGrade || 'M25').replace(/[^0-9]/g, ''), 10) || 25;
        var defFy = parseInt(String(mat.rebarGrade || 'Fe500').replace(/[^0-9]/g, ''), 10) || 500;
        var settings = Object.assign({}, SlabDesign.defaultSettings(), { fck: defFck, fy: defFy }, userSettings || {});

        var panels = SlabDesign.extractPanelsFromModel(project, grid, model);
        if (Array.isArray(manualPanels) && manualPanels.length) panels = panels.concat(manualPanels);

        var designed = panels.map(function (p) {
            var ov = (userOverrides && p.panelKey) ? userOverrides[p.panelKey] : null;
            var res = SlabDesign.designPanel(p, settings, ov);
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
