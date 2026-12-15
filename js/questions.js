import { requireValue } from './core.js';
import { shuffle } from './learning.js';

const fold = text => String(text ?? '').normalize('NFKC').toLocaleLowerCase('tr-TR').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const lemmaKey = text => String(text ?? '').normalize('NFKC').toLocaleLowerCase('en-US').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const translations = new WeakMap();
const connectors = new Set(['ve', 'veya', 'ya', 'da', 'de', 'ile']);
function translation(meaning) {
  let value = translations.get(meaning);
  if (!value || value.text !== meaning.meaning_tr) {
    const normalized = fold(meaning.meaning_tr);
    value = { text: meaning.meaning_tr, normalized, tokens: normalized.split(' ').filter(x => x.length > 1 && !connectors.has(x)) };
    translations.set(meaning, value);
  }
  return value;
}
function overlaps(a, b) {
  const x = translation(a), y = translation(b);
  // Ortak çeviri parçaları ve yakın yazımlı türevler ihtiyatla elenir; bu dilsel doğrulama değildir.
  return x.normalized === y.normalized || x.tokens.some(t => y.tokens.some(u =>
    t === u || t.length >= 6 && u.length >= 6 && t.slice(0, 4) === u.slice(0, 4)));
}
const usable = m => m?.active && ['unreviewed', 'verified'].includes(m.verification_status) && Boolean(fold(m.meaning_tr));
const pools = new WeakMap();
function candidates(words, part) {
  // Yalnız değişmez sürüm indeksi önbelleğe alınır; test/harici nesneler bayat sonuç taşımaz.
  let cache = Object.isFrozen(words) ? pools.get(words) : null;
  if (!cache && Object.isFrozen(words)) { cache = new Map(); pools.set(words, cache); }
  if (cache?.has(part)) return cache.get(part);
  const result = (words.candidates?.(part) ?? words.studyMeanings()).filter(m => usable(m) && m.part_of_speech === part);
  cache?.set(part, result); return result;
}
function sample(values, limit, random) {
  const swaps = new Map(), result = [];
  for (let left = values.length; left > Math.max(0, values.length - limit); left--) {
    const index = Math.min(left - 1, Math.max(0, Math.floor(random() * left)));
    result.push(values[swaps.get(index) ?? index]); swaps.set(index, swaps.get(left - 1) ?? left - 1);
  }
  return result;
}

function compatible(words, a, b) {
  if (a.word_id === b.word_id || a.part_of_speech !== b.part_of_speech) return false;
  if (a.cefr_level && b.cefr_level && a.cefr_level !== b.cefr_level) return false;
  const aw = words.getWord(a.word_id), bw = words.getWord(b.word_id);
  if (lemmaKey(aw.lemma) === lemmaKey(bw.lemma)) return false;
  const allA = words.meaningsForWord(a.word_id), allB = words.meaningsForWord(b.word_id);
  if (allA.some(x => allB.some(y => overlaps(x, y)))) return false;
  for (const [word, other] of [[aw, bw], [bw, aw]]) {
    if (words.families(word.id).some(r => r.related_word_id === other.id || r.word_id === other.id || lemmaKey(r.related_text) === lemmaKey(other.lemma))) return false;
  }
  // Doğrulanmamış ilişkiler bile olası eşdeğerlik olarak dışlanır; iki yön ve metinsel hedefler dahil.
  for (const [left, right, other] of [[allA, allB, bw], [allB, allA, aw]]) {
    for (const m of left) {
      const related = words.synonymClosure(m.id);
      if (right.some(r => related.ids.includes(r.id)) || related.texts.some(t => lemmaKey(t) === lemmaKey(other.lemma))) return false;
    }
  }
  return true;
}
function buildQuestion(words, meaningId, random, kind, count, allowedIds = null) {
  words = words.questionIndex?.() ?? words;
  const target = words.getMeaning(meaningId);
  if (!usable(target) || !words.getWord(target.word_id)?.active) return null;
  const selected = [target];
  const allowed = allowedIds ? new Set(allowedIds) : null;
  const eligible = allowed ? candidates(words, target.part_of_speech).filter(m => allowed.has(m.id))
    : candidates(words, target.part_of_speech);
  // Çakışan büyük havuz sınırsız taranmaz. Güvenli seçenekler yetmezse yalnız bu anlam kart olur.
  for (const candidate of sample(eligible, 200, random)) {
    if (selected.every(m => compatible(words, m, candidate))) selected.push(candidate);
    if (selected.length === count) break;
  }
  if (selected.length < count) return null;
  return snapshot(words, target, shuffle(selected, random), kind);
}
export function dynamicQuestion(words, meaningId, random = Math.random, formatVersion = 3) {
  requireValue([2, 3].includes(formatVersion), 'QUESTION_STALE', 'Soru biçim sürümü geçersiz.');
  return buildQuestion(words, meaningId, random, `dynamic-learning-v${formatVersion}`, formatVersion === 3 ? 5 : 4);
}
export function matchingQuestion(words, meaningId, random = Math.random, allowedIds = null, formatVersion = 3) {
  requireValue([2, 3].includes(formatVersion), 'QUESTION_STALE', 'Eşleştirme biçim sürümü geçersiz.');
  return buildQuestion(words, meaningId, random, `a7-matching-v${formatVersion}`, formatVersion === 3 ? 5 : 4, allowedIds);
}
export function matchingStudyGroup(words, orderedIds, dueCount, randomForTarget) {
  requireValue(Array.isArray(orderedIds) && orderedIds.every(id => Number.isSafeInteger(id) && id > 0)
    && Number.isInteger(dueCount) && dueCount >= 0 && dueCount <= orderedIds.length
    && typeof randomForTarget === 'function', 'INVALID_INPUT', 'Eşleştirme adayları geçersiz.');
  const pools = dueCount >= 5 ? [orderedIds.slice(0, dueCount), orderedIds] : [orderedIds];
  for (const allowed of pools) {
    const byPart = new Map();
    for (const id of allowed) {
      const part = words.getMeaning(id)?.part_of_speech;
      byPart.set(part, (byPart.get(part) ?? 0) + 1);
    }
    for (const id of allowed) {
      if ((byPart.get(words.getMeaning(id)?.part_of_speech) ?? 0) < 5) continue;
      for (let variant = 0; variant < 4; variant++) {
        const snapshot = matchingQuestion(words, id, randomForTarget(id, variant), allowed);
        if (!snapshot) continue;
        const selected = new Set(snapshot.options.map(option => option.meaning_id));
        return { snapshot, ids: [id, ...orderedIds.filter(candidateId => candidateId !== id && selected.has(candidateId))] };
      }
    }
  }
  return null;
}
export function matchingForMeaning(words, group, meaningId) {
  requireValue(['a7-matching-v2', 'a7-matching-v3'].includes(group?.kind)
    && group.options?.some(x => x.meaning_id === meaningId),
    'QUESTION_STALE', 'Eşleştirme grubu geçersiz.');
  const source = words.questionIndex?.() ?? words;
  const target = source.getMeaning(meaningId);
  const items = group.options.map(x => source.getMeaning(x.meaning_id));
  const shown = snapshot(source, target, items, group.kind);
  validateDynamic(words, shown);
  return shown;
}
function snapshot(words, target, meanings, kind = 'dynamic-learning-v2') {
  return { kind, datasetId: words.info.dataset_id, contentVersion: words.info.content_version,
    question: { id: target.id, meaning_id: target.id, question_type: kind.startsWith('a7-matching-') ? 'word_matching' : 'meaning_en_tr',
      stem: `${words.getWord(target.word_id).lemma} (${target.part_of_speech})`, context: target.definition_en ?? '' },
    options: meanings.map(m => ({ id: m.id, meaning_id: m.id, option_text: m.meaning_tr, is_correct: Number(m.id === target.id),
      ...(kind.startsWith('a7-matching-') ? { word_text: words.getWord(m.word_id).lemma } : {}) })) };
}
export function validateDynamic(words, shown) {
  words = words.questionIndex?.() ?? words;
  const count = ['dynamic-learning-v3', 'a7-matching-v3'].includes(shown?.kind) ? 5
    : ['dynamic-learning-v2', 'a7-matching-v1', 'a7-matching-v2'].includes(shown?.kind) ? 4 : 0;
  requireValue(count && shown.question && shown.options?.length === count
    && new Set(shown.options.map(x => x.id)).size === count,
    'QUESTION_STALE', 'Dinamik soru yapısı geçersiz.');
  const target = words.getMeaning(shown.question.meaning_id);
  const items = shown.options.map(x => words.getMeaning(x.meaning_id));
  requireValue(usable(target) && items.every(x => usable(x)
    && words.getWord(x.word_id)?.active) && items.some(x => x.id === target.id)
    && items.every((a, i) => items.slice(i + 1).every(b => compatible(words, a, b)))
    && JSON.stringify(shown) === JSON.stringify(snapshot(words, target, items, shown.kind)), 'QUESTION_STALE', 'Soru değişti veya güvenli seçenek koşulları sağlanmıyor.');
}
