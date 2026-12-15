// Başlangıç politikasıdır; öğrenme veya YDS başarısı garantisi değildir.
import { unknownOrder } from './priority.js';
export const levels = ['Yeni', 'Öğreniliyor', 'Tanıdık', 'Bilinen', 'Pekiştiriliyor', 'Kalıcı'];
const statuses = ['new', 'learning', 'familiar', 'known', 'reinforcing', 'mastered'];
const day = 86400000;
const intervals = [10 / 1440, 1, 3, 7, 15, 30, 60, 90];
export function localDate(time) {
  const d = new Date(time);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export function validExamDate(value, now) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? '')) return false;
  const d = new Date(`${value}T12:00:00`);
  return Number.isFinite(d.getTime()) && localDate(d) === value && value >= localDate(now);
}
export function schedule(previous, history, { result, method, mode, reviewedAt, sessionId, examDate }, exam = null) {
  if (result === 'skipped') return {};
  const success = ['correct', 'known'].includes(result);
  const sameSession = history.some(row => row.session_id === sessionId && row.result !== 'skipped');
  const hasPermanentDate = previous.next_review != null;
  const legacyDue = !hasPermanentDate && previous.last_review != null && reviewedAt >= previous.last_review;
  const due = hasPermanentDate ? reviewedAt >= previous.next_review : previous.last_review == null || legacyDue;
  const eligible = due && !sameSession && mode === 'permanent';
  if (legacyDue && eligible && success) {
    // Kuyruğa döndürülen eski kayıt için ilk takvimi kur; eski öğrenme seviyesi sabit kalır.
    const interval = previous.interval_days > 0 ? previous.interval_days : intervals[0];
    return { interval_days: interval, next_review: reviewedAt + Math.round(interval * day) };
  }
  let stage = Math.max(1, previous.stage);
  const wins = history.filter(row => ['correct', 'known'].includes(row.result));
  const differentDay = wins.some(row => localDate(row.reviewed_at) !== localDate(reviewedAt));
  const methods = new Set([...wins.map(row => row.method), method]);
  const delayed = previous.last_review ? reviewedAt - previous.last_review : 0;
  if (eligible && success) {
    if (wins.length >= 1) stage = Math.max(stage, 2);
    if (wins.length >= 2 && differentDay) stage = Math.max(stage, 3);
    if (stage >= 3 && methods.size >= 2 && delayed >= 7 * day) stage = Math.max(stage, 4);
    if (stage >= 4 && methods.size >= 2 && delayed >= 15 * day && previous.consecutive_correct >= 1) stage = 5;
  } else if (['incorrect', 'unknown'].includes(result)) stage = Math.max(1, stage - 2);
  const update = { stage, status: statuses[stage], mastery_score: stage * 20,
    lapse_count: previous.lapse_count + Number(['incorrect', 'unknown'].includes(result)) };
  if (mode === 'permanent') {
    let interval = previous.interval_days;
    if (!success) interval = result === 'hard' ? Math.max(10 / 1440, interval / 2) : 10 / 1440;
    else if (eligible) {
      const index = previous.last_review ? Math.min(intervals.length - 1, Math.max(0, intervals.findIndex(i => i >= interval)) + 1) : 0;
      interval = intervals[index];
    }
    // Erken veya aynı oturumdaki doğru, mevcut son tarihi ileri itmez.
    if (!success || eligible) Object.assign(update, { interval_days: interval, next_review: reviewedAt + Math.round(interval * day) });
  }
  // Sınav/hızlı testteki ilk gerçek cevap da kalıcı kuyruğa giriş oluşturur.
  // Önceden kurulmuş kalıcı tekrar tarihi ve aralığına dokunulmaz.
  if (mode !== 'permanent' && previous.next_review == null) {
    const interval = previous.interval_days > 0 ? previous.interval_days : intervals[0];
    Object.assign(update, { interval_days: interval, next_review: reviewedAt + Math.round(interval * day) });
  }
  if (mode === 'exam' && validExamDate(examDate, reviewedAt)) {
    const hours = success ? [5 / 60, 2, 24, 48, 96][Math.min(4, exam?.stage ?? 0)] : 5 / 60;
    const end = new Date(`${examDate}T23:59:59`).getTime();
    update.exam = { examDate, intervalHours: hours, nextReview: Math.min(end, reviewedAt + Math.round(hours * 3600000)),
      stage: success ? (exam?.stage ?? 0) + Number(!sameSession) : Math.max(0, (exam?.stage ?? 0) - 1) };
  }
  return update;
}

export function shuffle(values, random = Math.random) {
  const result = [...values];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.min(i, Math.max(0, Math.floor(random() * (i + 1))));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function daysUntil(examDate, now) {
  const utcDay = value => { const [year, month, dayOfMonth] = value.split('-').map(Number); return Date.UTC(year, month - 1, dayOfMonth); };
  return Math.round((utcDay(examDate) - utcDay(localDate(now))) / day);
}

function newWordQueue(items, words) {
  const groups = new Map();
  for (const item of items) {
    const wordId = item.m.word_id ?? item.m.id;
    if (!groups.has(wordId)) groups.set(wordId, []);
    groups.get(wordId).push(item);
  }
  const heads = [...groups].map(([wordId, meanings]) => ({ wordId, meanings,
    hint: words.priorityHint?.(wordId) ?? null }));
  const evidence = heads.filter(x => x.hint?.hint != null).sort((a, b) => b.hint.hint - a.hint.hint || a.wordId - b.wordId);
  const unknown = heads.filter(x => x.hint?.hint == null).sort((a, b) =>
    words.priorityHint ? unknownOrder(a.wordId) - unknownOrder(b.wordId) || a.wordId - b.wordId : a.wordId - b.wordId);
  const ordered = [];
  let i = 0, j = 0;
  while (i < evidence.length || j < unknown.length) {
    for (let n = 0; n < 3 && i < evidence.length; n++) ordered.push(evidence[i++]);
    if (j < unknown.length) ordered.push(unknown[j++]);
    if (i === evidence.length && j < unknown.length) { ordered.push(...unknown.slice(j)); break; }
  }
  // Önce her kelimenin bir anlamı; sonra aynı kelimenin diğer anlamları.
  return [...ordered.map(x => x.meanings[0]), ...ordered.flatMap(x => x.meanings.slice(1))];
}

export function planStudy(words, progress, { mode = 'permanent', count = 10, now = Date.now(), random = Math.random,
  examDate, dailyNewLimit = 30, meaningIds = null } = {}) {
  if (!Number.isInteger(count) || count < 1 || count > 100 || !Number.isInteger(dailyNewLimit) || dailyNewLimit < 0 || dailyNewLimit > 100) {
    throw new RangeError('Çalışma kotası geçersiz.');
  }
  if (meaningIds != null && (!Array.isArray(meaningIds) || meaningIds.length > 20000
    || !meaningIds.every(id => Number.isSafeInteger(id) && id > 0))) throw new RangeError('Filtreli anlam kimlikleri geçersiz.');
  const allowed = meaningIds == null ? null : new Set(meaningIds);
  const pool = allowed ? words.studyCandidates().filter(m => allowed.has(m.id)) : words.studyCandidates();
  if (mode === 'quick_test') return { ids: shuffle(pool, random).slice(0, count).map(m => m.id),
    summary: { mode, sessionQuota: count, dailyNewLimit, newToday: null, newSelected: null, dueSelected: null } };
  const dateValid = validExamDate(examDate, now);
  if (mode === 'exam' && !dateValid) throw new RangeError('Sınav tarihi bugün veya gelecekte olmalı.');
  const schedules = new Map(progress.scheduleRows(mode === 'exam' && dateValid ? examDate : null).map(p => [p.meaning_id, p]));
  const due = [], fresh = [];
  for (const m of pool) {
    const p = schedules.get(m.id);
    // Eski sınav/hızlı test kayıtlarında last_review dolu, next_review NULL olabilir.
    // Bunları geçmişi değiştirmeden kalıcı tekrar olarak vadesi gelmiş kabul et.
    const permanentDue = p?.next_review ?? p?.last_review ?? Infinity;
    const examDue = mode === 'exam' && dateValid && p?.exam_date === examDate ? p.exam_next_review ?? Infinity : Infinity;
    const nextDue = Math.min(permanentDue, examDue);
    const item = { m, p, due: nextDue };
    if (nextDue <= now) due.push(item);
    else if (!p?.last_review) fresh.push(item);
  }
  due.sort((a, b) => a.due - b.due || (a.p?.stage ?? 0) - (b.p?.stage ?? 0)
    || (b.p?.lapse_count ?? 0) - (a.p?.lapse_count ?? 0) || a.m.id - b.m.id);
  const dueSelected = due.slice(0, count);
  const newToday = progress.newMeaningCount?.(now) ?? 0;
  const examDays = mode === 'exam' ? daysUntil(examDate, now) : null;
  const examNewLimit = examDays == null || examDays > 3 ? dailyNewLimit : examDays <= 1 ? 0 : Math.min(10, dailyNewLimit);
  const newRemaining = Math.max(0, Math.min(examNewLimit - newToday, count - dueSelected.length));
  const newSelected = newWordQueue(fresh, words).slice(0, newRemaining);
  return { ids: [...dueSelected, ...newSelected].map(x => x.m.id),
    summary: { mode, sessionQuota: count, dailyNewLimit: examNewLimit, newToday,
      dueAvailable: due.length, dueSelected: dueSelected.length, newAvailable: fresh.length,
      newSelected: newSelected.length, examDays,
      evidenceSelected: newSelected.filter(x => words.priorityHint?.(x.m.word_id ?? x.m.id)?.hint != null).length,
      unknownSelected: newSelected.filter(x => words.priorityHint?.(x.m.word_id ?? x.m.id)?.hint == null).length } };
}

export function studyQueue(words, progress, options = {}) { return planStudy(words, progress, options).ids; }
