/* QuizTimer — single source of truth for quiz duration and timer setup.
   To change defaults/options later, edit the constants below only. */
const QuizTimer = (() => {
  const OPTIONS = [5, 10, 15, 20, 30, 45, 60];
  const DEFAULT_MINUTES = 5;
  const PRACTICE_MINUTES = 5;
  const MIN_MINUTES = 1;
  const MAX_MINUTES = 60;

  function defaultMinutes(raw) {
    const minutes = Number(raw);
    return OPTIONS.includes(minutes) ? minutes : DEFAULT_MINUTES;
  }

  function clampMinutes(raw, fallback = DEFAULT_MINUTES) {
    const minutes = Number(raw);
    if (!Number.isFinite(minutes)) return defaultMinutes(fallback);
    return Math.min(MAX_MINUTES, Math.max(MIN_MINUTES, Math.round(minutes)));
  }

  function secondsFor(minutes) {
    return clampMinutes(minutes) * 60;
  }

  // Resolution order: JSON duration -> saved session/result duration -> user default.
  function resolveMinutes(...candidates) {
    const explicit = candidates.find(value => Number.isFinite(Number(value)) && Number(value) > 0);
    const fallback = typeof settings !== "undefined" ? settings?.defaultDuration : DEFAULT_MINUTES;
    return clampMinutes(explicit ?? fallback ?? DEFAULT_MINUTES);
  }

  // Freshly initialize the exam timer for a loaded quiz.
  function reset({ jsonMinutes, savedMinutes, running = false } = {}) {
    const minutes = resolveMinutes(jsonMinutes, savedMinutes);
    quizDurationMinutes = minutes;
    seconds = secondsFor(minutes);
    timerState.examSeconds = seconds;
    timerState.practiceSeconds = PRACTICE_MINUTES * 60;
    timerState.running = !!running;
    updateTimerUI();
    return minutes;
  }

  // When the Settings default duration changes, retime the active quiz immediately.
  function applySettingToActive() {
    const minutes = resolveMinutes();
    if (typeof questions === "undefined" || !questions.length || examFinished) {
      toast(`Default duration: ${minutes} min`);
      return minutes;
    }
    quizDurationMinutes = minutes;
    seconds = secondsFor(minutes);
    timerState.examSeconds = seconds;
    timerState.running = mode === "exam";
    updateTimerUI();
    if (typeof saveSessionSoon === "function") saveSessionSoon();
    toast(`Timer set to ${minutes} min`);
    return minutes;
  }

  return { OPTIONS, DEFAULT_MINUTES, PRACTICE_MINUTES, defaultMinutes, clampMinutes, secondsFor, resolveMinutes, reset, applySettingToActive };
})();
