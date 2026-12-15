// L064-json-patch: json.patch and json.pointer_escape (DESIGN.md "Leaves"). Expected outcomes are
// OPA v1.23.0's: RFC 6902 over objects, arrays and sets, a failing patch undefined (the builtin error
// under strict), paths as pointer strings or as arrays of segment values.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const run = (query, extra = {}) => rego({ query, ...extra });
const value = (query, extra) => JSON.parse(run(`x := ${query}`, extra))[0]?.bindings.x;
const patch = (doc, patches) => value(`json.patch(${doc}, ${patches})`);
const viaInput = (doc, patches) =>
  value('json.patch(input.doc, input.patches)', { input: JSON.stringify({ doc, patches }) });

test('add, remove and replace on objects and arrays', () => {
  assert.deepEqual(patch('{"foo": "bar"}', '[{"op": "add", "path": "/baz", "value": "qux"}]'),
    { baz: 'qux', foo: 'bar' });
  assert.deepEqual(patch('{"foo": ["bar", "baz"]}', '[{"op": "add", "path": "/foo/1", "value": "qux"}]'),
    { foo: ['bar', 'qux', 'baz'] });
  assert.deepEqual(patch('[1, 2]', '[{"op": "add", "path": "/-", "value": 3}]'), [1, 2, 3]);
  assert.deepEqual(patch('[1, 2]', '[{"op": "add", "path": "/2", "value": 3}]'), [1, 2, 3]);
  assert.deepEqual(patch('{"a": 1, "b": 2}', '[{"op": "remove", "path": "/a"}]'), { b: 2 });
  assert.deepEqual(patch('{"a": 1}', '[{"op": "replace", "path": "/a", "value": null}]'), { a: null });
  assert.deepEqual(patch('{"foo": 1}', '[{"op": "add", "path": "/0", "value": "bar"}]'),
    { 0: 'bar', foo: 1 });
  assert.deepEqual(patch('{}', '[{"op": "add", "path": "/", "value": 1}]'), { '': 1 });
  assert.deepEqual(patch('{"a/b~c": 1}', '[{"op": "test", "path": "/a~1b~0c", "value": 1}]'),
    { 'a/b~c': 1 });
  assert.equal(patch('"foo"', '[{"op": "replace", "path": "", "value": "bar"}]'), 'bar');
  assert.deepEqual(patch('{"foo": 1}', '[]'), { foo: 1 });
});

test('move, copy and test', () => {
  assert.deepEqual(
    patch('{"foo": {"bar": "baz", "waldo": "fred"}, "qux": {"corge": "grault"}}',
      '[{"op": "move", "from": "/foo/waldo", "path": "/qux/thud"}]'),
    { foo: { bar: 'baz' }, qux: { corge: 'grault', thud: 'fred' } });
  assert.deepEqual(patch('{"foo": [1, 2, 3, 4]}', '[{"op": "move", "from": "/foo/1", "path": "/foo/3"}]'),
    { foo: [1, 3, 4, 2] });
  assert.deepEqual(patch('{"foo": 1}', '[{"op": "move", "from": "/foo", "path": "/foo"}]'), { foo: 1 });
  assert.deepEqual(patch('{"baz": [{"qux": "hello"}], "bar": 1}',
    '[{"op": "copy", "from": "/baz/0", "path": "/boo"}]'),
    { bar: 1, baz: [{ qux: 'hello' }], boo: { qux: 'hello' } });
  assert.deepEqual(patch('{"foo": 1}', '[{"op": "test", "path": "", "value": {"foo": 1}}]'), { foo: 1 });
  assert.equal(patch('{"foo": "bar"}', '[{"op": "test", "path": "/foo", "value": "baz"}]'), undefined);
  assert.equal(patch('{"foo": 1}', '[{"op": "move", "from": "/foo", "path": "/foo/bar"}]'), undefined);
});

test('sets: a member is its own path', () => {
  assert.deepEqual(patch('{"foo": {"a", "b", "c"}}', '[{"op": "remove", "path": "foo/b"}]'),
    { foo: ['a', 'c'] });
  assert.deepEqual(patch('{"foo": {"a", "b", "c"}}', '[{"op": "add", "path": "foo/d", "value": "d"}]'),
    { foo: ['a', 'b', 'c', 'd'] });
  assert.equal(patch('{"foo": {"a", "b", "c"}}', '[{"op": "add", "path": "foo/d", "value": "e"}]'),
    undefined);
  assert.deepEqual(patch('{"foo": {"a", "b"}, "bar": {"c", "d"}}',
    '[{"op": "move", "from": "foo/a", "path": "bar/a"}]'), { bar: ['a', 'c', 'd'], foo: ['b'] });
  assert.deepEqual(patch('{[1]}', '[{"op": "add", "path": [[1], 1], "value": 2}]'), [[1, 2]]);
  // Replace is delete then insert in OPA, so a set member replaced by a different value fails the insert.
  assert.equal(patch('{"foo": {"a", "b"}}', '[{"op": "replace", "path": "foo/b", "value": "x"}]'), undefined);
  assert.deepEqual(patch('{"foo": {"a", "b"}}', '[{"op": "replace", "path": "foo/b", "value": "b"}]'),
    { foo: ['a', 'b'] });
  assert.deepEqual(patch('{1, 2}', '[{"op": "add", "path": [3], "value": 3}]'), [1, 2, 3]);
});

test('a failing patch is undefined, atomically', () => {
  const bad = [
    ['[1, 2, 3]', '[{"op": "add", "path": "1.2", "value": "foo"}]'],
    ['{"q": {"bar": 2}}', '[{"op": "add", "path": "/a/b", "value": 1}]'],
    ['["foo", "sil"]', '[{"op": "add", "path": "/3", "value": "bar"}]'],
    ['["foo", "bar"]', '[{"op": "test", "path": "/01", "value": "bar"}]'],
    ['["foo", "bar"]', '[{"op": "remove", "path": "/-"}]'],
    ['{"foo": "bar"}', '[{"op": "remove", "path": "/baz"}]'],
    ['{"bar": "baz"}', '[{"op": "replace", "path": "/foo/bar", "value": false}]'],
    ['{"foo": 1}', '[{"op": "copy", "from": "/bar", "path": "/foo"}]'],
    ['{"foo": 1}', '[{"op": "spam", "path": "/foo", "value": 1}]'],
    ['{"foo": 1}', '[{"op": "add", "path": "/bar"}]'],
    ['{"foo": 1}', '[{"op": "move", "path": "/bar"}]'],
    ['{"foo": 1}', '[{"op": "add", "value": 1}]'],
    ['{"foo": 1}', '[{"path": "/foo", "value": 1}]'],
    ['{"foo": 1}', '[{"op": "add", "path": null, "value": 1}]'],
    ['5', '[{"op": "add", "path": "/a", "value": 1}]'],
    ['{"foo": 1}', '[{"op": "add", "path": "/bar", "value": 2}, {"op": "remove", "path": "/zzz"}]'],
  ];
  for (const [doc, patches] of bad) assert.equal(patch(doc, patches), undefined, `${doc} ${patches}`);
});

test('operand and patch shape errors, strict', () => {
  const strictError = (query, extra = {}) => {
    try {
      run(query, { strict: true, ...extra });
    } catch (err) {
      return [err.code, err.message];
    }
    return null;
  };
  assert.deepEqual(strictError('x := json.patch({}, input)', { input: '"nope"' }),
    ['eval_type_error', 'json.patch: operand 2 must be array but got string']);
  assert.deepEqual(strictError('x := json.patch({}, [input])', { input: '"nope"' }),
    ['eval_builtin_error',
      'json.patch: must be an array of JSON-Patch objects, but at least one element is not an object']);
  assert.deepEqual(strictError('x := json.pointer_escape(input)', { input: '1' }),
    ['eval_type_error', 'json.pointer_escape: operand 1 must be string but got number']);
  // OPA v1.23.0's own words and check order (applyPatches + edittree), strict.
  const strictCases = [
    ['x := json.patch({"a": 1}, [{"op": "remove", "path": "/b"}])',
      'json.patch: cannot delete child key "b" that does not exist'],
    ['x := json.patch({"a": 1}, [{"value": 1}])',
      "json.patch: missing required attribute 'path'"],
    ['x := json.patch({"a": 1}, [{"path": "/a"}])',
      "json.patch: missing required attribute 'op'"],
    ['x := json.patch({"a": 1}, [{"op": "spam", "path": "/a"}])',
      "json.patch: unrecognized op: 'spam'"],
    ['x := json.patch({"a": 1}, [{"op": "add", "path": "/b"}])',
      "json.patch: missing required attribute 'value'"],
    ['x := json.patch({"a": 1}, [{"op": "move", "path": "/b"}])',
      "json.patch: missing required attribute 'from'"],
    ['x := json.patch({"a": 1}, [{"op": "add", "path": "/x/y", "value": 1}])',
      'json.patch: path "x" does not exist in object term {"a": 1}'],
    ['x := json.patch({"a", "b"}, [{"op": "remove", "path": "/c"}])',
      'json.patch: cannot delete child key "c" that does not exist'],
    ['x := json.patch({"a", "b"}, [{"op": "test", "path": "/c", "value": "c"}])',
      'json.patch: path ["c"] does not exist in set term {"a", "b"}'],
    ['x := json.patch([1, 2], [{"op": "remove", "path": "/5"}])',
      'json.patch: index for array delete out of bounds'],
    ['x := json.patch([1, 2], [{"op": "add", "path": "/5", "value": 3}])',
      'json.patch: index for array insertion out of bounds'],
    ['x := json.patch([1, 2], [{"op": "test", "path": "/01", "value": 2}])',
      'json.patch: leading zeros are not allowed in JSON paths'],
    ['x := json.patch([1, 2], [{"op": "test", "path": "/x", "value": 2}])',
      'json.patch: invalid string for indexing'],
    ['x := json.patch({"a": 1}, [{"op": "test", "path": "/a", "value": 2}])',
      'json.patch: value from EditTree != patch value.\n\nExpected: 2\n\nFound: 1'],
    ['x := json.patch(5, [{"op": "add", "path": "/a", "value": 1}])',
      'json.patch: expected composite type, found value: 5 (type: ast.Number)'],
    ['x := json.patch({"a": 5}, [{"op": "add", "path": "/a/b", "value": 1}])',
      'json.patch: expected composite type, found value: 5 (type: ast.Number)'],
    ['x := json.patch({"a": 5}, [{"op": "add", "path": "/a/b/c", "value": 1}])',
      'json.patch: expected composite type for path "b", found value: 5 (type: ast.Number)'],
    ['x := json.patch({"a"}, [{"op": "add", "path": "/b", "value": "c"}])',
      'json.patch: set key "b" does not equal value to be inserted "c"'],
  ];
  for (const [query, message] of strictCases) {
    assert.deepEqual(strictError(query), ['eval_builtin_error', message], query);
  }
  assert.deepEqual(strictError('x := json.patch({"a": 1}, [{"op": "add", "path": {"a"}, "value": 1}])'),
    ['eval_type_error',
      'json.patch: operand 2 must be one of {set, array} containing string paths or array of path segments but got set']);
  // A non-string op is refused by the type checker in a literal; through input it reaches the builtin.
  assert.deepEqual(
    strictError('x := json.patch({"a": 1}, input)', { input: '[{"op": 1, "path": "/a"}]' }),
    ['eval_builtin_error', "json.patch: attribute 'op' must be a string but found: number"]);
  // Leading slashes are all dropped (TrimLeft): "//a" names "a", "/" alone names the empty key.
  assert.deepEqual(patch('{"a": 1}', '[{"op": "test", "path": "//a", "value": 1}]'), { a: 1 });
  assert.deepEqual(patch('{}', '[{"op": "add", "path": "///", "value": 1}]'), { '': 1 });
  assert.equal(viaInput({ a: 1 }, [{ op: 'add', path: '/b', value: 2 }]).b, 2);
});

test('json.pointer_escape', () => {
  assert.equal(value('json.pointer_escape("")'), '');
  assert.equal(value('json.pointer_escape("abc")'), 'abc');
  assert.equal(value('json.pointer_escape("a/b")'), 'a~1b');
  assert.equal(value('json.pointer_escape("a~b")'), 'a~0b');
  assert.equal(value('json.pointer_escape("~/")'), '~0~1');
  assert.equal(value('json.pointer_escape("~1")'), '~01');
  assert.equal(value('json.pointer_escape("é/日本")'), 'é~1日本');
  assert.deepEqual(patch('{}', '[{"op": "add", "path": "/a~1b~0c", "value": 1}]'), { 'a/b~c': 1 });
});
