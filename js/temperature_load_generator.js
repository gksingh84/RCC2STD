/*
 * temperature_load_generator.js — Optional Temperature Load Generator for STAAD.Pro
 * Calculation formula (matches standard Indian RCC office design sheet):
 *   Maximum annual variation (ΔT_ann)  = T_max - T_min
 *   Total temperature variation (ΔT_tot) = totalVarFactor × ΔT_ann   (default 2/3)
 *   Design temperature variation (ΔT)    = designVarFactor × ΔT_tot (default 50%)
 *
 * Emits ONE primary STAAD.Pro Load Case when enabled (reused as +TL and -TL in combinations):
 *   LOAD <n> LOADTYPE Temperature  TITLE TEMPERATURE LOAD (TL, <ΔT> DEG C)
 *   TEMPERATURE LOAD
 *   <ids> TEMP +<ΔT>
 */
(function (global) {
    'use strict';

    var TemperatureLoadGenerator = {};

    function hasNum(v) {
        return v !== null && v !== undefined && v !== '' && isFinite(Number(v));
    }
    function numVal(v, fb) {
        return hasNum(v) ? Number(v) : (fb !== undefined ? fb : 0);
    }
    function roundN(v, d) {
        var f = Math.pow(10, d === undefined ? 3 : d);
        return Math.round(v * f) / f;
    }

    TemperatureLoadGenerator.createBlankConfig = function () {
        return {
            enabled: false,                // Optional — OFF by default
            tMax: 40.8,                    // Highest ever temperature recorded (°C)
            tMin: 8.2,                     // Lowest ever temperature recorded (°C)
            totalVarFactor: 2 / 3,         // Default 2/3 of max annual variation
            designVarFactor: 0.5,          // Default 50% of total temperature variation
            memberScope: 'all_beams',      // 'all_beams' | 'above_ground_beams' | 'all_members'
            includeSlabs: false,           // Optional: also apply TEMP to slab plate elements
            startLoadCase: 15              // Auto-bumped past Wind & Seismic cases
        };
    };

    TemperatureLoadGenerator.createReferenceConfig = function () {
        return Object.assign(TemperatureLoadGenerator.createBlankConfig(), {
            enabled: true,
            tMax: 40.8,
            tMin: 8.2,
            totalVarFactor: 2 / 3,
            designVarFactor: 0.5,
            memberScope: 'all_beams',
            includeSlabs: false
        });
    };

    TemperatureLoadGenerator.computeValues = function (rawCfg) {
        var cfg = Object.assign(TemperatureLoadGenerator.createBlankConfig(), rawCfg || {});
        var tMax = numVal(cfg.tMax, 40.8);
        var tMin = numVal(cfg.tMin, 8.2);
        var totalFac = Math.max(0, Math.min(2, numVal(cfg.totalVarFactor, 2 / 3)));
        var designFac = Math.max(0, Math.min(2, numVal(cfg.designVarFactor, 0.5)));
        var annualVar = roundN(Math.max(0, tMax - tMin), 3);
        var totalVar = roundN(annualVar * totalFac, 3);
        var designVar = roundN(totalVar * designFac, 2);
        return {
            tMax: tMax,
            tMin: tMin,
            totalVarFactor: totalFac,
            designVarFactor: designFac,
            annualVar: annualVar,
            totalVar: totalVar,
            designVar: designVar
        };
    };

    function wrapTempList(ids, tempVal) {
        if (!Array.isArray(ids) || ids.length === 0) return [];
        var toks = (typeof PropertyGenerator !== 'undefined' && PropertyGenerator.compressRanges)
            ? PropertyGenerator.compressRanges(ids)
            : ids.map(String);
        var sfx = 'TEMP ' + (tempVal >= 0 ? '+' : '') + roundN(tempVal, 2);
        if (typeof PropertyGenerator !== 'undefined' && PropertyGenerator.wrapStaadList) {
            return PropertyGenerator.wrapStaadList('', toks, sfx, 74).map(function (l) { return l.trim(); });
        }
        return [toks.join(' ') + ' ' + sfx];
    }

    TemperatureLoadGenerator.generate = function (project, model, windRes, seisCases) {
        var raw = (project && project.loadings && project.loadings.temperature && project.loadings.temperature.calc) || {};
        var cfg = Object.assign(TemperatureLoadGenerator.createBlankConfig(), raw);
        var vals = TemperatureLoadGenerator.computeValues(cfg);

        var lines = [];
        var cases = [];
        var tempCase = null;
        var targetMemberIds = [];
        var targetPlateIds = [];

        if (cfg.enabled && vals.designVar > 0) {
            var members = (model && model.members) || [];
            var nodeById = (model && model.nodeById) || {};
            var lu = (project && project.lengthUnit) || 'METER';
            var toM = (lu === 'MILLIMETER') ? 0.001 : 1.0;

            var levelsList = (project && Array.isArray(project.levels)) ? project.levels : [];
            var lvById = Object.create(null);
            levelsList.forEach(function (lv) { if (lv && lv.id) lvById[lv.id] = lv; });
            var windGnd = project && project.loadings && project.loadings.wind && project.loadings.wind.calc
                ? project.loadings.wind.calc.groundLevel : null;
            var plinthLv = levelsList.find(function (l) { return l && l.category === 'plinth' && hasNum(l.elevation); });
            var groundElevM = hasNum(windGnd) ? (Number(windGnd) * toM) : (plinthLv ? Number(plinthLv.elevation) * toM : 0.0);

            members.forEach(function (m) {
                if (!m) return;
                if (cfg.memberScope === 'all_members') {
                    targetMemberIds.push(m.id);
                    return;
                }
                if (m.kind === 'column') return;
                if (cfg.memberScope === 'above_ground_beams') {
                    var lvObj = m.levelId ? lvById[m.levelId] : null;
                    if (lvObj && (lvObj.category === 'tie_below' || lvObj.category === 'plinth')) return;
                    var na = nodeById[m.n1], nb = nodeById[m.n2];
                    var avgYM = (na && nb) ? ((na.y + nb.y) * 0.5 * toM) : 0;
                    if (avgYM <= groundElevM + 0.05 && (!lvObj || lvObj.category === '')) return;
                }
                targetMemberIds.push(m.id);
            });

            if (cfg.includeSlabs && model && Array.isArray(model.plates)) {
                targetPlateIds = model.plates.map(function (pl) { return pl.id; });
            }

            if (targetMemberIds.length > 0 || targetPlateIds.length > 0) {
                var cStart = Math.max(1, parseInt(cfg.startLoadCase, 10) || 15);
                if (windRes && Array.isArray(windRes.cases) && windRes.cases.length > 0) {
                    var maxW = windRes.cases[windRes.cases.length - 1].num;
                    if (cStart <= maxW) cStart = maxW + 1;
                }
                if (Array.isArray(seisCases) && seisCases.length > 0) {
                    var maxS = seisCases[seisCases.length - 1].num;
                    if (cStart <= maxS) cStart = maxS + 1;
                }

                tempCase = cStart++;
                lines.push('LOAD ' + tempCase + ' LOADTYPE Temperature  TITLE TEMPERATURE LOAD (TL, ' + vals.designVar + ' DEG C)');
                lines.push('TEMPERATURE LOAD');
                wrapTempList(targetMemberIds, vals.designVar).forEach(function (l) { lines.push(l); });
                wrapTempList(targetPlateIds, vals.designVar).forEach(function (l) { lines.push(l); });
                cases.push({ num: tempCase, title: 'Temperature (TL, ' + vals.designVar + ' DEG C)', deltaT: vals.designVar });
            }
        }

        return {
            cfg: cfg,
            enabled: Boolean(cfg.enabled && cases.length > 0),
            values: vals,
            tempCase: tempCase,
            tempPosCase: tempCase,
            tempNegCase: tempCase,
            cases: cases,
            memberCount: targetMemberIds.length,
            plateCount: targetPlateIds.length,
            lines: lines
        };
    };

    global.TemperatureLoadGenerator = TemperatureLoadGenerator;
})(typeof window !== 'undefined' ? window : globalThis);
