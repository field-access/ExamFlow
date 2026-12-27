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

  // Convert LaTeX/math notation to a few spoken words instead of raw escape codes.
  function mathToWords(expr) {
    return String(expr || "")
      .replace(/\\(?:d|t)?frac\s*\{([^{}]+)\}\s*\{([^{}]+)\}/g, "$1 over $2")
      .replace(/\\sqrt\s*\{([^{}]+)\}/g, "square root of $1")
      .replace(/\\(?:left|right|text|mathrm|mathbf|displaystyle|limits|big|Big)/g, " ")
      .replace(/\\times|\\cdot/g, " times ")
      .replace(/\\div/g, " divided by ")
      .replace(/\\leq|\\le/g, " less than or equal to ")
      .replace(/\\geq|\\ge/g, " greater than or equal to ")
      .replace(/\\neq|\\ne/g, " not equal to ")
      .replace(/\\approx/g, " approximately ")
      .replace(/\\infty/g, " infinity ")
      .replace(/\\pm/g, " plus or minus ")
      .replace(/\\to|\\rightarrow|\\Rightarrow/g, " gives ")
      .replace(/\\sum/g, " sum ")
      .replace(/\\int/g, " integral ")
      .replace(/\\prod/g, " product ")
      .replace(/\\(alpha|beta|gamma|delta|theta|lambda|pi|sigma|mu|omega|phi|psi)/gi, "$1")
      .replace(/\\begin\{[^}]+\}|\\end\{[^}]+\}/g, " ")
      .replace(/\\([A-Za-z]+)/g, "$1")
      .replace(/[{}[\]\\$]/g, " ")
      .replace(/\^/g, " to the power of ")
      .replace(/_/g, " ")
      .replace(/\s+/g, " ").trim();
  }
  function cleanMath(raw) {
    return String(raw ?? "")
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\]|\\\(([\s\S]+?)\\\)|\$([^$\n]+)\$/g,
        (_, a, b, c, d) => ` ${mathToWords(a || b || c || d || "")} `)
      .replace(/\\\[|\\\]|\\\(|\\\)|\$\$/g, " ")
      .replace(/\\([A-Za-z]+)/g, "$1")
      .replace(/[{}[\]\\]/g, " ");
  }
  function plainText(raw) {
    const el = document.createElement("div");
    const source = cleanMath(raw);
    el.innerHTML = typeof quizMarkdownHtml === "function" ? quizMarkdownHtml(source) : esc(source);
    el.querySelectorAll("script,style,.katex").forEach(node => node.remove());
    return el.textContent.replace(/\s+/g, " ").trim();
  }

  function segments() {
    if (document.getElementById("flashcardsView")?.classList.contains("active")) {
      const backEl = document.getElementById("fcBack");
      const revealed = backEl?.closest(".fc-face")?.getAttribute("aria-hidden") === "false";
      // Flipped card → read the answer; unflipped → read the question/front.
      const text = revealed
        ? plainText(backEl?.textContent || "")
        : plainText(document.getElementById("fcFront")?.textContent || "");
      return text ? [{ text, option: -1 }] : [];
    }
    const q = typeof questions !== "undefined" ? questions[current] : null;
    if (!q) return [];
    // Once the answer is revealed (Practice), read the explanation first.
    if (typeof mode !== "undefined" && mode === "practice" && typeof checkedQuestions !== "undefined" && checkedQuestions.has(current)) {
      const explanation = plainText([q.explanation, q.note].filter(Boolean).join("\n"));
      return explanation ? [{ text: explanation, option: -1 }] : [];
    }
    const out = [{ text: plainText(q.text || q.question || ""), option: -1 }];
    // Never reveal correct answers for fill-in-the-blank or ordering questions.
    if (q.type === "fill_blank") return out.filter(segment => segment.text.length);
    if (q.type === "ordering") {
      document.querySelectorAll("#options .order-item .order-content").forEach((el, i) => {
        const text = plainText(el.textContent || "");
        if (text) out.push({ text: `Step ${i + 1}. ${text}`, option: i });
      });
      return out.filter(segment => segment.text.length);
    }
    if (Array.isArray(q.options) && q.options.length && !["match", "drag_drop"].includes(q.type)) {
      q.options.forEach((opt, i) => out.push({ text: `Option ${String.fromCharCode(65 + i)}. ${plainText(opt).replace(/^[A-Da-d][.)]\s+/, "")}`, option: i }));
    } else if (Array.isArray(q.pairs)) {
      q.pairs.forEach((pair, i) => out.push({ text: `${plainText(pair.left)} matches ${plainText(pair.right)}`, option: i }));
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
    const settingSelect = document.getElementById("defaultReadAloudVoice");
    if (settingSelect) {
      settingSelect.innerHTML = voices.map(v => `<option value="${esc(v.voiceURI)}">${esc(v.name)}</option>`).join("");
      if (select.value) settingSelect.value = select.value;
    }
  }
  function syncSettingsVoice() {
    const settingSelect = document.getElementById("defaultReadAloudVoice");
    const barSelect = document.getElementById("raVoice");
    if (settingSelect && barSelect?.value) settingSelect.value = barSelect.value;
    if (barSelect && settingSelect?.value) barSelect.value = settingSelect.value;
  }
  function preview() {
    if (!supported()) { toast("Reading aloud is not available in this browser."); return; }
    speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance("ExamFlow read-aloud voice preview.");
    utterance.rate = rate();
    const voice = chosenVoice();
    if (voice) utterance.voice = voice;
    speechSynthesis.speak(utterance);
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
    lastContext = contextKey();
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
  function contextKey() {
    if (document.getElementById("flashcardsView")?.classList.contains("active")) {
      return `fc:${document.getElementById("fcFront")?.textContent || ""}:${document.getElementById("fcBackPanel")?.getAttribute("aria-hidden") || ""}`;
    }
    const revealed = typeof mode !== "undefined" && mode === "practice" && typeof checkedQuestions !== "undefined" && checkedQuestions.has(current);
    return `q:${current}:${revealed ? "explanation" : "question"}`;
  }
  let lastContext = "";
  function onQuestionChange() {
    const key = contextKey();
    if (key === lastContext) return;
    lastContext = key;
    if (active) start();
  }
  function init() {
    if (!supported()) return;
    loadVoices();
    if (speechSynthesis.addEventListener) speechSynthesis.addEventListener("voiceschanged", loadVoices);
    else speechSynthesis.onvoiceschanged = loadVoices;
    window.addEventListener("resize", syncToastLift);
  }

  return { supported, init, start, stop, toggle, pause, resume, cycleSpeed, setVoice, onQuestionChange, loadVoices, syncSettingsVoice, preview, syncToastLift };
})();
window.ReadAloud = ReadAloud;
