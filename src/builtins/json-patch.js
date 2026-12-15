// L064-json-patch: json.patch (RFC 6902 over Rego values, sets included), json.pointer_escape.
//
// A patch is an object with a string "op" and a "path"; add/replace/test also carry a "value" (null counts as
// present) and move/copy a "from". A path is either a JSON Pointer string -- "" is the whole document, segments
// are split on "/" (a leading "/" is dropped, so "foo/b" and "/foo/b" name the same place, as OPA reads them)
// and unescaped "~1" then "~0" -- or an array of segments, each segment the Rego value it names: a string or
// number key of an object, an index of an array, or a member of a set (a set member is its own path). String
// segments stay strings: "/0" into an object names the key "0", and into an array it is read as an index only
// there, where it must be a plain decimal with no leading zero ("01" and "1e0" name nothing), "-" appends for
// add alone, and an index past the end (past the last element, for add) fails. Every operation is atomic: a
// failure anywhere -- a missing parent, a target that does not exist where the op needs one, a test whose
// value differs, a move into its own child, a malformed patch -- throws the builtin error and the call is
// undefined (fatal only under strict builtin errors, the evaluator's business).
//
// On a set, add inserts the value only when it equals the last segment (the member is its key), replace swaps
// the named member for the value, and a path through a member rebuilds that member in place. json.pointer_escape
// escapes "~" as "~0" first and then "/" as "~1", so already-escaped text is escaped again.

import { toBigInt } from '../core/number.js';
import { builtinError, operandElementError, operandOf } from '../core/operands.js';
import { defineBuiltin } from '../core/registry.js';
import { textOf } from '../core/text.js';
import { arrayOf, equal, isArray, isNumber, isObject, isSet, objectOf, setOf } from '../core/value.js';

const FAIL = Object.freeze({});

/** The array index a segment names, at most `max`, or -1: "-" is `max` itself only when `append` allows it. */
function indexOf(seg, max, append) {
  if (typeof seg === 'string') {
    if (seg === '-') return append ? max : -1;
    if (!/^(0|[1-9][0-9]*)$/.test(seg)) return -1;
    const n = Number(seg);
    return n <= max ? n : -1;
  }
  if (isNumber(seg)) {
    const n = toBigInt(seg);
    return n !== null && n >= 0n && n <= BigInt(max) ? Number(n) : -1;
  }
  return -1;
}

/** The value under `seg` in `doc`, or FAIL: an object's entry, an array's element, a set's member itself. */
function child(doc, seg) {
  if (isObject(doc)) return doc.has(seg) ? doc.get(seg) : FAIL;
  if (isArray(doc)) {
    const i = indexOf(seg, doc.length - 1, false);
    return i < 0 ? FAIL : doc[i];
  }
  if (isSet(doc)) return doc.values().find((v) => equal(v, seg)) ?? FAIL;
  return FAIL;
}

/** `doc` with the existing child under `seg` replaced by `next` (the child must exist). */
function rebuild(doc, seg, next) {
  if (isObject(doc)) return objectOf([...doc.entries(), [seg, next]]);
  if (isArray(doc)) {
    const i = indexOf(seg, doc.length - 1, false);
    return arrayOf(doc.map((v, j) => (j === i ? next : v)));
  }
  return setOf([...doc.values().filter((v) => !equal(v, seg)), next]);
}

/** The value at `segs` in `doc`, or FAIL when any step of the path does not exist. */
function get(doc, segs) {
  let cur = doc;
  for (const seg of segs) {
    cur = child(cur, seg);
    if (cur === FAIL) return FAIL;
  }
  return cur;
}

/** RFC 6902 add: insert or replace at `segs`; every parent on the way must already exist. */
function add(doc, segs, value) {
  if (segs.length === 0) return value;
  const [seg, ...rest] = segs;
  if (rest.length === 0) {
    if (isObject(doc)) return objectOf([...doc.entries(), [seg, value]]);
    if (isArray(doc)) {
      const i = indexOf(seg, doc.length, true);
      return i < 0 ? FAIL : arrayOf([...doc.slice(0, i), value, ...doc.slice(i)]);
    }
    if (isSet(doc)) return equal(seg, value) ? setOf([...doc.values(), value]) : FAIL;
    return FAIL;
  }
  const cur = child(doc, seg);
  if (cur === FAIL) return FAIL;
  const next = add(cur, rest, value);
  return next === FAIL ? FAIL : rebuild(doc, seg, next);
}

/** RFC 6902 remove: the target must exist; the whole document cannot be removed. */
function remove(doc, segs) {
  if (segs.length === 0) return FAIL;
  const [seg, ...rest] = segs;
  if (rest.length > 0) {
    const cur = child(doc, seg);
    if (cur === FAIL) return FAIL;
    const next = remove(cur, rest);
    return next === FAIL ? FAIL : rebuild(doc, seg, next);
  }
  if (isObject(doc)) {
    return doc.has(seg) ? objectOf(doc.entries().filter(([k]) => !equal(k, seg))) : FAIL;
  }
  if (isArray(doc)) {
    const i = indexOf(seg, doc.length - 1, false);
    return i < 0 ? FAIL : arrayOf(doc.filter((_, j) => j !== i));
  }
  if (isSet(doc)) return doc.has(seg) ? setOf(doc.values().filter((v) => !equal(v, seg))) : FAIL;
  return FAIL;
}

/** RFC 6902 replace: the target must exist, and takes the new value (a set member is swapped for it). */
function replace(doc, segs, value) {
  if (segs.length === 0) return value;
  const [seg, ...rest] = segs;
  const cur = child(doc, seg);
  if (cur === FAIL) return FAIL;
  if (rest.length === 0) return rebuild(doc, seg, value);
  const next = replace(cur, rest, value);
  return next === FAIL ? FAIL : rebuild(doc, seg, next);
}

/** Two segments naming the same place: equal values, or a decimal string and the number it reads as. */
function segEqual(a, b) {
  if (equal(a, b)) return true;
  const [s, n] = typeof a === 'string' ? [a, b] : [b, a];
  return typeof s === 'string' && isNumber(n) && /^(0|[1-9][0-9]*)$/.test(s) && String(toBigInt(n)) === s;
}

const segsEqual = (a, b) => a.length === b.length && a.every((seg, i) => segEqual(seg, b[i]));
const isPrefix = (a, b) => a.length < b.length && a.every((seg, i) => segEqual(seg, b[i]));

/** Move: the value at `from` removed and added at `path`; never into its own child, same place is a no-op. */
function move(doc, from, path) {
  if (segsEqual(from, path)) return get(doc, from) === FAIL ? FAIL : doc;
  if (isPrefix(from, path)) return FAIL;
  const value = get(doc, from);
  if (value === FAIL) return FAIL;
  const removed = remove(doc, from);
  return removed === FAIL ? FAIL : add(removed, path, value);
}

const fail = (message) => {
  throw builtinError('json.patch', message);
};

/** The segments of a "path"/"from" field: a pointer string split and unescaped, or an array as it stands. */
function parsePath(value, field) {
  if (Array.isArray(value)) return [...value];
  if (typeof value !== 'string') fail(`"${field}" field must be string or array`);
  if (value === '') return [];
  const parts = value.split('/');
  if (parts[0] === '') parts.shift();
  return parts.map((part) => part.replaceAll('~1', '/').replaceAll('~0', '~'));
}

/** A required field of a patch object; a present null is a value, an absent field is an error. */
function field(patch, name) {
  if (!patch.has(name)) fail(`missing "${name}" field`);
  return patch.get(name);
}

/** One patch applied to `doc`; a malformed patch or a failing operation throws the builtin error. */
function applyPatch(doc, patch) {
  const op = field(patch, 'op');
  if (typeof op !== 'string') fail('"op" field must be string');
  const pathValue = field(patch, 'path');
  const path = parsePath(pathValue, 'path');
  let next = FAIL;
  if (op === 'add') next = add(doc, path, field(patch, 'value'));
  else if (op === 'remove') next = remove(doc, path);
  else if (op === 'replace') next = replace(doc, path, field(patch, 'value'));
  else if (op === 'test') {
    const value = field(patch, 'value');
    const cur = get(doc, path);
    next = cur !== FAIL && equal(cur, value) ? doc : FAIL;
  } else if (op === 'copy' || op === 'move') {
    const from = parsePath(field(patch, 'from'), 'from');
    if (op === 'move') next = move(doc, from, path);
    else {
      const value = get(doc, from);
      next = value === FAIL ? FAIL : add(doc, path, value);
    }
  } else fail(`unknown op ${textOf(op)}`);
  if (next === FAIL) fail(`${op} operation does not apply: path does not exist: ${textOf(pathValue)}`);
  return next;
}

defineBuiltin('json.patch', {
  fn: ([doc, patches]) => {
    operandOf('json.patch', 2, patches, 'array');
    let cur = doc;
    for (const patch of patches) {
      if (!isObject(patch)) throw operandElementError('json.patch', 2, patches, patch, 'object');
      cur = applyPatch(cur, patch);
    }
    return cur;
  },
});

defineBuiltin('json.pointer_escape', {
  fn: ([s]) => operandOf('json.pointer_escape', 1, s, 'string').replaceAll('~', '~0').replaceAll('/', '~1'),
});
