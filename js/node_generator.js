/*
 * node_generator.js — Deduplicated Node Registry for STAAD.Pro Analytical Model
 */
(function (global) {
    'use strict';

    function NodeRegistry(startId, increment, lengthUnit) {
        this.nextId = Math.max(1, parseInt(startId, 10) || 1);
        this.increment = Math.max(1, parseInt(increment, 10) || 1);
        this.lengthUnit = lengthUnit || 'METER';
        this.decimals = lengthUnit === 'MILLIMETER' ? 1 : 4;
        this.nodes = [];
        this.byKey = Object.create(null);
        this.byId = Object.create(null);
    }

    NodeRegistry.prototype.getOrCreate = function (x, y, z, meta) {
        var rx = Geometry.round(x, this.decimals);
        var ry = Geometry.round(y, this.decimals);
        var rz = Geometry.round(z, this.decimals);
        var key = Geometry.coordKey(rx, ry, rz, this.decimals);

        if (this.byKey[key]) {
            var existing = this.byKey[key];
            if (meta && meta.isSupport) existing.isSupport = true;
            if (meta && meta.gridLabel && !existing.gridLabel) existing.gridLabel = meta.gridLabel;
            if (meta && meta.levelName && !existing.levelName) existing.levelName = meta.levelName;
            if (meta && meta.kind === 'primary') existing.kind = 'primary';
            return existing;
        }

        var node = {
            id: this.nextId,
            x: rx,
            y: ry,
            z: rz,
            key: key,
            kind: (meta && meta.kind) || 'primary', // 'primary' | 'secondary' | 'mesh'
            gridLabel: (meta && meta.gridLabel) || '',
            levelId: (meta && meta.levelId) || '',
            levelName: (meta && meta.levelName) || '',
            isSupport: Boolean(meta && meta.isSupport)
        };
        this.nextId += this.increment;
        this.nodes.push(node);
        this.byKey[key] = node;
        this.byId[node.id] = node;
        return node;
    };

    NodeRegistry.prototype.getById = function (id) {
        return this.byId[id] || null;
    };

    NodeRegistry.prototype.getSupportNodes = function () {
        return this.nodes.filter(function (n) { return n.isSupport; });
    };

    global.NodeRegistry = NodeRegistry;
})(typeof window !== 'undefined' ? window : globalThis);
