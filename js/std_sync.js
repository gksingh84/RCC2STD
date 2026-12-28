/*
 * std_sync.js — Offline Updated STAAD.Pro (.STD) Parser, Diff & Sync Engine
 * Reads a modified .STD file (after member sizing, add/delete, or new loads in STAAD.Pro),
 * matches members/plates/nodes by canonical meter coordinates (geomKey / nodeKey),
 * computes a safe reviewable diff, and applies approved updates into the RCC2STD project.
 */
(function (global) {
    'use strict';

    var StdSync = {};

    function lenToMetersFactor(unitTok) {
        var u = String(unitTok || 'METER').toUpperCase();
        if (u === 'MM' || u === 'MILLIMETER' || u === 'MMS') return 0.001;
        if (u === 'CM' || u === 'CMT' || u === 'CENTIMETER') return 0.01;
        if (u === 'FEET' || u === 'FT') return 0.3048;
        if (u === 'INCH' || u === 'IN' || u === 'INCHES') return 0.0254;
        return 1.0; // METER
    }

    function forceToKnFactor(unitTok) {
        var u = String(unitTok || 'KN').toUpperCase();
        if (u === 'MTON' || u === 'MTONS' || u === 'MT') return 9.80665;
        if (u === 'TON' || u === 'TONS') return 9.80665;
        if (u === 'N' || u === 'NEWTON' || u === 'NEWTONS') return 0.001;
        if (u === 'KGF' || u === 'KG') return 0.00980665;
        if (u === 'KIP' || u === 'KIPS') return 4.4482216;
        return 1.0; // KN
    }

    function roundN(v, d) {
        var p = Math.pow(10, d === undefined ? 4 : d);
        return Math.round(Number(v) * p) / p;
    }

    function expandIdList(str, allIds) {
        var toks = String(str || '').trim().split(/\s+/).filter(Boolean);
        var out = [];
        for (var i = 0; i < toks.length; i++) {
            var up = toks[i].toUpperCase();
            if (up === 'ALL') {
                return (allIds || []).slice();
            }
            if (up === 'MEMB' || up === 'MEMBER' || up === 'LIST' || up === 'PLATE' || up === 'JOINT') continue;
            if (toks[i + 1] && toks[i + 1].toUpperCase() === 'TO' && toks[i + 2]) {
                var a = parseInt(toks[i], 10), b = parseInt(toks[i + 2], 10);
                if (isFinite(a) && isFinite(b)) {
                    var lo = Math.min(a, b), hi = Math.max(a, b);
                    var step = 1;
                    if (toks[i + 3] && toks[i + 3].toUpperCase() === 'BY' && toks[i + 4]) {
                        step = Math.max(1, parseInt(toks[i + 4], 10) || 1);
                        i += 2;
                    }
                    for (var k = lo; k <= hi; k += step) out.push(k);
                }
                i += 2;
            } else {
                var n = parseInt(toks[i], 10);
                if (isFinite(n)) out.push(n);
            }
        }
        return out;
    }

    function coordKeyM(x, y, z) {
        return Geometry.coordKey(x, y, z, 4);
    }

    function memberKeyM(a, b) {
        var k1 = coordKeyM(a.xM, a.yM, a.zM);
        var k2 = coordKeyM(b.xM, b.yM, b.zM);
        return (k1 <= k2) ? (k1 + '->' + k2) : (k2 + '->' + k1);
    }

    function plateKeyM(pts) {
        return pts.map(function (p) { return coordKeyM(p.xM, p.yM, p.zM); }).sort().join('||');
    }

    // Parse raw .STD text into normalized SI units (meters, mm, kN, kN-m)
    StdSync.parseStd = function (stdText) {
        var rawLines = String(stdText || '').split(/\r?\n/);
        var logical = [];
        for (var i = 0; i < rawLines.length; i++) {
            var ln = rawLines[i].trim();
            while (ln.endsWith('-') && i + 1 < rawLines.length) {
                ln = ln.slice(0, -1).trim() + ' ' + rawLines[++i].trim();
            }
            if (ln) logical.push(ln);
        }

        var lenM = 1.0;
        var forceKn = 1.0;
        var section = ''; // 'JOINTS' | 'MEMBERS' | 'ELEMENTS' | 'MPROP' | 'EPROP' | 'CONST' | 'LOAD' | 'SUPPORT'
        var curLoad = null;
        var loadBlock = '';
        var lastComment = '';

        var nodes = {};
        var members = {};
        var plates = {};
        var memberProps = {};
        var plateProps = {};
        var memberBeta = {};
        var supports = {};
        var loads = [];
        var warnings = [];

        function getMemberIds() { return Object.keys(members).map(Number); }
        function getPlateIds() { return Object.keys(plates).map(Number); }

        for (var li = 0; li < logical.length; li++) {
            var line = logical[li];
            if (line.charAt(0) === '*') {
                lastComment = line.replace(/^\*+\s*/, '').trim();
                continue;
            }
            var up = line.toUpperCase();

            // Active UNIT change anywhere in the file
            var um = line.match(/^UNIT\s+(\S+)\s+(\S+)/i);
            if (um) {
                lenM = lenToMetersFactor(um[1]);
                forceKn = forceToKnFactor(um[2]);
                continue;
            }

            // Major section headers
            if (/^JOINT\s+COORDINATES/i.test(line)) { section = 'JOINTS'; curLoad = null; loadBlock = ''; continue; }
            if (/^MEMBER\s+INCIDENCES/i.test(line)) { section = 'MEMBERS'; curLoad = null; loadBlock = ''; continue; }
            if (/^ELEMENT\s+INCIDENCES/i.test(line)) { section = 'ELEMENTS'; curLoad = null; loadBlock = ''; continue; }
            if (/^MEMBER\s+PROPERTY/i.test(line)) { section = 'MPROP'; curLoad = null; loadBlock = ''; continue; }
            if (/^ELEMENT\s+PROPERTY/i.test(line)) { section = 'EPROP'; curLoad = null; loadBlock = ''; continue; }
            if (/^CONSTANTS\b/i.test(line)) { section = 'CONST'; curLoad = null; loadBlock = ''; continue; }
            if (/^SUPPORTS\b/i.test(line)) { section = 'SUPPORT'; curLoad = null; loadBlock = ''; continue; }
            if (/^DEFINE\s+MATERIAL|^START\s+GROUP|^MEMBER\s+RELEASE|^DEFINE\s+IS1893|^CUT\s+OFF|^PERFORM\s+ANALYSIS|^LOAD\s+COMB|^START\s+CONCRETE|^PARAMETER\b|^FINISH\b/i.test(line)) {
                section = ''; curLoad = null; loadBlock = ''; continue;
            }

            var lm = line.match(/^LOAD\s+(\d+)\s+(?:LOADTYPE\s+(\S+)\s+)?(?:TITLE\s+(.*))?$/i);
            if (lm) {
                section = 'LOAD';
                curLoad = { num: parseInt(lm[1], 10), type: (lm[2] || '').trim(), title: (lm[3] || '').trim() };
                loadBlock = '';
                lastComment = '';
                continue;
            }
            if (/^LOAD\s+R\d+\b/i.test(line)) { section = ''; curLoad = null; loadBlock = ''; continue; }

            if (section === 'JOINTS') {
                line.split(';').forEach(function (part) {
                    var t = part.trim().split(/\s+/);
                    if (t.length >= 4) {
                        var id = parseInt(t[0], 10);
                        var x = Number(t[1]), y = Number(t[2]), z = Number(t[3]);
                        if (isFinite(id) && isFinite(x) && isFinite(y) && isFinite(z)) {
                            nodes[id] = { id: id, xM: roundN(x * lenM, 4), yM: roundN(y * lenM, 4), zM: roundN(z * lenM, 4) };
                        }
                    }
                });
            } else if (section === 'MEMBERS') {
                line.split(';').forEach(function (part) {
                    var t = part.trim().split(/\s+/);
                    if (t.length >= 3) {
                        var id = parseInt(t[0], 10), n1 = parseInt(t[1], 10), n2 = parseInt(t[2], 10);
                        if (isFinite(id) && isFinite(n1) && isFinite(n2)) members[id] = { id: id, n1: n1, n2: n2 };
                    }
                });
            } else if (section === 'ELEMENTS') {
                line.split(';').forEach(function (part) {
                    var t = part.trim().split(/\s+/);
                    if (t.length >= 5) {
                        var id = parseInt(t[0], 10);
                        var n = [parseInt(t[1], 10), parseInt(t[2], 10), parseInt(t[3], 10), parseInt(t[4], 10)];
                        if (isFinite(id) && n.every(isFinite)) plates[id] = { id: id, nodes: n };
                    }
                });
            } else if (section === 'MPROP') {
                var pm = line.match(/^(.*?)\s+PRIS\s+(.*)$/i);
                if (pm) {
                    var ids = expandIdList(pm[1], getMemberIds());
                    var ydM = pm[2].match(/\bYD\s+([-\d.E+]+)/i);
                    var zdM = pm[2].match(/\bZD\s+([-\d.E+]+)/i);
                    if (ydM && zdM) {
                        var ydMm = roundN(Number(ydM[1]) * lenM * 1000, 1);
                        var zdMm = roundN(Number(zdM[1]) * lenM * 1000, 1);
                        ids.forEach(function (id) { memberProps[id] = { ydMm: ydMm, zdMm: zdMm }; });
                    } else if (ydM && !zdM) {
                        var dMm = roundN(Number(ydM[1]) * lenM * 1000, 1);
                        ids.forEach(function (id) { memberProps[id] = { ydMm: dMm, zdMm: dMm, shape: 'circular', diaMm: dMm }; });
                    } else {
                        warnings.push('Skipped non-rectangular PRIS section: ' + line.slice(0, 60));
                    }
                } else if (/\bTABLE\b|\bTAPERED\b|\bUPTABLE\b/i.test(up)) {
                    warnings.push('Skipped non-prismatic RCC section: ' + line.slice(0, 60));
                }
            } else if (section === 'EPROP') {
                var em = line.match(/^(.*?)\s+THICKNESS\s+([-\d.E+]+)/i);
                if (em) {
                    var eIds = expandIdList(em[1], getPlateIds());
                    var thkMm = roundN(Number(em[2]) * lenM * 1000, 1);
                    eIds.forEach(function (id) { plateProps[id] = { thicknessMm: thkMm }; });
                }
            } else if (section === 'CONST') {
                var bm = line.match(/^BETA\s+([-\d.]+)\s+MEMB\s+(.*)$/i) || line.match(/^BETA\s+([-\d.]+)\s+(.*)$/i);
                if (bm) {
                    var deg = Number(bm[1]);
                    if (isFinite(deg)) {
                        expandIdList(bm[2], getMemberIds()).forEach(function (id) { memberBeta[id] = deg; });
                    }
                }
            } else if (section === 'SUPPORT') {
                var sm = line.match(/^(.*?)\s+(FIXED|PINNED|ENFORCED)/i);
                if (sm) {
                    expandIdList(sm[1], []).forEach(function (id) { supports[id] = sm[2].toUpperCase(); });
                }
            } else if (section === 'LOAD' && curLoad) {
                if (/^JOINT\s+LOAD\b/i.test(line)) { loadBlock = 'JOINT'; continue; }
                if (/^MEMBER\s+LOAD\b/i.test(line)) { loadBlock = 'MEMBER'; continue; }
                if (/^ELEMENT\s+LOAD\b/i.test(line)) { loadBlock = 'ELEMENT'; continue; }
                if (/^FLOOR\s+LOAD\b/i.test(line)) { loadBlock = 'FLOOR'; continue; }
                if (/^ONEWAY\s+LOAD\b/i.test(line)) { loadBlock = 'ONEWAY'; continue; }
                if (/^SELFWEIGHT\b/i.test(line)) continue;

                var momKnM = forceKn * lenM;
                if (loadBlock === 'JOINT') {
                    var jIdx = line.search(/\s+(FX|FY|FZ|MX|MY|MZ)\s+/i);
                    if (jIdx > 0) {
                        var jIds = expandIdList(line.slice(0, jIdx), []);
                        var jRest = line.slice(jIdx);
                        var getC = function (k) {
                            var m = jRest.match(new RegExp('\\b' + k + '\\s+([-\\d.E+]+)', 'i'));
                            return m ? Number(m[1]) : 0;
                        };
                        var fx = getC('FX') * forceKn, fy = getC('FY') * forceKn, fz = getC('FZ') * forceKn;
                        var mx = getC('MX') * momKnM, my = getC('MY') * momKnM, mz = getC('MZ') * momKnM;
                        if (jIds.length > 0 && [fx, fy, fz, mx, my, mz].some(function (v) { return Math.abs(v) > 1e-6; })) {
                            loads.push({
                                loadNum: curLoad.num, loadType: curLoad.type, title: curLoad.title,
                                label: lastComment || 'Imported Joint Load', kind: 'JOINT',
                                nodeIds: jIds, fxKn: roundN(fx, 4), fyKn: roundN(fy, 4), fzKn: roundN(fz, 4),
                                mxKnm: roundN(mx, 4), myKnm: roundN(my, 4), mzKnm: roundN(mz, 4)
                            });
                        }
                    }
                } else if (loadBlock === 'MEMBER') {
                    var mm = line.match(/^(.*?)\s+(UNI|CON|UMOM)\s+(GX|GY|GZ|PX|PY|PZ|X|Y|Z)\s+([-\d.E+]+)(?:\s+([-\d.E+]+))?/i);
                    if (mm) {
                        var mIds = expandIdList(mm[1], getMemberIds());
                        var mKind = mm[2].toUpperCase();
                        var rawV = Number(mm[4]);
                        var valSi = (mKind === 'UNI') ? (Math.abs(rawV) * forceKn / lenM)
                            : (mKind === 'UMOM' ? (Math.abs(rawV) * forceKn) : (Math.abs(rawV) * forceKn));
                        var dM = (mKind === 'CON' && mm[5] !== undefined) ? (Number(mm[5]) * lenM) : null;
                        if (mIds.length > 0 && isFinite(valSi) && valSi > 0) {
                            loads.push({
                                loadNum: curLoad.num, loadType: curLoad.type, title: curLoad.title,
                                label: lastComment || ('Imported ' + mKind), kind: mKind,
                                memberIds: mIds, dir: mm[3].toUpperCase(),
                                sign: rawV < 0 ? -1 : 1, valueKn: roundN(valSi, 4), distM: dM !== null ? roundN(dM, 4) : null
                            });
                        }
                    }
                } else if (loadBlock === 'ELEMENT') {
                    var elM = line.match(/^(.*?)\s+PR\s+(?:(GX|GY|GZ)\s+)?([-\d.E+]+)/i);
                    if (elM) {
                        var pIds = expandIdList(elM[1], getPlateIds());
                        var prRaw = Number(elM[3]);
                        var prSi = Math.abs(prRaw) * forceKn / (lenM * lenM);
                        if (pIds.length > 0 && isFinite(prSi) && prSi > 0) {
                            loads.push({
                                loadNum: curLoad.num, loadType: curLoad.type, title: curLoad.title,
                                label: lastComment || 'Imported Plate Pressure', kind: 'PR',
                                plateIds: pIds, dir: (elM[2] || 'LOCAL').toUpperCase(),
                                sign: prRaw < 0 ? -1 : 1, valueKn: roundN(prSi, 4)
                            });
                        }
                    }
                } else if (loadBlock === 'FLOOR' || loadBlock === 'ONEWAY') {
                    var flM = line.match(/^YRANGE\s+([-\d.E+]+)\s+([-\d.E+]+)\s+(FLOAD|ONE)\s+([-\d.E+]+)\s+XRANGE\s+([-\d.E+]+)\s+([-\d.E+]+)\s+ZRANGE\s+([-\d.E+]+)\s+([-\d.E+]+)/i);
                    if (flM) {
                        var flRaw = Number(flM[4]);
                        var flSi = Math.abs(flRaw) * forceKn / (lenM * lenM);
                        if (isFinite(flSi) && flSi > 0) {
                            loads.push({
                                loadNum: curLoad.num, loadType: curLoad.type, title: curLoad.title,
                                label: lastComment || (loadBlock === 'ONEWAY' ? 'Imported One-Way Load' : 'Imported Floor Load'),
                                kind: loadBlock,
                                y1M: roundN(Number(flM[1]) * lenM, 3), y2M: roundN(Number(flM[2]) * lenM, 3),
                                x1M: roundN(Number(flM[5]) * lenM, 3), x2M: roundN(Number(flM[6]) * lenM, 3),
                                z1M: roundN(Number(flM[7]) * lenM, 3), z2M: roundN(Number(flM[8]) * lenM, 3),
                                sign: flRaw < 0 ? -1 : 1, valueKnM2: roundN(flSi, 4)
                            });
                        }
                    }
                }
            }
        }

        return { nodes: nodes, members: members, plates: plates, memberProps: memberProps, plateProps: plateProps, memberBeta: memberBeta, supports: supports, loads: loads, warnings: warnings };
    };

    function classifyLoadBucket(ld) {
        var t = String(ld.loadType || '').toUpperCase();
        var ti = String(ld.title || '').toUpperCase();
        if (t === 'DEAD' || ld.loadNum === 1 || ti.indexOf('DEAD') !== -1) return 'dead';
        if (t === 'LIVE' || ld.loadNum === 2 || ti.indexOf('LIVE') !== -1) return 'live';
        if (t === 'WIND' || ti.indexOf('WIND') !== -1) return 'wind';
        return null;
    }

    function loadSigKey(ld, nodes, members, plates) {
        var bucket = classifyLoadBucket(ld) || ('L' + ld.loadNum);
        if (ld.kind === 'JOINT') {
            var nks = ld.nodeIds.map(function (id) { return nodes[id] ? coordKeyM(nodes[id].xM, nodes[id].yM, nodes[id].zM) : ('?' + id); }).sort().join(',');
            return [bucket, ld.loadNum, 'JOINT', roundN(ld.fxKn, 2), roundN(ld.fyKn, 2), roundN(ld.fzKn, 2), roundN(ld.mxKnm, 2), roundN(ld.myKnm, 2), roundN(ld.mzKnm, 2), nks].join('|');
        }
        if (ld.kind === 'FLOOR' || ld.kind === 'ONEWAY') {
            return [bucket, ld.loadNum, ld.kind, roundN(ld.valueKnM2, 2), ld.sign, roundN((ld.y1M + ld.y2M) * 0.5, 2), roundN(ld.x1M, 2), roundN(ld.x2M, 2), roundN(ld.z1M, 2), roundN(ld.z2M, 2)].join('|');
        }
        if (ld.kind === 'PR') {
            var pks = ld.plateIds.map(function (id) {
                var p = plates[id]; if (!p) return '?' + id;
                var pts = p.nodes.map(function (nid) { return nodes[nid]; });
                return pts.every(Boolean) ? plateKeyM(pts) : ('?' + id);
            }).sort().join(',');
            return [bucket, ld.loadNum, 'PR', ld.dir, ld.sign, roundN(ld.valueKn, 2), pks].join('|');
        }
        var mks = ld.memberIds.map(function (id) {
            var m = members[id]; if (!m || !nodes[m.n1] || !nodes[m.n2]) return '?' + id;
            return memberKeyM(nodes[m.n1], nodes[m.n2]);
        }).sort().join(',');
        return [bucket, ld.loadNum, ld.kind, ld.dir, ld.sign, roundN(ld.valueKn, 2), mks].join('|');
    }

    // Build diff between current RCC2STD model/STD and parsed updated .STD
    StdSync.computeDiff = function (project, currentModel, currentStdText, parsed) {
        var toM = (project.lengthUnit === 'MILLIMETER') ? 0.001 : 1.0;
        var curMemByKey = Object.create(null);
        var curMemList = [];
        var curPlByKey = Object.create(null);

        (currentModel.members || []).forEach(function (m) {
            if (m && m.geomKey) {
                curMemByKey[m.geomKey] = m;
                var n1 = currentModel.nodeById && currentModel.nodeById[m.n1];
                var n2 = currentModel.nodeById && currentModel.nodeById[m.n2];
                if (n1 && n2) {
                    curMemList.push({
                        m: m,
                        ax: n1.x * toM, ay: n1.y * toM, az: n1.z * toM,
                        bx: n2.x * toM, by: n2.y * toM, bz: n2.z * toM
                    });
                }
            }
        });
        function findCurMemberSpatial(na, nb) {
            var tolM = 0.015;
            for (var i = 0; i < curMemList.length; i++) {
                var e = curMemList[i];
                var dDirect = Math.abs(e.ax - na.xM) <= tolM && Math.abs(e.ay - na.yM) <= tolM && Math.abs(e.az - na.zM) <= tolM &&
                              Math.abs(e.bx - nb.xM) <= tolM && Math.abs(e.by - nb.yM) <= tolM && Math.abs(e.bz - nb.zM) <= tolM;
                var dRev = Math.abs(e.ax - nb.xM) <= tolM && Math.abs(e.ay - nb.yM) <= tolM && Math.abs(e.az - nb.zM) <= tolM &&
                           Math.abs(e.bx - na.xM) <= tolM && Math.abs(e.by - na.yM) <= tolM && Math.abs(e.bz - na.zM) <= tolM;
                if (dDirect || dRev) return e.m;
            }
            return null;
        }
        (currentModel.plates || []).forEach(function (p) {
            if (p && p.geomKey) curPlByKey[p.geomKey] = p;
        });

        var seenStdMemKeys = Object.create(null);
        var seenStdPlKeys = Object.create(null);
        var sizeChanges = [];
        var idChanges = [];
        var addedMembers = [];
        var deletedMembers = [];
        var addedPlates = [];
        var deletedPlates = [];
        var warnings = (parsed.warnings || []).slice();

        // Compare members
        Object.keys(parsed.members).forEach(function (idStr) {
            var sm = parsed.members[idStr];
            var na = parsed.nodes[sm.n1], nb = parsed.nodes[sm.n2];
            if (!na || !nb) return;
            var gk = memberKeyM(na, nb);
            var isVert = Math.abs(na.xM - nb.xM) < 0.005 && Math.abs(na.zM - nb.zM) < 0.005 && Math.abs(na.yM - nb.yM) > 0.005;
            var prop = parsed.memberProps[sm.id];
            var beta = (parsed.memberBeta[sm.id] !== undefined) ? parsed.memberBeta[sm.id] : 0;

            var cur = curMemByKey[gk] || findCurMemberSpatial(na, nb);
            if (cur && cur.geomKey) gk = cur.geomKey;
            seenStdMemKeys[gk] = true;
            if (cur) {
                if (Number(sm.id) > 0 && Number(cur.id) !== Number(sm.id)) {
                    idChanges.push({ geomKey: gk, oldId: cur.id, newId: Number(sm.id), label: (cur.kind === 'column' ? 'Column' : 'Beam') + ' #' + cur.id + ' → STD#' + sm.id });
                }
                var isCol = (cur.kind === 'column');
                var oldBeta = Number(cur.beta) || 0;
                var betaChanged = (parsed.memberBeta[sm.id] !== undefined) && Math.abs(beta - oldBeta) > 0.1;
                if (prop) {
                    var new1 = isCol ? prop.ydMm : prop.zdMm; // column dimX=YD, beam width=ZD
                    var new2 = isCol ? prop.zdMm : prop.ydMm; // column dimZ=ZD, beam depth=YD
                    var old1 = isCol ? (cur.dimXMm || 0) : (cur.widthMm || 0);
                    var old2 = isCol ? (cur.dimZMm || 0) : (cur.depthMm || 0);
                    if (Math.abs(new1 - old1) >= 1 || Math.abs(new2 - old2) >= 1 || betaChanged) {
                        sizeChanges.push({
                            entity: 'Member',
                            kind: cur.kind,
                            geomKey: gk,
                            label: (isCol ? 'Column' : 'Beam') + ' #' + cur.id + (cur.gridInfo ? (' (' + cur.gridInfo + ')') : ''),
                            oldText: Math.round(old1) + '×' + Math.round(old2) + ' mm' + (betaChanged ? (' · β=' + oldBeta + '°') : ''),
                            newText: Math.round(new1) + '×' + Math.round(new2) + ' mm' + (betaChanged ? (' · β=' + beta + '°') : ''),
                            val1: Math.round(new1), val2: Math.round(new2),
                            beta: betaChanged ? beta : null,
                            sizeChanged: Math.abs(new1 - old1) >= 1 || Math.abs(new2 - old2) >= 1
                        });
                    }
                } else if (betaChanged) {
                    sizeChanges.push({
                        entity: 'Member', kind: cur.kind, geomKey: gk,
                        label: (isCol ? 'Column' : 'Beam') + ' #' + cur.id + (cur.gridInfo ? (' (' + cur.gridInfo + ')') : ''),
                        oldText: 'β=' + oldBeta + '°', newText: 'β=' + beta + '°',
                        sizeChanged: false, beta: beta
                    });
                }
            } else {
                var aKind = isVert ? 'column' : 'main_beam';
                var avgY = (na.yM + nb.yM) * 0.5;
                addedMembers.push({
                    geomKey: gk,
                    stdId: sm.id,
                    kind: aKind,
                    label: (isVert ? 'Column' : 'Beam') + ' STD#' + sm.id + ' (Y=' + avgY.toFixed(2) + 'm)',
                    dimXMm: isVert && prop ? Math.round(prop.ydMm) : (Number(project.column && project.column.dimX) || 400),
                    dimZMm: isVert && prop ? Math.round(prop.zdMm) : (Number(project.column && project.column.dimZ) || 400),
                    widthMm: !isVert && prop ? Math.round(prop.zdMm) : (Number(project.beams && project.beams.floor && project.beams.floor.mainW) || 300),
                    depthMm: !isVert && prop ? Math.round(prop.ydMm) : (Number(project.beams && project.beams.floor && project.beams.floor.mainD) || 500),
                    beta: beta,
                    hasSupport: Boolean(isVert && (parsed.supports[sm.n1] || parsed.supports[sm.n2])),
                    n1M: { x: na.xM, y: na.yM, z: na.zM },
                    n2M: { x: nb.xM, y: nb.yM, z: nb.zM }
                });
            }
        });

        // Deleted members
        Object.keys(curMemByKey).forEach(function (gk) {
            if (!seenStdMemKeys[gk]) {
                var cm = curMemByKey[gk];
                deletedMembers.push({
                    geomKey: gk,
                    id: cm.id,
                    kind: cm.kind,
                    label: cm.kind + ' #' + cm.id + (cm.gridInfo ? (' (' + cm.gridInfo + ')') : '') + ' · ' + (cm.levelName || '')
                });
            }
        });

        // Compare plates
        Object.keys(parsed.plates).forEach(function (idStr) {
            var sp = parsed.plates[idStr];
            var pts = sp.nodes.map(function (nid) { return parsed.nodes[nid]; });
            if (pts.some(function (pt) { return !pt; })) return;
            var gk = plateKeyM(pts);
            seenStdPlKeys[gk] = true;
            var prop = parsed.plateProps[sp.id];
            var cur = curPlByKey[gk];
            if (cur) {
                if (prop && Math.abs(prop.thicknessMm - (cur.thicknessMm || 0)) >= 1) {
                    sizeChanges.push({
                        entity: 'Plate', kind: 'plate', geomKey: gk,
                        label: 'Slab Plate #' + cur.id + (cur.bayId ? (' (' + cur.bayId + ')') : ''),
                        oldText: Math.round(cur.thicknessMm || 0) + ' mm',
                        newText: Math.round(prop.thicknessMm) + ' mm',
                        thicknessMm: Math.round(prop.thicknessMm),
                        sizeChanged: true
                    });
                }
            } else {
                var avgPY = (pts[0].yM + pts[1].yM + pts[2].yM + pts[3].yM) * 0.25;
                addedPlates.push({
                    geomKey: gk, stdId: sp.id,
                    label: 'Slab STD#' + sp.id + ' (Y=' + avgPY.toFixed(2) + 'm)',
                    thicknessMm: prop ? Math.round(prop.thicknessMm) : (Number(project.slabs && project.slabs.floorThickness) || 150),
                    nodesM: pts.map(function (pt) { return { x: pt.xM, y: pt.yM, z: pt.zM }; })
                });
            }
        });
        Object.keys(curPlByKey).forEach(function (gk) {
            if (!seenStdPlKeys[gk]) {
                var cp = curPlByKey[gk];
                deletedPlates.push({
                    geomKey: gk, id: cp.id,
                    label: 'Slab Plate #' + cp.id + ' (' + (cp.bayId || cp.levelName || '') + ')'
                });
            }
        });

        // Compare loads against current model's generated .STD (duplicate-free!)
        var existingSigs = Object.create(null);
        if (currentStdText) {
            var curParsed = StdSync.parseStd(currentStdText);
            curParsed.loads.forEach(function (ld) {
                existingSigs[loadSigKey(ld, curParsed.nodes, curParsed.members, curParsed.plates)] = true;
            });
        }
        var newLoads = [];
        parsed.loads.forEach(function (ld) {
            var bucket = classifyLoadBucket(ld);
            if (!bucket) {
                warnings.push('Unmapped load case LOAD ' + ld.loadNum + ' (' + (ld.title || ld.kind) + ') — skipped.');
                return;
            }
            var sig = loadSigKey(ld, parsed.nodes, parsed.members, parsed.plates);
            if (existingSigs[sig]) return;
            var nodeKeys = [];
            var geomKeys = [];
            if (ld.kind === 'JOINT') {
                ld.nodeIds.forEach(function (id) {
                    var n = parsed.nodes[id];
                    if (n) nodeKeys.push(coordKeyM(n.xM, n.yM, n.zM));
                });
            } else if (ld.kind === 'PR') {
                ld.plateIds.forEach(function (id) {
                    var p = parsed.plates[id]; if (!p) return;
                    var pts = p.nodes.map(function (nid) { return parsed.nodes[nid]; });
                    if (pts.every(Boolean)) geomKeys.push(plateKeyM(pts));
                });
            } else if (ld.kind !== 'FLOOR' && ld.kind !== 'ONEWAY') {
                ld.memberIds.forEach(function (id) {
                    var m = parsed.members[id];
                    if (m && parsed.nodes[m.n1] && parsed.nodes[m.n2]) geomKeys.push(memberKeyM(parsed.nodes[m.n1], parsed.nodes[m.n2]));
                });
            }
            newLoads.push({
                bucket: bucket,
                loadNum: ld.loadNum,
                kind: ld.kind,
                label: ld.label,
                dir: ld.dir || 'GY',
                sign: ld.sign || -1,
                valueKn: ld.valueKn,
                valueKnM2: ld.valueKnM2,
                distM: ld.distM,
                fxKn: ld.fxKn, fyKn: ld.fyKn, fzKn: ld.fzKn,
                mxKnm: ld.mxKnm, myKnm: ld.myKnm, mzKnm: ld.mzKnm,
                y1M: ld.y1M, y2M: ld.y2M, x1M: ld.x1M, x2M: ld.x2M, z1M: ld.z1M, z2M: ld.z2M,
                nodeKeys: nodeKeys,
                geomKeys: geomKeys
            });
        });

        return {
            sizeChanges: sizeChanges,
            idChanges: idChanges,
            addedMembers: addedMembers,
            deletedMembers: deletedMembers,
            addedPlates: addedPlates,
            deletedPlates: deletedPlates,
            newLoads: newLoads,
            warnings: warnings,
            stats: {
                stdNodes: Object.keys(parsed.nodes).length,
                stdMembers: Object.keys(parsed.members).length,
                stdPlates: Object.keys(parsed.plates).length
            }
        };
    };

    StdSync.applyDiff = function (project, currentModel, diff, opts) {
        var sel = opts || { sizes: true, addMem: true, delMem: true, addPl: true, delPl: true, loads: true };
        if (!project.options) project.options = {};
        if (!Array.isArray(project.options.memberSizeOverrides)) project.options.memberSizeOverrides = [];
        if (!Array.isArray(project.options.plateThicknessOverrides)) project.options.plateThicknessOverrides = [];
        if (!Array.isArray(project.options.memberBetaOverrides)) project.options.memberBetaOverrides = [];
        if (!Array.isArray(project.options.customNodeBeams)) project.options.customNodeBeams = [];
        if (!Array.isArray(project.options.excludedMemberItems)) project.options.excludedMemberItems = [];
        if (!Array.isArray(project.options.customPlates)) project.options.customPlates = [];
        if (!Array.isArray(project.options.excludedPlateItems)) project.options.excludedPlateItems = [];
        if (!Array.isArray(project.options.memberIdOverrides)) project.options.memberIdOverrides = [];

        var counts = { sizes: 0, ids: 0, addMem: 0, delMem: 0, addPl: 0, delPl: 0, loads: 0 };

        // Preserve exact STAAD member IDs for all matched members
        if ((diff.idChanges || []).length > 0 && (sel.syncIds !== false)) {
            diff.idChanges.forEach(function (ic) {
                var exId = project.options.memberIdOverrides.find(function (x) { return x && x.key === ic.geomKey; });
                if (exId) exId.id = ic.newId;
                else project.options.memberIdOverrides.push({ key: ic.geomKey, id: ic.newId });
                counts.ids++;
            });
        }

        if (sel.sizes) {
            (diff.sizeChanges || []).forEach(function (ch) {
                if (ch.entity === 'Plate') {
                    var pOv = project.options.plateThicknessOverrides.find(function (x) { return x && x.key === ch.geomKey; });
                    if (pOv) pOv.thicknessMm = ch.thicknessMm;
                    else project.options.plateThicknessOverrides.push({ key: ch.geomKey, label: ch.label, thicknessMm: ch.thicknessMm });
                } else {
                    if (ch.sizeChanged) {
                        var mOv = project.options.memberSizeOverrides.find(function (x) { return x && x.key === ch.geomKey; });
                        var obj = (ch.kind === 'column')
                            ? { key: ch.geomKey, label: ch.label, dimXMm: ch.val1, dimZMm: ch.val2 }
                            : { key: ch.geomKey, label: ch.label, widthMm: ch.val1, depthMm: ch.val2 };
                        if (mOv) Object.assign(mOv, obj);
                        else project.options.memberSizeOverrides.push(obj);
                    }
                    if (ch.beta !== null && ch.beta !== undefined) {
                        var bOv = project.options.memberBetaOverrides.find(function (x) { return x && x.key === ch.geomKey; });
                        if (bOv) bOv.beta = ch.beta;
                        else project.options.memberBetaOverrides.push({ key: ch.geomKey, label: ch.label, beta: ch.beta });
                    }
                }
                counts.sizes++;
            });
        }

        if (sel.addMem) {
            (diff.addedMembers || []).forEach(function (am) {
                var dupCustom = project.options.customNodeBeams.some(function (cb) {
                    if (!cb || !cb.n1M || !cb.n2M || !am.n1M || !am.n2M) return false;
                    var tol = 0.015;
                    var d1 = Math.abs(cb.n1M.x - am.n1M.x) <= tol && Math.abs(cb.n1M.y - am.n1M.y) <= tol && Math.abs(cb.n1M.z - am.n1M.z) <= tol &&
                             Math.abs(cb.n2M.x - am.n2M.x) <= tol && Math.abs(cb.n2M.y - am.n2M.y) <= tol && Math.abs(cb.n2M.z - am.n2M.z) <= tol;
                    var d2 = Math.abs(cb.n1M.x - am.n2M.x) <= tol && Math.abs(cb.n1M.y - am.n2M.y) <= tol && Math.abs(cb.n1M.z - am.n2M.z) <= tol &&
                             Math.abs(cb.n2M.x - am.n1M.x) <= tol && Math.abs(cb.n2M.y - am.n1M.y) <= tol && Math.abs(cb.n2M.z - am.n1M.z) <= tol;
                    return d1 || d2;
                });
                if (dupCustom) return;
                project.options.customNodeBeams.push({
                    id: InputManager.uid('stdm'),
                    preferredId: (am.stdId && isFinite(Number(am.stdId))) ? Number(am.stdId) : null,
                    label: am.label,
                    kind: am.kind,
                    levelId: 'std_sync',
                    levelName: 'Imported from .STD',
                    dimXMm: am.dimXMm,
                    dimZMm: am.dimZMm,
                    widthMm: am.widthMm,
                    depthMm: am.depthMm,
                    beta: am.beta,
                    hasSupport: am.hasSupport,
                    n1M: am.n1M,
                    n2M: am.n2M
                });
                counts.addMem++;
            });
        }

        if (sel.delMem) {
            (diff.deletedMembers || []).forEach(function (dm) {
                if (!project.options.excludedMemberItems.some(function (ex) { return ex && ex.key === dm.geomKey; })) {
                    project.options.excludedMemberItems.push({ key: dm.geomKey, label: dm.label + ' (deleted in .STD)' });
                }
                counts.delMem++;
            });
        }

        if (sel.addPl) {
            (diff.addedPlates || []).forEach(function (ap) {
                project.options.customPlates.push({
                    id: InputManager.uid('stdp'),
                    label: ap.label,
                    thicknessMm: ap.thicknessMm,
                    meshMode: 'panel',
                    meshSizeM: null,
                    nodesM: ap.nodesM
                });
                counts.addPl++;
            });
        }

        if (sel.delPl) {
            (diff.deletedPlates || []).forEach(function (dp) {
                if (!project.options.excludedPlateItems.some(function (ex) { return ex && ex.key === dp.geomKey; })) {
                    project.options.excludedPlateItems.push({ key: dp.geomKey, label: dp.label + ' (deleted in .STD)' });
                }
                counts.delPl++;
            });
        }

        if (sel.loads && (diff.newLoads || []).length > 0) {
            if (!project.loadings && typeof LoadingGenerator !== 'undefined') {
                project.loadings = LoadingGenerator.createDefaultLoadings();
            }
            var toU = (project.lengthUnit === 'MILLIMETER') ? 1000.0 : 1.0;
            diff.newLoads.forEach(function (ld) {
                var bk = ld.bucket;
                if (!project.loadings[bk]) project.loadings[bk] = { enabled: true, items: [] };
                if (!Array.isArray(project.loadings[bk].items)) project.loadings[bk].items = [];
                if (ld.kind === 'JOINT' && ld.nodeKeys.length > 0) {
                    project.loadings[bk].items.push({
                        id: InputManager.uid('stdj'), targetType: 'node', loadCase: bk,
                        windCaseNum: bk === 'wind' ? ld.loadNum : null, kind: 'JOINT',
                        fxKn: ld.fxKn, fyKn: ld.fyKn, fzKn: ld.fzKn,
                        mxKnm: ld.mxKnm, myKnm: ld.myKnm, mzKnm: ld.mzKnm,
                        valueKn: Math.max(Math.abs(ld.fxKn), Math.abs(ld.fyKn), Math.abs(ld.fzKn), Math.abs(ld.mxKnm), Math.abs(ld.myKnm), Math.abs(ld.mzKnm)),
                        label: ld.label, nodeKeys: ld.nodeKeys
                    });
                    counts.loads++;
                } else if (ld.kind === 'PR' && ld.geomKeys.length > 0) {
                    project.loadings[bk].items.push({
                        id: InputManager.uid('stde'), targetType: 'plate', loadCase: bk,
                        windCaseNum: bk === 'wind' ? ld.loadNum : null, kind: 'PR',
                        direction: ld.dir, sign: ld.sign, valueKn: ld.valueKn,
                        label: ld.label, geomKeys: ld.geomKeys
                    });
                    counts.loads++;
                } else if ((ld.kind === 'FLOOR' || ld.kind === 'ONEWAY') && (bk === 'dead' || bk === 'live')) {
                    if (!project.loadings[bk].calc) project.loadings[bk].calc = {};
                    if (!Array.isArray(project.loadings[bk].calc.zones)) project.loadings[bk].calc.zones = [];
                    var avgY = (ld.y1M + ld.y2M) * 0.5;
                    var lvMatch = (project.levels || []).find(function (l) {
                        return l && l.enabled && l.elevation !== null && Math.abs(Number(l.elevation) - avgY * toU) < (0.15 * toU);
                    });
                    if (lvMatch) {
                        project.loadings[bk].calc.zones.push({
                            id: InputManager.uid('stdz'), areaType: 'custom', label: ld.label,
                            levelId: lvMatch.id, x1: ld.x1M, x2: ld.x2M, z1: ld.z1M, z2: ld.z2M, loadKnM2: ld.valueKnM2
                        });
                        counts.loads++;
                    }
                } else if (ld.geomKeys.length > 0) {
                    project.loadings[bk].items.push({
                        id: InputManager.uid('stdl'), targetType: 'member', loadCase: bk,
                        windCaseNum: bk === 'wind' ? ld.loadNum : null, kind: ld.kind,
                        direction: ld.dir, sign: ld.sign, valueKn: ld.valueKn, distM: ld.distM,
                        label: ld.label, geomKeys: ld.geomKeys
                    });
                    counts.loads++;
                }
            });
        }

        return counts;
    };

    global.StdSync = StdSync;
})(typeof window !== 'undefined' ? window : globalThis);
