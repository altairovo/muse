# OpenSkydive Windows test

This repository contains a manually triggered GitHub Actions workflow for testing OpenSkydive on a standard Windows runner.

The workflow checks out a pinned OpenSkydive commit, builds and tests its Windows native helper, runs its Calculator end-to-end test, and inspects the official Windows installer's SHA-256 digest and Authenticode signature.
