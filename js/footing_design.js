/*
 * footing_design.js — Offline IS 456:2000 Foundation / Footing Design Module
 * Parses STAAD.Pro .ANL support reactions (FX, FY, FZ, MX, MY, MZ) per load case,
 * sizes & designs Isolated Pad Footings, Combined Footings (overlapping or user-paired),
 * and Pedestals against SBC, uplift, one-way shear, two-way punching shear, flexure & Ld.
 * Outputs Footing Schedule (TABLE-C), BBS entries, and BOQ (excavation, PCC, RCC, shuttering, steel).
 */
(function (global) {
    'use strict';

    var FootingDesign = {};

    // IS 456 Table 19 — Design shear strength τc (N/mm²) vs pt% and fck (M20..M40)
    var PT_KEYS = [0.15, 0.25, 0.50, 0.75, 1.00, 1.25, 1.50, 1.75, 2.00];
    var TC_TABLE = {
        20: [0.28, 0.36, 0.48, 0.56, 0.62, 0.67, 0.72, 0.75, 0.79],
        25: [0.29, 0.36, 0.49, 0.57, 0.64, 0.70, 0.74, 0.78, 0.82],
        30: [0.29, 0.37, 0.50, 0.59, 0.66, 0.71, 0.76, 0.80, 0.84],
        35: [0.29, 0.37, 0.50, 0.59, 0.67, 0.73, 0.78, 0.82, 0.86],
        40: [0.30, 0.38, 0.51, 0.60, 0.68, 0.74, 0.79, 0.84, 0.88]
    };

    function roundUpTo(v, step) {
        return Math.ceil((v - 1e-9) / step) * step;
    }

    function fmt(v, d) {
        var n = Number(v);
        if (!isFinite(n)) return '0';
        return n.toFixed(d === undefined ? 2 : d);
    }

    FootingDesign.defaultSettings = function () {
        return {
            sbcKnM2: 180,             // Net Safe Bearing Capacity (kN/m²)
            footingDepthM: 1.8,       // Founding depth below GL (m)
            soilDensityKnM3: 18,      // Backfill unit weight (kN/m³)
            pccThkMm: 100,            // PCC 1:4:8 blinding thickness (mm)
            pccOffsetMm: 100,         // PCC projection on each side (mm)
            fck: 25,                  // Concrete grade M25
            fy: 500,                  // Steel grade Fe500
            coverMm: 50,              // Clear cover for footing (IS 456 Cl. 26.4.2.2)
            pedestalHeightMm: 0,      // Optional pedestal height above footing top (0 = none)
            pedestalOffsetMm: 50,     // Pedestal projection beyond column face on each side
            minThkMm: 300,            // Minimum footing overall depth D (mm)
            minBarDia: 12,            // Preferred minimum bar diameter (mm)
            allowedDias: [12, 16, 20, 25],
            factoredFactor: 1.5,      // Used if only service reactions exist (or to distinguish factored)
            autoCombineOverlap: true, // Auto-combine adjacent overlapping isolated footings
            loadCaseMode: 'auto',     // 'auto' | 'service' | 'factored'
            manualPairs: ''           // Optional e.g. "1-2, 5-6"
        };
    };

    // Interpolate IS 456 Table 19 τc (N/mm²)
    FootingDesign.getTauC = function (fck, ptPct) {
        var grades = [20, 25, 30, 35, 40];
        var g = Math.max(20, Math.min(40, Number(fck) || 25));
        var gLo = 20, gHi = 40;
        for (var i = 0; i < grades.length - 1; i++) {
            if (g >= grades[i] && g <= grades[i + 1]) { gLo = grades[i]; gHi = grades[i + 1]; break; }
        }
        function interpRow(gr) {
            var row = TC_TABLE[gr];
            var p = Math.max(PT_KEYS[0], Math.min(PT_KEYS[PT_KEYS.length - 1], Number(ptPct) || 0.15));
            for (var k = 0; k < PT_KEYS.length - 1; k++) {
                if (p >= PT_KEYS[k] && p <= PT_KEYS[k + 1]) {
                    var t = (p - PT_KEYS[k]) / (PT_KEYS[k + 1] - PT_KEYS[k]);
                    return row[k] + t * (row[k + 1] - row[k]);
                }
            }
            return row[row.length - 1];
        }
        var cLo = interpRow(gLo), cHi = interpRow(gHi);
        if (gHi === gLo) return cLo;
        return cLo + ((g - gLo) / (gHi - gLo)) * (cHi - cLo);
    };

    // Parse STAAD.Pro .ANL Support Reactions table (supports multi-file merged text)
    FootingDesign.parseSupportReactions = function (anlText) {
        var text = String(anlText || '');
        var out = { nodes: Object.create(null), loadCases: [], forceUnit: 'KN', lenUnit: 'M', count: 0 };
        if (!text) return out;
        var lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
        var inTable = false;
        var curNode = null;
        var seenLc = Object.create(null);
        var fScale = 1.0, mScale = 1.0;

        for (var i = 0; i < lines.length; i++) {
            var line = lines[i];
            if (/SUPPORT\s+REACTIONS/i.test(line)) {
                inTable = true;
                curNode = null;
                continue;
            }
            if (!inTable) continue;
            var up = line.toUpperCase();
            if (/UNIT\s*[-:]*\s*([A-Z]+)\s+([A-Z]+)/.test(up)) {
                var um = up.match(/UNIT\s*[-:]*\s*([A-Z]+)\s+([A-Z]+)/);
                if (um) {
                    var fu = um[1], lu = um[2];
                    if (fu === 'KN') fScale = 1.0;
                    else if (fu === 'N') fScale = 0.001;
                    else if (fu === 'KIP') fScale = 4.44822;
                    else if (fu === 'MTON' || fu === 'MT' || fu === 'TON') fScale = 9.80665;
                    else if (fu === 'KG') fScale = 0.00980665;
                    var lm = 1.0;
                    if (lu === 'M' || lu === 'METE' || lu === 'MET') lm = 1.0;
                    else if (lu === 'MM') lm = 0.001;
                    else if (lu === 'CM') lm = 0.01;
                    else if (lu === 'FT') lm = 0.3048;
                    else if (lu === 'IN') lm = 0.0254;
                    mScale = fScale * lm;
                    out.forceUnit = fu;
                    out.lenUnit = lu;
                }
                continue;
            }
            if (/^\s*\*{5,}|^\s*PROBLEM STATISTICS|^\s*JOINT DISPLACEMENTS|^\s*MEMBER FORCES|^\s*END OF.*TAB|^\s*PAGE NO/i.test(line)) {
                if (/PROBLEM STATISTICS|JOINT DISPLACEMENTS|MEMBER FORCES/i.test(line)) inTable = false;
                continue;
            }
            if (/^\s*NODE\s+L\/C|^\s*-{5,}|^\s*$/i.test(line)) continue;

            // Match either: "  12    101   12.34  456.78  -5.67   10.2  0.5  -18.3"
            // or continuation: "        102   10.00  420.11  -4.22    8.1  0.3  -15.2"
            var mFull = line.match(/^\s*(\d+)\s+(\d+)\s+([+-]?\d*\.?\d+(?:[eE][+-]?\d+)?)\s+([+-]?\d*\.?\d+(?:[eE][+-]?\d+)?)\s+([+-]?\d*\.?\d+(?:[eE][+-]?\d+)?)\s+([+-]?\d*\.?\d+(?:[eE][+-]?\d+)?)\s+([+-]?\d*\.?\d+(?:[eE][+-]?\d+)?)\s+([+-]?\d*\.?\d+(?:[eE][+-]?\d+)?)/);
            var mCont = !mFull ? line.match(/^\s{4,}(\d+)\s+([+-]?\d*\.?\d+(?:[eE][+-]?\d+)?)\s+([+-]?\d*\.?\d+(?:[eE][+-]?\d+)?)\s+([+-]?\d*\.?\d+(?:[eE][+-]?\d+)?)\s+([+-]?\d*\.?\d+(?:[eE][+-]?\d+)?)\s+([+-]?\d*\.?\d+(?:[eE][+-]?\d+)?)\s+([+-]?\d*\.?\d+(?:[eE][+-]?\d+)?)/) : null;
            if (!mFull && !mCont) continue;

            var nodeId, lc, fx, fy, fz, mx, my, mz;
            if (mFull) {
                nodeId = parseInt(mFull[1], 10);
                curNode = nodeId;
                lc = parseInt(mFull[2], 10);
                fx = parseFloat(mFull[3]) * fScale;
                fy = parseFloat(mFull[4]) * fScale;
                fz = parseFloat(mFull[5]) * fScale;
                mx = parseFloat(mFull[6]) * mScale;
                my = parseFloat(mFull[7]) * mScale;
                mz = parseFloat(mFull[8]) * mScale;
            } else if (mCont && curNode !== null) {
                nodeId = curNode;
                lc = parseInt(mCont[1], 10);
                fx = parseFloat(mCont[2]) * fScale;
                fy = parseFloat(mCont[3]) * fScale;
                fz = parseFloat(mCont[4]) * fScale;
                mx = parseFloat(mCont[5]) * mScale;
                my = parseFloat(mCont[6]) * mScale;
                mz = parseFloat(mCont[7]) * mScale;
            } else continue;

            if (!out.nodes[nodeId]) out.nodes[nodeId] = [];
            out.nodes[nodeId].push({ lc: lc, fx: fx, fy: fy, fz: fz, mx: mx, my: my, mz: mz });
            if (!seenLc[lc]) { seenLc[lc] = true; out.loadCases.push(lc); }
            out.count++;
        }
        out.loadCases.sort(function (a, b) { return a - b; });
        return out;
    };

    // Build normalized service & factored vectors STRICTLY for Load Combinations (L/C >= 100).
    // Primary load cases (L/C < 100) are NEVER used for foundation design!
    function buildComboPool(reactList, settings) {
        if (!reactList || !reactList.length) return [];
        var mode = settings.loadCaseMode || 'auto';
        var fac = Number(settings.factoredFactor) || 1.5;
        var pool = reactList.filter(function (r) { return r.lc >= 100; });
        if (!pool.length) return [];
        return pool.map(function (r) {
            var p = r.fy, mx = Math.abs(r.mx), mz = Math.abs(r.mz);
            var pS, pF, mxS, mzS, mxF, mzF;
            if (mode === 'service') {
                pS = p; mxS = mx; mzS = mz; pF = p * fac; mxF = mx * fac; mzF = mz * fac;
            } else {
                pF = p; mxF = mx; mzF = mz; pS = p / fac; mxS = mx / fac; mzS = mz / fac;
            }
            return { lc: r.lc, pServ: pS, mxServ: mxS, mzServ: mzS, pFact: pF, mxFact: mxF, mzFact: mzF, fx: r.fx, fz: r.fz, mxRaw: r.mx, mzRaw: r.mz };
        });
    }

    // Evaluate soil bearing pressure & uplift across ALL load combinations for a given L x B
    function evaluateAllCombosBearing(combos, L, B) {
        var A = Math.max(0.01, L * B);
        var zx = (B * L * L) / 6;
        var zz = (L * B * B) / 6;
        var qMax = -Infinity, qMin = Infinity, critLc = 0, upliftLc = 0, maxPServ = 0, maxPFact = 0;
        combos.forEach(function (c) {
            var qhi = (c.pServ / A) + (Math.abs(c.mzServ) / zx) + (Math.abs(c.mxServ) / zz);
            var qlo = (c.pServ / A) - (Math.abs(c.mzServ) / zx) - (Math.abs(c.mxServ) / zz);
            if (qhi > qMax) { qMax = qhi; critLc = c.lc; }
            if (qlo < qMin) { qMin = qlo; upliftLc = c.lc; }
            if (c.pServ > maxPServ) maxPServ = c.pServ;
            if (c.pFact > maxPFact) maxPFact = c.pFact;
        });
        return {
            qMax: isFinite(qMax) ? qMax : 0,
            qMin: isFinite(qMin) ? qMin : 0,
            critLcSbc: critLc,
            critLcUplift: upliftLc,
            hasUplift: qMin < -0.5,
            maxPServ: maxPServ,
            maxPFact: maxPFact
        };
    }

    // Evaluate governing flexure moment & shear across ALL load combinations for a given L x B x D
    function evaluateAllCombosStrength(combos, L, B, pB, pD, dEff) {
        var A = Math.max(0.01, L * B);
        var zx = (B * L * L) / 6;
        var zz = (L * B * B) / 6;
        var projX = Math.max(0, (L * 1000 - pB) * 0.5) / 1000;
        var projZ = Math.max(0, (B * 1000 - pD) * 0.5) / 1000;
        var dM = dEff / 1000;
        var sX = Math.max(0, projX - dM), sZ = Math.max(0, projZ - dM);
        var bPer = (pB + dEff) / 1000, dPer = (pD + dEff) / 1000;
        var areaIn = bPer * dPer;
        var perimMm = 2 * (bPer + dPer) * 1000;

        var muX = 0, muZ = 0, critLcFlex = 0;
        var vu1 = 0, vuP = 0, critLcShear = 0;
        combos.forEach(function (c) {
            var pF = Math.max(0, c.pFact);
            var qNetF = pF / A;
            var qUmax = qNetF + (Math.abs(c.mzFact) / zx) + (Math.abs(c.mxFact) / zz);
            var qFace = 0.5 * (qNetF + qUmax);
            var mx = qFace * projX * projX * 0.5;
            var mz = qFace * projZ * projZ * 0.5;
            if (Math.max(mx, mz) > Math.max(muX, muZ)) { critLcFlex = c.lc; }
            if (mx > muX) muX = mx;
            if (mz > muZ) muZ = mz;
            var v1 = Math.max(qFace * sX, qFace * sZ) * 1000;
            var vp = Math.max(0, pF - qNetF * areaIn) * 1000;
            if (v1 > vu1) { vu1 = v1; critLcShear = c.lc; }
            if (vp > vuP) { vuP = vp; if (!critLcShear) critLcShear = c.lc; }
        });
        return {
            muX: muX, muZ: muZ, critLcFlex: critLcFlex,
            tauV1: vu1 / (1000 * Math.max(1, dEff)),
            tauVp: vuP / Math.max(1, perimMm * Math.max(1, dEff)),
            critLcShear: critLcShear
        };
    }

    // Detect governing reaction summary (retains ALL combos for full envelope check!)
    function getGoverningReactions(reactList, settings) {
        var combos = buildComboPool(reactList, settings);
        if (!combos.length) return null;
        var gov = combos[0], govMx = combos[0], govMz = combos[0], govMin = combos[0];
        combos.forEach(function (c) {
            if (c.pFact > gov.pFact) gov = c;
            if (c.pServ < govMin.pServ) govMin = c;
            if (Math.abs(c.mxServ) > Math.abs(govMx.mxServ)) govMx = c;
            if (Math.abs(c.mzServ) > Math.abs(govMz.mzServ)) govMz = c;
        });
        return {
            combos: combos,
            lc: gov.lc,
            pServ: Math.max(0, gov.pServ),
            mxServ: govMx.mxServ,
            mzServ: govMz.mzServ,
            pFact: Math.max(0, gov.pFact),
            mxFact: govMx.mxFact,
            mzFact: govMz.mzFact,
            pMin: govMin.pServ,
            hasUplift: govMin.pServ < -0.5
        };
    }

    // Parse user-entered bar spacing string e.g. "12 @ 150 c/c", "T12 @ 150 c/c", "12@150", "16Y125"
    FootingDesign.parseBarSpacing = function (txt) {
        if (!txt) return null;
        var m = String(txt).match(/(\d+)\s*(?:mm|Y|T|#|\s)*[@\/\-]\s*(\d+)/i);
        if (!m) return null;
        var dia = parseInt(m[1], 10), sp = parseInt(m[2], 10);
        if (!(dia >= 8 && dia <= 32 && sp >= 50 && sp <= 450)) return null;
        var ab = Math.PI * dia * dia * 0.25;
        return { dia: dia, spacing: sp, astProv: (ab * 1000) / sp, label: dia + ' @ ' + sp + ' c/c' };
    };

    // Choose practical bar dia & spacing for required Ast (mm²/m) — clean format without "T" prefix
    function selectFootingBars(astReqPerM, dMm, settings) {
        var dias = (settings.allowedDias && settings.allowedDias.length) ? settings.allowedDias.slice().sort(function (a, b) { return a - b; }) : [12, 16, 20, 25];
        var minDia = Number(settings.minBarDia) || 12;
        var maxSp = Math.min(300, Math.round(3 * dMm));
        for (var i = 0; i < dias.length; i++) {
            var db = dias[i];
            if (db < minDia) continue;
            var ab = Math.PI * db * db * 0.25;
            var spRaw = (ab * 1000) / Math.max(1, astReqPerM);
            var sp = Math.min(maxSp, Math.floor(spRaw / 25) * 25);
            if (sp >= 100) {
                return { dia: db, spacing: sp, astProv: (ab * 1000) / sp, label: db + ' @ ' + sp + ' c/c' };
            }
        }
        var maxDb = dias[dias.length - 1] || 20;
        var abMax = Math.PI * maxDb * maxDb * 0.25;
        var spMin = Math.max(75, Math.floor(((abMax * 1000) / Math.max(1, astReqPerM)) / 10) * 10);
        return { dia: maxDb, spacing: spMin, astProv: (abMax * 1000) / spMin, label: maxDb + ' @ ' + spMin + ' c/c' };
    }

    // IS 456 flexure steel required (mm²/m) for factored Mu (kNm/m), b = 1000 mm, eff d (mm)
    function calcFlexureAst(muKnM, dMm, fck, fy) {
        if (muKnM <= 0 || dMm <= 0) return 0;
        var mu = muKnM * 1e6; // N-mm
        var b = 1000;
        var disc = 1 - (4.6 * mu) / (fck * b * dMm * dMm);
        if (disc <= 0.01) return -1; // Section under-deep — needs thicker footing!
        return (0.5 * fck / fy) * (1 - Math.sqrt(disc)) * b * dMm;
    }

    // Design a single Isolated Pad Footing
    function designIsolated(node, colInfo, gov, settings) {
        var fck = Number(settings.fck) || 25;
        var fy = Number(settings.fy) || 500;
        var sbc = Math.max(20, Number(settings.sbcKnM2) || 180);
        var cov = Number(settings.coverMm) || 50;
        var pedH = Math.max(0, Number(settings.pedestalHeightMm) || 0);
        var pedOff = pedH > 0 ? Math.max(0, Number(settings.pedestalOffsetMm) || 50) : 0;
        var cB = (colInfo && colInfo.bMm) ? colInfo.bMm : 400; // column width along X (mm)
        var cD = (colInfo && colInfo.dMm) ? colInfo.dMm : 400; // column depth along Z (mm)
        var pB = cB + 2 * pedOff;
        var pD = cD + 2 * pedOff;

        var pServ = Math.max(0, gov.pServ);
        var mxServ = Math.abs(gov.mxServ || 0);
        var mzServ = Math.abs(gov.mzServ || 0);
        var pFact = Math.max(0, gov.pFact);
        var mxFact = Math.abs(gov.mxFact || 0);
        var mzFact = Math.abs(gov.mzFact || 0);

        // Estimate footing + backfill weight (~10% of service load)
        var aReq = (pServ * 1.10) / sbc;
        // Proportion L/B smoothly with column aspect ratio
        var ratio = Math.max(0.75, Math.min(1.4, pB / Math.max(100, pD)));
        var L = Math.max(1.0, roundUpTo(Math.sqrt(aReq * ratio), 0.1));
        var B = Math.max(1.0, roundUpTo(Math.sqrt(aReq / ratio), 0.1));

        // Iterate L x B checking EVERY load combination until SBC & no-uplift pass!
        var combos = (gov.combos && gov.combos.length) ? gov.combos : [gov];
        var iter = 0, bCheck = null, statusSbc = 'OK';
        while (iter < 35) {
            bCheck = evaluateAllCombosBearing(combos, L, B);
            if (bCheck.qMax <= sbc && !bCheck.hasUplift) break;
            if (L <= B) L = roundUpTo(L + 0.1, 0.1);
            else B = roundUpTo(B + 0.1, 0.1);
            iter++;
        }
        var qMax = bCheck.qMax, qMin = bCheck.qMin;
        if (qMax > sbc) statusSbc = 'FAIL';

        // Iterate overall depth D checking flexure, 1-way shear & punching shear across ALL load combinations!
        var D = Math.max(Number(settings.minThkMm) || 300, 300);
        var dEff = D - cov - 14;
        var astX = 0, astZ = 0, tauV1 = 0, tauC1 = 0, tauVp = 0, tauCp = 0, shearOk = false, punchOk = false, flexOk = false;
        var projX = Math.max(0, (L * 1000 - pB) * 0.5) / 1000;
        var projZ = Math.max(0, (B * 1000 - pD) * 0.5) / 1000;
        var ks = Math.min(1.0, 0.5 + Math.min(pB, pD) / Math.max(pB, pD));
        tauCp = ks * 0.25 * Math.sqrt(fck); // N/mm² (IS 456 Cl. 31.6.3.1)

        var muX = 0, muZ = 0, sCheck = null;
        for (var di = 0; di < 24; di++) {
            dEff = D - cov - 14;
            sCheck = evaluateAllCombosStrength(combos, L, B, pB, pD, dEff);
            muX = sCheck.muX; muZ = sCheck.muZ;
            var astXRaw = calcFlexureAst(muX, dEff, fck, fy);
            var astZRaw = calcFlexureAst(muZ, dEff, fck, fy);
            flexOk = (astXRaw >= 0 && astZRaw >= 0);
            var astMinBot = 0.0017 * 1000 * D; // Bottom R/F min 0.17% of gross cross-sectional area
            astX = flexOk ? Math.max(astMinBot, astXRaw) : astMinBot;
            astZ = flexOk ? Math.max(astMinBot, astZRaw) : astMinBot;

            tauV1 = sCheck.tauV1;
            var ptMin = (Math.min(astX, astZ) / (1000 * dEff)) * 100;
            tauC1 = FootingDesign.getTauC(fck, ptMin);
            shearOk = (tauV1 <= tauC1);

            tauVp = sCheck.tauVp;
            punchOk = (tauVp <= tauCp);

            if (flexOk && shearOk && punchOk) break;
            D += 50;
        }
        var critLc = bCheck.critLcSbc || gov.lc;
        var critLcFlex = (sCheck && sCheck.critLcFlex) || critLc;
        var critLcShear = (sCheck && sCheck.critLcShear) || critLc;

        var astMinTop = 0.0012 * 1000 * D; // Top R/F min 0.12% of gross cross-sectional area
        var barsX = selectFootingBars(astX, dEff, settings);
        var barsZ = selectFootingBars(astZ, dEff, settings);
        var barsTopX = selectFootingBars(astMinTop, dEff, settings);
        var barsTopZ = selectFootingBars(astMinTop, dEff, settings);

        // Development length check (IS 456 Cl. 26.2.1)
        var tbd = fck >= 40 ? 1.9 : fck >= 35 ? 1.7 : fck >= 30 ? 1.5 : fck >= 25 ? 1.4 : 1.2;
        tbd *= 1.6; // HYSD deformed bars
        var ldMm = Math.round((0.87 * fy * Math.max(barsX.dia, barsZ.dia)) / (4 * tbd));
        var availLd = Math.max(projX, projZ) * 1000 - cov;
        var ldOk = availLd >= ldMm * 0.75; // with 90° bend anchorage allowance

        // Pedestal check (IS 456 Cl. 34.4)
        var pedBearingOk = true;
        var pedAstMm2 = 0;
        if (pedH > 0) {
            var a1 = pB * pD, a2 = cB * cD;
            var bearPerm = 0.45 * fck * Math.min(2.0, Math.sqrt(a1 / Math.max(1, a2)));
            var bearAct = (pFact * 1000) / Math.max(1, a2);
            pedBearingOk = bearAct <= bearPerm;
            pedAstMm2 = Math.round(0.0015 * a1);
        }

        // Quantities (per footing)
        var pccOff = (settings.pccOffsetMm || 100) / 1000;
        var pccThk = (settings.pccThkMm || 100) / 1000;
        var lPcc = L + 2 * pccOff;
        var bPcc = B + 2 * pccOff;
        var excVol = lPcc * bPcc * (Number(settings.footingDepthM) || 1.8);
        var pccVol = lPcc * bPcc * pccThk;
        var rccVol = L * B * (D / 1000) + (pedH > 0 ? (pB / 1000) * (pD / 1000) * (pedH / 1000) : 0);
        var shutArea = 2 * (L + B) * (D / 1000) + (pedH > 0 ? 2 * ((pB + pD) / 1000) * (pedH / 1000) : 0);

        // Reinforcement cutting lengths & weights (Bottom X/Z + Top X/Z with L-bends both ends)
        var bendAdd = Math.max(150, 8 * Math.max(barsX.dia, barsZ.dia));
        var nBarsX = Math.floor((B * 1000 - 2 * cov) / barsX.spacing) + 1;
        var cutLenX = Math.round((L * 1000 - 2 * cov) + 2 * Math.min(D - 2 * cov, bendAdd));
        var wtX = nBarsX * (cutLenX / 1000) * ((barsX.dia * barsX.dia) / 162);

        var nBarsZ = Math.floor((L * 1000 - 2 * cov) / barsZ.spacing) + 1;
        var cutLenZ = Math.round((B * 1000 - 2 * cov) + 2 * Math.min(D - 2 * cov, bendAdd));
        var wtZ = nBarsZ * (cutLenZ / 1000) * ((barsZ.dia * barsZ.dia) / 162);

        var bendTop = Math.max(150, 8 * Math.max(barsTopX.dia, barsTopZ.dia));
        var nBarsTopX = Math.floor((B * 1000 - 2 * cov) / barsTopX.spacing) + 1;
        var cutLenTopX = Math.round((L * 1000 - 2 * cov) + 2 * Math.min(D - 2 * cov, bendTop));
        var wtTopX = nBarsTopX * (cutLenTopX / 1000) * ((barsTopX.dia * barsTopX.dia) / 162);

        var nBarsTopZ = Math.floor((L * 1000 - 2 * cov) / barsTopZ.spacing) + 1;
        var cutLenTopZ = Math.round((B * 1000 - 2 * cov) + 2 * Math.min(D - 2 * cov, bendTop));
        var wtTopZ = nBarsTopZ * (cutLenTopZ / 1000) * ((barsTopZ.dia * barsTopZ.dia) / 162);

        var wtPed = pedH > 0 ? (pedAstMm2 * (pedH + 600) / 1e9) * 7850 : 0;
        var steelKg = wtX + wtZ + wtTopX + wtTopZ + wtPed;

        var ok = (statusSbc === 'OK') && flexOk && shearOk && punchOk && pedBearingOk && !gov.hasUplift;
        var note = [];
        if (statusSbc !== 'OK') note.push('SBC exceeded');
        if (gov.hasUplift) note.push('Uplift detected');
        if (!shearOk) note.push('1-way shear FAIL');
        if (!punchOk) note.push('Punching shear FAIL');
        if (!flexOk) note.push('Depth insufficient');
        if (!ldOk) note.push('Add 90° hook for Ld');
        if (!pedBearingOk) note.push('Pedestal bearing check');

        return {
            type: 'isolated',
            nodeId: node.id,
            x: node.x,
            z: node.z,
            colLabel: colInfo ? colInfo.label : '400×400',
            colBMm: cB,
            colDMm: cD,
            columns: [{ nodeId: node.id, x: node.x, z: node.z, bMm: cB, dMm: cD }],
            pedHMm: pedH,
            pedBMm: pB,
            pedDMm: pD,
            lengthM: Number(L.toFixed(2)),
            widthM: Number(B.toFixed(2)),
            depthMm: D,
            effDepthMm: Math.round(dEff),
            lc: critLc,
            critLcSbc: critLc,
            critLcFlex: critLcFlex,
            critLcShear: critLcShear,
            comboCount: combos.length,
            combos: combos,
            pServKn: Number(pServ.toFixed(1)),
            pFactKn: Number(pFact.toFixed(1)),
            mxServKnM: Number(mxServ.toFixed(1)),
            mzServKnM: Number(mzServ.toFixed(1)),
            qMaxKnM2: Number(qMax.toFixed(1)),
            qMinKnM2: Number(qMin.toFixed(1)),
            sbcKnM2: sbc,
            muXKnM: Number(muX.toFixed(1)),
            muZKnM: Number(muZ.toFixed(1)),
            astXReq: Math.round(astX),
            astZReq: Math.round(astZ),
            astTopXReq: Math.round(astMinTop),
            astTopZReq: Math.round(astMinTop),
            barsX: barsX,
            barsZ: barsZ,
            barsTopX: barsTopX,
            barsTopZ: barsTopZ,
            nBarsX: nBarsX,
            cutLenXMm: cutLenX,
            nBarsZ: nBarsZ,
            cutLenZMm: cutLenZ,
            nBarsTopX: nBarsTopX,
            cutLenTopXMm: cutLenTopX,
            nBarsTopZ: nBarsTopZ,
            cutLenTopZMm: cutLenTopZ,
            tauV1: Number(tauV1.toFixed(3)),
            tauC1: Number(tauC1.toFixed(3)),
            tauVp: Number(tauVp.toFixed(3)),
            tauCp: Number(tauCp.toFixed(3)),
            ldMm: ldMm,
            excVolM3: Number(excVol.toFixed(3)),
            pccVolM3: Number(pccVol.toFixed(3)),
            rccVolM3: Number(rccVol.toFixed(3)),
            shutAreaM2: Number(shutArea.toFixed(2)),
            steelKg: Number(steelKg.toFixed(1)),
            wtXKg: Number(wtX.toFixed(1)),
            wtZKg: Number(wtZ.toFixed(1)),
            wtTopXKg: Number(wtTopX.toFixed(1)),
            wtTopZKg: Number(wtTopZ.toFixed(1)),
            wtPedKg: Number(wtPed.toFixed(1)),
            status: ok ? 'OK' : (statusSbc === 'FAIL' || !shearOk || !punchOk || !flexOk ? 'FAIL' : 'WARN'),
            notes: note.join('; ') || 'PASS'
        };
    }

    // Design a Combined Footing for 2 adjacent support nodes
    function designCombined(f1, f2, settings) {
        var fck = Number(settings.fck) || 25;
        var fy = Number(settings.fy) || 500;
        var sbc = Math.max(20, Number(settings.sbcKnM2) || 180);
        var cov = Number(settings.coverMm) || 50;
        var span = Math.sqrt(Math.pow(f2.x - f1.x, 2) + Math.pow(f2.z - f1.z, 2)); // m
        var pServTot = f1.pServKn + f2.pServKn;
        var pFactTot = f1.pFactKn + f2.pFactKn;
        var aReq = (pServTot * 1.10) / sbc;
        var xBar = pServTot > 0 ? (f2.pServKn * span) / pServTot : span * 0.5;
        var L = Math.max(span + 1.0, roundUpTo(2 * Math.max(xBar, span - xBar) + 0.6, 0.1));
        var B = Math.max(1.2, roundUpTo(aReq / L, 0.1));
        // Concurrent combined footing load-case envelope (sum f1 + f2 vectors per matching L/C)
        var c1List = Array.isArray(f1.combos) ? f1.combos : [];
        var c2ByLc = Object.create(null);
        (Array.isArray(f2.combos) ? f2.combos : []).forEach(function (c) { c2ByLc[c.lc] = c; });
        var combCombos = [];
        c1List.forEach(function (c1) {
            var c2 = c2ByLc[c1.lc];
            if (!c2) return;
            combCombos.push({
                lc: c1.lc,
                pServ: c1.pServ + c2.pServ,
                pFact: c1.pFact + c2.pFact,
                mxServ: c1.mxServ + c2.mxServ,
                mzServ: c1.mzServ + c2.mzServ + (c2.pServ - c1.pServ) * span * 0.25,
                mxFact: c1.mxFact + c2.mxFact,
                mzFact: c1.mzFact + c2.mzFact + (c2.pFact - c1.pFact) * span * 0.25
            });
        });
        var bComb = combCombos.length ? evaluateAllCombosBearing(combCombos, L, B) : { qMax: pServTot / (L * B), qMin: (pServTot / (L * B)) * 0.85, critLcSbc: f1.lc };
        var qMax = bComb.qMax;
        while ((qMax > sbc || bComb.hasUplift) && B < 10) {
            B = roundUpTo(B + 0.1, 0.1);
            bComb = combCombos.length ? evaluateAllCombosBearing(combCombos, L, B) : { qMax: pServTot / (L * B), qMin: (pServTot / (L * B)) * 0.85, critLcSbc: f1.lc };
            qMax = bComb.qMax;
        }
        var critCombLc = bComb.critLcSbc || f1.lc;

        // Longitudinal hogging & sagging moments (approximate uniform soil pressure)
        var wu = pFactTot / L; // kN/m
        var oHang = Math.max(0.4, (L - span) * 0.5);
        var muHog = Math.max(0, (wu * span * span) / 8 - (Math.min(f1.pFactKn, f2.pFactKn) * oHang * 0.5));
        var muSag = Math.max(0, Math.max(f1.pFactKn, f2.pFactKn) * (oHang * 0.5));
        var muTrans = (pFactTot / (L * B)) * Math.pow((B - Math.max(f1.colDMm, f2.colDMm) / 1000) * 0.5, 2) * 0.5;

        var D = Math.max(Number(settings.minThkMm) || 400, 450);
        var dEff = D - cov - 16;
        var astLong = 0, astTrans = 0, tauV = 0, tauC = 0, shearOk = false, flexOk = false;
        for (var i = 0; i < 20; i++) {
            dEff = D - cov - 16;
            var aL = calcFlexureAst(Math.max(muHog, muSag) / B, dEff, fck, fy);
            var aT = calcFlexureAst(muTrans, dEff, fck, fy);
            flexOk = (aL >= 0 && aT >= 0);
            var aMinBot = 0.0017 * 1000 * D; // Bottom R/F min 0.17% of gross cross-sectional area
            var aMinTop = 0.0012 * 1000 * D; // Top R/F min 0.12% of gross cross-sectional area
            astLong = flexOk ? Math.max(aMinBot, aL) : aMinBot;
            astTrans = flexOk ? Math.max(aMinBot, aT) : aMinBot;
            var astTopLong = flexOk ? Math.max(aMinTop, calcFlexureAst(muHog / B, dEff, fck, fy)) : aMinTop;
            var astTopTrans = aMinTop;
            var vuMax = Math.max(f1.pFactKn, f2.pFactKn) * 0.55 * 1000;
            tauV = vuMax / (B * 1000 * dEff);
            tauC = FootingDesign.getTauC(fck, (astLong / (1000 * dEff)) * 100);
            shearOk = (tauV <= tauC);
            if (flexOk && shearOk) break;
            D += 50;
        }
        var barsX = selectFootingBars(astLong, dEff, settings);
        var barsZ = selectFootingBars(astTrans, dEff, settings);
        var barsTopX = selectFootingBars(astTopLong, dEff, settings);
        var barsTopZ = selectFootingBars(astTopTrans, dEff, settings);

        var pccOff = (settings.pccOffsetMm || 100) / 1000;
        var pccThk = (settings.pccThkMm || 100) / 1000;
        var excVol = (L + 2 * pccOff) * (B + 2 * pccOff) * (Number(settings.footingDepthM) || 1.8);
        var pccVol = (L + 2 * pccOff) * (B + 2 * pccOff) * pccThk;
        var rccVol = L * B * (D / 1000);
        var shutArea = 2 * (L + B) * (D / 1000);

        // Separate Bottom X/Z & Top X/Z mesh steel for combined footing
        var nX = Math.floor((B * 1000 - 2 * cov) / barsX.spacing) + 1;
        var cutX = Math.round((L * 1000 - 2 * cov) + 2 * Math.min(D - 2 * cov, 200));
        var nZ = Math.floor((L * 1000 - 2 * cov) / barsZ.spacing) + 1;
        var cutZ = Math.round((B * 1000 - 2 * cov) + 2 * Math.min(D - 2 * cov, 200));
        var wtX = nX * (cutX / 1000) * ((barsX.dia * barsX.dia) / 162);
        var wtZ = nZ * (cutZ / 1000) * ((barsZ.dia * barsZ.dia) / 162);

        var nTopX = Math.floor((B * 1000 - 2 * cov) / barsTopX.spacing) + 1;
        var cutTopX = Math.round((L * 1000 - 2 * cov) + 2 * Math.min(D - 2 * cov, 200));
        var nTopZ = Math.floor((L * 1000 - 2 * cov) / barsTopZ.spacing) + 1;
        var cutTopZ = Math.round((B * 1000 - 2 * cov) + 2 * Math.min(D - 2 * cov, 200));
        var wtTopX = nTopX * (cutTopX / 1000) * ((barsTopX.dia * barsTopX.dia) / 162);
        var wtTopZ = nTopZ * (cutTopZ / 1000) * ((barsTopZ.dia * barsTopZ.dia) / 162);

        var spanX = Math.abs(f2.x - f1.x);
        var spanZ = Math.abs(f2.z - f1.z);
        var alongZ = (spanZ > spanX);
        var padX = alongZ ? B : L;
        var padZ = alongZ ? L : B;
        var f1Cols = Array.isArray(f1.columns) ? f1.columns : [{ nodeId: f1.nodeId, x: f1.x, z: f1.z, bMm: f1.colBMm, dMm: f1.colDMm }];
        var f2Cols = Array.isArray(f2.columns) ? f2.columns : [{ nodeId: f2.nodeId, x: f2.x, z: f2.z, bMm: f2.colBMm, dMm: f2.colDMm }];

        return {
            type: 'combined',
            nodeId: f1.nodeId + ' + ' + f2.nodeId,
            nodeIds: [f1.nodeId, f2.nodeId],
            x: (f1.x + f2.x) * 0.5,
            z: (f1.z + f2.z) * 0.5,
            colLabel: f1.colLabel + ' & ' + f2.colLabel,
            colBMm: Math.max(f1.colBMm, f2.colBMm),
            colDMm: Math.max(f1.colDMm, f2.colDMm),
            columns: f1Cols.concat(f2Cols),
            pedHMm: 0,
            lengthM: Number(padX.toFixed(2)),
            widthM: Number(padZ.toFixed(2)),
            depthMm: D,
            effDepthMm: Math.round(dEff),
            lc: critCombLc,
            critLcSbc: critCombLc,
            critLcFlex: critCombLc,
            critLcShear: critCombLc,
            comboCount: combCombos.length || 1,
            combos: combCombos,
            pServKn: Number(pServTot.toFixed(1)),
            pFactKn: Number(pFactTot.toFixed(1)),
            qMaxKnM2: Number(qMax.toFixed(1)),
            qMinKnM2: Number((qMax * 0.85).toFixed(1)),
            sbcKnM2: sbc,
            muXKnM: Number(Math.max(muHog, muSag).toFixed(1)),
            muZKnM: Number(muTrans.toFixed(1)),
            astXReq: Math.round(astLong),
            astZReq: Math.round(astTrans),
            astTopXReq: Math.round(astTopLong),
            astTopZReq: Math.round(astTopTrans),
            barsX: barsX,
            barsZ: barsZ,
            barsTopX: barsTopX,
            barsTopZ: barsTopZ,
            nBarsX: nX,
            cutLenXMm: cutX,
            nBarsZ: nZ,
            cutLenZMm: cutZ,
            nBarsTopX: nTopX,
            cutLenTopXMm: cutTopX,
            nBarsTopZ: nTopZ,
            cutLenTopZMm: cutTopZ,
            tauV1: Number(tauV.toFixed(3)),
            tauC1: Number(tauC.toFixed(3)),
            tauVp: 0,
            tauCp: 0,
            excVolM3: Number(excVol.toFixed(3)),
            pccVolM3: Number(pccVol.toFixed(3)),
            rccVolM3: Number(rccVol.toFixed(3)),
            shutAreaM2: Number(shutArea.toFixed(2)),
            steelKg: Number((wtX + wtZ + wtTopX + wtTopZ).toFixed(1)),
            wtXKg: Number(wtX.toFixed(1)),
            wtZKg: Number(wtZ.toFixed(1)),
            wtTopXKg: Number(wtTopX.toFixed(1)),
            wtTopZKg: Number(wtTopZ.toFixed(1)),
            wtPedKg: 0,
            status: (qMax <= sbc && flexOk && shearOk) ? 'OK' : 'WARN',
            notes: 'Combined footing (top & bot mesh)' + ((qMax <= sbc && flexOk && shearOk) ? '' : ' — review')
        };
    }

    // Group identical footings into F1, F2, ... / CF1, CF2, ... schedule marks
    function assignFootingMarks(items) {
        var sigMap = Object.create(null);
        var fSeq = 0, cSeq = 0;
        items.sort(function (a, b) {
            if (a.type !== b.type) return a.type === 'isolated' ? -1 : 1;
            return (a.lengthM * a.widthM * a.depthMm) - (b.lengthM * b.widthM * b.depthMm);
        });
        items.forEach(function (it) {
            var sig = [it.type, it.lengthM.toFixed(2), it.widthM.toFixed(2), it.depthMm, it.barsTopX.label, it.barsTopZ.label, it.barsX.label, it.barsZ.label].join('|');
            if (!sigMap[sig]) {
                sigMap[sig] = it.type === 'combined' ? ('CF' + (++cSeq)) : ('F' + (++fSeq));
            }
            it.mark = sigMap[sig];
        });
        // Schedule summary grouped by mark
        var grp = Object.create(null);
        items.forEach(function (it) {
            if (!grp[it.mark]) {
                grp[it.mark] = {
                    mark: it.mark, type: it.type, count: 0, nodeIds: [],
                    lengthM: it.lengthM, widthM: it.widthM, depthMm: it.depthMm,
                    barsTopX: it.barsTopX.label, barsTopZ: it.barsTopZ.label,
                    barsX: it.barsX.label, barsZ: it.barsZ.label,
                    critLc: it.lc,
                    pServMax: 0, qMax: 0, status: 'OK',
                    excVolM3: 0, pccVolM3: 0, rccVolM3: 0, shutAreaM2: 0, steelKg: 0
                };
            }
            var g = grp[it.mark];
            g.count++;
            g.nodeIds.push(it.nodeId);
            g.pServMax = Math.max(g.pServMax, it.pServKn);
            if (it.qMaxKnM2 > g.qMax) { g.qMax = it.qMaxKnM2; g.critLc = it.lc; }
            if (it.status === 'FAIL') g.status = 'FAIL';
            else if (it.status === 'WARN' && g.status !== 'FAIL') g.status = 'WARN';
            g.excVolM3 += it.excVolM3;
            g.pccVolM3 += it.pccVolM3;
            g.rccVolM3 += it.rccVolM3;
            g.shutAreaM2 += it.shutAreaM2;
            g.steelKg += it.steelKg;
        });
        return Object.keys(grp).sort(function (a, b) {
            return a.localeCompare(b, undefined, { numeric: true });
        }).map(function (k) { return grp[k]; });
    }

    // Check ALL footing pairs for RCC pad fouling (overlap) or PCC blinding fouling / tight excavation gap
    FootingDesign.checkFouling = function (items, pccOffsetMm, minClearM) {
        var list = Array.isArray(items) ? items : [];
        var pccOffM = (Number(pccOffsetMm) || 100) / 1000;
        var minGap = (minClearM !== undefined) ? Number(minClearM) : 0.10;
        var pairs = [];
        for (var i = 0; i < list.length; i++) {
            var a = list[i];
            for (var j = i + 1; j < list.length; j++) {
                var b = list[j];
                var dx = Math.abs(a.x - b.x);
                var dz = Math.abs(a.z - b.z);
                var gapX = dx - (a.lengthM + b.lengthM) * 0.5;
                var gapZ = dz - (a.widthM + b.widthM) * 0.5;
                var pccGapX = gapX - 2 * pccOffM;
                var pccGapZ = gapZ - 2 * pccOffM;
                var rccOverlap = (gapX < -0.001 && gapZ < -0.001);
                var pccOverlap = (!rccOverlap && pccGapX < -0.001 && pccGapZ < -0.001);
                var tightGap = (!rccOverlap && !pccOverlap && Math.max(gapX, gapZ) < minGap && gapX < 0.25 && gapZ < 0.25);
                if (!rccOverlap && !pccOverlap && !tightGap) continue;
                var ovXMm = rccOverlap ? Math.round(-gapX * 1000) : (pccOverlap ? Math.round(-pccGapX * 1000) : 0);
                var ovZMm = rccOverlap ? Math.round(-gapZ * 1000) : (pccOverlap ? Math.round(-pccGapZ * 1000) : 0);
                var clrMm = Math.round(Math.max(gapX, gapZ) * 1000);
                var severity = rccOverlap ? 'FAIL' : 'WARN';
                var nA = Array.isArray(a.nodeIds) ? a.nodeIds[0] : a.nodeId;
                var nB = Array.isArray(b.nodeIds) ? b.nodeIds[0] : b.nodeId;
                var pairKey = (isFinite(Number(nA)) && isFinite(Number(nB)))
                    ? (Number(nA) <= Number(nB) ? (nA + '-' + nB) : (nB + '-' + nA))
                    : '';
                var msg = rccOverlap
                    ? ('RCC OVERLAP between ' + a.mark + ' (N' + a.nodeId + ') & ' + b.mark + ' (N' + b.nodeId + ') by ' + ovXMm + '×' + ovZMm + ' mm — COMBINE!')
                    : (pccOverlap
                        ? ('PCC blinding overlap between ' + a.mark + ' (N' + a.nodeId + ') & ' + b.mark + ' (N' + b.nodeId + ') — consider combining.')
                        : ('Tight gap (' + clrMm + ' mm) between ' + a.mark + ' (N' + a.nodeId + ') & ' + b.mark + ' (N' + b.nodeId + ').'));
                pairs.push({
                    aMark: a.mark, bMark: b.mark,
                    aNode: a.nodeId, bNode: b.nodeId,
                    ax: a.x, az: a.z, bx: b.x, bz: b.z,
                    aL: a.lengthM, aB: a.widthM, bL: b.lengthM, bB: b.widthM,
                    minX: Math.min(a.x - a.lengthM * 0.5, b.x - b.lengthM * 0.5),
                    maxX: Math.max(a.x + a.lengthM * 0.5, b.x + b.lengthM * 0.5),
                    minZ: Math.min(a.z - a.widthM * 0.5, b.z - b.widthM * 0.5),
                    maxZ: Math.max(a.z + a.widthM * 0.5, b.z + b.widthM * 0.5),
                    overlapXMm: ovXMm, overlapZMm: ovZMm, clearGapMm: clrMm,
                    severity: severity, pairKey: pairKey, message: msg
                });
            }
        }
        return pairs;
    };

    // Apply user inline overrides { [nodeId]: { L, B, D, topX, topZ, botX, botZ } }
    // and RE-RUN full IS 456 bearing, flexure, min steel (0.12% top / 0.17% bot),
    // one-way shear, punching shear, quantities, BBS & status checks!
    function applyFootingOverrides(items, overrides, settings) {
        if (!overrides) return;
        var cov = Number(settings.coverMm) || 50;
        var fck = Number(settings.fck) || 25;
        var fy = Number(settings.fy) || 500;
        var sbc = Number(settings.sbcKnM2) || 180;
        var pccOff = (Number(settings.pccOffsetMm) || 100) / 1000;
        var pccThk = (Number(settings.pccThkMm) || 100) / 1000;
        var depthM = Number(settings.footingDepthM) || 1.8;

        items.forEach(function (it) {
            var ov = overrides[String(it.nodeId)] || null;
            if (!ov) return;
            var sizeChanged = false;
            var barChanged = false;

            if (ov.L !== undefined && isFinite(Number(ov.L)) && Number(ov.L) >= 0.5) { it.lengthM = Number(Number(ov.L).toFixed(2)); sizeChanged = true; }
            if (ov.B !== undefined && isFinite(Number(ov.B)) && Number(ov.B) >= 0.5) { it.widthM = Number(Number(ov.B).toFixed(2)); sizeChanged = true; }
            if (ov.D !== undefined && isFinite(Number(ov.D)) && Number(ov.D) >= 150) { it.depthMm = Math.round(Number(ov.D)); sizeChanged = true; }

            var L = it.lengthM, B = it.widthM, D = it.depthMm;
            var dEff = Math.max(80, D - cov - 14);
            it.effDepthMm = Math.round(dEff);

            // Recompute bearing pressure, moments, min steel & shear across ALL load combinations
            var combosOv = (Array.isArray(it.combos) && it.combos.length) ? it.combos : null;
            var qMax, qMin;
            if (combosOv) {
                var bcOv = evaluateAllCombosBearing(combosOv, L, B);
                qMax = bcOv.qMax; qMin = bcOv.qMin;
                it.lc = bcOv.critLcSbc || it.lc;
                it.critLcSbc = bcOv.critLcSbc || it.lc;
            } else {
                var A = Math.max(0.01, L * B), zx = (B * L * L) / 6, zz = (L * B * B) / 6;
                var mxS = Math.abs(it.mxServKnM || 0), mzS = Math.abs(it.mzServKnM || 0);
                qMax = (it.pServKn / A) + (mzS / zx) + (mxS / zz);
                qMin = (it.pServKn / A) - (mzS / zx) - (mxS / zz);
            }
            it.qMaxKnM2 = Number(qMax.toFixed(1));
            it.qMinKnM2 = Number(qMin.toFixed(1));

            var pB = it.pedBMm || it.colBMm || 400;
            var pD = it.pedDMm || it.colDMm || 400;
            var A2 = Math.max(0.01, L * B);
            var qNetFact = it.pFactKn / A2;
            var projX = Math.max(0, (L * 1000 - pB) * 0.5) / 1000;
            var projZ = Math.max(0, (B * 1000 - pD) * 0.5) / 1000;
            var scOv = (combosOv && it.type === 'isolated') ? evaluateAllCombosStrength(combosOv, L, B, pB, pD, dEff) : null;
            var muX = scOv ? scOv.muX : (it.type === 'combined' ? it.muXKnM : (qNetFact * projX * projX * 0.5));
            var muZ = scOv ? scOv.muZ : (it.type === 'combined' ? it.muZKnM : (qNetFact * projZ * projZ * 0.5));
            if (scOv) { it.critLcFlex = scOv.critLcFlex || it.critLcFlex; it.critLcShear = scOv.critLcShear || it.critLcShear; }
            it.muXKnM = Number(muX.toFixed(1));
            it.muZKnM = Number(muZ.toFixed(1));

            var astMinBot = 0.0017 * 1000 * D;
            var astMinTop = 0.0012 * 1000 * D;
            var astXRaw = calcFlexureAst(it.type === 'combined' ? (muX / B) : muX, dEff, fck, fy);
            var astZRaw = calcFlexureAst(muZ, dEff, fck, fy);
            var flexOk = (astXRaw >= 0 && astZRaw >= 0);
            it.astXReq = Math.round(flexOk ? Math.max(astMinBot, astXRaw) : astMinBot);
            it.astZReq = Math.round(flexOk ? Math.max(astMinBot, astZRaw) : astMinBot);
            it.astTopXReq = Math.round(astMinTop);
            it.astTopZReq = Math.round(astMinTop);

            // Apply optional manual bar overrides (otherwise keep existing bar specs & re-check against new req Ast)
            function applyLayer(field, propBars, propN, propCut, propWt, isX) {
                if (ov[field]) {
                    var parsed = FootingDesign.parseBarSpacing(ov[field]);
                    if (parsed) { it[propBars] = parsed; barChanged = true; }
                }
                var bSpec = it[propBars];
                if (!bSpec) return;
                var spanDistMm = (isX ? B : L) * 1000 - 2 * cov;
                var spanLenMm = (isX ? L : B) * 1000 - 2 * cov;
                var n = Math.max(2, Math.floor(spanDistMm / bSpec.spacing) + 1);
                var bend = Math.max(150, 8 * bSpec.dia);
                var cut = Math.round(spanLenMm + 2 * Math.min(D - 2 * cov, bend));
                it[propN] = n;
                it[propCut] = cut;
                it[propWt] = Number((n * (cut / 1000) * ((bSpec.dia * bSpec.dia) / 162)).toFixed(1));
            }
            applyLayer('topX', 'barsTopX', 'nBarsTopX', 'cutLenTopXMm', 'wtTopXKg', true);
            applyLayer('topZ', 'barsTopZ', 'nBarsTopZ', 'cutLenTopZMm', 'wtTopZKg', false);
            applyLayer('botX', 'barsX', 'nBarsX', 'cutLenXMm', 'wtXKg', true);
            applyLayer('botZ', 'barsZ', 'nBarsZ', 'cutLenZMm', 'wtZKg', false);

            // Recompute one-way & two-way punching shear
            var dM = dEff / 1000;
            var sX = Math.max(0, projX - dM), sZ = Math.max(0, projZ - dM);
            var tauV1 = scOv ? scOv.tauV1 : (it.type === 'combined' ? (it.pFactKn * 0.28 * 1000 / (B * 1000 * dEff)) : (Math.max(qNetFact * sX, qNetFact * sZ) * 1000 / (1000 * dEff)));
            var ptMin = (Math.min(it.barsX.astProv, it.barsZ.astProv) / (1000 * dEff)) * 100;
            var tauC1 = FootingDesign.getTauC(fck, ptMin);
            it.tauV1 = Number(tauV1.toFixed(3));
            it.tauC1 = Number(tauC1.toFixed(3));
            var shearOk = (tauV1 <= tauC1);

            var punchOk = true;
            if (it.type === 'isolated') {
                var ks = Math.min(1.0, 0.5 + Math.min(pB, pD) / Math.max(pB, pD));
                var tauCp = ks * 0.25 * Math.sqrt(fck);
                var bPer = (pB + dEff) / 1000, dPer = (pD + dEff) / 1000;
                var vuP = Math.max(0, it.pFactKn - qNetFact * bPer * dPer) * 1000;
                var tauVp = scOv ? scOv.tauVp : (vuP / Math.max(1, 2 * (bPer + dPer) * 1000 * dEff));
                it.tauVp = Number(tauVp.toFixed(3));
                it.tauCp = Number(tauCp.toFixed(3));
                punchOk = (tauVp <= tauCp);
            }

            // Recompute quantities
            var lPcc = L + 2 * pccOff, bPcc = B + 2 * pccOff;
            var pedH = it.pedHMm || 0;
            it.excVolM3 = Number((lPcc * bPcc * depthM).toFixed(3));
            it.pccVolM3 = Number((lPcc * bPcc * pccThk).toFixed(3));
            it.rccVolM3 = Number((A * (D / 1000) + (pedH > 0 ? (pB / 1000) * (pD / 1000) * (pedH / 1000) : 0)).toFixed(3));
            it.shutAreaM2 = Number((2 * (L + B) * (D / 1000) + (pedH > 0 ? 2 * ((pB + pD) / 1000) * (pedH / 1000) : 0)).toFixed(2));
            it.steelKg = Number(((it.wtXKg || 0) + (it.wtZKg || 0) + (it.wtTopXKg || 0) + (it.wtTopZKg || 0) + (it.wtPedKg || 0)).toFixed(1));

            // Recompute status & notes cleanly
            var sbcOk = (qMax <= sbc);
            var noUplift = (qMin >= -0.001);
            var notes = [];
            if (!sbcOk) notes.push('SBC exceeded');
            if (!noUplift) notes.push('Uplift detected');
            if (!flexOk) notes.push('Depth insufficient');
            if (!shearOk) notes.push('1-way shear FAIL');
            if (!punchOk) notes.push('Punching shear FAIL');
            if (it.barsTopX.astProv + 0.5 < it.astTopXReq) notes.push('Top X < min');
            if (it.barsTopZ.astProv + 0.5 < it.astTopZReq) notes.push('Top Z < min');
            if (it.barsX.astProv + 0.5 < it.astXReq) notes.push('Bot X < req');
            if (it.barsZ.astProv + 0.5 < it.astZReq) notes.push('Bot Z < req');

            var allOk = sbcOk && noUplift && flexOk && shearOk && punchOk &&
                it.barsTopX.astProv + 0.5 >= it.astTopXReq && it.barsTopZ.astProv + 0.5 >= it.astTopZReq &&
                it.barsX.astProv + 0.5 >= it.astXReq && it.barsZ.astProv + 0.5 >= it.astZReq;
            it.isOverride = Boolean(sizeChanged || barChanged);
            it.status = allOk ? 'OK' : 'FAIL';
            it.notes = notes.join('; ') || (it.type === 'combined' ? 'Combined footing (OK)' : 'PASS');
        });
    }

    // Main entry point: design all footings from geometry + .ANL text (optional 4th arg: userOverrides)
    FootingDesign.runDesign = function (geometry, anlText, userSettings, userOverrides) {
        var settings = Object.assign({}, FootingDesign.defaultSettings(), userSettings || {});
        var parsed = FootingDesign.parseSupportReactions(anlText || '');
        var toM = (geometry && geometry.unit && /MM/i.test(geometry.unit)) ? 0.001 : 1.0;

        // Collect support nodes (base nodes from geometry, or keys from parsed reactions)
        var supportMap = Object.create(null);
        var minY = Infinity;
        if (geometry && geometry.nodes) {
            Object.keys(geometry.nodes).forEach(function (nid) {
                var n = geometry.nodes[nid];
                if (n && isFinite(n.y)) minY = Math.min(minY, n.y);
            });
            Object.keys(geometry.nodes).forEach(function (nid) {
                var n = geometry.nodes[nid];
                if (n && Math.abs(n.y - minY) <= (toM === 0.001 ? 50 : 0.05)) {
                    supportMap[nid] = { id: parseInt(nid, 10), x: n.x * toM, z: n.z * toM };
                }
            });
        }
        // Build column size lookup per support node (supports both Array and Object map geometry.members)
        var colInfoMap = Object.create(null);
        var memList = [];
        if (geometry && geometry.members) {
            memList = Array.isArray(geometry.members)
                ? geometry.members
                : Object.keys(geometry.members).map(function (k) { return geometry.members[k]; });
        }
        memList.forEach(function (m) {
            if (!m || (m.kind !== 'column' && m.classification !== 'column')) return;
            [m.n1, m.n2].forEach(function (nid) {
                if (supportMap[nid] && !colInfoMap[nid]) {
                    var bMm = Math.round(Number(m.bMm || m.widthMm || m.zdMm || m.ydMm || 400));
                    var dMm = Math.round(Number(m.dMm || m.depthMm || m.ydMm || m.zdMm || 400));
                    colInfoMap[nid] = { bMm: bMm, dMm: dMm, label: bMm + '×' + dMm };
                }
            });
        });

        // If ANL has reaction nodes not in supportMap, include them
        var reactNodeIds = Object.keys(parsed.nodes);
        reactNodeIds.forEach(function (nid) {
            if (!supportMap[nid]) {
                var gn = (geometry && geometry.nodes && geometry.nodes[nid]) || null;
                supportMap[nid] = { id: parseInt(nid, 10), x: gn ? gn.x * toM : 0, z: gn ? gn.z * toM : 0 };
            }
        });

        var hasAnlReactions = reactNodeIds.length > 0;
        var comboLoadCases = parsed.loadCases.filter(function (lc) { return lc >= 100; });
        var onlyPrimaryLoads = (hasAnlReactions && comboLoadCases.length === 0);
        var isoItems = [];
        Object.keys(supportMap).sort(function (a, b) { return (+a) - (+b); }).forEach(function (nid) {
            var nd = supportMap[nid];
            var rList = parsed.nodes[nid] || null;
            var gov = rList ? getGoverningReactions(rList, settings) : null;
            if (!gov) {
                // Skip nodes without reactions when ANL reactions exist; otherwise provide zero-warning empty state
                return;
            }
            isoItems.push(designIsolated(nd, colInfoMap[nid] || null, gov, settings));
        });

        // Combined footing detection (manual pairs + auto-overlap)
        var used = Object.create(null);
        var finalItems = [];
        var pairList = [];
        if (settings.manualPairs && String(settings.manualPairs).trim()) {
            String(settings.manualPairs).split(',').forEach(function (tok) {
                var m = tok.trim().match(/^(\d+)\s*[-+]\s*(\d+)$/);
                if (m) pairList.push([parseInt(m[1], 10), parseInt(m[2], 10)]);
            });
        }
        pairList.forEach(function (pr) {
            var f1 = isoItems.find(function (x) { return x.nodeId === pr[0] && !used[x.nodeId]; });
            var f2 = isoItems.find(function (x) { return x.nodeId === pr[1] && !used[x.nodeId]; });
            if (f1 && f2) {
                used[f1.nodeId] = true; used[f2.nodeId] = true;
                finalItems.push(designCombined(f1, f2, settings));
            }
        });
        if (settings.autoCombineOverlap) {
            for (var i = 0; i < isoItems.length; i++) {
                var a = isoItems[i];
                if (used[a.nodeId]) continue;
                var overlapIdx = -1;
                for (var j = i + 1; j < isoItems.length; j++) {
                    var b = isoItems[j];
                    if (used[b.nodeId]) continue;
                    var dx = Math.abs(a.x - b.x), dz = Math.abs(a.z - b.z);
                    if (dx < (a.lengthM + b.lengthM) * 0.5 && dz < (a.widthM + b.widthM) * 0.5) {
                        overlapIdx = j; break;
                    }
                }
                if (overlapIdx >= 0) {
                    var bb = isoItems[overlapIdx];
                    used[a.nodeId] = true; used[bb.nodeId] = true;
                    finalItems.push(designCombined(a, bb, settings));
                }
            }
        }
        isoItems.forEach(function (it) { if (!used[it.nodeId]) finalItems.push(it); });
        applyFootingOverrides(finalItems, userOverrides, settings);

        var schedule = assignFootingMarks(finalItems);
        var foulingPairs = FootingDesign.checkFouling(finalItems, settings.pccOffsetMm, 0.10);
        // Flag fouling warnings directly on the individual footing rows
        foulingPairs.forEach(function (fp) {
            finalItems.forEach(function (it) {
                if (it.nodeId === fp.aNode || it.nodeId === fp.bNode) {
                    if (fp.severity === 'FAIL') it.status = 'FAIL';
                    else if (it.status === 'OK') it.status = 'WARN';
                    var tag = fp.severity === 'FAIL' ? ('FOULING w/ ' + (it.nodeId === fp.aNode ? fp.bMark : fp.aMark)) : ('PCC close to ' + (it.nodeId === fp.aNode ? fp.bMark : fp.aMark));
                    it.notes = (it.notes && it.notes !== 'PASS') ? (it.notes + '; ' + tag) : tag;
                }
            });
        });
        var boq = { excVolM3: 0, pccVolM3: 0, rccVolM3: 0, shutAreaM2: 0, steelKg: 0 };
        finalItems.forEach(function (it) {
            boq.excVolM3 += it.excVolM3;
            boq.pccVolM3 += it.pccVolM3;
            boq.rccVolM3 += it.rccVolM3;
            boq.shutAreaM2 += it.shutAreaM2;
            boq.steelKg += it.steelKg;
        });

        var bbsRows = [];
        finalItems.forEach(function (it) {
            bbsRows.push({
                mark: it.mark, nodeId: it.nodeId, part: 'Top X', shape: 'L1 (90° bend)',
                dia: it.barsTopX.dia, count: it.nBarsTopX, cutLenMm: it.cutLenTopXMm,
                totalLenM: Number((it.nBarsTopX * it.cutLenTopXMm / 1000).toFixed(2)),
                weightKg: it.wtTopXKg
            });
            bbsRows.push({
                mark: it.mark, nodeId: it.nodeId, part: 'Top Z', shape: 'L1 (90° bend)',
                dia: it.barsTopZ.dia, count: it.nBarsTopZ, cutLenMm: it.cutLenTopZMm,
                totalLenM: Number((it.nBarsTopZ * it.cutLenTopZMm / 1000).toFixed(2)),
                weightKg: it.wtTopZKg
            });
            bbsRows.push({
                mark: it.mark, nodeId: it.nodeId, part: 'Bottom X', shape: 'L1 (90° bend)',
                dia: it.barsX.dia, count: it.nBarsX, cutLenMm: it.cutLenXMm,
                totalLenM: Number((it.nBarsX * it.cutLenXMm / 1000).toFixed(2)),
                weightKg: it.wtXKg
            });
            bbsRows.push({
                mark: it.mark, nodeId: it.nodeId, part: 'Bottom Z', shape: 'L1 (90° bend)',
                dia: it.barsZ.dia, count: it.nBarsZ, cutLenMm: it.cutLenZMm,
                totalLenM: Number((it.nBarsZ * it.cutLenZMm / 1000).toFixed(2)),
                weightKg: it.wtZKg
            });
            if (it.wtPedKg > 0) {
                bbsRows.push({
                    mark: it.mark, nodeId: it.nodeId, part: 'Pedestal Main', shape: 'L1 (Starter)',
                    dia: 12, count: Math.max(4, Math.ceil((0.0015 * it.pedBMm * it.pedDMm) / 113)),
                    cutLenMm: it.pedHMm + 600,
                    totalLenM: Number((it.wtPedKg / ((12 * 12) / 162)).toFixed(2)),
                    weightKg: it.wtPedKg
                });
            }
        });

        return {
            hasAnlReactions: hasAnlReactions,
            onlyPrimaryLoads: onlyPrimaryLoads,
            reactionRowCount: parsed.count,
            loadCases: comboLoadCases,
            allLoadCases: parsed.loadCases,
            settings: settings,
            items: finalItems,
            schedule: schedule,
            foulingPairs: foulingPairs,
            bbsRows: bbsRows,
            boq: {
                excVolM3: Number(boq.excVolM3.toFixed(2)),
                pccVolM3: Number(boq.pccVolM3.toFixed(2)),
                rccVolM3: Number(boq.rccVolM3.toFixed(2)),
                shutAreaM2: Number(boq.shutAreaM2.toFixed(2)),
                steelKg: Number(boq.steelKg.toFixed(1))
            },
            summary: {
                total: finalItems.length,
                isolated: finalItems.filter(function (x) { return x.type === 'isolated'; }).length,
                combined: finalItems.filter(function (x) { return x.type === 'combined'; }).length,
                fouling: foulingPairs.length,
                pass: finalItems.filter(function (x) { return x.status === 'OK'; }).length,
                warn: finalItems.filter(function (x) { return x.status === 'WARN'; }).length,
                fail: finalItems.filter(function (x) { return x.status === 'FAIL'; }).length
            }
        };
    };

    FootingDesign.fmt = fmt;
    global.FootingDesign = FootingDesign;
})(typeof window !== 'undefined' ? window : globalThis);
