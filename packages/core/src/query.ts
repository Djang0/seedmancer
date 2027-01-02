/** Langage de recherche, le même dans l'app et pour les IA : mots, "expression exacte", #étiquette, #étiquette=valeur. */
export type Query = { words: string[]; phrases: string[][]; labels: { name: string; value?: string }[] }

/** Sans accents ni majuscules. */
export const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
const split = (s: string) => fold(s).match(/[\p{L}\p{N}]+/gu) ?? []

export function parseQuery(text: string): Query {
  const query: Query = { words: [], phrases: [], labels: [] }
  for (const [, phrase, name, quoted, value, word] of text.matchAll(/"([^"]*)"|#([\p{L}\p{N}_:.-]+)(?:\s*=\s*(?:"([^"]*)"|([^\s"]+)))?|([^\s"]+)/gu)) {
    const exact = quoted ?? value
    if (name) query.labels.push({ name: fold(name), ...(exact === undefined ? {} : { value: fold(exact) }) })
    else if (phrase) {
      const words = split(phrase)
      if (words.length > 0) query.phrases.push(words)
    } else if (word) query.words.push(...split(word))
  }
  return query
}

export const isEmptyQuery = (q: Query) => q.words.length + q.phrases.length + q.labels.length === 0

/** Faux pour les recherches de Trilium qui utilisent des fonctions absentes ici. */
export const isPortableQuery = (text: string) => text.trim() !== '' && !/[()~<>*!|{}]|\b(note|orderBy|limit|or|and|not)\b/i.test(text.replace(/"[^"]*"/g, '')) && !isEmptyQuery(parseQuery(text))

export const hasLabels = (labels: { name: string; value: string }[], q: Query) =>
  q.labels.every((want) => labels.some((l) => fold(l.name) === want.name && (want.value === undefined || fold(l.value) === want.value)))
