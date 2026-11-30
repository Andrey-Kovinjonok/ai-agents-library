import { Transform, compose } from 'node:stream';

function isNameByte(byte) {
  return (byte >= 48 && byte <= 57) || (byte >= 65 && byte <= 90)
    || (byte >= 97 && byte <= 122) || byte === 45 || byte === 46 || byte === 95;
}

function foldAscii(bytes) {
  return Buffer.from(bytes.toString('latin1').replace(/[A-Z]/g, letter => letter.toLowerCase()), 'latin1');
}

function maskLiteral(value, replacement, { wholeName = false, ignoreAsciiCase = false } = {}) {
  const literal = Buffer.from(value);
  const prefix = ignoreAsciiCase ? foldAscii(literal) : literal;
  let pending = Buffer.alloc(0);
  let previous;

  function filter(stream, chunk, final) {
    const bytes = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    const search = ignoreAsciiCase ? foldAscii(bytes) : bytes;
    let start = 0;
    for (let match = search.indexOf(prefix); match !== -1; match = search.indexOf(prefix, match + 1)) {
      if (match < start) continue;
      const end = match + prefix.length;
      if (wholeName) {
        if (!final && end === bytes.length) break;
        if (isNameByte(match ? bytes[match - 1] : previous) || isNameByte(bytes[end])) continue;
      }
      stream.push(bytes.subarray(start, match));
      stream.push(replacement);
      start = end;
    }

    // Hold only a possible partial match or a complete name awaiting its delimiter.
    let remainder = final ? 0 : Math.min(prefix.length - (wholeName ? 0 : 1), bytes.length - start);
    while (remainder && !search.subarray(-remainder).equals(prefix.subarray(0, remainder))) {
      remainder--;
    }
    const end = bytes.length - remainder;
    stream.push(bytes.subarray(start, end));
    if (end) previous = bytes[end - 1];
    pending = Buffer.from(bytes.subarray(end));
  }

  return new Transform({
    transform(chunk, _encoding, done) {
      filter(this, chunk, false);
      done();
    },
    flush(done) {
      filter(this, Buffer.alloc(0), true);
      done();
    },
  });
}

export function maskTerminalHome(home) {
  if (home.length < 2) throw new Error('Invalid terminal home path');
  return maskLiteral(home, '~');
}

export function maskTerminalOutput(home, username, config = {}) {
  const replacement = config.email_mask ?? 'mail___@mail.com';
  const filters = (config.emails ?? []).map(email => maskLiteral(email, replacement, { ignoreAsciiCase: true }));
  filters.push(maskTerminalHome(home));
  if (username) {
    const alias = Object.entries(config.user_segments ?? {}).find(([name]) => name.toLowerCase() === username.toLowerCase());
    filters.push(maskLiteral(username, alias?.[1] ?? '[USER]', { wholeName: true }));
  }
  return compose(...filters);
}
