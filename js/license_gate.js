/*
 * license_gate.js — 100% Offline 6-Digit Monthly License Gate for RCC2STD
 * Uses the exact same salted SHA-256 PIN formula as the user's existing
 * Monthly Password Generator so one generator unlocks both tools.
 */
(function (global) {
    'use strict';

    var MASTER_LICENSE_SALT = 'EXTRACTAPDF-ENTERPRISE-PRO-SECRET-SALT-2026-v9#xK8$mQ';
    var FULL_MONTH_NAMES = [
        'JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE',
        'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'
    ];
    var UNLOCK_STORAGE_KEY = 'rcc2std_license_unlocked_month';

    // Exact pure-JS SHA-256 (100% offline, identical to ExtractaPDF Pro generator)
    function sha256Pure(ascii) {
        function rightRotate(value, amount) {
            return (value >>> amount) | (value << (32 - amount));
        }
        var mathPow = Math.pow;
        var maxWord = mathPow(2, 32);
        var i, j, result = '';
        var words = [];
        var asciiBitLength = ascii.length * 8;
        var hash = [];
        var k = [];
        var primeCounter = 0;
        var isComposite = {};
        for (var candidate = 2; primeCounter < 64; candidate++) {
            if (!isComposite[candidate]) {
                for (i = 0; i < 313; i += candidate) isComposite[i] = candidate;
                hash[primeCounter] = (mathPow(candidate, 0.5) * maxWord) | 0;
                k[primeCounter++] = (mathPow(candidate, 1 / 3) * maxWord) | 0;
            }
        }
        ascii += '\x80';
        while (ascii.length % 64 - 56) ascii += '\x00';
        for (i = 0; i < ascii.length; i++) {
            j = ascii.charCodeAt(i);
            if (j >> 8) return '';
            words[i >> 2] |= j << ((3 - i) % 4) * 8;
        }
        words[words.length] = ((asciiBitLength / maxWord) | 0);
        words[words.length] = (asciiBitLength | 0);
        for (j = 0; j < words.length;) {
            var w = words.slice(j, j += 16);
            var oldHash = hash;
            hash = hash.slice(0, 8);
            for (i = 0; i < 64; i++) {
                var w15 = w[i - 15], w2 = w[i - 2];
                var a = hash[0], e = hash[4];
                var temp1 = hash[7]
                    + (rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25))
                    + ((e & hash[5]) ^ ((~e) & hash[6]))
                    + k[i]
                    + (w[i] = (i < 16) ? w[i] : (
                        w[i - 16]
                        + (rightRotate(w15, 7) ^ rightRotate(w15, 18) ^ (w15 >>> 3))
                        + w[i - 7]
                        + (rightRotate(w2, 17) ^ rightRotate(w2, 19) ^ (w2 >>> 10))
                    ) | 0);
                var temp2 = (rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22))
                    + ((a & hash[1]) ^ (a & hash[2]) ^ (hash[1] & hash[2]));
                hash = [(temp1 + temp2) | 0].concat(hash);
                hash[4] = (hash[4] + temp1) | 0;
            }
            for (i = 0; i < 8; i++) hash[i] = (hash[i] + oldHash[i]) | 0;
        }
        for (i = 0; i < 8; i++) {
            for (j = 3; j + 1; j--) {
                var b = (hash[i] >> (j * 8)) & 255;
                result += ((b < 16) ? '0' : '') + b.toString(16);
            }
        }
        return result;
    }

    function pad2(n) {
        return n < 10 ? ('0' + n) : String(n);
    }

    function generate6DigitPin(year, month) {
        var data = MASTER_LICENSE_SALT + ':' + year + '-' + pad2(month);
        var hash = sha256Pure(data).toUpperCase();
        var num = parseInt(hash.substring(0, 8), 16);
        return String(100000 + (num % 900000));
    }

    function currentMonthToken(dateObj) {
        var d = dateObj || new Date();
        return {
            year: d.getFullYear(),
            month: d.getMonth() + 1,
            key: d.getFullYear() + '-' + pad2(d.getMonth() + 1),
            label: FULL_MONTH_NAMES[d.getMonth()] + ' ' + d.getFullYear()
        };
    }

    function isUnlockedForCurrentMonth(cur) {
        try {
            return localStorage.getItem(UNLOCK_STORAGE_KEY) === cur.key;
        } catch (e) {
            return false;
        }
    }

    function saveUnlockForCurrentMonth(cur) {
        try {
            localStorage.setItem(UNLOCK_STORAGE_KEY, cur.key);
        } catch (e) {
            // Ignore storage restriction in private browsing
        }
    }

    function mountLicenseGate() {
        var cur = currentMonthToken();
        if (isUnlockedForCurrentMonth(cur)) return;

        var appShell = document.querySelector('.app-shell');
        if (appShell) appShell.classList.add('license-locked');

        var overlay = document.createElement('div');
        overlay.id = 'license-gate-overlay';
        overlay.className = 'lg-overlay';
        overlay.innerHTML =
            '<div class="lg-card" id="lg-card" role="dialog" aria-modal="true" aria-labelledby="lg-title">' +
                '<div class="lg-header">' +
                    '<div class="lg-lock-icon" aria-hidden="true">' +
                        '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
                            '<rect x="4" y="11" width="16" height="10" rx="2"/>' +
                            '<path d="M8 11V7a4 4 0 0 1 8 0v4"/>' +
                        '</svg>' +
                    '</div>' +
                    '<div>' +
                        '<h2 id="lg-title" class="lg-title">RCC2STD</h2>' +
                        '<div class="lg-subtitle">MONTHLY LICENSE VERIFICATION</div>' +
                    '</div>' +
                '</div>' +

                '<div class="lg-period-box">' +
                    '<div class="lg-period-row">' +
                        '<span>Access Period Required:</span>' +
                        '<strong>' + cur.label + '</strong>' +
                    '</div>' +
                    '<p class="lg-period-desc">Please enter this month\'s 6-digit authorization password to unlock the workspace.</p>' +
                '</div>' +

                '<div class="lg-input-head">' +
                    '<label for="lg-pin-input">6-Digit Monthly Password</label>' +
                    '<button type="button" class="lg-paste-btn" id="lg-paste-btn">Paste from Clipboard</button>' +
                '</div>' +

                '<input type="password" inputmode="numeric" autocomplete="one-time-code" maxlength="6" id="lg-pin-input" class="lg-pin-input" placeholder="••••••" aria-label="6-Digit Monthly Password">' +

                '<div id="lg-error" class="lg-error" style="display:none;"></div>' +

                '<button type="button" id="lg-verify-btn" class="lg-verify-btn">' +
                    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
                        '<rect x="4" y="11" width="16" height="10" rx="2"/>' +
                        '<path d="M8 11V7a4 4 0 0 1 8 0v4"/>' +
                    '</svg>' +
                    '<span>Verify &amp; Unlock Tool</span>' +
                '</button>' +

                '<p class="lg-footer-note">Contact your administrator to obtain this month\'s 6-digit password.</p>' +
            '</div>';

        document.body.appendChild(overlay);

        var pinInput = document.getElementById('lg-pin-input');
        var verifyBtn = document.getElementById('lg-verify-btn');
        var pasteBtn = document.getElementById('lg-paste-btn');
        var errBox = document.getElementById('lg-error');
        var card = document.getElementById('lg-card');

        function showError(msg) {
            errBox.textContent = msg;
            errBox.style.display = 'block';
            card.classList.remove('lg-shake');
            void card.offsetWidth;
            card.classList.add('lg-shake');
        }

        function tryUnlock() {
            var liveCur = currentMonthToken();
            var entered = (pinInput.value || '').trim().replace(/\D/g, '');
            if (entered.length !== 6) {
                showError('Please enter a valid 6-digit numeric password.');
                pinInput.focus();
                return;
            }
            var expected = generate6DigitPin(liveCur.year, liveCur.month);
            if (entered === expected) {
                saveUnlockForCurrentMonth(liveCur);
                overlay.classList.add('lg-unlocked');
                if (appShell) appShell.classList.remove('license-locked');
                setTimeout(function () {
                    if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
                }, 200);
            } else {
                showError('Invalid password for ' + liveCur.label + '. Please check your 6-digit PIN.');
                pinInput.select();
                pinInput.focus();
            }
        }

        pinInput.addEventListener('input', function () {
            var cleaned = pinInput.value.replace(/\D/g, '').slice(0, 6);
            if (pinInput.value !== cleaned) pinInput.value = cleaned;
            errBox.style.display = 'none';
        });
        pinInput.addEventListener('keydown', function (e) {
            if (e.key === 'Enter') {
                e.preventDefault();
                tryUnlock();
            }
        });
        verifyBtn.addEventListener('click', tryUnlock);

        pasteBtn.addEventListener('click', function () {
            if (navigator.clipboard && navigator.clipboard.readText) {
                navigator.clipboard.readText().then(function (txt) {
                    var digits = String(txt || '').replace(/\D/g, '').slice(0, 6);
                    if (digits) {
                        pinInput.value = digits;
                        errBox.style.display = 'none';
                        pinInput.focus();
                    } else {
                        showError('No 6-digit PIN found in clipboard.');
                    }
                }).catch(function () {
                    showError('Clipboard access blocked — press Ctrl+V inside the box.');
                    pinInput.focus();
                });
            } else {
                showError('Clipboard unavailable — press Ctrl+V inside the box.');
                pinInput.focus();
            }
        });

        setTimeout(function () { pinInput.focus(); }, 60);
    }

    global.LicenseGate = {
        generate6DigitPin: generate6DigitPin,
        sha256Pure: sha256Pure,
        mount: mountLicenseGate
    };

    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', mountLicenseGate);
        } else {
            mountLicenseGate();
        }
    }
})(typeof window !== 'undefined' ? window : globalThis);
