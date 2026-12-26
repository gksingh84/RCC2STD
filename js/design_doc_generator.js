/*
 * design_doc_generator.js — Offline Engineering Design Document Generator
 * Produces a complete, print-ready A4 HTML/PDF (and Word .doc) Design Calculation Document:
 *  - Cover Page (Project Details, Building Details, Client/Location/Doc No./Rev/Engineers)
 *  - Table of Contents & Revision Block
 *  - 3D Structural Geometry (live Three.js snapshot + offline isometric SVG fallback) & Properties
 *  - Load Calculations (Dead, Live, Wind IS 875-3:2015, Seismic IS 1893:2016, Load Combinations)
 *  - Beam Design Summary & Column Design Summary (+ optional Preliminary BOQ) from Tab 8
 */
(function (global) {
    'use strict';

    var DesignDocGenerator = {};

    function esc(s) {
        return String(s === null || s === undefined ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function fmt(v, d) {
        var n = Number(v);
        if (!isFinite(n)) return '—';
        return d === undefined ? String(Math.round(n * 100) / 100) : n.toFixed(d);
    }

    // Crisp offline isometric 3D wireframe SVG generated straight from model nodes/members/plates
    DesignDocGenerator.buildIsometricSvg = function (model, project) {
        if (!model || !Array.isArray(model.nodes) || !Array.isArray(model.members) || !model.members.length) {
            return '';
        }
        var byId = model.nodeById || {};
        if (!Object.keys(byId).length) {
            model.nodes.forEach(function (n) { byId[n.id] = n; });
        }
        // Standard engineering isometric projection (Y up, X right-down, Z left-down)
        var yaw = 38 * Math.PI / 180;
        var pitch = 24 * Math.PI / 180;
        var cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
        function proj(n) {
            var rx = n.x * cy - n.z * sy;
            var rz = n.x * sy + n.z * cy;
            return { x: rx, y: -(n.y * cp - rz * sp) };
        }
        var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        model.nodes.forEach(function (n) {
            var p = proj(n);
            if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
            if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
        });
        var w = Math.max(1, maxX - minX), h = Math.max(1, maxY - minY);
        var pad = Math.max(w, h) * 0.1;
        var vb = (minX - pad).toFixed(2) + ' ' + (minY - pad).toFixed(2) + ' ' + (w + pad * 2).toFixed(2) + ' ' + (h + pad * 2).toFixed(2);
        var sw = Math.max(w, h) * 0.0045;
        var parts = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="' + vb + '" style="width:100%;max-height:360px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:6px;">'];

        // Slab plates (subtle fill)
        (model.plates || []).forEach(function (pl) {
            if (!pl || !Array.isArray(pl.nodes)) return;
            var pts = pl.nodes.map(function (nid) { return byId[nid]; }).filter(Boolean);
            if (pts.length < 3) return;
            var str = pts.map(function (n) { var p = proj(n); return p.x.toFixed(2) + ',' + p.y.toFixed(2); }).join(' ');
            parts.push('<polygon points="' + str + '" fill="#bae6fd" fill-opacity="0.28" stroke="#7dd3fc" stroke-width="' + (sw * 0.35).toFixed(3) + '"/>');
        });
        // Members color-coded: columns blue, main beams amber, secondary beams teal
        model.members.forEach(function (m) {
            var a = byId[m.n1], b = byId[m.n2];
            if (!a || !b) return;
            var p1 = proj(a), p2 = proj(b);
            var col = m.kind === 'column' ? '#1d4ed8' : (m.kind === 'secondary_beam' ? '#0d9488' : '#d97706');
            var mw = m.kind === 'column' ? sw * 1.45 : (m.kind === 'secondary_beam' ? sw * 0.75 : sw * 1.05);
            parts.push('<line x1="' + p1.x.toFixed(2) + '" y1="' + p1.y.toFixed(2) + '" x2="' + p2.x.toFixed(2) + '" y2="' + p2.y.toFixed(2) + '" stroke="' + col + '" stroke-width="' + mw.toFixed(3) + '" stroke-linecap="round"/>');
        });
        // Supports (red squares)
        var rSup = sw * 2.2;
        model.nodes.forEach(function (n) {
            if (!n.isSupport) return;
            var p = proj(n);
            parts.push('<rect x="' + (p.x - rSup).toFixed(2) + '" y="' + (p.y - rSup).toFixed(2) + '" width="' + (rSup * 2).toFixed(2) + '" height="' + (rSup * 2).toFixed(2) + '" fill="#dc2626"/>');
        });
        parts.push('</svg>');
        return parts.join('');
    };

    function getBuildingSummary(project, grid, model) {
        var lu = (project && project.lengthUnit) || 'METER';
        var toM = lu === 'MILLIMETER' ? 0.001 : 1.0;
        var xs = (grid && grid.xCoords) || [];
        var zs = (grid && grid.zCoords) || [];
        var lenX = xs.length >= 2 ? (xs[xs.length - 1] - xs[0]) * toM : 0;
        var widZ = zs.length >= 2 ? (zs[zs.length - 1] - zs[0]) * toM : 0;
        var nodes = (model && model.nodes) || [];
        var minY = Infinity, maxY = -Infinity;
        nodes.forEach(function (n) {
            var y = n.y * toM;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
        });
        var totH = isFinite(minY) && isFinite(maxY) ? (maxY - minY) : 0;
        var mems = (model && model.members) || [];
        return {
            lengthM: lenX,
            widthM: widZ,
            heightM: totH,
            baseElevM: isFinite(minY) ? minY : 0,
            topElevM: isFinite(maxY) ? maxY : 0,
            xGridCount: xs.length,
            zGridCount: zs.length,
            nodeCount: nodes.length,
            colCount: mems.filter(function (m) { return m.kind === 'column'; }).length,
            mainBeamCount: mems.filter(function (m) { return m.kind === 'main_beam' || m.kind === 'additional_beam'; }).length,
            secBeamCount: mems.filter(function (m) { return m.kind === 'secondary_beam'; }).length,
            plateCount: ((model && model.plates) || []).length,
            supportCount: nodes.filter(function (n) { return n.isSupport; }).length
        };
    }

    function buildLoadCalcHtml(project, model) {
        var html = '';
        var ld = (project && project.loadings) || {};

        // 3.1 Dead Load
        html += '<h3>3.1 Dead Load Calculations (IS 875 Part 1)</h3>';
        var deadCalc = null;
        if (typeof global.LoadingGenerator !== 'undefined' && global.LoadingGenerator.computeDeadLoads && ld.dead && ld.dead.calc) {
            try { deadCalc = global.LoadingGenerator.computeDeadLoads(ld.dead.calc); } catch (e) { deadCalc = null; }
        }
        var dlRows = [];
        if (deadCalc && Array.isArray(deadCalc.items) && deadCalc.items.length) {
            deadCalc.items.forEach(function (it) {
                dlRows.push('<tr><td>' + esc(it.level || it.group || 'All') + '</td><td>' + esc(it.label || it.name || 'Item') + '</td><td>' + esc(it.basis || it.formula || '—') + '</td><td class="num">' + esc(it.valueDisplay || (it.value !== undefined ? fmt(it.value, 2) + ' ' + (it.unit || 'kN/m') : '—')) + '</td></tr>');
            });
        } else if (deadCalc) {
            var pairs = [
                ['External Wall Load (Floor)', deadCalc.extWallFloor, 'kN/m'],
                ['Internal Wall Load (Floor)', deadCalc.intWallFloor, 'kN/m'],
                ['Parapet Wall Load (Roof)', deadCalc.parapetWall, 'kN/m'],
                ['Floor Finish', deadCalc.floorFinish, 'kN/m²'],
                ['Roof Waterproofing / Finish', deadCalc.roofFinish, 'kN/m²']
            ];
            pairs.forEach(function (p) {
                if (isFinite(Number(p[1])) && Number(p[1]) > 0) {
                    dlRows.push('<tr><td>General</td><td>' + esc(p[0]) + '</td><td>Calculated from inputs</td><td class="num">' + fmt(p[1], 2) + ' ' + esc(p[2]) + '</td></tr>');
                }
            });
        }
        if (ld.dead && Array.isArray(ld.dead.extraLines)) {
            ld.dead.extraLines.forEach(function (ln) {
                dlRows.push('<tr><td>' + esc(ln.level || 'Custom') + '</td><td>' + esc(ln.label || 'Extra Dead Load') + '</td><td>Manual / Selected Member</td><td class="num">' + fmt(ln.val || ln.value, 2) + ' ' + esc(ln.unit || 'kN/m') + '</td></tr>');
            });
        }
        if (!dlRows.length) {
            dlRows.push('<tr><td colspan="4" class="muted">Self-weight applied in STAAD.Pro (SELFWEIGHT Y -1). Configure brickwork/finish values in Tab 4 Loadings for itemized table.</td></tr>');
        }
        html += '<table><thead><tr><th>Level / Scope</th><th>Load Item</th><th>Basis / Notes</th><th>Value</th></tr></thead><tbody>' + dlRows.join('') + '</tbody></table>';

        // 3.2 Live Load
        html += '<h3>3.2 Live (Imposed) Load Calculations (IS 875 Part 2)</h3>';
        var liveCalc = null;
        if (typeof global.LoadingGenerator !== 'undefined' && global.LoadingGenerator.computeLiveLoads && ld.live && ld.live.calc) {
            try { liveCalc = global.LoadingGenerator.computeLiveLoads(ld.live.calc); } catch (e) { liveCalc = null; }
        }
        var llRows = [];
        if (liveCalc && Array.isArray(liveCalc.items) && liveCalc.items.length) {
            liveCalc.items.forEach(function (it) {
                llRows.push('<tr><td>' + esc(it.level || 'Floor/Roof') + '</td><td>' + esc(it.label || it.name || 'Live Load') + '</td><td>' + esc(it.basis || 'IS 875 Part 2') + '</td><td class="num">' + esc(it.valueDisplay || (it.value !== undefined ? fmt(it.value, 2) + ' ' + (it.unit || 'kN/m²') : '—')) + '</td></tr>');
            });
        } else if (ld.live && ld.live.calc) {
            var lc = ld.live.calc;
            if (Number(lc.floorLiveLoad) > 0) llRows.push('<tr><td>Floors</td><td>Floor Imposed Live Load</td><td>IS 875 Part 2</td><td class="num">' + fmt(lc.floorLiveLoad, 2) + ' kN/m²</td></tr>');
            if (Number(lc.roofLiveLoad) > 0) llRows.push('<tr><td>Roof</td><td>Roof Imposed Live Load</td><td>IS 875 Part 2</td><td class="num">' + fmt(lc.roofLiveLoad, 2) + ' kN/m²</td></tr>');
        }
        if (ld.live && Array.isArray(ld.live.extraLines)) {
            ld.live.extraLines.forEach(function (ln) {
                llRows.push('<tr><td>' + esc(ln.level || 'Custom') + '</td><td>' + esc(ln.label || 'Extra Live Load') + '</td><td>Manual / Selected Member</td><td class="num">' + fmt(ln.val || ln.value, 2) + ' ' + esc(ln.unit || 'kN/m²') + '</td></tr>');
            });
        }
        if (!llRows.length) {
            llRows.push('<tr><td colspan="4" class="muted">No itemized live load entries configured yet in Tab 4 Loadings.</td></tr>');
        }
        html += '<table><thead><tr><th>Level / Scope</th><th>Load Item</th><th>Basis / Notes</th><th>Value</th></tr></thead><tbody>' + llRows.join('') + '</tbody></table>';

        // 3.3 Wind Load
        html += '<h3>3.3 Wind Load Calculations (IS 875 Part 3: 2015)</h3>';
        var wRes = null;
        if (typeof global.WindLoadGenerator !== 'undefined' && global.WindLoadGenerator.compute && ld.wind && ld.wind.enabled) {
            try { wRes = global.WindLoadGenerator.compute(project, model); } catch (e) { wRes = null; }
        }
        if (wRes && ld.wind && ld.wind.enabled) {
            var wc = ld.wind;
            html += '<table class="kv-grid"><tbody>' +
                '<tr><th>Basic Wind Speed (Vb)</th><td>' + fmt(wc.vb, 1) + ' m/s</td><th>Terrain Category</th><td>Category ' + esc(wc.terrainCat || wc.terrainCategory || '—') + '</td></tr>' +
                '<tr><th>Risk Coeff. (k1)</th><td>' + fmt(wc.k1, 2) + '</td><th>Topography (k3) / Imp. (k4)</th><td>' + fmt(wc.k3, 2) + ' / ' + fmt(wc.k4, 2) + '</td></tr>' +
                '<tr><th>Factors (Kd / Ka / Kc)</th><td>' + fmt(wc.kd || 0.9, 2) + ' / ' + fmt(wc.ka || 0.8, 2) + ' / ' + fmt(wc.kc || 0.9, 2) + '</td><th>Enclosure / Cpi</th><td>' + esc(wc.enclosure || '—') + ' (±' + fmt(wRes.cpiMag, 2) + ')</td></tr>' +
                '</tbody></table>';
            var prof = wRes.profile || wRes.pressureProfile || [];
            if (Array.isArray(prof) && prof.length) {
                html += '<table><thead><tr><th>Elevation / Height above GL (m)</th><th>k2</th><th>Design Speed Vz (m/s)</th><th>Design Pressure pz (kN/m²)</th></tr></thead><tbody>' +
                    prof.slice(0, 25).map(function (r) {
                        return '<tr><td class="num">' + fmt(r.zAboveGL !== undefined ? r.zAboveGL : r.height, 2) + '</td><td class="num">' + fmt(r.k2, 3) + '</td><td class="num">' + fmt(r.vz, 2) + '</td><td class="num">' + fmt(r.pzKnM2 !== undefined ? r.pzKnM2 : (r.pz / 1000), 3) + '</td></tr>';
                    }).join('') + '</tbody></table>';
            }
        } else {
            html += '<p class="muted">Wind load generation is currently disabled in Tab 4 Loadings.</p>';
        }

        // 3.4 Seismic Load
        html += '<h3>3.4 Seismic Load Parameters (IS 1893 Part 1: 2016)</h3>';
        if (ld.seismic && ld.seismic.enabled) {
            var sc = ld.seismic;
            var sf = null;
            if (typeof global.SeismicLoadGenerator !== 'undefined' && global.SeismicLoadGenerator.computeFactors) {
                try { sf = global.SeismicLoadGenerator.computeFactors(sc); } catch (e) { sf = null; }
            }
            html += '<table class="kv-grid"><tbody>' +
                '<tr><th>Seismic Zone (Z)</th><td>Zone ' + esc(sc.zone || '—') + (sf && sf.Z !== undefined ? (' (Z = ' + fmt(sf.Z, 2) + ')') : '') + '</td><th>Importance Factor (I)</th><td>' + fmt(sc.I || sc.importance, 2) + '</td></tr>' +
                '<tr><th>Response Reduction (R)</th><td>' + fmt(sc.R || sc.responseReduction, 1) + '</td><th>Soil Type</th><td>' + esc(sc.soilType || sc.soil || 'Medium (II)') + '</td></tr>' +
                '<tr><th>Damping Ratio</th><td>' + fmt((Number(sc.damping) || 0.05) * (Number(sc.damping) <= 1 ? 100 : 1), 1) + '%</td><th>Method</th><td>' + esc(sc.method || 'Equivalent Static / RSM') + '</td></tr>' +
                '</tbody></table>';
        } else {
            html += '<p class="muted">Seismic load generation is currently disabled in Tab 4 Loadings.</p>';
        }

        return html;
    }

    function parseCombsFromStd(stdText) {
        if (!stdText) return [];
        var rawLines = String(stdText).split(/\r?\n/);
        var logical = [];
        for (var i = 0; i < rawLines.length; i++) {
            var ln = rawLines[i].trim();
            while (ln.endsWith('-') && i + 1 < rawLines.length) {
                ln = ln.slice(0, -1).trim() + ' ' + rawLines[++i].trim();
            }
            if (ln) logical.push(ln);
        }
        var out = [];
        var curType = 'Strength';
        for (var j = 0; j < logical.length; j++) {
            var line = logical[j];
            if (/^\*.*servici?ability\s+loads/i.test(line)) { curType = 'Serviceability'; continue; }
            if (/^\*.*strength\s+loads/i.test(line)) { curType = 'Strength'; continue; }
            var cm = line.match(/^LOAD\s+COMB\s+(\d+)\s*(.*)$/i);
            if (cm) {
                var fLine = (j + 1 < logical.length && !/^(LOAD|PERFORM|START|PARAMETER|FINISH|\*)/i.test(logical[j + 1])) ? logical[++j] : '';
                var terms = [];
                var tok = fLine.trim().split(/\s+/).filter(Boolean);
                for (var t = 0; t + 1 < tok.length; t += 2) {
                    if (isFinite(Number(tok[t])) && isFinite(Number(tok[t + 1]))) {
                        terms.push(Number(tok[t + 1]).toFixed(2) + '×L' + tok[t]);
                    }
                }
                var ttl = (cm[2] || '').trim();
                var kind = (/serv/i.test(ttl) || curType === 'Serviceability') ? 'Serviceability' : 'Strength';
                out.push({ num: parseInt(cm[1], 10), kind: kind, title: ttl || ('COMB ' + cm[1]), expr: terms.length ? terms.join(' + ') : (fLine || '—') });
            }
        }
        return out;
    }

    function buildLoadCombsHtml(project, stdText) {
        var combs = parseCombsFromStd(stdText);
        if (!combs.length && project && project.loadings && project.loadings.customCombs && Array.isArray(project.loadings.customCombs.items) && project.loadings.customCombs.items.length) {
            combs = project.loadings.customCombs.items.map(function (c) {
                return {
                    num: c.num || '—',
                    kind: (c.kind === 'service' || /serv/i.test(c.title || '')) ? 'Serviceability' : 'Strength',
                    title: c.title || '—',
                    expr: Array.isArray(c.terms) ? c.terms.map(function (t) { return fmt(t.factor, 2) + '×L' + (t.caseNum !== undefined ? t.caseNum : t.loadNum); }).join(' + ') : '—'
                };
            });
        }
        if (!combs.length && typeof global.SeismicLoadGenerator !== 'undefined' && global.SeismicLoadGenerator.buildLoadCombObjects) {
            try {
                var wEnabled = Boolean(project && project.loadings && project.loadings.wind && project.loadings.wind.enabled);
                var sEnabled = Boolean(project && project.loadings && project.loadings.seismic && project.loadings.seismic.enabled);
                var raw = global.SeismicLoadGenerator.buildLoadCombObjects({
                    combStartNum: 20,
                    deadCase: 1,
                    liveCase: 2,
                    windCases: wEnabled ? [{ num: 3, dir: '+X', cpiLbl: '+Cpi' }, { num: 4, dir: '-X', cpiLbl: '+Cpi' }, { num: 5, dir: '+Z', cpiLbl: '+Cpi' }, { num: 6, dir: '-Z', cpiLbl: '+Cpi' }] : [],
                    slxCase: sEnabled ? 11 : null,
                    slzCase: sEnabled ? 12 : null,
                    includeServiceComb: true
                }) || [];
                combs = raw.map(function (c) {
                    return {
                        num: c.num,
                        kind: c.kind === 'service' ? 'Serviceability' : 'Strength',
                        title: c.title,
                        expr: Array.isArray(c.terms) ? c.terms.map(function (t) { return fmt(t.factor, 2) + '×L' + t.caseNum; }).join(' + ') : '—'
                    };
                });
            } catch (e) { combs = []; }
        }
        if (!combs.length) return '<p class="muted">No load combinations defined.</p>';
        var rows = combs.map(function (c) {
            return '<tr><td class="num">' + esc(c.num) + '</td><td>' + esc(c.kind) + '</td><td>' + esc(c.title) + '</td><td>' + esc(c.expr) + '</td></tr>';
        }).join('');
        var strCnt = combs.filter(function (c) { return c.kind === 'Strength'; }).length;
        var srvCnt = combs.length - strCnt;
        return '<p class="meta-line"><strong>Total Load Combinations:</strong> ' + combs.length + ' (' + strCnt + ' Strength · ' + srvCnt + ' Serviceability)</p>' +
            '<table class="compact"><thead><tr><th>Comb #</th><th>Type</th><th>Title</th><th>Load Factors</th></tr></thead><tbody>' + rows + '</tbody></table>';
    }

    DesignDocGenerator.buildDocumentHtml = function (opts) {
        var o = opts || {};
        var project = o.project || {};
        var grid = o.grid || {};
        var model = o.model || {};
        var designRes = o.designResult || null;
        var meta = o.meta || {};
        var sec = Object.assign({
            cover: true,
            toc: true,
            geometry: true,
            loads: true,
            combs: true,
            beams: true,
            columns: true,
            boq: true
        }, o.sections || {});

        var docTitle = meta.docTitle || 'Structural Design Basis & Calculation Report';
        var projectName = meta.projectName || project.projectName || 'RCC Building Project';
        var buildingName = meta.buildingName || project.buildingName || 'Main RCC Building';
        var docNo = meta.docNo || 'STR-CAL-001';
        var rev = meta.rev || 'R0';
        var client = meta.client || '—';
        var location = meta.location || '—';
        var preparedBy = meta.preparedBy || '—';
        var checkedBy = meta.checkedBy || '—';
        var docDate = meta.date || new Date().toISOString().slice(0, 10);

        var bSum = getBuildingSummary(project, grid, model);
        var concGrade = (project.materials && project.materials.concreteGrade) || 'M25';
        var steelGrade = (project.materials && project.materials.steelGrade) || 'Fe500';
        var supportType = (project.options && project.options.supportType) || 'FIXED';
        var codes = 'IS 456:2000, IS 13920:2016, IS 875 (Parts 1, 2 & 3:2015), IS 1893 (Part 1):2016';

        var secNum = 0;
        var tocItems = [];
        function nextSec(title) { secNum++; tocItems.push({ num: secNum, title: title }); return secNum; }

        var bodyParts = [];

        // Cover Page
        if (sec.cover) {
            bodyParts.push(
                '<section class="cover-page">' +
                '<div class="cover-band"><div class="cover-brand">RCC2STD</div><div class="cover-tag">STRUCTURAL DESIGN REPORT</div></div>' +
                '<div class="cover-main">' +
                '<div class="cover-doc-type">' + esc(docTitle) + '</div>' +
                '<h1 class="cover-project">' + esc(projectName) + '</h1>' +
                '<div class="cover-building">' + esc(buildingName) + '</div>' +
                '<div class="cover-codes">Design Codes: ' + esc(codes) + '</div>' +
                '</div>' +
                '<table class="cover-bldg-table"><thead><tr><th colspan="4">Building &amp; Structural Summary</th></tr></thead><tbody>' +
                '<tr><th>Plan Dimensions (X × Z)</th><td>' + fmt(bSum.lengthM, 2) + ' m × ' + fmt(bSum.widthM, 2) + ' m</td><th>Total Structure Height</th><td>' + fmt(bSum.heightM, 2) + ' m</td></tr>' +
                '<tr><th>Elevation Range</th><td>' + fmt(bSum.baseElevM, 2) + ' m to +' + fmt(bSum.topElevM, 2) + ' m</td><th>Grid Lines (X × Z)</th><td>' + bSum.xGridCount + ' × ' + bSum.zGridCount + '</td></tr>' +
                '<tr><th>Columns / Beams / Slabs</th><td>' + bSum.colCount + ' / ' + (bSum.mainBeamCount + bSum.secBeamCount) + ' / ' + bSum.plateCount + '</td><th>Support Condition</th><td>' + esc(supportType) + ' (' + bSum.supportCount + ' nodes)</td></tr>' +
                '<tr><th>Concrete Grade</th><td>' + esc(concGrade) + '</td><th>Reinforcement Grade</th><td>' + esc(steelGrade) + '</td></tr>' +
                '</tbody></table>' +
                '<table class="cover-meta-table"><tbody>' +
                '<tr><th>Client / Owner</th><td>' + esc(client) + '</td><th>Document No.</th><td>' + esc(docNo) + '</td></tr>' +
                '<tr><th>Project Location</th><td>' + esc(location) + '</td><th>Revision / Date</th><td>' + esc(rev) + ' / ' + esc(docDate) + '</td></tr>' +
                '<tr><th>Prepared By</th><td>' + esc(preparedBy) + '</td><th>Checked / Approved By</th><td>' + esc(checkedBy) + '</td></tr>' +
                '</tbody></table>' +
                '<div class="cover-footer">Generated offline by RCC2STD · All calculations and STAAD/IS-code checks require verification by the Engineer of Record before construction issue.</div>' +
                '</section>'
            );
        }

        // Build content sections first so TOC is always exact
        var contentParts = [];

        if (sec.geometry) {
            var sG = nextSec('3D Structural Geometry');
            var geoVisual = o.snapshot3D
                ? ('<div class="fig-box"><img src="' + o.snapshot3D + '" alt="3D Structural Model" style="max-width:100%;max-height:480px;border:1px solid #cbd5e1;border-radius:6px;"><div class="fig-cap">Figure 1: Isometric 3D Analytical Model View (Captured from RCC2STD 3D Preview)</div></div>')
                : ('<div class="fig-box">' + DesignDocGenerator.buildIsometricSvg(model, project) + '<div class="fig-cap">Figure 1: Isometric 3D Structural Frame View (Blue = Columns, Amber = Main Beams, Teal = Secondary Beams, Red = Supports)</div></div>');

            contentParts.push(
                '<section class="doc-section"><h2>' + sG + '. 3D Structural Geometry</h2>' +
                geoVisual +
                '</section>'
            );
        }

        if (sec.loads) {
            var sL = nextSec('Load Calculations');
            contentParts.push('<section class="doc-section"><h2>' + sL + '. Load Calculations</h2>' + buildLoadCalcHtml(project, model) + '</section>');
        }

        if (sec.combs) {
            var sLC = nextSec('Load Combinations (Strength & Serviceability)');
            contentParts.push('<section class="doc-section"><h2>' + sLC + '. Load Combinations</h2>' + buildLoadCombsHtml(project, o.stdText) + '</section>');
        }

        if (sec.beams) {
            var sB = nextSec('Beam Design Summary');
            var bHtml = '';
            if (designRes && Array.isArray(designRes.beamRows) && designRes.beamRows.length) {
                bHtml = '<p class="meta-line"><strong>Code Basis:</strong> ' + esc(designRes.meta.codeLabel) + ' · <strong>Source:</strong> ' + esc((designRes.meta.anlSources || []).join(', ')) + ' · <strong>Chains:</strong> ' + designRes.beamRows.length + '</p>' +
                    '<table class="compact"><thead><tr><th>Mark</th><th>Members</th><th>Level</th><th>Size (mm)</th><th>Top Cont.</th><th>Top Extra (S / E)</th><th>Bot Cont.</th><th>Bot Extra (Mid)</th><th>Stirrups</th><th>Status</th></tr></thead><tbody>' +
                    designRes.beamRows.map(function (b) {
                        var cls = b.statusClass === 'err' ? ' class="row-err"' : (b.statusClass === 'warn' ? ' class="row-warn"' : (b.isOverride ? ' class="row-ov"' : ''));
                        return '<tr' + cls + '><td><b>' + esc(b.beamMark) + '</b></td><td>' + esc(b.memberIds) + '</td><td>' + esc(b.levelName) + '</td><td>' + esc(b.sectionLabel) + '</td>' +
                            '<td>' + esc(b.commonTopBars) + '</td><td>' + esc(b.topStartExtra) + ' / ' + esc(b.topEndExtra) + '</td>' +
                            '<td>' + esc(b.commonBottomBars) + '</td><td>' + esc(b.botMidExtra) + '</td><td>' + esc(b.stirrupLabel) + '</td><td>' + esc(b.status) + '</td></tr>';
                    }).join('') + '</tbody></table>';
            } else {
                bHtml = '<p class="muted">No STAAD.Pro design output (<code>.ANL</code>) loaded yet. Upload your <code>.ANL</code> file in <strong>Tab 8. Design Summary &amp; BOQ</strong> and regenerate this document to populate Beam Design Summary.</p>';
            }
            contentParts.push('<section class="doc-section"><h2>' + sB + '. Beam Design Summary</h2>' + bHtml + '</section>');
        }

        if (sec.columns) {
            var sC = nextSec('Column Design Summary');
            var cHtml = '';
            if (designRes && Array.isArray(designRes.columnRows) && designRes.columnRows.length) {
                cHtml = '<p class="meta-line"><strong>Code Basis:</strong> ' + esc(designRes.meta.codeLabel) + ' · <strong>Columns:</strong> ' + designRes.columnRows.length + ' (' + designRes.kpis.columnStacks + ' vertical stacks)</p>' +
                    '<table class="compact"><thead><tr><th>Mark</th><th>Member</th><th>Elev. (m)</th><th>Shape</th><th>Size (mm)</th><th>Gov. Ast (mm²)</th><th>Main Bars</th><th>% Steel</th><th>Ties</th><th>Cross-Ties</th><th>IR</th><th>Status</th></tr></thead><tbody>' +
                    designRes.columnRows.map(function (c) {
                        var cls = c.statusClass === 'err' ? ' class="row-err"' : (c.statusClass === 'warn' ? ' class="row-warn"' : (c.isOverride ? ' class="row-ov"' : ''));
                        return '<tr' + cls + '><td><b>' + esc(c.columnMark) + '</b></td><td>' + esc(c.memberId) + '</td><td>' + esc(c.levelName) + '</td><td>' + esc(c.shape) + '</td><td>' + esc(c.sectionLabel) + '</td>' +
                            '<td class="num">' + esc(c.governingAst !== null ? c.governingAst : '—') + '</td><td>' + esc(c.selectedBars) + '</td><td class="num">' + esc(c.steelPct !== null ? c.steelPct + '%' : '—') + '</td>' +
                            '<td>' + esc(c.tieLabel) + '</td><td>' + esc(c.crossTieNote) + '</td><td class="num">' + esc(c.ir !== null ? c.ir : '—') + '</td><td>' + esc(c.status) + '</td></tr>';
                    }).join('') + '</tbody></table>';
            } else {
                cHtml = '<p class="muted">No STAAD.Pro design output (<code>.ANL</code>) loaded yet. Upload your <code>.ANL</code> file in <strong>Tab 8. Design Summary &amp; BOQ</strong> and regenerate this document to populate Column Design Summary.</p>';
            }
            contentParts.push('<section class="doc-section"><h2>' + sC + '. Column Design Summary</h2>' + cHtml + '</section>');
        }

        if (sec.boq && designRes && Array.isArray(designRes.boq) && designRes.boq.length) {
            var sQ = nextSec('Preliminary BOQ Summary');
            var qHtml = '<div class="kpi-row">' +
                '<div class="kpi"><b>' + designRes.kpis.totalConcreteM3 + ' m³</b>Gross Concrete</div>' +
                '<div class="kpi"><b>' + designRes.kpis.totalSteelMT + ' MT</b>Est. Rebar</div>' +
                '<div class="kpi"><b>' + designRes.kpis.steelKgPerM3 + ' kg/m³</b>Steel Intensity</div></div>' +
                '<table><thead><tr><th>Category</th><th>Item Description</th><th>Unit</th><th>Quantity</th><th>Weight (MT)</th><th>Basis</th></tr></thead><tbody>' +
                designRes.boq.map(function (q) {
                    var bold = q.category === 'Summary' || String(q.item).indexOf('Total ') === 0;
                    return '<tr' + (bold ? ' style="background:#eff6ff;font-weight:700;"' : '') + '><td>' + esc(q.category) + '</td><td>' + esc(q.item) + '</td><td>' + esc(q.unit) + '</td><td class="num">' + esc(q.quantity) + '</td><td class="num">' + esc(q.mt !== undefined ? q.mt : '—') + '</td><td>' + esc(q.basis) + '</td></tr>';
                }).join('') + '</tbody></table>';
            contentParts.push('<section class="doc-section"><h2>' + sQ + '. Preliminary BOQ Summary</h2>' + qHtml + '</section>');
        }

        if (sec.toc && tocItems.length) {
            // Page 2: Document Revision History (dedicated page)
            bodyParts.push(
                '<section class="doc-section rev-page">' +
                '<h2>Document Revision History</h2>' +
                '<table><thead><tr><th>Rev</th><th>Date</th><th>Description</th><th>Prepared By</th><th>Checked By</th></tr></thead>' +
                '<tbody><tr><td>' + esc(rev) + '</td><td>' + esc(docDate) + '</td><td>Issued for Review / Structural Design Summary</td><td>' + esc(preparedBy) + '</td><td>' + esc(checkedBy) + '</td></tr></tbody></table>' +
                '</section>'
            );
            // Page 3: Table of Contents (dedicated page)
            bodyParts.push(
                '<section class="doc-section toc-page">' +
                '<h2>Table of Contents</h2>' +
                '<table class="toc-table"><tbody>' +
                tocItems.map(function (it) { return '<tr><td style="width:45px;font-weight:700;">' + it.num + '.</td><td>' + esc(it.title) + '</td></tr>'; }).join('') +
                '</tbody></table>' +
                '</section>'
            );
        }

        bodyParts = bodyParts.concat(contentParts);

        return '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
            '<title>' + esc(docNo + ' - ' + projectName + ' - Design Document') + '</title>' +
            '<style>' +
            '@page{size:A4;margin:14mm 12mm 16mm 12mm;}' +
            '*{box-sizing:border-box;}' +
            'body{font-family:"Times New Roman",Georgia,serif;font-size:10.5pt;line-height:1.4;color:#0f172a;margin:0;background:#e2e8f0;}' +
            '.page-wrap{max-width:210mm;margin:0 auto;background:#ffffff;padding:12mm;box-shadow:0 4px 20px rgba(15,23,42,.12);}' +
            '.print-bar{position:sticky;top:0;z-index:20;background:#1e3a8a;color:#fff;padding:8px 16px;display:flex;justify-content:space-between;align-items:center;font-family:"Segoe UI",Arial,sans-serif;font-size:12px;}' +
            '.print-bar button{background:#fff;color:#1e3a8a;border:0;border-radius:4px;padding:5px 12px;font-weight:700;cursor:pointer;}' +
            '.cover-page{min-height:258mm;display:flex;flex-direction:column;justify-content:space-between;border:2px solid #1e3a8a;padding:16px;page-break-after:always;}' +
            '.cover-band{display:flex;justify-content:space-between;align-items:center;border-bottom:3px solid #1e3a8a;padding-bottom:10px;}' +
            '.cover-brand{font-family:"Segoe UI",Arial,sans-serif;font-size:20pt;font-weight:800;color:#1e3a8a;letter-spacing:1px;}' +
            '.cover-tag{font-family:"Segoe UI",Arial,sans-serif;font-size:9pt;font-weight:700;color:#475569;letter-spacing:1.5px;border:1px solid #94a3b8;padding:4px 10px;border-radius:4px;}' +
            '.cover-main{text-align:center;padding:34px 12px;}' +
            '.cover-doc-type{font-family:"Segoe UI",Arial,sans-serif;font-size:12pt;font-weight:600;color:#475569;text-transform:uppercase;letter-spacing:1.2px;margin-bottom:12px;}' +
            '.cover-project{font-size:24pt;font-weight:700;color:#0f172a;margin:0 0 8px;}' +
            '.cover-building{font-size:15pt;color:#1e40af;font-weight:700;margin-bottom:14px;}' +
            '.cover-codes{font-family:"Segoe UI",Arial,sans-serif;font-size:9.5pt;color:#475569;border-top:1px solid #cbd5e1;display:inline-block;padding-top:8px;}' +
            '.cover-bldg-table,.cover-meta-table{width:100%;border-collapse:collapse;margin-top:14px;font-size:9.5pt;}' +
            '.cover-bldg-table th,.cover-bldg-table td,.cover-meta-table th,.cover-meta-table td{border:1px solid #94a3b8;padding:6px 8px;text-align:left;}' +
            '.cover-bldg-table thead th{background:#1e3a8a;color:#fff;font-family:"Segoe UI",Arial,sans-serif;text-transform:uppercase;font-size:9pt;letter-spacing:0.6px;}' +
            '.cover-bldg-table tbody th,.cover-meta-table th{background:#f1f5f9;width:24%;font-family:"Segoe UI",Arial,sans-serif;font-size:8.5pt;color:#334155;}' +
            '.cover-footer{font-family:"Segoe UI",Arial,sans-serif;font-size:8pt;color:#64748b;text-align:center;border-top:1px solid #cbd5e1;padding-top:8px;margin-top:12px;}' +
            '.doc-section{page-break-after:always;padding-top:4px;}' +
            '.doc-section:last-child{page-break-after:auto;}' +
            'h2{font-family:"Segoe UI",Arial,sans-serif;font-size:13.5pt;color:#1e3a8a;border-bottom:2px solid #1e3a8a;padding-bottom:4px;margin:0 0 10px;}' +
            'h3{font-family:"Segoe UI",Arial,sans-serif;font-size:10.5pt;color:#0f172a;margin:14px 0 5px;}' +
            'table{width:100%;border-collapse:collapse;margin-bottom:10px;font-size:9pt;}' +
            'table.compact{font-size:7.6pt;}' +
            'th,td{border:1px solid #cbd5e1;padding:4px 5px;vertical-align:top;text-align:left;}' +
            'th{background:#f1f5f9;font-family:"Segoe UI",Arial,sans-serif;font-weight:700;color:#1e293b;}' +
            'td.num{text-align:right;font-variant-numeric:tabular-nums;}' +
            'table.kv-grid th{width:23%;background:#f8fafc;}' +
            'tr.row-err td{background:#fef2f2;}tr.row-warn td{background:#fffbeb;}tr.row-ov td{background:#eff6ff;}' +
            '.kpi-row{display:flex;gap:8px;flex-wrap:wrap;margin:10px 0;}' +
            '.kpi{flex:1 1 90px;border:1px solid #cbd5e1;border-radius:5px;padding:6px 8px;background:#f8fafc;text-align:center;font-family:"Segoe UI",Arial,sans-serif;font-size:8pt;color:#475569;}' +
            '.kpi b{display:block;font-size:12pt;color:#1e3a8a;}' +
            '.fig-box{text-align:center;margin:8px 0 12px;}' +
            '.fig-cap{font-family:"Segoe UI",Arial,sans-serif;font-size:8.5pt;color:#475569;margin-top:4px;font-style:italic;}' +
            '.meta-line{font-family:"Segoe UI",Arial,sans-serif;font-size:8.5pt;color:#334155;margin:0 0 6px;}' +
            '.muted{color:#64748b;font-style:italic;}' +
            '.toc-table td{border:none;border-bottom:1px dotted #94a3b8;padding:6px 4px;font-size:10.5pt;}' +
            '@media print{body{background:#fff;}.print-bar{display:none!important;}.page-wrap{max-width:none;padding:0;box-shadow:none;}.cover-page{min-height:262mm;}}' +
            '</style></head><body>' +
            '<div class="print-bar"><span>' + esc(docNo) + ' (' + esc(rev) + ') — ' + esc(projectName) + '</span><button onclick="window.print()">Print / Save as PDF</button></div>' +
            '<div class="page-wrap">' + bodyParts.join('\n') + '</div></body></html>';
    };

    global.DesignDocGenerator = DesignDocGenerator;
})(typeof window !== 'undefined' ? window : globalThis);
