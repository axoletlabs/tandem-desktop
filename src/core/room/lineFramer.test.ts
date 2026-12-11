import { expect, test } from 'vitest'
import { LineFramer } from './lineFramer'

test('splits frames across chunks', () => {
  const lines: string[] = []
  const framer = new LineFramer((line) => lines.push(line))
  framer.feed('{"t":"pi')
  framer.feed('ng"}\n{"t":"po')
  framer.feed('ng"}\n')
  expect(lines).toEqual(['{"t":"ping"}', '{"t":"pong"}'])
})

test('reads several frames and skips blank lines', () => {
  const lines: string[] = []
  const framer = new LineFramer((line) => lines.push(line))
  framer.feed('\n{"a":1}\n\n{"b":2}\n')
  expect(lines).toEqual(['{"a":1}', '{"b":2}'])
})

test('trims Windows newlines', () => {
  const lines: string[] = []
  new LineFramer((line) => lines.push(line)).feed('{"a":1}\r\n')
  expect(lines).toEqual(['{"a":1}'])
})

test('keeps only the bounded tail of an overflowing buffer', () => {
  const lines: string[] = []
  const framer = new LineFramer((line) => lines.push(line), 16)
  framer.feed('x'.repeat(64))
  framer.feed('\n')
  expect(lines).toEqual(['x'.repeat(15)])
  framer.feed('{"tail":1}\n')
  expect(lines[1]).toBe('{"tail":1}')
})

test('reset drops a partial frame', () => {
  const lines: string[] = []
  const framer = new LineFramer((line) => lines.push(line))
  framer.feed('{"half":')
  framer.reset()
  framer.feed('{"full":1}\n')
  expect(lines).toEqual(['{"full":1}'])
})
