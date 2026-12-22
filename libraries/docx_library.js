/*
 * docx_library.js — Standalone, Zero-Dependency Pure-JS DOCX / ZIP Parser
 * Works 100% offline under file:// in Microsoft Edge, Google Chrome, and Node.js.
 * Supports ZIP Stored (method 0) and Deflate (method 8) using DecompressionStream
 * with a built-in pure-JS RFC 1951 Inflate fallback.
 */
(function (global) {
    'use strict';

    // Pure-JS RFC 1951 Inflate (fallback when DecompressionStream is unavailable)
    function inflateRawJS(data) {
        var pos = 0;
        var bitBuf = 0;
        var bitLen = 0;
        var out = [];

        function bits(n) {
            while (bitLen < n) {
                if (pos >= data.length) {
                    throw new Error('Unexpected end of deflate stream');
                }
                bitBuf |= data[pos++] << bitLen;
                bitLen += 8;
            }
            var val = bitBuf & ((1 << n) - 1);
            bitBuf >>>= n;
            bitLen -= n;
            return val;
        }

        function buildTree(lengths) {
            var maxLen = 0;
            for (var i = 0; i < lengths.length; i++) {
                if (lengths[i] > maxLen) maxLen = lengths[i];
            }
            var counts = new Int32Array(maxLen + 1);
            for (var i = 0; i < lengths.length; i++) {
                if (lengths[i] > 0) counts[lengths[i]]++;
            }
            var nextCode = new Int32Array(maxLen + 1);
            var code = 0;
            for (var b = 1; b <= maxLen; b++) {
                code = (code + counts[b - 1]) << 1;
                nextCode[b] = code;
            }
            var root = {};
            for (var sym = 0; sym < lengths.length; sym++) {
                var len = lengths[sym];
                if (len === 0) continue;
                var c = nextCode[len]++;
                var node = root;
                for (var k = len - 1; k >= 0; k--) {
                    var bit = (c >>> k) & 1;
                    if (!node[bit]) node[bit] = {};
                    node = node[bit];
                }
                node.sym = sym;
            }
            return root;
        }

        function decodeSym(tree) {
            var node = tree;
            while (node.sym === undefined) {
                var b = bits(1);
                node = node[b];
                if (!node) throw new Error('Invalid Huffman code in deflate stream');
            }
            return node.sym;
        }

        var lenBase = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
        var lenExtra = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
        var distBase = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
        var distExtra = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
        var clOrder = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];

        var fixedLit = null;
        var fixedDist = null;

        function getFixedTrees() {
            if (!fixedLit) {
                var ll = new Array(288);
                for (var i = 0; i <= 143; i++) ll[i] = 8;
                for (var i = 144; i <= 255; i++) ll[i] = 9;
                for (var i = 256; i <= 279; i++) ll[i] = 7;
                for (var i = 280; i <= 287; i++) ll[i] = 8;
                var dl = new Array(32);
                for (var i = 0; i < 32; i++) dl[i] = 5;
                fixedLit = buildTree(ll);
                fixedDist = buildTree(dl);
            }
            return { lit: fixedLit, dist: fixedDist };
        }

        var bfinal = 0;
        while (!bfinal) {
            bfinal = bits(1);
            var btype = bits(2);
            if (btype === 0) {
                bitBuf = 0;
                bitLen = 0;
                var len = data[pos] | (data[pos + 1] << 8);
                pos += 4; // skip LEN and NLEN
                for (var i = 0; i < len; i++) {
                    out.push(data[pos++]);
                }
            } else if (btype === 1 || btype === 2) {
                var litTree, distTree;
                if (btype === 1) {
                    var ft = getFixedTrees();
                    litTree = ft.lit;
                    distTree = ft.dist;
                } else {
                    var hlit = bits(5) + 257;
                    var hdist = bits(5) + 1;
                    var hclen = bits(4) + 4;
                    var clLengths = new Array(19).fill(0);
                    for (var i = 0; i < hclen; i++) {
                        clLengths[clOrder[i]] = bits(3);
                    }
                    var clTree = buildTree(clLengths);
                    var lengths = [];
                    while (lengths.length < hlit + hdist) {
                        var s = decodeSym(clTree);
                        if (s < 16) {
                            lengths.push(s);
                        } else if (s === 16) {
                            var rep = bits(2) + 3;
                            var prev = lengths[lengths.length - 1] || 0;
                            for (var r = 0; r < rep; r++) lengths.push(prev);
                        } else if (s === 17) {
                            var rep = bits(3) + 3;
                            for (var r = 0; r < rep; r++) lengths.push(0);
                        } else if (s === 18) {
                            var rep = bits(7) + 11;
                            for (var r = 0; r < rep; r++) lengths.push(0);
                        }
                    }
                    litTree = buildTree(lengths.slice(0, hlit));
                    distTree = buildTree(lengths.slice(hlit));
                }
                while (true) {
                    var sym = decodeSym(litTree);
                    if (sym < 256) {
                        out.push(sym);
                    } else if (sym === 256) {
                        break;
                    } else {
                        var li = sym - 257;
                        var length = lenBase[li] + bits(lenExtra[li]);
                        var di = decodeSym(distTree);
                        var dist = distBase[di] + bits(distExtra[di]);
                        var start = out.length - dist;
                        for (var k = 0; k < length; k++) {
                            out.push(out[start + k]);
                        }
                    }
                }
            } else {
                throw new Error('Invalid deflate block type: ' + btype);
            }
        }
        return new Uint8Array(out);
    }

    async function inflateRaw(data) {
        if (typeof DecompressionStream !== 'undefined') {
            try {
                var ds = new DecompressionStream('deflate-raw');
                var writer = ds.writable.getWriter();
                writer.write(data);
                writer.close();
                var chunks = [];
                var reader = ds.readable.getReader();
                var total = 0;
                while (true) {
                    var res = await reader.read();
                    if (res.done) break;
                    chunks.push(res.value);
                    total += res.value.length;
                }
                var merged = new Uint8Array(total);
                var off = 0;
                for (var i = 0; i < chunks.length; i++) {
                    merged.set(chunks[i], off);
                    off += chunks[i].length;
                }
                return merged;
            } catch (e) {
                return inflateRawJS(data);
            }
        }
        return inflateRawJS(data);
    }

    function readU16(bytes, offset) {
        return bytes[offset] | (bytes[offset + 1] << 8);
    }

    function readU32(bytes, offset) {
        return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
    }

    function decodeUtf8(bytes) {
        if (typeof TextDecoder !== 'undefined') {
            return new TextDecoder('utf-8').decode(bytes);
        }
        var s = '';
        for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
        return decodeURIComponent(escape(s));
    }

    // Read ZIP entries from ArrayBuffer (uses End of Central Directory so Data Descriptors work too)
    function listZipEntries(arrayBuffer) {
        var bytes = new Uint8Array(arrayBuffer);
        // Find EOCD signature 0x06054b50 from end
        var eocdOffset = -1;
        var minOff = Math.max(0, bytes.length - 65557);
        for (var i = bytes.length - 22; i >= minOff; i--) {
            if (readU32(bytes, i) === 0x06054b50) {
                eocdOffset = i;
                break;
            }
        }
        if (eocdOffset === -1) {
            throw new Error('Not a valid .docx / ZIP archive (End of Central Directory not found).');
        }
        var cdCount = readU16(bytes, eocdOffset + 10);
        var cdOffset = readU32(bytes, eocdOffset + 16);
        var entries = {};
        var ptr = cdOffset;
        for (var n = 0; n < cdCount; n++) {
            if (readU32(bytes, ptr) !== 0x02014b50) break;
            var method = readU16(bytes, ptr + 10);
            var compSize = readU32(bytes, ptr + 20);
            var nameLen = readU16(bytes, ptr + 28);
            var extraLen = readU16(bytes, ptr + 30);
            var commentLen = readU16(bytes, ptr + 32);
            var localHeaderOffset = readU32(bytes, ptr + 42);
            var name = decodeUtf8(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
            entries[name] = {
                name: name,
                method: method,
                compSize: compSize,
                localHeaderOffset: localHeaderOffset
            };
            ptr += 46 + nameLen + extraLen + commentLen;
        }
        return { bytes: bytes, entries: entries };
    }

    async function extractZipEntryText(zip, name) {
        var entry = zip.entries[name];
        if (!entry) return null;
        var b = zip.bytes;
        var lh = entry.localHeaderOffset;
        if (readU32(b, lh) !== 0x04034b50) {
            throw new Error('Corrupt ZIP local file header for ' + name);
        }
        var nameLen = readU16(b, lh + 26);
        var extraLen = readU16(b, lh + 28);
        var dataStart = lh + 30 + nameLen + extraLen;
        var compData = b.subarray(dataStart, dataStart + entry.compSize);
        var raw;
        if (entry.method === 0) {
            raw = compData;
        } else if (entry.method === 8) {
            raw = await inflateRaw(compData);
        } else {
            throw new Error('Unsupported ZIP compression method (' + entry.method + ') in .docx file.');
        }
        return decodeUtf8(raw);
    }

    function decodeXmlEntities(str) {
        return str
            .replace(/&amp;/g, '&')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/&apos;/g, "'")
            .replace(/&#(\d+);/g, function (_, dec) { return String.fromCharCode(parseInt(dec, 10)); })
            .replace(/&#x([0-9a-fA-F]+);/g, function (_, hex) { return String.fromCharCode(parseInt(hex, 16)); });
    }

    function extractParagraphText(xmlNode) {
        var parts = [];
        function walk(node) {
            if (!node) return;
            var tag = node.localName || (node.nodeName ? node.nodeName.replace(/^.*:/, '') : '');
            if (tag === 't') {
                parts.push(node.textContent || '');
            } else if (tag === 'tab') {
                parts.push('\t');
            } else if (tag === 'br' || tag === 'cr') {
                parts.push('\n');
            } else if (node.childNodes) {
                for (var i = 0; i < node.childNodes.length; i++) {
                    walk(node.childNodes[i]);
                }
            }
        }
        walk(xmlNode);
        return parts.join('');
    }

    // Parse OOXML word/document.xml into ordered blocks: paragraphs and tables
    function parseDocumentXml(xmlString) {
        var lines = [];
        var tables = [];

        if (typeof DOMParser !== 'undefined') {
            var parser = new DOMParser();
            var doc = parser.parseFromString(xmlString, 'application/xml');
            var parseErr = doc.getElementsByTagName('parsererror');
            if (parseErr && parseErr.length > 0) {
                return parseDocumentXmlRegex(xmlString);
            }
            var body = null;
            var all = doc.getElementsByTagName('*');
            for (var i = 0; i < all.length; i++) {
                var ln = all[i].localName || all[i].nodeName.replace(/^.*:/, '');
                if (ln === 'body') {
                    body = all[i];
                    break;
                }
            }
            if (!body) return parseDocumentXmlRegex(xmlString);

            for (var c = 0; c < body.childNodes.length; c++) {
                var child = body.childNodes[c];
                var tag = child.localName || (child.nodeName ? child.nodeName.replace(/^.*:/, '') : '');
                if (tag === 'p') {
                    var txt = extractParagraphText(child);
                    txt.split(/\r?\n/).forEach(function (sub) {
                        var cleaned = sub.replace(/\u00a0/g, ' ').trim();
                        if (cleaned) lines.push(cleaned);
                    });
                } else if (tag === 'tbl') {
                    var rows = [];
                    for (var r = 0; r < child.childNodes.length; r++) {
                        var rNode = child.childNodes[r];
                        var rTag = rNode.localName || (rNode.nodeName ? rNode.nodeName.replace(/^.*:/, '') : '');
                        if (rTag !== 'tr') continue;
                        var cells = [];
                        for (var k = 0; k < rNode.childNodes.length; k++) {
                            var cNode = rNode.childNodes[k];
                            var cTag = cNode.localName || (cNode.nodeName ? cNode.nodeName.replace(/^.*:/, '') : '');
                            if (cTag !== 'tc') continue;
                            var cellLines = [];
                            for (var p = 0; p < cNode.childNodes.length; p++) {
                                var pNode = cNode.childNodes[p];
                                var pTag = pNode.localName || (pNode.nodeName ? pNode.nodeName.replace(/^.*:/, '') : '');
                                if (pTag === 'p') {
                                    var ct = extractParagraphText(pNode).replace(/\u00a0/g, ' ').trim();
                                    if (ct) cellLines.push(ct);
                                }
                            }
                            cells.push(cellLines.join(' '));
                        }
                        if (cells.length > 0) {
                            rows.push(cells);
                            var rowLine = cells.filter(function (x) { return x.length > 0; }).join(' : ');
                            if (rowLine) lines.push(rowLine);
                        }
                    }
                    if (rows.length > 0) tables.push(rows);
                }
            }
            return { lines: lines, tables: tables, rawText: lines.join('\n') };
        }
        return parseDocumentXmlRegex(xmlString);
    }

    function parseDocumentXmlRegex(xmlString) {
        var lines = [];
        var tables = [];
        // Replace breaks/tabs with markers
        var s = xmlString
            .replace(/<w:tab\s*\/>/g, '\t')
            .replace(/<w:br[^>]*\/>/g, '\n');

        // Extract table rows separately if present
        var tblRegex = /<w:tbl\b[^>]*>([\s\S]*?)<\/w:tbl>/g;
        var tm;
        while ((tm = tblRegex.exec(s)) !== null) {
            var rows = [];
            var trRegex = /<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g;
            var rm;
            while ((rm = trRegex.exec(tm[1])) !== null) {
                var cells = [];
                var tcRegex = /<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g;
                var cm;
                while ((cm = tcRegex.exec(rm[1])) !== null) {
                    var tTexts = [];
                    var tRe = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g;
                    var x;
                    while ((x = tRe.exec(cm[1])) !== null) tTexts.push(decodeXmlEntities(x[1]));
                    cells.push(tTexts.join('').replace(/\u00a0/g, ' ').trim());
                }
                if (cells.length > 0) rows.push(cells);
            }
            if (rows.length > 0) tables.push(rows);
        }

        // Extract all paragraphs in document order
        var pRegex = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
        var pm;
        while ((pm = pRegex.exec(s)) !== null) {
            var inner = pm[1].replace(/<w:br[^>]*\/>/g, '\n');
            var parts = [];
            var tRegex = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|\n/g;
            var m;
            while ((m = tRegex.exec(inner)) !== null) {
                parts.push(m[1] !== undefined ? decodeXmlEntities(m[1]) : '\n');
            }
            parts.join('').split(/\r?\n/).forEach(function (line) {
                var cleaned = line.replace(/\u00a0/g, ' ').trim();
                if (cleaned) lines.push(cleaned);
            });
        }
        return { lines: lines, tables: tables, rawText: lines.join('\n') };
    }

    global.DocxLibrary = {
        parseArrayBuffer: async function (arrayBuffer) {
            var zip = listZipEntries(arrayBuffer);
            var docXml = await extractZipEntryText(zip, 'word/document.xml');
            if (!docXml) {
                throw new Error('Could not find word/document.xml inside the uploaded file. Ensure it is a valid Microsoft Word .docx file.');
            }
            var parsed = parseDocumentXml(docXml);
            // Also check headers/footers if document body is empty
            if (parsed.lines.length === 0) {
                var keys = Object.keys(zip.entries).filter(function (k) { return /^word\/(header|footer)\d*\.xml$/i.test(k); });
                for (var i = 0; i < keys.length; i++) {
                    var hx = await extractZipEntryText(zip, keys[i]);
                    if (hx) {
                        var hp = parseDocumentXml(hx);
                        parsed.lines = parsed.lines.concat(hp.lines);
                        parsed.tables = parsed.tables.concat(hp.tables);
                    }
                }
                parsed.rawText = parsed.lines.join('\n');
            }
            return parsed;
        },
        parseFile: async function (file) {
            if (!file) throw new Error('No file provided.');
            var buf = await file.arrayBuffer();
            return this.parseArrayBuffer(buf);
        },
        parseDocumentXml: parseDocumentXml,
        listZipEntries: listZipEntries,
        extractZipEntryText: extractZipEntryText,
        inflateRawJS: inflateRawJS
    };
})(typeof window !== 'undefined' ? window : globalThis);
