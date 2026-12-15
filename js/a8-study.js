// A8 seçimleri ortak içerik ve kişisel ilerleme arasında salt okunur hesaplanır.
import { unknownOrder } from './priority.js';

const key = (value, language) => String(value ?? '').normalize('NFKC')
  .toLocaleLowerCase(language === 'tr' ? 'tr-TR' : 'en-US').trim();
const hasAny = (wanted, actual) => !wanted?.length || actual.some(value => wanted.includes(value));

export function filterMeanings(words, progress, filters = {}, now = Date.now()) {
  const data = words.filterData();
  const personal = new Map(progress.filterProgress().map(row => [row.meaning_id, row]));
  const favorites = new Set(progress.favorites().map(row => row.word_id));
  const listItems = filters.listId ? new Set(progress.listItems(filters.listId).map(row => row.meaning_id)) : null;
  const query = key(filters.query, filters.language);
  const examFiltered = !!filters.examTypes?.length || filters.yearFrom != null || filters.yearTo != null;
  const results = [];
  for (const meaning of data.meanings) {
    const p = personal.get(meaning.id), topics = data.topicsByMeaning.get(meaning.id) ?? [];
    const exams = data.examsByWord.get(meaning.word_id) ?? [];
    const sources = data.sourcesByMeaning.get(meaning.id) ?? [];
    const academic = data.academicWords.has(meaning.word_id);
    const evidence = [...new Set([
      ...(exams.length ? ['exam_observed'] : []), ...(academic ? ['academic_candidate'] : []),
      ...sources.filter(x => x.source_type === 'official_exam').map(() => 'official_source'),
      ...sources.filter(x => x.source_type === 'academic').map(() => 'academic_source'),
      ...sources.filter(x => x.source_type === 'third_party').map(() => 'third_party'),
      ...sources.filter(x => x.source_type === 'original').map(() => 'original_source'),
      ...(!exams.length && !academic && !sources.some(x => ['official_exam', 'academic', 'third_party'].includes(x.source_type)) ? ['none'] : [])])];
    const score = meaning.yds_score;
    const star = score == null ? 'unknown' : String(Math.max(1, Math.min(5, Math.ceil(score / 20))));
    const dueAt = p?.next_review ?? p?.last_review;
    const review = !p?.last_review ? 'new' : dueAt <= now ? 'due' : 'later';
    const status = p?.status ?? 'new';
    if (query) {
      const search = filters.language === 'tr' ? [meaning.meaning_tr]
        : [meaning.lemma, ...(data.formsByWord.get(meaning.word_id) ?? []).map(x => x.form)];
      if (!search.some(value => key(value, filters.language).includes(query))) continue;
    }
    if (!hasAny(filters.pos, [meaning.part_of_speech])
      || !hasAny(filters.cefr, [meaning.cefr_level ?? 'unknown'])
      || !hasAny(filters.stars, [star])
      || !hasAny(filters.topics, topics.map(x => String(x.id)))
      || !hasAny(filters.status, [status])
      || !hasAny(filters.review, [review])
      || !hasAny(filters.evidence, evidence)) continue;
    if (examFiltered && !exams.some(x => (!filters.examTypes?.length || filters.examTypes.includes(x.exam_type))
      && (filters.yearFrom == null || x.year >= filters.yearFrom)
      && (filters.yearTo == null || x.year <= filters.yearTo))) continue;
    if (filters.favorite && !favorites.has(meaning.word_id)) continue;
    if (listItems && !listItems.has(meaning.id)) continue;
    if (filters.wrongMin && (p?.incorrect_count ?? 0) < filters.wrongMin) continue;
    results.push({ ...meaning, status, review, star, evidence, favorite: favorites.has(meaning.word_id),
      incorrectCount: p?.incorrect_count ?? 0 });
  }
  return results;
}

export function screeningSample(words, count) {
  if (![30, 100].includes(count)) throw new RangeError('Seviye taraması 30 veya 100 kelime olmalı.');
  const byWord = new Map();
  for (const row of words.filterData().meanings) if (!byWord.has(row.word_id)) byWord.set(row.word_id, row);
  const buckets = new Map();
  for (const row of byWord.values()) {
    const band = `${row.cefr_level ?? 'unknown'}:${words.priorityHint(row.word_id)?.hint == null ? 'unknown' : 'observed'}`;
    if (!buckets.has(band)) buckets.set(band, []);
    buckets.get(band).push(row);
  }
  for (const rows of buckets.values()) rows.sort((a, b) => unknownOrder(a.word_id) - unknownOrder(b.word_id) || a.id - b.id);
  const labels = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2', 'unknown']
    .flatMap(level => [`${level}:observed`, `${level}:unknown`]);
  const selected = [], used = new Set();
  while (selected.length < count && used.size < byWord.size) {
    let changed = false;
    for (const label of labels) {
      const bucket = buckets.get(label);
      while (bucket?.length && used.has(bucket[0].word_id)) bucket.shift();
      if (!bucket?.length) continue;
      const row = bucket.shift();
      used.add(row.word_id); selected.push(row.id); changed = true;
      if (selected.length === count) break;
    }
    if (!changed) break;
  }
  return selected;
}

export function screeningAdvice(result) {
  if (!result || result.answered < 5) return 'Yeterli gözlem yok. İstersen kısa bir kelime oturumuyla başla.';
  const fraction = result.known / result.answered;
  if (fraction < .3) return 'Öneri: İngilizce → Türkçe kart ve kısa günlük hedefle başla.';
  if (fraction < .7) return 'Öneri: Akıllı Çalışma ile kart ve güvenli testleri birlikte kullan.';
  return 'Öneri: zamanı gelen tekrarları ve çoktan seçmeli yöntemi dene.';
}
