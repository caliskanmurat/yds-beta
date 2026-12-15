// Analiz, yalnız cihazdaki gerçek olaylardan ve etkin anlam havuzundan türetilir.
const dayKey = ms => {
  const date = new Date(ms);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};
const startOfDay = ms => { const date = new Date(ms); date.setHours(0, 0, 0, 0); return date; };
const startOfWeek = ms => { const date = startOfDay(ms); date.setDate(date.getDate() - (date.getDay() + 6) % 7); return date; };
const monthKey = ms => dayKey(ms).slice(0, 7);
const emptyBucket = key => ({ key, answers: 0, newMeanings: 0, objectiveCorrect: 0,
  objectiveIncorrect: 0, skips: 0, activeMs: 0 });

function historyBuckets(history, durationOnly, now, period, count) {
  const dates = [];
  for (let i = count - 1; i >= 0; i--) {
    const date = period === 'month' ? startOfDay(now) : period === 'week' ? startOfWeek(now) : startOfDay(now);
    if (period === 'month') { date.setDate(1); date.setMonth(date.getMonth() - i); }
    else date.setDate(date.getDate() - i * (period === 'week' ? 7 : 1));
    dates.push(period === 'month' ? monthKey(date.getTime()) : dayKey(date.getTime()));
  }
  const buckets = new Map(dates.map(key => [key, emptyBucket(key)]));
  const first = new Map();
  for (const row of history) {
    if (row.result !== 'skipped' && !first.has(row.meaning_id)) first.set(row.meaning_id, row.id);
  }
  for (const row of history) {
    const date = period === 'week' ? startOfWeek(row.reviewed_at).getTime() : row.reviewed_at;
    const key = period === 'month' ? monthKey(date) : dayKey(date);
    const bucket = buckets.get(key);
    if (!bucket) continue;
    bucket.answers++;
    if (row.result === 'correct') bucket.objectiveCorrect++;
    if (row.result === 'incorrect') bucket.objectiveIncorrect++;
    if (row.result === 'skipped') bucket.skips++;
    if (row.result !== 'skipped' && first.get(row.meaning_id) === row.id) bucket.newMeanings++;
    bucket.activeMs += row.duration_ms ?? 0;
  }
  for (const row of durationOnly) {
    const date = period === 'week' ? startOfWeek(row.at).getTime() : row.at;
    const key = period === 'month' ? monthKey(date) : dayKey(date);
    const bucket = buckets.get(key);
    if (bucket) bucket.activeMs += row.durationMs;
  }
  return [...buckets.values()];
}

function durationEvidence(data, activeIds) {
  const durationOnly = data.history.filter(row => !activeIds.has(row.meaning_id) && row.duration_ms > 0)
    .map(row => ({ at: row.reviewed_at, durationMs: row.duration_ms }));
  const answerBySession = new Map();
  for (const row of data.history) answerBySession.set(row.session_id,
    (answerBySession.get(row.session_id) ?? 0) + (row.duration_ms ?? 0));
  let undatedActiveMs = 0;
  for (const session of data.sessions ?? []) {
    let game;
    try { game = JSON.parse(session.session_state_json ?? '{}').game; } catch { continue; }
    if (!game || !Number.isSafeInteger(game.activeMs) || game.activeMs < 0) continue;
    // Oyun toplamı oturumun eski ham/aşılmış alanından daha güvenilirdir.
    let remaining = Math.max(0, game.activeMs - (answerBySession.get(session.id) ?? 0));
    for (const event of Array.isArray(game.durationEvents) ? game.durationEvents : []) {
      if (!Number.isSafeInteger(event.at) || !Number.isSafeInteger(event.durationMs)
        || event.at < session.start_at || event.durationMs <= 0) continue;
      const accepted = Math.min(remaining, event.durationMs);
      if (accepted) durationOnly.push({ at: event.at, durationMs: accepted });
      remaining -= accepted;
    }
    // Eski oturumlarda checkpoint zaman damgası yok: toplam korunur, gün uydurulmaz.
    undatedActiveMs += remaining;
  }
  return { durationOnly, undatedActiveMs };
}

function streaks(history, now) {
  const days = [...new Set(history.filter(row => row.result !== 'skipped').map(row => dayKey(row.reviewed_at)))].sort();
  let best = 0, run = 0, previous = null;
  for (const key of days) {
    const date = new Date(`${key}T12:00:00`);
    const adjacent = previous && Math.round((date - previous) / 86400000) === 1;
    run = adjacent ? run + 1 : 1;
    best = Math.max(best, run); previous = date;
  }
  const today = dayKey(now), yesterday = new Date(startOfDay(now)); yesterday.setDate(yesterday.getDate() - 1);
  return { current: days.at(-1) === today || days.at(-1) === dayKey(yesterday.getTime()) ? run : 0,
    best, recordedDays: days.length };
}

export function analyseProgress(words, data, now = Date.now()) {
  const active = words.filterData().meanings;
  const activeIds = new Set(active.map(row => row.id));
  const progress = new Map(data.progressRows.filter(row => activeIds.has(row.meaning_id))
    .map(row => [row.meaning_id, row]));
  const wordMeanings = new Map();
  for (const meaning of active) {
    if (!wordMeanings.has(meaning.word_id)) wordMeanings.set(meaning.word_id, []);
    wordMeanings.get(meaning.word_id).push(meaning.id);
  }
  const masteredMeanings = [...progress.values()].filter(row => row.archived !== 1 && row.status === 'mastered').length;
  const masteredWords = [...wordMeanings.values()].filter(ids => ids.every(id => progress.get(id)?.status === 'mastered')).length;
  const history = data.history.filter(row => activeIds.has(row.meaning_id));
  const { durationOnly, undatedActiveMs } = durationEvidence(data, activeIds);
  const methods = new Map();
  for (const row of history) {
    if (!methods.has(row.method)) methods.set(row.method, { method: row.method, correct: 0, incorrect: 0,
      selfReports: 0, skipped: 0 });
    const m = methods.get(row.method);
    if (row.result === 'correct') m.correct++;
    else if (row.result === 'incorrect') m.incorrect++;
    else if (row.result === 'skipped') m.skipped++;
    else m.selfReports++;
  }
  const weak = [...progress.values()].filter(row => row.incorrect_count > 0 || row.lapse_count > 0
    || row.review_count >= 3 && row.correct_count / row.review_count < .6)
    .sort((a, b) => b.incorrect_count + b.lapse_count - a.incorrect_count - a.lapse_count
      || a.meaning_id - b.meaning_id).slice(0, 10);
  const due = [...progress.values()].filter(row => row.archived !== 1 && row.last_review != null
    && (row.next_review == null || row.next_review <= now)).length;
  const nextWeek = [...progress.values()].filter(row => row.archived !== 1
    && row.next_review > now && row.next_review <= now + 7 * 86400000).length;
  const known = [...progress.values()].filter(row => row.archived !== 1
    && ['known', 'reinforcing', 'mastered'].includes(row.status)).length;
  const observedWords = [...wordMeanings.keys()].filter(id => words.filterData().examsByWord?.has(id));
  const observedStudiedWords = observedWords.filter(id => wordMeanings.get(id).some(meaningId =>
    ['known', 'reinforcing', 'mastered'].includes(progress.get(meaningId)?.status))).length;
  const versions = [...new Set(history.map(row => row.content_version))];
  const confusion = data.confusions.filter(row => activeIds.has(row.target_meaning_id)
    && activeIds.has(row.selected_meaning_id)).sort((a, b) => b.wrong_count - a.wrong_count).slice(0, 10);
  let forgetting = 0;
  const priorSuccess = new Set();
  for (const row of [...history].sort((a, b) => a.reviewed_at - b.reviewed_at || a.id.localeCompare(b.id))) {
    if (['incorrect', 'hard', 'unknown'].includes(row.result) && priorSuccess.has(row.meaning_id)
      && row.due_before != null && row.due_before <= row.reviewed_at) forgetting++;
    if (['correct', 'known'].includes(row.result)) priorSuccess.add(row.meaning_id);
  }
  return { totalWords: wordMeanings.size, totalMeanings: active.length, masteredWords, masteredMeanings,
    known, due, nextWeek, weak, confusion, forgetting,
    observedWords: observedWords.length, observedStudiedWords,
    methods: [...methods.values()].sort((a, b) => a.method.localeCompare(b.method)),
    daily: historyBuckets(history, durationOnly, now, 'day', 14),
    weekly: historyBuckets(history, durationOnly, now, 'week', 8),
    monthly: historyBuckets(history, durationOnly, now, 'month', 12), streak: streaks(history, now),
    activeMs: history.reduce((sum, row) => sum + (row.duration_ms ?? 0), 0)
      + durationOnly.reduce((sum, row) => sum + row.durationMs, 0) + undatedActiveMs,
    undatedActiveMs,
    timedAnswers: history.filter(row => row.duration_ms > 0).length + durationOnly.length
      + Number(undatedActiveMs > 0),
    historyCount: history.length, versions,
    gameRecords: data.gameRecords,
    badges: [
      ...[100, 500, 1000].map(target => ({ key: `mastered_words_${target}`, label: `${target} öğrenilmiş kelime`,
        earned: masteredWords >= target, unlockedAt: data.achievements.find(row => row.achievement_key === `mastered_words_${target}`)?.unlocked_at ?? null })),
      ...[5, 10, 25].map(target => ({ key: `game_streak_${target}`, label: `${target} doğru oyun serisi`,
        earned: data.achievements.some(row => row.achievement_key === `game_streak_${target}`),
        unlockedAt: data.achievements.find(row => row.achievement_key === `game_streak_${target}`)?.unlocked_at ?? null }))] };
}
