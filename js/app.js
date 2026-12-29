/*
 * app.js — Main UI Controller for STAAD Model Generator (Standalone Offline HTML App)
 */
(function () {
    'use strict';

    var TAB_ORDER = [
        'new-project', 'import-docx', 'geometry', 'loadings',
        'preview-3d', 'generate', 'staad-preview', 'design-summary', 'drawings', 'design-doc', 'save-load', 'user-manual'
    ];
    var GEOM_SUBTABS = ['grids', 'levels', 'properties', 'options'];
    var LOAD_SUBTABS = ['dead', 'live', 'wind', 'seismic', 'temperature', 'equipment', 'crane', 'other', 'combs'];
    var LS_KEY = 'staad_model_generator_snapshot_v1';
    var _autosaveTimer = null;
    var _isRestoring = false;
    var _renderDeadLoadCalc = null;
    var _renderLiveLoadCalc = null;
    var _renderWindLoadCalc = null;
    var _renderSeismicLoadCalc = null;
    var _renderTemperatureLoadCalc = null;
    var _renderLoadCombs = null;
    var _renderConcreteDesign = null;

    function persistNow() {
        if (_isRestoring) return;
        try {
            var payload = {
                project: state.project,
                currentTab: state.currentTab,
                currentGeomSubtab: state.currentGeomSubtab || 'grids',
                currentLoadSubtab: state.currentLoadSubtab || 'dead',
                manualStdText: state.manualStdText,
                savedAt: new Date().toISOString()
            };
            localStorage.setItem(LS_KEY, JSON.stringify(payload));
            updateLocalStorageStatus();
        } catch (e) {
            // Silently ignore if localStorage is blocked or full
        }
    }

    function scheduleAutosave() {
        if (_isRestoring) return;
        if (_autosaveTimer) clearTimeout(_autosaveTimer);
        _autosaveTimer = setTimeout(function () {
            _autosaveTimer = null;
            persistNow();
        }, 180);
    }

    function loadPersistedState() {
        try {
            var rawStr = localStorage.getItem(LS_KEY);
            if (!rawStr) return null;
            var parsed = JSON.parse(rawStr);
            if (!parsed || typeof parsed !== 'object') return null;
            if (parsed.project && typeof parsed.project === 'object') {
                return {
                    project: InputManager.normalizeProject(parsed.project),
                    currentTab: TAB_ORDER.indexOf(parsed.currentTab) !== -1 ? parsed.currentTab : (['levels', 'properties', 'options'].indexOf(parsed.currentTab) !== -1 ? parsed.currentTab : 'new-project'),
                    currentGeomSubtab: GEOM_SUBTABS.indexOf(parsed.currentGeomSubtab) !== -1 ? parsed.currentGeomSubtab : 'grids',
                    currentLoadSubtab: LOAD_SUBTABS.indexOf(parsed.currentLoadSubtab) !== -1 ? parsed.currentLoadSubtab : 'dead',
                    manualStdText: (typeof parsed.manualStdText === 'string') ? parsed.manualStdText : null,
                    savedAt: parsed.savedAt || null
                };
            }
            // Backwards compatibility with raw project snapshots
            return {
                project: InputManager.normalizeProject(parsed),
                currentTab: 'new-project',
                savedAt: null
            };
        } catch (e) {
            return null;
        }
    }

    var state = {
        project: InputManager.createSampleProject(),
        currentTab: 'new-project',
        currentGeomSubtab: 'grids',
        currentLoadSubtab: 'dead',
        lastResult: null,
        manualStdText: null,
        staadEditMode: false,
        lastDocxParsed: null,
        searchMatches: [],
        searchIdx: -1,
        undoStack3D: []
    };

    function $(id) { return document.getElementById(id); }

    function escHtml(s) {
        return String(s === null || s === undefined ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function showToast(msg, type) {
        var box = $('toast-container');
        var el = document.createElement('div');
        el.className = 'toast ' + (type || 'info');
        el.textContent = msg;
        box.appendChild(el);
        setTimeout(function () {
            if (el.parentNode) el.parentNode.removeChild(el);
        }, 4000);
    }

    function centerModalBox() {
        var box = $('app-modal-box');
        if (!box) return;
        var w = box.offsetWidth || Math.min(620, window.innerWidth - 40);
        var h = box.offsetHeight || 260;
        var left = Math.max(12, Math.round((window.innerWidth - w) / 2));
        var top = Math.max(12, Math.round((window.innerHeight - h) / 2));
        box.style.left = left + 'px';
        box.style.top = top + 'px';
    }

    function showModal(title, bodyHtml, buttons) {
        // Close the floating Structural Tools pop-up so the modal card is always unobstructed
        var vtp = $('viewer-tools-popup');
        if (vtp) vtp.classList.remove('open');
        $('modal-title').textContent = title;
        $('modal-body').innerHTML = bodyHtml;
        var footer = $('modal-footer');
        footer.innerHTML = '';
        (buttons || [{ label: 'Close', cls: 'btn' }]).forEach(function (b) {
            var btn = document.createElement('button');
            btn.className = b.cls || 'btn';
            btn.textContent = b.label;
            btn.onclick = function () {
                closeModal();
                if (b.onClick) b.onClick();
            };
            footer.appendChild(btn);
        });
        $('app-modal').classList.add('open');
        centerModalBox();
    }

    function closeModal() {
        $('app-modal').classList.remove('open');
    }

    function confirmClear(title, detail, onConfirm) {
        showModal(
            title || 'Confirm Delete',
            '<p style="margin:0;line-height:1.5;">' + escHtml(detail || 'Do you want to delete this data?') + '</p>',
            [
                { label: 'Cancel', cls: 'btn' },
                { label: 'Yes, Delete', cls: 'btn btn-danger', onClick: function () { if (typeof onConfirm === 'function') onConfirm(); } }
            ]
        );
    }

    // Navigation — sub-tab targets ('levels', 'properties', 'options') route cleanly inside Project Geometry!
    function switchGeomSubtab(subId) {
        if (GEOM_SUBTABS.indexOf(subId) === -1) subId = 'grids';
        state.currentGeomSubtab = subId;
        document.querySelectorAll('#geom-main-subtabs .subtab-btn').forEach(function (btn) {
            btn.classList.toggle('active', btn.getAttribute('data-geom-tab') === subId);
        });
        var paneMap = {
            grids: 'geom-pane-grids',
            levels: 'tab-levels',
            properties: 'tab-properties',
            options: 'tab-options'
        };
        Object.keys(paneMap).forEach(function (k) {
            var el = $(paneMap[k]);
            if (el) el.classList.toggle('active', k === subId);
        });
        if (subId === 'options') renderLevelCheckboxes();
        scheduleAutosave();
    }

    function switchLoadSubtab(subId) {
        if (LOAD_SUBTABS.indexOf(subId) === -1) subId = 'dead';
        state.currentLoadSubtab = subId;
        document.querySelectorAll('#load-main-subtabs .subtab-btn').forEach(function (btn) {
            btn.classList.toggle('active', btn.getAttribute('data-load-tab') === subId);
        });
        LOAD_SUBTABS.forEach(function (k) {
            var el = $('load-pane-' + k);
            if (el) el.classList.toggle('active', k === subId);
        });
        if (subId === 'dead' && typeof _renderDeadLoadCalc === 'function') _renderDeadLoadCalc();
        if (subId === 'live' && typeof _renderLiveLoadCalc === 'function') _renderLiveLoadCalc();
        if (subId === 'wind' && typeof _renderWindLoadCalc === 'function') _renderWindLoadCalc();
        if (subId === 'seismic' && typeof _renderSeismicLoadCalc === 'function') _renderSeismicLoadCalc();
        if (subId === 'temperature' && typeof _renderTemperatureLoadCalc === 'function') _renderTemperatureLoadCalc();
        if (subId === 'combs' && typeof _renderLoadCombs === 'function') _renderLoadCombs();
        scheduleAutosave();
    }

    var _openToolsPopupAt = null;
    var _applyToolsPopupFilter = null;
    var _openChangeBeamNodesModal = null;
    function switchTab(tabId) {
        if (tabId === 'levels' || tabId === 'properties' || tabId === 'options') {
            var targetSub = tabId;
            tabId = 'geometry';
            switchGeomSubtab(targetSub);
        }
        if (TAB_ORDER.indexOf(tabId) === -1) return;
        state.currentTab = tabId;
        document.querySelectorAll('.nav-item').forEach(function (el) {
            el.classList.toggle('active', el.getAttribute('data-tab') === tabId);
        });
        document.querySelectorAll('.tab-panel').forEach(function (el) {
            el.classList.toggle('active', el.id === 'tab-' + tabId);
        });

        var idx = TAB_ORDER.indexOf(tabId);
        $('btn-nav-prev').disabled = (idx <= 0);
        $('btn-nav-next').disabled = (idx >= TAB_ORDER.length - 1);

        if (tabId === 'preview-3d') {
            var extBundle = _external3DGeom ? DesignSummary.toPreviewBundle(_external3DGeom) : null;
            if (!extBundle) ensureModelGenerated();
            var ok = ThreePreview.init($('three-container'), $('three-labels'), renderEntityInspector, removeMemberEntity, updateMultiSelectUI, removePlateEntity, updatePickedNodesUI, updateMeasureUI, updatePickedBeamNodesUI);
            if (ok) {
                ThreePreview.onDoubleClickCallback = openMemberRightClickCard;
                ThreePreview.onContextMenuCallback = function (ent, ev) {
                    if (typeof _openToolsPopupAt === 'function') {
                        _openToolsPopupAt(ev ? ev.clientX : undefined, ev ? ev.clientY : undefined);
                    }
                };
                ThreePreview.onPickBeamOrthoCallback = handlePickBeamOrthoSnap;
                ThreePreview.resize();
                if (extBundle) {
                    ThreePreview.updateModel(extBundle.project, extBundle.result, false);
                } else {
                    ThreePreview.updateModel(state.project, state.lastResult, false);
                    if (typeof window.__syncWind3D === 'function') {
                        window.__syncWind3D(ThreePreview.state.visibility.wind ? (ThreePreview.state.windDirection || 'off') : 'off', false);
                    }
                }
            }
            if (extBundle) {
                var bn = $('preview-3d-banner');
                if (bn) {
                    bn.innerHTML = '<div class="alert alert-info mb-2" style="display:flex;justify-content:space-between;align-items:center;gap:12px;">' +
                        '<div><strong>Viewing External .STD:</strong> ' + escHtml(_external3DGeom.sourceName) + ' — ' +
                        extBundle.result.model.nodes.length + ' nodes · ' + extBundle.result.model.members.length + ' members · ' +
                        extBundle.result.model.plates.length + ' plates (' + escHtml(_external3DGeom.unit) + ')</div>' +
                        '<button type="button" class="btn btn-sm btn-primary" id="btn-exit-ext-3d">Return to Project Model</button></div>';
                    var exBtn = $('btn-exit-ext-3d');
                    if (exBtn) exBtn.onclick = function () { _external3DGeom = null; _docSnapshot3D = null; switchTab('preview-3d'); };
                }
            } else {
                update3DBanner();
            }
            renderRemovedMembersList();
            renderRemovedPlatesList();
            renderCustomBeamsList();
            renderCustomPlatesList();
            renderBetaOverridesList();
            renderBayDirOverridesList();
            renderBaySecOverridesList();
            update3DUndoButton();
            updateMultiSelectUI(ThreePreview.initialized ? ThreePreview.getSelectedMembers() : []);
            updatePickedBeamNodesUI(ThreePreview.initialized ? ThreePreview.getBeamNodes() : []);
            updatePickedNodesUI(ThreePreview.initialized ? ThreePreview.getPickedNodes() : []);
        } else if (tabId === 'design-summary') {
            ensureModelGenerated();
            if (window.DesignSummaryUI) window.DesignSummaryUI.onActivate();
        } else if (tabId === 'drawings') {
            ensureModelGenerated();
            renderDrawingsTabSummary();
        } else if (tabId === 'design-doc') {
            ensureModelGenerated();
            renderDesignDocPreview();
        } else if (tabId === 'user-manual') {
            if (window.UserManualUI) window.UserManualUI.render();
        } else if (tabId === 'staad-preview') {
            ensureModelGenerated();
            renderStaadPreview();
        } else if (tabId === 'generate') {
            ensureModelGenerated();
            if (typeof _renderConcreteDesign === 'function') _renderConcreteDesign();
            renderGenerateTab();
        } else if (tabId === 'geometry') {
            switchGeomSubtab(state.currentGeomSubtab || 'grids');
        } else if (tabId === 'loadings') {
            switchLoadSubtab(state.currentLoadSubtab || 'dead');
            if (typeof _renderDeadLoadCalc === 'function') _renderDeadLoadCalc();
            if (typeof _renderLiveLoadCalc === 'function') _renderLiveLoadCalc();
        }
        scheduleAutosave();
    }

    function updateSecReleaseSummary() {
        var el = $('opt-sec-release-summary');
        if (!el) return;
        var res = state.lastResult;
        var mr = res && res.model && res.model.memberReleases;
        var secCnt = (res && res.model && res.model.members)
            ? res.model.members.filter(function (m) { return m.kind === 'secondary_beam'; }).length
            : 0;
        if (!state.project.options.releaseSecondaryBeams) {
            el.innerHTML = '<span style="color:var(--text-muted);">Disabled — no <code>MEMBER RELEASE</code> commands will be emitted.</span>';
        } else if (!mr || (mr.startIds.length === 0 && mr.endIds.length === 0)) {
            el.innerHTML = '<span style="color:#b45309;font-weight:600;">0 releases emitted</span> (' + secCnt + ' secondary beam segment(s)). Ensure at least one DOF (MY/MZ) is checked and beam arrangement creates secondary beams.';
        } else {
            var scTxt = mr.scope === 'outer_ends' ? 'Outer Ends of Continuous Lines'
                : (mr.scope === 'each_bay_ends' ? 'Per-Bay Ends' : 'All Segments');
            el.innerHTML = '<span style="color:#15803d;font-weight:600;">Active in .STD:</span> ' +
                '<strong>' + mr.startIds.length + ' START</strong> (' + escHtml(mr.startDofs.join(' ') || 'none') + ') + ' +
                '<strong>' + mr.endIds.length + ' END</strong> (' + escHtml(mr.endDofs.join(' ') || 'none') + ') ' +
                'out of ' + secCnt + ' secondary beam segment(s) · <em>' + scTxt + '</em>.' +
                (mr.scope === 'outer_ends' && secCnt > mr.startIds.length + mr.endIds.length ? ' <span style="color:var(--text-muted);">(Interior continuous nodes stay rigid; pick "Per-Bay Ends" to release at every main beam.)</span>' : '');
        }
    }

    function ensureModelGenerated() {
        state.lastResult = StaadGenerator.buildModel(state.project);
        updateGlobalStatus();
        updateSecReleaseSummary();
        scheduleAutosave();
    }

    // Render all form fields from state.project
    function renderAllFromProject() {
        var p = state.project;
        var uShort = Geometry.unitShort(p.lengthUnit);
        var fShort = Geometry.forceShort(p.forceUnit);

        document.querySelectorAll('.len-unit-label').forEach(function (el) { el.textContent = uShort; });
        if ($('load-force-unit-label')) $('load-force-unit-label').textContent = fShort;
        $('mat-e-unit').textContent = fShort + '/' + uShort + '²';
        $('mat-density-unit').textContent = fShort + '/' + uShort + '³';
        if ($('mat-slab-zero-density-unit')) $('mat-slab-zero-density-unit').textContent = fShort + '/' + uShort + '³';
        $('mat-e-hint').textContent = (p.lengthUnit === 'METER' && p.forceUnit === 'KN')
            ? 'Example (M25 per IS 456): 25000 N/mm² = 2.5E+07 kN/m²'
            : (p.lengthUnit === 'METER' && p.forceUnit === 'MTON')
                ? 'Example (M25 per IS 456): 25000 N/mm² ≈ 2.5493E+06 MT/m² (STAAD MTON = 1000 kgf)'
                : 'Current unit: ' + fShort + '/' + uShort + '² (auto-converts when switching units)';

        // Tab 1: Project Info
        $('proj-name').value = p.projectName || '';
        $('proj-building').value = p.buildingName || '';
        $('proj-unit-no').value = p.unitNumber || '';
        $('proj-length-unit').value = p.lengthUnit;
        $('proj-force-unit').value = p.forceUnit;
        $('proj-filename').value = p.outputFileName || 'structural_model.std';
        $('proj-description').value = p.description || '';
        $('export-std-filename').value = p.outputFileName || 'structural_model.std';
        $('save-json-filename').value = (p.outputFileName || 'project').replace(/\.std$/i, '') + '.json';

        // Tab 3: Geometry
        $('geom-x-mode').value = p.geometry.xMode || 'uniform';
        $('geom-z-mode').value = p.geometry.zMode || 'uniform';
        $('geom-length-x').value = valOrEmpty(p.geometry.lengthX);
        $('geom-intervals-x').value = valOrEmpty(p.geometry.intervalsX);
        $('geom-length-z').value = valOrEmpty(p.geometry.lengthZ);
        $('geom-intervals-z').value = valOrEmpty(p.geometry.intervalsZ);
        $('geom-custom-x').value = p.geometry.customSpacingsX || '';
        if ($('geom-x-prefix')) $('geom-x-prefix').value = (p.geometry.xPrefix !== undefined && p.geometry.xPrefix !== null) ? p.geometry.xPrefix : 'X';
        if ($('geom-z-prefix')) $('geom-z-prefix').value = (p.geometry.zPrefix !== undefined && p.geometry.zPrefix !== null) ? p.geometry.zPrefix : 'Z';
        if ($('geom-x-labels')) $('geom-x-labels').value = p.geometry.customXLabels || '';
        if ($('geom-z-labels')) $('geom-z-labels').value = p.geometry.customZLabels || '';
        $('geom-custom-z').value = p.geometry.customSpacingsZ || '';
        updateGeometryUI();
        renderAddGridsTables();
        renderExtraColsTable();
        renderColHeightsTable();
        renderRaisedZonesTable();
        renderSlabOpeningsTable();

        // Tab 4: Levels
        renderLevelsTable();

        // Tab 5: Properties
        $('col-dim-x').value = valOrEmpty(p.column.dimX);
        $('col-dim-z').value = valOrEmpty(p.column.dimZ);
        $('col-section-type').value = p.column.sectionType || 'PRISMATIC';
        $('col-orientation').value = p.column.orientation || '';
        $('col-orientation').classList.toggle('missing-field', !p.column.orientation);
        renderColumnAxisDiagram();
        renderBeamsPropTable();
        renderExtraBeamsTable();
        renderExtraSlabsTable();
        renderOverridesTables();

        // Slabs
        $('slab-modelling-mode').value = p.slabs.mode || '';
        $('slab-modelling-mode').classList.toggle('missing-field', !p.slabs.mode);
        $('slab-mesh-size').value = valOrEmpty(p.slabs.meshSize);
        $('slab-floor-thk').value = valOrEmpty(p.slabs.floorThickness);
        $('slab-roof-thk').value = valOrEmpty(p.slabs.roofThickness);
        $('slab-split-beams').checked = (p.slabs.splitBeamsAtMesh !== false);
        updateSlabModeUI();

        // Materials
        $('mat-name').value = p.materials.name || '';
        $('mat-name').classList.toggle('missing-field', !p.materials.name);
        $('mat-e').value = valOrEmpty(p.materials.e);
        $('mat-e').classList.toggle('missing-field', !(Number(p.materials.e) > 0));
        $('mat-poisson').value = valOrEmpty(p.materials.poisson);
        $('mat-poisson').classList.toggle('missing-field', p.materials.poisson === null || p.materials.poisson === '');
        $('mat-density').value = valOrEmpty(p.materials.density);
        $('mat-density').classList.toggle('missing-field', !(Number(p.materials.density) > 0));
        $('mat-alpha').value = valOrEmpty(p.materials.alpha);
        $('mat-damp').value = valOrEmpty(p.materials.damping);
        if ($('mat-slab-zero-en')) $('mat-slab-zero-en').checked = (p.materials.assignZeroDensityToSlabs !== false);
        if ($('mat-slab-zero-name')) $('mat-slab-zero-name').value = p.materials.slabMatName || '';
        if ($('mat-slab-zero-density')) $('mat-slab-zero-density').value = valOrEmpty(p.materials.slabMatDensity);

        // Tab 6: Options
        $('opt-scope-preset').value = p.options.scopePreset || 'custom';
        $('opt-gen-columns').checked = Boolean(p.options.genColumns);
        $('opt-gen-main-beams').checked = Boolean(p.options.genMainBeams);
        $('opt-gen-sec-beams').checked = Boolean(p.options.genSecBeams);
        $('opt-include-plinth-sec').checked = Boolean(p.options.includePlinthSecondaryBeams);
        $('opt-include-plinth-sec').disabled = !p.options.genSecBeams;
        if ($('opt-auto-frame-add-cols')) $('opt-auto-frame-add-cols').checked = (p.options.autoFrameAdditionalCols !== false);
        $('opt-gen-supports').checked = Boolean(p.options.genSupports);
        $('opt-include-job-info').checked = (p.options.includeJobInfo !== false);
        $('opt-support-type').value = p.options.supportType || '';
        $('opt-support-type').classList.toggle('missing-field', !p.options.supportType && p.options.genSupports);
        $('opt-custom-support-panel').style.display = (p.options.supportType === 'CUSTOM') ? 'block' : 'none';
        document.querySelectorAll('.sup-rel').forEach(function (cb) {
            cb.checked = (p.options.supportReleases || []).indexOf(cb.value) !== -1;
        });
        $('opt-beam-arrangement').value = p.options.beamArrangement || '';
        $('opt-beam-arrangement').classList.toggle('missing-field', !p.options.beamArrangement);
        if ($('opt-auto-sec-tie')) $('opt-auto-sec-tie').value = (p.options.autoSecTieBreaker === 'Z') ? 'Z' : 'X';
        $('beam-arrangement-note').textContent = (p.options.beamArrangement === 'sec_auto_is456')
            ? 'IS 456 Annex D auto mode: Normal (<= 5 kN/m²) assumed if no Live Load entered; automatically revises to Heavy (> 5 kN/m²) once LL is entered in Tab 4.'
            : ((p.options.beamArrangement === 'sec_along_x' || p.options.beamArrangement === 'sec_along_z' || p.options.beamArrangement === 'sec_larger_span_auto')
                ? 'Fixed mode: places secondary beams in EVERY bay regardless of lx/ly size. Select "Auto (IS 456 lx / ly Criteria)" above to apply the spacing & count rules automatically.'
                : (p.options.beamArrangementNote || ''));
        $('opt-sec-count').value = p.options.secondaryCountPerBay !== undefined ? p.options.secondaryCountPerBay : 1;
        $('opt-sec-count').disabled = (p.options.beamArrangement === 'sec_auto_is456');
        renderLevelSecCountTable();
        renderAutoSecAuditTable();
        $('opt-split-main-at-sec').value = (p.options.splitMainAtSecondary === false) ? 'no' : 'yes';
        if ($('opt-gen-groups')) $('opt-gen-groups').checked = (p.options.generateGroups !== false);
        if ($('opt-release-sec-beams')) {
            $('opt-release-sec-beams').checked = Boolean(p.options.releaseSecondaryBeams);
            if ($('opt-sec-release-controls')) $('opt-sec-release-controls').style.display = p.options.releaseSecondaryBeams ? 'block' : 'none';
            if ($('opt-sec-release-scope')) $('opt-sec-release-scope').value = p.options.secBeamReleaseScope || 'outer_ends';
            var sRel = Array.isArray(p.options.secBeamReleaseStart) ? p.options.secBeamReleaseStart : ['MY', 'MZ'];
            var eRel = Array.isArray(p.options.secBeamReleaseEnd) ? p.options.secBeamReleaseEnd : ['MY', 'MZ'];
            document.querySelectorAll('.sec-rel-start-cb').forEach(function (cb) { cb.checked = sRel.indexOf(cb.value) !== -1; });
            document.querySelectorAll('.sec-rel-end-cb').forEach(function (cb) { cb.checked = eRel.indexOf(cb.value) !== -1; });
        }
        $('opt-start-node').value = p.options.startNodeId || 1;
        $('opt-start-member').value = p.options.startMemberId || 1;
        $('opt-plate-mode').value = p.options.plateNumberingMode || 'auto_after_member';
        $('opt-start-plate').value = p.options.startPlateId || 1;
        $('opt-start-plate').disabled = (p.options.plateNumberingMode !== 'manual');
        $('opt-node-inc').value = p.options.nodeIncrement || 1;
        $('opt-member-order').value = p.options.memberOrder || 'columns_first';
        $('opt-exclude-cols').value = p.options.excludeColumns || '';
        $('opt-exclude-beams').value = p.options.excludeBeams || '';
        $('opt-level-filter-wrap').style.display = (p.options.scopePreset === 'selected_levels') ? 'block' : 'none';
        renderLevelCheckboxes();
        renderManualBeamsTable();
        if (typeof _renderDeadLoadCalc === 'function') _renderDeadLoadCalc();
        if (typeof _renderLiveLoadCalc === 'function') _renderLiveLoadCalc();
        if (typeof _renderWindLoadCalc === 'function') _renderWindLoadCalc();
        if (typeof _renderSeismicLoadCalc === 'function') _renderSeismicLoadCalc();
        if (typeof _renderLoadCombs === 'function') _renderLoadCombs();
        if (typeof _renderConcreteDesign === 'function') _renderConcreteDesign();

        // Sample banner
        renderSampleBanner();
        // Rebuild analytical model for accurate live status/badges
        ensureModelGenerated();
        renderOverviewStats();
        updateLocalStorageStatus();
        updateFolderUI();
    }

    function valOrEmpty(v) {
        return (v === null || v === undefined) ? '' : v;
    }

    function updateSlabModeUI() {
        var mode = state.project.slabs.mode;
        var isMesh = (mode === 'plates');
        $('slab-mesh-size').disabled = !isMesh;
        $('slab-split-beams').disabled = !isMesh;
        var hint = $('slab-mesh-hint');
        if (hint) {
            hint.textContent = mode === 'panels'
                ? 'Not used in Panel mode — 1 plate is created directly between main & secondary beams.'
                : 'Used only in Meshed Plate mode; aligns mesh lines with secondary beams.';
        }
    }

    function renderSampleBanner() {
        var box = $('sample-review-banner');
        var prog = InputManager.computeProgress(state.project);
        var pending = prog.checks.filter(function (c) { return !c.ok; });
        if (pending.length === 0) {
            box.innerHTML = '<div class="alert alert-success"><div>✅</div><div><strong>All required structural inputs and engineering selections are confirmed.</strong> You can inspect the 3D preview, review the STAAD commands, and export your <code>.STD</code> file.</div></div>';
            return;
        }
        var items = pending.map(function (c) { return '<li>' + escHtml(c.label) + '</li>'; }).join('');
        box.innerHTML = '<div class="alert alert-warning">' +
            '<div>⚠️</div>' +
            '<div style="flex:1;"><strong>Pending Confirmations (' + pending.length + '):</strong> This application never makes silent engineering assumptions. Please review and confirm the following before exporting a final STAAD.Pro file:' +
            '<ul style="margin:6px 0 8px 18px;padding:0;">' + items + '</ul>' +
            '<div class="btn-group">' +
            '<button class="btn btn-sm btn-warning" id="btn-quick-confirm-demo">Review &amp; Apply Typical RCC Selections (Interactive)</button>' +
            '</div></div></div>';
        var btn = $('btn-quick-confirm-demo');
        if (btn) btn.onclick = openConfirmTypicalModal;
    }

    function openConfirmTypicalModal() {
        showModal(
            'Confirm Engineering Selections Explicitly',
            '<p>Review the values below. Clicking <strong>Apply Selections</strong> writes these explicit choices into your project (you can edit any of them anytime):</p>' +
            '<table class="data-table"><thead><tr><th>Parameter</th><th>Value to Apply</th></tr></thead><tbody>' +
            '<tr><td>Column Orientation</td><td><code>BETA = 0°</code> (Dim X along Global X, Dim Z along Global Z)</td></tr>' +
            '<tr><td>Beam Arrangement</td><td>Main + 1 Secondary Beam per bay along larger span</td></tr>' +
            '<tr><td>Slab Modelling</td><td>Enabled — Plate Mesh (1.25 m target size, split beams at mesh)</td></tr>' +
            '<tr><td>Foundation Supports</td><td><code>FIXED</code> at Founding Level</td></tr>' +
            '<tr><td>Material Constants</td><td>M25 Reference (IS 456): E = 25000 N/mm², ν = 0.17, Density = 25 kN/m³, α = 1e-5 /°C</td></tr>' +
            '</tbody></table>' +
            '<p class="hint mt-2">Unspecified optional levels (e.g. blank Tie Beam levels) remain disabled and are NOT generated.</p>',
            [
                { label: 'Cancel', cls: 'btn' },
                {
                    label: 'Apply Selections',
                    cls: 'btn btn-primary',
                    onClick: function () {
                        var p = state.project;
                        p.column.orientation = '0';
                        p.options.beamArrangement = 'sec_auto_is456';
                        p.options.secondaryCountPerBay = 1;
                        p.options.supportType = 'FIXED';
                        p.slabs.mode = 'plates';
                        p.slabs.meshSize = p.lengthUnit === 'MILLIMETER' ? 1250 : 1.25;
                        p.slabs.splitBeamsAtMesh = true;
                        p.options.includePlinthSecondaryBeams = false;
                        p.materials = InputManager.getMaterialPreset('M25', p.lengthUnit, p.forceUnit);
                        renderAllFromProject();
                        showToast('Explicit engineering selections applied. Model regenerated.', 'success');
                    }
                }
            ]
        );
    }

    // Geometry UI & SVG Plan
    function updateGeometryUI() {
        var g = state.project.geometry;
        var uShort = Geometry.unitShort(state.project.lengthUnit);

        $('geom-x-uniform-panel').style.display = (g.xMode === 'uniform') ? 'block' : 'none';
        $('geom-x-custom-panel').style.display = (g.xMode === 'custom') ? 'block' : 'none';
        $('geom-z-uniform-panel').style.display = (g.zMode === 'uniform') ? 'block' : 'none';
        $('geom-z-custom-panel').style.display = (g.zMode === 'custom') ? 'block' : 'none';

        if (g.xMode === 'uniform' && Number(g.lengthX) > 0 && Number(g.intervalsX) >= 1) {
            $('geom-spacing-x').value = Geometry.round(Number(g.lengthX) / Number(g.intervalsX), 4);
        } else {
            $('geom-spacing-x').value = '';
        }
        if (g.zMode === 'uniform' && Number(g.lengthZ) > 0 && Number(g.intervalsZ) >= 1) {
            $('geom-spacing-z').value = Geometry.round(Number(g.lengthZ) / Number(g.intervalsZ), 4);
        } else {
            $('geom-spacing-z').value = '';
        }

        var grid = Geometry.buildGrid(state.project);
        $('geom-x-count').textContent = grid.xCoords.length;
        $('geom-z-count').textContent = grid.zCoords.length;

        $('geom-x-coords').innerHTML = grid.xCoords.length
            ? grid.xCoords.map(function (c, i) { return '<span class="coord-chip">X' + (i + 1) + ': ' + c + ' ' + uShort + '</span>'; }).join('')
            : '<span class="text-muted">Enter valid X dimensions</span>';

        $('geom-z-coords').innerHTML = grid.zCoords.length
            ? grid.zCoords.map(function (c, i) { return '<span class="coord-chip">Z' + (i + 1) + ': ' + c + ' ' + uShort + '</span>'; }).join('')
            : '<span class="text-muted">Enter valid Z dimensions</span>';

        $('grid-summary-label').textContent = (grid.xCoords.length && grid.zCoords.length)
            ? (grid.totalX + ' × ' + grid.totalZ + ' ' + uShort + ' | ' + grid.bays.length + ' bays | ' + (grid.xCoords.length * grid.zCoords.length) + ' grid intersections')
            : '';

        renderGridPlanSvg(grid);
        populateQuickColDropdowns(grid);
    }

    function populateQuickColDropdowns(grid) {
        var selX = $('quick-col-x');
        var selZ = $('quick-col-z');
        if (!selX || !selZ) return;
        var prevX = selX.value;
        var prevZ = selZ.value;
        var u = Geometry.unitShort(state.project.lengthUnit);
        var xOpts = [];
        grid.xCoords.forEach(function (c, i) {
            xOpts.push('<option value="' + c + '|' + escHtml(grid.xLabels[i]) + '">' + escHtml(grid.xLabels[i]) + ' (' + c + ' ' + u + ')</option>');
        });
        (grid.addXGrids || []).forEach(function (ag) {
            xOpts.push('<option value="' + ag.coord + '|' + escHtml(ag.label) + '">★ ' + escHtml(ag.label) + ' (' + ag.coord + ' ' + u + ')</option>');
        });
        var zOpts = [];
        grid.zCoords.forEach(function (c, i) {
            zOpts.push('<option value="' + c + '|' + escHtml(grid.zLabels[i]) + '">' + escHtml(grid.zLabels[i]) + ' (' + c + ' ' + u + ')</option>');
        });
        (grid.addZGrids || []).forEach(function (ag) {
            zOpts.push('<option value="' + ag.coord + '|' + escHtml(ag.label) + '">★ ' + escHtml(ag.label) + ' (' + ag.coord + ' ' + u + ')</option>');
        });
        selX.innerHTML = xOpts.join('');
        selZ.innerHTML = zOpts.join('');
        if (prevX && selX.querySelector('option[value="' + prevX + '"]')) selX.value = prevX;
        else if (grid.addXGrids && grid.addXGrids.length > 0) selX.value = grid.addXGrids[0].coord + '|' + grid.addXGrids[0].label;
        if (prevZ && selZ.querySelector('option[value="' + prevZ + '"]')) selZ.value = prevZ;
        else if (grid.addZGrids && grid.addZGrids.length > 0) selZ.value = grid.addZGrids[0].coord + '|' + grid.addZGrids[0].label;
    }

    function renderAddGridsTables() {
        function bindAxis(tableSelector, axisKey, defaultPrefix) {
            var tbody = document.querySelector(tableSelector + ' tbody');
            if (!tbody) return;
            tbody.innerHTML = '';
            var list = state.project.geometry[axisKey] || [];
            if (list.length === 0) {
                var emptyTr = document.createElement('tr');
                emptyTr.innerHTML = '<td colspan="3" class="text-muted" style="font-size:11.5px;text-align:center;">No additional grids added.</td>';
                tbody.appendChild(emptyTr);
                return;
            }
            list.forEach(function (ag, idx) {
                var tr = document.createElement('tr');
                tr.innerHTML =
                    '<td><input type="text" data-f="label" value="' + escHtml(ag.label || '') + '" placeholder="' + defaultPrefix + (idx + 1) + '"></td>' +
                    '<td><input type="number" step="0.001" data-f="coord" value="' + valOrEmpty(ag.coord) + '"></td>' +
                    '<td><button class="btn btn-sm btn-danger">✕</button></td>';
                tr.querySelector('button').onclick = function () {
                    state.project.geometry[axisKey].splice(idx, 1);
                    renderAddGridsTables();
                    updateGeometryUI();
                    ensureModelGenerated();
                    renderOverviewStats();
                };
                tr.querySelectorAll('input').forEach(function (inp) {
                    inp.oninput = function () {
                        var f = inp.getAttribute('data-f');
                        ag[f] = (f === 'coord') ? (inp.value === '' ? null : Number(inp.value)) : inp.value;
                        updateGeometryUI();
                        ensureModelGenerated();
                        renderOverviewStats();
                    };
                });
                tbody.appendChild(tr);
            });
        }
        bindAxis('#add-x-grids-table', 'additionalXGrids', 'AX');
        bindAxis('#add-z-grids-table', 'additionalZGrids', 'AZ');
    }

    function toggleAdditionalColumnAt(x, z, label, forceAddOnly) {
        if (!Array.isArray(state.project.options.additionalColumns)) {
            state.project.options.additionalColumns = [];
        }
        var list = state.project.options.additionalColumns;
        var rx = Geometry.round(Number(x), 4);
        var rz = Geometry.round(Number(z), 4);
        var matchIdx = list.findIndex(function (ac) {
            return Math.abs(Number(ac.x) - rx) < 1e-4 && Math.abs(Number(ac.z) - rz) < 1e-4;
        });
        if (matchIdx !== -1) {
            if (forceAddOnly) {
                showToast('An additional column already exists at (' + rx + ', ' + rz + ').', 'warning');
                return;
            }
            var removed = list.splice(matchIdx, 1)[0];
            renderExtraColsTable();
            updateGeometryUI();
            ensureModelGenerated();
            renderOverviewStats();
            showToast('Removed additional column ' + (removed.label || '') + '.', 'info');
            return;
        }
        var g = Geometry.buildGrid(state.project);
        var minY = g.activeLevels.length ? g.activeLevels[0].elevation : 0;
        var maxY = g.activeLevels.length ? g.activeLevels[g.activeLevels.length - 1].elevation : 0;
        var lbl = label || ('AC-' + (list.length + 1));
        list.push({
            id: InputManager.uid('acol'),
            label: lbl,
            x: rx,
            z: rz,
            baseElevation: minY,
            topElevation: maxY,
            dimX: Number(state.project.column.dimX) || 400,
            dimZ: Number(state.project.column.dimZ) || 700,
            beta: state.project.column.orientation === '90' ? 90 : 0,
            hasSupport: true
        });
        renderExtraColsTable();
        updateGeometryUI();
        ensureModelGenerated();
        renderOverviewStats();
        showToast('Added additional column ' + lbl + ' at (' + rx + ', ' + rz + ').', 'success');
    }

    function renderGridPlanSvg(grid) {
        var wrap = $('grid-plan-svg');
        if (!grid.xCoords.length || !grid.zCoords.length || grid.totalX <= 0 || grid.totalZ <= 0) {
            wrap.innerHTML = '<div class="text-muted">Enter positive Building Length X, Width Z, and Grid Intervals to preview grid layout.</div>';
            return;
        }
        if (wrap && typeof wrap._applyPlanZoom === 'function') setTimeout(wrap._applyPlanZoom, 0);
        var extraCols = (state.project.options && state.project.options.additionalColumns) || [];
        var addXGrids = grid.addXGrids || [];
        var addZGrids = grid.addZGrids || [];
        var minX = 0, maxX = grid.totalX, minZ = 0, maxZ = grid.totalZ;
        addXGrids.forEach(function (ag) {
            if (ag.coord < minX) minX = ag.coord;
            if (ag.coord > maxX) maxX = ag.coord;
        });
        addZGrids.forEach(function (ag) {
            if (ag.coord < minZ) minZ = ag.coord;
            if (ag.coord > maxZ) maxZ = ag.coord;
        });
        extraCols.forEach(function (ac) {
            var ax = Number(ac.x), az = Number(ac.z);
            if (isFinite(ax)) { if (ax < minX) minX = ax; if (ax > maxX) maxX = ax; }
            if (isFinite(az)) { if (az < minZ) minZ = az; if (az > maxZ) maxZ = az; }
        });
        var spanX = Math.max(maxX - minX, 1);
        var spanZ = Math.max(maxZ - minZ, 1);
        var W = 680, H = 280, pad = 46;
        var sx = (W - pad * 2) / spanX;
        var sz = (H - pad * 2) / spanZ;
        var s = Math.min(sx, sz);
        var drawW = spanX * s;
        var drawH = spanZ * s;
        var ox = (W - drawW) / 2 - minX * s;
        var oy = (H - drawH) / 2 - minZ * s;
        var mainW = grid.totalX * s;
        var mainH = grid.totalZ * s;
        var envTop = oy + minZ * s;
        var envBot = oy + maxZ * s;
        var envLeft = ox + minX * s;
        var envRight = ox + maxX * s;

        var parts = ['<svg width="100%" viewBox="0 0 ' + W + ' ' + H + '" style="max-width:740px;font-family:monospace;">'];
        // Main building footprint fill
        parts.push('<rect x="' + ox + '" y="' + oy + '" width="' + mainW + '" height="' + mainH + '" fill="#eff6ff" stroke="#93c5fd" stroke-width="1"/>');

        // Main X lines
        grid.xCoords.forEach(function (xc, i) {
            var px = ox + xc * s;
            parts.push('<line x1="' + px + '" y1="' + (envTop - 8) + '" x2="' + px + '" y2="' + (envBot + 8) + '" stroke="#334155" stroke-dasharray="4 3" stroke-width="1"/>');
            parts.push('<text x="' + px + '" y="' + (envTop - 14) + '" text-anchor="middle" font-size="10" font-weight="bold" fill="#1e40af">' + escHtml(grid.xLabels[i]) + '</text>');
            parts.push('<text x="' + px + '" y="' + (envBot + 22) + '" text-anchor="middle" font-size="9" fill="#475569">' + xc + '</text>');
        });
        // Main Z lines
        grid.zCoords.forEach(function (zc, i) {
            var py = oy + zc * s;
            parts.push('<line x1="' + (envLeft - 8) + '" y1="' + py + '" x2="' + (envRight + 8) + '" y2="' + py + '" stroke="#334155" stroke-dasharray="4 3" stroke-width="1"/>');
            parts.push('<text x="' + (envLeft - 14) + '" y="' + (py + 3) + '" text-anchor="end" font-size="10" font-weight="bold" fill="#1e40af">' + escHtml(grid.zLabels[i]) + '</text>');
            parts.push('<text x="' + (envRight + 12) + '" y="' + (py + 3) + '" text-anchor="start" font-size="9" fill="#475569">' + zc + '</text>');
        });

        // Additional X lines (purple dashed) — aligned on exact same baseline as main X labels
        addXGrids.forEach(function (ag) {
            var px = ox + ag.coord * s;
            parts.push('<line x1="' + px + '" y1="' + (envTop - 8) + '" x2="' + px + '" y2="' + (envBot + 8) + '" stroke="#7c3aed" stroke-dasharray="5 3" stroke-width="1.3"/>');
            parts.push('<text x="' + px + '" y="' + (envTop - 14) + '" text-anchor="middle" font-size="10" font-weight="bold" fill="#6d28d9">' + escHtml(ag.label) + '</text>');
            parts.push('<text x="' + px + '" y="' + (envBot + 22) + '" text-anchor="middle" font-size="9" fill="#7c3aed">' + ag.coord + '</text>');
        });
        // Additional Z lines (purple dashed)
        addZGrids.forEach(function (ag) {
            var py = oy + ag.coord * s;
            parts.push('<line x1="' + (envLeft - 8) + '" y1="' + py + '" x2="' + (envRight + 8) + '" y2="' + py + '" stroke="#7c3aed" stroke-dasharray="5 3" stroke-width="1.3"/>');
            parts.push('<text x="' + (envLeft - 14) + '" y="' + (py + 3) + '" text-anchor="end" font-size="10" font-weight="bold" fill="#6d28d9">' + escHtml(ag.label) + '</text>');
            parts.push('<text x="' + (envRight + 12) + '" y="' + (py + 3) + '" text-anchor="start" font-size="9" fill="#7c3aed">' + ag.coord + '</text>');
        });

        // Main intersections (clickable to exclude/restore columns along main grids)
        var excludeColsStr = (state.project.options && state.project.options.excludeColumns) || '';
        var excludeColTokens = String(excludeColsStr).split(/[\n,;]+/).map(function (t) { return t.trim().toUpperCase(); }).filter(Boolean);
        function isMainColExcludedPlan(xl, zl) {
            for (var ei = 0; ei < excludeColTokens.length; ei++) {
                if (Geometry.matchesGridPattern(excludeColTokens[ei], xl, zl)) return true;
            }
            return false;
        }
        grid.xCoords.forEach(function (xc, xi) {
            grid.zCoords.forEach(function (zc, zi) {
                var px = ox + xc * s, py = oy + zc * s;
                var mLbl = grid.xLabels[xi] + '-' + grid.zLabels[zi];
                var isExcl = isMainColExcludedPlan(grid.xLabels[xi], grid.zLabels[zi]);
                var exactExcl = excludeColTokens.indexOf(mLbl.toUpperCase()) !== -1;
                if (isExcl) {
                    parts.push('<circle cx="' + px + '" cy="' + py + '" r="5.5" fill="#fef2f2" stroke="#dc2626" stroke-width="1.6" stroke-dasharray="2 1.5" style="cursor:pointer;" data-toggle-main-col="' + escHtml(mLbl) + '">' +
                        '<title>Excluded column ' + escHtml(mLbl) + (exactExcl ? ' — click to restore' : ' (matched by wildcard in Exclude Columns)') + '</title></circle>');
                    parts.push('<line x1="' + (px - 3) + '" y1="' + (py - 3) + '" x2="' + (px + 3) + '" y2="' + (py + 3) + '" stroke="#dc2626" stroke-width="1.5" pointer-events="none"/>');
                    parts.push('<line x1="' + (px + 3) + '" y1="' + (py - 3) + '" x2="' + (px - 3) + '" y2="' + (py + 3) + '" stroke="#dc2626" stroke-width="1.5" pointer-events="none"/>');
                } else {
                    parts.push('<circle cx="' + px + '" cy="' + py + '" r="4.8" fill="#1d4ed8" stroke="#fff" stroke-width="1.2" style="cursor:pointer;" data-toggle-main-col="' + escHtml(mLbl) + '">' +
                        '<title>Column ' + escHtml(mLbl) + ' — click to delete/exclude</title></circle>');
                }
            });
        });

        // Clickable purple intersection targets wherever an additional grid crosses any main or additional grid
        var allX = grid.xCoords.map(function (c, i) { return { coord: c, label: grid.xLabels[i], isAdd: false }; })
            .concat(addXGrids.map(function (ag) { return { coord: ag.coord, label: ag.label, isAdd: true }; }));
        var allZ = grid.zCoords.map(function (c, i) { return { coord: c, label: grid.zLabels[i], isAdd: false }; })
            .concat(addZGrids.map(function (ag) { return { coord: ag.coord, label: ag.label, isAdd: true }; }));

        // Expand additional columns (supports exact Grid Location, wildcard AX1-Z*, OR explicit X,Z)
        var resolvedExtraPts = [];
        var extraPtKeys = Object.create(null);
        extraCols.forEach(function (ac, idx) {
            var hits = Geometry.resolveGridLocations(ac.label, grid);
            if (hits.length > 0) {
                hits.forEach(function (h) {
                    var hk = Geometry.round(h.x, 4).toFixed(4) + '|' + Geometry.round(h.z, 4).toFixed(4);
                    if (!extraPtKeys[hk]) {
                        extraPtKeys[hk] = true;
                        resolvedExtraPts.push({ x: h.x, z: h.z, label: h.label, isWildcard: hits.length > 1 });
                    }
                });
            } else {
                var ax = Number(ac.x), az = Number(ac.z);
                if (isFinite(ax) && isFinite(az)) {
                    var hk2 = Geometry.round(ax, 4).toFixed(4) + '|' + Geometry.round(az, 4).toFixed(4);
                    if (!extraPtKeys[hk2]) {
                        extraPtKeys[hk2] = true;
                        resolvedExtraPts.push({ x: ax, z: az, label: (ac.label && String(ac.label).trim()) ? ac.label : ('AC-' + (idx + 1)), isWildcard: false });
                    }
                }
            }
        });

        // Larger, unmistakable clickable purple intersection targets wherever an additional grid crosses any main or additional grid
        var seenPts = Object.create(null);
        allX.forEach(function (xo) {
            allZ.forEach(function (zo) {
                if (!xo.isAdd && !zo.isAdd) return;
                var key = Geometry.round(xo.coord, 4).toFixed(4) + '|' + Geometry.round(zo.coord, 4).toFixed(4);
                if (seenPts[key]) return;
                seenPts[key] = true;
                if (!extraPtKeys[key]) {
                    var px = ox + xo.coord * s, py = oy + zo.coord * s;
                    var iLbl = xo.label + '-' + zo.label;
                    parts.push('<circle class="svg-grid-dot" cx="' + px + '" cy="' + py + '" r="6.5" fill="#f5f3ff" stroke="#7c3aed" stroke-width="1.8" style="cursor:pointer;" ' +
                        'data-toggle-col-x="' + xo.coord + '" data-toggle-col-z="' + zo.coord + '" data-toggle-col-lbl="' + escHtml(iLbl) + '">' +
                        '<title>Click to add column at ' + escHtml(iLbl) + ' (' + xo.coord + ', ' + zo.coord + ')</title></circle>');
                }
            });
        });

        // Subtle dashed guide lines for any existing additional column NOT yet on a declared X/Z grid (e.g. legacy X8-Z2)
        var unalignedCols = [];
        resolvedExtraPts.forEach(function (pt) {
            var onX = allX.some(function (xo) { return Math.abs(xo.coord - pt.x) < 1e-4; });
            var onZ = allZ.some(function (zo) { return Math.abs(zo.coord - pt.z) < 1e-4; });
            if (!onX) {
                var px = ox + pt.x * s;
                parts.push('<line x1="' + px + '" y1="' + (envTop - 8) + '" x2="' + px + '" y2="' + (envBot + 8) + '" stroke="#a78bfa" stroke-dasharray="3 3" stroke-width="1.1"/>');
                parts.push('<text x="' + px + '" y="' + (envBot + 33) + '" text-anchor="middle" font-size="8.5" fill="#7c3aed">' + pt.x + '</text>');
            }
            if (!onZ) {
                var py = oy + pt.z * s;
                parts.push('<line x1="' + (envLeft - 8) + '" y1="' + py + '" x2="' + (envRight + 8) + '" y2="' + py + '" stroke="#a78bfa" stroke-dasharray="3 3" stroke-width="1.1"/>');
                parts.push('<text x="' + (envRight + 12) + '" y="' + (py + 3) + '" text-anchor="start" font-size="8.5" fill="#7c3aed">' + pt.z + '</text>');
            }
            if (!onX || !onZ) unalignedCols.push(pt);
        });

        // Off-grid additional columns (solid purple squares, click single-point entries to remove)
        // Grid labels (e.g. X8, Z4) are shown at the gridline ends only; intersection names stay in hover tooltip.
        resolvedExtraPts.forEach(function (pt) {
            var px = ox + pt.x * s, py = oy + pt.z * s;
            parts.push('<rect x="' + (px - 5.5) + '" y="' + (py - 5.5) + '" width="11" height="11" fill="#7c3aed" stroke="#fff" stroke-width="1.4" style="cursor:pointer;" ' +
                'data-toggle-col-x="' + pt.x + '" data-toggle-col-z="' + pt.z + '" data-toggle-col-lbl="' + escHtml(pt.label) + '">' +
                '<title>Column ' + escHtml(pt.label) + ' (' + pt.x + ', ' + pt.z + ')' + (pt.isWildcard ? ' [from wildcard rule]' : ' — click to remove') + '</title></rect>');
        });
        parts.push('</svg>');
        wrap.innerHTML = parts.join('');

        wrap.querySelectorAll('[data-toggle-col-x]').forEach(function (el) {
            el.onclick = function () {
                toggleAdditionalColumnAt(
                    el.getAttribute('data-toggle-col-x'),
                    el.getAttribute('data-toggle-col-z'),
                    el.getAttribute('data-toggle-col-lbl'),
                    false
                );
            };
        });
        wrap.querySelectorAll('[data-toggle-main-col]').forEach(function (el) {
            el.onclick = function () {
                var loc = el.getAttribute('data-toggle-main-col');
                if (!loc) return;
                var up = loc.toUpperCase();
                var raw = (state.project.options && state.project.options.excludeColumns) || '';
                var toks = String(raw).split(/[\n,;]+/).map(function (t) { return t.trim(); }).filter(Boolean);
                var idx = -1;
                for (var i = 0; i < toks.length; i++) {
                    if (toks[i].toUpperCase() === up) { idx = i; break; }
                }
                if (idx >= 0) {
                    toks.splice(idx, 1);
                    showToast('Restored main grid column ' + loc + '.', 'success');
                } else {
                    var matchedWild = toks.some(function (t) { return t.toUpperCase() !== up && Geometry.matchesGridPattern(t, loc.split('-')[0], loc.split('-')[1]); });
                    if (matchedWild) {
                        showToast(loc + ' is excluded by a wildcard pattern in Exclude Columns — edit the list directly to restore it.', 'info');
                        return;
                    }
                    toks.push(loc);
                    showToast('Deleted/excluded main grid column ' + loc + '.', 'info');
                }
                state.project.options.excludeColumns = toks.join(', ');
                if ($('opt-exclude-cols')) $('opt-exclude-cols').value = state.project.options.excludeColumns;
                updateGeometryUI();
                ensureModelGenerated();
                renderOverviewStats();
                if (ThreePreview.initialized) ThreePreview.updateModel(state.project, state.lastResult, true);
            };
        });

        // Sync toolbar buttons & render interactive checkbox intersection matrix
        var hasAddGrids = (addXGrids.length > 0 || addZGrids.length > 0);
        if ($('btn-plan-select-all-new')) $('btn-plan-select-all-new').disabled = !hasAddGrids;
        if ($('btn-plan-sync-grids')) $('btn-plan-sync-grids').style.display = unalignedCols.length > 0 ? 'inline-flex' : 'none';
        if ($('btn-plan-clear-extra-cols')) $('btn-plan-clear-extra-cols').style.display = extraCols.length > 0 ? 'inline-flex' : 'none';

        renderIntersectionMatrix(grid, allX, allZ, extraPtKeys, hasAddGrids);
    }

    function renderIntersectionMatrix(grid, allX, allZ, extraPtKeys, hasAddGrids) {
        var box = $('grid-intersection-matrix');
        if (!box) return;
        if (!hasAddGrids) {
            box.innerHTML = '';
            return;
        }
        var sortedX = allX.slice().sort(function (a, b) { return a.coord - b.coord; });
        var sortedZ = allZ.slice().sort(function (a, b) { return a.coord - b.coord; });

        var html = ['<div style="font-size:11.5px;font-weight:700;color:#6d28d9;text-align:center;margin-bottom:5px;">Interactive Intersection Selector (Check boxes where additional columns are required)</div>'];
        html.push('<div class="table-wrap"><table class="int-matrix-table"><thead><tr><th>Z \\ X</th>');
        sortedX.forEach(function (xo) {
            html.push('<th class="' + (xo.isAdd ? 'new-grid-hdr' : '') + '">' + escHtml(xo.label) + '<br><span style="font-weight:400;font-size:10px;">' + xo.coord + '</span></th>');
        });
        html.push('</tr></thead><tbody>');
        sortedZ.forEach(function (zo) {
            html.push('<tr><th class="' + (zo.isAdd ? 'new-grid-hdr' : '') + '">' + escHtml(zo.label) + ' <span style="font-weight:400;font-size:10px;">(' + zo.coord + ')</span></th>');
            sortedX.forEach(function (xo) {
                if (!xo.isAdd && !zo.isAdd) {
                    html.push('<td title="Main grid column ' + escHtml(xo.label + '-' + zo.label) + '"><span style="color:#1d4ed8;font-size:13px;">●</span></td>');
                } else {
                    var key = Geometry.round(xo.coord, 4).toFixed(4) + '|' + Geometry.round(zo.coord, 4).toFixed(4);
                    var checked = Boolean(extraPtKeys[key]);
                    var lbl = xo.label + '-' + zo.label;
                    html.push('<td class="new-grid-cell"><input type="checkbox" ' + (checked ? 'checked ' : '') +
                        'data-mat-x="' + xo.coord + '" data-mat-z="' + zo.coord + '" data-mat-lbl="' + escHtml(lbl) + '" ' +
                        'title="Toggle column at ' + escHtml(lbl) + '"></td>');
                }
            });
            html.push('</tr>');
        });
        html.push('</tbody></table></div>');
        box.innerHTML = html.join('');
        box.querySelectorAll('[data-mat-x]').forEach(function (cb) {
            cb.onchange = function () {
                toggleAdditionalColumnAt(
                    cb.getAttribute('data-mat-x'),
                    cb.getAttribute('data-mat-z'),
                    cb.getAttribute('data-mat-lbl'),
                    false
                );
            };
        });
    }

    function renderExtraColsTable() {
        var tbody = document.querySelector('#extra-cols-table tbody');
        if (!tbody) return;
        tbody.innerHTML = '';
        var grid = Geometry.buildGrid(state.project);
        var list = (state.project.options && state.project.options.additionalColumns) || [];
        list.forEach(function (ac, idx) {
            var hits = Geometry.resolveGridLocations(ac.label, grid);
            var isWild = hits.length > 1;
            var xPlaceholder = isWild ? ('Auto (' + hits.length + ')') : '';
            var zPlaceholder = isWild ? ('Auto (' + hits.length + ')') : '';
            var tr = document.createElement('tr');
            tr.innerHTML =
                '<td><input type="text" data-f="label" value="' + escHtml(ac.label || '') + '" placeholder="AX1-Z2 or AX1-Z*"></td>' +
                '<td><input type="number" step="0.001" data-f="x" value="' + (isWild ? '' : valOrEmpty(ac.x)) + '" placeholder="' + xPlaceholder + '"' + (isWild ? ' disabled' : '') + '></td>' +
                '<td><input type="number" step="0.001" data-f="z" value="' + (isWild ? '' : valOrEmpty(ac.z)) + '" placeholder="' + zPlaceholder + '"' + (isWild ? ' disabled' : '') + '></td>' +
                '<td><input type="number" step="0.001" data-f="baseElevation" value="' + valOrEmpty(ac.baseElevation) + '"></td>' +
                '<td><input type="number" step="0.001" data-f="topElevation" value="' + valOrEmpty(ac.topElevation) + '"></td>' +
                '<td><input type="number" step="1" min="0" data-f="dimX" value="' + valOrEmpty(ac.dimX) + '"></td>' +
                '<td><input type="number" step="1" min="0" data-f="dimZ" value="' + valOrEmpty(ac.dimZ) + '"></td>' +
                '<td><input type="number" step="1" data-f="beta" value="' + valOrEmpty(ac.beta) + '"></td>' +
                '<td style="text-align:center;"><input type="checkbox" data-f="hasSupport"' + (ac.hasSupport !== false ? ' checked' : '') + '></td>' +
                '<td><button class="btn btn-sm btn-danger">✕</button></td>';
            tr.querySelector('button').onclick = function () {
                state.project.options.additionalColumns.splice(idx, 1);
                renderExtraColsTable();
                updateGeometryUI();
                ensureModelGenerated();
                renderOverviewStats();
            };
            tr.querySelectorAll('input').forEach(function (inp) {
                var evt = inp.type === 'checkbox' ? 'change' : 'input';
                inp.addEventListener(evt, function () {
                    var f = inp.getAttribute('data-f');
                    if (f === 'hasSupport') {
                        ac.hasSupport = inp.checked;
                    } else if (f === 'label') {
                        ac.label = inp.value;
                        var curGrid = Geometry.buildGrid(state.project);
                        var mHits = Geometry.resolveGridLocations(ac.label, curGrid);
                        var xInp = tr.querySelector('input[data-f="x"]');
                        var zInp = tr.querySelector('input[data-f="z"]');
                        if (mHits.length === 1) {
                            ac.x = mHits[0].x;
                            ac.z = mHits[0].z;
                            xInp.value = ac.x; xInp.disabled = false; xInp.placeholder = '';
                            zInp.value = ac.z; zInp.disabled = false; zInp.placeholder = '';
                        } else if (mHits.length > 1) {
                            ac.x = null; ac.z = null;
                            xInp.value = ''; xInp.disabled = true; xInp.placeholder = 'Auto (' + mHits.length + ')';
                            zInp.value = ''; zInp.disabled = true; zInp.placeholder = 'Auto (' + mHits.length + ')';
                        } else {
                            xInp.disabled = false; xInp.placeholder = '';
                            zInp.disabled = false; zInp.placeholder = '';
                        }
                    } else {
                        ac[f] = inp.value === '' ? null : Number(inp.value);
                    }
                    updateGeometryUI();
                    ensureModelGenerated();
                    renderOverviewStats();
                });
            });
            tbody.appendChild(tr);
        });
    }

    function renderRaisedZonesTable() {
        var wrap = $('raised-zones-list');
        if (!wrap) return;
        wrap.innerHTML = '';
        var uShort = Geometry.unitShort(state.project.lengthUnit);
        var list = (state.project.options && state.project.options.raisedZones) || [];
        if (list.length === 0) {
            wrap.innerHTML = '<div class="text-muted" style="text-align:center;font-size:12.5px;padding:16px;border:1px dashed var(--border);border-radius:var(--radius-sm);">No local / off-grid framing zones added. Click <strong>+ Add Local Framing Zone</strong> above or select columns in <strong>3D Model Preview</strong>.</div>';
            return;
        }
        list.forEach(function (rz, idx) {
            var isMesh = (rz.meshMode === 'mesh');
            var hasMain = (rz.addBeams !== false);
            var hasSec = Boolean(rz.addSecBeams);
            var hasSlab = Boolean(rz.addSlab);
            var secDir = rz.secDir || 'sec_larger_span_auto';
            var secCnt = rz.secCount !== undefined ? rz.secCount : 1;

            var card = document.createElement('div');
            card.className = 'raised-zone-card';
            card.innerHTML =
                '<div class="raised-zone-top">' +
                    '<div class="field">' +
                        '<label>Zone Name</label>' +
                        '<input type="text" data-f="name" value="' + escHtml(rz.name || '') + '" placeholder="e.g. Mumty Roof">' +
                    '</div>' +
                    '<div class="field">' +
                        '<label>Elevation (' + uShort + ')</label>' +
                        '<input type="number" step="0.001" data-f="elevation" value="' + valOrEmpty(rz.elevation) + '" placeholder="e.g. 11.5">' +
                    '</div>' +
                    '<div class="field">' +
                        '<label>Columns (e.g. X4-Z1, X4-Z2, X5-Z1, X5-Z2, AX1-Z*)</label>' +
                        '<input type="text" data-f="columns" value="' + escHtml(rz.columns || '') + '" placeholder="X4-Z1, X4-Z2, X5-Z1, X5-Z2">' +
                    '</div>' +
                    '<button class="btn btn-sm btn-danger" data-act="del" title="Delete Zone" style="height:32px;">Remove</button>' +
                '</div>' +
                '<div class="raised-zone-groups">' +
                    '<div class="rz-group-box">' +
                        '<div class="rz-group-header"><label><input type="checkbox" data-f="addBeams"' + (hasMain ? ' checked' : '') + '><span>Main Beams</span></label></div>' +
                        '<div class="rz-fields-row">' +
                            '<div class="field"><label>Width (mm)</label><input type="number" min="0" data-f="beamW" value="' + valOrEmpty(rz.beamW) + '"' + (!hasMain ? ' disabled' : '') + '></div>' +
                            '<div class="field"><label>Depth (mm)</label><input type="number" min="0" data-f="beamD" value="' + valOrEmpty(rz.beamD) + '"' + (!hasMain ? ' disabled' : '') + '></div>' +
                        '</div>' +
                    '</div>' +
                    '<div class="rz-group-box">' +
                        '<div class="rz-group-header"><label><input type="checkbox" data-f="addSecBeams"' + (hasSec ? ' checked' : '') + '><span>Secondary Beams</span></label></div>' +
                        '<div class="rz-fields-row cols-4">' +
                            '<div class="field"><label>Sec Width (mm)</label><input type="number" min="0" data-f="secW" value="' + valOrEmpty(rz.secW !== undefined ? rz.secW : 250) + '"' + (!hasSec ? ' disabled' : '') + '></div>' +
                            '<div class="field"><label>Sec Depth (mm)</label><input type="number" min="0" data-f="secD" value="' + valOrEmpty(rz.secD !== undefined ? rz.secD : 500) + '"' + (!hasSec ? ' disabled' : '') + '></div>' +
                            '<div class="field"><label>Direction</label><select data-f="secDir"' + (!hasSec ? ' disabled' : '') + '>' +
                                '<option value="sec_larger_span_auto"' + (secDir === 'sec_larger_span_auto' ? ' selected' : '') + '>Auto (Larger Span)</option>' +
                                '<option value="sec_along_x"' + (secDir === 'sec_along_x' ? ' selected' : '') + '>Along X</option>' +
                                '<option value="sec_along_z"' + (secDir === 'sec_along_z' ? ' selected' : '') + '>Along Z</option>' +
                            '</select></div>' +
                            '<div class="field"><label>Beams / Bay</label><input type="number" step="1" min="1" max="10" data-f="secCount" value="' + valOrEmpty(secCnt) + '"' + (!hasSec ? ' disabled' : '') + '></div>' +
                        '</div>' +
                    '</div>' +
                    '<div class="rz-group-box">' +
                        '<div class="rz-group-header"><label><input type="checkbox" data-f="addSlab"' + (hasSlab ? ' checked' : '') + '><span>Slab</span></label></div>' +
                        '<div class="rz-fields-row">' +
                            '<div class="field"><label>Thickness (mm)</label><input type="number" min="0" data-f="slabThk" value="' + valOrEmpty(rz.slabThk) + '"' + (!hasSlab ? ' disabled' : '') + '></div>' +
                            '<div class="field"><label>Slab Mode</label><select data-f="meshMode"' + (!hasSlab ? ' disabled' : '') + '>' +
                                '<option value="panel"' + (!isMesh ? ' selected' : '') + '>Panel (1/bay)</option>' +
                                '<option value="mesh"' + (isMesh ? ' selected' : '') + '>Mesh (subdivided)</option>' +
                            '</select></div>' +
                            '<div class="field" style="grid-column:span 2;"><label>Target Mesh Size (' + uShort + ')</label><input type="number" step="0.1" min="0.2" data-f="meshSize" value="' + valOrEmpty(rz.meshSize) + '"' + ((!hasSlab || !isMesh) ? ' disabled' : '') + '></div>' +
                        '</div>' +
                    '</div>' +
                '</div>';

            card.querySelector('[data-act="del"]').onclick = function () {
                state.project.options.raisedZones.splice(idx, 1);
                renderRaisedZonesTable();
                ensureModelGenerated();
                renderOverviewStats();
            };
            card.querySelectorAll('input,select').forEach(function (inp) {
                var evt = (inp.type === 'checkbox' || inp.tagName === 'SELECT') ? 'change' : 'input';
                inp.addEventListener(evt, function () {
                    var f = inp.getAttribute('data-f');
                    if (f === 'addBeams' || f === 'addSecBeams' || f === 'addSlab') {
                        rz[f] = inp.checked;
                        renderRaisedZonesTable();
                    } else if (f === 'meshMode' || f === 'secDir') {
                        rz[f] = inp.value;
                        if (f === 'meshMode') renderRaisedZonesTable();
                    } else if (f === 'name' || f === 'columns') {
                        rz[f] = inp.value;
                    } else {
                        rz[f] = inp.value === '' ? null : Number(inp.value);
                    }
                    ensureModelGenerated();
                    renderOverviewStats();
                });
            });
            wrap.appendChild(card);
        });
    }

    function renderSlabOpeningsTable() {
        var wrap = $('slab-openings-list');
        if (!wrap) return;
        wrap.innerHTML = '';
        var uShort = Geometry.unitShort(state.project.lengthUnit);
        var list = (state.project.options && state.project.options.slabOpenings) || [];
        if (list.length === 0) {
            wrap.innerHTML = '<div class="text-muted" style="text-align:center;font-size:12.5px;padding:14px;border:1px dashed var(--border);border-radius:var(--radius-sm);">No slab openings added. Click <strong>+ Add Slab Opening</strong> to cut out shafts, staircases, or atriums.</div>';
            return;
        }
        var grid = Geometry.buildGrid(state.project);
        var resolved = (typeof MemberGenerator !== 'undefined' && MemberGenerator.resolveSlabOpenings)
            ? MemberGenerator.resolveSlabOpenings(state.project, grid)
            : [];
        var resById = Object.create(null);
        resolved.forEach(function (r) { resById[r.id] = r; });

        list.forEach(function (op, idx) {
            var oid = op.id || ('op_' + idx);
            var scope = op.scope || 'all_floors_roofs';
            var coordMode = (op.coordMode === 'coords') ? 'coords' : 'grids';
            if (!Array.isArray(op.corners) || op.corners.length < 4) {
                op.corners = [{ x: '', z: '' }, { x: '', z: '' }, { x: '', z: '' }, { x: '', z: '' }];
            }
            var rmCols = (op.removeInteriorCols !== false);
            var rInfo = resById[oid];
            var previewHtml = rInfo
                ? ('<span style="color:#0f766e;font-weight:600;">✓ Cutout: X = ' + Geometry.fmtNum(rInfo.xMin, 3) + '–' + Geometry.fmtNum(rInfo.xMax, 3) + ' ' + uShort +
                    ', Z = ' + Geometry.fmtNum(rInfo.zMin, 3) + '–' + Geometry.fmtNum(rInfo.zMax, 3) + ' ' + uShort +
                    '</span>')
                : (coordMode === 'coords'
                    ? '<span style="color:#b45309;">Enter at least 2 corners with X &amp; Z spanning a non-zero area.</span>'
                    : '<span style="color:#b45309;">Enter at least 2 grid intersections spanning X &amp; Z (e.g. A-2a, A-4, B-4, B-2a).</span>');

            var cornersHtml = '';
            if (coordMode === 'coords') {
                cornersHtml =
                    '<div style="margin-top:8px;padding:8px 10px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;">' +
                        '<div style="font-size:11px;font-weight:600;color:#475569;margin-bottom:6px;">4 Corner Coordinates (' + uShort + ') — Slab trims automatically around exact rectangle:</div>' +
                        '<div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;">' +
                        [0, 1, 2, 3].map(function (ci) {
                            var pt = op.corners[ci] || { x: '', z: '' };
                            return '<div style="border:1px solid #cbd5e1;border-radius:5px;padding:6px;background:#fff;">' +
                                '<div style="font-size:10.5px;font-weight:700;color:#1e3a8a;margin-bottom:4px;">Corner ' + (ci + 1) + '</div>' +
                                '<div style="display:flex;flex-direction:column;gap:4px;">' +
                                    '<div style="display:flex;align-items:center;gap:4px;"><span style="font-size:10.5px;color:#64748b;width:14px;">X</span><input type="number" step="any" data-corner="' + ci + '" data-axis="x" value="' + valOrEmpty(pt.x) + '" placeholder="X (' + uShort + ')" style="width:100%;font-size:11.5px;padding:3px 5px;"></div>' +
                                    '<div style="display:flex;align-items:center;gap:4px;"><span style="font-size:10.5px;color:#64748b;width:14px;">Z</span><input type="number" step="any" data-corner="' + ci + '" data-axis="z" value="' + valOrEmpty(pt.z) + '" placeholder="Z (' + uShort + ')" style="width:100%;font-size:11.5px;padding:3px 5px;"></div>' +
                                '</div></div>';
                        }).join('') +
                        '</div>' +
                    '</div>';
            }

            var card = document.createElement('div');
            card.className = 'raised-zone-card';
            card.innerHTML =
                '<div class="raised-zone-top" style="grid-template-columns:1fr 1.1fr 1.75fr 1.05fr auto;">' +
                    '<div class="field">' +
                        '<label>Opening Name</label>' +
                        '<input type="text" data-f="name" value="' + escHtml(op.name || '') + '" placeholder="e.g. Atrium / Shaft">' +
                    '</div>' +
                    '<div class="field">' +
                        '<label>Define By</label>' +
                        '<select data-f="coordMode">' +
                            '<option value="grids"' + (coordMode === 'grids' ? ' selected' : '') + '>Grid Intersections</option>' +
                            '<option value="coords"' + (coordMode === 'coords' ? ' selected' : '') + '>X &amp; Z Coords (4 Corners)</option>' +
                        '</select>' +
                    '</div>' +
                    '<div class="field">' +
                        (coordMode === 'grids'
                            ? '<label>Grid Intersections (e.g. A-2a, A-4, B-4, B-2a)</label>' +
                              '<div style="display:flex;gap:5px;">' +
                                  '<input type="text" data-f="intersections" value="' + escHtml(op.intersections || '') + '" placeholder="A-2a, A-4, B-4, B-2a" style="flex:1;">' +
                                  '<button type="button" class="btn btn-sm btn-primary" data-act="pick-grid" title="Click intersections visually on the building grid plan" style="white-space:nowrap;">⊞ Pick on Grid</button>' +
                              '</div>'
                            : '<label>Quick Seed from Grid (optional)</label>' +
                              '<button type="button" class="btn btn-sm" data-act="pick-grid" title="Fill corner coordinates from grid intersections" style="width:100%;">⊞ Fill Corners from Grid Plan...</button>') +
                    '</div>' +
                    '<div class="field">' +
                        '<label>Applies To</label>' +
                        '<select data-f="scope">' +
                            '<option value="all_floors_roofs"' + (scope === 'all_floors_roofs' ? ' selected' : '') + '>All Floor &amp; Roof Levels</option>' +
                            '<option value="floors_only"' + (scope === 'floors_only' ? ' selected' : '') + '>Floors Only (keep Roof)</option>' +
                            '<option value="all_levels"' + (scope === 'all_levels' ? ' selected' : '') + '>All Levels (incl. Plinth/Tie)</option>' +
                            '<option value="specific"' + (scope === 'specific' ? ' selected' : '') + '>Specific Level(s)</option>' +
                        '</select>' +
                    '</div>' +
                    '<button class="btn btn-sm btn-danger" data-act="del" title="Delete Opening" style="height:32px;">Remove</button>' +
                '</div>' +
                cornersHtml +
                '<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;margin-top:8px;font-size:11.5px;">' +
                    '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:14px;">' +
                        '<label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;margin:0;"><input type="checkbox" data-f="removeInteriorCols"' + (rmCols ? ' checked' : '') + '> Also remove strictly interior columns (perimeter beams &amp; columns are always kept)</label>' +
                        (scope === 'specific'
                            ? '<input type="text" data-f="levelNames" value="' + escHtml(op.levelNames || '') + '" placeholder="Level names (comma-sep, e.g. FLOOR @ +3.500)" style="padding:3px 7px;font-size:11.5px;min-width:230px;">'
                            : '') +
                    '</div>' +
                    '<div class="op-preview">' + previewHtml + '</div>' +
                '</div>';

            card.querySelector('[data-act="del"]').onclick = function () {
                state.project.options.slabOpenings.splice(idx, 1);
                renderSlabOpeningsTable();
                ensureModelGenerated();
                renderOverviewStats();
            };
            var pickBtn = card.querySelector('[data-act="pick-grid"]');
            if (pickBtn) {
                pickBtn.onclick = function () {
                    openGridOpeningPickerModal(op, function (selStr) {
                        op.intersections = selStr;
                        if (op.coordMode === 'coords') {
                            var gNow = Geometry.buildGrid(state.project);
                            var hits = Geometry.resolveGridLocations(selStr, gNow);
                            if (hits.length >= 2) {
                                var x1 = Infinity, x2 = -Infinity, z1 = Infinity, z2 = -Infinity;
                                hits.forEach(function (h) {
                                    if (h.x < x1) x1 = h.x; if (h.x > x2) x2 = h.x;
                                    if (h.z < z1) z1 = h.z; if (h.z > z2) z2 = h.z;
                                });
                                op.corners = [
                                    { x: Geometry.round(x1, 3), z: Geometry.round(z1, 3) },
                                    { x: Geometry.round(x2, 3), z: Geometry.round(z1, 3) },
                                    { x: Geometry.round(x2, 3), z: Geometry.round(z2, 3) },
                                    { x: Geometry.round(x1, 3), z: Geometry.round(z2, 3) }
                                ];
                            }
                        }
                        renderSlabOpeningsTable();
                        ensureModelGenerated();
                        renderOverviewStats();
                    });
                };
            }
            card.querySelectorAll('input[data-corner]').forEach(function (cinp) {
                cinp.addEventListener('input', function () {
                    var ci = parseInt(cinp.getAttribute('data-corner'), 10);
                    var ax = cinp.getAttribute('data-axis');
                    if (!Array.isArray(op.corners)) op.corners = [{ x: '', z: '' }, { x: '', z: '' }, { x: '', z: '' }, { x: '', z: '' }];
                    if (!op.corners[ci]) op.corners[ci] = { x: '', z: '' };
                    op.corners[ci][ax] = (cinp.value === '' ? '' : Number(cinp.value));
                    var resNow = (typeof MemberGenerator !== 'undefined' && MemberGenerator.resolveSlabOpenings)
                        ? MemberGenerator.resolveSlabOpenings(state.project, Geometry.buildGrid(state.project))
                        : [];
                    var rn = resNow.find(function (x) { return x.id === oid; });
                    var pvEl = card.querySelector('.op-preview');
                    if (pvEl) {
                        pvEl.innerHTML = rn
                            ? ('<span style="color:#0f766e;font-weight:600;">✓ Cutout: X = ' + Geometry.fmtNum(rn.xMin, 3) + '–' + Geometry.fmtNum(rn.xMax, 3) + ' ' + uShort +
                                ', Z = ' + Geometry.fmtNum(rn.zMin, 3) + '–' + Geometry.fmtNum(rn.zMax, 3) + ' ' + uShort + '</span>')
                            : '<span style="color:#b45309;">Enter at least 2 corners with X &amp; Z spanning a non-zero area.</span>';
                    }
                    ensureModelGenerated();
                    renderOverviewStats();
                });
            });
            card.querySelectorAll('input:not([data-corner]),select').forEach(function (inp) {
                var evt = (inp.type === 'checkbox' || inp.tagName === 'SELECT') ? 'change' : 'input';
                inp.addEventListener(evt, function () {
                    var f = inp.getAttribute('data-f');
                    if (f === 'removeInteriorCols') {
                        op[f] = inp.checked;
                    } else {
                        op[f] = inp.value;
                    }
                    if (f === 'scope' || f === 'coordMode') renderSlabOpeningsTable();
                    else {
                        var resNow = (typeof MemberGenerator !== 'undefined' && MemberGenerator.resolveSlabOpenings)
                            ? MemberGenerator.resolveSlabOpenings(state.project, Geometry.buildGrid(state.project))
                            : [];
                        var rn = resNow.find(function (x) { return x.id === oid; });
                        var pvEl = card.querySelector('.op-preview');
                        if (pvEl) {
                            pvEl.innerHTML = rn
                                ? ('<span style="color:#0f766e;font-weight:600;">✓ Cutout: X = ' + Geometry.fmtNum(rn.xMin, 3) + '–' + Geometry.fmtNum(rn.xMax, 3) + ' ' + uShort +
                                    ', Z = ' + Geometry.fmtNum(rn.zMin, 3) + '–' + Geometry.fmtNum(rn.zMax, 3) + ' ' + uShort + '</span>')
                                : (op.coordMode === 'coords'
                                    ? '<span style="color:#b45309;">Enter at least 2 corners with X &amp; Z spanning a non-zero area.</span>'
                                    : '<span style="color:#b45309;">Enter at least 2 grid intersections spanning X &amp; Z (e.g. X2-Z2, X4-Z3).</span>');
                        }
                    }
                    ensureModelGenerated();
                    renderOverviewStats();
                });
            });
            wrap.appendChild(card);
        });
    }

    // Visual interactive SVG Grid Plan Picker for Floor / Slab Openings
    function openGridOpeningPickerModal(op, onApply) {
        var grid = Geometry.buildGrid(state.project);
        var uShort = Geometry.unitShort(state.project.lengthUnit);
        var xList = grid.xCoords.map(function (c, i) { return { coord: c, label: grid.xLabels[i] }; })
            .concat((grid.addXGrids || []).map(function (ag) { return { coord: ag.coord, label: ag.label }; }))
            .sort(function (a, b) { return a.coord - b.coord; });
        var zList = grid.zCoords.map(function (c, i) { return { coord: c, label: grid.zLabels[i] }; })
            .concat((grid.addZGrids || []).map(function (ag) { return { coord: ag.coord, label: ag.label }; }))
            .sort(function (a, b) { return a.coord - b.coord; });

        if (xList.length < 2 || zList.length < 2) {
            showToast('Define at least 2 X and 2 Z gridlines first.', 'warning');
            return;
        }

        // Pre-seed from existing op.intersections
        var selectedMap = Object.create(null);
        var existingHits = Geometry.resolveGridLocations(op.intersections || '', grid);
        existingHits.forEach(function (h) {
            var key = h.xLabel + '-' + h.zLabel;
            selectedMap[key] = { x: h.x, z: h.z, label: key };
        });

        var minX = xList[0].coord, maxX = xList[xList.length - 1].coord;
        var minZ = zList[0].coord, maxZ = zList[zList.length - 1].coord;
        var spanX = Math.max(maxX - minX, 1e-3);
        var spanZ = Math.max(maxZ - minZ, 1e-3);
        var W = 640, H = 360, padL = 62, padR = 36, padT = 46, padB = 34;
        var sc = Math.min((W - padL - padR) / spanX, (H - padT - padB) / spanZ);
        var ox = padL + ((W - padL - padR) - spanX * sc) * 0.5;
        var oy = padT + ((H - padT - padB) - spanZ * sc) * 0.5;
        function px(x) { return ox + (x - minX) * sc; }
        function py(z) { return oy + (z - minZ) * sc; }

        var modalBox = $('app-modal-box');
        var prevMaxW = modalBox ? modalBox.style.maxWidth : '';
        if (modalBox) modalBox.style.maxWidth = '720px';
        function restoreW() { if (modalBox) modalBox.style.maxWidth = prevMaxW; }

        function buildSvg() {
            var pts = Object.keys(selectedMap).map(function (k) { return selectedMap[k]; });
            var xMinS = Infinity, xMaxS = -Infinity, zMinS = Infinity, zMaxS = -Infinity;
            pts.forEach(function (pt) {
                if (pt.x < xMinS) xMinS = pt.x;
                if (pt.x > xMaxS) xMaxS = pt.x;
                if (pt.z < zMinS) zMinS = pt.z;
                if (pt.z > zMaxS) zMaxS = pt.z;
            });
            var hasBox = pts.length >= 2 && xMaxS - xMinS > 1e-4 && zMaxS - zMinS > 1e-4;

            var s = ['<svg id="op-picker-svg" width="100%" viewBox="0 0 ' + W + ' ' + H + '" style="background:#f8fafc;border:1px solid #cbd5e1;border-radius:6px;user-select:none;font-family:monospace;">'];
            // Shaded opening preview rectangle
            if (hasBox) {
                var bx = px(xMinS), by = py(zMinS), bw = px(xMaxS) - bx, bh = py(zMaxS) - by;
                s.push('<rect x="' + bx + '" y="' + by + '" width="' + bw + '" height="' + bh + '" fill="rgba(220,38,38,0.16)" stroke="#dc2626" stroke-width="2.5" stroke-dasharray="7 4"/>');
                s.push('<line x1="' + bx + '" y1="' + by + '" x2="' + (bx + bw) + '" y2="' + (by + bh) + '" stroke="#dc2626" stroke-width="1.2" opacity="0.65"/>');
                s.push('<line x1="' + (bx + bw) + '" y1="' + by + '" x2="' + bx + '" y2="' + (by + bh) + '" stroke="#dc2626" stroke-width="1.2" opacity="0.65"/>');
                s.push('<text x="' + (bx + bw * 0.5) + '" y="' + (by + bh * 0.5 + 4) + '" text-anchor="middle" font-size="11" font-weight="bold" fill="#991b1b">OPENING</text>');
            }
            // Grid lines + labels
            xList.forEach(function (xo) {
                var xPx = px(xo.coord);
                s.push('<line x1="' + xPx + '" y1="' + py(minZ) + '" x2="' + xPx + '" y2="' + py(maxZ) + '" stroke="#94a3b8" stroke-width="1" stroke-dasharray="4 3"/>');
                s.push('<circle cx="' + xPx + '" cy="' + (oy - 22) + '" r="12" fill="#eff6ff" stroke="#1d4ed8" stroke-width="1.2"/>');
                s.push('<text x="' + xPx + '" y="' + (oy - 18) + '" text-anchor="middle" font-size="10.5" font-weight="bold" fill="#1e3a8a">' + escHtml(xo.label) + '</text>');
            });
            zList.forEach(function (zo) {
                var yPx = py(zo.coord);
                s.push('<line x1="' + px(minX) + '" y1="' + yPx + '" x2="' + px(maxX) + '" y2="' + yPx + '" stroke="#94a3b8" stroke-width="1" stroke-dasharray="4 3"/>');
                s.push('<circle cx="' + (ox - 28) + '" cy="' + yPx + '" r="12" fill="#eff6ff" stroke="#1d4ed8" stroke-width="1.2"/>');
                s.push('<text x="' + (ox - 28) + '" y="' + (yPx + 4) + '" text-anchor="middle" font-size="10.5" font-weight="bold" fill="#1e3a8a">' + escHtml(zo.label) + '</text>');
            });
            // Clickable intersection dots
            xList.forEach(function (xo) {
                zList.forEach(function (zo) {
                    var key = xo.label + '-' + zo.label;
                    var isSel = Boolean(selectedMap[key]);
                    var cx = px(xo.coord), cy = py(zo.coord);
                    s.push('<circle class="op-int-dot" data-lbl="' + escHtml(key) + '" data-x="' + xo.coord + '" data-z="' + zo.coord + '" cx="' + cx + '" cy="' + cy + '" r="' + (isSel ? 8 : 6) + '" fill="' + (isSel ? '#dc2626' : '#ffffff') + '" stroke="' + (isSel ? '#7f1d1d' : '#1d4ed8') + '" stroke-width="2" style="cursor:pointer;"><title>' + escHtml(key) + ' (' + Geometry.fmtNum(xo.coord, 2) + ', ' + Geometry.fmtNum(zo.coord, 2) + ' ' + uShort + ')</title></circle>');
                });
            });
            s.push('</svg>');
            return s.join('');
        }

        function summaryHtml() {
            var keys = Object.keys(selectedMap);
            if (keys.length === 0) return '<span style="color:#64748b;">Click 2 opposite corners or all 4 corner intersections (e.g. <b>A-2a, A-4, B-4, B-2a</b>).</span>';
            var pts = keys.map(function (k) { return selectedMap[k]; });
            var xMinS = Infinity, xMaxS = -Infinity, zMinS = Infinity, zMaxS = -Infinity;
            pts.forEach(function (pt) {
                if (pt.x < xMinS) xMinS = pt.x; if (pt.x > xMaxS) xMaxS = pt.x;
                if (pt.z < zMinS) zMinS = pt.z; if (pt.z > zMaxS) zMaxS = pt.z;
            });
            var ok = pts.length >= 2 && xMaxS - xMinS > 1e-4 && zMaxS - zMinS > 1e-4;
            return '<strong>Selected (' + keys.length + '):</strong> <code>' + escHtml(keys.join(', ')) + '</code>' +
                (ok ? (' — <span style="color:#0f766e;font-weight:600;">Opening X: ' + Geometry.fmtNum(xMinS, 3) + '–' + Geometry.fmtNum(xMaxS, 3) + ' ' + uShort + ', Z: ' + Geometry.fmtNum(zMinS, 3) + '–' + Geometry.fmtNum(zMaxS, 3) + ' ' + uShort + '</span>')
                    : ' — <span style="color:#b45309;">Pick another corner spanning both X and Z.</span>');
        }

        function refreshPicker() {
            var svgWrap = $('op-picker-svg-wrap');
            var sumEl = $('op-picker-summary');
            if (svgWrap) {
                svgWrap.innerHTML = buildSvg();
                svgWrap.querySelectorAll('.op-int-dot').forEach(function (dot) {
                    dot.onclick = function () {
                        var lbl = dot.getAttribute('data-lbl');
                        if (selectedMap[lbl]) {
                            delete selectedMap[lbl];
                        } else {
                            selectedMap[lbl] = {
                                label: lbl,
                                x: Number(dot.getAttribute('data-x')),
                                z: Number(dot.getAttribute('data-z'))
                            };
                        }
                        refreshPicker();
                    };
                });
            }
            if (sumEl) sumEl.innerHTML = summaryHtml();
        }

        var body =
            '<div style="font-size:12px;color:#334155;display:flex;flex-direction:column;gap:8px;">' +
                '<div style="display:flex;justify-content:space-between;align-items:center;">' +
                    '<span>Click the grid intersections defining <strong>' + escHtml(op.name || 'this opening') + '</strong> (click again to deselect):</span>' +
                    '<button type="button" class="btn btn-sm" id="btn-op-picker-clear">Clear Selection</button>' +
                '</div>' +
                '<div id="op-picker-svg-wrap"></div>' +
                '<div id="op-picker-summary" style="padding:7px 10px;border:1px solid #e2e8f0;background:#fff;border-radius:6px;line-height:1.45;"></div>' +
            '</div>';

        showModal('Pick Grid Intersections for Slab Opening', body, [
            { label: 'Cancel', cls: 'btn', onClick: restoreW },
            {
                label: 'Apply Opening',
                cls: 'btn btn-primary',
                onClick: function () {
                    restoreW();
                    var keys = Object.keys(selectedMap);
                    if (keys.length < 2) {
                        showToast('Select at least 2 corner intersections spanning X and Z.', 'warning');
                        return;
                    }
                    if (typeof onApply === 'function') onApply(keys.join(', '));
                }
            }
        ]);
        refreshPicker();
        if ($('btn-op-picker-clear')) {
            $('btn-op-picker-clear').onclick = function () {
                selectedMap = Object.create(null);
                refreshPicker();
            };
        }
        var closeX = $('modal-close-x');
        if (closeX) closeX.addEventListener('click', restoreW, { once: true });
    }

    // Interactive SVG Picker for Zig-Zag / Arbitrary Floor & Roof Shapes (Polygon of Grid Points OR Toggle Bays)
    function openLevelShapePickerModal(lv, onApply) {
        if (!lv) return;
        var grid = Geometry.buildGrid(state.project);
        var uShort = Geometry.unitShort(state.project.lengthUnit);
        var xList = grid.xCoords.map(function (c, i) { return { coord: c, label: grid.xLabels[i], idx: i }; });
        var zList = grid.zCoords.map(function (c, i) { return { coord: c, label: grid.zLabels[i], idx: i }; });
        if (xList.length < 2 || zList.length < 2 || !Array.isArray(grid.bays) || grid.bays.length === 0) {
            showToast('Define at least 2 X and 2 Z gridlines first.', 'warning');
            return;
        }

        var mode = (lv.shapeMode === 'bays') ? 'bays' : 'polygon';
        var savedPolys = [];
        if (Array.isArray(lv.rangePolygons) && lv.rangePolygons.length > 0) {
            lv.rangePolygons.forEach(function (arr) {
                if (Array.isArray(arr) && arr.length >= 3) savedPolys.push(arr.slice());
            });
        } else if (Array.isArray(lv.rangePolygon) && lv.rangePolygon.length >= 3) {
            savedPolys.push(lv.rangePolygon.slice());
        }
        // Start drawing a fresh active polygon if we already have saved shapes (or edit the single one cleanly)
        var polyLabels = (savedPolys.length === 1) ? savedPolys.pop() : [];
        var selectedBayKeys = Object.create(null);
        if (lv.shapeMode === 'bays' && Array.isArray(lv.rangeBays)) {
            lv.rangeBays.forEach(function (tk) { selectedBayKeys[String(tk).trim()] = true; });
        }

        var minX = xList[0].coord, maxX = xList[xList.length - 1].coord;
        var minZ = zList[0].coord, maxZ = zList[zList.length - 1].coord;
        var spanX = Math.max(maxX - minX, 1e-3);
        var spanZ = Math.max(maxZ - minZ, 1e-3);
        var W = 680, H = 390, padL = 64, padR = 38, padT = 48, padB = 34;
        var sc = Math.min((W - padL - padR) / spanX, (H - padT - padB) / spanZ);
        var ox = padL + ((W - padL - padR) - spanX * sc) * 0.5;
        var oy = padT + ((H - padT - padB) - spanZ * sc) * 0.5;
        function px(x) { return ox + (x - minX) * sc; }
        function py(z) { return oy + (z - minZ) * sc; }

        var modalBox = $('app-modal-box');
        var prevMaxW = modalBox ? modalBox.style.maxWidth : '';
        if (modalBox) modalBox.style.maxWidth = '760px';
        function restoreW() { if (modalBox) modalBox.style.maxWidth = prevMaxW; }

        function resolveSinglePoly(labels) {
            var pts = [];
            (labels || []).forEach(function (lbl) {
                var hits = Geometry.resolveGridLocations(lbl, grid);
                if (hits && hits.length > 0) pts.push({ x: hits[0].x, z: hits[0].z, label: lbl });
            });
            return pts;
        }
        function getAllPolysLabels() {
            var list = savedPolys.slice();
            if (polyLabels.length >= 3) list.push(polyLabels.slice());
            return list;
        }

        function computeIncludedBayMap() {
            var inc = Object.create(null);
            if (mode === 'polygon') {
                var allPolys = getAllPolysLabels().map(resolveSinglePoly).filter(function (pts) { return pts.length >= 3; });
                if (allPolys.length > 0 && MemberGenerator.pointInPolygonXZ) {
                    var tol = (grid.unit === 'MILLIMETER') ? 1.0 : 1e-3;
                    grid.bays.forEach(function (b) {
                        var cx = (b.x1 + b.x2) * 0.5, cz = (b.z1 + b.z2) * 0.5;
                        if (allPolys.some(function (pts) { return MemberGenerator.pointInPolygonXZ(cx, cz, pts, tol); })) {
                            inc[b.ix + ',' + b.iz] = true;
                        }
                    });
                }
            } else {
                grid.bays.forEach(function (b) {
                    var lk = grid.xLabels[b.ix] + '|' + grid.zLabels[b.iz];
                    if (selectedBayKeys[lk] || selectedBayKeys[b.ix + ',' + b.iz]) {
                        inc[b.ix + ',' + b.iz] = true;
                    }
                });
            }
            return inc;
        }

        function buildSvg() {
            var inc = computeIncludedBayMap();
            var pts = (mode === 'polygon') ? resolveSinglePoly(polyLabels) : [];
            var s = ['<svg id="lvshape-svg" width="100%" viewBox="0 0 ' + W + ' ' + H + '" style="background:#f8fafc;border:1px solid #cbd5e1;border-radius:6px;user-select:none;font-family:monospace;">'];

            // Grid bays (green shaded when included; clickable in Toggle Bays mode)
            grid.bays.forEach(function (b) {
                var isInc = Boolean(inc[b.ix + ',' + b.iz]);
                var bx = px(b.x1), by = py(b.z1), bw = px(b.x2) - bx, bh = py(b.z2) - by;
                var lk = grid.xLabels[b.ix] + '|' + grid.zLabels[b.iz];
                var fill = isInc ? 'rgba(16,185,129,0.28)' : 'rgba(255,255,255,0.65)';
                var stroke = isInc ? '#059669' : '#cbd5e1';
                var cursor = (mode === 'bays') ? 'cursor:pointer;' : '';
                s.push('<rect class="lvshape-bay" data-bay-lbl="' + escHtml(lk) + '" data-bay-idx="' + b.ix + ',' + b.iz + '" x="' + bx + '" y="' + by + '" width="' + bw + '" height="' + bh + '" fill="' + fill + '" stroke="' + stroke + '" stroke-width="' + (isInc ? '1.6' : '0.8') + '" style="' + cursor + '"><title>' + escHtml(grid.xLabels[b.ix] + '-' + grid.xLabels[b.ix + 1] + ' × ' + grid.zLabels[b.iz] + '-' + grid.zLabels[b.iz + 1]) + (isInc ? ' (INCLUDED)' : ' (excluded)') + '</title></rect>');
                if (isInc) {
                    s.push('<text x="' + (bx + bw * 0.5) + '" y="' + (by + bh * 0.5 + 3) + '" text-anchor="middle" font-size="9.5" font-weight="bold" fill="#065f46" pointer-events="none">✓</text>');
                }
            });

            // Grid lines + labels
            xList.forEach(function (xo) {
                var xPx = px(xo.coord);
                s.push('<line x1="' + xPx + '" y1="' + py(minZ) + '" x2="' + xPx + '" y2="' + py(maxZ) + '" stroke="#94a3b8" stroke-width="0.9" stroke-dasharray="4 3" pointer-events="none"/>');
                s.push('<circle cx="' + xPx + '" cy="' + (oy - 22) + '" r="12" fill="#eff6ff" stroke="#1d4ed8" stroke-width="1.2"/>');
                s.push('<text x="' + xPx + '" y="' + (oy - 18) + '" text-anchor="middle" font-size="10.5" font-weight="bold" fill="#1e3a8a">' + escHtml(xo.label) + '</text>');
            });
            zList.forEach(function (zo) {
                var yPx = py(zo.coord);
                s.push('<line x1="' + px(minX) + '" y1="' + yPx + '" x2="' + px(maxX) + '" y2="' + yPx + '" stroke="#94a3b8" stroke-width="0.9" stroke-dasharray="4 3" pointer-events="none"/>');
                s.push('<circle cx="' + (ox - 28) + '" cy="' + yPx + '" r="12" fill="#eff6ff" stroke="#1d4ed8" stroke-width="1.2"/>');
                s.push('<text x="' + (ox - 28) + '" y="' + (yPx + 4) + '" text-anchor="middle" font-size="10.5" font-weight="bold" fill="#1e3a8a">' + escHtml(zo.label) + '</text>');
            });

            // Render all saved polygons on the same level (distinct colored outlines + Shape labels)
            if (mode === 'polygon' && savedPolys.length > 0) {
                var polyPalette = ['#047857', '#1d4ed8', '#7c3aed', '#b45309', '#be123c'];
                savedPolys.forEach(function (spLabels, spIdx) {
                    var sPts = resolveSinglePoly(spLabels);
                    if (sPts.length < 3) return;
                    var col = polyPalette[spIdx % polyPalette.length];
                    var spStr = sPts.map(function (p) { return px(p.x).toFixed(1) + ',' + py(p.z).toFixed(1); }).join(' ');
                    s.push('<polygon points="' + spStr + '" fill="rgba(16,185,129,0.10)" stroke="' + col + '" stroke-width="2.6" pointer-events="none"/>');
                    var cxS = sPts.reduce(function (a, p) { return a + px(p.x); }, 0) / sPts.length;
                    var cyS = sPts.reduce(function (a, p) { return a + py(p.z); }, 0) / sPts.length;
                    s.push('<text x="' + cxS.toFixed(1) + '" y="' + (cyS + 3).toFixed(1) + '" text-anchor="middle" font-size="10.5" font-weight="bold" fill="' + col + '" pointer-events="none">S' + (spIdx + 1) + '</text>');
                });
            }
            // Active polygon outline in Polygon mode
            if (mode === 'polygon' && pts.length >= 2) {
                var pStr = pts.map(function (p) { return px(p.x).toFixed(1) + ',' + py(p.z).toFixed(1); }).join(' ');
                if (pts.length >= 3) {
                    s.push('<polygon points="' + pStr + '" fill="rgba(16,185,129,0.08)" stroke="#047857" stroke-width="2.6" pointer-events="none"/>');
                } else {
                    s.push('<polyline points="' + pStr + '" fill="none" stroke="#047857" stroke-width="2.4" stroke-dasharray="6 3" pointer-events="none"/>');
                }
            }

            // Clickable grid intersection vertices (in Polygon mode)
            if (mode === 'polygon') {
                xList.forEach(function (xo) {
                    zList.forEach(function (zo) {
                        var key = xo.label + '-' + zo.label;
                        var pIdx = polyLabels.indexOf(key);
                        var isSel = (pIdx !== -1);
                        var cx = px(xo.coord), cy = py(zo.coord);
                        s.push('<circle class="lvshape-pt" data-lbl="' + escHtml(key) + '" cx="' + cx + '" cy="' + cy + '" r="' + (isSel ? 9 : 6) + '" fill="' + (isSel ? '#059669' : '#ffffff') + '" stroke="' + (isSel ? '#064e3b' : '#1d4ed8') + '" stroke-width="2" style="cursor:pointer;"><title>' + escHtml(key) + ' (' + Geometry.fmtNum(xo.coord, 2) + ', ' + Geometry.fmtNum(zo.coord, 2) + ' ' + uShort + ')</title></circle>');
                        if (isSel) {
                            s.push('<text x="' + cx + '" y="' + (cy + 3.5) + '" text-anchor="middle" font-size="9.5" font-weight="bold" fill="#ffffff" pointer-events="none">' + (pIdx + 1) + '</text>');
                        }
                    });
                });
            }
            s.push('</svg>');
            return s.join('');
        }

        function summaryHtml() {
            var inc = computeIncludedBayMap();
            var incCnt = Object.keys(inc).length;
            var totCnt = grid.bays.length;
            if (mode === 'polygon') {
                var savedHtml = '';
                if (savedPolys.length > 0) {
                    savedHtml = '<div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:5px;">' +
                        savedPolys.map(function (sp, si) {
                            return '<span style="display:inline-flex;align-items:center;gap:4px;background:#dcfce7;border:1px solid #86efac;color:#14532d;padding:1px 6px;border-radius:999px;font-size:10.5px;">' +
                                '<strong>S' + (si + 1) + ':</strong> ' + escHtml(sp.join('→')) +
                                ' <button type="button" class="btn-lvs-del-sp" data-sp-idx="' + si + '" style="border:0;background:transparent;color:#991b1b;cursor:pointer;padding:0 2px;font-weight:700;" title="Remove Shape ' + (si + 1) + '">✕</button>' +
                            '</span>';
                        }).join('') +
                    '</div>';
                }
                if (polyLabels.length === 0 && savedPolys.length === 0) {
                    return '<span style="color:#64748b;">Click grid points in sequence around your zig-zag / L / T / U floor perimeter. To add <strong>another separate shape</strong> on this same level, click <strong>+ Add Another Shape</strong>.</span>';
                }
                var curTxt = polyLabels.length > 0
                    ? ('<strong>Current (' + polyLabels.length + ' pts):</strong> <code>' + escHtml(polyLabels.join(' → ')) + '</code>')
                    : '<span style="color:#64748b;">Click grid points to draw another shape on this same level, or click Apply Shape.</span>';
                var totPolys = getAllPolysLabels().length;
                return savedHtml + curTxt +
                    (totPolys > 0
                        ? (' — <span style="color:#065f46;font-weight:700;">' + totPolys + ' shape(s), ' + incCnt + ' of ' + totCnt + ' bays included</span>')
                        : ' — <span style="color:#b45309;">Click at least 3 grid points to close the shape.</span>');
            }
            return '<strong>Toggle Bays Mode:</strong> <span style="color:#065f46;font-weight:700;">' + incCnt + ' of ' + totCnt + ' bays included</span> — click any bay rectangle to turn it ON/OFF.';
        }

        function refresh() {
            var mPoly = $('btn-lvs-mode-poly'), mBays = $('btn-lvs-mode-bays'), undoBtn = $('btn-lvs-undo'), addPolyBtn = $('btn-lvs-save-poly');
            if (mPoly) mPoly.classList.toggle('btn-primary', mode === 'polygon');
            if (mBays) mBays.classList.toggle('btn-primary', mode === 'bays');
            if (undoBtn) { undoBtn.style.display = (mode === 'polygon') ? '' : 'none'; undoBtn.disabled = (polyLabels.length === 0); }
            if (addPolyBtn) { addPolyBtn.style.display = (mode === 'polygon') ? '' : 'none'; addPolyBtn.disabled = (polyLabels.length < 3); }
            var svgWrap = $('lvshape-svg-wrap');
            if (svgWrap) {
                svgWrap.innerHTML = buildSvg();
                if (mode === 'polygon') {
                    svgWrap.querySelectorAll('.lvshape-pt').forEach(function (dot) {
                        dot.onclick = function () {
                            var lbl = dot.getAttribute('data-lbl');
                            var idx = polyLabels.indexOf(lbl);
                            if (idx !== -1) polyLabels.splice(idx, 1);
                            else polyLabels.push(lbl);
                            refresh();
                        };
                    });
                } else {
                    svgWrap.querySelectorAll('.lvshape-bay').forEach(function (rect) {
                        rect.onclick = function () {
                            var lk = rect.getAttribute('data-bay-lbl');
                            var ik = rect.getAttribute('data-bay-idx');
                            if (selectedBayKeys[lk] || selectedBayKeys[ik]) {
                                delete selectedBayKeys[lk];
                                delete selectedBayKeys[ik];
                            } else {
                                selectedBayKeys[lk] = true;
                            }
                            refresh();
                        };
                    });
                }
            }
            var sumEl = $('lvshape-summary');
            if (sumEl) {
                sumEl.innerHTML = summaryHtml();
                sumEl.querySelectorAll('.btn-lvs-del-sp').forEach(function (db) {
                    db.onclick = function () {
                        var si = parseInt(db.getAttribute('data-sp-idx'), 10);
                        if (!isNaN(si) && si >= 0 && si < savedPolys.length) {
                            savedPolys.splice(si, 1);
                            refresh();
                        }
                    };
                });
            }
        }

        var otherEligibleLevels = (state.project.levels || []).filter(function (cand) {
            return cand && cand.id !== lv.id &&
                   cand.category !== 'founding' && cand.category !== 'plinth' &&
                   cand.category !== 'tie_below' && cand.category !== 'tie_above';
        });
        var multiLvHtml = otherEligibleLevels.length > 0
            ? ('<div style="padding:7px 10px;border:1px solid #cbd5e1;background:#f8fafc;border-radius:6px;display:flex;flex-direction:column;gap:5px;">' +
                '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">' +
                    '<strong style="font-size:11.5px;color:#0f172a;">Also apply this shape to other Floor / Roof level(s):</strong>' +
                    '<span style="display:inline-flex;gap:4px;">' +
                        '<button type="button" class="btn btn-sm" id="btn-lvs-lv-all" style="padding:1px 6px;font-size:10.5px;">All</button>' +
                        '<button type="button" class="btn btn-sm" id="btn-lvs-lv-none" style="padding:1px 6px;font-size:10.5px;">None</button>' +
                    '</span>' +
                '</div>' +
                '<div id="lvs-extra-levels" style="display:flex;flex-wrap:wrap;gap:6px 12px;max-height:76px;overflow-y:auto;">' +
                    otherEligibleLevels.map(function (ol) {
                        var eTag = (ol.elevation !== null && ol.elevation !== '' && isFinite(Number(ol.elevation))) ? (' (' + ol.elevation + ' ' + uShort + ')') : '';
                        return '<label style="display:inline-flex;align-items:center;gap:4px;font-size:11.5px;cursor:pointer;white-space:nowrap;">' +
                            '<input type="checkbox" class="lvs-lv-cb" data-lvid="' + escHtml(ol.id) + '"> ' + escHtml(ol.name || ol.category) + escHtml(eTag) +
                        '</label>';
                    }).join('') +
                '</div>' +
            '</div>')
            : '';

        var body =
            '<div style="font-size:12px;color:#334155;display:flex;flex-direction:column;gap:8px;">' +
                '<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;">' +
                    '<div class="btn-group">' +
                        '<button type="button" class="btn btn-sm" id="btn-lvs-mode-poly">Pick Grid Points (Polygon)</button>' +
                        '<button type="button" class="btn btn-sm" id="btn-lvs-mode-bays">Toggle Bays (Panels)</button>' +
                    '</div>' +
                    '<div class="btn-group">' +
                        '<button type="button" class="btn btn-sm btn-primary" id="btn-lvs-save-poly" title="Save current polygon and draw another separate shape on this same level">+ Add Another Shape</button>' +
                        '<button type="button" class="btn btn-sm" id="btn-lvs-undo">Undo Point</button>' +
                        '<button type="button" class="btn btn-sm" id="btn-lvs-all">Select All</button>' +
                        '<button type="button" class="btn btn-sm" id="btn-lvs-clear">Clear</button>' +
                    '</div>' +
                '</div>' +
                '<div id="lvshape-svg-wrap"></div>' +
                '<div id="lvshape-summary" style="padding:7px 10px;border:1px solid #e2e8f0;background:#fff;border-radius:6px;line-height:1.45;"></div>' +
                multiLvHtml +
                '<div style="font-size:11px;color:#64748b;">Tip: Beams, slabs, and (for <em>Other Roof</em> above Main Roof) columns strictly follow this zig-zag boundary. Empty notches/courtyards get zero beams or slabs.</div>' +
            '</div>';

        function collectTargetLevels() {
            var targets = [lv];
            document.querySelectorAll('#lvs-extra-levels .lvs-lv-cb:checked').forEach(function (cb) {
                var lid = cb.getAttribute('data-lvid');
                var found = (state.project.levels || []).find(function (x) { return x && x.id === lid; });
                if (found && targets.indexOf(found) === -1) targets.push(found);
            });
            return targets;
        }

        showModal('Pick Floor / Roof Shape — ' + (lv.name || 'Level'), body, [
            { label: 'Cancel', cls: 'btn', onClick: restoreW },
            {
                label: 'Reset to Full Grid',
                cls: 'btn',
                onClick: function () {
                    var targetLvs = collectTargetLevels();
                    restoreW();
                    if (typeof onApply === 'function') onApply(null, targetLvs);
                }
            },
            {
                label: 'Apply Shape',
                cls: 'btn btn-success',
                onClick: function () {
                    var targetLvs = collectTargetLevels();
                    restoreW();
                    var inc = computeIncludedBayMap();
                    var incKeys = Object.keys(inc);
                    if (incKeys.length === 0) {
                        showToast(mode === 'polygon' ? 'Pick at least 3 grid points enclosing at least 1 bay.' : 'Select at least 1 bay.', 'warning');
                        return;
                    }
                    // Compute bounding X/Z range labels for summary display
                    var ixMin = Infinity, ixMax = -Infinity, izMin = Infinity, izMax = -Infinity;
                    incKeys.forEach(function (k) {
                        var p = k.split(',');
                        var ix = parseInt(p[0], 10), iz = parseInt(p[1], 10);
                        if (ix < ixMin) ixMin = ix; if (ix + 1 > ixMax) ixMax = ix + 1;
                        if (iz < izMin) izMin = iz; if (iz + 1 > izMax) izMax = iz + 1;
                    });
                    var xRngStr = grid.xLabels[ixMin] + '-' + grid.xLabels[ixMax];
                    var zRngStr = grid.zLabels[izMin] + '-' + grid.zLabels[izMax];
                    if (typeof onApply === 'function') {
                        var finalPolys = (mode === 'polygon') ? getAllPolysLabels() : [];
                        onApply({
                            shapeMode: mode,
                            rangePolygon: finalPolys.length > 0 ? finalPolys[0].slice() : [],
                            rangePolygons: finalPolys.map(function (arr) { return arr.slice(); }),
                            rangeBays: (mode === 'bays') ? incKeys.map(function (k) {
                                var p = k.split(',');
                                return grid.xLabels[parseInt(p[0], 10)] + '|' + grid.zLabels[parseInt(p[1], 10)];
                            }) : [],
                            bayCount: incKeys.length,
                            shapeCount: finalPolys.length,
                            xRange: xRngStr,
                            zRange: zRngStr
                        }, targetLvs);
                    }
                }
            }
        ]);
        refresh();
        if ($('btn-lvs-lv-all')) $('btn-lvs-lv-all').onclick = function () {
            document.querySelectorAll('#lvs-extra-levels .lvs-lv-cb').forEach(function (cb) { cb.checked = true; });
        };
        if ($('btn-lvs-lv-none')) $('btn-lvs-lv-none').onclick = function () {
            document.querySelectorAll('#lvs-extra-levels .lvs-lv-cb').forEach(function (cb) { cb.checked = false; });
        };
        if ($('btn-lvs-mode-poly')) $('btn-lvs-mode-poly').onclick = function () {
            if (mode === 'polygon') return;
            mode = 'polygon';
            refresh();
        };
        if ($('btn-lvs-mode-bays')) $('btn-lvs-mode-bays').onclick = function () {
            if (mode === 'bays') return;
            // Carry over current polygon bays so switching modes feels seamless
            var inc = computeIncludedBayMap();
            selectedBayKeys = Object.create(null);
            Object.keys(inc).forEach(function (k) {
                var p = k.split(',');
                selectedBayKeys[grid.xLabels[parseInt(p[0], 10)] + '|' + grid.zLabels[parseInt(p[1], 10)]] = true;
            });
            mode = 'bays';
            refresh();
        };
        if ($('btn-lvs-save-poly')) $('btn-lvs-save-poly').onclick = function () {
            if (polyLabels.length < 3) return;
            savedPolys.push(polyLabels.slice());
            polyLabels = [];
            refresh();
        };
        if ($('btn-lvs-undo')) $('btn-lvs-undo').onclick = function () { polyLabels.pop(); refresh(); };
        if ($('btn-lvs-all')) $('btn-lvs-all').onclick = function () {
            if (mode === 'polygon') {
                polyLabels = [
                    grid.xLabels[0] + '-' + grid.zLabels[0],
                    grid.xLabels[xList.length - 1] + '-' + grid.zLabels[0],
                    grid.xLabels[xList.length - 1] + '-' + grid.zLabels[zList.length - 1],
                    grid.xLabels[0] + '-' + grid.zLabels[zList.length - 1]
                ];
            } else {
                selectedBayKeys = Object.create(null);
                grid.bays.forEach(function (b) { selectedBayKeys[grid.xLabels[b.ix] + '|' + grid.zLabels[b.iz]] = true; });
            }
            refresh();
        };
        if ($('btn-lvs-clear')) $('btn-lvs-clear').onclick = function () {
            if (mode === 'polygon') { polyLabels = []; savedPolys = []; }
            else selectedBayKeys = Object.create(null);
            refresh();
        };
        var closeX = $('modal-close-x');
        if (closeX) closeX.addEventListener('click', restoreW, { once: true });
    }

    function renderColHeightsTable() {
        var tbody = document.querySelector('#col-heights-table tbody');
        if (!tbody) return;
        tbody.innerHTML = '';
        var list = (state.project.options && state.project.options.columnTopOverrides) || [];
        list.forEach(function (ov, idx) {
            var tr = document.createElement('tr');
            tr.innerHTML =
                '<td><input type="text" data-f="location" value="' + escHtml(ov.location || '') + '" placeholder="X2-Z2, X1-Z1\', Z12, X1-Z*"></td>' +
                '<td><input type="number" step="0.001" data-f="baseElevation" value="' + valOrEmpty(ov.baseElevation) + '" placeholder="Default Founding"></td>' +
                '<td><input type="number" step="0.001" data-f="topElevation" value="' + valOrEmpty(ov.topElevation) + '" placeholder="e.g. 11.0 (higher) or 3.5 (lower)"></td>' +
                '<td><button class="btn btn-sm btn-danger">✕</button></td>';
            tr.querySelector('button').onclick = function () {
                state.project.options.columnTopOverrides.splice(idx, 1);
                renderColHeightsTable();
                ensureModelGenerated();
                renderOverviewStats();
            };
            tr.querySelectorAll('input').forEach(function (inp) {
                inp.addEventListener('input', function () {
                    var f = inp.getAttribute('data-f');
                    ov[f] = (f === 'location') ? inp.value : (inp.value === '' ? null : Number(inp.value));
                    ensureModelGenerated();
                    renderOverviewStats();
                });
            });
            tbody.appendChild(tr);
        });
    }

    // Levels Table & Elevation SVG
    function renderLevelsTable() {
        var tbody = document.querySelector('#levels-table tbody');
        tbody.innerHTML = '';
        var levels = state.project.levels || [];

        levels.forEach(function (lv, idx) {
            var isBlank = (lv.elevation === null || lv.elevation === '' || lv.elevation === undefined);
            var tr = document.createElement('tr');
            if (lv.enabled && isBlank) tr.className = 'row-missing';
            else if (!lv.enabled) tr.className = 'row-disabled';

            tr.innerHTML =
                '<td style="text-align:center;"><input type="checkbox" data-act="enabled" data-idx="' + idx + '"' + (lv.enabled ? ' checked' : '') + '></td>' +
                '<td><input type="text" data-act="name" data-idx="' + idx + '" value="' + escHtml(lv.name) + '"></td>' +
                '<td><select data-act="category" data-idx="' + idx + '">' +
                    optHtml('founding', 'Founding / Base', lv.category) +
                    optHtml('tie_below', 'Tie Beam (Below)', lv.category) +
                    optHtml('plinth', 'Plinth Beam', lv.category) +
                    optHtml('tie_above', 'Tie Beam (Above)', lv.category) +
                    optHtml('floor', 'Floor Beam', lv.category) +
                    optHtml('roof', 'Roof Beam', lv.category) +
                    optHtml('additional', 'Additional Level', lv.category) +
                '</select>' +
                (lv.category === 'roof'
                    ? '<div style="display:flex;gap:8px;margin-top:4px;font-size:10.5px;color:#334155;white-space:nowrap;" title="Only columns inside an Other Roof\'s X/Z grid range extend above the Main Roof.">' +
                        '<label style="display:inline-flex;align-items:center;gap:3px;cursor:pointer;"><input type="checkbox" data-act="roofType" data-val="main" data-idx="' + idx + '"' + (lv.roofType !== 'other' ? ' checked' : '') + '> Main Roof</label>' +
                        '<label style="display:inline-flex;align-items:center;gap:3px;cursor:pointer;"><input type="checkbox" data-act="roofType" data-val="other" data-idx="' + idx + '"' + (lv.roofType === 'other' ? ' checked' : '') + '> Other Roof</label>' +
                      '</div>'
                    : '') +
                '</td>' +
                '<td><input type="number" step="0.001" data-act="elevation" data-idx="' + idx + '" value="' + valOrEmpty(lv.elevation) + '" placeholder="Not specified" class="' + (isBlank && lv.mandatory ? 'error-field' : (isBlank ? 'missing-field' : '')) + '"></td>' +
                '<td><input type="text" data-act="reference" data-idx="' + idx + '" value="' + escHtml(lv.reference || '') + '"></td>' +
                '<td><select data-act="mandatory" data-idx="' + idx + '">' +
                    optHtml('true', 'Mandatory', String(Boolean(lv.mandatory))) +
                    optHtml('false', 'Optional', String(Boolean(lv.mandatory))) +
                '</select></td>' +
                '<td style="text-align:center;"><input type="checkbox" data-act="hasBeams" data-idx="' + idx + '"' + (lv.hasBeams ? ' checked' : '') + '></td>' +
                '<td style="text-align:center;">' + (lv.category === 'plinth' || lv.category === 'tie_below' || lv.category === 'tie_above'
                    ? '<span class="tag tag-slate" title="Slabs are never modelled at Plinth or Tie Beam levels">No Slab</span>'
                    : '<input type="checkbox" data-act="hasSlab" data-idx="' + idx + '"' + (lv.hasSlab ? ' checked' : '') + '>') + '</td>' +
                '<td>' + (lv.category === 'plinth' || lv.category === 'founding' || lv.category === 'tie_below' || lv.category === 'tie_above'
                    ? '<span class="text-muted" style="font-size:11.5px;">—</span>'
                    : '<input type="number" min="1" step="1" data-act="slabThicknessMm" data-idx="' + idx + '" value="' + valOrEmpty(lv.slabThicknessMm) + '" placeholder="Default" title="Optional override for this level (leave blank to use Member Properties default)">') + '</td>' +
                '<td>' + (lv.category === 'founding' || lv.category === 'plinth' || lv.category === 'tie_below' || lv.category === 'tie_above'
                    ? '<span class="text-muted" style="font-size:11.5px;">—</span>'
                    : '<input type="text" data-act="xRange" data-idx="' + idx + '" value="' + escHtml(lv.xRange || '') + '" placeholder="All (e.g. X1-X4)" title="Optional X grid range for partial floor. Blank = full grid." style="font-size:11.5px;">') + '</td>' +
                '<td>' + (lv.category === 'founding' || lv.category === 'plinth' || lv.category === 'tie_below' || lv.category === 'tie_above'
                    ? '<span class="text-muted" style="font-size:11.5px;">—</span>'
                    : '<input type="text" data-act="zRange" data-idx="' + idx + '" value="' + escHtml(lv.zRange || '') + '" placeholder="All (e.g. Z1-Z3)" title="Optional Z grid range for partial floor. Blank = full grid." style="font-size:11.5px;">') + '</td>' +
                '<td style="white-space:nowrap;">' + (lv.category === 'founding' || lv.category === 'plinth' || lv.category === 'tie_below' || lv.category === 'tie_above'
                    ? '<span class="text-muted" style="font-size:11.5px;">—</span>'
                    : (function () {
                        var hasShape = Boolean((lv.shapeMode === 'polygon' && ((Array.isArray(lv.rangePolygons) && lv.rangePolygons.length > 0) || (Array.isArray(lv.rangePolygon) && lv.rangePolygon.length >= 3))) ||
                                               (lv.shapeMode === 'bays' && Array.isArray(lv.rangeBays) && lv.rangeBays.length > 0));
                        var polyCntLbl = (Array.isArray(lv.rangePolygons) && lv.rangePolygons.length >= 2) ? (lv.rangePolygons.length + ' shapes') : ((lv.rangePolygon || []).length + ' pts');
                        var lbl = hasShape ? ('Zig-Zag (' + (lv.shapeMode === 'polygon' ? polyCntLbl : (lv.rangeBays.length + ' bays')) + ')') : 'Pick Shape...';
                        return '<button type="button" class="btn btn-sm ' + (hasShape ? 'btn-success' : '') + '" data-act="pickShape" data-idx="' + idx + '" style="padding:2px 7px;font-size:11px;" title="Pick zig-zag or arbitrary floor/roof shape using grid points or bay toggles">' + escHtml(lbl) + '</button>' +
                               (hasShape ? ' <button type="button" class="btn btn-sm" data-act="clearShape" data-idx="' + idx + '" style="padding:1px 5px;font-size:10.5px;" title="Clear custom shape (revert to rectangular / full grid)">✕</button>' : '');
                    })()) + '</td>' +
                '<td style="white-space:nowrap;">' +
                    '<button class="btn btn-sm" data-act="dup" data-idx="' + idx + '" title="Duplicate level" style="margin-right:3px;padding:2px 6px;">⧉</button>' +
                    '<button class="btn btn-sm btn-danger" data-act="del" data-idx="' + idx + '" title="Delete level" style="padding:2px 7px;">✕</button>' +
                '</td>';
            tbody.appendChild(tr);
        });

        tbody.querySelectorAll('input,select,button').forEach(function (el) {
            var idx = parseInt(el.getAttribute('data-idx'), 10);
            var act = el.getAttribute('data-act');
            if (act === 'pickShape') {
                el.onclick = function () {
                    var lvTarget = state.project.levels[idx];
                    openLevelShapePickerModal(lvTarget, function (res, targetLvs) {
                        var list = (Array.isArray(targetLvs) && targetLvs.length > 0) ? targetLvs : [lvTarget];
                        list.forEach(function (tLv) {
                            if (!res) {
                                tLv.shapeMode = null;
                                tLv.rangePolygon = [];
                                tLv.rangePolygons = [];
                                tLv.rangeBays = [];
                                tLv.xRange = '';
                                tLv.zRange = '';
                            } else {
                                tLv.shapeMode = res.shapeMode;
                                tLv.rangePolygon = res.rangePolygon.slice();
                                tLv.rangePolygons = (res.rangePolygons || []).map(function (a) { return a.slice(); });
                                tLv.rangeBays = res.rangeBays.slice();
                                tLv.xRange = res.xRange;
                                tLv.zRange = res.zRange;
                            }
                        });
                        if (!res) {
                            showToast('Reset ' + list.length + ' level(s) to full rectangular grid.', 'info');
                        } else {
                            var shNote = (res.shapeCount >= 2) ? (res.shapeCount + ' shapes, ') : '';
                            showToast('Applied ' + (res.shapeMode === 'polygon' ? 'polygon' : 'custom bay') + ' shape (' + shNote + res.bayCount + ' bays) to ' + list.length + ' level(s).', 'success');
                        }
                        renderLevelsTable();
                        renderElevationSvg();
                        ensureModelGenerated();
                        renderOverviewStats();
                    });
                };
                return;
            }
            if (act === 'clearShape') {
                el.onclick = function () {
                    var lvTarget = state.project.levels[idx];
                    lvTarget.shapeMode = null;
                    lvTarget.rangePolygon = [];
                    lvTarget.rangePolygons = [];
                    lvTarget.rangeBays = [];
                    lvTarget.xRange = '';
                    lvTarget.zRange = '';
                    renderLevelsTable();
                    renderElevationSvg();
                    ensureModelGenerated();
                    renderOverviewStats();
                    showToast('Cleared custom shape for "' + lvTarget.name + '".', 'info');
                };
                return;
            }
            if (act === 'del') {
                el.onclick = function () {
                    state.project.levels.splice(idx, 1);
                    renderLevelsTable();
                    ensureModelGenerated();
                    renderOverviewStats();
                };
                return;
            }
            if (act === 'dup') {
                el.onclick = function () {
                    var src = state.project.levels[idx];
                    var copy = JSON.parse(JSON.stringify(src));
                    copy.id = InputManager.uid('lv');
                    copy.name = Geometry.isAutoLevelLabel(src.name)
                        ? Geometry.formatLevelLabel(copy.category, null, state.project.lengthUnit)
                        : ((src.name || 'Level') + ' Copy');
                    copy.mandatory = false;
                    copy.elevation = null; // Prompt user explicitly for the new elevation
                    if (copy.category === 'plinth') copy.hasSlab = false;
                    state.project.levels.splice(idx + 1, 0, copy);
                    renderLevelsTable();
                    ensureModelGenerated();
                    renderOverviewStats();
                    showToast('Duplicated "' + src.name + '". Enter its elevation to activate.', 'info');
                };
                return;
            }
            var evt = (el.type === 'checkbox' || el.tagName === 'SELECT') ? 'change' : 'input';
            el.addEventListener(evt, function () {
                var lv = state.project.levels[idx];
                if (act === 'enabled' || act === 'hasBeams') lv[act] = el.checked;
                else if (act === 'hasSlab') lv.hasSlab = (lv.category === 'plinth' || lv.category === 'tie_below' || lv.category === 'tie_above') ? false : el.checked;
                else if (act === 'slabThicknessMm') lv.slabThicknessMm = (el.value === '' ? null : Number(el.value));
                else if (act === 'xRange' || act === 'zRange') {
                    lv[act] = el.value.trim();
                    if (lv.shapeMode) {
                        lv.shapeMode = null;
                        lv.rangePolygon = [];
                        lv.rangePolygons = [];
                        lv.rangeBays = [];
                    }
                }
                else if (act === 'roofType') {
                    var rVal = el.getAttribute('data-val') || 'main';
                    lv.roofType = rVal;
                    renderLevelsTable();
                    ensureModelGenerated();
                    renderOverviewStats();
                    return;
                }
                else if (act === 'category') {
                    lv.category = el.value;
                    if (lv.category === 'roof' && lv.roofType !== 'other') {
                        lv.roofType = 'main';
                    }
                    if (lv.category === 'plinth' || lv.category === 'tie_below' || lv.category === 'tie_above') {
                        lv.hasSlab = false;
                        lv.xRange = '';
                        lv.zRange = '';
                        lv.shapeMode = null;
                        lv.rangePolygon = [];
                        lv.rangePolygons = [];
                        lv.rangeBays = [];
                    }
                    if (Geometry.isAutoLevelLabel(lv.name)) {
                        lv.name = Geometry.formatLevelLabel(lv.category, lv.elevation, state.project.lengthUnit);
                    }
                    renderLevelsTable();
                    ensureModelGenerated();
                    renderOverviewStats();
                    return;
                }
                else if (act === 'mandatory') lv.mandatory = (el.value === 'true');
                else if (act === 'elevation') {
                    lv.elevation = el.value === '' ? null : Number(el.value);
                    if (el.value !== '' && !lv.enabled && !lv.mandatory) lv.enabled = true;
                    if (Geometry.isAutoLevelLabel(lv.name)) {
                        lv.name = Geometry.formatLevelLabel(lv.category, lv.elevation, state.project.lengthUnit);
                        var nameInp = tbody.querySelector('input[data-act="name"][data-idx="' + idx + '"]');
                        if (nameInp) nameInp.value = lv.name;
                    }
                } else lv[act] = el.value;
                renderElevationSvg();
                ensureModelGenerated();
                renderOverviewStats();
            });
        });

        renderElevationSvg();
        if (typeof renderLevelSecCountTable === 'function') renderLevelSecCountTable();
    }

    function renderAutoSecAuditTable() {
        var panel = $('auto-sec-panel');
        var sumEl = $('auto-sec-audit-summary');
        var wrap = $('auto-sec-audit-table-wrap');
        if (!panel || !wrap) return;
        var opt = (state.project && state.project.options) || {};
        var isAuto = (opt.beamArrangement === 'sec_auto_is456');
        panel.style.display = isAuto ? 'block' : 'none';
        if (!isAuto) return;
        ensureModelGenerated();
        var res = state.lastResult;
        var lpMap = (res && res.model && res.model.levelPlans) || {};
        var grid = res && res.grid;
        var rows = [];
        var fallbackLevels = {};
        var heavyCount = 0, beamsTotal = 0;

        ((grid && grid.activeLevels) || []).forEach(function (lv) {
            if (!lv || !lv.hasBeams || lv.category === 'plinth' || lv.category === 'tie_below' || lv.category === 'tie_above' || lv.category === 'founding') return;
            var lp = lpMap[lv.id];
            if (!lp || !Array.isArray(lp.bayPlans)) return;
            lp.bayPlans.forEach(function (bp) {
                var ev = (bp.sec && bp.sec.autoEval) || MemberGenerator.evaluateAutoSecondaryBay(bp.bay, lv, state.project, grid.unit);
                if (!ev) return;
                if (!ev.hasLoad) fallbackLevels[lv.name] = true;
                if (ev.loadClass === 'heavy') heavyCount++;
                beamsTotal += ev.secCount;
                rows.push(ev);
            });
        });

        var fbNames = Object.keys(fallbackLevels);
        if (sumEl) {
            sumEl.innerHTML = 'Evaluated <strong>' + rows.length + '</strong> bay(s) · <strong>' + beamsTotal + '</strong> auto secondary beam(s) · ' +
                'Heavy bays (&gt;5 kN/m²): <strong>' + heavyCount + '</strong>' +
                (fbNames.length ? (' · <span style="color:#b45309;font-weight:600;">No LL entered on ' + escHtml(fbNames.join(', ')) + ' — assuming Normal (≤ 5 kN/m²). Entering LL in Tab 4 revises automatically.</span>') : '');
        }
        if (!rows.length) {
            wrap.innerHTML = '<div class="text-muted" style="padding:10px;font-size:11.5px;">No floor/roof bays available yet.</div>';
            return;
        }
        var html = '<table class="data-table" style="font-size:11px;margin:0;"><thead><tr>' +
            '<th>Level</th><th>Bay</th><th>lx × ly (m)</th><th>ly/lx</th><th>Init Class</th><th>Live Load</th><th>Load Class</th><th>Sec. Beams</th><th>Sub-panel</th><th>Notes</th></tr></thead><tbody>';
        rows.slice(0, 120).forEach(function (ev) {
            var bmTxt = ev.secCount === 0
                ? '<span style="color:#15803d;font-weight:600;">0 (PASS)</span>'
                : ('<strong>' + ev.secCount + '</strong> along ' + ev.dir + ' @ ' + ev.spacingM.toFixed(2) + ' m');
            var subTxt = ev.secCount === 0 ? '—' : (ev.subShort.toFixed(2) + '×' + ev.subLong.toFixed(2) + ' (' + ev.subClass + ')');
            var llTxt = ev.hasLoad ? (ev.llKnM2.toFixed(2) + ' kN/m²') : '<span style="color:#b45309;">—</span>';
            var clsTag = ev.loadClass === 'heavy'
                ? '<span style="background:#fee2e2;color:#991b1b;padding:1px 6px;border-radius:10px;font-weight:600;">Heavy</span>'
                : '<span style="background:#dbeafe;color:#1e40af;padding:1px 6px;border-radius:10px;font-weight:600;">Normal</span>';
            var warnTxt = ev.warnings.length ? ('<span style="color:#b45309;">' + escHtml(ev.warnings.join('; ')) + '</span>') : '<span style="color:#15803d;">OK</span>';
            html += '<tr><td>' + escHtml(ev.levelName) + '</td><td>' + escHtml(ev.bayId) + '</td>' +
                '<td>' + ev.lx.toFixed(2) + ' × ' + ev.ly.toFixed(2) + '</td><td>' + ev.ratio.toFixed(2) + '</td>' +
                '<td>' + escHtml(ev.initClass) + '</td><td>' + llTxt + '</td><td>' + clsTag + '</td>' +
                '<td>' + bmTxt + '</td><td>' + escHtml(subTxt) + '</td><td>' + warnTxt + '</td></tr>';
        });
        html += '</tbody></table>';
        if (rows.length > 120) html += '<div class="text-muted" style="padding:4px 8px;font-size:10.5px;">Showing first 120 of ' + rows.length + ' bays.</div>';
        wrap.innerHTML = html;
    }

    function renderLevelSecCountTable() {
        var tbody = document.querySelector('#level-sec-count-table tbody');
        if (!tbody) return;
        var p = state.project;
        if (!p.options) p.options = {};
        if (!p.options.levelSecCountOverrides || typeof p.options.levelSecCountOverrides !== 'object') {
            p.options.levelSecCountOverrides = {};
        }
        var ovs = p.options.levelSecCountOverrides;
        var defCnt = (p.options.secondaryCountPerBay !== undefined && p.options.secondaryCountPerBay !== '') ? p.options.secondaryCountPerBay : 1;
        var eligible = (p.levels || []).filter(function (l) {
            return l && l.enabled && l.hasBeams && l.category !== 'founding' && l.category !== 'tie_below' && l.category !== 'tie_above' && l.category !== 'plinth';
        });
        if (eligible.length === 0) {
            tbody.innerHTML = '<tr><td colspan="4" class="text-muted">No active Floor or Roof levels with beams yet.</td></tr>';
            return;
        }
        var catLbl = { floor: 'Floor', roof: 'Roof', additional: 'Additional' };
        tbody.innerHTML = eligible.map(function (lv) {
            var curOv = (ovs[lv.id] !== undefined && ovs[lv.id] !== null && ovs[lv.id] !== '') ? ovs[lv.id] : '';
            var elevStr = (lv.elevation === null || lv.elevation === '' || lv.elevation === undefined) ? '—' : lv.elevation;
            return '<tr>' +
                '<td><strong>' + escHtml(lv.name) + '</strong></td>' +
                '<td><span class="tag ' + (lv.category === 'roof' ? 'tag-amber' : 'tag-blue') + '">' + escHtml(catLbl[lv.category] || lv.category) + '</span></td>' +
                '<td>' + escHtml(elevStr) + '</td>' +
                '<td><input type="number" step="1" min="0" max="10" data-lsc-id="' + escHtml(lv.id) + '" value="' + escHtml(curOv) + '" placeholder="Default (' + defCnt + ')" style="width:100%;padding:3px 6px;font-size:12px;"></td>' +
            '</tr>';
        }).join('');
        tbody.querySelectorAll('input[data-lsc-id]').forEach(function (inp) {
            inp.addEventListener('input', function () {
                var lid = inp.getAttribute('data-lsc-id');
                if (inp.value === '') delete p.options.levelSecCountOverrides[lid];
                else p.options.levelSecCountOverrides[lid] = Math.max(0, Math.min(10, parseInt(inp.value, 10) || 0));
                ensureModelGenerated();
                renderOverviewStats();
            });
        });
    }

    function optHtml(val, label, current) {
        return '<option value="' + val + '"' + (val === current ? ' selected' : '') + '>' + label + '</option>';
    }

    function renderElevationSvg() {
        var wrap = $('elevation-svg');
        var grid = Geometry.buildGrid(state.project);
        var levels = grid.activeLevels;
        var u = Geometry.unitShort(state.project.lengthUnit);
        if (levels.length === 0) {
            wrap.innerHTML = '<div class="text-muted">No active levels with numeric elevations yet.</div>';
            return;
        }
        var minY = levels[0].elevation;
        var maxY = levels[levels.length - 1].elevation;
        var range = Math.max(maxY - minY, 1);

        // Build full labels first so viewBox width fits the longest label with zero clipping
        var levelItems = levels.map(function (lv) {
            var isOtherRoof = (lv.category === 'roof' && lv.roofType === 'other');
            var rTag = lv.category === 'roof' ? (isOtherRoof ? ' [Other Roof]' : ' [Main Roof]') : '';
            var shpTag = (lv.shapeMode === 'polygon' && ((Array.isArray(lv.rangePolygons) && lv.rangePolygons.length > 0) || (Array.isArray(lv.rangePolygon) && lv.rangePolygon.length >= 3))) || (lv.shapeMode === 'bays' && Array.isArray(lv.rangeBays) && lv.rangeBays.length > 0)
                ? ((Array.isArray(lv.rangePolygons) && lv.rangePolygons.length >= 2) ? (' [' + lv.rangePolygons.length + ' Shapes]') : ' [Zig-Zag]')
                : '';
            var text = lv.name + rTag + shpTag + (lv.hasSlab && lv.category !== 'plinth' ? ' [Slab]' : '');
            return { lv: lv, isOtherRoof: isOtherRoof, text: text };
        });

        var maxLabelChars = levelItems.reduce(function (mx, it) { return Math.max(mx, it.text.length); }, 20);
        var colX1 = 100, colX2 = 340; // frame zone X span
        var leftElevX = colX1 - 10;
        var rightLblX = colX2 + 16;
        var estRightW = Math.max(360, Math.ceil(maxLabelChars * 6.9) + 28);
        var W = rightLblX + estRightW;

        // Generous dynamic height so every floor and close tie/co-planar level stays readable
        var minGap = 20;
        var H = Math.max(380, levelItems.length * 42 + 64);
        var topPad = 32, botPad = 36;
        var scaleY = (H - topPad - botPad) / range;

        // Assign true elevation Y positions & resolve label overlap cleanly (co-planar & close levels)
        var elevTol = (state.project.lengthUnit === 'MILLIMETER') ? 1.0 : 1e-4;
        var rightLabels = levelItems.map(function (it) {
            var yPx = H - botPad - (it.lv.elevation - minY) * scaleY;
            return { item: it, yPx: yPx, labelY: yPx, color: it.lv.hasBeams ? (it.isOtherRoof ? '#5b21b6' : '#334155') : '#b91c1c' };
        });
        // Sort bottom-to-top (largest yPx first) and push upward if closer than minGap
        rightLabels.sort(function (a, b) {
            if (Math.abs(b.yPx - a.yPx) > 0.01) return b.yPx - a.yPx;
            return (a.item.isOtherRoof ? 1 : 0) - (b.item.isOtherRoof ? 1 : 0);
        });
        for (var ri = 1; ri < rightLabels.length; ri++) {
            var prevL = rightLabels[ri - 1], curL = rightLabels[ri];
            if (prevL.labelY - curL.labelY < minGap) {
                curL.labelY = prevL.labelY - minGap;
            }
        }
        // If pushed above top margin, expand SVG height downward cleanly via shift
        var shiftDown = 0;
        if (rightLabels.length > 0 && rightLabels[rightLabels.length - 1].labelY < 20) {
            shiftDown = 20 - rightLabels[rightLabels.length - 1].labelY;
            H += shiftDown;
            rightLabels.forEach(function (rl) { rl.yPx += shiftDown; rl.labelY += shiftDown; });
        }

        // Deduplicate left elevation labels for co-planar levels (e.g. Floor & Other Roof both @ 9.4 m)
        var leftElevGroups = [];
        levelItems.forEach(function (it) {
            var yPx = H - botPad - (it.lv.elevation - minY) * scaleY;
            var hit = leftElevGroups.find(function (g) { return Math.abs(g.elev - it.lv.elevation) <= elevTol; });
            if (!hit) leftElevGroups.push({ elev: it.lv.elevation, yPx: yPx, labelY: yPx });
        });
        leftElevGroups.sort(function (a, b) { return b.yPx - a.yPx; });
        for (var li = 1; li < leftElevGroups.length; li++) {
            if (leftElevGroups[li - 1].labelY - leftElevGroups[li].labelY < minGap) {
                leftElevGroups[li].labelY = leftElevGroups[li - 1].labelY - minGap;
            }
        }

        var svg = ['<svg width="100%" viewBox="0 0 ' + W + ' ' + H + '" style="max-width:' + Math.max(820, W) + 'px;min-height:' + Math.min(H, 380) + 'px;font-family:monospace;">'];
        var topPx = H - botPad - (maxY - minY) * scaleY;
        var botPx = H - botPad;
        var mainRoofLv = null;
        levels.forEach(function (lv) {
            if (lv.category === 'roof' && lv.roofType !== 'other') {
                if (!mainRoofLv || lv.elevation > mainRoofLv.elevation) mainRoofLv = lv;
            }
        });
        var mainRoofTopPx = mainRoofLv ? (H - botPad - (mainRoofLv.elevation - minY) * scaleY) : topPx;
        var hasHigherOtherRoof = Boolean(mainRoofLv && maxY > mainRoofLv.elevation + 1e-5);

        // Columns line representation: outer columns stop at Main Roof if higher Other Roofs exist
        [colX1 + 26, (colX1 + colX2) / 2, colX2 - 26].forEach(function (cx, cIdx) {
            var colTopPx = (hasHigherOtherRoof && cIdx !== 1) ? mainRoofTopPx : topPx;
            svg.push('<line x1="' + cx + '" y1="' + colTopPx + '" x2="' + cx + '" y2="' + botPx + '" stroke="#3b82f6" stroke-width="4"/>');
        });

        // Draw structural level lines (Main/Floor first, Other Roof purple bar on top so co-planar levels both show clearly)
        var drawOrder = levelItems.slice().sort(function (a, b) { return (a.isOtherRoof ? 1 : 0) - (b.isOtherRoof ? 1 : 0); });
        drawOrder.forEach(function (it) {
            var lv = it.lv;
            var yPx = H - botPad - (lv.elevation - minY) * scaleY;
            var stroke = lv.hasBeams ? (it.isOtherRoof ? '#7c3aed' : '#f59e0b') : '#ef4444';
            var x1 = it.isOtherRoof ? (colX1 + 75) : colX1;
            var x2 = it.isOtherRoof ? (colX2 - 75) : colX2;
            svg.push('<line x1="' + x1 + '" y1="' + yPx + '" x2="' + x2 + '" y2="' + yPx + '" stroke="' + stroke + '" stroke-width="' + (lv.hasBeams ? 3.5 : 2) + '"' + (lv.hasBeams ? '' : ' stroke-dasharray="5 3"') + '/>');
        });

        // Left elevation text (deduplicated, with subtle leader if shifted)
        leftElevGroups.forEach(function (g) {
            if (Math.abs(g.labelY - g.yPx) > 2) {
                svg.push('<line x1="' + (leftElevX + 2) + '" y1="' + g.labelY + '" x2="' + (colX1 - 2) + '" y2="' + g.yPx + '" stroke="#cbd5e1" stroke-width="1" stroke-dasharray="2 2"/>');
            }
            svg.push('<text x="' + leftElevX + '" y="' + (g.labelY + 4) + '" text-anchor="end" font-size="11" font-weight="bold" fill="#0f172a">' + g.elev + ' ' + u + '</text>');
        });

        // Right level labels (anti-overlapped, with crisp leader line when offset from beam line)
        rightLabels.forEach(function (rl) {
            if (Math.abs(rl.labelY - rl.yPx) > 2) {
                svg.push('<line x1="' + (colX2 + 2) + '" y1="' + rl.yPx + '" x2="' + (rightLblX - 4) + '" y2="' + rl.labelY + '" stroke="#94a3b8" stroke-width="1" stroke-dasharray="2 2"/>');
            }
            svg.push('<text x="' + rightLblX + '" y="' + (rl.labelY + 4) + '" text-anchor="start" font-size="11" fill="' + rl.color + '">' + escHtml(rl.item.text) + '</text>');
        });

        svg.push('</svg>');
        wrap.innerHTML = svg.join('');
    }

    function renderColumnAxisDiagram() {
        var c = state.project.column;
        var bx = Number(c.dimX) || 400;
        var bz = Number(c.dimZ) || 700;
        var beta = c.orientation || '';
        var drawX = beta === '90' ? bz : bx;
        var drawZ = beta === '90' ? bx : bz;
        var maxD = Math.max(drawX, drawZ, 1);
        var rw = (drawX / maxD) * 76;
        var rh = (drawZ / maxD) * 76;
        var lbl = beta === '' ? 'UNCONFIRMED' : ('BETA = ' + beta + '°');
        var color = beta === '' ? '#d97706' : '#1d4ed8';

        $('col-axis-diagram').innerHTML =
            '<div style="font-size:11px;font-weight:700;color:' + color + ';margin-bottom:4px;">Plan Orientation Preview (' + lbl + ')</div>' +
            '<svg width="170" height="125" viewBox="0 0 170 125">' +
            '<line x1="20" y1="62" x2="155" y2="62" stroke="#94a3b8" stroke-dasharray="3 2"/>' +
            '<line x1="85" y1="10" x2="85" y2="115" stroke="#94a3b8" stroke-dasharray="3 2"/>' +
            '<text x="150" y="57" font-size="9" font-weight="bold" fill="#475569">+X</text>' +
            '<text x="89" y="18" font-size="9" font-weight="bold" fill="#475569">+Z</text>' +
            '<rect x="' + (85 - rw / 2) + '" y="' + (62 - rh / 2) + '" width="' + rw + '" height="' + rh + '" fill="#bfdbfe" stroke="' + color + '" stroke-width="2"/>' +
            '<text x="85" y="' + (62 + rh / 2 + 12) + '" text-anchor="middle" font-size="9" fill="#0f172a">' + drawX + ' mm</text>' +
            '<text x="' + (85 + rw / 2 + 5) + '" y="65" text-anchor="start" font-size="9" fill="#0f172a">' + drawZ + ' mm</text>' +
            '</svg>';
    }

    function renderBeamsPropTable() {
        var tbody = document.querySelector('#beams-prop-table tbody');
        tbody.innerHTML = '';
        var u = state.project.lengthUnit;
        ['plinth', 'tie', 'floor', 'roof', 'additional'].forEach(function (key) {
            var b = state.project.beams[key];
            var preview = (Number(b.mainW) > 0 && Number(b.mainD) > 0)
                ? ('PRIS YD ' + Geometry.fmtCoord(Geometry.mmToModelUnit(b.mainD, u), u) + ' ZD ' + Geometry.fmtCoord(Geometry.mmToModelUnit(b.mainW, u), u))
                : '—';
            var tr = document.createElement('tr');
            tr.innerHTML =
                '<td><strong>' + escHtml(b.label) + '</strong></td>' +
                '<td><input type="number" min="0" data-bcat="' + key + '" data-bfield="mainW" value="' + valOrEmpty(b.mainW) + '"></td>' +
                '<td><input type="number" min="0" data-bcat="' + key + '" data-bfield="mainD" value="' + valOrEmpty(b.mainD) + '"></td>' +
                '<td><input type="number" min="0" data-bcat="' + key + '" data-bfield="secW" value="' + valOrEmpty(b.secW) + '"></td>' +
                '<td><input type="number" min="0" data-bcat="' + key + '" data-bfield="secD" value="' + valOrEmpty(b.secD) + '"></td>' +
                '<td class="text-mono" style="font-size:11.5px;color:var(--text-secondary);">' + preview + '</td>';
            tbody.appendChild(tr);
        });
        tbody.querySelectorAll('input').forEach(function (el) {
            el.addEventListener('input', function () {
                var cat = el.getAttribute('data-bcat');
                var fld = el.getAttribute('data-bfield');
                state.project.beams[cat][fld] = el.value === '' ? null : Number(el.value);
                ensureModelGenerated();
                renderOverviewStats();
            });
        });
    }

    function renderExtraBeamsTable() {
        var tbody = document.querySelector('#extra-beams-table tbody');
        tbody.innerHTML = '';
        (state.project.extraBeamSections || []).forEach(function (s, idx) {
            var tr = document.createElement('tr');
            tr.innerHTML =
                '<td><input type="text" value="' + escHtml(s.label || '') + '" data-f="label"></td>' +
                '<td><input type="number" min="0" value="' + valOrEmpty(s.width) + '" data-f="width"></td>' +
                '<td><input type="number" min="0" value="' + valOrEmpty(s.depth) + '" data-f="depth"></td>' +
                '<td><input type="text" value="' + escHtml(s.notes || '') + '" data-f="notes"></td>' +
                '<td><button class="btn btn-sm btn-danger">✕</button></td>';
            tr.querySelector('button').onclick = function () {
                state.project.extraBeamSections.splice(idx, 1);
                renderExtraBeamsTable();
                scheduleAutosave();
            };
            tr.querySelectorAll('input').forEach(function (inp) {
                inp.oninput = function () {
                    var f = inp.getAttribute('data-f');
                    s[f] = (f === 'width' || f === 'depth') ? (inp.value === '' ? null : Number(inp.value)) : inp.value;
                    scheduleAutosave();
                };
            });
            tbody.appendChild(tr);
        });
    }

    function renderExtraSlabsTable() {
        var tbody = document.querySelector('#extra-slabs-table tbody');
        tbody.innerHTML = '';
        (state.project.slabs.extraThicknesses || []).forEach(function (s, idx) {
            var tr = document.createElement('tr');
            tr.innerHTML =
                '<td><input type="text" value="' + escHtml(s.label || '') + '" data-f="label" placeholder="e.g. Mezzanine"></td>' +
                '<td><input type="number" min="0" value="' + valOrEmpty(s.thickness) + '" data-f="thickness"></td>' +
                '<td><input type="text" value="' + escHtml(s.notes || '') + '" data-f="notes"></td>' +
                '<td><button class="btn btn-sm btn-danger">✕</button></td>';
            tr.querySelector('button').onclick = function () {
                state.project.slabs.extraThicknesses.splice(idx, 1);
                renderExtraSlabsTable();
                ensureModelGenerated();
            };
            tr.querySelectorAll('input').forEach(function (inp) {
                inp.oninput = function () {
                    var f = inp.getAttribute('data-f');
                    s[f] = f === 'thickness' ? (inp.value === '' ? null : Number(inp.value)) : inp.value;
                    ensureModelGenerated();
                };
            });
            tbody.appendChild(tr);
        });
    }

    function renderOverridesTables() {
        // Column overrides
        var cb = document.querySelector('#col-overrides-table tbody');
        cb.innerHTML = '';
        (state.project.overrides.columns || []).forEach(function (ov, idx) {
            var isCirc = (ov.shape === 'circular');
            var tr = document.createElement('tr');
            tr.innerHTML =
                '<td><input type="text" value="' + escHtml(ov.location || '') + '" data-f="location" placeholder="X1-Z1"></td>' +
                '<td><input type="text" value="' + escHtml(ov.level || '') + '" data-f="level" placeholder="All"></td>' +
                '<td><select data-f="shape"><option value="rectangular"' + (!isCirc ? ' selected' : '') + '>Rect</option><option value="circular"' + (isCirc ? ' selected' : '') + '>Circular</option></select></td>' +
                '<td><input type="number" min="0" value="' + valOrEmpty(isCirc ? (ov.diaMm || ov.dimX) : ov.dimX) + '" data-f="dimX" placeholder="' + (isCirc ? 'Dia mm' : 'Dim X') + '"></td>' +
                '<td><input type="number" min="0" value="' + (isCirc ? '' : valOrEmpty(ov.dimZ)) + '" data-f="dimZ" placeholder="' + (isCirc ? '—' : 'Dim Z') + '"' + (isCirc ? ' disabled' : '') + '></td>' +
                '<td><select data-f="beta"><option value="">Default</option><option value="0"' + (String(ov.beta) === '0' ? ' selected' : '') + '>0°</option><option value="90"' + (String(ov.beta) === '90' ? ' selected' : '') + '>90°</option></select></td>' +
                '<td><button class="btn btn-sm btn-danger">✕</button></td>';
            tr.querySelector('button').onclick = function () {
                state.project.overrides.columns.splice(idx, 1);
                renderOverridesTables();
                ensureModelGenerated();
            };
            tr.querySelectorAll('input,select').forEach(function (inp) {
                var evt = inp.tagName === 'SELECT' ? 'change' : 'input';
                inp.addEventListener(evt, function () {
                    var f = inp.getAttribute('data-f');
                    if (f === 'shape') {
                        ov.shape = inp.value === 'circular' ? 'circular' : 'rectangular';
                        if (ov.shape === 'circular') {
                            var d = Number(ov.diaMm || ov.dimX || state.project.column.dimX || 450);
                            ov.diaMm = d;
                            ov.dimX = d;
                            ov.dimZ = d;
                        } else {
                            ov.diaMm = null;
                            if (!(Number(ov.dimZ) > 0)) ov.dimZ = state.project.column.dimZ || ov.dimX || 450;
                        }
                        renderOverridesTables();
                    } else if (f === 'dimX') {
                        var num = inp.value === '' ? null : Number(inp.value);
                        ov.dimX = num;
                        if (ov.shape === 'circular') {
                            ov.diaMm = num;
                            ov.dimZ = num;
                        }
                    } else if (f === 'dimZ') {
                        ov.dimZ = inp.value === '' ? null : Number(inp.value);
                    } else {
                        ov[f] = inp.value;
                    }
                    ensureModelGenerated();
                });
            });
            cb.appendChild(tr);
        });

        // Beam overrides
        var bb = document.querySelector('#beam-overrides-table tbody');
        bb.innerHTML = '';
        (state.project.overrides.beams || []).forEach(function (ov, idx) {
            var tr = document.createElement('tr');
            tr.innerHTML =
                '<td><input type="text" value="' + escHtml(ov.gridline || '') + '" data-f="gridline" placeholder="Z1"></td>' +
                '<td><select data-f="direction"><option value="BOTH">Both</option><option value="X"' + (ov.direction === 'X' ? ' selected' : '') + '>Along X</option><option value="Z"' + (ov.direction === 'Z' ? ' selected' : '') + '>Along Z</option></select></td>' +
                '<td><input type="text" value="' + escHtml(ov.level || '') + '" data-f="level" placeholder="All"></td>' +
                '<td><input type="number" min="0" value="' + valOrEmpty(ov.width) + '" data-f="width"></td>' +
                '<td><input type="number" min="0" value="' + valOrEmpty(ov.depth) + '" data-f="depth"></td>' +
                '<td><button class="btn btn-sm btn-danger">✕</button></td>';
            tr.querySelector('button').onclick = function () {
                state.project.overrides.beams.splice(idx, 1);
                renderOverridesTables();
                ensureModelGenerated();
            };
            tr.querySelectorAll('input,select').forEach(function (inp) {
                var evt = inp.tagName === 'SELECT' ? 'change' : 'input';
                inp.addEventListener(evt, function () {
                    var f = inp.getAttribute('data-f');
                    ov[f] = (f === 'width' || f === 'depth') ? (inp.value === '' ? null : Number(inp.value)) : inp.value;
                    ensureModelGenerated();
                });
            });
            bb.appendChild(tr);
        });
    }

    function renderManualBeamsTable() {
        var tbody = document.querySelector('#manual-beams-table tbody');
        tbody.innerHTML = '';
        var levels = state.project.levels || [];
        (state.project.options.manualBeams || []).forEach(function (mb, idx) {
            var lvOpts = levels.map(function (l) {
                return '<option value="' + escHtml(l.id) + '"' + (mb.level === l.id ? ' selected' : '') + '>' + escHtml(l.name) + '</option>';
            }).join('');
            var tr = document.createElement('tr');
            tr.innerHTML =
                '<td><select data-f="level">' + lvOpts + '</select></td>' +
                '<td><input type="text" data-f="startGrid" value="' + escHtml(mb.startGrid || '') + '" placeholder="X1-Z1"></td>' +
                '<td><input type="text" data-f="endGrid" value="' + escHtml(mb.endGrid || '') + '" placeholder="X2-Z2"></td>' +
                '<td><input type="number" min="0" data-f="width" value="' + valOrEmpty(mb.width) + '"></td>' +
                '<td><input type="number" min="0" data-f="depth" value="' + valOrEmpty(mb.depth) + '"></td>' +
                '<td><input type="text" data-f="label" value="' + escHtml(mb.label || '') + '" placeholder="Tie/Brace"></td>' +
                '<td><button class="btn btn-sm btn-danger">✕</button></td>';
            tr.querySelector('button').onclick = function () {
                state.project.options.manualBeams.splice(idx, 1);
                renderManualBeamsTable();
                ensureModelGenerated();
            };
            tr.querySelectorAll('input,select').forEach(function (inp) {
                var evt = inp.tagName === 'SELECT' ? 'change' : 'input';
                inp.addEventListener(evt, function () {
                    var f = inp.getAttribute('data-f');
                    mb[f] = (f === 'width' || f === 'depth') ? (inp.value === '' ? null : Number(inp.value)) : inp.value;
                    ensureModelGenerated();
                });
            });
            tbody.appendChild(tr);
        });
    }

    function renderLevelCheckboxes() {
        var box = $('opt-level-checkboxes');
        var sel = state.project.options.selectedLevelIds || [];
        box.innerHTML = (state.project.levels || []).filter(function (l) {
            return l.elevation !== null && l.elevation !== '';
        }).map(function (lv) {
            var checked = sel.length === 0 || sel.indexOf(lv.id) !== -1;
            return '<label class="checkbox-row"><input type="checkbox" class="lvl-filter-cb" value="' + escHtml(lv.id) + '"' + (checked ? ' checked' : '') + '><span>' + escHtml(lv.name) + ' (' + lv.elevation + ')</span></label>';
        }).join('');
        box.querySelectorAll('.lvl-filter-cb').forEach(function (cb) {
            cb.onchange = function () {
                var checkedIds = [];
                box.querySelectorAll('.lvl-filter-cb:checked').forEach(function (c) { checkedIds.push(c.value); });
                state.project.options.selectedLevelIds = checkedIds;
                ensureModelGenerated();
            };
        });
    }

    // Global status, progress bar & badges
    function updateGlobalStatus() {
        var p = state.project;
        var res = state.lastResult;
        var prog = InputManager.computeProgress(p);

        $('progress-pct').textContent = prog.pct + '%';
        $('progress-fill').style.width = prog.pct + '%';
        $('progress-detail').textContent = prog.done + ' of ' + prog.total + ' required inputs confirmed';

        $('topbar-project-name').textContent = p.projectName || 'Untitled Project';
        $('topbar-building-meta').textContent = 'Building: ' + (p.buildingName || '—');
        $('topbar-units-meta').textContent = 'Units: ' + p.lengthUnit + ' / ' + p.forceUnit;

        if (res && res.model) {
            var pModeEl = $('opt-plate-id-preview');
            if (pModeEl) {
                var mLen = res.model.members.length;
                var pLen = res.model.plates.length;
                if (mLen > 0 && pLen > 0) {
                    pModeEl.textContent = 'Members: ' + res.model.members[0].id + '–' + res.model.members[mLen - 1].id +
                        ' | Plates: ' + res.model.plates[0].id + '–' + res.model.plates[pLen - 1].id;
                } else {
                    pModeEl.textContent = 'In STAAD.Pro, members & plates cannot share the same number.';
                }
            }
            $('viewer-counts-pill').textContent = res.model.nodes.length + ' Nodes · ' + res.model.members.length + ' Members · ' + res.model.plates.length + ' Plates · ' + res.model.supports.length + ' Supports';

            var errCnt = res.validation.errors.length;
            var warnCnt = res.validation.warnings.length;
            var chip = $('status-chip');
            if (errCnt > 0) {
                chip.className = 'status-chip error';
                chip.textContent = errCnt + ' Error' + (errCnt > 1 ? 's' : '') + ' / Pending';
            } else if (warnCnt > 0) {
                chip.className = 'status-chip pending';
                chip.textContent = 'Ready (' + warnCnt + ' Warn)';
            } else {
                chip.className = 'status-chip ready';
                chip.textContent = 'Ready for STAAD Export';
            }

            // Tab & inner sub-tab badges
            var gErr = res.validation.errors.filter(function (e) { return e.tab === 'geometry'; }).length;
            var lErr = res.validation.errors.filter(function (e) { return e.tab === 'levels'; }).length;
            var pErr = res.validation.errors.filter(function (e) { return e.tab === 'properties'; }).length;
            var oErr = res.validation.errors.filter(function (e) { return e.tab === 'options'; }).length;
            setBadge('badge-geometry', gErr + lErr + pErr + oErr);
            setBadge('badge-geom-grids', gErr);
            setBadge('badge-levels', lErr);
            setBadge('badge-properties', pErr);
            setBadge('badge-options', oErr);
            setBadge('badge-generate', errCnt, warnCnt);
        }
    }

    function setBadge(id, errCount, warnCount) {
        var el = $(id);
        if (!el) return;
        if (errCount > 0) {
            el.className = 'nav-badge err';
            el.textContent = errCount;
        } else if (warnCount > 0) {
            el.className = 'nav-badge warn';
            el.textContent = warnCount;
        } else {
            el.className = 'nav-badge';
            el.textContent = '';
        }
    }

    function renderOverviewStats() {
        var res = state.lastResult;
        if (!res) return;
        var m = res.model;
        var colCnt = m.members.filter(function (x) { return x.kind === 'column'; }).length;
        var beamCnt = m.members.filter(function (x) { return x.kind !== 'column'; }).length;
        $('overview-stats').innerHTML =
            tile(res.grid.xCoords.length + ' × ' + res.grid.zCoords.length, 'Grid Lines (X×Z)') +
            tile(res.grid.activeLevels.length, 'Active Levels') +
            tile(m.nodes.length, 'Nodes') +
            tile(colCnt, 'Columns') +
            tile(beamCnt, 'Beams') +
            tile(m.plates.length, 'Slab Plates') +
            tile(res.validation.errors.length, 'Errors');

        var allIssues = res.validation.errors.concat(res.validation.warnings);
        $('overview-validation-summary').innerHTML = allIssues.length === 0
            ? '<div class="alert alert-success" style="margin-bottom:0;"><div>✅</div><div>Zero errors or warnings. Model is ready to preview and export.</div></div>'
            : '<div class="validation-list">' + allIssues.slice(0, 12).map(renderValidationItem).join('') + '</div>';

        wireValidationJumpButtons($('overview-validation-summary'));
    }

    function tile(val, label) {
        return '<div class="stat-tile"><div class="stat-value">' + val + '</div><div class="stat-label">' + label + '</div></div>';
    }

    function renderValidationItem(item) {
        return '<div class="val-item ' + item.severity + '">' +
            '<div class="val-body"><strong>' + escHtml(item.title) + '</strong><span>' + escHtml(item.detail) + '</span></div>' +
            '<button class="btn btn-sm" data-jump-tab="' + item.tab + '">Go</button>' +
            '</div>';
    }

    function wireValidationJumpButtons(container) {
        container.querySelectorAll('[data-jump-tab]').forEach(function (btn) {
            btn.onclick = function () { switchTab(btn.getAttribute('data-jump-tab')); };
        });
    }

    function refreshInspectorForGeomKey(type, geomKey) {
        var model = state.lastResult && state.lastResult.model;
        if (!model || !geomKey) { renderEntityInspector(null); return; }
        if (type === 'Member') {
            var m = (model.members || []).find(function (x) { return x.geomKey === geomKey; });
            if (m) {
                renderEntityInspector({
                    type: 'Member', id: m.id, geomKey: m.geomKey, bayKey: m.bayKey || '', bayLabel: m.bayLabel || '',
                    secRole: m.secRole || '', secId: m.secId || '', secPos: m.secPos, secStart: m.secStart, secEnd: m.secEnd,
                    kind: m.kind, direction: m.direction, nodes: m.n1 + ' → ' + m.n2,
                    level: m.levelName, gridInfo: m.gridInfo, length: m.length, beta: m.beta || 0,
                    section: m.kind === 'column' ? (m.dimXMm + ' × ' + m.dimZMm + ' mm (BETA=' + m.beta + '°)') : ('W=' + m.widthMm + ' × D=' + m.depthMm + ' mm (BETA=' + (m.beta || 0) + '°)'),
                    dimXMm: m.dimXMm || 0, dimZMm: m.dimZMm || 0, widthMm: m.widthMm || 0, depthMm: m.depthMm || 0,
                    hasSizeOverride: Boolean(m.hasSizeOverride), source: m.source
                });
                return;
            }
        } else if (type === 'Plate') {
            var pl = (model.plates || []).find(function (x) { return x.geomKey === geomKey; });
            if (pl) {
                renderEntityInspector({
                    type: 'Plate', id: pl.id, geomKey: pl.geomKey || '', customSlabId: pl.customSlabId || '',
                    nodes: pl.nodes.join(', '), thickness: pl.thicknessMm + ' mm', thicknessMm: pl.thicknessMm || 0,
                    hasSizeOverride: Boolean(pl.hasSizeOverride), level: pl.levelName, bay: pl.bayId, area: pl.area, source: pl.source
                });
                return;
            }
        }
        renderEntityInspector(null);
    }

    function applyMemberSizeOverride(selected, isCol, v1, v2, focusKey, shapeOpt) {
        if (!Array.isArray(state.project.options.memberSizeOverrides)) state.project.options.memberSizeOverrides = [];
        var list = state.project.options.memberSizeOverrides;
        var idxByKey = Object.create(null);
        list.forEach(function (ov, i) { if (ov && ov.key) idxByKey[ov.key] = i; });
        var removeStack = Boolean($('opt-delete-col-stack') && $('opt-delete-col-stack').checked);
        var targets = [];
        var seen = Object.create(null);
        selected.forEach(function (ent) {
            if (isCol && removeStack && ent.gridInfo && state.lastResult && state.lastResult.model) {
                state.lastResult.model.members.forEach(function (m) {
                    if (m.kind === 'column' && m.gridInfo === ent.gridInfo && m.geomKey && !seen[m.geomKey]) {
                        seen[m.geomKey] = true;
                        targets.push({ key: m.geomKey, kind: m.kind, label: 'Col ' + m.gridInfo + ' (' + m.levelName + ')' });
                    }
                });
            } else if (ent.geomKey && !seen[ent.geomKey]) {
                seen[ent.geomKey] = true;
                targets.push({ key: ent.geomKey, kind: ent.kind, label: (ent.kind || 'Member') + ' ' + (ent.gridInfo || ent.id) });
            }
        });
        if (targets.length === 0) return;
        var isCirc = Boolean(isCol && shapeOpt === 'circular');
        var szText = isCirc ? ('Circular Ø' + v1 + ' mm') : (v1 + '×' + v2 + ' mm');
        push3DUndoSnapshot('Resize ' + targets.length + (isCol ? ' column(s)' : ' beam(s)') + ' to ' + szText);
        targets.forEach(function (t) {
            var entry = isCol
                ? (isCirc
                    ? { key: t.key, kind: t.kind, shape: 'circular', diaMm: v1, dimXMm: v1, dimZMm: v1, label: t.label }
                    : { key: t.key, kind: t.kind, shape: 'rectangular', diaMm: 0, dimXMm: v1, dimZMm: v2, label: t.label })
                : { key: t.key, kind: t.kind, widthMm: v1, depthMm: v2, label: t.label };
            if (idxByKey[t.key] !== undefined) list[idxByKey[t.key]] = entry;
            else { idxByKey[t.key] = list.length; list.push(entry); }
        });
        ensureModelGenerated();
        if (ThreePreview.initialized) ThreePreview.updateModel(state.project, state.lastResult, true);
        refreshInspectorForGeomKey('Member', focusKey);
        showToast('Updated ' + targets.length + (isCol ? ' column(s)' : ' beam(s)') + ' to ' + szText + '. (Ctrl+Z to undo)', 'success');
    }

    function applyBeamKindOverride(targets, newKind, focusKey) {
        var validKinds = ['main_beam', 'secondary_beam', 'additional_beam'];
        if (validKinds.indexOf(newKind) === -1) return;
        var beamTargets = (targets || []).filter(function (t) { return t && t.geomKey && t.kind !== 'column'; });
        if (beamTargets.length === 0) return;
        if (!Array.isArray(state.project.options.memberKindOverrides)) state.project.options.memberKindOverrides = [];
        var list = state.project.options.memberKindOverrides;
        var idxByKey = Object.create(null);
        list.forEach(function (ov, i) { if (ov && ov.key) idxByKey[ov.key] = i; });
        var labelMap = { main_beam: 'Main Beam', secondary_beam: 'Secondary Beam', additional_beam: 'Additional Beam' };
        push3DUndoSnapshot('Change ' + beamTargets.length + ' beam(s) kind to ' + labelMap[newKind]);
        var isMM = (state.project.lengthUnit === 'MILLIMETER');
        var toM = isMM ? 0.001 : 1.0;
        var cBeams = state.project.options.customNodeBeams || [];
        beamTargets.forEach(function (t) {
            var entry = { key: t.geomKey, kind: newKind, label: (t.gridInfo || ('Beam #' + t.id)) + ' → ' + labelMap[newKind] };
            if (idxByKey[t.geomKey] !== undefined) list[idxByKey[t.geomKey]] = entry;
            else { idxByKey[t.geomKey] = list.length; list.push(entry); }
            // Also keep matching customNodeBeams entry in sync
            for (var ci = 0; ci < cBeams.length; ci++) {
                var cb = cBeams[ci];
                if (!cb || !cb.n1M || !cb.n2M) continue;
                var ck = MemberGenerator.memberGeomKey(
                    { x: cb.n1M.x / toM, y: cb.n1M.y / toM, z: cb.n1M.z / toM },
                    { x: cb.n2M.x / toM, y: cb.n2M.y / toM, z: cb.n2M.z / toM },
                    state.project.lengthUnit
                );
                if (ck === t.geomKey) cb.kind = newKind;
            }
        });
        ensureModelGenerated();
        if (ThreePreview.initialized) ThreePreview.updateModel(state.project, state.lastResult, true);
        if (focusKey) refreshInspectorForGeomKey('Member', focusKey);
        showToast('Changed ' + beamTargets.length + ' beam(s) to ' + labelMap[newKind] + '. (Ctrl+Z to undo)', 'success');
    }

    function resetMemberSizeOverride(selected, focusKey) {
        if (!Array.isArray(state.project.options.memberSizeOverrides)) return;
        var keys = Object.create(null);
        selected.forEach(function (e) { if (e && e.geomKey) keys[e.geomKey] = true; });
        push3DUndoSnapshot('Reset member size override');
        state.project.options.memberSizeOverrides = state.project.options.memberSizeOverrides.filter(function (ov) { return !keys[ov.key]; });
        ensureModelGenerated();
        if (ThreePreview.initialized) ThreePreview.updateModel(state.project, state.lastResult, true);
        refreshInspectorForGeomKey('Member', focusKey);
        showToast('Reset member size to default. (Ctrl+Z to undo)', 'info');
    }

    function openChangeMemberSizeModal(isCol, preselected) {
        ensureModelGenerated();
        var model = state.lastResult && state.lastResult.model;
        if (!model || !model.members) {
            showToast('Generate a model first.', 'warning');
            return;
        }
        var rawSel = Array.isArray(preselected) && preselected.length > 0
            ? preselected
            : (ThreePreview.initialized && ThreePreview.getSelectedMembers ? ThreePreview.getSelectedMembers() : []);
        var sel = rawSel.filter(function (ent) {
            return ent && ent.geomKey && (isCol ? ent.kind === 'column' : ent.kind !== 'column');
        });
        if (sel.length === 0) {
            showToast('Select one or more ' + (isCol ? 'columns' : 'beams') + ' in the 3D view first (use Multi-Select or Ctrl+Click).', 'warning');
            return;
        }
        var firstEnt = sel[0];
        var firstMem = model.members.find(function (m) { return m.id === firstEnt.id || m.geomKey === firstEnt.geomKey; }) || firstEnt;
        var hasAnyOv = sel.some(function (e) { return Boolean(e.hasSizeOverride); });

        var defShape = (isCol && firstMem.shape === 'circular') ? 'circular' : 'rectangular';
        var defV1 = isCol
            ? (defShape === 'circular' ? (Number(firstMem.diaMm || firstMem.dimXMm) || 400) : (Number(firstMem.dimXMm) || 400))
            : (Number(firstMem.widthMm) || 300);
        var defV2 = isCol ? (Number(firstMem.dimZMm) || 600) : (Number(firstMem.depthMm) || 600);
        var stackDefault = Boolean(isCol && $('opt-delete-col-stack') && $('opt-delete-col-stack').checked);

        var summaryRows = sel.slice(0, 40).map(function (ent) {
            var mm = model.members.find(function (m) { return m.id === ent.id || m.geomKey === ent.geomKey; }) || ent;
            var curSz = isCol
                ? (mm.shape === 'circular' ? ('Ø' + (mm.diaMm || mm.dimXMm || 0)) : ((mm.dimXMm || 0) + '×' + (mm.dimZMm || 0)))
                : ((mm.widthMm || 0) + '×' + (mm.depthMm || 0));
            return '<div style="display:flex;justify-content:space-between;gap:8px;font-size:11px;padding:1px 0;">' +
                '<span><strong>#' + mm.id + '</strong> ' + escHtml(mm.gridInfo || mm.kind || '') + (mm.levelName ? (' · ' + escHtml(mm.levelName)) : '') + '</span>' +
                '<span style="color:#475569;">' + curSz + ' mm' + (mm.hasSizeOverride ? ' *' : '') + '</span>' +
            '</div>';
        }).join('');
        if (sel.length > 40) {
            summaryRows += '<div style="font-size:11px;color:#64748b;padding-top:2px;">...and ' + (sel.length - 40) + ' more selected.</div>';
        }

        var bodyHtml =
            '<div style="display:flex;flex-direction:column;gap:10px;font-size:12px;">' +
                '<div style="background:#f8fafc;border:1px solid #cbd5e1;border-radius:6px;padding:8px 10px;">' +
                    '<div style="font-weight:700;color:#1e3a8a;margin-bottom:4px;">Selected ' + (isCol ? 'Column(s)' : 'Beam(s)') + ': ' + sel.length + '</div>' +
                    '<div style="max-height:130px;overflow-y:auto;background:#fff;border:1px solid #e2e8f0;border-radius:5px;padding:4px 8px;">' + summaryRows + '</div>' +
                '</div>' +
                (isCol
                    ? ('<div class="field" style="margin:0;"><label>Column Shape</label>' +
                        '<select id="cms-shape" style="width:100%;font-size:12px;">' +
                            '<option value="rectangular"' + (defShape === 'rectangular' ? ' selected' : '') + '>Rectangular (Dim X × Dim Z)</option>' +
                            '<option value="circular"' + (defShape === 'circular' ? ' selected' : '') + '>Circular (Diameter Ø)</option>' +
                        '</select></div>')
                    : '') +
                '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">' +
                    '<div class="field" style="margin:0;">' +
                        '<label id="cms-l1">' + (isCol ? (defShape === 'circular' ? 'Diameter Ø (mm)' : 'Dim X (mm)') : 'Width W (mm)') + '</label>' +
                        '<input type="number" id="cms-v1" min="50" step="10" value="' + defV1 + '" style="width:100%;font-size:12px;">' +
                    '</div>' +
                    '<div class="field" id="cms-v2-wrap" style="margin:0;' + (isCol && defShape === 'circular' ? 'display:none;' : '') + '">' +
                        '<label>' + (isCol ? 'Dim Z (mm)' : 'Depth D (mm)') + '</label>' +
                        '<input type="number" id="cms-v2" min="50" step="10" value="' + defV2 + '" style="width:100%;font-size:12px;">' +
                    '</div>' +
                '</div>' +
                (isCol
                    ? ('<label class="checkbox-row" style="font-size:11.5px;margin:0;">' +
                        '<input type="checkbox" id="cms-col-stack"' + (stackDefault ? ' checked' : '') + '>' +
                        '<span>Apply to full column stack (all stories at the same grid location)</span>' +
                       '</label>')
                    : '') +
                '<div style="font-size:11px;color:#64748b;">Updates 3D Preview, STAAD.Pro properties, and DXF export immediately. Use <strong>Ctrl+Z</strong> to undo.</div>' +
            '</div>';

        var btns = [{ label: 'Cancel', cls: 'btn' }];
        if (hasAnyOv) {
            btns.push({
                label: 'Reset to Default',
                cls: 'btn',
                onClick: function () {
                    var toReset = sel.slice();
                    if (isCol && $('cms-col-stack') && $('cms-col-stack').checked) {
                        var grids = Object.create(null);
                        sel.forEach(function (e) { if (e.gridInfo) grids[e.gridInfo] = true; });
                        model.members.forEach(function (m) {
                            if (m.kind === 'column' && m.gridInfo && grids[m.gridInfo]) toReset.push(m);
                        });
                    }
                    resetMemberSizeOverride(toReset, firstEnt.geomKey);
                }
            });
        }
        btns.push({
            label: 'Apply Size to ' + sel.length + (isCol ? ' Column(s)' : ' Beam(s)'),
            cls: 'btn btn-primary',
            onClick: function () {
                var sh = isCol && $('cms-shape') ? $('cms-shape').value : 'rectangular';
                var v1 = Number($('cms-v1') ? $('cms-v1').value : 0);
                var v2 = (isCol && sh === 'circular') ? v1 : Number($('cms-v2') ? $('cms-v2').value : 0);
                if (!(v1 > 0) || (!(v2 > 0) && sh !== 'circular')) {
                    showToast('Enter positive dimension(s) in mm.', 'warning');
                    return;
                }
                var prevStackChk = $('opt-delete-col-stack') ? $('opt-delete-col-stack').checked : false;
                if (isCol && $('opt-delete-col-stack') && $('cms-col-stack')) {
                    $('opt-delete-col-stack').checked = $('cms-col-stack').checked;
                }
                try {
                    applyMemberSizeOverride(sel, isCol, Math.round(v1), Math.round(v2), firstEnt.geomKey, sh);
                } finally {
                    if (isCol && $('opt-delete-col-stack')) {
                        $('opt-delete-col-stack').checked = prevStackChk;
                    }
                }
            }
        });

        showModal('Change Size — ' + sel.length + (isCol ? ' Column(s)' : ' Beam(s)'), bodyHtml, btns);
        if (isCol && $('cms-shape')) {
            $('cms-shape').addEventListener('change', function () {
                var isC = ($('cms-shape').value === 'circular');
                if ($('cms-l1')) $('cms-l1').textContent = isC ? 'Diameter Ø (mm)' : 'Dim X (mm)';
                if ($('cms-v2-wrap')) $('cms-v2-wrap').style.display = isC ? 'none' : '';
            });
        }
    }

    function applyPlateThicknessOverride(selected, thkMm, focusKey) {
        if (!Array.isArray(state.project.options.plateThicknessOverrides)) state.project.options.plateThicknessOverrides = [];
        var list = state.project.options.plateThicknessOverrides;
        var idxByKey = Object.create(null);
        list.forEach(function (ov, i) { if (ov && ov.key) idxByKey[ov.key] = i; });
        var seen = Object.create(null);
        var targets = [];
        selected.forEach(function (ent) {
            if (ent.geomKey && !seen[ent.geomKey]) {
                seen[ent.geomKey] = true;
                targets.push({ key: ent.geomKey, label: 'Plate #' + ent.id + ' (' + (ent.level || '') + ')' });
            }
        });
        if (targets.length === 0) return;
        push3DUndoSnapshot('Resize ' + targets.length + ' slab plate(s) to ' + thkMm + ' mm');
        targets.forEach(function (t) {
            var entry = { key: t.key, thicknessMm: thkMm, label: t.label };
            if (idxByKey[t.key] !== undefined) list[idxByKey[t.key]] = entry;
            else { idxByKey[t.key] = list.length; list.push(entry); }
        });
        ensureModelGenerated();
        if (ThreePreview.initialized) ThreePreview.updateModel(state.project, state.lastResult, true);
        refreshInspectorForGeomKey('Plate', focusKey);
        showToast('Updated ' + targets.length + ' slab plate(s) to ' + thkMm + ' mm. (Ctrl+Z to undo)', 'success');
    }

    function resetPlateThicknessOverride(selected, focusKey) {
        if (!Array.isArray(state.project.options.plateThicknessOverrides)) return;
        var keys = Object.create(null);
        selected.forEach(function (e) { if (e && e.geomKey) keys[e.geomKey] = true; });
        push3DUndoSnapshot('Reset slab thickness override');
        state.project.options.plateThicknessOverrides = state.project.options.plateThicknessOverrides.filter(function (ov) { return !keys[ov.key]; });
        ensureModelGenerated();
        if (ThreePreview.initialized) ThreePreview.updateModel(state.project, state.lastResult, true);
        refreshInspectorForGeomKey('Plate', focusKey);
        showToast('Reset slab thickness to default. (Ctrl+Z to undo)', 'info');
    }

    function update3DBanner() {
        var box = $('preview-3d-banner');
        var res = state.lastResult;
        if (!res) { box.innerHTML = ''; return; }
        if (res.validation.errors.length > 0) {
            box.innerHTML = '<div class="alert alert-warning"><div>⚠️</div><div><strong>Preview shows current entered geometry with ' +
                res.validation.errors.length + ' pending confirmation(s)/error(s):</strong> ' +
                res.validation.errors.slice(0, 3).map(function (e) { return escHtml(e.title); }).join('; ') +
                (res.validation.errors.length > 3 ? '…' : '') + '</div></div>';
        } else {
            box.innerHTML = '';
        }
    }

    function renderEntityInspector(entity) {
        var panel = $('inspector-panel');
        var box = $('entity-inspector');
        var infoEl = $('viewer-selection-info');
        if (!entity) {
            if (panel) panel.style.display = 'none';
            if (box) box.innerHTML = '';
            if (infoEl) infoEl.textContent = 'Drag: Rotate | Right-Drag / Shift+Drag: Pan | Scroll: Zoom | Click member/node to select, right-click selected for Tools';
            return;
        }
        if (!panel || !box) {
            if (infoEl) {
                infoEl.textContent = 'Selected ' + entity.type + ' #' + entity.id + (entity.grid ? (' (' + entity.grid + ')') : '') + ' — Right-click for Tools, double-click for Details & Applied Loads';
            }
            return;
        }
        panel.style.display = '';
        var internalKeys = ['geomKey', 'nodeKey', 'bayKey', 'customSlabId', 'secRole', 'secId', 'secPos', 'secStart', 'secEnd', 'dimXMm', 'dimZMm', 'widthMm', 'depthMm', 'thicknessMm', 'hasSizeOverride', 'hasKindOverride', 'shape', 'diaMm'];
        var rows = Object.keys(entity)
            .filter(function (k) { return internalKeys.indexOf(k) === -1; })
            .map(function (k) {
                return '<tr><th style="text-transform:capitalize;">' + escHtml(k) + '</th><td>' + escHtml(entity[k]) + '</td></tr>';
            }).join('');
        var isSecBeam = Boolean(entity.type === 'Member' && entity.kind === 'secondary_beam' && entity.bayKey);
        var uShort = Geometry.unitShort(state.project.lengthUnit);
        var posAxis = '';
        var exactShiftHtml = '';
        if (isSecBeam && entity.secPos !== null && entity.secPos !== undefined) {
            posAxis = (entity.direction === 'X') ? 'Z' : 'X';
            rows += '<tr><th>Position</th><td><strong>' + posAxis + ' = ' + Geometry.fmtNum(entity.secPos, 4) + ' ' + uShort + '</strong>' + (entity.secRole === 'cross' ? ' (Cross)' : ' (Parallel)') + '</td></tr>';
            exactShiftHtml = '<div style="margin-top:6px;padding:6px;background:var(--bg-subtle,#f8fafc);border:1px solid var(--border);border-radius:6px;">' +
                '<div style="font-size:11px;font-weight:600;margin-bottom:4px;">Set Exact ' + posAxis + ' Position (' + uShort + ')</div>' +
                '<div style="display:flex;gap:5px;">' +
                '<input type="number" step="0.01" id="insp-sec-exact-pos" value="' + Geometry.fmtNum(entity.secPos, 4) + '" style="flex:1;padding:3px 6px;font-size:12px;">' +
                '<button class="btn btn-sm btn-primary" id="btn-insp-move-exact">Move</button>' +
                '</div></div>';
        }
        var flipBtnHtml = isSecBeam
            ? '<button class="btn btn-sm btn-primary mt-1" id="btn-inspector-flip-sec" style="width:100%;">⇄ Flip Direction (' + escHtml(entity.direction) + ' → ' + (entity.direction === 'X' ? 'Z' : 'X') + ') + Slab</button>' +
              '<button class="btn btn-sm mt-1" id="btn-inspector-add-sec" style="width:100%;">+ Add Sec. Beam Between Beams...</button>'
            : '';
        var canApplyLoadEnt = Boolean((entity.type === 'Member' && entity.geomKey) || (entity.type === 'Plate' && entity.geomKey) || (entity.type === 'Node' && entity.nodeKey));
        var selNodesList = (entity.type === 'Node' && ThreePreview.getSelectedNodes) ? ThreePreview.getSelectedNodes() : [];
        var applyLoadLbl = (entity.type === 'Node')
            ? (selNodesList.length > 1 ? ('+ Apply Nodal Load to ' + selNodesList.length + ' Nodes...') : '+ Apply Nodal Load (JOINT LOAD)...')
            : '+ Apply Load (DL / LL / WL)...';
        var applyLoadBtnHtml = canApplyLoadEnt
            ? '<button type="button" class="btn btn-sm btn-success mt-1" id="btn-inspector-apply-load" style="width:100%;">' + applyLoadLbl + '</button>'
            : '';

        var sizeEditHtml = '';
        var colHeightHtml = '';
        var allSelected = (ThreePreview.initialized && ThreePreview.getSelectedItems) ? ThreePreview.getSelectedItems() : [];
        if (entity.type === 'Member' && entity.geomKey) {
            var isCol = (entity.kind === 'column');
            var sameSel = allSelected.filter(function (x) {
                return x.type === 'Member' && x.geomKey && (isCol ? x.kind === 'column' : x.kind !== 'column');
            });
            var cur1 = isCol ? (entity.shape === 'circular' ? (entity.diaMm || entity.dimXMm || 400) : (entity.dimXMm || 400)) : (entity.widthMm || 300);
            var cur2 = isCol ? (entity.dimZMm || 700) : (entity.depthMm || 600);
            var isCircCol = Boolean(isCol && entity.shape === 'circular');
            var lbl1 = isCol ? (isCircCol ? 'Dia (mm)' : 'Dim X (mm)') : 'Width W (mm)';
            var lbl2 = isCol ? 'Dim Z (mm)' : 'Depth D (mm)';
            var colShapeHtml = isCol
                ? ('<div style="margin-bottom:5px;"><div style="font-size:10px;color:var(--text-muted);">Column Shape</div>' +
                    '<select id="insp-col-shape" style="width:100%;padding:3px 5px;font-size:12px;">' +
                        '<option value="rectangular"' + (!isCircCol ? ' selected' : '') + '>Rectangular</option>' +
                        '<option value="circular"' + (isCircCol ? ' selected' : '') + '>Circular (PRIS YD)</option>' +
                    '</select></div>')
                : '';
            var beamKindHtml = !isCol
                ? ('<div style="margin-top:6px;padding:6px;background:var(--bg-subtle,#f8fafc);border:1px solid var(--border);border-radius:6px;">' +
                    '<div style="font-size:11px;font-weight:600;margin-bottom:4px;">Change Beam Kind' + (entity.hasKindOverride ? ' <span class="tag tag-blue" style="font-size:9.5px;padding:0 4px;">Custom</span>' : '') + '</div>' +
                    '<div style="display:flex;gap:5px;">' +
                        '<select id="insp-beam-kind" style="flex:1;padding:3px 5px;font-size:12px;">' +
                            '<option value="main_beam"' + (entity.kind === 'main_beam' ? ' selected' : '') + '>Main Beam</option>' +
                            '<option value="secondary_beam"' + (entity.kind === 'secondary_beam' ? ' selected' : '') + '>Secondary Beam</option>' +
                            '<option value="additional_beam"' + (entity.kind === 'additional_beam' ? ' selected' : '') + '>Additional Beam</option>' +
                        '</select>' +
                        '<button type="button" class="btn btn-sm btn-primary" id="btn-insp-apply-kind">Apply</button>' +
                        (sameSel.length > 1 ? '<button type="button" class="btn btn-sm" id="btn-insp-apply-kind-multi">All ' + sameSel.length + '</button>' : '') +
                    '</div></div>')
                : '';
            sizeEditHtml = beamKindHtml + '<div style="margin-top:6px;padding:6px;background:var(--bg-subtle,#f8fafc);border:1px solid var(--border);border-radius:6px;">' +
                '<div style="font-size:11px;font-weight:600;margin-bottom:4px;display:flex;justify-content:space-between;align-items:center;">' +
                    '<span>Change ' + (isCol ? 'Column' : 'Beam') + ' Size (mm)</span>' +
                    (entity.hasSizeOverride ? '<button type="button" class="btn btn-sm" id="btn-insp-reset-size" style="padding:1px 6px;font-size:10.5px;">Reset</button>' : '') +
                '</div>' +
                colShapeHtml +
                '<div style="display:flex;gap:5px;margin-bottom:5px;">' +
                    '<div style="flex:1;"><div style="font-size:10px;color:var(--text-muted);" id="insp-sz-1-lbl">' + lbl1 + '</div><input type="number" min="1" step="10" id="insp-sz-1" value="' + cur1 + '" style="width:100%;padding:3px 5px;font-size:12px;"></div>' +
                    '<div style="flex:1;"><div style="font-size:10px;color:var(--text-muted);">' + lbl2 + '</div><input type="number" min="1" step="10" id="insp-sz-2" value="' + (isCircCol ? '' : cur2) + '" placeholder="' + (isCircCol ? '—' : '') + '"' + (isCircCol ? ' disabled' : '') + ' style="width:100%;padding:3px 5px;font-size:12px;"></div>' +
                '</div>' +
                '<div style="display:flex;gap:5px;">' +
                    '<button type="button" class="btn btn-sm btn-primary" id="btn-insp-apply-size" style="flex:1;">Apply Size</button>' +
                    (sameSel.length > 1 ? '<button type="button" class="btn btn-sm" id="btn-insp-apply-size-multi" style="flex:1;">Apply to ' + sameSel.length + '</button>' : '') +
                '</div>' +
            '</div>';
            if (isCol && state.lastResult && state.lastResult.model) {
                var cMod = state.lastResult.model;
                var cMem = (cMod.members || []).find(function (m) { return m.geomKey === entity.geomKey; });
                var cToM = (state.project.lengthUnit === 'MILLIMETER') ? 0.001 : 1.0;
                var curHM = cMem && cMod.nodeById[cMem.n1] && cMod.nodeById[cMem.n2]
                    ? Geometry.round(Math.abs(cMod.nodeById[cMem.n2].y - cMod.nodeById[cMem.n1].y) * cToM, 3)
                    : 3.0;
                colHeightHtml = '<div style="margin-top:6px;padding:6px;background:var(--bg-subtle,#f8fafc);border:1px solid var(--border);border-radius:6px;">' +
                    '<div style="font-size:11px;font-weight:600;margin-bottom:4px;">Change Column Height (m)</div>' +
                    '<div style="display:flex;gap:5px;">' +
                        '<input type="number" min="0.1" step="0.1" id="insp-col-h-m" value="' + curHM + '" style="flex:1;padding:3px 5px;font-size:12px;" title="New height in meters (bottom node stays fixed)">' +
                        '<button type="button" class="btn btn-sm btn-primary" id="btn-insp-apply-col-h">Apply</button>' +
                        (sameSel.length > 1 ? '<button type="button" class="btn btn-sm" id="btn-insp-apply-col-h-multi">All ' + sameSel.length + '</button>' : '') +
                    '</div>' +
                    '<div style="font-size:10px;color:var(--text-muted);margin-top:3px;">Keeps bottom node fixed &amp; adjusts top elevation.</div>' +
                '</div>';
            }
        } else if (entity.type === 'Plate' && entity.geomKey) {
            var selPlates = allSelected.filter(function (x) { return x.type === 'Plate' && x.geomKey; });
            var curThk = entity.thicknessMm || 150;
            sizeEditHtml = '<div style="margin-top:6px;padding:6px;background:var(--bg-subtle,#f8fafc);border:1px solid var(--border);border-radius:6px;">' +
                '<div style="font-size:11px;font-weight:600;margin-bottom:4px;display:flex;justify-content:space-between;align-items:center;">' +
                    '<span>Change Slab Thickness (mm)</span>' +
                    (entity.hasSizeOverride ? '<button type="button" class="btn btn-sm" id="btn-insp-reset-size" style="padding:1px 6px;font-size:10.5px;">Reset</button>' : '') +
                '</div>' +
                '<div style="display:flex;gap:5px;margin-bottom:5px;">' +
                    '<input type="number" min="1" step="5" id="insp-pl-thk" value="' + curThk + '" style="flex:1;padding:3px 5px;font-size:12px;">' +
                    '<button type="button" class="btn btn-sm btn-primary" id="btn-insp-apply-size">Apply</button>' +
                '</div>' +
                (selPlates.length > 1 ? '<button type="button" class="btn btn-sm" id="btn-insp-apply-size-multi" style="width:100%;">Apply to All ' + selPlates.length + ' Selected Slabs</button>' : '') +
            '</div>';
        }

        var removeBtnHtml = (entity.type === 'Member' && entity.geomKey)
            ? '<button class="btn btn-sm btn-danger mt-1" id="btn-inspector-remove" style="width:100%;">Remove This Member from 3D &amp; STAAD</button>'
            : ((entity.type === 'Plate' && entity.geomKey)
                ? '<button class="btn btn-sm btn-danger mt-1" id="btn-inspector-remove-plate" style="width:100%;">Remove This Slab Plate from 3D &amp; STAAD</button>'
                : '');
        box.innerHTML = '<table class="data-table">' + rows + '</table>' + sizeEditHtml + colHeightHtml + exactShiftHtml + flipBtnHtml + applyLoadBtnHtml + removeBtnHtml;
        if (entity.type === 'Member' && entity.kind === 'column' && $('btn-insp-apply-col-h')) {
            var bindColH = function (targets) {
                var hM = Number($('insp-col-h-m').value);
                if (!(hM > 0.05)) { showToast('Enter a valid height in meters (> 0.05 m).', 'warning'); return; }
                applyColumnHeightMeters(targets, hM);
            };
            $('btn-insp-apply-col-h').onclick = function () { bindColH([entity]); };
            if ($('btn-insp-apply-col-h-multi')) {
                $('btn-insp-apply-col-h-multi').onclick = function () {
                    var cols = ThreePreview.getSelectedItems().filter(function (x) { return x.type === 'Member' && x.kind === 'column' && x.geomKey; });
                    bindColH(cols.length ? cols : [entity]);
                };
            }
        }
        if (canApplyLoadEnt && $('btn-inspector-apply-load')) {
            $('btn-inspector-apply-load').onclick = function () {
                if (entity.type === 'Node') {
                    var sn = (ThreePreview.getSelectedNodes ? ThreePreview.getSelectedNodes() : []);
                    openApplyNodeLoadModal(sn.length > 0 ? sn : [entity]);
                } else openApplyLoadModal([entity]);
            };
        }
        if (entity.type === 'Member' && entity.geomKey) {
            var isColEnt = (entity.kind === 'column');
            var shSel = $('insp-col-shape');
            if (shSel) {
                shSel.onchange = function () {
                    var cMode = (shSel.value === 'circular');
                    if ($('insp-sz-1-lbl')) $('insp-sz-1-lbl').textContent = cMode ? 'Dia (mm)' : 'Dim X (mm)';
                    if ($('insp-sz-2')) {
                        $('insp-sz-2').disabled = cMode;
                        $('insp-sz-2').placeholder = cMode ? '—' : '';
                        if (!cMode && !$('insp-sz-2').value) $('insp-sz-2').value = $('insp-sz-1').value || 400;
                    }
                };
            }
            var bindSzApply = function (targets) {
                var sh = (isColEnt && shSel && shSel.value === 'circular') ? 'circular' : 'rectangular';
                var v1 = Number($('insp-sz-1').value);
                var v2 = (sh === 'circular') ? v1 : Number($('insp-sz-2').value);
                if (!(v1 > 0) || !(v2 > 0)) { showToast('Enter positive dimensions (mm).', 'warning'); return; }
                applyMemberSizeOverride(targets, isColEnt, v1, v2, entity.geomKey, sh);
            };
            if ($('btn-insp-apply-size')) $('btn-insp-apply-size').onclick = function () { bindSzApply([entity]); };
            if ($('btn-insp-apply-size-multi')) $('btn-insp-apply-size-multi').onclick = function () {
                var same = ThreePreview.getSelectedItems().filter(function (x) {
                    return x.type === 'Member' && x.geomKey && (isColEnt ? x.kind === 'column' : x.kind !== 'column');
                });
                bindSzApply(same.length ? same : [entity]);
            };
            if ($('btn-insp-reset-size')) $('btn-insp-reset-size').onclick = function () {
                resetMemberSizeOverride([entity], entity.geomKey);
            };
            if (!isColEnt && $('btn-insp-apply-kind')) {
                $('btn-insp-apply-kind').onclick = function () {
                    applyBeamKindOverride([entity], $('insp-beam-kind').value, entity.geomKey);
                };
            }
            if (!isColEnt && $('btn-insp-apply-kind-multi')) {
                $('btn-insp-apply-kind-multi').onclick = function () {
                    var bms = ThreePreview.getSelectedItems().filter(function (x) {
                        return x.type === 'Member' && x.geomKey && x.kind !== 'column';
                    });
                    applyBeamKindOverride(bms.length ? bms : [entity], $('insp-beam-kind').value, entity.geomKey);
                };
            }
        } else if (entity.type === 'Plate' && entity.geomKey) {
            var bindPlApply = function (targets) {
                var thk = Number($('insp-pl-thk').value);
                if (!(thk > 0)) { showToast('Enter a positive slab thickness (mm).', 'warning'); return; }
                applyPlateThicknessOverride(targets, thk, entity.geomKey);
            };
            if ($('btn-insp-apply-size')) $('btn-insp-apply-size').onclick = function () { bindPlApply([entity]); };
            if ($('btn-insp-apply-size-multi')) $('btn-insp-apply-size-multi').onclick = function () {
                var pls = ThreePreview.getSelectedItems().filter(function (x) { return x.type === 'Plate' && x.geomKey; });
                bindPlApply(pls.length ? pls : [entity]);
            };
            if ($('btn-insp-reset-size')) $('btn-insp-reset-size').onclick = function () {
                resetPlateThicknessOverride([entity], entity.geomKey);
            };
        }
        if (isSecBeam) {
            var flBtn = $('btn-inspector-flip-sec');
            if (flBtn) flBtn.onclick = function () { flipSecondaryBeamDirection([entity]); };
            var addSbBtn = $('btn-inspector-add-sec');
            if (addSbBtn) addSbBtn.onclick = function () { openAddSecBeamModal([entity]); };
            var mvExactBtn = $('btn-insp-move-exact');
            if (mvExactBtn) mvExactBtn.onclick = function () {
                var targetVal = Number($('insp-sec-exact-pos').value);
                if (!isFinite(targetVal)) { showToast('Enter a valid coordinate.', 'warning'); return; }
                shiftSelectedSecondaryBeams(posAxis, targetVal - Number(entity.secPos), [entity]);
            };
        }
        if (entity.type === 'Member' && entity.geomKey) {
            var rmBtn = $('btn-inspector-remove');
            if (rmBtn) rmBtn.onclick = function () { removeMemberEntity(entity); };
        }
        if (entity.type === 'Plate' && entity.geomKey) {
            var rmPlBtn = $('btn-inspector-remove-plate');
            if (rmPlBtn) rmPlBtn.onclick = function () { removePlateEntity(entity); };
        }
        $('viewer-selection-info').textContent = entity.type + ' #' + entity.id + (entity.section ? ' | ' + entity.section : '') + (entity.coords ? ' | (' + entity.coords + ')' : '');
    }

    var MAX_UNDO_3D = 50;

    function clone3DOptionSnapshot() {
        var opts = (state.project && state.project.options) || {};
        return {
            excludedMemberItems: JSON.parse(JSON.stringify(Array.isArray(opts.excludedMemberItems) ? opts.excludedMemberItems : [])),
            excludedPlateItems: JSON.parse(JSON.stringify(Array.isArray(opts.excludedPlateItems) ? opts.excludedPlateItems : [])),
            customPlates: JSON.parse(JSON.stringify(Array.isArray(opts.customPlates) ? opts.customPlates : [])),
            customNodeBeams: JSON.parse(JSON.stringify(Array.isArray(opts.customNodeBeams) ? opts.customNodeBeams : [])),
            mergedBeamItems: JSON.parse(JSON.stringify(Array.isArray(opts.mergedBeamItems) ? opts.mergedBeamItems : [])),
            mergedColumnItems: JSON.parse(JSON.stringify(Array.isArray(opts.mergedColumnItems) ? opts.mergedColumnItems : [])),
            memberIdOverrides: JSON.parse(JSON.stringify(Array.isArray(opts.memberIdOverrides) ? opts.memberIdOverrides : [])),
            memberBetaOverrides: JSON.parse(JSON.stringify(Array.isArray(opts.memberBetaOverrides) ? opts.memberBetaOverrides : [])),
            memberOffsets: JSON.parse(JSON.stringify(Array.isArray(opts.memberOffsets) ? opts.memberOffsets : [])),
            memberSizeOverrides: JSON.parse(JSON.stringify(Array.isArray(opts.memberSizeOverrides) ? opts.memberSizeOverrides : [])),
            memberKindOverrides: JSON.parse(JSON.stringify(Array.isArray(opts.memberKindOverrides) ? opts.memberKindOverrides : [])),
            plateThicknessOverrides: JSON.parse(JSON.stringify(Array.isArray(opts.plateThicknessOverrides) ? opts.plateThicknessOverrides : [])),
            baySecDirOverrides: JSON.parse(JSON.stringify((opts.baySecDirOverrides && typeof opts.baySecDirOverrides === 'object') ? opts.baySecDirOverrides : {})),
            baySecOverrides: JSON.parse(JSON.stringify((opts.baySecOverrides && typeof opts.baySecOverrides === 'object') ? opts.baySecOverrides : {})),
            raisedZones: JSON.parse(JSON.stringify(Array.isArray(opts.raisedZones) ? opts.raisedZones : [])),
            deadItems: JSON.parse(JSON.stringify((state.project.loadings && state.project.loadings.dead && Array.isArray(state.project.loadings.dead.items)) ? state.project.loadings.dead.items : [])),
            liveItems: JSON.parse(JSON.stringify((state.project.loadings && state.project.loadings.live && Array.isArray(state.project.loadings.live.items)) ? state.project.loadings.live.items : [])),
            windItems: JSON.parse(JSON.stringify((state.project.loadings && state.project.loadings.wind && Array.isArray(state.project.loadings.wind.items)) ? state.project.loadings.wind.items : []))
        };
    }

    function update3DUndoButton() {
        var undoBtn = $('btn-3d-undo-remove');
        if (!undoBtn) return;
        var stack = state.undoStack3D || [];
        undoBtn.disabled = (stack.length === 0);
        if (stack.length === 0) {
            undoBtn.title = 'Nothing to undo (Ctrl+Z)';
            undoBtn.textContent = 'Undo';
        } else {
            var top = stack[stack.length - 1];
            undoBtn.title = 'Undo: ' + top.label + ' (Ctrl+Z)';
            undoBtn.textContent = 'Undo (' + stack.length + ')';
        }
    }

    function push3DUndoSnapshot(label) {
        if (!Array.isArray(state.undoStack3D)) state.undoStack3D = [];
        state.undoStack3D.push({
            label: label || 'last 3D change',
            data: clone3DOptionSnapshot()
        });
        if (state.undoStack3D.length > MAX_UNDO_3D) {
            state.undoStack3D.shift();
        }
        update3DUndoButton();
    }

    function clear3DUndoStack() {
        state.undoStack3D = [];
        update3DUndoButton();
    }

    function perform3DUndo() {
        if (!Array.isArray(state.undoStack3D) || state.undoStack3D.length === 0) {
            showToast('Nothing to undo in 3D preview.', 'info');
            return;
        }
        var snap = state.undoStack3D.pop();
        if (!state.project.options) state.project.options = {};
        state.project.options.excludedMemberItems = snap.data.excludedMemberItems;
        state.project.options.excludedPlateItems = snap.data.excludedPlateItems || [];
        state.project.options.customPlates = snap.data.customPlates || [];
        state.project.options.customNodeBeams = snap.data.customNodeBeams || [];
        state.project.options.mergedBeamItems = snap.data.mergedBeamItems || [];
        state.project.options.mergedColumnItems = snap.data.mergedColumnItems || [];
        state.project.options.memberIdOverrides = snap.data.memberIdOverrides || [];
        state.project.options.memberBetaOverrides = snap.data.memberBetaOverrides;
        state.project.options.memberOffsets = snap.data.memberOffsets || [];
        state.project.options.memberSizeOverrides = snap.data.memberSizeOverrides || [];
        state.project.options.memberKindOverrides = snap.data.memberKindOverrides || [];
        state.project.options.plateThicknessOverrides = snap.data.plateThicknessOverrides || [];
        state.project.options.baySecDirOverrides = snap.data.baySecDirOverrides;
        state.project.options.baySecOverrides = snap.data.baySecOverrides || {};
        state.project.options.raisedZones = snap.data.raisedZones;
        if (!state.project.loadings && typeof LoadingGenerator !== 'undefined') {
            state.project.loadings = LoadingGenerator.createDefaultLoadings();
        }
        if (state.project.loadings && Array.isArray(snap.data.deadItems)) {
            if (!state.project.loadings.dead) state.project.loadings.dead = { enabled: false, items: [] };
            state.project.loadings.dead.items = snap.data.deadItems;
        }
        if (state.project.loadings && Array.isArray(snap.data.liveItems)) {
            if (!state.project.loadings.live) state.project.loadings.live = { enabled: false, items: [] };
            state.project.loadings.live.items = snap.data.liveItems;
        }
        if (state.project.loadings && Array.isArray(snap.data.windItems)) {
            if (!state.project.loadings.wind) state.project.loadings.wind = { enabled: false, items: [] };
            state.project.loadings.wind.items = snap.data.windItems;
        }
        if (typeof _renderDeadLoadCalc === 'function') _renderDeadLoadCalc();
        if (typeof _renderLiveLoadCalc === 'function') _renderLiveLoadCalc();
        if (typeof _renderWindLoadCalc === 'function') _renderWindLoadCalc();
        if (typeof _renderSeismicLoadCalc === 'function') _renderSeismicLoadCalc();
        if (typeof _renderLoadCombs === 'function') _renderLoadCombs();
        if (typeof _renderConcreteDesign === 'function') _renderConcreteDesign();

        ensureModelGenerated();
        renderOverviewStats();
        renderRemovedMembersList();
        renderRemovedPlatesList();
        renderCustomBeamsList();
        renderCustomPlatesList();
        renderBetaOverridesList();
        renderBayDirOverridesList();
        renderBaySecOverridesList();
        renderRaisedZonesTable();
        renderEntityInspector(null);
        if (ThreePreview.initialized) {
            ThreePreview.clearSelection();
            ThreePreview.updateModel(state.project, state.lastResult, true);
        }
        update3DUndoButton();
        showToast('Undid: ' + snap.label, 'success');
    }

    function removePlateEntity(entity) {
        if (!entity || entity.type !== 'Plate' || !entity.geomKey) return;
        if (!Array.isArray(state.project.options.excludedPlateItems)) {
            state.project.options.excludedPlateItems = [];
        }
        var list = state.project.options.excludedPlateItems;
        if (list.some(function (it) { return it && it.key === entity.geomKey; })) return;

        var label = 'Plate #' + entity.id + ' (' + (entity.bay || entity.level || 'Slab') + ')';
        push3DUndoSnapshot('Remove ' + label);
        list.push({
            key: entity.geomKey,
            label: label,
            levelName: entity.level || '',
            thickness: entity.thickness || ''
        });
        ensureModelGenerated();
        renderOverviewStats();
        renderRemovedPlatesList();
        renderEntityInspector(null);
        if (ThreePreview.initialized) {
            ThreePreview.updateModel(state.project, state.lastResult, true);
        }
        showToast('Removed ' + label + ' from 3D & STAAD model. (Ctrl+Z to undo)', 'info');
    }

    function renderRemovedPlatesList() {
        var list = (state.project.options && state.project.options.excludedPlateItems) || [];
        var cntEl = $('removed-plates-count');
        var listEl = $('removed-plates-list');
        var restoreBtn = $('btn-3d-restore-all-plates');
        if (cntEl) cntEl.textContent = list.length;
        if (restoreBtn) restoreBtn.disabled = (list.length === 0);
        if (!listEl) return;
        if (list.length === 0) {
            listEl.innerHTML = 'None removed.';
            return;
        }
        listEl.innerHTML = list.map(function (it, idx) {
            return '<div class="removed-mem-item">' +
                '<span title="' + escHtml(it.thickness || '') + '">' + escHtml(it.label || 'Slab') + '</span>' +
                '<button class="btn btn-sm" style="padding:1px 6px;font-size:11px;" data-restore-plate-idx="' + idx + '" title="Restore slab">↩</button>' +
                '</div>';
        }).join('');
        listEl.querySelectorAll('[data-restore-plate-idx]').forEach(function (btn) {
            btn.onclick = function () {
                var i = parseInt(btn.getAttribute('data-restore-plate-idx'), 10);
                var target = state.project.options.excludedPlateItems[i];
                push3DUndoSnapshot('Restore ' + (target ? target.label : 'slab'));
                state.project.options.excludedPlateItems.splice(i, 1);
                ensureModelGenerated();
                renderRemovedPlatesList();
                if (ThreePreview.initialized) ThreePreview.updateModel(state.project, state.lastResult, true);
                showToast('Restored ' + (target ? target.label : 'slab') + '.', 'success');
            };
        });
    }

    // Auto-merge collinear touching vertical columns freed when a cantilever / beam is deleted
    // (only when NO other beam or slab connects to that intermediate node; restores original excluded column cleanly)
    function autoMergeFreedColumnsAfterBeamDelete(candidateCoordsM) {
        if (!Array.isArray(candidateCoordsM) || candidateCoordsM.length === 0) return 0;
        var toM = (state.project.lengthUnit === 'MILLIMETER') ? 0.001 : 1.0;
        var mergedCount = 0;

        for (var pass = 0; pass < 8; pass++) {
            var model = state.lastResult && state.lastResult.model;
            if (!model || !Array.isArray(model.nodes) || !Array.isArray(model.members)) break;

            var mergedThisPass = false;
            var plateNodes = Object.create(null);
            (model.plates || []).forEach(function (pl) {
                if (pl && Array.isArray(pl.nodes)) pl.nodes.forEach(function (nid) { plateNodes[nid] = true; });
            });

            for (var ci = 0; ci < candidateCoordsM.length; ci++) {
                var pt = candidateCoordsM[ci];
                if (!pt) continue;
                var nd = model.nodes.find(function (n) {
                    return Math.hypot(n.x * toM - pt.x, n.y * toM - pt.y, n.z * toM - pt.z) <= 0.01;
                });
                if (!nd || nd.isSupport || plateNodes[nd.id]) continue;

                var adj = model.members.filter(function (m) { return m && (m.n1 === nd.id || m.n2 === nd.id); });
                if (adj.length !== 2 || adj[0].kind !== 'column' || adj[1].kind !== 'column') continue;

                var c0 = adj[0], c1 = adj[1];
                var a0 = model.nodeById[c0.n1], b0 = model.nodeById[c0.n2];
                var a1 = model.nodeById[c1.n1], b1 = model.nodeById[c1.n2];
                if (!a0 || !b0 || !a1 || !b1) continue;

                // Ensure both are vertical and collinear at this exact node
                var isVert0 = (Math.abs(a0.x - b0.x) * toM <= 0.005 && Math.abs(a0.z - b0.z) * toM <= 0.005);
                var isVert1 = (Math.abs(a1.x - b1.x) * toM <= 0.005 && Math.abs(a1.z - b1.z) * toM <= 0.005);
                if (!isVert0 || !isVert1) continue;

                // Ensure compatible cross-section & orientation
                if ((c0.shape || 'rectangular') !== (c1.shape || 'rectangular')) continue;
                if (Math.abs((Number(c0.dimXMm) || 0) - (Number(c1.dimXMm) || 0)) > 0.5) continue;
                if (Math.abs((Number(c0.dimZMm) || 0) - (Number(c1.dimZMm) || 0)) > 0.5) continue;
                if (Math.abs((Number(c0.diaMm) || 0) - (Number(c1.diaMm) || 0)) > 0.5) continue;
                if (Math.abs((Number(c0.beta) || 0) - (Number(c1.beta) || 0)) > 0.1) continue;

                var botY = Math.min(a0.y, b0.y, a1.y, b1.y);
                var topY = Math.max(a0.y, b0.y, a1.y, b1.y);
                if (topY - botY < 0.05 / toM) continue;
                var cxM = Geometry.round(nd.x * toM, 4);
                var czM = Geometry.round(nd.z * toM, 4);
                var botM = Geometry.round(botY * toM, 4);
                var topM = Geometry.round(topY * toM, 4);

                var cBeams = Array.isArray(state.project.options.customNodeBeams) ? state.project.options.customNodeBeams : [];
                var mCols = Array.isArray(state.project.options.mergedColumnItems) ? state.project.options.mergedColumnItems : [];
                var exList = Array.isArray(state.project.options.excludedMemberItems) ? state.project.options.excludedMemberItems : [];
                state.project.options.customNodeBeams = cBeams;
                state.project.options.mergedColumnItems = mCols;
                state.project.options.excludedMemberItems = exList;

                var segKeys = [c0.geomKey, c1.geomKey];
                segKeys.forEach(function (sk) {
                    var removedCustom = false, removedMerged = false;
                    for (var i = cBeams.length - 1; i >= 0; i--) {
                        var cb = cBeams[i];
                        if (!cb || cb.kind !== 'column' || !cb.n1M || !cb.n2M) continue;
                        var ck = MemberGenerator.memberGeomKey(
                            { x: cb.n1M.x / toM, y: cb.n1M.y / toM, z: cb.n1M.z / toM },
                            { x: cb.n2M.x / toM, y: cb.n2M.y / toM, z: cb.n2M.z / toM },
                            state.project.lengthUnit
                        );
                        if (ck === sk) { cBeams.splice(i, 1); removedCustom = true; }
                    }
                    for (var j = mCols.length - 1; j >= 0; j--) {
                        var mc = mCols[j];
                        if (!mc || !mc.n1M || !mc.n2M) continue;
                        var mk = MemberGenerator.memberGeomKey(
                            { x: mc.n1M.x / toM, y: mc.n1M.y / toM, z: mc.n1M.z / toM },
                            { x: mc.n2M.x / toM, y: mc.n2M.y / toM, z: mc.n2M.z / toM },
                            state.project.lengthUnit
                        );
                        if (mk === sk) { mCols.splice(j, 1); removedMerged = true; }
                    }
                    if (!removedCustom && !removedMerged && sk) {
                        if (!exList.some(function (ex) { return ex && ex.key === sk; })) {
                            exList.push({ key: sk, label: 'column (auto-merged)' });
                        }
                    }
                });

                // If the full merged span matches a previously excluded generated column, restore it directly!
                var fullKey = MemberGenerator.memberGeomKey(
                    { x: cxM / toM, y: botM / toM, z: czM / toM },
                    { x: cxM / toM, y: topM / toM, z: czM / toM },
                    state.project.lengthUnit
                );
                var exIdx = exList.findIndex(function (ex) { return ex && ex.key === fullKey; });
                if (exIdx !== -1) {
                    exList.splice(exIdx, 1);
                } else {
                    mCols.push({
                        id: InputManager.uid('mcol'),
                        levelId: c0.levelId || c1.levelId || '',
                        levelName: c0.levelName || c1.levelName || '',
                        gridInfo: c0.gridInfo || c1.gridInfo || 'Merged Column',
                        shape: c0.shape || 'rectangular',
                        diaMm: Number(c0.diaMm) || 0,
                        dimXMm: Number(c0.dimXMm) || 0,
                        dimZMm: Number(c0.dimZMm) || 0,
                        beta: Number(c0.beta) || 0,
                        n1M: { x: cxM, y: botM, z: czM },
                        n2M: { x: cxM, y: topM, z: czM },
                        preferredId: Math.min(c0.id, c1.id)
                    });
                }

                mergedCount++;
                mergedThisPass = true;
                ensureModelGenerated();
                break;
            }
            if (!mergedThisPass) break;
        }
        return mergedCount;
    }

    function renderCustomBeamsList() {
        var list = (state.project.options && state.project.options.customNodeBeams) || [];
        var cntEl = $('custom-beams-count');
        var listEl = $('custom-beams-list');
        var clrBtn = $('btn-3d-clear-custom-beams');
        if (cntEl) cntEl.textContent = String(list.length);
        if (clrBtn) clrBtn.disabled = (list.length === 0);
        if (!listEl) return;
        if (list.length === 0) {
            listEl.innerHTML = 'None added.';
            return;
        }
        var kindShort = { main_beam: 'Main', secondary_beam: 'Sec', additional_beam: 'Add', column: 'Col' };
        listEl.innerHTML = list.map(function (cb, idx) {
            var kLbl = kindShort[cb.kind] || 'Beam';
            var sz = (cb.widthMm || 0) + '×' + (cb.depthMm || 0);
            return '<div class="removed-mem-item">' +
                '<span>' + escHtml(cb.label || ('B-3D-' + (idx + 1))) + ' <span style="color:var(--text-muted);">(' + kLbl + ', ' + sz + ')</span></span>' +
                '<button type="button" class="btn btn-sm" style="padding:1px 6px;font-size:11px;" data-custom-beam-del="' + idx + '" title="Delete custom beam">✕</button>' +
                '</div>';
        }).join('');
        listEl.querySelectorAll('[data-custom-beam-del]').forEach(function (btn) {
            btn.onclick = function () {
                var i = parseInt(btn.getAttribute('data-custom-beam-del'), 10);
                var target = state.project.options.customNodeBeams[i];
                var freedPts = (target && target.kind !== 'column' && target.n1M && target.n2M) ? [target.n1M, target.n2M] : [];
                push3DUndoSnapshot('Delete custom beam "' + (target ? target.label : 'beam') + '"');
                state.project.options.customNodeBeams.splice(i, 1);
                ensureModelGenerated();
                var autoMergedC = autoMergeFreedColumnsAfterBeamDelete(freedPts);
                renderOverviewStats();
                renderCustomBeamsList();
                renderRemovedMembersList();
                renderEntityInspector(null);
                if (ThreePreview.initialized) ThreePreview.updateModel(state.project, state.lastResult, true);
                showToast('Deleted custom beam' + (autoMergedC ? (' (auto-merged ' + autoMergedC + ' column(s))') : '') + '. (Ctrl+Z to undo)', 'info');
            };
        });
    }

    var _autoOpenedFor2BeamNodes = false;
    function updatePickedBeamNodesUI(picked) {
        var list = Array.isArray(picked) ? picked : [];
        var sumEl = $('picked-beam-nodes-summary');
        var clrBtn = $('btn-clear-beam-nodes');
        if (clrBtn) clrBtn.disabled = (list.length === 0);
        if (sumEl) {
            if (list.length === 0) {
                sumEl.innerHTML = 'Use <strong>Pick 2 Nodes (Beam)</strong> or enter Node IDs manually.';
                _autoOpenedFor2BeamNodes = false;
            } else {
                var ids = list.map(function (n) { return '#' + n.id; }).join(', ');
                sumEl.innerHTML = 'Picked <strong>' + list.length + '/2</strong>: <code>' + escHtml(ids) + '</code>';
                if (list.length < 2) _autoOpenedFor2BeamNodes = false;
            }
        }
        if (list.length === 2 && !_autoOpenedFor2BeamNodes) {
            _autoOpenedFor2BeamNodes = true;
            openAddBeam2NodesModal(list);
        }
    }

    function openAddBeam2NodesModal(prefillNodes) {
        var model = state.lastResult && state.lastResult.model;
        if (!model || !model.nodeById) {
            showToast('Generate the model first.', 'warning');
            return;
        }
        var pre = Array.isArray(prefillNodes) ? prefillNodes : (ThreePreview.initialized ? ThreePreview.getBeamNodes() : []);
        var n1Val = pre[0] ? String(pre[0].id) : '';
        var n2Val = pre[1] ? String(pre[1].id) : '';
        var nextIdx = ((state.project.options && state.project.options.customNodeBeams) || []).length + 1;
        var u = Geometry.unitShort(state.project.lengthUnit);
        var isMM = (state.project.lengthUnit === 'MILLIMETER');
        var toM = isMM ? 0.001 : 1.0;

        function defaultsForKind(kind) {
            var b = state.project.beams || {};
            if (kind === 'column') {
                return {
                    w: Number(state.project.column && state.project.column.dimZ) || 400,
                    d: Number(state.project.column && state.project.column.dimX) || 400
                };
            }
            if (kind === 'secondary_beam') {
                return {
                    w: (b.floor && Number(b.floor.secW)) || (b.roof && Number(b.roof.secW)) || 250,
                    d: (b.floor && Number(b.floor.secD)) || (b.roof && Number(b.roof.secD)) || 500
                };
            }
            if (kind === 'main_beam') {
                return {
                    w: (b.floor && Number(b.floor.mainW)) || (b.roof && Number(b.roof.mainW)) || 300,
                    d: (b.floor && Number(b.floor.mainD)) || (b.roof && Number(b.roof.mainD)) || 600
                };
            }
            return {
                w: (b.additional && Number(b.additional.mainW)) || (b.floor && Number(b.floor.mainW)) || 300,
                d: (b.additional && Number(b.additional.mainD)) || (b.floor && Number(b.floor.mainD)) || 600
            };
        }
        var defSec = defaultsForKind('additional_beam');

        showModal(
            'Add Beam Between Two Nodes',
            '<p style="margin:0 0 10px;font-size:12px;">Enter 2 distinct Node IDs (or click them in 3D using <strong>Pick 2 Nodes (Beam)</strong>). Existing nodes are reused automatically for exact FE connectivity.</p>' +
            '<div class="rz-group-box mb-2">' +
                '<div class="rz-group-header"><span>End Nodes (Node IDs)</span></div>' +
                '<div class="rz-fields-row">' +
                    '<div class="field"><label>Start Node (N1)</label><input type="number" id="cb-n1" value="' + escHtml(n1Val) + '" placeholder="ID"></div>' +
                    '<div class="field"><label>End Node (N2)</label><input type="number" id="cb-n2" value="' + escHtml(n2Val) + '" placeholder="ID"></div>' +
                '</div>' +
                '<div id="cb-nodes-preview" style="font-size:11.5px;color:var(--text-muted);margin-top:6px;"></div>' +
            '</div>' +
            '<div class="rz-group-box">' +
                '<div class="rz-group-header"><span>Member Properties</span></div>' +
                '<div class="rz-fields-row">' +
                    '<div class="field" style="flex:1.2;"><label>Label</label><input type="text" id="cb-label" value="B-3D-' + nextIdx + '"></div>' +
                    '<div class="field" style="flex:1.3;"><label>Member Type</label><select id="cb-kind">' +
                        '<option value="additional_beam">Additional Beam</option>' +
                        '<option value="secondary_beam">Secondary Beam (gets Release)</option>' +
                        '<option value="main_beam">Main Beam</option>' +
                        '<option value="column">Column</option>' +
                    '</select></div>' +
                '</div>' +
                '<div class="rz-fields-row" style="margin-top:6px;">' +
                    '<div class="field"><label id="cb-w-lbl">Width W (mm)</label><input type="number" id="cb-w" min="1" value="' + defSec.w + '"></div>' +
                    '<div class="field"><label id="cb-d-lbl">Depth D (mm)</label><input type="number" id="cb-d" min="1" value="' + defSec.d + '"></div>' +
                    '<div class="field"><label>BETA (°)</label><input type="number" id="cb-beta" step="any" value="0"></div>' +
                '</div>' +
            '</div>',
            [
                { label: 'Cancel', cls: 'btn' },
                {
                    label: 'Add Beam to 3D & STAAD',
                    cls: 'btn btn-primary',
                    onClick: function () {
                        var id1 = parseInt($('cb-n1').value, 10);
                        var id2 = parseInt($('cb-n2').value, 10);
                        if (isNaN(id1) || isNaN(id2) || id1 === id2) {
                            showToast('Enter 2 distinct valid Node IDs.', 'warning');
                            return;
                        }
                        var n1 = model.nodeById[id1], n2 = model.nodeById[id2];
                        if (!n1 || !n2) {
                            showToast('One or both entered Node IDs do not exist in the current model.', 'warning');
                            return;
                        }
                        var w = Number($('cb-w').value);
                        var d = Number($('cb-d').value);
                        if (!(w > 0) || !(d > 0)) {
                            showToast('Enter positive section Width and Depth (mm).', 'warning');
                            return;
                        }
                        var kind = $('cb-kind').value || 'additional_beam';
                        var label = ($('cb-label').value || ('B-3D-' + nextIdx)).trim();
                        var beta = Number($('cb-beta').value) || 0;

                        if (!Array.isArray(state.project.options.customNodeBeams)) state.project.options.customNodeBeams = [];
                        push3DUndoSnapshot('Add custom beam "' + label + '"');
                        // Un-exclude if a beam/column was previously deleted at this exact span
                        if (Array.isArray(state.project.options.excludedMemberItems)) {
                            var newMKey = MemberGenerator.memberGeomKey(n1, n2, state.project.lengthUnit);
                            state.project.options.excludedMemberItems = state.project.options.excludedMemberItems.filter(function (ex) {
                                return !ex || ex.key !== newMKey;
                            });
                        }
                        state.project.options.customNodeBeams.push({
                            id: InputManager.uid('cb'),
                            label: label,
                            kind: kind,
                            widthMm: w,
                            depthMm: d,
                            beta: beta,
                            n1M: { x: Geometry.round(n1.x * toM, 4), y: Geometry.round(n1.y * toM, 4), z: Geometry.round(n1.z * toM, 4) },
                            n2M: { x: Geometry.round(n2.x * toM, 4), y: Geometry.round(n2.y * toM, 4), z: Geometry.round(n2.z * toM, 4) }
                        });

                        ensureModelGenerated();
                        renderOverviewStats();
                        renderCustomBeamsList();
                        if (ThreePreview.initialized) {
                            ThreePreview.clearBeamNodes();
                            ThreePreview.updateModel(state.project, state.lastResult, true);
                        }
                        showToast('Added ' + (kind === 'column' ? 'column' : 'beam') + ' "' + label + '" (' + w + '×' + d + ' mm) between #' + id1 + ' & #' + id2 + '. (Ctrl+Z to undo)', 'success');
                    }
                }
            ]
        );

        function refreshBeamPreview() {
            var pv = $('cb-nodes-preview');
            if (!pv) return;
            var a = model.nodeById[parseInt($('cb-n1').value, 10)];
            var b = model.nodeById[parseInt($('cb-n2').value, 10)];
            if (!a || !b) { pv.textContent = 'Select or enter 2 valid Node IDs to preview span & orientation.'; return; }
            if (a.id === b.id) { pv.innerHTML = '<span style="color:#dc2626;">Start and End nodes must be different.</span>'; return; }
            var dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
            var len = Math.sqrt(dx * dx + dy * dy + dz * dz);
            var tol = isMM ? 5 : 0.005;
            var orient = 'Inclined / Diagonal';
            if (Math.abs(dy) > tol && Math.abs(dx) <= tol && Math.abs(dz) <= tol) orient = 'Vertical';
            else if (Math.abs(dy) <= tol && Math.abs(dz) <= tol) orient = 'Horizontal (Along X)';
            else if (Math.abs(dy) <= tol && Math.abs(dx) <= tol) orient = 'Horizontal (Along Z)';
            var dec = isMM ? 1 : 3;
            pv.innerHTML = '<strong>L = ' + Geometry.fmtNum(len, dec) + ' ' + u + '</strong> · ' + orient +
                ' · N1: (' + Geometry.fmtNum(a.x, dec) + ', ' + Geometry.fmtNum(a.y, dec) + ', ' + Geometry.fmtNum(a.z, dec) + ')' +
                ' → N2: (' + Geometry.fmtNum(b.x, dec) + ', ' + Geometry.fmtNum(b.y, dec) + ', ' + Geometry.fmtNum(b.z, dec) + ')';
        }
        ['cb-n1', 'cb-n2'].forEach(function (id) {
            var el = $(id);
            if (el) el.addEventListener('input', refreshBeamPreview);
        });
        var kindSel = $('cb-kind');
        if (kindSel) {
            kindSel.addEventListener('change', function () {
                var sec = defaultsForKind(kindSel.value);
                if ($('cb-w')) $('cb-w').value = sec.w;
                if ($('cb-d')) $('cb-d').value = sec.d;
                if ($('cb-w-lbl')) $('cb-w-lbl').textContent = (kindSel.value === 'column') ? 'Dim Z (mm)' : 'Width W (mm)';
                if ($('cb-d-lbl')) $('cb-d-lbl').textContent = (kindSel.value === 'column') ? 'Dim X (mm)' : 'Depth D (mm)';
            });
        }
        refreshBeamPreview();
    }

    // Shared helper: split a column member at one or more intermediate Y elevations (in meters)
    function splitColumnAtElevations(model, col, botNd, topNd, splitYsM) {
        if (!model || !col || !botNd || !topNd || !splitYsM || splitYsM.length === 0) return false;
        var toM = (state.project.lengthUnit === 'MILLIMETER') ? 0.001 : 1.0;
        var botYM = botNd.y * toM, topYM = topNd.y * toM;
        var cxM = Geometry.round(botNd.x * toM, 4), czM = Geometry.round(botNd.z * toM, 4);
        var ys = [botYM];
        splitYsM.slice().sort(function (a, b) { return a - b; }).forEach(function (ym) {
            if (ym > botYM + 0.05 && ym < topYM - 0.05 && Math.abs(ym - ys[ys.length - 1]) > 0.05) {
                ys.push(Geometry.round(ym, 4));
            }
        });
        ys.push(topYM);
        if (ys.length < 3) return false;

        if (!Array.isArray(state.project.options.excludedMemberItems)) state.project.options.excludedMemberItems = [];
        if (!Array.isArray(state.project.options.customNodeBeams)) state.project.options.customNodeBeams = [];
        var cBeams = state.project.options.customNodeBeams;
        var mCols = Array.isArray(state.project.options.mergedColumnItems) ? state.project.options.mergedColumnItems : [];
        var removedFromCustom = false, removedFromMerged = false;

        for (var ci = cBeams.length - 1; ci >= 0; ci--) {
            var cb = cBeams[ci];
            if (!cb || cb.kind !== 'column' || !cb.n1M || !cb.n2M) continue;
            var ck = MemberGenerator.memberGeomKey(
                { x: cb.n1M.x / toM, y: cb.n1M.y / toM, z: cb.n1M.z / toM },
                { x: cb.n2M.x / toM, y: cb.n2M.y / toM, z: cb.n2M.z / toM },
                state.project.lengthUnit
            );
            if (ck === col.geomKey) { cBeams.splice(ci, 1); removedFromCustom = true; }
        }
        for (var mi = mCols.length - 1; mi >= 0; mi--) {
            var mc = mCols[mi];
            if (!mc || !mc.n1M || !mc.n2M) continue;
            var mk = MemberGenerator.memberGeomKey(
                { x: mc.n1M.x / toM, y: mc.n1M.y / toM, z: mc.n1M.z / toM },
                { x: mc.n2M.x / toM, y: mc.n2M.y / toM, z: mc.n2M.z / toM },
                state.project.lengthUnit
            );
            if (mk === col.geomKey) { mCols.splice(mi, 1); removedFromMerged = true; }
        }
        if (!removedFromCustom && !removedFromMerged && col.geomKey) {
            if (!state.project.options.excludedMemberItems.some(function (ex) { return ex && ex.key === col.geomKey; })) {
                state.project.options.excludedMemberItems.push({
                    key: col.geomKey,
                    label: 'column ' + (col.gridInfo || '') + ' (split for beam)'
                });
            }
        }

        for (var si = 0; si < ys.length - 1; si++) {
            var p1M = { x: cxM, y: Geometry.round(ys[si], 4), z: czM };
            var p2M = { x: cxM, y: Geometry.round(ys[si + 1], 4), z: czM };
            var segKey = MemberGenerator.memberGeomKey(
                { x: p1M.x / toM, y: p1M.y / toM, z: p1M.z / toM },
                { x: p2M.x / toM, y: p2M.y / toM, z: p2M.z / toM },
                state.project.lengthUnit
            );
            state.project.options.excludedMemberItems = state.project.options.excludedMemberItems.filter(function (ex) {
                return !ex || ex.key !== segKey;
            });
            cBeams.push({
                id: InputManager.uid('colsp'),
                label: (col.gridInfo || ('COL-' + col.id)) + ' [' + (si + 1) + '/' + (ys.length - 1) + ']',
                kind: 'column',
                levelId: col.levelId || 'custom_2node',
                levelName: col.levelName || 'Custom Column',
                shape: col.shape || 'rectangular',
                diaMm: Number(col.diaMm) || 0,
                dimXMm: Number(col.dimXMm) || 0,
                dimZMm: Number(col.dimZMm) || 0,
                widthMm: Number(col.dimZMm) || 0,
                depthMm: Number(col.dimXMm) || 0,
                beta: Number(col.beta) || 0,
                hasSupport: (si === 0),
                n1M: p1M,
                n2M: p2M
            });
        }
        return true;
    }

    // -------------------------------------------------------------------------
    // 3D Model Preview: Add Cantilever Beam(s) from Face of Column
    // -------------------------------------------------------------------------
    function openAddCantileverBeamModal() {
        ensureModelGenerated();
        var model = state.lastResult && state.lastResult.model;
        if (!model || !model.nodes || model.nodes.length === 0) {
            showToast('Generate a model first before adding cantilever beams.', 'warning');
            return;
        }
        var isMM = state.project.lengthUnit === 'MILLIMETER';
        var toM = isMM ? 0.001 : 1.0;
        var u = isMM ? 'mm' : 'm';
        var dec = isMM ? 1 : 3;

        // Pre-fill support nodes & exact selected column references
        var initNodeIds = [];
        var selectedColRefs = []; // exact selected column members (preserves start/end Y range)
        var seenInit = Object.create(null);
        function pushInitNode(nid) {
            var id = parseInt(nid, 10);
            if (!id || !model.nodeById[id] || seenInit[id]) return;
            seenInit[id] = true;
            initNodeIds.push(id);
        }
        if (ThreePreview.initialized) {
            var selCols = (ThreePreview.getSelectedMembers ? ThreePreview.getSelectedMembers() : []).filter(function (it) { return it.kind === 'column'; });
            if (selCols.length > 0) {
                selCols.forEach(function (ce) {
                    var cm = model.members.find(function (m) { return m.id === ce.id; });
                    if (!cm) return;
                    var a = model.nodeById[cm.n1], b = model.nodeById[cm.n2];
                    if (a && b) {
                        var topNd = (a.y >= b.y) ? a : b;
                        var botNd = (a.y >= b.y) ? b : a;
                        pushInitNode(topNd.id);
                        selectedColRefs.push({ topId: topNd.id, botId: botNd.id, mem: cm, topNd: topNd, botNd: botNd });
                    }
                });
            } else {
                var selNodes = ThreePreview.getSelectedNodes ? ThreePreview.getSelectedNodes() : [];
                if (selNodes.length > 0) {
                    selNodes.forEach(function (sn) { pushInitNode(sn.id); });
                } else {
                    var bNodes = ThreePreview.getBeamNodes ? ThreePreview.getBeamNodes() : [];
                    bNodes.forEach(function (bn) { pushInitNode(bn.id); });
                }
            }
        }
        var initNodeKey = initNodeIds.join(',');

        // Helper: find attached column at a node (prefer column below the node, else above)
        function findColAtNode(nodeId) {
            var below = null, above = null;
            var nd = model.nodeById[nodeId];
            if (!nd) return null;
            for (var i = 0; i < model.members.length; i++) {
                var m = model.members[i];
                if (m.kind !== 'column') continue;
                if (m.n1 !== nodeId && m.n2 !== nodeId) continue;
                var otherId = (m.n1 === nodeId) ? m.n2 : m.n1;
                var other = model.nodeById[otherId];
                if (other && other.y < nd.y - 1e-4) below = m;
                else if (!above) above = m;
            }
            return below || above;
        }

        // Exact distance from column centerline to outer face along unit direction (ux, uz) in meters
        function getColumnFaceOffsetM(colMem, ux, uz) {
            if (!colMem) return 0;
            if (colMem.shape === 'circular') {
                return Math.max(0, (Number(colMem.diaMm || colMem.dimXMm || 0)) / 2000);
            }
            var dxMm = Number(colMem.dimXMm) || 0;
            var dzMm = Number(colMem.dimZMm) || 0;
            if (dxMm <= 0 || dzMm <= 0) return 0;
            var halfX = dxMm / 2000;
            var halfZ = dzMm / 2000;
            var betaRad = ((Number(colMem.beta) || 0) * Math.PI) / 180;
            var cosB = Math.cos(betaRad), sinB = Math.sin(betaRad);
            // World -> column local (matches ThreePreview mesh.rotation.y = +betaRad)
            var lx = ux * cosB - uz * sinB;
            var lz = ux * sinB + uz * cosB;
            var tx = Math.abs(lx) > 1e-6 ? halfX / Math.abs(lx) : Infinity;
            var tz = Math.abs(lz) > 1e-6 ? halfZ / Math.abs(lz) : Infinity;
            return Math.min(tx, tz);
        }

        function resolveDirVec(dirVal, angleDeg) {
            if (dirVal === '+X') return { ux: 1, uz: 0, lbl: '+X' };
            if (dirVal === '-X') return { ux: -1, uz: 0, lbl: '-X' };
            if (dirVal === '+Z') return { ux: 0, uz: 1, lbl: '+Z' };
            if (dirVal === '-Z') return { ux: 0, uz: -1, lbl: '-Z' };
            var rad = ((Number(angleDeg) || 0) * Math.PI) / 180;
            return { ux: Math.cos(rad), uz: Math.sin(rad), lbl: (Number(angleDeg) || 0) + '°' };
        }

        var defW = Number((state.project.beams && state.project.beams.floor && state.project.beams.floor.mainW) || 300);
        var defD = Number((state.project.beams && state.project.beams.floor && state.project.beams.floor.mainD) || 600);
        var defLen = isMM ? 1500 : 1.5;
        var defColOffset = isMM ? 1000 : 1.0;
        var defElevU = (selectedColRefs.length > 0)
            ? Geometry.round(((selectedColRefs[0].botNd.y + selectedColRefs[0].topNd.y) * 0.5), dec)
            : (initNodeIds.length > 0 && model.nodeById[initNodeIds[0]] ? Geometry.round(model.nodeById[initNodeIds[0]].y, dec) : 0);
        var nextIdx = ((state.project.options && state.project.options.customNodeBeams) || []).length + 1;

        // Build catalog of ALL columns in model for multi-column checkbox picker
        var allModelCols = [];
        var colByIdMap = Object.create(null);
        var topElevMap = Object.create(null);
        (model.members || []).forEach(function (cm) {
            if (!cm || cm.kind !== 'column') return;
            var ca = model.nodeById[cm.n1], cb = model.nodeById[cm.n2];
            if (!ca || !cb) return;
            var botNd = (ca.y <= cb.y) ? ca : cb;
            var topNd = (ca.y <= cb.y) ? cb : ca;
            var topYM = Geometry.round(topNd.y * toM, 3);
            var botYM = Geometry.round(botNd.y * toM, 3);
            var elevKey = topYM.toFixed(3);
            topElevMap[elevKey] = topYM;
            var entry = {
                id: cm.id,
                mem: cm,
                botNd: botNd,
                topNd: topNd,
                topId: topNd.id,
                botId: botNd.id,
                xM: Geometry.round(topNd.x * toM, 3),
                zM: Geometry.round(topNd.z * toM, 3),
                botYM: botYM,
                topYM: topYM,
                elevKey: elevKey,
                gridLbl: topNd.gridLabel || cm.gridInfo || ('Col #' + cm.id),
                sizeTxt: (cm.shape === 'circular')
                    ? ('Ø' + (cm.diaMm || cm.dimXMm))
                    : (cm.dimXMm + '×' + cm.dimZMm)
            };
            allModelCols.push(entry);
            colByIdMap[cm.id] = entry;
        });
        allModelCols.sort(function (a, b) {
            if (Math.abs(a.topYM - b.topYM) > 0.01) return b.topYM - a.topYM;
            if (Math.abs(a.zM - b.zM) > 0.01) return a.zM - b.zM;
            return a.xM - b.xM;
        });
        var elevKeys = Object.keys(topElevMap).sort(function (a, b) { return Number(b) - Number(a); });
        var defaultElevFilter = (selectedColRefs.length > 0)
            ? Geometry.round(selectedColRefs[0].topNd.y * toM, 3).toFixed(3)
            : (elevKeys.length > 0 ? elevKeys[0] : 'ALL');
        var elevOptsHtml = '<option value="ALL">All Column Tops (' + allModelCols.length + ')</option>' +
            elevKeys.map(function (ek) {
                var cntAt = allModelCols.filter(function (c) { return c.elevKey === ek; }).length;
                return '<option value="' + ek + '"' + (ek === defaultElevFilter ? ' selected' : '') + '>Top EL ' + (Number(ek) >= 0 ? '+' : '') + ek + ' m (' + cntAt + ' cols)</option>';
            }).join('');

        // Track checked columns explicitly by column ID (seeded from 3D selection)
        var checkedColIds = Object.create(null);
        selectedColRefs.forEach(function (ref) { checkedColIds[ref.mem.id] = true; });
        var usingManualNodes = (selectedColRefs.length === 0 && initNodeIds.length > 0);

        var bodyHtml =
            '<div style="display:flex;flex-direction:column;gap:9px;font-size:12px;">' +
                '<div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;padding:7px 10px;color:#334155;line-height:1.4;font-size:11.5px;">' +
                    'Select <strong>one or multiple columns</strong> below (or pre-select in 3D via Multi-Select). When <strong>From Face of Column</strong> is chosen, RCC2STD adds each column\'s exact half-face offset (shape, size &amp; BETA). Placing at an intermediate depth automatically splits the column.' +
                '</div>' +
                '<div style="background:#f8fafc;border:1px solid #cbd5e1;border-radius:6px;padding:8px 10px;display:flex;flex-direction:column;gap:6px;">' +
                    '<div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;justify-content:space-between;">' +
                        '<div style="display:flex;align-items:center;gap:6px;font-weight:700;color:#1e3a8a;">' +
                            '<span>Columns (<span id="cant-sel-col-cnt">0</span> selected)</span>' +
                            '<select id="cant-col-elev-filter" style="font-size:11.5px;padding:2px 6px;font-weight:400;">' + elevOptsHtml + '</select>' +
                        '</div>' +
                        '<div style="display:flex;flex-wrap:wrap;gap:4px;">' +
                            '<button type="button" class="btn btn-sm" id="cant-pick-all" style="padding:2px 6px;font-size:11px;">All Shown</button>' +
                            '<button type="button" class="btn btn-sm" id="cant-pick-none" style="padding:2px 6px;font-size:11px;">None</button>' +
                            '<button type="button" class="btn btn-sm" id="cant-pick-edge-px" style="padding:2px 6px;font-size:11px;" title="Select all outer columns on max-X edge &amp; set direction +X">Edge +X</button>' +
                            '<button type="button" class="btn btn-sm" id="cant-pick-edge-nx" style="padding:2px 6px;font-size:11px;" title="Select all outer columns on min-X edge &amp; set direction -X">Edge -X</button>' +
                            '<button type="button" class="btn btn-sm" id="cant-pick-edge-pz" style="padding:2px 6px;font-size:11px;" title="Select all outer columns on max-Z edge &amp; set direction +Z">Edge +Z</button>' +
                            '<button type="button" class="btn btn-sm" id="cant-pick-edge-nz" style="padding:2px 6px;font-size:11px;" title="Select all outer columns on min-Z edge &amp; set direction -Z">Edge -Z</button>' +
                        '</div>' +
                    '</div>' +
                    '<div id="cant-col-list" style="max-height:130px;overflow-y:auto;background:#fff;border:1px solid #e2e8f0;border-radius:5px;padding:4px 6px;display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:2px 8px;"></div>' +
                    '<div class="field" style="margin:0;">' +
                        '<label style="font-size:11px;color:#475569;">Support Node ID(s) <span style="font-weight:400;color:#64748b;">(auto-synced with checkboxes above, or enter comma-separated Node IDs)</span></label>' +
                        '<input type="text" id="cant-nodes" value="' + escHtml(initNodeIds.join(', ')) + '" placeholder="e.g. 45 or 45, 46, 47" style="width:100%;font-size:11.5px;padding:4px 6px;">' +
                    '</div>' +
                '</div>' +
                '<div style="display:grid;grid-template-columns:1.2fr 1fr;gap:8px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;padding:8px 10px;">' +
                    '<div class="field" style="margin:0;"><label>Attachment Position Along Column</label>' +
                        '<select id="cant-pos-mode" style="width:100%;font-size:12px;">' +
                            '<option value="top" selected>Top Node (End)</option>' +
                            '<option value="bottom">Bottom Node (Start)</option>' +
                            '<option value="below_top">Distance Below Top Node</option>' +
                            '<option value="above_bottom">Distance Above Bottom Node</option>' +
                            '<option value="elevation">Exact Elevation (Y)</option>' +
                        '</select></div>' +
                    '<div class="field" id="cant-pos-val-wrap" style="margin:0;display:none;">' +
                        '<label id="cant-pos-val-label">Depth / Distance (' + u + ')</label>' +
                        '<input type="number" id="cant-pos-val" step="' + (isMM ? '50' : '0.1') + '" value="' + defColOffset + '" style="width:100%;font-size:12px;">' +
                    '</div>' +
                '</div>' +
                '<div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;">' +
                    '<div class="field"><label>Direction</label>' +
                        '<select id="cant-dir" style="width:100%;font-size:12px;">' +
                            '<option value="+X">+X (Right)</option>' +
                            '<option value="-X">-X (Left)</option>' +
                            '<option value="+Z">+Z (Front / Down)</option>' +
                            '<option value="-Z">-Z (Back / Up)</option>' +
                            '<option value="custom">Custom Angle (°)</option>' +
                        '</select></div>' +
                    '<div class="field"><label>Measured From</label>' +
                        '<select id="cant-ref" style="width:100%;font-size:12px;">' +
                            '<option value="face" selected>Face of Column (Clear)</option>' +
                            '<option value="center">Column Centerline</option>' +
                        '</select></div>' +
                    '<div class="field"><label>Projection Length (' + u + ') <span class="req-star">*</span></label>' +
                        '<input type="number" id="cant-len" step="' + (isMM ? '50' : '0.1') + '" min="0.01" value="' + defLen + '" style="width:100%;font-size:12px;"></div>' +
                '</div>' +
                '<div id="cant-angle-wrap" style="display:none;">' +
                    '<label style="font-size:11.5px;font-weight:600;display:block;margin-bottom:3px;">Angle in XZ Plan (degrees from +X toward +Z)</label>' +
                    '<input type="number" id="cant-angle" step="1" value="45" style="width:140px;font-size:12px;">' +
                '</div>' +
                '<div style="display:grid;grid-template-columns:1fr 1fr 1fr 1fr;gap:8px;">' +
                    '<div class="field"><label>Width W (mm)</label><input type="number" id="cant-w" min="50" step="10" value="' + defW + '" style="width:100%;font-size:12px;"></div>' +
                    '<div class="field"><label>Depth D (mm)</label><input type="number" id="cant-d" min="50" step="10" value="' + defD + '" style="width:100%;font-size:12px;"></div>' +
                    '<div class="field"><label>Beam Kind</label>' +
                        '<select id="cant-kind" style="width:100%;font-size:12px;">' +
                            '<option value="additional_beam" selected>Additional Beam</option>' +
                            '<option value="main_beam">Main Beam</option>' +
                            '<option value="secondary_beam">Secondary Beam</option>' +
                        '</select></div>' +
                    '<div class="field"><label>Label Prefix</label><input type="text" id="cant-label" value="CANT" style="width:100%;font-size:12px;"></div>' +
                '</div>' +
                '<label class="checkbox-row" style="font-size:11.5px;"><input type="checkbox" id="cant-edge-beam"><span>Connect cantilever tip nodes with edge beam (when 2+ cantilevers added)</span></label>' +
                '<div id="cant-preview" style="font-size:11.5px;background:#eff6ff;border:1px solid #bfdbfe;border-radius:6px;padding:8px 10px;max-height:130px;overflow-y:auto;color:#1e3a8a;line-height:1.45;"></div>' +
            '</div>';

        function getFilteredCols() {
            var ef = $('cant-col-elev-filter') ? $('cant-col-elev-filter').value : 'ALL';
            return (ef === 'ALL') ? allModelCols : allModelCols.filter(function (c) { return c.elevKey === ef; });
        }

        function syncNodesInputFromCols() {
            var ids = [], seen = Object.create(null);
            allModelCols.forEach(function (c) {
                if (checkedColIds[c.id] && !seen[c.topId]) { seen[c.topId] = true; ids.push(c.topId); }
            });
            if ($('cant-nodes')) $('cant-nodes').value = ids.join(', ');
            usingManualNodes = false;
            updateColCountBadge();
        }

        function updateColCountBadge() {
            var cntEl = $('cant-sel-col-cnt');
            if (!cntEl) return;
            var n = 0;
            Object.keys(checkedColIds).forEach(function (k) { if (checkedColIds[k]) n++; });
            cntEl.textContent = usingManualNodes ? parseNodeIds().length : n;
        }

        function renderColChecklist() {
            var box = $('cant-col-list');
            if (!box) return;
            var shown = getFilteredCols();
            if (shown.length === 0) {
                box.innerHTML = '<div style="color:#64748b;font-size:11px;padding:4px;">No columns found for this filter.</div>';
                return;
            }
            box.innerHTML = shown.map(function (c) {
                var chk = checkedColIds[c.id] ? ' checked' : '';
                return '<label style="display:flex;align-items:center;gap:5px;font-size:11px;cursor:pointer;padding:2px 3px;border-radius:3px;">' +
                    '<input type="checkbox" class="cant-col-chk" data-col-id="' + c.id + '"' + chk + ' style="margin:0;">' +
                    '<span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;"><strong>Col #' + c.id + '</strong> ' +
                        escHtml(c.gridLbl) + ' <span style="color:#64748b;">(' + c.sizeTxt + ', EL ' + Geometry.fmtNum(c.botYM, 2) + '→' + Geometry.fmtNum(c.topYM, 2) + 'm)</span></span>' +
                '</label>';
            }).join('');
            box.querySelectorAll('.cant-col-chk').forEach(function (el) {
                el.addEventListener('change', function () {
                    var cid = parseInt(el.getAttribute('data-col-id'), 10);
                    if (el.checked) checkedColIds[cid] = true;
                    else delete checkedColIds[cid];
                    syncNodesInputFromCols();
                    refreshPreview();
                });
            });
            updateColCountBadge();
        }

        function selectOuterEdgeCols(edgeDir) {
            var shown = getFilteredCols();
            if (shown.length === 0) return;
            var tol = 0.05;
            var targetVal;
            if (edgeDir === '+X') targetVal = Math.max.apply(null, shown.map(function (c) { return c.xM; }));
            else if (edgeDir === '-X') targetVal = Math.min.apply(null, shown.map(function (c) { return c.xM; }));
            else if (edgeDir === '+Z') targetVal = Math.max.apply(null, shown.map(function (c) { return c.zM; }));
            else targetVal = Math.min.apply(null, shown.map(function (c) { return c.zM; }));

            checkedColIds = Object.create(null);
            shown.forEach(function (c) {
                var coord = (edgeDir === '+X' || edgeDir === '-X') ? c.xM : c.zM;
                if (Math.abs(coord - targetVal) <= tol) checkedColIds[c.id] = true;
            });
            if ($('cant-dir')) $('cant-dir').value = edgeDir;
            syncNodesInputFromCols();
            renderColChecklist();
            refreshPreview();
        }

        function parseNodeIds() {
            var raw = ($('cant-nodes') ? $('cant-nodes').value : '');
            var out = [], seen = Object.create(null);
            raw.split(/[\s,;]+/).forEach(function (tok) {
                var id = parseInt(tok, 10);
                if (id > 0 && !seen[id]) { seen[id] = true; out.push(id); }
            });
            return out;
        }

        function computePlan() {
            var ids = parseNodeIds();
            var checkedArr = allModelCols.filter(function (c) { return checkedColIds[c.id]; });
            var useSelCols = (!usingManualNodes && checkedArr.length > 0);
            var posMode = $('cant-pos-mode') ? $('cant-pos-mode').value : 'top';
            var posValU = Number($('cant-pos-val') ? $('cant-pos-val').value : 0);
            var posValM = posValU * toM;
            var dirVal = $('cant-dir') ? $('cant-dir').value : '+X';
            var angleDeg = $('cant-angle') ? $('cant-angle').value : 0;
            var dv = resolveDirVec(dirVal, angleDeg);
            var refMode = $('cant-ref') ? $('cant-ref').value : 'face';
            var projVal = Number($('cant-len') ? $('cant-len').value : 0);
            var projM = projVal * toM;
            var snapTolM = 0.05;
            var rows = [];

            var targets = useSelCols
                ? checkedArr.map(function (c) { return { id: c.topId, nd: c.topNd, col: c.mem, botNd: c.botNd, topNd: c.topNd }; })
                : ids.map(function (nid) {
                    var nd = model.nodeById[nid];
                    if (!nd) return { id: nid, missing: true };
                    var col = findColAtNode(nid);
                    var botNd = null, topNd = null;
                    if (col) {
                        var ca = model.nodeById[col.n1], cb = model.nodeById[col.n2];
                        if (ca && cb) { botNd = (ca.y <= cb.y) ? ca : cb; topNd = (ca.y <= cb.y) ? cb : ca; }
                    }
                    return { id: nid, nd: nd, col: col, botNd: botNd, topNd: topNd };
                });

            targets.forEach(function (t) {
                if (t.missing) { rows.push({ id: t.id, missing: true }); return; }
                var nd = t.nd;
                var col = t.col;
                var attachYM = nd.y * toM;
                var attachLabel = 'Node #' + t.id;
                var willSplitCol = false;
                var botYM = t.botNd ? t.botNd.y * toM : null;
                var topYM = t.topNd ? t.topNd.y * toM : null;
                var colErr = null;

                if (posMode !== 'top') {
                    if (!col || botYM === null || topYM === null) {
                        colErr = 'No attached column found to position along depth.';
                    } else if (posMode === 'bottom') {
                        attachYM = botYM;
                        attachLabel = 'Bottom Node #' + t.botNd.id;
                    } else if (posMode === 'below_top') {
                        if (!(posValM >= 0) || !isFinite(posValM)) {
                            colErr = 'Enter a non-negative distance below top.';
                        } else if (posValM > (topYM - botYM) + 1e-4) {
                            colErr = 'Distance ' + Geometry.fmtNum(posValU, dec) + ' ' + u + ' exceeds column height ' + Geometry.fmtNum((topYM - botYM) / toM, dec) + ' ' + u + '.';
                        } else {
                            attachYM = topYM - posValM;
                            if (Math.abs(attachYM - topYM) <= snapTolM) { attachYM = topYM; attachLabel = 'Top Node #' + t.topNd.id; }
                            else if (Math.abs(attachYM - botYM) <= snapTolM) { attachYM = botYM; attachLabel = 'Bottom Node #' + t.botNd.id; }
                            else { willSplitCol = true; attachLabel = 'Col #' + col.id + ' (' + Geometry.fmtNum(posValU, dec) + ' ' + u + ' below top)'; }
                        }
                    } else if (posMode === 'above_bottom') {
                        if (!(posValM >= 0) || !isFinite(posValM)) {
                            colErr = 'Enter a non-negative distance above bottom.';
                        } else if (posValM > (topYM - botYM) + 1e-4) {
                            colErr = 'Distance ' + Geometry.fmtNum(posValU, dec) + ' ' + u + ' exceeds column height ' + Geometry.fmtNum((topYM - botYM) / toM, dec) + ' ' + u + '.';
                        } else {
                            attachYM = botYM + posValM;
                            if (Math.abs(attachYM - botYM) <= snapTolM) { attachYM = botYM; attachLabel = 'Bottom Node #' + t.botNd.id; }
                            else if (Math.abs(attachYM - topYM) <= snapTolM) { attachYM = topYM; attachLabel = 'Top Node #' + t.topNd.id; }
                            else { willSplitCol = true; attachLabel = 'Col #' + col.id + ' (' + Geometry.fmtNum(posValU, dec) + ' ' + u + ' above bottom)'; }
                        }
                    } else if (posMode === 'elevation') {
                        if (!isFinite(posValM)) {
                            colErr = 'Enter a valid elevation (Y).';
                        } else if (posValM < botYM - 1e-4 || posValM > topYM + 1e-4) {
                            colErr = 'Elevation ' + Geometry.fmtNum(posValU, dec) + ' ' + u + ' is outside column range [' + Geometry.fmtNum(botYM / toM, dec) + ', ' + Geometry.fmtNum(topYM / toM, dec) + '] ' + u + '.';
                        } else {
                            attachYM = posValM;
                            if (Math.abs(attachYM - botYM) <= snapTolM) { attachYM = botYM; attachLabel = 'Bottom Node #' + t.botNd.id; }
                            else if (Math.abs(attachYM - topYM) <= snapTolM) { attachYM = topYM; attachLabel = 'Top Node #' + t.topNd.id; }
                            else { willSplitCol = true; attachLabel = 'Col #' + col.id + ' @ EL ' + Geometry.fmtNum(attachYM, 3) + ' m'; }
                        }
                    }
                } else if (col && topYM !== null && t.topNd && t.id !== t.topNd.id) {
                    // When manually entering a bottom node ID with "Top Node (End)" selected, keep it at the entered node unless a column top was selected
                    attachYM = nd.y * toM;
                }

                var faceOffsetM = (refMode === 'face') ? getColumnFaceOffsetM(col, dv.ux, dv.uz) : 0;
                var totalLenM = faceOffsetM + projM;
                var n1M = { x: nd.x * toM, y: attachYM, z: nd.z * toM };
                var n2M = {
                    x: Geometry.round(n1M.x + dv.ux * totalLenM, 4),
                    y: Geometry.round(n1M.y, 4),
                    z: Geometry.round(n1M.z + dv.uz * totalLenM, 4)
                };
                rows.push({
                    id: t.id,
                    nd: nd,
                    col: col,
                    botNd: t.botNd,
                    topNd: t.topNd,
                    botYM: botYM,
                    topYM: topYM,
                    attachYM: attachYM,
                    attachLabel: attachLabel,
                    willSplitCol: willSplitCol,
                    colErr: colErr,
                    dirLbl: dv.lbl,
                    ux: dv.ux,
                    uz: dv.uz,
                    faceOffsetM: faceOffsetM,
                    projM: projM,
                    totalLenM: totalLenM,
                    n1M: { x: Geometry.round(n1M.x, 4), y: Geometry.round(n1M.y, 4), z: Geometry.round(n1M.z, 4) },
                    n2M: n2M
                });
            });
            return rows;
        }

        function refreshPreview() {
            if ($('cant-angle-wrap')) {
                $('cant-angle-wrap').style.display = ($('cant-dir') && $('cant-dir').value === 'custom') ? 'block' : 'none';
            }
            var posMode = $('cant-pos-mode') ? $('cant-pos-mode').value : 'top';
            var pvWrap = $('cant-pos-val-wrap');
            var pvLbl = $('cant-pos-val-label');
            if (pvWrap) {
                var showVal = (posMode === 'below_top' || posMode === 'above_bottom' || posMode === 'elevation');
                pvWrap.style.display = showVal ? '' : 'none';
                if (pvLbl) {
                    if (posMode === 'below_top') pvLbl.textContent = 'Distance Below Top (' + u + ')';
                    else if (posMode === 'above_bottom') pvLbl.textContent = 'Distance Above Bottom (' + u + ')';
                    else if (posMode === 'elevation') pvLbl.textContent = 'Elevation Y (' + u + ')';
                }
            }
            var pv = $('cant-preview');
            if (!pv) return;
            var rows = computePlan();
            if (rows.length === 0) {
                pv.innerHTML = 'Enter at least one valid support Node ID (or select column(s)/node(s) in the 3D view first).';
                return;
            }
            var lines = rows.map(function (r) {
                if (r.missing) return '<div style="color:#991b1b;">Node #' + r.id + ': not found in current model.</div>';
                if (r.colErr) return '<div style="color:#991b1b;"><strong>' + (r.col ? ('Col #' + r.col.id) : ('Node #' + r.id)) + '</strong>: ' + escHtml(r.colErr) + '</div>';
                var colTxt = r.col
                    ? (r.col.shape === 'circular'
                        ? ('Col Ø' + (r.col.diaMm || r.col.dimXMm) + ' mm')
                        : ('Col ' + r.col.dimXMm + '×' + r.col.dimZMm + ' mm β=' + (r.col.beta || 0) + '°'))
                    : 'No column attached (offset = 0)';
                var offDisp = isMM ? Geometry.fmtNum(r.faceOffsetM * 1000, 0) + ' mm' : Geometry.fmtNum(r.faceOffsetM, 3) + ' m';
                var clrDisp = isMM ? Geometry.fmtNum(r.projM * 1000, 0) + ' mm' : Geometry.fmtNum(r.projM, 3) + ' m';
                var totDisp = isMM ? Geometry.fmtNum(r.totalLenM * 1000, 0) + ' mm' : Geometry.fmtNum(r.totalLenM, 3) + ' m';
                var splitTxt = r.willSplitCol
                    ? (' <span style="color:#b45309;font-weight:700;">[splits col: ' + Geometry.fmtNum(r.attachYM - r.botYM, 3) + 'm + ' + Geometry.fmtNum(r.topYM - r.attachYM, 3) + 'm]</span>')
                    : '';
                return '<div><strong>' + escHtml(r.attachLabel) + '</strong>' + (r.nd.gridLabel ? ' (' + escHtml(r.nd.gridLabel) + ')' : '') + ' · ' + colTxt +
                    ' @ EL <b>' + Geometry.fmtNum(r.attachYM, 3) + ' m</b>' + splitTxt +
                    ' → Offset: <b>' + offDisp + '</b> + Clear: <b>' + clrDisp + '</b> = <b>' + totDisp + ' C/L</b> (' + r.dirLbl + ')</div>';
            });
            pv.innerHTML = lines.join('');
        }

        showModal('Add Cantilever Beam(s) from Column Face', bodyHtml, [
            { label: 'Cancel', cls: 'btn' },
            {
                label: 'Create Cantilever Beam(s)',
                cls: 'btn btn-success',
                onClick: function () {
                    var allRows = computePlan();
                    var badRows = allRows.filter(function (r) { return !r.missing && r.colErr; });
                    var rows = allRows.filter(function (r) { return !r.missing && !r.colErr; });
                    if (rows.length === 0) {
                        showToast(badRows.length > 0 ? badRows[0].colErr : 'Select at least one column or enter a valid support Node ID.', 'warning');
                        return;
                    }
                    if (badRows.length > 0) {
                        showToast(badRows[0].colErr, 'warning');
                        return;
                    }
                    var projVal = Number($('cant-len') ? $('cant-len').value : 0);
                    if (!(projVal > 0)) {
                        showToast('Enter a positive cantilever projection length.', 'warning');
                        return;
                    }
                    var w = Number($('cant-w') ? $('cant-w').value : 0);
                    var d = Number($('cant-d') ? $('cant-d').value : 0);
                    if (!(w > 0) || !(d > 0)) {
                        showToast('Enter positive beam Width and Depth (mm).', 'warning');
                        return;
                    }
                    var kind = ($('cant-kind') && $('cant-kind').value) || 'additional_beam';
                    var prefix = ($('cant-label') && $('cant-label').value.trim()) || 'CANT';
                    var addEdge = Boolean($('cant-edge-beam') && $('cant-edge-beam').checked);

                    if (!Array.isArray(state.project.options.customNodeBeams)) state.project.options.customNodeBeams = [];
                    push3DUndoSnapshot('Add ' + rows.length + ' cantilever beam(s)');

                    // Split any columns that have intermediate cantilever attachment elevations
                    var colSplitMap = Object.create(null);
                    rows.forEach(function (r) {
                        if (r.willSplitCol && r.col && r.col.geomKey) {
                            if (!colSplitMap[r.col.geomKey]) {
                                colSplitMap[r.col.geomKey] = { col: r.col, botNd: r.botNd, topNd: r.topNd, ys: [] };
                            }
                            colSplitMap[r.col.geomKey].ys.push(r.attachYM);
                        }
                    });
                    var splitColCount = 0;
                    Object.keys(colSplitMap).forEach(function (gk) {
                        var cs = colSplitMap[gk];
                        if (splitColumnAtElevations(cs.col, cs.botNd, cs.topNd, cs.ys)) splitColCount++;
                    });

                    var groupId = InputManager.uid('cgrp');
                    var createdTips = [];
                    rows.forEach(function (r, idx) {
                        var lbl = prefix + '-' + (nextIdx + idx);
                        var cbId = InputManager.uid('cb');
                        state.project.options.customNodeBeams.push({
                            id: cbId,
                            label: lbl,
                            kind: kind,
                            widthMm: w,
                            depthMm: d,
                            beta: 0,
                            n1M: r.n1M,
                            n2M: r.n2M,
                            isCantilever: true,
                            cantileverGroupId: groupId,
                            cantileverDir: { ux: r.ux, uz: r.uz },
                            cantileverFaceOffsetM: Geometry.round(r.faceOffsetM, 4),
                            cantileverClearLenM: Geometry.round(r.projM, 4),
                            cantileverRootM: r.n1M
                        });
                        createdTips.push({ cbId: cbId, n2M: r.n2M, ux: r.ux, uz: r.uz, y: r.n2M.y });
                    });

                    // Optional edge / facia beam connecting cantilever tips sorted along perpendicular axis
                    var edgeCount = 0;
                    if (addEdge && createdTips.length >= 2) {
                        var ux0 = createdTips[0].ux, uz0 = createdTips[0].uz;
                        var px = -uz0, pz = ux0;
                        createdTips.sort(function (a, b) {
                            if (Math.abs(a.y - b.y) > 0.05) return a.y - b.y;
                            return (a.n2M.x * px + a.n2M.z * pz) - (b.n2M.x * px + b.n2M.z * pz);
                        });
                        for (var ti = 0; ti < createdTips.length - 1; ti++) {
                            var ta = createdTips[ti], tb = createdTips[ti + 1];
                            if (Math.abs(ta.y - tb.y) > 0.05) continue;
                            var distTip = Math.hypot(tb.n2M.x - ta.n2M.x, tb.n2M.z - ta.n2M.z);
                            if (distTip < 0.05) continue;
                            edgeCount++;
                            state.project.options.customNodeBeams.push({
                                id: InputManager.uid('cb'),
                                label: prefix + '-EDGE-' + edgeCount,
                                kind: kind,
                                widthMm: w,
                                depthMm: d,
                                beta: 0,
                                n1M: { x: ta.n2M.x, y: ta.n2M.y, z: ta.n2M.z },
                                n2M: { x: tb.n2M.x, y: tb.n2M.y, z: tb.n2M.z },
                                isCantileverEdge: true,
                                cantileverGroupId: groupId,
                                cantileverEdgeOf: [ta.cbId, tb.cbId]
                            });
                        }
                    }

                    ensureModelGenerated();
                    renderOverviewStats();
                    renderCustomBeamsList();
                    if (ThreePreview.initialized) {
                        ThreePreview.updateModel(state.project, state.lastResult, true);
                    }
                    showToast(
                        'Created ' + rows.length + ' cantilever beam(s)' +
                        (splitColCount ? ' (split ' + splitColCount + ' col(s))' : '') +
                        (edgeCount ? ' + ' + edgeCount + ' edge beam(s)' : '') +
                        ' (' + w + '×' + d + ' mm). (Ctrl+Z to undo)',
                        'success'
                    );
                }
            }
        ]);

        if ($('cant-col-elev-filter')) {
            $('cant-col-elev-filter').addEventListener('change', function () {
                renderColChecklist();
                refreshPreview();
            });
        }
        if ($('cant-pick-all')) {
            $('cant-pick-all').addEventListener('click', function () {
                getFilteredCols().forEach(function (c) { checkedColIds[c.id] = true; });
                syncNodesInputFromCols();
                renderColChecklist();
                refreshPreview();
            });
        }
        if ($('cant-pick-none')) {
            $('cant-pick-none').addEventListener('click', function () {
                checkedColIds = Object.create(null);
                if ($('cant-nodes')) $('cant-nodes').value = '';
                usingManualNodes = false;
                renderColChecklist();
                refreshPreview();
            });
        }
        ['px', 'nx', 'pz', 'nz'].forEach(function (code) {
            var btn = $('cant-pick-edge-' + code);
            if (!btn) return;
            var dirMap = { px: '+X', nx: '-X', pz: '+Z', nz: '-Z' };
            btn.addEventListener('click', function () { selectOuterEdgeCols(dirMap[code]); });
        });
        if ($('cant-nodes')) {
            $('cant-nodes').addEventListener('input', function () {
                var ids = parseNodeIds();
                var idSet = Object.create(null);
                ids.forEach(function (id) { idSet[id] = true; });
                // Sync checkboxes if user types top node IDs matching columns
                var newChecked = Object.create(null);
                var matchedAll = (ids.length > 0);
                var matchedAny = false;
                allModelCols.forEach(function (c) {
                    if (idSet[c.topId]) { newChecked[c.id] = true; matchedAny = true; }
                });
                ids.forEach(function (id) {
                    if (!allModelCols.some(function (c) { return c.topId === id; })) matchedAll = false;
                });
                if (matchedAll && matchedAny) {
                    checkedColIds = newChecked;
                    usingManualNodes = false;
                } else {
                    checkedColIds = newChecked;
                    usingManualNodes = true;
                }
                renderColChecklist();
                refreshPreview();
            });
        }
        if ($('cant-pos-mode')) {
            $('cant-pos-mode').addEventListener('change', function () {
                var m = $('cant-pos-mode').value;
                if ($('cant-pos-val')) {
                    if (m === 'elevation') $('cant-pos-val').value = defElevU;
                    else if (m === 'below_top' || m === 'above_bottom') $('cant-pos-val').value = defColOffset;
                }
                refreshPreview();
            });
        }
        ['cant-pos-val', 'cant-dir', 'cant-ref', 'cant-len', 'cant-angle'].forEach(function (id) {
            var el = $(id);
            if (!el) return;
            el.addEventListener(el.tagName === 'SELECT' ? 'change' : 'input', refreshPreview);
        });
        renderColChecklist();
        refreshPreview();
    }

    // -------------------------------------------------------------------------
    // 3D Model Preview: Increase / Reduce Length of Cantilever Beam(s)
    // -------------------------------------------------------------------------
    function collectCantileverCandidates(model) {
        if (!model || !model.members) return [];
        var isMM = state.project.lengthUnit === 'MILLIMETER';
        var toM = isMM ? 0.001 : 1.0;
        var cBeams = Array.isArray(state.project.options && state.project.options.customNodeBeams)
            ? state.project.options.customNodeBeams : [];
        var cbById = Object.create(null);
        cBeams.forEach(function (cb) { if (cb && cb.id) cbById[cb.id] = cb; });

        // Count node connectivity across all members (and supports)
        var nodeDeg = Object.create(null);
        var nodeHasCol = Object.create(null);
        model.members.forEach(function (m) {
            if (!m) return;
            nodeDeg[m.n1] = (nodeDeg[m.n1] || 0) + 1;
            nodeDeg[m.n2] = (nodeDeg[m.n2] || 0) + 1;
            if (m.kind === 'column') {
                nodeHasCol[m.n1] = true;
                nodeHasCol[m.n2] = true;
            }
        });
        var supSet = Object.create(null);
        (model.supports || []).forEach(function (sp) { if (sp && sp.nodeId) supSet[sp.nodeId] = true; });

        var list = [];
        model.members.forEach(function (m) {
            if (!m || m.kind === 'column') return;
            var na = model.nodeById[m.n1], nb = model.nodeById[m.n2];
            if (!na || !nb) return;
            var cb = (m.cbId && cbById[m.cbId]) ? cbById[m.cbId] : null;
            var isTagCant = Boolean(cb && cb.isCantilever);
            var n1Free = (nodeDeg[m.n1] === 1 && !supSet[m.n1]);
            var n2Free = (nodeDeg[m.n2] === 1 && !supSet[m.n2]);
            var isFreeEnd = (n1Free !== n2Free); // exactly 1 free unsupported tip
            if (!isTagCant && !isFreeEnd) return;

            var rootNd, tipNd;
            if (isTagCant && cb && cb.cantileverRootM) {
                var d1 = Math.hypot(na.x * toM - cb.cantileverRootM.x, na.y * toM - cb.cantileverRootM.y, na.z * toM - cb.cantileverRootM.z);
                var d2 = Math.hypot(nb.x * toM - cb.cantileverRootM.x, nb.y * toM - cb.cantileverRootM.y, nb.z * toM - cb.cantileverRootM.z);
                if (d1 <= d2) { rootNd = na; tipNd = nb; } else { rootNd = nb; tipNd = na; }
            } else if (n2Free) {
                rootNd = na; tipNd = nb;
            } else if (n1Free) {
                rootNd = nb; tipNd = na;
            } else if (nodeHasCol[m.n1] && !nodeHasCol[m.n2]) {
                rootNd = na; tipNd = nb;
            } else {
                rootNd = nb; tipNd = na;
            }

            var rx = rootNd.x * toM, ry = rootNd.y * toM, rz = rootNd.z * toM;
            var tx = tipNd.x * toM, ty = tipNd.y * toM, tz = tipNd.z * toM;
            var dx = tx - rx, dy = ty - ry, dz = tz - rz;
            var curLenM = Math.sqrt(dx * dx + dy * dy + dz * dz);
            if (curLenM < 1e-4) return;
            var ux = dx / curLenM, uy = dy / curLenM, uz = dz / curLenM;

            // Compute face offset if tagged cantilever, or detect attached column at root
            var faceOffM = (cb && isFinite(Number(cb.cantileverFaceOffsetM)) && Number(cb.cantileverFaceOffsetM) >= 0)
                ? Number(cb.cantileverFaceOffsetM) : 0;

            list.push({
                mem: m,
                id: m.id,
                cbId: cb ? cb.id : null,
                cbRef: cb,
                isTagged: isTagCant,
                label: m.gridInfo || (cb && cb.label) || ('Beam #' + m.id),
                kind: m.kind,
                levelName: m.levelName || '',
                rootNd: rootNd,
                tipNd: tipNd,
                rootM: { x: Geometry.round(rx, 4), y: Geometry.round(ry, 4), z: Geometry.round(rz, 4) },
                tipM: { x: Geometry.round(tx, 4), y: Geometry.round(ty, 4), z: Geometry.round(tz, 4) },
                dir: { ux: ux, uy: uy, uz: uz },
                curLenM: Geometry.round(curLenM, 4),
                faceOffM: Geometry.round(faceOffM, 4),
                curClearM: Geometry.round(Math.max(0, curLenM - faceOffM), 4),
                widthMm: m.widthMm || 0,
                depthMm: m.depthMm || 0,
                beta: m.beta || 0,
                groupId: (cb && cb.cantileverGroupId) || ''
            });
        });
        list.sort(function (a, b) {
            if (a.isTagged !== b.isTagged) return a.isTagged ? -1 : 1;
            return a.id - b.id;
        });
        return list;
    }

    function openResizeCantileverLengthModal(preselectedEntities) {
        ensureModelGenerated();
        var model = state.lastResult && state.lastResult.model;
        if (!model || !model.members || model.members.length === 0) {
            showToast('Generate a model first before resizing cantilever beams.', 'warning');
            return;
        }
        var isMM = state.project.lengthUnit === 'MILLIMETER';
        var toM = isMM ? 0.001 : 1.0;
        var u = isMM ? 'mm' : 'm';
        var dec = isMM ? 0 : 3;

        var candidates = collectCantileverCandidates(model);
        if (candidates.length === 0) {
            showToast('No cantilever or free-end beams found in the current model.', 'info');
            return;
        }

        // Pre-check selected cantilever(s) in 3D, or all tagged cantilevers if none selected
        var preIds = Object.create(null);
        var srcSel = Array.isArray(preselectedEntities) && preselectedEntities.length > 0
            ? preselectedEntities
            : (ThreePreview.initialized && ThreePreview.getSelectedMembers ? ThreePreview.getSelectedMembers() : []);
        srcSel.forEach(function (e) { if (e && e.id) preIds[e.id] = true; });

        var checkedMap = Object.create(null);
        var matchedSel = 0;
        candidates.forEach(function (c) {
            if (preIds[c.id]) { checkedMap[c.id] = true; matchedSel++; }
        });
        if (matchedSel === 0) {
            var anyTag = candidates.some(function (c) { return c.isTagged; });
            candidates.forEach(function (c) {
                if (anyTag ? c.isTagged : true) checkedMap[c.id] = true;
            });
        }

        var firstChecked = candidates.find(function (c) { return checkedMap[c.id]; }) || candidates[0];
        var defDeltaU = isMM ? 500 : 0.5;
        var defSetLenU = isMM ? Math.round(firstChecked.curClearM * 1000) : Geometry.round(firstChecked.curClearM, 3);
        var defSetCLU = isMM ? Math.round(firstChecked.curLenM * 1000) : Geometry.round(firstChecked.curLenM, 3);
        var nudgeSmall = isMM ? 100 : 0.1;
        var nudgeBig = isMM ? 500 : 0.5;

        var bodyHtml =
            '<div style="display:flex;flex-direction:column;gap:9px;font-size:12px;">' +
                '<div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;padding:7px 10px;color:#334155;font-size:11.5px;line-height:1.4;">' +
                    'Select cantilever / free-end beam(s) below to <strong>increase or reduce</strong> their length. Positive Δ increases length; negative Δ reduces length. Connected tip edge / facia beams move automatically.' +
                '</div>' +
                '<div style="background:#f8fafc;border:1px solid #cbd5e1;border-radius:6px;padding:8px 10px;display:flex;flex-direction:column;gap:6px;">' +
                    '<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;">' +
                        '<strong style="color:#1e3a8a;">Cantilever / Free-End Beams (<span id="rcant-sel-cnt">0</span> selected)</strong>' +
                        '<div style="display:flex;gap:4px;">' +
                            '<button type="button" class="btn btn-sm" id="rcant-pick-all" style="padding:2px 6px;font-size:11px;">All</button>' +
                            '<button type="button" class="btn btn-sm" id="rcant-pick-tagged" style="padding:2px 6px;font-size:11px;">Cantilevers Only</button>' +
                            '<button type="button" class="btn btn-sm" id="rcant-pick-none" style="padding:2px 6px;font-size:11px;">None</button>' +
                        '</div>' +
                    '</div>' +
                    '<div id="rcant-list" style="max-height:135px;overflow-y:auto;background:#fff;border:1px solid #e2e8f0;border-radius:5px;padding:4px 6px;display:flex;flex-direction:column;gap:2px;"></div>' +
                '</div>' +
                '<div style="display:grid;grid-template-columns:1.2fr 1fr;gap:8px;align-items:end;">' +
                    '<div class="field" style="margin:0;"><label>Length Edit Mode</label>' +
                        '<select id="rcant-mode" style="width:100%;font-size:12px;">' +
                            '<option value="delta" selected>Increase / Reduce by Δ (+ / −)</option>' +
                            '<option value="clear">Set Clear Length (from Col Face)</option>' +
                            '<option value="centerline">Set Centerline Length (C/L)</option>' +
                        '</select></div>' +
                    '<div class="field" style="margin:0;"><label id="rcant-val-lbl">Length Change Δ (' + u + ')</label>' +
                        '<input type="number" id="rcant-val" step="' + (isMM ? '50' : '0.1') + '" value="' + defDeltaU + '" style="width:100%;font-size:12px;"></div>' +
                '</div>' +
                '<div id="rcant-nudge-row" style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">' +
                    '<span style="font-size:11px;color:#475569;font-weight:600;">Quick Δ:</span>' +
                    '<button type="button" class="btn btn-sm" data-rcant-delta="-' + nudgeBig + '" style="padding:2px 8px;font-size:11px;">−' + nudgeBig + ' ' + u + '</button>' +
                    '<button type="button" class="btn btn-sm" data-rcant-delta="-' + nudgeSmall + '" style="padding:2px 8px;font-size:11px;">−' + nudgeSmall + ' ' + u + '</button>' +
                    '<button type="button" class="btn btn-sm" data-rcant-delta="' + nudgeSmall + '" style="padding:2px 8px;font-size:11px;">+' + nudgeSmall + ' ' + u + '</button>' +
                    '<button type="button" class="btn btn-sm" data-rcant-delta="' + nudgeBig + '" style="padding:2px 8px;font-size:11px;">+' + nudgeBig + ' ' + u + '</button>' +
                '</div>' +
                '<label class="checkbox-row" style="font-size:11.5px;"><input type="checkbox" id="rcant-move-edge" checked><span>Auto-move connected tip edge / facia beam(s) to new cantilever tips</span></label>' +
                '<div id="rcant-preview" style="font-size:11.5px;background:#eff6ff;border:1px solid #bfdbfe;border-radius:6px;padding:8px 10px;max-height:135px;overflow-y:auto;color:#1e3a8a;line-height:1.45;"></div>' +
            '</div>';

        function fmtLenU(lenM) {
            return isMM ? (Geometry.fmtNum(lenM * 1000, 0) + ' mm') : (Geometry.fmtNum(lenM, 3) + ' m');
        }

        function computeResizePlan() {
            var mode = $('rcant-mode') ? $('rcant-mode').value : 'delta';
            var valU = Number($('rcant-val') ? $('rcant-val').value : 0);
            var valM = valU * toM;
            var rows = [];
            candidates.forEach(function (c) {
                if (!checkedMap[c.id]) return;
                var newLenM;
                if (mode === 'delta') newLenM = c.curLenM + valM;
                else if (mode === 'clear') newLenM = c.faceOffM + valM;
                else newLenM = valM;
                var newClearM = newLenM - c.faceOffM;
                var err = null;
                if (!isFinite(valM)) err = 'Enter a valid number.';
                else if (newLenM <= 0.05) err = 'New centerline length (' + fmtLenU(newLenM) + ') must be > ' + (isMM ? '50 mm' : '0.050 m') + '.';
                else if (c.faceOffM > 0 && newClearM < -1e-4) err = 'New length is inside column face (offset ' + fmtLenU(c.faceOffM) + ').';
                var newTipM = {
                    x: Geometry.round(c.rootM.x + c.dir.ux * newLenM, 4),
                    y: Geometry.round(c.rootM.y + c.dir.uy * newLenM, 4),
                    z: Geometry.round(c.rootM.z + c.dir.uz * newLenM, 4)
                };
                rows.push({
                    cand: c,
                    newLenM: Geometry.round(newLenM, 4),
                    newClearM: Geometry.round(Math.max(0, newClearM), 4),
                    deltaM: Geometry.round(newLenM - c.curLenM, 4),
                    newTipM: newTipM,
                    err: err
                });
            });
            return rows;
        }

        function renderCandList() {
            var box = $('rcant-list');
            if (!box) return;
            box.innerHTML = candidates.map(function (c) {
                var chk = checkedMap[c.id] ? ' checked' : '';
                var badge = c.isTagged
                    ? '<span style="background:#dcfce7;color:#166534;padding:0 5px;border-radius:3px;font-size:10px;font-weight:700;">CANT</span>'
                    : '<span style="background:#f1f5f9;color:#475569;padding:0 5px;border-radius:3px;font-size:10px;">Free-end</span>';
                var offInfo = c.faceOffM > 0 ? (' · Clear ' + fmtLenU(c.curClearM)) : '';
                return '<label style="display:flex;align-items:center;gap:6px;font-size:11.5px;cursor:pointer;padding:2px 4px;border-radius:3px;">' +
                    '<input type="checkbox" class="rcant-chk" data-mid="' + c.id + '"' + chk + ' style="margin:0;">' +
                    badge +
                    '<span><strong>#' + c.id + ' ' + escHtml(c.label) + '</strong> · C/L ' + fmtLenU(c.curLenM) + offInfo +
                        ' <span style="color:#64748b;">(' + (c.widthMm || '?') + '×' + (c.depthMm || '?') + ' mm, N' + c.rootNd.id + '→N' + c.tipNd.id + ')</span></span>' +
                '</label>';
            }).join('');
            box.querySelectorAll('.rcant-chk').forEach(function (el) {
                el.addEventListener('change', function () {
                    var mid = parseInt(el.getAttribute('data-mid'), 10);
                    if (el.checked) checkedMap[mid] = true;
                    else delete checkedMap[mid];
                    refreshPreview();
                });
            });
        }

        function refreshPreview() {
            var mode = $('rcant-mode') ? $('rcant-mode').value : 'delta';
            if ($('rcant-val-lbl')) {
                if (mode === 'delta') $('rcant-val-lbl').textContent = 'Length Change Δ (' + u + ')';
                else if (mode === 'clear') $('rcant-val-lbl').textContent = 'New Clear Length from Face (' + u + ')';
                else $('rcant-val-lbl').textContent = 'New Centerline Length C/L (' + u + ')';
            }
            if ($('rcant-nudge-row')) $('rcant-nudge-row').style.display = (mode === 'delta') ? 'flex' : 'none';

            var rows = computeResizePlan();
            if ($('rcant-sel-cnt')) $('rcant-sel-cnt').textContent = rows.length;
            var pv = $('rcant-preview');
            if (!pv) return;
            if (rows.length === 0) {
                pv.innerHTML = 'Check one or more cantilever / free-end beam(s) above.';
                return;
            }
            pv.innerHTML = rows.map(function (r) {
                var c = r.cand;
                if (r.err) {
                    return '<div style="color:#991b1b;"><strong>#' + c.id + ' ' + escHtml(c.label) + '</strong>: ' + escHtml(r.err) + '</div>';
                }
                var dSign = r.deltaM >= 0 ? '+' : '';
                var dCol = r.deltaM > 0 ? '#166534' : (r.deltaM < 0 ? '#b45309' : '#475569');
                var clrTxt = c.faceOffM > 0 ? (' (Clear ' + fmtLenU(c.curClearM) + ' → <b>' + fmtLenU(r.newClearM) + '</b>)') : '';
                return '<div><strong>#' + c.id + ' ' + escHtml(c.label) + '</strong>: C/L ' + fmtLenU(c.curLenM) + ' → <b>' + fmtLenU(r.newLenM) + '</b>' + clrTxt +
                    ' <span style="color:' + dCol + ';font-weight:700;">[' + dSign + fmtLenU(r.deltaM) + ']</span></div>';
            }).join('');
        }

        showModal('Increase / Reduce Cantilever Beam Length', bodyHtml, [
            { label: 'Cancel', cls: 'btn' },
            {
                label: 'Apply New Length',
                cls: 'btn btn-primary',
                onClick: function () {
                    var rows = computeResizePlan();
                    if (rows.length === 0) {
                        showToast('Select at least one cantilever beam to resize.', 'warning');
                        return;
                    }
                    var bad = rows.find(function (r) { return Boolean(r.err); });
                    if (bad) {
                        showToast(bad.err, 'warning');
                        return;
                    }
                    var moveEdge = Boolean($('rcant-move-edge') && $('rcant-move-edge').checked);
                    if (!Array.isArray(state.project.options.customNodeBeams)) state.project.options.customNodeBeams = [];
                    if (!Array.isArray(state.project.options.excludedMemberItems)) state.project.options.excludedMemberItems = [];
                    var cBeams = state.project.options.customNodeBeams;

                    push3DUndoSnapshot('Resize ' + rows.length + ' cantilever beam(s)');

                    var tipMoves = []; // { cbId, oldTipM, newTipM }
                    rows.forEach(function (r) {
                        var c = r.cand;
                        var oldTipM = { x: c.tipM.x, y: c.tipM.y, z: c.tipM.z };
                        if (c.cbRef) {
                            var d1 = Math.hypot(c.cbRef.n1M.x - c.rootM.x, c.cbRef.n1M.y - c.rootM.y, c.cbRef.n1M.z - c.rootM.z);
                            var d2 = Math.hypot(c.cbRef.n2M.x - c.rootM.x, c.cbRef.n2M.y - c.rootM.y, c.cbRef.n2M.z - c.rootM.z);
                            if (d1 <= d2) c.cbRef.n2M = { x: r.newTipM.x, y: r.newTipM.y, z: r.newTipM.z };
                            else c.cbRef.n1M = { x: r.newTipM.x, y: r.newTipM.y, z: r.newTipM.z };
                            if (c.cbRef.isCantilever) {
                                c.cbRef.cantileverClearLenM = r.newClearM;
                            }
                            tipMoves.push({ cbId: c.cbRef.id, oldTipM: oldTipM, newTipM: r.newTipM });
                        } else {
                            // Non-custom free-end beam: exclude original & replace with customNodeBeams preserving ID
                            if (c.mem.geomKey && !state.project.options.excludedMemberItems.some(function (ex) { return ex && ex.key === c.mem.geomKey; })) {
                                state.project.options.excludedMemberItems.push({
                                    key: c.mem.geomKey,
                                    label: 'beam ' + c.label + ' (resized cantilever)'
                                });
                            }
                            var newCbId = InputManager.uid('cb');
                            cBeams.push({
                                id: newCbId,
                                label: c.label,
                                kind: c.kind || 'additional_beam',
                                widthMm: c.widthMm,
                                depthMm: c.depthMm,
                                beta: c.beta,
                                preferredId: c.mem.id,
                                n1M: { x: c.rootM.x, y: c.rootM.y, z: c.rootM.z },
                                n2M: { x: r.newTipM.x, y: r.newTipM.y, z: r.newTipM.z },
                                isCantilever: true,
                                cantileverDir: { ux: c.dir.ux, uz: c.dir.uz },
                                cantileverFaceOffsetM: c.faceOffM,
                                cantileverClearLenM: r.newClearM,
                                cantileverRootM: { x: c.rootM.x, y: c.rootM.y, z: c.rootM.z }
                            });
                            tipMoves.push({ cbId: newCbId, oldTipM: oldTipM, newTipM: r.newTipM });
                        }
                    });

                    var movedEdgeCnt = 0;
                    if (moveEdge && tipMoves.length > 0) {
                        var movedCbIds = Object.create(null);
                        rows.forEach(function (r) { if (r.cand.cbId) movedCbIds[r.cand.cbId] = true; });
                        var edgeTol = 0.005;
                        cBeams.forEach(function (cb) {
                            if (!cb || cb.kind === 'column' || movedCbIds[cb.id]) return;
                            var changed = false;
                            tipMoves.forEach(function (tm) {
                                var d1 = Math.hypot(cb.n1M.x - tm.oldTipM.x, cb.n1M.y - tm.oldTipM.y, cb.n1M.z - tm.oldTipM.z);
                                var d2 = Math.hypot(cb.n2M.x - tm.oldTipM.x, cb.n2M.y - tm.oldTipM.y, cb.n2M.z - tm.oldTipM.z);
                                if (d1 <= edgeTol) {
                                    cb.n1M = { x: tm.newTipM.x, y: tm.newTipM.y, z: tm.newTipM.z };
                                    changed = true;
                                } else if (d2 <= edgeTol) {
                                    cb.n2M = { x: tm.newTipM.x, y: tm.newTipM.y, z: tm.newTipM.z };
                                    changed = true;
                                }
                            });
                            if (changed) movedEdgeCnt++;
                        });
                    }

                    ensureModelGenerated();
                    renderOverviewStats();
                    renderCustomBeamsList();
                    if (ThreePreview.initialized) {
                        ThreePreview.updateModel(state.project, state.lastResult, true);
                    }
                    showToast(
                        'Resized ' + rows.length + ' cantilever beam(s)' +
                        (movedEdgeCnt ? ' (updated ' + movedEdgeCnt + ' edge beam(s))' : '') +
                        '. (Ctrl+Z to undo)',
                        'success'
                    );
                }
            }
        ]);

        if ($('rcant-mode')) {
            $('rcant-mode').addEventListener('change', function () {
                var m = $('rcant-mode').value;
                if ($('rcant-val')) {
                    if (m === 'delta') $('rcant-val').value = defDeltaU;
                    else if (m === 'clear') $('rcant-val').value = defSetLenU;
                    else $('rcant-val').value = defSetCLU;
                }
                refreshPreview();
            });
        }
        if ($('rcant-val')) $('rcant-val').addEventListener('input', refreshPreview);
        document.querySelectorAll('[data-rcant-delta]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                if ($('rcant-val')) $('rcant-val').value = btn.getAttribute('data-rcant-delta');
                refreshPreview();
            });
        });
        if ($('rcant-pick-all')) {
            $('rcant-pick-all').addEventListener('click', function () {
                candidates.forEach(function (c) { checkedMap[c.id] = true; });
                renderCandList();
                refreshPreview();
            });
        }
        if ($('rcant-pick-tagged')) {
            $('rcant-pick-tagged').addEventListener('click', function () {
                checkedMap = Object.create(null);
                candidates.forEach(function (c) { if (c.isTagged) checkedMap[c.id] = true; });
                renderCandList();
                refreshPreview();
            });
        }
        if ($('rcant-pick-none')) {
            $('rcant-pick-none').addEventListener('click', function () {
                checkedMap = Object.create(null);
                renderCandList();
                refreshPreview();
            });
        }
        renderCandList();
        refreshPreview();
    }

    // Helper: true when collinear span (p1M->p2M) covers segment (s1M->s2M)
    function isSpanCoveringSegment(p1M, p2M, s1M, s2M) {
        if (!p1M || !p2M || !s1M || !s2M) return false;
        var dx = p2M.x - p1M.x, dy = p2M.y - p1M.y, dz = p2M.z - p1M.z;
        var len2 = dx * dx + dy * dy + dz * dz;
        if (len2 < 1e-8) return false;
        function checkPt(pt) {
            var t = ((pt.x - p1M.x) * dx + (pt.y - p1M.y) * dy + (pt.z - p1M.z) * dz) / len2;
            if (t < -0.002 || t > 1.002) return false;
            var px = p1M.x + dx * t, py = p1M.y + dy * t, pz = p1M.z + dz * t;
            return Math.hypot(pt.x - px, pt.y - py, pt.z - pz) <= 0.015;
        }
        return checkPt(s1M) && checkPt(s2M);
    }

    // -------------------------------------------------------------------------
    // 3D Model Preview: Orthogonal Snap From Picked Node 1 to Any Target Beam
    // -------------------------------------------------------------------------
    function handlePickBeamOrthoSnap(node1Ent, snap) {
        if (!node1Ent || !snap || !snap.beamMem || !snap.snapM) return;
        ensureModelGenerated();
        var model = state.lastResult && state.lastResult.model;
        if (!model || !model.nodeById) return;
        var isMM = state.project.lengthUnit === 'MILLIMETER';
        var toM = isMM ? 0.001 : 1.0;
        var u = isMM ? 'mm' : 'm';
        var mem = snap.beamMem;
        var n1 = model.nodeById[node1Ent.id];
        var a = model.nodeById[mem.n1], b = model.nodeById[mem.n2];
        if (!n1 || !a || !b) return;

        var n1M = { x: Geometry.round(n1.x * toM, 4), y: Geometry.round(n1.y * toM, 4), z: Geometry.round(n1.z * toM, 4) };
        var sM = { x: Geometry.round(snap.snapM.x, 4), y: Geometry.round(snap.snapM.y, 4), z: Geometry.round(snap.snapM.z, 4) };
        var aM = { x: Geometry.round(a.x * toM, 4), y: Geometry.round(a.y * toM, 4), z: Geometry.round(a.z * toM, 4) };
        var bM = { x: Geometry.round(b.x * toM, 4), y: Geometry.round(b.y * toM, 4), z: Geometry.round(b.z * toM, 4) };

        var defW = Number(mem.widthMm || (state.project.beams && state.project.beams.floor && state.project.beams.floor.secW) || 250);
        var defD = Number(mem.depthMm || (state.project.beams && state.project.beams.floor && state.project.beams.floor.secD) || 500);
        var nextIdx = ((state.project.options && state.project.options.customNodeBeams) || []).length + 1;

        var bodyHtml =
            '<div style="display:flex;flex-direction:column;gap:10px;font-size:12px;">' +
                '<div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:6px;padding:8px 10px;color:#166534;line-height:1.45;">' +
                    '<strong>Orthogonal Snap Detected</strong> from <b>Node #' + n1.id + '</b>' + (n1.gridLabel ? ' (' + escHtml(n1.gridLabel) + ')' : '') +
                    ' perpendicular to <b>Beam #' + mem.id + '</b>' + (mem.gridInfo ? ' (' + escHtml(mem.gridInfo) + ')' : '') + '.<br>' +
                    'Snap Point: <b>(' + sM.x.toFixed(3) + ', ' + sM.y.toFixed(3) + ', ' + sM.z.toFixed(3) + ') m</b> · Length: <b>' + (isMM ? (snap.lenM * 1000).toFixed(0) + ' mm' : snap.lenM.toFixed(3) + ' m') + '</b>' +
                    (snap.sameElev ? '' : '<div style="color:#92400e;margin-top:3px;">Note: Target beam is at a different elevation (inclined beam will be created).</div>') +
                '</div>' +
                '<div style="font-size:11.5px;color:#475569;">Target Beam #' + mem.id + ' will be automatically <strong>split at the snap point</strong> to create a properly connected T-junction node for STAAD.Pro.</div>' +
                '<div style="display:grid;grid-template-columns:1fr 1fr 1fr 1fr;gap:8px;">' +
                    '<div class="field"><label>Width W (mm)</label><input type="number" id="ob-w" min="50" step="10" value="' + defW + '" style="width:100%;font-size:12px;"></div>' +
                    '<div class="field"><label>Depth D (mm)</label><input type="number" id="ob-d" min="50" step="10" value="' + defD + '" style="width:100%;font-size:12px;"></div>' +
                    '<div class="field"><label>Beam Kind</label><select id="ob-kind" style="width:100%;font-size:12px;">' +
                        '<option value="secondary_beam" selected>Secondary Beam</option>' +
                        '<option value="main_beam">Main Beam</option>' +
                        '<option value="additional_beam">Additional Beam</option>' +
                    '</select></div>' +
                    '<div class="field"><label>Label</label><input type="text" id="ob-label" value="B-ORTHO-' + nextIdx + '" style="width:100%;font-size:12px;"></div>' +
                '</div>' +
            '</div>';

        showModal('Create Orthogonal Beam to Target Beam', bodyHtml, [
            { label: 'Cancel', cls: 'btn' },
            {
                label: 'Split Target & Add Beam',
                cls: 'btn btn-success',
                onClick: function () {
                    var w = Number($('ob-w') ? $('ob-w').value : 0);
                    var d = Number($('ob-d') ? $('ob-d').value : 0);
                    if (!(w > 0) || !(d > 0)) {
                        showToast('Enter positive beam Width and Depth (mm).', 'warning');
                        return;
                    }
                    var kind = ($('ob-kind') && $('ob-kind').value) || 'secondary_beam';
                    var label = ($('ob-label') && $('ob-label').value.trim()) || ('B-ORTHO-' + nextIdx);

                    if (!Array.isArray(state.project.options.customNodeBeams)) state.project.options.customNodeBeams = [];
                    if (!Array.isArray(state.project.options.excludedMemberItems)) state.project.options.excludedMemberItems = [];
                    var cBeams = state.project.options.customNodeBeams;

                    push3DUndoSnapshot('Add orthogonal beam "' + label + '" & split #' + mem.id);

                    // 1. Check if an existing model node already lies at sM (within 10 mm)
                    var existingNode = model.nodes.find(function (nd) {
                        return Math.hypot(nd.x * toM - sM.x, nd.y * toM - sM.y, nd.z * toM - sM.z) <= 0.01;
                    });

                    // 2. Split target beam cleanly at sM if no existing node sits there
                    if (!existingNode) {
                        var mrgItems = Array.isArray(state.project.options.mergedBeamItems) ? state.project.options.mergedBeamItems : [];
                        var removedFromCustom = false;
                        var removedFromMerged = false;
                        for (var ci = cBeams.length - 1; ci >= 0; ci--) {
                            var cb = cBeams[ci];
                            if (!cb || !cb.n1M || !cb.n2M) continue;
                            var ck = MemberGenerator.memberGeomKey(
                                { x: cb.n1M.x / toM, y: cb.n1M.y / toM, z: cb.n1M.z / toM },
                                { x: cb.n2M.x / toM, y: cb.n2M.y / toM, z: cb.n2M.z / toM },
                                state.project.lengthUnit
                            );
                            if (ck === mem.geomKey) { cBeams.splice(ci, 1); removedFromCustom = true; }
                        }
                        for (var mi = mrgItems.length - 1; mi >= 0; mi--) {
                            var mg = mrgItems[mi];
                            if (!mg || !mg.n1M || !mg.n2M) continue;
                            var mk = MemberGenerator.memberGeomKey(
                                { x: mg.n1M.x / toM, y: mg.n1M.y / toM, z: mg.n1M.z / toM },
                                { x: mg.n2M.x / toM, y: mg.n2M.y / toM, z: mg.n2M.z / toM },
                                state.project.lengthUnit
                            );
                            if (mk === mem.geomKey || isSpanCoveringSegment(mg.n1M, mg.n2M, aM, bM)) {
                                mrgItems.splice(mi, 1);
                                removedFromMerged = true;
                            }
                        }
                        if (!removedFromCustom && !removedFromMerged && !state.project.options.excludedMemberItems.some(function (ex) { return ex && ex.key === mem.geomKey; })) {
                            state.project.options.excludedMemberItems.push({
                                key: mem.geomKey,
                                reason: 'ortho_split',
                                label: (mem.kind || 'beam') + ' ' + (mem.gridInfo || '') + ' (ortho split)'
                            });
                        }
                        [[aM, sM, 'S1'], [sM, bM, 'S2']].forEach(function (seg) {
                            var segLenM = Math.hypot(seg[1].x - seg[0].x, seg[1].y - seg[0].y, seg[1].z - seg[0].z);
                            if (segLenM < 0.01) return;
                            var sKey = MemberGenerator.memberGeomKey(
                                { x: seg[0].x / toM, y: seg[0].y / toM, z: seg[0].z / toM },
                                { x: seg[1].x / toM, y: seg[1].y / toM, z: seg[1].z / toM },
                                state.project.lengthUnit
                            );
                            state.project.options.excludedMemberItems = state.project.options.excludedMemberItems.filter(function (ex) { return !ex || ex.key !== sKey; });
                            cBeams.push({
                                id: InputManager.uid('spb'),
                                label: (mem.gridInfo || 'Beam') + ' [' + seg[2] + ']',
                                kind: mem.kind || 'main_beam',
                                levelId: mem.levelId || 'custom_2node',
                                levelName: mem.levelName || '',
                                widthMm: Number(mem.widthMm) || 0,
                                depthMm: Number(mem.depthMm) || 0,
                                beta: Number(mem.beta) || 0,
                                n1M: seg[0],
                                n2M: seg[1]
                            });
                        });
                    }

                    // 3. Add the orthogonal connecting beam (un-exclude its geomKey if a beam was previously deleted there!)
                    var endM = existingNode
                        ? { x: Geometry.round(existingNode.x * toM, 4), y: Geometry.round(existingNode.y * toM, 4), z: Geometry.round(existingNode.z * toM, 4) }
                        : sM;
                    var cbKey = MemberGenerator.memberGeomKey(
                        { x: n1M.x / toM, y: n1M.y / toM, z: n1M.z / toM },
                        { x: endM.x / toM, y: endM.y / toM, z: endM.z / toM },
                        state.project.lengthUnit
                    );
                    state.project.options.excludedMemberItems = state.project.options.excludedMemberItems.filter(function (ex) {
                        return !ex || ex.key !== cbKey;
                    });
                    cBeams.push({
                        id: InputManager.uid('cb'),
                        label: label,
                        kind: kind,
                        widthMm: w,
                        depthMm: d,
                        beta: 0,
                        n1M: n1M,
                        n2M: endM
                    });

                    ensureModelGenerated();
                    renderOverviewStats();
                    renderRemovedMembersList();
                    renderCustomBeamsList();
                    if (ThreePreview.initialized) {
                        ThreePreview.clearBeamNodes();
                        ThreePreview.updateModel(state.project, state.lastResult, true);
                    }
                    showToast('Added orthogonal beam "' + label + '" (' + w + '×' + d + ' mm)' + (existingNode ? (' to Node #' + existingNode.id) : (' & split Beam #' + mem.id)) + '. (Ctrl+Z to undo)', 'success');
                }
            }
        ]);
    }

    function renderCustomPlatesList() {
        var list = (state.project.options && state.project.options.customPlates) || [];
        var cntEl = $('custom-plates-count');
        var listEl = $('custom-plates-list');
        var clearBtn = $('btn-3d-clear-custom-plates');
        if (cntEl) cntEl.textContent = list.length;
        if (clearBtn) clearBtn.disabled = (list.length === 0);
        if (!listEl) return;
        if (list.length === 0) {
            listEl.innerHTML = 'None added.';
            return;
        }
        listEl.innerHTML = list.map(function (cp, idx) {
            return '<div class="removed-mem-item">' +
                '<span>' + escHtml(cp.label || ('Custom Slab ' + (idx + 1))) + ' (' + (cp.thicknessMm || 0) + ' mm)</span>' +
                '<button class="btn btn-sm btn-danger" style="padding:1px 6px;font-size:11px;" data-del-custom-plate="' + idx + '" title="Delete custom slab">✕</button>' +
                '</div>';
        }).join('');
        listEl.querySelectorAll('[data-del-custom-plate]').forEach(function (btn) {
            btn.onclick = function () {
                var i = parseInt(btn.getAttribute('data-del-custom-plate'), 10);
                var target = state.project.options.customPlates[i];
                push3DUndoSnapshot('Delete custom slab "' + (target ? target.label : 'slab') + '"');
                state.project.options.customPlates.splice(i, 1);
                ensureModelGenerated();
                renderCustomPlatesList();
                renderEntityInspector(null);
                if (ThreePreview.initialized) ThreePreview.updateModel(state.project, state.lastResult, true);
                showToast('Deleted custom slab. (Ctrl+Z to undo)', 'info');
            };
        });
    }

    var _autoOpenedFor4Nodes = false;
    function updatePickedNodesUI(picked) {
        var list = Array.isArray(picked) ? picked : [];
        var sumEl = $('picked-nodes-summary');
        var clrBtn = $('btn-clear-picked-nodes');
        if (clrBtn) clrBtn.disabled = (list.length === 0);
        if (sumEl) {
            if (list.length === 0) {
                sumEl.innerHTML = 'Use <strong>Pick 4 Nodes</strong> or enter Node IDs manually.';
                _autoOpenedFor4Nodes = false;
            } else {
                var ids = list.map(function (n) { return '#' + n.id; }).join(', ');
                sumEl.innerHTML = 'Picked <strong>' + list.length + '/4</strong>: <code>' + escHtml(ids) + '</code>';
                if (list.length < 4) _autoOpenedFor4Nodes = false;
            }
        }
        if (list.length === 4 && !_autoOpenedFor4Nodes) {
            _autoOpenedFor4Nodes = true;
            openAddSlab4NodesModal(list);
        }
    }

    function openAddSlab4NodesModal(prefillNodes) {
        var model = state.lastResult && state.lastResult.model;
        if (!model || !model.nodeById) {
            showToast('Generate the model first.', 'warning');
            return;
        }
        var pre = Array.isArray(prefillNodes) ? prefillNodes : (ThreePreview.initialized ? ThreePreview.getPickedNodes() : []);
        var ids = [0, 1, 2, 3].map(function (i) { return pre[i] ? String(pre[i].id) : ''; });
        var defThk = Number(state.project.slabs.floorThickness) || Number(state.project.slabs.roofThickness) || 150;
        var nextIdx = ((state.project.options && state.project.options.customPlates) || []).length + 1;
        var u = Geometry.unitShort(state.project.lengthUnit);
        var isMM = (state.project.lengthUnit === 'MILLIMETER');
        var toM = isMM ? 0.001 : 1.0;

        showModal(
            'Add Slab Between 4 Nodes',
            '<p style="margin:0 0 10px;font-size:12px;">Enter 4 distinct Node IDs (or click them in 3D using <strong>Pick 4 Nodes</strong>). Nodes are automatically ordered CCW around the slab normal (+Y upward for horizontal slabs).</p>' +
            '<div class="rz-group-box mb-2">' +
                '<div class="rz-group-header"><span>4 Corner Nodes (Node IDs)</span></div>' +
                '<div class="rz-fields-row">' +
                    '<div class="field"><label>Node 1</label><input type="number" id="cs-n1" value="' + escHtml(ids[0]) + '" placeholder="ID"></div>' +
                    '<div class="field"><label>Node 2</label><input type="number" id="cs-n2" value="' + escHtml(ids[1]) + '" placeholder="ID"></div>' +
                    '<div class="field"><label>Node 3</label><input type="number" id="cs-n3" value="' + escHtml(ids[2]) + '" placeholder="ID"></div>' +
                    '<div class="field"><label>Node 4</label><input type="number" id="cs-n4" value="' + escHtml(ids[3]) + '" placeholder="ID"></div>' +
                '</div>' +
                '<div id="cs-nodes-preview" style="font-size:11px;color:var(--text-muted);margin-top:5px;"></div>' +
            '</div>' +
            '<div class="rz-group-box">' +
                '<div class="rz-group-header"><span>Slab Properties</span></div>' +
                '<div class="rz-fields-row">' +
                    '<div class="field" style="flex:1.2;"><label>Label</label><input type="text" id="cs-label" value="Custom Slab ' + nextIdx + '"></div>' +
                    '<div class="field"><label>Thickness (mm)</label><input type="number" id="cs-thk" min="1" value="' + defThk + '"></div>' +
                    '<div class="field"><label>Mode</label><select id="cs-mode"><option value="panel">Single Panel</option><option value="mesh">Mesh (subdivided)</option></select></div>' +
                    '<div class="field"><label>Mesh Size (' + u + ')</label><input type="number" id="cs-mesh" step="0.1" value="' + (isMM ? '1500' : '1.5') + '"></div>' +
                '</div>' +
            '</div>',
            [
                { label: 'Cancel', cls: 'btn' },
                {
                    label: 'Add Slab to 3D & STAAD',
                    cls: 'btn btn-primary',
                    onClick: function () {
                        var nIds = ['cs-n1', 'cs-n2', 'cs-n3', 'cs-n4'].map(function (id) { return parseInt($(id).value, 10); });
                        if (nIds.some(function (id) { return isNaN(id); }) || new Set(nIds).size !== 4) {
                            showToast('Enter 4 distinct valid Node IDs.', 'warning');
                            return;
                        }
                        var nodes = nIds.map(function (id) { return model.nodeById[id]; });
                        if (nodes.some(function (n) { return !n; })) {
                            showToast('One or more entered Node IDs do not exist in the current model.', 'warning');
                            return;
                        }
                        var thk = Number($('cs-thk').value);
                        if (!(thk > 0)) { showToast('Enter a positive slab thickness (mm).', 'warning'); return; }
                        var ordered = PlateGenerator.orderQuadCCW(nodes);
                        if (!ordered) {
                            showToast('Selected 4 nodes are collinear or degenerate — cannot form a slab.', 'warning');
                            return;
                        }
                        var label = ($('cs-label').value || ('Custom Slab ' + nextIdx)).trim();
                        var meshMode = $('cs-mode').value;
                        var meshSizeU = Number($('cs-mesh').value);

                        if (!Array.isArray(state.project.options.customPlates)) state.project.options.customPlates = [];
                        push3DUndoSnapshot('Add custom slab "' + label + '"');
                        state.project.options.customPlates.push({
                            id: InputManager.uid('cp'),
                            label: label,
                            thicknessMm: thk,
                            meshMode: meshMode,
                            meshSizeM: (isFinite(meshSizeU) && meshSizeU > 0) ? Geometry.round(meshSizeU * toM, 4) : 1.5,
                            nodesM: ordered.map(function (n) {
                                return {
                                    x: Geometry.round(n.x * toM, 4),
                                    y: Geometry.round(n.y * toM, 4),
                                    z: Geometry.round(n.z * toM, 4)
                                };
                            })
                        });

                        ensureModelGenerated();
                        renderOverviewStats();
                        renderCustomPlatesList();
                        if (ThreePreview.initialized) {
                            ThreePreview.clearPickedNodes();
                            ThreePreview.updateModel(state.project, state.lastResult, true);
                        }
                        showToast('Added slab "' + label + '" (' + thk + ' mm) between nodes ' + nIds.join(', ') + '. (Ctrl+Z to undo)', 'success');
                    }
                }
            ]
        );

        function refreshPreview() {
            var pEl = $('cs-nodes-preview');
            if (!pEl) return;
            var parts = ['cs-n1', 'cs-n2', 'cs-n3', 'cs-n4'].map(function (id, i) {
                var nid = parseInt($(id).value, 10);
                var n = (!isNaN(nid) && model.nodeById[nid]) ? model.nodeById[nid] : null;
                return n ? ('N' + nid + ' (' + n.x + ',' + n.y + ',' + n.z + ')') : ('N' + (i + 1) + ': missing');
            });
            pEl.textContent = parts.join('  ·  ');
        }
        ['cs-n1', 'cs-n2', 'cs-n3', 'cs-n4'].forEach(function (id) {
            if ($(id)) $(id).oninput = refreshPreview;
        });
        refreshPreview();
    }

    function updateMeasureUI(res) {
        var box = $('measure-readout');
        var clrBtn = $('btn-clear-measure');
        if (!box) return;
        if (!res) {
            box.innerHTML = 'Click <strong>Measure</strong> in the toolbar, then click 2 nodes in 3D.';
            if (clrBtn) clrBtn.disabled = true;
            return;
        }
        if (clrBtn) clrBtn.disabled = false;
        if (res.pendingNode) {
            box.innerHTML = 'First node: <strong>N' + res.pendingNode.id + '</strong> (' + escHtml(res.pendingNode.coords) + ')<br><span style="color:var(--text-muted);">Now click the second node...</span>';
            $('viewer-selection-info').textContent = 'MEASURE: Node #' + res.pendingNode.id + ' selected — click 2nd node';
            return;
        }
        var u = Geometry.unitShort(state.project.lengthUnit);
        var dec = (state.project.lengthUnit === 'MILLIMETER') ? 1 : 3;
        box.innerHTML =
            '<table class="data-table" style="font-size:11.5px;">' +
            '<tr><th>Nodes</th><td><strong>N' + res.n1.id + ' → N' + res.n2.id + '</strong></td></tr>' +
            '<tr><th>3D Dist (L)</th><td><strong style="color:#0f766e;">' + Geometry.fmtNum(res.dist, dec) + ' ' + u + '</strong></td></tr>' +
            '<tr><th>Plan (X-Z)</th><td>' + Geometry.fmtNum(res.plan, dec) + ' ' + u + '</td></tr>' +
            '<tr><th>ΔX</th><td>' + Geometry.fmtNum(res.dx, dec) + ' ' + u + '</td></tr>' +
            '<tr><th>ΔY (Elev)</th><td>' + Geometry.fmtNum(res.dy, dec) + ' ' + u + '</td></tr>' +
            '<tr><th>ΔZ</th><td>' + Geometry.fmtNum(res.dz, dec) + ' ' + u + '</td></tr>' +
            '</table>';
        $('viewer-selection-info').textContent = 'MEASURE N' + res.n1.id + '→N' + res.n2.id + ': L=' + Geometry.fmtNum(res.dist, dec) + ' ' + u + ' (ΔX=' + Geometry.fmtNum(res.dx, dec) + ', ΔY=' + Geometry.fmtNum(res.dy, dec) + ', ΔZ=' + Geometry.fmtNum(res.dz, dec) + ')';
    }

    function removeMemberEntity(entity) {
        if (!entity || entity.type !== 'Member' || !entity.geomKey) return;
        if (!Array.isArray(state.project.options.excludedMemberItems)) {
            state.project.options.excludedMemberItems = [];
        }
        var list = state.project.options.excludedMemberItems;
        var existingKeys = Object.create(null);
        list.forEach(function (it) { if (it && it.key) existingKeys[it.key] = true; });

        var removeStack = Boolean(entity.kind === 'column' && $('opt-delete-col-stack') && $('opt-delete-col-stack').checked && entity.gridInfo);
        var toRemove = [];
        if (removeStack && state.lastResult && state.lastResult.model) {
            state.lastResult.model.members.forEach(function (m) {
                if (m.kind === 'column' && m.gridInfo === entity.gridInfo && m.geomKey && !existingKeys[m.geomKey]) {
                    toRemove.push({
                        key: m.geomKey,
                        kind: m.kind,
                        gridInfo: m.gridInfo,
                        levelName: m.levelName,
                        section: m.dimXMm + '×' + m.dimZMm + ' mm',
                        label: 'Column ' + m.gridInfo + ' (' + m.levelName + ')'
                    });
                }
            });
        } else if (!existingKeys[entity.geomKey]) {
            toRemove.push({
                key: entity.geomKey,
                kind: entity.kind,
                gridInfo: entity.gridInfo || '',
                levelName: entity.level || '',
                section: entity.section || '',
                label: (entity.kind === 'column' ? 'Col ' : 'Beam ') + (entity.gridInfo || ('#' + entity.id)) + ' (' + (entity.level || '') + ')'
            });
        }

        if (toRemove.length === 0) return;
        // Collect endpoint coordinates (meters) of deleted beams so freed split columns can auto-merge
        var freedBeamPtsM = [];
        var rmToM = (state.project.lengthUnit === 'MILLIMETER') ? 0.001 : 1.0;
        if (state.lastResult && state.lastResult.model) {
            var rmModel = state.lastResult.model;
            toRemove.forEach(function (item) {
                if (item.kind === 'column') return;
                var rm = (rmModel.members || []).find(function (m) { return m.geomKey === item.key; });
                if (!rm) return;
                var na = rmModel.nodeById[rm.n1], nb = rmModel.nodeById[rm.n2];
                if (na) freedBeamPtsM.push({ x: na.x * rmToM, y: na.y * rmToM, z: na.z * rmToM });
                if (nb) freedBeamPtsM.push({ x: nb.x * rmToM, y: nb.y * rmToM, z: nb.z * rmToM });
            });
        }
        push3DUndoSnapshot(toRemove.length === 1 ? ('Remove ' + toRemove[0].label) : ('Remove ' + toRemove.length + ' col segments at ' + entity.gridInfo));
        toRemove.forEach(function (item) { list.push(item); });

        ensureModelGenerated();
        var autoMergedColCnt = autoMergeFreedColumnsAfterBeamDelete(freedBeamPtsM);
        if (ThreePreview.initialized) {
            toRemove.forEach(function (item) {
                if (ThreePreview.selectedKeys) delete ThreePreview.selectedKeys[item.key];
                if (ThreePreview.selectedMap) delete ThreePreview.selectedMap[item.key];
            });
            ThreePreview.updateModel(state.project, state.lastResult, true);
        }
        renderOverviewStats();
        renderRemovedMembersList();
        renderCustomBeamsList();
        renderEntityInspector(null);
        updateMultiSelectUI();
        var mcNote = autoMergedColCnt > 0 ? (' (auto-merged ' + autoMergedColCnt + ' col(s))') : '';
        showToast(toRemove.length === 1
            ? ('Removed ' + toRemove[0].label + mcNote + ' from 3D & STAAD model. (Ctrl+Z to undo)')
            : ('Removed ' + toRemove.length + ' column segments at ' + entity.gridInfo + mcNote + '. (Ctrl+Z to undo)'), 'info');
    }

    function renderRemovedMembersList() {
        var list = (state.project.options && state.project.options.excludedMemberItems) || [];
        var cntEl = $('removed-members-count');
        var listEl = $('removed-members-list');
        var restoreBtn = $('btn-3d-restore-all');
        if (cntEl) cntEl.textContent = list.length;
        if (restoreBtn) restoreBtn.disabled = (list.length === 0);
        update3DUndoButton();
        if (!listEl) return;

        if (list.length === 0) {
            listEl.innerHTML = 'None removed.';
            return;
        }
        listEl.innerHTML = list.map(function (it, idx) {
            return '<div class="removed-mem-item">' +
                '<span title="' + escHtml(it.section || '') + '">' + escHtml(it.label || it.key) + '</span>' +
                '<button class="btn btn-sm" style="padding:1px 6px;font-size:11px;" data-restore-idx="' + idx + '" title="Restore member">↩</button>' +
                '</div>';
        }).join('');
        listEl.querySelectorAll('[data-restore-idx]').forEach(function (btn) {
            btn.onclick = function () {
                var i = parseInt(btn.getAttribute('data-restore-idx'), 10);
                var target = state.project.options.excludedMemberItems[i];
                push3DUndoSnapshot('Restore ' + (target ? target.label : 'member'));
                var removed = state.project.options.excludedMemberItems.splice(i, 1)[0];
                ensureModelGenerated();
                renderRemovedMembersList();
                if (ThreePreview.initialized) ThreePreview.updateModel(state.project, state.lastResult, true);
                showToast('Restored ' + (removed ? removed.label : 'member') + '.', 'success');
            };
        });
    }

    function updateMultiSelectUI(selectedItems) {
        var allItems = Array.isArray(selectedItems) ? selectedItems : (ThreePreview.initialized ? ThreePreview.getSelectedItems() : []);
        var items = allItems.filter(function (x) { return x.type === 'Member'; });
        var plates = allItems.filter(function (x) { return x.type === 'Plate'; });
        var cnt = allItems.length;
        var memCnt = items.length;
        var plateCnt = plates.length;
        var colCnt = items.filter(function (x) { return x.kind === 'column'; }).length;
        var beamCnt = memCnt - colCnt;

        var selCntTxt = cnt + ' selected';
        if ($('tools-launcher-count')) $('tools-launcher-count').textContent = selCntTxt;
        if ($('tools-popup-sel-badge')) $('tools-popup-sel-badge').textContent = selCntTxt;
        if (typeof _applyToolsPopupFilter === 'function' && $('viewer-tools-popup') && $('viewer-tools-popup').classList.contains('open')) {
            _applyToolsPopupFilter();
        }
        if ($('selected-members-count')) $('selected-members-count').textContent = cnt;
        if ($('btn-remove-sel-cnt')) $('btn-remove-sel-cnt').textContent = cnt;
        if ($('multi-select-summary')) {
            if (cnt === 0) {
                $('multi-select-summary').innerHTML = 'No items selected. Use <strong>Multi-Select</strong> or Ctrl+Click.';
            } else {
                var parts = [];
                if (colCnt > 0) parts.push(colCnt + ' col(s)');
                if (beamCnt > 0) parts.push(beamCnt + ' beam(s)');
                if (plateCnt > 0) parts.push(plateCnt + ' slab(s)');
                $('multi-select-summary').innerHTML = 'Selected <strong>' + cnt + '</strong>: ' + parts.join(', ') + '.';
            }
        }
        var disAll = (cnt === 0);
        var disMem = (memCnt === 0);
        ['btn-sel-clear', 'btn-remove-selected'].forEach(function (id) {
            if ($(id)) $(id).disabled = disAll;
        });
        ['input-custom-beta', 'btn-apply-custom-beta', 'btn-reset-sel-beta'].forEach(function (id) {
            if ($(id)) $(id).disabled = disMem;
        });
        var secItems = items.filter(function (x) { return x.kind === 'secondary_beam' && x.bayKey; });
        var secBeamCnt = secItems.length;
        var mainHorizItems = items.filter(function (x) {
            return (x.kind === 'main_beam' || x.kind === 'additional_beam') && (x.direction === 'X' || x.direction === 'Z');
        });
        var allSecHorizItems = items.filter(function (x) {
            return x.kind === 'secondary_beam' && (x.direction === 'X' || x.direction === 'Z');
        });
        var horizBeamItems = items.filter(function (x) {
            return x.kind !== 'column' && (x.direction === 'X' || x.direction === 'Z');
        });
        var canAddSecBetween = (secBeamCnt > 0 || mainHorizItems.length >= 2);
        var canAddTertiary = (allSecHorizItems.length >= 2) || (allSecHorizItems.length >= 1 && mainHorizItems.length >= 1);
        // Inside the floating Structural Tools pop-up, keep ALL tool cards visible (disabled states reflect active selection)
        if ($('btn-apply-load-from-sel')) $('btn-apply-load-from-sel').disabled = (memCnt === 0 && plateCnt === 0);
        if ($('btn-change-col-size')) $('btn-change-col-size').disabled = (colCnt === 0);
        if ($('btn-change-beam-size')) $('btn-change-beam-size').disabled = (beamCnt === 0);
        if ($('btn-add-zone-from-sel')) $('btn-add-zone-from-sel').disabled = (colCnt < 2);
        if ($('btn-flip-sec-dir')) $('btn-flip-sec-dir').disabled = (secBeamCnt === 0);
        if ($('btn-split-beam-nodes')) $('btn-split-beam-nodes').disabled = (beamCnt === 0);
        if ($('btn-change-beam-nodes')) $('btn-change-beam-nodes').disabled = (beamCnt !== 1);
        if ($('btn-offset-beams-face')) $('btn-offset-beams-face').disabled = (beamCnt === 0);
        if ($('btn-merge-beams')) $('btn-merge-beams').disabled = (beamCnt < 2);
        if ($('btn-merge-cols')) $('btn-merge-cols').disabled = (colCnt < 2);
        if ($('btn-copy-paste-level')) $('btn-copy-paste-level').disabled = (memCnt === 0 && plateCnt === 0);
        if ($('btn-add-tertiary-beam')) $('btn-add-tertiary-beam').disabled = !canAddTertiary;
        if ($('btn-add-sec-between')) {
            $('btn-add-sec-between').disabled = !canAddSecBetween;
            $('btn-add-sec-between').textContent = (secBeamCnt === 0 && mainHorizItems.length >= 2)
                ? '+ Add Sec. Beam Between Main Beams...'
                : '+ Add Sec. Beam Between Beams...';
        }

        var isMM = (state.project.lengthUnit === 'MILLIMETER');
        if ($('ent-shift-unit')) $('ent-shift-unit').textContent = isMM ? 'mm' : 'm';
        ['input-ent-dx', 'input-ent-dy', 'input-ent-dz', 'btn-shift-entities'].forEach(function (id) {
            var el = $(id);
            if (!el) return;
            el.disabled = disMem;
            if (el.tagName === 'INPUT') el.step = isMM ? '50' : '0.1';
        });
        if ($('sec-shift-unit')) $('sec-shift-unit').textContent = isMM ? 'mm' : 'm';
        var dxEl = $('input-shift-dx'), dzEl = $('input-shift-dz');
        if (dxEl && (!dxEl.dataset.unit || dxEl.dataset.unit !== state.project.lengthUnit)) {
            dxEl.value = isMM ? '500' : '0.5';
            dxEl.step = isMM ? '50' : '0.1';
            dxEl.dataset.unit = state.project.lengthUnit;
        }
        if (dzEl && (!dzEl.dataset.unit || dzEl.dataset.unit !== state.project.lengthUnit)) {
            dzEl.value = isMM ? '500' : '0.5';
            dzEl.step = isMM ? '50' : '0.1';
            dzEl.dataset.unit = state.project.lengthUnit;
        }

        // Enable X shift for Z-running parallel beams or any cross beam; Z shift for X-running parallel beams or any cross beam
        var canShiftX = secItems.some(function (x) { return x.direction === 'Z' || x.secRole === 'cross'; });
        var canShiftZ = secItems.some(function (x) { return x.direction === 'X' || x.secRole === 'cross'; });
        ['input-shift-dx', 'btn-shift-sec-x-neg', 'btn-shift-sec-x-pos', 'btn-shift-sec-x'].forEach(function (id) {
            if ($(id)) $(id).disabled = !canShiftX;
        });
        ['input-shift-dz', 'btn-shift-sec-z-neg', 'btn-shift-sec-z-pos', 'btn-shift-sec-z'].forEach(function (id) {
            if ($(id)) $(id).disabled = !canShiftZ;
        });
        if ($('sec-shift-hint')) {
            if (secBeamCnt === 0) {
                $('sec-shift-hint').textContent = 'Select secondary beam(s) to shift along X or Z.';
            } else if (canShiftX && canShiftZ) {
                $('sec-shift-hint').textContent = 'Shift selected beam(s) along X or Z (updates slabs & STAAD).';
            } else if (canShiftZ) {
                $('sec-shift-hint').textContent = 'Runs along X — shift along Z moves across bay (flip X↔Z to shift along X).';
            } else {
                $('sec-shift-hint').textContent = 'Runs along Z — shift along X moves across bay (flip X↔Z to shift along Z).';
            }
        }
        document.querySelectorAll('.beta-quick').forEach(function (btn) { btn.disabled = disMem; });
    }

    function fmtLoadNum(v, dec) {
        var n = Number(v);
        if (!isFinite(n)) return '0';
        var d = (dec !== undefined) ? dec : (Math.abs(n) < 0.1 && n !== 0 ? 4 : 2);
        return n.toFixed(d);
    }

    function openApplyNodeLoadModal(nodeEntities) {
        var nodes = (Array.isArray(nodeEntities) ? nodeEntities : []).filter(function (n) { return n && n.type === 'Node' && n.nodeKey; });
        if (nodes.length === 0) {
            showToast('Select a node in 3D first.', 'warning');
            return;
        }
        var lu = state.project.lengthUnit || 'METER';
        var fu = state.project.forceUnit || 'KN';
        var lShort = Geometry.unitShort(lu);
        var fShort = Geometry.forceShort(fu);
        var isMM = (lu === 'MILLIMETER');
        var fFactor = Geometry.forceFactor('KN', fu);
        var momFactor = fFactor * (isMM ? 1000 : 1);
        var momUnit = fShort + '-' + lShort;

        var windSum = (state.lastResult && state.lastResult.model && state.lastResult.model.windSummary) || null;
        var windCases = (windSum && Array.isArray(windSum.cases)) ? windSum.cases : [];
        var caseOptsHtml =
            '<optgroup label="Gravity Loads">' +
                '<option value="dead">Dead Load (LOAD 1)</option>' +
                '<option value="live">Live Load (LOAD 2)</option>' +
            '</optgroup>';
        if (windCases.length > 0) {
            caseOptsHtml += '<optgroup label="Wind Loads (IS 875:2015)">';
            caseOptsHtml += '<option value="wind:all">All Wind Load Cases (' + windCases.length + ' cases)</option>';
            windCases.forEach(function (wc) {
                caseOptsHtml += '<option value="wind:' + wc.num + '">LOAD ' + wc.num + ' — ' + escHtml(wc.title || ('WIND ' + wc.dir)) + '</option>';
            });
            caseOptsHtml += '</optgroup>';
        } else {
            caseOptsHtml += '<optgroup label="Wind Loads (IS 875:2015)"><option value="wind:all">Wind Load (enable in Loadings → Wind to apply)</option></optgroup>';
        }

        var nNames = nodes.map(function (n) { return 'N' + n.id; }).join(', ');
        showModal(
            'Apply Nodal Load (JOINT LOAD) — ' + nNames,
            '<p style="margin:0 0 10px;font-size:12px;">Selected: <strong>' + nodes.length + ' node(s)</strong> (' + escHtml(nNames) + '). Stored by canonical coordinates in SI units so loads survive renumbering and unit changes.</p>' +
            '<div class="rz-fields-row mb-2">' +
                '<div class="field" style="flex:1.1;"><label>Target Load Case</label><select id="nl-case">' + caseOptsHtml + '</select></div>' +
                '<div class="field" style="flex:1.4;"><label>Description / Label</label><input type="text" id="nl-label" placeholder="e.g. Equipment Point Load / Hoist"></div>' +
            '</div>' +
            '<div class="rz-group-box mb-2">' +
                '<div class="rz-group-header"><span>Nodal Forces (' + escHtml(fShort) + ') — use negative (−) for downward / −axis</span></div>' +
                '<div class="rz-fields-row">' +
                    '<div class="field"><label>FX (' + escHtml(fShort) + ')</label><input type="number" step="any" id="nl-fx" placeholder="0"></div>' +
                    '<div class="field"><label>FY (' + escHtml(fShort) + ')</label><input type="number" step="any" id="nl-fy" placeholder="e.g. -25"></div>' +
                    '<div class="field"><label>FZ (' + escHtml(fShort) + ')</label><input type="number" step="any" id="nl-fz" placeholder="0"></div>' +
                '</div>' +
            '</div>' +
            '<div class="rz-group-box">' +
                '<div class="rz-group-header"><span>Nodal Moments (' + escHtml(momUnit) + ')</span></div>' +
                '<div class="rz-fields-row">' +
                    '<div class="field"><label>MX (' + escHtml(momUnit) + ')</label><input type="number" step="any" id="nl-mx" placeholder="0"></div>' +
                    '<div class="field"><label>MY (' + escHtml(momUnit) + ')</label><input type="number" step="any" id="nl-my" placeholder="0"></div>' +
                    '<div class="field"><label>MZ (' + escHtml(momUnit) + ')</label><input type="number" step="any" id="nl-mz" placeholder="0"></div>' +
                '</div>' +
            '</div>',
            [
                { label: 'Cancel', cls: 'btn' },
                {
                    label: 'Apply Joint Load to STAAD',
                    cls: 'btn btn-success',
                    onClick: function () {
                        var fx = Number($('nl-fx').value) || 0;
                        var fy = Number($('nl-fy').value) || 0;
                        var fz = Number($('nl-fz').value) || 0;
                        var mx = Number($('nl-mx').value) || 0;
                        var my = Number($('nl-my').value) || 0;
                        var mz = Number($('nl-mz').value) || 0;
                        if (Math.abs(fx) < 1e-6 && Math.abs(fy) < 1e-6 && Math.abs(fz) < 1e-6 &&
                            Math.abs(mx) < 1e-6 && Math.abs(my) < 1e-6 && Math.abs(mz) < 1e-6) {
                            showToast('Enter at least one non-zero force (FX/FY/FZ) or moment (MX/MY/MZ).', 'warning');
                            return;
                        }
                        var rawCase = $('nl-case').value || 'dead';
                        var isWind = rawCase.indexOf('wind:') === 0;
                        var lcKey = isWind ? 'wind' : (rawCase === 'live' ? 'live' : 'dead');
                        var windCaseNum = isWind ? (rawCase.slice(5) === 'all' ? 'all' : parseInt(rawCase.slice(5), 10)) : null;
                        var lbl = ($('nl-label').value || '').trim() || ('Nodal Load (' + nNames + ')');
                        if (!state.project.loadings && typeof LoadingGenerator !== 'undefined') {
                            state.project.loadings = LoadingGenerator.createDefaultLoadings();
                        }
                        if (!state.project.loadings[lcKey]) state.project.loadings[lcKey] = { enabled: true, items: [] };
                        if (!Array.isArray(state.project.loadings[lcKey].items)) state.project.loadings[lcKey].items = [];
                        push3DUndoSnapshot('Apply nodal load "' + lbl + '"');

                        state.project.loadings[lcKey].items.push({
                            id: InputManager.uid('ldn'),
                            targetType: 'node',
                            loadCase: lcKey,
                            windCaseNum: windCaseNum,
                            kind: 'JOINT',
                            fxKn: fx / fFactor,
                            fyKn: fy / fFactor,
                            fzKn: fz / fFactor,
                            mxKnm: mx / momFactor,
                            myKnm: my / momFactor,
                            mzKnm: mz / momFactor,
                            valueKn: Math.max(Math.abs(fx / fFactor), Math.abs(fy / fFactor), Math.abs(fz / fFactor), Math.abs(mx / momFactor), Math.abs(my / momFactor), Math.abs(mz / momFactor)),
                            label: lbl,
                            nodeKeys: nodes.map(function (n) { return n.nodeKey; })
                        });
                        ensureModelGenerated();
                        if (typeof _renderDeadLoadCalc === 'function') _renderDeadLoadCalc();
                        if (typeof _renderLiveLoadCalc === 'function') _renderLiveLoadCalc();
                        if (typeof _renderWindLoadCalc === 'function') _renderWindLoadCalc();
                        showToast('Applied nodal JOINT LOAD "' + lbl + '" on ' + nNames + '. (Ctrl+Z to undo)', 'success');
                    }
                }
            ]
        );
    }

    function openApplyLoadModal(selectedItems) {
        var all = Array.isArray(selectedItems) ? selectedItems : (ThreePreview.initialized ? ThreePreview.getSelectedItems() : []);
        var members = all.filter(function (x) { return x && x.type === 'Member' && x.geomKey; });
        var beams = members.filter(function (x) { return x.kind !== 'column'; });
        var cols = members.filter(function (x) { return x.kind === 'column'; });
        var plates = all.filter(function (x) { return x && x.type === 'Plate' && x.geomKey; });
        if (members.length === 0 && plates.length === 0) {
            showToast('Select one or more columns, beams, or slab plates in 3D first.', 'warning');
            return;
        }
        var lu = state.project.lengthUnit || 'METER';
        var fu = state.project.forceUnit || 'KN';
        var lShort = Geometry.unitShort(lu);
        var fShort = Geometry.forceShort(fu);
        var isMM = (lu === 'MILLIMETER');
        var lFactor = isMM ? 1000 : 1;
        var fFactor = Geometry.forceFactor('KN', fu);
        var lineFactor = fFactor / lFactor;
        var momFactor = fFactor;
        var areaFactor = fFactor / (lFactor * lFactor);
        var lineUnit = fShort + '/' + lShort;
        var momUnit = fShort + '-' + lShort + '/' + lShort;
        var areaUnit = fShort + '/' + lShort + '²';

        var summaryParts = [];
        if (cols.length > 0) summaryParts.push('<strong>' + cols.length + ' column(s)</strong>');
        if (beams.length > 0) summaryParts.push('<strong>' + beams.length + ' beam(s)</strong>');
        if (plates.length > 0) summaryParts.push('<strong>' + plates.length + ' slab plate(s)</strong>');

        // Active Wind load cases (if configured)
        var windSum = (state.lastResult && state.lastResult.model && state.lastResult.model.windSummary) || null;
        var windCases = (windSum && Array.isArray(windSum.cases)) ? windSum.cases : [];

        // Target load case dropdown: Dead, Live, and all Wind cases
        var caseOptsHtml =
            '<optgroup label="Gravity Loads">' +
                '<option value="dead">Dead Load (LOAD 1)</option>' +
                '<option value="live">Live Load (LOAD 2)</option>' +
            '</optgroup>';
        if (windCases.length > 0) {
            caseOptsHtml += '<optgroup label="Wind Loads (IS 875:2015)">';
            caseOptsHtml += '<option value="wind:all">All Wind Load Cases (' + windCases.length + ' cases)</option>';
            windCases.forEach(function (wc) {
                caseOptsHtml += '<option value="wind:' + wc.num + '">LOAD ' + wc.num + ' — ' + escHtml(wc.title || ('WIND ' + wc.dir)) + '</option>';
            });
            caseOptsHtml += '</optgroup>';
        } else {
            caseOptsHtml += '<optgroup label="Wind Loads (IS 875:2015)">' +
                '<option value="wind:all">Wind Load (enable in Loadings → Wind to apply)</option>' +
            '</optgroup>';
        }

        // Build preset dropdown from already-calculated / applied Dead, Live & Wind loads
        var presets = [];
        var ldObj = state.project.loadings || {};
        if (typeof LoadingGenerator !== 'undefined') {
            if (ldObj.dead && ldObj.dead.calc) {
                var dlR = LoadingGenerator.computeDeadLoads(ldObj.dead.calc);
                var sampleH = 3.0;
                var dlSumRows = (state.lastResult && state.lastResult.model && state.lastResult.model.loadingsSummary && state.lastResult.model.loadingsSummary.rows) || [];
                for (var sri = 0; sri < dlSumRows.length; sri++) {
                    if (dlSumRows[sri].hClearM > 0) { sampleH = dlSumRows[sri].hClearM; break; }
                }
                if (dlR.brickWall && dlR.brickWall.intensity > 0) {
                    var bUdl = dlR.brickWall.intensity * sampleH;
                    presets.push({
                        group: 'Dead Loads (LOAD 1)', lcVal: 'dead', label: 'Brickwork Wall UDL (H=' + sampleH.toFixed(2) + 'm)',
                        bKind: 'UNI', bDir: 'GY', bVal: bUdl * lineFactor, bSign: -1,
                        text: 'DL — Brickwork Wall UDL (' + fmtLoadNum(bUdl * lineFactor) + ' ' + lineUnit + ', H=' + sampleH.toFixed(2) + 'm)'
                    });
                }
                if (dlR.parapet && dlR.parapet.udl > 0) {
                    presets.push({
                        group: 'Dead Loads (LOAD 1)', lcVal: 'dead', label: 'Parapet Wall UDL',
                        bKind: 'UNI', bDir: 'GY', bVal: dlR.parapet.udl * lineFactor, bSign: -1,
                        text: 'DL — Parapet Wall UDL (' + fmtLoadNum(dlR.parapet.udl * lineFactor) + ' ' + lineUnit + ')'
                    });
                }
                if (dlR.parapet && dlR.parapet.moment > 0) {
                    presets.push({
                        group: 'Dead Loads (LOAD 1)', lcVal: 'dead', label: 'Parapet Eccentric Moment',
                        bKind: 'UMOM', bDir: 'GY', bVal: dlR.parapet.moment * momFactor, bSign: 1,
                        text: 'DL — Parapet Moment (' + fmtLoadNum(dlR.parapet.moment * momFactor) + ' ' + momUnit + ')'
                    });
                }
                if (dlR.floor && dlR.floor.superimposed > 0) {
                    presets.push({
                        group: 'Dead Loads (LOAD 1)', lcVal: 'dead', label: 'Floor Slab DL (Superimposed)',
                        pVal: dlR.floor.superimposed * areaFactor, pDir: 'GY', pSign: -1,
                        text: 'DL — Floor Slab Finish / Super. (' + fmtLoadNum(dlR.floor.superimposed * areaFactor) + ' ' + areaUnit + ')'
                    });
                }
                if (dlR.floor && dlR.floor.total > 0) {
                    presets.push({
                        group: 'Dead Loads (LOAD 1)', lcVal: 'dead', label: 'Floor Slab DL (Total)',
                        pVal: dlR.floor.total * areaFactor, pDir: 'GY', pSign: -1,
                        text: 'DL — Floor Slab Total (' + fmtLoadNum(dlR.floor.total * areaFactor) + ' ' + areaUnit + ')'
                    });
                }
                if (dlR.roof && dlR.roof.superimposed > 0) {
                    presets.push({
                        group: 'Dead Loads (LOAD 1)', lcVal: 'dead', label: 'Roof Slab DL (Superimposed)',
                        pVal: dlR.roof.superimposed * areaFactor, pDir: 'GY', pSign: -1,
                        text: 'DL — Roof Finish / Super. (' + fmtLoadNum(dlR.roof.superimposed * areaFactor) + ' ' + areaUnit + ')'
                    });
                }
                if (dlR.roof && dlR.roof.total > 0) {
                    presets.push({
                        group: 'Dead Loads (LOAD 1)', lcVal: 'dead', label: 'Roof Slab DL (Total)',
                        pVal: dlR.roof.total * areaFactor, pDir: 'GY', pSign: -1,
                        text: 'DL — Roof Slab Total (' + fmtLoadNum(dlR.roof.total * areaFactor) + ' ' + areaUnit + ')'
                    });
                }
                (dlR.floor && dlR.floor.extras || []).concat((dlR.roof && dlR.roof.extras) || []).forEach(function (er) {
                    if (er && er.loadKnM2 > 0) {
                        presets.push({
                            group: 'Dead Loads (LOAD 1)', lcVal: 'dead', label: er.label,
                            pVal: er.loadKnM2 * areaFactor, pDir: 'GY', pSign: -1,
                            text: 'DL — ' + er.label + ' (' + fmtLoadNum(er.loadKnM2 * areaFactor) + ' ' + areaUnit + ')'
                        });
                    }
                });
                (ldObj.dead.calc.zones || []).forEach(function (z) {
                    var zv = Number(z && z.loadKnM2);
                    if (zv > 0) {
                        presets.push({
                            group: 'Dead Loads (LOAD 1)', lcVal: 'dead', label: (z.label || 'Dead Zone Load'),
                            pVal: zv * areaFactor, pDir: 'GY', pSign: -1,
                            text: 'DL Zone — ' + (z.label || 'Zone') + ' (' + fmtLoadNum(zv * areaFactor) + ' ' + areaUnit + ')'
                        });
                    }
                });
            }
            if (ldObj.live && ldObj.live.calc) {
                var llR = LoadingGenerator.computeLiveLoads(ldObj.live.calc);
                var llPairs = [
                    ['Floor Slab LL', llR.floorTotal],
                    ['A.H.U. Area LL', llR.ahuLoad],
                    ['Machine Room LL', llR.machineRoomLoad],
                    ['Toilet Area LL', llR.toiletLoad],
                    ['Roof Slab LL', llR.roofTotal]
                ];
                llPairs.forEach(function (pr) {
                    if (pr[1] > 0) {
                        presets.push({
                            group: 'Live Loads (LOAD 2)', lcVal: 'live', label: pr[0],
                            pVal: pr[1] * areaFactor, pDir: 'GY', pSign: -1,
                            text: 'LL — ' + pr[0] + ' (' + fmtLoadNum(pr[1] * areaFactor) + ' ' + areaUnit + ')'
                        });
                    }
                });
                (llR.floorExtras || []).concat(llR.roofExtras || []).forEach(function (er) {
                    if (er && er.loadKnM2 > 0) {
                        presets.push({
                            group: 'Live Loads (LOAD 2)', lcVal: 'live', label: er.label,
                            pVal: er.loadKnM2 * areaFactor, pDir: 'GY', pSign: -1,
                            text: 'LL — ' + er.label + ' (' + fmtLoadNum(er.loadKnM2 * areaFactor) + ' ' + areaUnit + ')'
                        });
                    }
                });
                (ldObj.live.calc.zones || []).forEach(function (z) {
                    var zv = Number(z && z.loadKnM2);
                    if (zv > 0) {
                        presets.push({
                            group: 'Live Loads (LOAD 2)', lcVal: 'live', label: (z.label || 'Live Zone Load'),
                            pVal: zv * areaFactor, pDir: 'GY', pSign: -1,
                            text: 'LL Zone — ' + (z.label || 'Zone') + ' (' + fmtLoadNum(zv * areaFactor) + ' ' + areaUnit + ')'
                        });
                    }
                });
            }
        }
        // Wind load presets (peak pd, plus per-case roof uplift)
        if (windSum && windSum.peak && windSum.peak.pdKn > 0) {
            var pdAct = windSum.peak.pdKn * areaFactor;
            presets.push({
                group: 'Wind Loads (IS 875:2015)', lcVal: (windCases[0] ? ('wind:' + windCases[0].num) : 'wind:all'),
                label: 'Wind Design Pressure pd (Peak)',
                bKind: 'UNI', bDir: 'GX', bVal: windSum.peak.pdKn * lineFactor, bSign: 1,
                pVal: pdAct, pDir: 'LOCAL', pSign: 1,
                text: 'WL — Peak Design Pressure pd (' + fmtLoadNum(pdAct) + ' ' + areaUnit + ')'
            });
            var seenUp = {};
            windCases.forEach(function (wc) {
                if (wc.roofUpliftKnM2 > 0) {
                    var uk = wc.roofUpliftKnM2.toFixed(3);
                    if (seenUp[uk]) return;
                    seenUp[uk] = true;
                    presets.push({
                        group: 'Wind Loads (IS 875:2015)', lcVal: 'wind:' + wc.num,
                        label: 'Roof Uplift (LOAD ' + wc.num + ')',
                        pVal: wc.roofUpliftKnM2 * areaFactor, pDir: 'GY', pSign: 1,
                        text: 'WL — Roof Uplift +' + fmtLoadNum(wc.roofUpliftKnM2 * areaFactor) + ' ' + areaUnit + ' (LOAD ' + wc.num + ')'
                    });
                }
            });
        }
        // Existing custom 3D-applied loads across Dead, Live & Wind
        ['dead', 'live', 'wind'].forEach(function (lk) {
            var arr = (ldObj[lk] && Array.isArray(ldObj[lk].items)) ? ldObj[lk].items : [];
            var seenKey = {};
            arr.forEach(function (it) {
                if (!it || !(Number(it.valueKn) > 0)) return;
                var sig = lk + '|' + (it.windCaseNum || '') + '|' + it.targetType + '|' + it.kind + '|' + it.valueKn + '|' + (it.label || '');
                if (seenKey[sig]) return;
                seenKey[sig] = true;
                var lcTarget = (lk === 'wind') ? ('wind:' + (it.windCaseNum || 'all')) : lk;
                var tag = (lk === 'wind') ? ('WL' + (it.windCaseNum === 'all' ? ' ALL' : (' L' + it.windCaseNum))) : (lk === 'dead' ? 'DL' : 'LL');
                if (it.targetType === 'member') {
                    var cv = (it.kind === 'UNI') ? lineFactor : (it.kind === 'UMOM' ? momFactor : fFactor);
                    var un = (it.kind === 'UNI') ? lineUnit : (it.kind === 'UMOM' ? momUnit : fShort);
                    presets.push({
                        group: 'Existing Applied Loads', lcVal: lcTarget, label: it.label || 'Custom Load',
                        bKind: it.kind || 'UNI', bDir: it.direction || 'GY', bVal: Number(it.valueKn) * cv, bSign: Number(it.sign) === 1 ? 1 : -1,
                        text: tag + ' — ' + (it.label || 'Custom') + ' (' + fmtLoadNum(Number(it.valueKn) * cv) + ' ' + un + ')'
                    });
                } else if (it.targetType === 'plate') {
                    presets.push({
                        group: 'Existing Applied Loads', lcVal: lcTarget, label: it.label || 'Custom Load',
                        pVal: Number(it.valueKn) * areaFactor, pDir: it.direction || 'GY', pSign: Number(it.sign) === 1 ? 1 : -1,
                        text: tag + ' — ' + (it.label || 'Custom') + ' (' + fmtLoadNum(Number(it.valueKn) * areaFactor) + ' ' + areaUnit + ')'
                    });
                }
            });
        });

        var presetOptsHtml = presets.length > 0
            ? '<option value="">— Manual entry (or pick one of ' + presets.length + ' applied / calculated load presets) —</option>'
            : '<option value="">— No calculated/applied DL, LL or WL yet (enter manually below) —</option>';
        var lastGrp = '';
        presets.forEach(function (pr, pidx) {
            if (pr.group !== lastGrp) {
                if (lastGrp) presetOptsHtml += '</optgroup>';
                presetOptsHtml += '<optgroup label="' + escHtml(pr.group) + '">';
                lastGrp = pr.group;
            }
            presetOptsHtml += '<option value="' + pidx + '">' + escHtml(pr.text) + '</option>';
        });
        if (lastGrp) presetOptsHtml += '</optgroup>';

        var beamHtml = members.length === 0 ? '' : (
            '<div class="rz-group-box mb-2">' +
                '<div class="rz-group-header"><span>Member Load (<code>MEMBER LOAD</code>) — ' + members.length + ' member(s)</span></div>' +
                '<div class="rz-fields-row">' +
                    '<div class="field" style="flex:1.2;"><label>Load Type</label><select id="al-b-kind">' +
                        '<option value="UNI">UNI — Uniform UDL (' + lineUnit + ')</option>' +
                        '<option value="CON">CON — Point Load (' + fShort + ')</option>' +
                        '<option value="UMOM">UMOM — Uniform Moment (' + momUnit + ')</option>' +
                    '</select></div>' +
                    '<div class="field"><label>Direction</label><select id="al-b-dir">' +
                        '<option value="GY">GY (Vertical Global)</option>' +
                        '<option value="GX">GX (Global X)</option>' +
                        '<option value="GZ">GZ (Global Z)</option>' +
                    '</select></div>' +
                '</div>' +
                '<div class="rz-fields-row" style="margin-top:6px;">' +
                    '<div class="field"><label id="al-b-val-lbl">Magnitude (' + lineUnit + ')</label><input type="number" step="any" min="0" id="al-b-val" placeholder="e.g. 5.0"></div>' +
                    '<div class="field"><label>Sign</label><select id="al-b-sign"><option value="-1">− Negative (Downward / −Dir)</option><option value="1">+ Positive (Upward / +Dir)</option></select></div>' +
                    '<div class="field" id="al-b-dist-wrap" style="display:none;"><label>d1 from Start (' + lShort + ')</label><input type="number" step="any" min="0" id="al-b-dist" placeholder="Mid if blank"></div>' +
                '</div>' +
            '</div>'
        );

        var plateHtml = plates.length === 0 ? '' : (
            '<div class="rz-group-box">' +
                '<div class="rz-group-header"><span>Slab Floor Load (<code>FLOOR LOAD</code> / <code>ONEWAY LOAD</code> — auto L/W for GY) — ' + plates.length + ' plate(s)</span></div>' +
                '<div class="rz-fields-row">' +
                    '<div class="field"><label>Pressure (' + areaUnit + ')</label><input type="number" step="any" min="0" id="al-p-val" placeholder="e.g. 3.0"></div>' +
                    '<div class="field"><label>Direction</label><select id="al-p-dir"><option value="GY">GY (Global Vertical)</option><option value="GX">GX (Global X)</option><option value="GZ">GZ (Global Z)</option><option value="LOCAL">Local Z (Normal)</option></select></div>' +
                    '<div class="field"><label>Sign</label><select id="al-p-sign"><option value="-1">− Negative (Downward / −Dir)</option><option value="1">+ Positive (Upward / +Dir)</option></select></div>' +
                '</div>' +
            '</div>'
        );

        showModal(
            'Apply Dead / Live / Wind Load to Selected Elements',
            '<p style="margin:0 0 10px;font-size:12px;">Selected: ' + summaryParts.join(', ') + '. Stored by geometry key in canonical SI units so loads survive renumbering and unit changes.</p>' +
            '<div class="field mb-2">' +
                '<label>Choose From Already Applied / Calculated Load (DL / LL / WL)</label>' +
                '<select id="al-preset">' + presetOptsHtml + '</select>' +
            '</div>' +
            '<div class="rz-fields-row mb-2">' +
                '<div class="field" style="flex:1.1;"><label>Target Load Case</label><select id="al-case">' + caseOptsHtml + '</select></div>' +
                '<div class="field" style="flex:1.4;"><label>Description / Label</label><input type="text" id="al-label" placeholder="e.g. Partition Wall / Sunk Filling / Wind Cladding"></div>' +
            '</div>' +
            beamHtml + plateHtml,
            [
                { label: 'Cancel', cls: 'btn' },
                {
                    label: 'Apply Load to STAAD',
                    cls: 'btn btn-success',
                    onClick: function () {
                        var rawCase = $('al-case').value || 'dead';
                        var isWind = rawCase.indexOf('wind:') === 0;
                        var lcKey = isWind ? 'wind' : (rawCase === 'live' ? 'live' : 'dead');
                        var windCaseNum = isWind ? (rawCase.slice(5) === 'all' ? 'all' : parseInt(rawCase.slice(5), 10)) : null;
                        var defaultLbl = isWind ? 'Custom Wind Load' : (lcKey === 'dead' ? 'Custom Dead Load' : 'Custom Live Load');
                        var lbl = ($('al-label').value || '').trim() || defaultLbl;
                        var bValRaw = members.length > 0 && $('al-b-val').value !== '' ? Number($('al-b-val').value) : 0;
                        var pValRaw = plates.length > 0 && $('al-p-val').value !== '' ? Number($('al-p-val').value) : 0;
                        if (!(bValRaw > 0) && !(pValRaw > 0)) {
                            showToast('Enter a positive load magnitude for members and/or slabs.', 'warning');
                            return;
                        }
                        if (!state.project.loadings && typeof LoadingGenerator !== 'undefined') {
                            state.project.loadings = LoadingGenerator.createDefaultLoadings();
                        }
                        if (!state.project.loadings[lcKey]) state.project.loadings[lcKey] = { enabled: true, items: [] };
                        if (!Array.isArray(state.project.loadings[lcKey].items)) state.project.loadings[lcKey].items = [];
                        push3DUndoSnapshot('Apply ' + lcKey.toUpperCase() + ' load "' + lbl + '"');

                        if (members.length > 0 && bValRaw > 0) {
                            var bKind = $('al-b-kind').value || 'UNI';
                            var conv = (bKind === 'UNI') ? lineFactor : (bKind === 'UMOM' ? momFactor : fFactor);
                            var distRaw = (bKind === 'CON' && $('al-b-dist') && $('al-b-dist').value !== '') ? Number($('al-b-dist').value) : null;
                            state.project.loadings[lcKey].items.push({
                                id: InputManager.uid('ldm'),
                                targetType: 'member',
                                loadCase: lcKey,
                                windCaseNum: windCaseNum,
                                kind: bKind,
                                valueKn: bValRaw / conv,
                                distM: (distRaw !== null && isFinite(distRaw) && distRaw >= 0) ? (distRaw / lFactor) : null,
                                direction: $('al-b-dir').value || 'GY',
                                sign: Number($('al-b-sign').value) === 1 ? 1 : -1,
                                label: lbl,
                                geomKeys: members.map(function (b) { return b.geomKey; })
                            });
                        }
                        if (plates.length > 0 && pValRaw > 0) {
                            state.project.loadings[lcKey].items.push({
                                id: InputManager.uid('ldp'),
                                targetType: 'plate',
                                loadCase: lcKey,
                                windCaseNum: windCaseNum,
                                kind: 'PR',
                                valueKn: pValRaw / areaFactor,
                                direction: $('al-p-dir').value || 'GY',
                                sign: Number($('al-p-sign').value) === 1 ? 1 : -1,
                                label: lbl,
                                geomKeys: plates.map(function (p) { return p.geomKey; })
                            });
                        }
                        ensureModelGenerated();
                        if (typeof _renderDeadLoadCalc === 'function') _renderDeadLoadCalc();
                        if (typeof _renderLiveLoadCalc === 'function') _renderLiveLoadCalc();
                        if (typeof _renderWindLoadCalc === 'function') _renderWindLoadCalc();
                        var destName = isWind
                            ? (windCaseNum === 'all' ? 'All Wind Load Cases' : ('Wind LOAD ' + windCaseNum))
                            : (lcKey === 'dead' ? 'LOAD 1 (Dead Load)' : 'LOAD 2 (Live Load)');
                        showToast('Applied "' + lbl + '" to ' + destName + '. (Ctrl+Z to undo)', 'success');
                    }
                }
            ]
        );

        var bKindSel = $('al-b-kind');
        if (bKindSel) {
            bKindSel.onchange = function () {
                var k = bKindSel.value;
                if ($('al-b-val-lbl')) {
                    $('al-b-val-lbl').textContent = k === 'UNI' ? ('Magnitude (' + lineUnit + ')') : (k === 'UMOM' ? ('Magnitude (' + momUnit + ')') : ('Magnitude (' + fShort + ')'));
                }
                if ($('al-b-dist-wrap')) $('al-b-dist-wrap').style.display = (k === 'CON') ? '' : 'none';
            };
        }
        var presetSel = $('al-preset');
        if (presetSel) {
            presetSel.onchange = function () {
                var idx = parseInt(presetSel.value, 10);
                if (!isFinite(idx) || !presets[idx]) return;
                var pr = presets[idx];
                if ($('al-case') && pr.lcVal) $('al-case').value = pr.lcVal;
                if ($('al-label')) $('al-label').value = pr.label;
                if (members.length > 0 && pr.bVal !== undefined) {
                    if ($('al-b-kind')) { $('al-b-kind').value = pr.bKind || 'UNI'; if (bKindSel && bKindSel.onchange) bKindSel.onchange(); }
                    if ($('al-b-dir')) $('al-b-dir').value = pr.bDir || 'GY';
                    if ($('al-b-sign')) $('al-b-sign').value = String(pr.bSign || -1);
                    if ($('al-b-val')) $('al-b-val').value = Geometry.round(pr.bVal, 3);
                }
                if (plates.length > 0 && pr.pVal !== undefined) {
                    if ($('al-p-dir')) $('al-p-dir').value = pr.pDir || 'GY';
                    if ($('al-p-sign')) $('al-p-sign').value = String(pr.pSign || -1);
                    if ($('al-p-val')) $('al-p-val').value = Geometry.round(pr.pVal, 3);
                }
            };
        }
    }

    function renderCustomLoadSummaryRows(rows, lcKey, u) {
        if (!Array.isArray(rows) || rows.length === 0) return '';
        var decR = (u.lu === 'MILLIMETER') ? 1 : 2;
        return rows.map(function (cr) {
            var valStr = '';
            if (cr.targetType === 'node') valStr = cr.dir;
            else if (cr.kind === 'UNI') valStr = (cr.sign < 0 ? '-' : '') + fmtLoadNum(cr.valueKn * u.lineFactor) + ' ' + u.lineUnit;
            else if (cr.kind === 'UMOM') valStr = (cr.sign < 0 ? '-' : '') + fmtLoadNum(cr.valueKn * u.momFactor) + ' ' + u.momUnit;
            else if (cr.kind === 'CON') valStr = (cr.sign < 0 ? '-' : '') + fmtLoadNum(cr.valueKn * u.fFactor) + ' ' + u.fShort + (cr.distM !== null ? (' @ ' + fmtLoadNum(cr.distM * u.lFactor, decR) + ' ' + u.lShort) : '');
            else valStr = (cr.sign < 0 ? '-' : '') + fmtLoadNum(cr.valueKn * u.areaFactor) + ' ' + u.areaUnit;
            var tgtLbl = cr.targetType === 'node' ? (cr.count + ' node(s)') : (cr.targetType === 'plate' ? (cr.count + ' slab plate(s)') : (cr.count + ' beam(s)'));
            var typeTag = cr.targetType === 'node' ? 'JOINT LOAD'
                : (cr.targetType === 'plate'
                    ? ((cr.kind === 'ONEWAY' || cr.kind === 'FLOAD' || cr.kind === 'ONE/FLOAD') ? (cr.kind + ' ') : 'ELEMENT PR ')
                    : ('MEMBER ' + escHtml(cr.kind) + ' '));
            return '<tr>' +
                '<td>3D Sel.</td>' +
                '<td>' + escHtml(cr.label) + ' <span style="color:var(--text-muted);font-size:10.5px;">(' + typeTag + escHtml(cr.dir) + ')</span></td>' +
                '<td>' + tgtLbl + '</td>' +
                '<td>Selected in 3D</td>' +
                '<td style="display:flex;align-items:center;justify-content:space-between;gap:6px;"><strong>' + valStr + '</strong><button type="button" class="btn btn-sm btn-danger" style="padding:1px 6px;font-size:11px;" data-del-custom-load="' + escHtml(cr.id) + '" data-del-load-case="' + lcKey + '" title="Delete this load">✕</button></td>' +
            '</tr>';
        }).join('');
    }

    function bindDeleteCustomLoadButtons(container) {
        if (!container) return;
        container.querySelectorAll('[data-del-custom-load]').forEach(function (btn) {
            btn.onclick = function () {
                var id = btn.getAttribute('data-del-custom-load');
                var lcKey = btn.getAttribute('data-del-load-case');
                var arr = state.project.loadings && state.project.loadings[lcKey] && state.project.loadings[lcKey].items;
                if (!Array.isArray(arr)) return;
                state.project.loadings[lcKey].items = arr.filter(function (it) { return it && it.id !== id; });
                ensureModelGenerated();
                if (typeof _renderDeadLoadCalc === 'function') _renderDeadLoadCalc();
                if (typeof _renderLiveLoadCalc === 'function') _renderLiveLoadCalc();
                if (typeof _renderWindLoadCalc === 'function') _renderWindLoadCalc();
                showToast('Removed custom ' + lcKey.toUpperCase() + ' load.', 'info');
            };
        });
    }

    function applyColumnHeightMeters(colItems, newHeightM) {
        var model = state.lastResult && state.lastResult.model;
        if (!model || !Array.isArray(colItems) || colItems.length === 0) return;
        if (!isFinite(newHeightM) || newHeightM <= 0.05) {
            showToast('Enter a valid column height (> 0.05 m).', 'warning');
            return;
        }
        var toM = (state.project.lengthUnit === 'MILLIMETER') ? 0.001 : 1.0;
        if (!Array.isArray(state.project.options.excludedMemberItems)) state.project.options.excludedMemberItems = [];
        if (!Array.isArray(state.project.options.customNodeBeams)) state.project.options.customNodeBeams = [];
        push3DUndoSnapshot('Change height of ' + colItems.length + ' column(s) to ' + newHeightM.toFixed(3) + ' m');

        var updated = 0;
        colItems.forEach(function (it) {
            var mem = (model.members || []).find(function (m) { return m.geomKey === it.geomKey && m.kind === 'column'; });
            if (!mem) return;
            var a = model.nodeById[mem.n1], b = model.nodeById[mem.n2];
            if (!a || !b) return;
            var bot = (a.y <= b.y) ? a : b;
            var xM = Geometry.round(bot.x * toM, 4);
            var zM = Geometry.round(bot.z * toM, 4);
            var botYM = Geometry.round(bot.y * toM, 4);
            var topYM = Geometry.round(botYM + newHeightM, 4);
            if (!state.project.options.excludedMemberItems.some(function (ex) { return ex && ex.key === mem.geomKey; })) {
                state.project.options.excludedMemberItems.push({
                    key: mem.geomKey,
                    label: 'column ' + (mem.gridInfo || '') + ' (height updated)'
                });
            }
            state.project.options.customNodeBeams.push({
                id: InputManager.uid('colh'),
                label: (mem.gridInfo || 'Col') + ' (H=' + newHeightM.toFixed(2) + 'm)',
                kind: 'column',
                levelId: mem.levelId || 'custom_2node',
                levelName: mem.levelName || 'Height Adjusted',
                dimXMm: Number(mem.dimXMm) || Number(state.project.column && state.project.column.dimX) || 400,
                dimZMm: Number(mem.dimZMm) || Number(state.project.column && state.project.column.dimZ) || 700,
                beta: Number(mem.beta) || 0,
                n1M: { x: xM, y: botYM, z: zM },
                n2M: { x: xM, y: topYM, z: zM }
            });
            updated++;
        });
        ensureModelGenerated();
        renderOverviewStats();
        renderRemovedMembersList();
        renderCustomBeamsList();
        renderEntityInspector(null);
        if (ThreePreview.initialized) { ThreePreview.clearSelection(); ThreePreview.updateModel(state.project, state.lastResult, true); }
        showToast('Updated height of ' + updated + ' column(s) to ' + newHeightM.toFixed(3) + ' m. (Ctrl+Z to undo)', 'success');
    }

    function parseStaadIdListHas(listStr, targetId) {
        var toks = String(listStr || '').trim().split(/\s+/).filter(Boolean);
        for (var i = 0; i < toks.length; i++) {
            if (toks[i + 1] && toks[i + 1].toUpperCase() === 'TO' && toks[i + 2]) {
                var a = parseInt(toks[i], 10), b = parseInt(toks[i + 2], 10);
                if (isFinite(a) && isFinite(b)) {
                    if (targetId >= Math.min(a, b) && targetId <= Math.max(a, b)) return true;
                }
                i += 2;
            } else {
                var n = parseInt(toks[i], 10);
                if (isFinite(n) && n === targetId) return true;
            }
        }
        return false;
    }

    function collectMemberAppliedLoads(project, model, mem) {
        var results = [];
        if (!project || !model || !mem || typeof StaadGenerator === 'undefined') return results;
        var stdObj = StaadGenerator.generateStdText(project, model, (state.lastResult && state.lastResult.validation) || { errors: [], warnings: [] });
        var rawLines = String((stdObj && stdObj.text) || stdObj || '').split(/\r?\n/);

        // Join STAAD continuation lines ending with '-'
        var lines = [];
        for (var i = 0; i < rawLines.length; i++) {
            var ln = rawLines[i].trim();
            while (ln.endsWith('-') && i + 1 < rawLines.length) {
                ln = ln.slice(0, -1).trim() + ' ' + rawLines[++i].trim();
            }
            lines.push(ln);
        }

        var na = model.nodeById[mem.n1], nb = model.nodeById[mem.n2];
        var isCol = (mem.kind === 'column');
        var tol = (project.lengthUnit === 'MILLIMETER') ? 10.0 : 0.01;
        var curLoad = null;
        var curBlock = '';
        var lastComment = '';

        for (var li = 0; li < lines.length; li++) {
            var line = lines[li];
            if (!line) continue;
            if (line.startsWith('*')) {
                lastComment = line.replace(/^\*+\s*/, '').trim();
                continue;
            }
            var lm = line.match(/^LOAD\s+(\d+)\s+(?:LOADTYPE\s+(\S+)\s+)?(?:TITLE\s+(.*))?$/i);
            if (lm) {
                curLoad = { num: lm[1], type: lm[2] || 'Load', title: (lm[3] || '').trim() };
                curBlock = '';
                lastComment = '';
                continue;
            }
            if (/^LOAD\s+COMB\b|^PERFORM\s+ANALYSIS\b|^FINISH\b|^START\s+CONCRETE\b|^PARAMETER\b/i.test(line)) {
                curLoad = null; curBlock = ''; continue;
            }
            if (!curLoad) continue;
            if (/^MEMBER\s+LOAD\b/i.test(line)) { curBlock = 'MEMBER'; continue; }
            if (/^FLOOR\s+LOAD\b/i.test(line)) { curBlock = 'FLOOR'; continue; }
            if (/^ONEWAY\s+LOAD\b/i.test(line)) { curBlock = 'ONEWAY'; continue; }
            if (/^ELEMENT\s+LOAD\b/i.test(line)) { curBlock = 'ELEMENT'; continue; }

            if (/^SELFWEIGHT\b/i.test(line)) {
                results.push({ loadNum: curLoad.num, loadType: curLoad.type, title: curLoad.title, kind: 'SELFWEIGHT', label: 'Member Self-Weight', detail: line });
                continue;
            }
            if (curBlock === 'MEMBER') {
                var mm = line.match(/^(.*?)\s+(UNI|CON|UMOM|LIN|TRAP)\s+(.*)$/i);
                if (mm && parseStaadIdListHas(mm[1], mem.id)) {
                    results.push({ loadNum: curLoad.num, loadType: curLoad.type, title: curLoad.title, kind: 'MEMBER ' + mm[2].toUpperCase(), label: lastComment || ('Member ' + mm[2].toUpperCase()), detail: mm[2].toUpperCase() + ' ' + mm[3] });
                }
            } else if (!isCol && na && nb && (curBlock === 'FLOOR' || curBlock === 'ONEWAY')) {
                var fm = line.match(/^YRANGE\s+([-\d.]+)\s+([-\d.]+)\s+(FLOAD|ONE)\s+([-\d.]+)\s+XRANGE\s+([-\d.]+)\s+([-\d.]+)\s+ZRANGE\s+([-\d.]+)\s+([-\d.]+)(?:\s+(\S+))?/i);
                if (fm) {
                    var y1 = Number(fm[1]), y2 = Number(fm[2]);
                    var x1 = Number(fm[5]), x2 = Number(fm[6]);
                    var z1 = Number(fm[7]), z2 = Number(fm[8]);
                    var by = (na.y + nb.y) * 0.5;
                    var onY = (by >= y1 - tol && by <= y2 + tol && Math.abs(na.y - nb.y) <= tol);
                    var bMinX = Math.min(na.x, nb.x), bMaxX = Math.max(na.x, nb.x);
                    var bMinZ = Math.min(na.z, nb.z), bMaxZ = Math.max(na.z, nb.z);
                    var ovX = (bMaxX >= x1 - tol && bMinX <= x2 + tol);
                    var ovZ = (bMaxZ >= z1 - tol && bMinZ <= z2 + tol);
                    if (onY && ovX && ovZ) {
                        results.push({
                            loadNum: curLoad.num, loadType: curLoad.type, title: curLoad.title,
                            kind: curBlock === 'ONEWAY' ? 'ONEWAY LOAD' : 'FLOOR LOAD',
                            label: lastComment || (curBlock === 'ONEWAY' ? 'One-Way Slab Load' : 'Two-Way Slab Load'),
                            detail: fm[3].toUpperCase() + ' ' + fm[4] + (fm[9] ? (' ' + fm[9]) : '')
                        });
                    }
                }
            }
        }
        return results;
    }

    function openMemberRightClickCard(entity) {
        if (!entity || entity.type !== 'Member') return;
        var model = state.lastResult && state.lastResult.model;
        if (!model) return;
        var mem = (model.members || []).find(function (m) { return m.id === entity.id; });
        if (!mem) return;
        var na = model.nodeById[mem.n1], nb = model.nodeById[mem.n2];
        if (!na || !nb) return;

        var isCol = (mem.kind === 'column');
        var isMM = (state.project.lengthUnit === 'MILLIMETER');
        var toM = isMM ? 0.001 : 1.0;
        var u = Geometry.unitShort(state.project.lengthUnit);
        var dec = isMM ? 1 : 3;

        var dimStr = isCol
            ? (mem.shape === 'circular'
                ? ('Circular Ø' + (mem.diaMm || mem.dimXMm || 0) + ' mm')
                : ((mem.dimXMm || 0) + ' × ' + (mem.dimZMm || 0) + ' mm'))
            : ((mem.widthMm || 0) + ' × ' + (mem.depthMm || 0) + ' mm');
        var lenM = Geometry.round(mem.length * toM, 3);
        var botY = Math.min(na.y, nb.y), topY = Math.max(na.y, nb.y);

        var elevRowsHtml = isCol
            ? ('<tr><th>Start Height (Bottom)</th><td><strong>' + Geometry.round(botY * toM, 3).toFixed(3) + ' m</strong>' + (isMM ? (' (' + botY.toFixed(1) + ' mm)') : '') + '</td></tr>' +
               '<tr><th>End Height (Top)</th><td><strong>' + Geometry.round(topY * toM, 3).toFixed(3) + ' m</strong>' + (isMM ? (' (' + topY.toFixed(1) + ' mm)') : '') + '</td></tr>')
            : ('<tr><th>TOC Elevation</th><td><strong>' + Geometry.round(((na.y + nb.y) * 0.5) * toM, 3).toFixed(3) + ' m</strong>' + (isMM ? (' (' + ((na.y + nb.y) * 0.5).toFixed(1) + ' mm)') : '') + '</td></tr>');

        var loads = collectMemberAppliedLoads(state.project, model, mem);
        var fShort = Geometry.forceShort(state.project.forceUnit || 'KN');
        var loadsHtml = '';
        if (loads.length === 0) {
            loadsHtml = '<div style="font-size:12px;color:var(--text-muted);padding:8px 0;">No Dead, Live, or Wind loads currently applied on Member #' + mem.id + '.</div>';
        } else {
            var rowsH = loads.map(function (ld) {
                var badgeCls = /dead/i.test(ld.loadType) ? 'tag-blue' : (/live/i.test(ld.loadType) ? 'tag-green' : (/wind/i.test(ld.loadType) ? 'tag-amber' : 'tag-slate'));
                return '<tr>' +
                    '<td style="white-space:nowrap;"><span class="tag ' + badgeCls + '">LOAD ' + escHtml(ld.loadNum) + '</span></td>' +
                    '<td style="font-size:11.5px;">' + escHtml(ld.title || ld.loadType) + '</td>' +
                    '<td style="font-size:11.5px;">' + escHtml(ld.label) + '</td>' +
                    '<td style="font-family:monospace;font-size:11.5px;white-space:nowrap;"><strong>' + escHtml(ld.detail) + '</strong></td>' +
                '</tr>';
            }).join('');
            loadsHtml = '<div style="max-height:260px;overflow:auto;border:1px solid var(--border);border-radius:6px;">' +
                '<table class="data-table" style="font-size:12px;margin:0;">' +
                    '<thead><tr><th>Case</th><th>Load Title</th><th>Description</th><th>Value (' + escHtml(fShort) + ', ' + escHtml(u) + ')</th></tr></thead>' +
                    '<tbody>' + rowsH + '</tbody>' +
                '</table></div>';
        }

        var titleLbl = (isCol ? 'Column' : (mem.kind === 'secondary_beam' ? 'Secondary Beam' : (mem.kind === 'additional_beam' ? 'Additional Beam' : 'Main Beam'))) + ' #' + mem.id;
        var btns = [
            { label: 'Close', cls: 'btn' },
            {
                label: '⇿ Change Size...',
                cls: 'btn',
                onClick: function () { openChangeMemberSizeModal(isCol, [entity]); }
            }
        ];
        if (!isCol) {
            btns.push({
                label: '⇄ Change Start / End Nodes...',
                cls: 'btn btn-primary',
                onClick: function () { if (typeof _openChangeBeamNodesModal === 'function') _openChangeBeamNodesModal(entity); }
            });
            var isCantInspected = Boolean(mem.isCantilever) || collectCantileverCandidates(model).some(function (c) { return c.id === mem.id; });
            if (isCantInspected) {
                btns.push({
                    label: '↔ Cantilever Length...',
                    cls: 'btn',
                    onClick: function () { openResizeCantileverLengthModal([entity]); }
                });
            }
        }
        btns.push({
            label: '+ Apply Load (DL / LL / WL)...',
            cls: 'btn btn-success',
            onClick: function () { openApplyLoadModal([entity]); }
        });

        var kindEditRowHtml = !isCol
            ? ('<tr><th>Change Beam Kind</th><td><div style="display:flex;gap:6px;align-items:center;">' +
                '<select id="rc-beam-kind" style="flex:1;padding:3px 6px;font-size:12px;">' +
                    '<option value="main_beam"' + (mem.kind === 'main_beam' ? ' selected' : '') + '>Main Beam</option>' +
                    '<option value="secondary_beam"' + (mem.kind === 'secondary_beam' ? ' selected' : '') + '>Secondary Beam</option>' +
                    '<option value="additional_beam"' + (mem.kind === 'additional_beam' ? ' selected' : '') + '>Additional Beam</option>' +
                '</select>' +
                '<button type="button" class="btn btn-sm btn-primary" id="rc-btn-apply-kind">Update Kind</button>' +
              '</div></td></tr>')
            : '';

        function fmtNodeDetail(nd) {
            var xM = Geometry.round(nd.x * toM, 3).toFixed(3);
            var yM = Geometry.round(nd.y * toM, 3).toFixed(3);
            var zM = Geometry.round(nd.z * toM, 3).toFixed(3);
            var mmTxt = isMM ? (' <span style="color:var(--text-muted);">(' + nd.x.toFixed(1) + ', ' + nd.y.toFixed(1) + ', ' + nd.z.toFixed(1) + ' mm)</span>') : '';
            var gTxt = nd.gridLabel ? (' · ' + escHtml(nd.gridLabel)) : '';
            return '<strong>N' + nd.id + '</strong>' + gTxt + ' — (' + xM + ', ' + yM + ', ' + zM + ' m)' + mmTxt;
        }

        var offRowHtml = '';
        if (mem.offsetStartM || mem.offsetEndM) {
            var sO = mem.offsetStartM || { x: 0, y: 0, z: 0 }, eO = mem.offsetEndM || { x: 0, y: 0, z: 0 };
            offRowHtml = '<tr><th>Column-Face Offset</th><td><strong>' + escHtml(mem.offsetMode || 'custom') + '</strong> · Start: <code>(' +
                Math.round(sO.x * 1000) + ', ' + Math.round(sO.y * 1000) + ', ' + Math.round(sO.z * 1000) + ') mm</code> · End: <code>(' +
                Math.round(eO.x * 1000) + ', ' + Math.round(eO.y * 1000) + ', ' + Math.round(eO.z * 1000) + ') mm</code></td></tr>';
        }

        var relRowHtml = (mem.releaseStart || mem.releaseEnd)
            ? ('<tr><th>Member Releases</th><td><strong>' + escHtml([mem.releaseStart ? ('START ' + mem.releaseStart) : '', mem.releaseEnd ? ('END ' + mem.releaseEnd) : ''].filter(Boolean).join(' | ')) + '</strong></td></tr>')
            : '';

        showModal(
            titleLbl + ' — Details & Applied Loads',
            '<table class="data-table mb-2" style="font-size:12.5px;">' +
                '<tr><th style="width:170px;">Member / Type</th><td><strong>#' + mem.id + '</strong> · ' + escHtml(mem.kind) + (mem.gridInfo ? (' · ' + escHtml(mem.gridInfo)) : '') + '</td></tr>' +
                kindEditRowHtml +
                '<tr><th>Dimensions</th><td><strong>' + escHtml(dimStr) + '</strong>' + (mem.shape === 'circular' ? '' : (' · BETA ' + (mem.beta || 0) + '°')) + '</td></tr>' +
                offRowHtml +
                relRowHtml +
                '<tr><th>' + (isCol ? 'Column Height' : 'Beam Length') + '</th><td><strong>' + lenM.toFixed(3) + ' m</strong>' + (isMM ? (' (' + mem.length.toFixed(1) + ' mm)') : '') + '</td></tr>' +
                '<tr><th>Start Node (N1)</th><td>' + fmtNodeDetail(na) + '</td></tr>' +
                '<tr><th>End Node (N2)</th><td>' + fmtNodeDetail(nb) + '</td></tr>' +
                elevRowsHtml +
                '<tr><th>Level</th><td>' + escHtml(mem.levelName || '—') + '</td></tr>' +
            '</table>' +
            '<div style="font-size:12px;font-weight:700;margin:8px 0 4px;color:var(--text-primary);">Applied Loads (Dead, Live &amp; Wind) — ' + loads.length + ' entry/entries</div>' +
            loadsHtml,
            btns
        );
        if (!isCol && $('rc-btn-apply-kind')) {
            $('rc-btn-apply-kind').onclick = function () {
                var newK = $('rc-beam-kind').value;
                applyBeamKindOverride([{ geomKey: mem.geomKey, kind: mem.kind, gridInfo: mem.gridInfo, id: mem.id }], newK, mem.geomKey);
                var updatedMem = (state.lastResult && state.lastResult.model && state.lastResult.model.members || []).find(function (m) { return m.geomKey === mem.geomKey; });
                if (updatedMem) openMemberRightClickCard({ type: 'Member', id: updatedMem.id, geomKey: updatedMem.geomKey, kind: updatedMem.kind });
            };
        }
    }

    function applyBetaToSelected(angleDeg) {
        var selected = ThreePreview.initialized ? ThreePreview.getSelectedMembers() : [];
        if (selected.length === 0) {
            showToast('Select one or more columns/beams first.', 'warning');
            return;
        }
        var angle = Geometry.round(Number(angleDeg), 2);
        if (!isFinite(angle)) {
            showToast('Enter a valid orientation angle in degrees.', 'warning');
            return;
        }
        if (!Array.isArray(state.project.options.memberBetaOverrides)) {
            state.project.options.memberBetaOverrides = [];
        }
        var list = state.project.options.memberBetaOverrides;
        var indexByKey = Object.create(null);
        list.forEach(function (ov, idx) { if (ov && ov.key) indexByKey[ov.key] = idx; });

        var removeStack = Boolean($('opt-delete-col-stack') && $('opt-delete-col-stack').checked);
        var targets = [];
        var seen = Object.create(null);
        selected.forEach(function (ent) {
            if (removeStack && ent.kind === 'column' && ent.gridInfo && state.lastResult && state.lastResult.model) {
                state.lastResult.model.members.forEach(function (m) {
                    if (m.kind === 'column' && m.gridInfo === ent.gridInfo && m.geomKey && !seen[m.geomKey]) {
                        seen[m.geomKey] = true;
                        targets.push({ key: m.geomKey, kind: m.kind, gridInfo: m.gridInfo, levelName: m.levelName, label: 'Col ' + m.gridInfo + ' (' + m.levelName + ')' });
                    }
                });
            } else if (ent.geomKey && !seen[ent.geomKey]) {
                seen[ent.geomKey] = true;
                targets.push({ key: ent.geomKey, kind: ent.kind, gridInfo: ent.gridInfo || '', levelName: ent.level || '', label: (ent.kind === 'column' ? 'Col ' : 'Beam ') + (ent.gridInfo || ('#' + ent.id)) + ' (' + (ent.level || '') + ')' });
            }
        });

        if (targets.length === 0) return;
        push3DUndoSnapshot('Set BETA=' + angle + '° on ' + targets.length + ' member(s)');

        targets.forEach(function (t) {
            var entry = { key: t.key, beta: angle, kind: t.kind, gridInfo: t.gridInfo, levelName: t.levelName, label: t.label };
            if (indexByKey[t.key] !== undefined) {
                list[indexByKey[t.key]] = entry;
            } else {
                indexByKey[t.key] = list.length;
                list.push(entry);
            }
        });

        ensureModelGenerated();
        renderOverviewStats();
        renderBetaOverridesList();
        if (ThreePreview.initialized) {
            ThreePreview.updateModel(state.project, state.lastResult, true);
        }
        showToast('Applied BETA = ' + angle + '° to ' + targets.length + ' member(s) in 3D & STAAD.', 'success');
    }

    function resetBetaForSelected() {
        var selected = ThreePreview.initialized ? ThreePreview.getSelectedMembers() : [];
        if (selected.length === 0) return;
        var keySet = Object.create(null);
        selected.forEach(function (ent) { if (ent.geomKey) keySet[ent.geomKey] = true; });
        var curList = state.project.options.memberBetaOverrides || [];
        var matches = curList.filter(function (ov) { return ov && keySet[ov.key]; }).length;
        if (matches === 0) {
            showToast('No custom overrides on selected members.', 'info');
            return;
        }
        push3DUndoSnapshot('Reset orientation on ' + matches + ' member(s)');
        state.project.options.memberBetaOverrides = curList.filter(function (ov) {
            return !(ov && keySet[ov.key]);
        });
        ensureModelGenerated();
        renderBetaOverridesList();
        if (ThreePreview.initialized) ThreePreview.updateModel(state.project, state.lastResult, true);
        showToast('Reset orientation on ' + matches + ' member(s) to default.', 'info');
    }

    function removeSelectedMembers() {
        var selected = ThreePreview.initialized ? ThreePreview.getSelectedMembers() : [];
        var selectedPlates = ThreePreview.initialized ? ThreePreview.getSelectedPlates() : [];
        if (selected.length === 0 && selectedPlates.length === 0) return;
        if (!Array.isArray(state.project.options.excludedMemberItems)) {
            state.project.options.excludedMemberItems = [];
        }
        if (!Array.isArray(state.project.options.excludedPlateItems)) {
            state.project.options.excludedPlateItems = [];
        }
        var list = state.project.options.excludedMemberItems;
        var pList = state.project.options.excludedPlateItems;
        var existingKeys = Object.create(null);
        list.forEach(function (it) { if (it && it.key) existingKeys[it.key] = true; });
        var existingPlateKeys = Object.create(null);
        pList.forEach(function (it) { if (it && it.key) existingPlateKeys[it.key] = true; });

        var removeStack = Boolean($('opt-delete-col-stack') && $('opt-delete-col-stack').checked);
        var toAdd = [];
        selected.forEach(function (ent) {
            if (removeStack && ent.kind === 'column' && ent.gridInfo && state.lastResult && state.lastResult.model) {
                state.lastResult.model.members.forEach(function (m) {
                    if (m.kind === 'column' && m.gridInfo === ent.gridInfo && m.geomKey && !existingKeys[m.geomKey]) {
                        existingKeys[m.geomKey] = true;
                        toAdd.push({ key: m.geomKey, kind: m.kind, gridInfo: m.gridInfo, levelName: m.levelName, section: m.dimXMm + '×' + m.dimZMm + ' mm', label: 'Column ' + m.gridInfo + ' (' + m.levelName + ')' });
                    }
                });
            } else if (ent.geomKey && !existingKeys[ent.geomKey]) {
                existingKeys[ent.geomKey] = true;
                toAdd.push({ key: ent.geomKey, kind: ent.kind, gridInfo: ent.gridInfo || '', levelName: ent.level || '', section: ent.section || '', label: (ent.kind === 'column' ? 'Col ' : 'Beam ') + (ent.gridInfo || ('#' + ent.id)) + ' (' + (ent.level || '') + ')' });
            }
        });
        var platesToAdd = [];
        selectedPlates.forEach(function (pl) {
            if (pl.geomKey && !existingPlateKeys[pl.geomKey]) {
                existingPlateKeys[pl.geomKey] = true;
                platesToAdd.push({
                    key: pl.geomKey,
                    label: 'Plate #' + pl.id + ' (' + (pl.bay || pl.level || 'Slab') + ')',
                    levelName: pl.level || '',
                    thickness: pl.thickness || ''
                });
            }
        });

        var totalRemove = toAdd.length + platesToAdd.length;
        if (totalRemove === 0) return;
        var freedBeamPtsSelM = [];
        var selRmToM = (state.project.lengthUnit === 'MILLIMETER') ? 0.001 : 1.0;
        if (state.lastResult && state.lastResult.model) {
            var srm = state.lastResult.model;
            toAdd.forEach(function (item) {
                if (item.kind === 'column') return;
                var rm = (srm.members || []).find(function (m) { return m.geomKey === item.key; });
                if (!rm) return;
                var na = srm.nodeById[rm.n1], nb = srm.nodeById[rm.n2];
                if (na) freedBeamPtsSelM.push({ x: na.x * selRmToM, y: na.y * selRmToM, z: na.z * selRmToM });
                if (nb) freedBeamPtsSelM.push({ x: nb.x * selRmToM, y: nb.y * selRmToM, z: nb.z * selRmToM });
            });
        }
        push3DUndoSnapshot('Remove ' + totalRemove + ' selected item(s)');
        toAdd.forEach(function (item) { list.push(item); });
        platesToAdd.forEach(function (item) { pList.push(item); });

        ensureModelGenerated();
        var autoMergedSelCols = autoMergeFreedColumnsAfterBeamDelete(freedBeamPtsSelM);
        renderOverviewStats();
        renderRemovedMembersList();
        renderRemovedPlatesList();
        renderCustomBeamsList();
        renderEntityInspector(null);
        if (ThreePreview.initialized) {
            ThreePreview.clearSelection();
            ThreePreview.updateModel(state.project, state.lastResult, true);
        }
        var summaryParts = [];
        if (toAdd.length) summaryParts.push(toAdd.length + ' member(s)');
        if (platesToAdd.length) summaryParts.push(platesToAdd.length + ' slab(s)');
        var mcSelNote = autoMergedSelCols > 0 ? (' (auto-merged ' + autoMergedSelCols + ' col(s))') : '';
        showToast('Removed ' + summaryParts.join(' and ') + mcSelNote + ' from 3D & STAAD model. (Ctrl+Z to undo)', 'info');
    }

    function getBayCurrentSecState(bayKey) {
        var bInfo = MemberGenerator.parseBayKey(bayKey, state.project.lengthUnit);
        if (!bInfo) return null;
        var opt = state.project.options || {};
        var isMM = (state.project.lengthUnit === 'MILLIMETER');
        var toM = isMM ? 0.001 : 1.0;
        var mToU = isMM ? 1000.0 : 1.0;
        var dec = isMM ? 1 : 4;
        var bayObj = {
            x1: bInfo.x1, x2: bInfo.x2, z1: bInfo.z1, z2: bInfo.z2,
            dx: Geometry.round(bInfo.x2 - bInfo.x1, dec),
            dz: Geometry.round(bInfo.z2 - bInfo.z1, dec)
        };
        var ovDir = (opt.baySecDirOverrides && opt.baySecDirOverrides[bayKey]) || null;
        var bayOv = (opt.baySecOverrides && opt.baySecOverrides[bayKey]) || null;

        // Detect if this bay belongs to a raised zone (use its secDir/secCount as fallback)
        var arr = opt.beamArrangement;
        var cnt = opt.secondaryCountPerBay;
        var rzs = opt.raisedZones || [];
        for (var r = 0; r < rzs.length; r++) {
            var rz = rzs[r];
            if (rz && isFinite(Number(rz.elevation)) && Math.abs(Number(rz.elevation) - bInfo.elev) < (isMM ? 5 : 0.005)) {
                if (rz.secDir) arr = rz.secDir;
                if (rz.secCount !== undefined) cnt = rz.secCount;
                break;
            }
        }
        // Detect actual level category for accurate auto IS 456 evaluation (never hardcode 'floor')
        var matchedLvObj = (state.lastResult && state.lastResult.grid && Array.isArray(state.lastResult.grid.activeLevels))
            ? state.lastResult.grid.activeLevels.find(function (l) { return Math.abs(l.elevation - bInfo.elev) < (isMM ? 5 : 0.005); })
            : null;
        var lvForAuto = matchedLvObj || { id: '', name: '', category: 'floor', elevation: bInfo.elev, hasSlab: true };
        var autoEval = (arr === 'sec_auto_is456' && !bayOv && typeof MemberGenerator.evaluateAutoSecondaryBay === 'function')
            ? MemberGenerator.evaluateAutoSecondaryBay(bayObj, lvForAuto, state.project, state.project.lengthUnit)
            : null;
        var plan = MemberGenerator.getBaySecondaryPlan(bayObj, arr, cnt, dec, ovDir, bayOv, state.project.lengthUnit, autoEval);
        var dir = plan.dir || 'X';
        var stationsU = (dir === 'X') ? plan.zStations.slice() : plan.xStations.slice();
        var stationsM = stationsU.map(function (v) { return Geometry.round(v * toM, 4); });
        var crossBeamsM = (bayOv && Array.isArray(bayOv.crossBeams))
            ? JSON.parse(JSON.stringify(bayOv.crossBeams))
            : [];
        return {
            bayKey: bayKey,
            bay: bayObj,
            elev: bInfo.elev,
            dir: dir,
            stationsU: stationsU,
            stationsM: stationsM,
            crossBeamsM: crossBeamsM,
            toM: toM, mToU: mToU, dec: dec, isMM: isMM
        };
    }

    function openAddSecBeamModal(items) {
        var secItems = (items || []).filter(function (x) { return x && x.kind === 'secondary_beam' && x.bayKey; });
        if (secItems.length === 0) {
            showToast('Select a secondary beam in the 3D view first.', 'warning');
            return;
        }
        var bayKey = secItems[0].bayKey;
        var st = getBayCurrentSecState(bayKey);
        if (!st) { showToast('Could not resolve bay geometry.', 'warning'); return; }
        var u = Geometry.unitShort(state.project.lengthUnit);
        var axis = (st.dir === 'X') ? 'Z' : 'X';       // position axis for parallel secondary beams
        var spanAxis = (st.dir === 'X') ? 'X' : 'Z';   // span axis for parallel beams (position axis for cross beams)
        var loBound = (st.dir === 'X') ? st.bay.z1 : st.bay.x1;
        var hiBound = (st.dir === 'X') ? st.bay.z2 : st.bay.x2;
        var spanLo = (st.dir === 'X') ? st.bay.x1 : st.bay.z1;
        var spanHi = (st.dir === 'X') ? st.bay.x2 : st.bay.z2;

        // Ordered boundary lines along `axis` (main edge -> SB-1 -> SB-2 -> ... -> main edge)
        var lines = [{ label: 'Main Beam (' + axis + ' = ' + loBound + ' ' + u + ')', coordU: loBound, isSec: false }];
        st.stationsU.forEach(function (su, i) {
            lines.push({ label: 'SB-' + (i + 1) + ' (' + axis + ' = ' + su + ' ' + u + ')', coordU: su, isSec: true });
        });
        lines.push({ label: 'Main Beam (' + axis + ' = ' + hiBound + ' ' + u + ')', coordU: hiBound, isSec: false });

        // Pre-select pair if user selected 2 parallel secondary beams in the same bay
        var selParPos = [];
        secItems.forEach(function (it) {
            if (it.bayKey === bayKey && it.secRole !== 'cross' && it.secPos !== null && it.secPos !== undefined) {
                var exists = selParPos.some(function (v) { return Math.abs(v - Number(it.secPos)) < (st.isMM ? 5 : 0.005); });
                if (!exists) selParPos.push(Number(it.secPos));
            }
        });
        selParPos.sort(function (a, b) { return a - b; });
        var defFromIdx = 0, defToIdx = Math.min(1, lines.length - 1);
        if (selParPos.length >= 2) {
            var iA = lines.findIndex(function (l) { return Math.abs(l.coordU - selParPos[0]) < (st.isMM ? 5 : 0.005); });
            var iB = lines.findIndex(function (l) { return Math.abs(l.coordU - selParPos[1]) < (st.isMM ? 5 : 0.005); });
            if (iA >= 0 && iB > iA) { defFromIdx = iA; defToIdx = iB; }
        } else if (selParPos.length === 1) {
            var iOne = lines.findIndex(function (l) { return Math.abs(l.coordU - selParPos[0]) < (st.isMM ? 5 : 0.005); });
            if (iOne >= 0) {
                defFromIdx = iOne;
                defToIdx = Math.min(lines.length - 1, iOne + 1);
            }
        } else if (lines.length >= 4) {
            defFromIdx = 1; defToIdx = 2; // default between SB-1 and SB-2
        }

        var fromOpts = lines.slice(0, lines.length - 1).map(function (l, i) {
            return '<option value="' + i + '"' + (i === defFromIdx ? ' selected' : '') + '>' + escHtml(l.label) + '</option>';
        }).join('');
        var toOpts = lines.map(function (l, i) {
            return '<option value="' + i + '"' + (i === defToIdx ? ' selected' : '') + '>' + escHtml(l.label) + '</option>';
        }).join('');
        var defMidPos = Geometry.round((lines[defFromIdx].coordU + lines[defToIdx].coordU) / 2, st.dec);
        var defCrossPos = Geometry.round((spanLo + spanHi) / 2, st.dec);

        showModal(
            'Add Secondary Beam Between Beams',
            '<p style="margin:0 0 10px;font-size:12.5px;">Bay at <strong>Y = ' + st.elev + ' ' + u + '</strong> · X: <code>' + st.bay.x1 + '–' + st.bay.x2 + '</code> · Z: <code>' + st.bay.z1 + '–' + st.bay.z2 + '</code> · Main sec. dir: <strong>' + st.dir + '</strong> (' + st.stationsU.length + ' beam' + (st.stationsU.length === 1 ? '' : 's') + ')</p>' +
            '<div class="field mb-2"><label>Beam Type</label>' +
                '<select id="sb-add-mode">' +
                    '<option value="parallel">Along ' + st.dir + ' — Parallel Secondary Beam (inserted between two lines)</option>' +
                    '<option value="cross">Along ' + spanAxis + ' — Cross / Perpendicular Secondary Beam (spans between two beams)</option>' +
                '</select>' +
            '</div>' +
            '<div class="rz-group-box mb-2">' +
                '<div class="rz-group-header"><span>Select Boundary Beams (along ' + axis + ')</span></div>' +
                '<div class="rz-fields-row">' +
                    '<div class="field" style="flex:1;"><label>From Beam</label><select id="sb-from-idx">' + fromOpts + '</select></div>' +
                    '<div class="field" style="flex:1;"><label>To Beam</label><select id="sb-to-idx">' + toOpts + '</select></div>' +
                '</div>' +
            '</div>' +
            '<div class="rz-group-box mb-2" id="sb-par-box">' +
                '<div class="rz-group-header"><span>Parallel Beam Placement (along ' + st.dir + ')</span></div>' +
                '<div class="rz-fields-row">' +
                    '<div class="field"><label>How Many Beams</label><input type="number" id="sb-par-count" min="1" max="10" value="1"></div>' +
                    '<div class="field" style="flex:1;"><label>Exact ' + axis + ' Position (' + u + ', when count = 1 &amp; custom)</label><input type="number" step="0.01" id="sb-par-pos" value="' + defMidPos + '" disabled></div>' +
                '</div>' +
                '<label class="checkbox-row" style="font-size:11.5px;margin-top:6px;"><input type="checkbox" id="sb-par-equal"><span>Re-space all parallel secondary beams equally between the main grids (leave unchecked to keep existing beams fixed)</span></label>' +
                '<div id="sb-par-preview" style="font-size:11px;color:#0f766e;font-weight:600;margin-top:4px;"></div>' +
            '</div>' +
            '<div class="rz-group-box mb-2" id="sb-cross-box" style="display:none;">' +
                '<div class="rz-group-header"><span>Cross Beam Placement (runs along ' + spanAxis + ')</span></div>' +
                '<div class="rz-fields-row">' +
                    '<div class="field"><label>' + spanAxis + ' Position (' + u + ')</label><input type="number" step="0.01" id="sb-cross-pos" value="' + defCrossPos + '"></div>' +
                    '<div class="field"><label>Width (mm, opt.)</label><input type="number" id="sb-cross-w" placeholder="Default"></div>' +
                    '<div class="field"><label>Depth (mm, opt.)</label><input type="number" id="sb-cross-d" placeholder="Default"></div>' +
                '</div>' +
                '<div style="font-size:11px;color:var(--text-muted);margin-top:4px;">Valid ' + spanAxis + ' range: strictly between <strong>' + spanLo + '</strong> and <strong>' + spanHi + ' ' + u + '</strong>. Automatically splits boundary beams &amp; aligns slab plates.</div>' +
            '</div>',
            [
                { label: 'Cancel', cls: 'btn' },
                {
                    label: 'Add to 3D & STAAD',
                    cls: 'btn btn-primary',
                    onClick: function () {
                        var mode = $('sb-add-mode').value;
                        var i1 = parseInt($('sb-from-idx').value, 10);
                        var i2 = parseInt($('sb-to-idx').value, 10);
                        if (isNaN(i1) || isNaN(i2) || i1 === i2) {
                            showToast('Choose two distinct boundary beams.', 'warning');
                            return;
                        }
                        var cA = Math.min(lines[i1].coordU, lines[i2].coordU);
                        var cB = Math.max(lines[i1].coordU, lines[i2].coordU);
                        var minGapU = st.isMM ? 50 : 0.05;

                        if (!state.project.options.baySecOverrides || typeof state.project.options.baySecOverrides !== 'object') {
                            state.project.options.baySecOverrides = {};
                        }
                        var nextStationsM = st.stationsM.slice();
                        var nextCrossM = st.crossBeamsM.slice();

                        if (mode === 'parallel') {
                            var cnt = Math.max(1, Math.min(10, parseInt($('sb-par-count').value, 10) || 1));
                            var doEqualAll = Boolean($('sb-par-equal') && $('sb-par-equal').checked);
                            var mainLoU = (st.dir === 'X') ? st.bay.z1 : st.bay.x1;
                            var mainHiU = (st.dir === 'X') ? st.bay.z2 : st.bay.x2;
                            var finalStationsM;
                            var addedCnt = cnt;
                            if (doEqualAll) {
                                var totalPar = Math.min(12, st.stationsM.length + cnt);
                                addedCnt = totalPar - st.stationsM.length;
                                if (addedCnt <= 0) {
                                    showToast('Maximum parallel secondary beams reached in this bay.', 'warning');
                                    return;
                                }
                                finalStationsM = [];
                                for (var eq = 1; eq <= totalPar; eq++) {
                                    var eqU = mainLoU + ((mainHiU - mainLoU) * eq) / (totalPar + 1);
                                    finalStationsM.push(Geometry.round(eqU * st.toM, 4));
                                }
                                push3DUndoSnapshot('Add ' + addedCnt + ' parallel secondary beam(s) (equally spaced)');
                            } else {
                                var toInsertU = [];
                                if (cnt === 1) {
                                    var pVal = Number($('sb-par-pos').value);
                                    if (!isFinite(pVal) || pVal <= cA + minGapU || pVal >= cB - minGapU) {
                                        showToast('Position must lie strictly between ' + cA + ' and ' + cB + ' ' + u + '.', 'warning');
                                        return;
                                    }
                                    toInsertU.push(pVal);
                                } else {
                                    for (var k = 1; k <= cnt; k++) {
                                        toInsertU.push(Geometry.round(cA + ((cB - cA) * k) / (cnt + 1), st.dec));
                                    }
                                }
                                // Prevent overlapping existing station
                                var dup = toInsertU.some(function (nv) {
                                    return st.stationsU.some(function (ev) { return Math.abs(ev - nv) < minGapU; });
                                });
                                if (dup) {
                                    showToast('Too close to an existing secondary beam (min spacing ' + minGapU + ' ' + u + ').', 'warning');
                                    return;
                                }
                                push3DUndoSnapshot('Add ' + toInsertU.length + ' parallel secondary beam(s)');
                                finalStationsM = nextStationsM;
                                toInsertU.forEach(function (nv) { finalStationsM.push(Geometry.round(nv * st.toM, 4)); });
                                finalStationsM.sort(function (a, b) { return a - b; });
                                addedCnt = toInsertU.length;
                            }
                            state.project.options.baySecOverrides[bayKey] = {
                                dir: st.dir,
                                stationsM: finalStationsM,
                                crossBeams: nextCrossM
                            };
                            ensureModelGenerated();
                            renderOverviewStats();
                            renderBaySecOverridesList();
                            renderEntityInspector(null);
                            if (ThreePreview.initialized) { ThreePreview.clearSelection(); ThreePreview.updateModel(state.project, state.lastResult, true); }
                            showToast('Added ' + addedCnt + ' parallel secondary beam(s) along ' + st.dir + (doEqualAll ? (' (' + finalStationsM.length + ' total, equally spaced)') : '') + '. (Ctrl+Z to undo)', 'success');
                        } else {
                            var cxU = Number($('sb-cross-pos').value);
                            if (!isFinite(cxU) || cxU <= spanLo + minGapU || cxU >= spanHi - minGapU) {
                                showToast('Cross beam ' + spanAxis + ' position must be between ' + spanLo + ' and ' + spanHi + ' ' + u + '.', 'warning');
                                return;
                            }
                            var wVal = Number($('sb-cross-w').value);
                            var dVal = Number($('sb-cross-d').value);
                            push3DUndoSnapshot('Add cross secondary beam along ' + spanAxis);
                            nextCrossM.push({
                                id: InputManager.uid('csb'),
                                dir: spanAxis,
                                posM: Geometry.round(cxU * st.toM, 4),
                                startM: Geometry.round(cA * st.toM, 4),
                                endM: Geometry.round(cB * st.toM, 4),
                                widthMm: (isFinite(wVal) && wVal > 0) ? wVal : null,
                                depthMm: (isFinite(dVal) && dVal > 0) ? dVal : null
                            });
                            state.project.options.baySecOverrides[bayKey] = {
                                dir: st.dir,
                                stationsM: nextStationsM,
                                crossBeams: nextCrossM
                            };
                            ensureModelGenerated();
                            renderOverviewStats();
                            renderBaySecOverridesList();
                            renderEntityInspector(null);
                            if (ThreePreview.initialized) { ThreePreview.clearSelection(); ThreePreview.updateModel(state.project, state.lastResult, true); }
                            showToast('Added cross secondary beam along ' + spanAxis + ' at ' + cxU + ' ' + u + '. (Ctrl+Z to undo)', 'success');
                        }
                    }
                }
            ]
        );

        // Live toggle & midpoint refresh inside modal
        function syncModalMid() {
            var a = parseInt($('sb-from-idx').value, 10);
            var b = parseInt($('sb-to-idx').value, 10);
            if (!isNaN(a) && !isNaN(b) && a !== b && lines[a] && lines[b]) {
                $('sb-par-pos').value = Geometry.round((lines[a].coordU + lines[b].coordU) / 2, st.dec);
            }
            syncParPreview();
        }
        function syncParPreview() {
            var eqCb = $('sb-par-equal'), posInp = $('sb-par-pos'), pv = $('sb-par-preview');
            var cnt = Math.max(1, Math.min(10, parseInt($('sb-par-count').value, 10) || 1));
            var eq = Boolean(eqCb && eqCb.checked);
            if (posInp) posInp.disabled = (eq || cnt > 1);
            if (!pv) return;
            var mainLoU = (st.dir === 'X') ? st.bay.z1 : st.bay.x1;
            var mainHiU = (st.dir === 'X') ? st.bay.z2 : st.bay.x2;
            if (eq) {
                var tot = Math.min(12, st.stationsM.length + cnt);
                var coords = [];
                for (var eqi = 1; eqi <= tot; eqi++) coords.push(Geometry.round(mainLoU + ((mainHiU - mainLoU) * eqi) / (tot + 1), st.dec));
                var stepU = Geometry.round((mainHiU - mainLoU) / (tot + 1), st.dec);
                pv.textContent = '→ ' + tot + ' total beam(s) equally spaced every ' + stepU + ' ' + u + ' at ' + axis + ' = ' + coords.join(', ') + ' ' + u;
            } else {
                pv.textContent = (cnt > 1)
                    ? 'Beams will be spaced equally between the two selected boundary beams.'
                    : 'Single beam inserted at the exact ' + axis + ' coordinate above.';
            }
        }
        $('sb-add-mode').onchange = function () {
            var isCross = ($('sb-add-mode').value === 'cross');
            $('sb-par-box').style.display = isCross ? 'none' : 'block';
            $('sb-cross-box').style.display = isCross ? 'block' : 'none';
        };
        if ($('sb-par-equal')) $('sb-par-equal').onchange = syncParPreview;
        if ($('sb-par-count')) $('sb-par-count').oninput = syncParPreview;
        $('sb-from-idx').onchange = syncModalMid;
        $('sb-to-idx').onchange = syncModalMid;
        syncParPreview();
    }

    function shiftSelectedSecondaryBeams(axis, deltaUnit, explicitItems) {
        var items = (explicitItems || (ThreePreview.initialized ? ThreePreview.getSelectedMembers() : []))
            .filter(function (x) { return x && x.kind === 'secondary_beam' && x.bayKey; });
        if (items.length === 0) {
            showToast('Select one or more secondary beams in the 3D view first.', 'warning');
            return;
        }
        if (!isFinite(deltaUnit) || Math.abs(deltaUnit) < 1e-6) {
            showToast('Enter a non-zero shift distance.', 'warning');
            return;
        }
        var u = Geometry.unitShort(state.project.lengthUnit);
        var isMM = (state.project.lengthUnit === 'MILLIMETER');
        var toM = isMM ? 0.001 : 1.0;
        var minGapM = 0.05;
        var deltaM = deltaUnit * toM;

        if (!state.project.options.baySecOverrides || typeof state.project.options.baySecOverrides !== 'object') {
            state.project.options.baySecOverrides = {};
        }

        // Deduplicate targets by bay + role + (secId for cross, rounded posM for parallel)
        var opsByBay = Object.create(null);
        var seenOp = Object.create(null);
        var totalOps = 0;

        items.forEach(function (it) {
            var bk = it.bayKey;
            if (!opsByBay[bk]) opsByBay[bk] = { parPosM: [], crossIds: [] };
            if (it.secRole === 'cross' && it.secId) {
                var ck = bk + '|C|' + it.secId;
                if (!seenOp[ck]) {
                    seenOp[ck] = true;
                    opsByBay[bk].crossIds.push(it.secId);
                    totalOps++;
                }
            } else if (it.secPos !== null && it.secPos !== undefined) {
                // Only parallel beams perpendicular to shift axis can shift laterally
                if ((it.direction === 'X' && axis !== 'Z') || (it.direction === 'Z' && axis !== 'X')) return;
                var pm = Geometry.round(Number(it.secPos) * toM, 4);
                var pk = bk + '|P|' + pm.toFixed(4);
                if (!seenOp[pk]) {
                    seenOp[pk] = true;
                    opsByBay[bk].parPosM.push(pm);
                    totalOps++;
                }
            }
        });

        if (totalOps === 0) {
            showToast('Selected beam(s) cannot shift along ' + axis + '. Flip direction (X ↔ Z) or shift along the perpendicular axis.', 'warning');
            return;
        }

        // Validate & compute new baySecOverrides before committing
        var staged = {};
        var errMsg = '';
        var movedSummary = '';
        Object.keys(opsByBay).forEach(function (bk) {
            if (errMsg) return;
            var st = getBayCurrentSecState(bk);
            if (!st) return;
            var op = opsByBay[bk];
            var bx1M = st.bay.x1 * toM, bx2M = st.bay.x2 * toM;
            var bz1M = st.bay.z1 * toM, bz2M = st.bay.z2 * toM;
            var nextStations = st.stationsM.slice();
            var nextCross = st.crossBeamsM.slice();

            if (op.parPosM.length > 0) {
                var loM = (st.dir === 'X') ? bz1M : bx1M;
                var hiM = (st.dir === 'X') ? bz2M : bx2M;
                var movingIdxSet = Object.create(null);
                op.parPosM.forEach(function (pm) {
                    var best = -1, bestD = 0.015;
                    for (var i = 0; i < nextStations.length; i++) {
                        var d = Math.abs(nextStations[i] - pm);
                        if (d < bestD) { bestD = d; best = i; }
                    }
                    if (best >= 0) movingIdxSet[best] = true;
                });
                var movingIndices = Object.keys(movingIdxSet).map(Number);
                if (movingIndices.length === 0) return;

                var proposed = nextStations.slice();
                for (var mi = 0; mi < movingIndices.length; mi++) {
                    var idx = movingIndices[mi];
                    var np = Geometry.round(proposed[idx] + deltaM, 4);
                    if (np <= loM + minGapM || np >= hiM - minGapM) {
                        errMsg = 'Cannot shift outside bay bounds (' + Geometry.round(loM * st.mToU, st.dec) + ' to ' + Geometry.round(hiM * st.mToU, st.dec) + ' ' + u + ').';
                        return;
                    }
                    proposed[idx] = np;
                    movedSummary = axis + ' = ' + Geometry.fmtNum(np * st.mToU, 3) + ' ' + u;
                }
                // Check minimum clearance between any two parallel secondary beams
                var sortedCheck = proposed.slice().sort(function (a, b) { return a - b; });
                for (var si = 0; si < sortedCheck.length - 1; si++) {
                    if (sortedCheck[si + 1] - sortedCheck[si] < minGapM) {
                        errMsg = 'Cannot overlap another secondary beam (min clearance ' + (isMM ? '50 mm' : '0.05 m') + ').';
                        return;
                    }
                }
                nextStations = sortedCheck;
            }

            if (op.crossIds.length > 0) {
                op.crossIds.forEach(function (cid) {
                    var cb = nextCross.find(function (c) { return c.id === cid; });
                    if (!cb) return;
                    var isPerpShift = (cb.dir === 'Z' && axis === 'X') || (cb.dir === 'X' && axis === 'Z');
                    if (isPerpShift) {
                        var cLo = (cb.dir === 'Z') ? bx1M : bz1M;
                        var cHi = (cb.dir === 'Z') ? bx2M : bz2M;
                        var nPos = Geometry.round(cb.posM + deltaM, 4);
                        if (nPos <= cLo + minGapM || nPos >= cHi - minGapM) {
                            errMsg = 'Cannot shift cross beam outside bay bounds.';
                            return;
                        }
                        cb.posM = nPos;
                        movedSummary = axis + ' = ' + Geometry.fmtNum(nPos * st.mToU, 3) + ' ' + u;
                    } else {
                        var sLo = (cb.dir === 'Z') ? bz1M : bx1M;
                        var sHi = (cb.dir === 'Z') ? bz2M : bx2M;
                        var nS1 = Geometry.round(cb.startM + deltaM, 4);
                        var nS2 = Geometry.round(cb.endM + deltaM, 4);
                        if (nS1 < sLo - 1e-4 || nS2 > sHi + 1e-4) {
                            errMsg = 'Cannot shift cross beam endpoints outside bay bounds.';
                            return;
                        }
                        cb.startM = nS1;
                        cb.endM = nS2;
                        movedSummary = axis + ' [' + Geometry.fmtNum(nS1 * st.mToU, 3) + '–' + Geometry.fmtNum(nS2 * st.mToU, 3) + '] ' + u;
                    }
                });
            }

            staged[bk] = { dir: st.dir, stationsM: nextStations, crossBeams: nextCross };
        });

        if (errMsg) {
            showToast(errMsg, 'warning');
            return;
        }
        var bayKeys = Object.keys(staged);
        if (bayKeys.length === 0) return;
        push3DUndoSnapshot('Shift secondary beam(s) along ' + axis + ' by ' + (deltaUnit > 0 ? '+' : '') + deltaUnit + ' ' + u);
        bayKeys.forEach(function (bk) { state.project.options.baySecOverrides[bk] = staged[bk]; });

        ensureModelGenerated();
        renderOverviewStats();
        renderBaySecOverridesList();
        renderEntityInspector(null);
        if (ThreePreview.initialized) {
            ThreePreview.clearSelection();
            ThreePreview.updateModel(state.project, state.lastResult, true);
        }
        showToast('Moved secondary beam(s) to ' + (movedSummary || (axis + ' shifted')) + '. (Ctrl+Z to undo)', 'success');
    }

    function renderBaySecOverridesList() {
        var ovs = (state.project.options && state.project.options.baySecOverrides) || {};
        var keys = Object.keys(ovs);
        var cntEl = $('bay-sec-ov-count');
        var listEl = $('bay-sec-ov-list');
        var resetBtn = $('btn-3d-reset-all-sec-ov');
        if (cntEl) cntEl.textContent = keys.length;
        if (resetBtn) resetBtn.disabled = (keys.length === 0);
        if (!listEl) return;
        if (keys.length === 0) {
            listEl.innerHTML = 'None customized.';
            return;
        }
        listEl.innerHTML = keys.map(function (k) {
            var ov = ovs[k];
            var pCnt = (ov && Array.isArray(ov.stationsM)) ? ov.stationsM.length : 0;
            var cCnt = (ov && Array.isArray(ov.crossBeams)) ? ov.crossBeams.length : 0;
            var parts = k.split('|');
            var desc = parts.length === 5 ? ('Y=' + Number(parts[0]) + ' [' + Number(parts[1]) + '–' + Number(parts[3]) + '×' + Number(parts[2]) + '–' + Number(parts[4]) + ']') : k;
            return '<div class="removed-mem-item">' +
                '<span>' + escHtml(desc) + ' (' + pCnt + ' par' + (cCnt ? (', ' + cCnt + ' cross') : '') + ')</span>' +
                '<button class="btn btn-sm" style="padding:1px 6px;font-size:11px;" data-bay-sec-reset="' + escHtml(k) + '" title="Reset bay secondary beams">↩</button>' +
                '</div>';
        }).join('');
        listEl.querySelectorAll('[data-bay-sec-reset]').forEach(function (btn) {
            btn.onclick = function () {
                var bk = btn.getAttribute('data-bay-sec-reset');
                push3DUndoSnapshot('Reset custom secondary beams in bay');
                delete state.project.options.baySecOverrides[bk];
                ensureModelGenerated();
                renderBaySecOverridesList();
                renderEntityInspector(null);
                if (ThreePreview.initialized) { ThreePreview.clearSelection(); ThreePreview.updateModel(state.project, state.lastResult, true); }
                showToast('Reset bay secondary beams to default layout.', 'info');
            };
        });
    }

    function flipSecondaryBeamDirection(items) {
        var secItems = (items || []).filter(function (x) { return x && x.kind === 'secondary_beam' && x.bayKey; });
        if (secItems.length === 0) {
            showToast('Select one or more secondary beams in the 3D view first.', 'warning');
            return;
        }
        if (!state.project.options.baySecDirOverrides || typeof state.project.options.baySecDirOverrides !== 'object') {
            state.project.options.baySecDirOverrides = {};
        }
        var ovs = state.project.options.baySecDirOverrides;
        var secOvs = state.project.options.baySecOverrides || {};
        var seenBay = Object.create(null);
        var flipped = 0;
        var changes = [];
        var clearedCross = 0;
        secItems.forEach(function (sb) {
            if (seenBay[sb.bayKey]) return;
            seenBay[sb.bayKey] = true;
            var curDir = sb.direction === 'Z' ? 'Z' : 'X';
            var nextDir = (curDir === 'X') ? 'Z' : 'X';
            if (sb.secRole === 'cross' && secOvs[sb.bayKey]) {
                nextDir = (secOvs[sb.bayKey].dir === 'X') ? 'Z' : 'X';
            }
            changes.push({ bayKey: sb.bayKey, nextDir: nextDir });
            flipped++;
        });
        if (flipped === 0) return;
        push3DUndoSnapshot('Flip secondary beam direction in ' + flipped + ' bay(s)');
        changes.forEach(function (ch) {
            ovs[ch.bayKey] = ch.nextDir;
            // If this bay has a custom secondary layout, rebuild stations evenly along new direction (keeping beam count!)
            if (secOvs[ch.bayKey]) {
                var st = getBayCurrentSecState(ch.bayKey);
                if (st) {
                    var cnt = Math.max(1, (secOvs[ch.bayKey].stationsM || []).length);
                    if (secOvs[ch.bayKey].crossBeams && secOvs[ch.bayKey].crossBeams.length) {
                        clearedCross += secOvs[ch.bayKey].crossBeams.length;
                    }
                    var loM = (ch.nextDir === 'X') ? (st.bay.z1 * st.toM) : (st.bay.x1 * st.toM);
                    var hiM = (ch.nextDir === 'X') ? (st.bay.z2 * st.toM) : (st.bay.x2 * st.toM);
                    var newSt = [];
                    for (var i = 1; i <= cnt; i++) {
                        newSt.push(Geometry.round(loM + ((hiM - loM) * i) / (cnt + 1), 4));
                    }
                    secOvs[ch.bayKey] = { dir: ch.nextDir, stationsM: newSt, crossBeams: [] };
                } else {
                    delete secOvs[ch.bayKey];
                }
            }
        });
        ensureModelGenerated();
        renderOverviewStats();
        renderBayDirOverridesList();
        renderBaySecOverridesList();
        renderEntityInspector(null);
        if (ThreePreview.initialized) {
            ThreePreview.clearSelection();
            ThreePreview.updateModel(state.project, state.lastResult, true);
        }
        showToast('Flipped secondary beam & slab layout (X ↔ Z) in ' + flipped + ' bay(s).' + (clearedCross ? ' (' + clearedCross + ' cross beam(s) cleared.)' : ' Model & STAAD updated.'), 'success');
    }

    function renderBayDirOverridesList() {
        var ovs = (state.project.options && state.project.options.baySecDirOverrides) || {};
        var keys = Object.keys(ovs);
        var cntEl = $('bay-dir-ov-count');
        var listEl = $('bay-dir-ov-list');
        var resetBtn = $('btn-3d-reset-all-sec-dir');
        if (cntEl) cntEl.textContent = keys.length;
        if (resetBtn) resetBtn.disabled = (keys.length === 0);
        if (!listEl) return;
        if (keys.length === 0) {
            listEl.innerHTML = 'None flipped.';
            return;
        }
        listEl.innerHTML = keys.map(function (k) {
            var parts = k.split('|');
            var desc = parts.length === 5 ? ('Y=' + Number(parts[0]) + ' [' + Number(parts[1]) + '–' + Number(parts[3]) + ' × ' + Number(parts[2]) + '–' + Number(parts[4]) + ']') : k;
            return '<div class="removed-mem-item">' +
                '<span>' + escHtml(desc) + ' → <strong>' + escHtml(ovs[k]) + '</strong></span>' +
                '<button class="btn btn-sm" style="padding:1px 6px;font-size:11px;" data-bay-reset="' + escHtml(k) + '" title="Reset bay direction">↩</button>' +
                '</div>';
        }).join('');
        listEl.querySelectorAll('[data-bay-reset]').forEach(function (btn) {
            btn.onclick = function () {
                var bk = btn.getAttribute('data-bay-reset');
                push3DUndoSnapshot('Reset bay secondary beam direction');
                delete state.project.options.baySecDirOverrides[bk];
                ensureModelGenerated();
                renderBayDirOverridesList();
                if (ThreePreview.initialized) ThreePreview.updateModel(state.project, state.lastResult, true);
                showToast('Reset bay secondary beam direction to default.', 'info');
            };
        });
    }

    function renderBetaOverridesList() {
        var list = (state.project.options && state.project.options.memberBetaOverrides) || [];
        var cntEl = $('beta-overrides-count');
        var listEl = $('beta-overrides-list');
        var resetAllBtn = $('btn-3d-reset-all-beta');
        if (cntEl) cntEl.textContent = list.length;
        if (resetAllBtn) resetAllBtn.disabled = (list.length === 0);
        if (!listEl) return;
        if (list.length === 0) {
            listEl.innerHTML = 'None set.';
            return;
        }
        listEl.innerHTML = list.map(function (ov, idx) {
            return '<div class="removed-mem-item">' +
                '<span>' + escHtml(ov.label || ov.key) + ' → <strong>' + ov.beta + '°</strong></span>' +
                '<button class="btn btn-sm" style="padding:1px 6px;font-size:11px;" data-beta-reset-idx="' + idx + '" title="Reset orientation">↩</button>' +
                '</div>';
        }).join('');
        listEl.querySelectorAll('[data-beta-reset-idx]').forEach(function (btn) {
            btn.onclick = function () {
                var i = parseInt(btn.getAttribute('data-beta-reset-idx'), 10);
                var target = state.project.options.memberBetaOverrides[i];
                push3DUndoSnapshot('Reset orientation for ' + (target ? target.label : 'member'));
                var ov = state.project.options.memberBetaOverrides.splice(i, 1)[0];
                ensureModelGenerated();
                renderBetaOverridesList();
                if (ThreePreview.initialized) ThreePreview.updateModel(state.project, state.lastResult, true);
                showToast('Reset orientation for ' + (ov ? ov.label : 'member') + '.', 'info');
            };
        });
    }

    function getActiveStdText() {
        return (typeof state.manualStdText === 'string')
            ? state.manualStdText
            : (state.lastResult ? state.lastResult.stdText : '');
    }

    function updateStaadEditStats(text) {
        var el = $('staad-edit-stats');
        if (!el) return;
        var lines = String(text || '').split(/\r?\n/);
        var longCnt = lines.filter(function (l) { return l.length > 79; }).length;
        el.textContent = lines.length + ' lines' + (longCnt > 0 ? (' · ' + longCnt + ' line(s) > 79 chars') : '');
    }

    // STAAD Command Preview (supports both syntax-highlighted view & manual text editing)
    function renderStaadPreview() {
        var res = state.lastResult;
        if (!res) return;

        var isManual = (typeof state.manualStdText === 'string');
        var activeText = getActiveStdText();
        var lines = activeText.split(/\r?\n/);

        var editBtn = $('btn-staad-edit-toggle');
        var revertBtn = $('btn-staad-revert');
        var codeEl = $('staad-code-output');
        var editorEl = $('staad-code-editor');
        var viewBar = $('staad-view-toolbar');
        var editBar = $('staad-edit-toolbar');

        if (editBtn) {
            editBtn.textContent = state.staadEditMode ? 'Done Editing (View Highlighted)' : 'Edit Manually';
            editBtn.classList.toggle('btn-warning', Boolean(state.staadEditMode));
            editBtn.classList.toggle('btn-primary', !state.staadEditMode);
        }
        if (revertBtn) revertBtn.style.display = isManual ? 'inline-flex' : 'none';

        var banner = $('staad-validation-banner');
        if (isManual) {
            var hasStaad = /^\s*STAAD\b/im.test(activeText);
            var hasFinish = /\bFINISH\s*$/im.test(activeText);
            var longCnt = lines.filter(function (l) { return l.length > 79; }).length;
            var warns = [];
            if (!hasStaad) warns.push('missing STAAD header');
            if (!hasFinish) warns.push('missing FINISH at end');
            if (longCnt > 0) warns.push(longCnt + ' line(s) exceed 79 chars');
            banner.innerHTML = '<div class="alert alert-warning"><div>✏️</div><div><strong>Manual Edit Mode Active (' + lines.length +
                ' lines):</strong> Copy and Download .STD use your manually edited commands. Changes made in Options/Loadings/Properties will <strong>not</strong> appear until you click <strong>Revert to Auto-Generated</strong>.' +
                (warns.length ? (' <strong>Check:</strong> ' + escHtml(warns.join(', ')) + '.') : '') +
                '</div></div>';
        } else if (res.validation.errors.length > 0) {
            banner.innerHTML = '<div class="alert alert-error"><div>🛑</div><div><strong>' + res.validation.errors.length +
                ' Error(s) Detected:</strong> Red comment lines mark missing sections in the preview below. Resolve all errors before using this file in STAAD.Pro.</div></div>';
        } else {
            banner.innerHTML = '<div class="alert alert-success"><div>✅</div><div><strong>Syntax Validated (' + res.lineCount +
                ' lines):</strong> Ready to copy or download as <code>.STD</code>.</div></div>';
        }

        if (state.staadEditMode && editorEl && codeEl) {
            viewBar.style.display = 'none';
            editBar.style.display = 'flex';
            codeEl.style.display = 'none';
            editorEl.style.display = 'block';
            if (editorEl.value !== activeText) editorEl.value = activeText;
            updateStaadEditStats(activeText);
            return;
        }

        if (viewBar) viewBar.style.display = 'flex';
        if (editBar) editBar.style.display = 'none';
        if (codeEl) codeEl.style.display = 'block';
        if (editorEl) editorEl.style.display = 'none';

        var query = ($('staad-search-input').value || '').trim().toLowerCase();
        state.searchMatches = [];
        var htmlParts = [];
        for (var i = 0; i < lines.length; i++) {
            var line = lines[i];
            var isErrLine = /\[MISSING\]|\[WARNING\]|\bERR:/.test(line);
            var isMatch = query && line.toLowerCase().indexOf(query) !== -1;
            if (isMatch) state.searchMatches.push(i);
            htmlParts.push('<div class="staad-line' + (isMatch ? ' highlight' : '') + (isErrLine ? ' error-line' : '') + '" id="std-line-' + i + '">' +
                '<span class="staad-ln">' + (i + 1) + '</span>' +
                '<span>' + StaadGenerator.highlightLine(line) + '</span></div>');
        }
        codeEl.innerHTML = htmlParts.join('');
        $('staad-search-count').textContent = query ? (state.searchMatches.length + ' match(es)') : (lines.length + ' lines');

        // Jump buttons (only shown when viewing auto-generated commands where section line numbers match)
        var jumps = $('staad-section-jumps');
        jumps.innerHTML = '';
        if (!isManual) {
            Object.keys(res.sectionLines || {}).forEach(function (sec) {
                var btn = document.createElement('button');
                btn.className = 'btn btn-sm';
                btn.style.cssText = 'background:#ffffff;color:#1d4ed8;border-color:#cbd5e1;padding:3px 7px;font-size:11px;';
                btn.textContent = sec;
                btn.onclick = function () {
                    var target = $('std-line-' + res.sectionLines[sec]);
                    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
                };
                jumps.appendChild(btn);
            });
        }
    }

    function jumpSearchMatch(delta) {
        if (state.searchMatches.length === 0) return;
        state.searchIdx = (state.searchIdx + delta + state.searchMatches.length) % state.searchMatches.length;
        var el = $('std-line-' + state.searchMatches[state.searchIdx]);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        $('staad-search-count').textContent = (state.searchIdx + 1) + ' / ' + state.searchMatches.length;
    }

    // Generate & Validate Tab
    function renderGenerateTab() {
        var res = state.lastResult;
        if (!res) return;
        var m = res.model;
        var colCnt = m.members.filter(function (x) { return x.kind === 'column'; }).length;
        var mbCnt = m.members.filter(function (x) { return x.kind === 'main_beam'; }).length;
        var sbCnt = m.members.filter(function (x) { return x.kind === 'secondary_beam'; }).length;
        $('gen-stats-grid').innerHTML =
            tile(m.nodes.length, 'Nodes') +
            tile(colCnt, 'Columns') +
            tile(mbCnt, 'Main Beams') +
            tile(sbCnt, 'Secondary Beams') +
            tile(m.plates.length, 'Slab Plates') +
            tile(m.supports.length, 'Supports') +
            tile(res.lineCount, 'STD Lines');

        $('val-err-count').textContent = res.validation.errors.length + ' Errors';
        $('val-warn-count').textContent = res.validation.warnings.length + ' Warnings';
        $('val-info-count').textContent = res.validation.info.length + ' Info';

        var all = res.validation.errors.concat(res.validation.warnings, res.validation.info);
        $('gen-validation-list').innerHTML = all.map(renderValidationItem).join('');
        wireValidationJumpButtons($('gen-validation-list'));

        $('btn-export-std-folder').disabled = !FileManager.dirHandle;
        $('btn-save-json-folder').disabled = !FileManager.dirHandle;
        updateFolderUI();
    }

    function updateFolderUI() {
        var hasDir = Boolean(FileManager.dirHandle && FileManager.dirName);
        var topBtn = $('btn-top-folder');
        if (topBtn) {
            topBtn.textContent = hasDir ? ('Folder: ' + FileManager.dirName) : 'Folder...';
            topBtn.title = hasDir
                ? ('Saving directly into "' + FileManager.dirName + '". Click to change folder.')
                : 'Select destination folder for saving .STD and .JSON files';
            topBtn.classList.toggle('btn-primary', hasDir);
        }
        var lbl = $('selected-folder-name');
        if (lbl) {
            lbl.textContent = hasDir
                ? ('Selected Folder: ' + FileManager.dirName)
                : 'Using standard browser download';
        }
        var jsonLbl = $('save-folder-status');
        if (jsonLbl) {
            jsonLbl.textContent = hasDir
                ? ('Active output folder: "' + FileManager.dirName + '" — Save/Download writes directly here.')
                : 'No output folder selected — using standard browser download.';
        }
        var clearBtn = $('btn-clear-folder');
        if (clearBtn) clearBtn.style.display = hasDir ? 'inline-flex' : 'none';
        var expFolderBtn = $('btn-export-std-folder');
        if (expFolderBtn) expFolderBtn.disabled = !hasDir;
        var jsonFolderBtn = $('btn-save-json-folder');
        if (jsonFolderBtn) jsonFolderBtn.disabled = !hasDir;

        var topDl = $('btn-top-download');
        if (topDl) topDl.textContent = hasDir ? 'Save .STD' : 'Download .STD';
        var footDl = $('btn-foot-download');
        if (footDl) footDl.textContent = hasDir ? ('Save STD → ' + FileManager.dirName) : 'Download STD File';
        var staadDl = $('btn-staad-download');
        if (staadDl) staadDl.textContent = hasDir ? ('Save .STD → ' + FileManager.dirName) : 'Download .STD File';
    }

    async function pickOutputFolder() {
        try {
            var name = await FileManager.pickFolder();
            updateFolderUI();
            showToast('Output folder selected: ' + name + '. All .STD and .JSON saves will go here.', 'success');
        } catch (err) {
            if (err && err.name === 'AbortError') return; // user cancelled dialog
            showModal(
                'Folder Selection Restricted by Browser',
                '<p>' + escHtml(err.message) + '</p>' +
                '<p><strong>Workarounds to choose your download folder on Windows:</strong></p>' +
                '<ul>' +
                '<li>Use <strong>Save As (Choose Folder)...</strong> if supported in your browser.</li>' +
                '<li>In <strong>Microsoft Edge</strong>: Settings → Downloads → turn ON <em>"Ask me what to do with each download"</em>.</li>' +
                '<li>In <strong>Google Chrome</strong>: Settings → Downloads → turn ON <em>"Ask where to save each file before downloading"</em>.</li>' +
                '</ul>',
                [{ label: 'OK', cls: 'btn btn-primary' }]
            );
        }
    }

    // DOCX Import Display
    function displayDocxReport(parsed) {
        state.lastDocxParsed = parsed;
        $('docx-import-results').style.display = 'block';

        var alerts = [];
        alerts.push('<div class="alert alert-info"><div>📄</div><div><strong>Parsed ' + parsed.matched.length +
            ' recognised parameter(s)</strong>, flagged <strong>' + parsed.missing.length +
            ' missing/unconfirmed item(s)</strong>, and kept <strong>' + parsed.unrecognised.length +
            ' unrecognised line(s)</strong> for manual review. Click <em>Apply Recognised Values to Project</em> to populate the forms.</div></div>');
        $('docx-summary-alerts').innerHTML = alerts.join('');

        $('docx-matched-table').querySelector('tbody').innerHTML = parsed.matched.map(function (m) {
            return '<tr><td><strong>' + escHtml(m.param) + '</strong></td><td>' + escHtml(m.value) + '</td><td class="text-mono" style="font-size:11px;">' + escHtml(m.source) + '</td></tr>';
        }).join('');

        $('docx-missing-table').querySelector('tbody').innerHTML = parsed.missing.map(function (m) {
            var cls = m.status === 'Missing' ? 'tag-red' : 'tag-amber';
            return '<tr><td><strong>' + escHtml(m.param) + '</strong></td><td><span class="tag ' + cls + '">' + escHtml(m.status) + '</span></td><td>' + escHtml(m.action) + '</td></tr>';
        }).join('');

        $('docx-notes-box').innerHTML = parsed.data.notes.length
            ? '<div class="alert alert-warning" style="margin-bottom:0;"><div>📝</div><div><strong>Document Engineering Notes:</strong><br>' + parsed.data.notes.map(escHtml).join('<br>') + '</div></div>'
            : '';

        $('docx-raw-lines').textContent = parsed.rawLines.join('\n');
        $('docx-unrecognised-lines').textContent = parsed.unrecognised.length ? parsed.unrecognised.join('\n') : '(None — every non-empty line was recognised.)';
    }

    async function handleDocxFile(file) {
        if (!file) return;
        var lower = String(file.name || '').toLowerCase();
        var isExcel = /\.(xlsx|xls|csv)$/i.test(lower);
        try {
            if (isExcel && typeof TemplateIO !== 'undefined') {
                var xls = await TemplateIO.parseExcelFile(file);
                var stXls = TemplateIO.parseStructuredTables(xls.tables);
                if (!stXls) {
                    throw new Error('Could not recognize template parameter columns in this Excel file. Please download the sample .xlsx template and keep Column A parameter names unchanged.');
                }
                displayDocxReport({
                    isStructured: true,
                    structured: stXls,
                    matched: stXls.matchedPreview,
                    missing: stXls.missingPreview,
                    unrecognised: []
                });
                showToast('Excel parsed locally (' + xls.source.toUpperCase() + '): ' + stXls.matchedPreview.length + ' parameters detected.', 'success');
                return;
            }
            // Word (.docx): try structured template parser first, fall back to legacy DocxImport
            var rawDoc = await DocxLibrary.parseFile(file);
            if (typeof TemplateIO !== 'undefined') {
                var stDoc = TemplateIO.parseStructuredTables(rawDoc.tables);
                if (stDoc) {
                    displayDocxReport({
                        isStructured: true,
                        structured: stDoc,
                        matched: stDoc.matchedPreview,
                        missing: stDoc.missingPreview,
                        unrecognised: []
                    });
                    showToast('Word template parsed locally: ' + stDoc.matchedPreview.length + ' parameters detected.', 'success');
                    return;
                }
            }
            var parsed = DocxImport.parseLines(rawDoc.lines);
            displayDocxReport(parsed);
            showToast('DOCX parsed locally: ' + parsed.matched.length + ' parameters detected.', 'success');
        } catch (err) {
            showToast('Import Error: ' + err.message, 'error');
            showModal('Could Not Parse Input File',
                '<p>' + escHtml(err.message) + '</p><p><strong>Tip:</strong> Download the formatted sample <strong>.docx</strong> or <strong>.xlsx</strong> template above, fill in the Value column, and re-upload it here.</p>',
                [{ label: 'OK', cls: 'btn btn-primary' }]);
        }
    }

    // Export / Download actions with strict error gate confirmation
    function exportStd(mode) {
        ensureModelGenerated();
        var res = state.lastResult;
        var stdContent = getActiveStdText();
        var isManual = (typeof state.manualStdText === 'string');
        var exportLineCount = stdContent.split(/\r?\n/).length;
        var filename = FileManager.sanitizeFilename($('export-std-filename').value || state.project.outputFileName, 'structural_model', '.std');
        state.project.outputFileName = filename;

        function performSave() {
            var targetStatus = $('export-status-msg');
            if ((mode === 'folder' || mode === 'auto') && FileManager.dirHandle) {
                FileManager.saveToSelectedFolder(filename, stdContent, 'text/plain;charset=utf-8')
                    .then(function (path) {
                        if (targetStatus) targetStatus.innerHTML = '<div class="alert alert-success"><div>✅</div><div>Saved ' + (isManual ? 'manually edited ' : '') + 'STAAD file to <code>' + escHtml(path) + '</code></div></div>';
                        showToast('Saved ' + path, 'success');
                    })
                    .catch(function (err) {
                        FileManager.downloadBlob(filename, stdContent, 'text/plain;charset=utf-8');
                        showToast('Folder save failed (' + err.message + '). Downloaded via browser instead.', 'warning');
                    });
            } else if (mode === 'save-as') {
                if (FileManager.supportsSaveFilePicker()) {
                    FileManager.saveWithFilePicker(filename, stdContent, 'text/plain', 'STAAD.Pro Input File', '.std')
                        .then(function (savedName) {
                            if (targetStatus) targetStatus.innerHTML = '<div class="alert alert-success"><div>✅</div><div>Saved ' + (isManual ? 'manually edited ' : '') + 'STAAD file as <code>' + escHtml(savedName) + '</code>.</div></div>';
                            showToast('Saved ' + savedName, 'success');
                        })
                        .catch(function (err) {
                            if (err && err.name === 'AbortError') return;
                            FileManager.downloadBlob(filename, stdContent, 'text/plain;charset=utf-8');
                            showToast('Save As picker blocked (' + err.message + '). Used standard browser download.', 'warning');
                        });
                } else {
                    FileManager.downloadBlob(filename, stdContent, 'text/plain;charset=utf-8');
                    showToast('Browser blocked native Save As on file:// — downloaded normally. Enable "Ask where to save each file" in browser Downloads settings to pick a folder.', 'warning');
                }
            } else {
                FileManager.downloadBlob(filename, stdContent, 'text/plain;charset=utf-8');
                $('export-status-msg').innerHTML = '<div class="alert alert-success"><div>✅</div><div>Downloaded ' + (isManual ? 'manually edited ' : '') + '<code>' + escHtml(filename) + '</code> (' + exportLineCount + ' lines). Open and verify in STAAD.Pro before analysis.</div></div>';
                showToast('Downloaded ' + filename, 'success');
            }
        }

        if (!isManual && res.validation.errors.length > 0) {
            showModal(
                'Validation Errors Present — Cannot Export Final STD',
                '<p>The model currently has <strong>' + res.validation.errors.length + ' validation error(s)</strong> that must be corrected for a valid STAAD.Pro file:</p>' +
                '<ul>' + res.validation.errors.map(function (e) { return '<li><strong>' + escHtml(e.title) + ':</strong> ' + escHtml(e.detail) + '</li>'; }).join('') + '</ul>' +
                '<p>Please resolve these errors first. You may download an <strong>incomplete draft</strong> only for review if needed.</p>',
                [
                    { label: 'Review Errors', cls: 'btn btn-primary', onClick: function () { switchTab('generate'); } },
                    { label: 'Download Incomplete Draft Anyway', cls: 'btn btn-danger', onClick: performSave }
                ]
            );
            return;
        }
        performSave();
    }

    function saveProjectJson(mode) {
        var filename = FileManager.sanitizeFilename($('save-json-filename').value || state.project.outputFileName.replace(/\.std$/i, ''), 'staad_project', '.json');
        var content = JSON.stringify(state.project, null, 2);
        if ((mode === 'folder' || mode === 'auto') && FileManager.dirHandle) {
            FileManager.saveToSelectedFolder(filename, content, 'application/json;charset=utf-8')
                .then(function (p) { showToast('Saved project JSON to ' + p, 'success'); })
                .catch(function (e) {
                    FileManager.downloadBlob(filename, content, 'application/json;charset=utf-8');
                    showToast('Folder save failed (' + e.message + '). Downloaded instead.', 'warning');
                });
        } else {
            FileManager.downloadBlob(filename, content, 'application/json;charset=utf-8');
            showToast('Downloaded ' + filename, 'success');
        }
    }

    async function handleJsonFile(file) {
        if (!file) return;
        try {
            var raw = await FileManager.readJsonFile(file);
            state.project = InputManager.normalizeProject(raw);
            clear3DUndoStack();
            renderAllFromProject();
            showToast('Loaded project: ' + (state.project.projectName || file.name), 'success');
            switchTab('new-project');
        } catch (err) {
            showToast(err.message, 'error');
        }
    }

    function updateLocalStorageStatus() {
        var el = $('localstorage-status');
        if (!el) return;
        try {
            var raw = localStorage.getItem(LS_KEY);
            if (!raw) {
                el.textContent = 'No browser snapshot saved (auto-saves automatically as you edit).';
                return;
            }
            var parsed = JSON.parse(raw);
            var kb = Math.max(1, Math.round(raw.length / 1024));
            var when = (parsed && parsed.savedAt) ? (' at ' + new Date(parsed.savedAt).toLocaleTimeString()) : '';
            el.textContent = 'Auto-save active — last saved locally' + when + ' (' + kb + ' KB). Data persists on page refresh.';
        } catch (e) {
            el.textContent = 'Browser localStorage unavailable under current security policy.';
        }
    }

    // Wire all UI events once on load
    function bindEvents() {
        // Sidebar nav
        document.querySelectorAll('.nav-item').forEach(function (btn) {
            btn.onclick = function () { switchTab(btn.getAttribute('data-tab')); };
        });

        // Project Geometry inner main sub-tabs (Grids, Structural Levels, Member Properties, Modelling Options)
        document.querySelectorAll('#geom-main-subtabs .subtab-btn').forEach(function (btn) {
            btn.onclick = function () { switchGeomSubtab(btn.getAttribute('data-geom-tab')); };
        });

        // Loadings inner main sub-tabs (Dead, Live, Equipment, Wind, Seismic, Crane, Other)
        document.querySelectorAll('#load-main-subtabs .subtab-btn').forEach(function (btn) {
            btn.onclick = function () { switchLoadSubtab(btn.getAttribute('data-load-tab')); };
        });

        // Footer nav
        $('btn-nav-prev').onclick = function () {
            var i = TAB_ORDER.indexOf(state.currentTab);
            if (i > 0) switchTab(TAB_ORDER[i - 1]);
        };
        $('btn-nav-next').onclick = function () {
            var i = TAB_ORDER.indexOf(state.currentTab);
            if (i < TAB_ORDER.length - 1) switchTab(TAB_ORDER[i + 1]);
        };

        // Top/footer global buttons
        $('btn-foot-save').onclick = function () { saveProjectJson('download'); };
        $('btn-foot-reset').onclick = function () {
            showModal('Reset Project', '<p>Reset all inputs back to a blank project? Unsaved changes will be lost.</p>', [
                { label: 'Cancel', cls: 'btn' },
                { label: 'Reset to Blank', cls: 'btn btn-danger', onClick: function () {
                    state.project = InputManager.createBlankProject();
                    clear3DUndoStack();
                    if (window.DesignSummaryUI && window.DesignSummaryUI.reset) window.DesignSummaryUI.reset();
                    renderAllFromProject();
                    showToast('Project reset to blank.', 'info');
                } }
            ]);
        };
        function doValidate() {
            ensureModelGenerated();
            renderOverviewStats();
            switchTab('generate');
            showToast('Validation complete: ' + state.lastResult.validation.errors.length + ' error(s), ' + state.lastResult.validation.warnings.length + ' warning(s).',
                state.lastResult.validation.errors.length === 0 ? 'success' : 'warning');
        }
        $('btn-top-validate').onclick = doValidate;
        $('btn-foot-validate').onclick = doValidate;
        $('btn-gen-validate').onclick = doValidate;
        $('btn-run-validate-overview').onclick = function () { ensureModelGenerated(); renderOverviewStats(); renderSampleBanner(); };

        function doGenerate() {
            ensureModelGenerated();
            renderOverviewStats();
            renderSampleBanner();
            if (state.currentTab === 'preview-3d' && ThreePreview.initialized) {
                ThreePreview.updateModel(state.project, state.lastResult, true);
                update3DBanner();
            } else if (state.currentTab === 'staad-preview') {
                renderStaadPreview();
            } else if (state.currentTab === 'generate') {
                renderGenerateTab();
            }
            showToast('Model generated: ' + state.lastResult.model.nodes.length + ' nodes, ' + state.lastResult.model.members.length + ' members, ' + state.lastResult.model.plates.length + ' plates.', 'success');
        }
        $('btn-top-generate').onclick = doGenerate;
        $('btn-foot-generate').onclick = doGenerate;
        $('btn-gen-run').onclick = doGenerate;
        $('btn-3d-regenerate').onclick = doGenerate;
        $('btn-staad-regen').onclick = doGenerate;

        $('btn-top-folder').onclick = pickOutputFolder;
        $('btn-top-download').onclick = function () { exportStd('auto'); };
        $('btn-foot-download').onclick = function () { exportStd('auto'); };
        $('btn-staad-download').onclick = function () { exportStd('auto'); };
        $('btn-staad-save-as').onclick = function () { exportStd('save-as'); };
        $('btn-export-std-download').onclick = function () { exportStd('auto'); };
        $('btn-export-std-save-as').onclick = function () { exportStd('save-as'); };
        $('btn-export-std-folder').onclick = function () { exportStd('folder'); };

        // Tab 1 actions
        $('btn-start-blank').onclick = function () {
            state.project = InputManager.createBlankProject();
            clear3DUndoStack();
            if (window.DesignSummaryUI && window.DesignSummaryUI.reset) window.DesignSummaryUI.reset();
            renderAllFromProject();
            showToast('Created blank project.', 'info');
        };
        $('btn-goto-import').onclick = function () { switchTab('import-docx'); };
        $('btn-reload-sample').onclick = function () {
            state.project = InputManager.createSampleProject();
            clear3DUndoStack();
            renderAllFromProject();
            showToast('Reloaded sample project input data.', 'info');
        };

        // Project info fields
        $('proj-name').oninput = function (e) { state.project.projectName = e.target.value; updateGlobalStatus(); renderSampleBanner(); scheduleAutosave(); };
        $('proj-building').oninput = function (e) { state.project.buildingName = e.target.value; updateGlobalStatus(); scheduleAutosave(); };
        $('proj-unit-no').oninput = function (e) { state.project.unitNumber = e.target.value; scheduleAutosave(); };
        $('proj-description').oninput = function (e) { state.project.description = e.target.value; scheduleAutosave(); };
        $('proj-filename').oninput = function (e) {
            state.project.outputFileName = e.target.value;
            $('export-std-filename').value = e.target.value;
            scheduleAutosave();
        };
        $('export-std-filename').oninput = function (e) {
            state.project.outputFileName = e.target.value;
            $('proj-filename').value = e.target.value;
            scheduleAutosave();
        };
        $('proj-length-unit').onchange = function (e) {
            InputManager.switchUnits(state.project, e.target.value, state.project.forceUnit);
            renderAllFromProject();
            showToast('Switched length unit to ' + e.target.value + ' (dimensions & elevations converted).', 'info');
        };
        $('proj-force-unit').onchange = function (e) {
            InputManager.switchUnits(state.project, state.project.lengthUnit, e.target.value);
            renderAllFromProject();
            showToast('Switched force unit to ' + e.target.value + ' (material constants converted).', 'info');
        };

        // Tab 2: Download Sample Word (.docx) & Excel (.xlsx) Templates
        if ($('btn-dl-template-docx')) {
            $('btn-dl-template-docx').onclick = function () {
                if (typeof TemplateIO === 'undefined') { showToast('Template module not loaded.', 'error'); return; }
                var bytes = TemplateIO.buildSampleDocxBytes();
                var blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
                var a = document.createElement('a');
                a.href = URL.createObjectURL(blob);
                a.download = 'STAAD_Input_Template_Sample.docx';
                document.body.appendChild(a);
                a.click();
                setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
                showToast('Downloaded STAAD_Input_Template_Sample.docx', 'success');
            };
        }
        if ($('btn-dl-template-xlsx')) {
            $('btn-dl-template-xlsx').onclick = function () {
                if (typeof TemplateIO === 'undefined') { showToast('Template module not loaded.', 'error'); return; }
                var bytes = TemplateIO.buildSampleXlsxBytes();
                var blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
                var a = document.createElement('a');
                a.href = URL.createObjectURL(blob);
                a.download = 'STAAD_Input_Template_Sample.xlsx';
                document.body.appendChild(a);
                a.click();
                setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
                showToast('Downloaded STAAD_Input_Template_Sample.xlsx', 'success');
            };
        }

        // Tab 2: DOCX / Excel Importer
        var docxDrop = $('docx-dropzone');
        var docxInput = $('docx-file-input');
        docxDrop.onclick = function () { docxInput.click(); };
        docxInput.onchange = function () { if (docxInput.files[0]) handleDocxFile(docxInput.files[0]); };
        docxDrop.ondragover = function (e) { e.preventDefault(); docxDrop.classList.add('dragover'); };
        docxDrop.ondragleave = function () { docxDrop.classList.remove('dragover'); };
        docxDrop.ondrop = function (e) {
            e.preventDefault();
            docxDrop.classList.remove('dragover');
            if (e.dataTransfer.files[0]) handleDocxFile(e.dataTransfer.files[0]);
        };
        $('btn-load-sample-docx-text').onclick = function () {
            $('docx-paste-text').value = DocxImport.SAMPLE_DOCUMENT_TEXT;
            displayDocxReport(DocxImport.parseLines(DocxImport.SAMPLE_DOCUMENT_TEXT.split('\n')));
            showToast('Parsed sample document text.', 'success');
        };
        $('btn-parse-pasted-text').onclick = function () {
            var txt = $('docx-paste-text').value || '';
            if (!txt.trim()) { showToast('Paste document text first.', 'warning'); return; }
            displayDocxReport(DocxImport.parseLines(txt.split(/\r?\n/)));
            showToast('Parsed pasted document text.', 'success');
        };
        $('btn-clear-import').onclick = function () {
            confirmClear('Clear Import Report?', 'Do you want to delete the parsed DOCX import report and pasted text?', function () {
                $('docx-import-results').style.display = 'none';
                $('docx-paste-text').value = '';
                state.lastDocxParsed = null;
                showToast('Cleared import report.', 'info');
            });
        };
        $('btn-apply-imported').onclick = function () {
            if (!state.lastDocxParsed) return;
            if (state.lastDocxParsed.isStructured && state.lastDocxParsed.structured && typeof TemplateIO !== 'undefined') {
                var cnt = TemplateIO.applyStructuredToProject(state.project, state.lastDocxParsed.structured);
                state.manualStdText = null;
                state.staadEditMode = false;
                renderAllFromProject();
                showToast('Applied ' + cnt + ' template field(s) across Geometry, Levels, Sections, Design & Loads!', 'success');
                switchTab('geometry');
                return;
            }
            DocxImport.applyToProject(state.project, state.lastDocxParsed);
            renderAllFromProject();
            showToast('Imported parameters applied. Confirm highlighted engineering decisions.', 'success');
            switchTab('geometry');
        };

        // Tab 3: Geometry
        $('geom-x-mode').onchange = function (e) { state.project.geometry.xMode = e.target.value; updateGeometryUI(); ensureModelGenerated(); };
        $('geom-z-mode').onchange = function (e) { state.project.geometry.zMode = e.target.value; updateGeometryUI(); ensureModelGenerated(); };
        $('geom-length-x').oninput = function (e) { state.project.geometry.lengthX = e.target.value === '' ? null : Number(e.target.value); updateGeometryUI(); ensureModelGenerated(); renderOverviewStats(); };
        $('geom-intervals-x').oninput = function (e) { state.project.geometry.intervalsX = e.target.value === '' ? null : Number(e.target.value); updateGeometryUI(); ensureModelGenerated(); renderOverviewStats(); };
        $('geom-spacing-x').oninput = function (e) {
            var sp = Number(e.target.value);
            var n = Number(state.project.geometry.intervalsX);
            if (sp > 0 && n >= 1) {
                state.project.geometry.lengthX = Geometry.round(sp * n, 4);
                $('geom-length-x').value = state.project.geometry.lengthX;
                updateGeometryUI();
                ensureModelGenerated();
            }
        };
        $('geom-custom-x').oninput = function (e) { state.project.geometry.customSpacingsX = e.target.value; updateGeometryUI(); ensureModelGenerated(); };
        $('btn-seed-custom-x').onclick = function () {
            var g = Geometry.buildGrid(Object.assign({}, state.project, { geometry: Object.assign({}, state.project.geometry, { xMode: 'uniform' }) }));
            if (g.xSpacings.length) {
                state.project.geometry.customSpacingsX = g.xSpacings.join(', ');
                $('geom-custom-x').value = state.project.geometry.customSpacingsX;
                updateGeometryUI();
                ensureModelGenerated();
            }
        };

        $('geom-length-z').oninput = function (e) { state.project.geometry.lengthZ = e.target.value === '' ? null : Number(e.target.value); updateGeometryUI(); ensureModelGenerated(); renderOverviewStats(); };
        $('geom-intervals-z').oninput = function (e) { state.project.geometry.intervalsZ = e.target.value === '' ? null : Number(e.target.value); updateGeometryUI(); ensureModelGenerated(); renderOverviewStats(); };
        $('geom-spacing-z').oninput = function (e) {
            var sp = Number(e.target.value);
            var n = Number(state.project.geometry.intervalsZ);
            if (sp > 0 && n >= 1) {
                state.project.geometry.lengthZ = Geometry.round(sp * n, 4);
                $('geom-length-z').value = state.project.geometry.lengthZ;
                updateGeometryUI();
                ensureModelGenerated();
            }
        };
        $('geom-custom-z').oninput = function (e) { state.project.geometry.customSpacingsZ = e.target.value; updateGeometryUI(); ensureModelGenerated(); };
        $('btn-seed-custom-z').onclick = function () {
            var g = Geometry.buildGrid(Object.assign({}, state.project, { geometry: Object.assign({}, state.project.geometry, { zMode: 'uniform' }) }));
            if (g.zSpacings.length) {
                state.project.geometry.customSpacingsZ = g.zSpacings.join(', ');
                $('geom-custom-z').value = state.project.geometry.customSpacingsZ;
                updateGeometryUI();
                ensureModelGenerated();
            }
        };

        // Tab 3: Additional X/Z Grids & Unsymmetric Geometry buttons
        function nextGridLabel(prefix, mainCount, extraList) {
            var used = Object.create(null);
            extraList.forEach(function (ag) { if (ag.label) used[ag.label.toUpperCase()] = true; });
            var n = mainCount + 1;
            while (used[(prefix + n).toUpperCase()]) n++;
            return prefix + n;
        }
        function addAdditionalXGrid() {
            if (!Array.isArray(state.project.geometry.additionalXGrids)) state.project.geometry.additionalXGrids = [];
            var g = Geometry.buildGrid(state.project);
            var step = state.project.lengthUnit === 'MILLIMETER' ? 3000 : 3;
            var maxPrev = g.addXGrids.reduce(function (m, ag) { return Math.max(m, ag.coord); }, g.totalX || 0);
            var lbl = nextGridLabel('X', g.xCoords.length, state.project.geometry.additionalXGrids);
            state.project.geometry.additionalXGrids.push({ id: InputManager.uid('ax'), label: lbl, coord: Geometry.round(maxPrev + step, 3) });
            renderAddGridsTables();
            updateGeometryUI();
            ensureModelGenerated();
            renderOverviewStats();
            showToast('Added X-Grid ' + lbl + ' at ' + Geometry.round(maxPrev + step, 3) + ' ' + Geometry.unitShort(state.project.lengthUnit) + '. Click intersections on the plan to place columns.', 'info');
        }
        function addAdditionalZGrid() {
            if (!Array.isArray(state.project.geometry.additionalZGrids)) state.project.geometry.additionalZGrids = [];
            var g = Geometry.buildGrid(state.project);
            var step = state.project.lengthUnit === 'MILLIMETER' ? 3000 : 3;
            var maxPrev = g.addZGrids.reduce(function (m, ag) { return Math.max(m, ag.coord); }, g.totalZ || 0);
            var lbl = nextGridLabel('Z', g.zCoords.length, state.project.geometry.additionalZGrids);
            state.project.geometry.additionalZGrids.push({ id: InputManager.uid('az'), label: lbl, coord: Geometry.round(maxPrev + step, 3) });
            renderAddGridsTables();
            updateGeometryUI();
            ensureModelGenerated();
            renderOverviewStats();
            showToast('Added Z-Grid ' + lbl + ' at ' + Geometry.round(maxPrev + step, 3) + ' ' + Geometry.unitShort(state.project.lengthUnit) + '. Click intersections on the plan to place columns.', 'info');
        }
        $('btn-add-x-grid').onclick = addAdditionalXGrid;
        $('btn-add-z-grid').onclick = addAdditionalZGrid;
        $('btn-plan-add-x').onclick = addAdditionalXGrid;
        $('btn-plan-add-z').onclick = addAdditionalZGrid;
        $('btn-plan-select-all-new').onclick = function () {
            var g = Geometry.buildGrid(state.project);
            var allX = g.xCoords.map(function (c, i) { return { coord: c, label: g.xLabels[i], isAdd: false }; })
                .concat((g.addXGrids || []).map(function (ag) { return { coord: ag.coord, label: ag.label, isAdd: true }; }));
            var allZ = g.zCoords.map(function (c, i) { return { coord: c, label: g.zLabels[i], isAdd: false }; })
                .concat((g.addZGrids || []).map(function (ag) { return { coord: ag.coord, label: ag.label, isAdd: true }; }));
            if (!Array.isArray(state.project.options.additionalColumns)) state.project.options.additionalColumns = [];
            var added = 0;
            allX.forEach(function (xo) {
                allZ.forEach(function (zo) {
                    if (!xo.isAdd && !zo.isAdd) return;
                    var exists = state.project.options.additionalColumns.some(function (ac) {
                        return Math.abs(Number(ac.x) - xo.coord) < 1e-4 && Math.abs(Number(ac.z) - zo.coord) < 1e-4;
                    });
                    if (!exists) {
                        var minY = g.activeLevels.length ? g.activeLevels[0].elevation : 0;
                        var maxY = g.activeLevels.length ? g.activeLevels[g.activeLevels.length - 1].elevation : 0;
                        state.project.options.additionalColumns.push({
                            id: InputManager.uid('acol'),
                            label: xo.label + '-' + zo.label,
                            x: xo.coord, z: zo.coord,
                            baseElevation: minY, topElevation: maxY,
                            dimX: Number(state.project.column.dimX) || 400,
                            dimZ: Number(state.project.column.dimZ) || 700,
                            beta: state.project.column.orientation === '90' ? 90 : 0,
                            hasSupport: true
                        });
                        added++;
                    }
                });
            });
            renderExtraColsTable();
            updateGeometryUI();
            ensureModelGenerated();
            renderOverviewStats();
            showToast(added > 0 ? ('Added ' + added + ' column(s) at all new grid intersections.') : 'All new grid intersections already have columns.', 'success');
        };
        $('btn-plan-sync-grids').onclick = function () {
            var g = Geometry.buildGrid(state.project);
            if (!Array.isArray(state.project.geometry.additionalXGrids)) state.project.geometry.additionalXGrids = [];
            if (!Array.isArray(state.project.geometry.additionalZGrids)) state.project.geometry.additionalZGrids = [];
            var created = 0;
            (state.project.options.additionalColumns || []).forEach(function (ac) {
                var ax = Number(ac.x), az = Number(ac.z);
                if (isFinite(ax) && !g.xCoords.concat(state.project.geometry.additionalXGrids.map(function (o) { return Number(o.coord); })).some(function (c) { return Math.abs(c - ax) < 1e-4; })) {
                    var lx = nextGridLabel('X', g.xCoords.length, state.project.geometry.additionalXGrids);
                    state.project.geometry.additionalXGrids.push({ id: InputManager.uid('ax'), label: lx, coord: Geometry.round(ax, 3) });
                    created++;
                }
                if (isFinite(az) && !g.zCoords.concat(state.project.geometry.additionalZGrids.map(function (o) { return Number(o.coord); })).some(function (c) { return Math.abs(c - az) < 1e-4; })) {
                    var lz = nextGridLabel('Z', g.zCoords.length, state.project.geometry.additionalZGrids);
                    state.project.geometry.additionalZGrids.push({ id: InputManager.uid('az'), label: lz, coord: Geometry.round(az, 3) });
                    created++;
                }
            });
            renderAddGridsTables();
            updateGeometryUI();
            ensureModelGenerated();
            showToast(created > 0 ? ('Created ' + created + ' additional grid line(s) from existing columns.') : 'All columns already lie on grid lines.', 'success');
        };
        $('btn-plan-clear-extra-cols').onclick = function () {
            var cnt = (state.project.options.additionalColumns || []).length;
            if (cnt === 0) return;
            confirmClear('Clear Additional Columns?', 'Do you want to delete all ' + cnt + ' additional column(s)?', function () {
                state.project.options.additionalColumns = [];
                renderExtraColsTable();
                updateGeometryUI();
                ensureModelGenerated();
                renderOverviewStats();
                showToast('Cleared additional columns.', 'info');
            });
        };
        $('btn-quick-place-col').onclick = function () {
            var xv = ($('quick-col-x').value || '').split('|');
            var zv = ($('quick-col-z').value || '').split('|');
            if (xv.length < 2 || zv.length < 2 || !isFinite(Number(xv[0])) || !isFinite(Number(zv[0]))) {
                showToast('Select valid X and Z grid lines first.', 'warning');
                return;
            }
            toggleAdditionalColumnAt(Number(xv[0]), Number(zv[0]), xv[1] + '-' + zv[1], true);
        };
        $('btn-add-extra-col').onclick = function () {
            if (!Array.isArray(state.project.options.additionalColumns)) state.project.options.additionalColumns = [];
            var g = Geometry.buildGrid(state.project);
            var minY = g.activeLevels.length ? g.activeLevels[0].elevation : 0;
            var maxY = g.activeLevels.length ? g.activeLevels[g.activeLevels.length - 1].elevation : 0;
            var defLbl = 'X1-Z1', defX = 0, defZ = 0;
            if (g.addXGrids && g.addXGrids.length > 0) {
                defLbl = g.addXGrids[0].label + '-' + (g.zLabels[0] || 'Z1');
                defX = g.addXGrids[0].coord;
                defZ = g.zCoords[0] || 0;
            } else if (g.addZGrids && g.addZGrids.length > 0) {
                defLbl = (g.xLabels[0] || 'X1') + '-' + g.addZGrids[0].label;
                defX = g.xCoords[0] || 0;
                defZ = g.addZGrids[0].coord;
            }
            state.project.options.additionalColumns.push({
                id: InputManager.uid('acol'),
                label: defLbl,
                x: defX,
                z: defZ,
                baseElevation: minY,
                topElevation: maxY,
                dimX: Number(state.project.column.dimX) || 400,
                dimZ: Number(state.project.column.dimZ) || 700,
                beta: state.project.column.orientation === '90' ? 90 : 0,
                hasSupport: true
            });
            renderExtraColsTable();
            updateGeometryUI();
            ensureModelGenerated();
            renderOverviewStats();
        };
        $('btn-add-raised-zone').onclick = function () {
            if (!Array.isArray(state.project.options.raisedZones)) state.project.options.raisedZones = [];
            var idx = state.project.options.raisedZones.length + 1;
            var ovs = state.project.options.columnTopOverrides || [];
            var g = Geometry.buildGrid(state.project);
            var defElev = g.activeLevels.length ? g.activeLevels[g.activeLevels.length - 1].elevation : 0;
            var defCols = ovs.map(function (o) { return o.location; }).filter(Boolean).join(', ');
            if (ovs.length && isFinite(Number(ovs[0].topElevation))) defElev = Number(ovs[0].topElevation);
            state.project.options.raisedZones.push({
                id: InputManager.uid('rz'),
                name: 'Raised Level ' + idx,
                elevation: defElev,
                columns: defCols,
                addBeams: true,
                beamW: 250,
                beamD: 500,
                addSecBeams: false,
                secW: 250,
                secD: 500,
                secDir: 'sec_larger_span_auto',
                secCount: 1,
                addSlab: true,
                slabThk: Number(state.project.slabs.roofThickness) || 150,
                meshMode: 'panel',
                meshSize: state.project.lengthUnit === 'MILLIMETER' ? 1500 : 1.5
            });
            renderRaisedZonesTable();
            ensureModelGenerated();
            renderOverviewStats();
        };
        if ($('btn-add-slab-opening')) $('btn-add-slab-opening').onclick = function () {
            if (!Array.isArray(state.project.options.slabOpenings)) state.project.options.slabOpenings = [];
            var g = Geometry.buildGrid(state.project);
            var defX1 = g.xLabels[Math.min(1, g.xLabels.length - 1)] || 'X1';
            var defX2 = g.xLabels[Math.min(2, g.xLabels.length - 1)] || defX1;
            var defZ1 = g.zLabels[Math.min(1, g.zLabels.length - 1)] || 'Z1';
            var defZ2 = g.zLabels[Math.min(2, g.zLabels.length - 1)] || defZ1;
            state.project.options.slabOpenings.push({
                id: InputManager.uid('op'),
                name: 'Slab Opening ' + (state.project.options.slabOpenings.length + 1),
                intersections: defX1 + '-' + defZ1 + ', ' + defX2 + '-' + defZ2,
                scope: 'all_floors_roofs',
                levelNames: '',
                removeInteriorCols: true
            });
            renderSlabOpeningsTable();
            ensureModelGenerated();
            renderOverviewStats();
        };
        $('btn-add-col-height-ov').onclick = function () {
            if (!Array.isArray(state.project.options.columnTopOverrides)) state.project.options.columnTopOverrides = [];
            var g = Geometry.buildGrid(state.project);
            var maxY = g.activeLevels.length ? g.activeLevels[g.activeLevels.length - 1].elevation : 0;
            var extraH = state.project.lengthUnit === 'MILLIMETER' ? 3000 : 3;
            state.project.options.columnTopOverrides.push({
                location: 'X1-Z1',
                baseElevation: null,
                topElevation: Geometry.round(maxY + extraH, 3)
            });
            renderColHeightsTable();
            ensureModelGenerated();
            renderOverviewStats();
        };

        // Tab 4: Levels
        function getNextFloorNumber() {
            var floors = (state.project.levels || []).filter(function (l) { return l.category === 'floor'; });
            return floors.length + 1;
        }

        function sortLevelsByElevation() {
            state.project.levels.sort(function (a, b) {
                var ea = (a.elevation === null || a.elevation === '' || a.elevation === undefined) ? Infinity : Number(a.elevation);
                var eb = (b.elevation === null || b.elevation === '' || b.elevation === undefined) ? Infinity : Number(b.elevation);
                return ea - eb;
            });
        }

        function openAddMultipleFloorsModal() {
            var u = Geometry.unitShort(state.project.lengthUnit);
            var isMM = (state.project.lengthUnit === 'MILLIMETER');
            var dec = isMM ? 1 : 3;
            var nextNum = getNextFloorNumber();

            // Suggest reference hint from highest defined floor/plinth (user must review/confirm!)
            var validFloorElevs = (state.project.levels || [])
                .filter(function (l) { return (l.category === 'floor' || l.category === 'plinth') && l.elevation !== null && l.elevation !== '' && isFinite(Number(l.elevation)); })
                .map(function (l) { return Number(l.elevation); });
            var maxRef = validFloorElevs.length ? Math.max.apply(null, validFloorElevs) : null;
            var hintRef = (maxRef !== null) ? ('Highest current floor/plinth: <strong>' + maxRef + ' ' + u + '</strong>') : 'No active floor/plinth elevation defined yet.';
            var defStep = isMM ? 3500 : 3.5;

            showModal(
                'Add Multiple Floor Beam & Slab Levels',
                '<p style="margin:0 0 10px;font-size:12.5px;">' + hintRef + ' · All new levels will be created with explicit elevations you confirm below.</p>' +
                '<div class="rz-group-box mb-2">' +
                    '<div class="rz-group-header"><span>Floor Stack Parameters</span></div>' +
                    '<div class="rz-fields-row">' +
                        '<div class="field"><label>Number of Floors</label><input type="number" id="mf-count" min="1" max="40" value="3"></div>' +
                        '<div class="field"><label>First New Floor Elev (' + u + ')</label><input type="number" step="0.001" id="mf-start-elev" value="' + (maxRef !== null ? Geometry.round(maxRef + defStep, dec) : '') + '" placeholder="Enter elevation"></div>' +
                        '<div class="field"><label>Floor-to-Floor Height (' + u + ')</label><input type="number" step="0.001" id="mf-height" value="' + defStep + '"></div>' +
                    '</div>' +
                    '<div class="rz-fields-row mt-1">' +
                        '<div class="field" style="flex:1.6;"><label>Naming Mode</label><select id="mf-name-mode"><option value="toc">Auto TOC Label (e.g. FLOOR @ +3.500 m)</option><option value="prefix">Custom Prefix + Number</option></select></div>' +
                        '<div class="field" style="flex:1.2;"><label>Custom Prefix</label><input type="text" id="mf-prefix" value="FLOOR" disabled></div>' +
                        '<div class="field"><label>Start #</label><input type="number" id="mf-start-idx" min="1" value="' + nextNum + '" disabled></div>' +
                        '<div class="field"><label>Reference</label><input type="text" id="mf-ref" value="TOC"></div>' +
                    '</div>' +
                '</div>' +
                '<div class="rz-group-box mb-2">' +
                    '<div class="rz-group-header"><span>Framing &amp; Slab Options</span></div>' +
                    '<div class="rz-fields-row" style="align-items:center;">' +
                        '<label class="checkbox-row" style="margin:0;"><input type="checkbox" id="mf-beams" checked><span>Include Floor Beams</span></label>' +
                        '<label class="checkbox-row" style="margin:0;"><input type="checkbox" id="mf-slab" checked><span>Include Slabs</span></label>' +
                        '<div class="field" style="max-width:170px;"><label>Slab Thickness (mm, opt.)</label><input type="number" min="1" step="1" id="mf-slab-thk" placeholder="Use default (' + (state.project.slabs.floorThickness || '—') + ')"></div>' +
                    '</div>' +
                    '<label class="checkbox-row mt-1" style="margin-bottom:0;"><input type="checkbox" id="mf-sort" checked><span>Sort levels by elevation after adding</span></label>' +
                '</div>' +
                '<div style="background:#f8fafc;border:1px solid var(--border);border-radius:6px;padding:8px 10px;font-size:11.5px;">' +
                    '<div style="font-weight:600;margin-bottom:4px;">Preview Levels to Add</div>' +
                    '<div id="mf-preview" style="max-height:110px;overflow-y:auto;font-family:monospace;color:#0f172a;"></div>' +
                '</div>',
                [
                    { label: 'Cancel', cls: 'btn' },
                    {
                        label: 'Add Floor Levels',
                        cls: 'btn btn-primary',
                        onClick: function () {
                            var cnt = Math.max(1, Math.min(40, parseInt($('mf-count').value, 10) || 0));
                            var startStr = $('mf-start-elev').value;
                            var startEl = Number(startStr);
                            var stepH = Number($('mf-height').value);
                            if (startStr === '' || !isFinite(startEl)) {
                                showToast('Enter a valid starting elevation.', 'warning');
                                return;
                            }
                            if (!(stepH > 0)) {
                                showToast('Floor-to-floor height must be greater than 0.', 'warning');
                                return;
                            }
                            var nameMode = ($('mf-name-mode') && $('mf-name-mode').value) || 'toc';
                            var prefix = ($('mf-prefix').value || 'FLOOR').trim();
                            var startIdx = Math.max(1, parseInt($('mf-start-idx').value, 10) || 1);
                            var ref = ($('mf-ref').value || 'TOC').trim();
                            var hasBeams = $('mf-beams').checked;
                            var hasSlab = $('mf-slab').checked;
                            var thkStr = $('mf-slab-thk').value;
                            var thkVal = (thkStr !== '' && isFinite(Number(thkStr)) && Number(thkStr) > 0) ? Number(thkStr) : null;
                            var doSort = $('mf-sort').checked;

                            var added = 0;
                            for (var i = 0; i < cnt; i++) {
                                var elev = Geometry.round(startEl + i * stepH, dec);
                                var lvName = (nameMode === 'toc')
                                    ? Geometry.formatFloorTocLabel(elev, state.project.lengthUnit)
                                    : (prefix + ' ' + (startIdx + i));
                                state.project.levels.push({
                                    id: InputManager.uid('lv'),
                                    name: lvName,
                                    category: 'floor',
                                    elevation: elev,
                                    reference: ref,
                                    mandatory: true,
                                    enabled: true,
                                    hasBeams: hasBeams,
                                    hasSlab: hasSlab,
                                    slabThicknessMm: thkVal
                                });
                                added++;
                            }
                            if (doSort) sortLevelsByElevation();
                            renderLevelsTable();
                            ensureModelGenerated();
                            renderOverviewStats();
                            if (state.currentGeomSubtab === 'options') renderLevelCheckboxes();
                            showToast('Added ' + added + ' floor level(s) to Structural Level Schedule.', 'success');
                        }
                    }
                ]
            );

            function updateMultiFloorPreview() {
                var el = $('mf-preview');
                if (!el) return;
                var cnt = Math.max(1, Math.min(40, parseInt($('mf-count').value, 10) || 0));
                var sStr = $('mf-start-elev').value;
                var sEl = Number(sStr);
                var h = Number($('mf-height').value);
                var nameMode = ($('mf-name-mode') && $('mf-name-mode').value) || 'toc';
                var prefix = ($('mf-prefix').value || 'FLOOR').trim();
                var sIdx = Math.max(1, parseInt($('mf-start-idx').value, 10) || 1);
                var bOn = $('mf-beams').checked;
                var slOn = $('mf-slab').checked;
                var thk = $('mf-slab-thk').value;
                if ($('mf-prefix')) $('mf-prefix').disabled = (nameMode === 'toc');
                if ($('mf-start-idx')) $('mf-start-idx').disabled = (nameMode === 'toc');
                if (sStr === '' || !isFinite(sEl) || !(h > 0)) {
                    el.innerHTML = '<span style="color:#b91c1c;">Enter valid Starting Elevation and positive Floor-to-Floor Height.</span>';
                    return;
                }
                var rows = [];
                var flags = (bOn && slOn) ? ('Beams + Slab' + (thk ? ' ' + thk + 'mm' : '')) : (bOn ? 'Beams Only' : (slOn ? 'Slab Only' : 'Column Node Only'));
                for (var i = 0; i < cnt; i++) {
                    var e = Geometry.round(sEl + i * h, dec);
                    var nm = (nameMode === 'toc') ? Geometry.formatFloorTocLabel(e, state.project.lengthUnit) : (prefix + ' ' + (sIdx + i));
                    rows.push((i + 1) + '. ' + escHtml(nm) + '  @  ' + (e >= 0 ? '+' : '') + e + ' ' + u + '  [' + escHtml(flags) + ']');
                }
                el.innerHTML = rows.join('<br>');
            }
            if ($('mf-name-mode')) $('mf-name-mode').onchange = updateMultiFloorPreview;
            ['mf-count', 'mf-start-elev', 'mf-height', 'mf-prefix', 'mf-start-idx', 'mf-slab-thk'].forEach(function (id) {
                if ($(id)) $(id).oninput = updateMultiFloorPreview;
            });
            ['mf-beams', 'mf-slab'].forEach(function (id) {
                if ($(id)) $(id).onchange = updateMultiFloorPreview;
            });
            updateMultiFloorPreview();
        }

        if ($('btn-add-multi-floors')) $('btn-add-multi-floors').onclick = openAddMultipleFloorsModal;
        if ($('btn-add-floor-level')) $('btn-add-floor-level').onclick = function () {
            state.project.levels.push({
                id: InputManager.uid('lv'),
                name: 'FLOOR @ TOC',
                category: 'floor',
                elevation: null,
                reference: 'TOC',
                mandatory: true,
                enabled: true,
                hasBeams: true,
                hasSlab: true,
                slabThicknessMm: null
            });
            renderLevelsTable();
            showToast('Added FLOOR @ TOC (Beams + Slab). Enter its elevation to update label.', 'info');
        };
        $('btn-add-level').onclick = function () {
            state.project.levels.push({
                id: InputManager.uid('lv'),
                name: 'Additional Level',
                category: 'additional',
                elevation: null,
                reference: 'TOC',
                mandatory: false,
                enabled: true,
                hasBeams: true,
                hasSlab: false,
                slabThicknessMm: null
            });
            renderLevelsTable();
        };
        $('btn-sort-levels').onclick = function () {
            sortLevelsByElevation();
            renderLevelsTable();
        };

        // Dead Load Calculation Sheets (canonically stored in SI: m & kN, displayed live in Project Identification & Units!)
        var DEAD_FIELD_MAP = [
            ['dl-rcc-wt', 'rccUnitWt', 'uw'],
            ['dl-ff-wt', 'floorFinishUnitWt', 'uw'],
            ['dl-floor-ts', 'floorSlabThk', 'len'],
            ['dl-floor-tf', 'floorFinishThk', 'len'],
            ['dl-screed-wt', 'screedUnitWt', 'uw'],
            ['dl-roof-ts', 'roofSlabThk', 'len'],
            ['dl-roof-screed', 'screedThk', 'len'],
            ['dl-roof-wc', 'wearingCourseThk', 'len'],
            ['dl-roof-tile', 'chequeredTileThk', 'len'],
            ['dl-roof-wp', 'waterproofingLoad', 'area'],
            ['dl-brick-wt', 'brickUnitWt', 'uw'],
            ['dl-plaster-wt', 'plasterUnitWt', 'uw'],
            ['dl-wall-thk', 'wallThk', 'mm'],
            ['dl-plaster-out', 'plasterOutThk', 'mm'],
            ['dl-plaster-in', 'plasterInThk', 'mm'],
            ['dl-wall-h', 'wallClearHeight', 'len'],
            ['dl-wall-open', 'wallOpeningPct', 'raw'],
            ['dl-para-mat', 'parapetMaterial', 'str'],
            ['dl-para-tw', 'parapetThk', 'len'],
            ['dl-para-h', 'parapetHeight', 'len'],
            ['dl-para-proj', 'roofProjection', 'len']
        ];

        function ensureDeadCalcObj() {
            if (!state.project.loadings) state.project.loadings = LoadingGenerator.createDefaultLoadings();
            if (!state.project.loadings.dead) state.project.loadings.dead = { enabled: false, items: [], calc: LoadingGenerator.createBlankDeadCalc() };
            if (!state.project.loadings.dead.calc) state.project.loadings.dead.calc = LoadingGenerator.createBlankDeadCalc();
            return state.project.loadings.dead.calc;
        }

        function dlUnitMeta() {
            var lu = state.project.lengthUnit || 'METER';
            var fu = state.project.forceUnit || 'KN';
            var lShort = Geometry.unitShort(lu);       // 'm' | 'mm'
            var fShort = Geometry.forceShort(fu);      // 'kN' | 'N' | 'kg' | 'MT'
            var lFactor = (lu === 'MILLIMETER') ? 1000 : 1; // m -> active len
            // kN -> active force
            var fFactor = Geometry.forceFactor('KN', fu);
            return {
                lu: lu, fu: fu, lShort: lShort, fShort: fShort,
                lFactor: lFactor, fFactor: fFactor,
                uwFactor: fFactor / (lFactor * lFactor * lFactor), // kN/m³ -> F/L³
                areaFactor: fFactor / (lFactor * lFactor),         // kN/m² -> F/L²
                lineFactor: fFactor / lFactor,                     // kN/m  -> F/L
                momFactor: fFactor,                                // kN-m/m -> F-L/L (= F)
                uwUnit: fShort + '/' + lShort + '³',
                areaUnit: fShort + '/' + lShort + '²',
                lineUnit: fShort + '/' + lShort,
                momUnit: fShort + '-' + lShort + '/' + lShort
            };
        }

        function fmtDlVal(v, dec) {
            var n = Number(v);
            if (!isFinite(n) || n === 0) return '0.00';
            var abs = Math.abs(n);
            if (abs < 0.001 || abs >= 1e7) return n.toExponential(3).replace('e+', 'E+').replace('e-', 'E-');
            return n.toFixed(dec !== undefined ? dec : (abs < 1 ? 3 : 2));
        }

        function fmtDlInputVal(v) {
            var n = Number(v);
            if (!isFinite(n)) return '';
            var abs = Math.abs(n);
            if (abs !== 0 && (abs < 1e-4 || abs >= 1e7)) return n.toExponential(4).replace('e+', 'E+').replace('e-', 'E-');
            return String(Number(n.toPrecision(6)));
        }

        function dlConvertFromSI(val, kind, u) {
            if (val === null || val === undefined || val === '' || !isFinite(Number(val))) return null;
            var n = Number(val);
            if (kind === 'mm') return n * 1000;
            if (kind === 'len') return n * u.lFactor;
            if (kind === 'uw') return n * u.uwFactor;
            if (kind === 'area') return n * u.areaFactor;
            if (kind === 'line') return n * u.lineFactor;
            if (kind === 'mom') return n * u.momFactor;
            return n;
        }

        function dlConvertToSI(val, kind, u) {
            if (val === null || val === undefined || val === '' || !isFinite(Number(val))) return null;
            var n = Number(val);
            if (kind === 'mm') return n / 1000;
            if (kind === 'len') return n / u.lFactor;
            if (kind === 'uw') return n / u.uwFactor;
            if (kind === 'area') return n / u.areaFactor;
            if (kind === 'line') return n / u.lineFactor;
            if (kind === 'mom') return n / u.momFactor;
            return n;
        }

        function updateDeadLoadResults() {
            if (!$('dl-floor-total-val') || typeof LoadingGenerator === 'undefined') return;
            var dc = ensureDeadCalcObj();
            var r = LoadingGenerator.computeDeadLoads(dc);
            var u = dlUnitMeta();

            // Update all dynamic unit labels across Dead Load tab
            document.querySelectorAll('.dl-len-unit').forEach(function (el) { el.textContent = u.lShort; });
            document.querySelectorAll('.dl-uw-unit').forEach(function (el) { el.textContent = u.uwUnit; });
            document.querySelectorAll('.dl-area-unit').forEach(function (el) { el.textContent = u.areaUnit; });
            document.querySelectorAll('.dl-line-unit').forEach(function (el) { el.textContent = u.lineUnit; });
            document.querySelectorAll('.dl-mom-unit').forEach(function (el) { el.textContent = u.momUnit; });
            if ($('dl-wall-badge')) $('dl-wall-badge').textContent = u.areaUnit + ' (+ Optional ' + u.lineUnit + ')';
            if ($('dl-para-badge')) $('dl-para-badge').textContent = u.lineUnit + ' & ' + u.momUnit;

            var fSW = r.floor.selfWt * u.areaFactor;
            var fFF = r.floor.finish * u.areaFactor;
            var fTot = r.floor.total * u.areaFactor;
            var rSW = r.roof.selfWt * u.areaFactor;
            var rScr = r.roof.screed * u.areaFactor;
            var rWC = r.roof.wearingCourse * u.areaFactor;
            var rTil = r.roof.tiles * u.areaFactor;
            var rSup = r.roof.superimposed * u.areaFactor;
            var rTot = r.roof.total * u.areaFactor;
            var wInt = r.brickWall.intensity * u.areaFactor;
            var wUdl = (r.brickWall.udl !== null) ? (r.brickWall.udl * u.lineFactor) : null;
            var pUdl = r.parapet.udl * u.lineFactor;
            var pMom = r.parapet.moment * u.momFactor;

            var showKnRef = (u.fu !== 'KN');
            function knRef(knVal, suffix) {
                return showKnRef ? ('(= ' + knVal.toFixed(2) + ' ' + suffix + ')') : '';
            }

            // KPI Summary
            var fSup = r.floor.superimposed * u.areaFactor;
            $('dl-kpi-floor').textContent = fmtDlVal(fTot) + ' ' + u.areaUnit;
            $('dl-kpi-floor-sub').textContent = 'Self-wt ' + fmtDlVal(fSW) + ((r.floor.extraTotal > 0) ? (' + Super ' + fmtDlVal(fSup)) : (' + Finish ' + fmtDlVal(fFF)));
            $('dl-kpi-roof').textContent = fmtDlVal(rTot) + ' ' + u.areaUnit;
            $('dl-kpi-roof-sub').textContent = 'Self-wt ' + fmtDlVal(rSW) + ' + Super ' + fmtDlVal(rSup);
            $('dl-kpi-wall').textContent = fmtDlVal(wInt) + ' ' + u.areaUnit;
            $('dl-kpi-wall-sub').textContent = (wUdl !== null) ? ('Beam UDL: ' + fmtDlVal(wUdl) + ' ' + u.lineUnit) : ('Enter Hw below for ' + u.lineUnit + ' UDL');
            $('dl-kpi-para-udl').textContent = fmtDlVal(pUdl) + ' ' + u.lineUnit;
            $('dl-kpi-para-sub').textContent = r.parapet.materialLabel;
            $('dl-kpi-para-mom').textContent = fmtDlVal(pMom) + ' ' + u.momUnit;
            $('dl-kpi-para-mom-sub').textContent = showKnRef ? ('= ' + r.parapet.moment.toFixed(2) + ' kN-m/m') : 'UDL × roof projection';

            // Active values for formulas
            var pcA = (dc.rccUnitWt || 0) * u.uwFactor;
            var pfA = (dc.floorFinishUnitWt || 0) * u.uwFactor;
            var psA = (dc.screedUnitWt || 0) * u.uwFactor;
            var pbA = (dc.brickUnitWt || 0) * u.uwFactor;
            var pcpA = (dc.plasterUnitWt || 0) * u.uwFactor;
            var fTsA = (dc.floorSlabThk || 0) * u.lFactor;
            var fTfA = (dc.floorFinishThk || 0) * u.lFactor;
            var rTsA = (dc.roofSlabThk || 0) * u.lFactor;
            var rScrA = (dc.screedThk || 0) * u.lFactor;
            var rWCA = (dc.wearingCourseThk || 0) * u.lFactor;
            var rTilA = (dc.chequeredTileThk || 0) * u.lFactor;
            var rWPA = (dc.waterproofingLoad || 0) * u.areaFactor;
            var wThkA = (dc.wallThk || 0) * u.lFactor;
            var wOutA = (dc.plasterOutThk || 0) * u.lFactor;
            var wInA = (dc.plasterInThk || 0) * u.lFactor;
            var pTwA = (dc.parapetThk || 0) * u.lFactor;
            var pHA = (dc.parapetHeight || 0) * u.lFactor;
            var pProjA = (dc.roofProjection || 0) * u.lFactor;
            var pGamA = r.parapet.unitWt * u.uwFactor;

            // Floor slab
            $('dl-floor-sw-formula').textContent = fmtDlInputVal(fTsA) + ' × ' + fmtDlInputVal(pcA);
            $('dl-floor-sw-val').textContent = fmtDlVal(fSW);
            $('dl-floor-sw-mton').textContent = knRef(r.floor.selfWt, 'kN/m²');
            $('dl-floor-ff-formula').textContent = fmtDlInputVal(fTfA) + ' × ' + fmtDlInputVal(pfA);
            $('dl-floor-ff-val').textContent = fmtDlVal(fFF);
            $('dl-floor-ff-mton').textContent = knRef(r.floor.finish, 'kN/m²');
            if ($('dl-floor-super-val')) $('dl-floor-super-val').textContent = fmtDlVal(fSup);
            if ($('dl-floor-super-mton')) $('dl-floor-super-mton').textContent = knRef(r.floor.superimposed, 'kN/m²');
            $('dl-floor-total-val').textContent = fmtDlVal(fTot);
            $('dl-floor-total-mton').textContent = knRef(r.floor.total, 'kN/m²');

            // Roof slab
            var pcTxt = (dc.rccUnitWt !== null && dc.rccUnitWt !== '') ? fmtDlInputVal(pcA) : '—';
            $('dl-roof-pc-mirror').textContent = pcTxt;
            $('dl-roof-sw-note').textContent = 'Self-wt = ' + fmtDlVal(rSW) + ' ' + u.areaUnit;
            $('dl-roof-screed-note').textContent = '= ' + fmtDlVal(rScr) + ' ' + u.areaUnit;
            $('dl-roof-wc-note').textContent = '= ' + fmtDlVal(rWC) + ' ' + u.areaUnit;
            $('dl-roof-tile-note').textContent = '= ' + fmtDlVal(rTil) + ' ' + u.areaUnit;
            $('dl-roof-super-val').textContent = fmtDlVal(rSup);
            $('dl-roof-super-mton').textContent = knRef(r.roof.superimposed, 'kN/m²');
            var rExtraAct = (r.roof.extraTotal || 0) * u.areaFactor;
            $('dl-roof-formula').textContent = fmtDlInputVal(rTsA) + '×' + fmtDlInputVal(pcA) + ' + ' + fmtDlInputVal(rScrA) + '×' + fmtDlInputVal(psA) + ' + ' + fmtDlInputVal(rWCA) + '×' + fmtDlInputVal(psA) + ' + ' + fmtDlInputVal(rTilA) + '×' + fmtDlInputVal(psA) + ' + ' + fmtDlInputVal(rWPA) + (rExtraAct ? (' + ' + fmtDlVal(rExtraAct)) : '');
            $('dl-roof-total-val').textContent = fmtDlVal(rTot);
            $('dl-roof-total-mton').textContent = knRef(r.roof.total, 'kN/m²');

            // Brick wall (thicknesses entered in mm, displayed as mm/1000 in m-based formula or raw mm in mm-based formula)
            var wThkMm = (dc.wallThk || 0) * 1000;
            var wOutMm = (dc.plasterOutThk || 0) * 1000;
            var wInMm = (dc.plasterInThk || 0) * 1000;
            $('dl-wall-pc-mirror').textContent = pcTxt;
            $('dl-wall-formula').textContent = (u.lu === 'MILLIMETER')
                ? (fmtDlInputVal(pbA) + ' × ' + fmtDlInputVal(wThkMm) + ' + (' + fmtDlInputVal(wOutMm) + ' + ' + fmtDlInputVal(wInMm) + ') × ' + fmtDlInputVal(pcpA))
                : (fmtDlInputVal(pbA) + ' × (' + fmtDlInputVal(wThkMm) + '/1000) + ((' + fmtDlInputVal(wOutMm) + ' + ' + fmtDlInputVal(wInMm) + ')/1000) × ' + fmtDlInputVal(pcpA));
            $('dl-wall-val').textContent = fmtDlVal(wInt);
            $('dl-wall-mton').textContent = knRef(r.brickWall.intensity, 'kN/m²');
            if (wUdl !== null) {
                $('dl-wall-udl-val').textContent = fmtDlVal(wUdl);
                $('dl-wall-udl-mton').textContent = knRef(r.brickWall.udl, 'kN/m') || 'Intensity × Hw × (1 − Open%/100)';
            } else {
                $('dl-wall-udl-val').textContent = '—';
                $('dl-wall-udl-mton').textContent = 'Intensity × Hw × (1 − Open%/100)';
            }

            // Parapet wall
            $('dl-para-wt-disp').textContent = fmtDlInputVal(pGamA) + ' ' + u.uwUnit;
            if ($('dl-para-mat-note')) $('dl-para-mat-note').textContent = 'Active: ' + r.parapet.materialLabel;
            $('dl-para-udl-formula').textContent = fmtDlInputVal(pGamA) + ' × ' + fmtDlInputVal(pTwA) + ' × ' + fmtDlInputVal(pHA);
            $('dl-para-udl-val').textContent = fmtDlVal(pUdl);
            $('dl-para-udl-mton').textContent = knRef(r.parapet.udl, 'kN/m');
            $('dl-para-mom-val').textContent = fmtDlVal(pMom);
            $('dl-para-mom-note').textContent = fmtDlVal(pUdl) + ' × ' + fmtDlInputVal(pProjA) + (showKnRef ? ('  (= ' + r.parapet.moment.toFixed(2) + ' kN-m/m)') : '');

            // Live LOAD 1 STAAD summary table
            var sumBox = $('dl-load1-summary');
            if (sumBox) {
                var sum = state.lastResult && state.lastResult.model && state.lastResult.model.loadingsSummary;
                if (!sum || !sum.enabled) {
                    sumBox.innerHTML = '<span style="color:var(--text-muted);">No <code>LOAD 1</code> commands active. Enable the checkbox and enter Dead Load values above.</span>';
                } else {
                    var html = '<table class="data-table" style="font-size:11.5px;"><thead><tr><th>Level</th><th>Load Item</th><th>Count / Mode</th><th>Clear Height / Basis</th><th>Applied Value</th></tr></thead><tbody>';
                    if (sum.selfWeight) {
                        html += '<tr><td>All</td><td><code>SELFWEIGHT Y -1</code></td><td>Whole model</td><td>Factor −1.0</td><td>Auto from density</td></tr>';
                    }
                    (sum.rows || []).forEach(function (rw) {
                        html += '<tr><td>' + escHtml(rw.level) + '</td><td>Brickwork UDL</td><td>' + rw.count + ' periphery beam(s)</td><td>H<sub>clear</sub> = ' + fmtDlVal(rw.hClearM * u.lFactor, u.lu === 'MILLIMETER' ? 1 : 3) + ' ' + u.lShort + '</td><td><strong>-' + fmtDlVal(rw.udlKnM * u.lineFactor) + ' ' + u.lineUnit + '</strong></td></tr>';
                    });
                    if (sum.parapet) {
                        html += '<tr><td>' + escHtml(sum.parapet.level) + '</td><td>Parapet UDL' + (sum.parapet.momentIncluded ? ' + UMOM' : '') + '</td><td>' + sum.parapet.count + ' roof periphery beam(s)</td><td>' + (sum.parapet.momentIncluded ? ('Ecc. p = ' + fmtDlVal((dc.roofProjection || 0) * u.lFactor, 3) + ' ' + u.lShort) : 'UDL only') + '</td><td><strong>-' + fmtDlVal(sum.parapet.udlKnM * u.lineFactor) + ' ' + u.lineUnit + '</strong>' + (sum.parapet.momentIncluded ? (' · M=' + fmtDlVal(sum.parapet.momentKnMm * u.momFactor) + ' ' + u.momUnit) : '') + '</td></tr>';
                    }
                    (sum.floorRows || []).forEach(function (fr) {
                        html += '<tr><td>' + escHtml(fr.level) + '</td><td>FLOOR LOAD</td><td><span class="tag ' + (fr.dist === 'ONEWAY' ? 'tag-blue' : 'tag-slate') + '">' + escHtml(fr.dist) + '</span></td><td>' + escHtml(fr.basis) + '</td><td><strong>-' + fmtDlVal(fr.loadKnM2 * u.areaFactor) + ' ' + u.areaUnit + '</strong></td></tr>';
                    });
                    (sum.zoneRows || []).forEach(function (zr) {
                        var decRZ = (u.lu === 'MILLIMETER') ? 0 : 2;
                        var rngZ = 'Zone X: ' + fmtDlVal(zr.x1M * u.lFactor, decRZ) + '–' + fmtDlVal(zr.x2M * u.lFactor, decRZ) + ', Z: ' + fmtDlVal(zr.z1M * u.lFactor, decRZ) + '–' + fmtDlVal(zr.z2M * u.lFactor, decRZ) + ' ' + u.lShort;
                        html += '<tr><td>' + escHtml(zr.level) + '</td><td>' + escHtml(zr.area) + ' <span style="color:var(--text-muted);font-size:10.5px;">(' + escHtml(zr.item) + ')</span></td><td><span class="tag ' + (zr.dist === 'ONEWAY' ? 'tag-blue' : 'tag-slate') + '">' + escHtml(zr.dist) + '</span></td><td>' + rngZ + '</td><td><strong>-' + fmtDlVal(zr.loadKnM2 * u.areaFactor) + ' ' + u.areaUnit + '</strong></td></tr>';
                    });
                    html += renderCustomLoadSummaryRows(sum.customItems, 'dead', u);
                    html += '</tbody></table>';
                    sumBox.innerHTML = html;
                    bindDeleteCustomLoadButtons(sumBox);
                }
            }
            // Refresh Dead Zone status cells
            document.querySelectorAll('#dl-zones-table tbody tr [data-dzf-status]').forEach(function (st) {
                var zi = parseInt(st.getAttribute('data-dzf-status'), 10);
                var zn = (dc.zones || [])[zi];
                if (!zn) return;
                var zKn = Number(zn.loadKnM2) || 0;
                var x1 = Number(zn.x1), x2 = Number(zn.x2), z1 = Number(zn.z1), z2 = Number(zn.z2);
                if (![x1, x2, z1, z2].every(isFinite) || x2 <= x1 || z2 <= z1) {
                    st.innerHTML = '<span style="color:#dc2626;font-size:11px;font-weight:600;">Invalid X/Z</span>';
                } else if (!(zKn > 0)) {
                    st.innerHTML = '<span style="color:#b45309;font-size:11px;font-weight:600;">0 — enter load</span>';
                } else {
                    st.innerHTML = '<strong style="color:#15803d;">-' + fmtDlVal(zKn * u.areaFactor) + '</strong>';
                }
            });
        }

        function syncDeadLoadApplyControls() {
            var dc = ensureDeadCalcObj();
            if ($('dl-apply-staad')) $('dl-apply-staad').checked = (dc.applyToStaad !== false);
            if ($('dl-inc-sw')) $('dl-inc-sw').checked = (dc.includeSelfWeight !== false);
            if ($('dl-app-brick')) $('dl-app-brick').checked = (dc.applyBrickwork !== false);
            if ($('dl-app-floor')) $('dl-app-floor').checked = (dc.applyFloorLoad !== false);
            if ($('dl-app-zones')) $('dl-app-zones').checked = (dc.applyZonesDead !== false);
            if ($('dl-app-para')) $('dl-app-para').checked = (dc.applyParapet !== false);
            if ($('dl-inc-pmom')) $('dl-inc-pmom').checked = (dc.includeParapetMoment !== false);
            if ($('dl-slab-basis')) $('dl-slab-basis').value = dc.slabLoadBasis || 'auto';
            if ($('dl-floor-dist')) $('dl-floor-dist').value = dc.floorDistMode || 'auto';
            if ($('dl-zone-dist')) $('dl-zone-dist').value = dc.zoneDistMode || 'same';
        }

        function renderDeadZonesTable() {
            var wrap = $('dl-zones-wrap');
            var tbody = document.querySelector('#dl-zones-table tbody');
            if (!wrap || !tbody) return;
            var dc = ensureDeadCalcObj();
            if (!Array.isArray(dc.zones)) dc.zones = [];
            var u = dlUnitMeta();
            var zones = dc.zones;
            wrap.style.display = zones.length > 0 ? 'block' : 'none';
            tbody.innerHTML = '';
            var slabLevels = (typeof LoadingGenerator !== 'undefined' && LoadingGenerator.getZoneTargets)
                ? LoadingGenerator.getZoneTargets(state.project, state.lastResult && state.lastResult.grid, state.lastResult && state.lastResult.model)
                : (state.project.levels || []).filter(function (l) { return l.enabled && l.hasSlab && l.category !== 'plinth'; }).map(function (l) { return { id: l.id, group: 'Structural Levels', label: l.name, boundsM: null }; });
            function buildDeadZoneTargetOpts(selId) {
                var html = '', lastG = '';
                slabLevels.forEach(function (l) {
                    var g = l.group || 'Structural Levels';
                    if (g !== lastG) { if (lastG) html += '</optgroup>'; html += '<optgroup label="' + escHtml(g) + '">'; lastG = g; }
                    html += '<option value="' + escHtml(l.id) + '"' + (selId === l.id ? ' selected' : '') + '>' + escHtml(l.label || l.name) + '</option>';
                });
                if (lastG) html += '</optgroup>';
                return html;
            }
            zones.forEach(function (zn, idx) {
                if (slabLevels.length > 0 && !slabLevels.some(function (l) { return l.id === zn.levelId; })) {
                    zn.levelId = slabLevels[0].id;
                }
                var tr = document.createElement('tr');
                var lvOpts = buildDeadZoneTargetOpts(zn.levelId);
                var zKn = Number(zn.loadKnM2) || 0;
                var x1 = Number(zn.x1), x2 = Number(zn.x2), z1 = Number(zn.z1), z2 = Number(zn.z2);
                var stHtml = (![x1, x2, z1, z2].every(isFinite) || x2 <= x1 || z2 <= z1)
                    ? '<span style="color:#dc2626;font-size:11px;font-weight:600;">Invalid X/Z</span>'
                    : (!(zKn > 0) ? '<span style="color:#b45309;font-size:11px;font-weight:600;">0 — enter load</span>' : '<strong style="color:#15803d;">-' + fmtDlVal(zKn * u.areaFactor) + '</strong>');
                tr.innerHTML =
                    '<td><input type="text" data-dzf="label" value="' + escHtml(zn.label || '') + '" placeholder="e.g. Sunk Filling" style="min-width:110px;"></td>' +
                    '<td><select data-dzf="levelId">' + lvOpts + '</select></td>' +
                    '<td><input type="number" step="any" data-dzf="x1" value="' + (zn.x1 !== null && zn.x1 !== undefined ? fmtDlInputVal(Number(zn.x1) * u.lFactor) : '') + '"></td>' +
                    '<td><input type="number" step="any" data-dzf="x2" value="' + (zn.x2 !== null && zn.x2 !== undefined ? fmtDlInputVal(Number(zn.x2) * u.lFactor) : '') + '"></td>' +
                    '<td><input type="number" step="any" data-dzf="z1" value="' + (zn.z1 !== null && zn.z1 !== undefined ? fmtDlInputVal(Number(zn.z1) * u.lFactor) : '') + '"></td>' +
                    '<td><input type="number" step="any" data-dzf="z2" value="' + (zn.z2 !== null && zn.z2 !== undefined ? fmtDlInputVal(Number(zn.z2) * u.lFactor) : '') + '"></td>' +
                    '<td><input type="number" step="any" min="0" data-dzf="load" value="' + (zn.loadKnM2 !== null && zn.loadKnM2 !== undefined ? fmtDlInputVal(Number(zn.loadKnM2) * u.areaFactor) : '') + '" placeholder="0.00"></td>' +
                    '<td data-dzf-status="' + idx + '">' + stHtml + '</td>' +
                    '<td><button type="button" class="btn btn-sm btn-danger">✕</button></td>';
                tr.querySelector('button').onclick = function () {
                    dc.zones.splice(idx, 1);
                    renderDeadZonesTable();
                    ensureModelGenerated();
                    updateDeadLoadResults();
                };
                tr.querySelectorAll('select, input').forEach(function (inp) {
                    var f = inp.getAttribute('data-dzf');
                    var evt = (inp.tagName === 'SELECT') ? 'change' : 'input';
                    inp.addEventListener(evt, function () {
                        var curU = dlUnitMeta();
                        if (f === 'label') zn.label = inp.value;
                        else if (f === 'levelId') {
                            zn.levelId = inp.value;
                            var tgtD = slabLevels.find(function (l) { return l.id === inp.value; });
                            if (tgtD && tgtD.boundsM) {
                                zn.x1 = tgtD.boundsM.x1; zn.x2 = tgtD.boundsM.x2;
                                zn.z1 = tgtD.boundsM.z1; zn.z2 = tgtD.boundsM.z2;
                                renderDeadZonesTable();
                            }
                        }
                        else if (f === 'load') zn.loadKnM2 = (inp.value === '' ? null : (Number(inp.value) / curU.areaFactor));
                        else zn[f] = (inp.value === '' ? null : (Number(inp.value) / curU.lFactor));
                        ensureModelGenerated();
                        updateDeadLoadResults();
                    });
                });
                tbody.appendChild(tr);
            });
        }

        var DL_LABEL_MAP = [
            ['dl-lbl-f-rcc', 'floorLabels', 'rccWt'],
            ['dl-lbl-f-ff', 'floorLabels', 'ffWt'],
            ['dl-lbl-f-ts', 'floorLabels', 'slabThk'],
            ['dl-lbl-f-tf', 'floorLabels', 'ffThk'],
            ['dl-lbl-r-rcc', 'roofLabels', 'rccWt'],
            ['dl-lbl-r-screedwt', 'roofLabels', 'screedWt'],
            ['dl-lbl-r-ts', 'roofLabels', 'slabThk'],
            ['dl-lbl-r-screed', 'roofLabels', 'screedThk'],
            ['dl-lbl-r-wc', 'roofLabels', 'wcThk'],
            ['dl-lbl-r-tile', 'roofLabels', 'tileThk'],
            ['dl-lbl-r-wp', 'roofLabels', 'wpLoad']
        ];

        function ensureDeadLabelsAndRows() {
            var dc = ensureDeadCalcObj();
            var def = LoadingGenerator.createBlankDeadCalc();
            if (!dc.floorLabels) dc.floorLabels = Object.assign({}, def.floorLabels);
            if (!dc.roofLabels) dc.roofLabels = Object.assign({}, def.roofLabels);
            if (!Array.isArray(dc.floorExtraRows)) dc.floorExtraRows = [];
            if (!Array.isArray(dc.roofExtraRows)) dc.roofExtraRows = [];
            return dc;
        }

        function renderDeadExtraRows(kind) {
            var isFloor = (kind === 'floor');
            var tbody = $(isFloor ? 'dl-floor-extra-tbody' : 'dl-roof-extra-tbody');
            if (!tbody) return;
            var dc = ensureDeadLabelsAndRows();
            var list = isFloor ? dc.floorExtraRows : dc.roofExtraRows;
            var u = dlUnitMeta();
            tbody.innerHTML = '';

            list.forEach(function (row, idx) {
                var isDirect = (row.mode === 'direct');
                var loadKn = isDirect ? (Number(row.directKnM2) || 0) : ((Number(row.thkM) || 0) * (Number(row.uwKnM3) || 0));
                var tr = document.createElement('tr');
                if (isDirect) {
                    tr.innerHTML =
                        '<td><input type="text" class="cs-label-input" data-er="label" value="' + escHtml(row.label || '') + '" placeholder="Description"></td>' +
                        '<td class="cs-sym"><select data-er="mode" style="font-size:11px;padding:2px 3px;width:64px;"><option value="direct" selected>Area</option><option value="thk_uw">t × γ</option></select></td>' +
                        '<td class="cs-eq">=</td>' +
                        '<td class="cs-val"><input type="number" step="any" min="0" data-er="direct" value="' + (row.directKnM2 !== null && row.directKnM2 !== undefined ? fmtDlInputVal(Number(row.directKnM2) * u.areaFactor) : '') + '" placeholder="0.00"></td>' +
                        '<td class="cs-unit dl-area-unit">' + u.areaUnit + '</td>' +
                        '<td class="cs-note" style="display:flex;align-items:center;justify-content:space-between;gap:6px;"><span data-er-res>= ' + fmtDlVal(loadKn * u.areaFactor) + ' ' + u.areaUnit + '</span><button class="btn btn-sm btn-danger" data-er-del="1" style="padding:1px 6px;font-size:11px;">✕</button></td>';
                } else {
                    tr.innerHTML =
                        '<td><input type="text" class="cs-label-input" data-er="label" value="' + escHtml(row.label || '') + '" placeholder="Description"></td>' +
                        '<td class="cs-sym"><select data-er="mode" style="font-size:11px;padding:2px 3px;width:64px;"><option value="direct">Area</option><option value="thk_uw" selected>t × γ</option></select></td>' +
                        '<td class="cs-eq">=</td>' +
                        '<td class="cs-val" style="display:flex;gap:4px;"><input type="number" step="any" min="0" data-er="thk" value="' + (row.thkM !== null && row.thkM !== undefined ? fmtDlInputVal(Number(row.thkM) * u.lFactor) : '') + '" placeholder="t (' + u.lShort + ')" title="Thickness (' + u.lShort + ')">' +
                        '<input type="number" step="any" min="0" data-er="uw" value="' + (row.uwKnM3 !== null && row.uwKnM3 !== undefined ? fmtDlInputVal(Number(row.uwKnM3) * u.uwFactor) : '') + '" placeholder="γ" title="Unit Weight (' + u.uwUnit + ')"></td>' +
                        '<td class="cs-unit">' + u.lShort + '×' + u.fShort + '/' + u.lShort + '³</td>' +
                        '<td class="cs-note" style="display:flex;align-items:center;justify-content:space-between;gap:6px;"><span data-er-res>= ' + fmtDlVal(loadKn * u.areaFactor) + ' ' + u.areaUnit + '</span><button class="btn btn-sm btn-danger" data-er-del="1" style="padding:1px 6px;font-size:11px;">✕</button></td>';
                }
                tr.querySelector('[data-er-del]').onclick = function () {
                    list.splice(idx, 1);
                    renderDeadExtraRows(kind);
                    ensureModelGenerated();
                    updateDeadLoadResults();
                };
                var modeSel = tr.querySelector('[data-er="mode"]');
                modeSel.onchange = function () {
                    row.mode = modeSel.value;
                    renderDeadExtraRows(kind);
                    ensureModelGenerated();
                    updateDeadLoadResults();
                };
                var lblInp = tr.querySelector('[data-er="label"]');
                lblInp.oninput = function () {
                    row.label = lblInp.value;
                    scheduleAutosave();
                };
                var resSpan = tr.querySelector('[data-er-res]');
                function refreshRowRes() {
                    var curU = dlUnitMeta();
                    var lk = (row.mode === 'direct') ? (Number(row.directKnM2) || 0) : ((Number(row.thkM) || 0) * (Number(row.uwKnM3) || 0));
                    if (resSpan) resSpan.textContent = '= ' + fmtDlVal(lk * curU.areaFactor) + ' ' + curU.areaUnit;
                    ensureModelGenerated();
                    updateDeadLoadResults();
                }
                var dirInp = tr.querySelector('[data-er="direct"]');
                if (dirInp) dirInp.oninput = function () {
                    row.directKnM2 = (dirInp.value === '' ? null : (Number(dirInp.value) / dlUnitMeta().areaFactor));
                    refreshRowRes();
                };
                var thkInp = tr.querySelector('[data-er="thk"]');
                if (thkInp) thkInp.oninput = function () {
                    row.thkM = (thkInp.value === '' ? null : (Number(thkInp.value) / dlUnitMeta().lFactor));
                    refreshRowRes();
                };
                var uwInp = tr.querySelector('[data-er="uw"]');
                if (uwInp) uwInp.oninput = function () {
                    row.uwKnM3 = (uwInp.value === '' ? null : (Number(uwInp.value) / dlUnitMeta().uwFactor));
                    refreshRowRes();
                };
                tbody.appendChild(tr);
            });
        }

        function renderDeadLoadCalc() {
            if (!$('dl-rcc-wt')) return;
            var dc = ensureDeadLabelsAndRows();
            var u = dlUnitMeta();
            DL_LABEL_MAP.forEach(function (t) {
                var el = $(t[0]);
                if (el && dc[t[1]] && dc[t[1]][t[2]] !== undefined) el.value = dc[t[1]][t[2]];
            });
            DEAD_FIELD_MAP.forEach(function (pair) {
                var el = $(pair[0]);
                if (!el) return;
                var val = dc[pair[1]];
                var kind = pair[2];
                if (el.tagName === 'SELECT') el.value = val || 'rcc';
                else if (val === null || val === undefined || val === '') el.value = '';
                else el.value = fmtDlInputVal(dlConvertFromSI(val, kind, u));
            });
            renderDeadExtraRows('floor');
            renderDeadExtraRows('roof');
            renderDeadZonesTable();
            syncDeadLoadApplyControls();
            updateDeadLoadResults();
        }
        _renderDeadLoadCalc = renderDeadLoadCalc;

        DL_LABEL_MAP.forEach(function (t) {
            var el = $(t[0]);
            if (!el) return;
            el.addEventListener('input', function () {
                ensureDeadLabelsAndRows()[t[1]][t[2]] = el.value;
                scheduleAutosave();
            });
        });

        if ($('btn-dl-add-floor-row')) $('btn-dl-add-floor-row').onclick = function () {
            ensureDeadLabelsAndRows().floorExtraRows.push({
                id: InputManager.uid('dlf'),
                label: 'Additional Floor Layer',
                mode: 'direct',
                thkM: null,
                uwKnM3: null,
                directKnM2: null
            });
            renderDeadExtraRows('floor');
            scheduleAutosave();
        };
        if ($('btn-dl-add-roof-row')) $('btn-dl-add-roof-row').onclick = function () {
            ensureDeadLabelsAndRows().roofExtraRows.push({
                id: InputManager.uid('dlr'),
                label: 'Additional Roof Layer',
                mode: 'direct',
                thkM: null,
                uwKnM3: null,
                directKnM2: null
            });
            renderDeadExtraRows('roof');
            scheduleAutosave();
        };

        DEAD_FIELD_MAP.forEach(function (pair) {
            var el = $(pair[0]);
            if (!el) return;
            var kind = pair[2];
            var evt = (el.tagName === 'SELECT') ? 'change' : 'input';
            el.addEventListener(evt, function () {
                var dc = ensureDeadCalcObj();
                var u = dlUnitMeta();
                if (el.tagName === 'SELECT') dc[pair[1]] = el.value;
                else if (el.value === '') dc[pair[1]] = null;
                else dc[pair[1]] = dlConvertToSI(Number(el.value), kind, u);
                ensureModelGenerated();
                updateDeadLoadResults();
            });
        });

        [
            ['dl-apply-staad', 'applyToStaad'],
            ['dl-inc-sw', 'includeSelfWeight'],
            ['dl-app-brick', 'applyBrickwork'],
            ['dl-app-floor', 'applyFloorLoad'],
            ['dl-app-zones', 'applyZonesDead'],
            ['dl-app-para', 'applyParapet'],
            ['dl-inc-pmom', 'includeParapetMoment']
        ].forEach(function (pair) {
            var el = $(pair[0]);
            if (!el) return;
            el.onchange = function () {
                ensureDeadCalcObj()[pair[1]] = el.checked;
                ensureModelGenerated();
                updateDeadLoadResults();
            };
        });
        ['dl-slab-basis', 'dl-floor-dist', 'dl-zone-dist'].forEach(function (id) {
            var el = $(id);
            if (!el) return;
            el.onchange = function () {
                var key = (id === 'dl-slab-basis') ? 'slabLoadBasis' : (id === 'dl-zone-dist' ? 'zoneDistMode' : 'floorDistMode');
                ensureDeadCalcObj()[key] = el.value;
                ensureModelGenerated();
                updateDeadLoadResults();
            };
        });
        if ($('btn-dl-add-zone')) $('btn-dl-add-zone').onclick = function () {
            var dc = ensureDeadCalcObj();
            if (!Array.isArray(dc.zones)) dc.zones = [];
            var firstSlabLv = (state.project.levels || []).find(function (l) { return l.enabled && l.hasSlab && l.category !== 'plinth'; });
            dc.zones.push({
                id: InputManager.uid('dlz'),
                label: 'Special Dead Load Area',
                levelId: firstSlabLv ? firstSlabLv.id : '',
                x1: 0, x2: 5, z1: 0, z2: 5,
                loadKnM2: null
            });
            renderDeadZonesTable();
            ensureModelGenerated();
            updateDeadLoadResults();
        };

        if ($('btn-dl-load-ref')) $('btn-dl-load-ref').onclick = function () {
            state.project.loadings.dead.calc = LoadingGenerator.createReferenceDeadCalc();
            ensureModelGenerated();
            renderDeadLoadCalc();
            showToast('Loaded reference values & applied LOAD 1 Dead Load.', 'success');
        };
        if ($('btn-dl-sync-slabs')) $('btn-dl-sync-slabs').onclick = function () {
            var dc = ensureDeadCalcObj();
            var fMm = Number(state.project.slabs.floorThickness);
            var rMm = Number(state.project.slabs.roofThickness);
            if (fMm > 0) dc.floorSlabThk = Geometry.round(fMm / 1000, 4);
            if (rMm > 0) dc.roofSlabThk = Geometry.round(rMm / 1000, 4);
            ensureModelGenerated();
            renderDeadLoadCalc();
            showToast('Synced Floor & Roof slab thicknesses from Member Properties.', 'info');
        };
        if ($('btn-dl-clear')) $('btn-dl-clear').onclick = function () {
            confirmClear('Clear Dead Load Data?', 'Do you want to delete all Dead Load calculation values and extra rows?', function () {
                state.project.loadings.dead.calc = LoadingGenerator.createBlankDeadCalc();
                ensureModelGenerated();
                renderDeadLoadCalc();
                showToast('Cleared Dead Load calculation sheet.', 'info');
            });
        };

        // Live Load Calculation Sheets & Special Area Zones (LOAD 2)
        var LIVE_FIELD_MAP = [
            ['ll-floor', 'floorLoad'],
            ['ll-ahu', 'ahuLoad'],
            ['ll-machine', 'machineRoomLoad'],
            ['ll-toilet', 'toiletLoad'],
            ['ll-roof', 'roofLoad']
        ];

        var LL_LABEL_MAP = [
            ['ll-lbl-floor', 'floorLabels', 'floorLoad'],
            ['ll-lbl-ahu', 'floorLabels', 'ahuLoad'],
            ['ll-lbl-machine', 'floorLabels', 'machineRoomLoad'],
            ['ll-lbl-toilet', 'floorLabels', 'toiletLoad'],
            ['ll-lbl-roof', 'roofLabels', 'roofLoad']
        ];

        function ensureLiveCalcObj() {
            if (!state.project.loadings) state.project.loadings = LoadingGenerator.createDefaultLoadings();
            if (!state.project.loadings.live) state.project.loadings.live = { enabled: false, items: [], calc: LoadingGenerator.createBlankLiveCalc() };
            if (!state.project.loadings.live.calc) state.project.loadings.live.calc = LoadingGenerator.createBlankLiveCalc();
            var lc = state.project.loadings.live.calc;
            var def = LoadingGenerator.createBlankLiveCalc();
            if (!lc.floorLabels) lc.floorLabels = Object.assign({}, def.floorLabels);
            if (!lc.roofLabels) lc.roofLabels = Object.assign({}, def.roofLabels);
            if (!Array.isArray(lc.floorExtraRows)) lc.floorExtraRows = [];
            if (!Array.isArray(lc.roofExtraRows)) lc.roofExtraRows = [];
            if (!Array.isArray(lc.zones)) lc.zones = [];
            return lc;
        }

        function shortLiveLabel(txt, fallback) {
            var s = String(txt || '').trim();
            if (!s) return fallback;
            s = s.replace(/^live\s+load\s+(on|in)\s+/i, '');
            return s.length > 34 ? (s.slice(0, 31) + '...') : s;
        }

        function renderLiveExtraRows(kind) {
            var isFloor = (kind === 'floor');
            var tbody = $(isFloor ? 'll-floor-extra-tbody' : 'll-roof-extra-tbody');
            if (!tbody) return;
            var lc = ensureLiveCalcObj();
            var list = isFloor ? lc.floorExtraRows : lc.roofExtraRows;
            var u = dlUnitMeta();
            tbody.innerHTML = '';

            list.forEach(function (row, idx) {
                var isSum = (row.applyMode === 'sum');
                var tr = document.createElement('tr');
                tr.innerHTML =
                    '<td><input type="text" class="cs-label-input" data-ler="label" value="' + escHtml(row.label || '') + '" placeholder="Description"></td>' +
                    '<td class="cs-sym"><select data-ler="mode" style="font-size:11px;padding:2px 3px;width:66px;" title="Zone: assign to X-Z area below; + Total: add to all ' + (isFloor ? 'floor' : 'roof') + ' slabs"><option value="zone"' + (!isSum ? ' selected' : '') + '>Zone</option><option value="sum"' + (isSum ? ' selected' : '') + '>+ Total</option></select></td>' +
                    '<td class="cs-eq">=</td>' +
                    '<td class="cs-val"><input type="number" step="any" min="0" data-ler="val" value="' + (row.loadKnM2 !== null && row.loadKnM2 !== undefined ? fmtDlInputVal(Number(row.loadKnM2) * u.areaFactor) : '') + '" placeholder="0.00"></td>' +
                    '<td class="cs-unit dl-area-unit">' + u.areaUnit + '</td>' +
                    '<td class="cs-note" style="display:flex;align-items:center;justify-content:space-between;gap:6px;"><span data-ler-note>' + (isSum ? ('Added to ' + (isFloor ? 'Floor' : 'Roof') + ' Slab LL') : 'Assignable in Special Area Zones') + '</span><button type="button" class="btn btn-sm btn-danger" data-ler-del="1" style="padding:1px 6px;font-size:11px;">✕</button></td>';

                tr.querySelector('[data-ler-del]').onclick = function () {
                    var remId = row.id;
                    list.splice(idx, 1);
                    if (remId && Array.isArray(lc.zones)) {
                        lc.zones = lc.zones.filter(function (z) { return z.areaType !== ('extra:' + remId); });
                    }
                    renderLiveExtraRows(kind);
                    renderLiveZonesTable();
                    ensureModelGenerated();
                    updateLiveLoadResults();
                };
                var modeSel = tr.querySelector('[data-ler="mode"]');
                modeSel.onchange = function () {
                    row.applyMode = (modeSel.value === 'sum') ? 'sum' : 'zone';
                    if (row.applyMode === 'sum' && row.id && Array.isArray(lc.zones)) {
                        lc.zones = lc.zones.filter(function (z) { return z.areaType !== ('extra:' + row.id); });
                    }
                    var noteEl = tr.querySelector('[data-ler-note]');
                    if (noteEl) noteEl.textContent = (row.applyMode === 'sum') ? ('Added to ' + (isFloor ? 'Floor' : 'Roof') + ' Slab LL') : 'Assignable in Special Area Zones';
                    renderLiveZonesTable();
                    ensureModelGenerated();
                    updateLiveLoadResults();
                };
                var lblInp = tr.querySelector('[data-ler="label"]');
                lblInp.oninput = function () {
                    row.label = lblInp.value;
                    renderLiveZonesTable();
                    ensureModelGenerated();
                    updateLiveLoadResults();
                };
                var valInp = tr.querySelector('[data-ler="val"]');
                valInp.oninput = function () {
                    row.loadKnM2 = (valInp.value === '' ? null : (Number(valInp.value) / dlUnitMeta().areaFactor));
                    ensureModelGenerated();
                    updateLiveLoadResults();
                };
                tbody.appendChild(tr);
            });
        }

        function renderLiveZonesTable() {
            var wrap = $('ll-zones-wrap');
            var tbody = document.querySelector('#ll-zones-table tbody');
            if (!wrap || !tbody) return;
            var lc = ensureLiveCalcObj();
            var u = dlUnitMeta();
            var zones = lc.zones || [];
            wrap.style.display = zones.length > 0 ? 'block' : 'none';
            tbody.innerHTML = '';
            var slabLevels = (typeof LoadingGenerator !== 'undefined' && LoadingGenerator.getZoneTargets)
                ? LoadingGenerator.getZoneTargets(state.project, state.lastResult && state.lastResult.grid, state.lastResult && state.lastResult.model)
                : (state.project.levels || []).filter(function (l) { return l.enabled && l.hasSlab && l.category !== 'plinth'; }).map(function (l) { return { id: l.id, group: 'Structural Levels', label: l.name, boundsM: null }; });
            function buildLiveZoneTargetOpts(selId) {
                var html = '', lastG = '';
                slabLevels.forEach(function (l) {
                    var g = l.group || 'Structural Levels';
                    if (g !== lastG) { if (lastG) html += '</optgroup>'; html += '<optgroup label="' + escHtml(g) + '">'; lastG = g; }
                    html += '<option value="' + escHtml(l.id) + '"' + (selId === l.id ? ' selected' : '') + '>' + escHtml(l.label || l.name) + '</option>';
                });
                if (lastG) html += '</optgroup>';
                return html;
            }
            var zoneExtras = (lc.floorExtraRows || []).concat(lc.roofExtraRows || []).filter(function (er) {
                return er && er.applyMode !== 'sum';
            });
            function resolveZoneLoadKn(zn, lrObj, lcObj) {
                if (!zn) return 0;
                if (zn.areaType === 'ahu') return lrObj.ahuLoad;
                if (zn.areaType === 'machine') return lrObj.machineRoomLoad;
                if (zn.areaType === 'toilet') return lrObj.toiletLoad;
                if (typeof zn.areaType === 'string' && zn.areaType.indexOf('extra:') === 0) {
                    var exId = zn.areaType.slice(6);
                    var ex = (lrObj.floorExtras || []).concat(lrObj.roofExtras || []).find(function (x) { return x && x.id === exId; });
                    return ex ? ex.loadKnM2 : 0;
                }
                return Number(zn.loadKnM2) || 0;
            }
            function zoneLoadStatusHtml(zn, lrObj, lcObj, uObj) {
                var zKn = resolveZoneLoadKn(zn, lrObj, lcObj);
                var x1 = Number(zn.x1), x2 = Number(zn.x2), z1 = Number(zn.z1), z2 = Number(zn.z2);
                if (![x1, x2, z1, z2].every(isFinite) || x2 <= x1 || z2 <= z1) {
                    return '<span style="color:#dc2626;font-size:11px;font-weight:600;">Invalid X/Z</span>';
                }
                if (!(zKn > 0)) {
                    return '<span style="color:#b45309;font-size:11px;font-weight:600;">0 — enter value above</span>';
                }
                return '<strong style="color:#15803d;">-' + fmtDlVal(zKn * uObj.areaFactor) + '</strong>';
            }

            var lrCur = LoadingGenerator.computeLiveLoads(lc);
            zones.forEach(function (zn, idx) {
                // Auto-rebind orphaned or empty levelId to first active slab level so zone isn't silently dropped
                if (slabLevels.length > 0 && !slabLevels.some(function (l) { return l.id === zn.levelId; })) {
                    zn.levelId = slabLevels[0].id;
                }
                var tr = document.createElement('tr');
                var lvOpts = buildLiveZoneTargetOpts(zn.levelId);
                var areaOpts =
                    '<option value="ahu"' + (zn.areaType === 'ahu' ? ' selected' : '') + '>' + escHtml(shortLiveLabel(lc.floorLabels.ahuLoad, 'A.H.U. Area')) + '</option>' +
                    '<option value="machine"' + (zn.areaType === 'machine' ? ' selected' : '') + '>' + escHtml(shortLiveLabel(lc.floorLabels.machineRoomLoad, 'Machine Room')) + '</option>' +
                    '<option value="toilet"' + (zn.areaType === 'toilet' ? ' selected' : '') + '>' + escHtml(shortLiveLabel(lc.floorLabels.toiletLoad, 'Toilet Area')) + '</option>';
                zoneExtras.forEach(function (er) {
                    var val = 'extra:' + er.id;
                    areaOpts += '<option value="' + escHtml(val) + '"' + (zn.areaType === val ? ' selected' : '') + '>' + escHtml(shortLiveLabel(er.label, 'Extra Area')) + '</option>';
                });
                tr.innerHTML =
                    '<td><select data-zf="areaType">' + areaOpts + '</select></td>' +
                    '<td><select data-zf="levelId">' + lvOpts + '</select></td>' +
                    '<td><input type="number" step="any" data-zf="x1" value="' + (zn.x1 !== null && zn.x1 !== undefined ? fmtDlInputVal(Number(zn.x1) * u.lFactor) : '') + '"></td>' +
                    '<td><input type="number" step="any" data-zf="x2" value="' + (zn.x2 !== null && zn.x2 !== undefined ? fmtDlInputVal(Number(zn.x2) * u.lFactor) : '') + '"></td>' +
                    '<td><input type="number" step="any" data-zf="z1" value="' + (zn.z1 !== null && zn.z1 !== undefined ? fmtDlInputVal(Number(zn.z1) * u.lFactor) : '') + '"></td>' +
                    '<td><input type="number" step="any" data-zf="z2" value="' + (zn.z2 !== null && zn.z2 !== undefined ? fmtDlInputVal(Number(zn.z2) * u.lFactor) : '') + '"></td>' +
                    '<td data-zf-status="' + idx + '">' + zoneLoadStatusHtml(zn, lrCur, lc, u) + '</td>' +
                    '<td><button type="button" class="btn btn-sm btn-danger">✕</button></td>';
                tr.querySelector('button').onclick = function () {
                    lc.zones.splice(idx, 1);
                    renderLiveZonesTable();
                    ensureModelGenerated();
                    updateLiveLoadResults();
                };
                tr.querySelectorAll('select, input').forEach(function (inp) {
                    var f = inp.getAttribute('data-zf');
                    var evt = (inp.tagName === 'SELECT') ? 'change' : 'input';
                    inp.addEventListener(evt, function () {
                        var curU = dlUnitMeta();
                        if (f === 'areaType') zn.areaType = inp.value;
                        else if (f === 'levelId') {
                            zn.levelId = inp.value;
                            var tgtL = slabLevels.find(function (l) { return l.id === inp.value; });
                            if (tgtL && tgtL.boundsM) {
                                zn.x1 = tgtL.boundsM.x1; zn.x2 = tgtL.boundsM.x2;
                                zn.z1 = tgtL.boundsM.z1; zn.z2 = tgtL.boundsM.z2;
                                renderLiveZonesTable();
                            }
                        }
                        else zn[f] = (inp.value === '' ? null : (Number(inp.value) / curU.lFactor));
                        ensureModelGenerated();
                        updateLiveLoadResults();
                        var st = tr.querySelector('[data-zf-status]');
                        if (st) st.innerHTML = zoneLoadStatusHtml(zn, LoadingGenerator.computeLiveLoads(lc), lc, curU);
                    });
                });
                tbody.appendChild(tr);
            });
        }

        function updateLiveLoadResults() {
            if (!$('ll-kpi-floor') || typeof LoadingGenerator === 'undefined') return;
            var lc = ensureLiveCalcObj();
            var lr = LoadingGenerator.computeLiveLoads(lc);
            var u = dlUnitMeta();

            // Always refresh shared unit labels too
            document.querySelectorAll('.dl-len-unit').forEach(function (el) { el.textContent = u.lShort; });
            document.querySelectorAll('.dl-area-unit').forEach(function (el) { el.textContent = u.areaUnit; });

            if ($('ll-kpi-floor-lbl')) $('ll-kpi-floor-lbl').textContent = shortLiveLabel(lc.floorLabels.floorLoad, 'Floor Slab LL');
            if ($('ll-kpi-ahu-lbl')) $('ll-kpi-ahu-lbl').textContent = shortLiveLabel(lc.floorLabels.ahuLoad, 'A.H.U. Area LL');
            if ($('ll-kpi-machine-lbl')) $('ll-kpi-machine-lbl').textContent = shortLiveLabel(lc.floorLabels.machineRoomLoad, 'Machine Room LL');
            if ($('ll-kpi-toilet-lbl')) $('ll-kpi-toilet-lbl').textContent = shortLiveLabel(lc.floorLabels.toiletLoad, 'Toilet Area LL');
            if ($('ll-kpi-roof-lbl')) $('ll-kpi-roof-lbl').textContent = shortLiveLabel(lc.roofLabels.roofLoad, 'Roof Slab LL');

            $('ll-kpi-floor').textContent = fmtDlVal(lr.floorTotal * u.areaFactor) + ' ' + u.areaUnit;
            if ($('ll-kpi-floor-sub')) {
                $('ll-kpi-floor-sub').textContent = lr.floorExtraSum > 0
                    ? ('Base ' + fmtDlVal(lr.floorLoad * u.areaFactor) + ' + Extra ' + fmtDlVal(lr.floorExtraSum * u.areaFactor))
                    : 'General floor slabs';
            }
            $('ll-kpi-ahu').textContent = fmtDlVal(lr.ahuLoad * u.areaFactor) + ' ' + u.areaUnit;
            $('ll-kpi-machine').textContent = fmtDlVal(lr.machineRoomLoad * u.areaFactor) + ' ' + u.areaUnit;
            $('ll-kpi-toilet').textContent = fmtDlVal(lr.toiletLoad * u.areaFactor) + ' ' + u.areaUnit;
            $('ll-kpi-roof').textContent = fmtDlVal(lr.roofTotal * u.areaFactor) + ' ' + u.areaUnit;
            if ($('ll-kpi-roof-sub')) {
                $('ll-kpi-roof-sub').textContent = lr.roofExtraSum > 0
                    ? ('Base ' + fmtDlVal(lr.roofLoad * u.areaFactor) + ' + Extra ' + fmtDlVal(lr.roofExtraSum * u.areaFactor))
                    : 'Roof slab level(s)';
            }

            // Show total rows when any "+ Total" extra lines contribute
            var fTotRow = $('ll-floor-total-row');
            if (fTotRow) {
                var showFTot = lr.floorExtraSum > 0;
                fTotRow.style.display = showFTot ? '' : 'none';
                if (showFTot) {
                    $('ll-floor-total-val').textContent = fmtDlVal(lr.floorTotal * u.areaFactor);
                    $('ll-floor-total-note').textContent = fmtDlVal(lr.floorLoad * u.areaFactor) + ' + ' + fmtDlVal(lr.floorExtraSum * u.areaFactor) + ' ' + u.areaUnit;
                }
            }
            var rTotRow = $('ll-roof-total-row');
            if (rTotRow) {
                var showRTot = lr.roofExtraSum > 0;
                rTotRow.style.display = showRTot ? '' : 'none';
                if (showRTot) {
                    $('ll-roof-total-val').textContent = fmtDlVal(lr.roofTotal * u.areaFactor);
                    $('ll-roof-total-note').textContent = fmtDlVal(lr.roofLoad * u.areaFactor) + ' + ' + fmtDlVal(lr.roofExtraSum * u.areaFactor) + ' ' + u.areaUnit;
                }
            }

            // Refresh zone Load status cells whenever live load inputs or units change
            document.querySelectorAll('#ll-zones-table tbody tr [data-zf-status]').forEach(function (st) {
                var zi = parseInt(st.getAttribute('data-zf-status'), 10);
                var zn = (lc.zones || [])[zi];
                if (!zn) return;
                var zKn = (zn.areaType === 'ahu') ? lr.ahuLoad
                    : (zn.areaType === 'machine') ? lr.machineRoomLoad
                    : (zn.areaType === 'toilet') ? lr.toiletLoad
                    : (typeof zn.areaType === 'string' && zn.areaType.indexOf('extra:') === 0)
                        ? ((lr.floorExtras || []).concat(lr.roofExtras || []).find(function (x) { return x && x.id === zn.areaType.slice(6); }) || {}).loadKnM2 || 0
                        : (Number(zn.loadKnM2) || 0);
                var x1 = Number(zn.x1), x2 = Number(zn.x2), z1 = Number(zn.z1), z2 = Number(zn.z2);
                if (![x1, x2, z1, z2].every(isFinite) || x2 <= x1 || z2 <= z1) {
                    st.innerHTML = '<span style="color:#dc2626;font-size:11px;font-weight:600;">Invalid X/Z</span>';
                } else if (!(zKn > 0)) {
                    st.innerHTML = '<span style="color:#b45309;font-size:11px;font-weight:600;">0 — enter value above</span>';
                } else {
                    st.innerHTML = '<strong style="color:#15803d;">-' + fmtDlVal(zKn * u.areaFactor) + '</strong>';
                }
            });

            var sumBox = $('ll-load2-summary');
            if (sumBox) {
                var lSum = state.lastResult && state.lastResult.model && state.lastResult.model.loadingsSummary && state.lastResult.model.loadingsSummary.live;
                if (!lSum || !lSum.enabled || (!lSum.rows.length && !(lSum.customItems && lSum.customItems.length))) {
                    sumBox.innerHTML = '<span style="color:var(--text-muted);">No <code>LOAD 2</code> commands active. Enable the checkbox and enter Floor/Roof live load (and optional Special Area Zones) above.</span>';
                } else {
                    var decR = (u.lu === 'MILLIMETER') ? 0 : 2;
                    var html = '<table class="data-table" style="font-size:11.5px;"><thead><tr><th>Level</th><th>Load Item</th><th>Count / Mode</th><th>Area / Range</th><th>Applied Value</th></tr></thead><tbody>';
                    lSum.rows.forEach(function (rw) {
                        var hasRng = (typeof rw.x1M === 'number' && typeof rw.x2M === 'number' && typeof rw.z1M === 'number' && typeof rw.z2M === 'number');
                        var rngTxt = hasRng
                            ? ((rw.isZone ? 'Zone ' : (rw.bayCount ? (rw.bayCount + ' bay(s) · ') : '')) + 'X: ' + fmtDlVal(rw.x1M * u.lFactor, decR) + '–' + fmtDlVal(rw.x2M * u.lFactor, decR) + ', Z: ' + fmtDlVal(rw.z1M * u.lFactor, decR) + '–' + fmtDlVal(rw.z2M * u.lFactor, decR) + ' ' + u.lShort)
                            : '—';
                        var itemTxt = (rw.area ? (escHtml(rw.area) + ' <span style="color:var(--text-muted);font-size:10.5px;">(' + escHtml(rw.item || 'FLOOR LOAD') + ')</span>') : escHtml(rw.item || 'FLOOR LOAD'));
                        html += '<tr><td>' + escHtml(rw.level) + '</td><td>' + itemTxt + '</td><td><span class="tag ' + (rw.dist === 'ONEWAY' ? 'tag-blue' : 'tag-slate') + '">' + escHtml(rw.dist) + '</span></td><td>' + rngTxt + '</td><td><strong>-' + fmtDlVal(rw.loadKnM2 * u.areaFactor) + ' ' + u.areaUnit + '</strong></td></tr>';
                    });
                    html += renderCustomLoadSummaryRows(lSum.customItems, 'live', u);
                    html += '</tbody></table>';
                    sumBox.innerHTML = html;
                    bindDeleteCustomLoadButtons(sumBox);
                }
            }
            // When Auto IS 456 secondary beam criteria is active, Live Load changes immediately revise beam layout!
            if (state.project && state.project.options && state.project.options.beamArrangement === 'sec_auto_is456') {
                renderAutoSecAuditTable();
            }
        }

        function syncLiveLoadApplyControls() {
            var lc = ensureLiveCalcObj();
            if ($('ll-apply-staad')) $('ll-apply-staad').checked = (lc.applyToStaad !== false);
            if ($('ll-app-floor')) $('ll-app-floor').checked = (lc.applyFloorLive !== false);
            if ($('ll-app-roof')) $('ll-app-roof').checked = (lc.applyRoofLive !== false);
            if ($('ll-app-zones')) $('ll-app-zones').checked = (lc.applyZonesLive !== false);
            if ($('ll-floor-dist')) $('ll-floor-dist').value = lc.floorDistMode || 'auto';
            if ($('ll-zone-dist')) $('ll-zone-dist').value = lc.zoneDistMode || 'same';
        }

        function renderLiveLoadCalc() {
            if (!$('ll-floor')) return;
            var lc = ensureLiveCalcObj();
            var u = dlUnitMeta();
            LL_LABEL_MAP.forEach(function (t) {
                var el = $(t[0]);
                if (el && lc[t[1]] && lc[t[1]][t[2]] !== undefined) el.value = lc[t[1]][t[2]];
            });
            LIVE_FIELD_MAP.forEach(function (pair) {
                var el = $(pair[0]);
                if (!el) return;
                var val = lc[pair[1]];
                if (val === null || val === undefined || val === '') el.value = '';
                else el.value = fmtDlInputVal(dlConvertFromSI(val, 'area', u));
            });
            syncLiveLoadApplyControls();
            renderLiveExtraRows('floor');
            renderLiveExtraRows('roof');
            renderLiveZonesTable();
            updateLiveLoadResults();
        }
        _renderLiveLoadCalc = renderLiveLoadCalc;

        LL_LABEL_MAP.forEach(function (t) {
            var el = $(t[0]);
            if (!el) return;
            el.addEventListener('input', function () {
                ensureLiveCalcObj()[t[1]][t[2]] = el.value;
                renderLiveZonesTable();
                scheduleAutosave();
                updateLiveLoadResults();
            });
        });

        if ($('btn-ll-add-floor-row')) $('btn-ll-add-floor-row').onclick = function () {
            ensureLiveCalcObj().floorExtraRows.push({
                id: InputManager.uid('llf'),
                label: 'Additional Floor Live Load',
                applyMode: 'zone',
                loadKnM2: null
            });
            renderLiveExtraRows('floor');
            renderLiveZonesTable();
            scheduleAutosave();
        };
        if ($('btn-ll-add-roof-row')) $('btn-ll-add-roof-row').onclick = function () {
            ensureLiveCalcObj().roofExtraRows.push({
                id: InputManager.uid('llr'),
                label: 'Additional Roof Live Load',
                applyMode: 'zone',
                loadKnM2: null
            });
            renderLiveExtraRows('roof');
            renderLiveZonesTable();
            scheduleAutosave();
        };

        LIVE_FIELD_MAP.forEach(function (pair) {
            var el = $(pair[0]);
            if (!el) return;
            el.addEventListener('input', function () {
                var lc = ensureLiveCalcObj();
                var u = dlUnitMeta();
                lc[pair[1]] = (el.value === '' ? null : dlConvertToSI(Number(el.value), 'area', u));
                ensureModelGenerated();
                updateLiveLoadResults();
            });
        });
        [
            ['ll-apply-staad', 'applyToStaad'],
            ['ll-app-floor', 'applyFloorLive'],
            ['ll-app-roof', 'applyRoofLive'],
            ['ll-app-zones', 'applyZonesLive']
        ].forEach(function (pair) {
            var el = $(pair[0]);
            if (!el) return;
            el.onchange = function () {
                ensureLiveCalcObj()[pair[1]] = el.checked;
                ensureModelGenerated();
                updateLiveLoadResults();
            };
        });
        [
            ['ll-floor-dist', 'floorDistMode'],
            ['ll-zone-dist', 'zoneDistMode']
        ].forEach(function (pair) {
            var el = $(pair[0]);
            if (!el) return;
            el.onchange = function () {
                ensureLiveCalcObj()[pair[1]] = el.value;
                ensureModelGenerated();
                updateLiveLoadResults();
            };
        });
        if ($('btn-ll-add-zone')) $('btn-ll-add-zone').onclick = function () {
            var lc = ensureLiveCalcObj();
            var firstSlabLv = (state.project.levels || []).find(function (l) { return l.enabled && l.hasSlab && l.category !== 'plinth'; });
            lc.zones.push({
                id: InputManager.uid('llz'),
                areaType: 'ahu',
                levelId: firstSlabLv ? firstSlabLv.id : '',
                x1: 0, x2: 5, z1: 0, z2: 5
            });
            renderLiveZonesTable();
            ensureModelGenerated();
            updateLiveLoadResults();
        };
        if ($('btn-ll-clear')) $('btn-ll-clear').onclick = function () {
            confirmClear('Clear Live Load Data?', 'Do you want to delete all Live Load calculation values, extra rows, and zones?', function () {
                state.project.loadings.live.calc = LoadingGenerator.createBlankLiveCalc();
                ensureModelGenerated();
                renderLiveLoadCalc();
                showToast('Cleared Live Load calculation sheet.', 'info');
            });
        };

        // Tab 5: Subtabs & Properties
        document.querySelectorAll('#prop-subtabs .subtab-btn').forEach(function (btn) {
            btn.onclick = function () {
                var target = btn.getAttribute('data-subtab');
                document.querySelectorAll('#prop-subtabs .subtab-btn').forEach(function (b) { b.classList.toggle('active', b === btn); });
                document.querySelectorAll('#tab-properties .subtab-pane').forEach(function (pane) { pane.classList.toggle('active', pane.id === target); });
            };
        });
        $('col-dim-x').oninput = function (e) { state.project.column.dimX = e.target.value === '' ? null : Number(e.target.value); renderColumnAxisDiagram(); ensureModelGenerated(); };
        $('col-dim-z').oninput = function (e) { state.project.column.dimZ = e.target.value === '' ? null : Number(e.target.value); renderColumnAxisDiagram(); ensureModelGenerated(); };
        $('col-orientation').onchange = function (e) {
            state.project.column.orientation = e.target.value;
            e.target.classList.toggle('missing-field', !e.target.value);
            renderColumnAxisDiagram();
            ensureModelGenerated();
            renderSampleBanner();
        };
        $('btn-add-beam-sec').onclick = function () {
            state.project.extraBeamSections.push({ label: 'B' + (state.project.extraBeamSections.length + 1), width: 250, depth: 500, notes: '' });
            renderExtraBeamsTable();
        };
        $('btn-add-slab-sec').onclick = function () {
            state.project.slabs.extraThicknesses.push({ label: '', thickness: 150, notes: '' });
            renderExtraSlabsTable();
        };
        $('slab-modelling-mode').onchange = function (e) {
            state.project.slabs.mode = e.target.value;
            e.target.classList.toggle('missing-field', !e.target.value);
            updateSlabModeUI();
            ensureModelGenerated();
            renderSampleBanner();
        };
        $('slab-mesh-size').oninput = function (e) { state.project.slabs.meshSize = e.target.value === '' ? null : Number(e.target.value); ensureModelGenerated(); };
        $('slab-floor-thk').oninput = function (e) { state.project.slabs.floorThickness = e.target.value === '' ? null : Number(e.target.value); ensureModelGenerated(); };
        $('slab-roof-thk').oninput = function (e) { state.project.slabs.roofThickness = e.target.value === '' ? null : Number(e.target.value); ensureModelGenerated(); };
        $('slab-split-beams').onchange = function (e) { state.project.slabs.splitBeamsAtMesh = e.target.checked; ensureModelGenerated(); };

        // Materials
        function bindMat(id, field, isNum) {
            $(id).oninput = function (e) {
                state.project.materials[field] = isNum ? (e.target.value === '' ? null : Number(e.target.value)) : e.target.value;
                e.target.classList.toggle('missing-field', e.target.value === '');
                ensureModelGenerated();
                renderSampleBanner();
            };
        }
        bindMat('mat-name', 'name', false);
        bindMat('mat-e', 'e', true);
        bindMat('mat-poisson', 'poisson', true);
        bindMat('mat-density', 'density', true);
        bindMat('mat-alpha', 'alpha', true);
        bindMat('mat-damp', 'damping', true);
        if ($('mat-slab-zero-en')) $('mat-slab-zero-en').onchange = function (e) {
            state.project.materials.assignZeroDensityToSlabs = e.target.checked;
            ensureModelGenerated();
        };
        if ($('mat-slab-zero-name')) $('mat-slab-zero-name').oninput = function (e) {
            state.project.materials.slabMatName = e.target.value;
            ensureModelGenerated();
        };
        if ($('mat-slab-zero-density')) $('mat-slab-zero-density').oninput = function (e) {
            state.project.materials.slabMatDensity = e.target.value === '' ? null : Number(e.target.value);
            ensureModelGenerated();
        };
        $('btn-mat-preset-m25').onclick = function () {
            state.project.materials = InputManager.getMaterialPreset('M25', state.project.lengthUnit, state.project.forceUnit);
            renderAllFromProject();
            showToast('Loaded M25 concrete reference values (IS 456). Verify before use.', 'info');
        };
        $('btn-mat-preset-m30').onclick = function () {
            state.project.materials = InputManager.getMaterialPreset('M30', state.project.lengthUnit, state.project.forceUnit);
            renderAllFromProject();
            showToast('Loaded M30 concrete reference values (IS 456). Verify before use.', 'info');
        };
        $('btn-mat-clear').onclick = function () {
            confirmClear('Clear Material Constants?', 'Do you want to delete all entered material constants (name, E, Poisson, density, alpha, damping)?', function () {
                state.project.materials = { name: '', e: null, poisson: null, density: null, alpha: null, damping: null, assignZeroDensityToSlabs: true, slabMatName: '', slabMatDensity: 0.001 };
                renderAllFromProject();
                showToast('Cleared material constants.', 'info');
            });
        };

        // Overrides
        $('btn-add-col-override').onclick = function () {
            state.project.overrides.columns.push({ location: 'X1-Z1', level: '', shape: 'rectangular', diaMm: null, dimX: state.project.column.dimX || 450, dimZ: state.project.column.dimZ || 750, beta: '' });
            renderOverridesTables();
        };
        $('btn-add-beam-override').onclick = function () {
            state.project.overrides.beams.push({ gridline: 'Z1', direction: 'X', level: '', width: 350, depth: 650 });
            renderOverridesTables();
        };

        // Tab 6: Modelling Options (warn before overwriting user settings via scope preset!)
        $('opt-scope-preset').onchange = function (e) {
            var v = e.target.value;
            var opt = state.project.options;
            var prevPreset = opt.scopePreset || 'custom';
            function applyPresetNow() {
                opt.scopePreset = v;
                if (v === 'complete') {
                    opt.genColumns = true; opt.genMainBeams = true; opt.genSecBeams = true; opt.genSupports = true;
                    state.project.slabs.mode = 'plates';
                } else if (v === 'frame_only') {
                    opt.genColumns = true; opt.genMainBeams = true; opt.genSecBeams = true; opt.genSupports = true;
                    state.project.slabs.mode = 'disabled';
                }
                $('opt-level-filter-wrap').style.display = (v === 'selected_levels') ? 'block' : 'none';
                renderAllFromProject();
            }
            if (v === 'complete' || v === 'frame_only') {
                var targetLabel = (v === 'complete') ? 'Complete Building (Slabs = Plate Mesh, all members ON)' : 'Frame Only (Slabs = Disabled, all members ON)';
                showModal(
                    'Change Modelling Scope Preset?',
                    '<p style="margin:0;font-size:12.5px;">Switching to <strong>' + escHtml(targetLabel) + '</strong> will update your current component toggles and slab modelling mode. Continue?</p>',
                    [
                        { label: 'Keep Current Settings', cls: 'btn', onClick: function () { e.target.value = prevPreset; } },
                        { label: 'Apply Preset', cls: 'btn btn-primary', onClick: applyPresetNow }
                    ]
                );
                return;
            }
            applyPresetNow();
        };
        $('opt-gen-columns').onchange = function (e) { state.project.options.genColumns = e.target.checked; ensureModelGenerated(); };
        $('opt-gen-main-beams').onchange = function (e) { state.project.options.genMainBeams = e.target.checked; ensureModelGenerated(); };
        $('opt-gen-sec-beams').onchange = function (e) {
            state.project.options.genSecBeams = e.target.checked;
            $('opt-include-plinth-sec').disabled = !e.target.checked;
            ensureModelGenerated();
        };
        $('opt-include-plinth-sec').onchange = function (e) {
            state.project.options.includePlinthSecondaryBeams = e.target.checked;
            ensureModelGenerated();
        };
        if ($('opt-auto-frame-add-cols')) {
            $('opt-auto-frame-add-cols').onchange = function (e) {
                state.project.options.autoFrameAdditionalCols = e.target.checked;
                ensureModelGenerated();
                renderOverviewStats();
            };
        }
        $('opt-gen-supports').onchange = function (e) { state.project.options.genSupports = e.target.checked; ensureModelGenerated(); };
        $('opt-include-job-info').onchange = function (e) { state.project.options.includeJobInfo = e.target.checked; ensureModelGenerated(); };

        $('opt-support-type').onchange = function (e) {
            state.project.options.supportType = e.target.value;
            e.target.classList.toggle('missing-field', !e.target.value);
            $('opt-custom-support-panel').style.display = (e.target.value === 'CUSTOM') ? 'block' : 'none';
            ensureModelGenerated();
            renderSampleBanner();
        };
        document.querySelectorAll('.sup-rel').forEach(function (cb) {
            cb.onchange = function () {
                var rels = [];
                document.querySelectorAll('.sup-rel:checked').forEach(function (c) { rels.push(c.value); });
                state.project.options.supportReleases = rels;
                ensureModelGenerated();
            };
        });
        $('opt-beam-arrangement').onchange = function (e) {
            state.project.options.beamArrangement = e.target.value;
            e.target.classList.toggle('missing-field', !e.target.value);
            if ($('opt-sec-count')) $('opt-sec-count').disabled = (e.target.value === 'sec_auto_is456');
            $('beam-arrangement-note').textContent = (e.target.value === 'sec_auto_is456')
                ? 'IS 456 Annex D auto mode: Normal (<= 5 kN/m²) assumed if no Live Load entered; automatically revises to Heavy (> 5 kN/m²) once LL is entered in Tab 4.'
                : ((e.target.value === 'sec_along_x' || e.target.value === 'sec_along_z' || e.target.value === 'sec_larger_span_auto')
                    ? 'Fixed mode: places secondary beams in EVERY bay regardless of lx/ly size. Select "Auto (IS 456 lx / ly Criteria)" above to apply the spacing & count rules automatically.'
                    : (state.project.options.beamArrangementNote || ''));
            ensureModelGenerated();
            renderAutoSecAuditTable();
            renderSampleBanner();
        };
        if ($('opt-auto-sec-tie')) {
            $('opt-auto-sec-tie').onchange = function (e) {
                state.project.options.autoSecTieBreaker = (e.target.value === 'Z') ? 'Z' : 'X';
                ensureModelGenerated();
                renderAutoSecAuditTable();
            };
        }
        $('opt-sec-count').oninput = function (e) {
            state.project.options.secondaryCountPerBay = Math.max(0, parseInt(e.target.value, 10) || 0);
            renderLevelSecCountTable();
            ensureModelGenerated();
        };
        $('opt-split-main-at-sec').onchange = function (e) { state.project.options.splitMainAtSecondary = (e.target.value === 'yes'); ensureModelGenerated(); };
        if ($('opt-gen-groups')) {
            $('opt-gen-groups').onchange = function (e) {
                state.project.options.generateGroups = e.target.checked;
                ensureModelGenerated();
            };
        }
        if ($('opt-release-sec-beams')) {
            $('opt-release-sec-beams').onchange = function (e) {
                state.project.options.releaseSecondaryBeams = e.target.checked;
                if ($('opt-sec-release-controls')) $('opt-sec-release-controls').style.display = e.target.checked ? 'block' : 'none';
                ensureModelGenerated();
                if (state.currentTab === 'preview-3d' && ThreePreview.initialized) ThreePreview.updateModel(state.project, state.lastResult, true);
            };
        }
        if ($('opt-sec-release-scope')) {
            $('opt-sec-release-scope').onchange = function (e) {
                state.project.options.secBeamReleaseScope = e.target.value;
                ensureModelGenerated();
                if (state.currentTab === 'preview-3d' && ThreePreview.initialized) ThreePreview.updateModel(state.project, state.lastResult, true);
            };
        }
        document.querySelectorAll('.sec-rel-start-cb').forEach(function (cb) {
            cb.onchange = function () {
                state.project.options.secBeamReleaseStart = Array.from(document.querySelectorAll('.sec-rel-start-cb:checked')).map(function (c) { return c.value; });
                ensureModelGenerated();
            };
        });
        document.querySelectorAll('.sec-rel-end-cb').forEach(function (cb) {
            cb.onchange = function () {
                state.project.options.secBeamReleaseEnd = Array.from(document.querySelectorAll('.sec-rel-end-cb:checked')).map(function (c) { return c.value; });
                ensureModelGenerated();
            };
        });
        $('opt-start-node').oninput = function (e) { state.project.options.startNodeId = Math.max(1, parseInt(e.target.value, 10) || 1); ensureModelGenerated(); };
        $('opt-start-member').oninput = function (e) { state.project.options.startMemberId = Math.max(1, parseInt(e.target.value, 10) || 1); ensureModelGenerated(); };
        $('opt-plate-mode').onchange = function (e) {
            state.project.options.plateNumberingMode = e.target.value;
            $('opt-start-plate').disabled = (e.target.value !== 'manual');
            ensureModelGenerated();
        };
        $('opt-start-plate').oninput = function (e) { state.project.options.startPlateId = Math.max(1, parseInt(e.target.value, 10) || 1); ensureModelGenerated(); };
        $('opt-node-inc').oninput = function (e) { state.project.options.nodeIncrement = Math.max(1, parseInt(e.target.value, 10) || 1); ensureModelGenerated(); };
        $('opt-member-order').onchange = function (e) { state.project.options.memberOrder = e.target.value; ensureModelGenerated(); };
        $('opt-exclude-cols').oninput = function (e) { state.project.options.excludeColumns = e.target.value; ensureModelGenerated(); };
        $('opt-exclude-beams').oninput = function (e) { state.project.options.excludeBeams = e.target.value; ensureModelGenerated(); };
        $('btn-add-manual-beam').onclick = function () {
            var lv = (state.project.levels || []).find(function (l) { return l.hasBeams && l.enabled; }) || state.project.levels[0];
            state.project.options.manualBeams.push({ level: lv ? lv.id : '', startGrid: 'X1-Z1', endGrid: 'X2-Z2', width: 250, depth: 500, label: 'Tie' });
            renderManualBeamsTable();
            ensureModelGenerated();
        };

        // Tab 7: 3D Preview controls
        $('cam-iso').onclick = function () { ThreePreview.setView('iso'); };
        $('cam-top').onclick = function () { ThreePreview.setView('top'); };
        $('cam-front').onclick = function () { ThreePreview.setView('front'); };
        $('cam-side').onclick = function () { ThreePreview.setView('side'); };
        $('cam-fit').onclick = function () { ThreePreview.setView('fit'); };
        function setViewerToolActive(activeId, mode) {
            ['tool-inspect', 'tool-multi', 'tool-sel-node', 'tool-delete', 'tool-delete-slab', 'tool-pick-beam', 'tool-ortho-beam', 'tool-pick-nodes', 'tool-measure', 'btn-sel-duplicates'].forEach(function (id) {
                var el = $(id);
                if (!el) return;
                el.classList.remove('active', 'multi-active', 'danger-active');
            });
            var target = $(activeId);
            if (target) {
                if (mode === 'delete' || mode === 'delete_slab') target.classList.add('danger-active');
                else if (mode === 'multi' || mode === 'select_node' || mode === 'pick_nodes' || mode === 'measure') target.classList.add('multi-active');
                else target.classList.add('active');
            }
            ThreePreview.setInteractionMode(mode);
            if ($('panel-beam-tools') || $('panel-slab-tools')) {
                updateMultiSelectUI(ThreePreview.initialized ? ThreePreview.getSelectedItems() : []);
            }
        }
        $('tool-inspect').onclick = function () {
            setViewerToolActive('tool-inspect', 'inspect');
            $('viewer-selection-info').textContent = 'Drag: Rotate | Right-Drag / Shift+Drag: Pan | Scroll: Zoom | Click to inspect or Ctrl+Click for multi-select';
        };
        $('tool-multi').onclick = function () {
            setViewerToolActive('tool-multi', 'multi');
            $('viewer-selection-info').textContent = 'MULTI-SELECT MODE: Click columns, beams & slab plates to toggle selection, then batch-rotate or batch-remove.';
        };
        if ($('tool-sel-node')) $('tool-sel-node').onclick = function () {
            setViewerToolActive('tool-sel-node', 'select_node');
            $('viewer-selection-info').textContent = 'SELECT NODE MODE: Click any joint dot (Ctrl+Click for multiple nodes) to inspect or apply JOINT LOAD.';
        };
        $('tool-delete').onclick = function () {
            setViewerToolActive('tool-delete', 'delete');
            $('viewer-selection-info').textContent = 'REMOVE MEMBER MODE: Hover & click any column or beam (even inside through slabs) to remove from 3D & STAAD.';
        };
        $('tool-delete-slab').onclick = function () {
            setViewerToolActive('tool-delete-slab', 'delete_slab');
            $('viewer-selection-info').textContent = 'REMOVE SLAB MODE: Hover & click any slab plate to remove it from 3D & STAAD.';
        };
        $('tool-pick-beam').onclick = function () {
            setViewerToolActive('tool-pick-beam', 'pick_beam');
            $('viewer-selection-info').textContent = 'PICK 2 NODES MODE: Click 2 nodes — OR click a start node, then click any beam to snap orthogonally (90°).';
        };
        if ($('tool-ortho-beam')) {
            $('tool-ortho-beam').onclick = function () {
                if (ThreePreview.initialized && ThreePreview.clearBeamNodes) ThreePreview.clearBeamNodes();
                setViewerToolActive('tool-ortho-beam', 'ortho_beam');
                $('viewer-selection-info').textContent = 'ORTHO BEAM MODE — Step 1: Click start node (e.g. column node). Step 2: Click ANY beam to snap orthogonally (90°) and auto-split T-junction.';
            };
        }
        $('tool-pick-nodes').onclick = function () {
            setViewerToolActive('tool-pick-nodes', 'pick_nodes');
            $('viewer-selection-info').textContent = 'PICK 4 NODES MODE: Click 4 corner nodes in 3D to add a slab plate between them.';
        };
        $('tool-measure').onclick = function () {
            setViewerToolActive('tool-measure', 'measure');
            $('viewer-selection-info').textContent = 'MEASURE MODE: Click any 2 nodes in 3D to measure exact 3D & ΔX/ΔY/ΔZ distance.';
        };
        $('btn-clear-measure').onclick = function () {
            if (ThreePreview.initialized && ThreePreview.clearMeasure) ThreePreview.clearMeasure();
        };
        $('btn-add-beam-2nodes').onclick = function () {
            openAddBeam2NodesModal(ThreePreview.initialized ? ThreePreview.getBeamNodes() : []);
        };
        if ($('btn-change-col-size')) {
            $('btn-change-col-size').onclick = function () { openChangeMemberSizeModal(true); };
        }
        if ($('btn-change-beam-size')) {
            $('btn-change-beam-size').onclick = function () { openChangeMemberSizeModal(false); };
        }
        if ($('btn-add-cantilever-beam')) {
            $('btn-add-cantilever-beam').onclick = function () {
                openAddCantileverBeamModal();
            };
        }
        if ($('btn-resize-cantilever-col')) {
            $('btn-resize-cantilever-col').onclick = function () {
                openResizeCantileverLengthModal();
            };
        }
        if ($('btn-resize-cantilever-beam')) {
            $('btn-resize-cantilever-beam').onclick = function () {
                openResizeCantileverLengthModal();
            };
        }
        $('btn-clear-beam-nodes').onclick = function () {
            if (ThreePreview.initialized && ThreePreview.clearBeamNodes) ThreePreview.clearBeamNodes();
        };
        $('btn-3d-clear-custom-beams').onclick = function () {
            var list = state.project.options.customNodeBeams || [];
            if (list.length === 0) return;
            confirmClear('Remove All Custom Beams?', 'Do you want to delete all ' + list.length + ' custom 2-node beam(s)?', function () {
                var freedClrPts = [];
                list.forEach(function (cb) {
                    if (cb && cb.kind !== 'column' && cb.n1M && cb.n2M) {
                        freedClrPts.push(cb.n1M, cb.n2M);
                    }
                });
                push3DUndoSnapshot('Remove all custom beam(s)');
                state.project.options.customNodeBeams = list.filter(function (cb) { return cb && cb.kind === 'column'; });
                ensureModelGenerated();
                var autoMergedClr = autoMergeFreedColumnsAfterBeamDelete(freedClrPts);
                renderOverviewStats();
                renderCustomBeamsList();
                renderRemovedMembersList();
                renderEntityInspector(null);
                if (ThreePreview.initialized) ThreePreview.updateModel(state.project, state.lastResult, true);
                showToast('Removed all custom 2-node beams' + (autoMergedClr ? (' (auto-merged ' + autoMergedClr + ' col(s))') : '') + '. (Ctrl+Z to undo)', 'info');
            });
        };
        $('btn-add-slab-4nodes').onclick = function () {
            openAddSlab4NodesModal(ThreePreview.initialized ? ThreePreview.getPickedNodes() : []);
        };
        $('btn-clear-picked-nodes').onclick = function () {
            if (ThreePreview.initialized) ThreePreview.clearPickedNodes();
        };
        $('btn-3d-clear-custom-plates').onclick = function () {
            var list = state.project.options.customPlates || [];
            if (list.length === 0) return;
            confirmClear('Remove All Custom Slabs?', 'Do you want to delete all ' + list.length + ' custom 4-node slab(s)?', function () {
                push3DUndoSnapshot('Remove all ' + list.length + ' custom slab(s)');
                state.project.options.customPlates = [];
                ensureModelGenerated();
                renderCustomPlatesList();
                renderEntityInspector(null);
                if (ThreePreview.initialized) ThreePreview.updateModel(state.project, state.lastResult, true);
                showToast('Removed all custom 4-node slabs. (Ctrl+Z to undo)', 'info');
            });
        };
        if ($('btn-3d-restore-all-plates')) $('btn-3d-restore-all-plates').onclick = function () {
            var list = state.project.options.excludedPlateItems || [];
            if (list.length === 0) return;
            push3DUndoSnapshot('Restore all ' + list.length + ' removed slab(s)');
            state.project.options.excludedPlateItems = [];
            ensureModelGenerated();
            renderRemovedPlatesList();
            if (ThreePreview.initialized) ThreePreview.updateModel(state.project, state.lastResult, true);
            showToast('Restored all removed slab plates.', 'success');
        };
        $('btn-sel-all-cols').onclick = function () {
            ThreePreview.selectMembersByFilter(function (e) { return e.kind === 'column'; });
        };
        $('btn-sel-all-beams').onclick = function () {
            ThreePreview.selectMembersByFilter(function (e) { return e.kind !== 'column'; });
        };
        if ($('btn-sel-all-slabs')) $('btn-sel-all-slabs').onclick = function () {
            ThreePreview.selectAllPlates();
        };
        if ($('btn-sel-duplicates')) $('btn-sel-duplicates').onclick = function () {
            var model = state.lastResult && state.lastResult.model;
            if (!model) { showToast('Generate the model first.', 'warning'); return; }
            var tol = (state.project.lengthUnit === 'MILLIMETER') ? 5.0 : 0.005;
            var dupKeys = Object.create(null);
            var dupCols = 0, dupBeams = 0, dupPlates = 0;

            function markMember(m) {
                if (!m || !m.geomKey || dupKeys[m.geomKey]) return;
                dupKeys[m.geomKey] = true;
                if (m.kind === 'column') dupCols++; else dupBeams++;
            }
            function markPlate(pl) {
                if (!pl || !pl.geomKey || dupKeys[pl.geomKey]) return;
                dupKeys[pl.geomKey] = true;
                dupPlates++;
            }

            // 1. Exact duplicate members (same geomKey) & collinear overlapping members:
            //    Select ONLY the LATER member (larger ID), keeping the earlier member untouched!
            var seenMemKey = Object.create(null);
            var memList = (model.members || []).slice().sort(function (x, y) { return (x.id || 0) - (y.id || 0); }).map(function (m) {
                if (seenMemKey[m.geomKey]) { markMember(m); }
                else seenMemKey[m.geomKey] = m;
                var a = model.nodeById[m.n1], b = model.nodeById[m.n2];
                if (!a || !b) return null;
                var dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
                var len = Math.sqrt(dx * dx + dy * dy + dz * dz);
                if (len < 1e-6) return null;
                return { m: m, a: a, b: b, ux: dx / len, uy: dy / len, uz: dz / len, len: len };
            }).filter(Boolean);

            for (var i = 0; i < memList.length; i++) {
                var A = memList[i];
                for (var j = i + 1; j < memList.length; j++) {
                    var B = memList[j];
                    var isColPair = (A.m.kind === 'column') === (B.m.kind === 'column');
                    if (!isColPair) continue;
                    // Parallel check
                    var dot = Math.abs(A.ux * B.ux + A.uy * B.uy + A.uz * B.uz);
                    if (dot < 0.999) continue;
                    // Collinear distance from B.a to line of A
                    var vx = B.a.x - A.a.x, vy = B.a.y - A.a.y, vz = B.a.z - A.a.z;
                    var proj = vx * A.ux + vy * A.uy + vz * A.uz;
                    var px = vx - proj * A.ux, py = vy - proj * A.uy, pz = vz - proj * A.uz;
                    if (Math.sqrt(px * px + py * py + pz * pz) > tol) continue;
                    // 1D interval overlap along A's direction
                    var bP1 = proj;
                    var bP2 = (B.b.x - A.a.x) * A.ux + (B.b.y - A.a.y) * A.uy + (B.b.z - A.a.z) * A.uz;
                    var ovStart = Math.max(0, Math.min(bP1, bP2));
                    var ovEnd = Math.min(A.len, Math.max(bP1, bP2));
                    if (ovEnd - ovStart > tol) {
                        // A has smaller/equal ID (earlier) -> mark ONLY B (created later) for deletion
                        markMember(B.m);
                    }
                }
            }

            // 2. Exact duplicate plates & overlapping coplanar horizontal slab plates (mark ONLY later plate)
            var seenPlKey = Object.create(null);
            var horizPlates = [];
            (model.plates || []).slice().sort(function (x, y) { return (x.id || 0) - (y.id || 0); }).forEach(function (pl) {
                if (seenPlKey[pl.geomKey]) { markPlate(pl); }
                else seenPlKey[pl.geomKey] = pl;
                var pts = (pl.nodes || []).map(function (id) { return model.nodeById[id]; }).filter(Boolean);
                if (pts.length !== 4) return;
                var minY = Math.min(pts[0].y, pts[1].y, pts[2].y, pts[3].y);
                var maxY = Math.max(pts[0].y, pts[1].y, pts[2].y, pts[3].y);
                if (maxY - minY > tol) return;
                var minX = Math.min(pts[0].x, pts[1].x, pts[2].x, pts[3].x);
                var maxX = Math.max(pts[0].x, pts[1].x, pts[2].x, pts[3].x);
                var minZ = Math.min(pts[0].z, pts[1].z, pts[2].z, pts[3].z);
                var maxZ = Math.max(pts[0].z, pts[1].z, pts[2].z, pts[3].z);
                horizPlates.push({ pl: pl, y: (minY + maxY) / 2, minX: minX, maxX: maxX, minZ: minZ, maxZ: maxZ });
            });
            for (var pi = 0; pi < horizPlates.length; pi++) {
                var p1 = horizPlates[pi];
                for (var pj = pi + 1; pj < horizPlates.length; pj++) {
                    var p2 = horizPlates[pj];
                    if (Math.abs(p1.y - p2.y) > tol) continue;
                    var ox = Math.min(p1.maxX, p2.maxX) - Math.max(p1.minX, p2.minX);
                    var oz = Math.min(p1.maxZ, p2.maxZ) - Math.max(p1.minZ, p2.minZ);
                    if (ox > tol && oz > tol) {
                        markPlate(p2.pl);
                    }
                }
            }

            var total = dupCols + dupBeams + dupPlates;
            if (total === 0) {
                ThreePreview.clearSelection();
                showToast('Clean! No duplicate or overlapping columns, beams, or slabs found.', 'success');
                return;
            }
            ThreePreview.selectEntitiesByKeys(dupKeys);
            showToast('Found & selected ' + total + ' duplicate/overlapping item(s): ' + dupCols + ' col(s), ' + dupBeams + ' beam(s), ' + dupPlates + ' slab(s).', 'warning');
        };
        $('btn-sel-clear').onclick = function () {
            ThreePreview.clearSelection();
            renderEntityInspector(null);
        };
        document.querySelectorAll('.beta-quick').forEach(function (btn) {
            btn.onclick = function () { applyBetaToSelected(btn.getAttribute('data-beta')); };
        });
        $('btn-apply-custom-beta').onclick = function () {
            applyBetaToSelected($('input-custom-beta').value);
        };
        $('btn-reset-sel-beta').onclick = resetBetaForSelected;
        $('btn-remove-selected').onclick = removeSelectedMembers;
        if ($('btn-apply-load-from-sel')) $('btn-apply-load-from-sel').onclick = function () {
            openApplyLoadModal(ThreePreview.initialized ? ThreePreview.getSelectedItems() : []);
        };
        $('btn-add-zone-from-sel').onclick = function () {
            var cols = (ThreePreview.initialized ? ThreePreview.getSelectedMembers() : [])
                .filter(function (e) { return e.kind === 'column' && e.gridInfo; });
            var uniqLabels = [];
            cols.forEach(function (c) {
                if (uniqLabels.indexOf(c.gridInfo) === -1) uniqLabels.push(c.gridInfo);
            });
            if (uniqLabels.length < 2) {
                showToast('Select at least 2 distinct columns in 3D first.', 'warning');
                return;
            }
            var g = Geometry.buildGrid(state.project);
            var defaultElev = g.activeLevels.length ? g.activeLevels[g.activeLevels.length - 1].elevation : 0;
            // Check highest node Y of selected columns
            if (state.lastResult && state.lastResult.model) {
                var maxY = -Infinity;
                cols.forEach(function (c) {
                    var n2 = state.lastResult.model.nodeById[c.n2];
                    if (n2 && n2.y > maxY) maxY = n2.y;
                });
                if (isFinite(maxY)) defaultElev = maxY;
            }
            var u = Geometry.unitShort(state.project.lengthUnit);
            showModal(
                'Add Beams & Slab Between Selected Columns',
                '<p style="margin:0 0 12px;">Columns selected: <code>' + escHtml(uniqLabels.join(', ')) + '</code></p>' +
                '<div class="grid-2 mb-2">' +
                    '<div class="field"><label>Level / Zone Name</label><input type="text" id="mz-name" value="Raised Framing"></div>' +
                    '<div class="field"><label>Elevation (' + u + ')</label><input type="number" step="0.001" id="mz-elev" value="' + defaultElev + '"></div>' +
                '</div>' +
                '<div class="rz-group-box mb-2">' +
                    '<div class="rz-group-header"><label><input type="checkbox" id="mz-beams" checked><span>Main Beams</span></label></div>' +
                    '<div class="rz-fields-row">' +
                        '<div class="field"><label>Beam Width (mm)</label><input type="number" id="mz-bw" value="250"></div>' +
                        '<div class="field"><label>Beam Depth (mm)</label><input type="number" id="mz-bd" value="500"></div>' +
                    '</div>' +
                '</div>' +
                '<div class="rz-group-box mb-2">' +
                    '<div class="rz-group-header"><label><input type="checkbox" id="mz-sec"><span>Secondary Beams</span></label></div>' +
                    '<div class="rz-fields-row">' +
                        '<div class="field"><label>Sec Width (mm)</label><input type="number" id="mz-sw" value="250"></div>' +
                        '<div class="field"><label>Sec Depth (mm)</label><input type="number" id="mz-sd" value="500"></div>' +
                        '<div class="field"><label>Direction</label><select id="mz-sdir"><option value="sec_larger_span_auto">Auto (Larger Span)</option><option value="sec_along_x">Along X</option><option value="sec_along_z">Along Z</option></select></div>' +
                        '<div class="field"><label>Beams / Bay</label><input type="number" id="mz-scnt" value="1" min="1" max="10"></div>' +
                    '</div>' +
                '</div>' +
                '<div class="rz-group-box">' +
                    '<div class="rz-group-header"><label><input type="checkbox" id="mz-slab" checked><span>Slab</span></label></div>' +
                    '<div class="rz-fields-row">' +
                        '<div class="field"><label>Slab Thickness (mm)</label><input type="number" id="mz-thk" value="' + (Number(state.project.slabs.roofThickness) || 150) + '"></div>' +
                        '<div class="field"><label>Slab Mode</label><select id="mz-smode"><option value="panel">Panel (1/bay)</option><option value="mesh">Mesh (subdivided)</option></select></div>' +
                    '</div>' +
                '</div>',
                [
                    { label: 'Cancel', cls: 'btn' },
                    {
                        label: 'Add to 3D & STAAD',
                        cls: 'btn btn-primary',
                        onClick: function () {
                            if (!Array.isArray(state.project.options.raisedZones)) state.project.options.raisedZones = [];
                            var zoneName = ($('mz-name').value || 'Raised Level').trim();
                            push3DUndoSnapshot('Add raised framing "' + zoneName + '"');
                            state.project.options.raisedZones.push({
                                id: InputManager.uid('rz'),
                                name: zoneName,
                                elevation: Number($('mz-elev').value),
                                columns: uniqLabels.join(', '),
                                addBeams: $('mz-beams').checked,
                                beamW: Number($('mz-bw').value) || 250,
                                beamD: Number($('mz-bd').value) || 500,
                                addSecBeams: $('mz-sec').checked,
                                secW: Number($('mz-sw').value) || 250,
                                secD: Number($('mz-sd').value) || 500,
                                secDir: $('mz-sdir').value || 'sec_larger_span_auto',
                                secCount: Math.max(1, parseInt($('mz-scnt').value, 10) || 1),
                                addSlab: $('mz-slab').checked,
                                slabThk: Number($('mz-thk').value) || 150,
                                meshMode: ($('mz-smode') && $('mz-smode').value) || 'panel',
                                meshSize: state.project.lengthUnit === 'MILLIMETER' ? 1500 : 1.5
                            });
                            renderRaisedZonesTable();
                            ensureModelGenerated();
                            renderOverviewStats();
                            if (ThreePreview.initialized) ThreePreview.updateModel(state.project, state.lastResult, true);
                            showToast('Added raised beams/slab between ' + uniqLabels.length + ' columns.', 'success');
                        }
                    }
                ]
            );
        };
        if ($('btn-3d-reset-all-beta')) $('btn-3d-reset-all-beta').onclick = function () {
            var list = state.project.options.memberBetaOverrides || [];
            if (list.length === 0) return;
            push3DUndoSnapshot('Reset all ' + list.length + ' orientation override(s)');
            state.project.options.memberBetaOverrides = [];
            ensureModelGenerated();
            renderBetaOverridesList();
            if (ThreePreview.initialized) ThreePreview.updateModel(state.project, state.lastResult, true);
            showToast('Reset all custom member orientations to default.', 'info');
        };
        $('btn-flip-sec-dir').onclick = function () {
            var selected = ThreePreview.initialized ? ThreePreview.getSelectedMembers() : [];
            flipSecondaryBeamDirection(selected);
        };
        // Helper: find matching main or additional grid label at coordinate along axis
        function findGridLabelAt(coord, axis) {
            var g = state.lastResult && state.lastResult.grid;
            if (!g) return '';
            var tol = (state.project.lengthUnit === 'MILLIMETER') ? 2.0 : 0.005;
            if (axis === 'X') {
                for (var i = 0; i < g.xCoords.length; i++) if (Math.abs(g.xCoords[i] - coord) < tol) return g.xLabels[i];
                var ax = g.addXGrids || [];
                for (var j = 0; j < ax.length; j++) if (Math.abs(ax[j].coord - coord) < tol) return ax[j].label;
            } else {
                for (var k = 0; k < g.zCoords.length; k++) if (Math.abs(g.zCoords[k] - coord) < tol) return g.zLabels[k];
                var az = g.addZGrids || [];
                for (var m = 0; m < az.length; m++) if (Math.abs(az[m].coord - coord) < tol) return az[m].label;
            }
            return '';
        }

        // Open modal when 2+ parallel main beams are selected: add secondary beam by X or Z distance from main grid
        function openAddSecBetweenMainBeamsModal(mainItems) {
            var model = state.lastResult && state.lastResult.model;
            var grid = state.lastResult && state.lastResult.grid;
            if (!model || !grid) return;
            var isMM = (state.project.lengthUnit === 'MILLIMETER');
            var tol = isMM ? 5.0 : 0.005;
            var toM = isMM ? 0.001 : 1.0;
            var dec = isMM ? 1 : 4;
            var u = Geometry.unitShort(state.project.lengthUnit);

            // Group selected horizontal main beams by (elev, dir, fixedCoord) and keep exact Start/End nodes
            var lines = [];
            mainItems.forEach(function (it) {
                var a = model.nodeById[it.n1], b = model.nodeById[it.n2];
                if (!a || !b) return;
                if (Math.abs(a.y - b.y) > tol) return;
                var dir = Math.abs(a.z - b.z) < tol ? 'X' : (Math.abs(a.x - b.x) < tol ? 'Z' : '');
                if (!dir) return;
                var elev = Geometry.round((a.y + b.y) / 2, dec);
                var fixed = (dir === 'X') ? Geometry.round((a.z + b.z) / 2, dec) : Geometry.round((a.x + b.x) / 2, dec);
                var aCoord = (dir === 'X') ? a.x : a.z;
                var bCoord = (dir === 'X') ? b.x : b.z;
                var loNd = (aCoord <= bCoord) ? a : b;
                var hiNd = (aCoord <= bCoord) ? b : a;
                var spanA = Math.min(aCoord, bCoord);
                var spanB = Math.max(aCoord, bCoord);
                var existing = lines.find(function (l) {
                    return l.dir === dir && Math.abs(l.elev - elev) < tol && Math.abs(l.fixed - fixed) < tol;
                });
                if (existing) {
                    if (spanA < existing.spanMin - tol) {
                        existing.spanMin = spanA;
                        existing.startNode = loNd;
                        existing.startBeamId = it.id;
                    }
                    if (spanB > existing.spanMax + tol) {
                        existing.spanMax = spanB;
                        existing.endNode = hiNd;
                        existing.endBeamId = it.id;
                    }
                    if (it.id && existing.beamIds.indexOf(it.id) === -1) existing.beamIds.push(it.id);
                } else {
                    lines.push({
                        dir: dir, elev: elev, fixed: fixed,
                        spanMin: spanA, spanMax: spanB,
                        startNode: loNd, endNode: hiNd,
                        startBeamId: it.id, endBeamId: it.id,
                        beamIds: it.id ? [it.id] : [],
                        levelName: it.level || ''
                    });
                }
            });

            // Pick a pair of distinct parallel lines at the same elevation
            var pair = null;
            for (var i = 0; i < lines.length && !pair; i++) {
                for (var j = i + 1; j < lines.length && !pair; j++) {
                    if (lines[i].dir === lines[j].dir && Math.abs(lines[i].elev - lines[j].elev) < tol && Math.abs(lines[i].fixed - lines[j].fixed) > tol) {
                        pair = lines[i].fixed < lines[j].fixed ? [lines[i], lines[j]] : [lines[j], lines[i]];
                    }
                }
            }
            if (!pair) {
                showToast('Select 2 parallel main beams at the same level (use Multi-Select or Ctrl+Click).', 'warning');
                return;
            }

            var beamDir = pair[0].dir;
            var elev = pair[0].elev;
            var selSpanMid = ((pair[0].spanMin + pair[0].spanMax) / 2 + (pair[1].spanMin + pair[1].spanMax) / 2) / 2;

            var matchedLv = (grid.activeLevels || []).find(function (l) { return Math.abs(l.elevation - elev) < tol; });
            // Resolve enclosing bay from TRUE merged levelPlans FIRST (so deleted-column / phantom-grid merged bays
            // receive a proper baySecOverrides entry instead of piling customNodeBeams on top of auto beams!),
            // then fall back to raw grid.bays.
            var spanLoInit = null, spanHiInit = null;
            var initLoPos = pair[0].fixed, initHiPos = pair[1].fixed;
            var initSpanAxis = beamDir;
            var matchedGridBay = null;
            var trueBayCandidates = [];
            if (matchedLv && model.levelPlans && model.levelPlans[matchedLv.id] && Array.isArray(model.levelPlans[matchedLv.id].bayPlans)) {
                model.levelPlans[matchedLv.id].bayPlans.forEach(function (bp) {
                    if (bp && bp.bay) trueBayCandidates.push(bp.bay);
                });
            }
            var baySearchList = trueBayCandidates.concat(grid.bays || []);
            for (var bi = 0; bi < baySearchList.length; bi++) {
                var gb = baySearchList[bi];
                if (beamDir === 'X') {
                    if (Math.abs(gb.z1 - initLoPos) < tol && Math.abs(gb.z2 - initHiPos) < tol && selSpanMid >= gb.x1 - tol && selSpanMid <= gb.x2 + tol) {
                        spanLoInit = gb.x1; spanHiInit = gb.x2; matchedGridBay = gb; break;
                    }
                } else {
                    if (Math.abs(gb.x1 - initLoPos) < tol && Math.abs(gb.x2 - initHiPos) < tol && selSpanMid >= gb.z1 - tol && selSpanMid <= gb.z2 + tol) {
                        spanLoInit = gb.z1; spanHiInit = gb.z2; matchedGridBay = gb; break;
                    }
                }
            }
            if (spanLoInit === null) {
                var coords = (initSpanAxis === 'X')
                    ? grid.xCoords.concat((grid.addXGrids || []).map(function (ag) { return ag.coord; }))
                    : grid.zCoords.concat((grid.addZGrids || []).map(function (ag) { return ag.coord; }));
                coords = coords.slice().sort(function (a, b) { return a - b; });
                for (var ci = 0; ci < coords.length - 1; ci++) {
                    if (selSpanMid >= coords[ci] - tol && selSpanMid <= coords[ci + 1] + tol) {
                        spanLoInit = coords[ci]; spanHiInit = coords[ci + 1]; break;
                    }
                }
            }
            if (spanLoInit === null) {
                spanLoInit = Math.max(pair[0].spanMin, pair[1].spanMin);
                spanHiInit = Math.min(pair[0].spanMax, pair[1].spanMax);
                if (spanHiInit <= spanLoInit + tol) {
                    spanLoInit = Math.min(pair[0].spanMin, pair[1].spanMin);
                    spanHiInit = Math.max(pair[0].spanMax, pair[1].spanMax);
                }
            }
            spanLoInit = Geometry.round(spanLoInit, dec);
            spanHiInit = Geometry.round(spanHiInit, dec);

            var bx1 = (beamDir === 'X') ? spanLoInit : initLoPos;
            var bx2 = (beamDir === 'X') ? spanHiInit : initHiPos;
            var bz1 = (beamDir === 'X') ? initLoPos : spanLoInit;
            var bz2 = (beamDir === 'X') ? initHiPos : spanHiInit;
            var bayKey = MemberGenerator.bayKey(elev, bx1, bz1, bx2, bz2, state.project.lengthUnit);

            // Reference node & beam labels anchored to the ACTUAL selected Main Beam Start/End nodes (never first X/Z grid!)
            var beamAStartNd = pair[0].startNode;
            var beamAEndNd = pair[0].endNode;
            var beamBStartNd = pair[1].startNode;
            var beamAIdTxt = pair[0].beamIds.length > 0 ? ('Main Beam #' + pair[0].beamIds[0]) : 'Main Beam 1';
            var beamBIdTxt = pair[1].beamIds.length > 0 ? ('Main Beam #' + pair[1].beamIds[0]) : 'Main Beam 2';
            var selSpanLo = Geometry.round(Math.max(pair[0].spanMin, pair[1].spanMin), dec);
            var selSpanHi = Geometry.round(Math.min(pair[0].spanMax, pair[1].spanMax), dec);
            var hasOverlapSpan = (selSpanHi > selSpanLo + tol);
            var refSpanLo = hasOverlapSpan ? selSpanLo : Geometry.round(pair[0].spanMin, dec);
            var refSpanHi = hasOverlapSpan ? selSpanHi : Geometry.round(pair[0].spanMax, dec);
            function findNodeIdAt(xCoord, zCoord) {
                var hit = (model.nodes || []).find(function (nd) {
                    return Math.abs(nd.y - elev) <= tol && Math.abs(nd.x - xCoord) <= tol && Math.abs(nd.z - zCoord) <= tol;
                });
                return hit ? hit.id : null;
            }
            var refSpanLoNdId = beamDir === 'X'
                ? (findNodeIdAt(refSpanLo, initLoPos) || (beamAStartNd && beamAStartNd.id))
                : (findNodeIdAt(initLoPos, refSpanLo) || (beamAStartNd && beamAStartNd.id));
            var refSpanHiNdId = beamDir === 'X'
                ? (findNodeIdAt(refSpanHi, initLoPos) || (beamAEndNd && beamAEndNd.id))
                : (findNodeIdAt(initLoPos, refSpanHi) || (beamAEndNd && beamAEndNd.id));
            var refSpanLoLbl = (refSpanLoNdId ? ('Start Node N' + refSpanLoNdId) : 'Start Node') + ' of ' + beamAIdTxt;
            var refSpanHiLbl = (refSpanHiNdId ? ('End Node N' + refSpanHiNdId) : 'End Node') + ' of ' + beamAIdTxt;
            var refParLoLbl = beamAIdTxt + (beamAStartNd ? (' (Start N' + beamAStartNd.id + ')') : '');
            var refParHiLbl = beamBIdTxt + (beamBStartNd ? (' (Start N' + beamBStartNd.id + ')') : '');

            var gxLoLbl = findGridLabelAt(bx1, 'X') || ('X=' + bx1);
            var gxHiLbl = findGridLabelAt(bx2, 'X') || ('X=' + bx2);
            var gzLoLbl = findGridLabelAt(bz1, 'Z') || ('Z=' + bz1);
            var gzHiLbl = findGridLabelAt(bz2, 'Z') || ('Z=' + bz2);
            var minGapU = isMM ? 50 : 0.05;

            function getDirGeom(dirChoice) {
                if (dirChoice === 'X') {
                    // If selected main beams run along X -> parallel (offset along Z between Beam 1 & Beam 2)
                    // If selected main beams run along Z -> perpendicular (offset along Z from Start/End node of Main Beam 1!)
                    if (beamDir === 'X') {
                        return {
                            beamDir: 'X', posAxis: 'Z', spanAxis: 'X',
                            loPos: bz1, hiPos: bz2,
                            loLbl: refParLoLbl, hiLbl: refParHiLbl,
                            loShort: beamAStartNd ? ('N' + beamAStartNd.id) : beamAIdTxt,
                            hiShort: beamBStartNd ? ('N' + beamBStartNd.id) : beamBIdTxt,
                            spanLo: bx1, spanHi: bx2, spanLoLbl: gxLoLbl, spanHiLbl: gxHiLbl,
                            clearSpan: Geometry.round(bz2 - bz1, dec),
                            posHeader: 'Position Along Z Axis (Distance Between Selected Main Beams)'
                        };
                    }
                    return {
                        beamDir: 'X', posAxis: 'Z', spanAxis: 'X',
                        loPos: refSpanLo, hiPos: refSpanHi,
                        loLbl: refSpanLoLbl, hiLbl: refSpanHiLbl,
                        loShort: refSpanLoNdId ? ('Start Node N' + refSpanLoNdId) : 'Start Node',
                        hiShort: refSpanHiNdId ? ('End Node N' + refSpanHiNdId) : 'End Node',
                        spanLo: bx1, spanHi: bx2, spanLoLbl: gxLoLbl, spanHiLbl: gxHiLbl,
                        clearSpan: Geometry.round(refSpanHi - refSpanLo, dec),
                        posHeader: 'Position Along Z Axis (Distance from Start Node of ' + beamAIdTxt + ')'
                    };
                }
                // dirChoice === 'Z'
                if (beamDir === 'Z') {
                    return {
                        beamDir: 'Z', posAxis: 'X', spanAxis: 'Z',
                        loPos: bx1, hiPos: bx2,
                        loLbl: refParLoLbl, hiLbl: refParHiLbl,
                        loShort: beamAStartNd ? ('N' + beamAStartNd.id) : beamAIdTxt,
                        hiShort: beamBStartNd ? ('N' + beamBStartNd.id) : beamBIdTxt,
                        spanLo: bz1, spanHi: bz2, spanLoLbl: gzLoLbl, spanHiLbl: gzHiLbl,
                        clearSpan: Geometry.round(bx2 - bx1, dec),
                        posHeader: 'Position Along X Axis (Distance Between Selected Main Beams)'
                    };
                }
                return {
                    beamDir: 'Z', posAxis: 'X', spanAxis: 'Z',
                    loPos: refSpanLo, hiPos: refSpanHi,
                    loLbl: refSpanLoLbl, hiLbl: refSpanHiLbl,
                    loShort: refSpanLoNdId ? ('Start Node N' + refSpanLoNdId) : 'Start Node',
                    hiShort: refSpanHiNdId ? ('End Node N' + refSpanHiNdId) : 'End Node',
                    spanLo: bz1, spanHi: bz2, spanLoLbl: gzLoLbl, spanHiLbl: gzHiLbl,
                    clearSpan: Geometry.round(refSpanHi - refSpanLo, dec),
                    posHeader: 'Position Along X Axis (Distance from Start Node of ' + beamAIdTxt + ')'
                };
            }
            var initDG = getDirGeom(beamDir);
            var defDist = Geometry.round(initDG.clearSpan / 2, dec);

            var isTieLevel = Boolean(matchedLv && (matchedLv.category === 'tie_below' || matchedLv.category === 'tie_above'));
            var isPlinthBlocked = Boolean(matchedLv && matchedLv.category === 'plinth' && !state.project.options.includePlinthSecondaryBeams);
            var useDirectCustomSec = !matchedGridBay;

            var plinthWarnHtml = isTieLevel
                ? '<div class="alert alert-info mb-2" style="padding:8px 10px;font-size:12px;"><div>ℹ️</div><div><strong>Manual Tie Secondary Beam:</strong> Auto-generation for Tie levels is OFF, so this manual secondary beam will be added only for this bay (no global toggle change needed).</div></div>'
                : (isPlinthBlocked
                    ? '<div class="alert alert-info mb-2" style="padding:8px 10px;font-size:12px;"><div>ℹ️</div><div><strong>Manual Plinth Secondary Beam:</strong> Global Plinth secondary beams are OFF, so this manual secondary beam will be added only for this bay. <label style="display:inline-flex;align-items:center;gap:5px;margin-left:6px;cursor:pointer;"><input type="checkbox" id="mb-enable-plinth-sec"> Also enable auto Plinth secondary beams</label></div></div>'
                    : (useDirectCustomSec ? '<div class="alert alert-info mb-2" style="padding:7px 10px;font-size:12px;"><div>ℹ️</div><div>Non-grid bay detected (additional/raised/merged/custom main beams). Secondary beam(s) will be created directly between the two selected main beam lines.</div></div>' : ''));

            showModal(
                'Add Secondary Beam Between Two Main Beams',
                plinthWarnHtml +
                '<p style="margin:0 0 10px;font-size:12.5px;">Level <strong>Y = ' + elev + ' ' + u + '</strong> · Bay X: <code>' + bx1 + '–' + bx2 + ' ' + u + '</code> (' + escHtml(gxLoLbl) + '–' + escHtml(gxHiLbl) + ') · Z: <code>' + bz1 + '–' + bz2 + ' ' + u + '</code> (' + escHtml(gzLoLbl) + '–' + escHtml(gzHiLbl) + ')</p>' +
                '<div class="field mb-2">' +
                    '<label>Secondary Beam Direction</label>' +
                    '<select id="mb-sec-dir">' +
                        '<option value="X"' + (beamDir === 'X' ? ' selected' : '') + '>Along X (runs ' + escHtml(gxLoLbl) + ' → ' + escHtml(gxHiLbl) + ', positioned by Z distance)</option>' +
                        '<option value="Z"' + (beamDir === 'Z' ? ' selected' : '') + '>Along Z (runs ' + escHtml(gzLoLbl) + ' → ' + escHtml(gzHiLbl) + ', positioned by X distance)</option>' +
                    '</select>' +
                    '<div id="mb-cross-opt-wrap" style="display:none;margin-top:6px;font-size:11.5px;background:#fef3c7;border:1px solid #fde68a;border-radius:6px;padding:6px 8px;color:#92400e;">' +
                        '<label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;margin:0;">' +
                            '<input type="checkbox" id="mb-keep-perp">' +
                            '<span id="mb-keep-perp-label">Keep existing perpendicular secondary beam(s) (+ cross mode)</span>' +
                        '</label>' +
                        '<div style="font-size:10.5px;color:#78350f;margin-top:2px;">Leave unchecked to place secondary beam(s) ONLY along your chosen direction (replaces perpendicular beam(s) in this bay).</div>' +
                    '</div>' +
                '</div>' +
                '<div class="rz-group-box mb-2">' +
                    '<div class="rz-group-header"><span id="mb-pos-header">' + escHtml(initDG.posHeader) + '</span></div>' +
                    '<div class="rz-fields-row">' +
                        '<div class="field"><label>How Many Beams</label><input type="number" id="mb-sec-count" min="1" max="10" value="1"></div>' +
                        '<div class="field" style="flex:1.6;"><label>Measure Distance From</label>' +
                            '<select id="mb-ref-mode">' +
                                '<option value="from_lo">From ' + escHtml(initDG.loLbl) + ' (' + initDG.posAxis + ' = ' + initDG.loPos + ' ' + u + ')</option>' +
                                '<option value="from_hi">From ' + escHtml(initDG.hiLbl) + ' (' + initDG.posAxis + ' = ' + initDG.hiPos + ' ' + u + ')</option>' +
                                '<option value="exact">Exact ' + initDG.posAxis + ' Coordinate</option>' +
                            '</select>' +
                        '</div>' +
                        '<div class="field" style="flex:1;"><label id="mb-dist-label">' + initDG.posAxis + ' Distance (' + u + ')</label><input type="number" step="0.01" id="mb-dist-val" value="' + defDist + '"></div>' +
                    '</div>' +
                    '<div id="mb-pos-preview" style="font-size:11.5px;color:#0f766e;font-weight:600;margin-top:6px;"></div>' +
                    '<label class="checkbox-row" style="font-size:11.5px;margin-top:6px;"><input type="checkbox" id="mb-respace-equal"><span>Re-space all parallel secondary beams equally (leave unchecked to keep existing secondary beams fixed)</span></label>' +
                '</div>' +
                '<div class="rz-group-box">' +
                    '<div class="rz-group-header"><span>Optional Custom Section (for cross beams; parallel uses level default)</span></div>' +
                    '<div class="rz-fields-row">' +
                        '<div class="field"><label>Width (mm)</label><input type="number" id="mb-sec-w" placeholder="Level default"></div>' +
                        '<div class="field"><label>Depth (mm)</label><input type="number" id="mb-sec-d" placeholder="Level default"></div>' +
                    '</div>' +
                '</div>',
                [
                    { label: 'Cancel', cls: 'btn' },
                    {
                        label: 'Add to 3D & STAAD',
                        cls: 'btn btn-primary',
                        onClick: function () {
                            if (isPlinthBlocked) {
                                var enCb = $('mb-enable-plinth-sec');
                                if (enCb && enCb.checked) {
                                    state.project.options.includePlinthSecondaryBeams = true;
                                    if ($('opt-include-plinth-sec')) $('opt-include-plinth-sec').checked = true;
                                }
                            }
                            var dg = getDirGeom($('mb-sec-dir').value === 'Z' ? 'Z' : 'X');
                            var cnt = Math.max(1, Math.min(10, parseInt($('mb-sec-count').value, 10) || 1));
                            var refMode = $('mb-ref-mode').value;
                            var rawVal = Number($('mb-dist-val').value);
                            var newCoordsU = [];
                            if (cnt === 1) {
                                if (!isFinite(rawVal)) { showToast('Enter a valid numeric distance.', 'warning'); return; }
                                var posU = (refMode === 'from_lo') ? (dg.loPos + rawVal) : (refMode === 'from_hi' ? (dg.hiPos - rawVal) : rawVal);
                                posU = Geometry.round(posU, dec);
                                if (posU <= dg.loPos + minGapU || posU >= dg.hiPos - minGapU) {
                                    showToast('Position (' + dg.posAxis + ' = ' + posU + ' ' + u + ') must be strictly between ' + dg.loPos + ' and ' + dg.hiPos + ' ' + u + '.', 'warning');
                                    return;
                                }
                                newCoordsU.push(posU);
                            } else {
                                for (var k = 1; k <= cnt; k++) {
                                    newCoordsU.push(Geometry.round(dg.loPos + (dg.clearSpan * k) / (cnt + 1), dec));
                                }
                            }

                            var wVal = Number($('mb-sec-w').value);
                            var dVal = Number($('mb-sec-d').value);
                            var st = getBayCurrentSecState(bayKey);
                            var livePerpBeams = countLivePerpSecBeams(dg.beamDir);
                            var keepPerpChecked = Boolean($('mb-keep-perp') && $('mb-keep-perp').checked);
                            var useAsCross = Boolean(keepPerpChecked && livePerpBeams.length > 0 && st && st.dir !== dg.beamDir);

                            if (!state.project.options.baySecOverrides || typeof state.project.options.baySecOverrides !== 'object') {
                                state.project.options.baySecOverrides = {};
                            }

                            push3DUndoSnapshot('Add ' + newCoordsU.length + ' secondary beam(s) along ' + dg.beamDir + ' between ' + dg.loLbl + ' & ' + dg.hiLbl);

                            if (useDirectCustomSec) {
                                if (!Array.isArray(state.project.options.customNodeBeams)) state.project.options.customNodeBeams = [];
                                var secDefW = (isFinite(wVal) && wVal > 0) ? wVal : (Number(state.project.beams && state.project.beams.secWidth) || 230);
                                var secDefD = (isFinite(dVal) && dVal > 0) ? dVal : (Number(state.project.beams && state.project.beams.secDepth) || 400);
                                var elevM = Geometry.round(elev * toM, 4);
                                var doCustomRespace = Boolean($('mb-respace-equal') && $('mb-respace-equal').checked);
                                var customCoordsU = newCoordsU.slice();
                                if (doCustomRespace) {
                                    // Collect & replace existing parallel custom secondary beams in this exact span for true equal spacing
                                    var cEpsM = 0.01;
                                    var keptCB = [];
                                    var prevParCnt = 0;
                                    state.project.options.customNodeBeams.forEach(function (cb) {
                                        if (!cb || cb.kind !== 'secondary_beam' || !cb.n1M || !cb.n2M) { keptCB.push(cb); return; }
                                        if (Math.abs(cb.n1M.y - elevM) > cEpsM || Math.abs(cb.n2M.y - elevM) > cEpsM) { keptCB.push(cb); return; }
                                        var cIsX = Math.abs(cb.n1M.z - cb.n2M.z) <= cEpsM && Math.abs(cb.n1M.x - cb.n2M.x) > cEpsM;
                                        var cIsZ = Math.abs(cb.n1M.x - cb.n2M.x) <= cEpsM && Math.abs(cb.n1M.z - cb.n2M.z) > cEpsM;
                                        if ((dg.beamDir === 'X' && cIsX) || (dg.beamDir === 'Z' && cIsZ)) {
                                            var cPosU = ((dg.beamDir === 'X' ? cb.n1M.z : cb.n1M.x) / toM);
                                            var cS1U = Math.min(dg.beamDir === 'X' ? cb.n1M.x : cb.n1M.z, dg.beamDir === 'X' ? cb.n2M.x : cb.n2M.z) / toM;
                                            var cS2U = Math.max(dg.beamDir === 'X' ? cb.n1M.x : cb.n1M.z, dg.beamDir === 'X' ? cb.n2M.x : cb.n2M.z) / toM;
                                            if (cPosU > dg.loPos + minGapU && cPosU < dg.hiPos - minGapU && cS2U > dg.spanLo + minGapU && cS1U < dg.spanHi - minGapU) {
                                                prevParCnt++;
                                                return;
                                            }
                                        }
                                        keptCB.push(cb);
                                    });
                                    state.project.options.customNodeBeams = keptCB;
                                    var totC = Math.min(12, prevParCnt + newCoordsU.length);
                                    customCoordsU = [];
                                    for (var ceq = 1; ceq <= totC; ceq++) {
                                        customCoordsU.push(Geometry.round(dg.loPos + (dg.clearSpan * ceq) / (totC + 1), dec));
                                    }
                                }
                                customCoordsU.forEach(function (cu) {
                                    var posM = Geometry.round(cu * toM, 4);
                                    var s1M = Geometry.round(dg.spanLo * toM, 4);
                                    var s2M = Geometry.round(dg.spanHi * toM, 4);
                                    state.project.options.customNodeBeams.push({
                                        id: InputManager.uid('csbm'),
                                        label: 'SB-' + dg.beamDir + '-' + (state.project.options.customNodeBeams.length + 1),
                                        kind: 'secondary_beam',
                                        levelId: matchedLv ? matchedLv.id : 'custom_2node',
                                        levelName: matchedLv ? matchedLv.name : ('Elev ' + elev),
                                        widthMm: secDefW,
                                        depthMm: secDefD,
                                        beta: 0,
                                        n1M: dg.beamDir === 'X' ? { x: s1M, y: elevM, z: posM } : { x: posM, y: elevM, z: s1M },
                                        n2M: dg.beamDir === 'X' ? { x: s2M, y: elevM, z: posM } : { x: posM, y: elevM, z: s2M }
                                    });
                                });
                                ensureModelGenerated();
                                renderOverviewStats();
                                renderCustomBeamsList();
                                renderEntityInspector(null);
                                if (ThreePreview.initialized) { ThreePreview.clearSelection(); ThreePreview.updateModel(state.project, state.lastResult, true); }
                                showToast((doCustomRespace ? 'Re-spaced ' : 'Added ') + customCoordsU.length + ' secondary beam(s) along ' + dg.beamDir + ' at ' + dg.posAxis + ' = ' + customCoordsU.join(', ') + ' ' + u + '. (Ctrl+Z to undo)', 'success');
                                return;
                            }

                            if (useAsCross) {
                                var nextCross = st.crossBeamsM.slice();
                                newCoordsU.forEach(function (cu) {
                                    nextCross.push({
                                        id: InputManager.uid('csb'),
                                        dir: dg.beamDir,
                                        posM: Geometry.round(cu * toM, 4),
                                        startM: Geometry.round(dg.spanLo * toM, 4),
                                        endM: Geometry.round(dg.spanHi * toM, 4),
                                        widthMm: (isFinite(wVal) && wVal > 0) ? wVal : null,
                                        depthMm: (isFinite(dVal) && dVal > 0) ? dVal : null
                                    });
                                });
                                state.project.options.baySecOverrides[bayKey] = {
                                    dir: st.dir,
                                    stationsM: st.stationsM.slice(),
                                    crossBeams: nextCross
                                };
                            } else {
                                // Strictly use ONLY live (currently visible, non-custom) parallel secondary beams inside this bay
                                // so deleted auto-generated beams are NEVER resurrected and existing beams stay fixed!
                                var liveParCoordsM = [];
                                var parEps = isMM ? 10 : 0.01;
                                (model.members || []).forEach(function (lm) {
                                    if (!lm || lm.kind !== 'secondary_beam' || lm.cbId || lm.secRole === 'cross') return;
                                    var la = model.nodeById[lm.n1], lb = model.nodeById[lm.n2];
                                    if (!la || !lb) return;
                                    if (Math.abs(la.y - elev) > parEps || Math.abs(lb.y - elev) > parEps) return;
                                    var isLX = (Math.abs(la.z - lb.z) <= parEps && Math.abs(la.x - lb.x) > parEps);
                                    var isLZ = (Math.abs(la.x - lb.x) <= parEps && Math.abs(la.z - lb.z) > parEps);
                                    if ((dg.beamDir === 'X' && !isLX) || (dg.beamDir === 'Z' && !isLZ)) return;
                                    if (dg.beamDir === 'X') {
                                        var lzPos = (la.z + lb.z) * 0.5;
                                        var lmx1 = Math.min(la.x, lb.x), lmx2 = Math.max(la.x, lb.x);
                                        if (lzPos > bz1 + parEps && lzPos < bz2 - parEps && lmx2 > bx1 + parEps && lmx1 < bx2 - parEps) {
                                            var zm = Geometry.round(lzPos * toM, 4);
                                            if (!liveParCoordsM.some(function (v) { return Math.abs(v - zm) < 0.05; })) liveParCoordsM.push(zm);
                                        }
                                    } else {
                                        var lxPos = (la.x + lb.x) * 0.5;
                                        var lmz1 = Math.min(la.z, lb.z), lmz2 = Math.max(la.z, lb.z);
                                        if (lxPos > bx1 + parEps && lxPos < bx2 - parEps && lmz2 > bz1 + parEps && lmz1 < bz2 - parEps) {
                                            var xm = Geometry.round(lxPos * toM, 4);
                                            if (!liveParCoordsM.some(function (v) { return Math.abs(v - xm) < 0.05; })) liveParCoordsM.push(xm);
                                        }
                                    }
                                });
                                var baseStationsM = liveParCoordsM.slice();
                                var doRespace = Boolean($('mb-respace-equal') && $('mb-respace-equal').checked);
                                // Always compute equal spacing strictly within the MATCHED bay bounds (never clipped!)
                                var bayLoPos = (dg.beamDir === 'X') ? bz1 : bx1;
                                var bayHiPos = (dg.beamDir === 'X') ? bz2 : bx2;
                                var baySpan = Geometry.round(bayHiPos - bayLoPos, dec);
                                if (doRespace) {
                                    // Clear any stray customNodeBeams parallel secondary beams inside this same bay so they don't break equal spacing
                                    var prevCustomCnt = 0;
                                    if (Array.isArray(state.project.options.customNodeBeams)) {
                                        var elevMM = Geometry.round(elev * toM, 4);
                                        var cEps2 = 0.01;
                                        state.project.options.customNodeBeams = state.project.options.customNodeBeams.filter(function (cb) {
                                            if (!cb || cb.kind !== 'secondary_beam' || !cb.n1M || !cb.n2M) return true;
                                            if (Math.abs(cb.n1M.y - elevMM) > cEps2 || Math.abs(cb.n2M.y - elevMM) > cEps2) return true;
                                            var cIsX = Math.abs(cb.n1M.z - cb.n2M.z) <= cEps2 && Math.abs(cb.n1M.x - cb.n2M.x) > cEps2;
                                            var cIsZ = Math.abs(cb.n1M.x - cb.n2M.x) <= cEps2 && Math.abs(cb.n1M.z - cb.n2M.z) > cEps2;
                                            if ((dg.beamDir === 'X' && cIsX) || (dg.beamDir === 'Z' && cIsZ)) {
                                                var cPosU = (dg.beamDir === 'X' ? cb.n1M.z : cb.n1M.x) / toM;
                                                var cS1U = Math.min(dg.beamDir === 'X' ? cb.n1M.x : cb.n1M.z, dg.beamDir === 'X' ? cb.n2M.x : cb.n2M.z) / toM;
                                                var cS2U = Math.max(dg.beamDir === 'X' ? cb.n1M.x : cb.n1M.z, dg.beamDir === 'X' ? cb.n2M.x : cb.n2M.z) / toM;
                                                var sLoB = (dg.beamDir === 'X') ? bx1 : bz1;
                                                var sHiB = (dg.beamDir === 'X') ? bx2 : bz2;
                                                if (cPosU > bayLoPos + minGapU && cPosU < bayHiPos - minGapU && cS2U > sLoB + minGapU && cS1U < sHiB - minGapU) {
                                                    prevCustomCnt++;
                                                    return false;
                                                }
                                            }
                                            return true;
                                        });
                                    }
                                    var totalCnt = Math.min(12, baseStationsM.length + prevCustomCnt + newCoordsU.length);
                                    var eqStationsM = [];
                                    for (var eqi = 1; eqi <= totalCnt; eqi++) {
                                        eqStationsM.push(Geometry.round((bayLoPos + (baySpan * eqi) / (totalCnt + 1)) * toM, 4));
                                    }
                                    state.project.options.baySecOverrides[bayKey] = {
                                        dir: dg.beamDir,
                                        stationsM: eqStationsM,
                                        crossBeams: (st && st.dir === dg.beamDir) ? st.crossBeamsM.slice() : []
                                    };
                                } else {
                                    var dup = (cnt === 1) && newCoordsU.some(function (cu) {
                                        var cm = cu * toM;
                                        return baseStationsM.some(function (em) { return Math.abs(em - cm) < 0.05; });
                                    });
                                    if (dup) {
                                        state.undoStack3D.pop();
                                        update3DUndoButton();
                                        showToast('A secondary beam already exists at that location (min spacing ' + minGapU + ' ' + u + ').', 'warning');
                                        return;
                                    }
                                    newCoordsU.forEach(function (cu) {
                                        var cm = Geometry.round(cu * toM, 4);
                                        if (!baseStationsM.some(function (em) { return Math.abs(em - cm) < 0.05; })) {
                                            baseStationsM.push(cm);
                                        }
                                    });
                                    baseStationsM.sort(function (a, b) { return a - b; });
                                    state.project.options.baySecOverrides[bayKey] = {
                                        dir: dg.beamDir,
                                        stationsM: baseStationsM,
                                        crossBeams: (st && st.dir === dg.beamDir) ? st.crossBeamsM.slice() : []
                                    };
                                }
                            }

                            ensureModelGenerated();
                            renderOverviewStats();
                            renderBaySecOverridesList();
                            renderEntityInspector(null);
                            if (ThreePreview.initialized) { ThreePreview.clearSelection(); ThreePreview.updateModel(state.project, state.lastResult, true); }
                            showToast('Added ' + newCoordsU.length + ' secondary beam(s) along ' + dg.beamDir + ' at ' + dg.posAxis + ' = ' + newCoordsU.join(', ') + ' ' + u + '. (Ctrl+Z to undo)', 'success');
                        }
                    }
                ]
            );

            function syncDirControls() {
                var dg = getDirGeom($('mb-sec-dir').value === 'Z' ? 'Z' : 'X');
                var curRef = $('mb-ref-mode').value || 'from_lo';
                if ($('mb-pos-header')) $('mb-pos-header').textContent = dg.posHeader;
                $('mb-ref-mode').innerHTML =
                    '<option value="from_lo">From ' + escHtml(dg.loLbl) + ' (' + dg.posAxis + ' = ' + dg.loPos + ' ' + u + ')</option>' +
                    '<option value="from_hi">From ' + escHtml(dg.hiLbl) + ' (' + dg.posAxis + ' = ' + dg.hiPos + ' ' + u + ')</option>' +
                    '<option value="exact">Exact ' + dg.posAxis + ' Coordinate</option>';
                $('mb-ref-mode').value = curRef;
                $('mb-dist-val').value = (curRef === 'exact')
                    ? Geometry.round((dg.loPos + dg.hiPos) / 2, dec)
                    : Geometry.round(dg.clearSpan / 2, dec);
                updatePosPreview();
            }

            function updatePosPreview() {
                var dg = getDirGeom($('mb-sec-dir').value === 'Z' ? 'Z' : 'X');
                var cnt = Math.max(1, Math.min(10, parseInt($('mb-sec-count').value, 10) || 1));
                var rm = $('mb-ref-mode').value;
                var val = Number($('mb-dist-val').value);
                var prev = $('mb-pos-preview');
                var lbl = $('mb-dist-label');
                $('mb-ref-mode').disabled = (cnt > 1);
                $('mb-dist-val').disabled = (cnt > 1);
                if (lbl) lbl.textContent = (rm === 'exact') ? ('Exact ' + dg.posAxis + ' (' + u + ')') : (dg.posAxis + ' Distance (' + u + ')');
                if (cnt > 1) {
                    var doResp = Boolean($('mb-respace-equal') && $('mb-respace-equal').checked);
                    var list = [];
                    for (var k = 1; k <= cnt; k++) list.push(Geometry.round(dg.loPos + (dg.clearSpan * k) / (cnt + 1), dec));
                    prev.style.color = '#0f766e';
                    prev.textContent = doResp
                        ? ('→ Re-spaces ALL parallel secondary beams equally along ' + dg.beamDir)
                        : ('→ Adds ' + cnt + ' beam(s) along ' + dg.beamDir + ' at ' + dg.posAxis + ' = ' + list.join(', ') + ' ' + u + ' (existing beams stay fixed)');
                    return;
                }
                if (!isFinite(val)) { prev.style.color = '#b91c1c'; prev.textContent = 'Enter a valid number.'; return; }
                var p = Geometry.round((rm === 'from_lo') ? (dg.loPos + val) : (rm === 'from_hi' ? (dg.hiPos - val) : val), dec);
                if (p <= dg.loPos + minGapU || p >= dg.hiPos - minGapU) {
                    prev.style.color = '#b91c1c';
                    prev.textContent = '⚠ ' + dg.posAxis + ' = ' + p + ' ' + u + ' is outside the bay (' + dg.loPos + ' to ' + dg.hiPos + ' ' + u + ').';
                } else {
                    prev.style.color = '#0f766e';
                    prev.textContent = '→ Places secondary beam along ' + dg.beamDir + ' at ' + dg.posAxis + ' = ' + p + ' ' + u + ' (' + Geometry.round(p - dg.loPos, dec) + ' from ' + dg.loShort + ', ' + Geometry.round(dg.hiPos - p, dec) + ' from ' + dg.hiShort + ')';
                }
            }
            function countLivePerpSecBeams(targetDir) {
                var perpDir = (targetDir === 'X') ? 'Z' : 'X';
                var eps = isMM ? 10 : 0.01;
                var seenPos = Object.create(null);
                var uniqueCount = 0;
                (model.members || []).forEach(function (m) {
                    if (!m || m.kind !== 'secondary_beam') return;
                    var a = model.nodeById[m.n1], b = model.nodeById[m.n2];
                    if (!a || !b) return;
                    if (Math.abs(a.y - elev) > eps || Math.abs(b.y - elev) > eps) return;
                    var isX = (Math.abs(a.z - b.z) <= eps && Math.abs(a.x - b.x) > eps);
                    var isZ = (Math.abs(a.x - b.x) <= eps && Math.abs(a.z - b.z) > eps);
                    var mDir = isX ? 'X' : (isZ ? 'Z' : '');
                    if (mDir !== perpDir) return;
                    var mx1 = Math.min(a.x, b.x), mx2 = Math.max(a.x, b.x);
                    var mz1 = Math.min(a.z, b.z), mz2 = Math.max(a.z, b.z);
                    if (perpDir === 'X') {
                        var zPos = (a.z + b.z) * 0.5;
                        if (zPos > bz1 + eps && zPos < bz2 - eps && mx2 > bx1 + eps && mx1 < bx2 - eps) {
                            var kz = Math.round(zPos * (isMM ? 1 : 100));
                            if (!seenPos[kz]) { seenPos[kz] = true; uniqueCount++; }
                        }
                    } else {
                        var xPos = (a.x + b.x) * 0.5;
                        if (xPos > bx1 + eps && xPos < bx2 - eps && mz2 > bz1 + eps && mz1 < bz2 - eps) {
                            var kx = Math.round(xPos * (isMM ? 1 : 100));
                            if (!seenPos[kx]) { seenPos[kx] = true; uniqueCount++; }
                        }
                    }
                });
                return { length: uniqueCount };
            }
            function syncCrossOpt() {
                var wrap = $('mb-cross-opt-wrap');
                if (!wrap) return;
                var dg = getDirGeom($('mb-sec-dir').value === 'Z' ? 'Z' : 'X');
                var perpDir = (dg.beamDir === 'X') ? 'Z' : 'X';
                var livePerp = countLivePerpSecBeams(dg.beamDir);
                var hasPerp = Boolean(!useDirectCustomSec && livePerp.length > 0);
                wrap.style.display = hasPerp ? 'block' : 'none';
                if (hasPerp && $('mb-keep-perp-label')) {
                    $('mb-keep-perp-label').textContent = 'Keep existing ' + perpDir + ' secondary beam(s) (' + livePerp.length + ') and add as + cross beam';
                }
                if (!hasPerp && $('mb-keep-perp')) $('mb-keep-perp').checked = false;
            }
            $('mb-sec-dir').onchange = syncDirControls;
            $('mb-sec-count').oninput = updatePosPreview;
            $('mb-ref-mode').onchange = function () {
                var dg = getDirGeom($('mb-sec-dir').value === 'Z' ? 'Z' : 'X');
                if ($('mb-ref-mode').value === 'exact') $('mb-dist-val').value = Geometry.round((dg.loPos + dg.hiPos) / 2, dec);
                else $('mb-dist-val').value = Geometry.round(dg.clearSpan / 2, dec);
                updatePosPreview();
            };
            $('mb-dist-val').oninput = updatePosPreview;
            if ($('mb-respace-equal')) $('mb-respace-equal').onchange = updatePosPreview;
            var origSyncDirControls = syncDirControls;
            syncDirControls = function () { origSyncDirControls(); syncCrossOpt(); };
            $('mb-sec-dir').onchange = syncDirControls;
            syncCrossOpt();
            updatePosPreview();
        }

        // Add Tertiary Beam(s) between (Main Beam + Secondary Beam) OR (two parallel Secondary Beams)
        function splitBeamMemberAtPoints(model, mem, splitPtsM, toM) {
            if (!model || !mem || !splitPtsM || splitPtsM.length === 0) return false;
            var a = model.nodeById[mem.n1], b = model.nodeById[mem.n2];
            if (!a || !b) return false;
            var aM = { x: a.x * toM, y: a.y * toM, z: a.z * toM };
            var bM = { x: b.x * toM, y: b.y * toM, z: b.z * toM };
            var dx = bM.x - aM.x, dy = bM.y - aM.y, dz = bM.z - aM.z;
            var len2 = dx * dx + dy * dy + dz * dz;
            var len = Math.sqrt(len2);
            if (len < 0.1) return false;

            var ts = [];
            splitPtsM.forEach(function (pt) {
                var t = ((pt.x - aM.x) * dx + (pt.y - aM.y) * dy + (pt.z - aM.z) * dz) / len2;
                if (t * len > 0.05 && (1 - t) * len > 0.05) {
                    if (!ts.some(function (ex) { return Math.abs(ex - t) * len <= 0.05; })) ts.push(t);
                }
            });
            if (ts.length === 0) return false;
            ts.sort(function (u, v) { return u - v; });

            var ptsM = [aM];
            ts.forEach(function (t) {
                ptsM.push({
                    x: Geometry.round(aM.x + dx * t, 4),
                    y: Geometry.round(aM.y + dy * t, 4),
                    z: Geometry.round(aM.z + dz * t, 4)
                });
            });
            ptsM.push(bM);

            if (!Array.isArray(state.project.options.excludedMemberItems)) state.project.options.excludedMemberItems = [];
            if (!Array.isArray(state.project.options.customNodeBeams)) state.project.options.customNodeBeams = [];
            var cBeams = state.project.options.customNodeBeams;
            var mrgItems = Array.isArray(state.project.options.mergedBeamItems) ? state.project.options.mergedBeamItems : [];
            var removedFromCustom = false, removedFromMerged = false;

            for (var ci = cBeams.length - 1; ci >= 0; ci--) {
                var cb = cBeams[ci];
                if (!cb || cb.kind === 'column' || !cb.n1M || !cb.n2M) continue;
                var ck = MemberGenerator.memberGeomKey(
                    { x: cb.n1M.x / toM, y: cb.n1M.y / toM, z: cb.n1M.z / toM },
                    { x: cb.n2M.x / toM, y: cb.n2M.y / toM, z: cb.n2M.z / toM },
                    state.project.lengthUnit
                );
                if (ck === mem.geomKey) { cBeams.splice(ci, 1); removedFromCustom = true; }
            }
            for (var mi = mrgItems.length - 1; mi >= 0; mi--) {
                var mg = mrgItems[mi];
                if (!mg || !mg.n1M || !mg.n2M) continue;
                var mk = MemberGenerator.memberGeomKey(
                    { x: mg.n1M.x / toM, y: mg.n1M.y / toM, z: mg.n1M.z / toM },
                    { x: mg.n2M.x / toM, y: mg.n2M.y / toM, z: mg.n2M.z / toM },
                    state.project.lengthUnit
                );
                if (mk === mem.geomKey || isSpanCoveringSegment(mg.n1M, mg.n2M, aM, bM)) {
                    var pLen = Math.hypot(mg.n2M.x - mg.n1M.x, mg.n2M.y - mg.n1M.y, mg.n2M.z - mg.n1M.z);
                    if (pLen > len + 0.05) {
                        var ddx = mg.n2M.x - mg.n1M.x, ddy = mg.n2M.y - mg.n1M.y, ddz = mg.n2M.z - mg.n1M.z;
                        var pl2 = ddx * ddx + ddy * ddy + ddz * ddz;
                        var ta = ((aM.x - mg.n1M.x) * ddx + (aM.y - mg.n1M.y) * ddy + (aM.z - mg.n1M.z) * ddz) / pl2;
                        var tb = ((bM.x - mg.n1M.x) * ddx + (bM.y - mg.n1M.y) * ddy + (bM.z - mg.n1M.z) * ddz) / pl2;
                        var tLo = Math.min(ta, tb), tHi = Math.max(ta, tb);
                        var pLo = (ta <= tb) ? aM : bM, pHi = (ta <= tb) ? bM : aM;
                        if (tLo > 0.01) {
                            cBeams.push({
                                id: InputManager.uid('spb'), label: (mg.gridInfo || 'Beam') + ' [L]',
                                kind: mg.kind || mem.kind || 'main_beam', levelId: mg.levelId || 'custom_2node', levelName: mg.levelName || '',
                                widthMm: Number(mg.widthMm) || 0, depthMm: Number(mg.depthMm) || 0, beta: Number(mg.beta) || 0,
                                n1M: { x: mg.n1M.x, y: mg.n1M.y, z: mg.n1M.z }, n2M: pLo
                            });
                        }
                        if (tHi < 0.99) {
                            cBeams.push({
                                id: InputManager.uid('spb'), label: (mg.gridInfo || 'Beam') + ' [R]',
                                kind: mg.kind || mem.kind || 'main_beam', levelId: mg.levelId || 'custom_2node', levelName: mg.levelName || '',
                                widthMm: Number(mg.widthMm) || 0, depthMm: Number(mg.depthMm) || 0, beta: Number(mg.beta) || 0,
                                n1M: pHi, n2M: { x: mg.n2M.x, y: mg.n2M.y, z: mg.n2M.z }
                            });
                        }
                    }
                    mrgItems.splice(mi, 1);
                    removedFromMerged = true;
                }
            }
            if (!removedFromCustom && !removedFromMerged && mem.geomKey) {
                if (!state.project.options.excludedMemberItems.some(function (ex) { return ex && ex.key === mem.geomKey; })) {
                    state.project.options.excludedMemberItems.push({
                        key: mem.geomKey,
                        label: (mem.kind || 'beam') + ' ' + (mem.gridInfo || '') + ' (split for tertiary)'
                    });
                }
            }
            for (var si = 0; si < ptsM.length - 1; si++) {
                var sKey = MemberGenerator.memberGeomKey(
                    { x: ptsM[si].x / toM, y: ptsM[si].y / toM, z: ptsM[si].z / toM },
                    { x: ptsM[si + 1].x / toM, y: ptsM[si + 1].y / toM, z: ptsM[si + 1].z / toM },
                    state.project.lengthUnit
                );
                state.project.options.excludedMemberItems = state.project.options.excludedMemberItems.filter(function (ex) { return !ex || ex.key !== sKey; });
                cBeams.push({
                    id: InputManager.uid('tbsp'),
                    label: (mem.gridInfo || ('B' + mem.id)) + ' [' + (si + 1) + '/' + (ptsM.length - 1) + ']',
                    kind: mem.kind || 'secondary_beam',
                    levelId: mem.levelId || 'custom_2node',
                    levelName: mem.levelName || '',
                    widthMm: Number(mem.widthMm) || 0,
                    depthMm: Number(mem.depthMm) || 0,
                    beta: Number(mem.beta) || 0,
                    n1M: ptsM[si],
                    n2M: ptsM[si + 1]
                });
            }
            return true;
        }

        function openAddTertiaryBeamModal(beamItems) {
            var model = state.lastResult && state.lastResult.model;
            if (!model) return;
            var isMM = (state.project.lengthUnit === 'MILLIMETER');
            var tol = isMM ? 5.0 : 0.005;
            var toM = isMM ? 0.001 : 1.0;
            var dec = isMM ? 1 : 4;
            var u = Geometry.unitShort(state.project.lengthUnit);

            // Group selected horizontal beams into distinct parallel lines at the same elevation
            var lines = [];
            (beamItems || []).forEach(function (it) {
                var a = model.nodeById[it.n1], b = model.nodeById[it.n2];
                if (!a || !b || Math.abs(a.y - b.y) > tol) return;
                var dir = Math.abs(a.z - b.z) < tol ? 'X' : (Math.abs(a.x - b.x) < tol ? 'Z' : '');
                if (!dir) return;
                var elev = Geometry.round((a.y + b.y) * 0.5, dec);
                var fixed = (dir === 'X') ? Geometry.round((a.z + b.z) * 0.5, dec) : Geometry.round((a.x + b.x) * 0.5, dec);
                var spanA = (dir === 'X') ? Math.min(a.x, b.x) : Math.min(a.z, b.z);
                var spanB = (dir === 'X') ? Math.max(a.x, b.x) : Math.max(a.z, b.z);
                var isSec = (it.kind === 'secondary_beam');
                var ex = lines.find(function (l) {
                    return l.dir === dir && Math.abs(l.elev - elev) < tol && Math.abs(l.fixed - fixed) < tol;
                });
                if (ex) {
                    ex.spanMin = Math.min(ex.spanMin, spanA);
                    ex.spanMax = Math.max(ex.spanMax, spanB);
                    if (isSec) ex.hasSec = true;
                } else {
                    lines.push({
                        dir: dir, elev: elev, fixed: fixed,
                        spanMin: spanA, spanMax: spanB,
                        hasSec: isSec,
                        kindLabel: isSec ? 'Secondary Beam' : 'Main Beam',
                        gridInfo: it.grid || ''
                    });
                }
            });

            // Pick a pair of distinct parallel lines at the same elevation where at least one is a secondary beam
            var pair = null;
            for (var i = 0; i < lines.length && !pair; i++) {
                for (var j = i + 1; j < lines.length && !pair; j++) {
                    if (lines[i].dir === lines[j].dir &&
                        Math.abs(lines[i].elev - lines[j].elev) < tol &&
                        Math.abs(lines[i].fixed - lines[j].fixed) > tol &&
                        (lines[i].hasSec || lines[j].hasSec)) {
                        pair = lines[i].fixed < lines[j].fixed ? [lines[i], lines[j]] : [lines[j], lines[i]];
                    }
                }
            }
            if (!pair) {
                showToast('Select 2 parallel beams at the same level (1 Main + 1 Secondary, OR 2 Secondary beams).', 'warning');
                return;
            }

            var parentDir = pair[0].dir;
            var tertDir = (parentDir === 'X') ? 'Z' : 'X';
            var elev = pair[0].elev;
            var loFixed = pair[0].fixed, hiFixed = pair[1].fixed;
            var clearSpanU = Geometry.round(hiFixed - loFixed, dec);
            var ovLo = Math.max(pair[0].spanMin, pair[1].spanMin);
            var ovHi = Math.min(pair[0].spanMax, pair[1].spanMax);
            var usedUnion = false;
            if (ovHi <= ovLo + tol) {
                ovLo = Math.min(pair[0].spanMin, pair[1].spanMin);
                ovHi = Math.max(pair[0].spanMax, pair[1].spanMax);
                usedUnion = true;
            }
            ovLo = Geometry.round(ovLo, dec);
            ovHi = Geometry.round(ovHi, dec);
            var runSpanU = Geometry.round(ovHi - ovLo, dec);
            var pairDesc = (pair[0].hasSec && pair[1].hasSec) ? 'Secondary ↔ Secondary' : 'Main ↔ Secondary';
            var defDistU = Geometry.round(runSpanU * 0.5, dec);
            var minGapM = 0.05;
            var nextIdx = ((state.project.options && state.project.options.customNodeBeams) || []).length + 1;

            var bodyHtml =
                '<div style="display:flex;flex-direction:column;gap:10px;font-size:12px;">' +
                    '<div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;padding:8px 10px;color:#334155;line-height:1.45;">' +
                        '<strong>' + pairDesc + '</strong> at Y = <code>' + elev + ' ' + u + '</code> · Tertiary beam(s) will run along <strong>' + tertDir + '</strong> (from <code>' + parentDir + '</code> parent beams, length <strong>' + clearSpanU + ' ' + u + '</strong>). Both parent beams are <strong>automatically split</strong> at the intersection nodes for true FE connectivity.' +
                        (usedUnion ? '<div style="color:#b45309;margin-top:3px;">Note: Selected beams are staggered; using combined span ' + ovLo + ' – ' + ovHi + ' ' + u + '.</div>' : '') +
                    '</div>' +
                    '<div style="display:grid;grid-template-columns:1fr 1.4fr 1fr;gap:8px;">' +
                        '<div class="field"><label>How Many Beams</label><input type="number" id="tb-count" min="1" max="10" value="1" style="width:100%;font-size:12px;"></div>' +
                        '<div class="field"><label>Placement Mode</label>' +
                            '<select id="tb-mode" style="width:100%;font-size:12px;">' +
                                '<option value="equal" selected>Equal Spacing (divides span into N+1)</option>' +
                                '<option value="from_lo">Distance from Start (' + parentDir + ' = ' + ovLo + ' ' + u + ')</option>' +
                                '<option value="from_hi">Distance from End (' + parentDir + ' = ' + ovHi + ' ' + u + ')</option>' +
                                '<option value="exact">Exact ' + parentDir + ' Coordinate</option>' +
                            '</select></div>' +
                        '<div class="field" id="tb-val-wrap" style="display:none;"><label id="tb-val-label">Distance (' + u + ')</label><input type="number" id="tb-val" step="' + (isMM ? '50' : '0.1') + '" value="' + defDistU + '" style="width:100%;font-size:12px;"></div>' +
                    '</div>' +
                    '<div style="display:grid;grid-template-columns:1fr 1fr 1fr 1fr;gap:8px;">' +
                        '<div class="field"><label>Width W (mm)</label><input type="number" id="tb-w" min="50" step="10" value="200" style="width:100%;font-size:12px;"></div>' +
                        '<div class="field"><label>Depth D (mm)</label><input type="number" id="tb-d" min="50" step="10" value="400" style="width:100%;font-size:12px;"></div>' +
                        '<div class="field"><label>Beam Kind</label>' +
                            '<select id="tb-kind" style="width:100%;font-size:12px;">' +
                                '<option value="secondary_beam" selected>Secondary Beam</option>' +
                                '<option value="additional_beam">Additional Beam</option>' +
                            '</select></div>' +
                        '<div class="field"><label>Label Prefix</label><input type="text" id="tb-prefix" value="TB" style="width:100%;font-size:12px;"></div>' +
                    '</div>' +
                    '<div id="tb-preview" style="font-size:11.5px;background:#eff6ff;border:1px solid #bfdbfe;border-radius:6px;padding:8px 10px;max-height:140px;overflow-y:auto;color:#1e3a8a;line-height:1.45;"></div>' +
                '</div>';

            function computePositionsM() {
                var n = Math.max(1, Math.min(10, parseInt($('tb-count') ? $('tb-count').value : 1, 10) || 1));
                var mode = $('tb-mode') ? $('tb-mode').value : 'equal';
                var rawVal = Number($('tb-val') ? $('tb-val').value : 0);
                var loM = ovLo * toM, hiM = ovHi * toM, spanM = hiM - loM;
                var posList = [];
                if (mode === 'equal') {
                    for (var k = 1; k <= n; k++) posList.push(loM + (spanM * k) / (n + 1));
                } else {
                    var startPosM = (mode === 'from_lo') ? (loM + rawVal * toM) : (mode === 'from_hi' ? (hiM - rawVal * toM) : (rawVal * toM));
                    if (n === 1) {
                        posList.push(startPosM);
                    } else {
                        var rem = (mode === 'from_hi') ? (startPosM - loM) : (hiM - startPosM);
                        for (var m = 0; m < n; m++) {
                            posList.push(mode === 'from_hi' ? (startPosM - (rem * m) / n) : (startPosM + (rem * m) / n));
                        }
                    }
                }
                return posList.map(function (pm) { return Geometry.round(pm, 4); });
            }

            function findParentSegmentsAtLine(fixedM, elevM, posM) {
                var hits = [];
                (model.members || []).forEach(function (mm) {
                    if (!mm || mm.kind === 'column') return;
                    var a = model.nodeById[mm.n1], b = model.nodeById[mm.n2];
                    if (!a || !b) return;
                    var ya = a.y * toM, yb = b.y * toM;
                    if (Math.abs(ya - elevM) > 0.01 || Math.abs(yb - elevM) > 0.01) return;
                    if (parentDir === 'X') {
                        var za = a.z * toM, zb = b.z * toM;
                        if (Math.abs(za - fixedM) > 0.02 || Math.abs(zb - fixedM) > 0.02) return;
                        var xLo = Math.min(a.x, b.x) * toM, xHi = Math.max(a.x, b.x) * toM;
                        if (posM >= xLo - 0.02 && posM <= xHi + 0.02) hits.push(mm);
                    } else {
                        var xa = a.x * toM, xb = b.x * toM;
                        if (Math.abs(xa - fixedM) > 0.02 || Math.abs(xb - fixedM) > 0.02) return;
                        var zLo = Math.min(a.z, b.z) * toM, zHi = Math.max(a.z, b.z) * toM;
                        if (posM >= zLo - 0.02 && posM <= zHi + 0.02) hits.push(mm);
                    }
                });
                return hits;
            }

            function refreshPreview() {
                var mode = $('tb-mode') ? $('tb-mode').value : 'equal';
                var valWrap = $('tb-val-wrap'), valLbl = $('tb-val-label');
                if (valWrap) valWrap.style.display = (mode === 'equal') ? 'none' : '';
                if (valLbl) {
                    valLbl.textContent = (mode === 'exact') ? (parentDir + ' Coord (' + u + ')') : ('Distance (' + u + ')');
                }
                var pv = $('tb-preview');
                if (!pv) return;
                var elevM = elev * toM, loFM = loFixed * toM, hiFM = hiFixed * toM;
                var loM = ovLo * toM, hiM = ovHi * toM;
                var posList = computePositionsM();
                var html = posList.map(function (pm, idx) {
                    var inRange = (pm > loM + minGapM && pm < hiM - minGapM);
                    if (!inRange) {
                        return '<div style="color:#991b1b;">TB #' + (idx + 1) + ': ' + parentDir + ' = ' + Geometry.fmtNum(pm / toM, dec) + ' ' + u + ' is outside [' + ovLo + ', ' + ovHi + '] ' + u + '.</div>';
                    }
                    var p1M = (tertDir === 'Z') ? { x: pm, y: elevM, z: loFM } : { x: loFM, y: elevM, z: pm };
                    var p2M = (tertDir === 'Z') ? { x: pm, y: elevM, z: hiFM } : { x: hiFM, y: elevM, z: pm };
                    var h1 = findParentSegmentsAtLine(loFM, elevM, pm);
                    var h2 = findParentSegmentsAtLine(hiFM, elevM, pm);
                    return '<div><strong>TB #' + (idx + 1) + '</strong>: (' + p1M.x.toFixed(3) + ', ' + p1M.y.toFixed(3) + ', ' + p1M.z.toFixed(3) + ') → (' + p2M.x.toFixed(3) + ', ' + p2M.y.toFixed(3) + ', ' + p2M.z.toFixed(3) + ') m · splits ' + (h1.length + h2.length) + ' parent beam(s)</div>';
                }).join('');
                pv.innerHTML = html;
            }

            showModal('Add Tertiary Beam (' + pairDesc + ')', bodyHtml, [
                { label: 'Cancel', cls: 'btn' },
                {
                    label: 'Create Tertiary Beam(s)',
                    cls: 'btn btn-success',
                    onClick: function () {
                        var elevM = elev * toM, loFM = loFixed * toM, hiFM = hiFixed * toM;
                        var loM = ovLo * toM, hiM = ovHi * toM;
                        var posList = computePositionsM().filter(function (pm) { return pm > loM + minGapM && pm < hiM - minGapM; });
                        if (posList.length === 0) {
                            showToast('No valid tertiary beam position inside [' + ovLo + ', ' + ovHi + '] ' + u + '.', 'warning');
                            return;
                        }
                        var w = Number($('tb-w') ? $('tb-w').value : 0);
                        var d = Number($('tb-d') ? $('tb-d').value : 0);
                        if (!(w > 0) || !(d > 0)) {
                            showToast('Enter positive beam Width and Depth (mm).', 'warning');
                            return;
                        }
                        var kind = ($('tb-kind') && $('tb-kind').value) || 'secondary_beam';
                        var prefix = ($('tb-prefix') && $('tb-prefix').value.trim()) || 'TB';

                        if (!Array.isArray(state.project.options.customNodeBeams)) state.project.options.customNodeBeams = [];
                        push3DUndoSnapshot('Add ' + posList.length + ' tertiary beam(s)');

                        var splitQueue = Object.create(null);
                        var newBeams = [];
                        posList.forEach(function (pm, idx) {
                            var p1M = (tertDir === 'Z') ? { x: Geometry.round(pm, 4), y: Geometry.round(elevM, 4), z: Geometry.round(loFM, 4) } : { x: Geometry.round(loFM, 4), y: Geometry.round(elevM, 4), z: Geometry.round(pm, 4) };
                            var p2M = (tertDir === 'Z') ? { x: Geometry.round(pm, 4), y: Geometry.round(elevM, 4), z: Geometry.round(hiFM, 4) } : { x: Geometry.round(hiFM, 4), y: Geometry.round(elevM, 4), z: Geometry.round(pm, 4) };
                            findParentSegmentsAtLine(loFM, elevM, pm).forEach(function (mm) {
                                if (!splitQueue[mm.geomKey]) splitQueue[mm.geomKey] = { mem: mm, pts: [] };
                                splitQueue[mm.geomKey].pts.push(p1M);
                            });
                            findParentSegmentsAtLine(hiFM, elevM, pm).forEach(function (mm) {
                                if (!splitQueue[mm.geomKey]) splitQueue[mm.geomKey] = { mem: mm, pts: [] };
                                splitQueue[mm.geomKey].pts.push(p2M);
                            });
                            newBeams.push({
                                id: InputManager.uid('tb'),
                                label: prefix + '-' + (nextIdx + idx),
                                kind: kind,
                                levelId: 'custom_2node',
                                levelName: 'Elev ' + elev + ' ' + u,
                                widthMm: w,
                                depthMm: d,
                                beta: 0,
                                n1M: p1M,
                                n2M: p2M
                            });
                        });

                        var splitCount = 0;
                        Object.keys(splitQueue).forEach(function (gk) {
                            var sq = splitQueue[gk];
                            if (splitBeamMemberAtPoints(model, sq.mem, sq.pts, toM)) splitCount++;
                        });
                        newBeams.forEach(function (nb) { state.project.options.customNodeBeams.push(nb); });

                        ensureModelGenerated();
                        renderOverviewStats();
                        renderCustomBeamsList();
                        if (ThreePreview.initialized) {
                            ThreePreview.clearSelection();
                            ThreePreview.updateModel(state.project, state.lastResult, true);
                        }
                        showToast('Created ' + newBeams.length + ' tertiary beam(s)' + (splitCount ? ' (split ' + splitCount + ' parent beam(s))' : '') + ' (' + w + '×' + d + ' mm). (Ctrl+Z to undo)', 'success');
                    }
                }
            ]);

            if ($('tb-mode')) {
                $('tb-mode').addEventListener('change', function () {
                    if ($('tb-val')) {
                        $('tb-val').value = ($('tb-mode').value === 'exact') ? Geometry.round((ovLo + ovHi) * 0.5, dec) : defDistU;
                    }
                    refreshPreview();
                });
            }
            ['tb-count', 'tb-val'].forEach(function (id) {
                if ($(id)) $(id).addEventListener('input', refreshPreview);
            });
            refreshPreview();
        }

        if ($('btn-add-tertiary-beam')) {
            $('btn-add-tertiary-beam').onclick = function () {
                var selected = ThreePreview.initialized ? ThreePreview.getSelectedMembers() : [];
                var horiz = selected.filter(function (x) { return x.kind !== 'column' && (x.direction === 'X' || x.direction === 'Z'); });
                openAddTertiaryBeamModal(horiz);
            };
        }

        $('btn-add-sec-between').onclick = function () {
            var selected = ThreePreview.initialized ? ThreePreview.getSelectedMembers() : [];
            var secItems = selected.filter(function (x) { return x.kind === 'secondary_beam' && x.bayKey; });
            var mainItems = selected.filter(function (x) { return (x.kind === 'main_beam' || x.kind === 'additional_beam') && (x.direction === 'X' || x.direction === 'Z'); });
            if (secItems.length === 0 && mainItems.length >= 2) {
                openAddSecBetweenMainBeamsModal(mainItems);
            } else {
                openAddSecBeamModal(selected);
            }
        };

        // Feature #2: Merge collinear touching horizontal beams into one continuous beam (removes orphan split nodes)
        function mergeSelectedMainBeams(forceRemoveBeamIds) {
            var model = state.lastResult && state.lastResult.model;
            if (!model) return;
            var sel = ThreePreview.initialized ? ThreePreview.getSelectedMembers() : [];
            var horiz = sel.filter(function (x) {
                return x && x.kind !== 'column' && x.geomKey;
            });
            if (horiz.length < 2) {
                showToast('Select 2 or more collinear touching horizontal beams to merge.', 'warning');
                return;
            }
            var isMM = (state.project.lengthUnit === 'MILLIMETER');
            var tol = isMM ? 5.0 : 0.005;
            var toM = isMM ? 0.001 : 1.0;
            var dec = isMM ? 1 : 4;

            // Collect node IDs that carry a column OR another beam outside the selected set
            var removeBeamKeySet = Object.create(null);
            if (Array.isArray(forceRemoveBeamIds)) {
                forceRemoveBeamIds.forEach(function (k) { if (k) removeBeamKeySet[k] = true; });
            }
            var selKeySet = Object.create(null);
            horiz.forEach(function (it) { selKeySet[it.geomKey] = true; });
            var colNodeIds = Object.create(null);
            var otherBeamsAtNode = Object.create(null);
            (model.members || []).forEach(function (m) {
                if (m.kind === 'column') {
                    colNodeIds[m.n1] = true; colNodeIds[m.n2] = true;
                } else if (!selKeySet[m.geomKey] && !removeBeamKeySet[m.geomKey]) {
                    if (!otherBeamsAtNode[m.n1]) otherBeamsAtNode[m.n1] = [];
                    if (!otherBeamsAtNode[m.n2]) otherBeamsAtNode[m.n2] = [];
                    otherBeamsAtNode[m.n1].push(m);
                    otherBeamsAtNode[m.n2].push(m);
                }
            });

            // Group selected beams by (elev, dir, fixedCoord) derived directly from node coordinates
            var groups = [];
            horiz.forEach(function (it) {
                var a = model.nodeById[it.n1], b = model.nodeById[it.n2];
                if (!a || !b) return;
                if (Math.abs(a.y - b.y) > tol) return;
                var dir = Math.abs(a.z - b.z) <= tol ? 'X' : (Math.abs(a.x - b.x) <= tol ? 'Z' : '');
                if (!dir) return;
                var elev = Geometry.round((a.y + b.y) / 2, dec);
                var fixed = (dir === 'X') ? Geometry.round((a.z + b.z) / 2, dec) : Geometry.round((a.x + b.x) / 2, dec);
                var sMin = (dir === 'X') ? Math.min(a.x, b.x) : Math.min(a.z, b.z);
                var sMax = (dir === 'X') ? Math.max(a.x, b.x) : Math.max(a.z, b.z);
                var nMinId = (dir === 'X') ? (a.x <= b.x ? a.id : b.id) : (a.z <= b.z ? a.id : b.id);
                var nMaxId = (dir === 'X') ? (a.x <= b.x ? b.id : a.id) : (a.z <= b.z ? b.id : a.id);
                var grp = groups.find(function (g) {
                    return g.dir === dir && Math.abs(g.elev - elev) <= tol && Math.abs(g.fixed - fixed) <= tol;
                });
                var seg = { item: it, a: a, b: b, sMin: sMin, sMax: sMax, nMinId: nMinId, nMaxId: nMaxId };
                if (grp) grp.segs.push(seg);
                else groups.push({ dir: dir, elev: elev, fixed: fixed, segs: [seg] });
            });

            var chains = [];
            var skippedColNodes = [];
            var blockingBeamsMap = Object.create(null);
            var blockingNodeIds = [];
            groups.forEach(function (g) {
                g.segs.sort(function (p, q) { return p.sMin - q.sMin; });
                var cur = [g.segs[0]];
                for (var i = 1; i < g.segs.length; i++) {
                    var prev = cur[cur.length - 1];
                    var seg = g.segs[i];
                    var touching = Math.abs(seg.sMin - prev.sMax) <= tol;
                    var midNid = prev.nMaxId;
                    var sharedColNode = touching && (colNodeIds[prev.nMaxId] || colNodeIds[seg.nMinId]);
                    var otherList = touching ? (otherBeamsAtNode[prev.nMaxId] || otherBeamsAtNode[seg.nMinId] || []) : [];
                    var sharedOtherBeamNode = otherList.length > 0;
                    if (sharedColNode) {
                        if (skippedColNodes.indexOf(midNid) === -1) skippedColNodes.push(midNid);
                        if (cur.length >= 2) chains.push({ dir: g.dir, elev: g.elev, fixed: g.fixed, segs: cur });
                        cur = [seg];
                    } else if (sharedOtherBeamNode) {
                        if (blockingNodeIds.indexOf(midNid) === -1) blockingNodeIds.push(midNid);
                        otherList.forEach(function (bm) { blockingBeamsMap[bm.geomKey] = bm; });
                        if (cur.length >= 2) chains.push({ dir: g.dir, elev: g.elev, fixed: g.fixed, segs: cur });
                        cur = [seg];
                    } else if (touching) {
                        cur.push(seg);
                    } else {
                        if (cur.length >= 2) chains.push({ dir: g.dir, elev: g.elev, fixed: g.fixed, segs: cur });
                        cur = [seg];
                    }
                }
                if (cur.length >= 2) chains.push({ dir: g.dir, elev: g.elev, fixed: g.fixed, segs: cur });
            });

            if (chains.length === 0) {
                var blockingBeams = Object.keys(blockingBeamsMap).map(function (k) { return blockingBeamsMap[k]; });
                if (blockingBeams.length > 0 && !forceRemoveBeamIds) {
                    var listHtml = blockingBeams.map(function (bm) {
                        return '<li><strong>Beam #' + bm.id + '</strong> (' + escHtml(bm.kind || 'beam') + ', ' + escHtml(bm.gridInfo || '') + ', ' + (bm.widthMm || 0) + '×' + (bm.depthMm || 0) + ' mm)</li>';
                    }).join('');
                    showModal(
                        'Intersecting Beam(s) at Merge Node',
                        '<p style="margin:0 0 8px;font-size:12.5px;">The selected beam segments share interior node(s) <strong>' +
                        blockingNodeIds.map(function (id) { return 'N' + id; }).join(', ') +
                        '</strong> with the following beam(s):</p>' +
                        '<ul style="margin:0 0 10px 18px;font-size:12px;">' + listHtml + '</ul>' +
                        '<p style="margin:0;font-size:12px;color:var(--text-secondary);">In STAAD.Pro, two intersecting beams must share a node at their crossing. Choose <strong>Remove Intersecting Beam(s) &amp; Merge</strong> to delete the beam(s) above and merge the selected segments into one continuous beam.</p>',
                        [
                            { label: 'Cancel', cls: 'btn' },
                            {
                                label: 'Remove Intersecting Beam(s) & Merge',
                                cls: 'btn btn-danger',
                                onClick: function () {
                                    mergeSelectedMainBeams(blockingBeams.map(function (bm) { return bm.geomKey; }));
                                }
                            }
                        ]
                    );
                    return;
                }
                showToast(skippedColNodes.length > 0
                    ? ('Cannot merge across column node(s) ' + skippedColNodes.map(function (id) { return 'N' + id; }).join(', ') + ' — column-beam connectivity must be preserved.')
                    : 'No collinear touching beam segments found in selection (select 2+ beams on the same gridline and elevation).', 'warning');
                return;
            }

            if (!Array.isArray(state.project.options.excludedMemberItems)) state.project.options.excludedMemberItems = [];
            if (!Array.isArray(state.project.options.mergedBeamItems)) state.project.options.mergedBeamItems = [];
            if (!Array.isArray(state.project.options.customNodeBeams)) state.project.options.customNodeBeams = [];
            push3DUndoSnapshot('Merge ' + chains.length + ' beam chain(s)');

            // If user explicitly chose to remove blocking intersecting beam(s), exclude them first
            if (Array.isArray(forceRemoveBeamIds) && forceRemoveBeamIds.length > 0) {
                forceRemoveBeamIds.forEach(function (bk) {
                    var bMem = (model.members || []).find(function (m) { return m.geomKey === bk; });
                    if (!state.project.options.excludedMemberItems.some(function (ex) { return ex && ex.key === bk; })) {
                        state.project.options.excludedMemberItems.push({
                            key: bk,
                            kind: bMem ? bMem.kind : 'secondary_beam',
                            label: 'Removed for merge: ' + (bMem ? ((bMem.kind || 'beam') + ' ' + (bMem.gridInfo || ('#' + bMem.id))) : bk)
                        });
                    }
                });
            }

            var mergedCount = 0;
            chains.forEach(function (ch) {
                var first = ch.segs[0], last = ch.segs[ch.segs.length - 1];
                var ref = first.item;
                var refMem = (model.members || []).find(function (m) { return m.geomKey === ref.geomKey; }) || ref;
                var segKeySet = Object.create(null);
                var minSegId = Infinity;
                ch.segs.forEach(function (s) {
                    var sid = Number(s.item && s.item.id);
                    if (isFinite(sid) && sid > 0 && sid < minSegId) minSegId = sid;
                    segKeySet[s.item.geomKey] = true;
                    if (!state.project.options.excludedMemberItems.some(function (ex) { return ex && ex.key === s.item.geomKey; })) {
                        state.project.options.excludedMemberItems.push({
                            key: s.item.geomKey,
                            reason: 'merged',
                            label: (s.item.kind || 'beam') + ' ' + (s.item.gridInfo || '') + ' (merged)'
                        });
                    }
                });
                // Drop any prior custom/merged entries matching the absorbed source segments
                function itemGeomKey(it) {
                    if (!it || !it.n1M || !it.n2M) return '';
                    return MemberGenerator.memberGeomKey(
                        { x: it.n1M.x / toM, y: it.n1M.y / toM, z: it.n1M.z / toM },
                        { x: it.n2M.x / toM, y: it.n2M.y / toM, z: it.n2M.z / toM },
                        state.project.lengthUnit
                    );
                }
                state.project.options.customNodeBeams = state.project.options.customNodeBeams.filter(function (cb) {
                    return !segKeySet[itemGeomKey(cb)];
                });
                state.project.options.mergedBeamItems = state.project.options.mergedBeamItems.filter(function (mg) {
                    return !segKeySet[itemGeomKey(mg)];
                });

                var n1M = (ch.dir === 'X')
                    ? { x: Geometry.round(first.sMin * toM, 4), y: Geometry.round(ch.elev * toM, 4), z: Geometry.round(ch.fixed * toM, 4) }
                    : { x: Geometry.round(ch.fixed * toM, 4), y: Geometry.round(ch.elev * toM, 4), z: Geometry.round(first.sMin * toM, 4) };
                var n2M = (ch.dir === 'X')
                    ? { x: Geometry.round(last.sMax * toM, 4), y: Geometry.round(ch.elev * toM, 4), z: Geometry.round(ch.fixed * toM, 4) }
                    : { x: Geometry.round(ch.fixed * toM, 4), y: Geometry.round(ch.elev * toM, 4), z: Geometry.round(last.sMax * toM, 4) };
                // Ensure the new merged beam's own geomKey is NOT excluded
                var mergedKey = MemberGenerator.memberGeomKey(
                    { x: n1M.x / toM, y: n1M.y / toM, z: n1M.z / toM },
                    { x: n2M.x / toM, y: n2M.y / toM, z: n2M.z / toM },
                    state.project.lengthUnit
                );
                state.project.options.excludedMemberItems = state.project.options.excludedMemberItems.filter(function (ex) {
                    return !ex || ex.key !== mergedKey;
                });
                state.project.options.mergedBeamItems.push({
                    id: InputManager.uid('mrg'),
                    preferredId: isFinite(minSegId) ? minSegId : null,
                    levelId: refMem.levelId || '',
                    levelName: refMem.levelName || ref.level || '',
                    kind: (refMem.kind === 'secondary_beam') ? 'secondary_beam' : 'main_beam',
                    direction: ch.dir,
                    gridInfo: 'Merged (' + ch.segs.length + ' segs)',
                    widthMm: Number(refMem.widthMm) || 0,
                    depthMm: Number(refMem.depthMm) || 0,
                    beta: Number(refMem.beta) || 0,
                    n1M: n1M,
                    n2M: n2M
                });
                mergedCount++;
            });

            ensureModelGenerated();
            renderOverviewStats();
            renderRemovedMembersList();
            renderCustomBeamsList();
            renderEntityInspector(null);
            if (ThreePreview.initialized) { ThreePreview.clearSelection(); ThreePreview.updateModel(state.project, state.lastResult, true); }
            var msg = 'Merged ' + mergedCount + ' continuous beam(s) and cleaned orphan split node(s).' + (skippedColNodes.length > 0 ? ' (Skipped ' + skippedColNodes.length + ' column joint(s).)' : '') + ' (Ctrl+Z to undo)';
            showToast(msg, 'success');
        }

        // Merge collinear touching vertical columns (retaining smallest column ID; protects beam/slab nodes)
        function mergeSelectedColumns() {
            var model = state.lastResult && state.lastResult.model;
            if (!model) return;
            var sel = ThreePreview.initialized ? ThreePreview.getSelectedMembers() : [];
            var cols = sel.filter(function (x) { return x && x.kind === 'column' && x.geomKey; });
            if (cols.length < 2) {
                showToast('Select 2 or more collinear touching vertical columns to merge.', 'warning');
                return;
            }
            var isMM = (state.project.lengthUnit === 'MILLIMETER');
            var tol = isMM ? 5.0 : 0.005;
            var toM = isMM ? 0.001 : 1.0;
            var dec = isMM ? 1 : 4;

            var selKeySet = Object.create(null);
            cols.forEach(function (c) { selKeySet[c.geomKey] = true; });
            var blockedNodes = Object.create(null);
            (model.members || []).forEach(function (m) {
                if (!m || selKeySet[m.geomKey]) return;
                blockedNodes[m.n1] = true;
                blockedNodes[m.n2] = true;
            });
            (model.plates || []).forEach(function (p) {
                if (!p || !Array.isArray(p.nodes)) return;
                p.nodes.forEach(function (nid) { blockedNodes[nid] = true; });
            });

            var groups = [];
            cols.forEach(function (it) {
                var a = model.nodeById[it.n1], b = model.nodeById[it.n2];
                if (!a || !b) return;
                if (Math.abs(a.x - b.x) > tol || Math.abs(a.z - b.z) > tol) return;
                var xm = Geometry.round((a.x + b.x) * 0.5, dec);
                var zm = Geometry.round((a.z + b.z) * 0.5, dec);
                var yMin = Math.min(a.y, b.y), yMax = Math.max(a.y, b.y);
                var nMinId = (a.y <= b.y) ? a.id : b.id;
                var nMaxId = (a.y <= b.y) ? b.id : a.id;
                var grp = groups.find(function (g) { return Math.abs(g.x - xm) <= tol && Math.abs(g.z - zm) <= tol; });
                var seg = { item: it, a: a, b: b, yMin: yMin, yMax: yMax, nMinId: nMinId, nMaxId: nMaxId };
                if (grp) grp.segs.push(seg);
                else groups.push({ x: xm, z: zm, segs: [seg] });
            });

            var chains = [];
            var skippedNodes = [];
            groups.forEach(function (g) {
                g.segs.sort(function (p, q) { return p.yMin - q.yMin; });
                var cur = [g.segs[0]];
                for (var i = 1; i < g.segs.length; i++) {
                    var prev = cur[cur.length - 1], seg = g.segs[i];
                    var touching = Math.abs(seg.yMin - prev.yMax) <= tol;
                    var isBlocked = touching && (blockedNodes[prev.nMaxId] || blockedNodes[seg.nMinId]);
                    if (isBlocked) {
                        if (skippedNodes.indexOf(prev.nMaxId) === -1) skippedNodes.push(prev.nMaxId);
                        if (cur.length >= 2) chains.push({ x: g.x, z: g.z, segs: cur });
                        cur = [seg];
                    } else if (touching) {
                        cur.push(seg);
                    } else {
                        if (cur.length >= 2) chains.push({ x: g.x, z: g.z, segs: cur });
                        cur = [seg];
                    }
                }
                if (cur.length >= 2) chains.push({ x: g.x, z: g.z, segs: cur });
            });

            if (chains.length === 0) {
                showToast(skippedNodes.length > 0
                    ? ('Cannot merge columns across node(s) ' + skippedNodes.map(function (id) { return 'N' + id; }).join(', ') + ' — a beam or slab connects there.')
                    : 'No collinear touching vertical column segments found in selection.', 'warning');
                return;
            }

            if (!Array.isArray(state.project.options.excludedMemberItems)) state.project.options.excludedMemberItems = [];
            if (!Array.isArray(state.project.options.mergedColumnItems)) state.project.options.mergedColumnItems = [];
            push3DUndoSnapshot('Merge ' + chains.length + ' column chain(s)');

            var mergedCount = 0;
            chains.forEach(function (ch) {
                var first = ch.segs[0], last = ch.segs[ch.segs.length - 1];
                var refMem = (model.members || []).find(function (m) { return m.geomKey === first.item.geomKey; }) || first.item;
                var minSegId = Infinity;
                var segKeySet = Object.create(null);
                ch.segs.forEach(function (s) {
                    var sid = Number(s.item && s.item.id);
                    if (isFinite(sid) && sid > 0 && sid < minSegId) minSegId = sid;
                    segKeySet[s.item.geomKey] = true;
                    if (!state.project.options.excludedMemberItems.some(function (ex) { return ex && ex.key === s.item.geomKey; })) {
                        state.project.options.excludedMemberItems.push({
                            key: s.item.geomKey,
                            reason: 'merged',
                            label: 'column ' + (s.item.gridInfo || '') + ' (merged)'
                        });
                    }
                });
                state.project.options.mergedColumnItems = state.project.options.mergedColumnItems.filter(function (mc) {
                    if (!mc || !mc.n1M || !mc.n2M) return true;
                    var mk = MemberGenerator.memberGeomKey(
                        { x: mc.n1M.x / toM, y: mc.n1M.y / toM, z: mc.n1M.z / toM },
                        { x: mc.n2M.x / toM, y: mc.n2M.y / toM, z: mc.n2M.z / toM },
                        state.project.lengthUnit
                    );
                    return !segKeySet[mk];
                });
                var n1M = { x: Geometry.round(ch.x * toM, 4), y: Geometry.round(first.yMin * toM, 4), z: Geometry.round(ch.z * toM, 4) };
                var n2M = { x: Geometry.round(ch.x * toM, 4), y: Geometry.round(last.yMax * toM, 4), z: Geometry.round(ch.z * toM, 4) };
                var mergedKey = MemberGenerator.memberGeomKey(
                    { x: n1M.x / toM, y: n1M.y / toM, z: n1M.z / toM },
                    { x: n2M.x / toM, y: n2M.y / toM, z: n2M.z / toM },
                    state.project.lengthUnit
                );
                state.project.options.excludedMemberItems = state.project.options.excludedMemberItems.filter(function (ex) {
                    return !ex || ex.key !== mergedKey;
                });
                state.project.options.mergedColumnItems.push({
                    id: InputManager.uid('mrgc'),
                    preferredId: isFinite(minSegId) ? minSegId : null,
                    levelId: refMem.levelId || '',
                    levelName: 'Merged Col (' + n1M.y.toFixed(2) + ' → ' + n2M.y.toFixed(2) + ' m)',
                    gridInfo: refMem.gridInfo || 'Merged Column',
                    shape: refMem.shape || 'rectangular',
                    diaMm: Number(refMem.diaMm) || 0,
                    dimXMm: Number(refMem.dimXMm) || 0,
                    dimZMm: Number(refMem.dimZMm) || 0,
                    beta: Number(refMem.beta) || 0,
                    n1M: n1M,
                    n2M: n2M
                });
                mergedCount++;
            });

            ensureModelGenerated();
            renderOverviewStats();
            renderRemovedMembersList();
            renderEntityInspector(null);
            if (ThreePreview.initialized) { ThreePreview.clearSelection(); ThreePreview.updateModel(state.project, state.lastResult, true); }
            showToast('Merged ' + mergedCount + ' continuous column(s) and cleaned orphan split node(s).' + (skippedNodes.length > 0 ? ' (Skipped ' + skippedNodes.length + ' beam/slab joint(s).)' : '') + ' (Ctrl+Z to undo)', 'success');
        }

        // Feature #4: Shift multi-selected Columns & Beams along X, Y, Z (and move/stretch connected slab plates!)
        function shiftSelectedEntities() {
            var model = state.lastResult && state.lastResult.model;
            if (!model) return;
            var sel = ThreePreview.initialized ? ThreePreview.getSelectedMembers() : [];
            if (sel.length === 0) {
                showToast('Select one or more columns or beams in 3D first.', 'warning');
                return;
            }
            var dxU = Number($('input-ent-dx') ? $('input-ent-dx').value : 0) || 0;
            var dyU = Number($('input-ent-dy') ? $('input-ent-dy').value : 0) || 0;
            var dzU = Number($('input-ent-dz') ? $('input-ent-dz').value : 0) || 0;
            if (Math.abs(dxU) < 1e-6 && Math.abs(dyU) < 1e-6 && Math.abs(dzU) < 1e-6) {
                showToast('Enter at least one non-zero shift value (ΔX, ΔY, or ΔZ).', 'warning');
                return;
            }
            var isMM = (state.project.lengthUnit === 'MILLIMETER');
            var toM = isMM ? 0.001 : 1.0;
            var dxM = dxU * toM, dyM = dyU * toM, dzM = dzU * toM;

            if (!Array.isArray(state.project.options.excludedMemberItems)) state.project.options.excludedMemberItems = [];
            if (!Array.isArray(state.project.options.customNodeBeams)) state.project.options.customNodeBeams = [];
            if (!Array.isArray(state.project.options.excludedPlateItems)) state.project.options.excludedPlateItems = [];
            if (!Array.isArray(state.project.options.customPlates)) state.project.options.customPlates = [];
            push3DUndoSnapshot('Shift ' + sel.length + ' member(s) by (' + dxU + ', ' + dyU + ', ' + dzU + ')');

            function geomKeyForMeters(p1m, p2m) {
                return MemberGenerator.memberGeomKey(
                    { x: p1m.x / toM, y: p1m.y / toM, z: p1m.z / toM },
                    { x: p2m.x / toM, y: p2m.y / toM, z: p2m.z / toM },
                    state.project.lengthUnit
                );
            }
            function unexcludeMemberKey(key) {
                state.project.options.excludedMemberItems = state.project.options.excludedMemberItems.filter(function (ex) {
                    return !ex || ex.key !== key;
                });
            }
            function unexcludePlateKey(key) {
                state.project.options.excludedPlateItems = state.project.options.excludedPlateItems.filter(function (ex) {
                    return !ex || ex.key !== key;
                });
            }

            var moved = 0;
            var movedBeamsM = []; // [{ a, b, dxM, dyM, dzM, dir, y, fixed }]
            var cBeams = state.project.options.customNodeBeams;

            sel.forEach(function (it) {
                var mem = (model.members || []).find(function (m) { return m.geomKey === it.geomKey; });
                if (!mem) return;
                var a = model.nodeById[mem.n1], b = model.nodeById[mem.n2];
                if (!a || !b) return;
                var aM = { x: a.x * toM, y: a.y * toM, z: a.z * toM };
                var bM = { x: b.x * toM, y: b.y * toM, z: b.z * toM };
                var newA = { x: Geometry.round(aM.x + dxM, 4), y: Geometry.round(aM.y + dyM, 4), z: Geometry.round(aM.z + dzM, 4) };
                var newB = { x: Geometry.round(bM.x + dxM, 4), y: Geometry.round(bM.y + dyM, 4), z: Geometry.round(bM.z + dzM, 4) };
                var newKey = geomKeyForMeters(newA, newB);

                // Record full beam segment so only plates sharing an EDGE (both corners on this beam/line) move with it
                if (mem.kind !== 'column') {
                    var bDir = '';
                    if (Math.abs(aM.y - bM.y) <= 0.015) {
                        if (Math.abs(aM.z - bM.z) <= 0.015 && Math.abs(aM.x - bM.x) > 0.015) bDir = 'X';
                        else if (Math.abs(aM.x - bM.x) <= 0.015 && Math.abs(aM.z - bM.z) > 0.015) bDir = 'Z';
                    }
                    movedBeamsM.push({
                        a: aM, b: bM, dxM: dxM, dyM: dyM, dzM: dzM,
                        dir: bDir,
                        y: (aM.y + bM.y) * 0.5,
                        fixed: bDir === 'X' ? (aM.z + bM.z) * 0.5 : (bDir === 'Z' ? (aM.x + bM.x) * 0.5 : 0),
                        lo: bDir === 'X' ? Math.min(aM.x, bM.x) : (bDir === 'Z' ? Math.min(aM.z, bM.z) : 0),
                        hi: bDir === 'X' ? Math.max(aM.x, bM.x) : (bDir === 'Z' ? Math.max(aM.z, bM.z) : 0)
                    });
                }

                // Un-exclude destination key so moving back onto a previously vacated location works!
                unexcludeMemberKey(newKey);

                // If this member already comes from customNodeBeams, update it in place!
                var existingCustom = null;
                for (var ci = 0; ci < cBeams.length; ci++) {
                    var cb = cBeams[ci];
                    if (!cb || !cb.n1M || !cb.n2M) continue;
                    if (geomKeyForMeters(cb.n1M, cb.n2M) === mem.geomKey) {
                        existingCustom = cb;
                        break;
                    }
                }
                if (existingCustom) {
                    existingCustom.n1M = newA;
                    existingCustom.n2M = newB;
                    if (mem.kind === 'column' && mem.shape === 'circular') {
                        existingCustom.shape = 'circular';
                        existingCustom.diaMm = mem.diaMm || mem.dimXMm;
                    }
                } else {
                    if (!state.project.options.excludedMemberItems.some(function (ex) { return ex && ex.key === mem.geomKey; })) {
                        state.project.options.excludedMemberItems.push({
                            key: mem.geomKey,
                            label: (mem.kind || 'member') + ' ' + (mem.gridInfo || '') + ' (shifted)'
                        });
                    }
                    cBeams.push({
                        id: InputManager.uid('shf'),
                        label: (mem.gridInfo || (mem.kind === 'column' ? 'Col' : 'Beam')) + ' (Shifted)',
                        kind: mem.kind || 'main_beam',
                        levelId: mem.levelId || 'custom_2node',
                        levelName: mem.levelName || '',
                        shape: (mem.kind === 'column' && mem.shape === 'circular') ? 'circular' : 'rectangular',
                        diaMm: (mem.kind === 'column' && mem.shape === 'circular') ? Number(mem.diaMm || mem.dimXMm || 0) : 0,
                        widthMm: Number(mem.widthMm) || 0,
                        depthMm: Number(mem.depthMm) || 0,
                        dimXMm: Number(mem.dimXMm) || 0,
                        dimZMm: Number(mem.dimZMm) || 0,
                        beta: Number(mem.beta) || 0,
                        n1M: newA,
                        n2M: newB
                    });
                }
                moved++;
            });

            // Move / stretch ONLY slab plates that share a full EDGE (2+ corners) with moved beam(s).
            // Never drag a single shared corner vertex of an adjacent bay plate (prevents trapezoid distortion!).
            var platesMoved = 0;
            if (movedBeamsM.length > 0 && Array.isArray(model.plates) && model.plates.length > 0) {
                var endTolM = 0.015;
                var cPlates = state.project.options.customPlates;

                // Does a plate edge (p1->p2) lie along moved beam(s) (single segment or contiguous collinear segments)?
                function findMatchingEdgeShift(p1, p2) {
                    var isEdgeX = Math.abs(p1.y - p2.y) <= endTolM && Math.abs(p1.z - p2.z) <= endTolM && Math.abs(p1.x - p2.x) > endTolM;
                    var isEdgeZ = Math.abs(p1.y - p2.y) <= endTolM && Math.abs(p1.x - p2.x) <= endTolM && Math.abs(p1.z - p2.z) > endTolM;
                    if (!isEdgeX && !isEdgeZ) {
                        // General 3D fallback: both corners must lie on the same moved beam segment
                        for (var gi = 0; gi < movedBeamsM.length; gi++) {
                            var gb = movedBeamsM[gi];
                            var dxB = gb.b.x - gb.a.x, dyB = gb.b.y - gb.a.y, dzB = gb.b.z - gb.a.z;
                            var lenSq = dxB * dxB + dyB * dyB + dzB * dzB;
                            if (lenSq <= endTolM * endTolM) continue;
                            function onSeg(pt) {
                                var t = ((pt.x - gb.a.x) * dxB + (pt.y - gb.a.y) * dyB + (pt.z - gb.a.z) * dzB) / lenSq;
                                if (t < -0.005 || t > 1.005) return false;
                                t = Math.max(0, Math.min(1, t));
                                var px = gb.a.x + dxB * t, py = gb.a.y + dyB * t, pz = gb.a.z + dzB * t;
                                return Math.hypot(pt.x - px, pt.y - py, pt.z - pz) <= endTolM;
                            }
                            if (onSeg(p1) && onSeg(p2)) return { dx: gb.dxM, dy: gb.dyM, dz: gb.dzM };
                        }
                        return null;
                    }
                    var eDir = isEdgeX ? 'X' : 'Z';
                    var eY = (p1.y + p2.y) * 0.5;
                    var eFixed = isEdgeX ? (p1.z + p2.z) * 0.5 : (p1.x + p2.x) * 0.5;
                    var eLo = isEdgeX ? Math.min(p1.x, p2.x) : Math.min(p1.z, p2.z);
                    var eHi = isEdgeX ? Math.max(p1.x, p2.x) : Math.max(p1.z, p2.z);
                    // Collect collinear moved segments lying on this exact edge line and overlapping [eLo, eHi]
                    var segs = [];
                    for (var mi = 0; mi < movedBeamsM.length; mi++) {
                        var mb = movedBeamsM[mi];
                        if (mb.dir !== eDir) continue;
                        if (Math.abs(mb.y - eY) > endTolM || Math.abs(mb.fixed - eFixed) > endTolM) continue;
                        if (mb.hi <= eLo + endTolM || mb.lo >= eHi - endTolM) continue;
                        segs.push(mb);
                    }
                    if (segs.length === 0) return null;
                    // Verify union of collinear moved segments fully covers the plate edge [eLo, eHi]
                    segs.sort(function (u, v) { return u.lo - v.lo; });
                    var covered = eLo;
                    for (var si = 0; si < segs.length; si++) {
                        if (segs[si].lo <= covered + endTolM) {
                            if (segs[si].hi > covered) covered = segs[si].hi;
                        }
                    }
                    if (covered < eHi - endTolM) return null;
                    // Shift only perpendicular to the edge (plus vertical) so axial beam slides never skew a slab into a parallelogram!
                    return {
                        dx: isEdgeX ? 0 : segs[0].dxM,
                        dy: segs[0].dyM,
                        dz: isEdgeZ ? 0 : segs[0].dzM
                    };
                }

                model.plates.forEach(function (pl) {
                    if (!pl || !Array.isArray(pl.nodes) || pl.nodes.length !== 4) return;
                    var pts = pl.nodes.map(function (nid) { return model.nodeById[nid]; });
                    if (pts.some(function (p) { return !p; })) return;
                    var ptsM = pts.map(function (pt) { return { x: pt.x * toM, y: pt.y * toM, z: pt.z * toM }; });

                    // Accumulate edge-based displacements per corner so adjacent bay corners touching only 1 endpoint never move
                    var cornerDx = [0, 0, 0, 0], cornerDy = [0, 0, 0, 0], cornerDz = [0, 0, 0, 0];
                    var cornerMoved = [false, false, false, false];
                    var touched = false;
                    var edgePairs = [[0, 1], [1, 2], [2, 3], [3, 0]];
                    for (var ei = 0; ei < edgePairs.length; ei++) {
                        var i1 = edgePairs[ei][0], i2 = edgePairs[ei][1];
                        var sh = findMatchingEdgeShift(ptsM[i1], ptsM[i2]);
                        if (!sh) continue;
                        if (Math.abs(sh.dx) < 1e-6 && Math.abs(sh.dy) < 1e-6 && Math.abs(sh.dz) < 1e-6) continue;
                        touched = true;
                        [i1, i2].forEach(function (ci) {
                            if (!cornerMoved[ci]) {
                                cornerDx[ci] = sh.dx; cornerDy[ci] = sh.dy; cornerDz[ci] = sh.dz;
                                cornerMoved[ci] = true;
                            } else {
                                if (Math.abs(sh.dx) > Math.abs(cornerDx[ci])) cornerDx[ci] = sh.dx;
                                if (Math.abs(sh.dy) > Math.abs(cornerDy[ci])) cornerDy[ci] = sh.dy;
                                if (Math.abs(sh.dz) > Math.abs(cornerDz[ci])) cornerDz[ci] = sh.dz;
                            }
                        });
                    }
                    if (!touched) return;
                    var shiftedPtsM = ptsM.map(function (pm, idx) {
                        return {
                            x: Geometry.round(pm.x + cornerDx[idx], 4),
                            y: Geometry.round(pm.y + cornerDy[idx], 4),
                            z: Geometry.round(pm.z + cornerDz[idx], 4)
                        };
                    });
                    // Guard against collapsed/degenerate quad
                    var d01 = Math.hypot(shiftedPtsM[1].x - shiftedPtsM[0].x, shiftedPtsM[1].z - shiftedPtsM[0].z, shiftedPtsM[1].y - shiftedPtsM[0].y);
                    var d12 = Math.hypot(shiftedPtsM[2].x - shiftedPtsM[1].x, shiftedPtsM[2].z - shiftedPtsM[1].z, shiftedPtsM[2].y - shiftedPtsM[1].y);
                    if (d01 < 0.05 || d12 < 0.05) return;

                    var newPlPtsU = shiftedPtsM.map(function (sp) { return { x: sp.x / toM, y: sp.y / toM, z: sp.z / toM }; });
                    var newPlKey = (typeof PlateGenerator !== 'undefined' && PlateGenerator.plateGeomKey)
                        ? PlateGenerator.plateGeomKey(newPlPtsU[0], newPlPtsU[1], newPlPtsU[2], newPlPtsU[3], state.project.lengthUnit)
                        : '';
                    if (newPlKey) unexcludePlateKey(newPlKey);

                    var existCP = pl.customSlabId ? cPlates.find(function (cp) { return cp && cp.id === pl.customSlabId; }) : null;
                    if (existCP && Array.isArray(existCP.nodesM) && existCP.nodesM.length === 4) {
                        existCP.nodesM = shiftedPtsM;
                    } else {
                        if (pl.geomKey && !state.project.options.excludedPlateItems.some(function (ex) { return ex && ex.key === pl.geomKey; })) {
                            state.project.options.excludedPlateItems.push({
                                key: pl.geomKey,
                                label: 'Plate #' + pl.id + ' (' + (pl.levelName || '') + ') (shifted)'
                            });
                        }
                        cPlates.push({
                            id: InputManager.uid('shfp'),
                            label: (pl.bayId || ('Plate ' + pl.id)) + ' (Shifted)',
                            nodesM: shiftedPtsM,
                            thicknessMm: Number(pl.thicknessMm) || 150,
                            meshMode: 'panel',
                            meshSizeM: null
                        });
                    }
                    platesMoved++;
                });
            }

            ensureModelGenerated();
            renderOverviewStats();
            renderRemovedMembersList();
            renderRemovedPlatesList();
            renderCustomBeamsList();
            renderCustomPlatesList();
            renderEntityInspector(null);
            if (ThreePreview.initialized) { ThreePreview.clearSelection(); ThreePreview.updateModel(state.project, state.lastResult, true); }
            var u = Geometry.unitShort(state.project.lengthUnit);
            showToast('Shifted ' + moved + ' member(s)' + (platesMoved > 0 ? (' and ' + platesMoved + ' connected slab plate(s)') : '') + ' by (ΔX=' + dxU + ', ΔY=' + dyU + ', ΔZ=' + dzU + ') ' + u + '. (Ctrl+Z to undo)', 'success');
        }

        // Feature #5: Copy & Paste selected columns, beams and slabs horizontally (X/Z) or to another level (Y)
        function openCopyPasteLevelModal() {
            var model = state.lastResult && state.lastResult.model;
            var grid = state.lastResult && state.lastResult.grid;
            if (!model || !grid) return;
            var allSel = ThreePreview.initialized ? ThreePreview.getSelectedItems() : [];
            var membersSel = allSel.filter(function (x) { return x && x.type === 'Member' && x.geomKey; });
            var colsSel = membersSel.filter(function (x) { return x.kind === 'column'; });
            var beamsSel = membersSel.filter(function (x) { return x.kind !== 'column'; });
            var plates = allSel.filter(function (x) { return x && x.type === 'Plate' && x.geomKey; });
            if (membersSel.length === 0 && plates.length === 0) {
                showToast('Select one or more columns, beams, and/or slab plates in 3D first.', 'warning');
                return;
            }
            var isMM = (state.project.lengthUnit === 'MILLIMETER');
            var toM = isMM ? 0.001 : 1.0;
            var dec = isMM ? 1 : 4;
            var u = Geometry.unitShort(state.project.lengthUnit);

            // Detect representative source elevation
            var srcElev = 0;
            if (membersSel.length > 0) {
                var m0 = (model.members || []).find(function (m) { return m.geomKey === membersSel[0].geomKey; });
                if (m0 && model.nodeById[m0.n1]) srcElev = model.nodeById[m0.n1].y;
            } else if (plates.length > 0) {
                var pl0 = (model.plates || []).find(function (p) { return p.geomKey === plates[0].geomKey; });
                if (pl0 && model.nodeById[pl0.nodes[0]]) srcElev = model.nodeById[pl0.nodes[0]].y;
            }

            var lvOpts = '<option value="">— Custom ΔY offset —</option>';
            (grid.activeLevels || []).forEach(function (lv) {
                if (lv.category === 'founding') return;
                var dyLv = Geometry.round(lv.elevation - srcElev, dec);
                lvOpts += '<option value="' + dyLv + '">' + escHtml(lv.name) + ' (Y = ' + lv.elevation + ' ' + u + ', ΔY = ' + (dyLv >= 0 ? '+' : '') + dyLv + ')</option>';
            });

            var pickedPair = [];
            if (ThreePreview.initialized) {
                var bn = ThreePreview.getBeamNodes ? ThreePreview.getBeamNodes() : [];
                if (bn.length >= 2) pickedPair = [bn[0].id, bn[1].id];
                else if (ThreePreview.measureNodes && ThreePreview.measureNodes.length >= 2) {
                    pickedPair = [ThreePreview.measureNodes[0].id, ThreePreview.measureNodes[1].id];
                }
            }

            var selSummary = [];
            if (colsSel.length > 0) selSummary.push('<strong>' + colsSel.length + ' column(s)</strong>');
            if (beamsSel.length > 0) selSummary.push('<strong>' + beamsSel.length + ' beam(s)</strong>');
            if (plates.length > 0) selSummary.push('<strong>' + plates.length + ' slab plate(s)</strong>');

            showModal(
                'Copy / Paste Members & Slabs (X, Y, Z)',
                '<p style="margin:0 0 10px;font-size:12px;">Selected: ' + selSummary.join(', ') + ' (reference Y = <code>' + Geometry.round(srcElev, dec) + ' ' + u + '</code>).</p>' +
                '<div class="field mb-2"><label>Copy Mode</label>' +
                    '<select id="cp-mode">' +
                        '<option value="distance">By Distance (ΔX, ΔY, ΔZ) / Target Level</option>' +
                        '<option value="nodes">By Base Node → Destination Node</option>' +
                    '</select>' +
                '</div>' +
                '<div id="cp-pane-dist" class="rz-group-box">' +
                    '<div class="field mb-2"><label>Quick Target Level (optional — auto-fills ΔY)</label><select id="cp-target-lv">' + lvOpts + '</select></div>' +
                    '<div class="rz-fields-row">' +
                        '<div class="field"><label>ΔX (' + u + ')</label><input type="number" step="any" id="cp-dx" value="0"></div>' +
                        '<div class="field"><label>ΔY (' + u + ')</label><input type="number" step="any" id="cp-dy" value="0"></div>' +
                        '<div class="field"><label>ΔZ (' + u + ')</label><input type="number" step="any" id="cp-dz" value="0"></div>' +
                    '</div>' +
                    '<div style="font-size:11px;color:#64748b;margin-top:5px;">Tip: Leave ΔY = 0 to copy horizontally along X and/or Z, or pick a target level above.</div>' +
                '</div>' +
                '<div id="cp-pane-nodes" class="rz-group-box" style="display:none;">' +
                    '<div class="rz-fields-row">' +
                        '<div class="field"><label>Base Node ID</label><input type="number" id="cp-base-node" value="' + (pickedPair[0] || '') + '" placeholder="e.g. 12"></div>' +
                        '<div class="field"><label>Destination Node ID</label><input type="number" id="cp-dest-node" value="' + (pickedPair[1] || '') + '" placeholder="e.g. 48"></div>' +
                    '</div>' +
                    '<div id="cp-node-delta-preview" style="font-size:11.5px;color:#0f766e;font-weight:600;margin-top:6px;">Enter Base &amp; Destination node IDs (or pre-pick with Pick 2 Nodes / Measure).</div>' +
                '</div>',
                [
                    { label: 'Cancel', cls: 'btn' },
                    {
                        label: 'Copy & Paste to 3D & STAAD',
                        cls: 'btn btn-primary',
                        onClick: function () {
                            var mode = $('cp-mode').value;
                            var dxU = 0, dyU = 0, dzU = 0;
                            if (mode === 'nodes') {
                                var bId = parseInt($('cp-base-node').value, 10);
                                var dId = parseInt($('cp-dest-node').value, 10);
                                var bnObj = model.nodeById[bId], dnObj = model.nodeById[dId];
                                if (!bnObj || !dnObj) {
                                    showToast('Enter valid existing Base and Destination Node IDs.', 'warning');
                                    return;
                                }
                                dxU = dnObj.x - bnObj.x;
                                dyU = dnObj.y - bnObj.y;
                                dzU = dnObj.z - bnObj.z;
                            } else {
                                dxU = Number($('cp-dx').value) || 0;
                                dyU = Number($('cp-dy').value) || 0;
                                dzU = Number($('cp-dz').value) || 0;
                            }
                            if (Math.abs(dxU) < 1e-6 && Math.abs(dyU) < 1e-6 && Math.abs(dzU) < 1e-6) {
                                showToast('Offset is zero — specify a non-zero distance (ΔX, ΔY, or ΔZ) or distinct nodes.', 'warning');
                                return;
                            }
                            var dxM = dxU * toM, dyM = dyU * toM, dzM = dzU * toM;
                            if (!Array.isArray(state.project.options.customNodeBeams)) state.project.options.customNodeBeams = [];
                            if (!Array.isArray(state.project.options.customPlates)) state.project.options.customPlates = [];
                            if (!Array.isArray(state.project.options.excludedMemberItems)) state.project.options.excludedMemberItems = [];
                            push3DUndoSnapshot('Copy/paste ' + membersSel.length + ' member(s), ' + plates.length + ' slab(s)');

                            var existingKeys = Object.create(null);
                            (model.members || []).forEach(function (em) { if (em && em.geomKey) existingKeys[em.geomKey] = true; });
                            var cMembers = 0, skippedDup = 0, cPlates = 0;
                            var isHorizCopy = (Math.abs(dyU) < 1e-5);
                            var colSplitMap = Object.create(null);
                            var allCols = (model.members || []).filter(function (m) { return m && m.kind === 'column'; });
                            function snapAndQueueColSplit(ptM) {
                                for (var ci = 0; ci < allCols.length; ci++) {
                                    var cm = allCols[ci];
                                    var ca = model.nodeById[cm.n1], cb = model.nodeById[cm.n2];
                                    if (!ca || !cb) continue;
                                    var botNd = (ca.y <= cb.y) ? ca : cb;
                                    var topNd = (ca.y <= cb.y) ? cb : ca;
                                    var cxM = botNd.x * toM, czM = botNd.z * toM;
                                    var botYM = botNd.y * toM, topYM = topNd.y * toM;
                                    if (Math.abs(cxM - ptM.x) <= 0.05 && Math.abs(czM - ptM.z) <= 0.05 &&
                                        ptM.y > botYM + 0.05 && ptM.y < topYM - 0.05) {
                                        ptM.x = Geometry.round(cxM, 4);
                                        ptM.z = Geometry.round(czM, 4);
                                        if (!colSplitMap[cm.geomKey]) {
                                            colSplitMap[cm.geomKey] = { col: cm, botNd: botNd, topNd: topNd, ys: [] };
                                        }
                                        colSplitMap[cm.geomKey].ys.push(ptM.y);
                                    }
                                }
                            }
                            membersSel.forEach(function (it) {
                                var mem = (model.members || []).find(function (m) { return m.geomKey === it.geomKey; });
                                if (!mem) return;
                                var a = model.nodeById[mem.n1], b = model.nodeById[mem.n2];
                                if (!a || !b) return;
                                var n1M = { x: Geometry.round(a.x * toM + dxM, 4), y: Geometry.round(a.y * toM + dyM, 4), z: Geometry.round(a.z * toM + dzM, 4) };
                                var n2M = { x: Geometry.round(b.x * toM + dxM, 4), y: Geometry.round(b.y * toM + dyM, 4), z: Geometry.round(b.z * toM + dzM, 4) };
                                if (mem.kind !== 'column') {
                                    snapAndQueueColSplit(n1M);
                                    snapAndQueueColSplit(n2M);
                                }
                                var destKey = MemberGenerator.memberGeomKey(
                                    { x: n1M.x / toM, y: n1M.y / toM, z: n1M.z / toM },
                                    { x: n2M.x / toM, y: n2M.y / toM, z: n2M.z / toM },
                                    state.project.lengthUnit
                                );
                                if (existingKeys[destKey]) { skippedDup++; return; }
                                state.project.options.excludedMemberItems = state.project.options.excludedMemberItems.filter(function (ex) { return !ex || ex.key !== destKey; });
                                existingKeys[destKey] = true;
                                state.project.options.customNodeBeams.push({
                                    id: InputManager.uid('cpb'),
                                    label: (mem.gridInfo || (mem.kind === 'column' ? 'Col' : 'Beam')) + ' (Copy)',
                                    kind: mem.kind || 'main_beam',
                                    levelId: isHorizCopy ? (mem.levelId || 'custom_2node') : 'custom_2node',
                                    levelName: isHorizCopy ? (mem.levelName || '') : ('Copied (' + Geometry.round((a.y + dyU + b.y + dyU) * 0.5, dec) + ')'),
                                    shape: (mem.kind === 'column' && mem.shape === 'circular') ? 'circular' : 'rectangular',
                                    diaMm: (mem.kind === 'column' && mem.shape === 'circular') ? Number(mem.diaMm || mem.dimXMm || 0) : 0,
                                    dimXMm: Number(mem.dimXMm) || 0,
                                    dimZMm: Number(mem.dimZMm) || 0,
                                    widthMm: Number(mem.widthMm) || 0,
                                    depthMm: Number(mem.depthMm) || 0,
                                    beta: Number(mem.beta) || 0,
                                    n1M: n1M,
                                    n2M: n2M
                                });
                                cMembers++;
                            });
                            var splitColCount = 0;
                            Object.keys(colSplitMap).forEach(function (gk) {
                                var cs = colSplitMap[gk];
                                if (splitColumnAtElevations(model, cs.col, cs.botNd, cs.topNd, cs.ys)) splitColCount++;
                            });
                            plates.forEach(function (it) {
                                var pl = (model.plates || []).find(function (p) { return p.geomKey === it.geomKey; });
                                if (!pl || !Array.isArray(pl.nodes) || pl.nodes.length !== 4) return;
                                var pts = pl.nodes.map(function (nid) { return model.nodeById[nid]; });
                                if (pts.some(function (pt) { return !pt; })) return;
                                state.project.options.customPlates.push({
                                    id: InputManager.uid('cpp'),
                                    label: (pl.bayId || 'Slab') + ' (Copy)',
                                    nodesM: pts.map(function (pt) {
                                        return {
                                            x: Geometry.round(pt.x * toM + dxM, 4),
                                            y: Geometry.round(pt.y * toM + dyM, 4),
                                            z: Geometry.round(pt.z * toM + dzM, 4)
                                        };
                                    }),
                                    thicknessMm: Number(pl.thicknessMm) || 150,
                                    meshMode: 'panel',
                                    meshSizeM: null
                                });
                                cPlates++;
                            });

                            ensureModelGenerated();
                            renderOverviewStats();
                            renderCustomBeamsList();
                            renderCustomPlatesList();
                            renderEntityInspector(null);
                            if (ThreePreview.initialized) { ThreePreview.clearSelection(); ThreePreview.updateModel(state.project, state.lastResult, true); }
                            var dupNote = skippedDup > 0 ? (' (' + skippedDup + ' duplicate target skipped)') : '';
                            var splitNote = splitColCount > 0 ? (' (split ' + splitColCount + ' col(s))') : '';
                            showToast('Copied ' + cMembers + ' member(s) and ' + cPlates + ' slab(s) by (ΔX=' + Geometry.round(dxU, dec) + ', ΔY=' + Geometry.round(dyU, dec) + ', ΔZ=' + Geometry.round(dzU, dec) + ') ' + u + splitNote + dupNote + '. (Ctrl+Z to undo)', cMembers + cPlates > 0 ? 'success' : 'warning');
                        }
                    }
                ]
            );

            function syncCpMode() {
                var isNodes = ($('cp-mode').value === 'nodes');
                $('cp-pane-dist').style.display = isNodes ? 'none' : '';
                $('cp-pane-nodes').style.display = isNodes ? '' : 'none';
                updateNodeDeltaPreview();
            }
            function updateNodeDeltaPreview() {
                var prev = $('cp-node-delta-preview');
                if (!prev) return;
                var bObj = model.nodeById[parseInt($('cp-base-node').value, 10)];
                var dObj = model.nodeById[parseInt($('cp-dest-node').value, 10)];
                if (!bObj || !dObj) {
                    prev.style.color = '#64748b';
                    prev.textContent = 'Enter valid Base & Destination node IDs (or pre-pick with Pick 2 Nodes / Measure).';
                    return;
                }
                prev.style.color = '#0f766e';
                prev.textContent = '→ ΔX = ' + Geometry.round(dObj.x - bObj.x, dec) + ' ' + u + ', ΔY = ' + Geometry.round(dObj.y - bObj.y, dec) + ' ' + u + ', ΔZ = ' + Geometry.round(dObj.z - bObj.z, dec) + ' ' + u;
            }
            $('cp-mode').onchange = syncCpMode;
            $('cp-target-lv').onchange = function () {
                if ($('cp-target-lv').value !== '') $('cp-dy').value = $('cp-target-lv').value;
            };
            $('cp-base-node').oninput = updateNodeDeltaPreview;
            $('cp-dest-node').oninput = updateNodeDeltaPreview;
            updateNodeDeltaPreview();
        }

        // Split selected beam(s) by inserting node(s) so secondary beams can be connected directly
        function openSplitBeamNodesModal() {
            var model = state.lastResult && state.lastResult.model;
            if (!model) return;
            var selBeams = ThreePreview.initialized
                ? ThreePreview.getSelectedMembers().filter(function (x) { return x && x.kind !== 'column' && x.geomKey; })
                : [];
            if (selBeams.length === 0) {
                showToast('Select one or more beams in 3D first.', 'warning');
                return;
            }
            var isMM = (state.project.lengthUnit === 'MILLIMETER');
            var toM = isMM ? 0.001 : 1.0;
            var dec = isMM ? 1 : 4;
            var u = Geometry.unitShort(state.project.lengthUnit);
            var m0 = (model.members || []).find(function (m) { return m.geomKey === selBeams[0].geomKey; });
            var sampleLenU = m0 ? Geometry.round(m0.length, dec) : (isMM ? 5000 : 5);
            var halfU = Geometry.round(sampleLenU * 0.5, dec);

            showModal(
                'Split / Create Node(s) in Selected Beam(s)',
                '<p style="margin:0 0 10px;font-size:12px;">Selected: <strong>' + selBeams.length + ' beam(s)</strong>' + (m0 ? (' · Example length: <code>' + sampleLenU + ' ' + u + '</code> (N' + m0.n1 + ' → N' + m0.n2 + ')') : '') + '.</p>' +
                '<div class="field mb-2"><label>Split Mode</label>' +
                    '<select id="spb-mode">' +
                        '<option value="divisions">N Equal Divisions (creates N−1 interior nodes)</option>' +
                        '<option value="from_start">At Distance from Start Node (N1)</option>' +
                        '<option value="from_end">At Distance from End Node (N2)</option>' +
                        '<option value="mid">Mid-Span (1 node at L/2)</option>' +
                    '</select>' +
                '</div>' +
                '<div class="rz-group-box">' +
                    '<div class="field" id="spb-div-wrap"><label>Number of Equal Segments (N)</label><input type="number" id="spb-divisions" min="2" max="20" value="2"></div>' +
                    '<div class="field" id="spb-dist-wrap" style="display:none;"><label>Distance (' + u + ')</label><input type="number" step="any" id="spb-distance" value="' + halfU + '"></div>' +
                    '<div style="font-size:11px;color:#64748b;margin-top:6px;">After splitting, enable <strong>Show Node Numbers</strong> and use <strong>Pick 2 Nodes (Beam)</strong> to connect a secondary beam directly to the new node(s).</div>' +
                '</div>',
                [
                    { label: 'Cancel', cls: 'btn' },
                    {
                        label: 'Create Node(s) & Split Beam(s)',
                        cls: 'btn btn-primary',
                        onClick: function () {
                            var mode = $('spb-mode').value;
                            var nDiv = Math.max(2, Math.min(20, parseInt($('spb-divisions').value, 10) || 2));
                            var distU = Number($('spb-distance').value);
                            if ((mode === 'from_start' || mode === 'from_end') && (!(distU > 0) || !isFinite(distU))) {
                                showToast('Enter a positive split distance (' + u + ').', 'warning');
                                return;
                            }
                            if (!Array.isArray(state.project.options.excludedMemberItems)) state.project.options.excludedMemberItems = [];
                            if (!Array.isArray(state.project.options.customNodeBeams)) state.project.options.customNodeBeams = [];
                            push3DUndoSnapshot('Split ' + selBeams.length + ' beam(s) to create node(s)');

                            var cBeams = state.project.options.customNodeBeams;
                            var splitCount = 0, addedNodes = 0, skippedShort = 0;
                            var minSegM = 0.05;
                            selBeams.forEach(function (it) {
                                var mem = (model.members || []).find(function (m) { return m.geomKey === it.geomKey; });
                                if (!mem) return;
                                var a = model.nodeById[mem.n1], b = model.nodeById[mem.n2];
                                if (!a || !b) return;
                                var aM = { x: a.x * toM, y: a.y * toM, z: a.z * toM };
                                var bM = { x: b.x * toM, y: b.y * toM, z: b.z * toM };
                                var lenM = Math.hypot(bM.x - aM.x, bM.y - aM.y, bM.z - aM.z);
                                if (lenM < minSegM * 2) { skippedShort++; return; }

                                var ts = [];
                                if (mode === 'mid') {
                                    ts = [0.5];
                                } else if (mode === 'divisions') {
                                    for (var k = 1; k < nDiv; k++) ts.push(k / nDiv);
                                } else if (mode === 'from_start') {
                                    var dM = distU * toM;
                                    if (dM <= minSegM || dM >= lenM - minSegM) { skippedShort++; return; }
                                    ts = [dM / lenM];
                                } else if (mode === 'from_end') {
                                    var dMe = distU * toM;
                                    if (dMe <= minSegM || dMe >= lenM - minSegM) { skippedShort++; return; }
                                    ts = [(lenM - dMe) / lenM];
                                }
                                if (ts.length === 0) return;

                                var ptsM = [aM];
                                ts.forEach(function (t) {
                                    ptsM.push({
                                        x: Geometry.round(aM.x + (bM.x - aM.x) * t, 4),
                                        y: Geometry.round(aM.y + (bM.y - aM.y) * t, 4),
                                        z: Geometry.round(aM.z + (bM.z - aM.z) * t, 4)
                                    });
                                });
                                ptsM.push(bM);

                                // Remove matching customNodeBeams & mergedBeamItems entries (prevents re-merging or duplicate beams!)
                                var mrgItems = Array.isArray(state.project.options.mergedBeamItems) ? state.project.options.mergedBeamItems : [];
                                var removedFromCustom = false;
                                var removedFromMerged = false;
                                for (var ci = cBeams.length - 1; ci >= 0; ci--) {
                                    var cb = cBeams[ci];
                                    if (!cb || !cb.n1M || !cb.n2M) continue;
                                    var ck = MemberGenerator.memberGeomKey(
                                        { x: cb.n1M.x / toM, y: cb.n1M.y / toM, z: cb.n1M.z / toM },
                                        { x: cb.n2M.x / toM, y: cb.n2M.y / toM, z: cb.n2M.z / toM },
                                        state.project.lengthUnit
                                    );
                                    if (ck === mem.geomKey) { cBeams.splice(ci, 1); removedFromCustom = true; }
                                }
                                for (var mi = mrgItems.length - 1; mi >= 0; mi--) {
                                    var mg = mrgItems[mi];
                                    if (!mg || !mg.n1M || !mg.n2M) continue;
                                    var mk = MemberGenerator.memberGeomKey(
                                        { x: mg.n1M.x / toM, y: mg.n1M.y / toM, z: mg.n1M.z / toM },
                                        { x: mg.n2M.x / toM, y: mg.n2M.y / toM, z: mg.n2M.z / toM },
                                        state.project.lengthUnit
                                    );
                                    if (mk === mem.geomKey || isSpanCoveringSegment(mg.n1M, mg.n2M, aM, bM)) {
                                        // Preserve any unsplit remainder of a wider merged beam on either side of mem
                                        var pLen = Math.hypot(mg.n2M.x - mg.n1M.x, mg.n2M.y - mg.n1M.y, mg.n2M.z - mg.n1M.z);
                                        var mLen = Math.hypot(bM.x - aM.x, bM.y - aM.y, bM.z - aM.z);
                                        if (pLen > mLen + 0.05) {
                                            var ddx = mg.n2M.x - mg.n1M.x, ddy = mg.n2M.y - mg.n1M.y, ddz = mg.n2M.z - mg.n1M.z;
                                            var pl2 = ddx * ddx + ddy * ddy + ddz * ddz;
                                            var ta = ((aM.x - mg.n1M.x) * ddx + (aM.y - mg.n1M.y) * ddy + (aM.z - mg.n1M.z) * ddz) / pl2;
                                            var tb = ((bM.x - mg.n1M.x) * ddx + (bM.y - mg.n1M.y) * ddy + (bM.z - mg.n1M.z) * ddz) / pl2;
                                            var tLo = Math.min(ta, tb), tHi = Math.max(ta, tb);
                                            var pLo = (ta <= tb) ? aM : bM, pHi = (ta <= tb) ? bM : aM;
                                            if (tLo > 0.01) {
                                                cBeams.push({
                                                    id: InputManager.uid('spb'), label: (mg.gridInfo || 'Beam') + ' [L]',
                                                    kind: mg.kind || 'main_beam', levelId: mg.levelId || 'custom_2node', levelName: mg.levelName || '',
                                                    widthMm: Number(mg.widthMm) || 0, depthMm: Number(mg.depthMm) || 0, beta: Number(mg.beta) || 0,
                                                    n1M: { x: mg.n1M.x, y: mg.n1M.y, z: mg.n1M.z }, n2M: pLo
                                                });
                                            }
                                            if (tHi < 0.99) {
                                                cBeams.push({
                                                    id: InputManager.uid('spb'), label: (mg.gridInfo || 'Beam') + ' [R]',
                                                    kind: mg.kind || 'main_beam', levelId: mg.levelId || 'custom_2node', levelName: mg.levelName || '',
                                                    widthMm: Number(mg.widthMm) || 0, depthMm: Number(mg.depthMm) || 0, beta: Number(mg.beta) || 0,
                                                    n1M: pHi, n2M: { x: mg.n2M.x, y: mg.n2M.y, z: mg.n2M.z }
                                                });
                                            }
                                        }
                                        mrgItems.splice(mi, 1);
                                        removedFromMerged = true;
                                    }
                                }
                                if (!removedFromCustom && !removedFromMerged && !state.project.options.excludedMemberItems.some(function (ex) { return ex && ex.key === mem.geomKey; })) {
                                    state.project.options.excludedMemberItems.push({
                                        key: mem.geomKey,
                                        label: (mem.kind || 'beam') + ' ' + (mem.gridInfo || '') + ' (split)'
                                    });
                                }

                                for (var si = 0; si < ptsM.length - 1; si++) {
                                    var sKey = MemberGenerator.memberGeomKey(
                                        { x: ptsM[si].x / toM, y: ptsM[si].y / toM, z: ptsM[si].z / toM },
                                        { x: ptsM[si + 1].x / toM, y: ptsM[si + 1].y / toM, z: ptsM[si + 1].z / toM },
                                        state.project.lengthUnit
                                    );
                                    state.project.options.excludedMemberItems = state.project.options.excludedMemberItems.filter(function (ex) { return !ex || ex.key !== sKey; });
                                    cBeams.push({
                                        id: InputManager.uid('spb'),
                                        label: (mem.gridInfo || 'Beam') + ' [S' + (si + 1) + ']',
                                        kind: mem.kind || 'main_beam',
                                        levelId: mem.levelId || 'custom_2node',
                                        levelName: mem.levelName || '',
                                        widthMm: Number(mem.widthMm) || 0,
                                        depthMm: Number(mem.depthMm) || 0,
                                        beta: Number(mem.beta) || 0,
                                        n1M: { x: Geometry.round(ptsM[si].x, 4), y: Geometry.round(ptsM[si].y, 4), z: Geometry.round(ptsM[si].z, 4) },
                                        n2M: { x: Geometry.round(ptsM[si + 1].x, 4), y: Geometry.round(ptsM[si + 1].y, 4), z: Geometry.round(ptsM[si + 1].z, 4) }
                                    });
                                }
                                splitCount++;
                                addedNodes += ts.length;
                            });

                            if (splitCount === 0) {
                                showToast('No beams could be split — check that distance is strictly inside each beam span.', 'warning');
                                return;
                            }
                            ensureModelGenerated();
                            renderOverviewStats();
                            renderRemovedMembersList();
                            renderCustomBeamsList();
                            renderEntityInspector(null);
                            if (ThreePreview.initialized) { ThreePreview.clearSelection(); ThreePreview.updateModel(state.project, state.lastResult, true); }
                            showToast('Split ' + splitCount + ' beam(s) and created ' + addedNodes + ' new node(s)' + (skippedShort > 0 ? (' (' + skippedShort + ' skipped)') : '') + '. (Ctrl+Z to undo)', 'success');
                        }
                    }
                ]
            );

            function syncSpbMode() {
                var m = $('spb-mode').value;
                $('spb-div-wrap').style.display = (m === 'divisions') ? '' : 'none';
                $('spb-dist-wrap').style.display = (m === 'from_start' || m === 'from_end') ? '' : 'none';
            }
            $('spb-mode').onchange = syncSpbMode;
            syncSpbMode();
        }

        // Offset selected horizontal beam(s) flush to Inner or Outer face of their columns (STAAD MEMBER OFFSET + 3D + DXF)
        function openOffsetBeamsToColFaceModal(beamItems) {
            var model = state.lastResult && state.lastResult.model;
            if (!model) return;
            var selBeams = (beamItems || []).filter(function (x) { return x && x.type === 'Member' && x.kind !== 'column' && x.geomKey; });
            if (selBeams.length === 0) {
                showToast('Select one or more beams in 3D first.', 'warning');
                return;
            }
            var toM = (state.project.lengthUnit === 'MILLIMETER') ? 0.001 : 1.0;

            // Compute building plan centroid from all columns (used to classify Inner vs Outer face)
            var minCX = Infinity, maxCX = -Infinity, minCZ = Infinity, maxCZ = -Infinity;
            (model.members || []).forEach(function (m) {
                if (!m || m.kind !== 'column') return;
                var a = model.nodeById[m.n1], b = model.nodeById[m.n2];
                if (!a || !b) return;
                var xm = (a.x + b.x) * 0.5 * toM, zm = (a.z + b.z) * 0.5 * toM;
                if (xm < minCX) minCX = xm; if (xm > maxCX) maxCX = xm;
                if (zm < minCZ) minCZ = zm; if (zm > maxCZ) maxCZ = zm;
            });
            var bldgCx = isFinite(minCX) ? (minCX + maxCX) * 0.5 : 0;
            var bldgCz = isFinite(minCZ) ? (minCZ + maxCZ) * 0.5 : 0;

            // Find attached column at a given node ID (prefer column below, else above)
            function colAtNode(nid) {
                var nd = model.nodeById[nid];
                if (!nd) return null;
                var below = null, above = null;
                (model.members || []).forEach(function (m) {
                    if (!m || m.kind !== 'column') return;
                    if (m.n1 !== nid && m.n2 !== nid) return;
                    var other = model.nodeById[m.n1 === nid ? m.n2 : m.n1];
                    if (other && other.y < nd.y - 1e-4) below = m;
                    else if (!above) above = m;
                });
                return below || above;
            }

            // Half-width of column along unit transverse direction (tx, tz) in meters (handles rectangular, circular & BETA)
            function colHalfWidthM(col, tx, tz) {
                if (!col) return 0;
                if (col.shape === 'circular') return Math.max(0, (Number(col.diaMm || col.dimXMm || 0)) / 2000);
                var dx = (Number(col.dimXMm) || 0) / 2000;
                var dz = (Number(col.dimZMm) || 0) / 2000;
                if (dx <= 0 || dz <= 0) return 0;
                var rad = ((Number(col.beta) || 0) * Math.PI) / 180;
                var c = Math.cos(rad), s = Math.sin(rad);
                var lx = tx * c - tz * s;
                var lz = tx * s + tz * c;
                var rx = Math.abs(lx) > 1e-6 ? dx / Math.abs(lx) : Infinity;
                var rz = Math.abs(lz) > 1e-6 ? dz / Math.abs(lz) : Infinity;
                return Math.min(rx, rz);
            }

            function computeRows() {
                var mode = $('boff-mode') ? $('boff-mode').value : 'outer';
                var customMm = Number($('boff-custom-mm') ? $('boff-custom-mm').value : 0);
                return selBeams.map(function (it) {
                    var mem = (model.members || []).find(function (m) { return m.geomKey === it.geomKey; });
                    if (!mem) return null;
                    var a = model.nodeById[mem.n1], b = model.nodeById[mem.n2];
                    if (!a || !b) return null;
                    var dir = (Math.abs(a.z - b.z) * toM < 0.005) ? 'X' : ((Math.abs(a.x - b.x) * toM < 0.005) ? 'Z' : '');
                    if (!dir) return { mem: mem, skip: 'Inclined beam' };
                    var tx = (dir === 'Z') ? 1 : 0;
                    var tz = (dir === 'X') ? 1 : 0;
                    var wHalfM = Math.max(0, (Number(mem.widthMm) || 0) / 2000);
                    var c1 = colAtNode(mem.n1);
                    var c2 = colAtNode(mem.n2);
                    var h1 = colHalfWidthM(c1, tx, tz);
                    var h2 = colHalfWidthM(c2, tx, tz);
                    if (!c1 && c2) h1 = h2;
                    if (!c2 && c1) h2 = h1;

                    var sign = 0;
                    var midX = ((a.x + b.x) * 0.5) * toM;
                    var midZ = ((a.z + b.z) * 0.5) * toM;
                    if (mode === 'outer') {
                        sign = (dir === 'X') ? (midZ >= bldgCz ? 1 : -1) : (midX >= bldgCx ? 1 : -1);
                    } else if (mode === 'inner') {
                        sign = (dir === 'X') ? (midZ >= bldgCz ? -1 : 1) : (midX >= bldgCx ? -1 : 1);
                    } else if (mode === 'pos') {
                        sign = 1;
                    } else if (mode === 'neg') {
                        sign = -1;
                    }

                    var m1 = 0, m2 = 0;
                    if (mode === 'reset') {
                        m1 = 0; m2 = 0;
                    } else if (mode === 'custom') {
                        m1 = (isFinite(customMm) ? customMm : 0) / 1000;
                        m2 = m1;
                    } else {
                        m1 = sign * Math.max(0, h1 - wHalfM);
                        m2 = sign * Math.max(0, h2 - wHalfM);
                    }

                    var n1Ck = Geometry.coordKey(a.x * toM, a.y * toM, a.z * toM, 4);
                    return {
                        mem: mem,
                        dir: dir,
                        c1: c1,
                        c2: c2,
                        h1Mm: Math.round(h1 * 1000),
                        h2Mm: Math.round(h2 * 1000),
                        n1Key: n1Ck,
                        startM: { x: Geometry.round(tx * m1, 4), y: 0, z: Geometry.round(tz * m1, 4) },
                        endM: { x: Geometry.round(tx * m2, 4), y: 0, z: Geometry.round(tz * m2, 4) },
                        mode: mode,
                        axisLbl: dir === 'X' ? 'Z' : 'X',
                        v1Mm: Math.round(m1 * 1000),
                        v2Mm: Math.round(m2 * 1000)
                    };
                }).filter(Boolean);
            }

            var bodyHtml =
                '<div style="display:flex;flex-direction:column;gap:10px;font-size:12px;">' +
                    '<div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;padding:8px 10px;color:#334155;line-height:1.45;">' +
                        'Flushes <strong>' + selBeams.length + ' selected beam(s)</strong> to the inner or outer face of their attached columns (accounts for column shape, dimensions &amp; BETA angle). Writes exact STAAD.Pro <code>MEMBER OFFSET ... START/END GLOBAL</code> commands and updates both the <strong>3D Preview</strong> and <strong>AutoCAD DXF</strong>.' +
                    '</div>' +
                    '<div style="display:grid;grid-template-columns:1.4fr 1fr;gap:8px;">' +
                        '<div class="field"><label>Offset Alignment</label>' +
                            '<select id="boff-mode" style="width:100%;font-size:12px;">' +
                                '<option value="outer" selected>Outer Face of Column (Auto — away from center)</option>' +
                                '<option value="inner">Inner Face of Column (Auto — toward center)</option>' +
                                '<option value="pos">Flush +Z (X-beams) / +X (Z-beams)</option>' +
                                '<option value="neg">Flush -Z (X-beams) / -X (Z-beams)</option>' +
                                '<option value="custom">Custom Lateral Offset (mm)</option>' +
                                '<option value="reset">Reset to Centerline (0 mm)</option>' +
                            '</select></div>' +
                        '<div class="field" id="boff-custom-wrap" style="display:none;"><label>Lateral Offset (mm, ±)</label>' +
                            '<input type="number" id="boff-custom-mm" step="10" value="150" style="width:100%;font-size:12px;"></div>' +
                    '</div>' +
                    '<div id="boff-preview" style="max-height:210px;overflow:auto;border:1px solid #bfdbfe;background:#eff6ff;border-radius:6px;padding:6px 8px;font-size:11.5px;color:#1e3a8a;"></div>' +
                '</div>';

            function refreshPreview() {
                var mode = $('boff-mode') ? $('boff-mode').value : 'outer';
                if ($('boff-custom-wrap')) $('boff-custom-wrap').style.display = (mode === 'custom') ? '' : 'none';
                var pv = $('boff-preview');
                if (!pv) return;
                var rows = computeRows();
                var rHtml = rows.map(function (r) {
                    if (r.skip) return '<div style="color:#92400e;">#' + r.mem.id + ' — ' + escHtml(r.skip) + '</div>';
                    var cTxt = r.c1 ? (r.c1.shape === 'circular' ? ('Ø' + (r.c1.diaMm || r.c1.dimXMm)) : (r.c1.dimXMm + '×' + r.c1.dimZMm + ' β' + (r.c1.beta || 0) + '°')) : 'no col';
                    return '<tr>' +
                        '<td><strong>#' + r.mem.id + '</strong></td>' +
                        '<td>' + escHtml(r.mem.gridInfo || '—') + '</td>' +
                        '<td>' + r.dir + '</td>' +
                        '<td>' + (r.mem.widthMm || 0) + ' mm</td>' +
                        '<td>' + escHtml(cTxt) + '</td>' +
                        '<td><strong>Δ' + r.axisLbl + ' ' + (r.v1Mm >= 0 ? '+' : '') + r.v1Mm + '</strong></td>' +
                        '<td><strong>Δ' + r.axisLbl + ' ' + (r.v2Mm >= 0 ? '+' : '') + r.v2Mm + '</strong></td>' +
                    '</tr>';
                }).join('');
                pv.innerHTML = '<table class="data-table" style="font-size:11px;margin:0;background:#fff;">' +
                    '<thead><tr><th>ID</th><th>Grid</th><th>Dir</th><th>Width</th><th>Col</th><th>Start</th><th>End</th></tr></thead>' +
                    '<tbody>' + rHtml + '</tbody></table>';
            }

            showModal('Offset Selected Beam(s) to Column Face', bodyHtml, [
                { label: 'Cancel', cls: 'btn' },
                {
                    label: 'Apply Offset',
                    cls: 'btn btn-primary',
                    onClick: function () {
                        var rows = computeRows().filter(function (r) { return !r.skip; });
                        if (rows.length === 0) {
                            showToast('No axis-aligned horizontal beams selected.', 'warning');
                            return;
                        }
                        if (!Array.isArray(state.project.options.memberOffsets)) state.project.options.memberOffsets = [];
                        push3DUndoSnapshot('Offset ' + rows.length + ' beam(s) to column face');
                        var ovList = state.project.options.memberOffsets;
                        var applied = 0, cleared = 0;
                        rows.forEach(function (r) {
                            var idx = ovList.findIndex(function (ov) { return ov && ov.key === r.mem.geomKey; });
                            var isZero = (r.mode === 'reset') || (Math.abs(r.v1Mm) === 0 && Math.abs(r.v2Mm) === 0);
                            if (isZero) {
                                if (idx !== -1) ovList.splice(idx, 1);
                                cleared++;
                            } else {
                                var rec = {
                                    key: r.mem.geomKey,
                                    n1Key: r.n1Key,
                                    mode: r.mode,
                                    startM: r.startM,
                                    endM: r.endM,
                                    label: (r.mem.gridInfo || ('Beam #' + r.mem.id)) + ' (' + r.mode + ')'
                                };
                                if (idx !== -1) ovList[idx] = rec;
                                else ovList.push(rec);
                                applied++;
                            }
                        });
                        ensureModelGenerated();
                        renderOverviewStats();
                        if (ThreePreview.initialized) {
                            ThreePreview.updateModel(state.project, state.lastResult, true);
                        }
                        showToast(
                            applied > 0
                                ? ('Applied column-face offset to ' + applied + ' beam(s)' + (cleared ? ' (reset ' + cleared + ')' : '') + '. (Ctrl+Z to undo)')
                                : ('Reset offset to centerline for ' + cleared + ' beam(s). (Ctrl+Z to undo)'),
                            'success'
                        );
                    }
                }
            ]);
            if ($('boff-mode')) $('boff-mode').addEventListener('change', refreshPreview);
            if ($('boff-custom-mm')) $('boff-custom-mm').addEventListener('input', refreshPreview);
            refreshPreview();
        }

        // Auto-merge collinear horizontal main beams freed when a connecting beam moves away
        function autoMergeFreedMainBeamsAtCoords(candidateCoordsM) {
            if (!Array.isArray(candidateCoordsM) || candidateCoordsM.length === 0) return 0;
            var toM = (state.project.lengthUnit === 'MILLIMETER') ? 0.001 : 1.0;
            var mergedCount = 0;

            for (var pass = 0; pass < 8; pass++) {
                var model = state.lastResult && state.lastResult.model;
                if (!model || !Array.isArray(model.nodes) || !Array.isArray(model.members)) break;

                var mergedThisPass = false;
                var plateNodes = Object.create(null);
                (model.plates || []).forEach(function (pl) {
                    if (pl && Array.isArray(pl.nodes)) pl.nodes.forEach(function (nid) { plateNodes[nid] = true; });
                });

                for (var ci = 0; ci < candidateCoordsM.length; ci++) {
                    var pt = candidateCoordsM[ci];
                    if (!pt) continue;
                    var nd = model.nodes.find(function (n) {
                        return Math.hypot(n.x * toM - pt.x, n.y * toM - pt.y, n.z * toM - pt.z) <= 0.01;
                    });
                    if (!nd || nd.isSupport) continue;

                    var adj = model.members.filter(function (m) { return m && (m.n1 === nd.id || m.n2 === nd.id); });
                    if (adj.length !== 2) continue;
                    var m0 = adj[0], m1 = adj[1];
                    if (m0.kind === 'column' || m1.kind === 'column') continue;
                    if (m0.kind !== m1.kind) continue;
                    if (Math.abs((Number(m0.widthMm) || 0) - (Number(m1.widthMm) || 0)) > 0.5) continue;
                    if (Math.abs((Number(m0.depthMm) || 0) - (Number(m1.depthMm) || 0)) > 0.5) continue;
                    if (Math.abs((Number(m0.beta) || 0) - (Number(m1.beta) || 0)) > 0.1) continue;

                    // Verify both segments are collinear (opposite directions through nd) and horizontal
                    var o0 = model.nodeById[m0.n1 === nd.id ? m0.n2 : m0.n1];
                    var o1 = model.nodeById[m1.n1 === nd.id ? m1.n2 : m1.n1];
                    if (!o0 || !o1) continue;
                    if (Math.abs(o0.y - nd.y) * toM > 0.005 || Math.abs(o1.y - nd.y) * toM > 0.005) continue;
                    var dx0 = (o0.x - nd.x) * toM, dz0 = (o0.z - nd.z) * toM;
                    var dx1 = (o1.x - nd.x) * toM, dz1 = (o1.z - nd.z) * toM;
                    var l0 = Math.hypot(dx0, dz0), l1 = Math.hypot(dx1, dz1);
                    if (l0 < 0.05 || l1 < 0.05) continue;
                    var cosAng = (dx0 * dx1 + dz0 * dz1) / (l0 * l1);
                    if (cosAng > -0.995) continue;

                    // Avoid breaking meshed plate nodes unless horizontal continuity matches
                    if (plateNodes[nd.id] && state.project.slabs && state.project.slabs.mode === 'plates') continue;

                    var cBeams = Array.isArray(state.project.options.customNodeBeams) ? state.project.options.customNodeBeams : [];
                    var mItems = Array.isArray(state.project.options.mergedBeamItems) ? state.project.options.mergedBeamItems : [];
                    var exList = Array.isArray(state.project.options.excludedMemberItems) ? state.project.options.excludedMemberItems : [];
                    state.project.options.customNodeBeams = cBeams;
                    state.project.options.mergedBeamItems = mItems;
                    state.project.options.excludedMemberItems = exList;

                    [m0.geomKey, m1.geomKey].forEach(function (sk) {
                        var remC = false, remM = false;
                        for (var i = cBeams.length - 1; i >= 0; i--) {
                            var cb = cBeams[i];
                            if (!cb || cb.kind === 'column' || !cb.n1M || !cb.n2M) continue;
                            var ck = MemberGenerator.memberGeomKey(
                                { x: cb.n1M.x / toM, y: cb.n1M.y / toM, z: cb.n1M.z / toM },
                                { x: cb.n2M.x / toM, y: cb.n2M.y / toM, z: cb.n2M.z / toM },
                                state.project.lengthUnit
                            );
                            if (ck === sk) { cBeams.splice(i, 1); remC = true; }
                        }
                        for (var j = mItems.length - 1; j >= 0; j--) {
                            var mg = mItems[j];
                            if (!mg || !mg.n1M || !mg.n2M) continue;
                            var mk = MemberGenerator.memberGeomKey(
                                { x: mg.n1M.x / toM, y: mg.n1M.y / toM, z: mg.n1M.z / toM },
                                { x: mg.n2M.x / toM, y: mg.n2M.y / toM, z: mg.n2M.z / toM },
                                state.project.lengthUnit
                            );
                            if (mk === sk) { mItems.splice(j, 1); remM = true; }
                        }
                        if (!remC && !remM && sk && !exList.some(function (ex) { return ex && ex.key === sk; })) {
                            exList.push({ key: sk, reason: 'merged', label: (m0.kind || 'beam') + ' (auto-merged)' });
                        }
                    });

                    var p1M = { x: Geometry.round(o0.x * toM, 4), y: Geometry.round(o0.y * toM, 4), z: Geometry.round(o0.z * toM, 4) };
                    var p2M = { x: Geometry.round(o1.x * toM, 4), y: Geometry.round(o1.y * toM, 4), z: Geometry.round(o1.z * toM, 4) };
                    var fullKey = MemberGenerator.memberGeomKey(
                        { x: p1M.x / toM, y: p1M.y / toM, z: p1M.z / toM },
                        { x: p2M.x / toM, y: p2M.y / toM, z: p2M.z / toM },
                        state.project.lengthUnit
                    );
                    var exIdx = exList.findIndex(function (ex) { return ex && ex.key === fullKey; });
                    if (exIdx !== -1) {
                        exList.splice(exIdx, 1);
                    } else {
                        mItems.push({
                            id: InputManager.uid('mbm'),
                            kind: m0.kind || 'main_beam',
                            levelId: m0.levelId || m1.levelId || '',
                            levelName: m0.levelName || m1.levelName || '',
                            direction: m0.direction || m1.direction || '',
                            gridInfo: m0.gridInfo || m1.gridInfo || 'Merged Beam',
                            widthMm: Number(m0.widthMm) || 0,
                            depthMm: Number(m0.depthMm) || 0,
                            beta: Number(m0.beta) || 0,
                            n1M: p1M,
                            n2M: p2M,
                            preferredId: Math.min(m0.id, m1.id)
                        });
                    }
                    mergedCount++;
                    mergedThisPass = true;
                    ensureModelGenerated();
                    break;
                }
                if (!mergedThisPass) break;
            }
            return mergedCount;
        }

        // Change Start and End Node IDs of any beam (moves beam, splits targets, adjusts slabs & auto-merges vacated main beams/columns)
        function openChangeBeamNodesModal(beamEntity) {
            var model = state.lastResult && state.lastResult.model;
            if (!model || !beamEntity) return;
            var mem = (model.members || []).find(function (m) {
                return (beamEntity.geomKey && m.geomKey === beamEntity.geomKey) || m.id === beamEntity.id;
            });
            if (!mem || mem.kind === 'column') {
                showToast('Select a beam (not a column) to change Start / End nodes.', 'warning');
                return;
            }
            var oldA = model.nodeById[mem.n1], oldB = model.nodeById[mem.n2];
            if (!oldA || !oldB) return;
            var isMM = (state.project.lengthUnit === 'MILLIMETER');
            var toM = isMM ? 0.001 : 1.0;

            var bodyHtml =
                '<div style="display:flex;flex-direction:column;gap:10px;font-size:12px;">' +
                    '<div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;padding:8px 10px;color:#334155;line-height:1.45;">' +
                        'Moving <strong>Beam #' + mem.id + '</strong>' + (mem.gridInfo ? (' (' + escHtml(mem.gridInfo) + ')') : '') + ' · ' + (mem.widthMm || 0) + '×' + (mem.depthMm || 0) + ' mm · Current: <strong>N' + mem.n1 + ' → N' + mem.n2 + '</strong>.<br>' +
                        'Slabs around the old location adjust/merge automatically, and any freed collinear main beams or split columns merge back at the vacated node(s).' +
                    '</div>' +
                    '<div style="display:grid;grid-template-columns:1fr auto 1fr;gap:8px;align-items:end;">' +
                        '<div class="field" style="margin:0;"><label>New Start Node ID (N1)</label><input type="number" id="cbn-n1" value="' + mem.n1 + '" style="width:100%;font-size:12px;"></div>' +
                        '<button type="button" class="btn btn-sm" id="cbn-swap" title="Swap Start ↔ End Node" style="height:31px;">⇄ Swap</button>' +
                        '<div class="field" style="margin:0;"><label>New End Node ID (N2)</label><input type="number" id="cbn-n2" value="' + mem.n2 + '" style="width:100%;font-size:12px;"></div>' +
                    '</div>' +
                    '<div id="cbn-preview" style="padding:8px 10px;border:1px solid #bfdbfe;background:#eff6ff;border-radius:6px;color:#1e3a8a;font-size:11.5px;line-height:1.45;"></div>' +
                '</div>';

            function refreshPreview() {
                var pv = $('cbn-preview');
                if (!pv) return;
                var id1 = parseInt($('cbn-n1').value, 10);
                var id2 = parseInt($('cbn-n2').value, 10);
                var na = model.nodeById[id1], nb = model.nodeById[id2];
                if (!na || !nb) {
                    pv.style.color = '#991b1b';
                    pv.innerHTML = 'Enter two valid existing Node IDs (enable <strong>Show Node Numbers</strong> in 3D to check IDs).';
                    return;
                }
                if (id1 === id2) {
                    pv.style.color = '#991b1b';
                    pv.innerHTML = 'Start and End nodes must be different.';
                    return;
                }
                var newLenM = Math.hypot((nb.x - na.x) * toM, (nb.y - na.y) * toM, (nb.z - na.z) * toM);
                pv.style.color = '#1e3a8a';
                var isPureSwap = (id1 === mem.n2 && id2 === mem.n1);
                pv.innerHTML =
                    '<div><strong>N1 = #' + id1 + '</strong>' + (na.gridLabel ? (' (' + escHtml(na.gridLabel) + ')') : '') + ': (' + (na.x * toM).toFixed(3) + ', ' + (na.y * toM).toFixed(3) + ', ' + (na.z * toM).toFixed(3) + ') m</div>' +
                    '<div><strong>N2 = #' + id2 + '</strong>' + (nb.gridLabel ? (' (' + escHtml(nb.gridLabel) + ')') : '') + ': (' + (nb.x * toM).toFixed(3) + ', ' + (nb.y * toM).toFixed(3) + ', ' + (nb.z * toM).toFixed(3) + ') m</div>' +
                    '<div style="margin-top:3px;">New Length: <strong>' + newLenM.toFixed(3) + ' m</strong>' + (isPureSwap ? ' <span style="color:#0f766e;">(Direction swap only — keeps same span)</span>' : '') + '</div>';
            }

            showModal('Change Start / End Nodes — Beam #' + mem.id, bodyHtml, [
                { label: 'Cancel', cls: 'btn' },
                {
                    label: 'Move Beam to New Nodes',
                    cls: 'btn btn-primary',
                    onClick: function () {
                        var id1 = parseInt($('cbn-n1').value, 10);
                        var id2 = parseInt($('cbn-n2').value, 10);
                        var na = model.nodeById[id1], nb = model.nodeById[id2];
                        if (!na || !nb || id1 === id2) {
                            showToast('Enter two distinct valid existing Node IDs.', 'warning');
                            return;
                        }
                        if (id1 === mem.n1 && id2 === mem.n2) {
                            showToast('Start and End nodes are unchanged.', 'info');
                            return;
                        }

                        var oldA_M = { x: Geometry.round(oldA.x * toM, 4), y: Geometry.round(oldA.y * toM, 4), z: Geometry.round(oldA.z * toM, 4) };
                        var oldB_M = { x: Geometry.round(oldB.x * toM, 4), y: Geometry.round(oldB.y * toM, 4), z: Geometry.round(oldB.z * toM, 4) };
                        var newA_M = { x: Geometry.round(na.x * toM, 4), y: Geometry.round(na.y * toM, 4), z: Geometry.round(na.z * toM, 4) };
                        var newB_M = { x: Geometry.round(nb.x * toM, 4), y: Geometry.round(nb.y * toM, 4), z: Geometry.round(nb.z * toM, 4) };
                        var isPureSwap = (id1 === mem.n2 && id2 === mem.n1);

                        if (!Array.isArray(state.project.options.excludedMemberItems)) state.project.options.excludedMemberItems = [];
                        if (!Array.isArray(state.project.options.customNodeBeams)) state.project.options.customNodeBeams = [];
                        var cBeams = state.project.options.customNodeBeams;
                        var mItems = Array.isArray(state.project.options.mergedBeamItems) ? state.project.options.mergedBeamItems : [];
                        var exList = state.project.options.excludedMemberItems;
                        push3DUndoSnapshot('Move beam #' + mem.id + ' to N' + id1 + '→N' + id2);

                        // 1. Remove old beam from custom / merged / generated
                        var remC = false, remM = false;
                        for (var ci = cBeams.length - 1; ci >= 0; ci--) {
                            var cb = cBeams[ci];
                            if (!cb || cb.kind === 'column' || !cb.n1M || !cb.n2M) continue;
                            var ck = MemberGenerator.memberGeomKey(
                                { x: cb.n1M.x / toM, y: cb.n1M.y / toM, z: cb.n1M.z / toM },
                                { x: cb.n2M.x / toM, y: cb.n2M.y / toM, z: cb.n2M.z / toM },
                                state.project.lengthUnit
                            );
                            if (ck === mem.geomKey) { cBeams.splice(ci, 1); remC = true; }
                        }
                        for (var mi = mItems.length - 1; mi >= 0; mi--) {
                            var mg = mItems[mi];
                            if (!mg || !mg.n1M || !mg.n2M) continue;
                            var mk = MemberGenerator.memberGeomKey(
                                { x: mg.n1M.x / toM, y: mg.n1M.y / toM, z: mg.n1M.z / toM },
                                { x: mg.n2M.x / toM, y: mg.n2M.y / toM, z: mg.n2M.z / toM },
                                state.project.lengthUnit
                            );
                            if (mk === mem.geomKey) { mItems.splice(mi, 1); remM = true; }
                        }
                        if (!remC && !remM && mem.geomKey && !isPureSwap) {
                            if (!exList.some(function (ex) { return ex && ex.key === mem.geomKey; })) {
                                exList.push({
                                    key: mem.geomKey,
                                    kind: mem.kind,
                                    gridInfo: mem.gridInfo || '',
                                    levelName: mem.levelName || '',
                                    label: (mem.gridInfo || ('Beam #' + mem.id)) + ' (moved)'
                                });
                            }
                        }

                        // 2. Un-exclude destination key if previously deleted
                        var destKey = MemberGenerator.memberGeomKey(na, nb, state.project.lengthUnit);
                        if (!isPureSwap) {
                            state.project.options.excludedMemberItems = exList.filter(function (ex) { return !ex || ex.key !== destKey; });
                        } else if (!remC && !remM && mem.geomKey && !exList.some(function (ex) { return ex && ex.key === mem.geomKey; })) {
                            exList.push({ key: mem.geomKey, kind: mem.kind, reason: 'swapped', label: (mem.gridInfo || ('Beam #' + mem.id)) + ' (swapped)' });
                        }

                        // 3. Split any receiving beam/column at the new endpoints (only when moving, not pure swap)
                        if (!isPureSwap) {
                            var colSplitQ = Object.create(null);
                            var beamSplitQ = Object.create(null);
                            [newA_M, newB_M].forEach(function (ptM) {
                                (model.members || []).forEach(function (om) {
                                    if (!om || om.geomKey === mem.geomKey) return;
                                    var oa = model.nodeById[om.n1], ob = model.nodeById[om.n2];
                                    if (!oa || !ob) return;
                                    var oaM = { x: oa.x * toM, y: oa.y * toM, z: oa.z * toM };
                                    var obM = { x: ob.x * toM, y: ob.y * toM, z: ob.z * toM };
                                    var dx = obM.x - oaM.x, dy = obM.y - oaM.y, dz = obM.z - oaM.z;
                                    var len2 = dx * dx + dy * dy + dz * dz;
                                    var len = Math.sqrt(len2);
                                    if (len < 0.1) return;
                                    var t = ((ptM.x - oaM.x) * dx + (ptM.y - oaM.y) * dy + (ptM.z - oaM.z) * dz) / len2;
                                    if (t * len <= 0.05 || (1 - t) * len <= 0.05) return;
                                    var px = oaM.x + dx * t, py = oaM.y + dy * t, pz = oaM.z + dz * t;
                                    if (Math.hypot(ptM.x - px, ptM.y - py, ptM.z - pz) > 0.02) return;
                                    if (om.kind === 'column') {
                                        var botNd = (oa.y <= ob.y) ? oa : ob;
                                        var topNd = (oa.y <= ob.y) ? ob : oa;
                                        if (!colSplitQ[om.geomKey]) colSplitQ[om.geomKey] = { col: om, botNd: botNd, topNd: topNd, ys: [] };
                                        colSplitQ[om.geomKey].ys.push(ptM.y);
                                    } else {
                                        if (!beamSplitQ[om.geomKey]) beamSplitQ[om.geomKey] = { mem: om, pts: [] };
                                        beamSplitQ[om.geomKey].pts.push(ptM);
                                    }
                                });
                            });
                            Object.keys(colSplitQ).forEach(function (gk) {
                                var cq = colSplitQ[gk];
                                splitColumnAtElevations(model, cq.col, cq.botNd, cq.topNd, cq.ys);
                            });
                            Object.keys(beamSplitQ).forEach(function (gk) {
                                var bq = beamSplitQ[gk];
                                splitBeamMemberAtPoints(model, bq.mem, bq.pts, toM);
                            });
                        }

                        // 4. Add moved/swapped beam preserving ID, kind, section, beta & level
                        cBeams.push({
                            id: InputManager.uid('mvb'),
                            label: (mem.gridInfo || ('B' + mem.id)) + (isPureSwap ? ' (Swapped)' : ' (Moved)'),
                            kind: mem.kind || 'main_beam',
                            levelId: mem.levelId || 'custom_2node',
                            levelName: mem.levelName || '',
                            widthMm: Number(mem.widthMm) || 0,
                            depthMm: Number(mem.depthMm) || 0,
                            beta: Number(mem.beta) || 0,
                            preferredId: mem.id,
                            n1M: newA_M,
                            n2M: newB_M
                        });

                        // 5. Regenerate (automatically adjusts/merges slabs at vacated beam edge!)
                        ensureModelGenerated();

                        // 6. Auto-merge freed main beams and freed split columns at old endpoints
                        var mergedBeamsCnt = 0, mergedColsCnt = 0;
                        if (!isPureSwap) {
                            mergedBeamsCnt = autoMergeFreedMainBeamsAtCoords([oldA_M, oldB_M]);
                            mergedColsCnt = autoMergeFreedColumnsAfterBeamDelete([oldA_M, oldB_M]);
                        }

                        renderOverviewStats();
                        renderCustomBeamsList();
                        renderRemovedMembersList();
                        if (ThreePreview.initialized) {
                            ThreePreview.clearSelection();
                            ThreePreview.updateModel(state.project, state.lastResult, true);
                        }
                        var notes = [];
                        if (mergedBeamsCnt > 0) notes.push('merged ' + mergedBeamsCnt + ' main beam(s)');
                        if (mergedColsCnt > 0) notes.push('merged ' + mergedColsCnt + ' col(s)');
                        showToast(
                            (isPureSwap ? ('Swapped Beam #' + mem.id + ' direction to N' + id1 + ' → N' + id2) : ('Moved Beam #' + mem.id + ' to N' + id1 + ' → N' + id2)) +
                            (notes.length ? (' (' + notes.join(', ') + ')') : '') + '. (Ctrl+Z to undo)',
                            'success'
                        );
                    }
                }
            ]);

            if ($('cbn-swap')) $('cbn-swap').onclick = function () {
                var a = $('cbn-n1').value;
                $('cbn-n1').value = $('cbn-n2').value;
                $('cbn-n2').value = a;
                refreshPreview();
            };
            ['cbn-n1', 'cbn-n2'].forEach(function (id) {
                if ($(id)) $(id).addEventListener('input', refreshPreview);
            });
            refreshPreview();
        }
        _openChangeBeamNodesModal = openChangeBeamNodesModal;

        if ($('btn-split-beam-nodes')) $('btn-split-beam-nodes').onclick = openSplitBeamNodesModal;
        if ($('btn-change-beam-nodes')) $('btn-change-beam-nodes').onclick = function () {
            var sel = ThreePreview.initialized ? ThreePreview.getSelectedMembers().filter(function (x) { return x && x.kind !== 'column'; }) : [];
            if (sel.length !== 1) { showToast('Select exactly 1 beam to change Start / End nodes.', 'warning'); return; }
            openChangeBeamNodesModal(sel[0]);
        };
        if ($('btn-offset-beams-face')) $('btn-offset-beams-face').onclick = function () {
            openOffsetBeamsToColFaceModal(ThreePreview.initialized ? ThreePreview.getSelectedMembers() : []);
        };
        if ($('btn-merge-beams')) $('btn-merge-beams').onclick = function () { mergeSelectedMainBeams(); };
        if ($('btn-merge-cols')) $('btn-merge-cols').onclick = function () { mergeSelectedColumns(); };

        // Find Beam / Column / Slab / Node by numeric ID in 3D Model Preview
        function runFindEntityById() {
            var kindEl = $('find-ent-kind'), idEl = $('find-ent-id');
            if (!kindEl || !idEl || !ThreePreview.initialized || !ThreePreview.findAndFocusEntity) return;
            var raw = String(idEl.value || '').trim();
            if (!raw) { showToast('Enter an element ID number to find.', 'warning'); return; }
            var res = ThreePreview.findAndFocusEntity(kindEl.value, raw);
            if (res.ok) {
                showToast('Found & selected ' + res.entity.type + ' #' + res.entity.id + (res.entity.grid ? (' (' + res.entity.grid + ')') : ''), 'success');
            } else {
                showToast(res.message, 'warning');
            }
        }
        if ($('btn-find-ent')) $('btn-find-ent').onclick = runFindEntityById;
        if ($('find-ent-id')) $('find-ent-id').addEventListener('keydown', function (e) {
            if (e.key === 'Enter') { e.preventDefault(); runFindEntityById(); }
        });

        // Floating Draggable Structural Tools Pop-Up Card (Tab 5: 3D Preview)
        (function initToolsPopup() {
            var popup = $('viewer-tools-popup');
            var handle = $('vtp-drag-handle');
            var body = $('vtp-body');
            var titleEl = $('tools-popup-title');
            if (!popup) return;
            var currentTab = 'all';

            function showEl(id, visible) {
                var el = $(id);
                if (el) el.style.display = visible ? '' : 'none';
            }

            function setTabActive(tabName) {
                currentTab = tabName || 'all';
                document.querySelectorAll('#vtp-tabs .vtp-tab').forEach(function (b) {
                    b.classList.toggle('active', b.getAttribute('data-vtp-tab') === currentTab);
                });
            }

            function applyFilter(tabOverride) {
                if (tabOverride) setTabActive(tabOverride);
                var allItems = (ThreePreview.initialized && ThreePreview.getSelectedItems) ? ThreePreview.getSelectedItems() : [];
                var nodes = (ThreePreview.initialized && ThreePreview.getSelectedNodes) ? ThreePreview.getSelectedNodes() : [];
                var memItems = allItems.filter(function (x) { return x.type === 'Member'; });
                var plates = allItems.filter(function (x) { return x.type === 'Plate'; });
                var colCnt = memItems.filter(function (x) { return x.kind === 'column'; }).length;
                var secBeamCnt = memItems.filter(function (x) { return x.kind === 'secondary_beam'; }).length;
                var mainBeamCnt = memItems.filter(function (x) { return x.kind !== 'column' && x.kind !== 'secondary_beam'; }).length;
                var beamCnt = secBeamCnt + mainBeamCnt;
                var memCnt = memItems.length;
                var plateCnt = plates.length;
                var nodeCnt = nodes.length;
                var totalSel = allItems.length + nodeCnt;
                var isMeasureMode = Boolean(ThreePreview.initialized && ThreePreview.state && ThreePreview.state.interactionMode === 'measure');

                // Update live selection badge (include nodes when selected)
                if ($('tools-popup-sel-badge')) {
                    var bTxt = (allItems.length > 0 || nodeCnt === 0)
                        ? (allItems.length + ' selected' + (nodeCnt > 0 ? (' + ' + nodeCnt + ' node(s)') : ''))
                        : (nodeCnt + ' node(s) selected');
                    $('tools-popup-sel-badge').textContent = bTxt;
                }

                // Explicit tab mode (or "For Selection" when nothing is selected -> show all tools)
                var effectiveTab = currentTab;
                if (effectiveTab === 'selected' && totalSel === 0 && !isMeasureMode) {
                    effectiveTab = 'all';
                }

                if (effectiveTab !== 'selected') {
                    // Restore all inner subsections when browsing explicit tabs
                    ['sel-ctx-beta', 'sel-ctx-shift', 'btn-copy-paste-level', 'btn-remove-selected',
                     'sel-ctx-beam', 'sel-ctx-sec-beam', 'sel-ctx-beam-2nodes', 'measure-panel'].forEach(function (id) {
                        showEl(id, true);
                    });
                    var isSingle = (effectiveTab !== 'all');
                    if (body) body.classList.toggle('single-col', isSingle);
                    popup.classList.toggle('single-col-card', isSingle);
                    popup.querySelectorAll('[data-vtp-group]').forEach(function (card) {
                        var grp = card.getAttribute('data-vtp-group');
                        card.style.display = (effectiveTab === 'all' || grp === effectiveTab) ? '' : 'none';
                    });
                    if (titleEl) titleEl.textContent = 'Structural Tools';
                    return;
                }

                // Contextual "For Selection" mode: show ONLY tools applicable to selected item type(s)
                var nodesOnly = (nodeCnt > 0 && memCnt === 0 && plateCnt === 0);
                var showSelCard = (memCnt > 0 || plateCnt > 0 || nodeCnt > 0);
                var showColCard = (colCnt > 0 || nodesOnly);
                var showBeamCard = (beamCnt > 0 || nodesOnly);
                var showSlabCard = (plateCnt > 0 || nodesOnly || isMeasureMode);

                showEl('selection-panel', showSelCard);
                showEl('sel-ctx-beta', memCnt > 0);
                showEl('sel-ctx-shift', memCnt > 0 || plateCnt > 0);
                showEl('btn-copy-paste-level', memCnt > 0 || plateCnt > 0);
                showEl('btn-remove-selected', memCnt > 0 || plateCnt > 0);

                showEl('sel-ctx-col', showColCard);

                showEl('panel-beam-tools', showBeamCard);
                showEl('sel-ctx-beam', beamCnt > 0);
                showEl('sel-ctx-sec-beam', secBeamCnt > 0);
                showEl('sel-ctx-beam-2nodes', nodesOnly);

                showEl('panel-slab-tools', showSlabCard);
                showEl('measure-panel', isMeasureMode || nodesOnly);

                // Count visible cards for crisp layout sizing
                var visCount = (showSelCard ? 1 : 0) + (showColCard ? 1 : 0) + (showBeamCard ? 1 : 0) + (showSlabCard ? 1 : 0);
                var useSingle = (visCount <= 1);
                if (body) body.classList.toggle('single-col', useSingle);
                popup.classList.toggle('single-col-card', useSingle);

                // Context-aware header title
                if (titleEl) {
                    if (colCnt > 0 && beamCnt === 0 && plateCnt === 0) titleEl.textContent = 'Column Tools';
                    else if (secBeamCnt > 0 && mainBeamCnt === 0 && colCnt === 0 && plateCnt === 0) titleEl.textContent = 'Secondary Beam Tools';
                    else if (mainBeamCnt > 0 && secBeamCnt === 0 && colCnt === 0 && plateCnt === 0) titleEl.textContent = 'Main Beam Tools';
                    else if (beamCnt > 0 && colCnt === 0 && plateCnt === 0) titleEl.textContent = 'Beam Tools';
                    else if (plateCnt > 0 && memCnt === 0) titleEl.textContent = 'Slab Tools';
                    else if (nodesOnly) titleEl.textContent = 'Node Tools';
                    else if (isMeasureMode && totalSel === 0) titleEl.textContent = 'Measure Tool';
                    else titleEl.textContent = 'Selected Member Tools';
                }
            }
            _applyToolsPopupFilter = function (tabOverride) {
                applyFilter(tabOverride);
            };

            function positionPopupNear(clientX, clientY) {
                if (typeof clientX !== 'number' || typeof clientY !== 'number') return;
                var rect = popup.getBoundingClientRect();
                var pw = rect.width || 620;
                var ph = rect.height || 420;
                var vw = window.innerWidth;
                var vh = window.innerHeight;
                var left = clientX + 14;
                var top = clientY + 14;
                if (left + pw > vw - 12) left = clientX - pw - 14;
                if (top + ph > vh - 12) top = vh - ph - 12;
                left = Math.max(12, Math.min(vw - Math.min(pw, vw - 24) - 12, left));
                top = Math.max(12, Math.min(vh - Math.min(ph, vh - 24) - 12, top));
                popup.style.right = 'auto';
                popup.style.left = left + 'px';
                popup.style.top = top + 'px';
            }
            function togglePopup(forceOpen, clientX, clientY, preferSelected) {
                var open = (forceOpen === undefined) ? !popup.classList.contains('open') : Boolean(forceOpen);
                if (open) {
                    // Ensure only ONE pop-up card is visible at a time
                    closeModal();
                }
                popup.classList.toggle('open', open);
                if (open) {
                    var hasSel = ThreePreview.initialized && (
                        (ThreePreview.getSelectedItems && ThreePreview.getSelectedItems().length > 0) ||
                        (ThreePreview.getSelectedNodes && ThreePreview.getSelectedNodes().length > 0)
                    );
                    if (ThreePreview.initialized) {
                        updateMultiSelectUI(ThreePreview.getSelectedItems());
                    }
                    applyFilter((preferSelected || hasSel) ? 'selected' : 'all');
                    if (typeof clientX === 'number' && typeof clientY === 'number') {
                        positionPopupNear(clientX, clientY);
                    }
                }
            }
            _openToolsPopupAt = function (clientX, clientY) {
                togglePopup(true, clientX, clientY, true);
            };
            if ($('btn-toggle-tools-popup')) $('btn-toggle-tools-popup').onclick = function () { togglePopup(); };
            if ($('btn-open-tools-popup-side')) $('btn-open-tools-popup-side').onclick = function () { togglePopup(true); };
            if ($('btn-close-tools-popup')) $('btn-close-tools-popup').onclick = function () { togglePopup(false); };

            // Quick filter tabs (For Selection = contextual only; All Tools = 2-column; specific tab = focused 1-column)
            document.querySelectorAll('#vtp-tabs .vtp-tab').forEach(function (tabBtn) {
                tabBtn.onclick = function () {
                    var target = tabBtn.getAttribute('data-vtp-tab') || 'all';
                    applyFilter(target);
                };
            });

            // Drag handle (clamped safely inside viewport)
            if (handle) {
                var drag = null;
                handle.addEventListener('pointerdown', function (e) {
                    if (e.target && e.target.closest('button')) return;
                    var rect = popup.getBoundingClientRect();
                    drag = { startX: e.clientX, startY: e.clientY, left: rect.left, top: rect.top };
                    popup.style.right = 'auto';
                    popup.style.left = rect.left + 'px';
                    popup.style.top = rect.top + 'px';
                    try { handle.setPointerCapture(e.pointerId); } catch (err) {}
                });
                handle.addEventListener('pointermove', function (e) {
                    if (!drag) return;
                    var nx = Math.max(8, Math.min(window.innerWidth - 120, drag.left + (e.clientX - drag.startX)));
                    var ny = Math.max(8, Math.min(window.innerHeight - 60, drag.top + (e.clientY - drag.startY)));
                    popup.style.left = nx + 'px';
                    popup.style.top = ny + 'px';
                });
                handle.addEventListener('pointerup', function () { drag = null; });
                handle.addEventListener('pointercancel', function () { drag = null; });
            }
        })();

        // Plan Grid Schematic Preview (X–Z Plane) Zoom In / Out / Fit / Ctrl+Wheel
        (function initPlanGridZoom() {
            var wrap = $('grid-plan-svg');
            if (!wrap) return;
            var zoom = 1.0;
            function applyZoom() {
                var svg = wrap.querySelector('svg');
                var lbl = $('plan-zoom-label');
                if (lbl) lbl.textContent = Math.round(zoom * 100) + '%';
                if (!svg) return;
                svg.style.width = Math.round(zoom * 100) + '%';
                svg.style.maxWidth = 'none';
                svg.style.height = 'auto';
                svg.style.display = 'block';
                svg.style.margin = (zoom <= 1.0) ? '0 auto' : '0';
            }
            wrap._applyPlanZoom = applyZoom;
            function setZoom(next) {
                zoom = Math.max(0.5, Math.min(4.0, Math.round(next * 100) / 100));
                applyZoom();
            }
            if ($('btn-plan-zoom-in')) $('btn-plan-zoom-in').onclick = function () { setZoom(zoom + 0.25); };
            if ($('btn-plan-zoom-out')) $('btn-plan-zoom-out').onclick = function () { setZoom(zoom - 0.25); };
            if ($('btn-plan-zoom-reset')) $('btn-plan-zoom-reset').onclick = function () { setZoom(1.0); };
            wrap.addEventListener('wheel', function (e) {
                if (!e.ctrlKey && !e.metaKey) return;
                e.preventDefault();
                setZoom(zoom + (e.deltaY < 0 ? 0.15 : -0.15));
            }, { passive: false });
        })();
        if ($('btn-shift-entities')) $('btn-shift-entities').onclick = shiftSelectedEntities;
        if ($('btn-copy-paste-level')) $('btn-copy-paste-level').onclick = openCopyPasteLevelModal;
        $('btn-shift-sec-x').onclick = function () {
            shiftSelectedSecondaryBeams('X', Number($('input-shift-dx').value));
        };
        $('btn-shift-sec-x-neg').onclick = function () {
            var mag = Math.abs(Number($('input-shift-dx').value)) || (state.project.lengthUnit === 'MILLIMETER' ? 500 : 0.5);
            shiftSelectedSecondaryBeams('X', -mag);
        };
        $('btn-shift-sec-x-pos').onclick = function () {
            var mag = Math.abs(Number($('input-shift-dx').value)) || (state.project.lengthUnit === 'MILLIMETER' ? 500 : 0.5);
            shiftSelectedSecondaryBeams('X', mag);
        };
        $('btn-shift-sec-z').onclick = function () {
            shiftSelectedSecondaryBeams('Z', Number($('input-shift-dz').value));
        };
        $('btn-shift-sec-z-neg').onclick = function () {
            var mag = Math.abs(Number($('input-shift-dz').value)) || (state.project.lengthUnit === 'MILLIMETER' ? 500 : 0.5);
            shiftSelectedSecondaryBeams('Z', -mag);
        };
        $('btn-shift-sec-z-pos').onclick = function () {
            var mag = Math.abs(Number($('input-shift-dz').value)) || (state.project.lengthUnit === 'MILLIMETER' ? 500 : 0.5);
            shiftSelectedSecondaryBeams('Z', mag);
        };
        if ($('btn-3d-reset-all-sec-ov')) $('btn-3d-reset-all-sec-ov').onclick = function () {
            var ovs = state.project.options.baySecOverrides || {};
            var cnt = Object.keys(ovs).length;
            if (cnt === 0) return;
            push3DUndoSnapshot('Reset all ' + cnt + ' custom secondary beam bay(s)');
            state.project.options.baySecOverrides = {};
            ensureModelGenerated();
            renderBaySecOverridesList();
            renderEntityInspector(null);
            if (ThreePreview.initialized) { ThreePreview.clearSelection(); ThreePreview.updateModel(state.project, state.lastResult, true); }
            showToast('Reset all custom secondary beam layouts to default.', 'info');
        };
        if ($('btn-3d-reset-all-sec-dir')) $('btn-3d-reset-all-sec-dir').onclick = function () {
            var ovs = state.project.options.baySecDirOverrides || {};
            var cnt = Object.keys(ovs).length;
            if (cnt === 0) return;
            push3DUndoSnapshot('Reset all ' + cnt + ' flipped bay(s)');
            state.project.options.baySecDirOverrides = {};
            ensureModelGenerated();
            renderBayDirOverridesList();
            if (ThreePreview.initialized) ThreePreview.updateModel(state.project, state.lastResult, true);
            showToast('Reset all flipped secondary beam bays to default.', 'info');
        };
        $('btn-3d-undo-remove').onclick = function () {
            perform3DUndo();
        };
        if ($('btn-3d-restore-all')) $('btn-3d-restore-all').onclick = function () {
            var list = state.project.options.excludedMemberItems || [];
            if (list.length === 0) return;
            push3DUndoSnapshot('Restore all ' + list.length + ' removed member(s)');
            state.project.options.excludedMemberItems = [];
            ensureModelGenerated();
            renderRemovedMembersList();
            if (ThreePreview.initialized) ThreePreview.updateModel(state.project, state.lastResult, true);
            showToast('Restored all removed members.', 'success');
        };
        $('mode-extruded').onclick = function () {
            $('mode-extruded').classList.add('active'); $('mode-wireframe').classList.remove('active');
            ThreePreview.setMode('extruded');
        };
        $('mode-wireframe').onclick = function () {
            $('mode-wireframe').classList.add('active'); $('mode-extruded').classList.remove('active');
            ThreePreview.setMode('wireframe');
        };
        function syncWind3D(wdir, fromUser) {
            if (!ThreePreview || !ThreePreview.state) return;
            if (fromUser && wdir === 'off') ThreePreview._userHidWind = true;
            if (fromUser && wdir !== 'off') ThreePreview._userHidWind = false;
            if (wdir !== 'off') ThreePreview.state.lastWindDirection = wdir;
            document.querySelectorAll('.wind-dir-btn').forEach(function (b) {
                b.classList.toggle('active', b.getAttribute('data-wdir') === wdir);
            });
            var visCb = $('vis-wind');
            if (visCb) {
                visCb.checked = (wdir !== 'off');
                ThreePreview.state.visibility.wind = (wdir !== 'off');
            }
            ThreePreview.setWindDirection(wdir);
            var info = $('viewer-selection-info');
            if (info) {
                if (wdir === 'off') {
                    if (fromUser) info.textContent = 'Wind overlay hidden. Drag: Rotate | Right-Drag: Pan | Scroll: Zoom';
                } else {
                    var ws = state.lastResult && state.lastResult.model && state.lastResult.model.windSummary;
                    if (ws && ws.valid && ws.peak) {
                        var match = (ws.cases || []).find(function (c) { return c.dir === wdir; });
                        var fStr = match ? (' | ΣFX=' + match.totalFXKn + ' kN, ΣFZ=' + match.totalFZKn + ' kN') : (ws.enabled ? '' : ' (Preview — enable Apply in Wind tab)');
                        info.textContent = 'Wind ' + wdir + ' (IS 875:2015) · Peak pd = ' + ws.peak.pdKn.toFixed(3) + ' kN/m²' + fStr;
                    } else {
                        info.textContent = 'Wind Direction Preview: ' + wdir + ' (Blue = Windward Pressure, Red = Leeward Suction, Amber = Side)';
                    }
                }
            }
        }
        window.__syncWind3D = syncWind3D;

        // Tekla-style 3D Clip View controls (Plan / Elevation / Cross Section)
        function setClipPresetBtnActive(activeId) {
            ['clip-btn-full', 'clip-btn-plan', 'clip-btn-elev', 'clip-btn-sec'].forEach(function (id) {
                var el = $(id);
                if (el) el.classList.toggle('active', id === activeId);
            });
        }

        function syncClipViewUI() {
            if (!$('clip-enabled') || !ThreePreview.clip) return;
            var c = ThreePreview.clip;
            var isMM = (state.project.lengthUnit === 'MILLIMETER');
            var fromM = isMM ? 1000.0 : 1.0;
            var dec = isMM ? 0 : 2;
            var step = isMM ? '50' : '0.05';
            if ($('clip-unit-label')) $('clip-unit-label').textContent = isMM ? 'mm' : 'm';
            $('clip-enabled').checked = Boolean(c.enabled);
            if ($('clip-show-box')) $('clip-show-box').checked = Boolean(c.showBox);

            [['x', 'baseMinX', 'baseMaxX', 'xMin', 'xMax'],
             ['y', 'baseMinY', 'baseMaxY', 'yMin', 'yMax'],
             ['z', 'baseMinZ', 'baseMaxZ', 'zMin', 'zMax']].forEach(function (ax) {
                var k = ax[0];
                var bLo = c[ax[1]] * fromM, bHi = c[ax[2]] * fromM;
                var lo = c[ax[3]] * fromM, hi = c[ax[4]] * fromM;
                var numLo = $('clip-' + k + '-min'), numHi = $('clip-' + k + '-max');
                var rngLo = $('clip-' + k + '-min-r'), rngHi = $('clip-' + k + '-max-r');
                if (rngLo) { rngLo.min = bLo.toFixed(dec); rngLo.max = bHi.toFixed(dec); rngLo.step = step; rngLo.value = lo.toFixed(dec); }
                if (rngHi) { rngHi.min = bLo.toFixed(dec); rngHi.max = bHi.toFixed(dec); rngHi.step = step; rngHi.value = hi.toFixed(dec); }
                if (numLo && document.activeElement !== numLo) { numLo.step = isMM ? '100' : '0.1'; numLo.value = lo.toFixed(dec); }
                if (numHi && document.activeElement !== numHi) { numHi.step = isMM ? '100' : '0.1'; numHi.value = hi.toFixed(dec); }
            });

            // Populate Quick Level Plan Slice dropdown from active levels
            var lvSel = $('clip-level-preset');
            if (lvSel && state.lastResult && state.lastResult.grid) {
                var curVal = lvSel.value;
                var uShort = Geometry.unitShort(state.project.lengthUnit);
                var toM = isMM ? 0.001 : 1.0;
                var opts = '<option value="">Quick Level Plan Slice...</option>';
                (state.lastResult.grid.activeLevels || []).forEach(function (lv) {
                    var elevM = Geometry.round(lv.elevation * toM, 4);
                    opts += '<option value="' + elevM + '">' + escHtml(lv.name) + ' (' + lv.elevation + ' ' + uShort + ')</option>';
                });
                if (lvSel.innerHTML !== opts) {
                    lvSel.innerHTML = opts;
                    lvSel.value = curVal;
                }
            }
            if (!c.enabled) setClipPresetBtnActive('clip-btn-full');
        }
        ThreePreview.onClipBoundsChange = syncClipViewUI;
        window.__syncClip3D = syncClipViewUI;

        if ($('clip-enabled')) {
            $('clip-enabled').onchange = function (e) {
                ThreePreview.setClip({ enabled: e.target.checked }, e.target.checked);
                if (!e.target.checked) setClipPresetBtnActive('clip-btn-full');
                syncClipViewUI();
            };
        }
        if ($('clip-show-box')) {
            $('clip-show-box').onchange = function (e) {
                ThreePreview.setClip({ showBox: e.target.checked });
            };
        }
        ['x', 'y', 'z'].forEach(function (ax) {
            ['min', 'max'].forEach(function (edge) {
                var key = ax + (edge === 'min' ? 'Min' : 'Max');
                var rngEl = $('clip-' + ax + '-' + edge + '-r');
                var numEl = $('clip-' + ax + '-' + edge);
                function applyVal(rawVal) {
                    var v = Number(rawVal);
                    if (!isFinite(v)) return;
                    var toM = (state.project.lengthUnit === 'MILLIMETER') ? 0.001 : 1.0;
                    var patch = { enabled: true };
                    patch[key] = v * toM;
                    ThreePreview.setClip(patch, true);
                    syncClipViewUI();
                }
                if (rngEl) rngEl.oninput = function () { applyVal(rngEl.value); };
                if (numEl) numEl.oninput = function () { applyVal(numEl.value); };
            });
        });

        function applyLevelPlanSlice(elevM) {
            var c = ThreePreview.clip;
            if (!c || !isFinite(elevM)) return;
            var halfBand = 0.65; // ±0.65 m captures floor slab, beams & stub columns above/below cleanly
            ThreePreview.setClip({
                enabled: true,
                xMin: c.baseMinX, xMax: c.baseMaxX,
                yMin: Math.max(c.baseMinY, elevM - halfBand),
                yMax: Math.min(c.baseMaxY, elevM + halfBand),
                zMin: c.baseMinZ, zMax: c.baseMaxZ
            }, true);
            setClipPresetBtnActive('clip-btn-plan');
            syncClipViewUI();
            ThreePreview.setView('top');
        }

        if ($('clip-level-preset')) {
            $('clip-level-preset').onchange = function () {
                if ($('clip-level-preset').value === '') return;
                applyLevelPlanSlice(Number($('clip-level-preset').value));
            };
        }
        if ($('clip-btn-full')) {
            $('clip-btn-full').onclick = function () {
                ThreePreview.resetClip(false);
                if ($('clip-level-preset')) $('clip-level-preset').value = '';
                setClipPresetBtnActive('clip-btn-full');
                syncClipViewUI();
            };
        }
        if ($('clip-btn-reset')) {
            $('clip-btn-reset').onclick = function () {
                ThreePreview.resetClip(ThreePreview.clip.enabled);
                if ($('clip-level-preset')) $('clip-level-preset').value = '';
                setClipPresetBtnActive(ThreePreview.clip.enabled ? '' : 'clip-btn-full');
                syncClipViewUI();
            };
        }
        if ($('clip-btn-plan')) {
            $('clip-btn-plan').onclick = function () {
                var c = ThreePreview.clip;
                if (!c) return;
                var lvVal = $('clip-level-preset') && $('clip-level-preset').value !== '' ? Number($('clip-level-preset').value) : null;
                var targetY = (lvVal !== null && isFinite(lvVal)) ? lvVal : ((c.baseMinY + c.baseMaxY) * 0.5);
                applyLevelPlanSlice(targetY);
            };
        }
        if ($('clip-btn-elev')) {
            $('clip-btn-elev').onclick = function () {
                var c = ThreePreview.clip;
                if (!c) return;
                var midZ = (c.baseMinZ + c.baseMaxZ) * 0.5;
                var band = Math.min(1.5, Math.max(0.6, (c.baseMaxZ - c.baseMinZ) * 0.12));
                ThreePreview.setClip({
                    enabled: true,
                    xMin: c.baseMinX, xMax: c.baseMaxX,
                    yMin: c.baseMinY, yMax: c.baseMaxY,
                    zMin: Math.max(c.baseMinZ, midZ - band),
                    zMax: Math.min(c.baseMaxZ, midZ + band)
                }, true);
                setClipPresetBtnActive('clip-btn-elev');
                syncClipViewUI();
                ThreePreview.setView('front');
            };
        }
        if ($('clip-btn-sec')) {
            $('clip-btn-sec').onclick = function () {
                var c = ThreePreview.clip;
                if (!c) return;
                var midX = (c.baseMinX + c.baseMaxX) * 0.5;
                var band = Math.min(1.5, Math.max(0.6, (c.baseMaxX - c.baseMinX) * 0.12));
                ThreePreview.setClip({
                    enabled: true,
                    xMin: Math.max(c.baseMinX, midX - band),
                    xMax: Math.min(c.baseMaxX, midX + band),
                    yMin: c.baseMinY, yMax: c.baseMaxY,
                    zMin: c.baseMinZ, zMax: c.baseMaxZ
                }, true);
                setClipPresetBtnActive('clip-btn-sec');
                syncClipViewUI();
                ThreePreview.setView('side');
            };
        }

        [
            ['vis-columns', 'columns'], ['vis-main-beams', 'main_beams'], ['vis-sec-beams', 'sec_beams'],
            ['vis-add-beams', 'add_beams'], ['vis-slabs', 'slabs'], ['vis-supports', 'supports'],
            ['vis-grid', 'grid'], ['vis-levels', 'levels'], ['vis-axes', 'axes'], ['vis-wind', 'wind'],
            ['vis-node-labels', 'nodeLabels'], ['vis-col-labels', 'colLabels'],
            ['vis-beam-labels', 'beamLabels'], ['vis-plate-labels', 'plateLabels'],
            ['vis-member-labels', 'memberLabels'], ['vis-grid-labels', 'gridLabels'],
            ['vis-floor-labels', 'floorLabels']
        ].forEach(function (pair) {
            var el = $(pair[0]);
            if (!el) return;
            el.onchange = function (e) {
                ThreePreview.state.visibility[pair[1]] = e.target.checked;
                if (pair[1] === 'wind') {
                    if (e.target.checked) {
                        syncWind3D(ThreePreview.state.windDirection !== 'off' ? ThreePreview.state.windDirection : (ThreePreview.state.lastWindDirection || '+X'), true);
                        return;
                    } else {
                        syncWind3D('off', true);
                        return;
                    }
                }
                ThreePreview.applyVisibility();
            };
        });
        document.querySelectorAll('.wind-dir-btn').forEach(function (btn) {
            btn.onclick = function () {
                var wdir = btn.getAttribute('data-wdir') || 'off';
                syncWind3D(wdir, true);
            };
        });

        // Tab 5: STAAD Preview & Manual Editor
        $('btn-staad-edit-toggle').onclick = function () {
            ensureModelGenerated();
            if (!state.staadEditMode) {
                if (typeof state.manualStdText !== 'string') {
                    state.manualStdText = state.lastResult.stdText;
                }
                state.staadEditMode = true;
            } else {
                state.staadEditMode = false;
            }
            renderStaadPreview();
            scheduleAutosave();
        };
        $('staad-code-editor').oninput = function (e) {
            state.manualStdText = e.target.value;
            updateStaadEditStats(state.manualStdText);
            scheduleAutosave();
        };
        $('btn-staad-revert').onclick = function () {
            showModal(
                'Revert to Auto-Generated .STD?',
                '<p>This will discard your manual edits in the STAAD command editor and restore the auto-generated commands from your current structural inputs.</p>',
                [
                    { label: 'Cancel', cls: 'btn' },
                    {
                        label: 'Revert to Auto-Generated',
                        cls: 'btn btn-danger',
                        onClick: function () {
                            state.manualStdText = null;
                            state.staadEditMode = false;
                            ensureModelGenerated();
                            renderStaadPreview();
                            scheduleAutosave();
                            showToast('Reverted to auto-generated STAAD commands.', 'info');
                        }
                    }
                ]
            );
        };
        $('btn-staad-regen').onclick = function () {
            if (typeof state.manualStdText === 'string') {
                showModal(
                    'Manual .STD Edits Detected',
                    '<p>You have manual edits active in the STAAD editor. Do you want to overwrite them with a freshly generated .STD from the model inputs?</p>',
                    [
                        { label: 'Keep My Manual Edits', cls: 'btn' },
                        {
                            label: 'Overwrite & Regenerate',
                            cls: 'btn btn-primary',
                            onClick: function () {
                                state.manualStdText = null;
                                state.staadEditMode = false;
                                doGenerate();
                            }
                        }
                    ]
                );
                return;
            }
            doGenerate();
        };
        $('btn-staad-copy').onclick = function () {
            ensureModelGenerated();
            FileManager.copyText(getActiveStdText()).then(function (ok) {
                showToast(ok ? 'Copied STAAD commands to clipboard.' : 'Clipboard copy blocked by browser.', ok ? 'success' : 'warning');
            });
        };
        $('staad-search-input').oninput = function () { state.searchIdx = -1; renderStaadPreview(); };
        $('btn-staad-search-next').onclick = function () { jumpSearchMatch(1); };
        $('btn-staad-search-prev').onclick = function () { jumpSearchMatch(-1); };

        // Tab 9 & 10: Folder pick & clear & HTML report
        $('btn-pick-folder').onclick = pickOutputFolder;
        $('btn-pick-folder-json').onclick = pickOutputFolder;
        $('btn-clear-folder').onclick = function () {
            confirmClear('Clear Output Folder?', 'Do you want to clear the selected destination folder and revert to standard browser downloads?', function () {
                FileManager.clearFolder();
                updateFolderUI();
                showToast('Cleared output folder — using standard browser downloads.', 'info');
            });
        };
        $('btn-export-html-report').onclick = function () {
            ensureModelGenerated();
            var html = FileManager.buildHtmlReport(state.project, state.lastResult);
            var fn = FileManager.sanitizeFilename((state.project.projectName || 'staad_summary') + '_report', 'report', '.html');
            FileManager.downloadBlob(fn, html, 'text/html;charset=utf-8');
            showToast('Downloaded HTML report (open and print to PDF).', 'success');
        };

        // Tab 10: Save / Load JSON
        $('btn-save-json-download').onclick = function () { saveProjectJson('auto'); };
        $('btn-save-json-folder').onclick = function () { saveProjectJson('folder'); };
        var jsonDrop = $('json-dropzone');
        var jsonInput = $('json-file-input');
        jsonDrop.onclick = function () { jsonInput.click(); };
        jsonInput.onchange = function () { if (jsonInput.files[0]) handleJsonFile(jsonInput.files[0]); };
        jsonDrop.ondragover = function (e) { e.preventDefault(); jsonDrop.classList.add('dragover'); };
        jsonDrop.ondragleave = function () { jsonDrop.classList.remove('dragover'); };
        jsonDrop.ondrop = function (e) {
            e.preventDefault(); jsonDrop.classList.remove('dragover');
            if (e.dataTransfer.files[0]) handleJsonFile(e.dataTransfer.files[0]);
        };

        $('btn-save-localstorage').onclick = function () {
            try {
                persistNow();
                showToast('Snapshot saved to browser storage.', 'success');
            } catch (e) { showToast('Could not save snapshot: ' + e.message, 'warning'); }
        };
        $('btn-load-localstorage').onclick = function () {
            var restored = loadPersistedState();
            if (!restored) { showToast('No browser snapshot found.', 'warning'); return; }
            _isRestoring = true;
            state.project = restored.project;
            clear3DUndoStack();
            renderAllFromProject();
            _isRestoring = false;
            showToast('Snapshot restored.', 'success');
        };
        $('btn-clear-localstorage').onclick = function () {
            confirmClear('Clear Browser Snapshot?', 'Do you want to delete the saved auto-save snapshot from browser storage? Refreshing without further edits will load the default sample.', function () {
                try {
                    if (_autosaveTimer) { clearTimeout(_autosaveTimer); _autosaveTimer = null; }
                    localStorage.removeItem(LS_KEY);
                    updateLocalStorageStatus();
                    showToast('Snapshot cleared. Refreshing without further edits will load the default sample.', 'info');
                } catch (e) {}
            });
        };

        // Flush any pending autosave synchronously before refresh / tab close
        window.addEventListener('beforeunload', function () {
            if (_autosaveTimer) {
                clearTimeout(_autosaveTimer);
                _autosaveTimer = null;
                persistNow();
            }
        });

        // Keyboard shortcuts: Esc clears 3D selection (or closes open modal); Ctrl+Z / Cmd+Z undoes 3D changes
        document.addEventListener('keydown', function (e) {
            var modalEl = $('app-modal');
            var modalOpen = Boolean(modalEl && modalEl.classList.contains('open'));

            if (e.key === 'Escape' || e.key === 'Esc') {
                if (modalOpen) {
                    closeModal();
                    return;
                }
                if (state.currentTab !== 'preview-3d') return;
                if (ThreePreview.initialized) {
                    var hadSel = (ThreePreview.getSelectedItems && ThreePreview.getSelectedItems().length > 0) ||
                        (ThreePreview.getSelectedNodes && ThreePreview.getSelectedNodes().length > 0) ||
                        Boolean(ThreePreview.selectedHighlight);
                    var hadBeamNodes = (ThreePreview.getBeamNodes && ThreePreview.getBeamNodes().length > 0);
                    var hadNodes = (ThreePreview.getPickedNodes && ThreePreview.getPickedNodes().length > 0);
                    var hadMeasure = Boolean(ThreePreview.hasMeasure && ThreePreview.hasMeasure());
                    var curMode = (ThreePreview.state && ThreePreview.state.interactionMode) || 'inspect';
                    var nonInspectActive = (curMode !== 'inspect') ||
                        ['tool-multi', 'tool-sel-node', 'tool-delete', 'tool-delete-slab', 'tool-pick-beam', 'tool-ortho-beam', 'tool-pick-nodes', 'tool-measure', 'btn-sel-duplicates'].some(function (id) {
                            var btn = $(id);
                            return Boolean(btn && (btn.classList.contains('active') || btn.classList.contains('multi-active') || btn.classList.contains('danger-active')));
                        });
                    if (hadSel || hadBeamNodes || hadNodes || hadMeasure || nonInspectActive) {
                        e.preventDefault();
                        if (hadSel) ThreePreview.clearSelection();
                        if (hadBeamNodes && ThreePreview.clearBeamNodes) ThreePreview.clearBeamNodes();
                        if (hadNodes && ThreePreview.clearPickedNodes) ThreePreview.clearPickedNodes();
                        if (hadMeasure && ThreePreview.clearMeasure) ThreePreview.clearMeasure();
                        if (nonInspectActive && $('tool-inspect')) {
                            $('tool-inspect').click();
                        }
                        if (hadSel) renderEntityInspector(null);
                    }
                }
                return;
            }

            // Keyboard Delete key: warn before deleting selected member(s)/slab(s) in 3D preview
            if ((e.key === 'Delete' || e.key === 'Del') && state.currentTab === 'preview-3d' && !modalOpen && ThreePreview.initialized) {
                var aeDel = document.activeElement;
                if (aeDel) {
                    var tagDel = (aeDel.tagName || '').toUpperCase();
                    if (tagDel === 'INPUT' || tagDel === 'TEXTAREA' || tagDel === 'SELECT' || aeDel.isContentEditable) return;
                }
                var selDel = ThreePreview.getSelectedItems ? ThreePreview.getSelectedItems() : [];
                if (selDel.length > 0) {
                    e.preventDefault();
                    var dCols = selDel.filter(function (x) { return x.type === 'Member' && x.kind === 'column'; }).length;
                    var dBeams = selDel.filter(function (x) { return x.type === 'Member' && x.kind !== 'column'; }).length;
                    var dSlabs = selDel.filter(function (x) { return x.type === 'Plate'; }).length;
                    var dParts = [];
                    if (dCols > 0) dParts.push(dCols + ' column(s)');
                    if (dBeams > 0) dParts.push(dBeams + ' beam(s)');
                    if (dSlabs > 0) dParts.push(dSlabs + ' slab(s)');
                    var stackChk = Boolean(dCols > 0 && $('opt-delete-col-stack') && $('opt-delete-col-stack').checked);
                    var previewIds = selDel.slice(0, 12).map(function (x) { return '#' + x.id; }).join(', ') + (selDel.length > 12 ? (' +' + (selDel.length - 12) + ' more') : '');
                    showModal(
                        'Confirm Delete Selected Item(s)',
                        '<div style="font-size:12.5px;line-height:1.55;">' +
                            '<div class="alert alert-warning mb-2"><div>⚠️</div><div>Are you sure you want to delete <strong>' + escHtml(dParts.join(', ')) + '</strong> (' + escHtml(previewIds) + ')?' +
                            (stackChk ? '<br><strong>Note:</strong> "Remove full column stack" is checked — entire column stories will be deleted.' : '') +
                            '</div></div>' +
                            '<span class="text-muted" style="font-size:11.5px;">You can undo this anytime with <strong>Ctrl+Z</strong> or the Undo button.</span>' +
                        '</div>',
                        [
                            { label: 'Cancel', cls: 'btn' },
                            {
                                label: 'Yes, Delete',
                                cls: 'btn btn-danger',
                                onClick: function () {
                                    if ($('btn-remove-selected') && !$('btn-remove-selected').disabled) {
                                        $('btn-remove-selected').click();
                                    }
                                }
                            }
                        ]
                    );
                }
                return;
            }

            if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
            if (!e.key || e.key.toLowerCase() !== 'z') return;
            if (state.currentTab !== 'preview-3d') return;
            if (modalOpen) return;
            var ae = document.activeElement;
            if (ae) {
                var tag = (ae.tagName || '').toUpperCase();
                if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || ae.isContentEditable) return;
            }
            if (Array.isArray(state.undoStack3D) && state.undoStack3D.length > 0) {
                e.preventDefault();
                perform3DUndo();
            }
        });

        // Modal drag-to-move (pointer events) + double-click header to re-center
        var modalHeader = $('app-modal-header');
        var modalBox = $('app-modal-box');
        if (modalHeader && modalBox) {
            var dragState = null;
            modalHeader.addEventListener('pointerdown', function (e) {
                if (e.button !== 0) return;
                if (e.target && e.target.closest('button, input, select, textarea, a')) return;
                var rect = modalBox.getBoundingClientRect();
                dragState = {
                    startX: e.clientX,
                    startY: e.clientY,
                    origLeft: rect.left,
                    origTop: rect.top,
                    width: rect.width
                };
                modalHeader.classList.add('dragging');
                e.preventDefault();
            });
            window.addEventListener('pointermove', function (e) {
                if (!dragState) return;
                var dx = e.clientX - dragState.startX;
                var dy = e.clientY - dragState.startY;
                var minLeft = Math.min(8, -(dragState.width - 140));
                var maxLeft = Math.max(8, window.innerWidth - 140);
                var maxTop = Math.max(8, window.innerHeight - 52);
                var newLeft = Math.max(minLeft, Math.min(maxLeft, dragState.origLeft + dx));
                var newTop = Math.max(8, Math.min(maxTop, dragState.origTop + dy));
                modalBox.style.left = Math.round(newLeft) + 'px';
                modalBox.style.top = Math.round(newTop) + 'px';
            });
            window.addEventListener('pointerup', function () {
                if (!dragState) return;
                dragState = null;
                modalHeader.classList.remove('dragging');
            });
            modalHeader.addEventListener('dblclick', function (e) {
                if (e.target && e.target.closest('button')) return;
                centerModalBox();
            });
        }

        // Modal close
        $('modal-close-x').onclick = closeModal;
        $('app-modal').onclick = function (e) { if (e.target === $('app-modal')) closeModal(); };

        // ---- IS 875 (Part 3): 2015 WIND LOAD GENERATOR ----
        function getWindCalc() {
            if (!state.project.loadings) state.project.loadings = {};
            if (!state.project.loadings.wind) state.project.loadings.wind = { items: [] };
            if (!state.project.loadings.wind.calc && typeof WindLoadGenerator !== 'undefined') {
                state.project.loadings.wind.calc = WindLoadGenerator.createBlankConfig();
            }
            return state.project.loadings.wind.calc || {};
        }

        function setNullableNum(el, val) {
            if (!el || document.activeElement === el) return;
            el.value = (val === null || val === undefined || val === '') ? '' : String(val);
        }

        function renderWindLoadCalc() {
            if (typeof WindLoadGenerator === 'undefined' || !$('wl-enabled')) return;
            var wc = getWindCalc();
            $('wl-enabled').checked = Boolean(wc.enabled);
            setNullableNum($('wl-vb'), wc.vb);
            $('wl-terrain').value = String(wc.terrainCat || 2);
            $('wl-struct-type').value = wc.structureType || 'rcc_building';
            setNullableNum($('wl-gl'), wc.groundLevel);
            setNullableNum($('wl-k1'), wc.k1);
            setNullableNum($('wl-k2-override'), wc.k2Override);
            setNullableNum($('wl-k3'), wc.k3);
            setNullableNum($('wl-k4'), wc.k4);
            setNullableNum($('wl-kd'), wc.kd);
            setNullableNum($('wl-ka'), wc.ka);
            setNullableNum($('wl-kc'), wc.kc);
            $('wl-enclosure').value = wc.enclosure || 'enclosed';
            setNullableNum($('wl-cpi-abs'), WindLoadGenerator.getCpiMagnitude(wc));
            $('wl-cpi-abs').disabled = (wc.enclosure !== 'custom');
            $('wl-interval-mode').value = wc.intervalMode || 'storey';
            setNullableNum($('wl-custom-interval'), wc.customIntervalM);
            $('wl-custom-interval').disabled = (wc.intervalMode !== 'custom');
            $('wl-case-mode').value = wc.caseMode || '8case';
            setNullableNum($('wl-start-case'), wc.startLoadCase);
            $('wl-dir-px').checked = wc.dirPosX !== false;
            $('wl-dir-nx').checked = wc.dirNegX !== false;
            $('wl-dir-pz').checked = wc.dirPosZ !== false;
            $('wl-dir-nz').checked = wc.dirNegZ !== false;
            $('wl-inc-parapet').checked = Boolean(wc.includeParapet);
            setNullableNum($('wl-parapet-h'), wc.parapetHeightM);
            setNullableNum($('wl-parapet-cf'), wc.parapetCf);
            $('wl-inc-roof-uplift').checked = Boolean(wc.includeRoofUplift);
            $('wl-roof-type').value = wc.roofType || 'flat';
            setNullableNum($('wl-cpe-wx'), wc.cpeWindwardX);
            setNullableNum($('wl-cpe-lx'), wc.cpeLeewardX);
            setNullableNum($('wl-cpe-sx'), wc.cpeSideX);
            setNullableNum($('wl-cpe-wz'), wc.cpeWindwardZ);
            setNullableNum($('wl-cpe-lz'), wc.cpeLeewardZ);
            setNullableNum($('wl-cpe-sz'), wc.cpeSideZ);
            setNullableNum($('wl-cpe-roof'), wc.cpeRoofUplift);

            ensureModelGenerated();
            var res = (state.lastResult && state.lastResult.model && state.lastResult.model.windSummary)
                ? state.lastResult.model.windSummary
                : WindLoadGenerator.compute(state.project, state.lastResult ? state.lastResult.model : null);

            var vBox = $('wl-validation-box');
            if (vBox) {
                var msgs = [];
                (res.errors || []).forEach(function (m) {
                    msgs.push('<div class="alert alert-error" style="margin-bottom:4px;"><div>⛔</div><div>' + escHtml(m) + '</div></div>');
                });
                (res.warnings || []).forEach(function (m) {
                    msgs.push('<div class="alert alert-warning" style="margin-bottom:4px;"><div>⚠️</div><div>' + escHtml(m) + '</div></div>');
                });
                if (res.valid && !wc.enabled) {
                    msgs.push('<div class="alert alert-warning" style="margin-bottom:4px;align-items:center;justify-content:space-between;gap:10px;"><div style="display:flex;gap:8px;align-items:center;"><span>⚠️</span><span><strong>Wind pressure is calculated, but NOT applied to the STAAD model yet.</strong> Check <em>Apply Wind Load Cases in .STD</em> above (or click the button) to add <code>LOAD ' + (wc.startLoadCase || 3) + '…</code> commands.</span></div><button type="button" class="btn btn-sm btn-primary" id="btn-wl-quick-enable" style="white-space:nowrap;">Enable &amp; Apply</button></div>');
                } else if (res.enabled && res.cases && res.cases.length > 0) {
                    var cFirst = res.cases[0].num;
                    var cLast = res.cases[res.cases.length - 1].num;
                    msgs.push('<div class="alert alert-success" style="margin-bottom:4px;align-items:center;justify-content:space-between;gap:10px;"><div style="display:flex;gap:8px;align-items:center;"><span>✓</span><span><strong>Applied to STAAD model:</strong> <code>LOAD ' + cFirst + '–' + cLast + '</code> (' + res.cases.length + ' wind load cases emitted to <code>.STD</code>).</span></div><div class="btn-group"><button type="button" class="btn btn-sm" id="btn-wl-jump-std" style="white-space:nowrap;">View in .STD</button><button type="button" class="btn btn-sm btn-primary" id="btn-wl-quick-3d" style="white-space:nowrap;">Preview in 3D</button></div></div>');
                }
                vBox.innerHTML = msgs.join('');
                var qEn = $('btn-wl-quick-enable');
                if (qEn) qEn.onclick = function () {
                    wc.enabled = true;
                    state.manualStdText = null;
                    state.staadEditMode = false;
                    scheduleAutosave();
                    renderWindLoadCalc();
                    showToast('Wind Load cases enabled and applied to the STAAD model.', 'success');
                };
                var qStd = $('btn-wl-jump-std');
                if (qStd) qStd.onclick = function () { switchTab('staad-preview'); };
                var q3d = $('btn-wl-quick-3d');
                if (q3d) q3d.onclick = function () {
                    switchTab('preview-3d');
                    if (typeof window.__syncWind3D === 'function') window.__syncWind3D('+X', true);
                };
            }

            if (res.dims) {
                $('wl-kpi-dims').textContent = res.dims.lengthXM + ' × ' + res.dims.widthZM + ' × ' + res.dims.heightM + ' m';
                $('wl-kpi-faces').textContent = 'Cols: −X:' + res.faceCounts.minX + ' +X:' + res.faceCounts.maxX + ' −Z:' + res.faceCounts.minZ + ' +Z:' + res.faceCounts.maxZ;
                $('wl-ratio-x').textContent = '(h/w=' + res.dims.hwX + ', l/w=' + res.dims.lwX + ')';
                $('wl-ratio-z').textContent = '(h/w=' + res.dims.hwZ + ', l/w=' + res.dims.lwZ + ')';
            } else {
                $('wl-kpi-dims').textContent = '—';
                $('wl-kpi-faces').textContent = 'Generate model first';
                $('wl-ratio-x').textContent = '';
                $('wl-ratio-z').textContent = '';
            }
            if (res.cpe && res.cpe.x) {
                $('wl-cpe-wx').placeholder = String(res.cpe.x.windward);
                $('wl-cpe-lx').placeholder = String(res.cpe.x.leeward);
                $('wl-cpe-sx').placeholder = String(res.cpe.x.side);
                $('wl-cpe-wz').placeholder = String(res.cpe.z.windward);
                $('wl-cpe-lz').placeholder = String(res.cpe.z.leeward);
                $('wl-cpe-sz').placeholder = String(res.cpe.z.side);
                $('wl-cpe-roof').placeholder = String(res.cpe.roofUplift);
            }
            if (res.peak && res.valid) {
                $('wl-kpi-k2').textContent = res.peak.k2.toFixed(4);
                $('wl-kpi-vz').textContent = res.peak.vz.toFixed(2) + ' m/s';
                $('wl-kpi-pz').textContent = res.peak.pzKn.toFixed(4) + ' kN/m²';
                $('wl-kpi-pd').textContent = res.peak.pdKn.toFixed(4) + ' kN/m²';
                $('wl-kpi-pd-sub').textContent = res.peak.minApplied ? '0.70·pz minimum governing' : 'Kd·Ka·Kc·pz governing';
            } else {
                $('wl-kpi-k2').textContent = '—';
                $('wl-kpi-vz').textContent = '—';
                $('wl-kpi-pz').textContent = '—';
                $('wl-kpi-pd').textContent = '—';
            }

            var pBody = document.querySelector('#wl-profile-table tbody');
            if (pBody) {
                var prof = res.profile || [];
                $('wl-profile-count').textContent = prof.length + ' level(s)';
                if (prof.length === 0) {
                    pBody.innerHTML = '<tr><td colspan="7" class="text-muted">Enter Basic Wind Speed (Vb) and Ground Level (GL) to compute the wind pressure profile.</td></tr>';
                } else {
                    pBody.innerHTML = prof.map(function (p) {
                        return '<tr><td>' + p.heightM.toFixed(2) + '</td><td>' + p.k2.toFixed(4) + '</td><td>' + p.vz.toFixed(2) + '</td><td>' + p.pzKn.toFixed(4) + '</td><td>' + p.pdRawKn.toFixed(4) + '</td><td><strong>' + p.pdKn.toFixed(4) + '</strong></td><td>' + (p.minApplied ? '<span class="tag tag-amber">0.70·pz Min</span>' : '<span class="tag tag-blue">Kd·Ka·Kc·pz</span>') + '</td></tr>';
                    }).join('');
                }
            }

            var cBody = document.querySelector('#wl-cases-table tbody');
            if (cBody) {
                var cases = res.cases || [];
                if (cases.length === 0) {
                    cBody.innerHTML = '<tr><td colspan="7" class="text-muted">Enable Wind Load and supply required inputs to generate STAAD <code>LOAD</code> cases.</td></tr>';
                } else {
                    cBody.innerHTML = cases.map(function (c) {
                        return '<tr><td><strong>LOAD ' + c.num + '</strong></td><td>' + escHtml(c.title) + '</td><td>' + c.cNet.minX + ' / ' + c.cNet.maxX + '</td><td>' + c.cNet.minZ + ' / ' + c.cNet.maxZ + '</td><td><strong>' + c.totalFXKn.toFixed(2) + '</strong></td><td><strong>' + c.totalFZKn.toFixed(2) + '</strong></td><td>' + (c.roofUpliftKnM2 > 0 ? ('+' + c.roofUpliftKnM2.toFixed(3)) : '—') + '</td></tr>';
                    }).join('');
                }
                // Show custom 3D Wind loads with delete buttons
                var wCustomItems = (state.project.loadings && state.project.loadings.wind && Array.isArray(state.project.loadings.wind.items)) ? state.project.loadings.wind.items : [];
                if (wCustomItems.length > 0) {
                    var wlLu = state.project.lengthUnit || 'METER';
                    var wlFu = state.project.forceUnit || 'KN';
                    var wlLs = Geometry.unitShort(wlLu), wlFs = Geometry.forceShort(wlFu);
                    var wlLF = (wlLu === 'MILLIMETER') ? 1000 : 1, wlFF = Geometry.forceFactor('KN', wlFu);
                    cBody.innerHTML += wCustomItems.map(function (wi) {
                        var isNd = (wi.targetType === 'node');
                        var isPl = (wi.targetType === 'plate');
                        var valS = '';
                        var tagS = '';
                        if (isNd) {
                            var wlMF = wlFF * (wlLu === 'MILLIMETER' ? 1000 : 1);
                            var jParts = [];
                            if (Math.abs(Number(wi.fxKn) || 0) > 1e-6) jParts.push('FX ' + fmtLoadNum(Number(wi.fxKn) * wlFF));
                            if (Math.abs(Number(wi.fyKn) || 0) > 1e-6) jParts.push('FY ' + fmtLoadNum(Number(wi.fyKn) * wlFF));
                            if (Math.abs(Number(wi.fzKn) || 0) > 1e-6) jParts.push('FZ ' + fmtLoadNum(Number(wi.fzKn) * wlFF));
                            if (Math.abs(Number(wi.mxKnm) || 0) > 1e-6) jParts.push('MX ' + fmtLoadNum(Number(wi.mxKnm) * wlMF));
                            if (Math.abs(Number(wi.myKnm) || 0) > 1e-6) jParts.push('MY ' + fmtLoadNum(Number(wi.myKnm) * wlMF));
                            if (Math.abs(Number(wi.mzKnm) || 0) > 1e-6) jParts.push('MZ ' + fmtLoadNum(Number(wi.mzKnm) * wlMF));
                            valS = jParts.join(' ');
                            tagS = 'JOINT LOAD · ' + ((wi.nodeKeys && wi.nodeKeys.length) || 0) + ' node';
                        } else {
                            var cf = isPl ? (wlFF / (wlLF * wlLF)) : (wi.kind === 'UNI' ? (wlFF / wlLF) : wlFF);
                            var un = isPl ? (wlFs + '/' + wlLs + '²') : (wi.kind === 'UNI' ? (wlFs + '/' + wlLs) : (wi.kind === 'UMOM' ? (wlFs + '-' + wlLs + '/' + wlLs) : wlFs));
                            valS = (Number(wi.sign) < 0 ? '-' : '+') + fmtLoadNum(Number(wi.valueKn) * cf) + ' ' + un;
                            tagS = (isPl ? ((wi.direction === 'GY') ? 'FLOOR/ONEWAY ' : 'Plate PR ') : ('Member ' + escHtml(wi.kind || 'UNI') + ' ')) + escHtml(wi.direction || '') + ' · ' + ((wi.geomKeys && wi.geomKeys.length) || 0) + ' elem';
                        }
                        return '<tr style="background:#f8fafc;">' +
                            '<td><strong>' + (wi.windCaseNum === 'all' ? 'ALL WL' : ('LOAD ' + wi.windCaseNum)) + '</strong></td>' +
                            '<td colspan="4">' + escHtml(wi.label || 'Custom Wind') + ' <span class="text-muted" style="font-size:11px;">(3D ' + tagS + ')</span></td>' +
                            '<td><strong>' + valS + '</strong></td>' +
                            '<td><button type="button" class="btn btn-sm btn-danger" style="padding:1px 6px;font-size:11px;" data-del-custom-load="' + escHtml(wi.id) + '" data-del-load-case="wind" title="Delete custom wind load">✕</button></td>' +
                        '</tr>';
                    }).join('');
                    bindDeleteCustomLoadButtons(cBody);
                }
            }
        }
        _renderWindLoadCalc = renderWindLoadCalc;

        function bindWindChange(id, key, type) {
            var el = $(id);
            if (!el) return;
            var handler = function (ev) {
                if (ev && ev.type === 'input' && type === 'num' && el.validity && el.validity.badInput) {
                    return; // Allow typing '-', '-.', or partial decimals without resetting the field
                }
                var wc = getWindCalc();
                if (type === 'bool') wc[key] = el.checked;
                else if (type === 'int') {
                    if (ev && ev.type === 'input' && el.value === '') return;
                    wc[key] = el.value === '' ? null : parseInt(el.value, 10);
                } else if (type === 'num') {
                    if (el.value === '') {
                        if (ev && ev.type === 'input') return;
                        wc[key] = null;
                    } else {
                        var parsed = Number(el.value);
                        if (!isFinite(parsed)) return;
                        wc[key] = parsed;
                    }
                } else wc[key] = el.value;
                state.manualStdText = null;
                state.staadEditMode = false;
                if (key === 'enclosure' && wc.enclosure !== 'custom') {
                    wc.cpiAbs = WindLoadGenerator.getCpiMagnitude(wc);
                }
                scheduleAutosave();
                renderWindLoadCalc();
                if (state.currentTab === 'staad-preview') renderStaadPreview();
            };
            el.addEventListener('change', handler);
            if (el.tagName === 'INPUT' && el.type === 'number') el.addEventListener('input', handler);
        }
        bindWindChange('wl-enabled', 'enabled', 'bool');
        bindWindChange('wl-vb', 'vb', 'num');
        bindWindChange('wl-terrain', 'terrainCat', 'int');
        bindWindChange('wl-struct-type', 'structureType', 'str');
        bindWindChange('wl-gl', 'groundLevel', 'num');
        bindWindChange('wl-k1', 'k1', 'num');
        bindWindChange('wl-k2-override', 'k2Override', 'num');
        bindWindChange('wl-k3', 'k3', 'num');
        bindWindChange('wl-k4', 'k4', 'num');
        bindWindChange('wl-kd', 'kd', 'num');
        bindWindChange('wl-ka', 'ka', 'num');
        bindWindChange('wl-kc', 'kc', 'num');
        bindWindChange('wl-enclosure', 'enclosure', 'str');
        bindWindChange('wl-cpi-abs', 'cpiAbs', 'num');
        bindWindChange('wl-interval-mode', 'intervalMode', 'str');
        bindWindChange('wl-custom-interval', 'customIntervalM', 'num');
        bindWindChange('wl-case-mode', 'caseMode', 'str');
        bindWindChange('wl-start-case', 'startLoadCase', 'int');
        bindWindChange('wl-dir-px', 'dirPosX', 'bool');
        bindWindChange('wl-dir-nx', 'dirNegX', 'bool');
        bindWindChange('wl-dir-pz', 'dirPosZ', 'bool');
        bindWindChange('wl-dir-nz', 'dirNegZ', 'bool');
        bindWindChange('wl-inc-parapet', 'includeParapet', 'bool');
        bindWindChange('wl-parapet-h', 'parapetHeightM', 'num');
        bindWindChange('wl-parapet-cf', 'parapetCf', 'num');
        bindWindChange('wl-inc-roof-uplift', 'includeRoofUplift', 'bool');
        bindWindChange('wl-roof-type', 'roofType', 'str');
        bindWindChange('wl-cpe-wx', 'cpeWindwardX', 'num');
        bindWindChange('wl-cpe-lx', 'cpeLeewardX', 'num');
        bindWindChange('wl-cpe-sx', 'cpeSideX', 'num');
        bindWindChange('wl-cpe-wz', 'cpeWindwardZ', 'num');
        bindWindChange('wl-cpe-lz', 'cpeLeewardZ', 'num');
        bindWindChange('wl-cpe-sz', 'cpeSideZ', 'num');
        bindWindChange('wl-cpe-roof', 'cpeRoofUplift', 'num');

        if ($('btn-wl-load-ref')) {
            $('btn-wl-load-ref').onclick = function () {
                var pLv = (state.project.levels || []).find(function (l) { return l.category === 'plinth' && l.enabled && l.elevation !== null; });
                var gl = pLv ? Number(pLv.elevation) : 0.0;
                state.project.loadings.wind.calc = WindLoadGenerator.createReferenceConfig(gl);
                state.manualStdText = null;
                state.staadEditMode = false;
                scheduleAutosave();
                renderWindLoadCalc();
                showToast('Loaded IS 875:2015 reference values (Vb = 44 m/s, Cat 2, GL = ' + gl + ').', 'success');
            };
        }
        if ($('btn-wl-sync-gl')) {
            $('btn-wl-sync-gl').onclick = function () {
                var pLv = (state.project.levels || []).find(function (l) { return l.category === 'plinth' && l.enabled && l.elevation !== null; });
                var fLv = (state.project.levels || []).find(function (l) { return l.category === 'founding' && l.enabled && l.elevation !== null; });
                var wc = getWindCalc();
                wc.groundLevel = pLv ? Number(pLv.elevation) : (fLv ? Number(fLv.elevation) : 0.0);
                scheduleAutosave();
                renderWindLoadCalc();
                showToast('Ground Level synced to ' + wc.groundLevel + ' ' + Geometry.unitShort(state.project.lengthUnit) + '.', 'info');
            };
        }
        if ($('btn-wl-clear')) {
            $('btn-wl-clear').onclick = function () {
                confirmClear('Clear Wind Load Settings?', 'Do you want to delete all entered IS 875:2015 Wind Load parameters and Cpe overrides?', function () {
                    state.project.loadings.wind.calc = WindLoadGenerator.createBlankConfig();
                    state.manualStdText = null;
                    scheduleAutosave();
                    renderWindLoadCalc();
                    showToast('Wind Load settings cleared.', 'info');
                });
            };
        }
        if ($('btn-wl-preview-3d')) {
            $('btn-wl-preview-3d').onclick = function () {
                switchTab('preview-3d');
                if (typeof window.__syncWind3D === 'function') window.__syncWind3D('+X', true);
            };
        }
        if ($('btn-wl-export-xls')) {
            $('btn-wl-export-xls').onclick = function () {
                ensureModelGenerated();
                var res = state.lastResult && state.lastResult.model && state.lastResult.model.windSummary;
                if (!res || !res.valid) { showToast('Complete required Wind Load inputs before exporting.', 'warning'); return; }
                var xml = WindLoadGenerator.buildExcelReport(res, state.project);
                var blob = new Blob([xml], { type: 'application/vnd.ms-excel;charset=utf-8' });
                var a = document.createElement('a');
                a.href = URL.createObjectURL(blob);
                a.download = ((state.project.projectName || 'staad_model').replace(/[^a-z0-9_-]/gi, '_')) + '_wind_report.xls';
                document.body.appendChild(a);
                a.click();
                setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
                showToast('Downloaded Excel Wind Load calculation report (.xls).', 'success');
            };
        }
        if ($('btn-wl-export-pdf')) {
            $('btn-wl-export-pdf').onclick = function () {
                ensureModelGenerated();
                var res = state.lastResult && state.lastResult.model && state.lastResult.model.windSummary;
                if (!res || !res.valid) { showToast('Complete required Wind Load inputs before printing.', 'warning'); return; }
                var html = WindLoadGenerator.buildPrintHtml(res, state.project);
                var w = window.open('', '_blank');
                if (w && w.document) {
                    w.document.open();
                    w.document.write(html);
                    w.document.close();
                } else {
                    var blob = new Blob([html], { type: 'text/html;charset=utf-8' });
                    var a = document.createElement('a');
                    a.href = URL.createObjectURL(blob);
                    a.download = ((state.project.projectName || 'staad_model').replace(/[^a-z0-9_-]/gi, '_')) + '_wind_report.html';
                    document.body.appendChild(a);
                    a.click();
                    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
                    showToast('Saved printable HTML report (open and Print → Save as PDF).', 'info');
                }
            };
        }

        // ---- IS 1893:2016 SEISMIC LOAD GENERATOR + LOAD COMB + PERFORM ANALYSIS ----
        function getSeismicCalc() {
            if (!state.project.loadings) state.project.loadings = {};
            if (!state.project.loadings.seismic) state.project.loadings.seismic = { items: [] };
            if (!state.project.loadings.seismic.calc && typeof SeismicLoadGenerator !== 'undefined') {
                state.project.loadings.seismic.calc = SeismicLoadGenerator.createBlankConfig();
            }
            return state.project.loadings.seismic.calc || {};
        }

        function renderSeismicLoadCalc() {
            if (typeof SeismicLoadGenerator === 'undefined' || !$('eq-enabled')) return;
            var sc = getSeismicCalc();
            $('eq-enabled').checked = Boolean(sc.enabled);
            $('eq-zone').value = sc.zone || 'II';
            setNullableNum($('eq-imp'), sc.importanceFactor);
            setNullableNum($('eq-r'), sc.responseReduction);
            $('eq-soil').value = String(sc.soilType || 2);
            setNullableNum($('eq-damp'), sc.damping);
            $('eq-comb-method').value = sc.combMethod || 'SRSS';
            setNullableNum($('eq-cutoff'), sc.cutOffModes);
            setNullableNum($('eq-start-case'), sc.startLoadCase);
            $('eq-ll-mass-mode').value = sc.llMassMode || 'auto';
            setNullableNum($('eq-ll-mass-custom'), sc.llMassCustom);
            $('eq-ll-mass-custom').disabled = (sc.llMassMode !== 'custom');
            setNullableNum($('eq-scale-global'), sc.scaleGlobal);
            $('eq-inc-vert').checked = sc.includeVerticalY !== false;
            setNullableNum($('eq-ov-x'), sc.scaleOverrideX);
            setNullableNum($('eq-ov-z'), sc.scaleOverrideZ);
            setNullableNum($('eq-ov-y'), sc.scaleOverrideY);
            $('eq-inc-combs').checked = Boolean(sc.includeLoadCombs);
            setNullableNum($('eq-comb-start'), sc.combStartNum);
            setNullableNum($('eq-uplift-f'), sc.seismicUpliftFactor);
            $('eq-inc-service').checked = sc.includeServiceComb !== false;
            $('eq-perform-analysis').checked = Boolean(sc.performAnalysis);

            var f = SeismicLoadGenerator.computeFactors(sc);
            $('eq-auto-x').textContent = String(f.autoX);
            $('eq-auto-z').textContent = String(f.autoZ);
            $('eq-auto-y').textContent = String(f.autoY);

            ensureModelGenerated();
            var sr = state.lastResult && state.lastResult.model && state.lastResult.model.seismicSummary;
            var grps = (state.lastResult && state.lastResult.model && state.lastResult.model.groups && state.lastResult.model.groups.floorGroups) || [];
            var badge = $('eq-summary-badge');
            var body = $('eq-summary-body');
            if (!badge || !body) return;

            var parts = [];
            if (sr && sr.enabled) {
                badge.textContent = 'Enabled (' + sr.cases.length + ' cases' + (sr.combCount > 0 ? (', ' + sr.combCount + ' combs') : '') + ')';
                badge.className = 'tag tag-green';
                parts.push('<div><strong>FLOOR Groups for <code>LOAD R1</code>:</strong> ' + (grps.length ? grps.map(function (g) { return '<code>' + escHtml(g.name) + '</code> (' + g.ids.length + ' beams)'; }).join(', ') : '<em>None</em>') + '</div>');
                parts.push('<div style="margin-top:5px;"><strong>Response Spectrum Cases:</strong> ' + sr.cases.map(function (c) { return '<code>LOAD ' + c.num + ' ' + c.title + '</code> (factor = <strong>' + c.factor + '</strong>)'; }).join(' · ') + '</div>');
            } else {
                badge.textContent = (sr && (sr.combCount > 0 || sr.performAnalysis)) ? 'Combs / Analysis Only' : 'Disabled';
                badge.className = (sr && (sr.combCount > 0 || sr.performAnalysis)) ? 'tag tag-blue' : 'tag tag-slate';
                parts.push('<div>Seismic Response Spectrum cases are disabled. Toggle the checkbox above to apply <code>FLOOR</code> groups, <code>CUT OFF MODE SHAPE</code>, <code>LOAD R1</code>, and <code>LOAD 11–13</code>.</div>');
            }
            if (sr && sr.combCount > 0) {
                parts.push('<div style="margin-top:5px;"><strong>LOAD COMB Matrix:</strong> <strong>' + sr.combCount + '</strong> combinations generated starting at <code>LOAD COMB ' + (sc.combStartNum || 20) + '</code>.</div>');
            }
            if (sr && sr.performAnalysis) {
                parts.push('<div style="margin-top:5px;"><strong>Analysis Command:</strong> <code>PERFORM ANALYSIS PRINT STATICS CHECK</code> will be emitted before <code>FINISH</code>.</div>');
            }
            body.innerHTML = parts.join('');
        }
        _renderSeismicLoadCalc = renderSeismicLoadCalc;

        function bindSeisChange(id, key, type) {
            var el = $(id);
            if (!el) return;
            var handler = function (ev) {
                if (ev && ev.type === 'input' && type === 'num' && el.validity && el.validity.badInput) {
                    return; // Allow typing '-', '-.', or partial decimals without resetting the field
                }
                var sc = getSeismicCalc();
                if (type === 'bool') sc[key] = el.checked;
                else if (type === 'int') {
                    if (ev && ev.type === 'input' && el.value === '') return;
                    sc[key] = el.value === '' ? null : parseInt(el.value, 10);
                } else if (type === 'num') {
                    if (el.value === '') {
                        if (ev && ev.type === 'input') return;
                        sc[key] = null;
                    } else {
                        var parsed = Number(el.value);
                        if (!isFinite(parsed)) return;
                        sc[key] = parsed;
                    }
                } else sc[key] = el.value;
                state.manualStdText = null;
                state.staadEditMode = false;
                scheduleAutosave();
                renderSeismicLoadCalc();
                if (state.currentTab === 'staad-preview') renderStaadPreview();
            };
            el.addEventListener('change', handler);
            if (el.tagName === 'INPUT' && el.type === 'number') el.addEventListener('input', handler);
        }
        bindSeisChange('eq-enabled', 'enabled', 'bool');
        bindSeisChange('eq-zone', 'zone', 'str');
        bindSeisChange('eq-imp', 'importanceFactor', 'num');
        bindSeisChange('eq-r', 'responseReduction', 'num');
        bindSeisChange('eq-soil', 'soilType', 'int');
        bindSeisChange('eq-damp', 'damping', 'num');
        bindSeisChange('eq-comb-method', 'combMethod', 'str');
        bindSeisChange('eq-cutoff', 'cutOffModes', 'int');
        bindSeisChange('eq-start-case', 'startLoadCase', 'int');
        bindSeisChange('eq-ll-mass-mode', 'llMassMode', 'str');
        bindSeisChange('eq-ll-mass-custom', 'llMassCustom', 'num');
        bindSeisChange('eq-scale-global', 'scaleGlobal', 'num');
        bindSeisChange('eq-inc-vert', 'includeVerticalY', 'bool');
        bindSeisChange('eq-ov-x', 'scaleOverrideX', 'num');
        bindSeisChange('eq-ov-z', 'scaleOverrideZ', 'num');
        bindSeisChange('eq-ov-y', 'scaleOverrideY', 'num');
        bindSeisChange('eq-inc-combs', 'includeLoadCombs', 'bool');
        bindSeisChange('eq-comb-start', 'combStartNum', 'int');
        bindSeisChange('eq-uplift-f', 'seismicUpliftFactor', 'num');
        bindSeisChange('eq-inc-service', 'includeServiceComb', 'bool');
        bindSeisChange('eq-perform-analysis', 'performAnalysis', 'bool');

        if ($('btn-eq-load-ref')) {
            $('btn-eq-load-ref').onclick = function () {
                var sc = SeismicLoadGenerator.createBlankConfig();
                sc.enabled = true;
                sc.zone = 'II';
                sc.importanceFactor = 1.5;
                sc.responseReduction = 5.0;
                sc.soilType = 2;
                sc.damping = 0.05;
                sc.combMethod = 'SRSS';
                sc.cutOffModes = 50;
                sc.includeLoadCombs = true;
                sc.performAnalysis = true;
                state.project.loadings.seismic.calc = sc;
                state.manualStdText = null;
                state.staadEditMode = false;
                scheduleAutosave();
                renderSeismicLoadCalc();
                showToast('Loaded IS 1893:2016 Zone II SMRF defaults with LOAD COMB & PERFORM ANALYSIS.', 'success');
            };
        }
        if ($('btn-eq-clear-overrides')) {
            $('btn-eq-clear-overrides').onclick = function () {
                confirmClear('Clear Seismic Scale Overrides?', 'Do you want to delete the manual X, Z, and Y seismic scale overrides and revert to auto (Z/2)·(I/R)?', function () {
                    var sc = getSeismicCalc();
                    sc.scaleOverrideX = null;
                    sc.scaleOverrideZ = null;
                    sc.scaleOverrideY = null;
                    state.manualStdText = null;
                    scheduleAutosave();
                    renderSeismicLoadCalc();
                    showToast('Cleared manual scale overrides — using auto (Z/2)·(I/R).', 'info');
                });
            };
        }

        // ---- CUSTOM EDITABLE LOAD COMBINATIONS ----
        function getCustomCombsState() {
            if (!state.project.loadings) state.project.loadings = {};
            if (!state.project.loadings.customCombs) {
                state.project.loadings.customCombs = { useCustom: false, emit: true, items: [] };
            }
            if (!Array.isArray(state.project.loadings.customCombs.items)) {
                state.project.loadings.customCombs.items = [];
            }
            return state.project.loadings.customCombs;
        }

        function ensureCustomCombsCloned() {
            var cc = getCustomCombsState();
            if (!cc.useCustom) {
                ensureModelGenerated();
                var sr = state.lastResult && state.lastResult.model && state.lastResult.model.seismicSummary;
                var src = (sr && Array.isArray(sr.combObjects) && sr.combObjects.length > 0)
                    ? sr.combObjects
                    : ((sr && Array.isArray(sr.autoCombObjects)) ? sr.autoCombObjects : []);
                cc.items = src.map(function (c, i) {
                    return {
                        id: c.id || ('cmb_' + (i + 1) + '_' + Math.floor(Math.random() * 1000)),
                        num: Number(c.num) || (20 + i),
                        title: c.title || ('COMB ' + (20 + i)),
                        kind: c.kind || (/Serviceability/i.test(c.title || '') ? 'service' : 'strength'),
                        terms: (c.terms || []).map(function (t) {
                            return { caseNum: Number(t.caseNum) || 1, factor: Number(t.factor) || 0 };
                        })
                    };
                });
                cc.useCustom = true;
                cc.emit = true;
            }
            return cc;
        }

        function refreshAfterCombEdit(reRenderTable) {
            state.manualStdText = null;
            state.staadEditMode = false;
            ensureModelGenerated();
            scheduleAutosave();
            if (reRenderTable) renderLoadCombs();
            else {
                var sr = state.lastResult && state.lastResult.model && state.lastResult.model.seismicSummary;
                if ($('lc-total-count')) $('lc-total-count').textContent = String((getCustomCombsState().items || []).length);
                if ($('lc-source-badge')) {
                    $('lc-source-badge').textContent = 'Custom Edited';
                    $('lc-source-badge').className = 'tag tag-amber';
                }
                if (sr && typeof _renderConcreteDesign === 'function') _renderConcreteDesign();
            }
            if (typeof _renderSeismicLoadCalc === 'function') _renderSeismicLoadCalc();
            if (state.currentTab === 'staad-preview') renderStaadPreview();
        }

        function renderLoadCombs() {
            if (!$('lc-table')) return;
            ensureModelGenerated();
            var cc = getCustomCombsState();
            var model = state.lastResult && state.lastResult.model;
            var sr = model && model.seismicSummary;
            var wr = model && model.windSummary;
            var lr = model && model.loadingsSummary;

            // Populate Available Load Cases strip
            var avail = [];
            if (lr && lr.enabled) avail.push('<code>1</code> Dead (DL)');
            if (lr && lr.live && lr.live.enabled) avail.push('<code>2</code> Live (LL)');
            if (wr && wr.enabled && Array.isArray(wr.cases) && wr.cases.length > 0) {
                avail.push('<code>' + wr.cases[0].num + '–' + wr.cases[wr.cases.length - 1].num + '</code> Wind (' + wr.cases.length + ' cases)');
            }
            if (sr && sr.enabled && Array.isArray(sr.cases) && sr.cases.length > 0) {
                avail.push(sr.cases.map(function (c) { return '<code>' + c.num + '</code> ' + escHtml(c.title); }).join(', '));
            }
            var trAvail = model && model.temperatureSummary;
            if (trAvail && trAvail.enabled && Array.isArray(trAvail.cases) && trAvail.cases.length > 0) {
                avail.push(trAvail.cases.map(function (c) { return '<code>' + c.num + '</code> ' + escHtml(c.title); }).join(', '));
            }
            if ($('lc-avail-cases')) {
                $('lc-avail-cases').innerHTML = '<strong>Available Load Cases:</strong> ' + (avail.length ? avail.join(' · ') : '<em>Enable Dead / Live / Wind / Seismic loads first, or enter case numbers directly.</em>');
            }

            var isCustom = Boolean(cc.useCustom);
            var activeList = isCustom
                ? cc.items
                : ((sr && Array.isArray(sr.combObjects) && sr.combObjects.length > 0) ? sr.combObjects : ((sr && Array.isArray(sr.autoCombObjects)) ? sr.autoCombObjects : []));

            var emitChecked = isCustom ? (cc.emit !== false) : Boolean(sr && sr.cfg && sr.cfg.includeLoadCombs);
            if ($('lc-emit')) $('lc-emit').checked = emitChecked;
            if ($('lc-inc-service')) $('lc-inc-service').checked = Boolean(!sr || !sr.cfg || sr.cfg.includeServiceComb !== false);
            var strCnt = 0, svcCnt = 0;
            activeList.forEach(function (c) {
                var k = c.kind || (/Serviceability/i.test(c.title || '') ? 'service' : 'strength');
                if (k === 'service') svcCnt++;
                else strCnt++;
            });
            if ($('lc-total-count')) $('lc-total-count').textContent = String(activeList.length);
            if ($('lc-strength-badge')) $('lc-strength-badge').textContent = strCnt + ' Strength';
            if ($('lc-service-badge')) $('lc-service-badge').textContent = svcCnt + ' Serviceability';
            if ($('lc-source-badge')) {
                if (isCustom) {
                    $('lc-source-badge').textContent = emitChecked ? 'Custom Edited (Active)' : 'Custom Edited (Muted)';
                    $('lc-source-badge').className = emitChecked ? 'tag tag-amber' : 'tag tag-slate';
                } else {
                    $('lc-source-badge').textContent = emitChecked ? 'Auto IS 456 / IS 1893 (Active)' : 'Auto Preview (Not Emitted)';
                    $('lc-source-badge').className = emitChecked ? 'tag tag-green' : 'tag tag-slate';
                }
            }
            var missEl = $('lc-service-missing-banner');
            if (missEl) {
                var freshAutoSvcCount = ((sr && sr.autoCombObjects) || []).filter(function (c) { return c.kind === 'service'; }).length;
                if (isCustom && svcCnt < freshAutoSvcCount) {
                    missEl.style.display = 'block';
                    missEl.innerHTML = '<div class="alert alert-warning" style="margin:0;align-items:center;justify-content:space-between;gap:10px;"><div style="display:flex;gap:8px;align-items:center;"><span>⚠️</span><span><strong>Your saved custom list has ' + svcCnt + ' of ' + freshAutoSvcCount + ' Unfactored / Serviceability combinations.</strong> Replace/add the full unfactored serviceability set while keeping your edited strength combinations, or click <em>Reset to Auto Matrix</em>.</span></div><button type="button" class="btn btn-sm btn-primary" id="btn-lc-append-service" style="white-space:nowrap;">+ Load All Unfactored Service Combs</button></div>';
                    var appBtn = $('btn-lc-append-service');
                    if (appBtn) appBtn.onclick = function () {
                        var sc = getSeismicCalc();
                        sc.includeServiceComb = true;
                        ensureModelGenerated();
                        var freshSr = state.lastResult && state.lastResult.model && state.lastResult.model.seismicSummary;
                        var autoSvc = ((freshSr && freshSr.autoCombObjects) || []).filter(function (c) {
                            return c.kind === 'service';
                        });
                        // Keep all custom strength combs; replace incomplete service combs with full unfactored set
                        cc.items = cc.items.filter(function (c) {
                            return !(c.kind === 'service' || /Serviceability/i.test(c.title || ''));
                        });
                        var maxNum = 19;
                        cc.items.forEach(function (c) { if (Number(c.num) > maxNum) maxNum = Number(c.num); });
                        var nextNum = maxNum + 1;
                        autoSvc.forEach(function (scItem, idx) {
                            cc.items.push({
                                id: InputManager.uid('svc_' + idx),
                                num: nextNum++,
                                title: scItem.title,
                                kind: 'service',
                                terms: (scItem.terms || []).map(function (t) { return { caseNum: Number(t.caseNum) || 1, factor: Number(t.factor) || 0 }; })
                            });
                        });
                        refreshAfterCombEdit(true);
                        showToast('Loaded all ' + autoSvc.length + ' Unfactored / Serviceability load combination(s).', 'success');
                    };
                } else if (!isCustom && svcCnt === 0 && sr && sr.cfg && sr.cfg.includeServiceComb === false) {
                    missEl.style.display = 'block';
                    missEl.innerHTML = '<div class="alert alert-info" style="margin:0;"><div>ℹ️</div><div>Unfactored / Serviceability combinations are currently unchecked. Check <strong>Include Unfactored Service</strong> above to show and apply them.</div></div>';
                } else {
                    missEl.style.display = 'none';
                    missEl.innerHTML = '';
                }
            }

            var q = ($('lc-search') && $('lc-search').value || '').trim().toLowerCase();
            var fk = ($('lc-filter-kind') && $('lc-filter-kind').value) || 'all';
            var filtered = activeList.filter(function (c) {
                var kind = c.kind || (/Serviceability/i.test(c.title || '') ? 'service' : 'strength');
                if (fk !== 'all' && kind !== fk) return false;
                if (!q) return true;
                var hay = (String(c.num) + ' ' + (c.title || '') + ' ' + (c.terms || []).map(function (t) { return t.caseNum + ':' + t.factor; }).join(' ')).toLowerCase();
                return hay.indexOf(q) !== -1;
            });
            if ($('lc-showing-note')) {
                $('lc-showing-note').textContent = (filtered.length !== activeList.length)
                    ? ('Showing ' + filtered.length + ' of ' + activeList.length)
                    : '';
            }

            var tbody = document.querySelector('#lc-table tbody');
            tbody.innerHTML = '';
            filtered.forEach(function (comb) {
                var realIdx = activeList.indexOf(comb);
                var kind = comb.kind || (/Serviceability/i.test(comb.title || '') ? 'service' : 'strength');
                var tr = document.createElement('tr');
                if (kind === 'service') tr.style.background = '#f0f9ff';

                // Comb #
                var tdNum = document.createElement('td');
                var inpNum = document.createElement('input');
                inpNum.type = 'number'; inpNum.step = '1'; inpNum.min = '1';
                inpNum.value = String(comb.num);
                inpNum.style.width = '64px';
                inpNum.onchange = function () {
                    var c2 = ensureCustomCombsCloned();
                    if (c2.items[realIdx]) c2.items[realIdx].num = Math.max(1, parseInt(inpNum.value, 10) || 1);
                    refreshAfterCombEdit(false);
                };
                tdNum.appendChild(inpNum);
                tr.appendChild(tdNum);

                // Title
                var tdTitle = document.createElement('td');
                var inpTitle = document.createElement('input');
                inpTitle.type = 'text';
                inpTitle.value = comb.title || '';
                inpTitle.style.width = '100%';
                inpTitle.onchange = function () {
                    var c2 = ensureCustomCombsCloned();
                    if (c2.items[realIdx]) c2.items[realIdx].title = inpTitle.value;
                    refreshAfterCombEdit(false);
                };
                tdTitle.appendChild(inpTitle);
                tr.appendChild(tdTitle);

                // Type (Strength / Service)
                var tdKind = document.createElement('td');
                var selKind = document.createElement('select');
                selKind.innerHTML = '<option value="strength">Strength</option><option value="service">Service</option>';
                selKind.value = kind;
                selKind.onchange = function () {
                    var c2 = ensureCustomCombsCloned();
                    if (c2.items[realIdx]) c2.items[realIdx].kind = selKind.value;
                    refreshAfterCombEdit(false);
                };
                tdKind.appendChild(selKind);
                tr.appendChild(tdKind);

                // Load Case Factors (editable pills)
                var tdTerms = document.createElement('td');
                var wrap = document.createElement('div');
                wrap.style.cssText = 'display:flex;flex-wrap:wrap;gap:5px;align-items:center;';
                (comb.terms || []).forEach(function (term, tIdx) {
                    var pill = document.createElement('div');
                    pill.style.cssText = 'display:inline-flex;align-items:center;gap:3px;background:#f1f5f9;border:1px solid #cbd5e1;border-radius:5px;padding:2px 4px;';
                    var cInp = document.createElement('input');
                    cInp.type = 'number'; cInp.step = '1'; cInp.min = '1'; cInp.title = 'Load Case #';
                    cInp.value = String(term.caseNum);
                    cInp.style.cssText = 'width:44px;padding:2px 3px;font-size:11.5px;border:1px solid #cbd5e1;border-radius:3px;';
                    var sep = document.createElement('span');
                    sep.textContent = '×';
                    sep.style.cssText = 'font-size:11px;color:#64748b;font-weight:700;';
                    var fInp = document.createElement('input');
                    fInp.type = 'number'; fInp.step = 'any'; fInp.title = 'Load Factor';
                    fInp.value = String(term.factor);
                    fInp.style.cssText = 'width:56px;padding:2px 3px;font-size:11.5px;border:1px solid #cbd5e1;border-radius:3px;';
                    var rmBtn = document.createElement('button');
                    rmBtn.type = 'button'; rmBtn.textContent = '×'; rmBtn.title = 'Remove term';
                    rmBtn.style.cssText = 'border:none;background:transparent;color:#dc2626;cursor:pointer;font-size:13px;padding:0 2px;line-height:1;';

                    cInp.onchange = function () {
                        var c2 = ensureCustomCombsCloned();
                        if (c2.items[realIdx] && c2.items[realIdx].terms[tIdx]) {
                            c2.items[realIdx].terms[tIdx].caseNum = Math.max(1, parseInt(cInp.value, 10) || 1);
                        }
                        refreshAfterCombEdit(false);
                    };
                    fInp.onchange = function () {
                        var c2 = ensureCustomCombsCloned();
                        var pv = Number(fInp.value);
                        if (c2.items[realIdx] && c2.items[realIdx].terms[tIdx] && isFinite(pv)) {
                            c2.items[realIdx].terms[tIdx].factor = pv;
                        }
                        refreshAfterCombEdit(false);
                    };
                    rmBtn.onclick = function () {
                        var c2 = ensureCustomCombsCloned();
                        if (c2.items[realIdx]) c2.items[realIdx].terms.splice(tIdx, 1);
                        refreshAfterCombEdit(true);
                    };
                    pill.appendChild(cInp);
                    pill.appendChild(sep);
                    pill.appendChild(fInp);
                    pill.appendChild(rmBtn);
                    wrap.appendChild(pill);
                });
                var addTermBtn = document.createElement('button');
                addTermBtn.type = 'button';
                addTermBtn.className = 'btn btn-sm';
                addTermBtn.textContent = '+ Case';
                addTermBtn.style.cssText = 'padding:2px 7px;font-size:11px;';
                addTermBtn.onclick = function () {
                    var c2 = ensureCustomCombsCloned();
                    if (c2.items[realIdx]) c2.items[realIdx].terms.push({ caseNum: 1, factor: 1.0 });
                    refreshAfterCombEdit(true);
                };
                wrap.appendChild(addTermBtn);
                tdTerms.appendChild(wrap);
                tr.appendChild(tdTerms);

                // Delete Combination
                var tdAct = document.createElement('td');
                var delBtn = document.createElement('button');
                delBtn.type = 'button';
                delBtn.className = 'btn btn-sm btn-danger';
                delBtn.textContent = '✕';
                delBtn.title = 'Delete this combination';
                delBtn.onclick = function () {
                    var c2 = ensureCustomCombsCloned();
                    c2.items.splice(realIdx, 1);
                    refreshAfterCombEdit(true);
                };
                tdAct.appendChild(delBtn);
                tr.appendChild(tdAct);
                tbody.appendChild(tr);
            });

            if ($('lc-empty-hint')) {
                $('lc-empty-hint').innerHTML = activeList.length === 0
                    ? 'No load combinations defined yet. Click <strong>+ Add Combination</strong> or <strong>Reset to Auto Matrix</strong>.'
                    : 'Tip: Editing any factor, title, or adding/removing a term switches to <em>Custom Edited</em> mode and saves automatically with your project.';
            }
        }
        _renderLoadCombs = renderLoadCombs;

        if ($('lc-emit')) {
            $('lc-emit').onchange = function (e) {
                var cc = getCustomCombsState();
                if (cc.useCustom) {
                    cc.emit = e.target.checked;
                } else {
                    getSeismicCalc().includeLoadCombs = e.target.checked;
                }
                state.manualStdText = null;
                state.staadEditMode = false;
                ensureModelGenerated();
                scheduleAutosave();
                renderLoadCombs();
                if (typeof _renderSeismicLoadCalc === 'function') _renderSeismicLoadCalc();
                if (state.currentTab === 'staad-preview') renderStaadPreview();
            };
        }
        if ($('lc-search')) $('lc-search').oninput = renderLoadCombs;
        if ($('lc-filter-kind')) $('lc-filter-kind').onchange = renderLoadCombs;
        if ($('lc-strength-badge')) {
            $('lc-strength-badge').onclick = function () {
                if ($('lc-filter-kind')) $('lc-filter-kind').value = ($('lc-filter-kind').value === 'strength') ? 'all' : 'strength';
                renderLoadCombs();
            };
        }
        if ($('lc-service-badge')) {
            $('lc-service-badge').onclick = function () {
                if ($('lc-filter-kind')) $('lc-filter-kind').value = ($('lc-filter-kind').value === 'service') ? 'all' : 'service';
                renderLoadCombs();
            };
        }
        if ($('lc-inc-service')) {
            $('lc-inc-service').onchange = function (e) {
                var sc = getSeismicCalc();
                sc.includeServiceComb = e.target.checked;
                var cc = getCustomCombsState();
                if (cc.useCustom) {
                    if (e.target.checked) {
                        var hasSvc = cc.items.some(function (c) { return c.kind === 'service' || /Serviceability/i.test(c.title || ''); });
                        if (!hasSvc) {
                            ensureModelGenerated();
                            var fSr = state.lastResult && state.lastResult.model && state.lastResult.model.seismicSummary;
                            var autoSvc = ((fSr && fSr.autoCombObjects) || []).filter(function (c) {
                                return c.kind === 'service' || /Serviceability/i.test(c.title || '');
                            });
                            var maxN = 19;
                            cc.items.forEach(function (c) { if (Number(c.num) > maxN) maxN = Number(c.num); });
                            autoSvc.forEach(function (it, i) {
                                cc.items.push({
                                    id: InputManager.uid('svc_' + i),
                                    num: (++maxN),
                                    title: it.title,
                                    kind: 'service',
                                    terms: (it.terms || []).map(function (t) { return { caseNum: Number(t.caseNum) || 1, factor: Number(t.factor) || 0 }; })
                                });
                            });
                        }
                    } else {
                        cc.items = cc.items.filter(function (c) { return !(c.kind === 'service' || /Serviceability/i.test(c.title || '')); });
                    }
                    refreshAfterCombEdit(true);
                    return;
                }
                state.manualStdText = null;
                state.staadEditMode = false;
                ensureModelGenerated();
                scheduleAutosave();
                renderLoadCombs();
                if (typeof _renderSeismicLoadCalc === 'function') _renderSeismicLoadCalc();
                if (state.currentTab === 'staad-preview') renderStaadPreview();
            };
        }
        if ($('btn-lc-add')) {
            $('btn-lc-add').onclick = function () {
                var cc = ensureCustomCombsCloned();
                var maxNum = 19;
                cc.items.forEach(function (c) { if (Number(c.num) > maxNum) maxNum = Number(c.num); });
                cc.items.push({
                    id: InputManager.uid('cmb'),
                    num: maxNum + 1,
                    title: 'Custom Comb ' + (maxNum + 1),
                    kind: 'strength',
                    terms: [{ caseNum: 1, factor: 1.5 }, { caseNum: 2, factor: 1.5 }]
                });
                if ($('lc-search')) $('lc-search').value = '';
                if ($('lc-filter-kind')) $('lc-filter-kind').value = 'all';
                refreshAfterCombEdit(true);
                showToast('Added LOAD COMB ' + (maxNum + 1) + '.', 'success');
            };
        }
        if ($('btn-lc-reset-auto')) {
            $('btn-lc-reset-auto').onclick = function () {
                var cc = getCustomCombsState();
                cc.useCustom = false;
                cc.items = [];
                cc.emit = true;
                getSeismicCalc().includeLoadCombs = true;
                state.manualStdText = null;
                state.staadEditMode = false;
                ensureModelGenerated();
                scheduleAutosave();
                renderLoadCombs();
                if (typeof _renderSeismicLoadCalc === 'function') _renderSeismicLoadCalc();
                showToast('Reset to auto-generated IS 456 / IS 1893 load combinations.', 'success');
            };
        }
        if ($('btn-lc-clear')) {
            $('btn-lc-clear').onclick = function () {
                confirmClear('Clear All Load Combinations?', 'Do you want to delete all load combinations from the active list?', function () {
                    var cc = getCustomCombsState();
                    cc.useCustom = true;
                    cc.emit = true;
                    cc.items = [];
                    refreshAfterCombEdit(true);
                    showToast('Cleared all load combinations.', 'info');
                });
            };
        }

        // ---- TEMPERATURE LOAD (OPTIONAL) ----
        function getTempCfg() {
            if (!state.project.loadings) state.project.loadings = {};
            if (!state.project.loadings.temperature) state.project.loadings.temperature = { calc: null };
            if (!state.project.loadings.temperature.calc && typeof TemperatureLoadGenerator !== 'undefined') {
                state.project.loadings.temperature.calc = TemperatureLoadGenerator.createBlankConfig();
            }
            return state.project.loadings.temperature.calc || {};
        }

        function renderTemperatureLoadCalc() {
            if (typeof TemperatureLoadGenerator === 'undefined' || !$('temp-enabled')) return;
            var tc = getTempCfg();
            $('temp-enabled').checked = Boolean(tc.enabled);
            setNullableNum($('temp-tmax'), tc.tMax);
            setNullableNum($('temp-tmin'), tc.tMin);
            setNullableNum($('temp-start-case'), tc.startLoadCase);
            setNullableNum($('temp-total-fac'), tc.totalVarFactor !== undefined ? Number(Number(tc.totalVarFactor).toFixed(4)) : 0.6667);
            setNullableNum($('temp-design-fac'), tc.designVarFactor);
            if ($('temp-scope')) $('temp-scope').value = tc.memberScope || 'all_beams';
            if ($('temp-include-slabs')) $('temp-include-slabs').checked = Boolean(tc.includeSlabs);

            var vals = TemperatureLoadGenerator.computeValues(tc);
            if ($('temp-out-annual')) $('temp-out-annual').textContent = vals.annualVar + ' Deg C';
            if ($('temp-fml-total')) {
                var fLbl = Math.abs(vals.totalVarFactor - (2 / 3)) < 0.002 ? '2/3' : String(Number(vals.totalVarFactor.toFixed(4)));
                $('temp-fml-total').innerHTML = '<code>' + fLbl + ' × ' + vals.annualVar + '</code>';
            }
            if ($('temp-out-total')) $('temp-out-total').textContent = vals.totalVar + ' Deg C';
            if ($('temp-fml-design')) $('temp-fml-design').innerHTML = '<code>' + Math.round(vals.designVarFactor * 100) + '% of ' + vals.totalVar + '</code>';
            if ($('temp-out-design')) $('temp-out-design').textContent = vals.designVar + ' Deg C';

            ensureModelGenerated();
            var tr = state.lastResult && state.lastResult.model && state.lastResult.model.temperatureSummary;
            var sr = state.lastResult && state.lastResult.model && state.lastResult.model.seismicSummary;
            var sumEl = $('temp-live-summary');
            if (!sumEl) return;
            if (tr && tr.enabled) {
                var slabNote = tr.plateCount > 0 ? (' + ' + tr.plateCount + ' plate(s)') : '';
                sumEl.innerHTML = '<div class="alert alert-success" style="margin:0;"><div>✓</div><div><strong>Active in .STD:</strong> Single primary case <code>LOAD ' + tr.tempCase + '</code> (<code>TEMP +' + vals.designVar + ' °C</code>) applied to <strong>' + tr.memberCount + '</strong> member(s)' + slabNote + ' — used as <code>+TL</code> (TEMP+) and <code>−TL</code> (TEMP−) in Load Combinations (' + (sr ? sr.combCount : 0) + ' total).</div></div>';
            } else {
                sumEl.innerHTML = '<div class="alert alert-info" style="margin:0;"><div>ℹ️</div><div><strong>Optional (OFF):</strong> Check <em>Include Temperature Load in STAAD.Pro &amp; Load Combinations</em> above to emit a single <code>TEMP +' + vals.designVar + ' °C</code> primary case (<code>TL</code>) and use <code>+TL</code> / <code>−TL</code> in Load Combinations.</div></div>';
            }
        }
        _renderTemperatureLoadCalc = renderTemperatureLoadCalc;

        function bindTempChange(id, key, type) {
            var el = $(id);
            if (!el) return;
            var handler = function (ev) {
                if (ev && ev.type === 'input' && type === 'num' && el.validity && el.validity.badInput) return;
                var tc = getTempCfg();
                if (type === 'bool') tc[key] = el.checked;
                else if (type === 'int') {
                    if (ev && ev.type === 'input' && el.value === '') return;
                    tc[key] = el.value === '' ? null : parseInt(el.value, 10);
                } else if (type === 'num') {
                    if (el.value === '') {
                        if (ev && ev.type === 'input') return;
                        tc[key] = null;
                    } else {
                        var n = Number(el.value);
                        if (!isFinite(n)) return;
                        tc[key] = n;
                    }
                } else tc[key] = el.value;
                state.manualStdText = null;
                state.staadEditMode = false;
                scheduleAutosave();
                renderTemperatureLoadCalc();
                if (typeof _renderLoadCombs === 'function') _renderLoadCombs();
                if (typeof _renderConcreteDesign === 'function') _renderConcreteDesign();
                if (state.currentTab === 'staad-preview') renderStaadPreview();
            };
            el.addEventListener('change', handler);
            if (el.tagName === 'INPUT' && el.type === 'number') el.addEventListener('input', handler);
        }
        bindTempChange('temp-enabled', 'enabled', 'bool');
        bindTempChange('temp-tmax', 'tMax', 'num');
        bindTempChange('temp-tmin', 'tMin', 'num');
        bindTempChange('temp-start-case', 'startLoadCase', 'int');
        bindTempChange('temp-total-fac', 'totalVarFactor', 'num');
        bindTempChange('temp-design-fac', 'designVarFactor', 'num');
        bindTempChange('temp-scope', 'memberScope', 'str');
        bindTempChange('temp-include-slabs', 'includeSlabs', 'bool');
        if ($('btn-temp-load-ref')) {
            $('btn-temp-load-ref').onclick = function () {
                if (!state.project.loadings) state.project.loadings = {};
                state.project.loadings.temperature = { calc: TemperatureLoadGenerator.createReferenceConfig() };
                state.manualStdText = null;
                state.staadEditMode = false;
                scheduleAutosave();
                renderTemperatureLoadCalc();
                if (typeof _renderLoadCombs === 'function') _renderLoadCombs();
                if (typeof _renderConcreteDesign === 'function') _renderConcreteDesign();
                showToast('Loaded sheet reference Temperature Load (40.8 / 8.2 °C → ±10.87 °C).', 'success');
            };
        }

        // ---- IS 456:2000 RCC CONCRETE DESIGN PARAMETERS ----
        function getConcreteDesign() {
            if (!state.project.concreteDesign && typeof ConcreteDesignGenerator !== 'undefined') {
                state.project.concreteDesign = ConcreteDesignGenerator.createBlankConfig();
            }
            return state.project.concreteDesign || {};
        }

        function renderConcreteDesign() {
            if (typeof ConcreteDesignGenerator === 'undefined' || !$('cd-enabled')) return;
            var cd = getConcreteDesign();
            $('cd-enabled').checked = Boolean(cd.enabled);
            setNullableNum($('cd-fck'), cd.fckMpa);
            setNullableNum($('cd-fymain'), cd.fyMainMpa);
            setNullableNum($('cd-fysec'), cd.fySecMpa);
            if (document.activeElement !== $('cd-load-list')) $('cd-load-list').value = cd.loadList || '';
            $('cd-design-cols').checked = cd.designColumns !== false;
            setNullableNum($('cd-col-clear'), cd.colClearMm);
            setNullableNum($('cd-col-ratio'), cd.colRatioPct);
            $('cd-col-rface').value = String(cd.colRface || 4);
            $('cd-col-brace').value = String(cd.colBrace !== undefined && cd.colBrace !== null ? cd.colBrace : 3);
            setNullableNum($('cd-col-ely'), cd.colEly);
            setNullableNum($('cd-col-elz'), cd.colElz);
            if ($('cd-auto-el')) $('cd-auto-el').checked = (cd.autoCalcEl !== false);
            setNullableNum($('cd-col-minmain'), cd.colMinMainMm);
            setNullableNum($('cd-col-maxmain'), cd.colMaxMainMm);
            setNullableNum($('cd-col-minsec'), cd.colMinSecMm);
            $('cd-design-beams').checked = cd.designBeams !== false;
            var legBC = (cd.beamClearMm !== undefined && cd.beamClearMm !== null) ? cd.beamClearMm : 30;
            setNullableNum($('cd-beam-clear-below'), (cd.beamClearBelowMm !== undefined && cd.beamClearBelowMm !== null) ? cd.beamClearBelowMm : legBC);
            setNullableNum($('cd-beam-clear-above'), (cd.beamClearAboveMm !== undefined && cd.beamClearAboveMm !== null) ? cd.beamClearAboveMm : legBC);
            setNullableNum($('cd-beam-ratio'), cd.beamRatioPct);
            setNullableNum($('cd-beam-minmain'), cd.beamMinMainMm);
            setNullableNum($('cd-beam-maxmain'), cd.beamMaxMainMm);
            setNullableNum($('cd-beam-minsec'), cd.beamMinSecMm);
            $('cd-track').value = String(cd.track !== undefined && cd.track !== null ? cd.track : 0);
            $('cd-design-slabs').checked = Boolean(cd.designSlabs);

            ensureModelGenerated();
            var dr = state.lastResult && state.lastResult.model && state.lastResult.model.concreteDesignSummary;
            var sumEl = $('cd-live-summary');
            if (!sumEl || !dr) return;
            var uF = Geometry.forceShort(state.project.forceUnit);
            var uL = Geometry.unitShort(state.project.lengthUnit);
            if (dr.enabled) {
                var elNote = (dr.elStats && dr.elStats.scaledCount > 0)
                    ? (' · <code>ELY/ELZ</code> auto-scaled on <strong>' + dr.elStats.scaledCount + '</strong> col(s) (max ELY=' + dr.elStats.maxEly + ', ELZ=' + dr.elStats.maxElz + ')')
                    : '';
                sumEl.innerHTML = '<div class="alert alert-success" style="margin:0;"><div>✓</div><div><strong>Active in .STD (<code>CODE INDIAN</code>):</strong> <code>FC ' + dr.converted.fck + '</code>, <code>FYMAIN ' + dr.converted.fyMain + '</code>, <code>FYSEC ' + dr.converted.fySec + '</code> (' + escHtml(uF) + '/' + escHtml(uL) + '²) · Column cover <code>' + dr.converted.colClear + ' ' + escHtml(uL) + '</code> (' + dr.counts.columns + ' cols) · Beam cover <code>' + dr.converted.beamClearBelow + '</code> below / <code>' + dr.converted.beamClearAbove + '</code> above ' + escHtml(uL) + ' (' + dr.counts.beams + ' beams in <strong>' + (dr.counts.beamGroups || 0) + '</strong> separate <code>DESIGN BEAM</code> groups)' + elNote + (dr.converted.loadList ? (' · <code>LOAD LIST ' + escHtml(dr.converted.loadList) + '</code>') : '') + ' · <em>Auto-applies <code>PERFORM ANALYSIS PRINT STATICS CHECK</code> before design.</em></div></div>';
            } else {
                sumEl.innerHTML = '<div class="alert alert-info" style="margin:0;"><div>ℹ️</div><div>Preview values in active STAAD units: <code>FC ' + dr.converted.fck + '</code>, <code>FYMAIN ' + dr.converted.fyMain + '</code>, <code>CLEAR ' + dr.converted.colClear + '</code> (col) / <code>' + dr.converted.beamClearBelow + '</code> (beams below gnd) / <code>' + dr.converted.beamClearAbove + '</code> (beams above gnd) ' + escHtml(uL) + ' · ' + (dr.counts.beamGroups || 0) + ' level-wise <code>DESIGN BEAM</code> groups. Check <strong>Apply Concrete Design Block</strong> above to include IS 456 design commands in the <code>.STD</code> file.</div></div>';
            }
            var elRows = Array.isArray(dr.elRows) ? dr.elRows : [];
            if ($('cd-el-count')) $('cd-el-count').textContent = String(elRows.length);
            var elBody = document.querySelector('#cd-el-table tbody');
            if (elBody) {
                if (elRows.length === 0) {
                    elBody.innerHTML = '<tr><td colspan="8" class="text-muted">No columns found in model.</td></tr>';
                } else {
                    elBody.innerHTML = elRows.map(function (r) {
                        var hl = r.scaled ? ' style="background:#fffbeb;"' : '';
                        return '<tr' + hl + '><td><strong>' + r.id + '</strong></td><td>' + escHtml(r.gridLabel || '—') + '</td><td>' + r.yBot + ' → ' + r.yTop + '</td><td>' + r.staadLen + '</td><td>' + r.actLenEly + '</td><td><strong>' + r.ely + '</strong></td><td>' + r.actLenElz + '</td><td><strong>' + r.elz + '</strong></td></tr>';
                    }).join('');
                }
            }
        }
        _renderConcreteDesign = renderConcreteDesign;

        function bindCdChange(id, key, type) {
            var el = $(id);
            if (!el) return;
            var handler = function (ev) {
                if (ev && ev.type === 'input' && type === 'num' && el.validity && el.validity.badInput) return;
                var cd = getConcreteDesign();
                if (type === 'bool') cd[key] = el.checked;
                else if (type === 'int') {
                    if (ev && ev.type === 'input' && el.value === '') return;
                    cd[key] = el.value === '' ? null : parseInt(el.value, 10);
                } else if (type === 'num') {
                    if (el.value === '') {
                        if (ev && ev.type === 'input') return;
                        cd[key] = null;
                    } else {
                        var parsed = Number(el.value);
                        if (!isFinite(parsed)) return;
                        cd[key] = parsed;
                    }
                } else cd[key] = el.value;
                state.manualStdText = null;
                state.staadEditMode = false;
                scheduleAutosave();
                renderConcreteDesign();
                if (state.currentTab === 'staad-preview') renderStaadPreview();
            };
            el.addEventListener('change', handler);
            if (el.tagName === 'INPUT' && (el.type === 'number' || el.type === 'text')) el.addEventListener('input', handler);
        }
        bindCdChange('cd-enabled', 'enabled', 'bool');
        bindCdChange('cd-fck', 'fckMpa', 'num');
        bindCdChange('cd-fymain', 'fyMainMpa', 'num');
        bindCdChange('cd-fysec', 'fySecMpa', 'num');
        bindCdChange('cd-load-list', 'loadList', 'str');
        bindCdChange('cd-design-cols', 'designColumns', 'bool');
        bindCdChange('cd-col-clear', 'colClearMm', 'num');
        bindCdChange('cd-col-ratio', 'colRatioPct', 'num');
        bindCdChange('cd-col-rface', 'colRface', 'int');
        bindCdChange('cd-col-brace', 'colBrace', 'int');
        bindCdChange('cd-col-ely', 'colEly', 'num');
        bindCdChange('cd-col-elz', 'colElz', 'num');
        bindCdChange('cd-auto-el', 'autoCalcEl', 'bool');
        bindCdChange('cd-col-minmain', 'colMinMainMm', 'num');
        bindCdChange('cd-col-maxmain', 'colMaxMainMm', 'num');
        bindCdChange('cd-col-minsec', 'colMinSecMm', 'num');
        bindCdChange('cd-design-beams', 'designBeams', 'bool');
        bindCdChange('cd-beam-clear-below', 'beamClearBelowMm', 'num');
        bindCdChange('cd-beam-clear-above', 'beamClearAboveMm', 'num');
        bindCdChange('cd-beam-ratio', 'beamRatioPct', 'num');
        bindCdChange('cd-beam-minmain', 'beamMinMainMm', 'num');
        bindCdChange('cd-beam-maxmain', 'beamMaxMainMm', 'num');
        bindCdChange('cd-beam-minsec', 'beamMinSecMm', 'num');
        bindCdChange('cd-track', 'track', 'int');
        bindCdChange('cd-design-slabs', 'designSlabs', 'bool');

        if ($('btn-cd-load-ref')) {
            $('btn-cd-load-ref').onclick = function () {
                state.project.concreteDesign = ConcreteDesignGenerator.createReferenceConfig();
                state.manualStdText = null;
                state.staadEditMode = false;
                scheduleAutosave();
                renderConcreteDesign();
                showToast('Loaded IS 456:2000 M25 / Fe500 concrete design defaults.', 'success');
            };
        }
    }

    function renderDrawingsTabSummary() {
        var box = $('dwg-readiness-kpis');
        if (!box) return;
        var m = (state.lastResult && state.lastResult.model) || {};
        var mems = m.members || [];
        var cols = mems.filter(function (x) { return x.kind === 'column'; }).length;
        var mainB = mems.filter(function (x) { return x.kind === 'main_beam' || x.kind === 'additional_beam'; }).length;
        var secB = mems.filter(function (x) { return x.kind === 'secondary_beam'; }).length;
        var pls = (m.plates || []).length;
        var ovs = ((state.project.options && state.project.options.memberSizeOverrides) || []).length +
                  ((state.project.options && state.project.options.plateThicknessOverrides) || []).length;
        function kpi(val, lbl, sub) {
            return '<div style="border:1px solid var(--border);border-radius:8px;padding:10px;background:#fff;">' +
                '<div style="font-size:20px;font-weight:700;color:#0f172a;">' + val + '</div>' +
                '<div style="font-size:11.5px;font-weight:600;color:var(--text-secondary);">' + escHtml(lbl) + '</div>' +
                '<div style="font-size:10.5px;color:var(--text-muted);">' + escHtml(sub) + '</div>' +
            '</div>';
        }
        box.innerHTML =
            kpi((m.nodes || []).length, 'Nodes', 'Grid & joint coordinates') +
            kpi(cols, 'Columns', 'Ready for layout & schedule') +
            kpi(mainB, 'Main / Add. Beams', 'Primary framing') +
            kpi(secB, 'Secondary Beams', 'Interior framing') +
            kpi(pls, 'Slab Plates', 'Floor & roof panels') +
            kpi(ovs, 'Size Overrides', 'Synced / edited sizes');
        updateDwgDesignLinkBanner();
        renderDrawingPlanPreview();
    }

    var _DXF_TPL_STORE_KEY = 'rcc2std_custom_dxf_template_v1';
    var _customDxfTemplate = (function () {
        try {
            var s = localStorage.getItem(_DXF_TPL_STORE_KEY);
            if (!s) return null;
            var obj = JSON.parse(s);
            return (obj && typeof obj.raw === 'string' && obj.raw.length > 0) ? obj : null;
        } catch (e) { return null; }
    })();
    var _defaultDxfTplInfoCache = null;

    function getActiveDxfTemplate() {
        if (_customDxfTemplate && _customDxfTemplate.raw) {
            return { name: _customDxfTemplate.name || 'Custom.dxf', source: 'custom', raw: _customDxfTemplate.raw };
        }
        if (typeof DxfGenerator !== 'undefined' && DxfGenerator.getDefaultTemplate) {
            var def = DxfGenerator.getDefaultTemplate();
            if (def && def.raw) return { name: def.name || 'TEMPLATE.dxf', source: 'built-in', raw: def.raw };
        }
        return null;
    }

    function getActiveDxfTemplateInfo() {
        if (typeof DxfGenerator === 'undefined' || !DxfGenerator.inspectTemplate) return null;
        var tpl = getActiveDxfTemplate();
        if (!tpl) return null;
        if (tpl.source === 'built-in') {
            if (!_defaultDxfTplInfoCache) _defaultDxfTplInfoCache = DxfGenerator.inspectTemplate(tpl.raw, tpl.name);
            return _defaultDxfTplInfoCache;
        }
        return DxfGenerator.inspectTemplate(tpl.raw, tpl.name);
    }

    function updateDwgTemplateBanner() {
        var st = $('dwg-template-status');
        var btnRst = $('btn-dwg-template-reset');
        var cb = $('dwg-opt-use-template');
        var tpl = getActiveDxfTemplate();
        var info = getActiveDxfTemplateInfo();
        if (btnRst) btnRst.style.display = (_customDxfTemplate ? '' : 'none');
        if (!st) return;
        if (!tpl || !info) {
            st.innerHTML = '<span style="color:#64748b;">No DXF template loaded — using procedural R12 defaults.</span>';
            if (cb) { cb.checked = false; cb.disabled = true; }
            return;
        }
        if (cb) cb.disabled = false;
        var kb = Math.max(1, Math.round(info.sizeBytes / 1024));
        var warn = !info.isR12 ? ' <span style="color:#b45309;font-weight:600;">(⚠ Newer than R12 — save as AutoCAD R12 DXF for best results)</span>' : '';
        var detailTag = info.hasTypBeamDetails ? ' · 3 typ. beam details' : (info.entityCount > 0 ? (' · ' + info.entityCount + ' ents') : '');
        st.innerHTML = (tpl.source === 'custom' ? '<span style="color:#0369a1;font-weight:600;">Custom:</span> ' : '<span style="color:#059669;font-weight:600;">Built-in:</span> ') +
            '<code>' + escHtml(tpl.name) + '</code> <span class="text-muted">(' + escHtml(info.acadVer) + ' · ' + info.layerCount + ' layers' + detailTag + ' · ' + kb + ' KB)</span>' + warn;
    }

    function handleCustomDxfTemplateUpload(file) {
        if (!file) return;
        var reader = new FileReader();
        reader.onload = function (ev) {
            var txt = String((ev && ev.target && ev.target.result) || '');
            var info = (typeof DxfGenerator !== 'undefined' && DxfGenerator.inspectTemplate) ? DxfGenerator.inspectTemplate(txt, file.name) : null;
            if (!info) {
                showToast('Could not parse "' + file.name + '" as an ASCII .DXF template. Save it as ASCII AutoCAD R12 .DXF.', 'error');
                return;
            }
            _customDxfTemplate = { name: file.name, raw: txt };
            try {
                if (txt.length <= 2 * 1024 * 1024) localStorage.setItem(_DXF_TPL_STORE_KEY, JSON.stringify(_customDxfTemplate));
            } catch (e) { /* ignore quota error; stays active for this session */ }
            if ($('dwg-opt-use-template')) $('dwg-opt-use-template').checked = true;
            updateDwgTemplateBanner();
            renderDrawingPlanPreview();
            showToast('Loaded custom DXF template: ' + file.name + ' (' + info.acadVer + ', ' + info.layerCount + ' layers).' + (!info.isR12 ? ' Note: R12 ASCII DXF recommended.' : ''), info.isR12 ? 'success' : 'warning');
        };
        reader.readAsText(file);
    }

    function getDwgExportOpts() {
        var dMap = (window.DesignSummaryUI && window.DesignSummaryUI.getDesignMap) ? window.DesignSummaryUI.getDesignMap() : null;
        var planTypeVal = $('dwg-plan-type') ? $('dwg-plan-type').value : 'framing';
        var columnsOnly = (planTypeVal === 'columns');
        var beamSummaryOnly = (planTypeVal === 'beam_summary');
        var colScheduleOnly = (planTypeVal === 'column_schedule');
        var foundationPlanOnly = (planTypeVal === 'foundation_plan');
        var footingScheduleOnly = (planTypeVal === 'footing_schedule');
        var slabScheduleOnly = (planTypeVal === 'slab_schedule');
        var notesTitleOnly = (planTypeVal === 'notes_titleblock');
        var useDesign = Boolean($('dwg-opt-use-design') && $('dwg-opt-use-design').checked && dMap);
        var showBeamSec = !columnsOnly && !beamSummaryOnly && !colScheduleOnly && !foundationPlanOnly && !footingScheduleOnly && !slabScheduleOnly && !notesTitleOnly && Boolean($('dwg-opt-beam-sections') && $('dwg-opt-beam-sections').checked && dMap);
        var showBeamSummary = !columnsOnly && !colScheduleOnly && !foundationPlanOnly && !footingScheduleOnly && !slabScheduleOnly && !notesTitleOnly && Boolean(beamSummaryOnly || ($('dwg-opt-beam-summary') && $('dwg-opt-beam-summary').checked));
        var showColSec = !beamSummaryOnly && !colScheduleOnly && !foundationPlanOnly && !footingScheduleOnly && !slabScheduleOnly && !notesTitleOnly && Boolean($('dwg-opt-col-sections') && $('dwg-opt-col-sections').checked && dMap);
        var activeTpl = getActiveDxfTemplate();
        var useTpl = Boolean(activeTpl && (!$('dwg-opt-use-template') || $('dwg-opt-use-template').checked));
        var fRes = (window.DesignSummaryUI && window.DesignSummaryUI.getFootingResult) ? window.DesignSummaryUI.getFootingResult() : null;
        var sRes = (window.DesignSummaryUI && window.DesignSummaryUI.getSlabResult) ? window.DesignSummaryUI.getSlabResult() : null;
        var pMat = (state.project && state.project.materials) || {};
        var pDes = (state.project && state.project.design) || {};
        return {
            unit: ($('dwg-unit') && $('dwg-unit').value === 'm') ? 'm' : 'mm',
            columnsOnly: columnsOnly,
            beamSummaryOnly: beamSummaryOnly,
            colScheduleOnly: colScheduleOnly,
            foundationPlanOnly: foundationPlanOnly,
            footingScheduleOnly: footingScheduleOnly,
            slabScheduleOnly: slabScheduleOnly,
            notesTitleOnly: notesTitleOnly,
            showTitleBlock: Boolean($('dwg-opt-titleblock') && $('dwg-opt-titleblock').checked) || notesTitleOnly,
            showBeamSummary: showBeamSummary,
            showBeamLabels: !columnsOnly && (!$('dwg-opt-beam-lbl') || $('dwg-opt-beam-lbl').checked),
            showSecSpacing: !columnsOnly && (!$('dwg-opt-sec-sp') || $('dwg-opt-sec-sp').checked),
            showColLabels: !$('dwg-opt-col-lbl') || $('dwg-opt-col-lbl').checked,
            showSlabs: !columnsOnly && (!$('dwg-opt-slabs') || $('dwg-opt-slabs').checked),
            useDesignMarks: useDesign || beamSummaryOnly || colScheduleOnly,
            showBeamSections: showBeamSec,
            showColSections: showColSec,
            showRfSections: showBeamSec || showColSec,
            designData: dMap,
            footingData: fRes,
            slabData: sRes,
            projectMeta: {
                projectName: state.project.projectName || 'RCC Building Project',
                clientName: state.project.clientName || '',
                concreteGrade: pMat.concreteGrade || 'M25',
                rebarGrade: pMat.rebarGrade || 'Fe500',
                beamClearBelowMm: pDes.beamClearBelowMm || 40,
                beamClearAboveMm: pDes.beamClearAboveMm || 30,
                colClearMm: pDes.colClearMm || 40,
                footCoverMm: (fRes && fRes.settings && fRes.settings.coverMm) || 50,
                exposure: pDes.exposure || 'MODERATE'
            },
            useTemplate: useTpl,
            templateRaw: useTpl ? activeTpl.raw : null,
            templateInfo: useTpl ? getActiveDxfTemplateInfo() : null
        };
    }

    function updateDwgDesignLinkBanner() {
        var el = $('dwg-design-link-status');
        var cbM = $('dwg-opt-use-design'), cbB = $('dwg-opt-beam-sections'), cbC = $('dwg-opt-col-sections');
        var dMap = (window.DesignSummaryUI && window.DesignSummaryUI.getDesignMap) ? window.DesignSummaryUI.getDesignMap() : null;
        if (!dMap) {
            [cbM, cbB, cbC].forEach(function (cb) { if (cb) { cb.disabled = true; cb.checked = false; } });
            if (el) el.innerHTML = 'Design Summary not loaded yet — upload <code>.ANL</code> in <strong>Tab 8. Design Summary &amp; BOQ</strong> to enable <code>MB</code>/<code>C</code> marks &amp; R/F cross-sections.';
            return;
        }
        [cbM, cbB, cbC].forEach(function (cb) { if (cb) cb.disabled = false; });
        if (el) {
            el.innerHTML = dMap.finalised
                ? ('<span style="color:#059669;font-weight:700;">✓ Design Finalised:</span> ' + dMap.beamCount + ' beam marks, ' + dMap.colCount + ' column marks' + (dMap.overrideCount ? (' (' + dMap.overrideCount + ' inline override(s))') : '') + ' · ' + escHtml(dMap.codeLabel) + '.')
                : ('<span style="color:#b45309;font-weight:600;">Draft Design Available:</span> ' + dMap.beamCount + ' beam marks, ' + dMap.colCount + ' column marks. Check <strong>Design Finalised</strong> in Tab 8 (or toggle boxes above) to apply to drawings.');
        }
    }

    function renderDrawingPlanPreview() {
        updateDwgTemplateBanner();
        var wrap = $('dwg-preview-wrap'), sel = $('dwg-level-select'), meta = $('dwg-preview-meta');
        if (!wrap || !sel || typeof DxfGenerator === 'undefined') return;
        var extB = (window.DesignSummaryUI && window.DesignSummaryUI.getPreviewBundle) ? window.DesignSummaryUI.getPreviewBundle() : null;
        var res = extB ? extB.result : state.lastResult;
        var pDraw = extB ? extB.project : state.project;
        if (!res || !res.grid || !res.model) {
            wrap.innerHTML = '<div class="text-muted">Generate a valid building model first.</div>';
            return;
        }
        var levels = DxfGenerator.getDrawableLevels(pDraw, res.grid, res.model);
        var curId = sel.value;
        var optsHtml = levels.map(function (lv) {
            return '<option value="' + escHtml(lv.id) + '">' + escHtml(lv.name) + ' (' + (lv.elevM >= 0 ? '+' : '') + lv.elevM.toFixed(3) + ' m)</option>';
        }).join('');
        if (sel.innerHTML !== optsHtml) sel.innerHTML = optsHtml;
        if (curId && levels.some(function (l) { return l.id === curId; })) sel.value = curId;
        var active = levels.find(function (l) { return l.id === sel.value; }) || levels[0];
        if (!active) {
            wrap.innerHTML = '<div class="text-muted">No active levels with beams to draw.</div>';
            if (meta) meta.textContent = '';
            return;
        }
        var opts = getDwgExportOpts();
        var plan = DxfGenerator.buildLevelPlan(pDraw, res.grid, res.model, active, opts);
        if (opts.colScheduleOnly && DxfGenerator.buildColumnScheduleSvg) {
            wrap.innerHTML = DxfGenerator.buildColumnScheduleSvg(opts.designData);
        } else if (opts.foundationPlanOnly && DxfGenerator.buildFoundationPlanSvg) {
            wrap.innerHTML = DxfGenerator.buildFoundationPlanSvg(plan, opts.footingData);
        } else if (opts.footingScheduleOnly && DxfGenerator.buildFootingScheduleSvg) {
            wrap.innerHTML = DxfGenerator.buildFootingScheduleSvg(opts.footingData);
        } else if (opts.slabScheduleOnly && DxfGenerator.buildSlabScheduleSvg) {
            wrap.innerHTML = DxfGenerator.buildSlabScheduleSvg(opts.slabData);
        } else if (opts.notesTitleOnly && DxfGenerator.buildNotesTitleBlockSvg) {
            wrap.innerHTML = DxfGenerator.buildNotesTitleBlockSvg(opts.projectMeta);
        } else {
            wrap.innerHTML = (opts.beamSummaryOnly && DxfGenerator.buildBeamSummarySvg)
                ? DxfGenerator.buildBeamSummarySvg(plan, opts)
                : DxfGenerator.buildLevelSvg(plan, opts);
        }
        if (meta) {
            var bmCnt = (opts.useDesignMarks && !opts.columnsOnly) ? plan.mainBeams.concat(plan.secBeams).filter(function (b) { return b.designMark; }).length : 0;
            var cmCnt = opts.useDesignMarks ? plan.cols.filter(function (c) { return c.designMark; }).length : 0;
            meta.textContent = active.name + ' · ' + (opts.beamSummaryOnly ? 'BEAM R/F SUMMARY SHEET (TABLE-A + TYP. ELEV. & SECTIONS)' : (opts.columnsOnly ? 'COLUMNS ONLY · ' : '')) +
                (opts.beamSummaryOnly ? '' : (plan.xGrids.length + ' X-grids × ' + plan.zGrids.length + ' Z-grids · ' + plan.cols.length + ' columns')) +
                (opts.columnsOnly || opts.beamSummaryOnly ? '' : (' · ' + plan.mainBeams.length + ' main beam segs · ' + plan.secBeams.length + ' sec. beam segs · ' + plan.secSpacings.length + ' beam spacing dims')) +
                (opts.useDesignMarks && !opts.beamSummaryOnly ? (' · Marks linked: ' + (opts.columnsOnly ? (cmCnt + 'C') : (bmCnt + 'B / ' + cmCnt + 'C'))) : '') +
                (opts.showBeamSummary && !opts.beamSummaryOnly ? ' · Beam Summary ON' : '') +
                (opts.showBeamSections ? ' · Beam R/F ON' : '') +
                (opts.showColSections ? ' · Col R/F ON' : '') + ' · Units: ' + opts.unit;
        }
    }

    async function exportDxfFile(allLevels) {
        if (typeof DxfGenerator === 'undefined') return;
        var extB = (window.DesignSummaryUI && window.DesignSummaryUI.getPreviewBundle) ? window.DesignSummaryUI.getPreviewBundle() : null;
        if (!extB) ensureModelGenerated();
        var res = extB ? extB.result : state.lastResult;
        var pDraw = extB ? extB.project : state.project;
        if (!res || !res.grid || !res.model) {
            showToast('Generate a valid model first.', 'warning');
            return;
        }
        var levels = DxfGenerator.getDrawableLevels(pDraw, res.grid, res.model);
        if (levels.length === 0) {
            showToast('No active framing levels found.', 'warning');
            return;
        }
        var opts = getDwgExportOpts();
        var targets = allLevels ? levels : [levels.find(function (l) { return $('dwg-level-select') && l.id === $('dwg-level-select').value; }) || levels[0]];
        var plans = targets.map(function (lv) {
            return DxfGenerator.buildLevelPlan(pDraw, res.grid, res.model, lv, opts);
        });
        var dxfText = DxfGenerator.generateDxf(plans, opts);
        var baseName = (state.project.projectName || 'RCC2STD').replace(/[^a-zA-Z0-9_-]+/g, '_');
        var lvTag = opts.colScheduleOnly ? 'ALL' : ((opts.foundationPlanOnly || opts.footingScheduleOnly) ? 'FOUNDATION' : (opts.slabScheduleOnly ? 'SLABS' : (opts.notesTitleOnly ? 'NOTES' : (allLevels ? 'ALL_LEVELS' : targets[0].name.replace(/[^a-zA-Z0-9_-]+/g, '_')))));
        var suffix = opts.colScheduleOnly ? '_COLUMN_SCHEDULE.dxf' : (opts.foundationPlanOnly ? '_FOUNDATION_PLAN.dxf' : (opts.footingScheduleOnly ? '_FOOTING_SCHEDULE.dxf' : (opts.slabScheduleOnly ? '_SLAB_SCHEDULE.dxf' : (opts.notesTitleOnly ? '_TITLEBLOCK_NOTES.dxf' : (opts.beamSummaryOnly ? '_BEAM_SUMMARY.dxf' : (opts.columnsOnly ? '_COLUMNS_ONLY.dxf' : '_FRAMING.dxf'))))));
        var fname = baseName + '_' + lvTag + suffix;
        if (typeof FileManager !== 'undefined' && FileManager.dirHandle && FileManager.saveToSelectedFolder) {
            try {
                await FileManager.saveToSelectedFolder(fname, dxfText, 'application/dxf');
                showToast('Saved AutoCAD DXF to folder: ' + fname, 'success');
                return;
            } catch (e) { /* fall back to browser download */ }
        }
        if (typeof FileManager !== 'undefined' && FileManager.downloadBlob) {
            FileManager.downloadBlob(fname, dxfText, 'application/dxf');
        }
        showToast('Downloaded ' + fname + ' (' + targets.length + ' level(s)). Open in AutoCAD → Save As .DWG.', 'success');
    }

    function openStdSyncReviewModal(fileName, diff) {
        var totalAny = diff.sizeChanges.length + diff.addedMembers.length + diff.deletedMembers.length +
                       diff.addedPlates.length + diff.deletedPlates.length + diff.newLoads.length;
        var warnHtml = (diff.warnings && diff.warnings.length > 0)
            ? '<div class="alert alert-warning mb-2" style="font-size:11.5px;"><div>⚠️</div><div>' + diff.warnings.slice(0, 6).map(escHtml).join('<br>') + (diff.warnings.length > 6 ? ('<br>…and ' + (diff.warnings.length - 6) + ' more warning(s)') : '') + '</div></div>'
            : '';

        function mkCheck(id, label, count, checked) {
            return '<label class="checkbox-row" style="margin-bottom:4px;font-size:12px;">' +
                '<input type="checkbox" id="' + id + '"' + (checked && count > 0 ? ' checked' : '') + (count === 0 ? ' disabled' : '') + '>' +
                '<span><strong>' + escHtml(label) + '</strong> (' + count + ')</span>' +
            '</label>';
        }
        function mkTable(headers, rowsHtml) {
            if (!rowsHtml) return '';
            return '<div class="table-wrap mb-2" style="max-height:135px;overflow:auto;border:1px solid var(--border);border-radius:6px;">' +
                '<table class="data-table" style="font-size:11.5px;margin:0;"><thead><tr>' +
                headers.map(function (h) { return '<th>' + escHtml(h) + '</th>'; }).join('') +
                '</tr></thead><tbody>' + rowsHtml + '</tbody></table></div>';
        }

        var szRows = diff.sizeChanges.slice(0, 80).map(function (c) {
            return '<tr><td>' + escHtml(c.label) + '</td><td>' + escHtml(c.oldText) + '</td><td><strong>' + escHtml(c.newText) + '</strong></td></tr>';
        }).join('');
        var addMemRows = diff.addedMembers.slice(0, 80).map(function (c) {
            return '<tr><td>' + escHtml(c.label) + '</td><td>' + escHtml(c.kind) + '</td><td>' + (c.kind === 'column' ? (c.dimXMm + '×' + c.dimZMm) : (c.widthMm + '×' + c.depthMm)) + ' mm</td></tr>';
        }).join('');
        var delMemRows = diff.deletedMembers.slice(0, 80).map(function (c) {
            return '<tr><td>' + escHtml(c.label) + '</td><td>' + escHtml(c.kind) + '</td></tr>';
        }).join('');
        var loadRows = diff.newLoads.slice(0, 80).map(function (l) {
            var vTxt = l.kind === 'JOINT' ? ('FX=' + l.fxKn + ' FY=' + l.fyKn + ' FZ=' + l.fzKn)
                : ((l.kind === 'FLOOR' || l.kind === 'ONEWAY') ? (l.sign * l.valueKnM2 + ' kN/m²')
                : (l.sign * l.valueKn + ' (' + l.dir + ')'));
            return '<tr><td>LOAD ' + l.loadNum + ' (' + escHtml(l.bucket.toUpperCase()) + ')</td><td>' + escHtml(l.kind) + '</td><td>' + escHtml(l.label) + '</td><td><strong>' + escHtml(vTxt) + '</strong></td></tr>';
        }).join('');

        var body =
            '<p style="margin:0 0 8px;font-size:12px;">Parsed <strong>' + escHtml(fileName) + '</strong>: ' +
            diff.stats.stdNodes + ' nodes · ' + diff.stats.stdMembers + ' members · ' + diff.stats.stdPlates + ' plates.</p>' +
            warnHtml +
            (totalAny === 0
                ? '<div class="alert alert-success"><div>✓</div><div>No differences found — this <code>.STD</code> file already matches your RCC2STD project.</div></div>'
                : '<div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:8px;padding:8px;background:#f8fafc;border:1px solid var(--border);border-radius:6px;">' +
                    mkCheck('sync-chk-sizes', 'Size & BETA Changes', diff.sizeChanges.length, true) +
                    mkCheck('sync-chk-addm', 'Added Columns / Beams', diff.addedMembers.length, true) +
                    mkCheck('sync-chk-delm', 'Deleted Columns / Beams', diff.deletedMembers.length, false) +
                    mkCheck('sync-chk-addp', 'Added Slabs', diff.addedPlates.length, true) +
                    mkCheck('sync-chk-delp', 'Deleted Slabs', diff.deletedPlates.length, false) +
                    mkCheck('sync-chk-loads', 'New Loads (DL / LL / WL)', diff.newLoads.length, true) +
                  '</div>' +
                  mkTable(['Member / Slab', 'Old', 'New'], szRows) +
                  mkTable(['Added Member', 'Kind', 'Size'], addMemRows) +
                  mkTable(['Deleted Member (unchecked by default)', 'Kind'], delMemRows) +
                  mkTable(['Load Case', 'Type', 'Description', 'Value (SI)'], loadRows));

        var buttons = [{ label: 'Close', cls: 'btn' }];
        if (totalAny > 0) {
            buttons.push({
                label: 'Apply Selected Updates',
                cls: 'btn btn-success',
                onClick: function () {
                    push3DUndoSnapshot('Sync from updated .STD (' + fileName + ')');
                    var counts = StdSync.applyDiff(state.project, state.lastResult.model, diff, {
                        syncIds: true,
                        sizes: Boolean($('sync-chk-sizes') && $('sync-chk-sizes').checked),
                        addMem: Boolean($('sync-chk-addm') && $('sync-chk-addm').checked),
                        delMem: Boolean($('sync-chk-delm') && $('sync-chk-delm').checked),
                        addPl: Boolean($('sync-chk-addp') && $('sync-chk-addp').checked),
                        delPl: Boolean($('sync-chk-delp') && $('sync-chk-delp').checked),
                        loads: Boolean($('sync-chk-loads') && $('sync-chk-loads').checked)
                    });
                    ensureModelGenerated();
                    renderOverviewStats();
                    renderRemovedMembersList();
                    renderRemovedPlatesList();
                    renderCustomBeamsList();
                    renderCustomPlatesList();
                    renderDrawingsTabSummary();
                    if (typeof _renderDeadLoadCalc === 'function') _renderDeadLoadCalc();
                    if (typeof _renderLiveLoadCalc === 'function') _renderLiveLoadCalc();
                    if (typeof _renderWindLoadCalc === 'function') _renderWindLoadCalc();
                    if (ThreePreview.initialized) { ThreePreview.clearSelection(); ThreePreview.updateModel(state.project, state.lastResult, true); }
                    var msg = 'Synced from ' + fileName + ': ' + counts.ids + ' ID(s), ' + counts.sizes + ' size/BETA, +' + counts.addMem + '/−' + counts.delMem + ' members, +' + counts.addPl + '/−' + counts.delPl + ' slabs, ' + counts.loads + ' load(s). (Ctrl+Z to undo)';
                    if ($('std-sync-status')) $('std-sync-status').textContent = msg;
                    showToast(msg, 'success');
                }
            });
        }
        showModal('Review Updated .STD Sync Changes', body, buttons);
    }

    function handleImportUpdatedStdFile(file) {
        if (!file || typeof StdSync === 'undefined') return;
        ensureModelGenerated();
        var reader = new FileReader();
        reader.onload = function () {
            try {
                var parsed = StdSync.parseStd(String(reader.result || ''));
                var curStdObj = StaadGenerator.generateStdText(state.project, state.lastResult.model, state.lastResult.validation);
                var curStd = typeof curStdObj === 'string' ? curStdObj : curStdObj.text;
                var diff = StdSync.computeDiff(state.project, state.lastResult.model, curStd, parsed);
                openStdSyncReviewModal(file.name, diff);
            } catch (err) {
                showToast('Failed to parse .STD file: ' + err.message, 'error');
            }
        };
        reader.readAsText(file);
    }

    function initDrawingsAndStdSyncUI() {
        [['geom-x-prefix', 'xPrefix'], ['geom-z-prefix', 'zPrefix'], ['geom-x-labels', 'customXLabels'], ['geom-z-labels', 'customZLabels']].forEach(function (pair) {
            var el = $(pair[0]);
            if (!el) return;
            el.addEventListener('input', function () {
                state.project.geometry[pair[1]] = el.value;
                updateGeometryUI();
                ensureModelGenerated();
                renderOverviewStats();
            });
        });
        if ($('btn-dwg-sync-std')) $('btn-dwg-sync-std').onclick = function () { switchTab('save-load'); };
        if ($('btn-dwg-open-3d')) $('btn-dwg-open-3d').onclick = function () { switchTab('preview-3d'); };
        if ($('dwg-plan-type')) $('dwg-plan-type').onchange = renderDrawingPlanPreview;
        if ($('dwg-level-select')) $('dwg-level-select').onchange = renderDrawingPlanPreview;
        if ($('dwg-unit')) $('dwg-unit').onchange = renderDrawingPlanPreview;
        ['dwg-opt-beam-lbl', 'dwg-opt-sec-sp', 'dwg-opt-col-lbl', 'dwg-opt-slabs', 'dwg-opt-use-design', 'dwg-opt-beam-sections', 'dwg-opt-beam-summary', 'dwg-opt-col-sections', 'dwg-opt-use-template', 'dwg-opt-titleblock'].forEach(function (id) {
            if ($(id)) $(id).onchange = renderDrawingPlanPreview;
        });
        // Staircase Wizard wiring (Tab 3)
        function renderStaircasesList() {
            var box = $('staircases-list');
            if (!box) return;
            var list = (state.project && state.project.options && Array.isArray(state.project.options.staircases)) ? state.project.options.staircases : [];
            if (!list.length) {
                box.innerHTML = '<div class="text-muted" style="font-size:12px;">No staircases added yet. Click <strong>+ Staircase Wizard...</strong> to add a Dog-Legged or Open-Well staircase.</div>';
                return;
            }
            box.innerHTML = list.map(function (st) {
                return '<div style="display:flex;justify-content:space-between;align-items:center;padding:6px 10px;border:1px solid #cbd5e1;border-radius:6px;margin-bottom:6px;font-size:12px;background:#f8fafc;">' +
                    '<div><strong>' + escHtml(st.name) + '</strong> (' + (st.type === 'open_well' ? 'Open-Well' : 'Dog-Legged') + ' · ' + escHtml(st.mode) + ') — Elev ' + st.baseElevM + '→' + st.topElevM + ' m (mid ' + st.midElevM + ' m), Going ' + st.goingM + ' m, Flight DL/LL ' + st.reactFlightDLKnM + '/' + st.reactFlightLLKnM + ' kN/m</div>' +
                    '<button type="button" class="btn btn-sm btn-danger" data-del-stair="' + escHtml(st.id) + '">Remove</button></div>';
            }).join('');
            box.querySelectorAll('[data-del-stair]').forEach(function (btn) {
                btn.onclick = function () {
                    if (typeof StaircaseWizard !== 'undefined') StaircaseWizard.removeFromProject(state.project, btn.getAttribute('data-del-stair'));
                    renderStaircasesList();
                    renderRaisedZonesTable();
                    ensureModelGenerated();
                    showToast('Staircase removed.', 'info');
                };
            });
        }
        function openStaircaseWizardModal() {
            if (typeof StaircaseWizard === 'undefined') { showToast('Staircase Wizard module unavailable.', 'error'); return; }
            ensureModelGenerated();
            var grid = (state.lastResult && state.lastResult.grid) ? state.lastResult.grid : null;
            var toM = (state.project && state.project.lengthUnit === 'MILLIMETER') ? 0.001 : 1.0;
            var xGs = (grid && grid.xCoords ? grid.xCoords.map(function (c, i) { return { pos: c * toM, label: (grid.xLabels && grid.xLabels[i]) || ('X' + (i + 1)) }; }) : []);
            var zGs = (grid && grid.zCoords ? grid.zCoords.map(function (c, i) { return { pos: c * toM, label: (grid.zLabels && grid.zLabels[i]) || ('Z' + (i + 1)) }; }) : []);
            var bays = [];
            if (xGs.length >= 2 && zGs.length >= 2) {
                for (var ix = 0; ix < xGs.length - 1; ix++) {
                    for (var iz = 0; iz < zGs.length - 1; iz++) {
                        bays.push({
                            label: xGs[ix].label + '–' + xGs[ix + 1].label + ' / ' + zGs[iz].label + '–' + zGs[iz + 1].label,
                            x1: xGs[ix].pos, x2: xGs[ix + 1].pos, z1: zGs[iz].pos, z2: zGs[iz + 1].pos
                        });
                    }
                }
            }
            var def = StaircaseWizard.defaultSpec();
            if (grid && grid.activeLevels && grid.activeLevels.length >= 2) {
                var flLevels = grid.activeLevels.filter(function (l) { return l.category === 'floor' || l.category === 'roof' || l.category === 'plinth'; });
                if (flLevels.length >= 2) {
                    def.baseElevM = Number((flLevels[0].elevation * toM).toFixed(3));
                    def.topElevM = Number((flLevels[1].elevation * toM).toFixed(3));
                }
            }
            var old = document.getElementById('staircase-modal-overlay');
            if (old) old.remove();
            var ov = document.createElement('div');
            ov.id = 'staircase-modal-overlay';
            ov.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,0.18);z-index:9999;pointer-events:auto;';
            var lblCss = 'display:block;font-size:11px;font-weight:600;color:#334155;margin-bottom:3px;';
            var inpCss = 'width:100%;box-sizing:border-box;padding:5px 7px;border:1px solid #cbd5e1;border-radius:5px;font-size:12px;background:#fff;color:#0f172a;';
            var bayOpts = '<option value="">— Click a bay on plan or pick here —</option>' + bays.map(function (b, idx) {
                return '<option value="' + idx + '">' + escHtml(b.label) + '  (X: ' + b.x1.toFixed(2) + '..' + b.x2.toFixed(2) + ', Z: ' + b.z1.toFixed(2) + '..' + b.z2.toFixed(2) + ' m)</option>';
            }).join('');
            ov.innerHTML =
                '<div id="staircase-modal-card" style="position:fixed;top:40px;left:50%;transform:translateX(-50%);background:#fff;border:1px solid #cbd5e1;border-radius:10px;max-width:740px;width:95vw;max-height:92vh;overflow:auto;box-shadow:0 22px 55px rgba(15,23,42,0.28);font-size:12px;">' +
                '<div id="staircase-modal-hdr" style="display:flex;justify-content:space-between;align-items:center;padding:12px 16px;background:#f8fafc;border-bottom:1px solid #e2e8f0;border-radius:10px 10px 0 0;cursor:move;user-select:none;" title="Drag to move window">' +
                '<div style="display:flex;align-items:center;gap:8px;"><span style="color:#64748b;font-size:14px;">⠿</span><h3 style="margin:0;color:#0f172a;font-size:15px;">Dog-Legged / Open-Well Staircase Wizard</h3></div>' +
                '<button type="button" class="btn btn-sm" id="st-close">✕</button></div>' +
                '<div style="padding:14px 16px;">' +
                '<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:10px;">' +
                '<div><label style="' + lblCss + '">Name</label><input style="' + inpCss + '" id="st-name" value="' + escHtml(def.name) + '"></div>' +
                '<div><label style="' + lblCss + '">Type</label><select style="' + inpCss + '" id="st-type"><option value="dog_legged">Dog-Legged</option><option value="open_well">Open-Well</option></select></div>' +
                '<div><label style="' + lblCss + '">Mode</label><select style="' + inpCss + '" id="st-mode"><option value="geometry">Mid-Landing + Column Split</option><option value="reactions">Equivalent Flight UDLs Only</option></select></div>' +
                '<div><label style="' + lblCss + '">Base Elev (m)</label><input style="' + inpCss + '" type="number" step="0.1" id="st-base" value="' + def.baseElevM + '"></div>' +
                '<div><label style="' + lblCss + '">Top Elev (m)</label><input style="' + inpCss + '" type="number" step="0.1" id="st-top" value="' + def.topElevM + '"></div>' +
                '<div><label style="' + lblCss + '">Direction</label><select style="' + inpCss + '" id="st-dir"><option value="+X">+X (Right)</option><option value="-X">-X (Left)</option><option value="+Z">+Z (Down)</option><option value="-Z">-Z (Up)</option></select></div>' +
                '<div><label style="' + lblCss + '">Origin X (m)</label><input style="' + inpCss + '" type="number" step="0.1" id="st-ox" value="' + def.originX + '"></div>' +
                '<div><label style="' + lblCss + '">Origin Z (m)</label><input style="' + inpCss + '" type="number" step="0.1" id="st-oz" value="' + def.originZ + '"></div>' +
                '<div><label style="' + lblCss + '">Flight Width (m)</label><input style="' + inpCss + '" type="number" step="0.05" id="st-fw" value="' + def.flightWidthM + '"></div>' +
                '<div><label style="' + lblCss + '">Riser (mm)</label><input style="' + inpCss + '" type="number" id="st-riser" value="' + def.riserMm + '"></div>' +
                '<div><label style="' + lblCss + '">Tread (mm)</label><input style="' + inpCss + '" type="number" id="st-tread" value="' + def.treadMm + '"></div>' +
                '<div><label style="' + lblCss + '">Waist Thk (mm)</label><input style="' + inpCss + '" type="number" id="st-waist" value="' + def.waistThkMm + '"></div>' +
                '<div><label style="' + lblCss + '">Mid-Land W (m)</label><input style="' + inpCss + '" type="number" step="0.1" id="st-landw" value="' + def.midLandingWidthM + '"></div>' +
                '<div><label style="' + lblCss + '">Well Gap (m)</label><input style="' + inpCss + '" type="number" step="0.05" id="st-gap" value="' + def.wellGapM + '"></div>' +
                '<div><label style="' + lblCss + '">Live Load (kN/m²)</label><input style="' + inpCss + '" type="number" step="0.5" id="st-ll" value="' + def.liveLoadKnM2 + '"></div>' +
                '</div>' +
                '<div style="border:1px solid #cbd5e1;border-radius:8px;padding:10px;margin-bottom:10px;background:#f8fafc;">' +
                '<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;margin-bottom:6px;">' +
                '<strong style="color:#0f172a;font-size:12px;">Choose Staircase Location in Plan (X–Z)</strong>' +
                '<div style="display:flex;gap:6px;align-items:center;">' +
                '<select id="st-bay-pick" style="padding:3px 6px;border:1px solid #cbd5e1;border-radius:5px;font-size:11.5px;max-width:260px;">' + bayOpts + '</select>' +
                '<label style="display:flex;align-items:center;gap:4px;font-size:11px;margin:0;color:#475569;"><input type="checkbox" id="st-snap-grid" checked>Snap to grid</label>' +
                '</div></div>' +
                '<div id="st-plan-wrap" style="background:#fff;border:1px solid #e2e8f0;border-radius:6px;overflow:hidden;text-align:center;"></div>' +
                '<div style="font-size:10.5px;color:#64748b;margin-top:4px;">Click anywhere on the X–Z plan above to set the staircase origin (blue = flights, amber = mid-landing, arrow = direction).</div>' +
                '</div>' +
                '<div id="st-preview" style="background:#f0f9ff;border:1px solid #bae6fd;border-radius:6px;padding:8px 10px;margin-bottom:12px;font-size:12px;"></div>' +
                '<div style="display:flex;justify-content:flex-end;gap:8px;"><button type="button" class="btn btn-sm" id="st-cancel">Cancel</button><button type="button" class="btn btn-sm btn-primary" id="st-add">Add Staircase to Model</button></div>' +
                '</div></div>';
            document.body.appendChild(ov);

            // Make card smoothly draggable by its header bar
            var card = $('staircase-modal-card'), hdr = $('staircase-modal-hdr');
            var dragging = false, startX = 0, startY = 0, origL = 0, origT = 0;
            hdr.addEventListener('mousedown', function (e) {
                if (e.target && e.target.id === 'st-close') return;
                var rect = card.getBoundingClientRect();
                card.style.transform = 'none';
                card.style.left = rect.left + 'px';
                card.style.top = rect.top + 'px';
                dragging = true; startX = e.clientX; startY = e.clientY;
                origL = rect.left; origT = rect.top;
                e.preventDefault();
            });
            function onDragMove(e) {
                if (!dragging) return;
                var nx = Math.max(4, Math.min(window.innerWidth - 120, origL + (e.clientX - startX)));
                var ny = Math.max(4, Math.min(window.innerHeight - 60, origT + (e.clientY - startY)));
                card.style.left = nx + 'px';
                card.style.top = ny + 'px';
            }
            function onDragUp() { dragging = false; }
            window.addEventListener('mousemove', onDragMove);
            window.addEventListener('mouseup', onDragUp);
            function closeModal() {
                window.removeEventListener('mousemove', onDragMove);
                window.removeEventListener('mouseup', onDragUp);
                ov.remove();
            }

            function readSpec() {
                return {
                    id: 'st_' + Date.now().toString(36),
                    name: $('st-name').value || 'Staircase',
                    type: $('st-type').value, mode: $('st-mode').value,
                    baseElevM: Number($('st-base').value), topElevM: Number($('st-top').value),
                    dir: $('st-dir').value, originX: Number($('st-ox').value), originZ: Number($('st-oz').value),
                    flightWidthM: Number($('st-fw').value), riserMm: Number($('st-riser').value),
                    treadMm: Number($('st-tread').value), waistThkMm: Number($('st-waist').value),
                    midLandingWidthM: Number($('st-landw').value), wellGapM: Number($('st-gap').value),
                    liveLoadKnM2: Number($('st-ll').value)
                };
            }

            function renderStairPlan(c) {
                var pw = $('st-plan-wrap');
                if (!pw) return;
                var minX = xGs.length ? xGs[0].pos : 0;
                var maxX = xGs.length ? xGs[xGs.length - 1].pos : Math.max(10, c.footprint.x2);
                var minZ = zGs.length ? zGs[0].pos : 0;
                var maxZ = zGs.length ? zGs[zGs.length - 1].pos : Math.max(8, c.footprint.z2);
                minX = Math.min(minX, c.footprint.x1); maxX = Math.max(maxX, c.footprint.x2);
                minZ = Math.min(minZ, c.footprint.z1); maxZ = Math.max(maxZ, c.footprint.z2);
                var spanX = Math.max(1, maxX - minX), spanZ = Math.max(1, maxZ - minZ);
                var pad = Math.max(spanX, spanZ) * 0.14;
                var vbX = minX - pad, vbY = minZ - pad, vbW = spanX + 2 * pad, vbH = spanZ + 2 * pad;
                var fs = Math.max(0.28, Math.min(vbW, vbH) * 0.045);
                var sw = Math.max(0.03, Math.min(vbW, vbH) * 0.006);
                var parts = ['<svg id="st-plan-svg" viewBox="' + vbX.toFixed(2) + ' ' + vbY.toFixed(2) + ' ' + vbW.toFixed(2) + ' ' + vbH.toFixed(2) + '" style="width:100%;height:190px;cursor:crosshair;display:block;font-family:Segoe UI,Arial,sans-serif;">'];
                // Bays
                bays.forEach(function (b) {
                    parts.push('<rect x="' + b.x1 + '" y="' + b.z1 + '" width="' + (b.x2 - b.x1) + '" height="' + (b.z2 - b.z1) + '" fill="#f8fafc" stroke="#cbd5e1" stroke-width="' + sw + '"/>');
                });
                // Grids
                xGs.forEach(function (g) {
                    parts.push('<line x1="' + g.pos + '" y1="' + (minZ - pad * 0.45) + '" x2="' + g.pos + '" y2="' + (maxZ + pad * 0.45) + '" stroke="#94a3b8" stroke-width="' + (sw * 0.7) + '" stroke-dasharray="' + (fs * 0.6) + ' ' + (fs * 0.35) + '"/>');
                    parts.push('<text x="' + g.pos + '" y="' + (minZ - pad * 0.55) + '" text-anchor="middle" font-size="' + (fs * 0.9) + '" font-weight="700" fill="#1e3a8a">' + escHtml(g.label) + '</text>');
                });
                zGs.forEach(function (g) {
                    parts.push('<line x1="' + (minX - pad * 0.45) + '" y1="' + g.pos + '" x2="' + (maxX + pad * 0.45) + '" y2="' + g.pos + '" stroke="#94a3b8" stroke-width="' + (sw * 0.7) + '" stroke-dasharray="' + (fs * 0.6) + ' ' + (fs * 0.35) + '"/>');
                    parts.push('<text x="' + (minX - pad * 0.55) + '" y="' + (g.pos + fs * 0.3) + '" text-anchor="end" font-size="' + (fs * 0.9) + '" font-weight="700" fill="#1e3a8a">' + escHtml(g.label) + '</text>');
                });
                // Staircase Footprint (blue) + Mid-Landing (amber)
                var fp = c.footprint, lb = c.landingBox;
                parts.push('<rect x="' + fp.x1 + '" y="' + fp.z1 + '" width="' + Math.max(0.2, fp.x2 - fp.x1) + '" height="' + Math.max(0.2, fp.z2 - fp.z1) + '" fill="#3b82f6" fill-opacity="0.28" stroke="#1d4ed8" stroke-width="' + (sw * 1.5) + '"/>');
                parts.push('<rect x="' + lb.x1 + '" y="' + lb.z1 + '" width="' + Math.max(0.2, lb.x2 - lb.x1) + '" height="' + Math.max(0.2, lb.z2 - lb.z1) + '" fill="#f59e0b" fill-opacity="0.48" stroke="#b45309" stroke-width="' + (sw * 1.4) + '"/>');
                // Origin dot
                parts.push('<circle cx="' + c.spec.originX + '" cy="' + c.spec.originZ + '" r="' + (fs * 0.35) + '" fill="#dc2626" stroke="#fff" stroke-width="' + (sw * 0.7) + '"/>');
                parts.push('<text x="' + ((fp.x1 + fp.x2) * 0.5) + '" y="' + ((fp.z1 + fp.z2) * 0.5 + fs * 0.3) + '" text-anchor="middle" font-size="' + (fs * 0.8) + '" font-weight="700" fill="#1e3a8a">' + escHtml(c.spec.dir) + ' STAIR</text>');
                parts.push('</svg>');
                pw.innerHTML = parts.join('');
                var svg = $('st-plan-svg');
                if (svg) {
                    svg.onclick = function (ev) {
                        var pt = svg.createSVGPoint();
                        pt.x = ev.clientX; pt.y = ev.clientY;
                        var ctm = svg.getScreenCTM();
                        if (!ctm) return;
                        var wp = pt.matrixTransform(ctm.inverse());
                        var rx = wp.x, rz = wp.y;
                        if ($('st-snap-grid') && $('st-snap-grid').checked && xGs.length && zGs.length) {
                            var bx = xGs.reduce(function (a, b) { return Math.abs(b.pos - rx) < Math.abs(a.pos - rx) ? b : a; });
                            var bz = zGs.reduce(function (a, b) { return Math.abs(b.pos - rz) < Math.abs(a.pos - rz) ? b : a; });
                            rx = bx.pos; rz = bz.pos;
                        }
                        $('st-ox').value = Number(rx.toFixed(2));
                        $('st-oz').value = Number(rz.toFixed(2));
                        updPrev();
                    };
                }
            }

            if ($('st-bay-pick')) {
                $('st-bay-pick').onchange = function () {
                    var idx = parseInt(this.value, 10);
                    if (!isFinite(idx) || !bays[idx]) return;
                    var b = bays[idx];
                    $('st-ox').value = Number(b.x1.toFixed(2));
                    $('st-oz').value = Number(b.z1.toFixed(2));
                    updPrev();
                };
            }

            function updPrev() {
                var c = StaircaseWizard.compute(readSpec());
                $('st-preview').innerHTML = '<strong>Calculated:</strong> ' + c.nRisersPerFlight + ' risers/flight @ ' + c.actualRiserMm + ' mm · ' + c.nTreadsPerFlight + ' treads @ ' + c.treadMm + ' mm · Going = <strong>' + c.goingM + ' m</strong> · Mid-Landing Elev = <strong>' + c.midElevM + ' m</strong> · Footprint = ' + c.totalRunM + ' × ' + c.totalWidthM + ' m · Flight Load DL/LL = <strong>' + c.reactFlightDLKnM + ' / ' + c.reactFlightLLKnM + ' kN/m</strong>';
                renderStairPlan(c);
            }
            ov.querySelectorAll('input,select').forEach(function (el) {
                if (el.id === 'st-bay-pick') return;
                el.oninput = updPrev; el.onchange = updPrev;
            });
            updPrev();
            $('st-close').onclick = $('st-cancel').onclick = closeModal;
            $('st-add').onclick = function () {
                StaircaseWizard.applyToProject(state.project, readSpec());
                closeModal();
                renderStaircasesList();
                renderRaisedZonesTable();
                ensureModelGenerated();
                showToast('Staircase added at (' + readSpec().originX + ', ' + readSpec().originZ + ') m with mid-landing & flight loads.', 'success');
            };
        }
        if ($('btn-add-staircase')) $('btn-add-staircase').onclick = openStaircaseWizardModal;
        renderStaircasesList();
        var tplBtn = $('btn-dwg-template-upload'), tplInput = $('dwg-template-file-input'), tplReset = $('btn-dwg-template-reset');
        if (tplBtn && tplInput) {
            tplBtn.onclick = function () { tplInput.value = ''; tplInput.click(); };
            tplInput.onchange = function () { if (tplInput.files && tplInput.files[0]) handleCustomDxfTemplateUpload(tplInput.files[0]); };
        }
        if (tplReset) {
            tplReset.onclick = function () {
                _customDxfTemplate = null;
                try { localStorage.removeItem(_DXF_TPL_STORE_KEY); } catch (e) {}
                if ($('dwg-opt-use-template')) $('dwg-opt-use-template').checked = true;
                updateDwgTemplateBanner();
                renderDrawingPlanPreview();
                showToast('Reset DXF template to built-in default (TEMPLATE.dxf).', 'info');
            };
        }
        updateDwgTemplateBanner();
        if ($('btn-dwg-dl-one')) $('btn-dwg-dl-one').onclick = function () { exportDxfFile(false); };
        if ($('btn-dwg-dl-all')) $('btn-dwg-dl-all').onclick = function () { exportDxfFile(true); };
        var dz = $('std-sync-dropzone'), fi = $('std-sync-file-input');
        if (dz && fi) {
            dz.onclick = function () { fi.value = ''; fi.click(); };
            dz.ondragover = function (e) { e.preventDefault(); dz.classList.add('dragover'); };
            dz.ondragleave = function () { dz.classList.remove('dragover'); };
            dz.ondrop = function (e) {
                e.preventDefault(); dz.classList.remove('dragover');
                if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) handleImportUpdatedStdFile(e.dataTransfer.files[0]);
            };
            fi.onchange = function () { if (fi.files && fi.files[0]) handleImportUpdatedStdFile(fi.files[0]); };
        }
    }

    var _docSnapshot3D = null;
    var _docEditMode = false;
    var _docHasEdits = false;
    var _external3DGeom = null;

    function buildCurrentDesignDocHtml() {
        if (typeof DesignDocGenerator === 'undefined') return '';
        var res = state.lastResult || {};
        var extB = (window.DesignSummaryUI && window.DesignSummaryUI.getPreviewBundle) ? window.DesignSummaryUI.getPreviewBundle() : null;
        var docProj = extB ? extB.project : state.project;
        var docGrid = extB ? extB.result.grid : res.grid;
        var docModel = extB ? extB.result.model : res.model;
        var stdText = '';
        if (extB) {
            var eG = (window.DesignSummaryUI && window.DesignSummaryUI.getExternalGeometry) ? window.DesignSummaryUI.getExternalGeometry() : null;
            stdText = (eG && eG.rawStdText) ? eG.rawStdText : '';
        } else if (state.manualStdText) {
            stdText = state.manualStdText;
        } else if (!extB && res.model && typeof StaadGenerator !== 'undefined' && StaadGenerator.generateStdText) {
            try {
                var stObj = StaadGenerator.generateStdText(state.project, res.model, res.validation);
                stdText = typeof stObj === 'string' ? stObj : (stObj && stObj.text ? stObj.text : '');
            } catch (e) { stdText = res.stdText || ''; }
        } else if (!extB) {
            stdText = res.stdText || '';
        }
        var designRes = (window.DesignSummaryUI && window.DesignSummaryUI.getResult) ? window.DesignSummaryUI.getResult() : null;
        return DesignDocGenerator.buildDocumentHtml({
            project: docProj,
            grid: docGrid,
            model: docModel,
            stdText: stdText,
            designResult: designRes,
            snapshot3D: _docSnapshot3D,
            meta: {
                docTitle: ($('doc-title') && $('doc-title').value) || 'Structural Design Basis & Calculation Report',
                docNo: ($('doc-no') && $('doc-no').value) || 'STR-CAL-001',
                rev: ($('doc-rev') && $('doc-rev').value) || 'R0',
                date: ($('doc-date') && $('doc-date').value) || new Date().toISOString().slice(0, 10),
                client: ($('doc-client') && $('doc-client').value) || '',
                location: ($('doc-location') && $('doc-location').value) || '',
                preparedBy: ($('doc-prepared') && $('doc-prepared').value) || '',
                checkedBy: ($('doc-checked') && $('doc-checked').value) || ''
            },
            sections: {
                cover: !$('doc-sec-cover') || $('doc-sec-cover').checked,
                toc: !$('doc-sec-toc') || $('doc-sec-toc').checked,
                geometry: !$('doc-sec-geom') || $('doc-sec-geom').checked,
                loads: !$('doc-sec-loads') || $('doc-sec-loads').checked,
                combs: !$('doc-sec-combs') || $('doc-sec-combs').checked,
                beams: !$('doc-sec-beams') || $('doc-sec-beams').checked,
                columns: !$('doc-sec-cols') || $('doc-sec-cols').checked,
                boq: !$('doc-sec-boq') || $('doc-sec-boq').checked
            }
        });
    }

    function applyDocEditModeToFrame() {
        var frame = $('doc-preview-frame');
        var tb = $('doc-edit-toolbar');
        var btn = $('btn-doc-edit-toggle');
        if (tb) tb.style.display = _docEditMode ? 'flex' : 'none';
        if (btn) {
            btn.textContent = _docEditMode ? 'Finish Editing' : 'Edit Document';
            btn.className = _docEditMode ? 'btn btn-sm btn-warning' : 'btn btn-sm';
        }
        try {
            var doc = frame && frame.contentDocument;
            if (doc) {
                doc.designMode = _docEditMode ? 'on' : 'off';
                if (_docEditMode && doc.body) {
                    doc.body.oninput = function () { _docHasEdits = true; };
                }
            }
        } catch (e) { /* ignore cross-origin */ }
    }

    function renderDesignDocPreview(forceReset) {
        var frame = $('doc-preview-frame');
        if (!frame || typeof DesignDocGenerator === 'undefined') return;
        if (_docHasEdits && !forceReset) {
            applyDocEditModeToFrame();
            return;
        }
        if (!_docSnapshot3D && typeof ThreePreview !== 'undefined' && ThreePreview.captureSnapshot) {
            _docSnapshot3D = ThreePreview.captureSnapshot();
        }
        var b3d = $('doc-3d-badge');
        if (b3d) {
            b3d.textContent = _docSnapshot3D ? 'Live 3D Snapshot Embedded' : 'Isometric SVG 3D View';
            b3d.className = 'tag ' + (_docSnapshot3D ? 'tag-green' : 'tag-blue');
        }
        var status = $('doc-status-line');
        var dRes = (window.DesignSummaryUI && window.DesignSummaryUI.getResult) ? window.DesignSummaryUI.getResult() : null;
        if (status) {
            status.textContent = dRes
                ? ('Design Summary linked: ' + dRes.kpis.beamGroups + ' beam groups, ' + dRes.kpis.columnCount + ' columns, ' + dRes.kpis.totalConcreteM3 + ' m³ concrete, ' + dRes.kpis.totalSteelMT + ' MT rebar.')
                : 'No .ANL Design Summary loaded yet — Beam/Column Summary sections will show placeholder until Tab 8 is loaded.';
        }
        _docHasEdits = false;
        frame.onload = function () { applyDocEditModeToFrame(); };
        frame.srcdoc = buildCurrentDesignDocHtml();
    }

    function getLiveDocHtmlForExport() {
        var frame = $('doc-preview-frame');
        try {
            if (_docHasEdits && frame && frame.contentDocument && frame.contentDocument.documentElement) {
                return '<!DOCTYPE html>' + frame.contentDocument.documentElement.outerHTML;
            }
        } catch (e) { /* fallback */ }
        return buildCurrentDesignDocHtml();
    }

    function initDesignDocUI() {
        if ($('doc-date') && !$('doc-date').value) $('doc-date').value = new Date().toISOString().slice(0, 10);
        ['doc-title', 'doc-no', 'doc-rev', 'doc-date', 'doc-client', 'doc-location', 'doc-prepared', 'doc-checked',
         'doc-sec-cover', 'doc-sec-toc', 'doc-sec-geom', 'doc-sec-loads', 'doc-sec-combs', 'doc-sec-beams', 'doc-sec-cols', 'doc-sec-boq'].forEach(function (id) {
            var el = $(id);
            if (el) el.onchange = function () { renderDesignDocPreview(false); };
        });
        if ($('btn-doc-edit-toggle')) $('btn-doc-edit-toggle').onclick = function () {
            _docEditMode = !_docEditMode;
            applyDocEditModeToFrame();
            showToast(_docEditMode ? 'Edit mode ON — click anywhere in the document to modify text or tables.' : 'Edit mode locked. Your edits are preserved for export.', 'info');
        };
        document.querySelectorAll('[data-doc-cmd]').forEach(function (btn) {
            btn.onclick = function () {
                var frame = $('doc-preview-frame');
                try {
                    if (frame && frame.contentDocument) {
                        frame.contentWindow.focus();
                        frame.contentDocument.execCommand(btn.getAttribute('data-doc-cmd'), false, null);
                        _docHasEdits = true;
                    }
                } catch (e) { /* ignore */ }
            };
        });
        if ($('btn-doc-add-note')) $('btn-doc-add-note').onclick = function () {
            var frame = $('doc-preview-frame');
            try {
                if (frame && frame.contentDocument) {
                    var wrap = frame.contentDocument.querySelector('.page-wrap');
                    if (wrap) {
                        var pEl = frame.contentDocument.createElement('p');
                        pEl.style.cssText = 'border-left:3px solid #1e3a8a;padding:6px 10px;background:#f8fafc;margin:10px 0;';
                        pEl.textContent = 'Engineering Note: Enter additional design remarks or assumptions here.';
                        wrap.appendChild(pEl);
                        pEl.scrollIntoView({ behavior: 'smooth' });
                        _docHasEdits = true;
                    }
                }
            } catch (e) { /* ignore */ }
        };
        if ($('btn-doc-reset-auto')) $('btn-doc-reset-auto').onclick = function () {
            confirmClear('Reset Document to Auto-Generated', 'Discard manual text edits in the document preview and regenerate from current model data?', function () {
                _docHasEdits = false;
                renderDesignDocPreview(true);
                showToast('Document regenerated from current project data.', 'success');
            });
        };
        if ($('btn-doc-capture-3d')) $('btn-doc-capture-3d').onclick = function () {
            if (typeof ThreePreview !== 'undefined' && ThreePreview.captureSnapshot) {
                var snap = ThreePreview.captureSnapshot();
                if (snap) { _docSnapshot3D = snap; _docHasEdits = false; renderDesignDocPreview(true); showToast('Captured current 3D Model Preview snapshot!', 'success'); return; }
            }
            showToast('Open Tab 5 (3D Model Preview) first to capture a WebGL screenshot. Using isometric SVG fallback.', 'info');
            renderDesignDocPreview(true);
        };
        if ($('btn-doc-refresh')) $('btn-doc-refresh').onclick = function () {
            if (_docHasEdits) {
                confirmClear('Refresh & Replace Manual Edits', 'You have manual edits in the document. Regenerating will replace them with fresh model data.', function () {
                    renderDesignDocPreview(true);
                });
            } else {
                renderDesignDocPreview(true);
            }
        };
        if ($('btn-doc-print')) $('btn-doc-print').onclick = function () {
            var frame = $('doc-preview-frame');
            if (!frame) return;
            if (!frame.srcdoc) renderDesignDocPreview(true);
            setTimeout(function () { if (frame.contentWindow) { frame.contentWindow.focus(); frame.contentWindow.print(); } }, 200);
        };
        if ($('btn-doc-dl-docx')) $('btn-doc-dl-docx').onclick = function () {
            ensureModelGenerated();
            var frame = $('doc-preview-frame');
            try {
                var pageWrap = (frame && frame.contentDocument) ? frame.contentDocument.querySelector('.page-wrap') : null;
                if (!pageWrap) {
                    var tmp = document.createElement('div');
                    tmp.innerHTML = buildCurrentDesignDocHtml();
                    pageWrap = tmp.querySelector('.page-wrap');
                }
                var bytes = DesignDocGenerator.buildDocxBytes(pageWrap, {});
                var fname = ((state.project.projectName || 'RCC2STD').replace(/[^a-zA-Z0-9_-]+/g, '_')) + '_DESIGN_DOCUMENT.docx';
                var blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
                var url = URL.createObjectURL(blob);
                var a = document.createElement('a');
                a.href = url; a.download = fname;
                document.body.appendChild(a); a.click(); document.body.removeChild(a);
                setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
                showToast('Downloaded Word document: ' + fname + (_docHasEdits ? ' (with your edits!)' : ''), 'success');
            } catch (err) {
                showToast('Failed to generate .DOCX: ' + err.message, 'error');
            }
        };
        if ($('btn-doc-dl-html')) $('btn-doc-dl-html').onclick = function () {
            ensureModelGenerated();
            var html = getLiveDocHtmlForExport();
            var base = ((state.project.projectName || 'RCC2STD').replace(/[^a-zA-Z0-9_-]+/g, '_')) + '_DESIGN_DOCUMENT.html';
            if (typeof FileManager !== 'undefined' && FileManager.downloadBlob) FileManager.downloadBlob(base, html, 'text/html');
            showToast('Downloaded ' + base + (_docHasEdits ? ' (with your edits!)' : ''), 'success');
        };
    }

    // -------------------------------------------------------------------------
    // Tab 2: AutoCAD ASCII .DXF Grid & Elevation Importer (Review & Confirm)
    // -------------------------------------------------------------------------
    var _lastDxfParsed = null;

    function initDxfImportUI() {
        var drop = $('dxf-import-dropzone');
        var input = $('dxf-import-file-input');
        if (!drop || !input) return;

        function handleDxfFile(file) {
            if (!file) return;
            var name = file.name || 'drawing.dxf';
            if (/\.dwg$/i.test(name)) {
                showModal(
                    'Convert .DWG to .DXF First',
                    '<p style="margin:0;line-height:1.55;">Native binary <code>.dwg</code> files cannot be parsed directly in a 100% offline browser tool.</p>' +
                    '<p style="margin:10px 0 0;line-height:1.55;">Please open <strong>' + escHtml(name) + '</strong> in AutoCAD or Autodesk DWG TrueView, choose <strong>Save As → AutoCAD DXF (.dxf)</strong> (ASCII R12–R2018), and upload the <code>.dxf</code> file here.</p>',
                    [{ label: 'OK', cls: 'btn btn-primary' }]
                );
                return;
            }
            if (typeof DxfImport === 'undefined') {
                showToast('DXF importer module not loaded.', 'error');
                return;
            }
            var statusEl = $('dxf-import-status');
            if (statusEl) {
                statusEl.style.display = 'block';
                statusEl.innerHTML = '<div style="padding:8px 12px;border:1px solid #bfdbfe;background:#eff6ff;border-radius:6px;font-size:12px;color:#1e40af;">Reading &amp; analysing <strong>' + escHtml(name) + '</strong> (' + (file.size / (1024 * 1024)).toFixed(2) + ' MB)...</div>';
            }
            var reader = new FileReader();
            reader.onload = function (ev) {
                try {
                    var parsed = DxfImport.parseDxf(ev.target.result || '', name);
                    _lastDxfParsed = parsed;
                    var det = DxfImport.detectGeometry(parsed);
                    if (statusEl) {
                        var lvlCnt = (det.levels || []).filter(function (l) { return l.checked; }).length;
                        statusEl.innerHTML =
                            '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 12px;border:1px solid #bbf7d0;background:#f0fdf4;border-radius:6px;font-size:12px;color:#166534;">' +
                                '<div><strong>✓ Parsed ' + escHtml(name) + '</strong> — Unit: <b>' + escHtml(det.detectedUnit) + '</b> · ' + det.plans.length + ' plan(s) · ' + (det.xLabels.length) + '×' + (det.zLabels.length) + ' grids · ' + lvlCnt + ' primary level(s)</div>' +
                                '<button type="button" class="btn btn-sm btn-primary" id="btn-dxf-reopen-review" style="white-space:nowrap;">Review &amp; Apply</button>' +
                            '</div>';
                        var rb = $('btn-dxf-reopen-review');
                        if (rb) rb.onclick = function () { openDxfImportReviewModal(parsed); };
                    }
                    openDxfImportReviewModal(parsed);
                } catch (err) {
                    if (statusEl) {
                        statusEl.innerHTML = '<div style="padding:8px 12px;border:1px solid #fecaca;background:#fef2f2;border-radius:6px;font-size:12px;color:#991b1b;"><strong>Error:</strong> ' + escHtml(err && err.message ? err.message : String(err)) + '</div>';
                    }
                    showToast('Could not parse DXF: ' + (err && err.message ? err.message : err), 'error');
                }
            };
            reader.onerror = function () {
                showToast('Failed to read file.', 'error');
            };
            reader.readAsText(file);
        }

        drop.onclick = function () { input.value = ''; input.click(); };
        input.onchange = function () { if (input.files && input.files[0]) handleDxfFile(input.files[0]); };
        drop.ondragover = function (e) { e.preventDefault(); drop.classList.add('dragover'); };
        drop.ondragleave = function () { drop.classList.remove('dragover'); };
        drop.ondrop = function (e) {
            e.preventDefault();
            drop.classList.remove('dragover');
            if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) handleDxfFile(e.dataTransfer.files[0]);
        };
    }

    function openDxfImportReviewModal(parsed) {
        if (!parsed || typeof DxfImport === 'undefined') return;
        var curOpts = { planIndex: 0 };
        var det = DxfImport.detectGeometry(parsed, curOpts);
        var modalBox = $('app-modal-box');
        var prevMaxW = modalBox ? modalBox.style.maxWidth : '';
        if (modalBox) modalBox.style.maxWidth = '860px';

        function restoreModalWidth() {
            if (modalBox) modalBox.style.maxWidth = prevMaxW;
        }

        function buildBodyHtml(d) {
            var lineOpts = parsed.lineLayers.slice(0, 40).map(function (l) {
                var sel = (d.gridLayers.indexOf(l) >= 0) ? ' selected' : '';
                return '<option value="' + escHtml(l) + '"' + sel + '>' + escHtml(l) + ' (' + (parsed.layerLineCounts[l] || 0) + ' lines)</option>';
            }).join('');
            var textOpts = parsed.textLayers.slice(0, 40).map(function (l) {
                var sel = (d.textLayers.indexOf(l) >= 0) ? ' selected' : '';
                return '<option value="' + escHtml(l) + '"' + sel + '>' + escHtml(l) + ' (' + (parsed.layerTextCounts[l] || 0) + ' texts)</option>';
            }).join('');
            var planOpts = d.plans.length
                ? d.plans.map(function (p) {
                    var sel = (p.index === d.planIndex) ? ' selected' : '';
                    return '<option value="' + p.index + '"' + sel + '>' + escHtml(p.label) + ' [' + p.xCount + '×' + p.zCount + ']</option>';
                }).join('')
                : '<option value="0">No orthogonal grid plan detected on selected layer</option>';

            var lvlRows = (d.levels || []).map(function (lv, idx) {
                var cats = ['floor', 'roof', 'plinth', 'tie_below', 'tie_above', 'founding'];
                var catOpts = cats.map(function (c) {
                    return '<option value="' + c + '"' + (lv.category === c ? ' selected' : '') + '>' + c + '</option>';
                }).join('');
                var refs = ['TOC', 'FFL', 'ROC', 'As specified'];
                var refOpts = refs.map(function (r) {
                    return '<option value="' + r + '"' + (lv.reference === r ? ' selected' : '') + '>' + r + '</option>';
                }).join('');
                return '<tr>' +
                    '<td style="text-align:center;"><input type="checkbox" class="dxf-lv-chk" data-idx="' + idx + '"' + (lv.checked ? ' checked' : '') + '></td>' +
                    '<td><input type="text" class="dxf-lv-name" data-idx="' + idx + '" value="' + escHtml(lv.name) + '" style="width:100%;font-size:11.5px;padding:3px 6px;"></td>' +
                    '<td><select class="dxf-lv-cat" data-idx="' + idx + '" style="width:100%;font-size:11.5px;padding:3px 4px;">' + catOpts + '</select></td>' +
                    '<td><input type="number" step="0.001" class="dxf-lv-elev" data-idx="' + idx + '" value="' + lv.elevation + '" style="width:82px;font-size:11.5px;padding:3px 6px;text-align:right;"></td>' +
                    '<td><select class="dxf-lv-ref" data-idx="' + idx + '" style="width:100%;font-size:11.5px;padding:3px 4px;">' + refOpts + '</select></td>' +
                '</tr>';
            }).join('');

            return '' +
                '<div style="font-size:12px;color:#334155;display:flex;flex-direction:column;gap:12px;max-height:68vh;overflow-y:auto;padding-right:2px;">' +
                    '<div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;padding:8px 10px;">' +
                        '<span><strong>File:</strong> ' + escHtml(parsed.fileName) + '</span>' +
                        '<span class="tag tag-blue">Detected Unit: ' + escHtml(d.detectedUnit.toUpperCase()) + '</span>' +
                        (parsed.acadVer ? '<span class="tag">DXF ' + escHtml(parsed.acadVer) + '</span>' : '') +
                        '<span style="color:#64748b;">' + d.plans.length + ' plan(s) · ' + (d.levels || []).length + ' elevation tag(s)</span>' +
                    '</div>' +

                    '<div style="display:grid;grid-template-columns:1.5fr 1fr 1fr;gap:8px;">' +
                        '<div><label style="font-size:11px;font-weight:600;display:block;margin-bottom:3px;">Select Plan Cluster</label>' +
                            '<select id="dxf-sel-plan" style="width:100%;font-size:12px;">' + planOpts + '</select></div>' +
                        '<div><label style="font-size:11px;font-weight:600;display:block;margin-bottom:3px;">Grid Line Layer</label>' +
                            '<select id="dxf-sel-grid-layer" style="width:100%;font-size:12px;">' + lineOpts + '</select></div>' +
                        '<div><label style="font-size:11px;font-weight:600;display:block;margin-bottom:3px;">Grid Bubble Text Layer</label>' +
                            '<select id="dxf-sel-text-layer" style="width:100%;font-size:12px;">' + textOpts + '</select></div>' +
                    '</div>' +

                    '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">' +
                        '<div style="border:1px solid #e2e8f0;border-radius:6px;padding:9px;background:#fff;">' +
                            '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">' +
                                '<label style="font-weight:600;font-size:12px;"><input type="checkbox" id="dxf-apply-x"' + (d.xSpacingsM.length ? ' checked' : '') + '> Apply X Grids</label>' +
                                '<span id="dxf-x-summary" style="font-size:11px;color:#0369a1;">' + d.xLabels.length + ' grids · Total ' + d.totalXM + ' m</span>' +
                            '</div>' +
                            '<label style="font-size:11px;color:#64748b;display:block;">X Labels (comma-separated)</label>' +
                            '<input type="text" id="dxf-x-labels" value="' + escHtml(d.xLabels.join(', ')) + '" style="width:100%;font-size:12px;margin-bottom:6px;">' +
                            '<label style="font-size:11px;color:#64748b;display:block;">X Bay Spacings in metres (comma-separated)</label>' +
                            '<input type="text" id="dxf-x-spacings" value="' + escHtml(d.xSpacingsM.join(', ')) + '" style="width:100%;font-size:12px;">' +
                        '</div>' +
                        '<div style="border:1px solid #e2e8f0;border-radius:6px;padding:9px;background:#fff;">' +
                            '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">' +
                                '<label style="font-weight:600;font-size:12px;"><input type="checkbox" id="dxf-apply-z"' + (d.zSpacingsM.length ? ' checked' : '') + '> Apply Z Grids</label>' +
                                '<span id="dxf-z-summary" style="font-size:11px;color:#0369a1;">' + d.zLabels.length + ' grids · Total ' + d.totalZM + ' m</span>' +
                            '</div>' +
                            '<label style="font-size:11px;color:#64748b;display:block;">Z Labels (comma-separated, top → bottom)</label>' +
                            '<input type="text" id="dxf-z-labels" value="' + escHtml(d.zLabels.join(', ')) + '" style="width:100%;font-size:12px;margin-bottom:6px;">' +
                            '<label style="font-size:11px;color:#64748b;display:block;">Z Bay Spacings in metres (comma-separated)</label>' +
                            '<input type="text" id="dxf-z-spacings" value="' + escHtml(d.zSpacingsM.join(', ')) + '" style="width:100%;font-size:12px;">' +
                        '</div>' +
                    '</div>' +

                    '<div style="border:1px solid #e2e8f0;border-radius:6px;padding:9px;background:#fff;">' +
                        '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">' +
                            '<label style="font-weight:600;font-size:12px;"><input type="checkbox" id="dxf-apply-levels"' + (d.levels.some(function (l) { return l.checked; }) ? ' checked' : '') + '> Apply Checked Levels / Elevations (Founding Level auto-preserved)</label>' +
                            '<div style="display:flex;gap:8px;font-size:11px;">' +
                                '<a href="#" id="dxf-lv-select-primary" style="color:#2563eb;">Primary only</a>' +
                                '<a href="#" id="dxf-lv-select-none" style="color:#64748b;">Clear all</a>' +
                            '</div>' +
                        '</div>' +
                        (d.levels.length
                            ? '<div class="table-wrap" style="max-height:190px;overflow-y:auto;"><table class="data-table" style="font-size:11.5px;"><thead><tr><th style="width:36px;">Use</th><th>Level Name</th><th style="width:105px;">Category</th><th style="width:90px;">Elev (m)</th><th style="width:95px;">Ref</th></tr></thead><tbody>' + lvlRows + '</tbody></table></div>'
                            : '<div style="font-size:11.5px;color:#64748b;">No EL(...) annotations detected in this DXF. Uncheck Apply Levels to keep your existing levels.</div>') +
                    '</div>' +
                '</div>';
        }

        function wireBodyEvents() {
            function refreshTotals() {
                var xs = ($('dxf-x-spacings') ? $('dxf-x-spacings').value : '').split(',').map(function (v) { return Number(v.trim()); }).filter(function (v) { return isFinite(v) && v > 0; });
                var zs = ($('dxf-z-spacings') ? $('dxf-z-spacings').value : '').split(',').map(function (v) { return Number(v.trim()); }).filter(function (v) { return isFinite(v) && v > 0; });
                var tx = Math.round(xs.reduce(function (s, v) { return s + v; }, 0) * 1000) / 1000;
                var tz = Math.round(zs.reduce(function (s, v) { return s + v; }, 0) * 1000) / 1000;
                if ($('dxf-x-summary')) $('dxf-x-summary').textContent = (xs.length ? xs.length + 1 : 0) + ' grids · Total ' + tx + ' m';
                if ($('dxf-z-summary')) $('dxf-z-summary').textContent = (zs.length ? zs.length + 1 : 0) + ' grids · Total ' + tz + ' m';
            }
            if ($('dxf-x-spacings')) $('dxf-x-spacings').oninput = refreshTotals;
            if ($('dxf-z-spacings')) $('dxf-z-spacings').oninput = refreshTotals;

            function redetect(planIdx) {
                curOpts = {
                    planIndex: planIdx,
                    gridLayers: $('dxf-sel-grid-layer') ? [$('dxf-sel-grid-layer').value] : undefined,
                    textLayers: $('dxf-sel-text-layer') ? [$('dxf-sel-text-layer').value] : undefined
                };
                det = DxfImport.detectGeometry(parsed, curOpts);
                $('modal-body').innerHTML = buildBodyHtml(det);
                wireBodyEvents();
            }
            if ($('dxf-sel-plan')) $('dxf-sel-plan').onchange = function (e) { redetect(parseInt(e.target.value, 10) || 0); };
            if ($('dxf-sel-grid-layer')) $('dxf-sel-grid-layer').onchange = function () { redetect(0); };
            if ($('dxf-sel-text-layer')) $('dxf-sel-text-layer').onchange = function () { redetect(curOpts.planIndex || 0); };

            if ($('dxf-lv-select-primary')) $('dxf-lv-select-primary').onclick = function (e) {
                e.preventDefault();
                document.querySelectorAll('.dxf-lv-chk').forEach(function (chk) {
                    var idx = parseInt(chk.getAttribute('data-idx'), 10);
                    chk.checked = Boolean(det.levels[idx] && det.levels[idx].checked);
                });
            };
            if ($('dxf-lv-select-none')) $('dxf-lv-select-none').onclick = function (e) {
                e.preventDefault();
                document.querySelectorAll('.dxf-lv-chk').forEach(function (chk) { chk.checked = false; });
            };
        }

        function collectSelection() {
            var applyX = Boolean($('dxf-apply-x') && $('dxf-apply-x').checked);
            var applyZ = Boolean($('dxf-apply-z') && $('dxf-apply-z').checked);
            var applyLevels = Boolean($('dxf-apply-levels') && $('dxf-apply-levels').checked);

            var xLabels = ($('dxf-x-labels') ? $('dxf-x-labels').value : '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
            var xSpacingsM = ($('dxf-x-spacings') ? $('dxf-x-spacings').value : '').split(',').map(function (s) { return Number(s.trim()); }).filter(function (v) { return isFinite(v) && v > 0; });
            var zLabels = ($('dxf-z-labels') ? $('dxf-z-labels').value : '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
            var zSpacingsM = ($('dxf-z-spacings') ? $('dxf-z-spacings').value : '').split(',').map(function (s) { return Number(s.trim()); }).filter(function (v) { return isFinite(v) && v > 0; });

            var chosenLevels = [];
            document.querySelectorAll('.dxf-lv-chk').forEach(function (chk) {
                if (!chk.checked) return;
                var idx = chk.getAttribute('data-idx');
                var nameEl = document.querySelector('.dxf-lv-name[data-idx="' + idx + '"]');
                var catEl = document.querySelector('.dxf-lv-cat[data-idx="' + idx + '"]');
                var elevEl = document.querySelector('.dxf-lv-elev[data-idx="' + idx + '"]');
                var refEl = document.querySelector('.dxf-lv-ref[data-idx="' + idx + '"]');
                var elev = Number(elevEl ? elevEl.value : NaN);
                if (!isFinite(elev)) return;
                chosenLevels.push({
                    name: nameEl ? nameEl.value.trim() : ('EL ' + elev + ' m'),
                    category: catEl ? catEl.value : 'floor',
                    elevation: elev,
                    reference: refEl ? refEl.value : 'TOC'
                });
            });
            return {
                applyX: applyX,
                xLabels: xLabels,
                xSpacingsM: xSpacingsM,
                applyZ: applyZ,
                zLabels: zLabels,
                zSpacingsM: zSpacingsM,
                applyLevels: applyLevels,
                levels: chosenLevels
            };
        }

        showModal(
            'Review & Confirm AutoCAD .DXF Grids & Elevations',
            buildBodyHtml(det),
            [
                { label: 'Cancel', cls: 'btn', onClick: restoreModalWidth },
                {
                    label: 'Apply to Project Geometry',
                    cls: 'btn btn-primary',
                    onClick: function () {
                        var sel = collectSelection();
                        restoreModalWidth();
                        if (!sel.applyX && !sel.applyZ && !sel.applyLevels) {
                            showToast('Nothing selected to apply.', 'warning');
                            return;
                        }
                        if (sel.applyX && sel.xSpacingsM.length < 1) {
                            showToast('Enter valid X bay spacings in metres.', 'warning');
                            return;
                        }
                        if (sel.applyZ && sel.zSpacingsM.length < 1) {
                            showToast('Enter valid Z bay spacings in metres.', 'warning');
                            return;
                        }
                        if (sel.applyLevels && sel.levels.length < 1) {
                            showToast('Check at least one level to apply.', 'warning');
                            return;
                        }
                        DxfImport.applyToProject(state.project, sel);
                        state.manualStdText = null;
                        state.staadEditMode = false;
                        renderAllFromProject();
                        ensureModelGenerated();
                        scheduleAutosave();
                        var parts = [];
                        if (sel.applyX) parts.push((sel.xSpacingsM.length + 1) + ' X grids');
                        if (sel.applyZ) parts.push((sel.zSpacingsM.length + 1) + ' Z grids');
                        if (sel.applyLevels) parts.push(sel.levels.length + ' level(s)');
                        showToast('Applied from DXF: ' + parts.join(', ') + '.', 'success');
                        switchTab('geometry');
                    }
                }
            ]
        );
        wireBodyEvents();
        var closeX = $('modal-close-x');
        if (closeX) {
            var origCloseX = closeX.onclick;
            closeX.onclick = function () { restoreModalWidth(); if (origCloseX) origCloseX(); };
        }
    }

    // Boot — restore autosaved session if present so refreshing never loses entered data
    document.addEventListener('DOMContentLoaded', function () {
        bindEvents();
        initDxfImportUI();
        initDrawingsAndStdSyncUI();
        initDesignDocUI();
        if (window.DesignSummaryUI) {
            window.DesignSummaryUI.init({
                getState: function () { return state; },
                ensureModelGenerated: ensureModelGenerated,
                switchTab: switchTab,
                onViewExtStd3D: function (extGeom) {
                    _external3DGeom = extGeom;
                    _docSnapshot3D = null;
                    switchTab('preview-3d');
                    showToast('Viewing external .STD in 3D: ' + extGeom.sourceName, 'info');
                },
                onDesignUpdated: function (finalised) {
                    if ($('dwg-opt-use-design')) $('dwg-opt-use-design').checked = Boolean(finalised);
                    if ($('dwg-opt-beam-sections')) $('dwg-opt-beam-sections').checked = Boolean(finalised);
                    if ($('dwg-opt-col-sections')) $('dwg-opt-col-sections').checked = Boolean(finalised);
                    updateDwgDesignLinkBanner();
                    if (state.currentTab === 'drawings') renderDrawingPlanPreview();
                    if (state.currentTab === 'design-doc') renderDesignDocPreview();
                },
                showToast: showToast,
                confirmClear: confirmClear,
                showModal: showModal,
                escHtml: escHtml
            });
        }
        var restored = loadPersistedState();
        _isRestoring = true;
        if (restored) {
            state.project = restored.project;
            state.currentGeomSubtab = restored.currentGeomSubtab || 'grids';
            state.currentLoadSubtab = restored.currentLoadSubtab || 'dead';
            state.manualStdText = restored.manualStdText;
            renderAllFromProject();
            switchTab(restored.currentTab || 'new-project');
            _isRestoring = false;
            showToast('Restored previously entered data automatically.', 'info');
        } else {
            renderAllFromProject();
            switchTab('new-project');
            _isRestoring = false;
        }
    });
})();
