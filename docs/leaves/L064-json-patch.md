# L064-json-patch: json.patch, json.pointer_escape

`json.patch(target, patches)` applies RFC 6902 operations (`add`, `remove`, `replace`, `move`, `copy`,
`test`) in order and atomically, as OPA v1.23.0 does: any failure — a missing parent, a target that does
not exist where the op needs one, a `test` whose value differs, a move into its own child, a malformed
patch — is the builtin error, so the call is undefined unless strict builtin errors make it fatal.
`patches` must be an array of objects; each patch needs a string `op` and a `path`, `add`/`replace`/`test`
also a `value` (a present `null` counts), `move`/`copy` also a `from`; other fields are ignored.

A path is a JSON Pointer string (`""` is the whole document; segments split on `/`, a leading `/` is
dropped so `foo/b` and `/foo/b` agree, and `~1`/`~0` unescape to `/`/`~`) or an array of segment values.
String segments stay strings — `/0` into an object names the key `"0"` — and are read as an array index
only at an array, where the index must be a plain decimal with no leading zero, `-` appends for `add`
alone, and `add` may insert at most at the end. Sets work too: a member is its own path, so `add` into a
set inserts only the value equal to its last segment, `replace` swaps the named member, and a path through
a member (for example `[[1], 1]` into `{[1]}`) rebuilds that member in place.

`json.pointer_escape(s)` escapes `~` as `~0` and then `/` as `~1`, so already-escaped text is escaped
again (`"~1"` becomes `"~01"`), ready to embed as one pointer segment.
