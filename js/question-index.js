// Salt okunur tek içerik sürümüne ait ilişki indeksi. Onay/etkinlik kuralları questions.js'te kalır.
export function questionIndex(info, wordRows, meaningRows, relations, families) {
  const words = new Map(wordRows.map(w => [w.id, Object.freeze(w)]));
  const meanings = new Map(meaningRows.map(m => [m.id, Object.freeze(m)]));
  const byWord = new Map(), byFamily = new Map(), byPart = new Map(), edges = new Map(), closures = new Map();
  const byLemma = new Map();
  const wordKey = text => String(text ?? '').normalize('NFKC').toLocaleLowerCase('en-US').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const add = (map, id, item) => { if (id != null) { if (!map.has(id)) map.set(id, []); map.get(id).push(item); } };
  for (const m of meanings.values()) add(byWord, m.word_id, m);
  for (const w of words.values()) add(byLemma, wordKey(w.lemma), w.id);
  for (const f of families) { Object.freeze(f); add(byFamily, f.word_id, f); add(byFamily, f.related_word_id, f); }
  for (const r of relations) {
    add(edges, r.meaning_a_id, r); add(edges, r.meaning_b_id, r);
    // NULL hedefli metin de bilinen kelimeye ulaşıyorsa bütün anlamları ihtiyatla bağla.
    // Kaynak DB/registry değiştirilmez; bu yalnız seçenek dışlama indeksidir.
    for (const word of byLemma.get(wordKey(r.related_text)) ?? []) for (const m of byWord.get(word) ?? []) {
      const linked = { meaning_a_id: r.meaning_a_id, meaning_b_id: m.id, related_text: r.related_text };
      add(edges, linked.meaning_a_id, linked); add(edges, linked.meaning_b_id, linked);
    }
  }
  for (const map of [byWord, byFamily]) for (const list of map.values()) Object.freeze(list);
  const empty = Object.freeze([]);
  const pool = Object.freeze([...meanings.values()].filter(m => m.active && words.get(m.word_id)?.active));
  for (const m of pool) add(byPart, m.part_of_speech, m);
  for (const list of byPart.values()) Object.freeze(list);
  return Object.freeze({ info, getWord: id => words.get(id) ?? null, getMeaning: id => meanings.get(id) ?? null,
    candidates: part => byPart.get(part) ?? empty,
    meaningsForWord: id => byWord.get(id) ?? empty, families: id => byFamily.get(id) ?? empty, studyMeanings: () => pool,
    synonymClosure(id) {
      if (!closures.has(id)) {
        const ids = new Set([id]), texts = new Set(), queue = [id];
        for (let i = 0; i < queue.length; i++) for (const r of edges.get(queue[i]) ?? empty) {
          for (const next of [r.meaning_a_id, r.meaning_b_id]) if (next != null && !ids.has(next)) { ids.add(next); queue.push(next); }
          if (r.related_text) texts.add(r.related_text);
        }
        const result = Object.freeze({ ids: Object.freeze([...ids]), texts: Object.freeze([...texts]) });
        for (const item of ids) closures.set(item, result);
      }
      return closures.get(id);
    } });
}
