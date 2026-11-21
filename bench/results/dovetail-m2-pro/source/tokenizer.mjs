// Text-only Qwen3.5 byte-level BPE over the tables embedded in a Whittle model.
const encoder = new TextEncoder();
const empty = new Uint8Array(0);
const wordPattern = /'(?:[sStTmMdD]|[rR][eE]|[vV][eE]|[lL][lL])|[^\r\n\p{L}\p{N}]?[\p{L}\p{M}]+|\p{N}| ?[^\p{White_Space}\p{L}\p{M}\p{N}]+[\r\n]*|\p{White_Space}*[\r\n]+|\p{White_Space}+(?!\P{White_Space})|\p{White_Space}+/gu;

function byteAlphabet() {
  const alphabet = new Map();
  let next = 256;
  for (let byte = 0; byte < 256; byte++) {
    const printable = (byte >= 33 && byte <= 126) ||
      (byte >= 161 && byte <= 172) || byte >= 174;
    alphabet.set(String.fromCodePoint(printable ? byte : next++), byte);
  }
  return alphabet;
}

function escapePattern(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export class Tokenizer {
  constructor(pieces, types, special, merges) {
    this.pieces = new TextDecoder('utf-8', {fatal: true}).decode(pieces).split('\0');
    if (this.pieces.pop() !== '' || this.pieces.length !== types.length ||
        (special && special.length !== types.length) || merges.length % 3) {
      throw new Error('Malformed Whittle tokenizer tables.');
    }
    this.alphabet = byteAlphabet();
    this.byteIds = new Int32Array(256).fill(-1);
    this.added = new Map();
    this.types = types;
    this.special = special;
    for (const [id, piece] of this.pieces.entries()) {
      if (this.alphabet.has(piece)) this.byteIds[this.alphabet.get(piece)] = id;
      if (types[id] === 3) {
        if (!piece.length) throw new Error('Empty added token.');
        this.added.set(piece, id);
      }
    }
    if (this.byteIds.includes(-1)) throw new Error('Incomplete tokenizer byte alphabet.');
    const literals = [...this.added.keys()].sort((a, b) => b.length - a.length);
    this.addedPattern = literals.length ? new RegExp(literals.map(escapePattern).join('|'), 'gu') : null;
    this.merges = merges;
    this.ranks = new Map();
    for (let i = 0; i < merges.length; i += 3) {
      for (let j = i; j < i + 3; j++) {
        if (!Number.isInteger(merges[j]) || merges[j] < 0 || merges[j] >= types.length) {
          throw new Error('Invalid token in Whittle merge table.');
        }
      }
      this.ranks.set(merges[i] * types.length + merges[i + 1], i);
    }
  }

  encodeWord(word, output) {
    const ids = Array.from(encoder.encode(word), byte => this.byteIds[byte]);
    const width = this.pieces.length;
    while (ids.length > 1) {
      let best = Infinity;
      for (let i = 0; i + 1 < ids.length; i++) {
        const rank = this.ranks.get(ids[i] * width + ids[i + 1]);
        if (rank < best) best = rank;
      }
      if (best === Infinity) break;
      const left = this.merges[best], right = this.merges[best + 1];
      let write = 0;
      for (let i = 0; i < ids.length; i++) {
        if (ids[i] === left && ids[i + 1] === right) {
          ids[write++] = this.merges[best + 2];
          i++;
        } else {
          ids[write++] = ids[i];
        }
      }
      ids.length = write;
    }
    for (const id of ids) output.push(id);
  }

  encode(text) {
    const output = [];
    const ordinary = part => {
      for (const [word] of part.normalize('NFC').matchAll(wordPattern)) this.encodeWord(word, output);
    };
    let start = 0;
    if (this.addedPattern) {
      for (const match of text.matchAll(this.addedPattern)) {
        ordinary(text.slice(start, match.index));
        output.push(this.added.get(match[0]));
        start = match.index + match[0].length;
      }
    }
    ordinary(text.slice(start));
    return output;
  }

  // Carry a streaming TextDecoder across calls: one token may split a UTF-8 character.
  bytes(id) {
    const piece = this.pieces[id];
    if (typeof piece !== 'string') throw new Error('Unknown token ID ' + id);
    if (this.types[id] === 3) return this.special && !this.special[id] ? encoder.encode(piece) : empty;
    return Uint8Array.from(piece, char => this.alphabet.get(char));
  }
}

export function chatPrompt(messages, thinking = false) {
  if (messages.at(-1)?.role !== 'user') throw new Error('Chat generation needs a final user turn.');
  let prompt = '';
  for (const [index, {role, content}] of messages.entries()) {
    if (!['system', 'user', 'assistant'].includes(role) || (role === 'system' && index !== 0)) {
      throw new Error('Unsupported chat role.');
    }
    let body = content;
    if (role === 'assistant' && body.includes('</think>')) {
      body = body.split('</think>').at(-1).replace(/^\n+/, '');
    }
    prompt += '<|im_start|>' + role + '\n' + body + '<|im_end|>\n';
  }
  return prompt + '<|im_start|>assistant\n<think>\n' + (thinking ? '' : '\n</think>\n\n');
}
