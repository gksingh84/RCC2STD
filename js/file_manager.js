/*
 * file_manager.js — Save / Load / Export with File System Access API & Download Fallbacks
 */
(function (global) {
    'use strict';

    var FileManager = {
        dirHandle: null,
        dirName: ''
    };

    FileManager.supportsFolderPicker = function () {
        return typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
    };

    FileManager.supportsSaveFilePicker = function () {
        return typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function';
    };

    FileManager.pickFolder = async function () {
        if (!FileManager.supportsFolderPicker()) {
            throw new Error('Direct folder selection is not supported in this browser context (Edge/Chrome may restrict it on file:// URLs). Use "Save As..." or enable "Ask where to save each file before downloading" in browser settings.');
        }
        var handle = await window.showDirectoryPicker({ mode: 'readwrite' });
        FileManager.dirHandle = handle;
        FileManager.dirName = handle.name || 'Selected Folder';
        return FileManager.dirName;
    };

    FileManager.clearFolder = function () {
        FileManager.dirHandle = null;
        FileManager.dirName = '';
    };

    FileManager.saveWithFilePicker = async function (filename, content, mimeType, description, ext) {
        if (!FileManager.supportsSaveFilePicker()) {
            throw new Error('Native Save As picker is not available in this browser context.');
        }
        var acceptObj = {};
        acceptObj[mimeType || 'text/plain'] = [ext || '.std'];
        var handle = await window.showSaveFilePicker({
            suggestedName: filename,
            types: [{ description: description || 'File', accept: acceptObj }]
        });
        var writable = await handle.createWritable();
        await writable.write(new Blob([content], { type: mimeType || 'text/plain;charset=utf-8' }));
        await writable.close();
        return handle.name || filename;
    };

    FileManager.sanitizeFilename = function (name, fallback, ext) {
        var s = String(name || fallback || 'output').trim().replace(/[<>:"/\\|?*]+/g, '_');
        if (!s) s = fallback || 'output';
        if (ext && s.toLowerCase().slice(-ext.length) !== ext.toLowerCase()) {
            s += ext;
        }
        return s;
    };

    FileManager.saveToSelectedFolder = async function (filename, content, mimeType) {
        if (!FileManager.dirHandle) {
            throw new Error('No folder selected.');
        }
        if (typeof FileManager.dirHandle.queryPermission === 'function') {
            var perm = await FileManager.dirHandle.queryPermission({ mode: 'readwrite' });
            if (perm !== 'granted' && typeof FileManager.dirHandle.requestPermission === 'function') {
                perm = await FileManager.dirHandle.requestPermission({ mode: 'readwrite' });
            }
            if (perm !== 'granted') {
                throw new Error('Write permission to the selected folder was denied.');
            }
        }
        var fileHandle = await FileManager.dirHandle.getFileHandle(filename, { create: true });
        var writable = await fileHandle.createWritable();
        var blob = new Blob([content], { type: mimeType || 'text/plain;charset=utf-8' });
        await writable.write(blob);
        await writable.close();
        return FileManager.dirName + '/' + filename;
    };

    FileManager.downloadBlob = function (filename, content, mimeType) {
        var blob = new Blob([content], { type: mimeType || 'text/plain;charset=utf-8' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        setTimeout(function () {
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        }, 250);
    };

    FileManager.readJsonFile = function (file) {
        return new Promise(function (resolve, reject) {
            var reader = new FileReader();
            reader.onload = function () {
                try {
                    var parsed = JSON.parse(String(reader.result || '{}'));
                    resolve(parsed);
                } catch (e) {
                    reject(new Error('Invalid JSON project file: ' + e.message));
                }
            };
            reader.onerror = function () { reject(new Error('Could not read file.')); };
            reader.readAsText(file);
        });
    };

    FileManager.copyText = async function (text) {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            try {
                await navigator.clipboard.writeText(text);
                return true;
            } catch (e) {
                // fallback below
            }
        }
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        var ok = false;
        try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
        document.body.removeChild(ta);
        return ok;
    };

    // Standalone printable HTML engineering summary report (zero external dependencies)
    FileManager.buildHtmlReport = function (project, result) {
        var g = result.grid;
        var m = result.model;
        var v = result.validation;
        var u = Geometry.unitShort(project.lengthUnit);
        var f = Geometry.forceShort(project.forceUnit);

        function esc(s) {
            return String(s === null || s === undefined ? '' : s)
                .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        }

        var levelRows = (project.levels || []).map(function (lv) {
            return '<tr><td>' + esc(lv.name) + '</td><td>' + (lv.elevation === null || lv.elevation === '' ? '<em>Not Specified</em>' : esc(lv.elevation) + ' ' + u) +
                '</td><td>' + esc(lv.reference) + '</td><td>' + (lv.enabled ? 'Active' : 'Disabled') +
                '</td><td>' + (lv.hasBeams ? 'Yes' : 'No') + '</td><td>' + (lv.hasSlab ? 'Yes' : 'No') + '</td></tr>';
        }).join('');

        var valRows = v.errors.concat(v.warnings, v.info).map(function (item) {
            var cls = item.severity;
            return '<tr class="' + cls + '"><td>' + cls.toUpperCase() + '</td><td><strong>' + esc(item.title) + '</strong></td><td>' + esc(item.detail) + '</td></tr>';
        }).join('');

        var colCnt = m.members.filter(function (x) { return x.kind === 'column'; }).length;
        var mbCnt = m.members.filter(function (x) { return x.kind === 'main_beam'; }).length;
        var sbCnt = m.members.filter(function (x) { return x.kind === 'secondary_beam'; }).length;

        return '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><title>Engineering Summary - ' + esc(project.projectName) + '</title>' +
            '<style>body{font-family:Segoe UI,Arial,sans-serif;font-size:12px;color:#0f172a;margin:24px;line-height:1.45}' +
            'h1{margin:0 0 4px;font-size:20px;border-bottom:2px solid #1d4ed8;padding-bottom:6px}' +
            'h2{margin:18px 0 6px;font-size:14px;color:#1e3a8a}' +
            'table{width:100%;border-collapse:collapse;margin-bottom:10px}th,td{border:1px solid #cbd5e1;padding:6px 8px;text-align:left}' +
            'th{background:#f1f5f9}.error td{background:#fef2f2}.warning td{background:#fffbeb}.info td{background:#f0f9ff}' +
            '.meta{display:grid;grid-template-columns:1fr 1fr;gap:6px;background:#f8fafc;border:1px solid #e2e8f0;padding:10px;margin:10px 0}' +
            '@media print{.noprint{display:none}}</style></head><body>' +
            '<div class="noprint" style="margin-bottom:12px;"><button onclick="window.print()" style="padding:6px 14px;cursor:pointer;">Print / Save as PDF</button></div>' +
            '<h1>RCC2STD — Engineering Input &amp; Model Summary</h1>' +
            '<div class="meta">' +
            '<div><strong>Project:</strong> ' + esc(project.projectName || '—') + '</div>' +
            '<div><strong>Building:</strong> ' + esc(project.buildingName || '—') + '</div>' +
            '<div><strong>Unit No.:</strong> ' + esc(project.unitNumber || '—') + '</div>' +
            '<div><strong>STAAD Units:</strong> ' + esc(project.lengthUnit + ' / ' + project.forceUnit) + '</div>' +
            '<div><strong>Generated On:</strong> ' + esc(new Date().toLocaleString()) + '</div>' +
            '<div><strong>Export Status:</strong> ' + (v.errors.length === 0 ? 'READY FOR STAAD REVIEW' : 'ERRORS PRESENT (' + v.errors.length + ')') + '</div>' +
            '</div>' +
            '<h2>1. Building Grid Coordinates</h2>' +
            '<table><tr><th>Direction</th><th>Total</th><th>Grid Coordinates (' + u + ')</th></tr>' +
            '<tr><td>X (Length)</td><td>' + esc(g.totalX) + ' ' + u + '</td><td>' + esc(g.xCoords.join(', ')) + '</td></tr>' +
            '<tr><td>Z (Width)</td><td>' + esc(g.totalZ) + ' ' + u + '</td><td>' + esc(g.zCoords.join(', ')) + '</td></tr></table>' +
            '<h2>2. Structural Levels</h2>' +
            '<table><tr><th>Description</th><th>Elevation</th><th>Reference</th><th>Status</th><th>Beams</th><th>Slab</th></tr>' + levelRows + '</table>' +
            '<h2>3. Structural Properties &amp; Modelling Decisions</h2>' +
            '<table><tr><th>Parameter</th><th>Value</th></tr>' +
            '<tr><td>Column Size / Orientation</td><td>' + esc(project.column.dimX + ' × ' + project.column.dimZ + ' mm | BETA = ' + (project.column.orientation || 'NOT CONFIRMED')) + '</td></tr>' +
            '<tr><td>Slab Modelling</td><td>' + esc(project.slabs.mode === 'panels' ? 'Single Plate per Panel (Between Main & Secondary Beams)' : (project.slabs.mode === 'plates' ? 'Meshed Plates' : (project.slabs.mode || 'NOT CONFIRMED'))) + ' (Floor: ' + esc(project.slabs.floorThickness || '—') + ' mm, Roof: ' + esc(project.slabs.roofThickness || '—') + ' mm' + (project.slabs.mode === 'plates' ? ', Mesh: ' + esc(project.slabs.meshSize) + ' ' + u : '') + '; Plinth: No Slab)</td></tr>' +
            '<tr><td>Beam Arrangement</td><td>' + esc(project.options.beamArrangement || 'NOT CONFIRMED') + ' (' + esc(project.options.secondaryCountPerBay) + ' sec. beams/bay; Plinth secondary beams: ' + (project.options.includePlinthSecondaryBeams ? 'Included' : 'Excluded') + ')</td></tr>' +
            '<tr><td>Foundation Supports</td><td>' + esc(project.options.supportType || 'NOT CONFIRMED') + ' (' + m.supports.length + ' nodes)</td></tr>' +
            '<tr><td>Material Constants</td><td>' + esc((project.materials.name || 'NOT SET') + ' | E=' + (project.materials.e || '—') + ' ' + f + '/' + u + '², ν=' + (project.materials.poisson || '—') + ', Density=' + (project.materials.density || '—') + ' ' + f + '/' + u + '³') + '</td></tr>' +
            '</table>' +
            '<h2>4. Generated Model Counts</h2>' +
            '<table><tr><th>Nodes</th><th>Columns</th><th>Main Beams</th><th>Secondary Beams</th><th>Plates</th><th>Supports</th></tr>' +
            '<tr><td>' + m.nodes.length + '</td><td>' + colCnt + '</td><td>' + mbCnt + '</td><td>' + sbCnt + '</td><td>' + m.plates.length + '</td><td>' + m.supports.length + '</td></tr></table>' +
            '<h2>5. Validation Log</h2>' +
            '<table><tr><th>Severity</th><th>Title</th><th>Detail</th></tr>' + valRows + '</table>' +
            '<p style="color:#64748b;font-size:11px;margin-top:20px;">Review and verify all geometry, properties, supports, and load combinations inside STAAD.Pro prior to final structural analysis or design.</p>' +
            '</body></html>';
    };

    global.FileManager = FileManager;
})(typeof window !== 'undefined' ? window : globalThis);
