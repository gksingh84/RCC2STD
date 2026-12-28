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
        activeSubtab: 'beams',    // 'beams' | 'columns' | 'stations' | 'bbs' | 'boq' | 'warnings'
        page: 1,
        finalised: false,
        overrides: { beams: Object.create(null), columns: Object.create(null) },
        lastResult: null,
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
        else if (tab === 'boq') rows = res.boq;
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

    function renderActiveTable() {
        var wrap = $('ds-table-wrap');
        var meta = $('ds-row-meta');
        if (!wrap || !_ui.lastResult) return;
        var tab = _ui.activeSubtab;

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
                    if (existIdx >= 0) _ui.anlFiles[existIdx] = { name: file.name, parsed: parsed };
                    else _ui.anlFiles.push({ name: file.name, parsed: parsed });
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
            updateSourceInfo();
            var wrap = $('ds-table-wrap');
            if (wrap) wrap.innerHTML = '<div class="ds-empty">Upload a STAAD.Pro <code>.ANL</code> / <code>.OUT</code> design output file above to generate Beam &amp; Column Design Summaries, BBS, and BOQ.</div>';
            if ($('ds-pager')) $('ds-pager').style.display = 'none';
            if ($('ds-row-meta')) $('ds-row-meta').textContent = '—';
            if (_ctx && _ctx.onDesignUpdated) _ctx.onDesignUpdated(false, null);
        },
        getDesignMap: function () {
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
                colDetailsByMemberId: colDetailsByMemberId
            };
        }
    };
})(typeof window !== 'undefined' ? window : globalThis);
