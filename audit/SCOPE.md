# Audit Scope Record

**Status:** awaiting source

## Starting commit
- `0243d7da4a4337ae8b16bcdf15bb4ead736fd68f` (branch `main`, message "Empty workspace")

## Evidence for status
- `git ls-files` at the starting commit lists **no tracked files**; the only commit is "Empty workspace".
- No Solidity, script, test, manifest (`foundry.toml`, `package.json`, etc.) or entry-point files exist in the tracked tree.
- The only top-level entries in the checkout are untracked tooling/environment items (editor/shell dotfiles, `.claude`, `.cache`, `.npm`, `.git`). These are job/environment materials, not project implementation, and are not in scope.

## Inventory
| Category | Paths |
|---|---|
| Project implementation | none |
| Entry points | none |
| Tests | none |
| Job materials / templates | none tracked (`artifacts/` outputs are delivered separately) |
| Third-party files | none tracked |

## Proposed review areas
None. No path exists to cite, so no behavior can be named for a reviewer.

## Inputs needed from the requester
- **Source reference** (repository URL or archive location): `TODO – requester to supply`
- **Immutable revision** (full commit hash or content hash/CID): `TODO – requester to supply`
- **Intended behavior** (what the code should do, trust assumptions, roles, assets at risk): `TODO – requester to supply`
