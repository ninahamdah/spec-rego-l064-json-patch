# spec-rego L064-json-patch

Leaf L064-json-patch (weight 5, wave 3) of the spec-rego design for the
[desk-spec-rego-20261211](https://make.fun/c/desk-spec-rego-20261211) bounty on
[make.fun](https://make.fun): `json.patch` (RFC 6902 over Rego values, sets
included) and `json.pointer_escape`, matching OPA v1.23.0.

This repository holds the leaf's own files only, at their campaign paths:

- `src/builtins/json-patch.js`
- `test/L064-json-patch.js`
- `docs/leaves/L064-json-patch.md`

Laid over campaign head `45fe1dd25284b23e15e88aa2266abe26848dc948` they measure
L064 examples 14/16 (head 1/16; the two remaining examples need the L060 and
L055 leaves, still stubs on that head), 990/2,172 public examples pass against
the head's 977, with zero per-case regressions.
