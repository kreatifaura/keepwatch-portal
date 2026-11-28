import { describe, expect, it } from 'vitest'
import { countryName, flag, span } from '../web/src/pages/Bans.tsx'

describe('ban list formatting', () => {
  it('turns country codes into flags and names', () => {
    expect(flag('NL')).toBe('🇳🇱')
    expect(flag(null)).toBe('')
    expect(flag('nl')).toBe('')
    expect(countryName('DE', null)).toBe('Germany')
    expect(countryName('DE', 'Deutschland')).toBe('Deutschland')
    expect(countryName(null, null)).toBe('Unknown')
  })

  it('formats ban durations', () => {
    expect(span(3600)).toBe('1 h 00 min')
    expect(span(754)).toBe('12 min 34 s')
    expect(span(-1)).toBe('permanent')
    expect(span(2 * 86400 + 7200)).toBe('2 d 2 h')
    expect(span(null)).toBe('—')
  })
})
