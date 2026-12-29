/*
 * bbs_xlsx_export.js — Standalone Offline Bar Bending Schedule (BBS) Excel (.xlsx) & CSV Exporter
 * Reuses TemplateIO.buildZipBytes() for 100% pure-JS offline .xlsx generation (zero CDN/server).
 * Sheets:
 *  1. BBS_Summary       — Dia-wise steel tonnage + Concrete / Shuttering BOQ (incl. Footings & Slabs)
 *  2. Beam_BBS          — Beam mark-wise bars, shape codes, cutting lengths (mm) & weight (kg)
 *  3. Column_BBS        — Column mark-wise main/tie/cross-tie cutting lengths & weight (kg)
 *  4. Footing_Slab_BBS  — Foundation & Slab bar schedules with cutting lengths & weights
 */
(function (global) {
    'use strict';

    var BbsXlsxExport = {};

    function escXml(s) {
        return String(s === null || s === undefined ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function colLetter(idx) {
        var s = '', n = idx + 1;
        while (n > 0) {
            var r = (n - 1) % 26;
            s = String.fromCharCode(65 + r) + s;
            n = Math.floor((n - 1) / 26);
        }
        return s;
    }

    function parseBarPieces(barStr) {
        if (!barStr) return [];
        var out = [];
        var re = /(\d+)\s*[-xX]?\s*[YTt#]?\s*(\d+)/g;
        var m;
        while ((m = re.exec(String(barStr))) !== null) {
            var c = parseInt(m[1], 10), d = parseInt(m[2], 10);
            if (c > 0 && d >= 6 && d <= 40) out.push({ count: c, dia: d });
        }
        return out;
    }

    // Build normalized BBS rows across Beams, Columns, Footings & Slabs
    BbsXlsxExport.buildData = function (dsResult, footingRes, slabRes) {
        var beamRows = [];
        var colRows = [];
        var fsRows = [];
        var diaMap = Object.create(null);

        function addDia(dia, lenM, wtKg) {
            var k = String(dia);
            if (!diaMap[k]) diaMap[k] = { dia: Number(dia), totalLenM: 0, weightKg: 0 };
            diaMap[k].totalLenM += lenM;
            diaMap[k].weightKg += wtKg;
        }

        // Beam BBS rows
        ((dsResult && dsResult.beamRows) || []).forEach(function (b) {
            var spanM = Math.max(1.0, Number(b.lengthM) || 4.0);
            var spanMm = Math.round(spanM * 1000);
            var bMm = Math.round(Number(b.bMm) || 300), dMm = Math.round(Number(b.dMm) || 600);
            var cov = Math.round(Number(b.coverMm) || 40);
            var memCnt = Math.max(1, String(b.memberIds || '').split(',').filter(Boolean).length);
            var items = [
                { loc: 'Top Cont. (c)', str: b.commonTopBars, shape: 'L1 (Hooked)', lenMm: spanMm + 600 },
                { loc: 'Top Extra S (d)', str: b.topStartExtra, shape: 'L1 (0.30L)', lenMm: Math.round(spanMm * 0.30 + 400) },
                { loc: 'Top Extra E (d)', str: b.topEndExtra, shape: 'L1 (0.30L)', lenMm: Math.round(spanMm * 0.30 + 400) },
                { loc: 'Bot Cont. (a)', str: b.commonBottomBars, shape: 'L1 (Hooked)', lenMm: spanMm + 600 },
                { loc: 'Bot Extra Mid (b)', str: b.botMidExtra, shape: 'S1 (0.70L)', lenMm: Math.round(spanMm * 0.70) }
            ];
            items.forEach(function (it) {
                parseBarPieces(it.str).forEach(function (pc) {
                    var cnt = pc.count * memCnt;
                    var lenM = cnt * (it.lenMm / 1000);
                    var wt = lenM * ((pc.dia * pc.dia) / 162);
                    addDia(pc.dia, lenM, wt);
                    beamRows.push([b.levelName || '', b.beamMark, bMm + 'x' + dMm, it.loc, it.shape, pc.dia, cnt, it.lenMm, Number(lenM.toFixed(2)), Number(wt.toFixed(1))]);
                });
            });
            // Stirrups
            var stDia = Number(b.stirrupDia) || 8;
            var stLegs = Number(b.stirrupLegs) || 2;
            var spAvg = Math.max(75, ((Number(b.sEnd) || 100) + (Number(b.sMid) || 150)) * 0.5);
            var stCnt = Math.max(2, Math.ceil(spanMm / spAvg) + 1) * memCnt;
            var stCutMm = Math.round(2 * ((bMm - 2 * cov) + (dMm - 2 * cov)) + Math.max(150, 24 * stDia));
            var stLenM = stCnt * (stCutMm / 1000);
            var stWt = stLenM * ((stDia * stDia) / 162);
            addDia(stDia, stLenM, stWt);
            beamRows.push([b.levelName || '', b.beamMark, bMm + 'x' + dMm, 'Stirrups (' + stLegs + 'L)', 'U1 (Closed 135°)', stDia, stCnt, stCutMm, Number(stLenM.toFixed(2)), Number(stWt.toFixed(1))]);
        });

        // Column BBS rows
        ((dsResult && dsResult.columnRows) || []).forEach(function (c) {
            var hMm = Math.round((Number(c.heightM) || 3.4) * 1000);
            var dims = c.dims || { shape: 'rectangular', b: 400, d: 400, dia: 400 };
            var cov = Math.round(Number(c.coverMm) || 40);
            var szLbl = dims.shape === 'circular' ? ('DIA ' + dims.dia) : (dims.b + 'x' + dims.d);
            parseBarPieces(c.selectedBars).forEach(function (pc) {
                var cutMm = hMm + 48 * pc.dia;
                var lenM = pc.count * (cutMm / 1000);
                var wt = lenM * ((pc.dia * pc.dia) / 162);
                addDia(pc.dia, lenM, wt);
                colRows.push([c.levelName || '', c.columnMark, szLbl, 'Main Vertical', 'S1 (w/ 48d lap)', pc.dia, pc.count, cutMm, Number(lenM.toFixed(2)), Number(wt.toFixed(1))]);
            });
            var tieDia = Number(c.tieDia) || 8;
            var tieSp = 150;
            var tieCnt = Math.max(4, Math.ceil(hMm / tieSp) + 1);
            var tieCutMm = dims.shape === 'circular'
                ? Math.round(Math.PI * Math.max(100, dims.dia - 2 * cov) + 24 * tieDia)
                : Math.round(2 * ((dims.b - 2 * cov) + (dims.d - 2 * cov)) + 24 * tieDia);
            var tieLenM = tieCnt * (tieCutMm / 1000);
            var tieWt = tieLenM * ((tieDia * tieDia) / 162);
            addDia(tieDia, tieLenM, tieWt);
            colRows.push([c.levelName || '', c.columnMark, szLbl, 'Lateral Ties', 'U1 (Closed 135°)', tieDia, tieCnt, tieCutMm, Number(tieLenM.toFixed(2)), Number(tieWt.toFixed(1))]);
        });

        // Footing BBS rows
        ((footingRes && footingRes.bbsRows) || []).forEach(function (r) {
            addDia(r.dia, r.totalLenM, r.weightKg);
            fsRows.push(['Footing', r.mark, 'Node ' + r.nodeId, r.part, r.shape, r.dia, r.count, r.cutLenMm, r.totalLenM, r.weightKg]);
        });

        // Slab BBS rows
        ((slabRes && slabRes.bbsRows) || []).forEach(function (r) {
            addDia(r.dia, r.totalLenM, r.weightKg);
            fsRows.push(['Slab', r.mark, '-', r.part, r.shape, r.dia, r.count, r.cutLenMm, r.totalLenM, r.weightKg]);
        });

        var diaSummary = Object.keys(diaMap).map(function (k) { return diaMap[k]; })
            .sort(function (a, b) { return a.dia - b.dia; })
            .map(function (d) {
                var uw = Number(((d.dia * d.dia) / 162).toFixed(3));
                return [d.dia, uw, Number(d.totalLenM.toFixed(2)), Number(d.weightKg.toFixed(1)), Number((d.weightKg / 1000).toFixed(3))];
            });
        var totalSteelKg = diaSummary.reduce(function (s, r) { return s + r[3]; }, 0);

        return {
            diaSummary: diaSummary,
            totalSteelKg: Number(totalSteelKg.toFixed(1)),
            beamRows: beamRows,
            colRows: colRows,
            fsRows: fsRows,
            boq: {
                footExcM3: footingRes ? footingRes.boq.excVolM3 : 0,
                footPccM3: footingRes ? footingRes.boq.pccVolM3 : 0,
                footRccM3: footingRes ? footingRes.boq.rccVolM3 : 0,
                footSteelKg: footingRes ? footingRes.boq.steelKg : 0,
                slabConcM3: slabRes ? slabRes.boq.concM3 : 0,
                slabShutM2: slabRes ? slabRes.boq.shutM2 : 0,
                slabSteelKg: slabRes ? slabRes.boq.steelKg : 0
            }
        };
    };

    function buildSheetXml(title, headers, rows) {
        var x = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'];
        var rIdx = 1;
        // Title row
        x.push('<row r="' + rIdx + '"><c r="A' + rIdx + '" t="inlineStr" s="1"><is><t>' + escXml(title) + '</t></is></c></row>');
        rIdx++;
        // Header row
        x.push('<row r="' + rIdx + '">' + headers.map(function (h, ci) {
            return '<c r="' + colLetter(ci) + rIdx + '" t="inlineStr" s="2"><is><t>' + escXml(h) + '</t></is></c>';
        }).join('') + '</row>');
        rIdx++;
        // Data rows
        rows.forEach(function (row) {
            x.push('<row r="' + rIdx + '">' + row.map(function (val, ci) {
                var ref = colLetter(ci) + rIdx;
                if (typeof val === 'number' && isFinite(val)) return '<c r="' + ref + '"><v>' + val + '</v></c>';
                return '<c r="' + ref + '" t="inlineStr"><is><t>' + escXml(val) + '</t></is></c>';
            }).join('') + '</row>');
            rIdx++;
        });
        x.push('</sheetData></worksheet>');
        return x.join('');
    }

    // Generate offline .xlsx bytes via TemplateIO.buildZipBytes
    BbsXlsxExport.buildXlsxBytes = function (projectName, dsResult, footingRes, slabRes) {
        if (!global.TemplateIO || !global.TemplateIO.buildZipBytes) {
            throw new Error('TemplateIO.buildZipBytes not available.');
        }
        var data = BbsXlsxExport.buildData(dsResult, footingRes, slabRes);
        var pName = String(projectName || 'RCC2STD');

        var sumRows = data.diaSummary.slice();
        sumRows.push(['TOTAL STEEL', '-', '-', data.totalSteelKg, Number((data.totalSteelKg / 1000).toFixed(3))]);
        sumRows.push([]);
        sumRows.push(['BOQ ITEM', 'UNIT', 'QTY', 'REMARKS', '']);
        sumRows.push(['Footing Excavation', 'm3', data.boq.footExcM3, 'IS 456 Pad/Combined', '']);
        sumRows.push(['Footing PCC (1:4:8)', 'm3', data.boq.footPccM3, 'Blinding', '']);
        sumRows.push(['Footing RCC', 'm3', data.boq.footRccM3, 'Concrete', '']);
        sumRows.push(['Footing Steel', 'kg', data.boq.footSteelKg, 'Rebar', '']);
        sumRows.push(['Slab Concrete', 'm3', data.boq.slabConcM3, 'Annex D Panels', '']);
        sumRows.push(['Slab Shuttering', 'm2', data.boq.slabShutM2, 'Soffit Area', '']);
        sumRows.push(['Slab Steel', 'kg', data.boq.slabSteelKg, 'Main + Dist + Top Extra', '']);

        var s1 = buildSheetXml(pName + ' — BAR BENDING SCHEDULE (BBS) & BOQ SUMMARY', ['Bar Dia (mm)', 'Unit Wt (kg/m)', 'Total Length (m)', 'Weight (kg)', 'Weight (MT)'], sumRows);
        var s2 = buildSheetXml(pName + ' — BEAM BAR BENDING SCHEDULE', ['Level', 'Beam Mark', 'Size (mm)', 'Location', 'Shape Code', 'Dia (mm)', 'No. Bars', 'Cut Length (mm)', 'Total Len (m)', 'Weight (kg)'], data.beamRows);
        var s3 = buildSheetXml(pName + ' — COLUMN BAR BENDING SCHEDULE', ['Level', 'Column Mark', 'Size (mm)', 'Bar Type', 'Shape Code', 'Dia (mm)', 'No. Bars', 'Cut Length (mm)', 'Total Len (m)', 'Weight (kg)'], data.colRows);
        var s4 = buildSheetXml(pName + ' — FOOTING & SLAB BAR BENDING SCHEDULE', ['Element', 'Mark', 'Ref', 'Part', 'Shape Code', 'Dia (mm)', 'Count', 'Cut Length (mm)', 'Total Len (m)', 'Weight (kg)'], data.fsRows);

        var styles = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
            '<fonts count="3"><font><sz val="10"/><name val="Calibri"/></font><font><b/><sz val="12"/><color rgb="FF1E3A8A"/><name val="Calibri"/></font><font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts>' +
            '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF1D4ED8"/></patternFill></fill></fills>' +
            '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
            '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
            '<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="2" fillId="2" borderId="0" xfId="0"/></cellXfs>' +
            '</styleSheet>';

        var wb = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
            '<sheet name="BBS_Summary" sheetId="1" r:id="rId1"/>' +
            '<sheet name="Beam_BBS" sheetId="2" r:id="rId2"/>' +
            '<sheet name="Column_BBS" sheetId="3" r:id="rId3"/>' +
            '<sheet name="Footing_Slab_BBS" sheetId="4" r:id="rId4"/>' +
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
            { name: 'xl/worksheets/sheet1.xml', data: s1 },
            { name: 'xl/worksheets/sheet2.xml', data: s2 },
            { name: 'xl/worksheets/sheet3.xml', data: s3 },
            { name: 'xl/worksheets/sheet4.xml', data: s4 }
        ]);
    };

    BbsXlsxExport.buildCsv = function (projectName, dsResult, footingRes, slabRes) {
        var data = BbsXlsxExport.buildData(dsResult, footingRes, slabRes);
        var esc = function (v) { var s = String(v === undefined || v === null ? '' : v); return /[",\n]/.test(s) ? ('"' + s.replace(/"/g, '""') + '"') : s; };
        var lines = ['Element,Level/Ref,Mark,Size/Node,Location/Part,Shape Code,Dia (mm),No. Bars,Cut Length (mm),Total Length (m),Weight (kg)'];
        data.beamRows.forEach(function (r) { lines.push(['Beam'].concat(r).map(esc).join(',')); });
        data.colRows.forEach(function (r) { lines.push(['Column'].concat(r).map(esc).join(',')); });
        data.fsRows.forEach(function (r) { lines.push(r.slice(0, 1).concat(['-'], r.slice(1)).map(esc).join(',')); });
        lines.push('');
        lines.push('DIA SUMMARY,Unit Wt (kg/m),Total Len (m),Weight (kg),Weight (MT)');
        data.diaSummary.forEach(function (r) { lines.push(r.map(esc).join(',')); });
        lines.push('TOTAL STEEL,,,' + data.totalSteelKg + ',' + (data.totalSteelKg / 1000).toFixed(3));
        return lines.join('\n');
    };

    global.BbsXlsxExport = BbsXlsxExport;
})(typeof window !== 'undefined' ? window : globalThis);
