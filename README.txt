================================================================================
STAAD MODEL GENERATOR — STANDALONE OFFLINE HTML APPLICATION (v1.0)
================================================================================

1. OVERVIEW
--------------------------------------------------------------------------------
STAAD Model Generator is a fully functional, offline-capable standalone HTML5
engineering application that builds STAAD.Pro (.STD) structural model files from:
  (a) Imported Microsoft Word (.docx) structural input documents, or
  (b) Interactive manual data entry.

It requires NO installation, NO Node.js/Python/server, NO internet connection,
NO CDN calls, and NO administrator privileges. Copy the entire
"STAAD_Model_Generator" folder to any office computer or USB drive and
double-click "index.html" to open it in Microsoft Edge or Google Chrome.


2. FOLDER STRUCTURE
--------------------------------------------------------------------------------
STAAD_Model_Generator/
    index.html                  Main standalone application
    css/
        styles.css              Engineering UI stylesheet
    js/
        app.js                  Dashboard & UI controller
        input_manager.js        Project state, sample data, unit conversions
        docx_import.js          Document parser & field mapper
        geometry.js             Grid, bay, unit & coordinate math
        node_generator.js       Deduplicated analytical node registry
        member_generator.js     Columns, main/secondary/manual beams & splits
        plate_generator.js      CCW quad slab/plate mesh generator
        property_generator.js   PRISMATIC YD/ZD, BETA & THICKNESS grouping
        validation.js           Input + FE model integrity validator
        staad_generator.js      STAAD.Pro .STD emitter & syntax highlighter
        file_manager.js         Folder picker, downloads, JSON & HTML report
        three_d_preview.js      Three.js interactive 3D viewer
    libraries/
        three.min.js            Bundled Three.js r147 UMD build (offline)
        docx_library.js         Pure-JS zero-dependency ZIP + OOXML .docx parser
    samples/
        sample_project.json     Sample 30m x 15m project (explicit selections)
        sample_model.std        Generated sample STAAD.Pro .STD output
    README.txt                  This documentation file


3. HOW TO USE
--------------------------------------------------------------------------------
1. Double-click "index.html" to open in Microsoft Edge or Google Chrome.
2. On startup, the supplied 30m x 15m sample input document data is loaded.
   Notice that unspecified levels (Tie Beams) and engineering decisions
   (column orientation, beam arrangement, slab modelling, supports, material
   constants) are intentionally left UNCONFIRMED and flagged in amber/red.
3. Navigate using the left sidebar or Previous / Next buttons:
   - Tab 1: New Project / Project Metadata / Unit System (Meter or Millimeter)
   - Tab 2: Import Input Document (.docx file OR paste text fallback)
   - Tab 3: Project Geometry (Uniform or Custom Non-Uniform X and Z grids)
   - Tab 4: Structural Levels (Add/delete/edit Y elevations; blank optional
            levels never generate beams)
   - Tab 5: Member, Slab & Material Properties (Columns, Beams, Slabs,
            Materials, and Grid/Level Overrides)
   - Tab 6: Modelling Options (Generation scope, Supports, Beam Arrangement,
            Numbering, Exclusions, and Manual Additional Beams)
   - Tab 7: 3D Model Preview (Interactive Three.js viewer matching exact
            analytical connectivity, extruded sections, visibility toggles,
            click-to-inspect entities, and optional node/member/grid labels)
   - Tab 8: STAAD Command Preview (Syntax highlighting, section jump buttons,
            search, copy to clipboard, download .STD)
   - Tab 9: Validation Report & Export (.STD download, File System Access API
            folder saving, printable HTML/PDF engineering summary report)
   - Tab 10: Project Save / Load (Portable .JSON + optional browser snapshot)


4. ENGINEERING CONVENTIONS & ZERO-SILENT-ASSUMPTIONS POLICY
--------------------------------------------------------------------------------
* Global Coordinate System (STAAD SPACE):
    X = Building Length (horizontal)
    Y = Structural Elevation (vertical UP)
    Z = Building Width (horizontal)

* Column Local Axes (Always generated bottom -> top, along +Y):
    With BETA = 0 deg:  YD = Dimension along Global X, ZD = Dimension along Z.
    With BETA = 90 deg: Column rotated 90 deg about vertical axis via
                        CONSTANTS BETA 90 MEMB ...

* Beam Local Axes (Horizontal along X or Z):
    YD = Beam Depth (vertical)
    ZD = Beam Width (horizontal)
    Example: 300 mm wide x 600 mm deep beam (METER units) ->
             PRIS YD 0.600 ZD 0.300

* Plate Element Winding:
    Quadrilateral shell elements (ELEMENT INCIDENCES SHELL) are ordered CCW
    around Global +Y so plate local Z normals point consistently upward:
    n1(x1,z1) -> n2(x1,z2) -> n3(x2,z2) -> n4(x2,z1).

* No Silent Assumptions:
    New projects and imported .docx files NEVER silently assume:
      - Unspecified tie beam elevations
      - Column orientation (BETA 0 vs 90)
      - Beam arrangement at grid intersections
      - Slab plate modelling (Frame Only vs Plate Mesh)
      - Foundation support condition (Fixed / Pinned / User-defined)
      - Material constants (E, Poisson's Ratio, Density)
    Note: The included "samples/sample_project.json" and "samples/sample_model.std"
    contain EXPLICITLY documented example selections (BETA 0, 1 secondary beam
    per bay along larger span, 2.5m plate mesh, FIXED supports, M25 reference
    constants) purely to illustrate a complete valid .STD output.


5. BROWSER SECURITY NOTES & FALLBACKS
--------------------------------------------------------------------------------
* Classic <script> tags are used throughout (no ES module imports), ensuring
  the app runs directly from file:// without CORS errors in Edge and Chrome.
* DOCX import reads files strictly in browser memory using a bundled pure-JS
  ZIP/Deflate/OOXML parser. If your input is .doc (legacy binary) or PDF, use
  the built-in Direct Paste Text fallback box in Tab 2.
* Folder Selection (File System Access API) may be restricted on some browsers
  or file:// security contexts. When unavailable, standard browser downloads
  activate automatically.
* If WebGL hardware acceleration is disabled on a workstation, the 3D preview
  displays a notice while all generation, validation, and export features
  remain fully operational.


6. AUTOMATED TEST RESULTS (Node.js Verification Suite)
--------------------------------------------------------------------------------
All 11 automated tests PASSED:
  [PASS] Test 1a - Sample Project flags unconfirmed decisions honestly
  [PASS] Test 1b - Sample Project confirmed (with slabs) generates clean STD
                   (259 nodes, 420 members, 144 plates, 28 supports, 240 lines)
  [PASS] Test 2  - Custom non-uniform X and Z grids + BETA 90 + PINNED supports
  [PASS] Test 3  - Additional levels & explicitly entered tie beams
  [PASS] Test 4  - Unit conversion (METER/KN -> MMS/NEWTON), overrides, exclusions
  [PASS] Test 5  - Frame without slabs (zero plates) + FIXED BUT MX MZ releases
  [PASS] Test 6  - JSON save & load roundtrip preserves exact model counts
  [PASS] Test 7  - Binary deflated .docx file parsed via pure-JS inflateRawJS
                   (0 unrecognised lines on supplied sample document text)
  [PASS] Test 8  - Standalone HTML engineering summary report generation
  [PASS] Test 9  - Zero external CDN / HTTP URLs in HTML and CSS
  [PASS] Test 10 - Deep FE check: zero orphan nodes, 100% member property
                   coverage, all 144 plates verified CCW +Y normal, max line
                   length <= 79 chars

7. KNOWN LIMITATIONS & VERIFICATION NOTICE
--------------------------------------------------------------------------------
* STAAD.Pro Desktop Import: This application was verified syntactically and
  mathematically against STAAD.Pro Command Reference conventions (line width
  <= 79 chars, valid continuation hyphens, TO ranges, exact PRIS YD/ZD,
  ELEMENT INCIDENCES SHELL, DEFINE MATERIAL, CONSTANTS, SUPPORTS, FINISH).
  STAAD.Pro desktop software was NOT available in the development environment
  to perform an interactive GUI import test. Always open, review, and verify
  the generated .STD file inside STAAD.Pro before performing structural
  analysis or issuing calculations.
* Load cases, load combinations, analysis commands (PERFORM ANALYSIS), and
  design parameters (IS 456 / ACI / Eurocode) are intentionally outside the
  geometry generator scope and should be added inside STAAD.Pro.
* Label overlays in the 3D preview are capped at 180 node labels and 200
  member labels to keep interaction smooth on very dense meshes.
* Complex Word documents with nested/merged cells or embedded images/scanned
  PDF text should be verified in the Extracted Lines panel before applying.
================================================================================
