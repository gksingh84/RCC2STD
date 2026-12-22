/*
 * template_io.js — 100% Offline Pure-JS Template Generator (.docx & .xlsx)
 * and Multi-Sheet Excel (.xlsx / SpreadsheetML .xls / .csv) Importer
 * Zero external libraries, zero network, works directly under file:// in Edge & Chrome.
 */
(function (global) {
    'use strict';

    var TemplateIO = {};

    // ---------------- UTF-8 & CRC-32 & Pure-JS ZIP Writer (STORE method 0) ----------------
    var _crcTable = null;
    function getCrcTable() {
        if (_crcTable) return _crcTable;
        _crcTable = new Uint32Array(256);
        for (var i = 0; i < 256; i++) {
            var c = i;
            for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
            _crcTable[i] = c >>> 0;
        }
        return _crcTable;
    }
    function crc32(bytes) {
        var tbl = getCrcTable();
        var crc = 0xFFFFFFFF;
        for (var i = 0; i < bytes.length; i++) crc = tbl[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
        return (crc ^ 0xFFFFFFFF) >>> 0;
    }
    function utf8Bytes(str) {
        if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(String(str));
        var s = unescape(encodeURIComponent(String(str)));
        var out = new Uint8Array(s.length);
        for (var i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
        return out;
    }
    function writeU16(arr, off, v) { arr[off] = v & 0xFF; arr[off + 1] = (v >>> 8) & 0xFF; }
    function writeU32(arr, off, v) {
        arr[off] = v & 0xFF; arr[off + 1] = (v >>> 8) & 0xFF;
        arr[off + 2] = (v >>> 16) & 0xFF; arr[off + 3] = (v >>> 24) & 0xFF;
    }
    function xmlEsc(s) {
        return String(s === null || s === undefined ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
    }

    // Build a valid OOXML ZIP archive (Uint8Array) from [{ name: 'path/file.xml', data: string|Uint8Array }]
    TemplateIO.buildZipBytes = function (files) {
        var localParts = [];
        var centralParts = [];
        var offset = 0;

        files.forEach(function (f) {
            var nameB = utf8Bytes(f.name);
            var dataB = (f.data instanceof Uint8Array) ? f.data : utf8Bytes(f.data);
            var crc = crc32(dataB);

            // Local File Header (30 + nameLen)
            var lfh = new Uint8Array(30 + nameB.length);
            writeU32(lfh, 0, 0x04034b50);
            writeU16(lfh, 4, 20); // version needed
            writeU16(lfh, 6, 0x0800); // UTF-8
            writeU16(lfh, 8, 0);  // STORE
            writeU16(lfh, 10, 0); writeU16(lfh, 12, 0x5421); // date/time
            writeU32(lfh, 14, crc);
            writeU32(lfh, 18, dataB.length);
            writeU32(lfh, 22, dataB.length);
            writeU16(lfh, 26, nameB.length);
            writeU16(lfh, 28, 0);
            lfh.set(nameB, 30);

            localParts.push(lfh, dataB);

            // Central Directory Header (46 + nameLen)
            var cdh = new Uint8Array(46 + nameB.length);
            writeU32(cdh, 0, 0x02014b50);
            writeU16(cdh, 4, 20); writeU16(cdh, 6, 20);
            writeU16(cdh, 8, 0x0800);
            writeU16(cdh, 10, 0);
            writeU16(cdh, 12, 0); writeU16(cdh, 14, 0x5421);
            writeU32(cdh, 16, crc);
            writeU32(cdh, 20, dataB.length);
            writeU32(cdh, 24, dataB.length);
            writeU16(cdh, 28, nameB.length);
            writeU16(cdh, 30, 0); writeU16(cdh, 32, 0);
            writeU16(cdh, 34, 0); writeU16(cdh, 36, 0);
            writeU32(cdh, 38, 0);
            writeU32(cdh, 42, offset);
            cdh.set(nameB, 46);
            centralParts.push(cdh);

            offset += lfh.length + dataB.length;
        });

        var cdSize = centralParts.reduce(function (s, b) { return s + b.length; }, 0);
        var eocd = new Uint8Array(22);
        writeU32(eocd, 0, 0x06054b50);
        writeU16(eocd, 4, 0); writeU16(eocd, 6, 0);
        writeU16(eocd, 8, files.length); writeU16(eocd, 10, files.length);
        writeU32(eocd, 12, cdSize);
        writeU32(eocd, 16, offset);
        writeU16(eocd, 20, 0);

        var total = offset + cdSize + eocd.length;
        var out = new Uint8Array(total);
        var p = 0;
        localParts.forEach(function (b) { out.set(b, p); p += b.length; });
        centralParts.forEach(function (b) { out.set(b, p); p += b.length; });
        out.set(eocd, p);
        return out;
    };

    // ---------------- Master Template Schema (Shared by BOTH Sample .docx and Sample .xlsx) ----------------
    var TEMPLATE_SECTIONS = [
        {
            sheet: 'Geometry',
            title: '1. PROJECT INFORMATION',
            rows: [
                ['Project Name', 'CWPH Electrical Annexe (Sample)', 'Text — shown in STAAD job info'],
                ['Building Name', 'Control Building', 'Text'],
                ['Unit Number', 'UNIT-1', 'Optional tag'],
                ['Description', 'G+1 RCC Moment-Resisting Frame Building', 'Optional notes'],
                ['Length Unit', 'METER', 'METER or MILLIMETER'],
                ['Force Unit', 'KN', 'KN, MTON, NEWTON, or KG']
            ]
        },
        {
            sheet: 'Geometry',
            title: '2. BUILDING GEOMETRY & GRIDS',
            rows: [
                ['Grid Mode X', 'uniform', 'uniform or custom'],
                ['Total Length X', '30', 'm (or mm if Length Unit = MILLIMETER)'],
                ['Grid Intervals X', '6', 'Number of bays along X'],
                ['Custom Spacings X', '', 'Comma-separated (only if Grid Mode X = custom), e.g. 5, 5, 6, 4, 5, 5'],
                ['Grid Mode Z', 'uniform', 'uniform or custom'],
                ['Total Width Z', '15', 'm'],
                ['Grid Intervals Z', '3', 'Number of bays along Z'],
                ['Custom Spacings Z', '', 'Comma-separated (only if Grid Mode Z = custom), e.g. 5, 5, 5']
            ]
        },
        {
            sheet: 'Geometry',
            title: '3. STRUCTURAL LEVELS',
            rows: [
                ['Founding Level', '-2.000', 'm — Lowest column support level'],
                ['Tie Beam Below Ground', '', 'm — Leave blank if not required'],
                ['Plinth Beam Level', '-0.500', 'm TOC — No slabs modelled at plinth'],
                ['Tie Beam Above Ground', '', 'm — Leave blank if not required'],
                ['Floor Beam Level 1', '3.500', 'm TOC — Add Floor Beam Level 2, 3... if multi-storey'],
                ['Floor Beam Level 2', '', 'm TOC — Optional additional floor level'],
                ['Roof Beam Level', '8.000', 'm ROC — Top main roof level']
            ]
        },
        {
            sheet: 'Geometry',
            title: '4. COLUMN, BEAM & SLAB PROPERTIES',
            rows: [
                ['Column Dim X (mm)', '400', 'mm (along Global X)'],
                ['Column Dim Z (mm)', '700', 'mm (along Global Z)'],
                ['Column Orientation (BETA)', '0', '0 or 90 degrees'],
                ['Plinth Main Beam WxD (mm)', '300 x 600', 'Width x Depth in mm'],
                ['Plinth Sec Beam WxD (mm)', '250 x 500', 'Width x Depth in mm (optional)'],
                ['Tie Main Beam WxD (mm)', '250 x 500', 'Width x Depth in mm'],
                ['Tie Sec Beam WxD (mm)', '250 x 500', 'Width x Depth in mm'],
                ['Floor Main Beam WxD (mm)', '300 x 600', 'Width x Depth in mm'],
                ['Floor Sec Beam WxD (mm)', '250 x 500', 'Width x Depth in mm'],
                ['Roof Main Beam WxD (mm)', '300 x 600', 'Width x Depth in mm'],
                ['Roof Sec Beam WxD (mm)', '250 x 500', 'Width x Depth in mm'],
                ['Floor Slab Thickness (mm)', '150', 'mm'],
                ['Roof Slab Thickness (mm)', '150', 'mm'],
                ['Slab Modelling Mode', 'panels', 'panels, plates, or disabled'],
                ['Slab Mesh Size', '1.25', 'm (used when Mode = plates)'],
                ['Beam Arrangement', 'sec_larger_span_auto', 'main_only, sec_larger_span_auto, sec_along_x, sec_along_z'],
                ['Secondary Beams Per Bay', '1', '0, 1, 2...'],
                ['Support Type', 'FIXED', 'FIXED or PINNED']
            ]
        },
        {
            sheet: 'Geometry',
            title: '5. MATERIAL & RCC CONCRETE DESIGN (IS 456:2000)',
            rows: [
                ['Material Preset', 'M25', 'M25 or M30 (auto-fills E, Poisson, Density, Zero-Density Slab Mat)'],
                ['Enable Concrete Design', 'YES', 'YES or NO'],
                ['Concrete Grade FC (MPa)', '25', 'MPa (auto-converted to STAAD active unit)'],
                ['Main Steel FYMAIN (MPa)', '500', 'MPa (e.g. 415, 500, 550)'],
                ['Secondary Steel FYSEC (MPa)', '500', 'MPa (stirrups / ties)'],
                ['Column Clear Cover (mm)', '40', 'mm'],
                ['Column Max Steel Ratio (%)', '4.0', '%'],
                ['Column RFACE', '4', '4 or 2'],
                ['Column BRACE', '3', '3=Braced Y&Z, 0=Unbraced, 1=Y, 2=Z'],
                ['Column Base ELY', '1.2', 'Auto-scaled per column piece by unbraced length'],
                ['Column Base ELZ', '1.2', 'Auto-scaled per column piece by unbraced length'],
                ['Beam Clear Cover (mm)', '30', 'mm'],
                ['Beam Max Steel Ratio (%)', '2.5', '%'],
                ['Min Main Bar Dia (mm)', '12', 'mm (optional — leave blank to omit)'],
                ['Max Main Bar Dia (mm)', '32', 'mm (optional — leave blank to omit)'],
                ['Min Sec Bar Dia (mm)', '8', 'mm (optional — leave blank to omit)']
            ]
        },
        {
            sheet: 'Loads',
            title: '6. DEAD LOAD CALCULATIONS (LOAD 1)',
            rows: [
                ['Enable Dead Load', 'YES', 'YES or NO'],
                ['Include Self Weight', 'YES', 'YES or NO (SELFWEIGHT Y -1)'],
                ['RCC Unit Weight (kN/m3)', '25', 'kN/m3'],
                ['Floor Finish Unit Weight (kN/m3)', '24', 'kN/m3'],
                ['Floor Slab Thk DL (m)', '0.15', 'm'],
                ['Floor Finish Thk (m)', '0.05', 'm'],
                ['Screed Unit Weight (kN/m3)', '24', 'kN/m3'],
                ['Roof Slab Thk DL (m)', '0.15', 'm'],
                ['Roof Screed Thk (m)', '0.04', 'm'],
                ['Wearing Course Thk (m)', '0.025', 'm'],
                ['Chequered Tile Thk (m)', '0.025', 'm'],
                ['Waterproofing Load (kN/m2)', '0.15', 'kN/m2'],
                ['Brick Unit Weight (kN/m3)', '19', 'kN/m3'],
                ['Plaster Unit Weight (kN/m3)', '21', 'kN/m3'],
                ['Wall Thickness (mm)', '230', 'mm'],
                ['Outside Plaster Thk (mm)', '20', 'mm'],
                ['Inside Plaster Thk (mm)', '18', 'mm'],
                ['Parapet Material', 'rcc', 'rcc or brick'],
                ['Parapet Thickness (m)', '0.125', 'm'],
                ['Parapet Height (m)', '1.0', 'm'],
                ['Roof Projection (m)', '0.75', 'm (eccentricity for UMOM)']
            ]
        },
        {
            sheet: 'Loads',
            title: '7. LIVE LOAD CALCULATIONS (LOAD 2)',
            rows: [
                ['Enable Live Load', 'YES', 'YES or NO'],
                ['Floor Live Load (kN/m2)', '4.0', 'kN/m2'],
                ['AHU Live Load (kN/m2)', '', 'kN/m2 (optional)'],
                ['Machine Room Live Load (kN/m2)', '', 'kN/m2 (optional)'],
                ['Toilet Live Load (kN/m2)', '', 'kN/m2 (optional)'],
                ['Roof Live Load (kN/m2)', '1.5', 'kN/m2']
            ]
        },
        {
            sheet: 'Loads',
            title: '8. WIND LOAD — IS 875 (PART 3): 2015 (LOAD 3-10)',
            rows: [
                ['Enable Wind Load', 'YES', 'YES or NO'],
                ['Basic Wind Speed Vb (m/s)', '44', 'm/s (IS 875 Appendix A)'],
                ['Terrain Category', '2', '1, 2, 3, or 4'],
                ['Ground Level (m)', '-0.5', 'm (can be negative or decimal)'],
                ['Wind Factor k1', '1.0', 'Risk coefficient'],
                ['Wind Factor k3', '1.0', 'Topography factor'],
                ['Wind Factor k4', '1.0', 'Cyclonic importance factor'],
                ['Wind Factor Kd', '0.9', 'Directionality factor'],
                ['Wind Factor Ka', '0.9', 'Area averaging factor'],
                ['Wind Factor Kc', '0.9', 'Combination factor'],
                ['Enclosure Type', 'enclosed', 'enclosed (0.2), medium (0.5), large (0.7), custom'],
                ['Internal Pressure |Cpi|', '0.2', 'Magnitude'],
                ['Wind Case Mode', '8case', '8case (+CPI/-CPI) or 4case (envelope)'],
                ['Include Wind Parapet', 'NO', 'YES or NO'],
                ['Wind Parapet Height (m)', '1.0', 'm'],
                ['Include Roof Uplift', 'NO', 'YES or NO (vertical PR GY + only)']
            ]
        },
        {
            sheet: 'Loads',
            title: '9. SEISMIC LOAD (IS 1893:2016) & COMBINATIONS',
            rows: [
                ['Enable Seismic Load', 'YES', 'YES or NO'],
                ['Seismic Zone', 'II', 'II, III, IV, or V'],
                ['Importance Factor I', '1.5', '1.0, 1.2, or 1.5'],
                ['Response Reduction R', '5.0', '3.0 (OMRF) or 5.0 (SMRF)'],
                ['Soil Type', '2', '1 (Hard), 2 (Medium), or 3 (Soft)'],
                ['Damping Ratio', '0.05', 'e.g. 0.05 (5%)'],
                ['Modal Combination', 'SRSS', 'SRSS or CQC'],
                ['Cut Off Mode Shape', '50', 'Number of modes'],
                ['Include Vertical Seismic Y', 'YES', 'YES or NO'],
                ['Include Load Combinations', 'YES', 'YES or NO (IS 456 / IS 1893)'],
                ['Include Unfactored Service Combs', 'YES', 'YES or NO'],
                ['Perform Analysis Statics Check', 'YES', 'YES or NO']
            ]
        }
    ];

    TemplateIO.TEMPLATE_SECTIONS = TEMPLATE_SECTIONS;

    // ---------------- Formatted Word (.docx) Template Generator (Times New Roman 11 pt, Fixed Widths, Clean Wrapping) ----------------
    function docxCell(text, opts) {
        opts = opts || {};
        var bg = opts.bg ? ('<w:shd w:val="clear" w:color="auto" w:fill="' + opts.bg + '"/>') : '';
        var b = opts.bold ? '<w:b/>' : '';
        var italic = opts.italic ? '<w:i/>' : '';
        var sz = opts.sz ? opts.sz : 22; // half-points: 22 = 11 pt
        var col = opts.color ? ('<w:color w:val="' + opts.color + '"/>') : '';
        var w = opts.w ? ('<w:tcW w:w="' + opts.w + '" w:type="dxa"/>') : '';
        var span = opts.span ? ('<w:gridSpan w:val="' + opts.span + '"/>') : '';
        var align = opts.align ? ('<w:jc w:val="' + opts.align + '"/>') : '';
        return '<w:tc><w:tcPr>' + w + span + bg +
            '<w:vAlign w:val="center"/>' +
            '<w:tcMar><w:top w:w="90" w:type="dxa"/><w:bottom w:w="90" w:type="dxa"/><w:left w:w="130" w:type="dxa"/><w:right w:w="130" w:type="dxa"/></w:tcMar>' +
            '</w:tcPr><w:p><w:pPr><w:spacing w:before="20" w:after="20" w:line="264" w:lineRule="auto"/>' + align + '</w:pPr>' +
            '<w:r><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman" w:eastAsia="Times New Roman"/>' +
            b + italic + col + '<w:sz w:val="' + sz + '"/><w:szCs w:val="' + sz + '"/></w:rPr>' +
            '<w:t xml:space="preserve">' + xmlEsc(text) + '</w:t></w:r></w:p></w:tc>';
    }

    TemplateIO.buildSampleDocxBytes = function () {
        var bodyParts = [];
        // A4 width = 11906 dxa, margins L=850 R=850 (~15 mm) => usable width = 10206 dxa
        var W_TOTAL = 10206;
        var W_COL1 = 3500; // Parameter
        var W_COL2 = 2500; // Value
        var W_COL3 = 4206; // Unit / Guidance

        // Banner table
        bodyParts.push('<w:tbl><w:tblPr><w:tblW w:w="' + W_TOTAL + '" w:type="dxa"/><w:tblLayout w:type="fixed"/>' +
            '<w:tblBorders><w:top w:val="none"/><w:left w:val="none"/><w:bottom w:val="single" w:sz="18" w:color="1D4ED8"/><w:right w:val="none"/><w:insideH w:val="none"/><w:insideV w:val="none"/></w:tblBorders></w:tblPr>' +
            '<w:tblGrid><w:gridCol w:w="' + W_TOTAL + '"/></w:tblGrid>' +
            '<w:tr><w:trPr><w:cantSplit/></w:trPr>' + docxCell('RCC2STD — STRUCTURAL MODEL INPUT DATA SHEET', { w: W_TOTAL, bg: '1E3A8A', bold: true, color: 'FFFFFF', sz: 28, align: 'center' }) + '</w:tr>' +
            '<w:tr><w:trPr><w:cantSplit/></w:trPr>' + docxCell('Fill in the blue Value column below and upload this .docx file in Tab 2 (Import Input Document). Keep Column 1 parameter names unchanged. Leave optional rows blank — blank values are flagged and never silently assumed.', { w: W_TOTAL, bg: 'EFF6FF', color: '1E40AF', sz: 22, italic: true }) + '</w:tr>' +
            '</w:tbl>');
        bodyParts.push('<w:p><w:pPr><w:spacing w:before="80" w:after="40"/></w:pPr></w:p>');

        var borders = '<w:tblBorders>' +
            '<w:top w:val="single" w:sz="8" w:color="94A3B8"/>' +
            '<w:left w:val="single" w:sz="8" w:color="94A3B8"/>' +
            '<w:bottom w:val="single" w:sz="8" w:color="94A3B8"/>' +
            '<w:right w:val="single" w:sz="8" w:color="94A3B8"/>' +
            '<w:insideH w:val="single" w:sz="4" w:color="CBD5E1"/>' +
            '<w:insideV w:val="single" w:sz="4" w:color="CBD5E1"/>' +
            '</w:tblBorders>';

        TEMPLATE_SECTIONS.forEach(function (sec) {
            bodyParts.push('<w:p><w:pPr><w:keepNext/><w:spacing w:before="180" w:after="60"/></w:pPr>' +
                '<w:r><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/>' +
                '<w:b/><w:color w:val="1E3A8A"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr>' +
                '<w:t>' + xmlEsc(sec.title) + '</w:t></w:r></w:p>');
            var rowsXml = [];
            rowsXml.push('<w:tr><w:trPr><w:tblHeader/><w:cantSplit/></w:trPr>' +
                docxCell('Parameter', { w: W_COL1, bg: '1E40AF', bold: true, color: 'FFFFFF', sz: 22 }) +
                docxCell('Value', { w: W_COL2, bg: '1E40AF', bold: true, color: 'FFFFFF', sz: 22, align: 'center' }) +
                docxCell('Unit / Guidance', { w: W_COL3, bg: '1E40AF', bold: true, color: 'FFFFFF', sz: 22 }) +
                '</w:tr>');
            sec.rows.forEach(function (r, idx) {
                var rowBg = (idx % 2 === 1) ? 'F8FAFC' : 'FFFFFF';
                rowsXml.push('<w:tr><w:trPr><w:cantSplit/></w:trPr>' +
                    docxCell(r[0], { w: W_COL1, bg: rowBg, bold: true, color: '0F172A', sz: 22 }) +
                    docxCell(r[1], { w: W_COL2, bg: 'EFF6FF', color: '1D4ED8', bold: true, sz: 22, align: 'center' }) +
                    docxCell(r[2], { w: W_COL3, bg: rowBg, color: '334155', sz: 22 }) +
                    '</w:tr>');
            });
            bodyParts.push('<w:tbl><w:tblPr><w:tblW w:w="' + W_TOTAL + '" w:type="dxa"/><w:tblLayout w:type="fixed"/>' + borders + '</w:tblPr>' +
                '<w:tblGrid><w:gridCol w:w="' + W_COL1 + '"/><w:gridCol w:w="' + W_COL2 + '"/><w:gridCol w:w="' + W_COL3 + '"/></w:tblGrid>' +
                rowsXml.join('') + '</w:tbl>');
        });

        bodyParts.push('<w:p><w:pPr><w:spacing w:before="160" w:after="0"/></w:pPr>' +
            '<w:r><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/>' +
            '<w:i/><w:color w:val="64748B"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr>' +
            '<w:t>Generated by RCC2STD (100% Offline). Keep parameter names in Column 1 unchanged for automatic recognition. Review all imported values and STAAD.Pro commands independently before structural analysis or design.</w:t></w:r></w:p>');
        bodyParts.push('<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="850" w:right="850" w:bottom="850" w:left="850"/></w:sectPr>');

        var docXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
            bodyParts.join('') + '</w:body></w:document>';

        var contentTypes = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
            '<Default Extension="xml" ContentType="application/xml"/>' +
            '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
            '</Types>';
        var rels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
            '</Relationships>';

        return TemplateIO.buildZipBytes([
            { name: '[Content_Types].xml', data: contentTypes },
            { name: '_rels/.rels', data: rels },
            { name: 'word/document.xml', data: docXml }
        ]);
    };

    // ---------------- Formatted Excel (.xlsx) Template Generator ----------------
    function colLetter(idx0) {
        var s = '', n = idx0 + 1;
        while (n > 0) {
            var r = (n - 1) % 26;
            s = String.fromCharCode(65 + r) + s;
            n = Math.floor((n - 1) / 26);
        }
        return s;
    }

    function xlsxCell(ref, val, styleIdx) {
        var sAttr = styleIdx ? (' s="' + styleIdx + '"') : '';
        if (val === '' || val === null || val === undefined) {
            return '<c r="' + ref + '"' + sAttr + '/>';
        }
        if (typeof val === 'number' && isFinite(val)) {
            return '<c r="' + ref + '"' + sAttr + '><v>' + val + '</v></c>';
        }
        return '<c r="' + ref + '"' + sAttr + ' t="inlineStr"><is><t xml:space="preserve">' + xmlEsc(val) + '</t></is></c>';
    }

    function estimateWrappedHeight(texts, colChars, lineHt, padHt) {
        var maxLines = 1;
        for (var i = 0; i < texts.length; i++) {
            var s = String(texts[i] === null || texts[i] === undefined ? '' : texts[i]);
            var w = Math.max(8, colChars[i] - 3);
            var lines = 0;
            s.split(/\r?\n/).forEach(function (part) {
                lines += Math.max(1, Math.ceil(part.length / w));
            });
            if (lines > maxLines) maxLines = lines;
        }
        return Math.max(22, Math.round(maxLines * lineHt + padHt));
    }

    function buildSheetXml(sheetTitle, sections, introText) {
        var COL_A = 40; // Parameter width (chars)
        var COL_B = 34; // Value width (chars)
        var COL_C = 64; // Unit / Guidance width (chars)
        var rowsXml = [];
        var rIdx = 1;
        // Banner row
        rowsXml.push('<row r="' + rIdx + '" ht="32" customHeight="1">' +
            xlsxCell('A' + rIdx, sheetTitle, 1) +
            xlsxCell('B' + rIdx, '', 1) +
            xlsxCell('C' + rIdx, '', 1) + '</row>');
        rIdx++;
        if (introText) {
            var introHt = estimateWrappedHeight([introText], [COL_A + COL_B + COL_C], 16, 12);
            rowsXml.push('<row r="' + rIdx + '" ht="' + introHt + '" customHeight="1">' +
                xlsxCell('A' + rIdx, introText, 2) +
                xlsxCell('B' + rIdx, '', 2) +
                xlsxCell('C' + rIdx, '', 2) + '</row>');
            rIdx++;
        }
        rowsXml.push('<row r="' + rIdx + '" ht="10" customHeight="1"/>');
        rIdx++;

        sections.forEach(function (sec) {
            rowsXml.push('<row r="' + rIdx + '" ht="24" customHeight="1">' +
                xlsxCell('A' + rIdx, sec.title, 3) +
                xlsxCell('B' + rIdx, '', 3) +
                xlsxCell('C' + rIdx, '', 3) + '</row>');
            rIdx++;
            rowsXml.push('<row r="' + rIdx + '" ht="23" customHeight="1">' +
                xlsxCell('A' + rIdx, 'Parameter', 4) +
                xlsxCell('B' + rIdx, 'Value', 4) +
                xlsxCell('C' + rIdx, 'Unit / Guidance', 4) + '</row>');
            rIdx++;
            sec.rows.forEach(function (row) {
                var rawVal = row[1];
                var typedVal = (rawVal !== '' && /^-?\d+(?:\.\d+)?$/.test(String(rawVal).trim())) ? Number(rawVal) : rawVal;
                var rowHt = estimateWrappedHeight([row[0], rawVal, row[2]], [COL_A, COL_B, COL_C], 15.5, 9);
                rowsXml.push('<row r="' + rIdx + '" ht="' + rowHt + '" customHeight="1">' +
                    xlsxCell('A' + rIdx, row[0], 5) +
                    xlsxCell('B' + rIdx, typedVal, 6) +
                    xlsxCell('C' + rIdx, row[2], 7) + '</row>');
                rIdx++;
            });
            rowsXml.push('<row r="' + rIdx + '" ht="10" customHeight="1"/>');
            rIdx++;
        });

        var merges = '<mergeCells count="2"><mergeCell ref="A1:C1"/><mergeCell ref="A2:C2"/></mergeCells>';
        return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
            '<sheetViews><sheetView workbookViewId="0" showGridLines="1"/></sheetViews>' +
            '<cols>' +
            '<col min="1" max="1" width="' + COL_A + '" customWidth="1"/>' +
            '<col min="2" max="2" width="' + COL_B + '" customWidth="1"/>' +
            '<col min="3" max="3" width="' + COL_C + '" customWidth="1"/>' +
            '</cols>' +
            '<sheetData>' + rowsXml.join('') + '</sheetData>' +
            (introText ? merges : '<mergeCells count="1"><mergeCell ref="A1:C1"/></mergeCells>') +
            '<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.25" footer="0.25"/>' +
            '</worksheet>';
    }

    TemplateIO.buildSampleXlsxBytes = function () {
        var geomSecs = TEMPLATE_SECTIONS.filter(function (s) { return s.sheet === 'Geometry'; });
        var loadSecs = TEMPLATE_SECTIONS.filter(function (s) { return s.sheet === 'Loads'; });
        var instrSecs = [{
            title: 'HOW TO USE THIS EXCEL INPUT TEMPLATE',
            rows: [
                ['Step 1', 'Edit blue Value cells', 'Modify only Column B (Value) on Geometry and Loads sheets. Keep Column A names unchanged.'],
                ['Step 2', 'Optional / blank values', 'Leave optional rows blank (e.g. Tie Beams, AHU/Machine/Toilet LL, Bar Dia). Blanks are flagged, not assumed.'],
                ['Step 3', 'Multi-storey floors', 'Add Floor Beam Level 3, Floor Beam Level 4... below Floor Beam Level 2 if needed.'],
                ['Step 4', 'Wall & plaster thickness', 'Enter Wall Thickness, Outside Plaster Thk, and Inside Plaster Thk in mm (e.g. 230, 20, 18).'],
                ['Step 5', 'Concrete Design bar dias', 'Enter Min/Max Main and Min Sec bar diameters in mm (e.g. 12, 32, 8).'],
                ['Step 6', 'Ground Level (Wind)', 'Accepts negative or decimal values (e.g. -0.5 or 0.0).'],
                ['Step 7', 'Upload in tool', 'Save as .xlsx and upload in Tab 2 (Import Input Document).'],
                ['Step 8', 'Engineering review', 'Verify all imported values, 3D geometry, .STD commands, and STAAD.Pro results before final design.']
            ]
        }];

        var sheet1 = buildSheetXml('RCC2STD — GEOMETRY, LEVELS & DESIGN INPUTS', geomSecs, 'Fill blue cells in Column B (Value). Keep Column A parameter names intact.');
        var sheet2 = buildSheetXml('RCC2STD — DEAD, LIVE, WIND & SEISMIC LOADS', loadSecs, 'Dead Load (kN/m3, m, wall/plaster mm), Live Load (kN/m2), Wind (IS 875:2015), Seismic (IS 1893:2016).');
        var sheet3 = buildSheetXml('RCC2STD — INSTRUCTIONS', instrSecs, 'Quick reference guide for engineers preparing RCC building input files.');

        var stylesXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
            '<fonts count="7">' +
            '<font><sz val="11"/><color rgb="FF0F172A"/><name val="Times New Roman"/></font>' + // 0 default 11pt TNR
            '<font><b/><sz val="14"/><color rgb="FFFFFFFF"/><name val="Times New Roman"/></font>' + // 1 banner
            '<font><i/><sz val="11"/><color rgb="FF1E40AF"/><name val="Times New Roman"/></font>' + // 2 intro 11pt TNR
            '<font><b/><sz val="12"/><color rgb="FF1E3A8A"/><name val="Times New Roman"/></font>' + // 3 section 12pt TNR
            '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Times New Roman"/></font>' + // 4 table header 11pt TNR
            '<font><b/><sz val="11"/><color rgb="FF1D4ED8"/><name val="Times New Roman"/></font>' + // 5 editable blue value 11pt TNR
            '<font><b/><sz val="11"/><color rgb="FF0F172A"/><name val="Times New Roman"/></font>' + // 6 bold param 11pt TNR
            '</fonts>' +
            '<fills count="6">' +
            '<fill><patternFill patternType="none"/></fill>' + // 0
            '<fill><patternFill patternType="gray125"/></fill>' + // 1
            '<fill><patternFill patternType="solid"><fgColor rgb="FF1E3A8A"/></patternFill></fill>' + // 2 navy banner
            '<fill><patternFill patternType="solid"><fgColor rgb="FFEFF6FF"/></patternFill></fill>' + // 3 soft blue
            '<fill><patternFill patternType="solid"><fgColor rgb="FF1E40AF"/></patternFill></fill>' + // 4 header blue
            '<fill><patternFill patternType="solid"><fgColor rgb="FFF1F5F9"/></patternFill></fill>' + // 5 section slate
            '</fills>' +
            '<borders count="2">' +
            '<border><left/><right/><top/><bottom/><diagonal/></border>' +
            '<border><left style="thin"><color rgb="FF94A3B8"/></left><right style="thin"><color rgb="FF94A3B8"/></right><top style="thin"><color rgb="FF94A3B8"/></top><bottom style="thin"><color rgb="FF94A3B8"/></bottom><diagonal/></border>' +
            '</borders>' +
            '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
            '<cellXfs count="8">' +
            '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' + // 0 default
            '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>' + // 1 banner
            '<xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" indent="1" wrapText="1"/></xf>' + // 2 intro
            '<xf numFmtId="0" fontId="3" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" indent="1" wrapText="1"/></xf>' + // 3 section
            '<xf numFmtId="0" fontId="4" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>' + // 4 col header
            '<xf numFmtId="0" fontId="6" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" indent="1" wrapText="1"/></xf>' + // 5 param bold
            '<xf numFmtId="0" fontId="5" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>' + // 6 editable val
            '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" indent="1" wrapText="1"/></xf>' + // 7 notes
            '</cellXfs></styleSheet>';

        var wbXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
            '<sheets>' +
            '<sheet name="Geometry" sheetId="1" r:id="rId1"/>' +
            '<sheet name="Loads" sheetId="2" r:id="rId2"/>' +
            '<sheet name="Instructions" sheetId="3" r:id="rId3"/>' +
            '</sheets></workbook>';

        var wbRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
            '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>' +
            '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>' +
            '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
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
            '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
            '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
            '<Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
            '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
            '</Types>';

        return TemplateIO.buildZipBytes([
            { name: '[Content_Types].xml', data: contentTypes },
            { name: '_rels/.rels', data: rootRels },
            { name: 'xl/workbook.xml', data: wbXml },
            { name: 'xl/_rels/workbook.xml.rels', data: wbRels },
            { name: 'xl/styles.xml', data: stylesXml },
            { name: 'xl/worksheets/sheet1.xml', data: sheet1 },
            { name: 'xl/worksheets/sheet2.xml', data: sheet2 },
            { name: 'xl/worksheets/sheet3.xml', data: sheet3 }
        ]);
    };

    // ---------------- Pure-JS Excel (.xlsx / SpreadsheetML .xls / .csv) Reader ----------------
    function decodeXmlEnt(s) {
        return String(s || '')
            .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
            .replace(/&apos;/g, "'").replace(/&#x([0-9a-fA-F]+);/g, function (_, h) { return String.fromCharCode(parseInt(h, 16)); })
            .replace(/&#(\d+);/g, function (_, d) { return String.fromCharCode(parseInt(d, 10)); })
            .replace(/&amp;/g, '&');
    }

    function colIndexFromRef(ref) {
        var m = /^([A-Z]+)/i.exec(ref || '');
        if (!m) return 0;
        var s = m[1].toUpperCase();
        var n = 0;
        for (var i = 0; i < s.length; i++) n = n * 26 + (s.charCodeAt(i) - 64);
        return n - 1;
    }

    function parseSharedStrings(xml) {
        var out = [];
        if (!xml) return out;
        var siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
        var m;
        while ((m = siRe.exec(xml)) !== null) {
            var parts = [];
            var tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
            var tm;
            while ((tm = tRe.exec(m[1])) !== null) parts.push(decodeXmlEnt(tm[1]));
            out.push(parts.join(''));
        }
        return out;
    }

    function parseWorksheetXml(xml, sharedStrings) {
        var rows = [];
        var rRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
        var rm;
        while ((rm = rRe.exec(xml)) !== null) {
            var cells = [];
            var cRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
            var cm;
            while ((cm = cRe.exec(rm[1])) !== null) {
                var attrs = cm[1] || '';
                var inner = cm[2] || '';
                var refM = /\br="([^"]+)"/.exec(attrs);
                var tM = /\bt="([^"]+)"/.exec(attrs);
                var col = refM ? colIndexFromRef(refM[1]) : cells.length;
                var type = tM ? tM[1] : '';
                var val = '';
                if (type === 's') {
                    var vM = /<v[^>]*>([\s\S]*?)<\/v>/.exec(inner);
                    var idx = vM ? parseInt(vM[1], 10) : -1;
                    val = (idx >= 0 && idx < sharedStrings.length) ? sharedStrings[idx] : '';
                } else if (type === 'inlineStr') {
                    var tParts = [];
                    var trRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
                    var tx;
                    while ((tx = trRe.exec(inner)) !== null) tParts.push(decodeXmlEnt(tx[1]));
                    val = tParts.join('');
                } else if (type === 'str') {
                    var vs = /<v[^>]*>([\s\S]*?)<\/v>/.exec(inner);
                    val = vs ? decodeXmlEnt(vs[1]) : '';
                } else {
                    var vn = /<v[^>]*>([\s\S]*?)<\/v>/.exec(inner);
                    val = vn ? decodeXmlEnt(vn[1]) : '';
                }
                while (cells.length <= col) cells.push('');
                cells[col] = String(val).trim();
            }
            if (cells.some(function (c) { return c.length > 0; })) rows.push(cells);
        }
        return rows;
    }

    function parseCsvText(txt) {
        var rows = [];
        txt.split(/\r?\n/).forEach(function (line) {
            if (!line.trim()) return;
            var cols = [];
            var cur = '', inQ = false;
            for (var i = 0; i < line.length; i++) {
                var ch = line[i];
                if (ch === '"') {
                    if (inQ && line[i + 1] === '"') { cur += '"'; i++; }
                    else inQ = !inQ;
                } else if (ch === ',' && !inQ) {
                    cols.push(cur.trim()); cur = '';
                } else cur += ch;
            }
            cols.push(cur.trim());
            rows.push(cols);
        });
        return rows;
    }

    TemplateIO.parseExcelArrayBuffer = async function (arrayBuffer, fileName) {
        var name = String(fileName || '').toLowerCase();
        var bytes = new Uint8Array(arrayBuffer);
        // Check ZIP magic bytes PK (0x50 0x4B) => real .xlsx
        if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4B) {
            if (typeof DocxLibrary === 'undefined' || !DocxLibrary.listZipEntries) {
                throw new Error('DocxLibrary ZIP reader not available.');
            }
            var zip = DocxLibrary.listZipEntries(arrayBuffer);
            var ssXml = await DocxLibrary.extractZipEntryText(zip, 'xl/sharedStrings.xml');
            var shared = parseSharedStrings(ssXml);
            var sheetNames = Object.keys(zip.entries)
                .filter(function (k) { return /^xl\/worksheets\/sheet\d+\.xml$/i.test(k); })
                .sort(function (a, b) {
                    var na = parseInt((a.match(/(\d+)/) || [0, 0])[1], 10);
                    var nb = parseInt((b.match(/(\d+)/) || [0, 0])[1], 10);
                    return na - nb;
                });
            if (sheetNames.length === 0) throw new Error('No worksheets found inside .xlsx file.');
            var allRows = [];
            var allTables = [];
            for (var i = 0; i < sheetNames.length; i++) {
                var sx = await DocxLibrary.extractZipEntryText(zip, sheetNames[i]);
                if (!sx) continue;
                var sRows = parseWorksheetXml(sx, shared);
                allTables.push(sRows);
                allRows = allRows.concat(sRows);
            }
            return { rows: allRows, tables: allTables, source: 'xlsx' };
        }
        // Fallback: SpreadsheetML XML (.xls) or CSV
        var text = (typeof TextDecoder !== 'undefined') ? new TextDecoder('utf-8').decode(bytes) : '';
        if (text.indexOf('<Workbook') !== -1 || text.indexOf('<Row') !== -1) {
            var rows = [];
            var rm = /<Row\b[^>]*>([\s\S]*?)<\/Row>/gi;
            var m;
            while ((m = rm.exec(text)) !== null) {
                var cols = [];
                var dm = /<Data\b[^>]*>([\s\S]*?)<\/Data>/gi;
                var d;
                while ((d = dm.exec(m[1])) !== null) cols.push(decodeXmlEnt(d[1]).trim());
                if (cols.some(Boolean)) rows.push(cols);
            }
            return { rows: rows, tables: [rows], source: 'xml-xls' };
        }
        if (name.endsWith('.csv') || text.indexOf(',') !== -1) {
            var cRows = parseCsvText(text);
            return { rows: cRows, tables: [cRows], source: 'csv' };
        }
        throw new Error('Unsupported Excel format. Save your file as .xlsx (or .csv) and try again.');
    };

    TemplateIO.parseExcelFile = async function (file) {
        if (!file) throw new Error('No file provided.');
        var buf = await file.arrayBuffer();
        return this.parseExcelArrayBuffer(buf, file.name);
    };

    // ---------------- Structured Key-Value Parser (Works for BOTH .docx & .xlsx Templates) ----------------
    function normKey(s) {
        return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    }
    function parseYesNo(v) {
        var s = String(v || '').trim().toLowerCase();
        if (s === 'yes' || s === 'true' || s === '1' || s === 'on' || s === 'y') return true;
        if (s === 'no' || s === 'false' || s === '0' || s === 'off' || s === 'n') return false;
        return null;
    }
    function parseNum(v) {
        if (v === null || v === undefined) return null;
        var s = String(v).trim().replace(/,/g, '');
        if (!s) return null;
        var m = s.match(/^[+-]?\d+(?:\.\d+)?/);
        if (!m) return null;
        var n = Number(m[0]);
        return isFinite(n) ? n : null;
    }
    function parseWxD(v) {
        var m = String(v || '').match(/(\d+(?:\.\d+)?)\s*[x×X*,/\s]\s*(\d+(?:\.\d+)?)/);
        if (!m) return null;
        return { w: Number(m[1]), d: Number(m[2]) };
    }

    // Extract structured key/value pairs from parsed tables (rows = array of [param, value, notes])
    TemplateIO.parseStructuredTables = function (tables) {
        var map = {};
        var floorLevels = [];
        var matched = [];
        var missing = [];

        (tables || []).forEach(function (tbl) {
            (tbl || []).forEach(function (row) {
                if (!row || row.length < 2) return;
                var rawK = String(row[0] || '').trim();
                var rawV = String(row[1] || '').trim();
                var nk = normKey(rawK);
                if (!nk || nk === 'parameter' || nk.indexOf('step') === 0) return;
                map[nk] = { rawK: rawK, rawV: rawV };
                var fm = /^floorbeamlevel(\d+)$/.exec(nk);
                if (fm) {
                    var n = parseNum(rawV);
                    if (n !== null) floorLevels.push({ idx: parseInt(fm[1], 10), elev: n, rawK: rawK });
                }
            });
        });

        // Require at least 3 recognized template keys to consider this a structured template
        var keyHits = ['projectname', 'totallengthx', 'totalwidthz', 'foundinglevel', 'columndimxmm', 'basicwindspeedvbms', 'seismiczone', 'enabledeadload']
            .filter(function (k) { return map[k] !== undefined; }).length;
        if (keyHits < 2) return null; // Caller falls back to legacy DocxImport.parseLines

        function val(k, label) {
            var e = map[k];
            if (!e || e.rawV === '') {
                if (label) missing.push({ label: label, status: 'Blank / Optional', action: 'Confirm or enter manually if needed.' });
                return null;
            }
            matched.push({ label: label || e.rawK, value: e.rawV, source: e.rawK + ': ' + e.rawV });
            return e.rawV;
        }

        floorLevels.sort(function (a, b) { return a.idx - b.idx; });

        return {
            isStructured: true,
            map: map,
            floorLevels: floorLevels,
            matched: matched,
            missing: missing,
            getVal: val,
            parseNum: parseNum,
            parseYesNo: parseYesNo,
            parseWxD: parseWxD,
            // Pre-build summary arrays for existing displayDocxReport()
            matchedPreview: (function () {
                var out = [];
                Object.keys(map).forEach(function (k) {
                    if (map[k].rawV !== '') out.push({ param: map[k].rawK, value: map[k].rawV, source: 'Template' });
                });
                return out;
            })(),
            missingPreview: (function () {
                var out = [];
                Object.keys(map).forEach(function (k) {
                    if (map[k].rawV === '') out.push({ param: map[k].rawK, status: 'Not Specified', action: 'Optional — enter manually if needed.' });
                });
                return out;
            })()
        };
    };

    // Apply parsed structured template cleanly onto state.project (Geometry + Levels + Sections + Material + Design + DL + LL + Wind + Seismic)
    TemplateIO.applyStructuredToProject = function (project, parsed) {
        if (!project || !parsed || !parsed.map) return 0;
        var m = parsed.map;
        var applied = 0;
        function raw(k) { return m[k] ? m[k].rawV : ''; }
        function num(k) { return parseNum(raw(k)); }
        function yn(k) { return parseYesNo(raw(k)); }
        function str(k) { return raw(k).trim(); }

        // 1. Project Info
        if (str('projectname')) { project.projectName = str('projectname'); applied++; }
        if (str('buildingname')) { project.buildingName = str('buildingname'); applied++; }
        if (str('unitnumber')) { project.unitNumber = str('unitnumber'); applied++; }
        if (str('description')) { project.description = str('description'); applied++; }
        var lu = str('lengthunit').toUpperCase();
        if (lu === 'METER' || lu === 'MILLIMETER') { project.lengthUnit = lu; applied++; }
        var fu = str('forceunit').toUpperCase();
        if (fu === 'KN' || fu === 'MTON' || fu === 'NEWTON' || fu === 'KG') { project.forceUnit = fu; applied++; }

        // 2. Geometry
        var gxm = str('gridmodex').toLowerCase();
        if (gxm === 'uniform' || gxm === 'custom') { project.geometry.xMode = gxm; applied++; }
        if (num('totallengthx') !== null) { project.geometry.lengthX = num('totallengthx'); applied++; }
        if (num('gridintervalsx') !== null) { project.geometry.intervalsX = Math.round(num('gridintervalsx')); applied++; }
        if (str('customspacingsx')) { project.geometry.customSpacingsX = str('customspacingsx'); applied++; }

        var gzm = str('gridmodez').toLowerCase();
        if (gzm === 'uniform' || gzm === 'custom') { project.geometry.zMode = gzm; applied++; }
        if (num('totalwidthz') !== null) { project.geometry.lengthZ = num('totalwidthz'); applied++; }
        if (num('gridintervalsz') !== null) { project.geometry.intervalsZ = Math.round(num('gridintervalsz')); applied++; }
        if (str('customspacingsz')) { project.geometry.customSpacingsZ = str('customspacingsz'); applied++; }

        // 3. Structural Levels
        var newLevels = [];
        var fnd = num('foundinglevel');
        newLevels.push({ id: 'lv_founding', name: 'Founding Level', category: 'founding', elevation: fnd, reference: 'As specified', mandatory: true, enabled: fnd !== null, hasBeams: false, hasSlab: false });
        var tbg = num('tiebeambelowground');
        newLevels.push({ id: 'lv_tie_below', name: 'Tie Beam Below Ground', category: 'tie_below', elevation: tbg, reference: 'As specified', mandatory: false, enabled: tbg !== null, hasBeams: true, hasSlab: false });
        var pln = num('plinthbeamlevel');
        newLevels.push({ id: 'lv_plinth', name: 'Plinth Beam', category: 'plinth', elevation: pln, reference: 'TOC', mandatory: true, enabled: pln !== null, hasBeams: true, hasSlab: false });
        var tag = num('tiebeamaboveground');
        newLevels.push({ id: 'lv_tie_above', name: 'Tie Beam Above Ground', category: 'tie_above', elevation: tag, reference: 'As specified', mandatory: false, enabled: tag !== null, hasBeams: true, hasSlab: false });
        if (parsed.floorLevels && parsed.floorLevels.length > 0) {
            parsed.floorLevels.forEach(function (fl, i) {
                var lbl = (typeof Geometry !== 'undefined' && Geometry.formatFloorTocLabel)
                    ? Geometry.formatFloorTocLabel(fl.elev, project.lengthUnit)
                    : ('FLOOR @ ' + fl.elev);
                newLevels.push({ id: i === 0 ? 'lv_floor' : ('lv_floor_' + (i + 1)), name: lbl, category: 'floor', elevation: fl.elev, reference: 'TOC', mandatory: i === 0, enabled: true, hasBeams: true, hasSlab: true });
                applied++;
            });
        } else {
            newLevels.push({ id: 'lv_floor', name: 'FLOOR @ TOC', category: 'floor', elevation: null, reference: 'TOC', mandatory: true, enabled: false, hasBeams: true, hasSlab: true });
        }
        var rf = num('roofbeamlevel');
        newLevels.push({ id: 'lv_roof', name: 'Roof Beam', category: 'roof', elevation: rf, reference: 'ROC', mandatory: true, enabled: rf !== null, hasBeams: true, hasSlab: true });
        if (fnd !== null || pln !== null || rf !== null) { project.levels = newLevels; applied++; }

        // 4. Columns, Beams, Slabs & Options
        if (num('columndimxmm') !== null) { project.column.dimX = num('columndimxmm'); applied++; }
        if (num('columndimzmm') !== null) { project.column.dimZ = num('columndimzmm'); applied++; }
        var cori = str('columnorientationbeta');
        if (cori === '0' || cori === '90') { project.column.orientation = cori; applied++; }

        [['plinth', 'plinth'], ['tie', 'tie'], ['floor', 'floor'], ['roof', 'roof']].forEach(function (pair) {
            var k = pair[0], dest = project.beams[pair[1]];
            var mw = parseWxD(raw(k + 'mainbeamwxdmm'));
            if (mw) { dest.mainW = mw.w; dest.mainD = mw.d; applied++; }
            var sw = parseWxD(raw(k + 'secbeamwxdmm'));
            if (sw) { dest.secW = sw.w; dest.secD = sw.d; applied++; }
        });
        if (num('floorslabthicknessmm') !== null) { project.slabs.floorThickness = num('floorslabthicknessmm'); applied++; }
        if (num('roofslabthicknessmm') !== null) { project.slabs.roofThickness = num('roofslabthicknessmm'); applied++; }
        var sm = str('slabmodellingmode').toLowerCase();
        if (sm === 'panels' || sm === 'plates' || sm === 'disabled') { project.slabs.mode = sm; applied++; }
        if (num('slabmeshsize') !== null) { project.slabs.meshSize = num('slabmeshsize'); applied++; }
        var ba = str('beamarrangement');
        if (['main_only', 'sec_larger_span_auto', 'sec_along_x', 'sec_along_z', 'all_main_no_sec'].indexOf(ba) !== -1) {
            project.options.beamArrangement = ba; applied++;
        }
        if (num('secondarybeamsperbay') !== null) { project.options.secondaryCountPerBay = Math.max(0, Math.round(num('secondarybeamsperbay'))); applied++; }
        var sup = str('supporttype').toUpperCase();
        if (sup === 'FIXED' || sup === 'PINNED') { project.options.supportType = sup; applied++; }

        // 5. Material & Concrete Design
        var mp = str('materialpreset').toUpperCase();
        if ((mp === 'M25' || mp === 'M30') && typeof InputManager !== 'undefined' && InputManager.getMaterialPreset) {
            project.materials = InputManager.getMaterialPreset(mp, project.lengthUnit, project.forceUnit);
            applied++;
        }
        if (typeof ConcreteDesignGenerator !== 'undefined') {
            var cd = Object.assign(ConcreteDesignGenerator.createBlankConfig(), project.concreteDesign || {});
            if (yn('enableconcretedesign') !== null) { cd.enabled = yn('enableconcretedesign'); applied++; }
            if (num('concretegradefcmpa') !== null) cd.fckMpa = num('concretegradefcmpa');
            if (num('mainsteelfymainmpa') !== null) cd.fyMainMpa = num('mainsteelfymainmpa');
            if (num('secondarysteelfysecmpa') !== null) cd.fySecMpa = num('secondarysteelfysecmpa');
            if (num('columnclearcovermm') !== null) cd.colClearMm = num('columnclearcovermm');
            if (num('columnmaxsteelratio') !== null) cd.colRatioPct = num('columnmaxsteelratio');
            if (num('columnrface') !== null) cd.colRface = Math.round(num('columnrface'));
            if (num('columnbrace') !== null) cd.colBrace = Math.round(num('columnbrace'));
            if (num('columnbaseely') !== null) cd.colEly = num('columnbaseely');
            if (num('columnbaseelz') !== null) cd.colElz = num('columnbaseelz');
            if (num('beamclearcovermm') !== null) cd.beamClearMm = num('beamclearcovermm');
            if (num('beammaxsteelratio') !== null) cd.beamRatioPct = num('beammaxsteelratio');
            if (num('minmainbardiamm') !== null) cd.colMinMainMm = cd.beamMinMainMm = num('minmainbardiamm');
            if (num('maxmainbardiamm') !== null) cd.colMaxMainMm = cd.beamMaxMainMm = num('maxmainbardiamm');
            if (num('minsecbardiamm') !== null) cd.colMinSecMm = cd.beamMinSecMm = num('minsecbardiamm');
            project.concreteDesign = cd;
        }

        // 6. Dead Load (LOAD 1)
        if (!project.loadings) project.loadings = {};
        if (typeof LoadingGenerator !== 'undefined') {
            if (!project.loadings.dead) project.loadings.dead = { items: [] };
            var dc = Object.assign(LoadingGenerator.createBlankDeadCalc(), project.loadings.dead.calc || {});
            if (yn('enabledeadload') !== null) { dc.applyToStaad = yn('enabledeadload'); applied++; }
            if (yn('includeselfweight') !== null) dc.includeSelfWeight = yn('includeselfweight');
            if (num('rccunitweightknm3') !== null) dc.rccUnitWt = num('rccunitweightknm3');
            if (num('floorfinishunitweightknm3') !== null) dc.floorFinishUnitWt = num('floorfinishunitweightknm3');
            if (num('floorslabthkdlm') !== null) dc.floorSlabThk = num('floorslabthkdlm');
            if (num('floorfinishthkm') !== null) dc.floorFinishThk = num('floorfinishthkm');
            if (num('screedunitweightknm3') !== null) dc.screedUnitWt = num('screedunitweightknm3');
            if (num('roofslabthkdlm') !== null) dc.roofSlabThk = num('roofslabthkdlm');
            if (num('roofscreedthkm') !== null) dc.screedThk = num('roofscreedthkm');
            if (num('wearingcoursethkm') !== null) dc.wearingCourseThk = num('wearingcoursethkm');
            if (num('chequeredtilethkm') !== null) dc.chequeredTileThk = num('chequeredtilethkm');
            if (num('waterproofingloadknm2') !== null) dc.waterproofingLoad = num('waterproofingloadknm2');
            if (num('brickunitweightknm3') !== null) dc.brickUnitWt = num('brickunitweightknm3');
            if (num('plasterunitweightknm3') !== null) dc.plasterUnitWt = num('plasterunitweightknm3');
            // Stored internally in meters (entered in mm in template!)
            if (num('wallthicknessmm') !== null) dc.wallThk = num('wallthicknessmm') / 1000;
            if (num('outsideplasterthkmm') !== null) dc.plasterOutThk = num('outsideplasterthkmm') / 1000;
            if (num('insideplasterthkmm') !== null) dc.plasterInThk = num('insideplasterthkmm') / 1000;
            var pm = str('parapetmaterial').toLowerCase();
            if (pm === 'rcc' || pm === 'brick') dc.parapetMaterial = pm;
            if (num('parapetthicknessm') !== null) dc.parapetThk = num('parapetthicknessm');
            if (num('parapetheightm') !== null) dc.parapetHeight = num('parapetheightm');
            if (num('roofprojectionm') !== null) dc.roofProjection = num('roofprojectionm');
            project.loadings.dead.calc = dc;

            // 7. Live Load (LOAD 2)
            if (!project.loadings.live) project.loadings.live = { items: [] };
            var lc = Object.assign(LoadingGenerator.createBlankLiveCalc(), project.loadings.live.calc || {});
            if (yn('enableliveload') !== null) { lc.applyToStaad = yn('enableliveload'); applied++; }
            if (num('floorliveloadknm2') !== null) lc.floorLoad = num('floorliveloadknm2');
            if (num('ahuliveloadknm2') !== null) lc.ahuLoad = num('ahuliveloadknm2');
            if (num('machineroomliveloadknm2') !== null) lc.machineRoomLoad = num('machineroomliveloadknm2');
            if (num('toiletliveloadknm2') !== null) lc.toiletLoad = num('toiletliveloadknm2');
            if (num('roofliveloadknm2') !== null) lc.roofLoad = num('roofliveloadknm2');
            project.loadings.live.calc = lc;
        }

        // 8. Wind Load (IS 875:2015)
        if (typeof WindLoadGenerator !== 'undefined') {
            if (!project.loadings.wind) project.loadings.wind = { items: [] };
            var wc = Object.assign(WindLoadGenerator.createBlankConfig(), project.loadings.wind.calc || {});
            if (yn('enablewindload') !== null) { wc.enabled = yn('enablewindload'); applied++; }
            if (num('basicwindspeedvbms') !== null) wc.vb = num('basicwindspeedvbms');
            if (num('terraincategory') !== null) wc.terrainCat = Math.round(num('terraincategory'));
            if (num('groundlevelm') !== null) wc.groundLevel = num('groundlevelm');
            if (num('windfactork1') !== null) wc.k1 = num('windfactork1');
            if (num('windfactork3') !== null) wc.k3 = num('windfactork3');
            if (num('windfactork4') !== null) wc.k4 = num('windfactork4');
            if (num('windfactorkd') !== null) wc.kd = num('windfactorkd');
            if (num('windfactorka') !== null) wc.ka = num('windfactorka');
            if (num('windfactorkc') !== null) wc.kc = num('windfactorkc');
            var enc = str('enclosuretype').toLowerCase();
            if (['enclosed', 'medium', 'large', 'custom'].indexOf(enc) !== -1) wc.enclosure = enc;
            if (num('internalpressurecpi') !== null) wc.cpiAbs = Math.abs(num('internalpressurecpi'));
            var wcm = str('windcasemode').toLowerCase();
            if (wcm === '8case' || wcm === '4case') wc.caseMode = wcm;
            if (yn('includewindparapet') !== null) wc.includeParapet = yn('includewindparapet');
            if (num('windparapetheightm') !== null) wc.parapetHeightM = num('windparapetheightm');
            if (yn('includeroofuplift') !== null) wc.includeRoofUplift = yn('includeroofuplift');
            project.loadings.wind.calc = wc;
        }

        // 9. Seismic Load (IS 1893:2016) & Combinations
        if (typeof SeismicLoadGenerator !== 'undefined') {
            if (!project.loadings.seismic) project.loadings.seismic = { items: [] };
            var sc = Object.assign(SeismicLoadGenerator.createBlankConfig(), project.loadings.seismic.calc || {});
            if (yn('enableseismicload') !== null) { sc.enabled = yn('enableseismicload'); applied++; }
            var zn = str('seismiczone').toUpperCase();
            if (['II', 'III', 'IV', 'V'].indexOf(zn) !== -1) sc.zone = zn;
            if (num('importancefactori') !== null) sc.importanceFactor = num('importancefactori');
            if (num('responsereductionr') !== null) sc.responseReduction = num('responsereductionr');
            if (num('soiltype') !== null) sc.soilType = Math.round(num('soiltype'));
            if (num('dampingratio') !== null) sc.damping = num('dampingratio');
            var mc = str('modalcombination').toUpperCase();
            if (mc === 'SRSS' || mc === 'CQC') sc.combMethod = mc;
            if (num('cutoffmodeshape') !== null) sc.cutOffModes = Math.round(num('cutoffmodeshape'));
            if (yn('includeverticalseismicy') !== null) sc.includeVerticalY = yn('includeverticalseismicy');
            if (yn('includeloadcombinations') !== null) sc.includeLoadCombs = yn('includeloadcombinations');
            if (yn('includeunfactoredservicecombs') !== null) sc.includeServiceComb = yn('includeunfactoredservicecombs');
            if (yn('performanalysisstaticscheck') !== null) sc.performAnalysis = yn('performanalysisstaticscheck');
            project.loadings.seismic.calc = sc;
        }

        // Clear customCombs so auto combinations regenerate cleanly from imported Wind/Seismic
        project.loadings.customCombs = { useCustom: false, emit: true, items: [] };
        return applied;
    };

    global.TemplateIO = TemplateIO;
})(typeof window !== 'undefined' ? window : globalThis);
