/*
 * template_io.js — 100% Offline Pure-JS Template Generator (.docx & .xlsx)
 * with native Word Dropdown Content Controls (<w:sdt><w:dropDownList>)
 * and native Excel Data Validation Dropdowns (<dataValidations type="list">),
 * plus Multi-Sheet Excel (.xlsx / SpreadsheetML .xls / .csv) Importer.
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

            var lfh = new Uint8Array(30 + nameB.length);
            writeU32(lfh, 0, 0x04034b50);
            writeU16(lfh, 4, 20);
            writeU16(lfh, 6, 0x0800);
            writeU16(lfh, 8, 0);
            writeU16(lfh, 10, 0); writeU16(lfh, 12, 0x5421);
            writeU32(lfh, 14, crc);
            writeU32(lfh, 18, dataB.length);
            writeU32(lfh, 22, dataB.length);
            writeU16(lfh, 26, nameB.length);
            writeU16(lfh, 28, 0);
            lfh.set(nameB, 30);

            localParts.push(lfh, dataB);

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

    // Row format: [Parameter, DefaultValue, Unit/Guidance, optionalDropdownArray]
    // Shared by BOTH Sample .docx (Word <w:dropDownList> SDTs) and Sample .xlsx (Excel <dataValidation type="list">)
    var TEMPLATE_SECTIONS = [
        {
            sheet: 'Geometry',
            title: '1. PROJECT INFORMATION',
            rows: [
                ['Project Name', 'CWPH Electrical Annexe (Sample)', 'Text — shown in STAAD job info'],
                ['Building Name', 'Control Building', 'Text'],
                ['Unit Number', 'UNIT-1', 'Optional tag'],
                ['Description', 'G+1 RCC Moment-Resisting Frame Building', 'Optional notes'],
                ['Length Unit', 'METER', 'Dropdown: METER or MILLIMETER', ['METER', 'MILLIMETER']],
                ['Force Unit', 'KN', 'Dropdown: KN, MTON, NEWTON, or KG', ['KN', 'MTON', 'NEWTON', 'KG']]
            ]
        },
        {
            sheet: 'Geometry',
            title: '2. BUILDING GEOMETRY & GRIDS',
            rows: [
                ['Grid Mode X', 'uniform', 'Dropdown: uniform or custom', ['uniform', 'custom']],
                ['Total Length X', '30', 'm (or mm if Length Unit = MILLIMETER)'],
                ['Grid Intervals X', '6', 'Number of bays along X (when uniform)'],
                ['Custom Spacings X', '', 'Comma-separated (only if Grid Mode X = custom), e.g. 5, 5, 6, 4, 5, 5'],
                ['Custom X Grid Labels', '', 'Optional comma-separated labels, e.g. A, B, C, D, E, F, G'],
                ['Additional X Grids', '', 'Optional off-main grids as Label@Coord, e.g. AX1@7.5, AX2@12.5'],
                ['Grid Mode Z', 'uniform', 'Dropdown: uniform or custom', ['uniform', 'custom']],
                ['Total Width Z', '15', 'm (or mm if Length Unit = MILLIMETER)'],
                ['Grid Intervals Z', '3', 'Number of bays along Z (when uniform)'],
                ['Custom Spacings Z', '', 'Comma-separated (only if Grid Mode Z = custom), e.g. 5, 5, 5'],
                ['Custom Z Grid Labels', '', 'Optional comma-separated labels, e.g. 1, 2a, 3, 4'],
                ['Additional Z Grids', '', 'Optional off-main grids as Label@Coord, e.g. AZ1@4.2']
            ]
        },
        {
            sheet: 'Geometry',
            title: '3. STRUCTURAL LEVELS (CO-PLANAR FLOOR & OTHER ROOF ALLOWED)',
            rows: [
                ['Founding Level', '-2.000', 'm — Lowest column support level'],
                ['Tie Beam Below Ground', '', 'm — Leave blank if not required (follows slab/beam periphery immediately above)'],
                ['Plinth Beam Level', '-0.500', 'm TOC — No slabs modelled at plinth'],
                ['Tie Beam Above Ground', '', 'm — Leave blank if not required (follows slab/beam periphery immediately above)'],
                ['Floor Beam Level 1', '3.500', 'm TOC — Add Floor Beam Level 2, 3, 4... if multi-storey'],
                ['Floor Beam Level 2', '', 'm TOC — Optional additional floor level'],
                ['Floor Beam Level 3', '', 'm TOC — Optional additional floor level'],
                ['Roof Beam Level', '8.000', 'm ROC — Top Main Roof level (all remaining columns stop here)'],
                ['Roof Beam Type', 'main', 'Dropdown: main (Main Roof) or other (partial/raised roof)', ['main', 'other']],
                ['Other Roof Level 1', '', 'm ROC — Optional Staircase / Mumty / raised roof (only its grid columns rise here)'],
                ['Other Roof 1 Grids', '', 'Grid range e.g. X2-Z2 to X3-Z3 (or leave blank for full)'],
                ['Other Roof Level 2', '', 'm ROC — Optional 2nd Other Roof (same elevation as Roof 1 / Floor allowed)'],
                ['Other Roof 2 Grids', '', 'Grid range e.g. X5-Z1 to X6-Z2'],
                ['Auto Level Descriptions', 'YES', 'Dropdown: Auto-update names (e.g. Floor @ +3.500 m, Roof @ +8.000 m)', ['YES', 'NO']]
            ]
        },
        {
            sheet: 'Geometry',
            title: '4. COLUMN, BEAM, SLAB & MODELING OPTIONS (RCC2STD DEFAULTS)',
            rows: [
                ['Column Dim X (mm)', '400', 'mm (along Global X) — default 400'],
                ['Column Dim Z (mm)', '600', 'mm (along Global Z) — default 600'],
                ['Column Orientation (BETA)', '0', 'Dropdown: 0 or 90 degrees (default 0)', ['0', '90']],
                ['Plinth Main Beam WxD (mm)', '300 x 600', 'Width x Depth in mm (default 300 x 600)'],
                ['Plinth Sec Beam WxD (mm)', '250 x 500', 'Width x Depth in mm (default 250 x 500)'],
                ['Include Plinth Secondary Beams', 'NO', 'Dropdown: YES or NO (default NO)', ['NO', 'YES']],
                ['Tie Main Beam WxD (mm)', '250 x 500', 'Width x Depth in mm (default 250 x 500)'],
                ['Tie Sec Beam WxD (mm)', '250 x 500', 'Width x Depth in mm (default 250 x 500)'],
                ['Floor Main Beam WxD (mm)', '300 x 600', 'Width x Depth in mm (default 300 x 600)'],
                ['Floor Sec Beam WxD (mm)', '250 x 500', 'Width x Depth in mm (default 250 x 500)'],
                ['Roof Main Beam WxD (mm)', '300 x 600', 'Width x Depth in mm (default 300 x 600)'],
                ['Roof Sec Beam WxD (mm)', '250 x 500', 'Width x Depth in mm (default 250 x 500)'],
                ['Floor Slab Thickness (mm)', '150', 'mm (default 150)'],
                ['Roof Slab Thickness (mm)', '125', 'mm (default 125)'],
                ['Slab Modelling Mode', 'panels', 'Dropdown: panels (Single Plate per Panel), plates (Meshed), disabled', ['panels', 'plates', 'disabled']],
                ['Slab Mesh Size', '1.25', 'm (used when Mode = plates)'],
                ['Split Beams at Mesh', 'YES', 'Dropdown: YES or NO (when Mode = plates)', ['YES', 'NO']],
                ['Beam Arrangement', 'sec_auto_is456', 'Dropdown: sec_auto_is456 (IS 456 lx/ly), sec_along_x, sec_along_z, sec_larger_span_auto, main_only', ['sec_auto_is456', 'sec_along_x', 'sec_along_z', 'sec_larger_span_auto', 'main_only']],
                ['IS 456 Auto Tie-Breaker', 'X', 'Dropdown: X or Z (when lx = ly under sec_auto_is456)', ['X', 'Z']],
                ['Secondary Beams Per Bay', '1', '0, 1, 2... (used for non-auto beam arrangements)'],
                ['Split Main at Secondary', 'YES', 'Dropdown: YES or NO (FE connectivity at T-junctions)', ['YES', 'NO']],
                ['Release Secondary Beams', 'YES', 'Dropdown: YES or NO (also auto-releases main beam ends resting on beams)', ['YES', 'NO']],
                ['Sec Beam Release Scope', 'outer_ends', 'Dropdown: outer_ends, each_bay_ends, all_segments', ['outer_ends', 'each_bay_ends', 'all_segments']],
                ['Support Type', 'FIXED', 'Dropdown: FIXED or PINNED (default FIXED)', ['FIXED', 'PINNED']],
                ['Member Ordering', 'columns_first', 'Dropdown: columns_first or by_level', ['columns_first', 'by_level']],
                ['Plate Numbering Mode', 'auto_after_member', 'Dropdown: auto_after_member, auto_block_1000, manual', ['auto_after_member', 'auto_block_1000', 'manual']],
                ['Exclude Columns', '', 'Optional comma-separated grid refs to omit, e.g. X2-Z2, X3-Z2'],
                ['Exclude Beams', '', 'Optional beam exclusions (or edit interactively in 3D Preview)']
            ]
        },
        {
            sheet: 'Geometry',
            title: '5. MATERIAL & RCC CONCRETE DESIGN (IS 456:2000)',
            rows: [
                ['Material Preset', 'M25', 'Dropdown: M25 or M30 (auto-fills E, Poisson, Density; default M25)', ['M25', 'M30']],
                ['Zero Density Slab Material', 'YES', 'Dropdown: Assign near-zero density to slab plates (avoids double self-weight)', ['YES', 'NO']],
                ['Enable Concrete Design', 'YES', 'Dropdown: YES or NO', ['YES', 'NO']],
                ['Concrete Grade FC (MPa)', '25', 'MPa (auto-converted to active STAAD unit)'],
                ['Main Steel FYMAIN (MPa)', '500', 'Dropdown: 415, 500, or 550 MPa', ['415', '500', '550']],
                ['Secondary Steel FYSEC (MPa)', '500', 'Dropdown: 415, 500, or 550 MPa (stirrups / ties)', ['415', '500', '550']],
                ['Column Clear Cover (mm)', '40', 'mm'],
                ['Column Max Steel Ratio (%)', '4.0', '%'],
                ['Column RFACE', '4', 'Dropdown: 4 or 2 faces', ['4', '2']],
                ['Column BRACE', '3', 'Dropdown: 3=Braced Y&Z, 0=Unbraced, 1=Y, 2=Z', ['3', '0', '1', '2']],
                ['Column Base ELY', '1.2', 'Auto-scaled per column piece by unbraced length'],
                ['Column Base ELZ', '1.2', 'Auto-scaled per column piece by unbraced length'],
                ['Beam Clear Cover Below Ground (mm)', '40', 'mm (Tie Below Ground, Plinth & beams below ground)'],
                ['Beam Clear Cover Above Ground (mm)', '30', 'mm (Tie Above Ground, Floor, Roof & raised beams)'],
                ['Beam Max Steel Ratio (%)', '2.5', '%'],
                ['Min Main Bar Dia (mm)', '12', 'Dropdown: 10, 12, 16, 20, 25 mm', ['10', '12', '16', '20', '25']],
                ['Max Main Bar Dia (mm)', '32', 'Dropdown: 16, 20, 25, 32 mm', ['16', '20', '25', '32']],
                ['Min Sec Bar Dia (mm)', '8', 'Dropdown: 8, 10, 12 mm', ['8', '10', '12']]
            ]
        },
        {
            sheet: 'Openings & Off-Grid',
            title: '6. SLAB OPENINGS (PERIPHERY BEAMS & COLUMNS PRESERVED)',
            rows: [
                ['Slab Opening 1 Mode', 'grid', 'Dropdown: grid (intersections) or coords (exact X,Z corners)', ['grid', 'coords']],
                ['Slab Opening 1 Zone', '', 'Grid: e.g. X2-Z2, X3-Z2, X3-Z3, X2-Z3 | Coords: e.g. 6.5,2.2; 11.5,2.2; 11.5,7.8; 6.5,7.8'],
                ['Slab Opening 1 Levels', 'ALL', 'ALL, Floor, Roof, or comma-separated elevation(s) e.g. 3.5, 8.0'],
                ['Slab Opening 2 Mode', 'grid', 'Dropdown: grid or coords', ['grid', 'coords']],
                ['Slab Opening 2 Zone', '', 'Optional 2nd opening (same format as Opening 1)'],
                ['Slab Opening 2 Levels', 'ALL', 'ALL, Floor, Roof, or elevation(s)']
            ]
        },
        {
            sheet: 'Openings & Off-Grid',
            title: '7. ADDITIONAL / OFF-GRID COLUMNS & LOCAL FRAMING ZONES',
            rows: [
                ['Auto-Frame Additional Columns', 'YES', 'Dropdown: Auto-add beams & slabs between off-grid columns', ['YES', 'NO']],
                ['Additional Column 1 Label', '', 'Optional, e.g. AC-1'],
                ['Additional Column 1 Location', '', 'Grid loc (AX1-Z2) or X,Z coords (7.5, 5.0)'],
                ['Additional Column 1 Elev Range', '', 'Base to Top e.g. -2.0 to 8.0 (blank = full height)'],
                ['Additional Column 2 Label', '', 'Optional, e.g. AC-2'],
                ['Additional Column 2 Location', '', 'Grid loc (AX1-Z3) or X,Z coords (7.5, 10.0)'],
                ['Additional Column 2 Elev Range', '', 'Base to Top e.g. -2.0 to 8.0'],
                ['Local Framing Zone 1 Name', '', 'Optional mid-landing / mezzanine / off-grid zone e.g. Stair Landing'],
                ['Local Framing Zone 1 Elevation', '', 'm — Passing columns split automatically at this elevation'],
                ['Local Framing Zone 1 Columns', '', 'Comma-separated refs e.g. X4-Z1, X4-Z2, X5-Z1, X5-Z2 or AC-1, AC-2'],
                ['Local Framing Zone 1 Main Beams', 'YES', 'Dropdown: YES or NO', ['YES', 'NO']],
                ['Local Framing Zone 1 Sec Beams', 'NO', 'Dropdown: YES or NO', ['YES', 'NO']],
                ['Local Framing Zone 1 Slab Mode', 'panels', 'Dropdown: none, panels, or mesh', ['none', 'panels', 'mesh']],
                ['Zig-Zag / Multi-Shape Note', '', 'Optional note — pick arbitrary floor/roof shapes in Tab 3 (Pick Floor/Roof Shape)']
            ]
        },
        {
            sheet: 'Loads',
            title: '8. DEAD LOAD CALCULATIONS (LOAD 1)',
            rows: [
                ['Enable Dead Load', 'YES', 'Dropdown: YES or NO', ['YES', 'NO']],
                ['Include Self Weight', 'YES', 'Dropdown: YES or NO (SELFWEIGHT Y -1)', ['YES', 'NO']],
                ['RCC Unit Weight (kN/m3)', '25', 'kN/m3'],
                ['Floor Finish Unit Weight (kN/m3)', '24', 'kN/m3'],
                ['Floor Slab Thk DL (m)', '0.15', 'm'],
                ['Floor Finish Thk (m)', '0.05', 'm'],
                ['Screed Unit Weight (kN/m3)', '24', 'kN/m3'],
                ['Roof Slab Thk DL (m)', '0.125', 'm (default 0.125 m = 125 mm)'],
                ['Roof Screed Thk (m)', '0.04', 'm'],
                ['Wearing Course Thk (m)', '0.025', 'm'],
                ['Chequered Tile Thk (m)', '0.025', 'm'],
                ['Waterproofing Load (kN/m2)', '0.15', 'kN/m2'],
                ['Brick Unit Weight (kN/m3)', '19', 'kN/m3'],
                ['Plaster Unit Weight (kN/m3)', '21', 'kN/m3'],
                ['Wall Thickness (mm)', '230', 'mm'],
                ['Outside Plaster Thk (mm)', '20', 'mm'],
                ['Inside Plaster Thk (mm)', '18', 'mm'],
                ['Parapet Material', 'rcc', 'Dropdown: rcc or brick', ['rcc', 'brick']],
                ['Parapet Thickness (m)', '0.125', 'm'],
                ['Parapet Height (m)', '1.0', 'm'],
                ['Roof Projection (m)', '0.75', 'm (eccentricity for UMOM)']
            ]
        },
        {
            sheet: 'Loads',
            title: '9. LIVE LOAD CALCULATIONS (LOAD 2)',
            rows: [
                ['Enable Live Load', 'YES', 'Dropdown: YES or NO', ['YES', 'NO']],
                ['Floor Live Load (kN/m2)', '4.0', 'kN/m2 (if blank, Auto IS 456 assumes Normal <= 5 kN/m2)'],
                ['AHU Live Load (kN/m2)', '', 'kN/m2 (optional)'],
                ['Machine Room Live Load (kN/m2)', '', 'kN/m2 (optional)'],
                ['Toilet Live Load (kN/m2)', '', 'kN/m2 (optional)'],
                ['Roof Live Load (kN/m2)', '1.5', 'kN/m2']
            ]
        },
        {
            sheet: 'Loads',
            title: '10. WIND LOAD — IS 875 (PART 3): 2015 (LOAD 3-10)',
            rows: [
                ['Enable Wind Load', 'YES', 'Dropdown: YES or NO', ['YES', 'NO']],
                ['Basic Wind Speed Vb (m/s)', '44', 'm/s (IS 875 Appendix A)'],
                ['Terrain Category', '2', 'Dropdown: 1, 2, 3, or 4', ['1', '2', '3', '4']],
                ['Ground Level (m)', '-0.5', 'm (can be negative or decimal)'],
                ['Wind Factor k1', '1.0', 'Risk coefficient'],
                ['Wind Factor k3', '1.0', 'Topography factor'],
                ['Wind Factor k4', '1.0', 'Cyclonic importance factor'],
                ['Wind Factor Kd', '0.9', 'Directionality factor'],
                ['Wind Factor Ka', '0.9', 'Area averaging factor'],
                ['Wind Factor Kc', '0.9', 'Combination factor'],
                ['Enclosure Type', 'enclosed', 'Dropdown: enclosed (0.2), medium (0.5), large (0.7), custom', ['enclosed', 'medium', 'large', 'custom']],
                ['Internal Pressure |Cpi|', '0.2', 'Magnitude'],
                ['Wind Case Mode', '8case', 'Dropdown: 8case (+CPI/-CPI) or 4case (envelope)', ['8case', '4case']],
                ['Include Wind Parapet', 'NO', 'Dropdown: YES or NO', ['NO', 'YES']],
                ['Wind Parapet Height (m)', '1.0', 'm'],
                ['Include Roof Uplift', 'NO', 'Dropdown: YES or NO (vertical PR GY + only)', ['NO', 'YES']]
            ]
        },
        {
            sheet: 'Loads',
            title: '11. SEISMIC LOAD (IS 1893:2016) & COMBINATIONS',
            rows: [
                ['Enable Seismic Load', 'YES', 'Dropdown: YES or NO', ['YES', 'NO']],
                ['Seismic Zone', 'II', 'Dropdown: II, III, IV, or V', ['II', 'III', 'IV', 'V']],
                ['Importance Factor I', '1.5', 'Dropdown: 1.0, 1.2, or 1.5', ['1.0', '1.2', '1.5']],
                ['Response Reduction R', '5.0', 'Dropdown: 3.0 (OMRF) or 5.0 (SMRF)', ['3.0', '5.0']],
                ['Soil Type', '2', 'Dropdown: 1 (Hard), 2 (Medium), or 3 (Soft)', ['1', '2', '3']],
                ['Damping Ratio', '0.05', 'e.g. 0.05 (5%)'],
                ['Modal Combination', 'SRSS', 'Dropdown: SRSS or CQC', ['SRSS', 'CQC']],
                ['Cut Off Mode Shape', '50', 'Number of modes'],
                ['Include Vertical Seismic Y', 'YES', 'Dropdown: YES or NO', ['YES', 'NO']],
                ['Include Load Combinations', 'YES', 'Dropdown: YES or NO (IS 456 / IS 1893)', ['YES', 'NO']],
                ['Include Unfactored Service Combs', 'YES', 'Dropdown: YES or NO', ['YES', 'NO']],
                ['Perform Analysis Statics Check', 'YES', 'Dropdown: YES or NO', ['YES', 'NO']]
            ]
        },
        {
            sheet: 'Loads',
            title: '12. TEMPERATURE LOAD (OPTIONAL)',
            rows: [
                ['Enable Temperature Load', 'NO', 'Dropdown: YES or NO (optional — auto-updates Load Combinations when YES)', ['NO', 'YES']],
                ['Max Recorded Temp (Deg C)', '40.8', 'Highest ever temperature recorded (°C)'],
                ['Min Recorded Temp (Deg C)', '8.2', 'Lowest ever temperature recorded (°C)'],
                ['Temperature Member Scope', 'all_beams', 'Dropdown: all_beams, above_ground_beams, or all_members', ['all_beams', 'above_ground_beams', 'all_members']],
                ['Include Temp On Slabs', 'NO', 'Dropdown: YES or NO (also apply TEMP to plate elements)', ['NO', 'YES']]
            ]
        }
    ];

    TemplateIO.TEMPLATE_SECTIONS = TEMPLATE_SECTIONS;

    // ---------------- Formatted Word (.docx) Template Generator (with native <w:dropDownList> SDTs!) ----------------
    var _sdtIdSeq = 1001;
    function docxCell(text, opts) {
        opts = opts || {};
        var bg = opts.bg ? ('<w:shd w:val="clear" w:color="auto" w:fill="' + opts.bg + '"/>') : '';
        var b = opts.bold ? '<w:b/>' : '';
        var italic = opts.italic ? '<w:i/>' : '';
        var sz = opts.sz ? opts.sz : 22;
        var col = opts.color ? ('<w:color w:val="' + opts.color + '"/>') : '';
        var w = opts.w ? ('<w:tcW w:w="' + opts.w + '" w:type="dxa"/>') : '';
        var span = opts.span ? ('<w:gridSpan w:val="' + opts.span + '"/>') : '';
        var align = opts.align ? ('<w:jc w:val="' + opts.align + '"/>') : '';
        var rPr = '<w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman" w:eastAsia="Times New Roman"/>' +
            b + italic + col + '<w:sz w:val="' + sz + '"/><w:szCs w:val="' + sz + '"/></w:rPr>';
        var runXml = '<w:r>' + rPr + '<w:t xml:space="preserve">' + xmlEsc(text) + '</w:t></w:r>';

        if (Array.isArray(opts.dropdown) && opts.dropdown.length > 0) {
            var sdtId = _sdtIdSeq++;
            var itemsXml = opts.dropdown.map(function (optVal) {
                return '<w:listItem w:displayText="' + xmlEsc(optVal) + '" w:value="' + xmlEsc(optVal) + '"/>';
            }).join('');
            runXml = '<w:sdt><w:sdtPr><w:id w:val="' + sdtId + '"/><w:dropDownList>' + itemsXml + '</w:dropDownList></w:sdtPr>' +
                '<w:sdtContent>' + runXml + '</w:sdtContent></w:sdt>';
        }

        return '<w:tc><w:tcPr>' + w + span + bg +
            '<w:vAlign w:val="center"/>' +
            '<w:tcMar><w:top w:w="90" w:type="dxa"/><w:bottom w:w="90" w:type="dxa"/><w:left w:w="130" w:type="dxa"/><w:right w:w="130" w:type="dxa"/></w:tcMar>' +
            '</w:tcPr><w:p><w:pPr><w:spacing w:before="20" w:after="20" w:line="264" w:lineRule="auto"/>' + align + '</w:pPr>' +
            runXml + '</w:p></w:tc>';
    }

    TemplateIO.buildSampleDocxBytes = function () {
        _sdtIdSeq = 1001;
        var bodyParts = [];
        var W_TOTAL = 10206;
        var W_COL1 = 3500;
        var W_COL2 = 2500;
        var W_COL3 = 4206;

        bodyParts.push('<w:tbl><w:tblPr><w:tblW w:w="' + W_TOTAL + '" w:type="dxa"/><w:tblLayout w:type="fixed"/>' +
            '<w:tblBorders><w:top w:val="none"/><w:left w:val="none"/><w:bottom w:val="single" w:sz="18" w:color="1D4ED8"/><w:right w:val="none"/><w:insideH w:val="none"/><w:insideV w:val="none"/></w:tblBorders></w:tblPr>' +
            '<w:tblGrid><w:gridCol w:w="' + W_TOTAL + '"/></w:tblGrid>' +
            '<w:tr><w:trPr><w:cantSplit/></w:trPr>' + docxCell('RCC2STD — STRUCTURAL MODEL INPUT DATA SHEET', { w: W_TOTAL, bg: '1E3A8A', bold: true, color: 'FFFFFF', sz: 28, align: 'center' }) + '</w:tr>' +
            '<w:tr><w:trPr><w:cantSplit/></w:trPr>' + docxCell('Fill in the blue Value column below (dropdown fields open a selectable list directly in Microsoft Word!) and upload this .docx file in Tab 2 (Import Input Document). Keep Column 1 parameter names unchanged. Optional rows can be left blank.', { w: W_TOTAL, bg: 'EFF6FF', color: '1E40AF', sz: 22, italic: true }) + '</w:tr>' +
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
                docxCell('Value (▼ = Dropdown)', { w: W_COL2, bg: '1E40AF', bold: true, color: 'FFFFFF', sz: 22, align: 'center' }) +
                docxCell('Unit / Guidance', { w: W_COL3, bg: '1E40AF', bold: true, color: 'FFFFFF', sz: 22 }) +
                '</w:tr>');
            sec.rows.forEach(function (r, idx) {
                var rowBg = (idx % 2 === 1) ? 'F8FAFC' : 'FFFFFF';
                var hasDD = Array.isArray(r[3]) && r[3].length > 0;
                rowsXml.push('<w:tr><w:trPr><w:cantSplit/></w:trPr>' +
                    docxCell(r[0], { w: W_COL1, bg: rowBg, bold: true, color: '0F172A', sz: 22 }) +
                    docxCell(r[1], { w: W_COL2, bg: hasDD ? 'DBEAFE' : 'EFF6FF', color: '1D4ED8', bold: true, sz: 22, align: 'center', dropdown: hasDD ? r[3] : null }) +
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
            '<w:t>Generated by RCC2STD (100% Offline). Keep parameter names in Column 1 unchanged for automatic recognition. Interactive features (zig-zag floor/roof shapes, cantilever beams, column-face offsets, and member splits) can be fine-tuned in the 3D Model Preview after import.</w:t></w:r></w:p>');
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

    // ---------------- Formatted Excel (.xlsx) Template Generator (with native <dataValidations> dropdowns!) ----------------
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
        var COL_A = 42;
        var COL_B = 34;
        var COL_C = 72;
        var rowsXml = [];
        var validations = [];
        var mergeRefs = [];
        var rIdx = 1;

        rowsXml.push('<row r="' + rIdx + '" ht="32" customHeight="1">' +
            xlsxCell('A' + rIdx, sheetTitle, 1) +
            xlsxCell('B' + rIdx, '', 1) +
            xlsxCell('C' + rIdx, '', 1) + '</row>');
        mergeRefs.push('A' + rIdx + ':C' + rIdx);
        rIdx++;
        if (introText) {
            var introHt = estimateWrappedHeight([introText], [COL_A + COL_B + COL_C], 16, 12);
            rowsXml.push('<row r="' + rIdx + '" ht="' + introHt + '" customHeight="1">' +
                xlsxCell('A' + rIdx, introText, 2) +
                xlsxCell('B' + rIdx, '', 2) +
                xlsxCell('C' + rIdx, '', 2) + '</row>');
            mergeRefs.push('A' + rIdx + ':C' + rIdx);
            rIdx++;
        }
        rowsXml.push('<row r="' + rIdx + '" ht="10" customHeight="1"/>');
        rIdx++;

        sections.forEach(function (sec) {
            var secHt = Math.max(26, estimateWrappedHeight([sec.title], [COL_A + COL_B + COL_C], 17, 10));
            rowsXml.push('<row r="' + rIdx + '" ht="' + secHt + '" customHeight="1">' +
                xlsxCell('A' + rIdx, sec.title, 3) +
                xlsxCell('B' + rIdx, '', 3) +
                xlsxCell('C' + rIdx, '', 3) + '</row>');
            mergeRefs.push('A' + rIdx + ':C' + rIdx);
            rIdx++;
            rowsXml.push('<row r="' + rIdx + '" ht="23" customHeight="1">' +
                xlsxCell('A' + rIdx, 'Parameter', 4) +
                xlsxCell('B' + rIdx, 'Value (▼ = Dropdown)', 4) +
                xlsxCell('C' + rIdx, 'Unit / Guidance', 4) + '</row>');
            rIdx++;
            sec.rows.forEach(function (row) {
                var rawVal = row[1];
                var dd = Array.isArray(row[3]) && row[3].length > 0 ? row[3] : null;
                var typedVal = (rawVal !== '' && /^-?\d+(?:\.\d+)?$/.test(String(rawVal).trim())) ? Number(rawVal) : rawVal;
                var rowHt = estimateWrappedHeight([row[0], rawVal, row[2]], [COL_A, COL_B, COL_C], 15.5, 9);
                var valStyle = dd ? 8 : 6; // style 8 = slightly deeper soft-blue tint for dropdown cells
                rowsXml.push('<row r="' + rIdx + '" ht="' + rowHt + '" customHeight="1">' +
                    xlsxCell('A' + rIdx, row[0], 5) +
                    xlsxCell('B' + rIdx, typedVal, valStyle) +
                    xlsxCell('C' + rIdx, row[2], 7) + '</row>');
                if (dd) {
                    var listFormula = '"' + dd.join(',') + '"';
                    if (listFormula.length <= 255) {
                        validations.push(
                            '<dataValidation type="list" allowBlank="1" showInputMessage="1" showErrorMessage="1" ' +
                            'promptTitle="Select Option" prompt="Choose from dropdown: ' + xmlEsc(dd.join(', ')) + '" ' +
                            'errorTitle="Invalid Selection" error="Please pick one of: ' + xmlEsc(dd.join(', ')) + '" ' +
                            'sqref="B' + rIdx + '">' +
                            '<formula1>' + xmlEsc(listFormula) + '</formula1>' +
                            '</dataValidation>'
                        );
                    }
                }
                rIdx++;
            });
            rowsXml.push('<row r="' + rIdx + '" ht="10" customHeight="1"/>');
            rIdx++;
        });

        var merges = '<mergeCells count="' + mergeRefs.length + '">' +
            mergeRefs.map(function (ref) { return '<mergeCell ref="' + ref + '"/>'; }).join('') +
            '</mergeCells>';
        var dvXml = validations.length > 0
            ? ('<dataValidations count="' + validations.length + '">' + validations.join('') + '</dataValidations>')
            : '';

        return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
            '<sheetViews><sheetView workbookViewId="0" showGridLines="1"/></sheetViews>' +
            '<cols>' +
            '<col min="1" max="1" width="' + COL_A + '" customWidth="1"/>' +
            '<col min="2" max="2" width="' + COL_B + '" customWidth="1"/>' +
            '<col min="3" max="3" width="' + COL_C + '" customWidth="1"/>' +
            '</cols>' +
            '<sheetData>' + rowsXml.join('') + '</sheetData>' +
            merges +
            dvXml +
            '<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.25" footer="0.25"/>' +
            '</worksheet>';
    }

    TemplateIO.buildSampleXlsxBytes = function () {
        var geomSecs = TEMPLATE_SECTIONS.filter(function (s) { return s.sheet === 'Geometry'; });
        var optSecs = TEMPLATE_SECTIONS.filter(function (s) { return s.sheet === 'Openings & Off-Grid'; });
        var loadSecs = TEMPLATE_SECTIONS.filter(function (s) { return s.sheet === 'Loads'; });
        var instrSecs = [{
            title: 'HOW TO USE THIS EXCEL INPUT TEMPLATE',
            rows: [
                ['Step 1', 'Edit blue Value cells', 'Modify only Column B (Value) on Geometry, Openings & Off-Grid, and Loads sheets. Keep Column A names unchanged.'],
                ['Step 2', 'Use built-in dropdowns', 'Darker-blue cells in Column B have native Excel dropdown lists (units, modes, YES/NO, IS 456 options, Wind/Seismic zones, etc.).'],
                ['Step 3', 'Latest RCC2STD defaults', 'Pre-filled with BETA=0°, Col 400×600, Main 300×600, Sec/Tie 250×500, Floor Slab 150 mm, Roof Slab 125 mm, Single Plate per Panel, M25, FIXED supports, and Auto (IS 456 lx/ly) Secondary Beams.'],
                ['Step 4', 'Other Roofs & co-planar levels', 'Use Other Roof Level 1/2 + Grid ranges for staircase/mumty roofs (only those columns extend). Co-planar Floor + Other Roof (open terrace / stepped roof) is fully supported.'],
                ['Step 5', 'Slab Openings', 'Use grid mode (e.g. X2-Z2, X3-Z2, X3-Z3, X2-Z3) OR coords mode (x1,z1; x2,z2; x3,z3; x4,z4). Periphery beams and columns remain intact.'],
                ['Step 6', 'Additional Columns & Local Zones', 'Add off-grid columns (e.g. AX1-Z2 or X,Z coords) and mid-landing / mezzanine framing zones on the "Openings & Off-Grid" sheet.'],
                ['Step 7', 'Add unlimited extra rows', 'Insert extra rows anywhere following the same naming pattern (e.g. Floor Beam Level 4, 5..., Other Roof Level 3, 4..., Slab Opening 3, 4..., Additional Column 3, 4..., Local Framing Zone 2, 3..., Additional X Grids 2..., Exclude Columns 2...) — the tool reads ALL of them automatically.'],
                ['Step 8', '3D Preview refinements', 'Zig-zag / multi-shape floors, multi-column cantilevers (with resize), column-face offsets, tertiary beams & member releases can be configured in Tab 5 (3D Model Preview).'],
                ['Step 9', 'Upload in tool', 'Save as .xlsx and upload in Tab 2 (Import Input Document).'],
                ['Step 10', 'Engineering review', 'Verify all imported values, 3D geometry, .STD commands, and STAAD.Pro results before final design.']
            ]
        }];

        var sheet1 = buildSheetXml('RCC2STD — GEOMETRY, LEVELS, PROPERTIES & IS 456 DESIGN', geomSecs, 'Fill blue cells in Column B (Value). Darker-blue cells include built-in Excel dropdown menus. Keep Column A parameter names intact.');
        var sheet2 = buildSheetXml('RCC2STD — SLAB OPENINGS, ADDITIONAL COLUMNS & LOCAL FRAMING', optSecs, 'Optional advanced framing: slab cutouts (grid or exact X,Z coords), off-grid columns, and mid-landing / mezzanine local framing zones.');
        var sheet3 = buildSheetXml('RCC2STD — DEAD, LIVE, WIND & SEISMIC LOADS', loadSecs, 'Dead Load (kN/m3, m, wall/plaster mm), Live Load (kN/m2), Wind (IS 875:2015), Seismic (IS 1893:2016). Darker-blue cells have dropdowns.');
        var sheet4 = buildSheetXml('RCC2STD — INSTRUCTIONS', instrSecs, 'Quick reference guide covering all upgraded RCC2STD template features and defaults.');

        var stylesXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
            '<fonts count="7">' +
            '<font><sz val="11"/><color rgb="FF0F172A"/><name val="Times New Roman"/></font>' +
            '<font><b/><sz val="14"/><color rgb="FFFFFFFF"/><name val="Times New Roman"/></font>' +
            '<font><i/><sz val="11"/><color rgb="FF1E40AF"/><name val="Times New Roman"/></font>' +
            '<font><b/><sz val="12"/><color rgb="FF1E3A8A"/><name val="Times New Roman"/></font>' +
            '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Times New Roman"/></font>' +
            '<font><b/><sz val="11"/><color rgb="FF1D4ED8"/><name val="Times New Roman"/></font>' +
            '<font><b/><sz val="11"/><color rgb="FF0F172A"/><name val="Times New Roman"/></font>' +
            '</fonts>' +
            '<fills count="7">' +
            '<fill><patternFill patternType="none"/></fill>' +
            '<fill><patternFill patternType="gray125"/></fill>' +
            '<fill><patternFill patternType="solid"><fgColor rgb="FF1E3A8A"/></patternFill></fill>' +
            '<fill><patternFill patternType="solid"><fgColor rgb="FFEFF6FF"/></patternFill></fill>' +
            '<fill><patternFill patternType="solid"><fgColor rgb="FF1E40AF"/></patternFill></fill>' +
            '<fill><patternFill patternType="solid"><fgColor rgb="FFF1F5F9"/></patternFill></fill>' +
            '<fill><patternFill patternType="solid"><fgColor rgb="FFDBEAFE"/></patternFill></fill>' + // 6 dropdown tint
            '</fills>' +
            '<borders count="2">' +
            '<border><left/><right/><top/><bottom/><diagonal/></border>' +
            '<border><left style="thin"><color rgb="FF94A3B8"/></left><right style="thin"><color rgb="FF94A3B8"/></right><top style="thin"><color rgb="FF94A3B8"/></top><bottom style="thin"><color rgb="FF94A3B8"/></bottom><diagonal/></border>' +
            '</borders>' +
            '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
            '<cellXfs count="9">' +
            '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
            '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>' +
            '<xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" indent="1" wrapText="1"/></xf>' +
            '<xf numFmtId="0" fontId="3" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>' +
            '<xf numFmtId="0" fontId="4" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>' +
            '<xf numFmtId="0" fontId="6" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" indent="1" wrapText="1"/></xf>' +
            '<xf numFmtId="0" fontId="5" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>' +
            '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" indent="1" wrapText="1"/></xf>' +
            '<xf numFmtId="0" fontId="5" fillId="6" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>' +
            '</cellXfs></styleSheet>';

        var wbXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
            '<sheets>' +
            '<sheet name="Geometry" sheetId="1" r:id="rId1"/>' +
            '<sheet name="Openings &amp; Off-Grid" sheetId="2" r:id="rId2"/>' +
            '<sheet name="Loads" sheetId="3" r:id="rId3"/>' +
            '<sheet name="Instructions" sheetId="4" r:id="rId4"/>' +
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
            '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
            '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
            '<Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
            '<Override PartName="/xl/worksheets/sheet4.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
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
            { name: 'xl/worksheets/sheet3.xml', data: sheet3 },
            { name: 'xl/worksheets/sheet4.xml', data: sheet4 }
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
    function parseGridListPairs(str) {
        var out = [];
        String(str || '').split(/[,;]+/).forEach(function (tok) {
            var p = tok.trim().split('@');
            if (p.length !== 2) return;
            var lbl = p[0].trim();
            var num = parseNum(p[1]);
            if (lbl && num !== null) out.push({ label: lbl, coord: num });
        });
        return out;
    }
    function parseGridRangeString(str) {
        // Parses "X2-Z2 to X3-Z3" -> { xFrom, zFrom, xTo, zTo }
        var m = String(str || '').match(/([A-Za-z0-9]+)\s*-\s*([A-Za-z0-9]+)\s*(?:to|-|:|\.\.)\s*([A-Za-z0-9]+)\s*-\s*([A-Za-z0-9]+)/i);
        if (!m) return null;
        return { xFrom: m[1].trim(), zFrom: m[2].trim(), xTo: m[3].trim(), zTo: m[4].trim() };
    }

    TemplateIO.parseStructuredTables = function (tables) {
        var map = {};
        var floorLevels = [];
        var otherRoofs = [];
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
                var orm = /^otherrooflevel(\d+)$/.exec(nk);
                if (orm) {
                    var rn = parseNum(rawV);
                    if (rn !== null) otherRoofs.push({ idx: parseInt(orm[1], 10), elev: rn, rawK: rawK });
                }
            });
        });

        var keyHits = ['projectname', 'totallengthx', 'totalwidthz', 'foundinglevel', 'columndimxmm', 'basicwindspeedvbms', 'seismiczone', 'enabledeadload']
            .filter(function (k) { return map[k] !== undefined; }).length;
        if (keyHits < 2) return null;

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
        otherRoofs.sort(function (a, b) { return a.idx - b.idx; });

        return {
            isStructured: true,
            map: map,
            floorLevels: floorLevels,
            otherRoofs: otherRoofs,
            matched: matched,
            missing: missing,
            getVal: val,
            parseNum: parseNum,
            parseYesNo: parseYesNo,
            parseWxD: parseWxD,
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

    // Apply parsed structured template cleanly onto state.project
    TemplateIO.applyStructuredToProject = function (project, parsed) {
        if (!project || !parsed || !parsed.map) return 0;
        var m = parsed.map;
        var applied = 0;
        function raw(k) { return m[k] ? m[k].rawV : ''; }
        function num(k) { return parseNum(raw(k)); }
        function yn(k) { return parseYesNo(raw(k)); }
        function str(k) { return raw(k).trim(); }
        function autoLbl(cat, elev, fallback) {
            if (yn('autoleveldescriptions') === false) return fallback;
            if (typeof Geometry !== 'undefined' && Geometry.formatLevelLabel) {
                return Geometry.formatLevelLabel(cat, elev, project.lengthUnit);
            }
            if (cat === 'floor' && typeof Geometry !== 'undefined' && Geometry.formatFloorTocLabel) {
                return Geometry.formatFloorTocLabel(elev, project.lengthUnit);
            }
            return fallback;
        }

        function collectIndices(re) {
            var seen = Object.create(null);
            var out = [];
            Object.keys(m).forEach(function (k) {
                var hit = re.exec(k);
                if (!hit) return;
                var idx = parseInt(hit[1], 10);
                if (isFinite(idx) && !seen[idx]) { seen[idx] = true; out.push(idx); }
            });
            out.sort(function (a, b) { return a - b; });
            return out;
        }
        function collectMultiValues(baseRe) {
            var parts = [];
            Object.keys(m).forEach(function (k) {
                if (baseRe.test(k) && m[k] && m[k].rawV && m[k].rawV.trim()) {
                    parts.push(m[k].rawV.trim());
                }
            });
            return parts.join(', ');
        }

        // 1. Project Info
        if (str('projectname')) { project.projectName = str('projectname'); applied++; }
        if (str('buildingname')) { project.buildingName = str('buildingname'); applied++; }
        if (str('unitnumber')) { project.unitNumber = str('unitnumber'); applied++; }
        if (str('description')) { project.description = str('description'); applied++; }
        var lu = str('lengthunit').toUpperCase();
        if (lu === 'METER' || lu === 'MILLIMETER') { project.lengthUnit = lu; applied++; }
        var fu = str('forceunit').toUpperCase();
        if (fu === 'KN' || fu === 'MTON' || fu === 'NEWTON' || fu === 'KG') { project.forceUnit = fu; applied++; }

        // 2. Geometry & Grids
        var gxm = str('gridmodex').toLowerCase();
        if (gxm === 'uniform' || gxm === 'custom') { project.geometry.xMode = gxm; applied++; }
        if (num('totallengthx') !== null) { project.geometry.lengthX = num('totallengthx'); applied++; }
        if (num('gridintervalsx') !== null) { project.geometry.intervalsX = Math.round(num('gridintervalsx')); applied++; }
        if (str('customspacingsx')) { project.geometry.customSpacingsX = str('customspacingsx'); applied++; }
        if (str('customxgridlabels')) { project.geometry.customXLabels = str('customxgridlabels'); applied++; }
        var axRaw = collectMultiValues(/^additionalxgrids?\d*$/);
        var axList = parseGridListPairs(axRaw);
        if (axList.length > 0) { project.geometry.additionalXGrids = axList; applied++; }

        var gzm = str('gridmodez').toLowerCase();
        if (gzm === 'uniform' || gzm === 'custom') { project.geometry.zMode = gzm; applied++; }
        if (num('totalwidthz') !== null) { project.geometry.lengthZ = num('totalwidthz'); applied++; }
        if (num('gridintervalsz') !== null) { project.geometry.intervalsZ = Math.round(num('gridintervalsz')); applied++; }
        if (str('customspacingsz')) { project.geometry.customSpacingsZ = str('customspacingsz'); applied++; }
        if (str('customzgridlabels')) { project.geometry.customZLabels = str('customzgridlabels'); applied++; }
        var azRaw = collectMultiValues(/^additionalzgrids?\d*$/);
        var azList = parseGridListPairs(azRaw);
        if (azList.length > 0) { project.geometry.additionalZGrids = azList; applied++; }

        // 3. Structural Levels (incl. Main/Other Roof & co-planar support)
        var newLevels = [];
        var fnd = num('foundinglevel');
        newLevels.push({ id: 'lv_founding', name: autoLbl('founding', fnd, 'Founding Level'), category: 'founding', elevation: fnd, reference: 'As specified', mandatory: true, enabled: fnd !== null, hasBeams: false, hasSlab: false });
        var tbg = num('tiebeambelowground');
        newLevels.push({ id: 'lv_tie_below', name: autoLbl('tie_below', tbg, 'Tie Beam Below Ground'), category: 'tie_below', elevation: tbg, reference: 'As specified', mandatory: false, enabled: tbg !== null, hasBeams: true, hasSlab: false });
        var pln = num('plinthbeamlevel');
        newLevels.push({ id: 'lv_plinth', name: autoLbl('plinth', pln, 'Plinth Beam'), category: 'plinth', elevation: pln, reference: 'TOC', mandatory: true, enabled: pln !== null, hasBeams: true, hasSlab: false });
        var tag = num('tiebeamaboveground');
        newLevels.push({ id: 'lv_tie_above', name: autoLbl('tie_above', tag, 'Tie Beam Above Ground'), category: 'tie_above', elevation: tag, reference: 'As specified', mandatory: false, enabled: tag !== null, hasBeams: true, hasSlab: false });
        if (parsed.floorLevels && parsed.floorLevels.length > 0) {
            parsed.floorLevels.forEach(function (fl, i) {
                newLevels.push({ id: i === 0 ? 'lv_floor' : ('lv_floor_' + (i + 1)), name: autoLbl('floor', fl.elev, 'FLOOR @ ' + fl.elev), category: 'floor', elevation: fl.elev, reference: 'TOC', mandatory: i === 0, enabled: true, hasBeams: true, hasSlab: true });
                applied++;
            });
        } else {
            newLevels.push({ id: 'lv_floor', name: 'FLOOR @ TOC', category: 'floor', elevation: null, reference: 'TOC', mandatory: true, enabled: false, hasBeams: true, hasSlab: true });
        }
        var rf = num('roofbeamlevel');
        var rfType = str('roofbeamtype').toLowerCase() === 'other' ? 'other' : 'main';
        newLevels.push({ id: 'lv_roof', name: autoLbl('roof', rf, 'Roof Beam'), category: 'roof', roofType: rfType, elevation: rf, reference: 'ROC', mandatory: true, enabled: rf !== null, hasBeams: true, hasSlab: true });
        if (parsed.otherRoofs && parsed.otherRoofs.length > 0) {
            parsed.otherRoofs.forEach(function (orf) {
                var lvObj = { id: 'lv_other_roof_' + orf.idx, name: autoLbl('roof', orf.elev, 'Other Roof ' + orf.idx), category: 'roof', roofType: 'other', elevation: orf.elev, reference: 'ROC', mandatory: false, enabled: true, hasBeams: true, hasSlab: true };
                var rRng = parseGridRangeString(str('otherroof' + orf.idx + 'grids'));
                if (rRng) {
                    lvObj.xFrom = rRng.xFrom; lvObj.xTo = rRng.xTo;
                    lvObj.zFrom = rRng.zFrom; lvObj.zTo = rRng.zTo;
                }
                newLevels.push(lvObj);
                applied++;
            });
        }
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
        if (yn('includeplinthsecondarybeams') !== null) { project.options.includePlinthSecondaryBeams = yn('includeplinthsecondarybeams'); applied++; }
        if (num('floorslabthicknessmm') !== null) { project.slabs.floorThickness = num('floorslabthicknessmm'); applied++; }
        if (num('roofslabthicknessmm') !== null) { project.slabs.roofThickness = num('roofslabthicknessmm'); applied++; }
        var sm = str('slabmodellingmode').toLowerCase();
        if (sm === 'panels' || sm === 'plates' || sm === 'disabled') { project.slabs.mode = sm; applied++; }
        if (num('slabmeshsize') !== null) { project.slabs.meshSize = num('slabmeshsize'); applied++; }
        if (yn('splitbeamsatmesh') !== null) { project.slabs.splitBeamsAtMesh = yn('splitbeamsatmesh'); applied++; }
        var ba = str('beamarrangement');
        if (['sec_auto_is456', 'main_only', 'sec_larger_span_auto', 'sec_along_x', 'sec_along_z', 'all_main_no_sec'].indexOf(ba) !== -1) {
            project.options.beamArrangement = ba; applied++;
        }
        var tb = str('is456autotiebreaker').toUpperCase();
        if (tb === 'X' || tb === 'Z') { project.options.autoSecTieBreaker = tb; applied++; }
        if (num('secondarybeamsperbay') !== null) { project.options.secondaryCountPerBay = Math.max(0, Math.round(num('secondarybeamsperbay'))); applied++; }
        if (yn('splitmainatsecondary') !== null) { project.options.splitMainAtSecondary = yn('splitmainatsecondary'); applied++; }
        if (yn('releasesecondarybeams') !== null) { project.options.releaseSecondaryBeams = yn('releasesecondarybeams'); applied++; }
        var rsc = str('secbeamreleasescope');
        if (['outer_ends', 'each_bay_ends', 'all_segments'].indexOf(rsc) !== -1) { project.options.secBeamReleaseScope = rsc; applied++; }
        var sup = str('supporttype').toUpperCase();
        if (sup === 'FIXED' || sup === 'PINNED') { project.options.supportType = sup; applied++; }
        var mo = str('memberordering');
        if (mo === 'columns_first' || mo === 'by_level') { project.options.memberOrder = mo; applied++; }
        var pnm = str('platenumberingmode');
        if (['auto_after_member', 'auto_block_1000', 'manual'].indexOf(pnm) !== -1) { project.options.plateNumberingMode = pnm; applied++; }
        var exclColsAll = collectMultiValues(/^excludecolumns?\d*$/);
        if (exclColsAll) { project.options.excludeColumns = exclColsAll; applied++; }
        var exclBmsAll = collectMultiValues(/^excludebeams?\d*$/);
        if (exclBmsAll) { project.options.excludeBeams = exclBmsAll; applied++; }

        // 5. Material & Concrete Design
        var mp = str('materialpreset').toUpperCase();
        if ((mp === 'M25' || mp === 'M30') && typeof InputManager !== 'undefined' && InputManager.getMaterialPreset) {
            project.materials = InputManager.getMaterialPreset(mp, project.lengthUnit, project.forceUnit);
            applied++;
        }
        if (yn('zerodensityslabmaterial') !== null && project.materials) {
            project.materials.assignZeroDensityToSlabs = yn('zerodensityslabmaterial');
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
            if (num('beamclearcovermm') !== null) cd.beamClearMm = cd.beamClearBelowMm = cd.beamClearAboveMm = num('beamclearcovermm');
            if (num('beamclearcoverbelowgroundmm') !== null) cd.beamClearBelowMm = num('beamclearcoverbelowgroundmm');
            if (num('beamclearcoverabovegroundmm') !== null) cd.beamClearAboveMm = num('beamclearcoverabovegroundmm');
            if (num('beammaxsteelratio') !== null) cd.beamRatioPct = num('beammaxsteelratio');
            if (num('minmainbardiamm') !== null) cd.colMinMainMm = cd.beamMinMainMm = num('minmainbardiamm');
            if (num('maxmainbardiamm') !== null) cd.colMaxMainMm = cd.beamMaxMainMm = num('maxmainbardiamm');
            if (num('minsecbardiamm') !== null) cd.colMinSecMm = cd.beamMinSecMm = num('minsecbardiamm');
            project.concreteDesign = cd;
        }

        // 6. Slab Openings (unlimited user-added rows: Slab Opening 1, 2, 3, ..., N)
        var parsedOps = [];
        collectIndices(/^slabopening(\d+)zone$/).forEach(function (oi) {
            var opZone = str('slabopening' + oi + 'zone');
            if (!opZone) return;
            var opMode = str('slabopening' + oi + 'mode').toLowerCase() === 'coords' ? 'coords' : 'grid';
            var opLvs = str('slabopening' + oi + 'levels') || 'ALL';
            if (opMode === 'coords') {
                var pts = [];
                opZone.split(/[;|]+/).forEach(function (tok) {
                    var xy = tok.split(',');
                    if (xy.length >= 2) {
                        var px = parseNum(xy[0]), pz = parseNum(xy[1]);
                        if (px !== null && pz !== null) pts.push({ x: px, z: pz });
                    }
                });
                if (pts.length >= 2) {
                    parsedOps.push({ id: 'op_tpl_' + oi, name: 'Opening ' + oi, mode: 'coords', corners: pts, levels: opLvs });
                    applied++;
                }
            } else {
                parsedOps.push({ id: 'op_tpl_' + oi, name: 'Opening ' + oi, mode: 'grid', intersections: opZone, levels: opLvs });
                applied++;
            }
        });
        if (parsedOps.length > 0) project.options.slabOpenings = parsedOps;

        // 7. Additional / Off-Grid Columns & Local Framing Zones (unlimited user-added rows!)
        if (yn('autoframeadditionalcolumns') !== null) {
            project.options.autoFrameAdditionalCols = yn('autoframeadditionalcolumns');
            applied++;
        }
        var parsedAddCols = [];
        collectIndices(/^additionalcolumn(\d+)location$/).forEach(function (aci) {
            var loc = str('additionalcolumn' + aci + 'location');
            if (!loc) return;
            var acLbl = str('additionalcolumn' + aci + 'label') || ('AC-' + aci);
            var acRng = str('additionalcolumn' + aci + 'elevrange');
            var acObj = { label: acLbl, gridRef: '', x: null, z: null, baseElev: null, topElev: null };
            var cm = loc.match(/^\s*([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)\s*$/);
            if (cm) { acObj.x = Number(cm[1]); acObj.z = Number(cm[2]); }
            else { acObj.gridRef = loc; }
            var rm = acRng.match(/([+-]?\d+(?:\.\d+)?)\s*(?:to|\.\.)\s*([+-]?\d+(?:\.\d+)?)/i);
            if (rm) { acObj.baseElev = Number(rm[1]); acObj.topElev = Number(rm[2]); }
            parsedAddCols.push(acObj);
            applied++;
        });
        if (parsedAddCols.length > 0) project.options.additionalColumns = parsedAddCols;

        var parsedZones = [];
        collectIndices(/^localframingzone(\d+)elevation$/).forEach(function (zni) {
            var znElev = num('localframingzone' + zni + 'elevation');
            var znCols = str('localframingzone' + zni + 'columns');
            if (znElev === null || !znCols) return;
            var smZ = str('localframingzone' + zni + 'slabmode').toLowerCase();
            parsedZones.push({
                name: str('localframingzone' + zni + 'name') || ('Local Zone ' + zni),
                elevation: znElev,
                columns: znCols,
                addBeams: yn('localframingzone' + zni + 'mainbeams') !== false,
                addSecBeams: yn('localframingzone' + zni + 'secbeams') === true,
                addSlab: (smZ === 'panels' || smZ === 'mesh'),
                meshMode: smZ === 'mesh' ? 'mesh' : 'panel'
            });
            applied++;
        });
        if (parsedZones.length > 0) project.options.raisedZones = parsedZones;

        // 8. Dead Load (LOAD 1)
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
            if (num('wallthicknessmm') !== null) dc.wallThk = num('wallthicknessmm') / 1000;
            if (num('outsideplasterthkmm') !== null) dc.plasterOutThk = num('outsideplasterthkmm') / 1000;
            if (num('insideplasterthkmm') !== null) dc.plasterInThk = num('insideplasterthkmm') / 1000;
            var pm = str('parapetmaterial').toLowerCase();
            if (pm === 'rcc' || pm === 'brick') dc.parapetMaterial = pm;
            if (num('parapetthicknessm') !== null) dc.parapetThk = num('parapetthicknessm');
            if (num('parapetheightm') !== null) dc.parapetHeight = num('parapetheightm');
            if (num('roofprojectionm') !== null) dc.roofProjection = num('roofprojectionm');
            project.loadings.dead.calc = dc;

            // 9. Live Load (LOAD 2)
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

        // 10. Wind Load (IS 875:2015)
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

        // 11. Seismic Load (IS 1893:2016) & Combinations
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

        // 12. Temperature Load (Optional)
        if (typeof TemperatureLoadGenerator !== 'undefined') {
            var tc = Object.assign(TemperatureLoadGenerator.createBlankConfig(), (project.loadings.temperature && project.loadings.temperature.calc) || {});
            if (yn('enabletemperatureload') !== null) { tc.enabled = yn('enabletemperatureload'); applied++; }
            if (num('maxrecordedtempdegc') !== null) tc.tMax = num('maxrecordedtempdegc');
            if (num('minrecordedtempdegc') !== null) tc.tMin = num('minrecordedtempdegc');
            var tSc = str('temperaturememberscope').toLowerCase();
            if (['all_beams', 'above_ground_beams', 'all_members'].indexOf(tSc) !== -1) tc.memberScope = tSc;
            if (yn('includetemponslabs') !== null) tc.includeSlabs = yn('includetemponslabs');
            project.loadings.temperature = { calc: tc };
        }

        project.loadings.customCombs = { useCustom: false, emit: true, items: [] };
        return applied;
    };

    global.TemplateIO = TemplateIO;
})(typeof window !== 'undefined' ? window : globalThis);
