/*
 * property_generator.js — STAAD.Pro Member Property, Beta Angle & Plate Thickness Grouping
 * Vertical columns (bottom -> top, BETA=0): YD = dimX (along Global X), ZD = dimZ (along Global Z).
 * Horizontal beams (X or Z): YD = depth (vertical), ZD = width (horizontal).
 */
(function (global) {
    'use strict';

    var PropertyGenerator = {};

    // Compress integer ID array into STAAD "TO" ranges: [1,2,3,5,7,8] -> ["1 TO 3", "5", "7 TO 8"]
    PropertyGenerator.compressRanges = function (ids) {
        if (!ids || ids.length === 0) return [];
        var sorted = ids.slice().sort(function (a, b) { return a - b; });
        var uniq = [];
        for (var i = 0; i < sorted.length; i++) {
            if (i === 0 || sorted[i] !== sorted[i - 1]) uniq.push(sorted[i]);
        }
        var tokens = [];
        var start = uniq[0];
        var prev = uniq[0];
        for (var j = 1; j <= uniq.length; j++) {
            if (j < uniq.length && uniq[j] === prev + 1) {
                prev = uniq[j];
            } else {
                if (prev - start >= 2) {
                    tokens.push(start + ' TO ' + prev);
                } else if (prev > start) {
                    tokens.push(String(start));
                    tokens.push(String(prev));
                } else {
                    tokens.push(String(start));
                }
                if (j < uniq.length) {
                    start = uniq[j];
                    prev = uniq[j];
                }
            }
        }
        return tokens;
    };

    // Wrap STAAD command line safely at <= 72 chars using trailing hyphen "-" continuation
    PropertyGenerator.wrapStaadList = function (prefix, tokens, suffix, maxLen) {
        if (!maxLen) maxLen = 72;
        var lines = [];
        var cur = prefix ? (prefix + ' ') : '';
        for (var i = 0; i < tokens.length; i++) {
            var tok = tokens[i];
            var needed = cur.length + tok.length + (i === tokens.length - 1 && suffix ? suffix.length + 1 : 2);
            if (needed > maxLen && cur.trim().length > 0 && cur !== (prefix + ' ')) {
                lines.push(cur.replace(/\s+$/, '') + ' -');
                cur = '  ' + tok + ' ';
            } else {
                cur += tok + ' ';
            }
        }
        if (suffix) {
            if (cur.length + suffix.length > maxLen + 8 && cur.trim().length > 0) {
                lines.push(cur.replace(/\s+$/, '') + ' -');
                lines.push('  ' + suffix);
            } else {
                lines.push(cur.replace(/\s+$/, '') + ' ' + suffix);
            }
        } else {
            lines.push(cur.replace(/\s+$/, ''));
        }
        return lines;
    };

    PropertyGenerator.build = function (project, members, plates) {
        var unit = project.lengthUnit || 'METER';
        var memberGroupsMap = Object.create(null);
        var memberGroups = [];
        var unassignedMembers = [];

        var betaGroupsMap = Object.create(null);
        var betaGroups = [];

        for (var i = 0; i < members.length; i++) {
            var m = members[i];
            var isCirc = (m.kind === 'column' && m.shape === 'circular');
            var diaMm = isCirc ? Number(m.diaMm || m.dimXMm || 0) : 0;
            var ydMm = isCirc ? diaMm : ((m.kind === 'column') ? Number(m.dimXMm) : Number(m.depthMm));
            var zdMm = isCirc ? diaMm : ((m.kind === 'column') ? Number(m.dimZMm) : Number(m.widthMm));
            if (isCirc ? !(diaMm > 0) : (!(ydMm > 0) || !(zdMm > 0))) {
                unassignedMembers.push(m.id);
                continue;
            }
            var yd = Geometry.mmToModelUnit(ydMm, unit);
            var zd = isCirc ? 0 : Geometry.mmToModelUnit(zdMm, unit);
            var gKey = isCirc ? (m.kind + '|circle|' + diaMm) : (m.kind + '|' + ydMm + '|' + zdMm);
            if (!memberGroupsMap[gKey]) {
                memberGroupsMap[gKey] = {
                    key: gKey,
                    kind: m.kind,
                    isCircular: isCirc,
                    diaMm: diaMm,
                    ydMm: ydMm,
                    zdMm: zdMm,
                    yd: yd,
                    zd: zd,
                    memberIds: []
                };
                memberGroups.push(memberGroupsMap[gKey]);
            }
            memberGroupsMap[gKey].memberIds.push(m.id);

            // Non-zero BETA angle group
            var beta = Number(m.beta) || 0;
            if (Math.abs(beta) > 1e-6) {
                var bKey = String(Geometry.round(beta, 2));
                if (!betaGroupsMap[bKey]) {
                    betaGroupsMap[bKey] = { beta: Geometry.round(beta, 2), memberIds: [] };
                    betaGroups.push(betaGroupsMap[bKey]);
                }
                betaGroupsMap[bKey].memberIds.push(m.id);
            }
        }

        // Plate thickness groups
        var plateGroupsMap = Object.create(null);
        var plateGroups = [];
        var unassignedPlates = [];
        for (var p = 0; p < plates.length; p++) {
            var pl = plates[p];
            var tMm = Number(pl.thicknessMm);
            if (!(tMm > 0)) {
                unassignedPlates.push(pl.id);
                continue;
            }
            var pk = String(tMm);
            if (!plateGroupsMap[pk]) {
                plateGroupsMap[pk] = {
                    thicknessMm: tMm,
                    thicknessModel: Geometry.mmToModelUnit(tMm, unit),
                    plateIds: []
                };
                plateGroups.push(plateGroupsMap[pk]);
            }
            plateGroupsMap[pk].plateIds.push(pl.id);
        }

        return {
            memberGroups: memberGroups,
            betaGroups: betaGroups,
            plateGroups: plateGroups,
            unassignedMembers: unassignedMembers,
            unassignedPlates: unassignedPlates
        };
    };

    global.PropertyGenerator = PropertyGenerator;
})(typeof window !== 'undefined' ? window : globalThis);
