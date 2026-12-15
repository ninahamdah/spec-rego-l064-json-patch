// L064-json-patch: json.patch (RFC 6902 over Rego values, sets included), json.pointer_escape.
//
// A patch is an object with a string "op" and a "path"; add/replace/test also carry a "value" (null counts as
// present) and move/copy a "from". A path is either a JSON Pointer string -- "" is the whole document, leading
// "/"s are all dropped (OPA's TrimLeft, so "//a" and "/a" and "a" name the same place, and "/" alone names the
// empty key), segments are split on "/" and unescaped "~1" then "~0" -- or an array of segments, each segment
// the Rego value it names: a string or number key of an object, an index of an array, or a member of a set (a
// set member is its own path). String segments stay strings: "/0" into an object names the key "0", and into an
// array it is read as an index only there, where it must be a plain integer with no leading zero ("01" and
// "1.2" name nothing), "-" appends for add alone, and an index past the end (past the last element, for add)
// fails. Every operation is atomic: a failure anywhere -- a missing parent, a target that does not exist where
// the op needs one, a test whose value differs, a move into its own child, a malformed patch -- throws the
// builtin error and the call is undefined (fatal only under strict builtin errors, the evaluator's business).
// Error messages and the order fields are checked in are OPA v1.23.0's own (topdown applyPatches/parsePath and
// internal/edittree), so a strict case reads the same words: "path" is required before "op" is looked at, the
// path is parsed before the op is dispatched, replace deletes before it asks for "value" (so replacing a set
// member with a different value fails the set insert, key != value), and test renders before it asks for
// "value" and reports both sides when they differ.
//
// On a set, add inserts the value only when it equals the last segment (the member is its key), and a path
// through a member rebuilds that member in place. json.pointer_escape escapes "~" as "~0" first and then "/"
// as "~1", so already-escaped text is escaped again.

import { toBigInt } from '../core/number.js';
import { builtinError, operandError, operandOf } from '../core/operands.js';
import { defineBuiltin } from '../core/registry.js';
import { textOf } from '../core/text.js';
import { arrayOf, equal, isArray, isNumber, isObject, isSet, objectOf, setOf, typeName } from '../core/value.js';

/** The document after a root remove: only a root add/replace brings a document back. */
const DELETED = Object.freeze({});

const fail = (message) => {
  throw builtinError('json.patch', message);
};

/** Go's %T of a scalar ast.Value, as edittree's "expected composite type" errors quote it. */
const goType = (v) => `ast.${typeName(v)[0].toUpperCase()}${typeName(v).slice(1)}`;

/**
 * The array index a segment names (edittree's toIndex), as a BigInt, or the builtin error it throws: "-" is
 * the length itself, a string must parse as a plain integer with no leading zero, a number must be an
 * integer, anything else names no index. Bounds are the caller's check, in the caller's words.
 */
function toIndex(seg, length) {
  if (typeof seg === 'string') {
    if (seg === '-') return BigInt(length);
    if (!/^[+-]?[0-9]+$/.test(seg)) fail('invalid string for indexing');
    if (seg !== '0' && seg.startsWith('0')) fail('leading zeros are not allowed in JSON paths');
    return BigInt(seg);
  }
  if (isNumber(seg)) {
    const n = toBigInt(seg);
    if (n === null) fail('invalid number type for indexing');
    return n;
  }
  return fail('invalid type for indexing');
}

/** The value under `seg` in `doc` (edittree's Unfold of one step), or the builtin error for a missing step. */
function child(doc, seg) {
  if (doc === DELETED) fail('nil value encountered where composite value was expected');
  if (isObject(doc)) {
    if (doc.has(seg)) return doc.get(seg);
    fail(`path ${textOf(seg)} does not exist in object term ${textOf(doc)}`);
  }
  if (isSet(doc)) {
    const member = doc.values().find((v) => equal(v, seg));
    if (member !== undefined) return member;
    fail(`path [${textOf(seg)}] does not exist in set term ${textOf(doc)}`);
  }
  if (isArray(doc)) {
    const i = toIndex(seg, doc.length);
    if (i >= 0n && i < BigInt(doc.length)) return doc[Number(i)];
    fail(`path ${i} does not exist in array term ${textOf(doc)}`);
  }
  return fail(`expected composite type for path ${textOf(seg)}, found value: ${textOf(doc)} (type: ${goType(doc)})`);
}

/** `doc` with the existing child under `seg` replaced by `next` (the child must exist). */
function rebuild(doc, seg, next) {
  if (isObject(doc)) return objectOf([...doc.entries(), [seg, next]]);
  if (isArray(doc)) {
    const i = Number(toIndex(seg, doc.length));
    return arrayOf(doc.map((v, j) => (j === i ? next : v)));
  }
  return setOf([...doc.values().filter((v) => !equal(v, seg)), next]);
}

/** The value at `segs` in `doc` (edittree's RenderAtPath), or the builtin error for a missing step. */
function get(doc, segs) {
  let cur = doc;
  for (const seg of segs) cur = child(cur, seg);
  if (cur === DELETED) fail('nil value encountered where composite value was expected');
  return cur;
}

/** `doc` with `value` inserted at the last segment (edittree's Insert); the parents are already unfolded. */
function insert(doc, seg, value) {
  if (doc === DELETED) fail('nil value encountered where composite value was expected');
  if (isObject(doc)) return objectOf([...doc.entries(), [seg, value]]);
  if (isSet(doc)) {
    if (!equal(seg, value)) fail(`set key ${textOf(seg)} does not equal value to be inserted ${textOf(value)}`);
    return setOf([...doc.values(), value]);
  }
  if (isArray(doc)) {
    const i = toIndex(seg, doc.length);
    if (i < 0n || i > BigInt(doc.length)) fail('index for array insertion out of bounds');
    return arrayOf([...doc.slice(0, Number(i)), value, ...doc.slice(Number(i))]);
  }
  return fail(`expected composite type, found value: ${textOf(doc)} (type: ${goType(doc)})`);
}

/** RFC 6902 add (edittree's InsertAtPath): insert or replace at `segs`; every parent must already exist. */
function add(doc, segs, value) {
  if (segs.length === 0) return value;
  const [seg, ...rest] = segs;
  if (rest.length === 0) return insert(doc, seg, value);
  return rebuild(doc, seg, add(child(doc, seg), rest, value));
}

/** `doc` with the child under `seg` deleted (edittree's Delete), or the builtin error when it is not there. */
function deleteChild(doc, seg) {
  if (doc === DELETED) fail('deleted node encountered during delete operation');
  if (isObject(doc)) {
    if (doc.has(seg)) return objectOf(doc.entries().filter(([k]) => !equal(k, seg)));
    fail(`cannot delete child key ${textOf(seg)} that does not exist`);
  }
  if (isSet(doc)) {
    if (doc.has(seg)) return setOf(doc.values().filter((v) => !equal(v, seg)));
    fail(`cannot delete child key ${textOf(seg)} that does not exist`);
  }
  if (isArray(doc)) {
    const i = toIndex(seg, doc.length);
    if (i < 0n || i >= BigInt(doc.length)) fail('index for array delete out of bounds');
    return arrayOf(doc.filter((_, j) => j !== Number(i)));
  }
  return fail(`expected composite type, found value: ${textOf(doc)} (type: ${goType(doc)})`);
}

/** RFC 6902 remove (edittree's DeleteAtPath): the target must exist; removing the root deletes the document. */
function remove(doc, segs) {
  if (segs.length === 0) {
    if (doc === DELETED) fail('deleted node encountered during delete operation');
    return DELETED;
  }
  const [seg, ...rest] = segs;
  if (rest.length === 0) return deleteChild(doc, seg);
  return rebuild(doc, seg, remove(child(doc, seg), rest));
}

/**
 * The segments of a "path"/"from" field (OPA's parsePath): a pointer string with every leading "/" dropped,
 * split and unescaped, or an array as it stands; anything else is the operand error OPA words it as.
 */
function parsePath(value) {
  if (isArray(value)) return [...value];
  if (typeof value !== 'string') {
    throw operandError('json.patch', 2,
      `must be one of {set, array} containing string paths or array of path segments but got ${typeName(value)}`);
  }
  if (value === '') return [];
  return value.replace(/^\/+/, '').split('/')
    .map((part) => part.replaceAll('~1', '/').replaceAll('~0', '~'));
}

/** A required field of a patch object; a present null is a value, an absent field is OPA's missing-attribute error. */
function field(patch, name) {
  if (!patch.has(name)) fail(`missing required attribute '${name}'`);
  return patch.get(name);
}

/** One patch applied to `doc`, in applyPatches' order; a malformed patch or failing operation throws. */
function applyPatch(doc, patch) {
  if (!patch.has('path')) fail("missing required attribute 'path'");
  const op = field(patch, 'op');
  if (typeof op !== 'string') fail(`attribute 'op' must be a string but found: ${typeName(op)}`);
  const path = parsePath(patch.get('path'));
  if (op === 'add') return add(doc, path, field(patch, 'value'));
  if (op === 'remove') return remove(doc, path);
  if (op === 'replace') {
    const deleted = remove(doc, path);
    return add(deleted, path, field(patch, 'value'));
  }
  if (op === 'move' || op === 'copy') {
    const from = parsePath(field(patch, 'from'));
    const chunk = get(doc, from);
    return add(op === 'move' ? remove(doc, from) : doc, path, chunk);
  }
  if (op === 'test') {
    const chunk = get(doc, path);
    const value = field(patch, 'value');
    if (!equal(chunk, value)) {
      fail(`value from EditTree != patch value.\n\nExpected: ${textOf(value)}\n\nFound: ${textOf(chunk)}`);
    }
    return doc;
  }
  return fail(`unrecognized op: '${op}'`);
}

defineBuiltin('json.patch', {
  fn: ([doc, patches]) => {
    operandOf('json.patch', 2, patches, 'array');
    let cur = doc;
    for (const patch of patches) {
      if (!isObject(patch)) {
        fail('must be an array of JSON-Patch objects, but at least one element is not an object');
      }
      cur = applyPatch(cur, patch);
    }
    if (cur === DELETED) fail('deleted node encountered during delete operation');
    return cur;
  },
});

defineBuiltin('json.pointer_escape', {
  fn: ([s]) => operandOf('json.pointer_escape', 1, s, 'string').replaceAll('~', '~0').replaceAll('/', '~1'),
});
