/*
 * detailed_calc_xlsx.js — Offline Detailed Foundation & Slab Calculation Sheet Exporter (.xlsx)
 * Reuses TemplateIO.buildZipBytes() for 100% pure-JS offline Excel generation.
 * Generates consultant-ready IS 456:2000 step-by-step calculation sheets with live Excel formulas:
 *  1. Cover_Summary   — Project info, design codes, summary KPIs & sheet index
 *  2. Footing_Calc    — Step-by-step sample calc for governing Isolated (+ Combined) Footing
 *  3. Slab_Calc       — Step-by-step sample calc for governing Two-Way (+ One-Way/Cantilever) Slab
 *  4. All_Schedules   — Complete Footing Schedule & Slab Schedule reference tables
 */
(function (global) {
    'use strict';

    var DetailedCalcXlsx = {};

    function escXml(s) {
        return String(s === null || s === undefined ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function colL(idx) {
        var s = '', n = idx + 1;
        while (n > 0) {
            var r = (n - 1) % 26;
            s = String.fromCharCode(65 + r) + s;
            n = Math.floor((n - 1) / 26);
        }
        return s;
    }

    // Build worksheet XML with column widths, merged banner rows & cell styles
    // Styles:
    //  0 = normal, 1 = title banner (blue fill, white bold), 2 = section header (light blue, dark bold),
    //  3 = table header (slate fill, white bold), 4 = input cell (soft yellow), 5 = formula/result (soft green),
    //  6 = PASS (green bold), 7 = FAIL (red bold), 8 = bold label
    function buildSheet(rows, colWidths, merges) {
        var x = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'];
        if (colWidths && colWidths.length) {
            x.push('<cols>' + colWidths.map(function (w, i) {
                return '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>';
            }).join('') + '</cols>');
        }
        x.push('<sheetData>');
        rows.forEach(function (row, ri) {
            var rNum = ri + 1;
            x.push('<row r="' + rNum + '">');
            row.forEach(function (cell, ci) {
                if (cell === null || cell === undefined) return;
                var ref = colL(ci) + rNum;
                var v, s = 0, f = null;
                if (typeof cell === 'object' && cell !== null) {
                    v = cell.v; s = cell.s || 0; f = cell.f || null;
                } else {
                    v = cell;
                }
                if (f) {
                    x.push('<c r="' + ref + '" s="' + s + '"><f>' + escXml(f) + '</f>' +
                        (typeof v === 'number' && isFinite(v) ? '<v>' + v + '</v>' : '') + '</c>');
                } else if (typeof v === 'number' && isFinite(v)) {
                    x.push('<c r="' + ref + '" s="' + s + '"><v>' + v + '</v></c>');
                } else {
                    x.push('<c r="' + ref + '" t="inlineStr" s="' + s + '"><is><t>' + escXml(v) + '</t></is></c>');
                }
            });
            x.push('</row>');
        });
        x.push('</sheetData>');
        if (merges && merges.length) {
            x.push('<mergeCells count="' + merges.length + '">' + merges.map(function (m) {
                return '<mergeCell ref="' + m + '"/>';
            }).join('') + '</mergeCells>');
        }
        x.push('</worksheet>');
        return x.join('');
    }

    function addBanner(rows, merges, text, colCount) {
        var rNum = rows.length + 1;
        var row = [{ v: text, s: 1 }];
        for (var i = 1; i < colCount; i++) row.push({ v: '', s: 1 });
        rows.push(row);
        merges.push('A' + rNum + ':' + colL(colCount - 1) + rNum);
    }

    function addSec(rows, merges, text, colCount) {
        var rNum = rows.length + 1;
        var row = [{ v: text, s: 2 }];
        for (var i = 1; i < colCount; i++) row.push({ v: '', s: 2 });
        rows.push(row);
        merges.push('A' + rNum + ':' + colL(colCount - 1) + rNum);
    }

    function buildFootingCalcRows(fr, pName) {
        var rows = [], merges = [];
        addBanner(rows, merges, pName.toUpperCase() + ' — DETAILED FOOTING DESIGN CALCULATION (IS 456:2000)', 5);
        var items = (fr && Array.isArray(fr.items)) ? fr.items : [];
        if (!items.length) {
            rows.push([{ v: 'No footing design results available yet. Re-run STAAD with PRINT SUPPORT REACTIONS and upload .ANL in Tab 8.', s: 8 }]);
            return { rows: rows, merges: merges };
        }
        var cfg = fr.settings || {};
        // Pick governing Isolated footing (highest P_serv) + governing Combined footing if present
        var isoSorted = items.filter(function (x) { return x.type === 'isolated'; }).sort(function (a, b) { return b.pServKn - a.pServKn; });
        var combSorted = items.filter(function (x) { return x.type === 'combined'; }).sort(function (a, b) { return b.pServKn - a.pServKn; });
        var samples = [];
        if (isoSorted.length) samples.push(isoSorted[0]);
        if (combSorted.length) samples.push(combSorted[0]);
        if (!samples.length) samples.push(items[0]);

        samples.forEach(function (it) {
            var tag = it.type === 'combined' ? ('SAMPLE COMBINED FOOTING: ' + it.mark + ' (Nodes ' + it.nodeId + ')') : ('SAMPLE ISOLATED FOOTING: ' + it.mark + ' (Node N' + it.nodeId + ')');
            addSec(rows, merges, tag, 5);
            rows.push([{ v: 'Parameter', s: 3 }, { v: 'Formula / Reference', s: 3 }, { v: 'Value', s: 3 }, { v: 'Unit', s: 3 }, { v: 'Check / Remark', s: 3 }]);

            // Track row indices for live Excel formulas
            var rPserv = rows.length + 1;
            rows.push(['Service Axial Load (P_serv)', 'From STAAD .ANL (L/C ' + it.lc + ')', { v: it.pServKn, s: 4 }, 'kN', 'Governing max load']);
            var rPfact = rows.length + 1;
            rows.push(['Factored Axial Load (P_u)', '1.5 × P_serv (IS 456)', { v: it.pFactKn, f: '1.5*C' + rPserv, s: 5 }, 'kN', 'Ultimate state']);
            var rMx = rows.length + 1;
            rows.push(['Service Moment Mx', 'From STAAD .ANL', { v: it.mxServKnM || 0, s: 4 }, 'kN·m', 'About X axis']);
            var rMz = rows.length + 1;
            rows.push(['Service Moment Mz', 'From STAAD .ANL', { v: it.mzServKnM || 0, s: 4 }, 'kN·m', 'About Z axis']);
            var rColB = rows.length + 1;
            rows.push(['Column Width (b)', 'Model geometry', { v: it.colBMm, s: 4 }, 'mm', 'Along X']);
            var rColD = rows.length + 1;
            rows.push(['Column Depth (D_col)', 'Model geometry', { v: it.colDMm, s: 4 }, 'mm', 'Along Z']);
            var rSbc = rows.length + 1;
            rows.push(['Net Safe Bearing Capacity (SBC)', 'Geotech input', { v: it.sbcKnM2, s: 4 }, 'kN/m²', 'Depth = ' + (cfg.footingDepthM || 1.8) + ' m']);
            var rFck = rows.length + 1;
            rows.push(['Concrete Grade (fck)', 'IS 456 Table 2', { v: cfg.fck || 25, s: 4 }, 'N/mm²', 'M' + (cfg.fck || 25)]);
            var rFy = rows.length + 1;
            rows.push(['Steel Grade (fy)', 'IS 1786', { v: cfg.fy || 500, s: 4 }, 'N/mm²', 'Fe' + (cfg.fy || 500)]);
            var rCov = rows.length + 1;
            rows.push(['Clear Cover', 'IS 456 Cl. 26.4.2.2', { v: cfg.coverMm || 50, s: 4 }, 'mm', 'In contact with earth']);

            // Section 2: Sizing & Bearing
            addSec(rows, merges, '1. FOOTING SIZING & SOIL BEARING PRESSURE CHECK', 5);
            var rAreq = rows.length + 1;
            rows.push(['Required Footing Area (A_req)', '1.10 × P_serv / SBC', { v: Number(((1.10 * it.pServKn) / it.sbcKnM2).toFixed(2)), f: '1.1*C' + rPserv + '/C' + rSbc, s: 5 }, 'm²', '10% self-wt allowance']);
            var rL = rows.length + 1;
            rows.push(['Provided Length (L)', 'Adopted', { v: it.lengthM, s: 4 }, 'm', 'Along X']);
            var rB = rows.length + 1;
            rows.push(['Provided Width (B)', 'Adopted', { v: it.widthM, s: 4 }, 'm', 'Along Z']);
            var rAprov = rows.length + 1;
            rows.push(['Provided Area (A_prov)', 'L × B', { v: Number((it.lengthM * it.widthM).toFixed(2)), f: 'C' + rL + '*C' + rB, s: 5 }, 'm²', { f: 'IF(C' + rAprov + '>=C' + rAreq + ',"OK","REVISE")', v: 'OK', s: 6 }]);
            var rD = rows.length + 1;
            rows.push(['Overall Depth (D)', 'Adopted', { v: it.depthMm, s: 4 }, 'mm', 'Min 300 mm']);
            var rdEff = rows.length + 1;
            rows.push(['Effective Depth (d)', 'D - cover - 14', { v: it.effDepthMm, f: 'C' + rD + '-C' + rCov + '-14', s: 5 }, 'mm', 'Avg of X/Z layers']);
            var rQmax = rows.length + 1;
            rows.push(['Max Soil Pressure (q_max)', 'P_serv/A + Mz/Zx + Mx/Zz', { v: it.qMaxKnM2, f: 'C' + rPserv + '/C' + rAprov + '+6*C' + rMz + '/(C' + rB + '*C' + rL + '^2)+6*C' + rMx + '/(C' + rL + '*C' + rB + '^2)', s: 5 }, 'kN/m²', { f: 'IF(C' + rQmax + '<=C' + rSbc + ',"PASS","FAIL")', v: it.qMaxKnM2 <= it.sbcKnM2 ? 'PASS' : 'FAIL', s: it.qMaxKnM2 <= it.sbcKnM2 ? 6 : 7 }]);
            var rQmin = rows.length + 1;
            rows.push(['Min Soil Pressure (q_min)', 'P_serv/A - Mz/Zx - Mx/Zz', { v: it.qMinKnM2, f: 'C' + rPserv + '/C' + rAprov + '-6*C' + rMz + '/(C' + rB + '*C' + rL + '^2)-6*C' + rMx + '/(C' + rL + '*C' + rB + '^2)', s: 5 }, 'kN/m²', { f: 'IF(C' + rQmin + '>=0,"NO UPLIFT","UPLIFT")', v: it.qMinKnM2 >= 0 ? 'NO UPLIFT' : 'UPLIFT', s: it.qMinKnM2 >= 0 ? 6 : 7 }]);

            // Section 3: Bending & Reinforcement
            addSec(rows, merges, '2. BENDING MOMENT & FLEXURAL REINFORCEMENT (IS 456 Cl. 34.2.3)', 5);
            rows.push(['Design Moment Mu_x (per m)', 'At face of column/pedestal', { v: it.muXKnM, s: 5 }, 'kN·m/m', 'Along X']);
            rows.push(['Design Moment Mu_z (per m)', 'At face of column/pedestal', { v: it.muZKnM, s: 5 }, 'kN·m/m', 'Along Z']);
            rows.push(['Min Bottom Steel (0.17%)', '0.17% × 1000 × D', { v: Math.round(0.0017 * 1000 * it.depthMm), f: '0.0017*1000*C' + rD, s: 5 }, 'mm²/m', 'Bottom X & Z min']);
            rows.push(['Min Top Steel (0.12%)', '0.12% × 1000 × D', { v: Math.round(0.0012 * 1000 * it.depthMm), f: '0.0012*1000*C' + rD, s: 5 }, 'mm²/m', 'Top X & Z min']);
            rows.push(['Required Bottom Ast X', 'Max(Ast,flex, 0.17%)', { v: it.astXReq, s: 5 }, 'mm²/m', 'Provided: ' + it.barsX.label]);
            rows.push(['Required Bottom Ast Z', 'Max(Ast,flex, 0.17%)', { v: it.astZReq, s: 5 }, 'mm²/m', 'Provided: ' + it.barsZ.label]);
            if (it.barsTopX) rows.push(['Provided Top X', it.barsTopX.label, { v: Math.round(it.barsTopX.astProv || 0), s: 5 }, 'mm²/m', { v: (it.barsTopX.astProv >= (it.astTopXReq || 0)) ? 'PASS' : 'CHECK', s: 6 }]);
            if (it.barsTopZ) rows.push(['Provided Top Z', it.barsTopZ.label, { v: Math.round(it.barsTopZ.astProv || 0), s: 5 }, 'mm²/m', { v: (it.barsTopZ.astProv >= (it.astTopZReq || 0)) ? 'PASS' : 'CHECK', s: 6 }]);
            rows.push(['Provided Bottom X', it.barsX.label, { v: Math.round(it.barsX.astProv || 0), s: 5 }, 'mm²/m', { v: (it.barsX.astProv >= it.astXReq) ? 'PASS' : 'CHECK', s: 6 }]);
            rows.push(['Provided Bottom Z', it.barsZ.label, { v: Math.round(it.barsZ.astProv || 0), s: 5 }, 'mm²/m', { v: (it.barsZ.astProv >= it.astZReq) ? 'PASS' : 'CHECK', s: 6 }]);

            // Section 4: Shear Checks
            addSec(rows, merges, '3. SHEAR CHECKS (IS 456 Cl. 34.2.4 & Cl. 31.6.3)', 5);
            var s1Ok = it.tauV1 <= it.tauC1;
            rows.push(['One-Way Shear Stress (τv)', 'Vu at d from face / (b·d)', { v: it.tauV1, s: 5 }, 'N/mm²', 'IS 456 Cl. 34.2.4.1']);
            rows.push(['Permissible Shear (τc)', 'IS 456 Table 19 (M' + (cfg.fck || 25) + ')', { v: it.tauC1, s: 5 }, 'N/mm²', { v: s1Ok ? 'PASS' : 'FAIL', s: s1Ok ? 6 : 7 }]);
            if (it.type === 'isolated') {
                var spOk = it.tauVp <= it.tauCp;
                rows.push(['Punching Shear Stress (τvp)', 'Vu at d/2 / (perim·d)', { v: it.tauVp, s: 5 }, 'N/mm²', 'IS 456 Cl. 31.6.3']);
                rows.push(['Permissible Punching (ks·τcp)', 'ks × 0.25 × √fck', { v: it.tauCp, s: 5 }, 'N/mm²', { v: spOk ? 'PASS' : 'FAIL', s: spOk ? 6 : 7 }]);
            }

            // Section 5: Quantities
            addSec(rows, merges, '4. QUANTITIES FOR THIS FOOTING (' + it.mark + ')', 5);
            rows.push(['Excavation Volume', '(L+2·off)×(B+2·off)×Depth', { v: it.excVolM3, s: 5 }, 'm³', 'Includes PCC projection']);
            rows.push(['PCC Blinding (1:4:8)', '(L+2·off)×(B+2·off)×t_pcc', { v: it.pccVolM3, s: 5 }, 'm³', (cfg.pccThkMm || 100) + ' mm thick']);
            rows.push(['RCC Concrete Volume', 'L × B × D' + (it.pedHMm ? ' + Pedestal' : ''), { v: it.rccVolM3, s: 5 }, 'm³', 'M' + (cfg.fck || 25)]);
            rows.push(['Side Shuttering Area', '2×(L+B)×D', { v: it.shutAreaM2, s: 5 }, 'm²', 'Formwork']);
            rows.push(['Reinforcement Steel Weight', 'BBS cut lengths', { v: it.steelKg, s: 5 }, 'kg', 'Fe' + (cfg.fy || 500)]);
            rows.push(['']);
        });
        return { rows: rows, merges: merges };
    }

    function buildSlabCalcRows(sr, pName) {
        var rows = [], merges = [];
        addBanner(rows, merges, pName.toUpperCase() + ' — DETAILED SLAB DESIGN CALCULATION (IS 456:2000 ANNEX D)', 5);
        var panels = (sr && Array.isArray(sr.panels)) ? sr.panels : [];
        if (!panels.length) {
            rows.push([{ v: 'No slab panels available yet. Generate active building model in Tab 3 / Tab 5 first.', s: 8 }]);
            return { rows: rows, merges: merges };
        }
        var cfg = sr.settings || {};
        // Pick one sample of each type present (Two-Way, One-Way, Cantilever)
        var samples = [];
        ['Two-Way', 'One-Way', 'Cantilever'].forEach(function (tp) {
            var arr = panels.filter(function (p) { return p.type === tp; }).sort(function (a, b) { return b.mxPosKnM + b.mxNegKnM - (a.mxPosKnM + a.mxNegKnM); });
            if (arr.length) samples.push(arr[0]);
        });
        if (!samples.length) samples.push(panels[0]);

        samples.forEach(function (p) {
            addSec(rows, merges, 'SAMPLE ' + p.type.toUpperCase() + ' SLAB: ' + p.mark + ' — ' + p.levelName + ' (' + p.panelName + ')', 5);
            rows.push([{ v: 'Parameter', s: 3 }, { v: 'Formula / Reference', s: 3 }, { v: 'Value', s: 3 }, { v: 'Unit', s: 3 }, { v: 'Check / Remark', s: 3 }]);
            var rLx = rows.length + 1;
            rows.push(['Short Span (lx)', 'Effective span', { v: p.lxM, s: 4 }, 'm', 'Governing direction']);
            var rLy = rows.length + 1;
            rows.push(['Long Span (ly)', 'Effective span', { v: p.lyM, s: 4 }, 'm', p.edgeLabel]);
            rows.push(['Aspect Ratio (ly / lx)', 'ly / lx', { v: p.ratio, f: 'C' + rLy + '/C' + rLx, s: 5 }, '-', p.ratio > 2 ? 'One-Way (>2.0)' : 'Two-Way (<=2.0)']);
            var rD = rows.length + 1;
            rows.push(['Overall Thickness (D)', 'Adopted', { v: p.thkMm, s: 4 }, 'mm', 'M' + (cfg.fck || 25) + ' / Fe' + (cfg.fy || 500)]);
            var rCov = rows.length + 1;
            rows.push(['Clear Cover', 'IS 456 Table 16', { v: cfg.coverMm || 20, s: 4 }, 'mm', 'Mild exposure']);
            var rdEff = rows.length + 1;
            rows.push(['Effective Depth (d)', 'D - cover - 5', { v: p.effDepthMm, f: 'C' + rD + '-C' + rCov + '-5', s: 5 }, 'mm', 'Short-span layer']);
            var rWs = rows.length + 1;
            rows.push(['Service Load (w_serv)', 'DL_self + FF + LL', { v: p.wServKnM2, s: 4 }, 'kN/m²', 'Self-wt = ' + (p.thkMm * 0.025).toFixed(2) + ' kN/m²']);
            var rWu = rows.length + 1;
            rows.push(['Factored Load (w_u)', '1.5 × w_serv', { v: p.wuKnM2, f: '1.5*C' + rWs, s: 5 }, 'kN/m²', 'IS 456 Table 18']);

            addSec(rows, merges, '1. BENDING MOMENTS (IS 456 TABLE 26 / TABLE 12)', 5);
            rows.push(['Positive Moment Mx+', 'αx+ × wu × lx²', { v: p.mxPosKnM, s: 5 }, 'kN·m/m', 'Mid-span short']);
            rows.push(['Negative Moment Mx-', 'αx- × wu × lx²', { v: p.mxNegKnM, s: 5 }, 'kN·m/m', 'Support short']);
            rows.push(['Positive Moment My+', 'αy+ × wu × lx²', { v: p.myPosKnM, s: 5 }, 'kN·m/m', 'Mid-span long']);
            rows.push(['Negative Moment My-', 'αy- × wu × lx²', { v: p.myNegKnM, s: 5 }, 'kN·m/m', 'Support long']);

            addSec(rows, merges, '2. FLEXURAL REINFORCEMENT', 5);
            rows.push(['Min Steel (Ast,min)', '0.12% × 1000 × D', { v: Math.round(0.0012 * 1000 * p.thkMm), f: '0.0012*1000*C' + rD, s: 5 }, 'mm²/m', 'HYSD Fe' + (cfg.fy || 500)]);
            rows.push(['Required Main Ast (short)', 'IS 456 Annex G', { v: p.astMainReq, s: 5 }, 'mm²/m', 'Provided: ' + p.mainBar.label]);
            rows.push(['Required Dist Ast (long)', 'IS 456 Annex G', { v: p.astDistReq, s: 5 }, 'mm²/m', 'Provided: ' + p.distBar.label]);
            if (p.topExtraX) rows.push(['Top Extra Bars (short)', 'Negative moment zone', { v: Math.round(p.topExtraX.astProv || 0), s: 5 }, 'mm²/m', 'Provided: ' + p.topExtraX.label]);

            addSec(rows, merges, '3. DEFLECTION & SHEAR CHECKS (IS 456 Cl. 23.2.1 & Cl. 40.2.1)', 5);
            var defOk = p.actualLd <= p.allowLd;
            var shOk = p.tauV <= p.kTauC;
            rows.push(['Actual L / d', '(lx × 1000) / d', { v: p.actualLd, f: '(C' + rLx + '*1000)/C' + rdEff, s: 5 }, '-', 'Short span ratio']);
            rows.push(['Allowable L / d', 'Basic × Ft (' + p.ftFactor + ')', { v: p.allowLd, s: 5 }, '-', { v: defOk ? 'PASS' : 'WARN', s: defOk ? 6 : 7 }]);
            rows.push(['Nominal Shear (τv)', 'Vu / (1000 × d)', { v: p.tauV, s: 5 }, 'N/mm²', 'IS 456 Cl. 40.1']);
            rows.push(['Permissible (k · τc)', 'k × Table 19 τc', { v: p.kTauC, s: 5 }, 'N/mm²', { v: shOk ? 'PASS' : 'FAIL', s: shOk ? 6 : 7 }]);

            addSec(rows, merges, '4. QUANTITIES FOR THIS PANEL (' + p.mark + ')', 5);
            rows.push(['Panel Area', 'lx × ly', { v: p.areaM2, f: 'C' + rLx + '*C' + rLy, s: 5 }, 'm²', 'Plan area']);
            rows.push(['Concrete Volume', 'Area × D', { v: p.concM3, f: 'C' + rLx + '*C' + rLy + '*(C' + rD + '/1000)', s: 5 }, 'm³', 'M' + (cfg.fck || 25)]);
            rows.push(['Shuttering Area', 'Soffit area', { v: p.shutM2, s: 5 }, 'm²', 'Formwork']);
            rows.push(['Reinforcement Weight', 'Main + Dist + Top Extra', { v: p.steelKg, s: 5 }, 'kg', 'Fe' + (cfg.fy || 500)]);
            rows.push(['']);
        });
        return { rows: rows, merges: merges };
    }

    DetailedCalcXlsx.buildXlsxBytes = function (projectName, project, dsResult, footingRes, slabRes) {
        if (!global.TemplateIO || !global.TemplateIO.buildZipBytes) {
            throw new Error('TemplateIO.buildZipBytes is required.');
        }
        var pName = String(projectName || 'RCC2STD Project');
        var mat = (project && project.materials) || {};
        var fck = mat.concreteGrade || 'M25';
        var fy = mat.rebarGrade || 'Fe500';
        var dt = new Date().toISOString().slice(0, 10);

        // Sheet 1: Cover_Summary
        var covRows = [], covMerges = [];
        addBanner(covRows, covMerges, pName.toUpperCase() + ' — DESIGN CALCULATION PACKAGE (IS 456:2000)', 4);
        covRows.push([{ v: 'Project Name', s: 8 }, pName, { v: 'Date', s: 8 }, dt]);
        covRows.push([{ v: 'Concrete Grade', s: 8 }, fck, { v: 'Steel Grade', s: 8 }, fy]);
        covRows.push([{ v: 'Design Codes', s: 8 }, 'IS 456:2000 / IS 1893:2016 / IS 13920:2016', { v: 'Generated By', s: 8 }, 'RCC2STD Offline']);
        covRows.push(['']);
        addSec(covRows, covMerges, 'SUMMARY OF DESIGN RESULTS', 4);
        covRows.push([{ v: 'Element', s: 3 }, { v: 'Count / Marks', s: 3 }, { v: 'Concrete (m³)', s: 3 }, { v: 'Steel (kg)', s: 3 }]);
        covRows.push([
            'Foundations (IS 456)',
            footingRes && footingRes.hasAnlReactions ? (footingRes.summary.total + ' (' + footingRes.schedule.length + ' marks)') : 'Pending SUPPORT REACTIONS',
            footingRes && footingRes.hasAnlReactions ? footingRes.boq.rccVolM3 : 0,
            footingRes && footingRes.hasAnlReactions ? footingRes.boq.steelKg : 0
        ]);
        covRows.push([
            'Slabs (IS 456 Annex D)',
            slabRes && slabRes.panels ? (slabRes.summary.total + ' panels (' + slabRes.schedule.length + ' marks)') : 'Not generated',
            slabRes && slabRes.boq ? slabRes.boq.concM3 : 0,
            slabRes && slabRes.boq ? slabRes.boq.steelKg : 0
        ]);
        covRows.push(['']);
        addSec(covRows, covMerges, 'WORKBOOK INDEX', 4);
        covRows.push(['1. Cover_Summary', 'Project metadata & design overview', '', '']);
        covRows.push(['2. Footing_Calc', 'Sample detailed IS 456 calculation (live formulas) for Isolated & Combined Footings', '', '']);
        covRows.push(['3. Slab_Calc', 'Sample detailed IS 456 Annex D calculation (live formulas) for Two-Way / One-Way / Cantilever Slabs', '', '']);
        covRows.push(['4. All_Schedules', 'Complete Foundation Schedule (TABLE-C) & Slab Schedule reference tables', '', '']);

        // Sheet 2 & 3
        var fCalc = buildFootingCalcRows(footingRes, pName);
        var sCalc = buildSlabCalcRows(slabRes, pName);

        // Sheet 4: All_Schedules
        var schRows = [], schMerges = [];
        addBanner(schRows, schMerges, pName.toUpperCase() + ' — FOUNDATION & SLAB SCHEDULES', 12);
        addSec(schRows, schMerges, 'FOUNDATION SCHEDULE (TABLE-C)', 12);
        schRows.push(['Mark', 'Type', 'Nos.', 'Size L×B×D (mm)', 'Top X (≥0.12%)', 'Top Z (≥0.12%)', 'Bot X (≥0.17%)', 'Bot Z (≥0.17%)', 'Crit. L/C', 'P_serv (kN)', 'q_max (kN/m²)', 'Status'].map(function (h) { return { v: h, s: 3 }; }));
        ((footingRes && footingRes.schedule) || []).forEach(function (g) {
            schRows.push([g.mark, g.type, g.count, Math.round(g.lengthM * 1000) + '×' + Math.round(g.widthM * 1000) + '×' + g.depthMm, g.barsTopX || '-', g.barsTopZ || '-', g.barsX, g.barsZ, g.critLc ? ('L/C ' + g.critLc) : '-', g.pServMax, g.qMax, { v: g.status, s: g.status === 'OK' ? 6 : 7 }]);
        });
        schRows.push(['']);
        addSec(schRows, schMerges, 'SLAB SCHEDULE (IS 456 ANNEX D)', 12);
        schRows.push(['Mark', 'Type', 'Thk (mm)', 'Panels', 'Main Short', 'Dist Long', 'Top Extra', 'Area (m²)', 'Status'].map(function (h) { return { v: h, s: 3 }; }));
        ((slabRes && slabRes.schedule) || []).forEach(function (g) {
            schRows.push([g.mark, g.type, g.thkMm, g.count, g.mainBar, g.distBar, g.topExtra, Number(g.areaM2.toFixed(2)), { v: g.status, s: g.status === 'OK' ? 6 : 7 }]);
        });

        var styles = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
            '<fonts count="5">' +
              '<font><sz val="10"/><name val="Calibri"/></font>' +
              '<font><b/><sz val="12"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>' +
              '<font><b/><sz val="10.5"/><color rgb="FF1E3A8A"/><name val="Calibri"/></font>' +
              '<font><b/><sz val="10"/><color rgb="FF166534"/><name val="Calibri"/></font>' +
              '<font><b/><sz val="10"/><color rgb="FF991B1B"/><name val="Calibri"/></font>' +
            '</fonts>' +
            '<fills count="7">' +
              '<fill><patternFill patternType="none"/></fill>' +
              '<fill><patternFill patternType="gray125"/></fill>' +
              '<fill><patternFill patternType="solid"><fgColor rgb="FF1E3A8A"/></patternFill></fill>' +
              '<fill><patternFill patternType="solid"><fgColor rgb="FFDBEAFE"/></patternFill></fill>' +
              '<fill><patternFill patternType="solid"><fgColor rgb="FF334155"/></patternFill></fill>' +
              '<fill><patternFill patternType="solid"><fgColor rgb="FFFEF9C3"/></patternFill></fill>' +
              '<fill><patternFill patternType="solid"><fgColor rgb="FFECFDF5"/></patternFill></fill>' +
            '</fills>' +
            '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>' +
              '<border><left style="thin"><color rgb="FFCBD5E1"/></left><right style="thin"><color rgb="FFCBD5E1"/></right><top style="thin"><color rgb="FFCBD5E1"/></top><bottom style="thin"><color rgb="FFCBD5E1"/></bottom><diagonal/></border></borders>' +
            '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
            '<cellXfs count="9">' +
              '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0"/>' +
              '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1"><alignment horizontal="center" vertical="center"/></xf>' +
              '<xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1"/>' +
              '<xf numFmtId="0" fontId="1" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1"><alignment horizontal="center"/></xf>' +
              '<xf numFmtId="0" fontId="0" fillId="5" borderId="1" xfId="0" applyFill="1"><alignment horizontal="right"/></xf>' +
              '<xf numFmtId="0" fontId="0" fillId="6" borderId="1" xfId="0" applyFill="1"><alignment horizontal="right"/></xf>' +
              '<xf numFmtId="0" fontId="3" fillId="6" borderId="1" xfId="0" applyFont="1" applyFill="1"><alignment horizontal="center"/></xf>' +
              '<xf numFmtId="0" fontId="4" fillId="0" borderId="1" xfId="0" applyFont="1"><alignment horizontal="center"/></xf>' +
              '<xf numFmtId="0" fontId="2" fillId="0" borderId="1" xfId="0" applyFont="1"/>' +
            '</cellXfs></styleSheet>';

        var wb = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
            '<sheet name="Cover_Summary" sheetId="1" r:id="rId1"/>' +
            '<sheet name="Footing_Calc" sheetId="2" r:id="rId2"/>' +
            '<sheet name="Slab_Calc" sheetId="3" r:id="rId3"/>' +
            '<sheet name="All_Schedules" sheetId="4" r:id="rId4"/>' +
            '</sheets></workbook>';

        var wbRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
            '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>' +
            '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>' +
            '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet4.xml"/>' +
            '<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
            '</Relationships>';

        var rootRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
            '</Relationships>';

        var contentTypes = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
            '<Default Extension="xml" ContentType="application/xml"/>' +
            '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
            '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
            '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
            '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
            '<Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
            '<Override PartName="/xl/worksheets/sheet4.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
            '</Types>';

        return global.TemplateIO.buildZipBytes([
            { name: '[Content_Types].xml', data: contentTypes },
            { name: '_rels/.rels', data: rootRels },
            { name: 'xl/workbook.xml', data: wb },
            { name: 'xl/_rels/workbook.xml.rels', data: wbRels },
            { name: 'xl/styles.xml', data: styles },
            { name: 'xl/worksheets/sheet1.xml', data: buildSheet(covRows, [28, 36, 18, 18], covMerges) },
            { name: 'xl/worksheets/sheet2.xml', data: buildSheet(fCalc.rows, [32, 30, 14, 10, 26], fCalc.merges) },
            { name: 'xl/worksheets/sheet3.xml', data: buildSheet(sCalc.rows, [32, 30, 14, 10, 26], sCalc.merges) },
            { name: 'xl/worksheets/sheet4.xml', data: buildSheet(schRows, [10, 12, 8, 20, 16, 16, 16, 16, 11, 12, 12, 10], schMerges) }
        ]);
    };

    global.DetailedCalcXlsx = DetailedCalcXlsx;
})(typeof window !== 'undefined' ? window : globalThis);
