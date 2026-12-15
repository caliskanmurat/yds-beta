// Oyun seçimi ve puanlama, öğrenme düzeyinden bağımsızdır.
import { dynamicQuestion, matchingQuestion } from './questions.js';

export const activeGameTypes = Object.freeze(['quick', 'timed', 'endless', 'streak', 'weak']);
export const allGameTypes = Object.freeze(['quick', 'timed', 'endless', 'streak', 'mixed', 'weak']);
export const gameTypes = activeGameTypes;
export const gameNames = Object.freeze({ quick: 'Hızlı Test', timed: 'Zamana Karşı', endless: 'Sonsuz Test',
  streak: 'Doğru Cevap Serisi', mixed: 'Karışık Test', weak: 'Zayıf Kelimeler' });

export function newGame(type, difficulty = 'standard') {
  if (type === 'mixed') throw new RangeError('Karışık Test kullanımdan kaldırılmıştır.');
  if (!activeGameTypes.includes(type) || !['standard', 'review'].includes(difficulty)) throw new RangeError('Oyun seçimi geçersiz.');
  return { type, difficulty, score: 0, streak: 0, bestStreak: 0, correct: 0, incorrect: 0,
    skipped: 0, selfReports: 0, activeMs: 0, timeLimitMs: type === 'timed' ? 60000 : null,
    checkpointDurations: {}, durationEvents: [] };
}

export function validGame(game) {
  return game && allGameTypes.includes(game.type) && ['standard', 'review'].includes(game.difficulty)
    && ['score', 'streak', 'bestStreak', 'correct', 'incorrect', 'skipped', 'selfReports', 'activeMs']
      .every(key => Number.isSafeInteger(game[key]) && game[key] >= 0)
    && game.streak <= game.bestStreak && game.bestStreak <= game.correct
    && game.score <= game.correct * 110
    && game.timeLimitMs === (game.type === 'timed' ? 60000 : null)
    && (game.timeLimitMs === null || game.activeMs <= game.timeLimitMs)
    && (game.checkpointDurations == null || game.checkpointDurations
      && typeof game.checkpointDurations === 'object' && !Array.isArray(game.checkpointDurations))
    && (game.durationEvents == null || Array.isArray(game.durationEvents));
}

export function gameAnswer(game, result, durationMs = 0) {
  if (!validGame(game) || !Number.isSafeInteger(durationMs) || durationMs < 0 || durationMs > 3600000
    || !['correct', 'incorrect', 'skipped', 'known', 'hard', 'unknown'].includes(result)) {
    throw new RangeError('Oyun cevabı geçersiz.');
  }
  const next = { ...game, activeMs: game.activeMs + durationMs };
  if (result === 'correct') {
    next.correct++; next.streak++; next.bestStreak = Math.max(next.bestStreak, next.streak);
    next.score += 100 + (next.streak % 5 === 0 ? 50 : 0);
  } else if (result === 'incorrect') { next.incorrect++; next.streak = 0; }
  else if (result === 'skipped') { next.skipped++; next.streak = 0; }
  else { next.selfReports++; next.streak = 0; }
  return next;
}

export function gameCandidates(words, progressRows, type, difficulty, { count = 10, used = [], random = Math.random,
  questionFormatVersion = 3 } = {}) {
  if (!allGameTypes.includes(type) || !['standard', 'review'].includes(difficulty)
    || !Number.isInteger(count) || count < 1 || count > 100) throw new RangeError('Oyun havuzu geçersiz.');
  const personal = new Map(progressRows.map(row => [row.meaning_id, row]));
  const excluded = new Set(used);
  const pool = words.studyCandidates().filter(row => {
    if (excluded.has(row.id)) return false;
    const p = personal.get(row.id);
    if (type === 'weak') return p && (p.incorrect_count > 0 || p.lapse_count > 0 || p.status === 'reinforcing'
      || p.review_count >= 3 && p.correct_count / p.review_count < .6);
    return difficulty === 'standard' || p && (p.last_review != null || p.incorrect_count > 0);
  });
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const ids = [];
  for (const row of pool) {
    if (dynamicQuestion(words, row.id, () => .37, questionFormatVersion)) ids.push(row.id);
    if (ids.length === count) break;
  }
  return ids;
}

export function mixedGameSelection(words, candidateIds, randomForId) {
  for (const id of candidateIds) {
    const snapshot = matchingQuestion(words, id, randomForId(id), candidateIds);
    if (!snapshot) continue;
    const targetId = snapshot.question.meaning_id;
    const group = [targetId, ...snapshot.options.filter(x => x.meaning_id !== targetId).map(x => x.meaning_id)];
    return { snapshot, ids: [...group, ...candidateIds.filter(x => !group.includes(x))].slice(0, 10) };
  }
  return null;
}
