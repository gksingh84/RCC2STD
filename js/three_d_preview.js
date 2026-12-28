/*
 * three_d_preview.js — Interactive Three.js 3D Structural Model Preview
 * Uses bundled libraries/three.min.js (zero CDN/ES-module dependency).
 * Renders the exact nodes, members, plates, supports, grid lines, and levels
 * from the STAAD analytical model generator.
 */
(function (global) {
    'use strict';

    var ThreePreview = {
        initialized: false,
        container: null,
        labelLayer: null,
        scene: null,
        camera: null,
        renderer: null,
        groups: {},
        pickables: [],
        labelsData: { nodes: [], members: [], plates: [], grids: [], axes: [] },
        state: {
            mode: 'extruded', // 'extruded' | 'wireframe'
            interactionMode: 'inspect', // 'inspect' | 'multi' | 'delete'
            visibility: {
                columns: true,
                main_beams: true,
                sec_beams: true,
                add_beams: true,
                slabs: true,
                supports: true,
                grid: true,
                levels: true,
                axes: true,
                wind: false,
                nodeLabels: false,
                memberLabels: false,
                colLabels: false,
                beamLabels: false,
                plateLabels: false,
                gridLabels: true,
                floorLabels: true
            },
            windDirection: 'off', // 'off' | '+X' | '-X' | '+Z' | '-Z'
            lastWindDirection: '+X'
        },
        _userHidWind: false,
        // Orbit camera state
        orbit: {
            target: { x: 15, y: 3, z: 7.5 },
            radius: 46,
            theta: Math.PI * 0.24,
            phi: Math.PI * 0.34
        },
        bounds: null,
        clip: {
            enabled: false,
            showBox: true,
            xMin: 0, xMax: 1,
            yMin: 0, yMax: 1,
            zMin: 0, zMax: 1,
            baseMinX: 0, baseMaxX: 1,
            baseMinY: 0, baseMaxY: 1,
            baseMinZ: 0, baseMaxZ: 1,
            _planes: null,
            _activeOnMats: false
        },
        onClipBoundsChange: null,
        pointer: { down: false, btn: 0, startX: 0, startY: 0, lastX: 0, lastY: 0, moved: false },
        onSelectCallback: null,
        onDoubleClickCallback: null,
        onContextMenuCallback: null,
        onMultiSelectCallback: null,
        onDeleteCallback: null,
        selectedHighlight: null,
        selectedKeys: {}, // geomKey -> true (preserved across model regenerations!)
        selectedMap: {},  // geomKey -> entity snapshot
        selectedNodeIds: {},
        selectedNodeMap: {},
        hoverHighlight: null,
        lastModel: null,
        animPending: false
    };

    var COLORS = {
        column: 0x3b82f6,
        main_beam: 0xf59e0b,
        secondary_beam: 0x10b981,
        additional_beam: 0xa855f7,
        slab: 0x38bdf8,
        support_fixed: 0xef4444,
        support_pinned: 0xfb7185,
        support_custom: 0xf97316,
        grid: 0x94a3b8,
        level: 0x64748b,
        highlight: 0x027502
    };

    function disposeGroup(group) {
        if (!group) return;
        while (group.children.length > 0) {
            var child = group.children[0];
            group.remove(child);
            if (child.geometry && child.geometry.dispose) child.geometry.dispose();
            if (child.material) {
                if (Array.isArray(child.material)) {
                    child.material.forEach(function (m) { if (m && m.dispose) m.dispose(); });
                } else if (child.material.dispose) {
                    child.material.dispose();
                }
            }
        }
    }

    ThreePreview.init = function (containerEl, labelLayerEl, onSelect, onDelete, onMultiSelect, onDeletePlate, onPickNodes, onMeasure, onPickBeamNodes) {
        if (ThreePreview.initialized) return true;
        if (typeof global.THREE === 'undefined') {
            containerEl.innerHTML = '<div style="color:#fca5a5;padding:20px;">Three.js failed to load from libraries/three.min.js.</div>';
            return false;
        }
        ThreePreview.container = containerEl;
        ThreePreview.labelLayer = labelLayerEl;
        ThreePreview.onSelectCallback = onSelect || null;
        ThreePreview.onDeleteCallback = onDelete || null;
        ThreePreview.onMultiSelectCallback = onMultiSelect || null;
        ThreePreview.onDeletePlateCallback = onDeletePlate || null;
        ThreePreview.onPickNodesCallback = onPickNodes || null;
        ThreePreview.onMeasureCallback = onMeasure || null;
        ThreePreview.onPickBeamNodesCallback = onPickBeamNodes || null;
        ThreePreview.pickedNodes = [];
        ThreePreview.pickedNodeIds = {};
        ThreePreview.measureNodes = [];
        ThreePreview.measureNodeIds = {};
        ThreePreview.beamNodes = [];
        ThreePreview.beamNodeIds = {};

        var width = Math.max(300, containerEl.clientWidth || 800);
        var height = Math.max(300, containerEl.clientHeight || 500);

        var scene = new THREE.Scene();
        scene.background = new THREE.Color(0xf1f5f9);
        ThreePreview.scene = scene;

        var camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 10000);
        ThreePreview.camera = camera;

        try {
            var renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'default', preserveDrawingBuffer: true });
            renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
            renderer.setSize(width, height);
            renderer.localClippingEnabled = true;
            containerEl.insertBefore(renderer.domElement, labelLayerEl);
            ThreePreview.renderer = renderer;
        } catch (err) {
            containerEl.innerHTML = '<div style="color:#fde68a;padding:24px;font-size:13px;">' +
                '<strong>WebGL Unavailable:</strong> Could not initialize 3D hardware context (' + err.message + '). ' +
                'All STAAD model generation, validation, and .STD export features continue to work normally.</div>';
            return false;
        }

        // Lighting
        var amb = new THREE.AmbientLight(0xffffff, 0.78);
        scene.add(amb);
        var dir1 = new THREE.DirectionalLight(0xffffff, 0.68);
        dir1.position.set(50, 80, 60);
        scene.add(dir1);
        var dir2 = new THREE.DirectionalLight(0x93c5fd, 0.28);
        dir2.position.set(-40, 30, -50);
        scene.add(dir2);

        // Groups
        ['grid', 'levels', 'slabs', 'columns', 'main_beams', 'sec_beams', 'add_beams', 'supports', 'nodes', 'axes', 'measure', 'beam_pick', 'wind', 'clip_box'].forEach(function (k) {
            var g = new THREE.Group();
            ThreePreview.groups[k] = g;
            scene.add(g);
        });

        // Subtle coordinate triad at origin
        var axesHelper = new THREE.AxesHelper(3);
        ThreePreview.groups.axes.add(axesHelper);

        bindInteractionEvents(ThreePreview.renderer.domElement);
        window.addEventListener('resize', ThreePreview.resize);

        ThreePreview.initialized = true;
        updateCamera();
        return true;
    };

    function bindInteractionEvents(dom) {
        dom.addEventListener('contextmenu', function (e) { e.preventDefault(); });

        // Create rubber-band selection overlay (Window: blue solid L->R, Crossing: green dashed R->L)
        var boxEl = document.createElement('div');
        boxEl.style.cssText = 'position:absolute;pointer-events:none;z-index:25;display:none;box-sizing:border-box;border-radius:2px;';
        var boxTag = document.createElement('span');
        boxTag.style.cssText = 'position:absolute;right:4px;bottom:2px;font-size:10px;font-weight:700;padding:0 4px;border-radius:2px;font-family:sans-serif;letter-spacing:0.2px;';
        boxEl.appendChild(boxTag);
        if (ThreePreview.container) {
            if (getComputedStyle(ThreePreview.container).position === 'static') {
                ThreePreview.container.style.position = 'relative';
            }
            ThreePreview.container.appendChild(boxEl);
        }

        var marquee = { active: false, startX: 0, startY: 0, curX: 0, curY: 0 };

        function hideMarquee() {
            marquee.active = false;
            boxEl.style.display = 'none';
        }

        function updateMarqueeVisual() {
            var rect = dom.getBoundingClientRect();
            var x1 = Math.max(0, Math.min(rect.width, marquee.startX));
            var y1 = Math.max(0, Math.min(rect.height, marquee.startY));
            var x2 = Math.max(0, Math.min(rect.width, marquee.curX));
            var y2 = Math.max(0, Math.min(rect.height, marquee.curY));
            var left = Math.min(x1, x2), top = Math.min(y1, y2);
            var w = Math.abs(x2 - x1), h = Math.abs(y2 - y1);
            var isCrossing = (x2 < x1);
            boxEl.style.left = left + 'px';
            boxEl.style.top = top + 'px';
            boxEl.style.width = w + 'px';
            boxEl.style.height = h + 'px';
            boxEl.style.display = (w > 2 || h > 2) ? 'block' : 'none';
            if (isCrossing) {
                boxEl.style.border = '1.5px dashed #027502';
                boxEl.style.background = 'rgba(2, 117, 2, 0.14)';
                boxTag.textContent = 'Crossing';
                boxTag.style.background = 'rgba(2, 117, 2, 0.85)';
                boxTag.style.color = '#fff';
            } else {
                boxEl.style.border = '1.5px solid #2563eb';
                boxEl.style.background = 'rgba(37, 99, 235, 0.13)';
                boxTag.textContent = 'Window';
                boxTag.style.background = 'rgba(37, 99, 235, 0.85)';
                boxTag.style.color = '#fff';
            }
        }

        function shouldBoxSelect(e) {
            if (e.button !== 0 || e.altKey || e.shiftKey) return false;
            var mode = ThreePreview.state.interactionMode;
            if (mode === 'multi' || mode === 'select_node') return true;
            if ((e.ctrlKey || e.metaKey) && mode === 'inspect') return true;
            return false;
        }

        dom.addEventListener('pointerdown', function (e) {
            ThreePreview.pointer.down = true;
            ThreePreview.pointer.btn = e.button;
            ThreePreview.pointer.shift = e.shiftKey;
            ThreePreview.pointer.startX = e.clientX;
            ThreePreview.pointer.startY = e.clientY;
            ThreePreview.pointer.lastX = e.clientX;
            ThreePreview.pointer.lastY = e.clientY;
            ThreePreview.pointer.moved = false;
            if (shouldBoxSelect(e)) {
                var rect = dom.getBoundingClientRect();
                marquee.active = true;
                marquee.startX = e.clientX - rect.left;
                marquee.startY = e.clientY - rect.top;
                marquee.curX = marquee.startX;
                marquee.curY = marquee.startY;
            } else {
                hideMarquee();
            }
            try { dom.setPointerCapture(e.pointerId); } catch (err) {}
        });

        dom.addEventListener('pointermove', function (e) {
            if (!ThreePreview.pointer.down) {
                updateHoverHighlight(e);
                return;
            }
            var dx = e.clientX - ThreePreview.pointer.lastX;
            var dy = e.clientY - ThreePreview.pointer.lastY;
            if (Math.abs(dx) + Math.abs(dy) > 3) ThreePreview.pointer.moved = true;
            ThreePreview.pointer.lastX = e.clientX;
            ThreePreview.pointer.lastY = e.clientY;

            if (marquee.active) {
                var rect = dom.getBoundingClientRect();
                marquee.curX = e.clientX - rect.left;
                marquee.curY = e.clientY - rect.top;
                if (Math.abs(marquee.curX - marquee.startX) > 4 || Math.abs(marquee.curY - marquee.startY) > 4) {
                    ThreePreview.pointer.moved = true;
                    updateMarqueeVisual();
                }
                return;
            }

            var isPan = (ThreePreview.pointer.btn === 2 || ThreePreview.pointer.btn === 1 || e.shiftKey || ThreePreview.pointer.shift);
            if (isPan) {
                panCamera(dx, dy);
            } else {
                ThreePreview.orbit.theta -= dx * 0.0075;
                ThreePreview.orbit.phi = Math.max(0.05, Math.min(Math.PI - 0.05, ThreePreview.orbit.phi - dy * 0.0075));
                updateCamera();
            }
        });

        dom.addEventListener('pointerup', function (e) {
            var wasMarquee = marquee.active && ThreePreview.pointer.moved &&
                             (Math.abs(marquee.curX - marquee.startX) > 5 || Math.abs(marquee.curY - marquee.startY) > 5);
            var sx = marquee.startX, sy = marquee.startY, ex = marquee.curX, ey = marquee.curY;
            hideMarquee();
            var wasClick = ThreePreview.pointer.down && !ThreePreview.pointer.moved && ThreePreview.pointer.btn === 0;
            var rightDragDist = Math.hypot(e.clientX - ThreePreview.pointer.startX, e.clientY - ThreePreview.pointer.startY);
            var wasRightClick = ThreePreview.pointer.down && !ThreePreview.pointer.moved && ThreePreview.pointer.btn === 2 && rightDragDist <= 5;
            ThreePreview.pointer.down = false;
            if (wasMarquee) {
                applyMarqueeSelection(sx, sy, ex, ey);
            } else if (wasClick) {
                pickEntity(e);
            } else if (wasRightClick && ThreePreview.onContextMenuCallback) {
                var rcHit = raycastPick(e, 'MemberOrPlate') || raycastPick(e, 'Node');
                if (rcHit && rcHit.object && rcHit.object.userData && rcHit.object.userData.entity) {
                    var rcEnt = rcHit.object.userData.entity;
                    if (isEntitySelected(rcEnt)) {
                        ThreePreview.onContextMenuCallback(rcEnt, e);
                    }
                }
            }
        });

        dom.addEventListener('pointercancel', function () {
            hideMarquee();
            ThreePreview.pointer.down = false;
        });

        dom.addEventListener('dblclick', function (e) {
            if (!ThreePreview.onDoubleClickCallback) return;
            var dHit = raycastPick(e, 'Member');
            if (dHit && dHit.object && dHit.object.userData && dHit.object.userData.entity) {
                ThreePreview.onDoubleClickCallback(dHit.object.userData.entity, e);
            }
        });

        dom.addEventListener('wheel', function (e) {
            e.preventDefault();
            var factor = e.deltaY > 0 ? 1.12 : 0.89;
            ThreePreview.orbit.radius = Math.max(1.5, Math.min(5000, ThreePreview.orbit.radius * factor));
            updateCamera();
        }, { passive: false });
    }

    function panCamera(dx, dy) {
        var cam = ThreePreview.camera;
        var scale = ThreePreview.orbit.radius * 0.0014;
        var right = new THREE.Vector3();
        var up = new THREE.Vector3();
        cam.matrix.extractBasis(right, up, new THREE.Vector3());
        right.multiplyScalar(-dx * scale);
        up.multiplyScalar(dy * scale);
        ThreePreview.orbit.target.x += right.x + up.x;
        ThreePreview.orbit.target.y += right.y + up.y;
        ThreePreview.orbit.target.z += right.z + up.z;
        updateCamera();
    }

    function updateCamera() {
        if (!ThreePreview.camera || !ThreePreview.renderer) return;
        var o = ThreePreview.orbit;
        var sinPhi = Math.sin(o.phi);
        var cx = o.target.x + o.radius * sinPhi * Math.sin(o.theta);
        var cy = o.target.y + o.radius * Math.cos(o.phi);
        var cz = o.target.z + o.radius * sinPhi * Math.cos(o.theta);
        ThreePreview.camera.position.set(cx, cy, cz);
        ThreePreview.camera.lookAt(o.target.x, o.target.y, o.target.z);
        ThreePreview.camera.updateMatrixWorld();
        ThreePreview.render();
    }

    function updateAxisGizmo() {
        var gizmo = document.getElementById('three-axis-gizmo');
        if (!gizmo || !ThreePreview.camera) return;
        var vis = ThreePreview.state.visibility;
        gizmo.style.display = vis.axes === false ? 'none' : 'block';
        if (vis.axes === false) return;

        var cam = ThreePreview.camera;
        var right = new THREE.Vector3();
        var up = new THREE.Vector3();
        var fwd = new THREE.Vector3();
        cam.matrix.extractBasis(right, up, fwd);

        var axes = [
            { name: 'X', vec: new THREE.Vector3(1, 0, 0), color: '#ef4444' },
            { name: 'Y', vec: new THREE.Vector3(0, 1, 0), color: '#22c55e' },
            { name: 'Z', vec: new THREE.Vector3(0, 0, 1), color: '#3b82f6' }
        ].map(function (a) {
            return {
                name: a.name,
                color: a.color,
                sx: a.vec.dot(right),
                sy: -a.vec.dot(up),
                depth: a.vec.dot(fwd)
            };
        });
        // Draw back-to-front so nearer axis overlaps farther axis cleanly
        axes.sort(function (a, b) { return a.depth - b.depth; });

        var cx = 42, cy = 42, len = 25;
        var svg = ['<svg width="84" height="84" viewBox="0 0 84 84" style="display:block;font-family:monospace;">'];
        axes.forEach(function (a) {
            var x2 = cx + a.sx * len;
            var y2 = cy + a.sy * len;
            var lx = cx + a.sx * (len + 10);
            var ly = cy + a.sy * (len + 10);
            svg.push('<line x1="' + cx + '" y1="' + cy + '" x2="' + x2.toFixed(1) + '" y2="' + y2.toFixed(1) + '" stroke="' + a.color + '" stroke-width="2.6" stroke-linecap="round"/>');
            svg.push('<circle cx="' + x2.toFixed(1) + '" cy="' + y2.toFixed(1) + '" r="2.4" fill="' + a.color + '"/>');
            svg.push('<text x="' + lx.toFixed(1) + '" y="' + (ly + 3.5).toFixed(1) + '" text-anchor="middle" font-size="11" font-weight="bold" fill="' + a.color + '">' + a.name + '</text>');
        });
        svg.push('<circle cx="' + cx + '" cy="' + cy + '" r="2.8" fill="#334155"/>');
        svg.push('</svg>');
        gizmo.innerHTML = svg.join('');
    }

    ThreePreview.render = function () {
        if (!ThreePreview.renderer || !ThreePreview.scene || !ThreePreview.camera) return;
        ThreePreview.renderer.render(ThreePreview.scene, ThreePreview.camera);
        updateHudLabels();
        updateAxisGizmo();
    };

    ThreePreview.resize = function () {
        if (!ThreePreview.initialized || !ThreePreview.container || !ThreePreview.renderer) return;
        var w = Math.max(200, ThreePreview.container.clientWidth);
        var h = Math.max(200, ThreePreview.container.clientHeight);
        ThreePreview.camera.aspect = w / h;
        ThreePreview.camera.updateProjectionMatrix();
        ThreePreview.renderer.setSize(w, h);
        ThreePreview.render();
    };

    function getBaseColorForObject(obj) {
        var ent = obj && obj.userData && obj.userData.entity;
        if (ent && ent.type === 'Node' && ThreePreview.selectedNodeIds && ThreePreview.selectedNodeIds[ent.id]) {
            return COLORS.highlight;
        }
        if (ent && ent.type === 'Node' && ThreePreview.beamNodeIds && ThreePreview.beamNodeIds[ent.id]) {
            return 0xf59e0b;
        }
        if (ent && ent.type === 'Node' && ThreePreview.measureNodeIds && ThreePreview.measureNodeIds[ent.id]) {
            return 0x2dd4bf;
        }
        if (ent && ent.type === 'Node' && ThreePreview.pickedNodeIds && ThreePreview.pickedNodeIds[ent.id]) {
            return COLORS.highlight;
        }
        if (ent && ent.type === 'Node' && ThreePreview.state.interactionMode === 'select_node') {
            return 0x334155;
        }
        if (ent && ent.geomKey && ThreePreview.selectedKeys[ent.geomKey]) {
            return COLORS.highlight;
        }
        return (obj && obj.userData && obj.userData.origColor !== undefined)
            ? obj.userData.origColor
            : (obj && obj.material && obj.material.color ? obj.material.color.getHex() : 0xffffff);
    }

    function clearHoverHighlight() {
        if (ThreePreview.hoverHighlight && ThreePreview.hoverHighlight.obj) {
            var h = ThreePreview.hoverHighlight;
            var ent = h.obj.userData && h.obj.userData.entity;
            if (h.obj.material && h.obj.material.color) {
                h.obj.material.color.setHex(getBaseColorForObject(h.obj));
            }
            if (h.obj.material && ent && ent.type === 'Plate') {
                var isSelPlate = Boolean((ThreePreview.selectedHighlight && ThreePreview.selectedHighlight.obj === h.obj) ||
                    (ent.geomKey && ThreePreview.selectedKeys[ent.geomKey]));
                h.obj.material.opacity = isSelPlate ? 0.68 : 0.34;
            } else if (h.obj.material && h.origOpacity !== undefined) {
                h.obj.material.opacity = h.origOpacity;
            }
            ThreePreview.hoverHighlight = null;
            ThreePreview.render();
        }
    }

    function findNearestScreenNode(event, maxPx) {
        if (!ThreePreview.renderer || !ThreePreview.camera || !ThreePreview.pickables) return null;
        var rect = ThreePreview.renderer.domElement.getBoundingClientRect();
        var mx = event.clientX - rect.left;
        var my = event.clientY - rect.top;
        var best = null, bestD = (maxPx || 14);
        var v = new THREE.Vector3();
        for (var i = 0; i < ThreePreview.pickables.length; i++) {
            var obj = ThreePreview.pickables[i];
            if (!obj.visible || !obj.parent || !obj.parent.visible) continue;
            var ent = obj.userData && obj.userData.entity;
            if (!ent || ent.type !== 'Node') continue;
            v.copy(obj.position);
            if (!isPointInClip(v, 0.05)) continue;
            v.project(ThreePreview.camera);
            if (v.z < -1 || v.z > 1) continue;
            var sx = (v.x * 0.5 + 0.5) * rect.width;
            var sy = (-v.y * 0.5 + 0.5) * rect.height;
            var d = Math.hypot(sx - mx, sy - my);
            if (d <= bestD) {
                bestD = d;
                best = { object: obj, point: obj.position.clone(), distance: d };
            }
        }
        return best;
    }

    function raycastPick(event, filterType) {
        if (!ThreePreview.renderer || !ThreePreview.camera || ThreePreview.pickables.length === 0) return null;
        var rect = ThreePreview.renderer.domElement.getBoundingClientRect();
        var mouse = new THREE.Vector2(
            ((event.clientX - rect.left) / rect.width) * 2 - 1,
            -((event.clientY - rect.top) / rect.height) * 2 + 1
        );
        var raycaster = new THREE.Raycaster();
        raycaster.params.Line = { threshold: 0.45 };
        raycaster.setFromCamera(mouse, ThreePreview.camera);
        var hits = raycaster.intersectObjects(ThreePreview.pickables, false);
        var found = hits.find(function (h) {
            if (!h.object.visible || !h.object.parent.visible) return false;
            var ent = h.object.userData && h.object.userData.entity;
            if (!ent) return false;
            if (!isPointInClip(h.point, 0.05)) return false;
            if (filterType === 'Beam') return ent.type === 'Member' && ent.kind !== 'column';
            if (filterType === true || filterType === 'Member') return ent.type === 'Member';
            if (filterType === 'MemberOrPlate') return ent.type === 'Member' || ent.type === 'Plate';
            if (filterType === 'Plate') return ent.type === 'Plate';
            if (filterType === 'Node') return ent.type === 'Node';
            return true;
        }) || null;
        // Screen-space tolerance fallback for compact node spheres (keeps dots visually small yet effortless to click)
        if (!found && filterType === 'Node') {
            found = findNearestScreenNode(event, 15);
        }
        return found;
    }

    // Compute orthogonal snap point on a target beam from Node 1 (in XZ plane, clamped to segment)
    function computeOrthoBeamSnap(node1Ent, beamEnt) {
        if (!node1Ent || !beamEnt || beamEnt.type !== 'Member' || beamEnt.kind === 'column') return null;
        if (!ThreePreview.lastModel || !ThreePreview.lastModel.result || !ThreePreview.lastModel.project) return null;
        var model = ThreePreview.lastModel.result.model;
        var proj = ThreePreview.lastModel.project;
        if (!model || !model.members || !model.nodeById) return null;
        var n1 = model.nodeById[node1Ent.id];
        var mem = model.members.find(function (m) { return m.id === beamEnt.id; });
        if (!n1 || !mem) return null;
        var a = model.nodeById[mem.n1], b = model.nodeById[mem.n2];
        if (!a || !b) return null;
        var toM = (proj.lengthUnit === 'MILLIMETER') ? 0.001 : 1.0;
        var ax = a.x * toM, ay = a.y * toM, az = a.z * toM;
        var bx = b.x * toM, by = b.y * toM, bz = b.z * toM;
        var px = n1.x * toM, py = n1.y * toM, pz = n1.z * toM;
        var dx = bx - ax, dy = by - ay, dz = bz - az;
        var len2XZ = dx * dx + dz * dz;
        if (len2XZ < 1e-8) return null;
        // Exact perpendicular foot in XZ onto beam line A->B
        var t = ((px - ax) * dx + (pz - az) * dz) / len2XZ;
        t = Math.max(0, Math.min(1, t));
        var sx = ax + dx * t;
        var sy = ay + dy * t;
        var sz = az + dz * t;
        var distFromStart = Math.hypot(sx - ax, sy - ay, sz - az);
        var distFromEnd = Math.hypot(sx - bx, sy - by, sz - bz);
        var endSnap = null;
        if (distFromStart <= 0.01) endSnap = a;
        else if (distFromEnd <= 0.01) endSnap = b;
        var lenM = Math.hypot(sx - px, sy - py, sz - pz);
        if (lenM < 0.01) return null;
        return {
            beamMem: mem,
            beamEnt: beamEnt,
            node1: n1,
            snapM: { x: sx, y: sy, z: sz },
            t: t,
            endSnapNode: endSnap,
            lenM: lenM,
            sameElev: Math.abs(sy - py) <= 0.02
        };
    }

    function updateOrthoBeamPreview(snap) {
        if (!ThreePreview.groups.beam_pick) return;
        disposeGroup(ThreePreview.groups.beam_pick);
        if (!snap || !ThreePreview.lastModel || !ThreePreview.lastModel.project) return;
        ThreePreview.groups.beam_pick.visible = true;
        var toM = (ThreePreview.lastModel.project.lengthUnit === 'MILLIMETER') ? 0.001 : 1.0;
        var p1 = new THREE.Vector3(snap.node1.x * toM, snap.node1.y * toM, snap.node1.z * toM);
        var p2 = new THREE.Vector3(snap.snapM.x, snap.snapM.y, snap.snapM.z);
        var lineGeom = new THREE.BufferGeometry().setFromPoints([p1, p2]);
        var lineMat = new THREE.LineDashedMaterial({ color: 0x027502, dashSize: 0.35, gapSize: 0.18, linewidth: 2, depthTest: false, transparent: true });
        var ln = new THREE.Line(lineGeom, lineMat);
        ln.computeLineDistances();
        ln.renderOrder = 50;
        ThreePreview.groups.beam_pick.add(ln);
        var dotGeom = new THREE.SphereGeometry(0.11, 12, 12);
        var dotMat = new THREE.MeshBasicMaterial({ color: 0x027502, depthTest: false, transparent: true });
        var dot = new THREE.Mesh(dotGeom, dotMat);
        dot.position.copy(p2);
        dot.renderOrder = 51;
        ThreePreview.groups.beam_pick.add(dot);
    }

    function updateHoverHighlight(event) {
        var mode = ThreePreview.state.interactionMode;
        var isDelete = (mode === 'delete');
        var isDeleteSlab = (mode === 'delete_slab');
        var isPickNodes = (mode === 'pick_nodes');
        var isPickBeam = (mode === 'pick_beam' || mode === 'ortho_beam');
        var isOrthoBeam = (mode === 'ortho_beam');
        var isMeasure = (mode === 'measure');
        var isSelNode = (mode === 'select_node');
        var isInspect = (mode === 'inspect');
        var isMulti = (mode === 'multi');
        var hasOneBeamNode = isPickBeam && ThreePreview.beamNodes && ThreePreview.beamNodes.length === 1;
        var filter = isDeleteSlab ? 'Plate' : ((isPickNodes || isMeasure || isSelNode) ? 'Node' : (isPickBeam ? (hasOneBeamNode ? (isOrthoBeam ? 'Beam' : false) : 'Node') : (isInspect ? false : (isMulti ? 'MemberOrPlate' : 'Member'))));
        var hit = raycastPick(event, filter);
        // When picking the 2nd point on a beam, prefer exact Node if right under cursor (in pick_beam), else snap orthogonally to Beam
        if (hasOneBeamNode && !isOrthoBeam && hit && hit.object && hit.object.userData && hit.object.userData.entity) {
            var hEnt = hit.object.userData.entity;
            if (hEnt.type === 'Plate' || (hEnt.type === 'Member' && hEnt.kind === 'column')) {
                var nodeHitOnly = raycastPick(event, 'Node');
                var beamHitOnly = raycastPick(event, 'Beam');
                hit = nodeHitOnly || beamHitOnly;
            }
        }
        var hitObj = hit ? hit.object : null;
        if (hasOneBeamNode && hitObj && hitObj.userData && hitObj.userData.entity && hitObj.userData.entity.type === 'Member' && hitObj.userData.entity.kind !== 'column') {
            var orthoPrev = computeOrthoBeamSnap(ThreePreview.beamNodes[0], hitObj.userData.entity);
            updateOrthoBeamPreview(orthoPrev);
            ThreePreview.render();
            var infoOrtho = document.getElementById('viewer-selection-info');
            if (infoOrtho && orthoPrev) {
                var sPt = orthoPrev.snapM;
                infoOrtho.textContent = (orthoPrev.endSnapNode
                    ? ('CLICK TO CONNECT TO END NODE #' + orthoPrev.endSnapNode.id)
                    : ('ORTHOGONAL SNAP ON BEAM #' + orthoPrev.beamMem.id + ' (' + sPt.x.toFixed(3) + ', ' + sPt.y.toFixed(3) + ', ' + sPt.z.toFixed(3) + ' m)')) +
                    ' · L = ' + orthoPrev.lenM.toFixed(3) + ' m — Click to create beam!';
            }
        } else if (hasOneBeamNode && !hitObj) {
            rebuildBeamPickVisual();
            ThreePreview.render();
        }
        if (ThreePreview.hoverHighlight && ThreePreview.hoverHighlight.obj === hitObj) return;
        clearHoverHighlight();
        if (hitObj && hitObj.material && hitObj.material.color) {
            var ent = hitObj.userData && hitObj.userData.entity;
            if (!ent) return;
            ThreePreview.hoverHighlight = { obj: hitObj, origOpacity: hitObj.material.opacity };
            hitObj.material.color.setHex((isDelete || isDeleteSlab) ? 0xef4444 : 0x22d3ee);
            if (ent.type === 'Plate') hitObj.material.opacity = isDeleteSlab ? 0.75 : 0.62;
            ThreePreview.render();
            var infoEl = document.getElementById('viewer-selection-info');
            if (infoEl) {
                if (isDeleteSlab) {
                    infoEl.textContent = 'CLICK TO REMOVE SLAB: Plate #' + ent.id + ' (' + (ent.thickness || '') + ', ' + (ent.level || '') + ')';
                } else if (isMeasure) {
                    var mCount = (ThreePreview.measureNodes || []).length;
                    var stepTxt = (mCount === 1) ? '2/2' : '1/2';
                    infoEl.textContent = 'CLICK TO MEASURE (' + stepTxt + '): Node #' + ent.id + ' (' + ent.coords + ')';
                } else if (isPickBeam) {
                    if (ent.type === 'Node') {
                        var bAlready = ThreePreview.beamNodeIds && ThreePreview.beamNodeIds[ent.id];
                        infoEl.textContent = (bAlready ? 'CLICK TO UNSELECT: ' : 'CLICK TO PICK BEAM NODE (' + ((ThreePreview.beamNodes || []).length + 1) + '/2): ') + 'Node #' + ent.id + ' (' + ent.coords + ')';
                    }
                } else if (isPickNodes) {
                    var already = ThreePreview.pickedNodeIds && ThreePreview.pickedNodeIds[ent.id];
                    infoEl.textContent = (already ? 'CLICK TO UNSELECT: ' : 'CLICK TO PICK NODE (' + ((ThreePreview.pickedNodes || []).length + 1) + '/4): ') + 'Node #' + ent.id + ' (' + ent.coords + ')';
                } else if (ent.type === 'Plate') {
                    var pPref = isMulti ? (ThreePreview.selectedKeys[ent.geomKey] ? 'CLICK TO DESELECT SLAB: ' : 'CLICK TO SELECT SLAB: ') : 'CLICK TO INSPECT / REMOVE SLAB: ';
                    infoEl.textContent = pPref + 'Plate #' + ent.id + ' (' + (ent.thickness || '') + ', ' + (ent.level || '') + ')';
                } else if (ent.type === 'Node' || ent.type === 'Support Node') {
                    infoEl.textContent = ent.type + ' #' + ent.id + ' (' + (ent.coords || '') + ')';
                } else {
                    var prefix = isDelete ? 'CLICK TO REMOVE: ' : (ThreePreview.selectedKeys[ent.geomKey] ? 'CLICK TO DESELECT: ' : 'CLICK TO SELECT: ');
                    infoEl.textContent = prefix + 'Member #' + ent.id + ' (' + ent.kind.replace('_', ' ') + ', ' + (ent.gridInfo || ent.level) + ', BETA=' + ent.beta + '°)';
                }
            }
        }
    }

    function refreshAllSelectionColors() {
        ThreePreview.pickables.forEach(function (obj) {
            var ent = obj.userData && obj.userData.entity;
            if (obj.material && obj.material.color && obj.userData && obj.userData.origColor !== undefined) {
                obj.material.color.setHex(getBaseColorForObject(obj));
            }
            if (ent && ent.type === 'Plate' && obj.material) {
                var isSelPlate = Boolean((ThreePreview.selectedHighlight && ThreePreview.selectedHighlight.obj === obj) ||
                    (ent.geomKey && ThreePreview.selectedKeys[ent.geomKey]));
                obj.material.opacity = isSelPlate ? 0.68 : 0.34;
            }
            if (ent && ent.type === 'Node') {
                var picked = ThreePreview.pickedNodeIds && ThreePreview.pickedNodeIds[ent.id];
                var bPicked = ThreePreview.beamNodeIds && ThreePreview.beamNodeIds[ent.id];
                var measured = ThreePreview.measureNodeIds && ThreePreview.measureNodeIds[ent.id];
                var nSelected = ThreePreview.selectedNodeIds && ThreePreview.selectedNodeIds[ent.id];
                var isSelNodeMode = (ThreePreview.state.interactionMode === 'select_node');
                var isNodeMode = isSelNodeMode || (ThreePreview.state.interactionMode === 'pick_nodes' || ThreePreview.state.interactionMode === 'pick_beam' || ThreePreview.state.interactionMode === 'ortho_beam' || ThreePreview.state.interactionMode === 'measure');
                var anyNodeHi = Boolean(picked || bPicked || measured || nSelected);
                var scale = isNodeMode ? (anyNodeHi ? 1.6 : 1.2) : (anyNodeHi ? 1.55 : 1.0);
                obj.scale.set(scale, scale, scale);
                if (obj.material) {
                    obj.material.depthTest = !(isNodeMode || anyNodeHi);
                }
                obj.renderOrder = anyNodeHi ? 20 : (isNodeMode ? 12 : 0);
            }
        });
        ThreePreview.render();
    }

    function notifyPickNodes() {
        if (ThreePreview.onPickNodesCallback) {
            ThreePreview.onPickNodesCallback((ThreePreview.pickedNodes || []).slice());
        }
    }

    function togglePickedNode(entity) {
        if (!entity || entity.type !== 'Node') return;
        if (!ThreePreview.pickedNodes) ThreePreview.pickedNodes = [];
        if (!ThreePreview.pickedNodeIds) ThreePreview.pickedNodeIds = {};
        if (ThreePreview.pickedNodeIds[entity.id]) {
            delete ThreePreview.pickedNodeIds[entity.id];
            ThreePreview.pickedNodes = ThreePreview.pickedNodes.filter(function (n) { return n.id !== entity.id; });
        } else {
            if (ThreePreview.pickedNodes.length >= 4) {
                var infoEl = document.getElementById('viewer-selection-info');
                if (infoEl) infoEl.textContent = '4 nodes already picked. Unselect one or click Add Slab.';
                return;
            }
            ThreePreview.pickedNodeIds[entity.id] = true;
            ThreePreview.pickedNodes.push(entity);
        }
        refreshAllSelectionColors();
        notifyPickNodes();
    }

    function notifyMultiSelect() {
        if (!ThreePreview.onMultiSelectCallback) return;
        var items = Object.keys(ThreePreview.selectedKeys)
            .map(function (k) { return ThreePreview.selectedMap[k]; })
            .filter(Boolean);
        ThreePreview.onMultiSelectCallback(items);
    }

    // Marquee / Box Selection helper (Window L->R = fully inside; Crossing R->L = intersecting)
    function isPointInClipBox(v) {
        var c = ThreePreview.clip;
        if (!c || !c.enabled) return true;
        var eps = 1e-3;
        return v.x >= c.xMin - eps && v.x <= c.xMax + eps &&
               v.y >= c.yMin - eps && v.y <= c.yMax + eps &&
               v.z >= c.zMin - eps && v.z <= c.zMax + eps;
    }

    function segIntersectsRect(x1, y1, x2, y2, rx1, ry1, rx2, ry2) {
        // Cohen-Sutherland trivial accept / reject / clip
        function code(x, y) {
            var c = 0;
            if (x < rx1) c |= 1; else if (x > rx2) c |= 2;
            if (y < ry1) c |= 4; else if (y > ry2) c |= 8;
            return c;
        }
        var c1 = code(x1, y1), c2 = code(x2, y2);
        for (var iter = 0; iter < 8; iter++) {
            if ((c1 | c2) === 0) return true;
            if ((c1 & c2) !== 0) return false;
            var co = c1 || c2;
            var x = 0, y = 0;
            if (co & 8) { x = x1 + (x2 - x1) * (ry2 - y1) / (y2 - y1 || 1e-9); y = ry2; }
            else if (co & 4) { x = x1 + (x2 - x1) * (ry1 - y1) / (y2 - y1 || 1e-9); y = ry1; }
            else if (co & 2) { y = y1 + (y2 - y1) * (rx2 - x1) / (x2 - x1 || 1e-9); x = rx2; }
            else if (co & 1) { y = y1 + (y2 - y1) * (rx1 - x1) / (x2 - x1 || 1e-9); x = rx1; }
            if (co === c1) { x1 = x; y1 = y; c1 = code(x1, y1); }
            else { x2 = x; y2 = y; c2 = code(x2, y2); }
        }
        return false;
    }

    function applyMarqueeSelection(sx, sy, ex, ey) {
        if (!ThreePreview.camera || !ThreePreview.renderer || !ThreePreview.lastModel) return;
        var rect = ThreePreview.renderer.domElement.getBoundingClientRect();
        var W = rect.width, H = rect.height;
        if (W <= 0 || H <= 0) return;
        var rx1 = Math.min(sx, ex), rx2 = Math.max(sx, ex);
        var ry1 = Math.min(sy, ey), ry2 = Math.max(sy, ey);
        var isCrossing = (ex < sx);
        var mode = ThreePreview.state.interactionMode;
        var isNodeBox = (mode === 'select_node');

        var model = ThreePreview.lastModel.result && ThreePreview.lastModel.result.model;
        var proj = ThreePreview.lastModel.project;
        var scaleToM = (proj && proj.lengthUnit === 'MILLIMETER') ? 0.001 : 1.0;
        var nodePosById = Object.create(null);
        if (model && model.nodes) {
            model.nodes.forEach(function (n) {
                nodePosById[n.id] = new THREE.Vector3(n.x * scaleToM, n.y * scaleToM, n.z * scaleToM);
            });
        }

        function projectPt(v) {
            var p = v.clone().project(ThreePreview.camera);
            return { x: (p.x * 0.5 + 0.5) * W, y: (-p.y * 0.5 + 0.5) * H, z: p.z };
        }
        function ptInside(p) {
            return p.z >= -1 && p.z <= 1 && p.x >= rx1 && p.x <= rx2 && p.y >= ry1 && p.y <= ry2;
        }

        // Build lookup maps for fast endpoint access
        var memberById = Object.create(null);
        var plateById = Object.create(null);
        if (model && model.members) model.members.forEach(function (m) { memberById[m.id] = m; });
        if (model && model.plates) model.plates.forEach(function (pl) { plateById[pl.id] = pl; });

        var addedCount = 0;
        if (isNodeBox) {
            if (!ThreePreview.selectedNodeIds) ThreePreview.selectedNodeIds = {};
            if (!ThreePreview.selectedNodeMap) ThreePreview.selectedNodeMap = {};
            ThreePreview.pickables.forEach(function (obj) {
                var ent = obj.userData && obj.userData.entity;
                if (!ent || ent.type !== 'Node' || !obj.visible || !obj.parent || !obj.parent.visible) return;
                var wp = obj.position;
                if (!isPointInClipBox(wp)) return;
                var pp = projectPt(wp);
                if (ptInside(pp)) {
                    if (!ThreePreview.selectedNodeIds[ent.id]) addedCount++;
                    ThreePreview.selectedNodeIds[ent.id] = true;
                    ThreePreview.selectedNodeMap[ent.id] = ent;
                }
            });
            refreshAllSelectionColors();
            notifyMultiSelect();
            if (addedCount === 1 && ThreePreview.onSelectCallback) {
                var nKeys = Object.keys(ThreePreview.selectedNodeMap);
                ThreePreview.onSelectCallback(ThreePreview.selectedNodeMap[nKeys[nKeys.length - 1]]);
            }
            return;
        }

        // Member & Plate marquee selection (adds to existing selection)
        var lastAddedEnt = null;
        ThreePreview.pickables.forEach(function (obj) {
            var ent = obj.userData && obj.userData.entity;
            if (!ent || (ent.type !== 'Member' && ent.type !== 'Plate') || !ent.geomKey) return;
            if (!obj.visible || !obj.parent || !obj.parent.visible) return;

            var hit = false;
            if (ent.type === 'Member') {
                var m = memberById[ent.id];
                var a = m && nodePosById[m.n1];
                var b = m && nodePosById[m.n2];
                if (!a || !b) return;
                var mid = a.clone().add(b).multiplyScalar(0.5);
                if (!isPointInClipBox(a) && !isPointInClipBox(b) && !isPointInClipBox(mid)) return;
                var pa = projectPt(a), pb = projectPt(b);
                if (pa.z < -1 && pb.z < -1) return;
                if (pa.z > 1 && pb.z > 1) return;
                hit = isCrossing
                    ? segIntersectsRect(pa.x, pa.y, pb.x, pb.y, rx1, ry1, rx2, ry2)
                    : (ptInside(pa) && ptInside(pb));
            } else if (ent.type === 'Plate') {
                var pl = plateById[ent.id];
                if (!pl || !pl.nodes || pl.nodes.length < 3) return;
                var wPts = pl.nodes.map(function (nid) { return nodePosById[nid]; });
                if (wPts.some(function (v) { return !v; })) return;
                var center = new THREE.Vector3();
                wPts.forEach(function (v) { center.add(v); });
                center.multiplyScalar(1 / wPts.length);
                if (!wPts.some(isPointInClipBox) && !isPointInClipBox(center)) return;
                var pPts = wPts.map(projectPt);
                if (pPts.every(function (p) { return p.z < -1 || p.z > 1; })) return;
                if (isCrossing) {
                    hit = pPts.some(ptInside) || ptInside(projectPt(center));
                    if (!hit) {
                        for (var ei = 0; ei < pPts.length; ei++) {
                            var ep1 = pPts[ei], ep2 = pPts[(ei + 1) % pPts.length];
                            if (segIntersectsRect(ep1.x, ep1.y, ep2.x, ep2.y, rx1, ry1, rx2, ry2)) { hit = true; break; }
                        }
                    }
                } else {
                    hit = pPts.every(ptInside);
                }
            }

            if (hit) {
                if (!ThreePreview.selectedKeys[ent.geomKey]) addedCount++;
                ThreePreview.selectedKeys[ent.geomKey] = true;
                ThreePreview.selectedMap[ent.geomKey] = ent;
                lastAddedEnt = ent;
            }
        });
        refreshAllSelectionColors();
        notifyMultiSelect();
        if (lastAddedEnt && ThreePreview.onSelectCallback) {
            ThreePreview.onSelectCallback(lastAddedEnt);
        }
    }

    function toggleMemberKey(entity) {
        if (!entity || !entity.geomKey) return;
        if (ThreePreview.selectedKeys[entity.geomKey]) {
            delete ThreePreview.selectedKeys[entity.geomKey];
            delete ThreePreview.selectedMap[entity.geomKey];
        } else {
            ThreePreview.selectedKeys[entity.geomKey] = true;
            ThreePreview.selectedMap[entity.geomKey] = entity;
        }
        refreshAllSelectionColors();
        notifyMultiSelect();
    }

    function rebuildMeasureVisual() {
        if (!ThreePreview.groups.measure) return;
        disposeGroup(ThreePreview.groups.measure);
        ThreePreview.labelsData.measure = null;
        var mNodes = ThreePreview.measureNodes || [];
        if (mNodes.length !== 2 || !ThreePreview.lastModel || !ThreePreview.lastModel.project) return;
        var proj = ThreePreview.lastModel.project;
        var model = ThreePreview.lastModel.result && ThreePreview.lastModel.result.model;
        if (!model || !model.nodeById) return;
        var a = model.nodeById[mNodes[0].id];
        var b = model.nodeById[mNodes[1].id];
        if (!a || !b) return;
        var scaleToM = (proj.lengthUnit === 'MILLIMETER') ? 0.001 : 1.0;
        var p1 = new THREE.Vector3(a.x * scaleToM, a.y * scaleToM, a.z * scaleToM);
        var p2 = new THREE.Vector3(b.x * scaleToM, b.y * scaleToM, b.z * scaleToM);

        var lineGeom = new THREE.BufferGeometry().setFromPoints([p1, p2]);
        var lineMat = new THREE.LineBasicMaterial({ color: 0x2dd4bf, linewidth: 2 });
        ThreePreview.groups.measure.add(new THREE.Line(lineGeom, lineMat));

        var dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
        var dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
        var u = Geometry.unitShort(proj.lengthUnit);
        var dec = (proj.lengthUnit === 'MILLIMETER') ? 1 : 3;
        var mid = p1.clone().add(p2).multiplyScalar(0.5);
        ThreePreview.labelsData.measure = {
            x: mid.x, y: mid.y, z: mid.z,
            text: Geometry.fmtNum(dist, dec) + ' ' + u
        };
    }

    function notifyMeasure() {
        rebuildMeasureVisual();
        if (!ThreePreview.onMeasureCallback) return;
        var mNodes = ThreePreview.measureNodes || [];
        if (mNodes.length === 2 && ThreePreview.lastModel && ThreePreview.lastModel.result && ThreePreview.lastModel.result.model) {
            var model = ThreePreview.lastModel.result.model;
            var a = model.nodeById[mNodes[0].id];
            var b = model.nodeById[mNodes[1].id];
            if (a && b) {
                var dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
                ThreePreview.onMeasureCallback({
                    n1: a, n2: b,
                    dx: dx, dy: dy, dz: dz,
                    plan: Math.sqrt(dx * dx + dz * dz),
                    dist: Math.sqrt(dx * dx + dy * dy + dz * dz)
                });
                return;
            }
        }
        ThreePreview.onMeasureCallback(mNodes.length === 1 ? { pendingNode: mNodes[0] } : null);
    }

    function pickMeasureNode(entity) {
        if (!entity || entity.type !== 'Node') return;
        if (!ThreePreview.measureNodes || ThreePreview.measureNodes.length >= 2) {
            ThreePreview.measureNodes = [entity];
            ThreePreview.measureNodeIds = {};
            ThreePreview.measureNodeIds[entity.id] = true;
        } else {
            if (ThreePreview.measureNodeIds[entity.id]) {
                // Clicking same node again clears it
                ThreePreview.measureNodes = [];
                ThreePreview.measureNodeIds = {};
            } else {
                ThreePreview.measureNodes.push(entity);
                ThreePreview.measureNodeIds[entity.id] = true;
            }
        }
        notifyMeasure();
        refreshAllSelectionColors();
    }

    function rebuildBeamPickVisual() {
        if (!ThreePreview.groups.beam_pick) return;
        disposeGroup(ThreePreview.groups.beam_pick);
        var bNodes = ThreePreview.beamNodes || [];
        if (bNodes.length !== 2 || !ThreePreview.lastModel || !ThreePreview.lastModel.project) return;
        var proj = ThreePreview.lastModel.project;
        var model = ThreePreview.lastModel.result && ThreePreview.lastModel.result.model;
        if (!model || !model.nodeById) return;
        var a = model.nodeById[bNodes[0].id];
        var b = model.nodeById[bNodes[1].id];
        if (!a || !b) return;
        var scaleToM = (proj.lengthUnit === 'MILLIMETER') ? 0.001 : 1.0;
        var p1 = new THREE.Vector3(a.x * scaleToM, a.y * scaleToM, a.z * scaleToM);
        var p2 = new THREE.Vector3(b.x * scaleToM, b.y * scaleToM, b.z * scaleToM);
        var lineGeom = new THREE.BufferGeometry().setFromPoints([p1, p2]);
        var lineMat = new THREE.LineBasicMaterial({ color: 0xf59e0b, linewidth: 2 });
        ThreePreview.groups.beam_pick.add(new THREE.Line(lineGeom, lineMat));
    }

    function notifyBeamNodes() {
        rebuildBeamPickVisual();
        if (ThreePreview.onPickBeamNodesCallback) {
            ThreePreview.onPickBeamNodesCallback((ThreePreview.beamNodes || []).slice());
        }
    }

    function toggleBeamNode(entity) {
        if (!entity || entity.type !== 'Node') return;
        if (!ThreePreview.beamNodes) ThreePreview.beamNodes = [];
        if (!ThreePreview.beamNodeIds) ThreePreview.beamNodeIds = {};
        if (ThreePreview.beamNodeIds[entity.id]) {
            delete ThreePreview.beamNodeIds[entity.id];
            ThreePreview.beamNodes = ThreePreview.beamNodes.filter(function (n) { return n.id !== entity.id; });
        } else {
            if (ThreePreview.beamNodes.length >= 2) {
                ThreePreview.beamNodes = [entity];
                ThreePreview.beamNodeIds = {};
                ThreePreview.beamNodeIds[entity.id] = true;
            } else {
                ThreePreview.beamNodeIds[entity.id] = true;
                ThreePreview.beamNodes.push(entity);
            }
        }
        notifyBeamNodes();
        refreshAllSelectionColors();
    }

    function isEntitySelected(ent) {
        if (!ent) return false;
        if (ent.type === 'Node') {
            return Boolean(ThreePreview.selectedNodeIds && ThreePreview.selectedNodeIds[String(ent.id)]);
        }
        if (ThreePreview.selectedKeys && ent.geomKey && ThreePreview.selectedKeys[ent.geomKey]) {
            return true;
        }
        if (ThreePreview.selectedHighlight && ThreePreview.selectedHighlight.obj && ThreePreview.selectedHighlight.obj.userData) {
            var hEnt = ThreePreview.selectedHighlight.obj.userData.entity;
            if (hEnt && hEnt.type === ent.type && hEnt.id === ent.id) return true;
        }
        return false;
    }

    function pickEntity(event) {
        var mode = ThreePreview.state.interactionMode;
        var isDeleteMode = (mode === 'delete');
        var isDeleteSlabMode = (mode === 'delete_slab');
        var isPickNodesMode = (mode === 'pick_nodes');
        var isPickBeamMode = (mode === 'pick_beam' || mode === 'ortho_beam');
        var isOrthoBeamOnly = (mode === 'ortho_beam');
        var isMeasureMode = (mode === 'measure');
        var isSelNodeMode = (mode === 'select_node');
        var isMultiMode = (mode === 'multi') || Boolean(event && (event.ctrlKey || event.metaKey || event.shiftKey) && !isDeleteSlabMode && !isPickNodesMode && !isPickBeamMode && !isMeasureMode && !isSelNodeMode);

        if (isSelNodeMode) {
            clearHoverHighlight();
            var snHit = raycastPick(event, 'Node');
            if (snHit && snHit.object.userData && snHit.object.userData.entity) {
                var snEnt = snHit.object.userData.entity;
                if (!ThreePreview.selectedNodeIds) ThreePreview.selectedNodeIds = {};
                if (!ThreePreview.selectedNodeMap) ThreePreview.selectedNodeMap = {};
                if (event && (event.ctrlKey || event.metaKey)) {
                    if (ThreePreview.selectedNodeIds[snEnt.id]) {
                        delete ThreePreview.selectedNodeIds[snEnt.id];
                        delete ThreePreview.selectedNodeMap[snEnt.id];
                    } else {
                        ThreePreview.selectedNodeIds[snEnt.id] = true;
                        ThreePreview.selectedNodeMap[snEnt.id] = snEnt;
                    }
                } else {
                    ThreePreview.selectedNodeIds = {};
                    ThreePreview.selectedNodeMap = {};
                    ThreePreview.selectedNodeIds[snEnt.id] = true;
                    ThreePreview.selectedNodeMap[snEnt.id] = snEnt;
                }
                refreshAllSelectionColors();
                if (ThreePreview.onSelectCallback) ThreePreview.onSelectCallback(snEnt);
            } else {
                ThreePreview.selectedNodeIds = {};
                ThreePreview.selectedNodeMap = {};
                refreshAllSelectionColors();
                if (ThreePreview.onSelectCallback) ThreePreview.onSelectCallback(null);
            }
            return;
        }

        if (isPickBeamMode) {
            clearHoverHighlight();
            // In Ortho Beam mode after Node 1 is picked, prioritize snapping directly onto a target beam (ignores columns & slabs)!
            if (isOrthoBeamOnly && ThreePreview.beamNodes && ThreePreview.beamNodes.length === 1 && ThreePreview.onPickBeamOrthoCallback) {
                var obHit = raycastPick(event, 'Beam');
                var obEnt = obHit && obHit.object && obHit.object.userData && obHit.object.userData.entity;
                if (obEnt) {
                    var oSnap = computeOrthoBeamSnap(ThreePreview.beamNodes[0], obEnt);
                    if (oSnap) {
                        if (oSnap.endSnapNode) {
                            toggleBeamNode({
                                type: 'Node',
                                id: oSnap.endSnapNode.id,
                                coords: oSnap.endSnapNode.x + ', ' + oSnap.endSnapNode.y + ', ' + oSnap.endSnapNode.z
                            });
                        } else {
                            ThreePreview.onPickBeamOrthoCallback(ThreePreview.beamNodes[0], oSnap);
                        }
                        return;
                    }
                }
            }
            var bHit = raycastPick(event, 'Node');
            if (bHit && bHit.object.userData && bHit.object.userData.entity) {
                toggleBeamNode(bHit.object.userData.entity);
                return;
            }
            // If Node 1 is already picked, allow clicking anywhere on a beam to snap orthogonally!
            if (ThreePreview.beamNodes && ThreePreview.beamNodes.length === 1 && ThreePreview.onPickBeamOrthoCallback) {
                var bmHit = raycastPick(event, 'Beam');
                var bmEnt = bmHit && bmHit.object && bmHit.object.userData && bmHit.object.userData.entity;
                if (bmEnt) {
                    var snap = computeOrthoBeamSnap(ThreePreview.beamNodes[0], bmEnt);
                    if (snap) {
                        if (snap.endSnapNode) {
                            // Exact snap to beam endpoint node
                            var endEnt = {
                                type: 'Node',
                                id: snap.endSnapNode.id,
                                coords: snap.endSnapNode.x + ', ' + snap.endSnapNode.y + ', ' + snap.endSnapNode.z
                            };
                            toggleBeamNode(endEnt);
                        } else {
                            ThreePreview.onPickBeamOrthoCallback(ThreePreview.beamNodes[0], snap);
                        }
                    }
                }
            }
            return;
        }

        if (isMeasureMode) {
            clearHoverHighlight();
            var mHit = raycastPick(event, 'Node');
            if (mHit && mHit.object.userData && mHit.object.userData.entity) {
                pickMeasureNode(mHit.object.userData.entity);
            }
            return;
        }

        if (isDeleteSlabMode) {
            clearHoverHighlight();
            var pHit = raycastPick(event, 'Plate');
            if (pHit && pHit.object.userData && pHit.object.userData.entity && ThreePreview.onDeletePlateCallback) {
                ThreePreview.onDeletePlateCallback(pHit.object.userData.entity);
            }
            return;
        }

        if (isPickNodesMode) {
            clearHoverHighlight();
            var nHit = raycastPick(event, 'Node');
            if (nHit && nHit.object.userData && nHit.object.userData.entity) {
                togglePickedNode(nHit.object.userData.entity);
                if (ThreePreview.onSelectCallback) ThreePreview.onSelectCallback(nHit.object.userData.entity);
            }
            return;
        }

        var hit = raycastPick(event, isDeleteMode ? 'Member' : (isMultiMode ? 'MemberOrPlate' : false));

        if (isDeleteMode) {
            clearHoverHighlight();
            if (hit && hit.object.userData && hit.object.userData.entity && ThreePreview.onDeleteCallback) {
                ThreePreview.onDeleteCallback(hit.object.userData.entity);
            }
            return;
        }

        if (isMultiMode) {
            clearHoverHighlight();
            if (hit && hit.object.userData && hit.object.userData.entity) {
                var mEnt = hit.object.userData.entity;
                toggleMemberKey(mEnt);
                if (ThreePreview.onSelectCallback) ThreePreview.onSelectCallback(mEnt);
            }
            return;
        }

        // Single-click inspect mode: clears multi-selection, selects clicked entity
        ThreePreview.selectedKeys = {};
        ThreePreview.selectedMap = {};
        if (ThreePreview.selectedHighlight && ThreePreview.selectedHighlight.obj) {
            var prev = ThreePreview.selectedHighlight;
            if (prev.obj.material && prev.obj.material.color) {
                prev.obj.material.color.setHex(getBaseColorForObject(prev.obj));
            }
            ThreePreview.selectedHighlight = null;
        }

        if (hit && hit.object.userData && hit.object.userData.entity) {
            var obj = hit.object;
            var ent = obj.userData.entity;
            if ((ent.type === 'Member' || ent.type === 'Plate') && ent.geomKey) {
                ThreePreview.selectedKeys[ent.geomKey] = true;
                ThreePreview.selectedMap[ent.geomKey] = ent;
            }
            if (obj.material && obj.material.color) {
                ThreePreview.selectedHighlight = { obj: obj };
                obj.material.color.setHex(COLORS.highlight);
            }
            refreshAllSelectionColors();
            notifyMultiSelect();
            if (ThreePreview.onSelectCallback) {
                ThreePreview.onSelectCallback(ent);
            }
        } else {
            refreshAllSelectionColors();
            notifyMultiSelect();
            if (ThreePreview.onSelectCallback) {
                ThreePreview.onSelectCallback(null);
            }
        }
    }

    function updateHudLabels() {
        var layer = ThreePreview.labelLayer;
        if (!layer || !ThreePreview.camera || !ThreePreview.renderer) return;
        layer.innerHTML = '';

        var vis = ThreePreview.state.visibility;
        var showAnyMemberLbl = Boolean(vis.memberLabels || vis.colLabels || vis.beamLabels);
        if (!vis.nodeLabels && !showAnyMemberLbl && !vis.plateLabels && !vis.gridLabels && !vis.floorLabels && vis.axes === false && !ThreePreview.labelsData.measure) return;

        var w = ThreePreview.renderer.domElement.clientWidth;
        var h = ThreePreview.renderer.domElement.clientHeight;
        var cam = ThreePreview.camera;
        var frag = document.createDocumentFragment();

        function projectLabel(pt, text, cls) {
            if (cls !== 'measure-lbl' && cls !== 'grid-lbl' && cls.indexOf('axis-') === -1 && !isPointInClip(pt, 0.08)) return;
            var v = new THREE.Vector3(pt.x, pt.y, pt.z);
            v.project(cam);
            if (v.z < -1 || v.z > 1) return;
            var sx = (v.x * 0.5 + 0.5) * w;
            var sy = (-v.y * 0.5 + 0.5) * h;
            if (sx < -20 || sx > w + 20 || sy < -20 || sy > h + 20) return;
            var el = document.createElement('div');
            el.className = 'viewer-hud-label ' + cls;
            el.textContent = text;
            el.style.left = sx.toFixed(1) + 'px';
            el.style.top = sy.toFixed(1) + 'px';
            frag.appendChild(el);
        }

        if (ThreePreview.labelsData.measure) {
            var ml = ThreePreview.labelsData.measure;
            projectLabel(ml, ml.text, 'measure-lbl');
        }
        if (vis.axes !== false && ThreePreview.labelsData.axes) {
            ThreePreview.labelsData.axes.forEach(function (a) {
                projectLabel(a, a.text, a.cls);
            });
        }

        if (vis.gridLabels || vis.floorLabels) {
            var clipOn = Boolean(ThreePreview.clip && ThreePreview.clip.enabled);
            ThreePreview.labelsData.grids.forEach(function (g) {
                if (g.isLevelLabel) {
                    if (!vis.floorLabels || clipOn) return;
                } else {
                    if (!vis.gridLabels) return;
                }
                projectLabel(g, g.text, 'grid-lbl');
            });
        }
        if (vis.nodeLabels) {
            var nList = ThreePreview.labelsData.nodes || [];
            for (var i = 0; i < nList.length; i++) projectLabel(nList[i], nList[i].text, 'node-lbl');
        }
        if (vis.memberLabels || vis.colLabels || vis.beamLabels) {
            var mList = ThreePreview.labelsData.members || [];
            for (var j = 0; j < mList.length; j++) {
                var mlItem = mList[j];
                if (mlItem.isCol) {
                    if (vis.memberLabels || vis.colLabels) projectLabel(mlItem, mlItem.text, 'member-lbl col-lbl');
                } else {
                    if (vis.memberLabels || vis.beamLabels) projectLabel(mlItem, mlItem.text, 'member-lbl beam-lbl');
                }
            }
        }
        if (vis.plateLabels) {
            var pList = ThreePreview.labelsData.plates || [];
            for (var pk = 0; pk < pList.length; pk++) projectLabel(pList[pk], pList[pk].text, 'plate-lbl');
        }
        layer.appendChild(frag);
    }

    // Build 3D scene directly from analytical model (coordinates normalized to meters visually)
    ThreePreview.updateModel = function (project, result, preserveCamera) {
        if (!ThreePreview.initialized) return;
        ThreePreview.lastModel = { project: project, result: result };

        var model = result.model;
        var grid = result.grid;
        var scaleToM = (project.lengthUnit === 'MILLIMETER') ? 0.001 : 1.0;

        Object.keys(ThreePreview.groups).forEach(function (k) {
            if (k !== 'axes' && k !== 'measure') disposeGroup(ThreePreview.groups[k]);
        });
        ThreePreview.pickables = [];
        ThreePreview.selectedHighlight = null;
        ThreePreview.hoverHighlight = null;
        ThreePreview.labelsData = { nodes: [], members: [], plates: [], grids: [], axes: [], measure: null };

        if (!model || !model.nodes || model.nodes.length === 0) {
            ThreePreview.render();
            return;
        }

        // Convert model node coordinates into visual meters
        var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
        var nodePos = {};
        model.nodes.forEach(function (n) {
            var px = n.x * scaleToM;
            var py = n.y * scaleToM;
            var pz = n.z * scaleToM;
            nodePos[n.id] = { x: px, y: py, z: pz, node: n };
            if (px < minX) minX = px; if (px > maxX) maxX = px;
            if (py < minY) minY = py; if (py > maxY) maxY = py;
            if (pz < minZ) minZ = pz; if (pz > maxZ) maxZ = pz;
            ThreePreview.labelsData.nodes.push({ x: px, y: py, z: pz, text: 'N' + n.id });
        });

        var center = { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: (minZ + maxZ) / 2 };
        var span = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 5);
        ThreePreview.bounds = { minX: minX, maxX: maxX, minY: minY, maxY: maxY, minZ: minZ, maxZ: maxZ, center: center, span: span };

        // Bold 3D Global Axes Triad (X = Red, Y = Green Up, Z = Blue) with shafts, cones & labels
        disposeGroup(ThreePreview.groups.axes);
        var axLen = Math.max(2.0, span * 0.14);
        var axOrigin = new THREE.Vector3(minX - span * 0.09, minY, minZ - span * 0.09);
        var shaftR = Math.max(0.05, axLen * 0.028);
        var headR = shaftR * 2.5;
        var headH = Math.max(0.32, axLen * 0.18);
        var shaftLen = Math.max(0.5, axLen - headH);

        function addAxisArrow(dirVec, colorHex, text, cls) {
            var mat = new THREE.MeshBasicMaterial({ color: colorHex });
            var shaft = new THREE.Mesh(new THREE.CylinderGeometry(shaftR, shaftR, shaftLen, 12), mat);
            var cone = new THREE.Mesh(new THREE.ConeGeometry(headR, headH, 14), mat);
            var q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dirVec);
            shaft.quaternion.copy(q);
            cone.quaternion.copy(q);
            shaft.position.copy(axOrigin).addScaledVector(dirVec, shaftLen / 2);
            cone.position.copy(axOrigin).addScaledVector(dirVec, shaftLen + headH / 2);
            ThreePreview.groups.axes.add(shaft);
            ThreePreview.groups.axes.add(cone);
            var tip = axOrigin.clone().addScaledVector(dirVec, axLen + Math.max(0.45, axLen * 0.16));
            ThreePreview.labelsData.axes.push({ x: tip.x, y: tip.y, z: tip.z, text: text, cls: cls });
        }
        var origSphere = new THREE.Mesh(
            new THREE.SphereGeometry(shaftR * 1.9, 12, 12),
            new THREE.MeshBasicMaterial({ color: 0xe2e8f0 })
        );
        origSphere.position.copy(axOrigin);
        ThreePreview.groups.axes.add(origSphere);
        addAxisArrow(new THREE.Vector3(1, 0, 0), 0xef4444, 'X', 'axis-x-lbl');
        addAxisArrow(new THREE.Vector3(0, 1, 0), 0x22c55e, 'Y', 'axis-y-lbl');
        addAxisArrow(new THREE.Vector3(0, 0, 1), 0x3b82f6, 'Z', 'axis-z-lbl');

        // 1. Grid lines (drawn at lowest elevation)
        var gridLineMat = new THREE.LineBasicMaterial({ color: COLORS.grid, transparent: true, opacity: 0.65 });
        var baseY = minY;
        var pad = Math.max(1.0, span * 0.04);
        var xMinG = (grid.xCoords[0] || 0) * scaleToM;
        var xMaxG = (grid.totalX || 0) * scaleToM;
        var zMinG = (grid.zCoords[0] || 0) * scaleToM;
        var zMaxG = (grid.totalZ || 0) * scaleToM;
        var addXGrids = grid.addXGrids || [];
        var addZGrids = grid.addZGrids || [];
        addXGrids.forEach(function (ag) {
            var xm = ag.coord * scaleToM;
            if (xm < xMinG) xMinG = xm;
            if (xm > xMaxG) xMaxG = xm;
        });
        addZGrids.forEach(function (ag) {
            var zm = ag.coord * scaleToM;
            if (zm < zMinG) zMinG = zm;
            if (zm > zMaxG) zMaxG = zm;
        });

        grid.xCoords.forEach(function (xv, idx) {
            var xm = xv * scaleToM;
            var geom = new THREE.BufferGeometry().setFromPoints([
                new THREE.Vector3(xm, baseY, zMinG - pad),
                new THREE.Vector3(xm, baseY, zMaxG + pad)
            ]);
            ThreePreview.groups.grid.add(new THREE.Line(geom, gridLineMat));
            ThreePreview.labelsData.grids.push({ x: xm, y: baseY, z: zMinG - pad - 0.5, text: grid.xLabels[idx] });
        });
        grid.zCoords.forEach(function (zv, idx) {
            var zm = zv * scaleToM;
            var geom = new THREE.BufferGeometry().setFromPoints([
                new THREE.Vector3(xMinG - pad, baseY, zm),
                new THREE.Vector3(xMaxG + pad, baseY, zm)
            ]);
            ThreePreview.groups.grid.add(new THREE.Line(geom, gridLineMat));
            ThreePreview.labelsData.grids.push({ x: xMinG - pad - 0.5, y: baseY, z: zm, text: grid.zLabels[idx] });
        });

        // Additional X/Z grids (purple dashed)
        if (addXGrids.length || addZGrids.length) {
            var addGridMat = new THREE.LineDashedMaterial({ color: 0xa78bfa, dashSize: 0.6, gapSize: 0.35, transparent: true, opacity: 0.85 });
            addXGrids.forEach(function (ag) {
                var xm = ag.coord * scaleToM;
                var agGeom = new THREE.BufferGeometry().setFromPoints([
                    new THREE.Vector3(xm, baseY, zMinG - pad),
                    new THREE.Vector3(xm, baseY, zMaxG + pad)
                ]);
                var agLine = new THREE.Line(agGeom, addGridMat);
                agLine.computeLineDistances();
                ThreePreview.groups.grid.add(agLine);
                ThreePreview.labelsData.grids.push({ x: xm, y: baseY, z: zMinG - pad - 0.5, text: ag.label });
            });
            addZGrids.forEach(function (ag) {
                var zm = ag.coord * scaleToM;
                var agGeom = new THREE.BufferGeometry().setFromPoints([
                    new THREE.Vector3(xMinG - pad, baseY, zm),
                    new THREE.Vector3(xMaxG + pad, baseY, zm)
                ]);
                var agLine = new THREE.Line(agGeom, addGridMat);
                agLine.computeLineDistances();
                ThreePreview.groups.grid.add(agLine);
                ThreePreview.labelsData.grids.push({ x: xMinG - pad - 0.5, y: baseY, z: zm, text: ag.label });
            });
        }

        // 2. Level reference planes (subtle outlines)
        var lvlMat = new THREE.LineBasicMaterial({ color: COLORS.level, transparent: true, opacity: 0.35 });
        grid.activeLevels.forEach(function (lv) {
            var ym = lv.elevation * scaleToM;
            var pts = [
                new THREE.Vector3(xMinG, ym, zMinG),
                new THREE.Vector3(xMaxG, ym, zMinG),
                new THREE.Vector3(xMaxG, ym, zMaxG),
                new THREE.Vector3(xMinG, ym, zMaxG),
                new THREE.Vector3(xMinG, ym, zMinG)
            ];
            ThreePreview.groups.levels.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), lvlMat));
            ThreePreview.labelsData.grids.push({ x: xMaxG + pad * 0.9, y: ym, z: zMinG, text: lv.name.split(' ')[0] + ' (' + Geometry.fmtCoord(lv.elevation, project.lengthUnit) + ')', isLevelLabel: true });
        });

        // 3. Members (Columns, Main Beams, Secondary Beams, Additional Beams)
        var isExtruded = (ThreePreview.state.mode === 'extruded');
        // Shared crisp STAAD.Pro-style open-circle release marker texture (wireframe mode)
        var releaseSpriteMat = null;
        if (!isExtruded && typeof document !== 'undefined') {
            var rcCanvas = document.createElement('canvas');
            rcCanvas.width = 64;
            rcCanvas.height = 64;
            var rCtx = rcCanvas.getContext('2d');
            if (rCtx) {
                rCtx.clearRect(0, 0, 64, 64);
                rCtx.beginPath();
                rCtx.arc(32, 32, 20, 0, Math.PI * 2);
                rCtx.fillStyle = '#ffffff';
                rCtx.fill();
                rCtx.lineWidth = 10;
                rCtx.strokeStyle = '#dc2626';
                rCtx.stroke();
            }
            var rcTex = new THREE.CanvasTexture(rcCanvas);
            releaseSpriteMat = new THREE.SpriteMaterial({ map: rcTex, transparent: true, depthTest: false, depthWrite: false });
        }
        var relMarkerSize = Math.max(0.24, Math.min(0.42, span * 0.011));
        var groupMap = {
            column: ThreePreview.groups.columns,
            main_beam: ThreePreview.groups.main_beams,
            secondary_beam: ThreePreview.groups.sec_beams,
            additional_beam: ThreePreview.groups.add_beams
        };

        model.members.forEach(function (m) {
            var p1 = nodePos[m.n1];
            var p2 = nodePos[m.n2];
            if (!p1 || !p2) return;
            var targetGroup = groupMap[m.kind] || ThreePreview.groups.main_beams;
            var colorHex = COLORS[m.kind] || COLORS.main_beam;

            var mid = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2, z: (p1.z + p2.z) / 2 };
            var isColMem = (m.kind === 'column');
            ThreePreview.labelsData.members.push({ x: mid.x, y: mid.y, z: mid.z, text: (isColMem ? 'C' : 'B') + m.id, isCol: isColMem });

            var v1 = new THREE.Vector3(p1.x, p1.y, p1.z);
            var v2 = new THREE.Vector3(p2.x, p2.y, p2.z);
            var dir = new THREE.Vector3().subVectors(v2, v1);
            var len = dir.length();
            if (len < 1e-5) return;

            var mesh;
            if (isExtruded) {
                if (m.kind === 'column') {
                    var matCol = new THREE.MeshLambertMaterial({ color: colorHex });
                    if (m.shape === 'circular') {
                        var diaM = Math.max(0.15, (m.diaMm || m.dimXMm || 400) / 1000);
                        var geomCyl = new THREE.CylinderGeometry(diaM * 0.5, diaM * 0.5, len, 18);
                        mesh = new THREE.Mesh(geomCyl, matCol);
                        mesh.position.set(mid.x, mid.y, mid.z);
                    } else {
                        // Column bottom->top along Y. BETA=0: dimX along X, dimZ along Z. BETA=90: swapped.
                        var dxM = Math.max(0.15, (m.dimXMm || 300) / 1000);
                        var dzM = Math.max(0.15, (m.dimZMm || 300) / 1000);
                        var geomCol = new THREE.BoxGeometry(dxM, len, dzM);
                        mesh = new THREE.Mesh(geomCol, matCol);
                        mesh.position.set(mid.x, mid.y, mid.z);
                        if (Math.abs(m.beta || 0) > 1e-3) {
                            mesh.rotation.y = (m.beta * Math.PI) / 180;
                        }
                    }
                } else {
                    var wM = Math.max(0.12, (m.widthMm || 250) / 1000);
                    var dM = Math.max(0.15, (m.depthMm || 400) / 1000);
                    var offSM = m.offsetStartM || null;
                    var offEM = m.offsetEndM || null;
                    var pStart = offSM ? new THREE.Vector3(v1.x + offSM.x, v1.y + offSM.y, v1.z + offSM.z) : v1;
                    var pEnd = offEM ? new THREE.Vector3(v2.x + offEM.x, v2.y + offEM.y, v2.z + offEM.z) : v2;
                    var pMid = new THREE.Vector3().addVectors(pStart, pEnd).multiplyScalar(0.5);
                    var geomBeam = new THREE.BoxGeometry(wM, dM, pStart.distanceTo(pEnd) || len);
                    var matBeam = new THREE.MeshLambertMaterial({ color: colorHex });
                    mesh = new THREE.Mesh(geomBeam, matBeam);
                    mesh.position.set(pMid.x, pMid.y, pMid.z);
                    mesh.lookAt(pEnd);
                    if (Math.abs(m.beta || 0) > 1e-3) {
                        // Rotate beam cross-section about its longitudinal axis (local Z after lookAt)
                        mesh.rotateZ((m.beta * Math.PI) / 180);
                    }
                }
            } else {
                var lineGeom = new THREE.BufferGeometry().setFromPoints([v1, v2]);
                var lineMat = new THREE.LineBasicMaterial({ color: colorHex });
                mesh = new THREE.Line(lineGeom, lineMat);
                // Show STAAD.Pro-style open-circle hinge markers at released START / END in wireframe mode
                if (releaseSpriteMat && (m.releaseStart || m.releaseEnd) && len > 0.15) {
                    var dirUnit = new THREE.Vector3().subVectors(v2, v1).normalize();
                    var offDist = Math.min(len * 0.16, Math.max(0.32, span * 0.014));
                    if (m.releaseStart) {
                        var spS = new THREE.Sprite(releaseSpriteMat);
                        spS.position.copy(v1).addScaledVector(dirUnit, offDist);
                        spS.scale.set(relMarkerSize, relMarkerSize, 1);
                        spS.renderOrder = 25;
                        spS.userData.isReleaseMarker = true;
                        spS.userData.releaseTooltip = 'Member #' + m.id + ' START RELEASE: ' + m.releaseStart;
                        targetGroup.add(spS);
                    }
                    if (m.releaseEnd) {
                        var spE = new THREE.Sprite(releaseSpriteMat);
                        spE.position.copy(v2).addScaledVector(dirUnit, -offDist);
                        spE.scale.set(relMarkerSize, relMarkerSize, 1);
                        spE.renderOrder = 25;
                        spE.userData.isReleaseMarker = true;
                        spE.userData.releaseTooltip = 'Member #' + m.id + ' END RELEASE: ' + m.releaseEnd;
                        targetGroup.add(spE);
                    }
                }
            }

            mesh.userData.origColor = colorHex;
            mesh.userData.entity = {
                type: 'Member',
                id: m.id,
                geomKey: m.geomKey,
                bayKey: m.bayKey || '',
                bayLabel: m.bayLabel || '',
                secRole: m.secRole || '',
                secId: m.secId || '',
                secPos: (m.secPos !== undefined && m.secPos !== null) ? m.secPos : null,
                secStart: (m.secStart !== undefined && m.secStart !== null) ? m.secStart : null,
                secEnd: (m.secEnd !== undefined && m.secEnd !== null) ? m.secEnd : null,
                direction: m.direction || '',
                gridInfo: m.gridInfo || '',
                kind: m.kind,
                beta: m.beta || 0,
                n1: m.n1,
                n2: m.n2,
                length: m.length + ' ' + Geometry.unitShort(project.lengthUnit),
                section: m.kind === 'column'
                    ? (m.shape === 'circular'
                        ? ('Circular Ø' + (m.diaMm || m.dimXMm) + ' mm')
                        : (m.dimXMm + ' × ' + m.dimZMm + ' mm (BETA=' + m.beta + '°)'))
                    : ('W=' + m.widthMm + ' × D=' + m.depthMm + ' mm (BETA=' + (m.beta || 0) + '°)'),
                shape: m.shape || 'rectangular',
                diaMm: m.diaMm || 0,
                dimXMm: m.dimXMm || 0,
                dimZMm: m.dimZMm || 0,
                widthMm: m.widthMm || 0,
                depthMm: m.depthMm || 0,
                hasSizeOverride: Boolean(m.hasSizeOverride),
                hasKindOverride: Boolean(m.hasKindOverride),
                offsetStartM: m.offsetStartM || null,
                offsetEndM: m.offsetEndM || null,
                offsetMode: m.offsetMode || '',
                level: m.levelName,
                releases: (m.releaseStart || m.releaseEnd)
                    ? [m.releaseStart ? ('START ' + m.releaseStart) : '', m.releaseEnd ? ('END ' + m.releaseEnd) : ''].filter(Boolean).join(' | ')
                    : 'None',
                source: m.source
            };
            if (m.geomKey && ThreePreview.selectedKeys[m.geomKey]) {
                ThreePreview.selectedMap[m.geomKey] = mesh.userData.entity;
                if (mesh.material && mesh.material.color) mesh.material.color.setHex(COLORS.highlight);
            }
            targetGroup.add(mesh);
            ThreePreview.pickables.push(mesh);
        });

        // 4. Slab Plates
        if (model.plates && model.plates.length > 0) {
            var plateEdgeMat = new THREE.LineBasicMaterial({ color: 0x0284c7, transparent: true, opacity: 0.45 });
            model.plates.forEach(function (pl) {
                var pts = pl.nodes.map(function (nid) { return nodePos[nid]; });
                if (pts.some(function (x) { return !x; })) return;
                var positions = new Float32Array([
                    pts[0].x, pts[0].y, pts[0].z,
                    pts[1].x, pts[1].y, pts[1].z,
                    pts[2].x, pts[2].y, pts[2].z,
                    pts[0].x, pts[0].y, pts[0].z,
                    pts[2].x, pts[2].y, pts[2].z,
                    pts[3].x, pts[3].y, pts[3].z
                ]);
                var geom = new THREE.BufferGeometry();
                geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
                geom.computeVertexNormals();
                geom.computeBoundingBox();
                geom.computeBoundingSphere();
                var mat = new THREE.MeshLambertMaterial({
                    color: COLORS.slab,
                    transparent: true,
                    opacity: 0.34,
                    side: THREE.DoubleSide,
                    depthWrite: false
                });
                var pMesh = new THREE.Mesh(geom, mat);
                pMesh.userData.origColor = COLORS.slab;
                pMesh.userData.entity = {
                    type: 'Plate',
                    id: pl.id,
                    geomKey: pl.geomKey || '',
                    customSlabId: pl.customSlabId || '',
                    nodes: pl.nodes.join(', '),
                    thickness: pl.thicknessMm + ' mm',
                    thicknessMm: pl.thicknessMm || 0,
                    hasSizeOverride: Boolean(pl.hasSizeOverride),
                    level: pl.levelName,
                    bay: pl.bayId,
                    source: pl.source
                };
                if (pl.geomKey && ThreePreview.selectedKeys[pl.geomKey]) {
                    ThreePreview.selectedMap[pl.geomKey] = pMesh.userData.entity;
                    pMesh.material.color.setHex(COLORS.highlight);
                    pMesh.material.opacity = 0.68;
                }
                ThreePreview.groups.slabs.add(pMesh);
                ThreePreview.pickables.push(pMesh);
                var pcx = (pts[0].x + pts[1].x + pts[2].x + pts[3].x) * 0.25;
                var pcy = (pts[0].y + pts[1].y + pts[2].y + pts[3].y) * 0.25;
                var pcz = (pts[0].z + pts[1].z + pts[2].z + pts[3].z) * 0.25;
                ThreePreview.labelsData.plates.push({ x: pcx, y: pcy, z: pcz, text: 'P' + pl.id });

                var borderPts = [
                    new THREE.Vector3(pts[0].x, pts[0].y, pts[0].z),
                    new THREE.Vector3(pts[1].x, pts[1].y, pts[1].z),
                    new THREE.Vector3(pts[2].x, pts[2].y, pts[2].z),
                    new THREE.Vector3(pts[3].x, pts[3].y, pts[3].z),
                    new THREE.Vector3(pts[0].x, pts[0].y, pts[0].z)
                ];
                ThreePreview.groups.slabs.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(borderPts), plateEdgeMat));
            });
        }

        // 5. Foundation Supports
        var supType = (project.options && project.options.supportType) || '';
        var supColor = supType === 'PINNED' ? COLORS.support_pinned : (supType === 'CUSTOM' ? COLORS.support_custom : COLORS.support_fixed);
        var supSize = Math.max(0.45, span * 0.018);
        model.supports.forEach(function (sn) {
            var sp = nodePos[sn.id];
            if (!sp) return;
            var sGeom = (supType === 'PINNED')
                ? new THREE.ConeGeometry(supSize * 0.9, supSize * 1.1, 4)
                : new THREE.BoxGeometry(supSize * 1.4, supSize * 0.65, supSize * 1.4);
            var sMat = new THREE.MeshLambertMaterial({ color: supColor });
            var sMesh = new THREE.Mesh(sGeom, sMat);
            sMesh.userData.origColor = supColor;
            sMesh.position.set(sp.x, sp.y - supSize * 0.45, sp.z);
            if (supType === 'PINNED') sMesh.rotation.y = Math.PI / 4;
            sMesh.userData.entity = {
                type: 'Support Node',
                id: sn.id,
                support: supType || 'PENDING',
                coords: sn.x + ', ' + sn.y + ', ' + sn.z + ' ' + Geometry.unitShort(project.lengthUnit),
                grid: sn.gridLabel,
                level: sn.levelName
            };
            ThreePreview.groups.supports.add(sMesh);
            ThreePreview.pickables.push(sMesh);
        });

        // 6. Clickable Node spheres (compact dots so they never overlap adjacent members)
        var nodeR = Math.max(0.05, Math.min(0.095, span * 0.0024));
        var nodeGeom = new THREE.SphereGeometry(nodeR, 10, 10);
        var nodeMat = new THREE.MeshBasicMaterial({ color: 0xe2e8f0 });
        model.nodes.forEach(function (n) {
            if (n.kind === 'mesh') return; // skip dense slab interior dots for crispness
            var np = nodePos[n.id];
            var dot = new THREE.Mesh(nodeGeom, nodeMat.clone());
            dot.position.set(np.x, np.y, np.z);
            dot.userData.origColor = 0xe2e8f0;
            var nodeToM = (project.lengthUnit === 'MILLIMETER') ? 0.001 : 1.0;
            dot.userData.entity = {
                type: 'Node',
                id: n.id,
                nodeKey: Geometry.coordKey(n.x * nodeToM, n.y * nodeToM, n.z * nodeToM, 4),
                coords: n.x + ', ' + n.y + ', ' + n.z + ' ' + Geometry.unitShort(project.lengthUnit),
                grid: n.gridLabel || '—',
                level: n.levelName || '—',
                support: n.isSupport ? (supType || 'Support') : 'No'
            };
            if (ThreePreview.measureNodeIds && ThreePreview.measureNodeIds[n.id]) {
                dot.material.color.setHex(0x2dd4bf);
            } else if (ThreePreview.pickedNodeIds && ThreePreview.pickedNodeIds[n.id]) {
                dot.material.color.setHex(COLORS.highlight);
            }
            if (ThreePreview.state.interactionMode === 'pick_nodes' || ThreePreview.state.interactionMode === 'measure' || ThreePreview.state.interactionMode === 'select_node' || ThreePreview.state.interactionMode === 'pick_beam' || ThreePreview.state.interactionMode === 'ortho_beam') {
                var isHi = (ThreePreview.pickedNodeIds && ThreePreview.pickedNodeIds[n.id]) || (ThreePreview.measureNodeIds && ThreePreview.measureNodeIds[n.id]);
                var sc = isHi ? 1.55 : 1.2;
                dot.scale.set(sc, sc, sc);
            }
            ThreePreview.groups.nodes.add(dot);
            ThreePreview.pickables.push(dot);
        });

        // Prune any selected keys that no longer exist after deletion/regeneration
        var aliveKeys = Object.create(null);
        model.members.forEach(function (m) { if (m.geomKey) aliveKeys[m.geomKey] = true; });
        (model.plates || []).forEach(function (pl) { if (pl.geomKey) aliveKeys[pl.geomKey] = true; });
        Object.keys(ThreePreview.selectedKeys).forEach(function (k) {
            if (!aliveKeys[k]) {
                delete ThreePreview.selectedKeys[k];
                delete ThreePreview.selectedMap[k];
            }
        });

        rebuildMeasureVisual();
        ThreePreview.rebuildWindVisual();
        ThreePreview.syncClipBounds();
        ThreePreview.applyClipPlanes(true);
        ThreePreview.applyVisibility();
        if (!preserveCamera) {
            ThreePreview.setView('iso');
        } else {
            ThreePreview.render();
        }
        notifyMultiSelect();
    };

    ThreePreview.getSelectedItems = function () {
        return Object.keys(ThreePreview.selectedKeys)
            .map(function (k) { return ThreePreview.selectedMap[k]; })
            .filter(Boolean);
    };

    ThreePreview.getSelectedMembers = function () {
        return ThreePreview.getSelectedItems().filter(function (it) { return it.type === 'Member'; });
    };

    ThreePreview.getSelectedPlates = function () {
        return ThreePreview.getSelectedItems().filter(function (it) { return it.type === 'Plate'; });
    };

    ThreePreview.getSelectedNodes = function () {
        var map = ThreePreview.selectedNodeMap || {};
        return Object.keys(map).map(function (k) { return map[k]; }).filter(Boolean);
    };

    ThreePreview.clearSelection = function () {
        ThreePreview.selectedKeys = {};
        ThreePreview.selectedMap = {};
        ThreePreview.selectedNodeIds = {};
        ThreePreview.selectedNodeMap = {};
        ThreePreview.selectedHighlight = null;
        refreshAllSelectionColors();
        notifyMultiSelect();
    };

    ThreePreview.selectMembersByFilter = function (predicate) {
        ThreePreview.selectedKeys = {};
        ThreePreview.selectedMap = {};
        ThreePreview.pickables.forEach(function (obj) {
            var ent = obj.userData && obj.userData.entity;
            if (ent && ent.type === 'Member' && ent.geomKey && obj.visible && obj.parent.visible && predicate(ent)) {
                ThreePreview.selectedKeys[ent.geomKey] = true;
                ThreePreview.selectedMap[ent.geomKey] = ent;
            }
        });
        refreshAllSelectionColors();
        notifyMultiSelect();
    };

    ThreePreview.selectEntitiesByKeys = function (keyMap) {
        ThreePreview.selectedKeys = {};
        ThreePreview.selectedMap = {};
        ThreePreview.pickables.forEach(function (obj) {
            var ent = obj.userData && obj.userData.entity;
            if (ent && (ent.type === 'Member' || ent.type === 'Plate') && ent.geomKey && keyMap[ent.geomKey]) {
                ThreePreview.selectedKeys[ent.geomKey] = true;
                ThreePreview.selectedMap[ent.geomKey] = ent;
            }
        });
        refreshAllSelectionColors();
        notifyMultiSelect();
    };

    ThreePreview.selectAllPlates = function () {
        ThreePreview.selectedKeys = {};
        ThreePreview.selectedMap = {};
        ThreePreview.pickables.forEach(function (obj) {
            var ent = obj.userData && obj.userData.entity;
            if (ent && ent.type === 'Plate' && ent.geomKey && obj.visible && obj.parent.visible) {
                ThreePreview.selectedKeys[ent.geomKey] = true;
                ThreePreview.selectedMap[ent.geomKey] = ent;
            }
        });
        refreshAllSelectionColors();
        notifyMultiSelect();
    };

    ThreePreview.applyVisibility = function () {
        var v = ThreePreview.state.visibility;
        if (ThreePreview.groups.columns) ThreePreview.groups.columns.visible = v.columns;
        if (ThreePreview.groups.main_beams) ThreePreview.groups.main_beams.visible = v.main_beams;
        if (ThreePreview.groups.sec_beams) ThreePreview.groups.sec_beams.visible = v.sec_beams;
        if (ThreePreview.groups.add_beams) ThreePreview.groups.add_beams.visible = v.add_beams;
        if (ThreePreview.groups.slabs) ThreePreview.groups.slabs.visible = v.slabs;
        if (ThreePreview.groups.supports) ThreePreview.groups.supports.visible = v.supports;
        if (ThreePreview.groups.grid) ThreePreview.groups.grid.visible = v.grid;
        if (ThreePreview.groups.levels) ThreePreview.groups.levels.visible = v.levels;
        if (ThreePreview.groups.axes) ThreePreview.groups.axes.visible = (v.axes !== false);
        if (ThreePreview.groups.wind) ThreePreview.groups.wind.visible = (v.wind !== false && ThreePreview.state.windDirection !== 'off');
        ThreePreview.render();
    };

    ThreePreview.setWindDirection = function (dir) {
        var allowed = ['off', '+X', '-X', '+Z', '-Z'];
        ThreePreview.state.windDirection = allowed.indexOf(dir) !== -1 ? dir : 'off';
        ThreePreview.rebuildWindVisual();
        ThreePreview.applyVisibility();
    };

    ThreePreview.rebuildWindVisual = function () {
        var g = ThreePreview.groups.wind;
        if (!g) return;
        disposeGroup(g);
        var dir = ThreePreview.state.windDirection;
        if (!dir || dir === 'off' || !ThreePreview.lastModel) return;
        var model = ThreePreview.lastModel.result && ThreePreview.lastModel.result.model;
        var proj = ThreePreview.lastModel.project;
        if (!model || !model.nodes || model.nodes.length === 0) return;

        var scaleToM = (proj && proj.lengthUnit === 'MILLIMETER') ? 0.001 : 1.0;
        var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
        model.nodes.forEach(function (n) {
            var x = n.x * scaleToM, y = n.y * scaleToM, z = n.z * scaleToM;
            if (x < minX) minX = x; if (x > maxX) maxX = x;
            if (y < minY) minY = y; if (y > maxY) maxY = y;
            if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
        });
        var glM = minY;
        var wSum = model.windSummary;
        if (wSum && wSum.dims && isFinite(wSum.dims.glM)) {
            glM = Math.max(minY, Math.min(maxY - 0.5, wSum.dims.glM));
        }
        var lenX = Math.max(0.5, maxX - minX);
        var lenZ = Math.max(0.5, maxZ - minZ);
        var hY = Math.max(0.5, maxY - glM);
        var midX = (minX + maxX) * 0.5;
        var midY = (glM + maxY) * 0.5;
        var midZ = (minZ + maxZ) * 0.5;

        // Translucent windward & leeward face highlights with crisp border edges
        function addFacePlane(w, h, pos, rotY, colorHex, opacity) {
            var pg = new THREE.PlaneGeometry(w, h);
            var pm = new THREE.MeshBasicMaterial({ color: colorHex, transparent: true, opacity: opacity, side: THREE.DoubleSide, depthWrite: false });
            var mesh = new THREE.Mesh(pg, pm);
            mesh.position.set(pos[0], pos[1], pos[2]);
            mesh.rotation.y = rotY;
            g.add(mesh);
            var eg = new THREE.EdgesGeometry(pg);
            var em = new THREE.LineBasicMaterial({ color: colorHex, transparent: true, opacity: Math.min(0.95, opacity + 0.5) });
            var border = new THREE.LineSegments(eg, em);
            border.position.set(pos[0], pos[1], pos[2]);
            border.rotation.y = rotY;
            g.add(border);
        }

        function addArrow(origin, vec, length, colorHex) {
            var nv = new THREE.Vector3(vec[0], vec[1], vec[2]).normalize();
            var orig = new THREE.Vector3(origin[0], origin[1], origin[2]);
            var shaftLen = Math.max(0.55, length * 0.68);
            var headLen = Math.max(0.35, length * 0.32);
            var headR = Math.max(0.24, length * 0.16);
            var mat = new THREE.MeshBasicMaterial({ color: colorHex });
            var cyl = new THREE.Mesh(new THREE.CylinderGeometry(headR * 0.36, headR * 0.36, shaftLen, 8), mat);
            var cone = new THREE.Mesh(new THREE.ConeGeometry(headR, headLen, 10), mat);
            var q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), nv);
            cyl.quaternion.copy(q);
            cone.quaternion.copy(q);
            cyl.position.copy(orig).addScaledVector(nv, shaftLen * 0.5);
            cone.position.copy(orig).addScaledVector(nv, shaftLen + headLen * 0.5);
            g.add(cyl);
            g.add(cone);
        }

        var arrowLen = Math.max(2.2, Math.min(lenX, lenZ) * 0.35);
        var gap = Math.max(0.4, arrowLen * 0.22);
        var wwCol = 0x0284c7; // Sky blue (windward pressure)
        var lwCol = 0xe11d48; // Rose (leeward suction)
        var swCol = 0xd97706; // Amber (side suction)
        var rows = Math.max(2, Math.min(4, Math.round(hY / 3.2)));

        var i, j, py, px, pz;
        if (dir === '+X' || dir === '-X') {
            var signX = (dir === '+X') ? 1 : -1;
            var wwX = signX > 0 ? minX : maxX;
            var lwX = signX > 0 ? maxX : minX;
            addFacePlane(lenZ, hY, [wwX - signX * 0.12, midY, midZ], Math.PI / 2, wwCol, 0.24);
            addFacePlane(lenZ, hY, [lwX + signX * 0.12, midY, midZ], Math.PI / 2, lwCol, 0.18);
            addFacePlane(lenX, hY, [midX, midY, minZ - 0.12], 0, swCol, 0.12);
            addFacePlane(lenX, hY, [midX, midY, maxZ + 0.12], 0, swCol, 0.12);
            var colsZ = Math.max(2, Math.min(5, Math.round(lenZ / 4.5)));
            for (i = 0; i < rows; i++) {
                py = glM + hY * ((i + 0.5) / rows);
                var lenScale = 0.72 + 0.45 * (i / Math.max(1, rows - 1));
                for (j = 0; j < colsZ; j++) {
                    pz = minZ + lenZ * ((j + 0.5) / colsZ);
                    addArrow([wwX - signX * (arrowLen * lenScale + gap), py, pz], [signX, 0, 0], arrowLen * lenScale, wwCol);
                    addArrow([lwX + signX * gap, py, pz], [signX, 0, 0], arrowLen * 0.55 * lenScale, lwCol);
                }
            }
        } else {
            var signZ = (dir === '+Z') ? 1 : -1;
            var wwZ = signZ > 0 ? minZ : maxZ;
            var lwZ = signZ > 0 ? maxZ : minZ;
            addFacePlane(lenX, hY, [midX, midY, wwZ - signZ * 0.12], 0, wwCol, 0.24);
            addFacePlane(lenX, hY, [midX, midY, lwZ + signZ * 0.12], 0, lwCol, 0.18);
            addFacePlane(lenZ, hY, [minX - 0.12, midY, midZ], Math.PI / 2, swCol, 0.12);
            addFacePlane(lenZ, hY, [maxX + 0.12, midY, midZ], Math.PI / 2, swCol, 0.12);
            var colsX = Math.max(2, Math.min(6, Math.round(lenX / 5.0)));
            for (i = 0; i < rows; i++) {
                py = glM + hY * ((i + 0.5) / rows);
                var lenScaleZ = 0.72 + 0.45 * (i / Math.max(1, rows - 1));
                for (j = 0; j < colsX; j++) {
                    px = minX + lenX * ((j + 0.5) / colsX);
                    addArrow([px, py, wwZ - signZ * (arrowLen * lenScaleZ + gap)], [0, 0, signZ], arrowLen * lenScaleZ, wwCol);
                    addArrow([px, py, lwZ + signZ * gap], [0, 0, signZ], arrowLen * 0.55 * lenScaleZ, lwCol);
                }
            }
        }
    };

    ThreePreview.clearBeamNodes = function () {
        ThreePreview.beamNodes = [];
        ThreePreview.beamNodeIds = {};
        if (ThreePreview.groups.beam_pick) disposeGroup(ThreePreview.groups.beam_pick);
        refreshAllSelectionColors();
        notifyBeamNodes();
    };

    ThreePreview.getBeamNodes = function () {
        return (ThreePreview.beamNodes || []).slice();
    };

    ThreePreview.clearPickedNodes = function () {
        ThreePreview.pickedNodes = [];
        ThreePreview.pickedNodeIds = {};
        refreshAllSelectionColors();
        notifyPickNodes();
    };

    ThreePreview.getPickedNodes = function () {
        return (ThreePreview.pickedNodes || []).slice();
    };

    ThreePreview.clearMeasure = function () {
        ThreePreview.measureNodes = [];
        ThreePreview.measureNodeIds = {};
        if (ThreePreview.groups.measure) disposeGroup(ThreePreview.groups.measure);
        ThreePreview.labelsData.measure = null;
        if (ThreePreview.onMeasureCallback) ThreePreview.onMeasureCallback(null);
        refreshAllSelectionColors();
    };

    ThreePreview.hasMeasure = function () {
        return Boolean(ThreePreview.measureNodes && ThreePreview.measureNodes.length > 0);
    };

    ThreePreview.setInteractionMode = function (mode) {
        var allowed = ['inspect', 'multi', 'select_node', 'delete', 'delete_slab', 'pick_nodes', 'pick_beam', 'ortho_beam', 'measure'];
        ThreePreview.state.interactionMode = allowed.indexOf(mode) !== -1 ? mode : 'inspect';
        clearHoverHighlight();
        if (ThreePreview.container) {
            ThreePreview.container.classList.toggle('delete-mode', ThreePreview.state.interactionMode === 'delete' || ThreePreview.state.interactionMode === 'delete_slab');
            ThreePreview.container.classList.toggle('multi-mode', ThreePreview.state.interactionMode === 'multi' || ThreePreview.state.interactionMode === 'select_node' || ThreePreview.state.interactionMode === 'pick_nodes' || ThreePreview.state.interactionMode === 'pick_beam' || ThreePreview.state.interactionMode === 'ortho_beam' || ThreePreview.state.interactionMode === 'measure');
        }
        refreshAllSelectionColors();
    };

    ThreePreview.setMode = function (mode) {
        ThreePreview.state.mode = mode;
        if (ThreePreview.lastModel) {
            ThreePreview.updateModel(ThreePreview.lastModel.project, ThreePreview.lastModel.result, true);
        }
    };

    // Tekla-style 3D Clip Box (hardware GPU clipping planes across X, Y, Z)
    var CLIP_TARGET_GROUPS = ['columns', 'main_beams', 'sec_beams', 'add_beams', 'slabs', 'supports', 'nodes', 'grid', 'levels'];

    function isPointInClip(pt, eps) {
        var c = ThreePreview.clip;
        if (!c || !c.enabled || !pt) return true;
        var e = eps || 0;
        return pt.x >= c.xMin - e && pt.x <= c.xMax + e &&
               pt.y >= c.yMin - e && pt.y <= c.yMax + e &&
               pt.z >= c.zMin - e && pt.z <= c.zMax + e;
    }

    function ensureClipPlanes() {
        var c = ThreePreview.clip;
        if (!c._planes) {
            c._planes = [
                new THREE.Plane(new THREE.Vector3(1, 0, 0), 0),
                new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0),
                new THREE.Plane(new THREE.Vector3(0, 1, 0), 0),
                new THREE.Plane(new THREE.Vector3(0, -1, 0), 0),
                new THREE.Plane(new THREE.Vector3(0, 0, 1), 0),
                new THREE.Plane(new THREE.Vector3(0, 0, -1), 0)
            ];
        }
        return c._planes;
    }

    function rebuildClipBoxVisual() {
        var g = ThreePreview.groups.clip_box;
        if (!g) return;
        disposeGroup(g);
        var c = ThreePreview.clip;
        if (!c.enabled || !c.showBox) return;
        var dx = Math.max(0.05, c.xMax - c.xMin);
        var dy = Math.max(0.05, c.yMax - c.yMin);
        var dz = Math.max(0.05, c.zMax - c.zMin);
        var bg = new THREE.BoxGeometry(dx, dy, dz);
        var eg = new THREE.EdgesGeometry(bg);
        bg.dispose();
        var em = new THREE.LineBasicMaterial({ color: 0x0284c7, transparent: true, opacity: 0.85, depthTest: true });
        var box = new THREE.LineSegments(eg, em);
        box.position.set((c.xMin + c.xMax) * 0.5, (c.yMin + c.yMax) * 0.5, (c.zMin + c.zMax) * 0.5);
        g.add(box);
    }

    ThreePreview.syncClipBounds = function () {
        var b = ThreePreview.bounds;
        var c = ThreePreview.clip;
        if (!b) return;
        var padXZ = 0.6, padY = 0.4;
        var nMinX = b.minX - padXZ, nMaxX = b.maxX + padXZ;
        var nMinY = b.minY - padY,  nMaxY = b.maxY + padY;
        var nMinZ = b.minZ - padXZ, nMaxZ = b.maxZ + padXZ;
        var boundsChanged = (Math.abs(c.baseMinX - nMinX) > 0.01 || Math.abs(c.baseMaxX - nMaxX) > 0.01 ||
                             Math.abs(c.baseMinY - nMinY) > 0.01 || Math.abs(c.baseMaxY - nMaxY) > 0.01 ||
                             Math.abs(c.baseMinZ - nMinZ) > 0.01 || Math.abs(c.baseMaxZ - nMaxZ) > 0.01);
        c.baseMinX = nMinX; c.baseMaxX = nMaxX;
        c.baseMinY = nMinY; c.baseMaxY = nMaxY;
        c.baseMinZ = nMinZ; c.baseMaxZ = nMaxZ;
        if (!c.enabled || (c.xMax <= c.xMin) || boundsChanged && !c._userAdjusted) {
            c.xMin = nMinX; c.xMax = nMaxX;
            c.yMin = nMinY; c.yMax = nMaxY;
            c.zMin = nMinZ; c.zMax = nMaxZ;
        } else {
            c.xMin = Math.max(nMinX, Math.min(nMaxX - 0.1, c.xMin));
            c.xMax = Math.max(c.xMin + 0.1, Math.min(nMaxX, c.xMax));
            c.yMin = Math.max(nMinY, Math.min(nMaxY - 0.1, c.yMin));
            c.yMax = Math.max(c.yMin + 0.1, Math.min(nMaxY, c.yMax));
            c.zMin = Math.max(nMinZ, Math.min(nMaxZ - 0.1, c.zMin));
            c.zMax = Math.max(c.zMin + 0.1, Math.min(nMaxZ, c.zMax));
        }
        if (ThreePreview.onClipBoundsChange) ThreePreview.onClipBoundsChange(c);
    };

    ThreePreview.applyClipPlanes = function (forceMatRefresh) {
        var c = ThreePreview.clip;
        var planes = ensureClipPlanes();
        planes[0].constant = -c.xMin;
        planes[1].constant =  c.xMax;
        planes[2].constant = -c.yMin;
        planes[3].constant =  c.yMax;
        planes[4].constant = -c.zMin;
        planes[5].constant =  c.zMax;

        var activeList = c.enabled ? planes : [];
        var toggled = (c._activeOnMats !== c.enabled) || Boolean(forceMatRefresh);
        if (toggled) {
            c._activeOnMats = c.enabled;
            var seen = typeof Set !== 'undefined' ? new Set() : null;
            CLIP_TARGET_GROUPS.forEach(function (gk) {
                var grp = ThreePreview.groups[gk];
                if (!grp) return;
                grp.traverse(function (obj) {
                    if (!obj.material) return;
                    var mats = Array.isArray(obj.material) ? obj.material : [obj.material];
                    mats.forEach(function (m) {
                        if (!m) return;
                        if (seen) { if (seen.has(m)) return; seen.add(m); }
                        m.clippingPlanes = activeList;
                        m.needsUpdate = true;
                    });
                });
            });
        }
        rebuildClipBoxVisual();
        ThreePreview.render();
    };

    ThreePreview.setClip = function (patch, userAdjusted) {
        var c = ThreePreview.clip;
        if (patch && typeof patch === 'object') {
            Object.keys(patch).forEach(function (k) {
                if (k !== '_planes' && k !== '_activeOnMats') c[k] = patch[k];
            });
        }
        if (userAdjusted !== undefined) c._userAdjusted = userAdjusted;
        if (c.xMin > c.xMax - 0.1) c.xMax = c.xMin + 0.1;
        if (c.yMin > c.yMax - 0.1) c.yMax = c.yMin + 0.1;
        if (c.zMin > c.zMax - 0.1) c.zMax = c.zMin + 0.1;
        ThreePreview.applyClipPlanes(false);
    };

    ThreePreview.resetClip = function (keepEnabled) {
        var c = ThreePreview.clip;
        c.enabled = Boolean(keepEnabled);
        c._userAdjusted = false;
        c.xMin = c.baseMinX; c.xMax = c.baseMaxX;
        c.yMin = c.baseMinY; c.yMax = c.baseMaxY;
        c.zMin = c.baseMinZ; c.zMax = c.baseMaxZ;
        ThreePreview.applyClipPlanes(false);
    };

    ThreePreview.setView = function (view) {
        var b = ThreePreview.bounds;
        if (!b) return;
        ThreePreview.orbit.target = { x: b.center.x, y: b.center.y, z: b.center.z };
        var r = Math.max(12, b.span * 1.48);
        if (view === 'iso' || view === 'fit') {
            ThreePreview.orbit.theta = Math.PI * 0.24;
            ThreePreview.orbit.phi = Math.PI * 0.34;
            ThreePreview.orbit.radius = r;
        } else if (view === 'top') {
            ThreePreview.orbit.theta = 0;
            ThreePreview.orbit.phi = 0.06;
            ThreePreview.orbit.radius = r * 1.05;
        } else if (view === 'front') {
            ThreePreview.orbit.theta = 0;
            ThreePreview.orbit.phi = Math.PI / 2;
            ThreePreview.orbit.radius = r * 1.05;
        } else if (view === 'side') {
            ThreePreview.orbit.theta = Math.PI / 2;
            ThreePreview.orbit.phi = Math.PI / 2;
            ThreePreview.orbit.radius = r * 1.05;
        }
        updateCamera();
    };

    ThreePreview.findAndFocusEntity = function (kind, rawId) {
        var id = parseInt(rawId, 10);
        if (!isFinite(id) || id <= 0) return { ok: false, message: 'Enter a valid numeric ID.' };
        if (!ThreePreview.pickables || !ThreePreview.lastModel || !ThreePreview.lastModel.result) {
            return { ok: false, message: 'Generate the 3D model first.' };
        }
        var targetType = (kind === 'node') ? 'Node' : ((kind === 'slab' || kind === 'plate') ? 'Plate' : 'Member');
        var found = null;
        for (var i = 0; i < ThreePreview.pickables.length; i++) {
            var obj = ThreePreview.pickables[i];
            var ent = obj && obj.userData && obj.userData.entity;
            if (!ent) continue;
            if (Number(ent.id) !== id) continue;
            if (targetType === 'Node' && (ent.type === 'Node' || ent.type === 'Support Node')) { found = obj; break; }
            if (targetType === 'Plate' && ent.type === 'Plate') { found = obj; break; }
            if (targetType === 'Member' && ent.type === 'Member') {
                if (kind === 'column' && ent.kind !== 'column') continue;
                if (kind === 'beam' && ent.kind === 'column') continue;
                found = obj; break;
            }
        }
        if (!found) {
            return { ok: false, message: kind.toUpperCase() + ' #' + id + ' not found in current 3D model.' };
        }
        var e = found.userData.entity;
        // Center camera target smoothly onto found object
        var box = new THREE.Box3().setFromObject(found);
        var center = new THREE.Vector3();
        box.getCenter(center);
        ThreePreview.orbit.target = { x: center.x, y: center.y, z: center.z };
        if (ThreePreview.bounds && ThreePreview.bounds.span) {
            ThreePreview.orbit.radius = Math.min(ThreePreview.orbit.radius, Math.max(8, ThreePreview.bounds.span * 0.65));
        }
        updateCamera();

        // Clear prior selection and highlight the found item in bright green (#027502)
        ThreePreview.selectedKeys = {};
        ThreePreview.selectedMap = {};
        ThreePreview.selectedNodeIds = {};
        ThreePreview.selectedHighlight = null;

        if (e.type === 'Node' || e.type === 'Support Node') {
            ThreePreview.selectedNodeIds[e.id] = true;
            if (ThreePreview.groups && ThreePreview.groups.nodes) ThreePreview.groups.nodes.visible = true;
        } else if (e.geomKey && (e.type === 'Member' || e.type === 'Plate')) {
            ThreePreview.selectedKeys[e.geomKey] = true;
            ThreePreview.selectedMap[e.geomKey] = e;
            // Ensure the target member/plate layer is visible so the highlight actually shows
            if (e.type === 'Plate' && ThreePreview.state.visibility) ThreePreview.state.visibility.slabs = true;
            if (e.type === 'Member' && ThreePreview.state.visibility) {
                if (e.kind === 'column') ThreePreview.state.visibility.columns = true;
                else if (e.kind === 'secondary_beam') ThreePreview.state.visibility.sec_beams = true;
                else if (e.kind === 'additional_beam') ThreePreview.state.visibility.add_beams = true;
                else ThreePreview.state.visibility.main_beams = true;
            }
        }
        ThreePreview.selectedHighlight = { obj: found };
        if (found.material && found.material.color) {
            found.material.color.setHex(COLORS.highlight);
        }
        if (e.type === 'Plate' && found.material) {
            found.material.opacity = 0.78;
        }
        ThreePreview.applyVisibility();
        refreshAllSelectionColors();
        notifyMultiSelect();
        if (ThreePreview.onSelectCallback) ThreePreview.onSelectCallback(e);
        return { ok: true, entity: e };
    };

    ThreePreview.captureSnapshot = function () {
        try {
            if (!ThreePreview.initialized || !ThreePreview.renderer || !ThreePreview.scene || !ThreePreview.camera) return null;
            ThreePreview.renderer.render(ThreePreview.scene, ThreePreview.camera);
            return ThreePreview.renderer.domElement.toDataURL('image/png');
        } catch (e) {
            return null;
        }
    };

    global.ThreePreview = ThreePreview;
})(typeof window !== 'undefined' ? window : globalThis);
