/*
 * user_manual.js — Offline Built-in Interactive User Manual (Tab 12)
 * Zero external requests, works on file:///, includes live section search & print/PDF export.
 */
(function (global) {
    'use strict';

    var SECTIONS = [
        {
            id: 'um-start',
            title: 'Getting Started & Unlocking',
            badge: 'Setup',
            html:
                '<ol class="um-steps">' +
                '<li>Open the <code>STAAD_Model_Generator</code> folder and double-click <code>index.html</code> in Microsoft Edge or Google Chrome.</li>' +
                '<li>On the <strong>Monthly License Verification</strong> screen, check the Access Period (e.g. <code>DECEMBER 2026</code>), enter your 6-digit monthly password (or click <strong>Paste from Clipboard</strong>), and click <strong>Verify &amp; Unlock Tool</strong>.</li>' +
                '<li><strong>100% Offline:</strong> No server, no internet connection, and no installation are needed. All files stay locally on your computer.</li>' +
                '<li><strong>Autosave:</strong> Inputs autosave in browser <code>localStorage</code>. Always also save a <code>.json</code> backup in <strong>Tab 11</strong> for permanent storage.</li>' +
                '</ol>'
        },
        {
            id: 'um-workflow',
            title: 'Recommended End-to-End Workflow',
            badge: 'Overview',
            html:
                '<div class="um-flow">' +
                '<span>1. New Project</span><b>→</b><span>2. Import DOCX/XLSX</span><b>→</b><span>3. Project Geometry</span><b>→</b><span>4. Loadings</span><b>→</b><span>5. 3D Preview</span><b>→</b><span>6–7. Generate .STD</span><b>→</b><span>Run STAAD.Pro</span><b>→</b><span>8. Design Summary &amp; BOQ</span><b>→</b><span>9. AutoCAD .DXF</span><b>→</b><span>10. Document .DOCX</span>' +
                '</div>' +
                '<p class="um-note"><strong>Already have a STAAD.Pro model?</strong> Jump directly to <strong>Tab 8 → Upload External .STD File + .ANL</strong> to inspect it in 3D and generate summaries, BOQ, DXF drawings, and the .DOCX report without changing your RCC2STD project.</p>'
        },
        {
            id: 'um-t1',
            title: 'Tab 1 — New Project',
            badge: 'Tab 1',
            html:
                '<ol class="um-steps">' +
                '<li>Choose <strong>Create Blank Project</strong>, <strong>Open DOCX Importer</strong>, or keep the pre-loaded sample project to explore features.</li>' +
                '<li>Enter <strong>Project Name</strong>, <strong>Building Name</strong>, <strong>Unit Number / Description</strong>, and <strong>Output .STD File Name</strong>.</li>' +
                '<li>Confirm <strong>Length Unit</strong> (<code>METER</code> / <code>MILLIMETER</code>) and <strong>Force Unit</strong> (<code>KN</code>, <code>MTON</code>, etc.).</li>' +
                '</ol>'
        },
        {
            id: 'um-t2',
            title: 'Tab 2 — Import Input Document',
            badge: 'Tab 2',
            html:
                '<ol class="um-steps">' +
                '<li>Download the formatted sample <strong>Word (.docx)</strong> or <strong>Excel (.xlsx)</strong> template (<code>Times New Roman</code>, 11 pt, wrapped cells).</li>' +
                '<li>Fill in grid spacings, levels, member sizes, and loads offline.</li>' +
                '<li>Upload the filled file in the dropzone. Any missing or ambiguous fields are flagged for confirmation in Tabs 3 &amp; 4.</li>' +
                '</ol>'
        },
        {
            id: 'um-t3',
            title: 'Tab 3 — Project Geometry',
            badge: 'Tab 3',
            html:
                '<ul class="um-list">' +
                '<li><strong>Grids &amp; Plan Schematic:</strong> Choose Uniform or Custom bay spacings (e.g. <code>5, 4.5, 6, 5</code>), customize grid labels/prefixes, add Additional X/Z Grids, and click main-grid columns in the SVG schematic to delete or restore them.</li>' +
                '<li><strong>Structural Levels:</strong> Set Founding Level, Plinth Beam, optional Tie Beams (column-to-column), Floor Beams (labeled with actual TOC, e.g. <code>FLOOR @ +3.500 m</code>), and Roof Beam. Leave X/Z Grid Ranges blank for full-floor slabs.</li>' +
                '<li><strong>Member Properties:</strong> Configure <strong>Columns</strong> (rectangular or <strong>circular</strong> with diameter mm), <strong>Beams</strong> (incl. different secondary beams per bay/level), <strong>Slabs</strong>, <strong>Materials &amp; Constants</strong> (<code>CONC_M25_ZERO</code> zero-density plate option), and <strong>Group / Location Overrides</strong>.</li>' +
                '<li><strong>Generation Options:</strong> Toggle slabs, secondary beams, optional plinth/tie secondary beams, member releases (<code>START/END MY MZ</code>), raised floor zones, and STAAD groups (<code>_COLUMNS</code>, <code>_PLINTHBEAMS</code>, etc.).</li>' +
                '</ul>'
        },
        {
            id: 'um-t4',
            title: 'Tab 4 — Loadings',
            badge: 'Tab 4',
            html:
                '<ul class="um-list">' +
                '<li><strong>Dead Load (IS 875 Part 1):</strong> RCC, floor finish, screed, brickwork wall, plaster (in <strong>mm</strong>), opening %, parapet, plus <strong>Special Area Zone</strong> and member/node loads.</li>' +
                '<li><strong>Live Load (IS 875 Part 2):</strong> Floor, A.H.U., Machine Room, Toilet, Roof (applied across all roof levels), plus Special Area Zone and member/node loads.</li>' +
                '<li><strong>Wind Load (IS 875 Part 3: 2015):</strong> Basic Wind Speed (<code>Vb</code>), Terrain Category, <code>k1, k3, k4, Kd, Ka, Kc</code>, Enclosure, Ground Level (supports negative &amp; decimal values), Parapet, Roof Type, and <code>+X / -X / +Z / -Z</code> directions with height-wise pressure profile.</li>' +
                '<li><strong>Seismic Load (IS 1893 Part 1: 2016):</strong> Zone, <code>I</code>, <code>R</code>, Soil Type, Damping, Cut-off Modes, Live Load Mass, plus <code>LOAD COMB</code> &amp; <code>PERFORM ANALYSIS PRINT STATICS CHECK</code>.</li>' +
                '<li><strong>Equipment, Crane &amp; Any Other Load:</strong> Add custom concentrated/UDL/nodal loads (Equipment tab sits right after Seismic).</li>' +
                '<li><strong>Load Combinations:</strong> View, edit factors, add new combinations, and toggle <strong>Strength Loads</strong> and unfactored <strong>Serviceability Loads</strong>.</li>' +
                '</ul>'
        },
        {
            id: 'um-t5',
            title: 'Tab 5 — 3D Model Preview',
            badge: 'Tab 5',
            html:
                '<ul class="um-list">' +
                '<li><strong>Camera &amp; Views:</strong> Isometric, Top (Plan), Front (X-Y), Side (Z-Y), Fit Model, Extruded Sections vs Centerline Wireframe, and Tekla-style <strong>Clip View</strong> (X/Y/Z slice).</li>' +
                '<li><strong>Annotations:</strong> Node Numbers, Column/Beam/Plate Numbers, Grid Labels, Supports, and <strong>Wind Load Overlay</strong> (unchecked by default).</li>' +
                '<li><strong>Inspect &amp; Multi-Select:</strong> Selected members highlight in <code>#027502</code> green. <strong>Double-click</strong> any member to view its Properties &amp; Applied Loads popup. Edit sizes, change beam <code>kind</code>, rotate (<code>BETA</code>), shift/move (X/Y/Z), copy/paste, merge collinear beams, or split/add nodes in a beam.</li>' +
                '<li><strong>Pick Tools:</strong> <strong>Select Node</strong> (apply <code>JOINT LOAD</code>), <strong>Remove Member</strong>, <strong>Remove Slab</strong>, <strong>Pick 2 Nodes (Beam)</strong> (auto-splits crossed slabs), <strong>Pick 4 Nodes (Slab)</strong>, and <strong>Measure</strong> (exact 3D &amp; ΔX/ΔY/ΔZ distance).</li>' +
                '</ul>' +
                '<p class="um-note">Press <strong>Esc</strong> anytime to return to <strong>Inspect</strong>. Moving a beam in X/Z shifts connected slab edges cleanly without distorting adjacent bays.</p>'
        },
        {
            id: 'um-t67',
            title: 'Tabs 6 & 7 — STAAD Preview & Generate .STD',
            badge: 'Tabs 6–7',
            html:
                '<ol class="um-steps">' +
                '<li><strong>Tab 6 (STAAD Command Preview):</strong> Inspect and search generated commands (groups, member releases, per-piece <code>ELY</code>/<code>ELZ</code>, <code>MIN MAIN / MAX MAIN / MIN SEC</code> in mm, Strength &amp; Serviceability load combination headings).</li>' +
                '<li><strong>Tab 7 (Generate STAAD File):</strong> Review the <strong>Validation Report</strong>, resolve any errors, and click <strong>Download .STD File</strong> (or save to your selected folder).</li>' +
                '<li>Run <strong>Analysis &amp; Design (IS 456)</strong> inside <strong>STAAD.Pro</strong> and save the resulting <strong>.ANL / .OUT</strong> output file.</li>' +
                '</ol>'
        },
        {
            id: 'um-t8',
            title: 'Tab 8 — Design Summary & BOQ (IS 456 / IS 13920)',
            badge: 'Tab 8',
            html:
                '<ol class="um-steps">' +
                '<li><strong>Geometry Source:</strong> Keep <strong>Use Active RCC2STD Model</strong> or select <strong>Upload External .STD File</strong> (with <strong>View Uploaded .STD in 3D →</strong>).</li>' +
                '<li><strong>Upload .ANL / .OUT:</strong> Drop one or more STAAD IS 456 output files and choose the duplicate-member policy.</li>' +
                '<li><strong>Settings Panel:</strong> Toggle <strong>IS 456 + IS 13920 Ductile</strong> (default ON) vs IS 456 Ordinary, covers, aggregate size, auto 135° hook (<code>24d</code>), lap (<code>×d</code> or explicit mm), curtailment (<code>0.30L / 0.70L</code> or Full Length), Ast margins, max steel %, cross-tie rule (<code>Alternate</code> / <code>Every</code>), allowed bar diameters, and MTON grade snapping (<code>Fe490/Fe407 → Fe500/Fe415</code>).</li>' +
                '<li><strong>6 Sub-tabs:</strong> <strong>Beam Design Summary</strong> (<code>2L-T8 @ End / Mid</code>, centre-aligned Req Ast), <strong>Column Design Summary</strong> (rectangular &amp; circular, descending envelope, <code>Tie 8 @ End / Mid</code>, STAAD <code>IR</code>), <strong>Detailed Station R/F</strong>, <strong>BBS</strong> (centre-aligned numeric columns, cross-ties included), <strong>BOQ Summary</strong>, and <strong>Diagnostics &amp; Warnings</strong> (<code>τc,max</code> fails, torsion ignored, deep beams).</li>' +
                '<li><strong>Live Inline Bar Overrides:</strong> Edit any bar cell (e.g. <code>3Y28</code>, <code>2Y20+2Y16</code>, <code>None</code>) or stirrup/tie spacing and press <strong>Enter</strong> to recalculate Ast, % steel, BBS, and BOQ immediately. Use <code>↺</code> per row or <strong>Reset All Overrides</strong>.</li>' +
                '<li>Export <strong>CSV</strong> or <strong>HTML/PDF report</strong>, and check <strong>Design Finalised</strong> (or click <strong>Update Drawings →</strong>) to feed finalised marks &amp; R/F sections into Tabs 9 &amp; 10.</li>' +
                '</ol>'
        },
        {
            id: 'um-t9',
            title: 'Tab 9 — Generate AutoCAD Drawing (.DXF)',
            badge: 'Tab 9',
            html:
                '<ol class="um-steps">' +
                '<li>Choose <strong>Drawing Type</strong>: <strong>Framing Plan (Columns + Beams + Slabs)</strong> or <strong>Column Layout Plan Only (No Beams)</strong>.</li>' +
                '<li>Pick the <strong>Level</strong> and <strong>Units</strong> (<code>mm</code> recommended for 1:1 AutoCAD).</li>' +
                '<li>Toggle labels, secondary beam spacings, slabs, <strong>Use Finalised Design Marks (MB / C)</strong>, and independent checkboxes for <strong>Include Beam Cross-Sections</strong> (separate Start End / Midspan / Right End with 135° hooks) and <strong>Include Column Cross-Sections</strong> (rectangular &amp; circular with wrapped cross-tie hooks).</li>' +
                '<li>Click <strong>Download Selected Level (.DXF)</strong> or <strong>Download ALL Levels Combined (.DXF)</strong>.</li>' +
                '<li>All text &amp; dimensions use <strong><code>ROMANC</code> (<code>romanc.shx</code>)</strong>. Open in AutoCAD (or DWG TrueView) and press <strong>Ctrl+S → Save As .DWG</strong>.</li>' +
                '</ol>'
        },
        {
            id: 'um-t10',
            title: 'Tab 10 — Generate Document (.DOCX)',
            badge: 'Tab 10',
            html:
                '<ol class="um-steps">' +
                '<li>Fill in <strong>Front Page &amp; Document Control Details</strong> (Title, Doc No., Revision, Date, Client, Location, Prepared By, Checked By).</li>' +
                '<li>Toggle sections: <strong>Front Page</strong>, <strong>Page 2 Revision History &amp; Page 3 TOC</strong>, <strong>3D Geometry</strong> (live WebGL screenshot or isometric SVG), <strong>Load Calculations</strong> (Dead, Live, Wind + profile, Seismic, Equipment/Other), <strong>Load Combinations</strong> (all Strength &amp; Serviceability tables), <strong>Beam Design Summary</strong>, <strong>Column Design Summary</strong>, and <strong>Preliminary BOQ</strong>.</li>' +
                '<li>Optional: Open <strong>Tab 5</strong> first and click <strong>Capture 3D View</strong> in Tab 10 to embed a PNG screenshot inside the Word <code>.docx</code>.</li>' +
                '<li>Click <strong>Edit Document</strong> to modify any text or table cell live with the formatting toolbar (B, I, U, Align, Bullet List, + Add Note, Undo/Redo, Reset from Model).</li>' +
                '<li>Click <strong>Download .DOCX</strong> for a real Word document, <strong>Print / Save PDF</strong>, or <strong>Download HTML</strong>.</li>' +
                '</ol>'
        },
        {
            id: 'um-t11',
            title: 'Tab 11 — Project Save / Load',
            badge: 'Tab 11',
            html:
                '<ul class="um-list">' +
                '<li><strong>Save / Load Project (.json):</strong> Permanently back up or reopen a complete project including geometry, sizes, overrides, and loads.</li>' +
                '<li><strong>Sync / Import Updated .STD:</strong> Upload a revised <code>.STD</code> edited in STAAD.Pro to review a diff summary and apply updated member sizes, additions, deletions, and loads back into RCC2STD.</li>' +
                '</ul>'
        },
        {
            id: 'um-ext',
            title: 'External .STD & .ANL Workflow',
            badge: 'Tip',
            html:
                '<ol class="um-steps">' +
                '<li>Go to <strong>Tab 8</strong> → select <strong>Upload External .STD File</strong> and drop any RCC <code>.STD</code> model.</li>' +
                '<li>Click <strong>View Uploaded .STD in 3D →</strong> to inspect it in Tab 5 (use <strong>Return to Project Model</strong> anytime to switch back).</li>' +
                '<li>Drop the matching <code>.ANL / .OUT</code> file(s), review summaries/overrides, and check <strong>Design Finalised</strong>.</li>' +
                '<li>Export <strong>.DXF</strong> plans &amp; R/F sections in <strong>Tab 9</strong> or the <strong>.DOCX</strong> Design Document in <strong>Tab 10</strong> for that external building.</li>' +
                '</ol>'
        },
        {
            id: 'um-keys',
            title: 'Keyboard Shortcuts & FAQ',
            badge: 'FAQ',
            html:
                '<table class="ds-table" style="white-space:normal;"><thead><tr><th style="width:32%;">Topic / Shortcut</th><th>Answer / Action</th></tr></thead><tbody>' +
                '<tr><td class="left"><strong>Esc</strong> (Tab 5 3D)</td><td class="left">Exit active 3D tool and return to <strong>Inspect</strong>.</td></tr>' +
                '<tr><td class="left"><strong>Double-Click Member</strong> (Tab 5)</td><td class="left">Open Member Properties &amp; Applied Loads popup card.</td></tr>' +
                '<tr><td class="left"><strong>Ctrl + Click</strong> (Tab 5)</td><td class="left">Add/remove multiple members from selection.</td></tr>' +
                '<tr><td class="left"><strong>Enter</strong> (Tab 8 inline bar cells)</td><td class="left">Apply override and immediately recalculate Ast, % steel, BBS &amp; BOQ.</td></tr>' +
                '<tr><td class="left">How is <strong>IR</strong> calculated?</td><td class="left">Read directly from STAAD.Pro <code>.ANL</code> (IS 456:2000 Cl. 39.6, required steel). Not recomputed on inline overrides.</td></tr>' +
                '<tr><td class="left">DXF font looks different?</td><td class="left">Run <code>REGENALL</code> in AutoCAD. All styles &amp; entities use <code>ROMANC</code> (<code>romanc.shx</code>).</td></tr>' +
                '<tr><td class="left">3D image missing in .DOCX?</td><td class="left">Open <strong>Tab 5</strong>, position view, then click <strong>Capture 3D View</strong> in <strong>Tab 10</strong> before downloading <code>.DOCX</code>.</td></tr>' +
                '<tr><td class="left"><strong>τc,max FAIL</strong> warning?</td><td class="left">Concrete section fails in shear per STAAD.Pro — increase beam depth/width in STAAD and re-run.</td></tr>' +
                '</tbody></table>'
        }
    ];

    var _rendered = false;

    function buildHtml() {
        var pills = SECTIONS.map(function (s) {
            return '<button type="button" class="btn btn-sm" data-um-jump="' + s.id + '">' + s.title.replace(/^Tab \d+ — /, '') + '</button>';
        }).join('');
        var cards = SECTIONS.map(function (s) {
            return '<div class="card mb-2 um-card" id="' + s.id + '">' +
                '<div class="card-header"><h3>' + s.title + '</h3><span class="tag tag-blue">' + s.badge + '</span></div>' +
                '<div class="card-body" style="font-size:12.5px;line-height:1.55;">' + s.html + '</div></div>';
        }).join('');
        return '<div class="section-heading">' +
            '<div><h2>12. RCC2STD User Manual</h2><p>Step-by-step guide covering every tab, 3D tool, IS 456 / IS 13920 design summary, AutoCAD DXF export, and .DOCX document generation.</p></div>' +
            '<div class="btn-group">' +
            '<input type="search" id="um-search" placeholder="Search manual..." style="padding:5px 9px;border:1px solid #cbd5e1;border-radius:6px;font-size:12px;min-width:190px;">' +
            '<button type="button" class="btn btn-sm btn-primary" id="btn-um-print">Print / Save PDF</button>' +
            '</div></div>' +
            '<div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:12px;">' + pills + '</div>' +
            '<div id="um-cards-wrap">' + cards + '</div>' +
            '<div class="alert alert-warning" style="font-size:11.5px;"><div>⚠️</div><div><strong>Engineering Notice:</strong> All generated <code>.STD</code> files, reinforcement summaries, BBS/BOQ quantities, <code>.DXF</code> drawings, and <code>.DOCX</code> reports must be independently checked and approved by the Engineer of Record before issuing for construction.</div></div>';
    }

    global.UserManualUI = {
        render: function () {
            var host = document.getElementById('tab-user-manual');
            if (!host || _rendered) return;
            _rendered = true;
            host.innerHTML = buildHtml();
            host.querySelectorAll('[data-um-jump]').forEach(function (btn) {
                btn.onclick = function () {
                    var target = document.getElementById(btn.getAttribute('data-um-jump'));
                    if (target) { target.style.display = ''; target.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
                };
            });
            var sInp = document.getElementById('um-search');
            if (sInp) {
                sInp.addEventListener('input', function () {
                    var q = sInp.value.trim().toLowerCase();
                    host.querySelectorAll('.um-card').forEach(function (card) {
                        card.style.display = (!q || card.textContent.toLowerCase().indexOf(q) !== -1) ? '' : 'none';
                    });
                });
            }
            var pBtn = document.getElementById('btn-um-print');
            if (pBtn) pBtn.onclick = function () { window.print(); };
        }
    };
})(typeof window !== 'undefined' ? window : globalThis);
