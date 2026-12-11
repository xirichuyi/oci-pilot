/**
 * Script that runs on the cloud console's "Add API key" page (as a bookmarklet, or pasted into the
 * DevTools console). It:
 *  1. generates an RSA key pair in the browser (the private key never touches the console);
 *  2. fills the public key into the "Paste a public key" box (or copies it for the user);
 *  3. watches for the configuration preview shown after "Add", checks its fingerprint is the new
 *     key's, and sends config + private key to the panel's one-time quick-import session.
 *
 * The console's markup is not a public API, so every automatic step has a manual fallback in the
 * overlay: copy the public key, paste the preview, or open the panel in a window to relay the data
 * when the console's CSP blocks direct requests.
 *
 * Plain ES2017, no dependencies. __PANEL__ / __TOKEN__ are replaced with JSON string literals.
 */
const SRC = String.raw`(function (P, T) {
  if (window.__ociPilotQi) { window.__ociPilotQi.show(); return; }

  /* ---------- md5 (OCI key fingerprints are MD5 of the DER public key) ---------- */
  function md5(bytes) {
    var K = [], S = [7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22,5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20,4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23,6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21];
    for (var i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) | 0;
    var n = bytes.length, len = ((n + 8) >> 6 << 6) + 64, m = new Uint8Array(len);
    m.set(bytes); m[n] = 0x80;
    var bits = n * 8; m[len - 8] = bits & 255; m[len - 7] = (bits >>> 8) & 255; m[len - 6] = (bits >>> 16) & 255; m[len - 5] = (bits >>> 24) & 255;
    var a0 = 0x67452301, b0 = 0xefcdab89 | 0, c0 = 0x98badcfe | 0, d0 = 0x10325476;
    for (var o = 0; o < len; o += 64) {
      var M = [];
      for (var j = 0; j < 16; j++) M[j] = m[o + j * 4] | (m[o + j * 4 + 1] << 8) | (m[o + j * 4 + 2] << 16) | (m[o + j * 4 + 3] << 24);
      var A = a0, B = b0, C = c0, D = d0;
      for (var k = 0; k < 64; k++) {
        var F, g;
        if (k < 16) { F = (B & C) | (~B & D); g = k; }
        else if (k < 32) { F = (D & B) | (~D & C); g = (5 * k + 1) % 16; }
        else if (k < 48) { F = B ^ C ^ D; g = (3 * k + 5) % 16; }
        else { F = C ^ (B | ~D); g = (7 * k) % 16; }
        F = (F + A + K[k] + M[g]) | 0; A = D; D = C; C = B;
        B = (B + ((F << S[k]) | (F >>> (32 - S[k])))) | 0;
      }
      a0 = (a0 + A) | 0; b0 = (b0 + B) | 0; c0 = (c0 + C) | 0; d0 = (d0 + D) | 0;
    }
    var out = [];
    [a0, b0, c0, d0].forEach(function (w) { for (var q = 0; q < 4; q++) out.push(((w >>> (q * 8)) & 255).toString(16).padStart(2, '0')); });
    return out.join(':');
  }
  function b64(buf) { var s = '', u = new Uint8Array(buf); for (var i = 0; i < u.length; i++) s += String.fromCharCode(u[i]); return btoa(s); }
  function pem(buf, label) { return '-----BEGIN ' + label + '-----\n' + b64(buf).replace(/(.{64})/g, '$1\n').replace(/\n$/, '') + '\n-----END ' + label + '-----\n'; }

  /* ---------- deep DOM access: same-origin iframes + open shadow roots ---------- */
  function roots() {
    var out = [];
    (function walk(r) {
      out.push(r);
      var all = r.querySelectorAll('*');
      for (var i = 0; i < all.length; i++) {
        var e = all[i];
        if (e.shadowRoot) walk(e.shadowRoot);
        if (e.tagName === 'IFRAME') { try { if (e.contentDocument) walk(e.contentDocument); } catch (_) {} }
      }
    })(document);
    return out;
  }
  function deep(sel) { var acc = []; roots().forEach(function (r) { if (r === host.shadowRoot) return; r.querySelectorAll(sel).forEach(function (e) { acc.push(e); }); }); return acc; }
  function visible(e) { return !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length); }
  function labelOf(e) {
    var t = [e.getAttribute('aria-label'), e.getAttribute('placeholder'), e.name, e.id].join(' ');
    var l = e.closest && e.closest('label'); if (l) t += ' ' + l.textContent;
    var p = e.parentElement; for (var i = 0; p && i < 4; i++, p = p.parentElement) t += ' ' + (p.getAttribute('label-hint') || p.getAttribute('aria-label') || '');
    if (e.id) { var r = e.getRootNode(); var lb = r.querySelector && r.querySelector('label[for="' + e.id + '"]'); if (lb) t += ' ' + lb.textContent; }
    return t.toLowerCase();
  }
  function setValue(el, v) {
    var w = el.ownerDocument.defaultView || window;
    var proto = el.tagName === 'TEXTAREA' ? w.HTMLTextAreaElement.prototype : w.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
    el.dispatchEvent(new w.Event('input', { bubbles: true, composed: true }));
    el.dispatchEvent(new w.Event('change', { bubbles: true, composed: true }));
  }

  /* ---------- overlay ---------- */
  var host = document.createElement('div');
  host.style.cssText = 'position:fixed;top:16px;right:16px;z-index:2147483647;';
  document.documentElement.appendChild(host);
  var sh = host.attachShadow({ mode: 'open' });
  sh.innerHTML = '<style>' +
    '.c{width:380px;max-height:calc(100vh - 32px);overflow:auto;background:#fcfbf8;color:#1f1c17;border:1px solid #d9d4c7;border-radius:14px;box-shadow:0 12px 40px rgba(0,0,0,.18);font:13px/1.55 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;padding:14px 16px}' +
    'h3{margin:0 0 8px;font-size:15px;display:flex;justify-content:space-between;align-items:center}' +
    'button{font:inherit;border:1px solid #d9d4c7;background:#fff;border-radius:8px;padding:5px 10px;cursor:pointer}' +
    'button.p{background:#2b4e9b;border-color:#2b4e9b;color:#fff}button:disabled{opacity:.5;cursor:default}' +
    'ol{margin:6px 0 10px;padding-left:18px}li{margin:2px 0}li.ok{color:#2f7a3d}li.now{font-weight:600}' +
    'textarea{width:100%;box-sizing:border-box;font:11px/1.4 ui-monospace,Menlo,monospace;border:1px solid #d9d4c7;border-radius:8px;padding:6px;resize:vertical}' +
    '.s{margin:8px 0;padding:8px 10px;border-radius:8px;background:#eef1f8}.s.e{background:#fbeceb;color:#8a2a22}.s.g{background:#e9f4ec;color:#245c30}' +
    '.row{display:flex;gap:6px;flex-wrap:wrap;margin-top:6px}.m{color:#6b665c;font-size:12px}details{margin-top:8px}summary{cursor:pointer;color:#2b4e9b}' +
    '</style><div class="c"><h3>OCI Pilot 快捷导入<button id="x" title="关闭">✕</button></h3>' +
    '<ol id="steps"><li id="s1">在浏览器里生成新的密钥对</li><li id="s2">在「添加 API 密钥」对话框选择「粘贴公共密钥」，公钥会自动填入</li><li id="s3">点击控制台里的「添加」按钮</li><li id="s4">读取「配置文件预览」并发送到面板</li></ol>' +
    '<div id="st" class="s">正在生成密钥…</div><div class="row"><button id="cp">复制公钥</button><button id="fill">重新填入公钥</button></div>' +
    '<details><summary>没自动读到配置？手动粘贴</summary><p class="m">把「配置文件预览」里的内容复制到这里：</p><textarea id="ini" rows="6" placeholder="[DEFAULT]&#10;user=ocid1.user…&#10;fingerprint=…&#10;tenancy=ocid1.tenancy…&#10;region=…"></textarea><div class="row"><button id="go" class="p">发送到面板</button></div></details>' +
    '<div id="relay" style="display:none"><p class="m">控制台页面不允许直接连接面板，改用新窗口转交：</p><div class="row"><button id="win" class="p">打开面板窗口发送</button><button id="copyData">复制导入数据</button></div><p class="m">「复制导入数据」后，粘贴到面板导入页的「粘贴导入数据」框里。</p></div>' +
    '</div>';
  var $ = function (id) { return sh.getElementById(id); };
  function status(t, kind) { var e = $('st'); e.textContent = t; e.className = 's' + (kind ? ' ' + kind : ''); }
  function step(n) { for (var i = 1; i <= 4; i++) { var li = $('s' + i); li.className = i < n ? 'ok' : i === n ? 'now' : ''; } }
  var api = { show: function () { host.style.display = ''; } };
  window.__ociPilotQi = api;
  var stopped = false;
  $('x').onclick = function () { stopped = true; host.remove(); delete window.__ociPilotQi; };

  var pub = '', priv = '', fp = '', filled = false, sending = false, done = false, payload = null;

  function fill() {
    // Pick "Paste a public key" if the dialog offers a choice.
    deep('input[type=radio]').forEach(function (r) {
      if (!r.checked && visible(r) && /paste|粘贴/.test(labelOf(r)) && /public|公/.test(labelOf(r))) r.click();
    });
    var boxes = deep('textarea').filter(visible);
    var best = boxes.filter(function (b) { return /public|公钥|公共密钥/.test(labelOf(b)); })[0] ||
      boxes.filter(function (b) { return !b.value || /BEGIN PUBLIC KEY/.test(b.value); })[0];
    if (best && boxes.length <= 3) {
      if (best.value.trim() !== pub.trim()) setValue(best, pub);
      filled = true; step(3);
      status('公钥已填入。请点击控制台对话框里的「添加」按钮。');
      return true;
    }
    return false;
  }

  function findPreview() {
    var texts = [];
    deep('textarea,pre,code').forEach(function (e) { texts.push(e.value || e.textContent || ''); });
    roots().forEach(function (r) { var b = r.body || r; if (b && b.innerText) texts.push(b.innerText); });
    for (var i = 0; i < texts.length; i++) {
      var t = texts[i];
      var f = /fingerprint\s*=\s*([0-9a-f]{2}(?::[0-9a-f]{2}){15})/i.exec(t);
      var u = /user\s*=\s*(ocid1\.user\.[\w.\-]+)/.exec(t);
      var te = /tenancy\s*=\s*(ocid1\.tenancy\.[\w.\-]+)/.exec(t);
      var rg = /region\s*=\s*([a-z]{2}-[a-z]+-\d)/.exec(t);
      if (f && u && te && f[1].toLowerCase() === fp) {
        var region = rg ? rg[1] : (/[?&]region=([a-z]{2}-[a-z]+-\d)/.exec(location.search) || [])[1];
        if (region) return '[DEFAULT]\nuser=' + u[1] + '\nfingerprint=' + fp + '\ntenancy=' + te[1] + '\nregion=' + region + '\n';
      }
    }
    return null;
  }

  function finish(acc) {
    done = true; step(5);
    status('导入成功：' + ((acc && (acc.tenancy_name || acc.name)) || '') + '。回到面板即可看到这个账号；这个窗口可以关闭了。', 'g');
  }

  function send(ini, attempt) {
    if (sending && !attempt) return;
    sending = true; step(4);
    payload = { ini_config: ini, private_key_pem: priv, source: 'bookmarklet' };
    status(attempt ? '新密钥还没生效，10 秒后重试（' + attempt + '）…' : '正在发送到面板并验证…');
    fetch(P + '/api/qi/' + T, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, d: d, code: r.status }; }); })
      .then(function (x) {
        if (x.ok) return finish(x.d.account);
        if (x.d.retry && (attempt || 0) < 12) { status('新密钥还没生效，10 秒后重试（' + ((attempt || 0) + 1) + '）…'); return setTimeout(function () { send(ini, (attempt || 0) + 1); }, 10000); }
        sending = false; status('面板拒绝导入：' + (x.d.error || ('HTTP ' + x.code)), 'e');
      })
      .catch(function () {
        // Usually the console's Content-Security-Policy blocking the request: hand over via a window.
        sending = false; $('relay').style.display = '';
        status('读取到配置，但控制台不允许直接连接面板。请点下面的「打开面板窗口发送」。', 'e');
      });
  }

  $('win').onclick = function () {
    var w = window.open(P + '/#/qi/' + T, 'ociPilotQi', 'width=560,height=520');
    if (!w) { status('浏览器拦截了弹出窗口，请允许弹窗后再点一次，或使用「复制导入数据」。', 'e'); return; }
    status('已打开面板窗口，等待它接收数据…');
    var timer = setInterval(function () { try { w.postMessage({ type: 'oci-pilot-qi', token: T, payload: payload }, P); } catch (_) {} }, 1000);
    window.addEventListener('message', function on(ev) {
      if (ev.origin !== P || !ev.data || ev.data.type !== 'oci-pilot-qi-result') return;
      if (ev.data.received) clearInterval(timer);
      if (ev.data.ok) { window.removeEventListener('message', on); clearInterval(timer); finish(ev.data.account); }
      else if (ev.data.error) status('面板窗口：' + ev.data.error, 'e');
      else if (ev.data.received) status('面板窗口已接收，正在验证…');
    });
    setTimeout(function () { clearInterval(timer); }, 180000);
  };
  $('copyData').onclick = function () {
    navigator.clipboard.writeText(JSON.stringify({ oci_pilot_qi: T, ini_config: payload.ini_config, private_key_pem: payload.private_key_pem }))
      .then(function () { status('已复制。请粘贴到面板导入页的「粘贴导入数据」框，然后回来关闭这个窗口。', 'g'); });
  };
  $('cp').onclick = function () { navigator.clipboard.writeText(pub).then(function () { status('公钥已复制，可以手动粘贴到「公共密钥」框。'); }); };
  $('fill').onclick = function () { if (!fill()) status('没有找到公钥输入框：请先打开「添加 API 密钥」对话框并选择「粘贴公共密钥」，或点「复制公钥」手动粘贴。', 'e'); };
  $('go').onclick = function () {
    var t = $('ini').value;
    var f = /fingerprint\s*=\s*([0-9a-f:]+)/i.exec(t);
    if (!f || f[1].toLowerCase() !== fp) { status('粘贴的配置指纹（' + (f ? f[1] : '无') + '）不是这次生成的密钥（' + fp + '），请确认用的是刚添加的那个密钥。', 'e'); return; }
    if (!/tenancy\s*=/.test(t) || !/user\s*=/.test(t) || !/region\s*=/.test(t)) { status('配置不完整：需要 user、fingerprint、tenancy、region 四项。', 'e'); return; }
    send(t);
  };

  step(1);
  crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])
    .then(function (kp) { return Promise.all([crypto.subtle.exportKey('spki', kp.publicKey), crypto.subtle.exportKey('pkcs8', kp.privateKey)]); })
    .then(function (ks) {
      pub = pem(ks[0], 'PUBLIC KEY'); priv = pem(ks[1], 'PRIVATE KEY'); fp = md5(new Uint8Array(ks[0]));
      step(2);
      status('密钥已生成（指纹 ' + fp + '）。请打开「我的配置文件 → API 密钥 → 添加 API 密钥」，选择「粘贴公共密钥」。');
      (function tick() {
        if (stopped || done) return;
        if (!sending) {
          if (!filled) fill();
          var ini = findPreview();
          if (ini) { send(ini); }
        }
        setTimeout(tick, 1500);
      })();
    })
    .catch(function (e) { status('生成密钥失败：' + e, 'e'); });
})(__PANEL__, __TOKEN__);`

/** Code to paste into the console page's DevTools console. */
export function consoleSnippet(panel: string, token: string) {
  return SRC.replace('__PANEL__', JSON.stringify(panel)).replace('__TOKEN__', JSON.stringify(token))
}

/** `javascript:` URL for a bookmark. */
export function bookmarkletHref(panel: string, token: string) {
  return 'javascript:' + encodeURIComponent(consoleSnippet(panel, token).replace(/\n\s*/g, '\n'))
}
