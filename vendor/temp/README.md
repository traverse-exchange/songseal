# Songseal build-only temp compatibility patch

This directory contains the MIT-licensed `temp` 0.9.4 source from the committed npm dependency, with one compatibility change: recursive cleanup uses Node's `fs.rm` / `fs.rmSync` instead of the unmaintained rimraf 2 / glob 7 chain. The public temp API and the upstream exclusive-create behavior remain intact. This package is a transitive desktop build dependency, not application code.

Upstream: https://github.com/bruce/node-temp (temp@0.9.4).
Original lib/temp.js SHA-256: `ab00e9972ccbd639a4558519f40ad6839cb2c616b3da6cb9c12dea2828c6c9c9`.
The upstream MIT notice is preserved in LICENSE. No package source is rewritten during installation or CI. Remove this fork when upstream provides a maintained compatible cleanup dependency.

Review the source diff, run `tests/packaging-dependencies.test.ts`, and build every supported installer before qualifying a new RC. Node 24 is the supported build environment.
