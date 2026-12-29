/*
 * staircase_wizard.js — Dog-Legged / Open-Well RCC Staircase Wizard
 * Computes flight geometry, risers, treads, going, waist slab equivalent vertical loads,
 * and either:
 *   (A) adds a mid-landing framing zone (column splits + mid-landing beam/slab) in project.options.raisedZones
 *   (B) stores staircase definition in project.options.staircases so STAAD export applies waist-slab plates
 *       or equivalent flight line reactions cleanly.
 */
(function (global) {
    'use strict';

    var StaircaseWizard = {};

    StaircaseWizard.defaultSpec = function () {
        return {
            id: 'st_' + Date.now().toString(36),
            name: 'Staircase 1',
            type: 'dog_legged',        // 'dog_legged' | 'open_well'
            mode: 'geometry',          // 'geometry' (mid-landing + beams + column split) | 'reactions' (equiv. UDLs)
            baseElevM: 0.0,
            topElevM: 3.4,
            originX: 0.0,
            originZ: 0.0,
            dir: '+X',                 // '+X' | '-X' | '+Z' | '-Z'
            flightWidthM: 1.2,
            wellGapM: 0.15,            // Dog-legged: 0.10-0.20 m; Open-well: 0.60-1.50 m
            riserMm: 165,
            treadMm: 270,
            waistThkMm: 150,
            midLandingWidthM: 1.2,
            landingBeamWMm: 250,
            landingBeamDMm: 450,
            floorFinishKnM2: 1.5,
            liveLoadKnM2: 3.0
        };
    };

    // Pure engineering calculation for a Dog-Legged or Open-Well staircase
    StaircaseWizard.compute = function (spec) {
        var s = Object.assign({}, StaircaseWizard.defaultSpec(), spec || {});
        var H = Math.max(1.2, Math.abs(Number(s.topElevM) - Number(s.baseElevM)));
        var halfH = H * 0.5;
        var R = Math.max(120, Math.min(200, Number(s.riserMm) || 165)) / 1000;
        var T = Math.max(220, Math.min(350, Number(s.treadMm) || 270)) / 1000;
        var waist = Math.max(100, Number(s.waistThkMm) || 150) / 1000;
        var fw = Math.max(0.8, Number(s.flightWidthM) || 1.2);
        var gap = Math.max(0, Number(s.wellGapM) || 0.15);
        var landW = Math.max(fw, Number(s.midLandingWidthM) || fw);
        var ff = Math.max(0, Number(s.floorFinishKnM2) || 1.5);
        var ll = Math.max(1.5, Number(s.liveLoadKnM2) || 3.0);

        var nRisersPerFlight = Math.ceil((halfH - 1e-6) / R);
        var actualRiserM = halfH / nRisersPerFlight;
        var nTreadsPerFlight = Math.max(1, nRisersPerFlight - 1);
        var goingM = nTreadsPerFlight * T;
        var slopeLenM = Math.sqrt(goingM * goingM + halfH * halfH);
        var cosTheta = goingM / Math.max(0.01, slopeLenM);
        var slopeDeg = Math.atan2(halfH, goingM) * (180 / Math.PI);

        // Plan footprint dimensions
        var totalRunM = goingM + landW;
        var totalWidthM = (s.type === 'open_well') ? (2 * fw + Math.max(0.4, gap)) : (2 * fw + gap);
        var midElevM = Math.min(Number(s.baseElevM), Number(s.topElevM)) + halfH;

        // Loads per m² on horizontal projection (IS 456)
        var dlWaist = (waist / Math.max(0.4, cosTheta)) * 25.0; // kN/m²
        var dlSteps = (actualRiserM * 0.5) * 25.0;              // kN/m²
        var dlFlightTot = dlWaist + dlSteps + ff;
        var dlLandTot = waist * 25.0 + ff;
        var wFlightServ = dlFlightTot + ll;                     // kN/m²
        var wLandServ = dlLandTot + ll;                         // kN/m²

        // Equivalent UDL reaction on mid-landing beam (kN/m) — half flight + half landing
        var reactLandingDL = (dlFlightTot * goingM * 0.5 + dlLandTot * landW * 0.5) / Math.max(0.5, landW);
        var reactLandingLL = (ll * (goingM + landW) * 0.5) / Math.max(0.5, landW);
        var reactFlightDLPerM = dlFlightTot * goingM * 0.5;     // kN/m along supporting beam width
        var reactFlightLLPerM = ll * goingM * 0.5;              // kN/m along supporting beam width

        // Compute flight bounding rectangle in X-Z plane
        var ox = Number(s.originX) || 0, oz = Number(s.originZ) || 0;
        var x1, x2, z1, z2, lx1, lx2, lz1, lz2;
        if (s.dir === '+X') {
            x1 = ox; x2 = ox + totalRunM; z1 = oz; z2 = oz + totalWidthM;
            lx1 = ox + goingM; lx2 = ox + totalRunM; lz1 = oz; lz2 = oz + totalWidthM;
        } else if (s.dir === '-X') {
            x1 = ox - totalRunM; x2 = ox; z1 = oz; z2 = oz + totalWidthM;
            lx1 = ox - totalRunM; lx2 = ox - goingM; lz1 = oz; lz2 = oz + totalWidthM;
        } else if (s.dir === '+Z') {
            x1 = ox; x2 = ox + totalWidthM; z1 = oz; z2 = oz + totalRunM;
            lx1 = ox; lx2 = ox + totalWidthM; lz1 = oz + goingM; lz2 = oz + totalRunM;
        } else {
            x1 = ox; x2 = ox + totalWidthM; z1 = oz - totalRunM; z2 = oz;
            lx1 = ox; lx2 = ox + totalWidthM; lz1 = oz - totalRunM; lz2 = oz - goingM;
        }

        return {
            spec: s,
            heightM: Number(H.toFixed(3)),
            midElevM: Number(midElevM.toFixed(3)),
            nRisersPerFlight: nRisersPerFlight,
            nTreadsPerFlight: nTreadsPerFlight,
            actualRiserMm: Math.round(actualRiserM * 1000),
            treadMm: Math.round(T * 1000),
            goingM: Number(goingM.toFixed(3)),
            slopeLenM: Number(slopeLenM.toFixed(3)),
            slopeDeg: Number(slopeDeg.toFixed(1)),
            totalRunM: Number(totalRunM.toFixed(3)),
            totalWidthM: Number(totalWidthM.toFixed(3)),
            dlWaistKnM2: Number(dlWaist.toFixed(2)),
            dlStepsKnM2: Number(dlSteps.toFixed(2)),
            dlFlightKnM2: Number(dlFlightTot.toFixed(2)),
            dlLandingKnM2: Number(dlLandTot.toFixed(2)),
            wFlightServKnM2: Number(wFlightServ.toFixed(2)),
            wLandServKnM2: Number(wLandServ.toFixed(2)),
            reactLandingDLKnM: Number(reactLandingDL.toFixed(2)),
            reactLandingLLKnM: Number(reactLandingLL.toFixed(2)),
            reactFlightDLKnM: Number(reactFlightDLPerM.toFixed(2)),
            reactFlightLLKnM: Number(reactFlightLLPerM.toFixed(2)),
            footprint: { x1: x1, x2: x2, z1: z1, z2: z2 },
            landingBox: { x1: lx1, x2: lx2, z1: lz1, z2: lz2 }
        };
    };

    // Apply staircase to project (adds mid-landing local framing zone + stores metadata for STAAD reactions/plates)
    StaircaseWizard.applyToProject = function (project, spec) {
        if (!project) return null;
        if (!project.options) project.options = {};
        if (!Array.isArray(project.options.staircases)) project.options.staircases = [];
        if (!Array.isArray(project.options.raisedZones)) project.options.raisedZones = [];
        var calc = StaircaseWizard.compute(spec);
        var s = calc.spec;
        var toUnit = (project.lengthUnit === 'MILLIMETER') ? 1000 : 1;

        var entry = Object.assign({}, s, {
            id: s.id || ('st_' + Date.now().toString(36)),
            midElevM: calc.midElevM,
            goingM: calc.goingM,
            totalRunM: calc.totalRunM,
            totalWidthM: calc.totalWidthM,
            dlFlightKnM2: calc.dlFlightKnM2,
            dlLandingKnM2: calc.dlLandingKnM2,
            reactFlightDLKnM: calc.reactFlightDLKnM,
            reactFlightLLKnM: calc.reactFlightLLKnM,
            landingBox: calc.landingBox,
            footprint: calc.footprint
        });

        // In 'geometry' mode, also register a local mid-landing zone so columns split & landing beam + slab are modelled
        if (s.mode === 'geometry') {
            var rzId = 'rz_' + entry.id;
            entry.raisedZoneId = rzId;
            project.options.raisedZones = project.options.raisedZones.filter(function (z) { return z.id !== rzId; });
            project.options.raisedZones.push({
                id: rzId,
                name: s.name + ' Mid-Landing',
                elevation: Number((calc.midElevM * toUnit).toFixed(3)),
                xMin: Number((calc.landingBox.x1 * toUnit).toFixed(3)),
                xMax: Number((calc.landingBox.x2 * toUnit).toFixed(3)),
                zMin: Number((calc.landingBox.z1 * toUnit).toFixed(3)),
                zMax: Number((calc.landingBox.z2 * toUnit).toFixed(3)),
                hasSlab: true,
                slabThk: Number(s.waistThkMm) || 150,
                beamWidth: Number(s.landingBeamWMm) || 250,
                beamDepth: Number(s.landingBeamDMm) || 450,
                isStairLanding: true
            });
        }

        project.options.staircases = project.options.staircases.filter(function (x) { return x.id !== entry.id; });
        project.options.staircases.push(entry);
        return { entry: entry, calc: calc };
    };

    // Build STAAD comment + equivalent flight reaction load commands (clean, always converges)
    StaircaseWizard.buildStaadFlightLoadLines = function (project, model, kind) {
        var list = (project && project.options && Array.isArray(project.options.staircases)) ? project.options.staircases : [];
        if (!list.length || !model || !model.members) return [];
        var toM = (project.lengthUnit === 'MILLIMETER') ? 0.001 : 1.0;
        var out = [];
        list.forEach(function (st) {
            var midY = Number(st.midElevM);
            var w = (kind === 'LL') ? Number(st.reactFlightLLKnM || 0) : Number(st.reactFlightDLKnM || 0);
            if (!isFinite(w) || w <= 0) return;
            var lb = st.landingBox;
            if (!lb) return;
            // Find beams along the mid-landing edge at midY elevation
            var hits = model.members.filter(function (m) {
                if (!m || m.kind === 'column') return false;
                var a = model.nodeById[m.n1], b = model.nodeById[m.n2];
                if (!a || !b) return false;
                var yM = ((a.y + b.y) * 0.5) * toM;
                if (Math.abs(yM - midY) > 0.12) return false;
                var xM = ((a.x + b.x) * 0.5) * toM, zM = ((a.z + b.z) * 0.5) * toM;
                return xM >= lb.x1 - 0.3 && xM <= lb.x2 + 0.3 && zM >= lb.z1 - 0.3 && zM <= lb.z2 + 0.3;
            }).map(function (m) { return m.id; });
            if (hits.length) {
                out.push('* STAIRCASE FLIGHT ' + kind + ' REACTION: ' + st.name);
                out.push(hits.join(' ') + ' UNI GY -' + w.toFixed(2));
            }
        });
        return out;
    };

    StaircaseWizard.removeFromProject = function (project, id) {
        if (!project || !project.options) return;
        var st = (project.options.staircases || []).find(function (x) { return x.id === id; });
        if (st && st.raisedZoneId && Array.isArray(project.options.raisedZones)) {
            project.options.raisedZones = project.options.raisedZones.filter(function (z) { return z.id !== st.raisedZoneId; });
        }
        project.options.staircases = (project.options.staircases || []).filter(function (x) { return x.id !== id; });
    };

    global.StaircaseWizard = StaircaseWizard;
})(typeof window !== 'undefined' ? window : globalThis);
