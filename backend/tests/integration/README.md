# Integration tests

This directory is reserved for integration tests that exercise handlers against
real (or `sam local`-hosted) AWS resources — for example, invoking a deployed
`/health` endpoint, or running the discovery pipeline against a disposable test
AWS account once it is implemented.

No integration tests exist yet. `npm run test:integration` will report zero
tests until this directory is populated in a later phase.
