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
      "\t'=1",
    ])
    // A spreadsheet that splits on semicolons, or at each line, starts new cells inside the text.
    expect(spreadsheetText('Fine;=1+1')).toBe("Fine;'=1+1")
    expect(spreadsheetText('Fine; =1+1;@x')).toBe("Fine; '=1+1;'@x")
    expect(spreadsheetText('Fine;"=1+1"')).toBe('Fine;"\'=1+1"')
    expect(spreadsheetText('One\n=1+1\r\n+2\t-3')).toBe("One\n'=1+1\r\n'+2\t'-3")
    expect(spreadsheetText('We met; it went well - mostly')).toBe('We met; it went well - mostly')
    expect(spreadsheetText('a = b')).toBe('a = b')
    expect(spreadsheetText(null)).toBeNull()
  })
})
