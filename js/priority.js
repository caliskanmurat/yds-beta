// Deneysel kelime düzeyi çalışma ipucu; nihai YDS önem puanı değildir.
export const priorityModel = 'a6-word-hint-v1';
const usageWeight = Object.freeze({ correct_answer: .8, stem: .6, passage: .6, translation: .6,
  distractor: .4, other: .4, unknown: .25 });
const confidenceOrder = Object.freeze({ unknown: 0, low: 1, medium: 2, high: 3 });
const rounded = value => Math.round(value * 1e6) / 1e6;

function floorConfidence(values) {
  return values.length ? values.reduce((a, b) => (confidenceOrder[a] ?? 0) <= (confidenceOrder[b] ?? 0) ? a : b) : null;
}

export function wordHint(occurrences = [], academic = []) {
  const valid = occurrences.filter(row => row.verification_status !== 'rejected');
  const sessions = new Map(), years = new Map(), usages = new Set();
  for (const row of valid) {
    const key = `${row.year}:${row.exam_id}`;
    sessions.set(key, Math.max(sessions.get(key) ?? 0, usageWeight[row.usage_type] ?? usageWeight.unknown));
    usages.add(row.usage_type);
  }
  for (const [key, weight] of sessions) {
    const year = Number(key.split(':', 1)[0]);
    if (!years.has(year)) years.set(year, []);
    years.get(year).push(weight);
  }
  const academicMembership = academic.length > 0;
  const balanced = [...years].sort((a, b) => a[0] - b[0]).reduce((total, [, weights]) =>
    total + Math.min(1, weights.sort((a, b) => b - a).slice(0, 2).reduce((sum, weight) => sum + weight, 0)), 0)
    + (academicMembership ? .25 : 0);
  const statuses = new Set([...valid.map(row => row.verification_status), ...academic.map(row => row.verification_status)]);
  const verification = !statuses.size ? 'no_evidence' : statuses.size > 1 ? 'mixed_verification'
    : statuses.has('verified') ? 'verified_word_evidence' : 'preliminary_unreviewed';
  return Object.freeze({ hint: balanced ? rounded(balanced) : null,
    coverage: Object.freeze({ observations: valid.length, sessions: sessions.size, years: years.size,
      usageTypes: Object.freeze([...usages].sort()), academicMembership,
      sessions2015: [...sessions.keys()].filter(key => key.startsWith('2015:')).length }),
    reliability: Object.freeze({ verification,
      sourceConfidenceFloor: floorConfidence([...valid.map(row => row.source_confidence ?? 'unknown'), ...academic.map(row => row.confidence ?? 'unknown')]),
      examMatchConfidenceFloor: floorConfidence(valid.map(row => row.match_confidence ?? 'unknown')) }) });
}

export function priorityIndex(words, occurrences, academic) {
  const byWord = new Map(), academicByWord = new Map(), result = new Map();
  for (const row of occurrences) {
    if (!byWord.has(row.word_id)) byWord.set(row.word_id, []);
    byWord.get(row.word_id).push(row);
  }
  for (const row of academic) {
    if (row.metric_type !== 'membership' || row.verification_status === 'rejected') continue;
    if (!academicByWord.has(row.word_id)) academicByWord.set(row.word_id, []);
    academicByWord.get(row.word_id).push(row);
  }
  for (const word of words) if (word.active) {
    result.set(word.id, wordHint(byWord.get(word.id), academicByWord.get(word.id)));
  }
  return Object.freeze({ model: priorityModel, count: result.size, get: wordId => result.get(wordId) ?? null });
}

// Kanıtsız kuyrukta sabit ama ID sırasından bağımsız bağlayıcı.
export function unknownOrder(wordId) {
  let hash = 2166136261;
  for (const ch of `${priorityModel}:${wordId}`) hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619) >>> 0;
  return hash;
}
