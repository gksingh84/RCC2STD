/*
 * compliance_checks.js — Offline IS 1893:2016 & IS 13920:2016 Post-Analysis Compliance Dashboard
 * Parses uploaded STAAD.Pro .ANL output + active Tab 8 Design Summary rows to check:
 *  1. Storey Drift Check (IS 1893:2016 Cl. 7.11.1): Δ / h <= 0.004
 *  2. Modal Mass Participation Check (IS 1893:2016 Cl. 7.7.5.2): ΣM >= 90% in X & Z
 *  3. Strong-Column / Weak-Beam Check (IS 13920:2016 Cl. 7.2.1): ΣMc >= 1.4 × ΣMb at joints
 */
(function (global) {
    'use strict';

    var ComplianceChecks = {};

    // Parse STAAD.Pro JOINT DISPLACEMENTS table from .ANL text
    ComplianceChecks.parseJointDisplacements = function (anlText) {
        var text = String(anlText || '');
        var rows = []; // { nodeId, lc, tx, ty, tz } in mm
        if (!text) return rows;
        var lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
        var inTable = false, curNode = null, scaleMm = 1.0;

        for (var i = 0; i < lines.length; i++) {
            var line = lines[i];
            if (/JOINT\s+DISPLACEMENTS/i.test(line)) { inTable = true; curNode = null; continue; }
            if (!inTable) continue;
            var up = line.toUpperCase();
            if (/UNIT\s*[-:]*\s*([A-Z]+)/.test(up)) {
                var u = up.match(/UNIT\s*[-:]*\s*([A-Z]+)/);
                if (u) {
                    if (u[1] === 'MM') scaleMm = 1.0;
                    else if (u[1] === 'CM') scaleMm = 10.0;
                    else if (u[1] === 'M' || u[1] === 'METE') scaleMm = 1000.0;
                    else if (u[1] === 'IN' || u[1] === 'INCH') scaleMm = 25.4;
                }
                continue;
            }
            if (/SUPPORT REACTIONS|MEMBER FORCES|PROBLEM STATISTICS|EIGEN|MODAL/i.test(line)) { inTable = false; continue; }
            if (/^\s*NODE\s+L\/C|^\s*-{5,}|^\s*$/i.test(line)) continue;

            var mFull = line.match(/^\s*(\d+)\s+(\d+)\s+([+-]?\d*\.?\d+(?:[eE][+-]?\d+)?)\s+([+-]?\d*\.?\d+(?:[eE][+-]?\d+)?)\s+([+-]?\d*\.?\d+(?:[eE][+-]?\d+)?)/);
            var mCont = !mFull ? line.match(/^\s{4,}(\d+)\s+([+-]?\d*\.?\d+(?:[eE][+-]?\d+)?)\s+([+-]?\d*\.?\d+(?:[eE][+-]?\d+)?)\s+([+-]?\d*\.?\d+(?:[eE][+-]?\d+)?)/) : null;
            if (mFull) {
                curNode = parseInt(mFull[1], 10);
                rows.push({
                    nodeId: curNode, lc: parseInt(mFull[2], 10),
                    tx: parseFloat(mFull[3]) * scaleMm,
                    ty: parseFloat(mFull[4]) * scaleMm,
                    tz: parseFloat(mFull[5]) * scaleMm
                });
            } else if (mCont && curNode !== null) {
                rows.push({
                    nodeId: curNode, lc: parseInt(mCont[1], 10),
                    tx: parseFloat(mCont[2]) * scaleMm,
                    ty: parseFloat(mCont[3]) * scaleMm,
                    tz: parseFloat(mCont[4]) * scaleMm
                });
            }
        }
        return rows;
    };

    // 1. Storey Drift Check (IS 1893:2016 Cl. 7.11.1 — limit 0.004 * h)
    ComplianceChecks.checkStoreyDrift = function (geometry, anlText) {
        var disps = ComplianceChecks.parseJointDisplacements(anlText);
        if (!disps.length || !geometry || !geometry.nodes) {
            return { available: false, limit: 0.004, rows: [], maxRatio: 0, status: 'N/A', message: 'No JOINT DISPLACEMENTS table found in .ANL (add PRINT JOINT DISPLACEMENTS to .STD).' };
        }
        var toM = (geometry.unit && /MM/i.test(geometry.unit)) ? 0.001 : 1.0;
        // Group displacements by floor elevation (rounded to 0.05 m)
        var elevMap = Object.create(null);
        disps.forEach(function (d) {
            var nd = geometry.nodes[d.nodeId];
            if (!nd || !isFinite(nd.y)) return;
            var eM = Math.round((nd.y * toM) * 20) / 20;
            var k = eM.toFixed(2);
            if (!elevMap[k]) elevMap[k] = { elevM: eM, maxX: 0, maxZ: 0, lcX: d.lc, lcZ: d.lc };
            if (Math.abs(d.tx) > elevMap[k].maxX) { elevMap[k].maxX = Math.abs(d.tx); elevMap[k].lcX = d.lc; }
            if (Math.abs(d.tz) > elevMap[k].maxZ) { elevMap[k].maxZ = Math.abs(d.tz); elevMap[k].lcZ = d.lc; }
        });
        var levels = Object.keys(elevMap).map(function (k) { return elevMap[k]; }).sort(function (a, b) { return a.elevM - b.elevM; });
        var rows = [];
        var maxRatio = 0;
        var anyFail = false;
        for (var i = 1; i < levels.length; i++) {
            var lo = levels[i - 1], hi = levels[i];
            var hM = hi.elevM - lo.elevM;
            if (hM < 0.8) continue;
            var dX = Math.abs(hi.maxX - lo.maxX); // mm
            var dZ = Math.abs(hi.maxZ - lo.maxZ); // mm
            var rX = dX / (hM * 1000);
            var rZ = dZ / (hM * 1000);
            var rGov = Math.max(rX, rZ);
            maxRatio = Math.max(maxRatio, rGov);
            var ok = rGov <= 0.004;
            if (!ok) anyFail = true;
            rows.push({
                storey: (lo.elevM >= 0 ? '+' : '') + lo.elevM.toFixed(2) + ' → ' + (hi.elevM >= 0 ? '+' : '') + hi.elevM.toFixed(2) + ' m',
                heightM: Number(hM.toFixed(2)),
                dispXMm: Number(hi.maxX.toFixed(2)),
                driftXMm: Number(dX.toFixed(2)),
                ratioX: Number(rX.toFixed(5)),
                lcX: hi.lcX,
                dispZMm: Number(hi.maxZ.toFixed(2)),
                driftZMm: Number(dZ.toFixed(2)),
                ratioZ: Number(rZ.toFixed(5)),
                lcZ: hi.lcZ,
                allowMm: Number((0.004 * hM * 1000).toFixed(2)),
                status: ok ? 'OK' : 'FAIL'
            });
        }
        return {
            available: rows.length > 0,
            limit: 0.004,
            rows: rows,
            maxRatio: Number(maxRatio.toFixed(5)),
            status: rows.length === 0 ? 'N/A' : (anyFail ? 'FAIL' : 'OK'),
            message: anyFail ? 'One or more storeys exceed IS 1893 limit (0.004 h).' : 'All storeys satisfy IS 1893 drift limit (0.004 h).'
        };
    };

    // 2. Modal Mass Participation Check (IS 1893:2016 Cl. 7.7.5.2 — >= 90%)
    ComplianceChecks.checkModalMass = function (anlText) {
        var text = String(anlText || '');
        if (!text) return { available: false, status: 'N/A', modes: [], sumX: 0, sumY: 0, sumZ: 0 };
        var lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
        var inTable = false;
        var hasFreqCol = false;
        var seenMode = Object.create(null);
        var modes = [];
        for (var i = 0; i < lines.length; i++) {
            var line = lines[i];
            if (/MASS\s+PARTICIPATION\s+FACTORS/i.test(line)) {
                inTable = true;
                hasFreqCol = false;
                continue;
            }
            if (!inTable) continue;
            if (/^\s*MODE\s+/i.test(line)) {
                hasFreqCol = /FREQ/i.test(line);
                continue;
            }
            if (/TOTAL\s+SRSS|TOTAL\s+CQC|TOTAL\s+ABS|TOTAL\s+CSM|END\s+OF|TIME\s+PERIOD|CUT\s+OFF/i.test(line)) {
                if (modes.length > 0) inTable = false;
                continue;
            }
            if (hasFreqCol) {
                // Mode  Freq  X  Y  Z  SumX  SumY  SumZ
                var mf = line.match(/^\s*(\d+)\s+(\d*\.?\d+)\s+(\d*\.?\d+)\s+(\d*\.?\d+)\s+(\d*\.?\d+)\s+(\d*\.?\d+)\s+(\d*\.?\d+)\s+(\d*\.?\d+)/);
                if (mf) {
                    var mdF = parseInt(mf[1], 10);
                    if (!seenMode[mdF]) {
                        seenMode[mdF] = true;
                        modes.push({
                            mode: mdF, freqHz: parseFloat(mf[2]),
                            mx: parseFloat(mf[3]), my: parseFloat(mf[4]), mz: parseFloat(mf[5]),
                            sumX: parseFloat(mf[6]), sumY: parseFloat(mf[7]), sumZ: parseFloat(mf[8])
                        });
                    }
                }
            } else {
                // Standard STAAD: MODE  X  Y  Z  SUMM-X  SUMM-Y  SUMM-Z  [BaseShear X Y Z]
                var m7 = line.match(/^\s*(\d+)\s+(\d*\.?\d+)\s+(\d*\.?\d+)\s+(\d*\.?\d+)\s+(\d*\.?\d+)\s+(\d*\.?\d+)\s+(\d*\.?\d+)/);
                if (m7) {
                    var md = parseInt(m7[1], 10);
                    if (!seenMode[md]) {
                        seenMode[md] = true;
                        modes.push({
                            mode: md, freqHz: 0,
                            mx: parseFloat(m7[2]), my: parseFloat(m7[3]), mz: parseFloat(m7[4]),
                            sumX: parseFloat(m7[5]), sumY: parseFloat(m7[6]), sumZ: parseFloat(m7[7])
                        });
                    }
                }
            }
        }
        if (!modes.length) {
            return {
                available: false, status: 'N/A', modes: [], sumX: 0, sumY: 0, sumZ: 0,
                message: 'No MASS PARTICIPATION FACTORS table found in .ANL (only present in Dynamic / Response Spectrum runs).'
            };
        }
        var maxX = 0, maxY = 0, maxZ = 0;
        modes.forEach(function (m) {
            if (m.sumX > maxX) maxX = m.sumX;
            if (m.sumY > maxY) maxY = m.sumY;
            if (m.sumZ > maxZ) maxZ = m.sumZ;
        });
        var ok = maxX >= 90.0 && maxZ >= 90.0;
        return {
            available: true,
            modeCount: modes.length,
            modes: modes,
            sumX: Number(maxX.toFixed(2)),
            sumY: Number(maxY.toFixed(2)),
            sumZ: Number(maxZ.toFixed(2)),
            status: ok ? 'OK' : 'FAIL',
            message: ok
                ? ('Cumulative modal mass meets IS 1893 (>= 90%): X=' + maxX.toFixed(2) + '%, Z=' + maxZ.toFixed(2) + '%.')
                : ('Insufficient modal mass (< 90%): X=' + maxX.toFixed(2) + '%, Z=' + maxZ.toFixed(2) + '%. Increase CUT OFF MODE SHAPE.')
        };
    };

    // Helper: estimate beam moment capacity (kNm) from bar text e.g. "3-20Y + 2-12Y"
    function parseAstMm2(txt) {
        if (!txt) return 0;
        var sum = 0;
        var re = /(\d+)\s*[-xX]?\s*[YTt#]?\s*(\d+)/g;
        var m;
        while ((m = re.exec(String(txt))) !== null) {
            var cnt = parseInt(m[1], 10);
            var dia = parseInt(m[2], 10);
            if (cnt > 0 && dia >= 6 && dia <= 40) sum += cnt * Math.PI * dia * dia * 0.25;
        }
        return sum;
    }

    function beamMomentCapacityKnM(astMm2, bMm, dMm, fck, fy) {
        if (astMm2 <= 0 || bMm <= 0 || dMm <= 0) return 0;
        var xu = (0.87 * fy * astMm2) / (0.36 * fck * bMm);
        var xuMax = (fy >= 500 ? 0.46 : fy >= 415 ? 0.48 : 0.53) * dMm;
        var xuEff = Math.min(xu, xuMax);
        return (0.87 * fy * astMm2 * (dMm - 0.42 * xuEff)) / 1e6;
    }

    // Approximate column uniaxial moment capacity (kNm) from size, provided steel & Pu (conservative IS 456 interaction)
    function colMomentCapacityKnM(bMm, dMm, astTot, fck, fy, puKn) {
        if (bMm <= 0 || dMm <= 0 || astTot <= 0) return 0;
        var pUz = (0.45 * fck * (bMm * dMm - astTot) + 0.75 * fy * astTot) / 1000; // kN
        var pu = Math.max(0, Math.min(pUz * 0.9, Number(puKn) || pUz * 0.25));
        // Balanced point estimate (IS 456 SP-16 typical)
        var pb = 0.22 * fck * bMm * dMm / 1000;
        var mu0 = (0.38 * 0.87 * fy * astTot * (dMm - 80)) / 1e6; // pure bending
        var muB = mu0 + (0.09 * fck * bMm * dMm * dMm) / 1e6;      // balanced peak
        if (pu <= pb) return mu0 + (muB - mu0) * (pu / Math.max(1, pb));
        return Math.max(mu0 * 0.2, muB * (1 - (pu - pb) / Math.max(1, pUz - pb)));
    }

    // 3. Strong-Column / Weak-Beam Check (IS 13920:2016 Cl. 7.2.1 — ΣMc >= 1.4 ΣMb)
    ComplianceChecks.checkSCWB = function (geometry, dsResult) {
        if (!geometry || !geometry.members || !dsResult || !dsResult.beamRows || !dsResult.columnRows) {
            return { available: false, status: 'N/A', rows: [], minRatio: 0, failCount: 0, message: 'Load .ANL beam & column design results to evaluate SCWB.' };
        }
        var fck = (dsResult.meta && dsResult.meta.fck) ? Number(dsResult.meta.fck) : 25;
        var fy = (dsResult.meta && dsResult.meta.fy) ? Number(dsResult.meta.fy) : 500;

        var beamById = Object.create(null);
        dsResult.beamRows.forEach(function (br) {
            String(br.memberIds || '').split(',').forEach(function (tok) {
                var id = parseInt(tok.trim(), 10);
                if (isFinite(id)) beamById[id] = br;
            });
        });
        var colById = Object.create(null);
        dsResult.columnRows.forEach(function (cr) { colById[cr.memberId] = cr; });

        // Map members meeting at each node (supports both Array and Object map geometry.members)
        var memList = Array.isArray(geometry.members)
            ? geometry.members
            : Object.keys(geometry.members).map(function (k) { return geometry.members[k]; });
        var nodeMembers = Object.create(null);
        memList.forEach(function (m) {
            if (!m) return;
            [m.n1, m.n2].forEach(function (nid) {
                if (!nodeMembers[nid]) nodeMembers[nid] = [];
                nodeMembers[nid].push(m);
            });
        });

        var rows = [];
        var minRatio = Infinity, failCount = 0;
        Object.keys(nodeMembers).forEach(function (nid) {
            var ms = nodeMembers[nid];
            var cols = ms.filter(function (m) { return (m.kind === 'column' || m.classification === 'column') && colById[m.id]; });
            var bms = ms.filter(function (m) { return m.kind !== 'column' && m.classification !== 'column' && beamById[m.id]; });
            if (cols.length === 0 || bms.length === 0) return;

            // Compute ΣMc from columns framing into joint
            var sumMc = 0;
            cols.forEach(function (cm) {
                var cd = colById[cm.id];
                var dims = cd.dims || { b: 400, d: 400, dia: 400 };
                var bM = dims.shape === 'circular' ? dims.dia : dims.b;
                var dM = dims.shape === 'circular' ? dims.dia : dims.d;
                var ast = parseAstMm2(cd.selectedBars);
                sumMc += colMomentCapacityKnM(bM, dM, ast, fck, fy, cd.puKn || 0);
            });

            // Compute ΣMb (hogging + sagging framing beams)
            var sumMb = 0;
            bms.forEach(function (bm) {
                var bd = beamById[bm.id];
                var bMm = Number(bd.bMm) || 300;
                var dEff = Math.max(150, (Number(bd.dMm) || 500) - (Number(bd.coverMm) || 40) - 18);
                var astTop = parseAstMm2(bd.commonTopBars) + parseAstMm2(bd.topStartExtra || '');
                var astBot = parseAstMm2(bd.commonBottomBars) + parseAstMm2(bd.botMidExtra || '');
                sumMb += 0.5 * (beamMomentCapacityKnM(astTop, bMm, dEff, fck, fy) + beamMomentCapacityKnM(astBot, bMm, dEff, fck, fy));
            });
            if (sumMb <= 1) return;
            var ratio = sumMc / sumMb;
            minRatio = Math.min(minRatio, ratio);
            var ok = ratio >= 1.4;
            if (!ok) failCount++;
            rows.push({
                nodeId: parseInt(nid, 10),
                colCount: cols.length,
                beamCount: bms.length,
                sumMcKnM: Number(sumMc.toFixed(1)),
                sumMbKnM: Number(sumMb.toFixed(1)),
                ratio: Number(ratio.toFixed(2)),
                required: 1.40,
                status: ok ? 'OK' : (ratio >= 1.15 ? 'WARN' : 'FAIL')
            });
        });
        rows.sort(function (a, b) { return a.ratio - b.ratio; });
        return {
            available: rows.length > 0,
            totalJoints: rows.length,
            failCount: failCount,
            minRatio: isFinite(minRatio) ? Number(minRatio.toFixed(2)) : 0,
            rows: rows.slice(0, 120),
            status: rows.length === 0 ? 'N/A' : (failCount > 0 ? 'FAIL' : 'OK'),
            message: failCount > 0
                ? (failCount + ' joint(s) below IS 13920 SCWB ratio 1.40 (min = ' + (isFinite(minRatio) ? minRatio.toFixed(2) : '-') + ').')
                : ('All ' + rows.length + ' beam-column joints satisfy ΣMc ≥ 1.4 ΣMb.')
        };
    };

    ComplianceChecks.runAll = function (geometry, anlText, dsResult) {
        return {
            drift: ComplianceChecks.checkStoreyDrift(geometry, anlText),
            modal: ComplianceChecks.checkModalMass(anlText),
            scwb: ComplianceChecks.checkSCWB(geometry, dsResult)
        };
    };

    global.ComplianceChecks = ComplianceChecks;
})(typeof window !== 'undefined' ? window : globalThis);
