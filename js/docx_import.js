/*
 * docx_import.js — Intelligent Parser for Predefined Structural Input Documents (.docx)
 * Extracts geometry, grid counts, elevations, column/beam sizes, and slab thicknesses
 * from both Word tables and paragraph text. Never silently invents missing values.
 */
(function (global) {
    'use strict';

    var DocxImport = {};

    DocxImport.SAMPLE_DOCUMENT_TEXT = [
        'GEOMETRY',
        'LENGTH OF THE BUILDING ALONG X-DIRECTION: 30M',
        'WIDTH OF THE BUILDING ALONG Z-DIRECTION: 15M',
        'NO. OF GRIDS ALONG X: 6',
        'NO. OF GRIDS ALONG Z: 3',
        'FOUNDING LEVEL: EL (-) 2.0M',
        'TIE BEAM LEVEL BELOW GROUND:',
        'PLINTH BEAM LEVEL: EL (-) 0.500M TOC',
        'TIE BEAMS LEVEL ABOVE GROUND:',
        'FLOOR BEAM LEVELS: EL (+) 3.50M TOC',
        'ROOF BEAM LEVEL: EL (+) 8.00M ROC',
        'COLUMN SIZE:',
        'ALONG X = 400MM ALONG Z = 700MM',
        'PLINTH BEAM SIZE:',
        'MAIN BEAM',
        'WIDTH = 300MM DEPTH = 600MM',
        'SECONDAR BEAMS ALONG LARGER SPAN',
        'WIDTH = 250MM DEPTH = 500MM',
        'TIE BEAM SIZE:',
        'MAIN BEAM',
        'WIDTH = 250MM DEPTH = 500MM',
        'SECONDAR BEAMS ALONG LARGER SPAN',
        'WIDTH = 250MM DEPTH = 500MM',
        'FLOOR BEAM SIZE:',
        'MAIN BEAM',
        'WIDTH = 300MM DEPTH = 600MM',
        'SECONDAR BEAMS ALONG LARGER SPAN',
        'WIDTH = 250MM DEPTH = 500MM',
        'ROOF BEAM SIZE:',
        'MAIN BEAM',
        'WIDTH = 300MM DEPTH = 600MM',
        'SECONDAR BEAMS ALONG LARGER SPAN',
        'WIDTH = 250MM DEPTH = 500MM',
        'FLOOR SLAB THICKNESS = 150MM',
        'ROOF SLAB THICKNESS = 150MM'
    ].join('\n');

    function parseLengthToMeters(rawVal, rawUnit) {
        var n = parseFloat(rawVal);
        if (!isFinite(n)) return null;
        var u = (rawUnit || 'M').toUpperCase();
        if (u === 'MM' || u === 'MILLIMETER' || u === 'MILLIMETERS') return Geometry.round(n / 1000, 4);
        if (u === 'CM') return Geometry.round(n / 100, 4);
        return Geometry.round(n, 4);
    }

    function parseSizeToMm(rawVal, rawUnit) {
        var n = parseFloat(rawVal);
        if (!isFinite(n)) return null;
        var u = (rawUnit || 'MM').toUpperCase();
        if (u === 'M' || u === 'METER' || u === 'METERS') return Math.round(n * 1000);
        if (u === 'CM') return Math.round(n * 10);
        return Math.round(n);
    }

    function parseElevation(text) {
        // Matches: EL (-) 2.0M, EL (+) 3.50M TOC, -0.500 m TOC, +8.00M ROC, (-) 0.500M
        var t = text.trim();
        if (!t) return null;
        var m = t.match(/(?:EL\.?\s*)?(?:\(\s*([+-])\s*\)|([+-]))?\s*(\d+(?:\.\d+)?)\s*(MM|M|CM)?\s*(TOC|ROC|TOS|SSL|FFL|NGL)?/i);
        if (!m) return null;
        var sign = m[1] || m[2] || '+';
        var val = parseFloat(m[3]);
        if (!isFinite(val)) return null;
        if (sign === '-') val = -val;
        var meters = parseLengthToMeters(val, m[4] || 'M');
        var ref = m[5] ? m[5].toUpperCase() : '';
        return { valueMeters: meters, reference: ref };
    }

    function extractWidthDepthMm(line) {
        var wMatch = line.match(/WIDTH\s*[:=]\s*(\d+(?:\.\d+)?)\s*(MM|CM|M)?/i);
        var dMatch = line.match(/DEPTH\s*[:=]\s*(\d+(?:\.\d+)?)\s*(MM|CM|M)?/i);
        if (wMatch && dMatch) {
            return {
                w: parseSizeToMm(wMatch[1], wMatch[2] || 'MM'),
                d: parseSizeToMm(dMatch[1], dMatch[2] || 'MM')
            };
        }
        // Also handle "300 x 600 mm" or "300X600MM"
        var xMatch = line.match(/(\d+(?:\.\d+)?)\s*[x×X]\s*(\d+(?:\.\d+)?)\s*(MM|CM|M)?/i);
        if (xMatch) {
            var u = xMatch[3] || 'MM';
            return {
                w: parseSizeToMm(xMatch[1], u),
                d: parseSizeToMm(xMatch[2], u)
            };
        }
        return null;
    }

    DocxImport.parseLines = function (rawLines) {
        var lines = (rawLines || [])
            .map(function (l) { return String(l || '').replace(/\s+/g, ' ').trim(); })
            .filter(function (l) { return l.length > 0; });

        var data = {
            lengthX: null,
            lengthZ: null,
            intervalsX: null,
            intervalsZ: null,
            levels: {
                founding: null,
                tie_below: null,
                plinth: null,
                tie_above: null,
                floor: null,
                roof: null
            },
            column: { dimX: null, dimZ: null },
            beams: {
                plinth: { mainW: null, mainD: null, secW: null, secD: null },
                tie:    { mainW: null, mainD: null, secW: null, secD: null },
                floor:  { mainW: null, mainD: null, secW: null, secD: null },
                roof:   { mainW: null, mainD: null, secW: null, secD: null }
            },
            slabs: { floorThickness: null, roofThickness: null },
            notes: []
        };

        var matched = [];
        var missing = [];
        var unrecognised = [];

        var currentSection = null; // 'column', 'plinth', 'tie', 'floor', 'roof'
        var currentSubType = null; // 'main', 'secondary'

        function addMatch(param, value, source) {
            matched.push({ param: param, value: value, source: source });
        }

        function afterColonOrEq(line) {
            var idx = line.search(/[:=]/);
            if (idx === -1) return '';
            return line.slice(idx + 1).trim();
        }

        for (var i = 0; i < lines.length; i++) {
            var line = lines[i];
            var up = line.toUpperCase();
            var consumed = false;

            // Section headers
            if (/^GEOMETRY\b/.test(up) || /^BUILDING\s+GEOMETRY\b/.test(up)) {
                currentSection = 'geometry';
                currentSubType = null;
                continue;
            }

            // Length X
            if (/LENGTH.*X[\s\-]*DIRECTION/.test(up) || /^TOTAL\s+LENGTH\s+X\b/.test(up) || /^LENGTH\s+X\b/.test(up)) {
                var rhsX = afterColonOrEq(line);
                var mx = rhsX.match(/(\d+(?:\.\d+)?)\s*(MM|CM|M)?/i);
                if (mx) {
                    data.lengthX = parseLengthToMeters(mx[1], mx[2] || 'M');
                    addMatch('Building Length X', data.lengthX + ' m', line);
                }
                consumed = true;
            }
            // Width Z
            else if (/WIDTH.*Z[\s\-]*DIRECTION/.test(up) || /^TOTAL\s+WIDTH\s+Z\b/.test(up) || /^WIDTH\s+Z\b/.test(up)) {
                var rhsZ = afterColonOrEq(line);
                var mz = rhsZ.match(/(\d+(?:\.\d+)?)\s*(MM|CM|M)?/i);
                if (mz) {
                    data.lengthZ = parseLengthToMeters(mz[1], mz[2] || 'M');
                    addMatch('Building Width Z', data.lengthZ + ' m', line);
                }
                consumed = true;
            }
            // Grids X
            else if (/NO\.?\s*OF\s*GRIDS?.*X\b/.test(up) || /NUMBER\s*OF\s*GRID.*X\b/.test(up) || /GRID\s+INTERVALS?\s+X\b/.test(up)) {
                var mgx = afterColonOrEq(line).match(/(\d+)/);
                if (mgx) {
                    data.intervalsX = parseInt(mgx[1], 10);
                    addMatch('Grid Intervals along X', data.intervalsX + ' intervals (' + (data.intervalsX + 1) + ' grid lines)', line);
                }
                consumed = true;
            }
            // Grids Z
            else if (/NO\.?\s*OF\s*GRIDS?.*Z\b/.test(up) || /NUMBER\s*OF\s*GRID.*Z\b/.test(up) || /GRID\s+INTERVALS?\s+Z\b/.test(up)) {
                var mgz = afterColonOrEq(line).match(/(\d+)/);
                if (mgz) {
                    data.intervalsZ = parseInt(mgz[1], 10);
                    addMatch('Grid Intervals along Z', data.intervalsZ + ' intervals (' + (data.intervalsZ + 1) + ' grid lines)', line);
                }
                consumed = true;
            }
            // Founding level
            else if (/^FOUNDING\s+LEVEL\b/.test(up) || /^FOUNDATION\s+LEVEL\b/.test(up)) {
                var elF = parseElevation(afterColonOrEq(line));
                if (elF) {
                    data.levels.founding = { elevation: elF.valueMeters, reference: elF.reference || 'As specified' };
                    addMatch('Founding Level', elF.valueMeters.toFixed(3) + ' m' + (elF.reference ? ' ' + elF.reference : ''), line);
                }
                consumed = true;
            }
            // Tie beam below ground
            else if (/TIE\s+BEAMS?\s+LEVELS?\s+BELOW\s+GROUND/.test(up)) {
                var rhsTB = afterColonOrEq(line);
                var elTB = parseElevation(rhsTB);
                if (elTB) {
                    data.levels.tie_below = { elevation: elTB.valueMeters, reference: elTB.reference || 'As specified' };
                    addMatch('Tie Beam Below Ground', elTB.valueMeters.toFixed(3) + ' m', line);
                } else {
                    addMatch('Tie Beam Below Ground', 'Not Specified (left blank)', line);
                }
                consumed = true;
            }
            // Plinth beam level
            else if (/PLINTH\s+BEAMS?\s+LEVEL/.test(up)) {
                var elP = parseElevation(afterColonOrEq(line));
                if (elP) {
                    data.levels.plinth = { elevation: elP.valueMeters, reference: elP.reference || 'TOC' };
                    addMatch('Plinth Beam Level', elP.valueMeters.toFixed(3) + ' m ' + (elP.reference || 'TOC'), line);
                }
                consumed = true;
            }
            // Tie beam above ground
            else if (/TIE\s+BEAMS?\s+LEVELS?\s+ABOVE\s+GROUND/.test(up)) {
                var rhsTA = afterColonOrEq(line);
                var elTA = parseElevation(rhsTA);
                if (elTA) {
                    data.levels.tie_above = { elevation: elTA.valueMeters, reference: elTA.reference || 'As specified' };
                    addMatch('Tie Beam Above Ground', elTA.valueMeters.toFixed(3) + ' m', line);
                } else {
                    addMatch('Tie Beam Above Ground', 'Not Specified (left blank)', line);
                }
                consumed = true;
            }
            // Floor beam level
            else if (/FLOOR\s+BEAMS?\s+LEVELS?/.test(up)) {
                var elFl = parseElevation(afterColonOrEq(line));
                if (elFl) {
                    data.levels.floor = { elevation: elFl.valueMeters, reference: elFl.reference || 'TOC' };
                    addMatch('Floor Beam Level', elFl.valueMeters.toFixed(3) + ' m ' + (elFl.reference || 'TOC'), line);
                }
                consumed = true;
            }
            // Roof beam level
            else if (/ROOF\s+BEAMS?\s+LEVELS?/.test(up)) {
                var elRf = parseElevation(afterColonOrEq(line));
                if (elRf) {
                    data.levels.roof = { elevation: elRf.valueMeters, reference: elRf.reference || 'ROC' };
                    addMatch('Roof Beam Level', elRf.valueMeters.toFixed(3) + ' m ' + (elRf.reference || 'ROC'), line);
                }
                consumed = true;
            }
            // Column size section
            else if (/^COLUMN\s+SIZE\b/.test(up)) {
                currentSection = 'column';
                currentSubType = null;
                var colInline = line.match(/ALONG\s+X\s*[:=]\s*(\d+(?:\.\d+)?)\s*(MM|CM|M)?.*ALONG\s+Z\s*[:=]\s*(\d+(?:\.\d+)?)\s*(MM|CM|M)?/i);
                if (colInline) {
                    data.column.dimX = parseSizeToMm(colInline[1], colInline[2] || 'MM');
                    data.column.dimZ = parseSizeToMm(colInline[3], colInline[4] || 'MM');
                    addMatch('Column Size', data.column.dimX + ' × ' + data.column.dimZ + ' mm', line);
                }
                consumed = true;
            }
            // Column dimensions on subsequent line
            else if (/ALONG\s+X\s*[:=]/.test(up) || /ALONG\s+Z\s*[:=]/.test(up) || /^DIMENSION\s+[XZ]\b/.test(up)) {
                var cx = line.match(/(?:ALONG|DIMENSION)\s+X\s*[:=]\s*(\d+(?:\.\d+)?)\s*(MM|CM|M)?/i);
                var cz = line.match(/(?:ALONG|DIMENSION)\s+Z\s*[:=]\s*(\d+(?:\.\d+)?)\s*(MM|CM|M)?/i);
                if (cx) {
                    data.column.dimX = parseSizeToMm(cx[1], cx[2] || 'MM');
                    addMatch('Column Dimension X', data.column.dimX + ' mm', line);
                    consumed = true;
                }
                if (cz) {
                    data.column.dimZ = parseSizeToMm(cz[1], cz[2] || 'MM');
                    addMatch('Column Dimension Z', data.column.dimZ + ' mm', line);
                    consumed = true;
                }
            }
            // Beam category headers
            else if (/^PLINTH\s+BEAM\s+SIZE\b/.test(up) || /^PLINTH\s+BEAM\s*[:\-]/.test(up)) {
                currentSection = 'plinth';
                currentSubType = 'main';
                var wdP = extractWidthDepthMm(line);
                if (wdP) {
                    data.beams.plinth.mainW = wdP.w; data.beams.plinth.mainD = wdP.d;
                    addMatch('Plinth Main Beam', wdP.w + ' × ' + wdP.d + ' mm', line);
                }
                consumed = true;
            } else if (/^TIE\s+BEAM\s+SIZE\b/.test(up) || /^TIE\s+BEAM\s*[:\-]/.test(up)) {
                currentSection = 'tie';
                currentSubType = 'main';
                var wdT = extractWidthDepthMm(line);
                if (wdT) {
                    data.beams.tie.mainW = wdT.w; data.beams.tie.mainD = wdT.d;
                    addMatch('Tie Main Beam', wdT.w + ' × ' + wdT.d + ' mm', line);
                }
                consumed = true;
            } else if (/^FLOOR\s+BEAM\s+SIZE\b/.test(up) || /^FLOOR\s+BEAM\s*[:\-]/.test(up)) {
                currentSection = 'floor';
                currentSubType = 'main';
                var wdFl = extractWidthDepthMm(line);
                if (wdFl) {
                    data.beams.floor.mainW = wdFl.w; data.beams.floor.mainD = wdFl.d;
                    addMatch('Floor Main Beam', wdFl.w + ' × ' + wdFl.d + ' mm', line);
                }
                consumed = true;
            } else if (/^ROOF\s+BEAM\s+SIZE\b/.test(up) || /^ROOF\s+BEAM\s*[:\-]/.test(up)) {
                currentSection = 'roof';
                currentSubType = 'main';
                var wdRf = extractWidthDepthMm(line);
                if (wdRf) {
                    data.beams.roof.mainW = wdRf.w; data.beams.roof.mainD = wdRf.d;
                    addMatch('Roof Main Beam', wdRf.w + ' × ' + wdRf.d + ' mm', line);
                }
                consumed = true;
            }
            // Main / Secondary beam subheaders (handles typo "SECONDAR" as well as "SECONDARY")
            else if (/^MAIN\s+BEAMS?\b/.test(up)) {
                currentSubType = 'main';
                var wdM = extractWidthDepthMm(line);
                if (wdM && currentSection && data.beams[currentSection]) {
                    data.beams[currentSection].mainW = wdM.w;
                    data.beams[currentSection].mainD = wdM.d;
                    addMatch(capitalize(currentSection) + ' Main Beam', wdM.w + ' × ' + wdM.d + ' mm', line);
                }
                consumed = true;
            } else if (/^SECONDAR[YI]?\s+BEAMS?\b/.test(up)) {
                currentSubType = 'secondary';
                if (/LARGER\s+SPAN/.test(up)) {
                    var noteText = 'Document specifies: "' + line + '" (Confirm exact beam arrangement & count per bay in Modelling Options).';
                    if (data.notes.indexOf(noteText) === -1) data.notes.push(noteText);
                }
                var wdS = extractWidthDepthMm(line);
                if (wdS && currentSection && data.beams[currentSection]) {
                    data.beams[currentSection].secW = wdS.w;
                    data.beams[currentSection].secD = wdS.d;
                    addMatch(capitalize(currentSection) + ' Secondary Beam', wdS.w + ' × ' + wdS.d + ' mm', line);
                }
                consumed = true;
            }
            // Slab thicknesses
            else if (/FLOOR\s+SLAB\s+THICKNESS/.test(up)) {
                var fs = line.match(/(\d+(?:\.\d+)?)\s*(MM|CM|M)?\s*$/i);
                if (fs) {
                    data.slabs.floorThickness = parseSizeToMm(fs[1], fs[2] || 'MM');
                    addMatch('Floor Slab Thickness', data.slabs.floorThickness + ' mm', line);
                    consumed = true;
                }
            } else if (/ROOF\s+SLAB\s+THICKNESS/.test(up)) {
                var rs = line.match(/(\d+(?:\.\d+)?)\s*(MM|CM|M)?\s*$/i);
                if (rs) {
                    data.slabs.roofThickness = parseSizeToMm(rs[1], rs[2] || 'MM');
                    addMatch('Roof Slab Thickness', data.slabs.roofThickness + ' mm', line);
                    consumed = true;
                }
            }
            // Width / Depth line inside beam section
            else if (/WIDTH\s*[:=]/.test(up) && /DEPTH\s*[:=]/.test(up)) {
                var wd = extractWidthDepthMm(line);
                if (wd && currentSection && data.beams[currentSection]) {
                    if (currentSubType === 'secondary') {
                        data.beams[currentSection].secW = wd.w;
                        data.beams[currentSection].secD = wd.d;
                        addMatch(capitalize(currentSection) + ' Secondary Beam', wd.w + ' × ' + wd.d + ' mm', line);
                    } else {
                        data.beams[currentSection].mainW = wd.w;
                        data.beams[currentSection].mainD = wd.d;
                        addMatch(capitalize(currentSection) + ' Main Beam', wd.w + ' × ' + wd.d + ' mm', line);
                    }
                    consumed = true;
                }
            }

            if (!consumed) {
                unrecognised.push(line);
            }
        }

        // Flag missing or unconfirmed items honestly
        if (data.lengthX === null) missing.push({ param: 'Building Length X', status: 'Missing', action: 'Enter manually in Project Geometry.' });
        if (data.lengthZ === null) missing.push({ param: 'Building Width Z', status: 'Missing', action: 'Enter manually in Project Geometry.' });
        if (data.intervalsX === null) missing.push({ param: 'Grid Intervals X', status: 'Missing', action: 'Enter manually in Project Geometry.' });
        if (data.intervalsZ === null) missing.push({ param: 'Grid Intervals Z', status: 'Missing', action: 'Enter manually in Project Geometry.' });
        if (!data.levels.founding) missing.push({ param: 'Founding Level', status: 'Missing', action: 'Enter elevation in Structural Levels.' });
        if (!data.levels.tie_below) missing.push({ param: 'Tie Beam Below Ground', status: 'Not Specified', action: 'Leave disabled or enter elevation if required.' });
        if (!data.levels.plinth) missing.push({ param: 'Plinth Beam Level', status: 'Missing', action: 'Enter elevation in Structural Levels.' });
        if (!data.levels.tie_above) missing.push({ param: 'Tie Beam Above Ground', status: 'Not Specified', action: 'Leave disabled or enter elevation if required.' });
        if (!data.levels.floor) missing.push({ param: 'Floor Beam Level', status: 'Missing', action: 'Enter elevation in Structural Levels.' });
        if (!data.levels.roof) missing.push({ param: 'Roof Beam Level', status: 'Missing', action: 'Enter elevation in Structural Levels.' });
        if (!data.column.dimX || !data.column.dimZ) missing.push({ param: 'Column Size', status: 'Incomplete', action: 'Enter X and Z dimensions in Member Properties.' });

        // Always require explicit confirmation for engineering decisions not in document
        missing.push({ param: 'Column Orientation (BETA 0° / 90°)', status: 'Requires Confirmation', action: 'Select explicitly in Member Properties → Columns.' });
        missing.push({ param: 'Beam Arrangement at Grid Intersections', status: 'Requires Confirmation', action: 'Select explicitly in Modelling Options.' });
        missing.push({ param: 'Slab Plate Modelling (On / Off)', status: 'Requires Confirmation', action: 'Select explicitly in Member Properties → Slabs.' });
        missing.push({ param: 'Foundation Support Condition', status: 'Requires Confirmation', action: 'Select Fixed / Pinned / User-defined in Modelling Options.' });
        missing.push({ param: 'Material Constants (E, ν, Density)', status: 'Requires Confirmation', action: 'Enter or load a preset in Member Properties → Materials.' });

        return {
            data: data,
            matched: matched,
            missing: missing,
            unrecognised: unrecognised,
            rawLines: lines
        };
    };

    // Parse table rows in addition to lines (handles Word table-based templates cleanly)
    DocxImport.parseExtractedDoc = function (extracted) {
        var combinedLines = (extracted && extracted.lines) ? extracted.lines.slice() : [];
        return DocxImport.parseLines(combinedLines);
    };

    DocxImport.parseDocxFile = async function (file) {
        if (!global.DocxLibrary) {
            throw new Error('Local docx_library.js failed to load.');
        }
        var extracted = await global.DocxLibrary.parseFile(file);
        return DocxImport.parseExtractedDoc(extracted);
    };

    // Apply parsed values onto a project object (converting units if active unit is mm)
    DocxImport.applyToProject = function (project, parsedResult) {
        var d = parsedResult.data;
        var unit = project.lengthUnit || 'METER';
        function len(meters) {
            if (meters === null || meters === undefined) return null;
            return unit === 'MILLIMETER' ? Geometry.round(meters * 1000, 2) : meters;
        }

        if (d.lengthX !== null) { project.geometry.lengthX = len(d.lengthX); project.geometry.xMode = 'uniform'; }
        if (d.lengthZ !== null) { project.geometry.lengthZ = len(d.lengthZ); project.geometry.zMode = 'uniform'; }
        if (d.intervalsX !== null) project.geometry.intervalsX = d.intervalsX;
        if (d.intervalsZ !== null) project.geometry.intervalsZ = d.intervalsZ;

        // Update levels without inventing unspecified ones
        function setLevel(cat, info) {
            var lv = (project.levels || []).find(function (l) { return l.category === cat; });
            if (!lv) return;
            if (info && info.elevation !== null) {
                lv.elevation = len(info.elevation);
                lv.reference = info.reference || lv.reference;
                lv.enabled = true;
            } else if (cat === 'tie_below' || cat === 'tie_above') {
                lv.elevation = null;
                lv.enabled = false;
            }
        }
        setLevel('founding', d.levels.founding);
        setLevel('tie_below', d.levels.tie_below);
        setLevel('plinth', d.levels.plinth);
        setLevel('tie_above', d.levels.tie_above);
        setLevel('floor', d.levels.floor);
        setLevel('roof', d.levels.roof);

        if (d.column.dimX) project.column.dimX = d.column.dimX;
        if (d.column.dimZ) project.column.dimZ = d.column.dimZ;
        // Never assume column orientation on import
        project.column.orientation = '';

        ['plinth', 'tie', 'floor', 'roof'].forEach(function (cat) {
            var src = d.beams[cat];
            if (!src) return;
            if (src.mainW) project.beams[cat].mainW = src.mainW;
            if (src.mainD) project.beams[cat].mainD = src.mainD;
            if (src.secW) project.beams[cat].secW = src.secW;
            if (src.secD) project.beams[cat].secD = src.secD;
        });

        if (d.slabs.floorThickness) project.slabs.floorThickness = d.slabs.floorThickness;
        if (d.slabs.roofThickness) project.slabs.roofThickness = d.slabs.roofThickness;
        // Never assume slab modelling mode
        project.slabs.mode = '';

        // Never assume support, beam arrangement, or material constants
        project.options.supportType = '';
        project.options.beamArrangement = '';
        project.options.beamArrangementNote = d.notes.join(' ');
        project.unconfirmedNotes = parsedResult.missing
            .map(function (m) { return m.param + ': ' + m.status; });

        return project;
    };

    function capitalize(s) {
        return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
    }

    global.DocxImport = DocxImport;
})(typeof window !== 'undefined' ? window : globalThis);
