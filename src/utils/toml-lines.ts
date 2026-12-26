/**
 * Minimal TOML reading for diagnostics: logical lines and simple values, with line numbers.
 * Messages never include file contents, because configuration files can hold secrets.
 */

export interface TomlIssue {
  line: number;
  message: string;
}

/**
 * Removes comments and joins multi-line arrays, tables and strings onto their first line.
 * Emptied lines are kept, so index + 1 is always the original line number.
 */
export function toLogicalLines(content: string): { lines: string[]; issues: TomlIssue[] } {
  const issues: TomlIssue[] = [];
  let out = '';
  let line = 1;
  let joined = 0;
  let depth = 0;
  let depthLine = 0;
  let quote = '';
  let quoteLine = 0;

  for (let i = 0; i < content.length; i += 1) {
    const c = content[i];
    if (c === '\r') continue;
    if (c === '\n') {
      if (quote.length === 1) {
        issues.push({ line: quoteLine, message: 'String is not closed.' });
        quote = '';
        depth = 0;
      }
      if (quote !== '' || depth > 0) {
        out += ' ';
        joined += 1;
      } else {
        out += '\n'.repeat(joined + 1);
        joined = 0;
      }
      line += 1;
      continue;
    }
    if (quote !== '') {
      if (quote[0] === '"' && c === '\\' && i + 1 < content.length && content[i + 1] !== '\n') {
        out += c + content[i + 1];
        i += 1;
      } else if (content.startsWith(quote, i)) {
        out += quote;
        i += quote.length - 1;
        quote = '';
      } else {
        out += c;
      }
      continue;
    }
    if (c === '#') {
      while (i + 1 < content.length && content[i + 1] !== '\n') i += 1;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = content.startsWith(c.repeat(3), i) ? c.repeat(3) : c;
      quoteLine = line;
      out += quote;
      i += quote.length - 1;
      continue;
    }
    if (c === '[' || c === '{') {
      if (depth === 0) depthLine = line;
      depth += 1;
    } else if (c === ']' || c === '}') {
      depth = Math.max(0, depth - 1);
    }
    out += c;
  }
  if (quote !== '') issues.push({ line: quoteLine, message: 'String is not closed.' });
  else if (depth > 0) {
    issues.push({ line: depthLine, message: 'Bracket is not closed; later lines were not read.' });
  }
  return { lines: (out + '\n'.repeat(joined)).split('\n'), issues };
}

export type TomlValue =
  | { kind: 'string'; value: string }
  | { kind: 'integer'; value: number }
  | { kind: 'boolean'; value: boolean }
  | { kind: 'array'; items: TomlValue[] }
  /** Valid-looking value of a type that is not interpreted, such as a float or inline table. */
  | { kind: 'other' }
  | { kind: 'invalid' };

function splitItems(text: string): string[] {
  const items: string[] = [];
  let current = '';
  let depth = 0;
  let quote = '';
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quote !== '') {
      if (quote === '"' && c === '\\') {
        current += c + (text[i + 1] ?? '');
        i += 1;
        continue;
      }
      if (c === quote) quote = '';
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === '[' || c === '{') {
      depth += 1;
    } else if (c === ']' || c === '}') {
      depth -= 1;
    } else if (c === ',' && depth === 0) {
      items.push(current.trim());
      current = '';
      continue;
    }
    current += c;
  }
  // A trailing comma is allowed.
  if (current.trim() !== '') items.push(current.trim());
  return items;
}

export function parseTomlValue(input: string): TomlValue {
  const text = input.trim();
  if (/^("""[\s\S]*"""|'''[\s\S]*''')$/.test(text)) {
    return { kind: 'string', value: text.slice(3, -3) };
  }
  if (/^"(?:[^"\\]|\\.)*"$/.test(text)) {
    try {
      return { kind: 'string', value: JSON.parse(text) as string };
    } catch {
      return { kind: 'invalid' };
    }
  }
  if (/^'[^']*'$/.test(text)) return { kind: 'string', value: text.slice(1, -1) };
  if (/^[+-]?\d(?:_?\d)*$/.test(text)) {
    return { kind: 'integer', value: Number(text.replace(/_/g, '')) };
  }
  if (text === 'true' || text === 'false') return { kind: 'boolean', value: text === 'true' };
  if (text.startsWith('[') && text.endsWith(']')) {
    const items = splitItems(text.slice(1, -1)).map(parseTomlValue);
    return items.some((item) => item.kind === 'invalid')
      ? { kind: 'invalid' }
      : { kind: 'array', items };
  }
  if (/^\{.*\}$/.test(text) || /^[+-]?(?:\d[\w.:+-]*|inf|nan)(?: [\d:.+Z-]+)?$/.test(text)) {
    return { kind: 'other' };
  }
  return { kind: 'invalid' };
}
