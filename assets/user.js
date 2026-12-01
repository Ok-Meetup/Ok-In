/* 사용자(참석자) 인증 화면 */
(function () {
  "use strict";
  const { api, $, formatPhone, copyText, setBusy, toast } = window.OkIn;

  const STORE_KEY = "okin:result";
  const DEVICE_KEY = "okin:device";

  // 기기 식별자: 응답이 유실되어 재시도해도 같은 기기에는 같은 결과를 돌려받게 한다.
  function deviceId() {
    try {
      let id = localStorage.getItem(DEVICE_KEY);
      if (!id) {
        id = (window.crypto && crypto.randomUUID) ? crypto.randomUUID()
          : Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
        localStorage.setItem(DEVICE_KEY, id);
      }
      return id;
    } catch (e) {
      return "";
    }
  }
  const els = {
    title: $("#title"), lead: $("#lead"),
    formCard: $("#formCard"), resultCard: $("#resultCard"), closedCard: $("#closedCard"),
    form: $("#form"), name: $("#name"), phone: $("#phone"), submit: $("#submit"), error: $("#error"),
    rEvent: $("#rEvent"), rNick: $("#rNick"), rLink: $("#rLink"), rGo: $("#rGo"), rCopy: $("#rCopy"), rForget: $("#rForget"),
    cTitle: $("#cTitle"), cText: $("#cText"),
  };

  const ERRORS = {
    INVALID_INPUT: "이름과 전화번호를 정확히 입력해주세요.",
    NOT_FOUND: "정보를 확인해주세요. 신청서에 적은 이름·전화번호와 동일해야 합니다.",
    ALREADY_VERIFIED: "이미 인증이 완료된 정보입니다. 입장에 문제가 있다면 운영자에게 문의해주세요.",
    NO_EVENT: "현재 진행 중인 오프가 없습니다.",
    RATE_LIMIT: "시도 횟수가 많습니다. 잠시 후 다시 시도해주세요.",
    NETWORK: "네트워크 오류가 발생했습니다. 잠시 후 다시 시도해주세요.",
    SERVER: "일시적인 오류가 발생했습니다. 잠시 후 다시 시도해주세요.",
  };

  function show(which) {
    els.formCard.hidden = which !== "form";
    els.resultCard.hidden = which !== "result";
    els.closedCard.hidden = which !== "closed";
  }

  function loadStored() {
    try { return JSON.parse(localStorage.getItem(STORE_KEY) || "null"); } catch (e) { return null; }
  }
  function saveStored(v) { try { localStorage.setItem(STORE_KEY, JSON.stringify(v)); } catch (e) {} }
  function clearStored() { try { localStorage.removeItem(STORE_KEY); } catch (e) {} }

  function showResult(r) {
    els.title.textContent = r.eventName;
    els.lead.textContent = "인증이 완료되었습니다.";
    els.rEvent.textContent = r.eventName;
    els.rNick.textContent = r.nickname;
    els.rLink.textContent = r.link;
    els.rGo.href = r.link;
    show("result");
  }

  function showError(msg) {
    els.error.textContent = msg;
    els.error.hidden = !msg;
  }

  async function init() {
    if (!window.OKIN_API) {
      els.title.textContent = "설정이 필요합니다";
      els.lead.textContent = "";
      els.cTitle.textContent = "API 주소가 설정되지 않았습니다";
      els.cText.textContent = "assets/config.js 에 Apps Script 웹앱 URL을 입력해주세요.";
      show("closed");
      return;
    }

    const info = await api("info");
    if (!info.ok) {
      els.title.textContent = "접속이 원활하지 않습니다";
      els.lead.textContent = "";
      els.cTitle.textContent = "정보를 불러오지 못했습니다";
      els.cText.textContent = "잠시 후 새로고침 해주세요.";
      show("closed");
      return;
    }

    if (!info.active) {
      clearStored();
      els.title.textContent = "참석 인증";
      els.lead.textContent = "";
      show("closed");
      return;
    }

    const stored = loadStored();
    if (stored && stored.eventName === info.eventName && stored.link) {
      showResult(stored);
      return;
    }
    clearStored();

    els.title.textContent = info.eventName;
    els.lead.textContent = "신청서에 적은 이름과 전화번호를 입력하면 단톡방 링크가 표시됩니다.";
    show("form");
  }

  els.phone.addEventListener("input", function () {
    els.phone.value = formatPhone(els.phone.value);
  });

  els.form.addEventListener("submit", async function (e) {
    e.preventDefault();
    showError("");
    const name = els.name.value.trim();
    const phone = els.phone.value.trim();
    if (!name || phone.replace(/\D/g, "").length < 10) {
      showError(ERRORS.INVALID_INPUT);
      return;
    }
    setBusy(els.submit, true, "확인 중…");
    const res = await api("verify", { name: name, phone: phone, deviceId: deviceId() });
    setBusy(els.submit, false);

    if (!res.ok) {
      showError(ERRORS[res.error] || ERRORS.SERVER);
      if (res.error === "NO_EVENT") init();
      return;
    }
    const result = { eventName: res.eventName, nickname: res.nickname, link: res.link };
    saveStored(result);
    els.name.value = "";
    els.phone.value = "";
    showResult(result);
  });

  els.rCopy.addEventListener("click", async function () {
    const ok = await copyText(els.rLink.textContent);
    toast(ok ? "링크를 복사했습니다" : "복사에 실패했습니다");
  });

  els.rForget.addEventListener("click", function (e) {
    e.preventDefault();
    clearStored();
    toast("지웠습니다");
    init();
  });

  init();
})();
