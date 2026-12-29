/*
 * design_summary_ui.js — UI Controller for Tab 8: Design Summary & BOQ
 * Connects index.html Tab 8 controls to window.DesignSummary with live inline bar overrides,
 * level/status/search filters, pagination, CSV export, and print-ready HTML/PDF reports.
 */
(function (global) {
    'use strict';

    var PAGE_SIZE = 200;
    var _ctx = null;
    var _ui = {
        geomMode: 'active',       // 'active' | 'std'
        extGeom: null,            // parsed external .STD geometry
        anlFiles: [],             // [{ name, parsed }]
        activeSubtab: 'beams',    // 'beams' | 'columns' | 'stations' | 'bbs' | 'boq' | 'footings' | 'slabs' | 'compliance' | 'warnings'
        page: 1,
        finalised: false,
        overrides: { beams: Object.create(null), columns: Object.create(null) },
        lastResult: null,
        footingSettings: null,
        footingOverrides: Object.create(null),
        slabOverrides: Object.create(null),
        footingRes: null,
        slabRes: null,
        complianceRes: null,
        initialized: false
    };

    function $(id) { return document.getElementById(id); }
    function esc(s) {
        if (_ctx && _ctx.escHtml) return _ctx.escHtml(s);
        return String(s === null || s === undefined ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
    function toast(msg, type) {
        if (_ctx && _ctx.showToast) _ctx.showToast(msg, type || 'info');
    }
    function confirmDo(title, detail, fn) {
        if (_ctx && _ctx.confirmClear) _ctx.confirmClear(title, detail, fn);
        else if (global.confirm(title + '\n' + detail)) fn();
    }

    function countOverrides() {
        return Object.keys(_ui.overrides.beams).length + Object.keys(_ui.overrides.columns).length;
    }

    function readSettings() {
        var def = DesignSummary.defaultSettings();
        var beamDias = [];
        document.querySelectorAll('.ds-beam-dia:checked').forEach(function (el) { beamDias.push(parseInt(el.value, 10)); });
        var colDias = [];
        document.querySelectorAll('.ds-col-dia:checked').forEach(function (el) { colDias.push(parseInt(el.value, 10)); });
        var ductile = $('ds-ductile-mode') ? $('ds-ductile-mode').value === '1' : true;
        var bMax = Number($('ds-beam-max-pct') && $('ds-beam-max-pct').value);
        var cMax = Number($('ds-col-max-pct') && $('ds-col-max-pct').value);

        return Object.assign({}, def, {
            ductileMode: ductile,
            coverBeamMm: Number($('ds-cover-beam') && $('ds-cover-beam').value) || 40,
            coverColMm: Number($('ds-cover-col') && $('ds-cover-col').value) || 40,
            aggSizeMm: Number($('ds-agg-size') && $('ds-agg-size').value) || 20,
            autoHook135: Boolean($('ds-auto-hook') && $('ds-auto-hook').checked),
            hookAllowanceMm: Number($('ds-hook-mm') && $('ds-hook-mm').value) || 160,
            lapFactorD: Number($('ds-lap-d') && $('ds-lap-d').value) || 48,
            explicitLapMm: Math.max(0, Number($('ds-lap-mm') && $('ds-lap-mm').value) || 0),
            curtailmentMode: ($('ds-curtailment') && $('ds-curtailment').value) || 'is13920',
            minMarginPct: Math.max(0, Number($('ds-min-margin') && $('ds-min-margin').value) || 0),
            maxMarginPct: ($('ds-max-margin') && $('ds-max-margin').value !== '') ? $('ds-max-margin').value : '',
            beamMaxPctDuctile: ductile && isFinite(bMax) && bMax > 0 ? bMax : def.beamMaxPctDuctile,
            beamMaxPctOrdinary: !ductile && isFinite(bMax) && bMax > 0 ? bMax : def.beamMaxPctOrdinary,
            colMaxPctDuctile: ductile && isFinite(cMax) && cMax > 0 ? cMax : def.colMaxPctDuctile,
            colMaxPctOrdinary: !ductile && isFinite(cMax) && cMax > 0 ? cMax : def.colMaxPctOrdinary,
            crossTieRule: ($('ds-xtie-rule') && $('ds-xtie-rule').value) || 'alternate',
            snapMtonFy: Boolean($('ds-snap-fy') && $('ds-snap-fy').checked),
            duplicatePolicy: ($('ds-dup-policy') && $('ds-dup-policy').value) || 'overwrite_latest',
            allowedBeamDias: beamDias.length ? beamDias : def.allowedBeamDias,
            allowedColDias: colDias.length ? colDias : def.allowedColDias
        });
    }

    function getActiveGeometry() {
        if (_ui.geomMode === 'std') return _ui.extGeom;
        if (!_ctx || !_ctx.getState) return null;
        var st = _ctx.getState();
        if (!st || !st.lastResult || !st.lastResult.model) return null;
        return DesignSummary.buildGeometryFromActiveModel(st.lastResult.model, st.project);
    }

    function updateSourceInfo() {
        var badge = $('ds-geom-badge');
        var activeInfo = $('ds-geom-active-info');
        var stdWrap = $('ds-std-upload-wrap');
        var activeG = null;
        if (_ctx && _ctx.getState) {
            var st = _ctx.getState();
            if (st && st.lastResult && st.lastResult.model) {
                activeG = DesignSummary.buildGeometryFromActiveModel(st.lastResult.model, st.project);
            }
        }
        if (_ui.geomMode === 'std') {
            if (badge) { badge.textContent = _ui.extGeom ? 'External .STD' : 'Upload .STD'; badge.className = 'tag ' + (_ui.extGeom ? 'tag-green' : 'tag-amber'); }
            if (activeInfo) activeInfo.style.display = 'none';
            if (stdWrap) stdWrap.style.display = '';
        } else {
            if (badge) { badge.textContent = 'Active Model'; badge.className = 'tag tag-blue'; }
            if (activeInfo) {
                activeInfo.style.display = '';
                activeInfo.innerHTML = activeG
                    ? ('Linked to <strong>' + esc(activeG.sourceName) + '</strong> — ' + activeG.nodeCount + ' nodes, ' + activeG.memberCount + ' members (' + esc(activeG.unit) + ').')
                    : 'No active model generated yet. Click <strong>Recalculate</strong> to generate from current RCC2STD inputs.';
            }
            if (stdWrap) stdWrap.style.display = 'none';
        }
        var codeBadge = $('ds-code-badge');
        var ductile = $('ds-ductile-mode') ? $('ds-ductile-mode').value === '1' : true;
        if (codeBadge) {
            codeBadge.textContent = ductile ? 'IS 456 + IS 13920 Ductile' : 'IS 456 Ordinary';
            codeBadge.className = 'tag ' + (ductile ? 'tag-green' : 'tag-blue');
        }
    }

    function renderAnlFileList() {
        var box = $('ds-anl-file-list');
        var sum = $('ds-anl-summary');
        if (!box) return;
        if (!_ui.anlFiles.length) {
            box.innerHTML = '';
            if (sum) sum.textContent = 'No .ANL files loaded';
            return;
        }
        var totC = 0, totB = 0;
        box.innerHTML = _ui.anlFiles.map(function (f, idx) {
            totC += f.parsed.columns.length;
            totB += f.parsed.beams.length;
            return '<div class="ds-file-chip">' +
                '<span><strong>' + esc(f.name) + '</strong> <span class="text-muted">(' + f.parsed.columns.length + ' cols, ' + f.parsed.beams.length + ' beams)</span></span>' +
                '<button type="button" class="btn btn-sm" data-ds-rm-anl="' + idx + '" style="padding:1px 6px;font-size:11px;">✕</button>' +
                '</div>';
        }).join('');
        if (sum) sum.textContent = _ui.anlFiles.length + ' file(s) · ' + totC + ' col, ' + totB + ' beam blocks';
        box.querySelectorAll('[data-ds-rm-anl]').forEach(function (btn) {
            btn.onclick = function () {
                var idx = parseInt(btn.getAttribute('data-ds-rm-anl'), 10);
                _ui.anlFiles.splice(idx, 1);
                renderAnlFileList();
                recalculate(false);
            };
        });
    }

    function renderKpis(res) {
        var box = $('ds-kpi-grid');
        if (!box) return;
        if (!res) {
            box.innerHTML =
                '<div class="ds-kpi"><div class="ds-kpi-val">—</div><div class="ds-kpi-lbl">Columns (Stacks)</div></div>' +
                '<div class="ds-kpi"><div class="ds-kpi-val">—</div><div class="ds-kpi-lbl">Beams (Chains)</div></div>' +
                '<div class="ds-kpi"><div class="ds-kpi-val">—</div><div class="ds-kpi-lbl">Gross Concrete</div></div>' +
                '<div class="ds-kpi"><div class="ds-kpi-val">—</div><div class="ds-kpi-lbl">Est. Rebar</div></div>' +
                '<div class="ds-kpi"><div class="ds-kpi-val">0</div><div class="ds-kpi-lbl">Active Overrides</div></div>' +
                '<div class="ds-kpi"><div class="ds-kpi-val">—</div><div class="ds-kpi-lbl">Errors / Review</div></div>';
            var emptyBadge = $('badge-design-summary');
            if (emptyBadge) { emptyBadge.textContent = ''; emptyBadge.className = 'nav-badge'; }
            return;
        }
        var k = res.kpis;
        var ovCnt = countOverrides();
        box.innerHTML =
            '<div class="ds-kpi"><div class="ds-kpi-val">' + k.columnCount + ' <small style="font-size:11px;font-weight:500;">(' + k.columnStacks + ' stk)</small></div><div class="ds-kpi-lbl">Columns Designed</div></div>' +
            '<div class="ds-kpi"><div class="ds-kpi-val">' + k.beamCount + ' <small style="font-size:11px;font-weight:500;">(' + k.beamGroups + ' grp)</small></div><div class="ds-kpi-lbl">Beams Designed</div></div>' +
            '<div class="ds-kpi"><div class="ds-kpi-val">' + k.totalConcreteM3 + ' <small style="font-size:11px;font-weight:500;">m³</small></div><div class="ds-kpi-lbl">Gross Concrete (Col+Bm)</div></div>' +
            '<div class="ds-kpi ok"><div class="ds-kpi-val">' + k.totalSteelMT + ' <small style="font-size:11px;font-weight:500;">MT</small></div><div class="ds-kpi-lbl">Est. Rebar (' + k.steelKgPerM3 + ' kg/m³)</div></div>' +
            '<div class="ds-kpi"><div class="ds-kpi-val">' + ovCnt + '</div><div class="ds-kpi-lbl">Inline Bar Overrides</div></div>' +
            '<div class="ds-kpi ' + (k.errorCount > 0 ? 'err' : (k.reviewCount > 0 ? 'warn' : 'ok')) + '"><div class="ds-kpi-val">' + k.errorCount + ' / ' + k.reviewCount + '</div><div class="ds-kpi-lbl">Errors / Review Flags</div></div>';

        var badge = $('badge-design-summary');
        if (badge) {
            badge.textContent = k.errorCount > 0 ? (k.errorCount + '!') : (k.beamGroups + 'B');
            badge.className = 'nav-badge' + (k.errorCount > 0 ? ' err' : '');
        }
    }

    function populateLevelFilter(res) {
        var sel = $('ds-filter-level');
        if (!sel) return;
        var prev = sel.value;
        var opts = '<option value="">All Levels / Groups</option>';
        if (res && res.beamLevels) {
            res.beamLevels.forEach(function (lv) {
                opts += '<option value="' + esc(lv) + '">' + esc(lv) + '</option>';
            });
        }
        sel.innerHTML = opts;
        if (prev && res && res.beamLevels && res.beamLevels.indexOf(prev) !== -1) sel.value = prev;
    }

    function recalculate(keepPage) {
        updateSourceInfo();
        var geom = getActiveGeometry();
        if (!geom && _ui.geomMode === 'active' && _ctx && _ctx.ensureModelGenerated) {
            _ctx.ensureModelGenerated();
            geom = getActiveGeometry();
            updateSourceInfo();
        }
        var expCsv = $('btn-ds-export-csv');
        var expRep = $('btn-ds-export-report');
        var clearOvBtn = $('btn-ds-clear-ov');
        if (clearOvBtn) clearOvBtn.style.display = countOverrides() > 0 ? '' : 'none';

        if (!_ui.anlFiles.length) {
            _ui.lastResult = null;
            _ui.footingOverrides = Object.create(null);
            _ui.slabOverrides = Object.create(null);
            _ui.footingRes = null;
            _ui.slabRes = null;
            _ui.complianceRes = null;
            _ui.finalised = false;
            renderKpis(null);
            populateLevelFilter(null);
            if (expCsv) expCsv.disabled = true;
            if (expRep) expRep.disabled = true;
            if ($('ds-finalised-chk')) { $('ds-finalised-chk').checked = false; $('ds-finalised-chk').disabled = true; }
            if ($('btn-ds-goto-dwg')) $('btn-ds-goto-dwg').disabled = true;
            var wrap = $('ds-table-wrap');
            if (wrap) wrap.innerHTML = '<div class="ds-empty">Upload a STAAD.Pro <code>.ANL</code> / <code>.OUT</code> design output file above to generate Beam &amp; Column Design Summaries, BBS, and BOQ.</div>';
            if ($('ds-pager')) $('ds-pager').style.display = 'none';
            if ($('ds-row-meta')) $('ds-row-meta').textContent = '—';
            return;
        }
        var settings = readSettings();
        var merged = DesignSummary.mergeAnlResults(_ui.anlFiles.map(function (f) { return f.parsed; }), settings.duplicatePolicy);
        _ui.lastResult = DesignSummary.buildSchedules(geom, merged, settings, _ui.overrides);
        if (!keepPage) _ui.page = 1;
        renderKpis(_ui.lastResult);
        populateLevelFilter(_ui.lastResult);
        if (expCsv) expCsv.disabled = false;
        if (expRep) expRep.disabled = false;
        if ($('ds-finalised-chk')) $('ds-finalised-chk').disabled = false;
        if ($('btn-ds-goto-dwg')) $('btn-ds-goto-dwg').disabled = false;
        renderActiveTable();
        if (_ctx && _ctx.onDesignUpdated) _ctx.onDesignUpdated(_ui.finalised, _ui.lastResult);
    }

    function getFilteredRows() {
        var res = _ui.lastResult;
        if (!res) return [];
        var tab = _ui.activeSubtab;
        var rows = [];
        if (tab === 'beams') rows = res.beamRows;
        else if (tab === 'columns') rows = res.columnRows;
        else if (tab === 'stations') rows = res.detailedStations;
        else if (tab === 'bbs') rows = res.bbs;
        else if (tab === 'boq') {
            if (!_ui.footingRes || !_ui.slabRes) { try { runExtendedModules(); } catch (e) {} }
            var frBoq = _ui.footingRes;
            var srBoq = _ui.slabRes;
            var hasFdn = Boolean(frBoq && frBoq.hasAnlReactions && frBoq.boq);
            var hasSlab = Boolean(srBoq && srBoq.panels && srBoq.panels.length > 0 && srBoq.boq);
            var baseBoq = res.boq || [];

            function r3(v) { return Math.round(Number(v || 0) * 1000) / 1000; }
            function r2(v) { return Math.round(Number(v || 0) * 100) / 100; }
            function r1(v) { return Math.round(Number(v || 0) * 10) / 10; }

            function diaWiseRows(category, bbsList, basisText) {
                var map = Object.create(null);
                (bbsList || []).forEach(function (b) {
                    var d = Number(b.dia || b.diaMm || 0);
                    if (!d) return;
                    if (!map[d]) map[d] = { dia: d, lenM: 0, wtKg: 0 };
                    map[d].lenM += Number(b.totalLenM || b.totalLengthM || 0);
                    map[d].wtKg += Number(b.weightKg || b.totalWtKg || 0);
                });
                return Object.keys(map).map(Number).sort(function (a, b) { return a - b; }).map(function (d) {
                    var g = map[d];
                    return {
                        category: category,
                        item: category.replace(/\s*Steel$/i, '') + ' Steel — ' + d + ' mm Ø',
                        unit: 'kg',
                        quantity: r1(g.wtKg),
                        mt: r3(g.wtKg / 1000),
                        lengthM: r2(g.lenM),
                        basis: basisText
                    };
                });
            }

            var earthRows = [];
            var concRows = [];
            var shutRows = [];
            var steelRows = [];

            // Separate existing Frame BOQ into Concrete vs Steel (skip old subtotals — we emit unified totals!)
            var frameConcM3 = 0, frameSteelKg = 0, frameLenM = 0;
            baseBoq.forEach(function (r) {
                if (r.category === 'Concrete') {
                    if (/^Total\s+/i.test(String(r.item))) return;
                    concRows.push(r);
                    frameConcM3 += Number(r.quantity) || 0;
                } else if (/Steel$/i.test(String(r.category))) {
                    steelRows.push(r);
                    frameSteelKg += Number(r.quantity) || 0;
                    frameLenM += Number(r.lengthM) || 0;
                }
            });

            // Add Earthwork, PCC, Concrete, Shuttering & Dia-wise Steel for Slabs & Footings
            var slabConcM3 = hasSlab ? Number(srBoq.boq.concM3 || 0) : 0;
            var slabSteelKg = hasSlab ? Number(srBoq.boq.steelKg || 0) : 0;
            var fdnConcM3 = hasFdn ? Number(frBoq.boq.rccVolM3 || 0) : 0;
            var fdnSteelKg = hasFdn ? Number(frBoq.boq.steelKg || 0) : 0;

            if (hasFdn) {
                var fb = frBoq.boq;
                var fCfg = frBoq.settings || {};
                var fMeta = 'IS 456 (' + frBoq.summary.isolated + ' Iso, ' + frBoq.summary.combined + ' Comb; SBC ' + (fCfg.sbcKnM2 || 180) + ' kN/m²)';
                earthRows.push({ category: 'Earthwork & PCC', item: 'Excavation in Foundation', unit: 'm³', quantity: fb.excVolM3, basis: fMeta });
                earthRows.push({ category: 'Earthwork & PCC', item: 'PCC Blinding (1:4:8)', unit: 'm³', quantity: fb.pccVolM3, basis: (fCfg.pccThkMm || 100) + ' mm thk below footings' });
                concRows.push({ category: 'Concrete', item: 'Footing Concrete (M' + (fCfg.fck || 25) + ')', unit: 'm³', quantity: r3(fdnConcM3), basis: fMeta });
                shutRows.push({ category: 'Shuttering', item: 'Footing Shuttering / Formwork', unit: 'm²', quantity: fb.shutAreaM2, basis: 'Perimeter side formwork' });
                diaWiseRows('Footing Steel', frBoq.bbsRows, 'IS 456 Foundation BBS (Fe' + (fCfg.fy || 500) + ')').forEach(function (dr) {
                    steelRows.push(dr);
                    frameLenM += Number(dr.lengthM) || 0;
                });
            } else {
                earthRows.push({ category: 'Earthwork & PCC', item: 'Foundation BOQ (Pending Support Reactions)', unit: '-', quantity: '—', basis: 'Re-run STAAD with PRINT SUPPORT REACTIONS & upload .ANL' });
            }

            if (hasSlab) {
                var sb = srBoq.boq;
                var sCfg = srBoq.settings || {};
                var sMeta = 'IS 456 Annex D (' + srBoq.summary.total + ' panel(s): ' + srBoq.summary.oneWay + ' 1-Way, ' + srBoq.summary.twoWay + ' 2-Way)';
                concRows.push({ category: 'Concrete', item: 'Slab Concrete (M' + (sCfg.fck || 25) + ')', unit: 'm³', quantity: r3(slabConcM3), basis: sMeta });
                shutRows.push({ category: 'Shuttering', item: 'Slab Shuttering / Formwork', unit: 'm²', quantity: sb.shutM2, basis: 'Soffit area of designed slab panels' });
                diaWiseRows('Slab Steel', srBoq.bbsRows, 'IS 456 Annex D (Main + Dist + Top Extra, Fe' + (sCfg.fy || 500) + ')').forEach(function (dr) {
                    steelRows.push(dr);
                    frameLenM += Number(dr.lengthM) || 0;
                });
            }

            // Unified totals — Concrete with Concrete, R/F with R/F!
            var totalConcM3 = frameConcM3 + slabConcM3 + fdnConcM3;
            concRows.push({
                category: 'Summary',
                item: 'Total RCC Concrete (Cols + Beams' + (hasSlab ? ' + Slabs' : '') + (hasFdn ? ' + Footings' : '') + ')',
                unit: 'm³',
                quantity: r3(totalConcM3),
                basis: 'Excl. PCC blinding'
            });

            var totalSteelKg = frameSteelKg + slabSteelKg + fdnSteelKg;
            steelRows.push({
                category: 'Summary',
                item: 'Total Reinforcement Steel (Cols + Beams' + (hasSlab ? ' + Slabs' : '') + (hasFdn ? ' + Footings' : '') + ')',
                unit: 'kg',
                quantity: r1(totalSteelKg),
                mt: r3(totalSteelKg / 1000),
                lengthM: r2(frameLenM),
                basis: 'Overall avg ≈ ' + (totalConcM3 > 0 ? r1(totalSteelKg / totalConcM3) : 0) + ' kg/m³'
            });

            rows = earthRows.concat(concRows, shutRows, steelRows);
        }
        else if (tab === 'warnings') rows = res.warnings;

        var lv = $('ds-filter-level') ? $('ds-filter-level').value : '';
        var sf = $('ds-filter-status') ? $('ds-filter-status').value : '';
        var q = $('ds-search') ? $('ds-search').value.trim().toLowerCase() : '';

        return rows.filter(function (r) {
            if (lv && (tab === 'beams' || tab === 'stations') && r.levelName !== lv) return false;
            if (sf) {
                if (tab === 'beams' || tab === 'columns') {
                    if (sf === 'override' && !r.isOverride) return false;
                    if (sf !== 'override' && r.statusClass !== sf) return false;
                } else if (tab === 'warnings') {
                    if (sf === 'err' && r.severity !== 'error') return false;
                    if (sf === 'warn' && r.severity !== 'warning') return false;
                } else if (tab === 'stations') {
                    if (sf === 'ok' && r.status !== 'OK') return false;
                    if (sf === 'err' && r.status === 'OK') return false;
                }
            }
            if (q) {
                var hay = JSON.stringify(r).toLowerCase();
                if (hay.indexOf(q) === -1) return false;
            }
            return true;
        });
    }

    function applyBeamOverride(groupId, field, value) {
        var cur = _ui.overrides.beams[groupId] || {};
        var trimmed = String(value || '').trim();
        if (trimmed === '') delete cur[field];
        else cur[field] = trimmed;
        if (!Object.keys(cur).length) delete _ui.overrides.beams[groupId];
        else _ui.overrides.beams[groupId] = cur;
        recalculate(true);
    }

    function applyColOverride(memberId, field, value) {
        var cur = _ui.overrides.columns[memberId] || {};
        var trimmed = String(value || '').trim();
        if (trimmed === '') delete cur[field];
        else cur[field] = trimmed;
        if (!Object.keys(cur).length) delete _ui.overrides.columns[memberId];
        else _ui.overrides.columns[memberId] = cur;
        recalculate(true);
    }

    function renderPager(totalRows) {
        var pg = $('ds-pager');
        if (!pg) return;
        var pages = Math.max(1, Math.ceil(totalRows / PAGE_SIZE));
        if (_ui.page > pages) _ui.page = pages;
        if (pages <= 1) { pg.style.display = 'none'; return; }
        pg.style.display = 'flex';
        pg.innerHTML =
            '<button type="button" class="btn btn-sm" id="ds-pg-prev"' + (_ui.page <= 1 ? ' disabled' : '') + '>← Prev</button>' +
            '<span>Page <strong>' + _ui.page + '</strong> of <strong>' + pages + '</strong> (' + totalRows + ' rows)</span>' +
            '<button type="button" class="btn btn-sm" id="ds-pg-next"' + (_ui.page >= pages ? ' disabled' : '') + '>Next →</button>';
        if ($('ds-pg-prev')) $('ds-pg-prev').onclick = function () { _ui.page--; renderActiveTable(); };
        if ($('ds-pg-next')) $('ds-pg-next').onclick = function () { _ui.page++; renderActiveTable(); };
    }

    function updateToolbarVisibility(tab) {
        var showLevel = (tab === 'beams' || tab === 'stations');
        var showStatus = (tab === 'beams' || tab === 'columns' || tab === 'stations' || tab === 'warnings');
        var showSearch = (tab === 'beams' || tab === 'columns' || tab === 'stations' || tab === 'bbs' || tab === 'boq' || tab === 'warnings');
        if ($('ds-filter-level')) $('ds-filter-level').style.display = showLevel ? '' : 'none';
        if ($('ds-filter-status')) $('ds-filter-status').style.display = showStatus ? '' : 'none';
        if ($('ds-search')) $('ds-search').style.display = showSearch ? '' : 'none';
    }

    function renderActiveTable() {
        var wrap = $('ds-table-wrap');
        var meta = $('ds-row-meta');
        if (!wrap) return;
        var tab = _ui.activeSubtab;
        updateToolbarVisibility(tab);
        if (tab === 'footings') { renderFootingsTab(wrap, meta); return; }
        if (tab === 'slabs') { renderSlabsTab(wrap, meta); return; }
        if (tab === 'compliance') { renderComplianceTab(wrap, meta); return; }
        if (!_ui.lastResult) return;

        var all = getFilteredRows();
        if (meta) meta.textContent = all.length + ' row(s)';
        if (!all.length) {
            wrap.innerHTML = '<div class="ds-empty">No rows match the current filter.</div>';
            renderPager(0);
            return;
        }
        var pages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
        if (_ui.page > pages) _ui.page = pages;
        var start = (_ui.page - 1) * PAGE_SIZE;
        var slice = all.slice(start, start + PAGE_SIZE);
        var html = '';

        if (tab === 'beams') {
            html = '<table class="ds-table"><thead><tr>' +
                '<th>Mark</th><th>Members</th><th>Level</th><th>Dir</th><th>Size (mm)</th><th>L (mm)</th>' +
                '<th>Req Top C.</th><th>Top Cont. ✎</th><th>Prov. Top C.</th>' +
                '<th>Req Top S.</th><th>Top Extra S ✎</th><th>Top Extra E ✎</th><th>Prov. Top S.</th>' +
                '<th>Req Bot C.</th><th>Bot Cont. ✎</th><th>Prov. Bot C.</th>' +
                '<th>Req Bot Mid</th><th>Bot Extra Mid ✎</th><th>Prov. Bot Mid</th>' +
                '<th>Stirrups (End/Mid mm) ✎</th><th>Status</th><th>Reset</th></tr></thead><tbody>';
            slice.forEach(function (r) {
                var ov = _ui.overrides.beams[r.groupId] || {};
                var rc = r.statusClass === 'err' ? 'ds-row-err' : (r.statusClass === 'warn' ? 'ds-row-warn' : (r.isOverride ? 'ds-row-override' : ''));
                function provCell(prov, req) {
                    if (prov === null || prov === undefined) return '<td>—</td>';
                    var fail = (req !== null && req !== undefined && Number(prov) + 1e-6 < Number(req));
                    return '<td' + (fail ? ' style="color:#b91c1c;font-weight:700;"' : '') + '>' + prov + '</td>';
                }
                html += '<tr class="' + rc + '" data-bg="' + esc(r.groupId) + '">' +
                    '<td><strong>' + esc(r.beamMark) + '</strong></td>' +
                    '<td class="left" style="max-width:160px;overflow:hidden;text-overflow:ellipsis;" title="' + esc(r.memberIds) + '">' + esc(r.memberIds) + '</td>' +
                    '<td class="left">' + esc(r.levelName) + '</td>' +
                    '<td>' + esc(r.direction) + '</td>' +
                    '<td>' + esc(r.sectionLabel) + '</td>' +
                    '<td class="right">' + esc(r.totalLengthMm) + '</td>' +
                    '<td>' + (r.reqTopCommon !== null ? r.reqTopCommon : '—') + '</td>' +
                    '<td><input class="ds-inline-input' + (ov.commonTop ? ' ov' : '') + '" data-bov="commonTop" value="' + esc(ov.commonTop || r.commonTopBars) + '" title="Provided: ' + (r.provTopCommon || 0) + ' mm²"></td>' +
                    provCell(r.provTopCommon, r.reqTopCommon) +
                    '<td>' + (r.reqTopSupport !== null ? r.reqTopSupport : '—') + '</td>' +
                    '<td><input class="ds-inline-input' + (ov.topStartExtra !== undefined ? ' ov' : '') + '" data-bov="topStartExtra" value="' + esc(ov.topStartExtra !== undefined ? ov.topStartExtra : r.topStartExtra) + '"></td>' +
                    '<td><input class="ds-inline-input' + (ov.topEndExtra !== undefined ? ' ov' : '') + '" data-bov="topEndExtra" value="' + esc(ov.topEndExtra !== undefined ? ov.topEndExtra : r.topEndExtra) + '"></td>' +
                    provCell(r.provTopSupport, r.reqTopSupport) +
                    '<td>' + (r.reqBotCommon !== null ? r.reqBotCommon : '—') + '</td>' +
                    '<td><input class="ds-inline-input' + (ov.commonBottom ? ' ov' : '') + '" data-bov="commonBottom" value="' + esc(ov.commonBottom || r.commonBottomBars) + '" title="Provided: ' + (r.provBotCommon || 0) + ' mm²"></td>' +
                    provCell(r.provBotCommon, r.reqBotCommon) +
                    '<td>' + (r.reqBotMid !== null ? r.reqBotMid : '—') + '</td>' +
                    '<td><input class="ds-inline-input' + (ov.bottomMidExtra !== undefined ? ' ov' : '') + '" data-bov="bottomMidExtra" value="' + esc(ov.bottomMidExtra !== undefined ? ov.bottomMidExtra : r.botMidExtra) + '"></td>' +
                    provCell(r.provBotMid, r.reqBotMid) +
                    '<td style="white-space:nowrap;">' + esc(r.stirrupLegs + 'L-T' + r.stirrupDia + ' @ ') +
                    '<input class="ds-inline-input sm' + (ov.stirrupEndSp ? ' ov' : '') + '" data-bov="stirrupEndSp" value="' + esc(ov.stirrupEndSp || r.sEnd || '') + '" title="End zone spacing (mm)">/' +
                    '<input class="ds-inline-input sm' + (ov.stirrupMidSp ? ' ov' : '') + '" data-bov="stirrupMidSp" value="' + esc(ov.stirrupMidSp || r.sMid || '') + '" title="Midspan spacing (mm)"></td>' +
                    '<td class="left"><span class="ds-pill ' + esc(r.statusClass) + '">' + esc(r.status) + '</span></td>' +
                    '<td>' + (r.isOverride ? '<button type="button" class="ds-reset-btn" data-breset="' + esc(r.groupId) + '" title="Reset override">↺</button>' : '—') + '</td></tr>';
            });
            html += '</tbody></table>';
        } else if (tab === 'columns') {
            html = '<table class="ds-table"><thead><tr>' +
                '<th>Mark</th><th>Member</th><th>Elev. (m)</th><th>Grid</th><th>Shape</th><th>Size (mm)</th><th>β°</th><th>L (mm)</th>' +
                '<th>STAAD Ast</th><th>Gov. Ast</th><th>Main Bars ✎</th><th>Prov. Ast</th><th>Margin %</th><th>% Steel</th>' +
                '<th>Tie Ø / End / Mid ✎</th><th>Cross-Ties</th><th>IR</th><th>Status</th><th>Reset</th></tr></thead><tbody>';
            slice.forEach(function (r) {
                var ov = _ui.overrides.columns[r.memberId] || {};
                var rc = r.statusClass === 'err' ? 'ds-row-err' : (r.statusClass === 'warn' ? 'ds-row-warn' : (r.isOverride ? 'ds-row-override' : ''));
                html += '<tr class="' + rc + '" data-cm="' + esc(r.memberId) + '">' +
                    '<td><strong>' + esc(r.columnMark) + '</strong></td>' +
                    '<td>' + esc(r.memberId) + '</td>' +
                    '<td>' + esc(r.levelName) + '</td>' +
                    '<td>' + esc(r.gridInfo) + '</td>' +
                    '<td>' + esc(r.shape) + '</td>' +
                    '<td>' + esc(r.sectionLabel) + '</td>' +
                    '<td>' + esc(r.betaDeg) + '</td>' +
                    '<td class="right">' + esc(r.lengthMm) + '</td>' +
                    '<td class="right">' + (r.staadReqAst !== null ? r.staadReqAst : '—') + '</td>' +
                    '<td class="right"><strong>' + (r.governingAst !== null ? r.governingAst : '—') + '</strong></td>' +
                    '<td><input class="ds-inline-input' + (ov.bars ? ' ov' : '') + '" data-cov="bars" value="' + esc(ov.bars || r.selectedBars) + '"></td>' +
                    '<td class="right">' + (r.providedAst !== null ? r.providedAst : '—') + '</td>' +
                    '<td class="right">' + (r.marginPct !== null ? r.marginPct + '%' : '—') + '</td>' +
                    '<td class="right">' + (r.steelPct !== null ? r.steelPct + '%' : '—') + '</td>' +
                    '<td style="white-space:nowrap;">Tie <input class="ds-inline-input sm' + (ov.tieDia ? ' ov' : '') + '" style="width:38px;" data-cov="tieDia" value="' + esc(ov.tieDia || r.tieDia || '') + '"> @ ' +
                    '<input class="ds-inline-input sm' + (ov.sEnd ? ' ov' : '') + '" style="width:44px;" data-cov="sEnd" value="' + esc(ov.sEnd || r.sEnd || '') + '">/' +
                    '<input class="ds-inline-input sm' + (ov.sMid ? ' ov' : '') + '" style="width:44px;" data-cov="sMid" value="' + esc(ov.sMid || r.sMid || '') + '"></td>' +
                    '<td class="left">' + esc(r.crossTieNote) + '</td>' +
                    '<td>' + (r.ir !== null ? r.ir : '—') + '</td>' +
                    '<td class="left"><span class="ds-pill ' + esc(r.statusClass) + '">' + esc(r.status) + '</span></td>' +
                    '<td>' + (r.isOverride ? '<button type="button" class="ds-reset-btn" data-creset="' + esc(r.memberId) + '" title="Reset override">↺</button>' : '—') + '</td></tr>';
            });
            html += '</tbody></table>';
        } else if (tab === 'stations') {
            html = '<table class="ds-table"><thead><tr><th>Mark</th><th>Member</th><th>Level</th><th>Face</th><th>Zone</th><th>Station (mm)</th><th>Req Ast (mm²)</th><th>Common Bars</th><th>Extra Bars</th><th>Prov. Ast (mm²)</th><th>Margin %</th><th>Status</th></tr></thead><tbody>';
            slice.forEach(function (r) {
                html += '<tr class="' + (r.status === 'OK' ? '' : 'ds-row-err') + '">' +
                    '<td><strong>' + esc(r.beamMark) + '</strong></td><td>' + esc(r.memberId) + '</td><td class="left">' + esc(r.levelName) + '</td>' +
                    '<td>' + esc(r.zone) + '</td><td>' + esc(r.position) + '</td><td class="right">' + (r.stationMm !== null ? r.stationMm : '—') + '</td>' +
                    '<td class="right">' + r.reqAst + '</td><td>' + esc(r.commonBars) + '</td><td>' + esc(r.extraBars) + '</td>' +
                    '<td class="right">' + r.providedAst + '</td><td class="right">' + (r.marginPct !== null ? r.marginPct + '%' : '—') + '</td>' +
                    '<td><span class="ds-pill ' + (r.status === 'OK' ? 'ok' : 'err') + '">' + esc(r.status) + '</span></td></tr>';
            });
            html += '</tbody></table>';
        } else if (tab === 'bbs') {
            html = '<table class="ds-table"><thead><tr><th>Type</th><th>Mark</th><th>Bar Mark</th><th>Member</th><th>Description</th><th>Ø (mm)</th><th>Qty</th><th>Cut Len (mm)</th><th>Total Len (m)</th><th>Unit Wt (kg/m)</th><th>Total Wt (kg)</th><th>Basis</th></tr></thead><tbody>';
            slice.forEach(function (r) {
                html += '<tr><td>' + esc(r.memberType) + '</td><td><strong>' + esc(r.mark) + '</strong></td><td>' + esc(r.barMark) + '</td>' +
                    '<td>' + esc(r.memberId) + '</td><td class="left">' + esc(r.description) + '</td><td>' + esc(r.diaMm) + '</td>' +
                    '<td>' + esc(r.qty) + '</td><td>' + esc(r.cutLengthMm) + '</td><td>' + esc(r.totalLengthM) + '</td>' +
                    '<td>' + esc(r.unitWtKgM) + '</td><td><strong>' + esc(r.totalWtKg) + '</strong></td><td class="left">' + esc(r.basis) + '</td></tr>';
            });
            html += '</tbody></table>';
        } else if (tab === 'boq') {
            html = '<table class="ds-table"><thead><tr><th>Category</th><th>Item Description</th><th>Unit</th><th>Quantity</th><th>Weight (MT)</th><th>Total Length (m)</th><th>Basis / Notes</th></tr></thead><tbody>';
            slice.forEach(function (r) {
                var bold = r.category === 'Summary' || String(r.item).indexOf('Total ') === 0;
                html += '<tr' + (bold ? ' style="background:#eff6ff;font-weight:700;"' : '') + '><td class="left">' + esc(r.category) + '</td><td class="left">' + esc(r.item) + '</td>' +
                    '<td>' + esc(r.unit) + '</td><td class="right">' + esc(r.quantity) + '</td>' +
                    '<td class="right">' + (r.mt !== undefined ? r.mt : '—') + '</td><td class="right">' + (r.lengthM !== undefined ? r.lengthM : '—') + '</td>' +
                    '<td class="left">' + esc(r.basis) + '</td></tr>';
            });
            html += '</tbody></table>';
        } else if (tab === 'warnings') {
            html = '<table class="ds-table"><thead><tr><th>Severity</th><th>Source</th><th>Member #</th><th>Message</th></tr></thead><tbody>';
            slice.forEach(function (r) {
                var sc = r.severity === 'error' ? 'err' : (r.severity === 'warning' ? 'warn' : 'info');
                html += '<tr class="' + (sc === 'err' ? 'ds-row-err' : (sc === 'warn' ? 'ds-row-warn' : '')) + '">' +
                    '<td><span class="ds-pill ' + sc + '">' + esc((r.severity || 'info').toUpperCase()) + '</span></td>' +
                    '<td>' + esc(r.source || '—') + '</td><td>' + (r.memberId !== null && r.memberId !== undefined ? r.memberId : '—') + '</td>' +
                    '<td class="left" style="white-space:normal;">' + esc(r.message) + '</td></tr>';
            });
            html += '</tbody></table>';
        }

        wrap.innerHTML = html;
        renderPager(all.length);

        // Wire inline bar override editors
        wrap.querySelectorAll('[data-bov]').forEach(function (inp) {
            var bg = inp.closest('tr').getAttribute('data-bg');
            var fld = inp.getAttribute('data-bov');
            inp.addEventListener('change', function () { applyBeamOverride(bg, fld, inp.value); });
            inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); inp.blur(); } });
        });
        wrap.querySelectorAll('[data-breset]').forEach(function (btn) {
            btn.onclick = function () {
                delete _ui.overrides.beams[btn.getAttribute('data-breset')];
                recalculate(true);
            };
        });
        wrap.querySelectorAll('[data-cov]').forEach(function (inp) {
            var mid = inp.closest('tr').getAttribute('data-cm');
            var fld = inp.getAttribute('data-cov');
            inp.addEventListener('change', function () { applyColOverride(mid, fld, inp.value); });
            inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); inp.blur(); } });
        });
        wrap.querySelectorAll('[data-creset]').forEach(function (btn) {
            btn.onclick = function () {
                delete _ui.overrides.columns[btn.getAttribute('data-creset')];
                recalculate(true);
            };
        });
    }

    function downloadText(filename, text, mime) {
        var blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url; a.download = filename;
        document.body.appendChild(a); a.click(); document.body.removeChild(a);
        setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    }

    function exportActiveCsv() {
        if (!_ui.lastResult) return;
        var tab = _ui.activeSubtab;
        var rows = getFilteredRows();
        var map = {
            beams: [
                { key: 'beamMark', label: 'Mark' }, { key: 'memberIds', label: 'Members' }, { key: 'levelName', label: 'Level' },
                { key: 'direction', label: 'Dir' }, { key: 'sectionLabel', label: 'Size (mm)' }, { key: 'totalLengthMm', label: 'Length (mm)' },
                { key: 'reqTopCommon', label: 'Req Top Cont (mm2)' }, { key: 'commonTopBars', label: 'Top Cont Bars' }, { key: 'provTopCommon', label: 'Prov Top Cont (mm2)' },
                { key: 'reqTopSupport', label: 'Req Top Sup (mm2)' }, { key: 'topStartExtra', label: 'Top Extra Start' }, { key: 'topEndExtra', label: 'Top Extra End' },
                { key: 'provTopSupport', label: 'Prov Top Sup (mm2)' }, { key: 'reqBotCommon', label: 'Req Bot Cont (mm2)' }, { key: 'commonBottomBars', label: 'Bot Cont Bars' }, { key: 'provBotCommon', label: 'Prov Bot Cont (mm2)' },
                { key: 'reqBotMid', label: 'Req Bot Mid (mm2)' }, { key: 'botMidExtra', label: 'Bot Extra Mid' }, { key: 'provBotMid', label: 'Prov Bot Mid (mm2)' },
                { key: 'stirrupLabel', label: 'Stirrups' }, { key: 'status', label: 'Status' }
            ],
            columns: [
                { key: 'columnMark', label: 'Mark' }, { key: 'memberId', label: 'Member ID' }, { key: 'levelName', label: 'Elevation' },
                { key: 'gridInfo', label: 'Grid' }, { key: 'shape', label: 'Shape' }, { key: 'sectionLabel', label: 'Size (mm)' },
                { key: 'betaDeg', label: 'Beta' }, { key: 'lengthMm', label: 'Length (mm)' }, { key: 'staadReqAst', label: 'STAAD Ast (mm2)' },
                { key: 'governingAst', label: 'Gov Ast (mm2)' }, { key: 'selectedBars', label: 'Main Bars' }, { key: 'providedAst', label: 'Prov Ast (mm2)' },
                { key: 'marginPct', label: 'Margin %' }, { key: 'steelPct', label: 'Steel %' }, { key: 'tieLabel', label: 'Ties' },
                { key: 'crossTieNote', label: 'Cross Ties' }, { key: 'ir', label: 'IR' }, { key: 'status', label: 'Status' }
            ],
            stations: [
                { key: 'beamMark', label: 'Mark' }, { key: 'memberId', label: 'Member' }, { key: 'levelName', label: 'Level' },
                { key: 'zone', label: 'Face' }, { key: 'position', label: 'Zone' }, { key: 'stationMm', label: 'Station (mm)' },
                { key: 'reqAst', label: 'Req Ast' }, { key: 'commonBars', label: 'Common Bars' }, { key: 'extraBars', label: 'Extra Bars' },
                { key: 'providedAst', label: 'Prov Ast' }, { key: 'marginPct', label: 'Margin %' }, { key: 'status', label: 'Status' }
            ],
            bbs: [
                { key: 'memberType', label: 'Type' }, { key: 'mark', label: 'Mark' }, { key: 'barMark', label: 'Bar Mark' },
                { key: 'memberId', label: 'Member' }, { key: 'description', label: 'Description' }, { key: 'diaMm', label: 'Dia (mm)' },
                { key: 'qty', label: 'Qty' }, { key: 'cutLengthMm', label: 'Cut Length (mm)' }, { key: 'totalLengthM', label: 'Total Length (m)' },
                { key: 'unitWtKgM', label: 'Unit Wt (kg/m)' }, { key: 'totalWtKg', label: 'Total Wt (kg)' }, { key: 'basis', label: 'Basis' }
            ],
            boq: [
                { key: 'category', label: 'Category' }, { key: 'item', label: 'Item' }, { key: 'unit', label: 'Unit' },
                { key: 'quantity', label: 'Quantity' }, { key: 'mt', label: 'MT' }, { key: 'lengthM', label: 'Length (m)' }, { key: 'basis', label: 'Basis' }
            ],
            warnings: [
                { key: 'severity', label: 'Severity' }, { key: 'source', label: 'Source' }, { key: 'memberId', label: 'Member' }, { key: 'message', label: 'Message' }
            ]
        };
        var csv = DesignSummary.tableToCsv(map[tab] || map.beams, rows);
        downloadText('RCC2STD_' + tab + '_summary.csv', csv, 'text/csv;charset=utf-8');
        toast('Exported ' + rows.length + ' row(s) to CSV.', 'success');
    }

    function exportReport() {
        if (!_ui.lastResult) return;
        var st = _ctx && _ctx.getState ? _ctx.getState() : null;
        var name = (st && st.project && st.project.meta && st.project.meta.projectName) || 'RCC2STD Project';
        var html = DesignSummary.buildPrintReportHtml(_ui.lastResult, name);
        downloadText('RCC2STD_Design_Summary_Report.html', html, 'text/html;charset=utf-8');
        toast('Report downloaded! Open in browser and press Print → Save as PDF.', 'success');
    }

    function handleStdFile(file) {
        if (!file) return;
        var reader = new FileReader();
        reader.onload = function () {
            try {
                _ui.extGeom = DesignSummary.buildGeometryFromStd(reader.result, file.name);
                if ($('ds-std-file-status')) {
                    $('ds-std-file-status').innerHTML = '<span style="color:#059669;font-weight:600;">✓ Loaded ' + esc(file.name) + '</span> (' + _ui.extGeom.nodeCount + ' nodes, ' + _ui.extGeom.memberCount + ' members, ' + (_ui.extGeom.plateCount || 0) + ' plates, ' + esc(_ui.extGeom.unit) + ')';
                }
                if ($('btn-ds-view-3d')) $('btn-ds-view-3d').style.display = '';
                toast('Loaded .STD geometry: ' + file.name, 'success');
                recalculate(false);
            } catch (err) {
                toast('Failed to parse .STD: ' + err.message, 'error');
            }
        };
        reader.readAsText(file);
    }

    function getConcatAnlRaw() {
        return _ui.anlFiles.map(function (f) { return f.raw || ''; }).join('\n');
    }

    function runExtendedModules() {
        var st = _ctx && _ctx.getState ? _ctx.getState() : null;
        if ((!st || !st.lastResult || !st.lastResult.model) && _ui.geomMode === 'active' && _ctx && _ctx.ensureModelGenerated) {
            try { _ctx.ensureModelGenerated(); } catch (e) {}
            st = _ctx.getState ? _ctx.getState() : st;
        }
        var geom = null;
        try { geom = getActiveGeometry(); } catch (e) { geom = null; }
        var rawAnl = getConcatAnlRaw();
        if (typeof FootingDesign !== 'undefined') {
            try {
                var fDef = FootingDesign.defaultSettings();
                if (!_ui.footingSettings) {
                    var mat = (st && st.project && st.project.materials) || {};
                    fDef.fck = parseInt(String(mat.concreteGrade || 'M25').replace(/[^0-9]/g, ''), 10) || 25;
                    fDef.fy = parseInt(String(mat.rebarGrade || 'Fe500').replace(/[^0-9]/g, ''), 10) || 500;
                    _ui.footingSettings = fDef;
                }
                _ui.footingRes = FootingDesign.runDesign(geom, rawAnl, _ui.footingSettings, _ui.footingOverrides);
            } catch (errF) {
                console.error('FootingDesign error:', errF);
                _ui.footingRes = { error: errF.message, hasAnlReactions: false, items: [], schedule: [], summary: { total: 0 } };
            }
        }
        if (typeof SlabDesign !== 'undefined' && st && st.project && st.lastResult && st.lastResult.grid && st.lastResult.model) {
            try {
                _ui.slabRes = SlabDesign.runDesign(st.project, st.lastResult.grid, st.lastResult.model, null, null, _ui.slabOverrides);
            } catch (errS) {
                console.error('SlabDesign error:', errS);
                _ui.slabRes = { error: errS.message, panels: [], schedule: [], summary: { total: 0 } };
            }
        } else {
            _ui.slabRes = null;
        }
        if (typeof ComplianceChecks !== 'undefined') {
            try {
                _ui.complianceRes = ComplianceChecks.runAll(geom, rawAnl, _ui.lastResult);
            } catch (errC) {
                console.error('ComplianceChecks error:', errC);
                _ui.complianceRes = {
                    error: errC.message,
                    drift: { available: false, status: 'N/A', rows: [], message: errC.message },
                    modal: { available: false, status: 'N/A', modes: [], message: errC.message },
                    scwb: { available: false, status: 'N/A', rows: [], message: errC.message }
                };
            }
        }
    }

    function renderFootingsTab(wrap, meta) {
        if (typeof FootingDesign === 'undefined') { wrap.innerHTML = '<div class="ds-empty">Footing module unavailable.</div>'; return; }
        runExtendedModules();
        var fr = _ui.footingRes;
        var fs = _ui.footingSettings || FootingDesign.defaultSettings();
        if ($('ds-pager')) $('ds-pager').style.display = 'none';
        if (meta) meta.textContent = fr ? (fr.summary.total + ' footing(s) · ' + fr.schedule.length + ' mark(s)') : '—';
        var ctrl = '<div style="display:flex;flex-wrap:wrap;gap:10px;align-items:end;padding:8px 10px;margin-bottom:10px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:6px;font-size:12px;">' +
            '<div><label style="display:block;font-size:10.5px;color:#475569;">SBC (kN/m²)</label><input type="number" id="fd-sbc" value="' + fs.sbcKnM2 + '" min="20" max="2000" step="10" style="width:82px;"></div>' +
            '<div><label style="display:block;font-size:10.5px;color:#475569;">Depth (m)</label><input type="number" id="fd-depth" value="' + fs.footingDepthM + '" min="0.6" max="8" step="0.1" style="width:70px;"></div>' +
            '<div><label style="display:block;font-size:10.5px;color:#475569;">Cover (mm)</label><input type="number" id="fd-cover" value="' + fs.coverMm + '" min="40" max="75" step="5" style="width:65px;"></div>' +
            '<div><label style="display:block;font-size:10.5px;color:#475569;">Pedestal H (mm)</label><input type="number" id="fd-ped-h" value="' + fs.pedestalHeightMm + '" min="0" max="3000" step="50" style="width:85px;"></div>' +
            '<div><label style="display:block;font-size:10.5px;color:#475569;">Reactions Mode</label><select id="fd-lc-mode"><option value="auto"' + (fs.loadCaseMode === 'auto' ? ' selected' : '') + '>Auto (Factored/1.5)</option><option value="service"' + (fs.loadCaseMode === 'service' ? ' selected' : '') + '>Service (×1.5)</option><option value="factored"' + (fs.loadCaseMode === 'factored' ? ' selected' : '') + '>Factored (÷1.5)</option></select></div>' +
            '<div><label style="display:block;font-size:10.5px;color:#475569;">Combine Pairs (e.g. 1-2)</label><input type="text" id="fd-pairs" value="' + esc(fs.manualPairs || '') + '" placeholder="1-2, 5-6" style="width:105px;"></div>' +
            '<label style="display:flex;align-items:center;gap:4px;margin:0;padding-bottom:4px;"><input type="checkbox" id="fd-auto-comb"' + (fs.autoCombineOverlap ? ' checked' : '') + '>Auto-combine overlap</label>' +
            '<button type="button" class="btn btn-sm btn-primary" id="btn-fd-run">Design Footings</button>' +
            '</div>';
        if (!fr || !fr.hasAnlReactions) {
            var fErrMsg = (fr && fr.error) ? ('<div style="color:#b91c1c;margin-bottom:6px;"><strong>Error:</strong> ' + esc(fr.error) + '</div>') : '';
            wrap.innerHTML = ctrl + '<div class="ds-empty">' + fErrMsg + 'No <code>SUPPORT REACTIONS</code> table found in uploaded <code>.ANL</code>. Add <code>PRINT SUPPORT REACTIONS</code> in STAAD.Pro and upload the <code>.ANL</code> in Section 2 above to auto-size Isolated &amp; Combined Footings + BOQ.</div>';
        } else if (fr.onlyPrimaryLoads) {
            wrap.innerHTML = ctrl + '<div class="ds-empty" style="color:#b45309;">Found <code>SUPPORT REACTIONS</code> only for <strong>Primary Load Cases (&lt; 100)</strong>. Foundation design checks <strong>Load Combinations (&ge; 100) only</strong> and excludes primary loads. Add STAAD <code>LOAD COMB</code> cases and re-run analysis.</div>';
        } else {
            var fpList = Array.isArray(fr.foulingPairs) ? fr.foulingPairs : [];
            var foulHtml = '';
            if (fpList.length > 0) {
                var suggested = fpList.map(function (fp) { return fp.pairKey; }).filter(Boolean);
                var uniqPairs = suggested.filter(function (v, idx) { return suggested.indexOf(v) === idx; });
                foulHtml = '<div style="padding:8px 10px;margin-bottom:8px;background:#fef2f2;border:1px solid #fca5a5;border-radius:6px;font-size:12px;color:#991b1b;">' +
                    '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px;">' +
                    '<strong>⚠ ' + fpList.length + ' Footing Fouling / Clearance Warning(s) Detected!</strong>' +
                    (uniqPairs.length ? '<button type="button" class="btn btn-sm btn-danger" id="btn-fd-combine-fouling">Combine Fouling Pair(s): ' + esc(uniqPairs.join(', ')) + '</button>' : '') +
                    '</div><ul style="margin:2px 0 0 18px;padding:0;">' +
                    fpList.map(function (fp) { return '<li>' + esc(fp.message) + '</li>'; }).join('') +
                    '</ul></div>';
            }
            var boqBar = '<div style="display:flex;flex-wrap:wrap;gap:14px;align-items:center;justify-content:space-between;padding:7px 10px;margin-bottom:8px;background:#ecfdf5;border:1px solid #a7f3d0;border-radius:6px;font-size:12px;">' +
                '<div style="display:flex;flex-wrap:wrap;gap:14px;">' +
                '<span><strong>Footings:</strong> ' + fr.summary.total + ' (' + fr.summary.isolated + ' Iso, ' + fr.summary.combined + ' Comb)</span>' +
                '<span><strong>Excav.:</strong> ' + fr.boq.excVolM3 + ' m³</span>' +
                '<span><strong>PCC:</strong> ' + fr.boq.pccVolM3 + ' m³</span>' +
                '<span><strong>RCC:</strong> ' + fr.boq.rccVolM3 + ' m³</span>' +
                '<span><strong>Shuttering:</strong> ' + fr.boq.shutAreaM2 + ' m²</span>' +
                '<span><strong>Steel:</strong> ' + fr.boq.steelKg + ' kg</span>' +
                '</div><button type="button" class="btn btn-sm btn-success" id="btn-fd-export-calc">↓ Sample Calc (.xlsx)</button></div>';
            var tbl = '<table class="ds-table"><thead><tr><th>Mark</th><th>Node(s)</th><th>Type</th><th>Col</th><th>L (m) × B (m) × D (mm) ✎</th><th>Crit. L/C</th><th>P serv (kN)</th><th>q max (kN/m²)</th><th>Top X (≥0.12%) ✎</th><th>Top Z (≥0.12%) ✎</th><th>Bot X (≥0.17%) ✎</th><th>Bot Z (≥0.17%) ✎</th><th>1-Way τv/τc</th><th>Punch τvp/τcp</th><th>Steel (kg)</th><th>Status</th><th>Notes / Reset</th></tr></thead><tbody>';
            fr.items.forEach(function (it) {
                var rc = it.status === 'FAIL' ? 'ds-row-err' : (it.status === 'WARN' ? 'ds-row-warn' : (it.isOverride ? 'ds-row-override' : ''));
                var nidKey = String(it.nodeId);
                var lcTip = 'Checked ' + (it.comboCount || 1) + ' L/C(s) — SBC: L/C ' + (it.critLcSbc || it.lc) + ' | Flex: L/C ' + (it.critLcFlex || it.lc) + ' | Shear: L/C ' + (it.critLcShear || it.lc);
                function inpF(fld, val, req) {
                    var ok = val && (val.astProv + 0.5 >= req);
                    return '<input type="text" data-fov="' + fld + '" data-fnid="' + esc(nidKey) + '" value="' + esc(val ? val.label : '') + '" title="Min Ast = ' + req + ' mm²/m (e.g. 12 @ 150 c/c)" style="width:94px;font-size:11px;padding:2px 4px;text-align:center;border:1px solid ' + (ok ? '#cbd5e1' : '#dc2626') + ';border-radius:4px;' + (ok ? '' : 'background:#fef2f2;color:#991b1b;font-weight:700;') + '">';
                }
                function inpSz(fld, val, step, w, ttl) {
                    return '<input type="number" step="' + step + '" data-fov-sz="' + fld + '" data-fnid="' + esc(nidKey) + '" value="' + val + '" title="' + ttl + '" style="width:' + w + 'px;font-size:11px;padding:2px 3px;border:1px solid #cbd5e1;border-radius:4px;text-align:right;">';
                }
                tbl += '<tr class="' + rc + '"><td><strong>' + esc(it.mark) + '</strong></td><td>' + esc(it.nodeId) + '</td><td>' + esc(it.type) + '</td><td>' + esc(it.colLabel) + '</td>' +
                    '<td style="white-space:nowrap;">' + inpSz('L', it.lengthM.toFixed(2), '0.05', 50, 'Footing Length L (m)') + '×' + inpSz('B', it.widthM.toFixed(2), '0.05', 50, 'Footing Width B (m)') + '×' + inpSz('D', it.depthMm, '50', 48, 'Footing Depth D (mm)') + '</td>' +
                    '<td title="' + esc(lcTip) + '"><strong>L/C ' + esc(it.lc) + '</strong></td>' +
                    '<td>' + it.pServKn.toFixed(0) + '</td><td>' + it.qMaxKnM2.toFixed(1) + '/' + it.sbcKnM2 + '</td>' +
                    '<td>' + inpF('topX', it.barsTopX, it.astTopXReq) + '</td>' +
                    '<td>' + inpF('topZ', it.barsTopZ, it.astTopZReq) + '</td>' +
                    '<td>' + inpF('botX', it.barsX, it.astXReq) + '</td>' +
                    '<td>' + inpF('botZ', it.barsZ, it.astZReq) + '</td>' +
                    '<td>' + it.tauV1 + '/' + it.tauC1 + '</td><td>' + it.tauVp + '/' + it.tauCp + '</td>' +
                    '<td><strong>' + it.steelKg.toFixed(1) + '</strong></td><td><strong>' + esc(it.status) + '</strong></td>' +
                    '<td class="left">' + esc(it.notes) + (it.isOverride ? ' <button type="button" class="btn btn-sm" data-fov-rst="' + esc(nidKey) + '" style="padding:1px 5px;font-size:10px;">↺</button>' : '') + '</td></tr>';
            });
            tbl += '</tbody></table>';
            wrap.innerHTML = ctrl + foulHtml + boqBar + tbl;
            wrap.querySelectorAll('[data-fov-sz]').forEach(function (el) {
                el.onchange = function () {
                    var nid = el.getAttribute('data-fnid');
                    var fld = el.getAttribute('data-fov-sz');
                    var v = Number(el.value);
                    if (!isFinite(v) || v <= 0) { renderFootingsTab(wrap, meta); return; }
                    if (!_ui.footingOverrides[nid]) _ui.footingOverrides[nid] = {};
                    _ui.footingOverrides[nid][fld] = v;
                    renderFootingsTab(wrap, meta);
                    toast('Updated footing ' + fld + ' & recalculated bearing, shear, steel, BOQ & fouling checks.', 'info');
                };
            });
            wrap.querySelectorAll('[data-fov]').forEach(function (el) {
                el.onchange = function () {
                    var nid = el.getAttribute('data-fnid');
                    var fld = el.getAttribute('data-fov');
                    if (!_ui.footingOverrides[nid]) _ui.footingOverrides[nid] = {};
                    _ui.footingOverrides[nid][fld] = el.value.trim();
                    if (!el.value.trim()) delete _ui.footingOverrides[nid][fld];
                    renderFootingsTab(wrap, meta);
                    toast('Updated footing R/F & recalculated BOQ/BBS.', 'info');
                };
            });
            wrap.querySelectorAll('[data-fov-rst]').forEach(function (btn) {
                btn.onclick = function () {
                    delete _ui.footingOverrides[btn.getAttribute('data-fov-rst')];
                    renderFootingsTab(wrap, meta);
                };
            });
            if ($('btn-fd-export-calc')) $('btn-fd-export-calc').onclick = exportDetailedCalcXlsx;
            if ($('btn-fd-combine-fouling')) {
                $('btn-fd-combine-fouling').onclick = function () {
                    var existing = (fs.manualPairs || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
                    fpList.forEach(function (fp) { if (fp.pairKey && existing.indexOf(fp.pairKey) === -1) existing.push(fp.pairKey); });
                    _ui.footingSettings = Object.assign({}, fs, { manualPairs: existing.join(', ') });
                    renderFootingsTab(wrap, meta);
                    toast('Combined fouling footing pair(s): ' + existing.join(', '), 'success');
                };
            }
        }
        if ($('btn-fd-run')) $('btn-fd-run').onclick = function () {
            _ui.footingSettings = Object.assign({}, fs, {
                sbcKnM2: Number($('fd-sbc').value) || 180,
                footingDepthM: Number($('fd-depth').value) || 1.8,
                coverMm: Number($('fd-cover').value) || 50,
                pedestalHeightMm: Math.max(0, Number($('fd-ped-h').value) || 0),
                loadCaseMode: $('fd-lc-mode').value || 'auto',
                manualPairs: $('fd-pairs').value || '',
                autoCombineOverlap: Boolean($('fd-auto-comb').checked)
            });
            renderFootingsTab(wrap, meta);
            toast('Footing design recalculated (' + (_ui.footingRes ? _ui.footingRes.summary.total : 0) + ' footings).', 'success');
        };
    }

    function renderSlabsTab(wrap, meta) {
        if (typeof SlabDesign === 'undefined') { wrap.innerHTML = '<div class="ds-empty">Slab design module unavailable.</div>'; return; }
        runExtendedModules();
        var sr = _ui.slabRes;
        if ($('ds-pager')) $('ds-pager').style.display = 'none';
        if (!sr || !sr.panels.length) {
            if (meta) meta.textContent = '0 panels';
            wrap.innerHTML = '<div class="ds-empty">Generate the active RCC building model (Tab 3 / Tab 5) to automatically design all One-Way &amp; Two-Way slab panels (IS 456 Annex D).</div>';
            return;
        }
        if (meta) meta.textContent = sr.summary.total + ' panel(s) · ' + sr.schedule.length + ' mark(s)';
        var boqBar = '<div style="display:flex;flex-wrap:wrap;gap:14px;align-items:center;justify-content:space-between;padding:7px 10px;margin-bottom:8px;background:#eff6ff;border:1px solid #bfdbfe;border-radius:6px;font-size:12px;">' +
            '<div style="display:flex;flex-wrap:wrap;gap:14px;">' +
            '<span><strong>Panels:</strong> ' + sr.summary.total + ' (' + sr.summary.oneWay + ' One-Way, ' + sr.summary.twoWay + ' Two-Way)</span>' +
            '<span><strong>Area:</strong> ' + sr.boq.areaM2 + ' m²</span>' +
            '<span><strong>Concrete:</strong> ' + sr.boq.concM3 + ' m³</span>' +
            '<span><strong>Shuttering:</strong> ' + sr.boq.shutM2 + ' m²</span>' +
            '<span><strong>Steel:</strong> ' + sr.boq.steelKg + ' kg</span>' +
            '<span><strong>PASS/WARN/FAIL:</strong> ' + sr.summary.pass + ' / ' + sr.summary.warn + ' / ' + sr.summary.fail + '</span>' +
            '</div><button type="button" class="btn btn-sm btn-primary" id="btn-sd-export-calc">↓ Sample Calc (.xlsx)</button></div>';
        var tbl = '<table class="ds-table"><thead><tr><th>Mark</th><th>Level</th><th>Panel</th><th>Type</th><th>Edge Case</th><th>lx×ly (m)</th><th>Thk (mm)</th><th>wu (kN/m²)</th><th>Mx+/Mx-</th><th>Main Short ✎</th><th>Dist Long ✎</th><th>Top Extra X ✎</th><th>L/d (Act/Allow)</th><th>Steel (kg)</th><th>Status</th><th>Reason / Notes</th></tr></thead><tbody>';
        sr.panels.forEach(function (p) {
            var rc = p.status === 'FAIL' ? 'ds-row-err' : (p.status === 'WARN' ? 'ds-row-warn' : (p.isOverride ? 'ds-row-override' : ''));
            var pk = p.panelKey || (p.levelName + '|' + p.panelName);
            function inpS(fld, barObj, reqAst) {
                var val = barObj ? barObj.label : '-';
                var ok = (reqAst <= 0) || (barObj && (barObj.astProv + 0.5 >= reqAst));
                return '<input type="text" data-sov="' + fld + '" data-spk="' + esc(pk) + '" value="' + esc(val) + '" title="Req Ast = ' + reqAst + ' mm²/m (e.g. 8 @ 150 c/c)" style="width:92px;font-size:11px;padding:2px 4px;text-align:center;border:1px solid ' + (ok ? '#cbd5e1' : '#dc2626') + ';border-radius:4px;' + (ok ? '' : 'background:#fef2f2;color:#991b1b;font-weight:700;') + '">';
            }
            var noteColor = p.status === 'FAIL' ? '#991b1b' : (p.status === 'WARN' ? '#92400e' : '#166534');
            tbl += '<tr class="' + rc + '"><td><strong>' + esc(p.mark) + '</strong></td><td class="left">' + esc(p.levelName) + '</td><td class="left">' + esc(p.panelName) + '</td>' +
                '<td>' + esc(p.type) + '</td><td class="left">' + esc(p.edgeLabel) + '</td>' +
                '<td>' + p.lxM.toFixed(2) + '×' + p.lyM.toFixed(2) + '</td><td>' + p.thkMm + '</td><td>' + p.wuKnM2.toFixed(2) + '</td>' +
                '<td>' + p.mxPosKnM.toFixed(1) + '/' + p.mxNegKnM.toFixed(1) + '</td>' +
                '<td>' + inpS('mainBar', p.mainBar, p.astMainReq) + '</td>' +
                '<td>' + inpS('distBar', p.distBar, p.astDistReq) + '</td>' +
                '<td>' + inpS('topExtraX', p.topExtraX, p.astTopXReq || 0) + '</td>' +
                '<td>' + p.actualLd + '/' + p.allowLd + '</td><td><strong>' + p.steelKg.toFixed(1) + '</strong></td>' +
                '<td><strong>' + esc(p.status) + '</strong>' + (p.isOverride ? ' <button type="button" class="btn btn-sm" data-sov-rst="' + esc(pk) + '" style="padding:1px 5px;font-size:10px;">↺</button>' : '') + '</td>' +
                '<td class="left" style="white-space:normal;font-size:11px;color:' + noteColor + ';' + (p.status !== 'OK' ? 'font-weight:600;' : '') + '">' + esc(p.notes || 'PASS') + '</td></tr>';
        });
        tbl += '</tbody></table>';
        wrap.innerHTML = boqBar + tbl;
        if ($('btn-sd-export-calc')) $('btn-sd-export-calc').onclick = exportDetailedCalcXlsx;
        wrap.querySelectorAll('[data-sov]').forEach(function (el) {
            el.onchange = function () {
                var pk = el.getAttribute('data-spk');
                var fld = el.getAttribute('data-sov');
                if (!_ui.slabOverrides[pk]) _ui.slabOverrides[pk] = {};
                var v = el.value.trim();
                if (!v && fld !== 'topExtraX') delete _ui.slabOverrides[pk][fld];
                else _ui.slabOverrides[pk][fld] = v;
                renderSlabsTab(wrap, meta);
                toast('Updated slab R/F & recalculated deflection, shear, steel & BOQ.', 'info');
            };
        });
        wrap.querySelectorAll('[data-sov-rst]').forEach(function (btn) {
            btn.onclick = function () {
                delete _ui.slabOverrides[btn.getAttribute('data-sov-rst')];
                renderSlabsTab(wrap, meta);
            };
        });
    }

    function renderComplianceTab(wrap, meta) {
        if (typeof ComplianceChecks === 'undefined') { wrap.innerHTML = '<div class="ds-empty">Compliance module unavailable.</div>'; return; }
        runExtendedModules();
        var cr = _ui.complianceRes;
        if ($('ds-pager')) $('ds-pager').style.display = 'none';
        if (meta) meta.textContent = 'IS 1893:2016 & IS 13920:2016';
        function pill(st) {
            var bg = st === 'OK' ? '#dcfce7;color:#166534' : (st === 'FAIL' ? '#fee2e2;color:#991b1b' : '#f1f5f9;color:#475569');
            return '<span style="padding:2px 8px;border-radius:999px;font-weight:700;font-size:11px;background:' + bg + ';">' + esc(st) + '</span>';
        }
        var d = cr.drift, m = cr.modal, sc = cr.scwb;
        var html = '<div style="display:flex;flex-direction:column;gap:12px;">';
        // 1. Storey Drift
        html += '<div style="border:1px solid #cbd5e1;border-radius:6px;padding:10px;"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;"><strong>1. Storey Drift Check (IS 1893:2016 Cl. 7.11.1 — Limit 0.004 × h)</strong>' + pill(d.status) + '</div>' +
            '<div style="font-size:11.5px;color:#475569;margin-bottom:6px;">' + esc(d.message) + '</div>';
        if (d.available) {
            html += '<table class="ds-table"><thead><tr><th>Storey</th><th>h (m)</th><th>Max X (mm)</th><th>Drift X (mm)</th><th>ΔX/h</th><th>Max Z (mm)</th><th>Drift Z (mm)</th><th>ΔZ/h</th><th>Allow (mm)</th><th>Status</th></tr></thead><tbody>' +
                d.rows.map(function (r) {
                    return '<tr class="' + (r.status === 'FAIL' ? 'ds-row-err' : '') + '"><td>' + esc(r.storey) + '</td><td>' + r.heightM + '</td><td>' + r.dispXMm + '</td><td>' + r.driftXMm + '</td><td>' + r.ratioX + '</td><td>' + r.dispZMm + '</td><td>' + r.driftZMm + '</td><td>' + r.ratioZ + '</td><td>' + r.allowMm + '</td><td><strong>' + r.status + '</strong></td></tr>';
                }).join('') + '</tbody></table>';
        }
        html += '</div>';
        // 2. Modal Mass
        html += '<div style="border:1px solid #cbd5e1;border-radius:6px;padding:10px;"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;"><strong>2. Modal Mass Participation (IS 1893:2016 Cl. 7.7.5.2 — ≥ 90%)</strong>' + pill(m.status) + '</div>' +
            '<div style="font-size:11.5px;color:#475569;margin-bottom:6px;">' + esc(m.message) + '</div>';
        if (m.available) {
            html += '<div style="font-size:12px;"><strong>Modes Parsed:</strong> ' + m.modeCount + ' &nbsp;|&nbsp; <strong>ΣMx:</strong> ' + m.sumX + '% &nbsp;|&nbsp; <strong>ΣMy:</strong> ' + m.sumY + '% &nbsp;|&nbsp; <strong>ΣMz:</strong> ' + m.sumZ + '%</div>';
        }
        html += '</div>';
        // 3. SCWB
        html += '<div style="border:1px solid #cbd5e1;border-radius:6px;padding:10px;"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;"><strong>3. Strong-Column / Weak-Beam Check (IS 13920:2016 Cl. 7.2.1 — ΣMc ≥ 1.4 ΣMb)</strong>' + pill(sc.status) + '</div>' +
            '<div style="font-size:11.5px;color:#475569;margin-bottom:6px;">' + esc(sc.message) + '</div>';
        if (sc.available) {
            html += '<table class="ds-table"><thead><tr><th>Node</th><th>Cols</th><th>Beams</th><th>ΣMc (kNm)</th><th>ΣMb (kNm)</th><th>Ratio ΣMc/ΣMb</th><th>Req.</th><th>Status</th></tr></thead><tbody>' +
                sc.rows.slice(0, 40).map(function (r) {
                    return '<tr class="' + (r.status === 'FAIL' ? 'ds-row-err' : (r.status === 'WARN' ? 'ds-row-warn' : '')) + '"><td>N' + r.nodeId + '</td><td>' + r.colCount + '</td><td>' + r.beamCount + '</td><td>' + r.sumMcKnM + '</td><td>' + r.sumMbKnM + '</td><td><strong>' + r.ratio + '</strong></td><td>' + r.required + '</td><td><strong>' + r.status + '</strong></td></tr>';
                }).join('') + '</tbody></table>';
        }
        html += '</div></div>';
        wrap.innerHTML = html;
    }

    function exportDetailedCalcXlsx() {
        if (typeof DetailedCalcXlsx === 'undefined') { toast('Detailed calculation exporter unavailable.', 'error'); return; }
        runExtendedModules();
        var st = _ctx && _ctx.getState ? _ctx.getState() : null;
        var pObj = st && st.project ? st.project : null;
        var pName = (pObj && pObj.projectName) ? pObj.projectName : 'RCC2STD';
        var base = pName.replace(/[^a-zA-Z0-9_-]+/g, '_');
        var bytes = DetailedCalcXlsx.buildXlsxBytes(pName, pObj, _ui.lastResult, _ui.footingRes, _ui.slabRes);
        var blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a'); a.href = url; a.download = base + '_Foundation_Slab_Calculations.xlsx';
        document.body.appendChild(a); a.click(); document.body.removeChild(a);
        setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
        toast('Exported detailed Foundation & Slab calculation sheet (.xlsx) with live Excel formulas!', 'success');
    }

    function exportStandaloneBbs(format) {
        if (typeof BbsXlsxExport === 'undefined') { toast('BBS export module unavailable.', 'error'); return; }
        runExtendedModules();
        var st = _ctx && _ctx.getState ? _ctx.getState() : null;
        var pName = (st && st.project && st.project.projectName) ? st.project.projectName : 'RCC2STD';
        var base = pName.replace(/[^a-zA-Z0-9_-]+/g, '_');
        if (format === 'csv') {
            var csv = BbsXlsxExport.buildCsv(pName, _ui.lastResult, _ui.footingRes, _ui.slabRes);
            downloadText(base + '_BBS.csv', csv, 'text/csv;charset=utf-8');
            toast('Exported standalone BBS CSV.', 'success');
        } else {
            var bytes = BbsXlsxExport.buildXlsxBytes(pName, _ui.lastResult, _ui.footingRes, _ui.slabRes);
            var blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
            var url = URL.createObjectURL(blob);
            var a = document.createElement('a'); a.href = url; a.download = base + '_BBS.xlsx';
            document.body.appendChild(a); a.click(); document.body.removeChild(a);
            setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
            toast('Exported multi-sheet Excel BBS (.xlsx).', 'success');
        }
    }

    function handleAnlFiles(fileList) {
        var files = Array.prototype.slice.call(fileList || []);
        if (!files.length) return;
        var pending = files.length;
        files.forEach(function (file) {
            var reader = new FileReader();
            reader.onload = function () {
                try {
                    var parsed = DesignSummary.parseAnl(reader.result, file.name);
                    var existIdx = _ui.anlFiles.findIndex(function (f) { return f.name === file.name; });
                    if (existIdx >= 0) _ui.anlFiles[existIdx] = { name: file.name, parsed: parsed, raw: reader.result };
                    else _ui.anlFiles.push({ name: file.name, parsed: parsed, raw: reader.result });
                    toast('Parsed ' + file.name + ': ' + parsed.columns.length + ' col, ' + parsed.beams.length + ' beam blocks.', 'success');
                } catch (err) {
                    toast('Failed to parse ' + file.name + ': ' + err.message, 'error');
                }
                pending--;
                if (pending === 0) {
                    renderAnlFileList();
                    recalculate(false);
                }
            };
            reader.readAsText(file);
        });
    }

    function buildDiaCheckboxes() {
        var bBox = $('ds-beam-dias'), cBox = $('ds-col-dias');
        if (bBox) {
            bBox.innerHTML = [12, 16, 20, 25, 28, 32].map(function (d) {
                return '<label class="ds-dia-lbl"><input type="checkbox" class="ds-beam-dia" value="' + d + '" checked>' + d + '</label>';
            }).join('');
            bBox.querySelectorAll('input').forEach(function (el) { el.onchange = function () { recalculate(false); }; });
        }
        if (cBox) {
            cBox.innerHTML = [12, 16, 20, 25, 28, 32, 36].map(function (d) {
                return '<label class="ds-dia-lbl"><input type="checkbox" class="ds-col-dia" value="' + d + '" checked>' + d + '</label>';
            }).join('');
            cBox.querySelectorAll('input').forEach(function (el) { el.onchange = function () { recalculate(false); }; });
        }
    }

    function bindDropzone(dzId, inputId, handler) {
        var dz = $(dzId), fi = $(inputId);
        if (!dz || !fi) return;
        dz.onclick = function () { fi.value = ''; fi.click(); };
        dz.ondragover = function (e) { e.preventDefault(); dz.classList.add('dragover'); };
        dz.ondragleave = function () { dz.classList.remove('dragover'); };
        dz.ondrop = function (e) {
            e.preventDefault(); dz.classList.remove('dragover');
            if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) handler(e.dataTransfer.files);
        };
        fi.onchange = function () { if (fi.files && fi.files.length) handler(fi.files); };
    }

    global.DesignSummaryUI = {
        init: function (ctx) {
            _ctx = ctx;
            if (_ui.initialized) return;
            _ui.initialized = true;
            buildDiaCheckboxes();

            if ($('ds-geom-active')) $('ds-geom-active').onchange = function () { _ui.geomMode = 'active'; updateSourceInfo(); recalculate(false); };
            if ($('ds-geom-std')) $('ds-geom-std').onchange = function () { _ui.geomMode = 'std'; updateSourceInfo(); recalculate(false); };
            bindDropzone('ds-std-dropzone', 'ds-std-file-input', function (files) { handleStdFile(files[0]); });
            bindDropzone('ds-anl-dropzone', 'ds-anl-file-input', handleAnlFiles);

            if ($('ds-ductile-mode')) $('ds-ductile-mode').onchange = function () {
                var d = $('ds-ductile-mode').value === '1';
                if ($('ds-beam-max-pct')) $('ds-beam-max-pct').value = d ? '2.5' : '4.0';
                if ($('ds-col-max-pct')) $('ds-col-max-pct').value = d ? '4.0' : '6.0';
                recalculate(false);
            };
            if ($('ds-auto-hook')) $('ds-auto-hook').onchange = function () {
                if ($('ds-hook-mm')) $('ds-hook-mm').disabled = $('ds-auto-hook').checked;
                recalculate(false);
            };
            ['ds-cover-beam', 'ds-cover-col', 'ds-agg-size', 'ds-curtailment', 'ds-lap-d', 'ds-lap-mm', 'ds-hook-mm', 'ds-min-margin', 'ds-max-margin', 'ds-beam-max-pct', 'ds-col-max-pct', 'ds-xtie-rule', 'ds-snap-fy', 'ds-dup-policy'].forEach(function (id) {
                var el = $(id);
                if (el) el.onchange = function () { recalculate(false); };
            });

            if ($('btn-ds-view-3d')) $('btn-ds-view-3d').onclick = function () {
                if (!_ui.extGeom) return;
                if (_ctx && _ctx.onViewExtStd3D) _ctx.onViewExtStd3D(_ui.extGeom);
            };
            if ($('btn-ds-recalc')) $('btn-ds-recalc').onclick = function () { recalculate(false); };
            if ($('ds-finalised-chk')) $('ds-finalised-chk').onchange = function () {
                _ui.finalised = Boolean($('ds-finalised-chk').checked);
                if (_ui.finalised) toast('Design marked FINALISED — AutoCAD drawings will use MB/C marks and R/F cross-sections.', 'success');
                else toast('Design unmarked as finalised.', 'info');
                if (_ctx && _ctx.onDesignUpdated) _ctx.onDesignUpdated(_ui.finalised, _ui.lastResult);
            };
            if ($('btn-ds-goto-dwg')) $('btn-ds-goto-dwg').onclick = function () {
                if (!_ui.lastResult) return;
                _ui.finalised = true;
                if ($('ds-finalised-chk')) $('ds-finalised-chk').checked = true;
                if (_ctx && _ctx.onDesignUpdated) _ctx.onDesignUpdated(true, _ui.lastResult);
                if (_ctx && _ctx.switchTab) _ctx.switchTab('drawings');
                toast('Synced finalised MB/C marks & R/F cross-sections to Tab 9 AutoCAD Drawing.', 'success');
            };
            if ($('btn-ds-export-csv')) $('btn-ds-export-csv').onclick = exportActiveCsv;
            if ($('btn-ds-export-bbs-xlsx')) $('btn-ds-export-bbs-xlsx').onclick = function () { exportStandaloneBbs('xlsx'); };
            if ($('btn-ds-export-calc-xlsx')) $('btn-ds-export-calc-xlsx').onclick = exportDetailedCalcXlsx;
            if ($('btn-ds-export-bbs-csv')) $('btn-ds-export-bbs-csv').onclick = function () { exportStandaloneBbs('csv'); };
            if ($('btn-ds-export-report')) $('btn-ds-export-report').onclick = exportReport;
            if ($('btn-ds-clear-anl')) $('btn-ds-clear-anl').onclick = function () {
                if (!_ui.anlFiles.length) return;
                confirmDo('Clear Loaded .ANL Files', 'Remove all loaded STAAD design output files and calculated summaries?', function () {
                    _ui.anlFiles = [];
                    _ui.overrides = { beams: Object.create(null), columns: Object.create(null) };
                    renderAnlFileList();
                    recalculate(false);
                });
            };
            if ($('btn-ds-clear-ov')) $('btn-ds-clear-ov').onclick = function () {
                confirmDo('Reset All Inline Bar Overrides', 'Revert all manually edited beam/column bars and spacings back to code-calculated values?', function () {
                    _ui.overrides = { beams: Object.create(null), columns: Object.create(null) };
                    recalculate(true);
                });
            };

            document.querySelectorAll('.ds-subtab').forEach(function (btn) {
                btn.onclick = function () {
                    _ui.activeSubtab = btn.getAttribute('data-ds-tab');
                    _ui.page = 1;
                    document.querySelectorAll('.ds-subtab').forEach(function (b) { b.classList.toggle('active', b === btn); });
                    renderActiveTable();
                };
            });
            ['ds-filter-level', 'ds-filter-status'].forEach(function (id) {
                var el = $(id);
                if (el) el.onchange = function () { _ui.page = 1; renderActiveTable(); };
            });
            if ($('ds-search')) {
                var sTimer = null;
                $('ds-search').addEventListener('input', function () {
                    clearTimeout(sTimer);
                    sTimer = setTimeout(function () { _ui.page = 1; renderActiveTable(); }, 150);
                });
            }

            renderKpis(null);
            updateToolbarVisibility(_ui.activeSubtab);
            updateSourceInfo();
        },
        onActivate: function () {
            updateSourceInfo();
            if (_ui.anlFiles.length && !_ui.lastResult) recalculate(false);
        },
        isExternalGeomActive: function () {
            return Boolean(_ui.geomMode === 'std' && _ui.extGeom);
        },
        getExternalGeometry: function () {
            return _ui.extGeom;
        },
        getPreviewBundle: function () {
            return (_ui.geomMode === 'std' && _ui.extGeom && DesignSummary.toPreviewBundle)
                ? DesignSummary.toPreviewBundle(_ui.extGeom)
                : null;
        },
        isFinalised: function () {
            return Boolean(_ui.finalised && _ui.lastResult);
        },
        getResult: function () {
            return _ui.lastResult;
        },
        reset: function () {
            _ui.geomMode = 'active';
            _ui.extGeom = null;
            _ui.anlFiles = [];
            _ui.activeSubtab = 'beams';
            _ui.page = 1;
            _ui.finalised = false;
            _ui.overrides = { beams: Object.create(null), columns: Object.create(null) };
            _ui.lastResult = null;
            _ui.footingOverrides = Object.create(null);
            _ui.slabOverrides = Object.create(null);
            _ui.footingRes = null;
            _ui.slabRes = null;
            _ui.complianceRes = null;
            if ($('ds-geom-active')) $('ds-geom-active').checked = true;
            if ($('ds-std-file-status')) $('ds-std-file-status').innerHTML = '';
            if ($('btn-ds-view-3d')) $('btn-ds-view-3d').style.display = 'none';
            if ($('ds-finalised-chk')) { $('ds-finalised-chk').checked = false; $('ds-finalised-chk').disabled = true; }
            if ($('btn-ds-goto-dwg')) $('btn-ds-goto-dwg').disabled = true;
            if ($('btn-ds-export-csv')) $('btn-ds-export-csv').disabled = true;
            if ($('btn-ds-export-report')) $('btn-ds-export-report').disabled = true;
            if ($('ds-search')) $('ds-search').value = '';
            if ($('ds-filter-level')) $('ds-filter-level').value = '';
            if ($('ds-filter-status')) $('ds-filter-status').value = '';
            var badge = $('badge-design-summary');
            if (badge) { badge.textContent = '—'; badge.className = 'nav-badge'; }
            renderAnlFileList();
            renderKpis(null);
            populateLevelFilter(null);
            updateToolbarVisibility(_ui.activeSubtab);
            updateSourceInfo();
            var wrap = $('ds-table-wrap');
            if (wrap) wrap.innerHTML = '<div class="ds-empty">Upload a STAAD.Pro <code>.ANL</code> / <code>.OUT</code> design output file above to generate Beam &amp; Column Design Summaries, BBS, and BOQ.</div>';
            if ($('ds-pager')) $('ds-pager').style.display = 'none';
            if ($('ds-row-meta')) $('ds-row-meta').textContent = '—';
            if (_ctx && _ctx.onDesignUpdated) _ctx.onDesignUpdated(false, null);
        },
        getDesignMap: function () {
            if (!_ui.footingRes) { try { runExtendedModules(); } catch (e) {} }
            var res = _ui.lastResult;
            if (!res) return null;
            var beamMarkByMemberId = Object.create(null);
            var beamDetailsByMark = Object.create(null);
            (res.beamRows || []).forEach(function (b) {
                beamDetailsByMark[b.beamMark] = b;
                String(b.memberIds || '').split(',').forEach(function (tok) {
                    var id = parseInt(tok.trim(), 10);
                    if (isFinite(id)) beamMarkByMemberId[id] = b.beamMark;
                });
            });
            var colMarkByMemberId = Object.create(null);
            var colDetailsByMemberId = Object.create(null);
            (res.columnRows || []).forEach(function (c) {
                colMarkByMemberId[c.memberId] = c.columnMark;
                colDetailsByMemberId[c.memberId] = c;
            });
            return {
                finalised: Boolean(_ui.finalised),
                codeLabel: res.meta ? res.meta.codeLabel : '',
                crossTieRule: (res.settings && res.settings.crossTieRule) || 'alternate',
                beamCount: (res.beamRows || []).length,
                colCount: (res.columnRows || []).length,
                overrideCount: countOverrides(),
                beamMarkByMemberId: beamMarkByMemberId,
                beamDetailsByMark: beamDetailsByMark,
                colMarkByMemberId: colMarkByMemberId,
                colDetailsByMemberId: colDetailsByMemberId,
                footingData: _ui.footingRes || null,
                slabData: _ui.slabRes || null
            };
        },
        getFootingResult: function () { if (!_ui.footingRes) { try { runExtendedModules(); } catch (e) {} } return _ui.footingRes; },
        getSlabResult: function () { if (!_ui.slabRes) { try { runExtendedModules(); } catch (e) {} } return _ui.slabRes; },
        getComplianceResult: function () { return _ui.complianceRes; }
    };
})(typeof window !== 'undefined' ? window : globalThis);
