import { expect, test } from 'vitest'
import { CatalogSearch, cleanSearchInput } from './catalogSearch'

const title = (id: string, name: string, type = 'movie') => ({ id, name, type })

test('ignores punctuation and ranks franchise titles before incidental matches', () => {
  const film = title('tt1', 'Mission: Impossible')
  const sequel = title('tt2', 'Mission: Impossible - Fallout')
  const incidental = title('tt3', 'The Bachelor Party: Mission Impossible')
  expect(new CatalogSearch('Mission Impossible').rank([incidental, sequel, film, sequel]))
    .toEqual([film, sequel, incidental])
})

test('matches abbreviated punctuation, accents and Indic scripts', () => {
  expect(new CatalogSearch('kgf').matches(title('tt1', 'K.G.F: Chapter 1'))).toBe(true)
  expect(new CatalogSearch('बाहु').matches(title('tt2', 'बाहुबली'))).toBe(true)
  expect(new CatalogSearch('amelie').matches(title('tt3', 'Amélie'))).toBe(true)
  expect(cleanSearchInput('  Ponniyin   Selvan  ')).toBe('Ponniyin Selvan')
})

test('keeps cohesive franchise results ahead of a lower-ranked exact match', () => {
  const films = ['Mission: Impossible', 'Mission: Impossible II', 'Mission: Impossible III', 'Mission: Impossible - Fallout']
    .map((name, index) => title(`tt${index}`, name))
  const incidental = title('tt10', 'Mission Impossible')
  const television = title('tt11', 'Mission: Impossible', 'series')
  const results = new CatalogSearch('Mission Impossible').rankCatalogs([[...films, incidental], [television]])
  expect(results.slice(0, 3)).toEqual(films.slice(0, 3))
  expect(results.indexOf(television)).toBeGreaterThan(2)
})
