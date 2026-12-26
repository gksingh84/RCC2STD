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

        function pushExtraItems(rows, list, defaultScope) {
            (Array.isArray(list) ? list : []).forEach(function (it) {
                if (!it) return;
                var val = (it.valueKn !== undefined && it.valueKn !== null) ? it.valueKn : (it.value !== undefined ? it.value : it.val);
                if (val === undefined || val === null || val === '') return;
                var unit = it.unit || ((it.kind === 'FLOOR' || it.kind === 'ONEWAY' || it.kind === 'PR') ? 'kN/m²' : ((it.kind === 'JOINT' || it.kind === 'CON') ? 'kN' : 'kN/m'));
                rows.push('<tr><td>' + esc(it.level || it.target || defaultScope) + '</td><td>' + esc(it.label || it.kind || 'Applied Load') + '</td><td>' + esc((it.kind || 'Manual') + (it.dir ? (' · ' + it.dir) : '')) + '</td><td class="num">' + fmt(Math.abs(Number(val)), 3) + ' ' + esc(unit) + '</td></tr>');
            });
        }

        // 3.1 Dead Load (IS 875 Part 1)
        html += '<h3>3.1 Dead Load Calculations (IS 875 Part 1)</h3>';
        var deadCalc = null;
        if (typeof global.LoadingGenerator !== 'undefined' && global.LoadingGenerator.computeDeadLoads && ld.dead && ld.dead.calc) {
            try { deadCalc = global.LoadingGenerator.computeDeadLoads(ld.dead.calc); } catch (e) { deadCalc = null; }
        }
        var dlRows = [];
        if (deadCalc) {
            var fl = deadCalc.floor || {};
            if (Number(fl.selfWt) > 0) dlRows.push('<tr><td>Floor Slab</td><td>Slab Self-Weight</td><td>' + esc(fl.selfWtFormula || 't × γRCC') + '</td><td class="num">' + fmt(fl.selfWt, 3) + ' kN/m²</td></tr>');
            if (Number(fl.finish) > 0) dlRows.push('<tr><td>Floor Slab</td><td>Floor Finish</td><td>' + esc(fl.finishFormula || 't × γFF') + '</td><td class="num">' + fmt(fl.finish, 3) + ' kN/m²</td></tr>');
            (fl.extras || []).forEach(function (er) {
                if (Number(er.loadKnM2) > 0) dlRows.push('<tr><td>Floor Slab</td><td>' + esc(er.label || 'Extra Floor DL') + '</td><td>' + esc(er.mode || 'direct') + '</td><td class="num">' + fmt(er.loadKnM2, 3) + ' kN/m²</td></tr>');
            });
            if (Number(fl.superimposed) > 0) dlRows.push('<tr style="font-weight:700;background:#f8fafc;"><td>Floor Slab</td><td>Total Superimposed Floor DL (excl. self-wt)</td><td>Finish + Extras</td><td class="num">' + fmt(fl.superimposed, 3) + ' kN/m²</td></tr>');
            if (Number(fl.total) > 0) dlRows.push('<tr style="font-weight:700;background:#eff6ff;"><td>Floor Slab</td><td>Total Floor Slab Dead Load</td><td>Self-wt + Superimposed</td><td class="num">' + fmt(fl.total, 3) + ' kN/m²</td></tr>');

            var rf = deadCalc.roof || {};
            if (Number(rf.selfWt) > 0) dlRows.push('<tr><td>Roof Slab</td><td>Roof Slab Self-Weight</td><td>t × γRCC</td><td class="num">' + fmt(rf.selfWt, 3) + ' kN/m²</td></tr>');
            if (Number(rf.screed) > 0) dlRows.push('<tr><td>Roof Slab</td><td>Screed / P.C.C.</td><td>t × γScreed</td><td class="num">' + fmt(rf.screed, 3) + ' kN/m²</td></tr>');
            if (Number(rf.wearingCourse) > 0) dlRows.push('<tr><td>Roof Slab</td><td>Wearing Course</td><td>t × γScreed</td><td class="num">' + fmt(rf.wearingCourse, 3) + ' kN/m²</td></tr>');
            if (Number(rf.tiles) > 0) dlRows.push('<tr><td>Roof Slab</td><td>Chequered Tiles</td><td>t × γTile</td><td class="num">' + fmt(rf.tiles, 3) + ' kN/m²</td></tr>');
            if (Number(rf.waterproofing) > 0) dlRows.push('<tr><td>Roof Slab</td><td>Waterproofing Load</td><td>Direct input</td><td class="num">' + fmt(rf.waterproofing, 3) + ' kN/m²</td></tr>');
            (rf.extras || []).forEach(function (er) {
                if (Number(er.loadKnM2) > 0) dlRows.push('<tr><td>Roof Slab</td><td>' + esc(er.label || 'Extra Roof DL') + '</td><td>' + esc(er.mode || 'direct') + '</td><td class="num">' + fmt(er.loadKnM2, 3) + ' kN/m²</td></tr>');
            });
            if (Number(rf.superimposed) > 0) dlRows.push('<tr style="font-weight:700;background:#f8fafc;"><td>Roof Slab</td><td>Total Superimposed Roof DL (excl. self-wt)</td><td>Treatment + Extras</td><td class="num">' + fmt(rf.superimposed, 3) + ' kN/m²</td></tr>');
            if (Number(rf.total) > 0) dlRows.push('<tr style="font-weight:700;background:#eff6ff;"><td>Roof Slab</td><td>Total Roof Slab Dead Load</td><td>Self-wt + Superimposed</td><td class="num">' + fmt(rf.total, 3) + ' kN/m²</td></tr>');

            var bw = deadCalc.brickWall || {};
            if (Number(bw.intensity) > 0) dlRows.push('<tr><td>Walls</td><td>Brickwork + Plaster Intensity</td><td>' + esc(bw.formula || 't×γb + plaster') + '</td><td class="num">' + fmt(bw.intensity, 3) + ' kN/m²</td></tr>');
            if (bw.udl !== null && Number(bw.udl) > 0) dlRows.push('<tr style="font-weight:700;background:#f8fafc;"><td>Walls</td><td>Brickwork Wall UDL on Beam</td><td>Intensity × Clear H × (1 − Opening%)</td><td class="num">' + fmt(bw.udl, 3) + ' kN/m</td></tr>');

            var pp = deadCalc.parapet || {};
            if (Number(pp.udl) > 0) dlRows.push('<tr><td>Roof Parapet</td><td>Parapet Wall UDL (' + esc(pp.materialLabel || '') + ')</td><td>' + esc(pp.udlFormula || 'γ × t × h') + '</td><td class="num">' + fmt(pp.udl, 3) + ' kN/m</td></tr>');
            if (Number(pp.moment) > 0) dlRows.push('<tr><td>Roof Parapet</td><td>Parapet Eccentric Moment</td><td>' + esc(pp.momentFormula || 'UDL × proj') + '</td><td class="num">' + fmt(pp.moment, 3) + ' kN·m/m</td></tr>');
        }
        if (ld.dead) pushExtraItems(dlRows, ld.dead.items, 'Applied DL');
        if (!dlRows.length) {
            dlRows.push('<tr><td colspan="4" class="muted">Self-weight applied in STAAD.Pro (SELFWEIGHT Y -1). Configure brickwork/finish values in Tab 4 Loadings for itemized table.</td></tr>');
        }
        html += '<table><thead><tr><th>Level / Scope</th><th>Load Item</th><th>Basis / Formula</th><th>Value</th></tr></thead><tbody>' + dlRows.join('') + '</tbody></table>';

        // 3.2 Live Load (IS 875 Part 2)
        html += '<h3>3.2 Live (Imposed) Load Calculations (IS 875 Part 2)</h3>';
        var liveCalc = null;
        if (typeof global.LoadingGenerator !== 'undefined' && global.LoadingGenerator.computeLiveLoads && ld.live && ld.live.calc) {
            try { liveCalc = global.LoadingGenerator.computeLiveLoads(ld.live.calc); } catch (e) { liveCalc = null; }
        }
        var llRows = [];
        if (liveCalc) {
            var lblF = (ld.live && ld.live.calc && ld.live.calc.floorLabels) || {};
            var lblR = (ld.live && ld.live.calc && ld.live.calc.roofLabels) || {};
            if (Number(liveCalc.floorLoad) > 0) llRows.push('<tr><td>Floor Slab</td><td>' + esc(lblF.floorLoad || 'Floor Live Load') + '</td><td>IS 875 Part 2</td><td class="num">' + fmt(liveCalc.floorLoad, 3) + ' kN/m²</td></tr>');
            if (Number(liveCalc.ahuLoad) > 0) llRows.push('<tr><td>A.H.U. Area</td><td>' + esc(lblF.ahuLoad || 'A.H.U. Live Load') + '</td><td>IS 875 Part 2</td><td class="num">' + fmt(liveCalc.ahuLoad, 3) + ' kN/m²</td></tr>');
            if (Number(liveCalc.machineRoomLoad) > 0) llRows.push('<tr><td>Machine Room</td><td>' + esc(lblF.machineRoomLoad || 'Machine Room Live Load') + '</td><td>IS 875 Part 2</td><td class="num">' + fmt(liveCalc.machineRoomLoad, 3) + ' kN/m²</td></tr>');
            if (Number(liveCalc.toiletLoad) > 0) llRows.push('<tr><td>Toilet Area</td><td>' + esc(lblF.toiletLoad || 'Toilet Live Load') + '</td><td>IS 875 Part 2</td><td class="num">' + fmt(liveCalc.toiletLoad, 3) + ' kN/m²</td></tr>');
            (liveCalc.floorExtras || []).forEach(function (er) {
                if (Number(er.loadKnM2 || er.value) > 0) llRows.push('<tr><td>Floor Slab</td><td>' + esc(er.label || 'Extra Floor LL') + '</td><td>Additional</td><td class="num">' + fmt(er.loadKnM2 !== undefined ? er.loadKnM2 : er.value, 3) + ' kN/m²</td></tr>');
            });
            if (Number(liveCalc.floorTotal) > 0) llRows.push('<tr style="font-weight:700;background:#eff6ff;"><td>Floor Slab</td><td>Total General Floor Live Load</td><td>Base + Extras</td><td class="num">' + fmt(liveCalc.floorTotal, 3) + ' kN/m²</td></tr>');
            if (Number(liveCalc.roofLoad) > 0) llRows.push('<tr><td>Roof Slab</td><td>' + esc(lblR.roofLoad || 'Roof Live Load') + '</td><td>IS 875 Part 2</td><td class="num">' + fmt(liveCalc.roofLoad, 3) + ' kN/m²</td></tr>');
            (liveCalc.roofExtras || []).forEach(function (er) {
                if (Number(er.loadKnM2 || er.value) > 0) llRows.push('<tr><td>Roof Slab</td><td>' + esc(er.label || 'Extra Roof LL') + '</td><td>Additional</td><td class="num">' + fmt(er.loadKnM2 !== undefined ? er.loadKnM2 : er.value, 3) + ' kN/m²</td></tr>');
            });
            if (Number(liveCalc.roofTotal) > 0 && Number(liveCalc.roofExtraSum) > 0) llRows.push('<tr style="font-weight:700;background:#eff6ff;"><td>Roof Slab</td><td>Total Roof Live Load</td><td>Base + Extras</td><td class="num">' + fmt(liveCalc.roofTotal, 3) + ' kN/m²</td></tr>');
        }
        if (ld.live) pushExtraItems(llRows, ld.live.items, 'Applied LL');
        if (!llRows.length) {
            llRows.push('<tr><td colspan="4" class="muted">No live load entries configured yet in Tab 4 Loadings.</td></tr>');
        }
        html += '<table><thead><tr><th>Level / Scope</th><th>Load Item</th><th>Basis / Notes</th><th>Value</th></tr></thead><tbody>' + llRows.join('') + '</tbody></table>';

        // 3.3 Wind Load (IS 875 Part 3: 2015)
        html += '<h3>3.3 Wind Load Calculations (IS 875 Part 3: 2015)</h3>';
        var wc = (ld.wind && ld.wind.calc) ? ld.wind.calc : (ld.wind || {});
        var wEnabled = Boolean(wc.enabled || (ld.wind && ld.wind.enabled));
        var wRes = null;
        if (typeof global.WindLoadGenerator !== 'undefined' && global.WindLoadGenerator.compute && wEnabled) {
            try { wRes = global.WindLoadGenerator.compute(project, model); } catch (e) { wRes = null; }
        }
        var wItemsRows = [];
        if (ld.wind) pushExtraItems(wItemsRows, ld.wind.items, 'Applied WL');
        if (wEnabled) {
            var cpiVal = (wRes && wRes.cpiMag !== undefined) ? wRes.cpiMag : (wc.cpiAbs !== undefined ? wc.cpiAbs : 0.2);
            html += '<table class="kv-grid"><tbody>' +
                '<tr><th>Basic Wind Speed (Vb)</th><td>' + fmt(wc.vb, 1) + ' m/s</td><th>Terrain Category</th><td>Category ' + esc(wc.terrainCat || '—') + '</td></tr>' +
                '<tr><th>Risk Coeff. (k1)</th><td>' + fmt(wc.k1, 2) + '</td><th>Topography (k3) / Imp. (k4)</th><td>' + fmt(wc.k3, 2) + ' / ' + fmt(wc.k4, 2) + '</td></tr>' +
                '<tr><th>Factors (Kd / Ka / Kc)</th><td>' + fmt(wc.kd || 0.9, 2) + ' / ' + fmt(wc.ka || 0.8, 2) + ' / ' + fmt(wc.kc || 0.9, 2) + '</td><th>Enclosure / Cpi</th><td>' + esc(wc.enclosure || '—') + ' (±' + fmt(cpiVal, 2) + ')</td></tr>' +
                '</tbody></table>';
            var prof = (wRes && (wRes.profile || wRes.pressureProfile)) || [];
            if (Array.isArray(prof) && prof.length) {
                html += '<table><thead><tr><th>Height above GL (m)</th><th>k2</th><th>Design Speed Vz (m/s)</th><th>pz (kN/m²)</th><th>pd (kN/m²)</th></tr></thead><tbody>' +
                    prof.map(function (r) {
                        var h = r.heightM !== undefined ? r.heightM : (r.zAboveGL !== undefined ? r.zAboveGL : r.height);
                        var pz = r.pzKn !== undefined ? r.pzKn : (r.pzKnM2 !== undefined ? r.pzKnM2 : (r.pz / 1000));
                        var pd = r.pdKn !== undefined ? r.pdKn : pz;
                        return '<tr><td class="num">' + fmt(h, 2) + '</td><td class="num">' + fmt(r.k2, 3) + '</td><td class="num">' + fmt(r.vz, 2) + '</td><td class="num">' + fmt(pz, 3) + '</td><td class="num">' + fmt(pd, 3) + '</td></tr>';
                    }).join('') + '</tbody></table>';
            }
        } else if (!wItemsRows.length) {
            html += '<p class="muted">Wind load generation is currently disabled in Tab 4 Loadings.</p>';
        }
        if (wItemsRows.length) {
            html += '<table><thead><tr><th>Scope</th><th>Wind Load Item</th><th>Type / Dir</th><th>Value</th></tr></thead><tbody>' + wItemsRows.join('') + '</tbody></table>';
        }

        // 3.4 Seismic Load (IS 1893 Part 1: 2016)
        html += '<h3>3.4 Seismic Load Parameters (IS 1893 Part 1: 2016)</h3>';
        var sc = (ld.seismic && ld.seismic.calc) ? ld.seismic.calc : (ld.seismic || {});
        var sEnabled = Boolean(sc.enabled || (ld.seismic && ld.seismic.enabled));
        if (sEnabled) {
            var sf = null;
            if (typeof global.SeismicLoadGenerator !== 'undefined' && global.SeismicLoadGenerator.computeFactors) {
                try { sf = global.SeismicLoadGenerator.computeFactors(sc); } catch (e) { sf = null; }
            }
            var dampVal = Number(sc.damping);
            var dampPct = isFinite(dampVal) ? (dampVal <= 1 ? dampVal * 100 : dampVal) : 5;
            html += '<table class="kv-grid"><tbody>' +
                '<tr><th>Seismic Zone (Z)</th><td>Zone ' + esc(sc.zone || '—') + (sf && sf.Z !== undefined ? (' (Z = ' + fmt(sf.Z, 2) + ')') : '') + '</td><th>Importance Factor (I)</th><td>' + fmt(sc.importanceFactor || sc.I, 2) + '</td></tr>' +
                '<tr><th>Response Reduction (R)</th><td>' + fmt(sc.responseReduction || sc.R, 1) + '</td><th>Soil Type</th><td>' + esc(sc.soilType || 'Medium (II)') + '</td></tr>' +
                '<tr><th>Damping Ratio</th><td>' + fmt(dampPct, 1) + '%</td><th>Method</th><td>' + esc(sc.combMethod || 'CQC / RSM') + '</td></tr>' +
                '</tbody></table>';
        } else {
            html += '<p class="muted">Seismic load generation is currently disabled in Tab 4 Loadings.</p>';
        }

        // 3.5 Equipment / Crane / Other Loads (if any)
        var eqRows = [];
        if (ld.equipment) pushExtraItems(eqRows, ld.equipment.items, 'Equipment');
        if (ld.crane) pushExtraItems(eqRows, ld.crane.items, 'Crane');
        if (ld.other) pushExtraItems(eqRows, ld.other.items, 'Other');
        if (eqRows.length) {
            html += '<h3>3.5 Equipment, Crane &amp; Special Loads</h3><table><thead><tr><th>Scope</th><th>Load Item</th><th>Type / Dir</th><th>Value</th></tr></thead><tbody>' + eqRows.join('') + '</tbody></table>';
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
            if (/^\*.*(serviceability|serviciability)/i.test(line)) { curType = 'Serviceability'; continue; }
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
                var wCfgFb = (project && project.loadings && project.loadings.wind && project.loadings.wind.calc) || (project && project.loadings && project.loadings.wind) || {};
                var sCfgFb = (project && project.loadings && project.loadings.seismic && project.loadings.seismic.calc) || (project && project.loadings && project.loadings.seismic) || {};
                var wEnabled = Boolean(wCfgFb.enabled);
                var sEnabled = Boolean(sCfgFb.enabled);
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
        var strength = combs.filter(function (c) { return c.kind !== 'Serviceability'; });
        var service = combs.filter(function (c) { return c.kind === 'Serviceability'; });
        function makeTable(list) {
            return '<table class="compact"><thead><tr><th>Comb #</th><th>Type</th><th>Title</th><th>Load Factors</th></tr></thead><tbody>' +
                list.map(function (c) {
                    return '<tr><td class="num">' + esc(c.num) + '</td><td>' + esc(c.kind) + '</td><td>' + esc(c.title) + '</td><td>' + esc(c.expr) + '</td></tr>';
                }).join('') + '</tbody></table>';
        }
        var out = '<p class="meta-line"><strong>Total Load Combinations:</strong> ' + combs.length + ' (' + strength.length + ' Strength · ' + service.length + ' Serviceability)</p>';
        if (strength.length) out += '<h3>Strength Load Combinations (' + strength.length + ')</h3>' + makeTable(strength);
        if (service.length) out += '<h3>Serviceability Load Combinations (' + service.length + ')</h3>' + makeTable(service);
        return out;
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
                bHtml = '<table class="compact"><thead><tr><th>Mark</th><th>Members</th><th>Level</th><th>Size (mm)</th><th>Top Cont.</th><th>Top Extra (S / E)</th><th>Bot Cont.</th><th>Bot Extra (Mid)</th><th>Stirrups</th></tr></thead><tbody>' +
                    designRes.beamRows.map(function (b) {
                        var cls = b.statusClass === 'err' ? ' class="row-err"' : (b.statusClass === 'warn' ? ' class="row-warn"' : (b.isOverride ? ' class="row-ov"' : ''));
                        return '<tr' + cls + '><td><b>' + esc(b.beamMark) + '</b></td><td>' + esc(b.memberIds) + '</td><td>' + esc(b.levelName) + '</td><td>' + esc(b.sectionLabel) + '</td>' +
                            '<td>' + esc(b.commonTopBars) + '</td><td>' + esc(b.topStartExtra) + ' / ' + esc(b.topEndExtra) + '</td>' +
                            '<td>' + esc(b.commonBottomBars) + '</td><td>' + esc(b.botMidExtra) + '</td><td>' + esc(b.stirrupLabel) + '</td></tr>';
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
                cHtml = '<table class="compact"><thead><tr><th>Mark</th><th>Member</th><th>Elev. (m)</th><th>Shape</th><th>Size (mm)</th><th>Gov. Ast (mm²)</th><th>Main Bars</th><th>% Steel</th><th>Ties</th><th>Cross-Ties</th></tr></thead><tbody>' +
                    designRes.columnRows.map(function (c) {
                        var cls = c.statusClass === 'err' ? ' class="row-err"' : (c.statusClass === 'warn' ? ' class="row-warn"' : (c.isOverride ? ' class="row-ov"' : ''));
                        return '<tr' + cls + '><td><b>' + esc(c.columnMark) + '</b></td><td>' + esc(c.memberId) + '</td><td>' + esc(c.levelName) + '</td><td>' + esc(c.shape) + '</td><td>' + esc(c.sectionLabel) + '</td>' +
                            '<td class="num">' + esc(c.governingAst !== null ? c.governingAst : '—') + '</td><td>' + esc(c.selectedBars) + '</td><td class="num">' + esc(c.steelPct !== null ? c.steelPct + '%' : '—') + '</td>' +
                            '<td>' + esc(c.tieLabel) + '</td><td>' + esc(c.crossTieNote) + '</td></tr>';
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

    // -------------------------------------------------------------------------
    // REAL BINARY .DOCX (OOXML) GENERATOR — Uses existing TemplateIO.buildZipBytes()
    // Converts any live (including user-edited!) document DOM directly into valid Word .docx!
    // -------------------------------------------------------------------------
    function xmlEsc(s) {
        return String(s === null || s === undefined ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function base64ToUint8(b64) {
        var bin = typeof atob === 'function' ? atob(b64) : Buffer.from(b64, 'base64').toString('binary');
        var u8 = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
        return u8;
    }

    function wRun(text, opts) {
        var o = opts || {};
        var clean = String(text || '');
        if (!clean) return '';
        var rPr = '<w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/>' +
            (o.bold ? '<w:b/>' : '') +
            (o.italic ? '<w:i/>' : '') +
            (o.underline ? '<w:u w:val="single"/>' : '') +
            (o.color ? ('<w:color w:val="' + o.color + '"/>') : '') +
            '<w:sz w:val="' + (o.sz || 20) + '"/><w:szCs w:val="' + (o.sz || 20) + '"/></w:rPr>';
        return '<w:r>' + rPr + '<w:t xml:space="preserve">' + xmlEsc(clean) + '</w:t></w:r>';
    }

    function wPara(runsXml, opts) {
        var o = opts || {};
        var jc = o.align === 'center' ? 'center' : (o.align === 'right' ? 'right' : 'left');
        var pPr = '<w:pPr>' +
            (o.pageBreakBefore ? '<w:pageBreakBefore/>' : '') +
            '<w:spacing w:before="' + (o.before !== undefined ? o.before : 60) + '" w:after="' + (o.after !== undefined ? o.after : 60) + '"/>' +
            '<w:jc w:val="' + jc + '"/>' +
            (o.borderBottom ? '<w:pBdr><w:bottom w:val="single" w:sz="12" w:space="3" w:color="1E3A8A"/></w:pBdr>' : '') +
            '</w:pPr>';
        return '<w:p>' + pPr + (runsXml || wRun('', o)) + '</w:p>';
    }

    function extractRunsFromNode(node, state) {
        var st = Object.assign({ bold: false, italic: false, underline: false, color: '', sz: 20 }, state || {});
        if (!node) return '';
        if (node.nodeType === 3) {
            var txt = node.nodeValue || '';
            return txt ? wRun(txt, st) : '';
        }
        if (node.nodeType !== 1) return '';
        var tag = node.tagName.toUpperCase();
        if (tag === 'BR') return '<w:r><w:br/></w:r>';
        if (tag === 'B' || tag === 'STRONG' || tag === 'TH') st.bold = true;
        if (tag === 'I' || tag === 'EM') st.italic = true;
        if (tag === 'U') st.underline = true;
        var out = '';
        for (var i = 0; i < node.childNodes.length; i++) {
            out += extractRunsFromNode(node.childNodes[i], st);
        }
        return out;
    }

    function domTableToWord(tbl) {
        var rows = tbl.querySelectorAll('tr');
        if (!rows.length) return '';
        var maxCols = 0;
        for (var r = 0; r < rows.length; r++) {
            var cnt = 0;
            rows[r].querySelectorAll(':scope > th, :scope > td').forEach(function (c) { cnt += parseInt(c.getAttribute('colspan') || '1', 10) || 1; });
            if (cnt > maxCols) maxCols = cnt;
        }
        if (maxCols < 1) return '';
        var usableW = 10466; // A4 width 11906 - 2*720 margins (twips)
        var colW = Math.floor(usableW / maxCols);
        var tblGrid = '<w:tblGrid>' + Array(maxCols + 1).join('<w:gridCol w:w="' + colW + '"/>') + '</w:tblGrid>';
        var tblPr = '<w:tblPr><w:tblW w:w="' + usableW + '" w:type="dxa"/>' +
            '<w:tblBorders>' +
            '<w:top w:val="single" w:sz="4" w:space="0" w:color="94A3B8"/>' +
            '<w:left w:val="single" w:sz="4" w:space="0" w:color="94A3B8"/>' +
            '<w:bottom w:val="single" w:sz="4" w:space="0" w:color="94A3B8"/>' +
            '<w:right w:val="single" w:sz="4" w:space="0" w:color="94A3B8"/>' +
            '<w:insideH w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>' +
            '<w:insideV w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>' +
            '</w:tblBorders>' +
            '<w:tblCellMar><w:top w:w="50" w:type="dxa"/><w:left w:w="80" w:type="dxa"/><w:bottom w:w="50" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar>' +
            '</w:tblPr>';

        var trXml = '';
        for (var ri = 0; ri < rows.length; ri++) {
            var tr = rows[ri];
            var isHdrRow = tr.parentNode && tr.parentNode.tagName.toUpperCase() === 'THEAD';
            var cells = tr.querySelectorAll(':scope > th, :scope > td');
            var tcXml = '';
            cells.forEach(function (cell) {
                var span = parseInt(cell.getAttribute('colspan') || '1', 10) || 1;
                var isTh = cell.tagName.toUpperCase() === 'TH';
                var fill = (isHdrRow && tbl.classList.contains('cover-bldg-table')) ? '1E3A8A' : (isTh ? 'F1F5F9' : '');
                var color = (isHdrRow && tbl.classList.contains('cover-bldg-table')) ? 'FFFFFF' : '0F172A';
                var align = cell.classList.contains('num') ? 'right' : 'left';
                var sz = tbl.classList.contains('compact') ? 15 : 18;
                var tcPr = '<w:tcPr><w:tcW w:w="' + (colW * span) + '" w:type="dxa"/>' +
                    (span > 1 ? ('<w:gridSpan w:val="' + span + '"/>') : '') +
                    (fill ? ('<w:shd w:val="clear" w:color="auto" w:fill="' + fill + '"/>') : '') +
                    '</w:tcPr>';
                var rXml = extractRunsFromNode(cell, { bold: isTh, color: color, sz: sz });
                tcXml += '<w:tc>' + tcPr + wPara(rXml, { align: align, before: 20, after: 20 }) + '</w:tc>';
            });
            trXml += '<w:tr>' + (isHdrRow ? '<w:trPr><w:tblHeader/></w:trPr>' : '') + tcXml + '</w:tr>';
        }
        return '<w:tbl>' + tblPr + tblGrid + trXml + '</w:tbl>' + wPara('', { before: 40, after: 40 });
    }

    function wDrawingImage(rId) {
        var cx = 5715000, cy = 3200000; // ~6.25 in × 3.5 in
        return '<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="80" w:after="60"/></w:pPr><w:r><w:drawing>' +
            '<wp:inline distT="0" distB="0" distL="0" distR="0" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">' +
            '<wp:extent cx="' + cx + '" cy="' + cy + '"/>' +
            '<wp:docPr id="1" name="3D Structural Model"/>' +
            '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
            '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
            '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
            '<pic:nvPicPr><pic:cNvPr id="0" name="model3d.png"/><pic:cNvPicPr/></pic:nvPicPr>' +
            '<pic:blipFill><a:blip r:embed="' + rId + '" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
            '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + cx + '" cy="' + cy + '"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>' +
            '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
    }

    DesignDocGenerator.buildDocxBytes = function (pageWrapEl, opts) {
        if (typeof global.TemplateIO === 'undefined' || !global.TemplateIO.buildZipBytes) {
            throw new Error('TemplateIO.buildZipBytes is required for offline .docx generation.');
        }
        var o = opts || {};
        var mediaFiles = [];
        var extraRels = [];
        var bodyXml = '';
        var imgIdx = 0;

        function walkContainer(el, firstSection) {
            var kids = el.children || [];
            for (var i = 0; i < kids.length; i++) {
                var c = kids[i];
                var tag = c.tagName.toUpperCase();
                if (tag === 'SECTION') {
                    if (!firstSection && i > 0) bodyXml += '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
                    walkContainer(c, false);
                    firstSection = false;
                } else if (tag === 'TABLE') {
                    bodyXml += domTableToWord(c);
                } else if (tag === 'H1') {
                    bodyXml += wPara(extractRunsFromNode(c, { bold: true, sz: 44, color: '0F172A' }), { align: 'center', before: 240, after: 120 });
                } else if (tag === 'H2') {
                    bodyXml += wPara(extractRunsFromNode(c, { bold: true, sz: 28, color: '1E3A8A' }), { before: 120, after: 120, borderBottom: true });
                } else if (tag === 'H3') {
                    bodyXml += wPara(extractRunsFromNode(c, { bold: true, sz: 22, color: '0F172A' }), { before: 160, after: 60 });
                } else if (tag === 'IMG') {
                    var src = c.getAttribute('src') || '';
                    if (src.indexOf('data:image/png;base64,') === 0) {
                        imgIdx++;
                        var rId = 'rIdImg' + imgIdx;
                        var mName = 'word/media/img' + imgIdx + '.png';
                        mediaFiles.push({ name: mName, data: base64ToUint8(src.slice(22)) });
                        extraRels.push('<Relationship Id="' + rId + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/img' + imgIdx + '.png"/>');
                        bodyXml += wDrawingImage(rId);
                    }
                } else if (tag === 'UL' || tag === 'OL') {
                    c.querySelectorAll(':scope > li').forEach(function (li) {
                        bodyXml += wPara(wRun('• ', { bold: true, sz: 20 }) + extractRunsFromNode(li, { sz: 20 }), { before: 20, after: 20 });
                    });
                } else if (tag === 'SVG') {
                    bodyXml += wPara(wRun('[3D Structural Geometry — Open Tab 5 & click "Capture 3D View" to embed raster 3D image inside .docx]', { italic: true, color: '475569', sz: 18 }), { align: 'center', before: 120, after: 120 });
                } else if (tag === 'DIV' && c.children && c.children.length > 0 && c.querySelector('table,h1,h2,h3,img,svg,p,ul,ol,div')) {
                    walkContainer(c, firstSection);
                } else if (tag === 'P' || tag === 'DIV' || tag === 'LI') {
                    var cls = c.className || '';
                    var isCenter = /cover-doc-type|cover-building|cover-codes|cover-footer|fig-cap/.test(cls);
                    var isBold = /cover-brand|cover-building/.test(cls);
                    var isItalic = /muted|fig-cap/.test(cls);
                    var sz = /cover-brand/.test(cls) ? 36 : (/cover-building/.test(cls) ? 28 : (/cover-doc-type/.test(cls) ? 24 : (/fig-cap|cover-footer/.test(cls) ? 16 : 20)));
                    var col = /cover-brand/.test(cls) ? '1E3A8A' : (/muted|fig-cap|cover-footer/.test(cls) ? '475569' : '0F172A');
                    var runs = extractRunsFromNode(c, { bold: isBold, italic: isItalic, color: col, sz: sz });
                    if (runs) bodyXml += wPara(runs, { align: isCenter ? 'center' : 'left', before: 40, after: 50 });
                }
            }
        }

        if (pageWrapEl && pageWrapEl.querySelectorAll) {
            walkContainer(pageWrapEl, true);
        }

        var sectPr = '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720" w:header="360" w:footer="360" w:gutter="0"/></w:sectPr>';
        var docXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
            '<w:body>' + bodyXml + sectPr + '</w:body></w:document>';

        var contentTypes = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
            '<Default Extension="xml" ContentType="application/xml"/>' +
            (mediaFiles.length ? '<Default Extension="png" ContentType="image/png"/>' : '') +
            '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
            '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
            '</Types>';

        var rootRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
            '</Relationships>';

        var docRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
            '<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
            extraRels.join('') +
            '</Relationships>';

        var stylesXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
            '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr></w:rPrDefault></w:docDefaults>' +
            '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
            '</w:styles>';

        var files = [
            { name: '[Content_Types].xml', data: contentTypes },
            { name: '_rels/.rels', data: rootRels },
            { name: 'word/_rels/document.xml.rels', data: docRels },
            { name: 'word/styles.xml', data: stylesXml },
            { name: 'word/document.xml', data: docXml }
        ].concat(mediaFiles);

        return global.TemplateIO.buildZipBytes(files);
    };

    global.DesignDocGenerator = DesignDocGenerator;
})(typeof window !== 'undefined' ? window : globalThis);
