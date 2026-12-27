import { describe, it, expect } from 'vitest'
import { spreadsheetText, toCsv } from './csv'

describe('toCsv', () => {
  it('quotes fields that need it and writes null as empty', () => {
    expect(toCsv([['a', 'b,c', 'say "hi"', 3, null]])).toBe('a,"b,c","say ""hi""",3,')
    expect(toCsv([['one\ntwo', 'one\rtwo']])).toBe('"one\ntwo","one\rtwo"')
  })
})

describe('spreadsheetText', () => {
  it('marks text that a spreadsheet would run as a formula, and leaves the rest alone', () => {
    expect(['=1+1', '+44', '-2', '@SUM(A1)', '\t=1'].map(spreadsheetText)).toEqual([
      "'=1+1",
      "'+44",
      "'-2",
      "'@SUM(A1)",
      "'\t=1",
    ])
    expect(spreadsheetText('a = b')).toBe('a = b')
    expect(spreadsheetText(null)).toBeNull()
  })
})
