/* 운영자 화면: 오프 등록 / 인증 현황 */
(function () {
  "use strict";
  const { api, $, h, formatPhone, toast, copyText, setBusy } = window.OkIn;

  const TOKEN_KEY = "okin:admin";
  const ERRORS = {
    BAD_PASSWORD: "비밀번호가 올바르지 않습니다.",
    PASSWORD_NOT_SET: "비밀번호가 아직 설정되지 않았습니다. 스크립트 속성 ADMIN_PASSWORD 를 설정해주세요.",
    RATE_LIMIT: "시도 횟수가 많습니다. 잠시 후 다시 시도해주세요.",
    NO_API: "assets/config.js 에 Apps Script 웹앱 URL을 입력해주세요.",
    NETWORK: "네트워크 오류가 발생했습니다.",
    EVENT_NAME_REQUIRED: "오프명을 입력해주세요.",
    LINK_INVALID: "링크는 http:// 또는 https:// 로 시작해야 합니다.",
    NO_VALID_ROWS: "등록 가능한 참석자 행이 없습니다.",
    SERVER: "일시적인 오류가 발생했습니다.",
  };

  const state = { token: null, rows: [], filter: "all", event: null, previewOk: false };
  const e = {
    loginView: $("#loginView"), appView: $("#appView"), logout: $("#logout"),
    loginForm: $("#loginForm"), pw: $("#pw"), loginBtn: $("#loginBtn"), loginErr: $("#loginErr"),
    tabs: document.querySelectorAll(".tab"), paneStatus: $("#paneStatus"), paneRegister: $("#paneRegister"),
    evName: $("#evName"), evLink: $("#evLink"), vCount: $("#vCount"), tCount: $("#tCount"), bar: $("#bar"),
    filter: $("#filter"), list: $("#list"), copyNo: $("#copyNo"), refresh: $("#refresh"), clearEvent: $("#clearEvent"),
    rName: $("#rName"), rLink: $("#rLink"), rText: $("#rText"), previewBtn: $("#previewBtn"), registerBtn: $("#registerBtn"),
    regErr: $("#regErr"), preview: $("#preview"), chips: $("#chips"), pBody: $("#pBody"),
  };

  /* ---------- auth ---------- */
  function setToken(t) {
    state.token = t;
    try { t ? sessionStorage.setItem(TOKEN_KEY, t) : sessionStorage.removeItem(TOKEN_KEY); } catch (x) {}
  }
  function showLogin(msg) {
    e.loginView.hidden = false; e.appView.hidden = true; e.logout.hidden = true;
    e.loginErr.hidden = !msg; e.loginErr.textContent = msg || "";
  }
  function showApp() {
    e.loginView.hidden = true; e.appView.hidden = false; e.logout.hidden = false;
  }
  // 토큰이 만료/무효면 로그인 화면으로
  async function call(action, payload) {
    const res = await api(action, Object.assign({ token: state.token }, payload || {}));
    if (!res.ok && res.error === "UNAUTHORIZED") {
      setToken(null);
      showLogin("세션이 만료되었습니다. 다시 로그인해주세요.");
    }
    return res;
  }

  e.loginForm.addEventListener("submit", async function (ev) {
    ev.preventDefault();
    e.loginErr.hidden = true;
    if (!e.pw.value) return;
    setBusy(e.loginBtn, true, "확인 중…");
    const res = await api("adminLogin", { password: e.pw.value });
    setBusy(e.loginBtn, false);
    if (!res.ok) { showLogin(ERRORS[res.error] || ERRORS.SERVER); return; }
    e.pw.value = "";
    setToken(res.token);
    showApp();
    loadStatus();
  });

  e.logout.addEventListener("click", function () { setToken(null); showLogin(""); });

  /* ---------- tabs ---------- */
  function switchTab(name) {
    e.tabs.forEach(function (t) { t.setAttribute("aria-selected", String(t.dataset.tab === name)); });
    e.paneStatus.hidden = name !== "status";
    e.paneRegister.hidden = name !== "register";
    if (name === "status") loadStatus();
  }
  e.tabs.forEach(function (t) { t.addEventListener("click", function () { switchTab(t.dataset.tab); }); });

  /* ---------- ② 인증 현황 ---------- */
  async function loadStatus() {
    setBusy(e.refresh, true);
    const res = await call("adminStatus");
    setBusy(e.refresh, false);
    if (!res.ok) { if (res.error !== "UNAUTHORIZED") toast(ERRORS[res.error] || ERRORS.SERVER); return; }
    state.rows = res.rows;
    state.event = res.event;
    renderStatus(res);
  }

  function renderStatus(res) {
    const ev = res.event;
    e.evName.textContent = ev && ev.name ? ev.name : "등록된 오프가 없습니다";
    e.evLink.textContent = ev && ev.link ? ev.link : "";
    e.vCount.textContent = res.verified;
    e.tCount.textContent = res.total;
    e.bar.style.width = (res.total ? Math.round((res.verified / res.total) * 100) : 0) + "%";
    e.clearEvent.hidden = !(ev && ev.name);
    renderList();
  }

  function renderList() {
    const f = state.filter;
    const rows = state.rows.filter(function (r) {
      return f === "all" || (f === "yes" ? !!r.verifiedAt : !r.verifiedAt);
    });
    e.list.textContent = "";
    if (!rows.length) {
      e.list.appendChild(h("li", { class: "empty", text: state.rows.length ? "해당하는 참석자가 없습니다" : "등록된 참석자가 없습니다" }));
      return;
    }
    rows.forEach(function (r) {
      const side = h("div", { class: "side" });
      if (r.verifiedAt) {
        side.appendChild(h("span", { class: "badge ok", text: "인증 " + r.verifiedAt.slice(5, 16) }));
        side.appendChild(h("button", { class: "btn ghost sm", type: "button", text: "해제", onclick: function (ev) { unverify(r, ev.currentTarget); } }));
      } else {
        side.appendChild(h("span", { class: "badge", text: "미인증" }));
      }
      e.list.appendChild(h("li", { class: "item" },
        h("div", { class: "who" },
          h("div", { class: "nick", text: r.nickname }),
          h("div", { class: "sub" }, r.name, h("span", { class: "mono", text: formatPhone(r.phone) }))
        ),
        side
      ));
    });
  }

  async function unverify(r, btn) {
    if (!confirm("‘" + r.nickname + "’ 님의 인증을 해제할까요?\n해제하면 다시 인증할 수 있습니다.")) return;
    setBusy(btn, true);
    const res = await call("adminUnverify", { row: r.row, phone: r.phone });
    if (!res.ok) { setBusy(btn, false); if (res.error !== "UNAUTHORIZED") toast("해제하지 못했습니다. 새로고침 후 다시 시도해주세요."); return; }
    toast("인증을 해제했습니다");
    loadStatus();
  }

  e.filter.addEventListener("click", function (ev) {
    const b = ev.target.closest("button[data-f]");
    if (!b) return;
    state.filter = b.dataset.f;
    e.filter.querySelectorAll("button").forEach(function (x) { x.setAttribute("aria-pressed", String(x === b)); });
    renderList();
  });
  e.refresh.addEventListener("click", loadStatus);

  e.copyNo.addEventListener("click", async function () {
    const no = state.rows.filter(function (r) { return !r.verifiedAt; });
    if (!no.length) { toast("미인증자가 없습니다"); return; }
    const text = no.map(function (r) { return r.nickname + "\t" + r.name + "\t" + formatPhone(r.phone); }).join("\n");
    const ok = await copyText(text);
    toast(ok ? "미인증자 " + no.length + "명을 복사했습니다" : "복사에 실패했습니다");
  });

  e.clearEvent.addEventListener("click", async function () {
    if (!confirm("현재 오프와 참석자 정보(이름·전화번호 포함)를 모두 삭제합니다.\n되돌릴 수 없습니다. 삭제할까요?")) return;
    setBusy(e.clearEvent, true);
    const res = await call("adminClear");
    setBusy(e.clearEvent, false);
    if (!res.ok) { if (res.error !== "UNAUTHORIZED") toast(ERRORS[res.error] || ERRORS.SERVER); return; }
    toast("삭제했습니다");
    loadStatus();
  });

  /* ---------- ① 오프 등록 ---------- */
  function regError(msg) { e.regErr.textContent = msg || ""; e.regErr.hidden = !msg; }

  function invalidatePreview() {
    state.previewOk = false;
    e.registerBtn.disabled = true;
    e.preview.hidden = true;
  }
  [e.rName, e.rLink, e.rText].forEach(function (el) { el.addEventListener("input", invalidatePreview); });

  e.previewBtn.addEventListener("click", async function () {
    regError("");
    if (!e.rText.value.trim()) { regError("참석자 정보를 붙여넣어주세요."); return; }
    setBusy(e.previewBtn, true, "분석 중…");
    const res = await call("adminParse", { text: e.rText.value });
    setBusy(e.previewBtn, false);
    if (!res.ok) { if (res.error !== "UNAUTHORIZED") regError(ERRORS[res.error] || ERRORS.SERVER); return; }

    e.chips.textContent = "";
    e.chips.appendChild(h("span", { class: "chip good", text: "정상 " + res.valid + "명" }));
    if (res.invalid) e.chips.appendChild(h("span", { class: "chip bad", text: "오류 " + res.invalid + "행 (제외됨)" }));

    e.pBody.textContent = "";
    res.rows.forEach(function (r, i) {
      e.pBody.appendChild(h("tr", { class: r.error ? "bad" : "" },
        h("td", { class: "mono", text: String(i + 1) }),
        h("td", { text: r.nickname }),
        h("td", { text: r.name }),
        h("td", { class: "mono", text: r.phone ? formatPhone(r.phone) : "" }),
        h("td", { class: r.error ? "err" : "", text: r.error || "OK" })
      ));
    });
    e.preview.hidden = false;
    state.previewOk = res.valid > 0;
    e.registerBtn.disabled = !state.previewOk;
    if (!res.valid) regError("등록 가능한 행이 없습니다. 형식을 확인해주세요.");
  });

  e.registerBtn.addEventListener("click", async function () {
    regError("");
    const name = e.rName.value.trim();
    const link = e.rLink.value.trim();
    if (!name) { regError(ERRORS.EVENT_NAME_REQUIRED); return; }
    if (!/^https?:\/\/\S+$/i.test(link)) { regError(ERRORS.LINK_INVALID); return; }

    // 기존 오프가 있으면 덮어쓰기 확인
    const st = await call("adminStatus");
    if (st.ok && st.event && st.event.name) {
      const msg = "현재 등록된 오프 ‘" + st.event.name + "’(" + st.verified + "/" + st.total + "명 인증)이 삭제되고 새 오프로 교체됩니다.\n계속할까요?";
      if (!confirm(msg)) return;
    }

    setBusy(e.registerBtn, true, "등록 중…");
    const res = await call("adminRegister", { eventName: name, link: link, text: e.rText.value });
    setBusy(e.registerBtn, false);
    if (!res.ok) { if (res.error !== "UNAUTHORIZED") regError(ERRORS[res.error] || ERRORS.SERVER); return; }

    toast("등록 완료 · " + res.registered + "명" + (res.skipped ? " (오류 " + res.skipped + "행 제외)" : ""));
    e.rName.value = ""; e.rLink.value = ""; e.rText.value = "";
    invalidatePreview();
    switchTab("status");
  });

  /* ---------- boot ---------- */
  (function boot() {
    if (!window.OKIN_API) { showLogin(ERRORS.NO_API); return; }
    let t = null;
    try { t = sessionStorage.getItem(TOKEN_KEY); } catch (x) {}
    if (t) { state.token = t; showApp(); loadStatus(); }
    else showLogin("");
  })();
})();
