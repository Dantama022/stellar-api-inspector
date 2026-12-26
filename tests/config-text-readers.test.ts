import { parseSimpleYaml } from '../src/utils/simple-yaml';
import { parseTomlValue, toLogicalLines } from '../src/utils/toml-lines';

describe('toLogicalLines', () => {
  it('joins multi-line lists, removes comments and keeps line numbers', () => {
    const { lines, issues } = toLogicalLines('A=1 # one\nB=[\n"x#y", # note\n"z"]\nC=2');
    expect(issues).toEqual([]);
    expect(lines).toHaveLength(5);
    expect(lines[0].trim()).toBe('A=1');
    expect(parseTomlValue(lines[1].slice(2))).toEqual({
      kind: 'array',
      items: [
        { kind: 'string', value: 'x#y' },
        { kind: 'string', value: 'z' },
      ],
    });
    expect(lines[4]).toBe('C=2');
  });

  it('reports unclosed strings and brackets by line without quoting them', () => {
    expect(toLogicalLines('A="secret\nB=1').issues).toEqual([
      { line: 1, message: 'String is not closed.' },
    ]);
    const { issues } = toLogicalLines('A=1\nB=["secret",\nC=2');
    expect(issues[0].line).toBe(2);
    expect(JSON.stringify(issues)).not.toContain('secret');
  });

  it('distinguishes value types', () => {
    expect(parseTomlValue('1_000')).toEqual({ kind: 'integer', value: 1000 });
    expect(parseTomlValue('"5"')).toEqual({ kind: 'string', value: '5' });
    expect(parseTomlValue('true')).toEqual({ kind: 'boolean', value: true });
    expect(parseTomlValue('1.5').kind).toBe('other');
    expect(parseTomlValue('bare').kind).toBe('invalid');
    expect(parseTomlValue('').kind).toBe('invalid');
  });
});

describe('parseSimpleYaml', () => {
  it('reads nested mappings, lists, comments and quoted scalars', () => {
    const yaml = [
      '--- ',
      '# comment',
      'version: 1',
      'items:',
      '  - name: first # trailing',
      '    type:',
      '      vec: u32',
      "  - name: 'it''s'",
      '    enabled: true',
      'same:',
      '- a',
      '- "b: c"',
      'empty:',
    ].join('\n');
    expect(parseSimpleYaml(yaml)).toEqual({
      version: 1,
      items: [
        { name: 'first', type: { vec: 'u32' } },
        { name: "it's", enabled: true },
      ],
      same: ['a', 'b: c'],
      empty: null,
    });
  });

  it.each([
    ['flow lists', 'a: [1, 2]'],
    ['anchors', 'a: &x 1'],
    ['block scalars', 'a: |\n  text'],
    ['tabs', 'a:\n\tb: 1'],
    ['duplicate keys', 'a: 1\na: 2'],
    ['bad indentation', 'a: 1\n  b: 2'],
    ['multiple documents', 'a: 1\n---\nb: 2'],
  ])('rejects %s with a line number', (_name, yaml) => {
    expect(() => parseSimpleYaml(yaml)).toThrow(/^YAML line \d+:/);
  });
});
