# RCC2STD — User Manual
**RCC Framed Building → STAAD.Pro `.STD`, Design Summary & BOQ, AutoCAD `.DXF`, and `.DOCX` Design Document**

> **100% Offline Standalone Tool:** RCC2STD runs completely inside your web browser (`index.html`). No server, no internet connection, no installation, and no external CDNs are required. All project files, STAAD models, `.ANL` reports, `.DXF` drawings, and `.DOCX` documents stay locally on your computer.

---

## Table of Contents
1. [Getting Started & Unlocking the Tool](#1-getting-started--unlocking-the-tool)
2. [Recommended End-to-End Workflow](#2-recommended-end-to-end-workflow)
3. [Tab-by-Tab Step-by-Step Guide](#3-tab-by-tab-step-by-step-guide)
   - [Tab 1 — New Project](#tab-1--new-project)
   - [Tab 2 — Import Input Document](#tab-2--import-input-document)
   - [Tab 3 — Project Geometry](#tab-3--project-geometry)
   - [Tab 4 — Loadings](#tab-4--loadings)
   - [Tab 5 — 3D Model Preview](#tab-5--3d-model-preview)
   - [Tab 6 — STAAD Command Preview](#tab-6--staad-command-preview)
   - [Tab 7 — Generate STAAD File](#tab-7--generate-staad-file)
   - [Tab 8 — Design Summary & BOQ](#tab-8--design-summary--boq)
   - [Tab 9 — Generate AutoCAD Drawing](#tab-9--generate-autocad-drawing)
   - [Tab 10 — Generate Document](#tab-10--generate-document)
   - [Tab 11 — Project Save / Load](#tab-11--project-save--load)
4. [Working With External `.STD` & `.ANL` Files](#4-working-with-external-std--anl-files)
5. [Keyboard Shortcuts & Quick Tips](#5-keyboard-shortcuts--quick-tips)
6. [Troubleshooting & FAQ](#6-troubleshooting--faq)
7. [Engineering Disclaimer](#7-engineering-disclaimer)

---

## 1. Getting Started & Unlocking the Tool

1. Open the **`STAAD_Model_Generator`** folder and double-click **`index.html`** in a modern browser (Microsoft Edge or Google Chrome recommended).
2. On the **Monthly License Verification** screen:
   - Check the **Access Period Required** displayed on screen (e.g. `DECEMBER 2026`).
   - Enter your **6-digit monthly password** (or click **Paste from Clipboard**).
   - Click **Verify & Unlock Tool**.
3. The main workspace opens with:
   - **Left Sidebar:** Tabs **1 to 11**, plus the **Input Completion** progress bar.
   - **Top Bar:** Project title, active units, status chip, **Folder...** (choose a default save folder), **Validate Inputs**, **Generate Model**, and **Download .STD**.
   - **Autosave:** Your inputs are saved automatically in browser `localStorage` so refreshing the page does not lose your work. (Always also save a `.json` backup in **Tab 11** for permanent storage.)

---

## 2. Recommended End-to-End Workflow

```mermaid
flowchart LR
    A["1. New Project /\n2. Import DOCX-XLSX"] --> B["3. Project Geometry\n& Levels / Sizes"]
    B --> C["4. Loadings\n(DL, LL, WL, EQ, Combs)"]
    C --> D["5. 3D Model Preview\n(Edit & Inspect)"]
    D --> E["6. STAAD Preview &\n7. Generate .STD"]
    E --> F["Run Analysis & Design\nin STAAD.Pro"]
    F --> G["8. Design Summary\n& BOQ (.ANL / .OUT)"]
    G --> H["9. Generate AutoCAD\nDrawing (.DXF)"]
    G --> I["10. Generate Design\nDocument (.DOCX)"]
```

- **New Building Project:** Follow Tabs **1 → 2 (optional) → 3 → 4 → 5 → 6 → 7**, run analysis & design in **STAAD.Pro**, then return to **8 → 9 → 10**.
- **Existing STAAD.Pro Building:** Jump directly to **Tab 8 → Upload External `.STD` + `.ANL`** (see [Section 4](#4-working-with-external-std--anl-files)).

---

## 3. Tab-by-Tab Step-by-Step Guide

### Tab 1 — New Project
Start or configure basic project details:
1. Choose one of the quick-start actions:
   - **Create Blank Project** — clears inputs to start from scratch.
   - **Open DOCX Importer** — jumps to **Tab 2**.
   - Or keep the pre-loaded sample project to explore features.
2. Enter **Project Name**, **Building Name**, **Unit Number / Description**, and **Output `.STD` File Name**.
3. Confirm **Length Unit** (`METER` or `MILLIMETER`) and **Force Unit** (`KN`, `MTON`, etc.).

> **Tip:** All `Clear` / `Reset` buttons ask for confirmation before deleting any data.

---

### Tab 2 — Import Input Document
Import geometry and loads from a Word (`.docx`) or Excel (`.xlsx`) sheet instead of typing manually:
1. Click the sample download buttons to get the formatted **Word (`.docx`)** or **Excel (`.xlsx`)** template (`Times New Roman`, 11 pt, wrapped text).
2. Fill in the template offline with your grid spacings, levels, sizes, and loads.
3. Upload the completed `.docx` or `.xlsx` file in the dropzone.
4. Review extracted fields — any missing or ambiguous values are flagged honestly so you can confirm or adjust them in **Tab 3** and **Tab 4**.

---

### Tab 3 — Project Geometry
Define the complete RCC frame layout using the geometry sub-tabs:

1. **Grids & Plan Schematic**
   - Choose **Uniform** (total length + intervals) or **Custom** (comma-separated bay spacings, e.g. `5, 4.5, 6, 5`) for both **X** and **Z** axes.
   - Optionally customize **Grid Labels / Prefixes** (`X1, X2...` or `A, B, C...`) and add **Additional X/Z Grids** between main grids.
   - Use the interactive **Plan Grid Schematic Preview** to click and delete/restore **columns along main grids**.
2. **Structural Levels**
   - Set **Founding Level**, **Plinth Beam**, optional **Tie Beams** (Above/Below ground), **Floor Beams** (labeled with actual TOC, e.g. `FLOOR @ +3.500 m`), and **Roof Beam**.
   - For **Floor / Roof** levels, specify **Beams?**, **Slab?**, **Slab Thickness**, and optional **X/Z Grid Ranges** (leave blank to cover the full building).
   - *Note:* Tie beams and Plinth beams are modelled column-to-column (secondary tie/plinth beams are optional).
3. **Member Properties (Sub-tabs)**
   - **Columns:** Rectangular (`dimX × dimZ`) or **Circular (`Shape = Circular`, `Diameter mm`)**, orientation (`0°` / `90°`).
   - **Beams:** Main and secondary beam sizes for **Plinth**, **Tie**, **Floor**, and **Roof**. Configure **Secondary Beams per Bay** (can be set differently per bay/level).
   - **Slabs:** Thickness for Floor and Roof slabs (`Panel` or mesh mode).
   - **Materials & Constants:** Concrete grades (`M25`, `M30`, etc.) and zero-density plate material (`CONC_M25_ZERO` assigned automatically to slabs so slab self-weight is not double-counted when already applied as dead load, or configure per your office practice).
   - **Group / Location Overrides:** Override sizes, shapes (incl. circular columns), and `BETA` angles for specific columns/groups.
4. **Generation Options**
   - Toggle scope (slabs, secondary beams, plinth/tie secondary beams, member releases on secondary beams `START MY MZ` / `END MY MZ`, raised floor zones, STAAD grouping format `_COLUMNS`, `_PLINTHBEAMS`, etc.).

---

### Tab 4 — Loadings
Apply all structural loads across 8 organized sub-tabs:

1. **Dead Load (IS 875 Part 1)**
   - Enter RCC, floor finish, screed, brickwork wall, plaster (in **mm**), opening %, and parapet details.
   - Add **Special Area Zone** dead loads or apply dead loads directly to selected beams/slabs/nodes from **Tab 5**.
2. **Live Load (IS 875 Part 2)**
   - Enter Floor, A.H.U., Machine Room, Toilet, and Roof live loads (applies roof loads to all roof slabs at different levels).
   - Add **Special Area Zone** live loads or member/node loads as needed.
3. **Wind Load (IS 875 Part 3: 2015)**
   - Enter **Basic Wind Speed (`Vb`)**, **Terrain Category**, **`k1`**, **`k3`**, **`k4`**, **`Kd`**, **`Ka`**, **`Kc`**, **Enclosure**, **Ground Level** (supports negative & decimal values), **Parapet**, and **Roof Type**.
   - Enable/disable **`+X`, `-X`, `+Z`, `-Z`** directions.
   - Inspect the height-wise wind pressure calculation table (`Height`, `k2`, `Vz`, `pz`, `pd`).
4. **Seismic Load (IS 1893 Part 1: 2016)**
   - Enter **Zone**, **Importance Factor (`I`)**, **Response Reduction (`R`)**, **Soil Type**, **Damping**, **Cut-off Modes**, and **Live Load Mass** rules.
   - Enable **`LOAD COMB` + `PERFORM ANALYSIS PRINT STATICS CHECK`** as required.
5. **Equipment Load** *(positioned after Seismic Load)* — Add concentrated/UDL equipment loads.
6. **Crane Load** — Add crane loads if applicable.
7. **Any Other Load** — Add custom load cases/items.
8. **Load Combinations**
   - View, edit factors, add new combinations, or switch between **Strength Loads** and **Serviceability Loads** (unfactored combinations).

---

### Tab 5 — 3D Model Preview
Inspect, verify, and directly edit the analytical 3D model before generating `.STD`.

#### Camera & Display Controls
- **View Buttons:** `Isometric`, `Top (Plan)`, `Front (X-Y)`, `Side (Z-Y)`, `Fit Model`.
- **Render Style:** `Extruded Sections` or `Centerline Wireframe`.
- **Annotations:** Show/hide **Node Numbers**, **Column Numbers**, **Beam Numbers**, **Plate Numbers**, **Grid Labels**, **Supports**, and **Wind Load Overlay** *(unchecked by default)*.
- **Clip View (Tekla-style):** Slice the model along X, Y, or Z to inspect any plan, elevation, or cross-section clearly.

#### Interactive Tools
| Tool Button | Purpose |
|---|---|
| **Inspect** | Click any member/plate to open **Selected Entity Inspector** (selected members turn **`#027502`** green). **Double-click** any member to view its **Details & Applied Loads** popup (dimensions, TOC / start-end heights, Dead/Live/Wind loads, beam `kind`). |
| **Multi-Select** | Select multiple columns, beams, or slabs (`Ctrl+Click` also works in Inspect mode) to batch-resize, rotate (`BETA`), **Shift/Move (X/Y/Z)**, **Copy/Paste**, **Merge Beams**, **Split/Add Nodes in Beam**, **Remove**, or **Apply Load**. |
| **Select Node** | Highlight & click any node directly (even inside extruded members) to inspect or apply a **`JOINT LOAD`**. |
| **Remove Member** | Click any column or beam to remove it cleanly from 3D and STAAD. |
| **Remove Slab** | Click any slab plate to remove it cleanly. |
| **Pick 2 Nodes (Beam)** | Click 2 nodes to add a beam or column between them. *(Adding a secondary beam across a slab automatically splits the slab!)* |
| **Pick 4 Nodes** | Click 4 nodes to add a custom slab plate. |
| **Measure** | Click 2 nodes to display exact 3D and `ΔX / ΔY / ΔZ` distance. |

> **Tip:** Press **`Esc`** at any time to exit the active tool and return to **Inspect**. When a beam is moved in X or Z, connected slab edges adjust cleanly without distorting adjacent bays.

---

### Tab 6 — STAAD Command Preview
- Review the exact generated **STAAD.Pro `.STD`** input text line by line.
- Search for specific node numbers, member IDs, groups, properties, or load cases.
- Confirm member releases (`MEMBER RELEASE ... START/END MY MZ`), `ELY`/`ELZ` effective lengths (calculated per column piece), concrete design parameters (`MIN MAIN`, `MAX MAIN`, `MIN SEC` in mm), and `Strength` / `Serviceability` load combination headings.

---

### Tab 7 — Generate STAAD File
1. Review the **Validation Report** (errors, warnings, and unconfirmed decisions).
2. Fix any flagged errors before exporting.
3. Click **Download .STD File** (or **Save .STD As...** / **Save .STD to Selected Folder**).
4. Open the `.STD` file in **STAAD.Pro**, run **Analysis & Design** (IS 456 concrete design), and save the output **`.ANL`** (or `.OUT`) file.

---

### Tab 8 — Design Summary & BOQ
Convert STAAD.Pro's **IS 456** `.ANL`/`.OUT` output into grouped **Beam & Column Design Summaries, BBS, and Preliminary BOQ** following **IS 456:2000** (and optional **IS 13920:2016** ductile detailing, ON by default).

1. **Geometry Source:**
   - Keep **Use Active RCC2STD Model** selected for the building you just generated in Tab 7, **or**
   - Switch to **Upload External `.STD` File** for any other RCC `.STD` model (see [Section 4](#4-working-with-external-std--anl-files)).
2. **Upload `.ANL` / `.OUT`:**
   - Drop one or more `.ANL` / `.OUT` / `.TXT` design output files.
   - Choose **Duplicate Member Policy** (`Overwrite with latest file` or `Keep first file`).
3. **Adjust IS 456 / IS 13920 Settings (if needed):**
   - **Detailing Code Basis:** `IS 456:2000 + IS 13920:2016 (Ductile)` or `IS 456:2000 Only (Ordinary)`.
   - **Covers**, **Max Aggregate**, **Auto 135° Hook (`24d`)**, **Lap Factor (`×d`) / Explicit mm**, **Curtailment (`0.30L Top / 0.70L Bot` or Full Length)**, **Ast Margin Min/Max %**, **Max Steel %**, **Cross-Tie Rule (`Alternate IS 13920` or `Every Intermediate Bar`)**, **Allowed Bar Diameters (`12–36 mm`)**, and **Snap MTON `Fe490/Fe407 → Fe500/Fe415`**.
4. **Review the 6 Sub-tabs (with Level filter, Status filter, Search & Pagination):**
   - **Beam Design Summary** — Collinear beam chains (`MB1`, `MB2`...), `0.15L` end vs midspan zoning, allows `2Y16`/`2Y20`/`2Y25`, centre-aligned `Req Top C.`, `Req Top S.`, `Req Bot C.`, `Req Bot Mid`, stirrups shown as **`2L-T8 @ End / Mid`**.
   - **Column Design Summary** — Vertical stacks (`C1`, `C2`...) with descending reinforcement envelope, rectangular & **circular columns**, ties shown as **`Tie 8 @ End / Mid`**, cross-tie counts, and STAAD `IR` (Cl. 39.6).
   - **Detailed Station R/F** — Every STAAD station check (required vs provided `Ast`, margin %).
   - **BBS (Bar Bending)** — Cut lengths, quantities, unit weight (`d²/162`), total weights (incl. cross-ties & circular ties), centre-aligned numeric columns.
   - **BOQ Summary** — Gross concrete (`m³`), dia-wise rebar (`kg` / `MT`), steel intensity (`kg/m³`).
   - **Diagnostics & Warnings** — Flags **`τc,max` shear failures**, **torsion-ignored / torsion-designed beams**, **deep beams (`L/D < 2.5`)**, length mismatches, and unmatched members.
5. **Inline Bar Overrides (Live Recalculation):**
   - Click directly into any bar cell (e.g. change `3Y28` to `4Y25`, or `2Y20+2Y16`, or `None`) or stirrup/tie spacing and press **`Enter`**.
   - `Ast`, Margin %, `% Steel`, Status, **BBS**, and **BOQ** update instantaneously. Click **`↺`** on a row to reset it, or **Reset All Overrides**.
6. **Export or Finalise:**
   - **Export Active CSV** — downloads the active sub-tab as CSV.
   - **Export Report (HTML / PDF)** — downloads a standalone printable summary.
   - Check **`Design Finalised`** (or click **`Update Drawings →`**) to send `MB`/`C` marks and R/F cross-sections to **Tab 9** and **Tab 10**.

---

### Tab 9 — Generate AutoCAD Drawing
Export layered, 1:1 scale **AutoCAD R12 (`.DXF`)** drawings using the **`ROMANC` (`romanc.shx`)** text style throughout.

1. Choose **Drawing Type**:
   - **Framing Plan (Columns + Beams + Slabs)** — full structural framing layout.
   - **Column Layout Plan Only (No Beams)** — clean column setting-out plan with grids, dimensions, solid-hatched columns, and optional column R/F sections.
2. Select **Floor / Roof Level** and **Drawing Units** (`mm` recommended, or `m`).
3. Toggle display options:
   - **Beam Size Labels (`B` / `SB`)**
   - **Secondary Beam Spacings**
   - **Column Size Labels**
   - **Slab Outlines & Thickness Tags**
   - **Use Finalised Design Marks (`MB` / `C`)** *(auto-enabled when Tab 8 is marked Design Finalised)*
   - **Include Beam Cross-Sections** *(independent toggle — draws `START END`, `MIDSPAN`, and `RIGHT END` separately when end extras differ, with 135° closing hooks around the corner bar!)*
   - **Include Column Cross-Sections** *(independent toggle — rectangular & circular columns with 135° perimeter hooks and cross-ties wrapped around the outer face of each intermediate bar!)*
4. Check the live **SVG preview**, then click:
   - **Download Selected Level (`.DXF`)**, or
   - **Download ALL Levels Combined (`.DXF`)**.
5. **Convert to `.DWG`:** Open the `.DXF` in AutoCAD (or Autodesk DWG TrueView) and press **Ctrl+S → Save As `.DWG`**.

---

### Tab 10 — Generate Document
Compile a formatted, editable A4 **Structural Design Document** in real **`.DOCX`** format (plus HTML / Print PDF):

1. Fill in **Front Page & Document Control Details**:
   - Document Title, Document No., Revision, Date, Client / Owner, Location / Site, Prepared By, Checked / Approved By.
2. Select which sections to include:
   - **Front Page** (Cover Sheet)
   - **Revision & TOC** (**Page 2:** Document Revision History · **Page 3:** Table of Contents)
   - **3D Geometry** *(click **`Capture 3D View`** to embed the live WebGL screenshot from Tab 5; otherwise an isometric 3D SVG is generated automatically)*
   - **Load Calculations** (Dead, Live, Wind + pressure profile, Seismic, Equipment/Other)
   - **Load Combinations** (all **Strength** and **Serviceability** combinations separated into clean tables)
   - **Beam Design Summary** *(clean summary table without Status/Code Basis)*
   - **Column Design Summary** *(clean summary table without IR/Status/Code Basis)*
   - **Preliminary BOQ**
3. **Edit / Modify Directly (Optional):**
   - Click **`Edit Document`** to activate the live rich-text toolbar (**Bold, Italic, Underline, Align L/C/R, Bullet List, + Add Note, Undo, Redo, Reset from Model**).
   - Click anywhere inside the A4 preview to edit headings, remarks, or table cells.
   - Click **`Finish Editing`** to lock. Your edits are preserved automatically when exporting.
4. **Export:**
   - **Download `.DOCX`** — exports a true binary Microsoft Word `.docx` file (with Times New Roman formatting, tables, page breaks, and embedded 3D PNG if captured).
   - **Print / Save PDF** — prints directly from the preview.
   - **Download HTML** — saves a standalone editable/printable HTML copy.

---

### Tab 11 — Project Save / Load
- **Save Project (`.json`):** Saves all geometry, levels, sizes, overrides, loads, and settings so you can reopen the project later.
- **Load Saved Project (`.json`):** Restores a previously saved JSON file completely.
- **Sync / Import Updated `.STD`:** If you revised member sizes, added/deleted beams or columns, or added new loads inside **STAAD.Pro**, drop the updated `.STD` file here to review a **diff summary** and apply approved updates back into your **RCC2STD** project (so drawings stay synced!).

---

## 4. Working With External `.STD` & `.ANL` Files

You can generate **3D views, Design Summaries, BBS, BOQ, AutoCAD `.DXF` drawings, and `.DOCX` Design Documents** for **any existing RCC `.STD` + `.ANL` building** — without touching your current RCC2STD project:

1. Go to **Tab `8. Design Summary & BOQ`**.
2. Under **1. Geometry Source**, select **`Upload External .STD File`** and drop your `.STD` file.
3. Click **`View Uploaded .STD in 3D →`** to inspect the external building in **Tab 5** (click **`Return to Project Model`** on the top banner anytime to switch back).
4. Drop your matching **`.ANL` / `.OUT`** file(s) under **2. STAAD Design Output**.
5. Review summaries, make inline bar overrides, and check **`Design Finalised`**.
6. Go to **Tab 9** to export `.DXF` plans & R/F cross-sections, or **Tab 10** to export the `.DOCX` Design Document for that external building.

*Limitations:* Non-prismatic steel sections (`TABLE` / `TAPERED`) are skipped by the RCC `.STD` parser, and `.ANL` files must use STAAD.Pro's **IS 456** concrete design output format.

---

## 5. Keyboard Shortcuts & Quick Tips

- **`Esc` (in Tab 5 3D Preview):** Exits any active tool and returns to **Inspect**.
- **Double-Click Member (in Tab 5):** Opens the **Member Properties & Applied Loads** popup card.
- **`Ctrl + Click` (in Tab 5):** Adds/removes members from multi-selection.
- **`Enter` (in Tab 8 inline bar cells):** Immediately commits the override and recalculates `Ast`, `% Steel`, BBS, and BOQ.
- **Folder Button (top bar):** In Chromium browsers (Edge/Chrome), lets you pick a project folder so `.STD` / `.DXF` downloads save straight into it.

---

## 6. Troubleshooting & FAQ

| Symptom / Question | Solution |
|---|---|
| **DXF text doesn't look like `ROMANC` in my CAD viewer** | Run **`REGENALL`** inside AutoCAD. All styles and `TEXT` entities are written as `ROMANC` (`romanc.shx`), including `$TEXTSTYLE` and `$DIMTXSTY`. Make sure you open the newly downloaded `.DXF`. |
| **How do I convert `.DXF` to `.DWG`?** | Open the `.DXF` in AutoCAD or Autodesk DWG TrueView and use **Save As → `.DWG`**. |
| **How is `IR` calculated in Column Design Summary?** | `IR` is read directly from STAAD.Pro's `.ANL` report (`INTERACTION RATIO` per IS 456:2000 Cl. 39.6 based on required steel). It is **not** recomputed locally when bars are manually overridden. |
| **Why do I see `Torsion Ignored` or `τc,max FAIL` in Tab 8?** | These are real warnings parsed directly from STAAD's `.ANL` output. **`τc,max FAIL`** means the concrete section fails in shear and must be resized in STAAD.Pro. |
| **Beam or Column summary says `Unmatched`?** | Make sure the uploaded `.ANL` matches the exact active model or uploaded `.STD` (same member numbers and geometry). |
| **3D image missing in `.DOCX` export?** | Open **Tab 5 (3D Model Preview)** first, position the camera, then open **Tab 10** and click **`Capture 3D View`** before downloading `.DOCX`. |
| **My Wind / Seismic values didn't show in Tab 10?** | Check that Wind/Seismic are **enabled** inside **Tab 4 Loadings**, then click **`Refresh Preview`** in Tab 10 (if Edit Mode is active, click **Reset from Model**). |
| **How do I reopen a saved `.json` project?** | Go to **Tab `11. Project Save / Load`** and choose your saved `.json` file under **Load Project**. |

---

## 7. Engineering Disclaimer

RCC2STD assists structural engineers with analytical modelling, preliminary reinforcement grouping, bar bending schedules, bill of quantities, drafting exports, and calculation report formatting. All generated **`.STD` files, reinforcement schedules, BBS/BOQ quantities, `.DXF` drawings, and `.DOCX` design reports** must be independently reviewed and verified against **IS 456:2000, IS 13920:2016, IS 875, IS 1893**, and project-specific criteria by a qualified Engineer of Record prior to issue for construction.
