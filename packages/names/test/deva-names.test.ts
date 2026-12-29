import { describe, expect, it } from 'vitest';
import { devanagariName as d } from '../src';

describe('names in English letters, written in Devanagari', () => {
  it('spells common names the Marathi way', () => {
    expect(d('Kamala Vishnu Kulkarni')).toBe('कमला विष्णू कुलकर्णी');
    expect(d('SHRIKANT deshpande')).toBe('श्रीकांत देशपांडे');
    expect(d('Anuradha Patil')).toBe('अनुराधा पाटील');
  });
  it('builds other names from their endings and by rule', () => {
    expect(['Krishnakant', 'Yogeshwar', 'Chandorkar', 'Lokhande', 'Sheela', 'Maria'].map(d)).toEqual(['कृष्णकांत', 'योगेश्वर', 'चंदोरकर', 'लोखंडे', 'शीला', 'मरिया']);
  });
  it('writes initials as they are read, and leaves everything else alone', () => {
    expect(d('G. D. Joshi (Pune)')).toBe('जी डी जोशी (पुणे)');
    expect(d('Dr. Anil')).toBe('डॉ. अनिल');
    expect(d('आशा 2')).toBe('आशा 2');
    expect(d('')).toBe('');
  });
  it('leaves no English letter behind', () => {
    for (const w of ['Xavier', 'Quazi', 'Fernandes', 'Zhilmil', 'Smith', 'Bcd', "D'Souza"]) expect(d(w)).not.toMatch(/[A-Za-z]/);
  });
});
