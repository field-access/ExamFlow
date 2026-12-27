/* ReadAloud — built-in text-to-speech for the current question and options.
   Uses the browser's native Web Speech API: offline, zero dependencies. */
const ReadAloud = (() => {
  const RATES = [1, 1.25, 1.5, 0.85];
  let active = false, paused = false, token = 0, voices = [], currentSegment = -1;

  const supported = () => typeof window !== "undefined" && "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;
  const bar = () => document.getElementById("readAloudBar");

  function settingsSafe() { return typeof settings !== "undefined" ? settings : null; }
  function rate() {
    const s = settingsSafe(), value = Number(s?.readAloudRate);
    return RATES.includes(value) ? value : 1;
  }
  function voiceURI() { return settingsSafe()?.readAloudVoice || ""; }
  function chosenVoice() {
    const uri = document.getElementById("raVoice")?.value || voiceURI();
    return voices.find(v => v.voiceURI === uri) || voices.find(v => /^en/i.test(v.lang)) || null;
  }
  function savePrefs() {
    try {
      const s = settingsSafe();
      if (s && typeof put === "function" && typeof K !== "undefined") {
        s.readAloudRate = rate();
        s.readAloudVoice = document.getElementById("raVoice")?.value || "";
        put(K.settings, s);
      }
    } catch {}
  }

  function plainText(raw) {
    const el = document.createElement("div");
    const source = String(raw ?? "");
    el.innerHTML = typeof quizMarkdownHtml === "function" ? quizMarkdownHtml(source) : esc(source);
    el.querySelectorAll("script,style,.katex").forEach(node => node.remove());
    return el.textContent.replace(/\s+/g, " ").trim();
  }

  function segments() {
    if (document.getElementById("flashcardsView")?.classList.contains("active")) {
      const front = plainText(document.getElementById("fcFront")?.textContent || "");
      const backEl = document.getElementById("fcBack");
      const revealed = backEl?.closest(".fc-face")?.getAttribute("aria-hidden") === "false";
      const out = [{ text: front, option: -1 }];
      if (revealed && backEl) out.push({ text: `Answer. ${plainText(backEl.textContent || "")}`, option: -1 });
      return out.filter(segment => segment.text.length);
    }
    const q = typeof questions !== "undefined" ? questions[current] : null;
    if (!q) return [];
    const out = [{ text: plainText(q.text || q.question || ""), option: -1 }];
    if (Array.isArray(q.options) && q.options.length && !["match", "drag_drop", "ordering", "fill_blank"].includes(q.type)) {
      q.options.forEach((opt, i) => out.push({ text: `Option ${String.fromCharCode(65 + i)}. ${plainText(opt).replace(/^[A-Da-d][.)]\s+/, "")}`, option: i }));
    } else if (Array.isArray(q.pairs)) {
      q.pairs.forEach((pair, i) => out.push({ text: `${plainText(pair.left)} matches ${plainText(pair.right)}`, option: i }));
    } else if (q.type === "ordering" && Array.isArray(q.answer)) {
      out.push({ text: "Correct order: " + q.answer.map((v, i) => `${i + 1}. ${plainText(v)}`).join(", "), option: -1 });
    } else if (Array.isArray(q.acceptedAnswers)) {
      out.push({ text: "Accepted answers: " + q.acceptedAnswers.map(plainText).join(" or "), option: -1 });
    }
    return out.filter(segment => segment.text.length);
  }

  function clearHighlight() {
    document.querySelectorAll("#options .ra-speaking").forEach(el => el.classList.remove("ra-speaking"));
  }
  function highlight(optionIndex) {
    clearHighlight();
    if (optionIndex < 0) return;
    const el = document.querySelector(`#options .option:nth-of-type(${optionIndex + 1}), #options .order-item:nth-of-type(${optionIndex + 1}), #options .match-row:nth-of-type(${optionIndex + 1}), #options .kanban-slot:nth-of-type(${optionIndex + 1})`);
    if (el) el.classList.add("ra-speaking");
  }

  // Lift notifications above the read-aloud player so they never get covered.
  function syncToastLift() {
    const el = bar();
    const visible = el && el.classList.contains("open") && !el.hidden;
    const lift = visible ? Math.round(el.getBoundingClientRect().height) + 14 : 0;
    document.documentElement.style.setProperty("--toast-lift", `${lift}px`);
  }
  function showBar() {
    const el = bar();
    if (!el) return;
    el.hidden = false;
    requestAnimationFrame(() => { el.classList.add("open"); syncToastLift(); });
  }
  function hideBar() {
    const el = bar();
    if (!el) return;
    el.classList.remove("open");
    syncToastLift();
    setTimeout(() => { if (!el.classList.contains("open")) { el.hidden = true; syncToastLift(); } }, 230);
  }
  function updateControls() {
    const toggle = document.getElementById("raToggle"), speed = document.getElementById("raSpeed"), status = bar()?.querySelector(".ra-status");
    if (toggle) toggle.textContent = paused ? "▶" : "❚❚";
    if (toggle) toggle.title = paused ? "Resume reading" : "Pause reading";
    if (speed) speed.textContent = `${rate()}×`;
    if (status) status.dataset.state = active ? (paused ? "paused" : "speaking") : "idle";
  }

  function loadVoices() {
    if (!supported()) return;
    voices = speechSynthesis.getVoices().filter(v => /^en/i.test(v.lang));
    const select = document.getElementById("raVoice");
    if (!select) return;
    const previous = select.value;
    select.innerHTML = voices.map(v => `<option value="${esc(v.voiceURI)}">${esc(v.name)}</option>`).join("");
    const saved = voiceURI();
    if (saved && voices.some(v => v.voiceURI === saved)) select.value = saved;
    else if (previous && voices.some(v => v.voiceURI === previous)) select.value = previous;
    else if (voices.length) select.value = voices[0].voiceURI;
    if (!select.value && voices.length) updateControls();
  }

  function finish() {
    active = false; paused = false; currentSegment = -1;
    clearHighlight();
    hideBar();
    updateControls();
  }

  function speakSegment(index, myToken) {
    if (myToken !== token || !active || paused) return;
    const list = segments();
    if (!list.length || index >= list.length) { finish(); return; }
    currentSegment = index;
    highlight(list[index].option);
    const utterance = new SpeechSynthesisUtterance(list[index].text);
    utterance.rate = rate();
    const voice = chosenVoice();
    if (voice) utterance.voice = voice;
    utterance.onstart = () => { if (myToken === token) updateControls(); };
    utterance.onend = () => { if (myToken === token) speakSegment(index + 1, myToken); };
    utterance.onerror = () => {
      if (myToken !== token) return;
      if (index + 1 < list.length) speakSegment(index + 1, myToken);
      else finish();
    };
    speechSynthesis.speak(utterance);
  }

  function start() {
    if (!supported()) {
      toast("Reading aloud is not available in this browser.");
      return;
    }
    stop();
    if (!segments().length) { toast("Load a question to read aloud."); return; }
    loadVoices();
    token += 1;
    active = true; paused = false;
    showBar();
    updateControls();
    speakSegment(0, token);
  }
  function stop() {
    token += 1;
    if (supported()) speechSynthesis.cancel();
    finish();
  }
  function pause() {
    if (!active || paused || !supported()) return;
    paused = true;
    speechSynthesis.pause();
    updateControls();
  }
  function resume() {
    if (!active || !paused || !supported()) return;
    paused = false;
    speechSynthesis.resume();
    updateControls();
  }
  function toggle() {
    if (active && !paused) pause();
    else if (active && paused) resume();
    else start();
  }
  function cycleSpeed() {
    const s = settingsSafe();
    if (!s) return;
    const next = RATES[(RATES.indexOf(rate()) + 1) % RATES.length];
    s.readAloudRate = next;
    savePrefs();
    updateControls();
    toast(`Reading speed: ${next}×`);
  }
  function setVoice(uri) {
    const s = settingsSafe();
    if (!s) return;
    s.readAloudVoice = uri;
    savePrefs();
  }
  function onQuestionChange() {
    if (active) stop();
  }
  function init() {
    if (!supported()) return;
    loadVoices();
    if (speechSynthesis.addEventListener) speechSynthesis.addEventListener("voiceschanged", loadVoices);
    else speechSynthesis.onvoiceschanged = loadVoices;
    window.addEventListener("resize", syncToastLift);
  }

  return { supported, init, start, stop, toggle, pause, resume, cycleSpeed, setVoice, onQuestionChange, loadVoices, syncToastLift };
})();
window.ReadAloud = ReadAloud;
