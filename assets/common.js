/* 공통 유틸: API 호출, DOM 헬퍼, 전화번호 포맷 */
(function () {
  "use strict";

  // 서버 과부하 시 자동 재시도 대상 (읽기·멱등 요청만)
  const RETRYABLE = { info: 3, verify: 3 };
  const RETRY_ERRORS = { NETWORK: 1, SERVER: 1 };

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  async function callOnce(action, payload) {
    try {
      const res = await fetch(window.OKIN_API, {
        method: "POST",
        // text/plain → CORS preflight 없이 전송 (Apps Script 웹앱 제약)
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify(Object.assign({ action: action }, payload || {})),
        redirect: "follow",
      });
      return await res.json();
    } catch (e) {
      return { ok: false, error: "NETWORK" };
    }
  }

  async function api(action, payload) {
    if (!window.OKIN_API) return { ok: false, error: "NO_API" };
    const tries = RETRYABLE[action] || 1;
    let res;
    for (let i = 0; i < tries; i++) {
      res = await callOnce(action, payload);
      if (res.ok || !RETRY_ERRORS[res.error] || i === tries - 1) return res;
      // 지터를 둔 백오프: 동시에 재시도하며 다시 몰리지 않도록 분산
      await sleep(600 * (i + 1) + Math.random() * 900);
    }
    return res;
  }

  function $(sel, root) { return (root || document).querySelector(sel); }

  function h(tag, attrs) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const k in attrs) {
        const v = attrs[k];
        if (v == null || v === false) continue;
        if (k === "class") el.className = v;
        else if (k === "text") el.textContent = v;
        else if (k.slice(0, 2) === "on") el.addEventListener(k.slice(2), v);
        else el.setAttribute(k, v === true ? "" : v);
      }
    }
    for (let i = 2; i < arguments.length; i++) {
      const c = arguments[i];
      if (c == null || c === false) continue;
      el.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
    }
    return el;
  }

  function formatPhone(v) {
    const d = String(v || "").replace(/\D/g, "").slice(0, 11);
    if (d.length < 4) return d;
    if (d.length < 8) return d.slice(0, 3) + "-" + d.slice(3);
    if (d.length <= 10) return d.slice(0, 3) + "-" + d.slice(3, d.length - 4) + "-" + d.slice(-4);
    return d.slice(0, 3) + "-" + d.slice(3, 7) + "-" + d.slice(7);
  }

  let toastTimer;
  function toast(text) {
    let t = $("#toast");
    if (!t) { t = h("div", { class: "toast", id: "toast" }); document.body.appendChild(t); }
    t.textContent = text;
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove("show"); }, 1800);
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; }
    catch (e) {
      const ta = h("textarea", { style: "position:fixed;opacity:0" });
      ta.value = text; document.body.appendChild(ta); ta.select();
      let ok = false;
      try { ok = document.execCommand("copy"); } catch (e2) {}
      ta.remove();
      return ok;
    }
  }

  function setBusy(btn, busy, label) {
    if (busy) {
      btn.dataset.label = btn.textContent;
      btn.disabled = true;
      btn.textContent = "";
      btn.appendChild(h("span", { class: "spinner" }));
      if (label) btn.appendChild(document.createTextNode(label));
    } else {
      btn.disabled = false;
      btn.textContent = btn.dataset.label || btn.textContent;
    }
  }

  window.OkIn = { api: api, $: $, h: h, formatPhone: formatPhone, toast: toast, copyText: copyText, setBusy: setBusy };
})();
